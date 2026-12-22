import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { controlRequest, resolveControlPaths } from '../control-client.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef';

function fakeRoot() {
  const root = mkdtempSync('/tmp/cbcc-');
  writeFileSync(join(root, 'sidecar.token'), 'tok\n');
  return { logsDir: root, socketPath: join(root, 's.sock') };
}

async function serve(socketPath, reply) {
  const seen = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.trim());
      seen.push(request);
      reply(sock, request);
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  return { seen, close: () => new Promise((r) => server.close(r)) };
}

for (const code of ['saved', 'pending', 'busy', 'saves_gated', 'refused', 'failed', 'unknown_key', 'invalid_value', 'bad_request', 'too_large', 'unauthorized', 'unavailable', 'loading']) {
  test(`passes through ${code}`, async () => {
    const paths = fakeRoot();
    const srv = await serve(paths.socketPath, (sock) => sock.end(JSON.stringify({ ok: code === 'saved', code }) + '\n'));
    try {
      const out = await controlRequest({ op: 'set', key: 'GROQ_API_KEY', value: SENTINEL }, paths);
      assert.equal(out.code, code);
      assert.equal(srv.seen[0].token, 'tok');
      assert.ok(!JSON.stringify(out).includes(SENTINEL));
    } finally { await srv.close(); }
  });
}

test('a missing socket is not_running', async () => {
  const out = await controlRequest({ op: 'list' }, fakeRoot());
  assert.equal(out.code, 'not_running');
});

test('a missing token is not_running', async () => {
  const root = mkdtempSync('/tmp/cbcc-');
  const out = await controlRequest({ op: 'list' }, { logsDir: root, socketPath: join(root, 's.sock') });
  assert.equal(out.code, 'not_running');
});

test('EOF without a response is failed for reads and pending for writes', async () => {
  const paths = fakeRoot();
  const srv = await serve(paths.socketPath, (sock) => sock.end());
  try {
    assert.equal((await controlRequest({ op: 'list' }, paths)).code, 'failed');
    assert.equal((await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, paths)).code, 'pending');
  } finally { await srv.close(); }
});

test('a client timeout on a write is pending and never retried', async () => {
  const paths = fakeRoot();
  const srv = await serve(paths.socketPath, () => {});
  try {
    const out = await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, { ...paths, timeoutMs: 100 });
    assert.equal(out.code, 'pending');
    assert.ok(!JSON.stringify(out).includes(SENTINEL));
    assert.equal(srv.seen.length, 1);
  } finally { await srv.close(); }
});

test('non-unix platforms are unsupported', async () => {
  const out = await controlRequest({ op: 'list' }, { ...fakeRoot(), platform: 'win32' });
  assert.equal(out.code, 'unsupported');
});

test('a connect-time error other than ENOENT/ECONNREFUSED is failed, never pending', async () => {
  const paths = fakeRoot();
  // A regular file is not a socket: connect fails with ENOTSOCK/ECONNREFUSED-class errors before any write.
  const notSocket = join(paths.logsDir, 'plain');
  writeFileSync(notSocket, '');
  const out = await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, { ...paths, socketPath: notSocket });
  assert.notEqual(out.code, 'pending');
  assert.ok(['failed', 'not_running'].includes(out.code));
  assert.ok(!JSON.stringify(out).includes(SENTINEL));
});

test('a permission error before connect is failed', async () => {
  const dir = mkdtempSync('/tmp/cbcc-');
  writeFileSync(join(dir, 'sidecar.token'), 'tok\n');
  const sock = join(dir, 's.sock');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(sock, r));
  chmodSync(sock, 0o000);
  try {
    const out = await controlRequest({ op: 'set', key: 'K', value: SENTINEL }, { logsDir: dir, socketPath: sock });
    if (process.getuid?.() === 0) return;
    assert.equal(out.code, 'failed');
  } finally { await new Promise((r) => srv.close(r)); }
});

const APP_ID = 'com.bradleybond.crystalball';

test('darwin paths use Application Support and Library/Logs', () => {
  const p = resolveControlPaths({ platform: 'darwin', home: '/h', env: { XDG_DATA_HOME: '/ignored' } });
  assert.equal(p.socketPath, `/h/Library/Application Support/${APP_ID}/control/control.sock`);
  assert.equal(p.logsDir, `/h/Library/Logs/${APP_ID}`);
});

test('linux paths honor XDG_DATA_HOME', () => {
  const p = resolveControlPaths({ platform: 'linux', home: '/h', env: { XDG_DATA_HOME: '/xdg' } });
  assert.equal(p.socketPath, `/xdg/${APP_ID}/control/control.sock`);
  assert.equal(p.logsDir, `/xdg/${APP_ID}/logs`);
});

test('linux paths fall back to ~/.local/share without XDG_DATA_HOME', () => {
  for (const env of [{}, { XDG_DATA_HOME: '' }, { XDG_DATA_HOME: 'relative/dir' }]) {
    const p = resolveControlPaths({ platform: 'linux', home: '/h', env });
    assert.equal(p.socketPath, `/h/.local/share/${APP_ID}/control/control.sock`);
    assert.equal(p.logsDir, `/h/.local/share/${APP_ID}/logs`);
  }
});

test('win32 has no paths and stays unsupported', async () => {
  assert.equal(resolveControlPaths({ platform: 'win32', home: '/h', env: {} }), null);
  const out = await controlRequest({ op: 'list' }, { platform: 'win32' });
  assert.equal(out.code, 'unsupported');
});

test('controlRequest resolves linux paths from injected env and home', async () => {
  const out = await controlRequest({ op: 'list' }, { platform: 'linux', home: '/nonexistent-h', env: {} });
  assert.equal(out.code, 'not_running');
});
