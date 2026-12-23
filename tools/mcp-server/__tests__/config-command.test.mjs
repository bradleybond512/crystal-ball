import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { resolveControlPaths } from '../control-client.mjs';
import { exitCodeFor, hiddenPrompt, runConfig } from '../config-command.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef';
const cli = new URL('../cli.mjs', import.meta.url).pathname;
const APP = 'com.bradleybond.crystalball';

test('exit codes follow the spec table', () => {
  const table = { saved: 0, ok: 0, not_running: 2, unsupported: 2, unavailable: 2, unauthorized: 3, pending: 4,
    busy: 1, saves_gated: 1, refused: 1, loading: 1, failed: 1, unknown_key: 1, invalid_value: 1, bad_request: 1, too_large: 1 };
  for (const [code, exit] of Object.entries(table)) assert.equal(exitCodeFor({ code }), exit, code);
});

function harness({ reply = () => ({ ok: true, code: 'saved', sidecarSync: 'queued' }) } = {}) {
  const requests = [];
  const out = [];
  const err = [];
  const io = {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    stdinIsTTY: false,
    readStdin: async () => '',
    prompt: async () => { throw new Error('no prompt expected'); },
    request: async (r) => { requests.push(r); return reply(r); },
  };
  return { io, requests, out, err, all: () => out.join('') + err.join('') };
}

test('a positional empty value is rejected without a request', async () => {
  const h = harness();
  assert.equal(await runConfig(['set', 'OLLAMA_MODEL', ''], h.io), 1);
  assert.equal(h.requests.length, 0);
  assert.match(h.err.join(''), /unset/);
});

test('an empty pipe is rejected, never a deletion', async () => {
  const h = harness();
  h.io.readStdin = async () => '\n';
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('a piped value strips one trailing newline and is never printed', async () => {
  const h = harness();
  h.io.readStdin = async () => `${SENTINEL}\n`;
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 0);
  assert.deepEqual(h.requests[0], { op: 'set', key: 'GROQ_API_KEY', value: SENTINEL });
  assert.ok(!h.all().includes(SENTINEL));
});

test('an oversized pipe is rejected', async () => {
  const h = harness();
  h.io.readStdin = async () => 'a'.repeat(4097);
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('positional secrets warn about shell history; readable keys do not', async () => {
  const h = harness();
  await runConfig(['set', 'GROQ_API_KEY', SENTINEL], h.io);
  assert.match(h.err.join(''), /shell history/);
  assert.ok(!h.all().includes(SENTINEL));
  const h2 = harness();
  await runConfig(['set', 'OLLAMA_MODEL', 'gemma4:12b'], h2.io);
  assert.doesNotMatch(h2.err.join(''), /shell history/);
});

test('prompt cancel and an empty prompt make no request', async () => {
  const h = harness();
  h.io.stdinIsTTY = true;
  h.io.prompt = async () => ({ cancelled: true });
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 130);
  h.io.prompt = async () => ({ value: '' });
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('every failure message omits the value', async () => {
  for (const code of ['pending', 'busy', 'saves_gated', 'failed', 'invalid_value', 'unknown_key', 'unauthorized', 'not_running']) {
    const h = harness({ reply: () => ({ ok: false, code, message: 'x' }) });
    h.io.readStdin = async () => SENTINEL;
    await runConfig(['set', 'GROQ_API_KEY'], h.io);
    assert.ok(!h.all().includes(SENTINEL), code);
  }
});

test('pending prints the do-not-retry message and exits 4', async () => {
  const h = harness({ reply: () => ({ ok: false, code: 'pending' }) });
  assert.equal(await runConfig(['set', 'OLLAMA_MODEL', 'x'], h.io), 4);
  assert.match(h.err.join(''), /Save not yet confirmed\. Don't retry\. Check with `crystalball config get OLLAMA_MODEL`\./);
});

test('list warns when values are not from the vault', async () => {
  const h = harness({ reply: () => ({ ok: true, code: 'ok', source: 'shadow', revision: 1, pendingWrites: 0, settings: [{ key: 'OLLAMA_MODEL', value: 'x' }] }) });
  assert.equal(await runConfig(['list'], h.io), 0);
  assert.match(h.err.join(''), /may not be current/);
  assert.match(h.out.join(''), /OLLAMA_MODEL\s+x/);
});

test('--json prints the response object', async () => {
  const h = harness({ reply: () => ({ ok: true, code: 'ok', source: 'vault', revision: 1, pendingWrites: 0, settings: [] }) });
  assert.equal(await runConfig(['list', '--json'], h.io), 0);
  assert.equal(JSON.parse(h.out.join('')).source, 'vault');
});

test('bad usage exits 64', async () => {
  const h = harness();
  assert.equal(await runConfig([], h.io), 64);
  assert.equal(await runConfig(['get'], h.io), 64);
  assert.equal(await runConfig(['unset', 'K', 'extra'], h.io), 64);
});

test('cli.mjs routes config and exits 2 when the app is not running', () => {
  const home = mkdtempSync('/tmp/cbhome-');
  const r = spawnSync(process.execPath, [cli, 'config', 'list'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /isn't running/);
});

test('no-leak: the sentinel never reaches output or the app log dir', async () => {
  const home = mkdtempSync('/tmp/cbhome-');
  const paths = resolveControlPaths({ home, env: {} });
  const logs = paths.logsDir;
  const sockDir = dirname(paths.socketPath);
  mkdirSync(logs, { recursive: true });
  mkdirSync(sockDir, { recursive: true });
  writeFileSync(join(logs, 'sidecar.token'), 'tok');
  const server = net.createServer((s) => s.on('data', () => s.end(JSON.stringify({ ok: false, code: 'failed', message: 'Keychain error' }) + '\n')));
  await new Promise((r) => server.listen(join(sockDir, 'control.sock'), r));
  try {
    const child = spawn(process.execPath, [cli, 'config', 'set', 'GROQ_API_KEY'], { env: { ...process.env, HOME: home, XDG_DATA_HOME: '' } });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.stdin.end(SENTINEL + '\n');
    const status = await new Promise((r) => child.on('close', r));
    assert.equal(status, 1);
    assert.ok(!output.includes(SENTINEL));
    for (const f of readdirSync(logs)) {
      assert.ok(!readFileSync(join(logs, f), 'utf8').includes(SENTINEL), f);
    }
  } finally { server.close(); }
});

test('an oversized positional value is rejected locally without echoing it', async () => {
  const h = harness();
  assert.equal(await runConfig(['set', 'GROQ_API_KEY', SENTINEL + 'a'.repeat(5000)], h.io), 1);
  assert.equal(h.requests.length, 0);
  assert.ok(!h.all().includes(SENTINEL));
  assert.match(h.err.join(''), /4096 bytes/);
});

test('a multibyte value over 4096 bytes is rejected even if under 4096 characters', async () => {
  const h = harness();
  h.io.readStdin = async () => 'é'.repeat(3000);
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

function fakeTty() {
  const stdin = new EventEmitter();
  stdin.raw = null;
  stdin.setRawMode = (v) => { stdin.raw = v; };
  stdin.resume = () => {};
  stdin.pause = () => {};
  const proc = new EventEmitter();
  const written = [];
  return { stdin, proc, stderr: { write: (s) => written.push(s) }, written };
}

test('hidden prompt: Enter submits, Ctrl-C cancels, Ctrl-D aborts without a value', async () => {
  let t = fakeTty();
  let p = hiddenPrompt('v: ', t);
  t.stdin.emit('data', Buffer.from(SENTINEL + '\r'));
  assert.equal((await p).value, SENTINEL);
  assert.equal(t.stdin.raw, false);
  t = fakeTty();
  p = hiddenPrompt('v: ', t);
  t.stdin.emit('data', Buffer.from('abc\u0003'));
  assert.deepEqual(await p, { cancelled: true });
  t = fakeTty();
  p = hiddenPrompt('v: ', t);
  t.stdin.emit('data', Buffer.from(SENTINEL + '\u0004'));
  const r = await p;
  assert.deepEqual(r, { aborted: true });
  assert.equal(t.stdin.raw, false);
  assert.ok(!t.written.join('').includes(SENTINEL));
});

test('hidden prompt: a closed or errored stdin aborts instead of hanging', async () => {
  for (const ev of ['end', 'error']) {
    const t = fakeTty();
    const p = hiddenPrompt('v: ', t);
    t.stdin.emit(ev, ...(ev === 'error' ? [new Error('closed')] : []));
    assert.deepEqual(await p, { aborted: true });
  }
});

const rawLog = (t) => {
  const log = [];
  const set = t.stdin.setRawMode;
  t.stdin.setRawMode = (v) => { log.push(v); set(v); };
  return log;
};

for (const [name, bytes, exit] of [['Ctrl-C', '\u0003', 130], ['Ctrl-D', '\u0004', 1]]) {
  test(`the real hidden prompt restores terminal echo and sends nothing after ${name}`, async () => {
    const h = harness();
    const t = fakeTty();
    const raw = rawLog(t);
    t.stdin.isTTY = true;
    h.io.stdinIsTTY = true;
    h.io.prompt = (label) => hiddenPrompt(label, t);
    const run = runConfig(['set', 'GROQ_API_KEY'], h.io);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(raw, [true]);
    t.stdin.emit('data', Buffer.from(SENTINEL.slice(0, 8)));
    t.stdin.emit('data', Buffer.from(bytes));
    assert.equal(await run, exit);
    assert.deepEqual(raw, [true, false]);
    assert.equal(h.requests.length, 0);
    assert.ok(!t.written.join('').includes(SENTINEL.slice(0, 8)), 'typed characters were echoed');
    assert.ok(!h.all().includes(SENTINEL.slice(0, 8)));
  });
}

for (const ev of ['end', 'error']) {
  test(`the real hidden prompt restores terminal echo when stdin emits ${ev}`, async () => {
    const h = harness();
    const t = fakeTty();
    const raw = rawLog(t);
    h.io.stdinIsTTY = true;
    h.io.prompt = (label) => hiddenPrompt(label, t);
    const run = runConfig(['set', 'GROQ_API_KEY'], h.io);
    await new Promise((r) => setImmediate(r));
    t.stdin.emit('data', Buffer.from('partial'));
    t.stdin.emit(ev, ...(ev === 'error' ? [new Error('closed')] : []));
    assert.equal(await run, 1);
    assert.deepEqual(raw, [true, false]);
    assert.equal(h.requests.length, 0);
    assert.ok(!t.written.join('').includes('partial'));
  });
}

test('an aborted prompt exits 1 with no request', async () => {
  const h = harness();
  h.io.stdinIsTTY = true;
  h.io.prompt = async () => ({ aborted: true });
  assert.equal(await runConfig(['set', 'GROQ_API_KEY'], h.io), 1);
  assert.equal(h.requests.length, 0);
});

test('unavailable and loading messages say starting up / still loading, with unchanged exit codes', async () => {
  let h = harness({ reply: () => ({ ok: false, code: 'unavailable' }) });
  assert.equal(await runConfig(['list'], h.io), 2);
  assert.match(h.err.join(''), /starting up/);
  assert.doesNotMatch(h.err.join(''), /isn't running/);
  h = harness({ reply: () => ({ ok: false, code: 'loading' }) });
  assert.equal(await runConfig(['list'], h.io), 1);
  assert.match(h.err.join(''), /still loading from the Keychain/);
  assert.doesNotMatch(h.err.join(''), /Reload/);
});
