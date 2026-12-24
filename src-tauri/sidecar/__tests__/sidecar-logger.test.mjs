/**
 * Tests for sidecar-logger.mjs — JSON file logging with size rotation.
 * Uses node --test runner (same pattern as other sidecar tests).
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, existsSync, statSync, writeFileSync, symlinkSync, chmodSync, mkdirSync, linkSync, unlinkSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const { join } = path;

import { createSidecarLogger } from '../sidecar-logger.mjs';

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'cb-sidecar-logger-test-'));
}

function readLog(dir, suffix = '') {
  const p = join(dir, `sidecar.log${suffix}`);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

// ── Basic write ────────────────────────────────────────────────────────

test('writes JSON lines to sidecar.log', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.info('hello world', { count: 1 });
  const content = readLog(dir);
  assert.ok(content, 'log file must exist');
  const parsed = JSON.parse(content.trim().split('\n')[0]);
  assert.equal(parsed.level, 'info');
  assert.equal(parsed.msg, 'hello world');
  assert.equal(parsed.count, 1);
  assert.ok(typeof parsed.at === 'number', 'at must be a number');
});

test('all three levels write JSON', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.info('i');
  logger.warn('w');
  logger.error('e');
  const lines = readLog(dir).trim().split('\n');
  assert.equal(lines.length, 3);
  const levels = lines.map(l => JSON.parse(l).level);
  assert.deepEqual(levels, ['info', 'warn', 'error']);
});

// ── Non-object fields coercion ─────────────────────────────────────────
// Regression: callers pass `logger.warn(msg, err.message)` (a bare string) in
// several LLM-proxy paths. `{ ...record, ...string }` spreads the string
// character-by-character into indexed keys, producing garbage log lines like
// {"0":"u","1":"p","2":"s",...}. Non-object fields must be wrapped, not spread.

test('string field is wrapped in detail, not spread char-by-char', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.warn('Ollama unavailable', 'upstream 404 not found');
  const parsed = JSON.parse(readLog(dir).trim().split('\n')[0]);
  assert.equal(parsed.msg, 'Ollama unavailable');
  assert.equal(parsed.detail, 'upstream 404 not found');
  assert.equal(parsed['0'], undefined, 'string must NOT be spread into indexed keys');
});

test('Error field is wrapped as its message', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.error('request failed', new Error('ECONNREFUSED'));
  const parsed = JSON.parse(readLog(dir).trim().split('\n')[0]);
  assert.equal(parsed.detail, 'ECONNREFUSED');
});

test('array field is wrapped in detail, not spread by index', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.warn('regions', ['us', 'eu']);
  const parsed = JSON.parse(readLog(dir).trim().split('\n')[0]);
  assert.deepEqual(parsed.detail, ['us', 'eu']);
  assert.equal(parsed['0'], undefined, 'array must NOT be spread into indexed keys');
});

test('plain object field is still spread as top-level keys (unchanged)', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.info('counts', { count: 3, region: 'us' });
  const parsed = JSON.parse(readLog(dir).trim().split('\n')[0]);
  assert.equal(parsed.count, 3);
  assert.equal(parsed.region, 'us');
  assert.equal(parsed.detail, undefined, 'plain objects must not be wrapped');
});

// ── Rotation ───────────────────────────────────────────────────────────

test('rotates when size exceeds maxBytes', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir, maxBytes: 200, keep: 2 });
  // Write enough to exceed maxBytes
  for (let i = 0; i < 20; i++) {
    logger.info(`message number ${i}`, { i });
  }
  // After rotation, sidecar.log.1 must exist
  assert.ok(existsSync(join(dir, 'sidecar.log.1')), 'sidecar.log.1 must exist after rotation');
  // Current log must be smaller than before rotation
  const size = statSync(join(dir, 'sidecar.log')).size;
  assert.ok(size < 200 * 10, 'log should have been rotated');
});

test('overflow file deleted when keep=1 and second rotation happens', () => {
  const dir = makeTmpDir();
  // Very small maxBytes to force many rotations; keep=1 means only .1 survives
  const logger = createSidecarLogger({ dir, maxBytes: 60, keep: 1 });
  for (let i = 0; i < 50; i++) {
    logger.info(`x${i}`);
  }
  // .2 must NOT exist
  assert.ok(!existsSync(join(dir, 'sidecar.log.2')), 'sidecar.log.2 must be cleaned up when keep=1');
});

// ── Console mirror ─────────────────────────────────────────────────────

test('warn and error are mirrored to the injected console', () => {
  const dir = makeTmpDir();
  const calls = [];
  const fakeConsole = {
    log: () => {},
    warn: (...args) => calls.push({ level: 'warn', args }),
    error: (...args) => calls.push({ level: 'error', args }),
  };
  const logger = createSidecarLogger({ dir, console: fakeConsole });
  logger.info('silent'); // should NOT call console.warn/error
  logger.warn('important');
  logger.error('critical');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].level, 'warn');
  assert.equal(calls[1].level, 'error');
});

// ── Error resilience ───────────────────────────────────────────────────

test('throwing fs append does not propagate', () => {
  // Use a path that is a directory — writes to it will fail
  const badDir = makeTmpDir() + '/nonexistent/deep';
  const logger = createSidecarLogger({ dir: badDir });
  // Should not throw
  assert.doesNotThrow(() => logger.info('this will silently fail'));
});

test('circular-ref field does not propagate', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  const circular = {};
  circular.self = circular;
  assert.doesNotThrow(() => logger.info('circular', circular));
});

test('BigInt field does not propagate', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  assert.doesNotThrow(() => logger.warn('bigint', { n: 9_007_199_254_740_993n }));
});

test('throwing injected console does not propagate', () => {
  const dir = makeTmpDir();
  const throwingConsole = {
    warn: () => { throw new Error('console.warn broken'); },
    error: () => { throw new Error('console.error broken'); },
  };
  const logger = createSidecarLogger({ dir, console: throwingConsole });
  assert.doesNotThrow(() => logger.warn('will trigger console.warn'));
  assert.doesNotThrow(() => logger.error('will trigger console.error'));
});

// ── log() method (alias of info) ───────────────────────────────────────

test('returned logger has info, warn, error, and log methods', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  assert.equal(typeof logger.info, 'function', 'info must be callable');
  assert.equal(typeof logger.warn, 'function', 'warn must be callable');
  assert.equal(typeof logger.error, 'function', 'error must be callable');
  assert.equal(typeof logger.log, 'function', 'log must be callable');
});

test('log() writes at info level', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.log('via log method', { x: 1 });
  const content = readLog(dir);
  assert.ok(content, 'log file must exist');
  const parsed = JSON.parse(content.trim().split('\n')[0]);
  assert.equal(parsed.level, 'info');
  assert.equal(parsed.msg, 'via log method');
});

test('child logger also has log() method', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  const child = logger.child({ component: 'test' });
  assert.equal(typeof child.log, 'function', 'child.log must be callable');
  assert.doesNotThrow(() => child.log('child log call'));
});

// ── Integrity and bounded sink health ─────────────────────────────────
test('reserved fields cannot override record identity through child context', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir, now: () => 123 });
  logger.child({ at: -1, level: 'error', msg: 'spoof', component: 'test' })
    .info('actual', { at: 0, level: 'warn', msg: 'fake' });
  assert.deepEqual(JSON.parse(readLog(dir)), {
    at: 123, level: 'info', msg: 'actual', component: 'test',
  });
});

test('synthetic credentials are redacted from disk and console, including nested fields', () => {
  const dir = makeTmpDir();
  const seen = [];
  const logger = createSidecarLogger({ dir, console: { warn: (...a) => seen.push(a) } });
  logger.warn('Bearer synthetic-bearer-sample', {
    outer: { apiKey: 'synthetic-key-sample', access_token: 'synthetic-token-sample', LOCAL_API_TOKEN: 'synthetic-local-sample',
      sessionToken: 'synthetic-session-sample', idToken: 'synthetic-id-sample' },
    url: 'https://fake.example/path?api_key=synthetic-query-sample',
    detail: 'Authorization: Basic synthetic-basic-sample',
    nestedPair: ['context:x?', 'password', '=synthetic-nested-sample'].join(''),
    embeddedJson: '{"apiKey":"synthetic-json-sample"}',
    uri: 'wss://user:synthetic-userinfo-sample@fake.example/path',
    cookie: 'synthetic-cookie-sample',
  });
  const output = readLog(dir) + JSON.stringify(seen);
  for (const secret of ['bearer', 'key', 'token', 'query', 'basic', 'local', 'session', 'id', 'nested', 'json', 'userinfo', 'cookie']) {
    assert.ok(!output.includes('synthetic-' + secret + '-sample'), secret);
  }
  assert.match(output, /REDACTED/i);
  assert.equal(seen.length, 1);
});

test('a symlink destination is not modified and dropped writes are observable', () => {
  const dir = makeTmpDir();
  const victim = join(dir, 'victim');
  writeFileSync(victim, 'unchanged', { mode: 0o644 });
  symlinkSync(victim, join(dir, 'sidecar.log'));
  const logger = createSidecarLogger({ dir });
  logger.info('test');
  assert.equal(readFileSync(victim, 'utf8'), 'unchanged');
  assert.equal(logger.health().droppedRecords, 1);
  assert.equal(logger.health().status, 'degraded');
  unlinkSync(join(dir, 'sidecar.log'));
  logger.info('recovered');
  assert.equal(logger.health().status, 'healthy');
  assert.equal(logger.health().droppedRecords, 1);
});

test('hardlinked destination is rejected before mutation', () => {
  const dir = makeTmpDir();
  const victim = join(dir, 'victim');
  writeFileSync(victim, 'unchanged');
  linkSync(victim, join(dir, 'sidecar.log'));
  const logger = createSidecarLogger({ dir });
  logger.info('test');
  assert.equal(readFileSync(victim, 'utf8'), 'unchanged');
  assert.equal(logger.health().droppedRecords, 1);
});

test('replaced log is made private before subsequent writes', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  logger.info('first');
  const target = join(dir, 'sidecar.log');
  unlinkSync(target);
  writeFileSync(target, '', { mode: 0o644 });
  chmodSync(target, 0o644);
  logger.info('second');
  assert.equal(statSync(target).mode & 0o777, 0o600);
});

test('rotation obstruction fails closed rather than appending beyond the limit', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir, maxBytes: 200, keep: 1 });
  logger.info('x'.repeat(70));
  const before = readLog(dir);
  mkdirSync(join(dir, 'sidecar.log.1'));
  logger.info('y'.repeat(70));
  assert.equal(readLog(dir), before);
  assert.equal(logger.health().droppedRecords, 1);
});

test('oversized records stay bounded on disk and console, with valid JSON', () => {
  const dir = makeTmpDir();
  const seen = [];
  const logger = createSidecarLogger({ dir, maxBytes: 256, keep: 1, console: { warn: (...a) => seen.push(a) } });
  logger.warn('x'.repeat(20_000), { tooMuch: 'y'.repeat(20_000) });
  for (const name of readdirSync(dir)) {
    assert.ok(statSync(join(dir, name)).size <= 256);
    for (const line of readFileSync(join(dir, name), 'utf8').trim().split('\n').filter(Boolean)) JSON.parse(line);
  }
  assert.ok(JSON.stringify(seen).length < 512);
  assert.equal(logger.health().truncatedRecords, 1);
});

test('FIFO destination cannot stall the writer (Unix)', { skip: process.platform === 'win32' }, () => {
  const dir = makeTmpDir();
  execFileSync('/usr/bin/mkfifo', [join(dir, 'sidecar.log')]);
  // Run in a separate bounded subprocess: a blocking regression cannot hang the suite.
  const moduleUrl = new URL('../sidecar-logger.mjs', import.meta.url).href;
  const result = execFileSync(process.execPath, ['--input-type=module', '-e',
    'import {createSidecarLogger} from ' + JSON.stringify(moduleUrl) +
    '; const logger=createSidecarLogger({dir:' + JSON.stringify(dir) +
    '}); logger.info("probe"); console.log(logger.health().droppedRecords);'],
    { timeout: 3000, encoding: 'utf8' });
  assert.equal(result.trim(), '1');
});

test('unsafe writable destination directory is rejected before creating logs', () => {
  const dir = makeTmpDir();
  chmodSync(dir, 0o777);
  try {
    const logger = createSidecarLogger({ dir });
    logger.info('must not write');
    assert.equal(existsSync(join(dir, 'sidecar.log')), false);
    assert.equal(logger.health().droppedRecords, 1);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test('getters and toJSON never run while logging or mirroring structured fields', () => {
  const dir = makeTmpDir();
  let accessed = 0;
  const fields = { safe: 1, get unsafe() { accessed++; throw new Error('getter'); },
    toJSON() { accessed++; throw new Error('toJSON'); } };
  const seen = [];
  const logger = createSidecarLogger({ dir, console: { warn: (...a) => seen.push(a) } });
  assert.doesNotThrow(() => logger.child(fields).warn('safe log', fields));
  assert.equal(accessed, 0);
  assert.equal(JSON.parse(readLog(dir)).safe, 1);
  assert.equal(seen.length, 1);
});

test('an unavailable sink reports one safe warning per degraded period, including info loss', () => {
  const dir = makeTmpDir();
  const victim = join(dir, 'victim');
  writeFileSync(victim, 'unchanged');
  symlinkSync(victim, join(dir, 'sidecar.log'));
  const seen = [];
  const logger = createSidecarLogger({ dir, console: { warn: (...a) => seen.push(a), error: (...a) => seen.push(a) } });
  logger.info('Bearer synthetic-ignored-sample');
  logger.info('again');
  assert.equal(seen.length, 1);
  assert.match(JSON.stringify(seen), /diagnostic file logging degraded/);
  assert.ok(!JSON.stringify(seen).includes('synthetic-ignored-sample'));
  assert.equal(logger.health().droppedRecords, 2);
  unlinkSync(join(dir, 'sidecar.log'));
  logger.info('recovered');
  assert.equal(logger.health().status, 'healthy');
  unlinkSync(join(dir, 'sidecar.log'));
  symlinkSync(victim, join(dir, 'sidecar.log'));
  logger.info('third failure');
  assert.equal(seen.length, 2);
});

test('encoding errors mirror only safe context and keep health observable', () => {
  const dir = makeTmpDir();
  const seen = [];
  const logger = createSidecarLogger({ dir, now: () => { throw new Error('synthetic-throw-sample'); },
    console: { warn: (...a) => seen.push(a), error: (...a) => seen.push(a) } });
  assert.doesNotThrow(() => logger.error('Bearer synthetic-bad-sample'));
  assert.equal(logger.health().lastError, 'record_encode_failed');
  assert.equal(logger.health().droppedRecords, 1);
  assert.equal(seen.length, 2);
  assert.ok(!JSON.stringify(seen).includes('synthetic-throw-sample'));
  assert.ok(!JSON.stringify(seen).includes('synthetic-bad-sample'));
});

test('Date and repeated Error values retain safe useful context', () => {
  const dir = makeTmpDir();
  const logger = createSidecarLogger({ dir });
  const error = new Error('failure');
  logger.info('context', { date: new Date(0), one: error, two: error });
  const result = JSON.parse(readLog(dir));
  assert.equal(result.date, '1970-01-01T00:00:00.000Z');
  assert.equal(result.one, 'failure');
  assert.equal(result.two, 'failure');
});
