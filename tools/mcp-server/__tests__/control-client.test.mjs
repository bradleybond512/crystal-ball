import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { controlRequest } from '../control-client.mjs';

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
