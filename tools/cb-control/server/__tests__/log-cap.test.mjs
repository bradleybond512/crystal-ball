import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, copyFileSync, linkSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_LOG_BYTES, capLog } from '../log-cap.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cb-log-cap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openLog(t, bytes) {
  const path = join(tempDir(t), 'daemon.log');
  writeFileSync(path, Buffer.alloc(bytes, 'x'), { mode: 0o644 });
  const fd = openSync(path, 'a');
  t.after(() => closeSync(fd));
  return { path, fd };
}

test('clears a log over the limit', (t) => {
  const { path, fd } = openLog(t, 101);
  assert.equal(capLog(fd, path, 100), true);
  assert.equal(statSync(path).size, 0);
});

test('keeps a log at the limit and makes it private', (t) => {
  const { path, fd } = openLog(t, 100);
  assert.equal(capLog(fd, path, 100), false);
  assert.equal(statSync(path).size, 100);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('ignores a closed descriptor', (t) => {
  const { path } = openLog(t, 101);
  assert.equal(capLog(2 ** 20, path, 1), false);
});

// A redirected or linked log is someone else's file: neither its mode nor its
// contents may change.
const untouched = (path, bytes) => {
  assert.equal(statSync(path).size, bytes);
  assert.equal(statSync(path).mode & 0o777, 0o644);
};

test('leaves a log alone when no dedicated path was given', (t) => {
  const { path, fd } = openLog(t, 101);
  assert.equal(capLog(fd, undefined, 100), false);
  untouched(path, 101);
});

test('leaves a log alone when its path is a symlink to another file', (t) => {
  const { path, fd } = openLog(t, 101);
  const link = join(tempDir(t), 'cb-control.log');
  symlinkSync(path, link);
  assert.equal(capLog(fd, link, 100), false);
  untouched(path, 101);
});

test('leaves a log alone when it is hard-linked elsewhere', (t) => {
  const { path, fd } = openLog(t, 101);
  linkSync(path, join(tempDir(t), 'other.log'));
  assert.equal(capLog(fd, path, 100), false);
  untouched(path, 101);
});

test('leaves a log alone when another user owns it', (t) => {
  const { path, fd } = openLog(t, 101);
  assert.equal(capLog(fd, path, 100, process.getuid() + 1), false);
  untouched(path, 101);
});

test('leaves a log alone when it is not a regular file', (t) => {
  const fifo = join(tempDir(t), 'cb-control.log');
  execFileSync('mkfifo', [fifo]);
  chmodSync(fifo, 0o644);
  const fd = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
  t.after(() => closeSync(fd));
  assert.equal(capLog(fd, fifo, 0), false);
  assert.equal(statSync(fifo).mode & 0o777, 0o644);
});

test('leaves the open file alone when the dedicated path names a different file', (t) => {
  const { path, fd } = openLog(t, 101);
  const dedicated = openLog(t, 10).path;
  assert.equal(capLog(fd, dedicated, 100), false);
  untouched(path, 101);
  untouched(dedicated, 10);
});

test('the launcher bounds the log even when the daemon cannot load', (t) => {
  const dir = tempDir(t);
  for (const file of ['launch.mjs', 'log-cap.mjs']) {
    copyFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), join(dir, file));
  }
  writeFileSync(join(dir, 'index.mjs'), 'throw new Error(`cannot load`);');
  const log = join(dir, 'err.log');
  writeFileSync(log, Buffer.alloc(MAX_LOG_BYTES + 1, 'x'));
  const fd = openSync(log, 'a');
  try {
    const env = { ...process.env, CB_CONTROL_STDERR_LOG: log };
    const result = spawnSync(process.execPath, [join(dir, 'launch.mjs')], { env, stdio: ['ignore', 'ignore', fd] });
    assert.equal(result.status, 1);
  } finally { closeSync(fd); }
  const text = readFileSync(log, 'utf8');
  assert.ok(text.startsWith('[cb-control] log reached its size limit'));
  assert.ok(text.includes('cannot load'));
  assert.ok(text.length < 10_000);
});

test('the startup banner names the token file but never prints the token', () => {
  const index = readFileSync(fileURLToPath(new URL('../index.mjs', import.meta.url)), 'utf8');
  assert.ok(index.includes('config.tokenPath'));
  assert.ok(!/console\.\w+\([^)]*config\.token\b(?!Path)/.test(index));
});
