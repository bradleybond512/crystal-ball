// Offline, allowlisted diagnostic projection. Never forwards free-form log
// strings, reads runtime credentials, discovers listeners, or invokes probes.
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync,
  openSync, readSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { resolveControlPaths } from './control-client.mjs';

export const MAX_INPUT_BYTES = 64 * 1024;
export const MAX_BUNDLE_BYTES = 256 * 1024;
const MAX_EVENTS = 60;
const FILES = [
  ...['desktop.log', 'local-api.log'].flatMap(name => [3, 2, 1, 0].map(n => n ? `${name}.${n}` : name)),
  'sidecar.log.2', 'sidecar.log.1', 'sidecar.log',
];
const HEARTBEAT = 'sidecar.health.json';

function safeRead(path, tail) {
  // No FIFO blocking or leaf symlink traversal, and no hardlinked/foreign
  // regular files. Inspect the same descriptor used for the bounded read.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK || typeof process.getuid !== 'function') return { status: 'unsupported' };
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) return { status: 'unsafe' };
    if (!tail && stat.size > MAX_INPUT_BYTES) return { status: 'oversize' };
    const offset = Math.max(0, stat.size - MAX_INPUT_BYTES);
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_INPUT_BYTES));
    const bytes = readSync(fd, buffer, 0, buffer.length, offset);
    // A concurrent truncate/read can yield a short snapshot. Do not mistake it
    // for complete evidence. Start/end bounds use the bytes actually read.
    return { status: 'read', text: buffer.subarray(0, bytes).toString('utf8'), truncated: offset > 0 || bytes < buffer.length, offset };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : error.code === 'ELOOP' ? 'unsafe' : 'unreadable' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const LEVELS = new Set(['debug', 'info', 'warn', 'error', 'trace', 'fatal']);
const BUILD_HEADER = /^\[(\d{1,12})\]\[v(\d{1,4}\.\d{1,4}\.\d{1,4})\+([a-f0-9]{7,40}|unknown)\]\[(INFO|WARN|ERROR|DEBUG|TRACE|FATAL)\] (.*)$/;
function classify(message) {
  if (/^═+ SESSION START pid=\d+ version=\d+\.\d+\.\d+ bundle=/.test(message)) return 'session_start';
  if (/\bpanic\b/i.test(message)) return 'panic';
  if (/watchdog.*(?:reload|stall)/i.test(message)) return 'watchdog_stall';
  if (/\[local-api\] startup failed/i.test(message)) return 'startup_failure';
  if (/Correlation analysis failed|analysis-worker.*(?:error|failed|timeout)/i.test(message)) return 'analysis_failure';
  if (/heartbeat stale/i.test(message)) return 'heartbeat_stale';
  if (/event loop lag/i.test(message)) return 'event_loop_lag';
  return 'unclassified';
}

function project(line, structured) {
  if (structured) {
    try {
      const record = JSON.parse(line);
      if (!record || typeof record.msg !== 'string' || !LEVELS.has(record.level)) return null;
      return { level: record.level, at: validEpoch(record.at, 1000), category: classify(record.msg) };
    } catch { return null; }
  }
  const match = BUILD_HEADER.exec(line);
  if (!match) {
    // Native sidecar stdout often has no structured prefix. Recognize only
    // known failure categories and omit the original content.
    const category = classify(line);
    return category === 'unclassified' || category === 'session_start' ? null : { level: null, at: null, category };
  }
  return {
    level: match[4].toLowerCase(), at: validEpoch(Number(match[1]), 1),
    category: classify(match[5]), build: { version: match[2], sha: match[3].length === 40 ? match[3] : null },
  };
}
function validEpoch(n, divisor) {
  return Number.isSafeInteger(n) && n >= 0 && n / divisor < 253402300800
    ? Math.trunc(n / divisor) : null;
}
function collectLog(name, read) {
  const { status, text, truncated, offset } = read;
  const output = { name, status };
  if (status !== 'read') return output;
  const lines = text.split('\n');
  // Tail offset and unfinished final lines must never be interpreted as records.
  if (offset > 0) lines.shift();
  lines.pop();
  const events = [];
  let unclassified = 0;
  let omitted = 0;
  for (const line of lines) {
    const event = project(line, name.startsWith('sidecar.log'));
    if (!event) { unclassified++; continue; }
    if (events.length === MAX_EVENTS) { events.shift(); omitted++; }
    events.push(event);
  }
  return { ...output, events, omitted, unclassified, truncated: truncated || !text.endsWith('\n') };
}

function projectHeartbeat(read) {
  if (read.status !== 'read') return { status: read.status };
  try {
    if (read.truncated) return { status: 'incomplete' };
    const data = JSON.parse(read.text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { status: 'malformed' };
    const result = { status: 'read' };
    for (const key of ['pid', 'port', 'uptime_ms', 'event_loop_lag_ms', 'rss_mb', 'heap_mb', 'ais_vessels']) {
      if (Number.isSafeInteger(data[key]) && data[key] >= 0) result[key] = data[key];
    }
    if (typeof data.ais_connected === 'boolean') result.ais_connected = data.ais_connected;
    if (typeof data.last_heartbeat === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(data.last_heartbeat)) {
      const ms = Date.parse(data.last_heartbeat);
      if (Number.isFinite(ms)) result.last_heartbeat = new Date(ms).toISOString();
    }
    return result;
  } catch { return { status: 'malformed' }; }
}

export function collectIncident({ logsDir, platform, home, env } = {}) {
  const dir = logsDir ?? resolveControlPaths({ platform, home, env })?.logsDir;
  const bundle = {
    schema: 'crystalball.incident', schemaVersion: 1, incidentId: randomUUID(),
    generatedAt: new Date().toISOString(), mode: 'offline', observation: 'unavailable',
    build: { version: null, sha: null }, heartbeat: { status: 'missing' }, sources: [],
  };
  if (!dir) { bundle.observation = 'unsupported'; return bundle; }
  try {
    if (!lstatSync(dir).isDirectory()) { bundle.observation = 'unsafe'; return bundle; }
  } catch (error) {
    if (error.code !== 'ENOENT') { bundle.observation = 'unreadable'; return bundle; }
  }
  bundle.sources = FILES.map(name => collectLog(name, safeRead(join(dir, name), true)));
  bundle.heartbeat = projectHeartbeat(safeRead(join(dir, HEARTBEAT), false));
  if (bundle.sources.some(s => s.status === 'read') || bundle.heartbeat.status === 'read') bundle.observation = 'observed';
  const builds = bundle.sources.filter(s => s.name.startsWith('desktop.log')).flatMap(s => (s.events ?? []).filter(e => e.build).map(e => e.build));
  if (builds.length) bundle.build = builds.at(-1);
  // Defense in depth if the bounded projection grows in future revisions.
  while (Buffer.byteLength(JSON.stringify(bundle)) > MAX_BUNDLE_BYTES) {
    const source = bundle.sources.find(s => s.events?.length);
    if (!source) throw new Error('Incident metadata exceeded size limit.');
    source.events.shift();
    source.omitted++;
    source.truncated = true;
  }
  return bundle;
}

export function writeIncident(target, report) {
  const contents = JSON.stringify(report) + '\n';
  if (Buffer.byteLength(contents) > MAX_BUNDLE_BYTES) throw new Error('Incident exceeds size limit.');
  // mkdtemp creates an exclusive private directory; link atomically publishes
  // the finished inode only if the selected output path does not already exist.
  const directory = mkdtempSync(join(dirname(target), '.incident-'));
  try {
    const temporary = join(directory, 'bundle');
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    linkSync(temporary, target);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
