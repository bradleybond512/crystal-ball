import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, resolvePort } from '../listen-address.mjs';

const CONFIG = fileURLToPath(new URL('../config.mjs', import.meta.url));

// Binds a real socket with the host the daemon's config resolves, the way
// index.mjs does, and reports the address the kernel actually bound.
function boundAddress(t, host) {
  const dir = mkdtempSync(join(tmpdir(), 'cb-listen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, CB_CONTROL_DIR: dir, CB_CONTROL_PORT: '0' };
  delete env.CB_CONTROL_HOST;
  if (host !== undefined) env.CB_CONTROL_HOST = host;
  const script = `
    import { createServer } from 'node:http';
    const { config } = await import(${JSON.stringify(CONFIG)});
    const server = createServer().listen(config.port, config.host, () => {
      console.log(server.address().address);
      server.close();
    });`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim();
}

test('listens on loopback when the host is unset', (t) => {
  assert.equal(boundAddress(t, undefined), '127.0.0.1');
});

test('listens on loopback when the host is empty or blank, never on every interface', (t) => {
  assert.equal(boundAddress(t, ''), '127.0.0.1');
  assert.equal(boundAddress(t, '  '), '127.0.0.1');
});

test('listens on an explicitly chosen host', (t) => {
  assert.equal(boundAddress(t, '::1'), '::1');
});

test('an empty port uses the default and an invalid one is rejected', () => {
  assert.equal(resolvePort(undefined), DEFAULT_PORT);
  assert.equal(resolvePort(''), DEFAULT_PORT);
  assert.equal(resolvePort('8080'), 8080);
  assert.throws(() => resolvePort('80a'), /Invalid CB_CONTROL_PORT/);
  assert.throws(() => resolvePort('70000'), /Invalid CB_CONTROL_PORT/);
});
