import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, linkSync, rmSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collectIncident, writeIncident, MAX_INPUT_BYTES, MAX_BUNDLE_BYTES } from '../incident-bundle.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cb-incident-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(dir, name, contents) { writeFileSync(join(dir, name), contents, { mode: 0o600 }); }
function source(bundle, name) { return bundle.sources.find(s => s.name === name); }
const stamp = '[1798070400][v2.25.148+c9fcc8e542ee112e997883e31b0cbde293ddbd0a]';

test('offline report missing runtime files and unsupported platform without guessing', t => {
  const dir = fixture(t);
  const result = collectIncident({ logsDir: dir });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.mode, 'offline');
  assert.equal(result.observation, 'unavailable');
  assert.ok(result.sources.every(x => x.status === 'missing'));
  assert.equal(collectIncident({ platform: 'win32' }).observation, 'unsupported');
});

test('rotated logs keep prior-session evidence; build is from desktop header, not source tree', t => {
  const dir = fixture(t);
  put(dir, 'desktop.log.1', stamp + '[ERROR] panic! token=really-secret\n');
  put(dir, 'desktop.log', stamp + '[INFO] ═══ SESSION START pid=123 version=2.25.148 bundle=/Users/private/app ═══\n' + stamp + '[WARN] watchdog stall\n');
  put(dir, 'sidecar.log', JSON.stringify({ at: 1798070400000, level: 'error', msg: '[local-api] startup failed nonsense-secret', arbitrary: 'secret' }) + '\n');
  put(dir, 'sidecar.health.json', JSON.stringify({ pid: 123, uptime_ms: 23, last_heartbeat: '2026-12-24T00:00:00.000Z', token: 'really-secret' }));
  put(dir, 'sidecar.token', 'DO-NOT-READ');
  const report = collectIncident({ logsDir: dir });
  assert.equal(report.build.sha, 'c9fcc8e542ee112e997883e31b0cbde293ddbd0a');
  assert.equal(report.build.version, '2.25.148');
  assert.equal(source(report, 'desktop.log.1').events[0].category, 'panic');
  assert.equal(source(report, 'desktop.log').events[0].category, 'session_start');
  assert.equal(source(report, 'sidecar.log').events[0].category, 'startup_failure');
  assert.equal(report.heartbeat.uptime_ms, 23);
  assert.ok(report.sources.findIndex(s => s.name === 'desktop.log.1') < report.sources.findIndex(s => s.name === 'desktop.log'));
  assert.doesNotMatch(JSON.stringify(report), /really-secret|nonsense-secret|private\/app|arbitrary|DO-NOT-READ/);
  assert.equal(source(report, 'sidecar.token'), undefined);
});

test('bounded tails omit partial lines, cap rows and bytes, and never emit unknown log data', t => {
  const dir = fixture(t);
  put(dir, 'desktop.log', 'LEAK'.repeat(MAX_INPUT_BYTES) + '\n' + (stamp + '[ERROR] secret arbitrary body\n').repeat(5000) + 'unfinished panic STRANGE_SECRET');
  put(dir, 'sidecar.log', '{"level":"error","msg":"panic secret"}\nnot json\n');
  const report = collectIncident({ logsDir: dir });
  const desktop = source(report, 'desktop.log');
  assert.ok(desktop.truncated);
  assert.ok(desktop.events.length <= 60);
  assert.ok(desktop.omitted > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) <= MAX_BUNDLE_BYTES);
  assert.doesNotMatch(JSON.stringify(report), /STRANGE_SECRET|LEAK|arbitrary body|panic secret|not json/);
});

test('rejects symlink, hardlink and FIFO without reading those files', t => {
  const dir = fixture(t);
  put(dir, 'other', 'LEAK');
  symlinkSync(join(dir, 'other'), join(dir, 'desktop.log'));
  linkSync(join(dir, 'other'), join(dir, 'sidecar.log'));
  assert.equal(spawnSync('mkfifo', [join(dir, 'local-api.log')]).status, 0);
  const report = collectIncident({ logsDir: dir });
  for (const name of ['desktop.log', 'sidecar.log', 'local-api.log']) assert.equal(source(report, name).status, 'unsafe');
  assert.doesNotMatch(JSON.stringify(report), /LEAK/);
});

test('private output is no-clobber and does not follow symlinks', t => {
  const dir = fixture(t);
  const path = join(dir, 'incident.json');
  const report = collectIncident({ logsDir: dir });
  writeIncident(path, report);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), report);
  assert.throws(() => writeIncident(path, report));
  const alias = join(dir, 'alias');
  symlinkSync(path, alias);
  assert.throws(() => writeIncident(alias, report));
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), report);
});

test('CLI uses synthetic HOME and does not open sockets or credential files', t => {
  const home = fixture(t);
  const logDir = process.platform === 'darwin'
    ? join(home, 'Library', 'Logs', 'com.bradleybond.crystalball')
    : join(home, 'data', 'com.bradleybond.crystalball', 'logs');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  put(logDir, 'desktop.log', stamp + '[ERROR] panic TOKEN_SENTINEL\n');
  put(logDir, 'sidecar.token', 'TOKEN_SENTINEL');
  const guard = join(home, 'guard.mjs');
  put(home, 'guard.mjs', `
    import fs from 'node:fs';
    import net from 'node:net';
    import { syncBuiltinESMExports } from 'node:module';
    for (const method of ['openSync', 'readFileSync']) {
      const original = fs[method];
      fs[method] = (path, ...args) => {
        if (String(path).endsWith('sidecar.token')) process.exit(91);
        return original(path, ...args);
      };
    }
    net.Socket.prototype.connect = () => { process.exit(92); };
    globalThis.fetch = () => { process.exit(92); };
    syncBuiltinESMExports();
  `);
  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, 'data') };
  const target = join(home, 'incident.json');
  const child = spawnSync(process.execPath, ['--import', guard, cli, 'incident', '--output', target], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.status, 0, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.observation, 'observed');
  assert.equal(source(report, 'desktop.log').events[0].category, 'panic');
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), report);
  assert.doesNotMatch(child.stdout, /TOKEN_SENTINEL/);
  const invalid = spawnSync(process.execPath, ['--import', guard, cli, 'incident', '--deep'], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(invalid.status, 64);
});
