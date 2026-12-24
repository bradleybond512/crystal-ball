import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensurePtyHelper } from '../pty-helper.mjs';

function fixture(t) {
  const packageDir = mkdtempSync(join(tmpdir(), 'cb-pty-helper-'));
  t.after(() => rmSync(packageDir, { recursive: true, force: true }));
  const dir = join(packageDir, 'prebuilds', 'darwin-arm64');
  mkdirSync(dir, { recursive: true });
  return { packageDir, dir, helper: join(dir, 'spawn-helper') };
}

function writeHelper(path, mode) {
  writeFileSync(path, 'helper');
  chmodSync(path, mode);
}

const modeOf = (path) => statSync(path).mode & 0o777;
const run = (packageDir, platform = 'darwin') => ensurePtyHelper({ packageDir, platform, arch: 'arm64' });

test('repairs a helper without the execute bit, then leaves it alone', (t) => {
  const { packageDir, helper } = fixture(t);
  writeHelper(helper, 0o644);
  assert.equal(run(packageDir).status, 'repaired');
  assert.equal(modeOf(helper), 0o755);
  assert.equal(run(packageDir).status, 'ready');
});

test('does not touch sibling files', (t) => {
  const { packageDir, dir, helper } = fixture(t);
  writeHelper(helper, 0o644);
  writeHelper(join(dir, 'pty.node'), 0o644);
  run(packageDir);
  assert.equal(modeOf(join(dir, 'pty.node')), 0o644);
});

test('refuses to follow a symlink', (t) => {
  const { packageDir, helper } = fixture(t);
  const target = join(packageDir, 'target');
  writeHelper(target, 0o644);
  symlinkSync(target, helper);
  const result = run(packageDir);
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'ELOOP');
  assert.equal(modeOf(target), 0o644);
});

test('refuses a directory in place of the helper', (t) => {
  const { packageDir, helper } = fixture(t);
  mkdirSync(helper);
  chmodSync(helper, 0o644);
  assert.equal(run(packageDir).status, 'failed');
  assert.equal(modeOf(helper), 0o644);
});

test('skips a missing helper and other platforms', (t) => {
  const { packageDir, helper } = fixture(t);
  assert.equal(run(packageDir).status, 'skipped');
  writeHelper(helper, 0o644);
  assert.equal(run(packageDir, 'linux').status, 'skipped');
  assert.equal(modeOf(helper), 0o644);
});

test('rejects a FIFO without blocking startup', (t) => {
  const { packageDir, helper } = fixture(t);
  execFileSync('mkfifo', [helper]);
  // In a child with a timeout, so a blocking open fails the test instead of hanging it.
  const module = fileURLToPath(new URL('../pty-helper.mjs', import.meta.url));
  const script = `const { ensurePtyHelper } = await import(${JSON.stringify(module)});
    const result = ensurePtyHelper({ packageDir: ${JSON.stringify(packageDir)}, platform: 'darwin', arch: 'arm64' });
    console.log(result.status, result.error?.message);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(child.signal, null, 'ensurePtyHelper blocked on a FIFO');
  assert.match(child.stdout, /^failed .*is not a regular file/);
});
