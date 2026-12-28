import './helpers/loopback-only.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { assertHostedLinux, graphRequire, ownedRuntimeFixture, runtimeMutations, tapCounts, websocketExchange } from './helpers/dependency-runtime-fixture.mjs';

test('native contracts refuse local and self-hosted execution before dependency imports', () => {
  const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  assert.doesNotThrow(() => assertHostedLinux(hosted, 'linux'));
  for (const [env, platform] of [[{}, 'linux'], [hosted, 'darwin'], [{ ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' }, 'linux']]) {
    assert.throws(() => assertHostedLinux(env, platform), /disposable hosted Linux/);
  }
  const result = spawnSync(process.execPath, ['--test', 'tests/dependency-runtime/cb-control.test.mjs'], {
    env: { PATH: process.env.PATH, GITHUB_ACTIONS: 'false' }, encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /disposable hosted Linux/);
  assert.doesNotMatch(result.stdout + result.stderr, /Cannot find module|ERR_MODULE_NOT_FOUND/);
});

test('owned fixture removes inherited credentials and restores environment and files', () => {
  const saved = { ...process.env };
  const callbacks = [];
  process.env.CB_CONTROL_DIR = '/unowned/fixture-do-not-open';
  process.env.OPENAI_API_KEY = 'dummy-fixture-do-not-inherit';
  process.env.NODE_OPTIONS = '--trace-warnings';
  try {
    const fixture = ownedRuntimeFixture({ after: (fn) => callbacks.push(fn) });
    assert.equal(process.env.HOME, fixture.home);
    assert.equal(process.env.CB_CONTROL_DIR, join(fixture.root, 'cb-control'));
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.equal(process.env.NODE_OPTIONS, undefined);
    writeFileSync(join(fixture.home, 'fixture-owned'), 'temporary');
    callbacks[0]();
    assert.equal(existsSync(fixture.root), false);
    assert.equal(process.env.CB_CONTROL_DIR, '/unowned/fixture-do-not-open');
  } finally {
    for (const fn of callbacks) fn();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test('graph loader rejects ambient dependency fallback and lock-version mismatch', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cb-runtime-require-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'scripts/package.json'), '{"dependencies":{"ws":"1.0.0"}}');
  writeFileSync(join(root, 'scripts/package-lock.json'), '{"packages":{"node_modules/ws":{"version":"1.0.0"}}}');
  const putPackage = (dir, version) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ws', version, main: 'index.cjs' }));
    writeFileSync(join(dir, 'index.cjs'), 'module.exports = "owned fixture dependency";');
  };
  putPackage(join(root, 'node_modules/ws'), '1.0.0');
  assert.throws(() => graphRequire('scripts', root)('ws'), /installed graph/);
  putPackage(join(root, 'scripts/node_modules/ws'), '2.0.0');
  assert.throws(() => graphRequire('scripts', root)('ws'), /lockfile version/);
  putPackage(join(root, 'scripts/node_modules/ws'), '1.0.0');
  assert.equal(graphRequire('scripts', root)('ws'), 'owned fixture dependency');
  assert.throws(() => graphRequire('../scripts', root), /Unknown runtime graph/);
  assert.throws(() => graphRequire('constructor', root), /Unknown runtime graph/);
  assert.throws(() => graphRequire('__proto__', root), /Unknown runtime graph/);
  const escaping = join(root, 'escaping');
  mkdirSync(join(escaping, 'scripts'), { recursive: true });
  for (const file of ['package.json', 'package-lock.json']) {
    writeFileSync(join(escaping, 'scripts', file), readFileSync(join(root, 'scripts', file)));
  }
  putPackage(join(escaping, 'node_modules/ws'), '1.0.0');
  putPackage(join(escaping, 'scripts/node_modules/ws'), '1.0.0');
  writeFileSync(join(escaping, 'scripts/node_modules/ws/package.json'), JSON.stringify({ name: 'ws', version: '1.0.0', main: '../../../node_modules/ws/index.cjs' }));
  assert.throws(() => graphRequire('scripts', escaping)('ws'), /escaped its installed graph/);
});

test('common websocket helper completes a real owned exchange using the root graph', { timeout: 6000 }, async (t) => {
  const ws = await import('ws');
  assert.equal(await websocketExchange(t, ws, 'root-helper-fixture'), 'root-helper-fixture');
});

test('mutation oracle rejects empty, skipped, cancelled and truncated execution', () => {
  assert.deepEqual(tapCounts('# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n'), { tests: 2, pass: 2, fail: 0 });
  for (const text of ['', '# pass 2\n# fail 0\n', '# tests 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n', '# tests 2\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n']) {
    assert.throws(() => tapCounts(text), /complete positive TAP/);
  }
  for (const field of ['cancelled', 'skipped', 'todo']) {
    const text = '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
    assert.throws(() => tapCounts(text.replace(`# ${field} 0`, `# ${field} 1`)), /complete positive TAP/);
  }
});

test('mutation subprocess executes real TAP cases outside the parent test context', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cb-runtime-nested-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = readFileSync(new URL('../scripts/dependency-runtime-mutations.mjs', import.meta.url), 'utf8');
  const runSource = source.match(/  const run = \(\) => \{[\s\S]+?\n  \};/)?.[0];
  assert.ok(runSource, 'execute the actual mutation harness subprocess closure');
  const relative = 'inert.test.mjs';
  const run = runInNewContext(`${runSource}\nrun`, {
    assert, spawnSync, tapCounts, runtimeRepo: root, relative,
    process: { execPath: process.execPath, env: { PATH: process.env.PATH, NODE_TEST_CONTEXT: 'child-v8', CB_DEPENDENCY_GRAPH: 'fixture' } },
  });
  const writeFixture = expected => writeFileSync(join(root, relative),
    `import test from 'node:test'; import assert from 'node:assert/strict'; test('inert runtime case', () => assert.equal(process.env.CB_DEPENDENCY_GRAPH, ${JSON.stringify(expected)}));\n`);
  writeFixture('fixture');
  const baseline = run();
  assert.equal(baseline.status, 0, baseline.stderr);
  assert.deepEqual(baseline.counts, { tests: 1, pass: 1, fail: 0 });
  assert.doesNotMatch(baseline.stderr, /recursively|skipping running files/);
  writeFixture('changed-fixture-observation');
  const red = run();
  assert.equal(red.status, 1);
  assert.deepEqual(red.counts, { tests: 1, pass: 0, fail: 1 });
  assert.match(red.stdout, /ERR_ASSERTION/);
});

test('actual runtime entrypoints retain loopback guard and are absent from broad npm aliases', () => {
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts;
  assert.equal(scripts['test:dependency-runtime-contracts'], 'node --test tests/dependency-runtime-contracts.test.mjs');
  for (const command of Object.values(scripts)) assert.doesNotMatch(command, /tests\/dependency-runtime\/(?:scripts|cb-control)\.test\.mjs/);
  for (const file of ['scripts', 'cb-control']) {
    const source = readFileSync(new URL(`./dependency-runtime/${file}.test.mjs`, import.meta.url), 'utf8');
    assert.match(source, /import '\.\.\/helpers\/loopback-only\.mjs'/);
    assert.match(source, /ownedRuntimeFixture\(t\)/);
    assert.match(source, new RegExp(`graphRequire\\('${file}'\\)`));
  }
});

test('hosted mutations change each dependency observation exactly once', () => {
  for (const graph of ['scripts', 'cb-control']) {
    const source = readFileSync(new URL(`./dependency-runtime/${graph}.test.mjs`, import.meta.url), 'utf8');
    const mutations = runtimeMutations(graph);
    assert.equal(mutations.length, graph === 'scripts' ? 2 : 3);
    for (const mutation of mutations) {
      assert.equal(source.split(mutation.before).length, 2);
      assert.notEqual(mutation.after, mutation.before);
      assert.equal(source.includes(mutation.after), false);
      assert.doesNotMatch(mutation.before, /assert\./);
    }
  }
  assert.throws(() => runtimeMutations('../scripts'), /Unknown runtime mutation graph/);
});

test('retired Telegram chain is absent from both audited dependency graphs', () => {
  for (const root of ['..', '../scripts']) {
    const manifest = JSON.parse(readFileSync(new URL(root + '/package.json', import.meta.url)));
    const lock = JSON.parse(readFileSync(new URL(root + '/package-lock.json', import.meta.url)));
    for (const name of ['telegram', 'htmlparser2', 'domutils']) {
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        assert.equal(Object.hasOwn(manifest[field] ?? {}, name), false, root + ': ' + name);
        assert.equal(Object.hasOwn(lock.packages[''][field] ?? {}, name), false, root + ': ' + name);
      }
      assert.equal(Object.keys(lock.packages).some(key => key.split('/').at(-1) === name), false, root + ': ' + name);
    }
  }
});

test('retired Telegram authentication entrypoint refuses before imports or credential access', () => {
  const source = readFileSync(new URL('../scripts/telegram/session-auth.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(?:import|require)\s*[(\s{]/);
  const errors = [];
  const process = {
    get env() { throw Error('unexpected credential read'); },
    exitCode: null,
  };
  runInNewContext(source, { console: { error: message => errors.push(message) }, process }, {
    timeout: 1000, contextCodeGeneration: { strings: false, wasm: false },
  });
  assert.equal(process.exitCode, 1);
  assert.deepEqual(errors, ['Telegram integration temporarily unavailable (dependency security).']);
});

test('retired Telegram relay only offers truthful disabled responses without any provider loading', () => {
  const source = readFileSync(new URL('../scripts/ais-relay.cjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(?:import|require)\s*\(\s*['"]telegram(?:\/[^'"]*)?['"]\s*\)/);
  assert.doesNotMatch(source, /\bTELEGRAM_(?!UNAVAILABLE_REASON\b)|telegramState|telegramPollInFlight|telegramPollStartedAt|telegramPermanentlyDisabled|StringSession|TelegramClient|loadTelegramChannels|pollTelegramOnce|startTelegramPollLoop|initTelegramClientIfNeeded|guardedTelegramPoll|normalizeTelegramMessage/);
  const reason = source.match(/^const TELEGRAM_UNAVAILABLE_REASON = '([^']+)';$/m)?.[1];
  assert.equal(reason, 'Telegram integration temporarily unavailable (dependency security).');
  const diagnostic = source.match(/^ telegram: \{\n([\s\S]*?)^ \},$/m)?.[1];
  assert.ok(diagnostic);
  const diagnosticJson = runInNewContext('JSON.stringify({' + diagnostic + '})', {
    TELEGRAM_UNAVAILABLE_REASON: reason,
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  assert.deepEqual(JSON.parse(diagnosticJson), {
    enabled: false, channels: 0, items: 0, lastPollAt: null,
    hasError: true, lastError: reason, pollInFlight: false, pollInFlightSince: null,
  });
  const marker = "  } else if (pathname === '/telegram' || pathname.startsWith('/telegram/')) {";
  const followingMarker = "  } else if (pathname.startsWith('/rss')) {";
  const start = source.indexOf(marker);
  const end = source.indexOf(followingMarker, start + marker.length);
  assert.ok(start >= 0 && end > start);
  const responses = [];
  const req = { url: '/telegram/feed?limit=200' };
  runInNewContext(source.slice(start + marker.length, end), {
    req, res: {}, TELEGRAM_UNAVAILABLE_REASON: reason,
    sendCompressed: (_req, _res, status, headers, body) => {
      responses.push({ status, cache: headers['Cache-Control'], cdnCache: headers['CDN-Cache-Control'], body: JSON.parse(body) });
    },
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  assert.deepEqual(responses, [{
    status: 200, cache: 'no-store', cdnCache: 'no-store', body: {
      source: 'telegram', earlySignal: false, enabled: false, count: 0,
      updatedAt: null, items: [], unavailableReason: reason,
    },
  }]);
});

// Execute only the selected module in a capability-free synthetic context, never
// the relay server, browser, external providers, or real credential storage.
function retiredModule(file, injected = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require: request => { throw new Error('unexpected module access: ' + request); },
    fetch: () => { throw new Error('unexpected network access'); },
    process: { get env() { throw new Error('unexpected configuration access'); } },
    ...injected,
  }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
  return exports;
}

test('retired Telegram web API never reads relay configuration or contacts an older relay', async () => {
  const cors = { 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
  const { default: handler } = retiredModule('../api/telegram-feed.js', {
    require: request => {
      assert.equal(request, './_cors.js');
      return { getCorsHeaders: () => cors, isDisallowedOrigin: req => req.disallowed };
    },
    Response,
  });
  const request = { method: 'GET', url: 'https://example.invalid/api/telegram-feed?limit=200' };
  const res = await handler(request);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
  assert.deepEqual(await res.json(), {
    source: 'telegram', earlySignal: false, enabled: false, count: 0,
    updatedAt: null, items: [], unavailableReason: 'Telegram integration temporarily unavailable (dependency security).',
  });
  assert.equal((await handler({ ...request, method: 'OPTIONS' })).status, 204);
  assert.equal((await handler({ ...request, disallowed: true })).status, 403);
});

test('retired Telegram direct client never loads provider or aliases cached response data', async () => {
  const { fetchTelegramFeed } = retiredModule('../src/services/telegram-intel.ts');
  const initial = await fetchTelegramFeed();
  assert.equal(initial.enabled, false);
  assert.equal(initial.earlySignal, false);
  assert.equal(initial.unavailableReason, 'Telegram integration temporarily unavailable (dependency security).');
  assert.equal(initial.count, 0);
  initial.items.push({ id: 'synthetic stale response' });
  initial.enabled = true;
  const subsequent = JSON.parse(JSON.stringify(await fetchTelegramFeed(200)));
  assert.deepEqual(subsequent, {
    source: 'telegram', earlySignal: false, enabled: false, count: 0,
    updatedAt: null, items: [], unavailableReason: 'Telegram integration temporarily unavailable (dependency security).',
  });
});

test('retired Telegram panel never displays stale enabled data or creates filter actions', () => {
  class Panel {
    constructor(options) { this.options = options; this.content = {}; }
    setCount(count) { this.count = count; }
  }
  const { TelegramIntelPanel } = retiredModule('../src/components/TelegramIntelPanel.ts', {
    require: request => {
      if (request === './Panel') return { Panel };
      if (request === '@/services/i18n') return { t: key => key };
      if (request === '@/utils/dom-utils') return {
        h: (tag, props, text) => ({ tag, props, text }),
        replaceChildren: (target, child) => { target.child = child; },
      };
      throw new Error('unexpected module access: ' + request);
    },
  });
  const panel = new TelegramIntelPanel();
  assert.equal(panel.options.id, 'telegram-intel');
  assert.equal(panel.options.infoTooltip, 'components.telegramIntel.disabled');
  assert.equal(panel.options.trackActivity, false);
  assert.equal(panel.count, 0);
  const disabled = 'components.telegramIntel.disabled';
  assert.equal(panel.content.child.text, disabled);
  panel.setData({ enabled: true, count: 1, items: [{ text: 'synthetic stale item' }] });
  assert.equal(panel.count, 0);
  assert.equal(panel.content.child.text, disabled);
});
