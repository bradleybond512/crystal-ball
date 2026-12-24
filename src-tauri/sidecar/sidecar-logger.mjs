/**
 * Private, bounded JSON-line diagnostics. Sink failures never stop the sidecar:
 * health() exposes loss, and warn/error mirror the same sanitized record.
 * Redaction is defense in depth; callers must not pass opaque secrets.
 */
import { constants, openSync, closeSync, fstatSync, fchmodSync, writeFileSync,
  renameSync, unlinkSync, lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
const { join } = path;
import { homedir, tmpdir } from 'node:os';

const DEFAULT_BYTES = 5_000_000;
const MAX_RECORD_BYTES = 65_536;
const MAX_STRING = 4096;
const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';
const RESERVED = new Set(['at', 'level', 'msg', '_truncated', '_serializeErr', '__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_PARTS = ['apikey', 'accesstoken', 'refreshtoken', 'authtoken',
  'authorization', 'password', 'passwd', 'credential', 'secret', 'cookie', 'privatekey'];
function sensitiveKey(key) {
  const plain = key.toLowerCase().replace(/[_-]/g, '');
  return SENSITIVE_KEY_PARTS.some((part) => plain.includes(part)) || plain.endsWith('token');
}
const UID = process.getuid?.();

function defaultLogDir() {
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Logs', 'com.bradleybond.crystalball')
    : join(tmpdir(), `crystalball-sidecar-${UID ?? 'local'}`);
}

function boundedInteger(value, fallback, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum ? value : fallback;
}

function safeText(value, state) {
  if (value.length > MAX_STRING || state.characters + value.length > MAX_RECORD_BYTES) {
    state.truncated = true;
    return TRUNCATED;
  }
  state.characters += value.length;
  const urlsRedacted = value.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>"']+/gi, (raw) => {
    try {
      const url = new URL(raw);
      return `${url.protocol}//${url.host}${url.pathname}${url.search || url.hash ? '?' + REDACTED : ''}`;
    } catch { return REDACTED; }
  });
  const authRedacted = urlsRedacted.replace(/\b(?:Bearer|Basic)\s+(?:"[^"]*"|'[^']*'|[^\s,;"']+)/gi, REDACTED);
  return redactAssignments(authRedacted);
}

// Scan key/delimiter, not the full assignment: a non-sensitive outer
// prefix must not hide a nested credential, and quoted JSON keys are common.
function redactAssignments(text) {
  const matcher = /(?<![\w-])["']?([\w-]+)["']?\s*[:=]\s*/g;
  let output = '';
  let copied = 0;
  for (const match of text.matchAll(matcher)) {
    if (match.index < copied || !sensitiveKey(match[1])) continue;
    const offset = match.index + match[0].length;
    const tail = text.slice(offset);
    const header = /^(?:authorization|cookie|set-cookie)$/i.test(match[1]);
    const value = header ? /^[^\r\n]*/.exec(tail) : /^(?:"[^"]*"|'[^']*'|[^\s,;&}\]]+)/.exec(tail);
    if (!value?.[0]) continue;
    output += text.slice(copied, offset) + REDACTED;
    copied = offset + value[0].length;
  }
  return output + text.slice(copied);
}

// Normalize into ordinary JSON-only values. Do not invoke getters or toJSON.
// A malicious Proxy can still throw; the outer writer fails closed in that case.
function clean(value, state, depth = 0) {
  if (typeof value === 'string') return safeText(value, state);
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return safeText(String(value), state);
  if (typeof value !== 'object') return undefined;
  if (depth >= 5 || state.seen.has(value) || state.nodes++ >= 256) {
    state.truncated = true;
    return TRUNCATED;
  }
  if (value instanceof Date) {
    const timestamp = Date.prototype.getTime.call(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
  }
  state.seen.add(value);
  if (value instanceof Error) {
    const descriptor = Object.getOwnPropertyDescriptor(value, 'message');
    state.seen.delete(value);
    return typeof descriptor?.value === 'string' ? safeText(descriptor.value, state) : 'Error';
  }
  const result = cleanObject(value, state, depth);
  state.seen.delete(value);
  return result;
}

function cleanObject(value, state, depth) {
  const array = Array.isArray(value);
  const output = array ? [] : Object.create(null);
  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (count++ >= 32 || state.nodes >= 256) {
      state.truncated = true;
      break;
    }
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) continue;
    addProperty(output, array, key, descriptor.value, state, depth);
  }
  return output;
}

function addProperty(output, array, key, value, state, depth) {
  if (array) {
    if (/^(?:0|[1-9]\d*)$/.test(key)) output.push(clean(value, state, depth + 1));
    return;
  }
  output[safeText(key, state)] = sensitiveKey(key) ? REDACTED : clean(value, state, depth + 1);
}

function cleanFields(fields, state) {
  if (fields === undefined || fields === null) return {};
  if (fields instanceof Error || typeof fields !== 'object' || Array.isArray(fields)) {
    return { detail: clean(fields, state) };
  }
  const normalized = clean(fields, state);
  if (!normalized || typeof normalized !== 'object') return { detail: normalized };
  for (const key of RESERVED) delete normalized[key];
  return normalized;
}

function safeDirectory(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || (UID !== undefined && stat.uid !== UID) || (stat.mode & 0o022)) {
    throw new Error('unsafe log directory');
  }
}

function safeFile(stat) {
  if (!stat.isFile() || stat.nlink !== 1 || (UID !== undefined && stat.uid !== UID)) {
    throw new Error('unsafe log destination');
  }
}

function verifyPath(path, stat) {
  const current = lstatSync(path);
  safeFile(current);
  if (current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('log replaced');
}

function openPrivate(path, create = false) {
  // Refuse platforms without no-follow/non-blocking support, rather than risking
  // a symlink follow or FIFO hang. The desktop sidecar targets Unix.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw Object.assign(new Error('safe open unavailable'), { code: 'safe_open_unavailable' });
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW |
    constants.O_NONBLOCK | (create ? constants.O_CREAT : 0), 0o600);
  try {
    const stat = fstatSync(fd);
    safeFile(stat);
    verifyPath(path, stat);
    if (stat.mode & 0o077) fchmodSync(fd, 0o600);
    const verified = fstatSync(fd);
    safeFile(verified);
    if (verified.mode & 0o077) throw new Error('private permissions unavailable');
    return { fd, stat: verified };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function prepareBackup(path) {
  // Missing destinations are fine. Existing entries must be owned private logs,
  // not directories, symlinks, special files or hardlinks.
  try {
    const { fd } = openPrivate(path);
    closeSync(fd);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Private local logger. health() returns only bounded counters/status. */
export function createSidecarLogger(opts = {}) {
  const dir = opts.dir ?? defaultLogDir();
  const maxBytes = boundedInteger(opts.maxBytes, DEFAULT_BYTES, 1, DEFAULT_BYTES);
  const keep = boundedInteger(opts.keep, 2, 1, 10);
  const limit = Math.min(maxBytes, MAX_RECORD_BYTES);
  const con = opts.console ?? console;
  const now = opts.now ?? Date.now;
  const logPath = join(dir, 'sidecar.log');
  let status = 'idle';
  let droppedRecords = 0;
  let truncatedRecords = 0;
  let lastError = null;
  const bump = (value) => Math.min(Number.MAX_SAFE_INTEGER, value + 1);
  function degrade(reason) {
    const wasDegraded = status === 'degraded';
    droppedRecords = bump(droppedRecords);
    status = 'degraded';
    lastError = reason;
    if (!wasDegraded) {
      try { con.warn(`[sidecar] diagnostic file logging degraded (${reason})`); } catch { /* best effort */ }
    }
  }

  function rotate(original) {
    verifyPath(logPath, original);
    const present = Array.from({ length: keep }, (_, i) => prepareBackup(`${logPath}.${i + 1}`));
    if (present[keep - 1]) unlinkSync(`${logPath}.${keep}`);
    for (let i = keep - 1; i >= 1; i--) {
      if (present[i - 1]) renameSync(`${logPath}.${i}`, `${logPath}.${i + 1}`);
    }
    verifyPath(logPath, original);
    renameSync(logPath, `${logPath}.1`);
  }

  function appendLine(line) {
    safeDirectory(dir);
    let current = openPrivate(logPath, true);
    try {
      if (current.stat.size + Buffer.byteLength(line) > maxBytes) {
        rotate(current.stat);
        const previous = current;
        current = null;
        closeSync(previous.fd);
        current = openPrivate(logPath, true);
      }
      verifyPath(logPath, fstatSync(current.fd));
      // Recheck after rotation. Another instance may have filled the file.
      if (fstatSync(current.fd).size + Buffer.byteLength(line) > maxBytes) throw new Error('log at capacity');
      writeFileSync(current.fd, line, 'utf8');
    } finally {
      if (current) closeSync(current.fd);
    }
  }

  function write(level, msg, fields, extra) {
    try {
      const state = { seen: new WeakSet(), nodes: 0, characters: 0, truncated: false };
      const fieldsSafe = { ...cleanFields(extra, state), ...cleanFields(fields, state) };
      const timestamp = now();
      let record = { at: Number.isFinite(timestamp) ? timestamp : Date.now(), level,
        msg: typeof msg === 'string' ? safeText(msg, state) : '[non-string message]', ...fieldsSafe };
      let line = JSON.stringify(record) + '\n';
      if (Buffer.byteLength(line) > limit) {
        state.truncated = true;
        record = { at: record.at, level, msg: TRUNCATED };
        line = JSON.stringify(record) + '\n';
      }
      if (state.truncated) truncatedRecords = bump(truncatedRecords);
      try {
        if (Buffer.byteLength(line) > limit) throw new Error('record exceeds log limit');
        appendLine(line);
        status = 'healthy';
        lastError = null;
      } catch (error) {
        degrade(error?.code === 'safe_open_unavailable' ? 'safe_open_unavailable' : 'sink_write_failed');
      }
      // Mirror only sanitized, bounded data; the sink must not receive raw fields.
      try {
        if (level === 'warn' || level === 'error') con[level](`[sidecar] ${record.msg}`, record);
      } catch { /* console is independently best effort */ }
    } catch {
      degrade('record_encode_failed');
      try {
        if (level === 'warn' || level === 'error') con[level]('[sidecar] diagnostic record encoding failed');
      } catch { /* best effort */ }
    }
  }

  const health = () => ({ status, droppedRecords, truncatedRecords, lastError });
  function methods(extra) {
    return {
      info(msg, fields) { write('info', msg, fields, extra); },
      warn(msg, fields) { write('warn', msg, fields, extra); },
      error(msg, fields) { write('error', msg, fields, extra); },
      log(msg, fields) { write('info', msg, fields, extra); },
      health,
    };
  }
  return { ...methods(), child: (extra) => methods(extra) };
}
