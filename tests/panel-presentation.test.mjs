import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { Window } from 'happy-dom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = 1793966400000;
const compiledModules = new Map();

// Compile whole modules; only unrelated platform/acquisition boundaries are replaced.
function harness(t, { hidden = false, io = true, populated = false, summary } = {}) {
  const win = new Window({ url: 'http://localhost/' });
  const timers = new Map();
  const observers = [];
  const forbiddenCalls = [];
  let nextTimer = 1;
  let now = NOW;
  Object.defineProperty(win.document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
  const schedule = (fn, ms, interval = false) => {
    const id = nextTimer++;
    timers.set(id, { fn, ms, interval });
    return id;
  };
  const interval = (fn, ms) => schedule(fn, ms, true);
  const cancel = (id) => timers.delete(id);
  win.setInterval = interval;
  win.clearInterval = cancel;
  class Observer {
    constructor(callback, options) { this.callback = callback; this.options = options; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.disconnected = true; }
    emit(isIntersecting) { this.callback([{ target: this.element, isIntersecting }]); }
  }
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const forbidden = (name) => () => {
    forbiddenCalls.push(name);
    throw new Error(`Forbidden presentation dependency: ${name}`);
  };
  win.fetch = forbidden('window.fetch');
  const globals = {
    window: win, document: win.document, Node: win.Node, HTMLElement: win.HTMLElement,
    Element: win.Element, Event: win.Event, CustomEvent: win.CustomEvent,
    AbortController: win.AbortController, localStorage: win.localStorage,
    getComputedStyle: win.getComputedStyle.bind(win), console, Date: ClockDate,
    TextDecoder, fetch: summary?.fetch ?? forbidden('fetch'), Notification: forbidden('Notification'),
    setInterval: interval, clearInterval: cancel,
    setTimeout: (fn, ms) => schedule(fn, ms), clearTimeout: cancel,
    requestAnimationFrame: (fn) => schedule(fn, 0), cancelAnimationFrame: cancel,
    ...(io ? { IntersectionObserver: Observer } : {}),
  };
  const registry = new Proxy({}, { get: () => () => {} });
  const stubs = {
    'src/services/runtime.ts': { isDesktopRuntime: () => false, getApiBaseUrl: () => '' },
    'src/services/runtime-config.ts': { isFeatureAvailable: () => true },
    'src/services/tauri-bridge.ts': { invokeTauri: forbidden('native') },
    'src/services/i18n.ts': { t: (key) => key },
    'src/utils/index.ts': { safeSetItem: (...args) => win.localStorage.setItem(...args) },
    'src/services/analytics.ts': { trackPanelResized: () => {} },
    'src/services/summarization.ts': { generateSummary: summary?.generate ?? forbidden('generation') },
    'src/services/diagnostics/diagnostics-state.ts': { getPanelHealthRegistry: () => registry },
    'src/services/intelligence/observation-adapters.ts': { getDefaultRegistry: forbidden('ingestion adapter') },
    'src/services/proximity-filter.ts': { haversineKm: forbidden('geographic computation') },
    'src/services/intelligence/domain-dependency.ts': {
      getDomainDependencyGraph: () => new Proxy({}, { get: (_, name) => forbidden(`dependency graph ${String(name)}`) }),
    },
    'src/services/economic.ts': { getTechReadinessRankings: forbidden('rankings') },
    'src/services/correlation/learned-rules.ts': { LEARNED_RULE_PREFIX: 'learned:' },
  };
  const modules = new Map();
  function load(file) {
    if (file === 'src/utils.ts') file = 'src/utils/index.ts';
    if (stubs[file]) return stubs[file];
    if (modules.has(file)) return modules.get(file);
    if (!compiledModules.has(file)) {
      compiledModules.set(file, ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText);
    }
    const exports = {};
    modules.set(file, exports);
    vm.runInNewContext(compiledModules.get(file), { ...globals, exports, require: (id) => {
      assert.ok(id.startsWith('@/') || id.startsWith('.'), `unexpected dependency ${id}`);
      let resolved = id.startsWith('@/') ? `src/${id.slice(2)}` : path.posix.normalize(path.posix.join(path.posix.dirname(file), id));
      if (!resolved.endsWith('.ts')) resolved += '.ts';
      return load(resolved);
    } }, { filename: file });
    return exports;
  }
  const observations = Array.from({ length: 1000 }, (_, i) => ({
    id: `obs-${i}`, domain: ['earthquake', 'tsunami', 'weather', 'infrastructure'][i % 4],
    title: `Fixture observation ${i}`, timestamp: now - i * 60000,
    severity: 'HIGH', tags: [], sourceId: 'fixture',
  }));
  if (populated) {
    win.localStorage.setItem('wm-alert-fatigue', JSON.stringify({ alerts: Array.from({ length: 1000 }, (_, i) => ({
      id: `alert-${i}`, domain: ['weather', 'cyber', 'conflict', 'health'][i % 4],
      severity: 40 + i % 60, timestamp: now - i * 7200, acknowledged: i % 3 === 0,
    })) }));
    win.localStorage.setItem('wm-causal-chains', JSON.stringify({ chains: Array.from({ length: 100 }, (_, i) => ({
      id: `chain-${i}`, rootCause: observations[i * 5], leafEffects: [observations[i * 5 + 4]],
      links: Array.from({ length: 4 }, (_, j) => ({
        causeId: observations[i * 5 + j].id, effectId: observations[i * 5 + j + 1].id,
        mechanism: 'fixture link', confidence: 0.7, delayHours: 1, evidenceObservationIds: [],
      })), overallConfidence: 0.7, longestPath: 4, situationId: null, builtAt: now - i * 60000,
    })) }));
    load('src/services/intelligence/observation-store.ts').ingest(observations);
    const store = load('src/services/intelligence/correlation-store.ts').getCorrelationStore();
    for (let i = 0; i < 500; i++) store.add({
      ruleId: `rule-${i}`, eventA: observations[i], eventB: observations[i + 500],
      detectedAt: new ClockDate(now - i * 60000), confidence: 0.7, edgeType: 'causal-candidate',
      confidenceDetail: { factors: { base: 0.7, reliability: 1.2, regime: 1.1 }, explanation: 'Seeded fixture' },
    });
  }
  const chainBuilder = load('src/services/intelligence/causal-chain.ts').getCausalChainBuilder();
  chainBuilder.buildChain = forbidden('correlation production');
  chainBuilder.buildChainForSituation = forbidden('situation correlation production');
  const Panel = load('src/components/Panel.ts').Panel;
  const panels = [];
  function mount(Subject = Panel, options = { id: 'presentation-probe', title: 'Probe', presentationRefreshPolicy: 'visible-only' }) {
    const panel = new Subject(options);
    panels.push(panel);
    win.document.body.append(panel.getElement());
    return panel;
  }
  function settle() {
    for (let pass = 0; pass < 10; pass++) {
      const ready = [...timers].filter(([, timer]) => !timer.interval && timer.ms < 1000);
      if (!ready.length) return;
      for (const [id, timer] of ready) if (timers.delete(id)) timer.fn();
    }
    assert.fail('presentation timers failed to settle');
  }
  t.after(() => {
    for (const panel of panels) panel.destroy();
    Panel.stopHeartbeatTicker();
    win.happyDOM.abort();
    assert.deepEqual(forbiddenCalls, [], 'presentation must not acquire, score, notify, or call native services');
  });
  return {
    Panel, mount, load, timers, observers, win, settle, observations, ClockDate,
    advance: (ms) => { now += ms; },
    visibility: (value, dispatch = true) => {
      hidden = value;
      if (dispatch) win.document.dispatchEvent(new win.Event('visibilitychange'));
    },
  };
}

function spy(object, key) {
  const original = object[key];
  const calls = [];
  object[key] = function (...args) { calls.push(args); return original.apply(this, args); };
  return calls;
}

function candidate(t, name, options = {}) {
  const h = harness(t, { populated: true, ...options });
  const Subject = h.load(`src/components/${name}.ts`)[name];
  const builds = spy(Subject.prototype, 'buildHtml');
  const freshness = spy(h.Panel.prototype, 'markFresh');
  const reads = name === 'AlertFatigueDashboardPanel'
    ? ['getFatigueReport', 'getAlertRate', 'getAllAlerts'].map((key) =>
      spy(h.load('src/services/intelligence/alert-fatigue-detector.ts').AlertFatigueDetector.getInstance(), key))
    : [spy(h.load('src/services/intelligence/observation-store.ts'), 'query'),
      spy(h.load('src/services/intelligence/causal-chain.ts').getCausalChainBuilder(), 'getChains'),
      spy(h.load('src/services/intelligence/correlation-store.ts').getCorrelationStore(), 'getRecent')];
  const panel = h.mount(Subject);
  h.settle();
  const timer = [...h.timers.values()].find((value) => value.interval && value.ms === 30000);
  assert.ok(timer, 'candidate must retain its 30-second timer');
  return { ...h, panel, timer, builds, reads, freshness, io: h.observers.at(-1) };
}

function repeat(timer, count = 200) { for (let i = 0; i < count; i++) timer.fn(); }

for (const name of ['AlertFatigueDashboardPanel', 'CorrelationMapPanel']) {
  test(`${name}: constructor remains direct, including initially hidden documents`, (t) => {
    const h = candidate(t, name, { hidden: true });
    assert.equal(h.builds.length, 1, 'constructor must compute its initial presentation');
    for (const reads of h.reads) assert.equal(reads.length, 1);
    assert.ok(h.panel.getContentElement().querySelector(name === 'AlertFatigueDashboardPanel' ? '.afp-dashboard' : '.cm2-pair'),
      'direct constructor must retain initial content');
    repeat(h.timer);
    assert.equal(h.builds.length, 1, 'initial hidden document must suppress periodic computation');
    h.io.emit(true);
    assert.equal(h.builds.length, 1, 'IO while backgrounded cannot drain');
    h.visibility(false);
    assert.equal(h.builds.length, 2, 'foreground must drain once without another IO event');
  });

  test(`${name}: 200 visible callbacks compute 200 times, invisible stages compute zero and resume once`, (t) => {
    const h = candidate(t, name);
    h.io.emit(true);
    const initial = h.builds.length;
    repeat(h.timer);
    assert.equal(h.builds.length - initial, 200);
    for (const reads of h.reads) assert.equal(reads.length, 201);
    for (const [label, hide, show] of [
      ['offscreen', () => h.io.emit(false), () => h.io.emit(true)],
      ['background', () => h.visibility(true), () => h.visibility(false)],
      ['disabled before IO', () => h.panel.hide(), () => h.panel.show()],
    ]) {
      hide();
      const before = h.builds.length;
      const beforeReads = h.reads.map((reads) => reads.length);
      const beforeFreshness = h.freshness.length;
      repeat(h.timer);
      assert.equal(h.builds.length, before, `${label} must not build HTML`);
      h.reads.forEach((reads, i) => assert.equal(reads.length, beforeReads[i], `${label} must not read stores`));
      assert.equal(h.freshness.length, beforeFreshness, `${label} must not claim freshness`);
      show();
      assert.equal(h.builds.length, before + 1, `${label} resume must drain exactly one refresh`);
      show();
      assert.equal(h.builds.length, before + 1, 'duplicate resume must not replay');
    }
  });

  test(`${name}: destruction clears interval and rejects captured late timer and observer callbacks`, (t) => {
    const h = candidate(t, name);
    h.io.emit(false);
    h.timer.fn();
    const before = h.builds.length;
    h.panel.destroy();
    assert.equal([...h.timers.values()].filter((timer) => timer.interval).length, 0);
    assert.equal(h.io.disconnected, true);
    h.timer.fn();
    h.io.emit(true);
    h.panel.show();
    h.visibility(false);
    assert.equal(h.builds.length, before, 'destroyed panel must not execute captured or pending work');
  });
}

function readiness(t) {
  const h = harness(t);
  const first = Promise.withResolvers();
  const score = {
    country: 'GBR', countryName: 'Fixture', rank: 1, score: 65,
    components: { internet: 70, mobile: 50, broadband: 60, rdSpend: 80 },
  };
  const rankings = t.mock.fn(async () => [score]);
  rankings.mock.mockImplementationOnce(() => first.promise);
  h.load('src/services/economic.ts').getTechReadinessRankings = rankings;
  const { createPanelHealthRegistry } = h.load('src/services/diagnostics/panel-health-registry.ts');
  const registry = createPanelHealthRegistry({ now: () => h.ClockDate.now() });
  h.load('src/services/diagnostics/diagnostics-state.ts').getPanelHealthRegistry = () => registry;
  const health = () => registry.get('tech-readiness');
  const panel = h.mount(h.load('src/components/TechReadinessPanel.ts').TechReadinessPanel);
  const root = panel.getElement();
  const fresh = spy(panel, 'markFresh');
  const io = h.observers[0];
  return { h, first, score, rankings, health, panel, root, fresh, io };
}

test('Tech Readiness: an expired ranking count clears while refreshing and stays clear after failure', async t => {
  const { h, first, score, rankings, panel, root, io } = readiness(t);
  io.emit(true);
  const old = panel.refresh();
  first.resolve([score]);
  await old;
  h.settle();
  const count = () => root.querySelector('.panel-count')?.textContent;
  assert.equal(count(), '1');
  h.advance(6 * 60 * 60 * 1000);
  const next = Promise.withResolvers();
  rankings.mock.mockImplementationOnce(() => next.promise);
  const pending = panel.refresh();
  h.settle();
  const progressCount = count();
  next.reject(new Error('Synthetic unavailable'));
  await pending;
  h.settle();
  assert.equal(root.querySelector('.error-message')?.textContent, 'common.failedTechReadiness');
  assert.deepEqual([progressCount, count()], ['0', '0']);
});

test('Tech Readiness: a previous offscreen result cannot replace an error six hours later', async t => {
  const { h, first, score, rankings, health, panel, root, fresh, io } = readiness(t);
  io.emit(false);
  const old = panel.refresh();
  first.resolve([score]);
  await old;
  h.settle();
  assert.ok(!root.querySelector('.readiness-name'));
  h.advance(6 * 60 * 60 * 1000);
  rankings.mock.mockImplementationOnce(async () => []);
  await panel.refresh();
  io.emit(true);
  h.settle();
  assert.equal(root.querySelector('.error-message')?.textContent, 'common.noDataAvailable');
  assert.ok(!root.querySelector('.readiness-name'));
  assert.equal(fresh.length, 0);
  assert.equal(health().lastError, 'common.noDataAvailable');
});

for (const outcome of ['success', 'reject']) {
  test(`Tech Readiness: late ${outcome} after destruction cannot update a retired panel`, async t => {
    const { h, first, panel, score, rankings } = readiness(t);
    const errors = spy(panel, 'showError');
    const pending = panel.refresh();
    const counts = spy(panel, 'setCount');
    const signal = panel.signal;
    panel.destroy();
    assert.equal(signal.aborted, true);
    if (outcome === 'success') first.resolve([score]);
    else first.reject(new Error('Synthetic late error'));
    await pending;
    h.settle();
    assert.equal(errors.length, 0);
    assert.equal(counts.length, 0);
    await panel.refresh();
    assert.equal(rankings.mock.callCount(), 1);
  });
}

for (const stage of ['fast', 'slow', 'offscreen']) {
  for (const outcome of ['empty', 'reject']) {
    test(`Tech Readiness: ${stage} ${outcome} survives pending progress and permits retry`, async t => {
      const { h, first, score, rankings, health, panel, root, fresh, io } = readiness(t);
      io.emit(stage !== 'offscreen');
      const pending = panel.refresh();
      await panel.refresh();
      assert.equal(rankings.mock.callCount(), 1, 'coalesce concurrent requests');
      if (stage === 'slow') {
        h.settle();
        assert.equal(root.querySelector('.tech-fetch-title')?.textContent, 'components.techReadiness.fetchingData');
        assert.equal(root.querySelectorAll('.tech-indicator-item').length, 4);
        assert.equal(health().lastDataUpdateAt, undefined);
        assert.notEqual(health().status, 'healthy');
        assert.equal(fresh.length, 0);
      }

      if (outcome === 'empty') first.resolve([]);
      else first.reject(new Error('Synthetic unavailable'));
      await pending;
      const expected = outcome === 'empty' ? 'common.noDataAvailable' : 'common.failedTechReadiness';
      assert.equal(root.querySelector('.error-message')?.textContent, expected);
      if (stage === 'offscreen') io.emit(true);
      h.settle();
      assert.equal(root.querySelector('.error-message')?.textContent, expected);
      assert.ok(!root.querySelector('.tech-fetch-progress'));
      assert.equal(health().lastError, expected);
      assert.equal(health().status, 'failing');
      assert.equal(health().lastDataUpdateAt, undefined);
      assert.equal(fresh.length, 0);

      await panel.refresh();
      h.settle();
      assert.equal(root.querySelector('.readiness-name')?.textContent, score.countryName);
      assert.equal(root.querySelector('.panel-count')?.textContent, '1');
      assert.equal(health().status, 'healthy');
      assert.equal(health().lastError, undefined);
      assert.equal(health().lastDataUpdateAt, NOW);
      assert.equal(fresh.length, 1);
      h.advance(6 * 60 * 60 * 1000 - 1);
      await panel.refresh();
      assert.equal(rankings.mock.callCount(), 2);
      h.advance(1);
      await panel.refresh();
      h.settle();
      assert.equal(rankings.mock.callCount(), 3);
      assert.equal(fresh.length, 2);
      assert.equal(health().lastDataUpdateAt, NOW + 6 * 60 * 60 * 1000);
      assert.equal(root.querySelector('.readiness-name')?.textContent, score.countryName);
    });
  }
}

test('opt-in waits for first IO result, keeps only latest callback, and drains once on first true delivery', (t) => {
  const h = harness(t);
  const panel = h.mount();
  const calls = [];
  panel.renderWhenVisible(() => calls.push('old'));
  panel.renderWhenVisible(() => calls.push('latest'));
  assert.deepEqual(calls, [], 'optimistic intersection must not run work before observation');
  assert.equal(h.observers[0].options.rootMargin, '200px 0px');
  h.observers[0].emit(true);
  h.observers[0].emit(true);
  assert.deepEqual(calls, ['latest']);
});

test('hidden IO waits for foreground and offscreen foreground waits for intersection', (t) => {
  const h = harness(t);
  const panel = h.mount();
  const io = h.observers[0];
  let calls = 0;
  io.emit(false);
  h.visibility(true);
  panel.renderWhenVisible(() => calls++);
  io.emit(true);
  assert.equal(calls, 0, 'background IO must not run presentation');
  h.visibility(false);
  assert.equal(calls, 1, 'foreground drains with no fresh IO');
  io.emit(false);
  h.visibility(true);
  panel.renderWhenVisible(() => calls++);
  h.visibility(false);
  assert.equal(calls, 1, 'foreground cannot drain an offscreen panel');
  io.emit(true);
  assert.equal(calls, 2);
});

test('disable before IO is immediate; show uses the last observation and current document visibility', (t) => {
  const h = harness(t);
  const panel = h.mount();
  const io = h.observers[0];
  let calls = 0;
  io.emit(true);
  panel.hide();
  panel.renderWhenVisible(() => calls++);
  io.emit(true);
  assert.equal(calls, 0, 'hidden class suppresses stale true IO');
  panel.show();
  panel.show();
  assert.equal(calls, 1);
  io.emit(false);
  panel.hide();
  panel.renderWhenVisible(() => calls++);
  panel.show();
  assert.equal(calls, 1, 'show cannot override last offscreen observation');
  h.visibility(true);
  io.emit(true);
  panel.hide();
  panel.show();
  assert.equal(calls, 1, 'show cannot override background document');
  h.visibility(false);
  assert.equal(calls, 2);
});

test('no-IO fallback still observes document and explicit visibility, including initial hidden state', (t) => {
  const h = harness(t, { io: false, hidden: true });
  const panel = h.mount();
  const calls = [];
  panel.renderWhenVisible(() => calls.push('initial'));
  assert.deepEqual(calls, []);
  h.visibility(false);
  assert.deepEqual(calls, ['initial']);
  panel.hide();
  panel.renderWhenVisible(() => calls.push('disabled'));
  assert.deepEqual(calls, ['initial']);
  panel.show();
  panel.renderWhenVisible(() => calls.push('visible'));
  assert.deepEqual(calls, ['initial', 'disabled', 'visible']);
});

test('a newly eligible callback supersedes older pending work before visibility event delivery', (t) => {
  const h = harness(t);
  const panel = h.mount();
  h.observers[0].emit(true);
  const calls = [];
  h.visibility(true);
  panel.renderWhenVisible(() => calls.push('stale'));
  h.visibility(false, false);
  panel.renderWhenVisible(() => calls.push('current'));
  assert.deepEqual(calls, ['current'], 'gate reads current visibility synchronously');
  h.visibility(false);
  h.observers[0].emit(false);
  h.observers[0].emit(true);
  assert.deepEqual(calls, ['current'], 'superseded callback must not replay');
});

test('drain clears pending before executing, retains reentrant replacement, and isolates callback errors', (t) => {
  const h = harness(t);
  const panel = h.mount();
  const io = h.observers[0];
  const calls = [];
  io.emit(false);
  panel.renderWhenVisible(() => {
    calls.push('first');
    panel.hide();
    panel.renderWhenVisible(() => calls.push('reentrant'));
    throw new Error('presentation failure');
  });
  assert.doesNotThrow(() => io.emit(true));
  assert.deepEqual(calls, ['first']);
  panel.show();
  panel.show();
  assert.deepEqual(calls, ['first', 'reentrant']);
  panel.renderWhenVisible(() => calls.push('next tick'));
  assert.deepEqual(calls, ['first', 'reentrant', 'next tick']);
});

test('destroy discards pending work and all direct, show, foreground and late IO paths stay inert', (t) => {
  const h = harness(t);
  const panel = h.mount();
  const io = h.observers[0];
  let calls = 0;
  io.emit(false);
  panel.renderWhenVisible(() => calls++);
  panel.destroy();
  assert.equal(panel.pendingVisibleRender, null, 'destroy must release queued closure');
  panel.renderWhenVisible(() => calls++);
  io.emit(true);
  panel.show();
  h.visibility(false);
  assert.equal(calls, 0);
  assert.equal(panel.pendingVisibleRender, null, 'post-destroy requests cannot retain closures');
});

test('non-opted-in panels preserve optimistic, explicit-hide and legacy resume semantics', (t) => {
  const h = harness(t);
  const panel = h.mount(h.Panel, { id: 'legacy', title: 'Legacy' });
  const io = h.observers[0];
  const calls = [];
  panel.renderWhenVisible(() => calls.push('before IO'));
  panel.hide();
  panel.renderWhenVisible(() => calls.push('explicit hide'));
  h.visibility(true);
  panel.renderWhenVisible(() => calls.push('pending'));
  h.visibility(false);
  assert.deepEqual(calls, ['before IO', 'explicit hide'], 'legacy foreground must not gain a presentation drain');
  h.visibility(true);
  io.emit(false);
  io.emit(true);
  assert.deepEqual(calls, ['before IO', 'explicit hide', 'pending'], 'legacy IO behavior remains unchanged');
});

test('Alert Fatigue resume reads newly recorded alerts and current rolling window, preserving escaped output', (t) => {
  const h = candidate(t, 'AlertFatigueDashboardPanel');
  const detector = h.load('src/services/intelligence/alert-fatigue-detector.ts').AlertFatigueDetector.getInstance();
  h.io.emit(true);
  h.io.emit(false);
  h.timer.fn();
  h.advance(2 * 3600000);
  const domain = 'new <img src=x onerror=alert(1)>';
  detector.recordAlert(domain, 90);
  assert.equal(detector.getFatigueReport().alertCount, 1, 'detector keeps operating while presentation sleeps');
  const before = h.builds.length;
  h.io.emit(true);
  h.settle();
  assert.equal(h.builds.length, before + 1);
  assert.equal(h.builds.at(-1)[0].report.alertCount, 1);
  assert.equal(h.panel.getContentElement().querySelector('.afp-domain-name').textContent, domain);
  assert.equal(h.panel.getContentElement().querySelector('img'), null);
});

test('Alert Fatigue empty and read-failure fallbacks recover on the next eligible timer', (t) => {
  const h = candidate(t, 'AlertFatigueDashboardPanel', { populated: false });
  h.io.emit(true);
  assert.match(h.panel.getContentElement().textContent, /No alerts in current window/);
  const detector = h.load('src/services/intelligence/alert-fatigue-detector.ts').AlertFatigueDetector.getInstance();
  detector.recordAlert('weather', 90);
  const original = detector.getFatigueReport;
  detector.getFatigueReport = () => { throw new Error('read unavailable'); };
  assert.doesNotThrow(() => h.timer.fn());
  assert.equal(h.builds.at(-1)[0].report.alertCount, 0);
  detector.getFatigueReport = original;
  h.timer.fn();
  h.settle();
  assert.equal(h.builds.at(-1)[0].report.alertCount, 1);
  assert.match(h.panel.getContentElement().textContent, /weather/);
});

test('Correlation Map resumes current store rows and ages while preserving delegated expansion', (t) => {
  const h = candidate(t, 'CorrelationMapPanel');
  h.io.emit(true);
  const content = h.panel.getContentElement();
  assert.equal(content.querySelectorAll('.cm2-chain').length, 100);
  assert.equal(content.querySelectorAll('.cm2-pair').length, 30);
  content.querySelector('[data-chain-id="chain-0"]').click();
  h.settle();
  assert.match(content.textContent, /Fixture observation 1/);
  h.io.emit(false);
  h.timer.fn();
  const store = h.load('src/services/intelligence/correlation-store.ts').getCorrelationStore();
  store.clear();
  store.add({
    ruleId: 'learned:latest', eventA: h.observations[0], eventB: h.observations[1],
    detectedAt: new h.ClockDate(), confidence: 0.9, edgeType: 'causal-candidate',
    confidenceDetail: { factors: { base: 0.7, reliability: 1.2, regime: 1.1 }, explanation: '<img src=x onerror=alert(1)>' },
  });
  h.advance(120000);
  const before = h.builds.length;
  h.io.emit(true);
  h.settle();
  assert.equal(h.builds.length, before + 1);
  assert.equal(content.querySelectorAll('.cm2-pair').length, 1);
  assert.match(content.querySelector('.cm2-pair').textContent, /2m ago/);
  assert.match(content.querySelector('.cm2-pair').textContent, /LEARNED/);
  assert.match(content.textContent, /Fixture observation 1/);
  assert.equal(content.querySelector('img'), null);
  content.querySelector('[data-chain-id="chain-0"]').click();
  h.settle();
  assert.doesNotMatch(content.textContent, /Fixture observation 1/);
});

test('Correlation Map empty/error states recover using actual stores on the next eligible timer', (t) => {
  const h = candidate(t, 'CorrelationMapPanel', { populated: false });
  h.io.emit(true);
  const content = h.panel.getContentElement();
  assert.match(content.textContent, /No active correlation chains detected/);
  assert.match(content.textContent, /No kernel-scored pairs/);
  const observations = h.load('src/services/intelligence/observation-store.ts');
  const original = observations.query;
  observations.query = () => { throw new Error('store unavailable'); };
  h.timer.fn();
  h.settle();
  assert.match(content.textContent, /Correlation engine unavailable/);
  observations.query = original;
  const store = h.load('src/services/intelligence/correlation-store.ts').getCorrelationStore();
  store.add({ ruleId: 'recovered', eventA: h.observations[0], eventB: h.observations[1], detectedAt: new h.ClockDate(), confidence: 0.8, edgeType: 'causal-candidate' });
  h.timer.fn();
  h.settle();
  assert.doesNotMatch(content.textContent, /Correlation engine unavailable/);
  assert.equal(content.querySelectorAll('.cm2-pair').length, 1);
});

const flushSummary = () => new Promise(resolve => setImmediate(resolve));

function summaryFixture(t, fallback = false, cancel) {
  const streams = [];
  const summary = {
    fetch: async () => fallback
      ? Response.json({ skipped: true })
      : new Response(new ReadableStream({ start(controller) { streams.push(controller); }, cancel }),
        { headers: { 'Content-Type': 'text/event-stream' } }),
    generate: fallback ? async () => ({ summary: 'Fallback result', provider: 'fixture' }) : undefined,
  };
  const h = harness(t, { summary });
  const panel = h.mount();
  panel.getContentElement().textContent = 'An offline fixture headline long enough for summarization.';
  const root = panel.getElement();
  const launcher = root.querySelector('.panel-ai-btn');
  const outside = h.win.document.createElement('button');
  h.win.document.body.append(outside);
  const control = name => root.querySelector('.panel-ai-' + name);
  const focused = el => assert.ok(el && h.win.document.activeElement === el, 'expected focus on ' + el?.className);
  const start = async (text = 'Stream result') => {
    launcher.focus();
    launcher.click();
    await flushSummary();
    if (fallback) return control('close');
    const stream = streams.at(-1);
    if (text) stream.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ token: text }) + '\n\n'));
    await flushSummary();
    const stop = control('stop');
    assert.ok(stop);
    return { stop, stream };
  };
  return { start, control, launcher, focused, outside, panel };
}

test('summary controls consume only repeated Enter during keyboard handoff', async t => {
  const { start, control, launcher, outside } = summaryFixture(t);
  function prevented(button, key, repeat) {
    button.focus();
    const event = new button.ownerDocument.defaultView.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const { stop, stream } = await start();
  const protectedKeys = button => [prevented(button, 'Enter', true), prevented(button, 'Enter', false),
    prevented(button, ' ', true), prevented(button, 'Tab', true)];
  const onStop = protectedKeys(stop);
  stream.close();
  await flushSummary();
  const close = control('close');
  const onClose = protectedKeys(close);
  close.click();
  const expected = [true, false, false, false];
  assert.deepEqual({ onStop, onClose, onLauncher: protectedKeys(launcher) },
    { onStop: expected, onClose: expected, onLauncher: expected });
  assert.equal(prevented(outside, 'Enter', true), false);
});

for (const finish of ['complete', 'stop']) {
  test(`summary ${finish} hands focused Stop to Close, then back to the launcher`, async t => {
    const { start, control, launcher, focused } = summaryFixture(t);
    const { stop, stream } = await start();
    stop.focus();
    if (finish === 'stop') stop.click();
    else stream.close();
    await flushSummary();
    const close = control('close');
    assert.equal(control('text').textContent, 'Stream result');
    focused(close);
    close.click();
    assert.ok(!control('overlay'));
    focused(launcher);
  });
}

for (const text of ['', 'Partial']) {
  test(`summary reader failure ${text ? 'retains partial output' : 'removes empty output'} and restores focus`, async t => {
    const { start, control, focused, launcher } = summaryFixture(t);
    const { stop, stream } = await start(text);
    stop.focus();
    stream.error(new Error('synthetic stream failure'));
    await flushSummary();
    assert.equal(launcher.disabled, false);
    if (text) {
      assert.equal(control('text').textContent, text);
      focused(control('close'));
      control('close').click();
    }
    assert.ok(!control('overlay'));
    focused(launcher);
  });
}

test('summary Stop keeps partial output and focus if underlying cancellation rejects', async t => {
  const cancel = t.mock.fn(async () => { throw new Error('synthetic cancellation failure'); });
  const { start, control, focused, launcher } = summaryFixture(t, false, cancel);
  const { stop } = await start('Partial');
  stop.focus();
  stop.click();
  await flushSummary();
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(control('text').textContent, 'Partial');
  focused(control('close'));
  control('close').click();
  focused(launcher);
});

test('summary without tokens returns focus to the enabled launcher', async t => {
  const { start, control, launcher, focused } = summaryFixture(t);
  const { stop } = await start('');
  stop.focus();
  stop.click();
  await flushSummary();
  assert.ok(!control('overlay'));
  assert.equal(launcher.disabled, false);
  focused(launcher);
});

test('summary completion and dismissal leave unrelated focus alone', async t => {
  const { start, control, outside, focused } = summaryFixture(t);
  const { stop, stream } = await start();
  stop.focus();
  outside.focus();
  stream.close();
  await flushSummary();
  focused(outside);
  control('close').click();
  focused(outside);
  const empty = await start('');
  outside.focus();
  empty.stream.close();
  await flushSummary();
  focused(outside);
  assert.ok(!control('overlay'));
});

test('late stream completion after teardown cannot return focus or reopen summary', async t => {
  const { start, control, outside, focused, panel } = summaryFixture(t);
  const { stop, stream } = await start();
  stop.focus();
  panel.destroy();
  outside.focus();
  stream.close();
  await flushSummary();
  focused(outside);
  assert.ok(!control('overlay'));
});

test('summary fallback Close restores its launcher but never targets a hidden launcher', async t => {
  const { start, launcher, focused } = summaryFixture(t, true);
  const close = await start();
  close.focus();
  close.click();
  focused(launcher);
  const next = await start();
  next.focus();
  launcher.hidden = true;
  const focus = t.mock.method(launcher, 'focus');
  next.click();
  assert.equal(focus.mock.callCount(), 0);
});

for (const fallback of [false, true]) {
  test(`stale ${fallback ? 'fallback' : 'stream'} Close cannot dismiss a newer summary`, async t => {
    const { start, control, launcher, focused } = summaryFixture(t, fallback);
    const finish = async () => {
      const result = await start();
      if (fallback) return result;
      result.stream.close();
      await flushSummary();
      return control('close');
    };
    const stale = await finish();
    launcher.click();
    const current = await finish();
    current.focus();
    stale.click();
    focused(current);
    assert.ok(control('close') === current);
    assert.ok(launcher.classList.contains('panel-ai-btn--active'));
    launcher.click();
    assert.ok(!control('overlay'));
  });
}

for (const transition of ['show', 'foreground']) {
  test(`${transition} drains isolate failure, do not retry on duplicate transitions, and recover on next request`, (t) => {
    const h = harness(t);
    const panel = h.mount();
    h.observers[0].emit(true);
    const hide = transition === 'show' ? () => panel.hide() : () => h.visibility(true);
    const resume = transition === 'show' ? () => panel.show() : () => h.visibility(false);
    hide();
    let calls = 0;
    panel.renderWhenVisible(() => { calls++; throw new Error('presentation failure'); });
    assert.doesNotThrow(resume);
    assert.equal(calls, 1);
    resume();
    assert.equal(calls, 1, 'failed callback must be consumed without automatic retry');
    panel.renderWhenVisible(() => calls++);
    assert.equal(calls, 2, 'new eligible request recovers normally');
  });
}

test('foreground recovery keeps pending work isolated between two opted-in panels and one legacy panel', (t) => {
  const h = harness(t);
  const first = h.mount();
  const second = h.mount(h.Panel, { id: 'second', title: 'Second', presentationRefreshPolicy: 'visible-only' });
  const legacy = h.mount(h.Panel, { id: 'legacy', title: 'Legacy' });
  for (const io of h.observers) io.emit(true);
  h.visibility(true);
  const calls = [];
  first.renderWhenVisible(() => { calls.push('first'); throw new Error('first panel failed'); });
  second.renderWhenVisible(() => calls.push('second-old'));
  second.renderWhenVisible(() => calls.push('second-latest'));
  legacy.renderWhenVisible(() => calls.push('legacy'));
  h.visibility(false);
  assert.deepEqual(calls, ['first', 'second-latest'], 'one failed panel cannot block another or drain legacy work');
  h.visibility(false);
  assert.deepEqual(calls, ['first', 'second-latest']);
});

function methodology(h, id) {
  const panel = h.mount(h.Panel, { id, title: id, infoTooltip: '<strong>Method</strong> ' + id });
  const root = panel.getElement();
  const button = root.querySelector('button.panel-info-btn');
  const tooltip = root.querySelector('.panel-info-tooltip');
  assert.ok(button && tooltip);
  return { panel, root, button, tooltip };
}

test('methodology activation closes the previous panel without bubbling into panel activity', t => {
  const h = harness(t);
  const first = methodology(h, 'air-quality');
  const second = methodology(h, 'fires');
  const activity = t.mock.fn();
  first.root.addEventListener('click', activity);
  second.root.addEventListener('click', activity);
  first.button.click();
  assert.ok(first.tooltip.classList.contains('visible'));
  second.button.focus();
  second.button.click();
  assert.ok(!first.tooltip.classList.contains('visible'));
  assert.ok(second.tooltip.classList.contains('visible'));
  assert.ok(h.win.document.activeElement === second.button);
  assert.equal(activity.mock.callCount(), 0);
  assert.equal(first.button.getAttribute('aria-expanded'), 'false');
  assert.equal(second.button.getAttribute('aria-expanded'), 'true');
});

test('methodology buttons expose the correct explanation on toggle and outside dismissal', t => {
  const h = harness(t);
  const { button, tooltip } = methodology(h, 'fires');
  assert.ok(tooltip.id);
  assert.equal(button.getAttribute('aria-controls'), tooltip.id);
  assert.ok(h.win.document.getElementById(tooltip.id) === tooltip);
  assert.equal(button.getAttribute('aria-label'), 'components.panel.showMethodologyInfo');
  assert.equal(tooltip.querySelector('strong')?.textContent, 'Method');
  const check = expanded => {
    assert.equal(button.getAttribute('aria-expanded'), String(expanded));
    assert.equal(tooltip.classList.contains('visible'), expanded);
  };
  check(false);
  button.click();
  check(true);
  button.click();
  check(false);
  button.click();
  h.win.document.body.click();
  check(false);
  assert.ok(!h.mount().getElement().querySelector('.panel-info-btn, .panel-info-tooltip'));
});

test('teardown retires the open explanation without disrupting a same-id replacement', t => {
  const h = harness(t);
  const old = methodology(h, 'fires');
  const next = methodology(h, 'fires');
  assert.notEqual(old.tooltip.id, next.tooltip.id);
  assert.equal(old.button.getAttribute('aria-controls'), old.tooltip.id);
  assert.equal(next.button.getAttribute('aria-controls'), next.tooltip.id);
  old.button.click();
  old.panel.destroy();
  assert.ok(!old.tooltip.classList.contains('visible'));
  assert.equal(old.button.getAttribute('aria-expanded'), 'false');
  old.root.remove();
  next.button.click();
  old.panel.destroy();
  old.button.click();
  assert.ok(!old.tooltip.classList.contains('visible'));
  assert.ok(next.tooltip.classList.contains('visible'));
  assert.equal(next.button.getAttribute('aria-expanded'), 'true');
  h.win.document.body.click();
  assert.equal(next.button.getAttribute('aria-expanded'), 'false');

  const replacement = methodology(h, 'fires');
  next.button.click();
  replacement.button.click();
  next.panel.destroy();
  assert.ok(replacement.tooltip.classList.contains('visible'));
  methodology(h, 'air-quality').button.click();
  assert.ok(!replacement.tooltip.classList.contains('visible'));
  assert.equal(replacement.button.getAttribute('aria-expanded'), 'false');
});
