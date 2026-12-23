import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  assert.equal(capLog(fd, 100), true);
  assert.equal(statSync(path).size, 0);
});

test('keeps a log at the limit and makes it private', (t) => {
  const { path, fd } = openLog(t, 100);
  assert.equal(capLog(fd, 100), false);
  assert.equal(statSync(path).size, 100);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('ignores a closed descriptor', () => {
  assert.equal(capLog(2 ** 20, 1), false);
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
    const result = spawnSync(process.execPath, [join(dir, 'launch.mjs')], { stdio: ['ignore', 'ignore', fd] });
    assert.equal(result.status, 1);
  } finally { closeSync(fd); }
  const text = readFileSync(log, 'utf8');
  assert.ok(text.startsWith('[cb-control] log reached its size limit'));
  assert.ok(text.includes('cannot load'));
  assert.ok(text.length < 10_000);
});
