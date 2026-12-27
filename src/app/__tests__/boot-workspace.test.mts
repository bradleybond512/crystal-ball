import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import ts from 'typescript';

function deferred() {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const source = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8').replaceAll('import.meta.env', '{}');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture(heldStage?: string) {
  const calls: string[] = [];
  const stage = deferred();
  const wave = deferred(), geometry = deferred(), db = deferred();
  const note = (name: string) => { calls.push(name); };
  const fake = new Proxy({} as Record<string, any>, {
    get(obj, key: string) { return key === 'then' ? undefined : obj[key] ?? (() => note(key)); },
  });
  const dependencies: Record<string, any> = {
    startNotificationRouter: () => { note('router-attached'); return () => note('router-detached'); },
    BETA_MODE: false,
    shouldInitializeBrowserMl: () => heldStage === 'ml',
    mlWorker: { init: () => { note('ml'); return stage.promise; } },
    initDB: () => db.promise,
    preloadCountryGeometry: () => geometry.promise,
    cleanOldSnapshots: () => Promise.resolve(),
    bootTrace: note,
    parseMapUrlState: () => ({}),
    getCalibrationStore: () => ({ all: () => [] }),
    subscribeAiFlowChange: () => () => {},
    SignalModal: class { setLocationClickHandler() {} },
    trackEvent: note,
    dataFreshness: { hasSufficientData: () => true },
    CountryIntelManager: { resolveCountryName: () => 'Ukraine' },
    SITE_VARIANT: heldStage === 'happy-cache' ? 'happy' : 'full',
  };
  if (heldStage && !['ml', 'happy-cache', 'log', 'warm'].includes(heldStage)) {
    dependencies[heldStage] = () => { note(heldStage); return stage.promise; };
  }
  const modules = new Proxy(dependencies, { get(obj, key: string) { return obj[key] ?? fake[key]; } });
  const exports: any = {};
  new Function('require', 'exports', compiled)(() => modules, exports);
  Object.assign(globalThis, { document: new EventTarget(), window: { location: { search: '', href: 'https://fixture.test/' } }, history: { replaceState() {} } });
  const app = Object.create(exports.App.prototype);
  const dataLoader = Object.create(fake);
  dataLoader.hydrateHappyPanelsFromCache = () => { note('happy-cache'); return stage.promise; };
  dataLoader.loadAllData = () => { note('wave'); return wave.promise; };
  const state = { isMobile: true, mapLayers: {}, panels: {}, isDestroyed: false, newsSnapshot: fake };
  Object.assign(app, {
    state, searchManager: fake, dataLoader, eventHandlers: fake, panelLayout: fake, countryIntel: fake,
    modules: [], desktopUpdater: fake, desktopNotifications: {
      init: () => note('listen'), openWorkspace: () => note('allow'), sourcesSettled: () => note('settings-ready'), destroy() {},
    }, releaseGodsVisionControls() {}, panelRetryTimer: null,
    handleDeepLinks: () => note('deep-links'), setupRefreshIntervals: () => note('refresh'),
  });
  return { app, calls, wave, geometry, db, state, stage };
}

test('interactive prerequisites resolve once while acquisition and geometry remain outstanding', async () => {
  const { app, calls, wave, geometry, db } = fixture();
  let ready = 0;
  const first = app.init().then(() => ready++);
  app.openWorkspace();
  assert.ok(!calls.includes('allow'));
  db.resolve();
  await nextTurn();
  assert.equal(ready, 1);
  assert.ok(calls.indexOf('listen') >= 0 && calls.indexOf('listen') < calls.indexOf('wave'));
  assert.ok(!calls.includes('refresh'));
  await app.init();
  assert.equal(calls.filter(x => x === 'wave').length, 1);
  app.openWorkspace();
  assert.ok(calls.includes('allow'));
  wave.resolve(); await nextTurn();
  assert.ok(!calls.includes('wm_app_loaded'));
  geometry.resolve(); await first; await nextTurn();
  for (const name of ['startLearning', 'refresh', 'setupSnapshotSaving', 'deep-links', 'settings-ready', 'wm_app_loaded']) {
    assert.equal(calls.filter(x => x === name).length, 1, name);
  }
});

test('an acquisition error remains visible without rejecting an interactive workspace', async () => {
  const { app, calls, wave, geometry, db } = fixture();
  db.resolve(); geometry.resolve();
  const ready = app.init();
  wave.reject(new Error('fixture unavailable'));
  await ready; await nextTurn();
  assert.ok(calls.includes('showToast'));
  assert.ok(!calls.includes('wm_app_loaded'));
});

test('fatal prerequisite failure never marks the workspace interactive', async () => {
  const { app, db, calls } = fixture();
  const ready = app.init();
  db.reject(new Error('fixture database'));
  await assert.rejects(ready, /fixture database/);
  app.openWorkspace();
  assert.ok(!calls.includes('allow'));
  assert.ok(!calls.includes('wave'));
});

test('destroy during prerequisite, successful acquisition or failed acquisition leaves no late effects', async () => {
  for (const phase of ['prerequisite', 'success', 'failure']) {
    const { app, db, calls, wave, geometry } = fixture();
    const ready = app.init(); await nextTurn();
    if (phase !== 'prerequisite') { db.resolve(); await nextTurn(); }
    app.destroy(); const afterFirstDestroy = calls.length; app.destroy();
    assert.equal(calls.length, afterFirstDestroy, 'repeated destroy is inert');
    const atDestroy = calls.length;
    db.resolve(); geometry.resolve();
    if (phase === 'failure') wave.reject(new Error('stale load')); else wave.resolve();
    await ready; await nextTurn(); app.openWorkspace();
    assert.deepEqual(calls.slice(atDestroy), [], phase);
  }
});

test('canceling each async prerequisite prevents new boot work after destruction', async () => {
  const stages = ['log', 'initDB', 'initI18n', 'ml', 'fetchBootstrapData', 'resolveUserRegion',
    'preloadIdbBackedStores', 'startAlgorithmLedgerPersistence', 'persistAlgorithmLedger', 'happy-cache'];
  for (const held of stages) {
    const { app, calls, stage, db } = fixture(held);
    db.resolve(); const ready = app.init();
    if (held !== 'log') { await nextTurn(); assert.ok(calls.includes(held), held); }
    app.destroy(); const atDestroy = calls.length;
    stage.resolve(); await ready; app.openWorkspace();
    assert.deepEqual(calls.slice(atDestroy), [], held);
    assert.equal(calls.filter(x => x === 'router-detached').length, calls.filter(x => x === 'router-attached').length, held);
  }
});

test('an optional preload or ledger rejection after cancel cannot resume layout', async () => {
  for (const held of ['preloadIdbBackedStores', 'persistAlgorithmLedger']) {
    const { app, calls, stage, db } = fixture(held);
    db.resolve(); const ready = app.init(); await nextTurn();
    app.destroy(); const atDestroy = calls.length; stage.reject(new Error('disposed optional store'));
    await ready;
    assert.deepEqual(calls.slice(atDestroy), [], held);
  }
});

test('deep-link timers act on live data and leave replacement workspaces alone after teardown', async (t) => {
  const timers: (() => void)[] = [];
  t.mock.method(globalThis, 'setTimeout', (cb: () => void) => { timers.push(cb); return 1; });
  for (const kind of ['story', 'brief']) {
    for (const disposed of [false, true]) {
      const { app, state, calls, db, wave, geometry } = fixture();
      delete app.handleDeepLinks;
      window.location.href = kind === 'story' ? 'https://fixture.test/story?c=UA' : 'https://fixture.test/?country=UA';
      db.resolve(); await app.init();
      Object.assign(state, { latestClusters: [{}] }); app.pendingDeepLinkCountry = 'UA';
      wave.resolve(); geometry.resolve(); await nextTurn();
      assert.equal(timers.length, 1, kind);
      if (disposed) { app.destroy(); fixture(); }
      const beforeCallback = calls.length;
      timers.shift()!();
      assert.deepEqual(calls.slice(beforeCallback), disposed ? [] : [kind === 'story' ? 'openCountryStory' : 'openCountryBriefByCode']);
      assert.equal(timers.length, 0, 'no stale retry is armed');
    }
  }
});

test('only App owns the threat-router subscription across a real layout init', () => {
  const body = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(body, /\bstartNotificationRouter\s*\(/, 'layout must not leak an unowned shared router lease');
  assert.match(source, /this\.releaseNotificationRouter\s*=\s*startNotificationRouter\(\)/);
});

// Entry's early Ghost recovery observes this promise even when workspace startup fails.
test('main exposes the real workspace boot promise to the Ghost recovery entry', () => {
  const main = readFileSync(new URL('../../main.ts', import.meta.url), 'utf8');
  assert.match(main, /appStartup = boot\(\);\s*void appStartup\.catch/);
  assert.match(main, /if \(!await startWorkspace\(app, showIntro\)\) return/);
});

type BriefScenario = {
  name: string;
  response?: unknown;
  serverReject?: boolean;
  news?: boolean;
  summary?: string;
  summaryReject?: boolean;
  economy?: 'available' | 'empty' | 'reject' | 'format-failure';
  exportFailure?: boolean;
  loggerFailure?: boolean;
};

const briefCases: BriefScenario[] = [
  { name: 'server success', response: '  A synthetic public summary.  ', economy: 'available', news: true },
  { name: 'undefined response' },
  { name: 'null response', response: null, economy: 'empty' },
  { name: 'empty response', response: '', economy: 'reject' },
  { name: 'blank response falls back to headlines', response: '   ', news: true, summary: 'short' },
  { name: 'server failure uses local summary', serverReject: true, news: true, summary: 'A synthetic local summary with enough characters.' },
  { name: 'local summary fails', serverReject: true, news: true, summaryReject: true },
  { name: 'economic formatting failure stays diagnostic', economy: 'format-failure' },
  { name: 'image export failure stays diagnostic', response: 'ok', exportFailure: true },
  { name: 'diagnostic transport failure does not break page', economy: 'format-failure', exportFailure: true, loggerFailure: true },
];

function compileBriefFixture(source: string): string {
  return ts.transpileModule(source.replaceAll('import.meta.env', '{}'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const candidateCountryBrief = compileBriefFixture(readFileSync(new URL('../country-intel.ts', import.meta.url), 'utf8'));
const briefStructuredLogger = compileBriefFixture(readFileSync(new URL('../../services/structured-log.ts', import.meta.url), 'utf8'));

async function runCountryBriefTrace(compiled: string, scenario: BriefScenario) {
  const calls: unknown[][] = [];
  const diagnostics: unknown[][] = [];
  let currentCode: string | null = null;
  let imageHandler: (() => unknown) | undefined;
  let countryClick: ((x: unknown) => unknown) | undefined;
  const stamp = 1_800_000_000_000;
  class FrozenDate extends Date {
    static override now() { return stamp; }
  }
  const note = (name: string, ...args: unknown[]) => { calls.push([name, ...args]); };
  const fixtureConsole = {
    error: (...args: unknown[]) => {
      diagnostics.push(['console', ...args.map(v => v instanceof Error ? v.message : v)]);
      if (scenario.loggerFailure) throw new Error('synthetic console transport failure');
    },
  };
  const loggerExports: Record<string, unknown> = {};
  new Function('require', 'exports', 'console', 'Date', briefStructuredLogger)(
    () => ({
      recordBreadcrumb: (...args: unknown[]) => {
        diagnostics.push(['breadcrumb', ...args]);
        if (scenario.loggerFailure) throw new Error('synthetic breadcrumb transport failure');
      },
      logToDesktop: (...args: unknown[]) => diagnostics.push(['desktop', ...args]),
    }), loggerExports, fixtureConsole, FrozenDate,
  );
  class Page {
    setShareStoryHandler() {}
    setExportImageHandler(handler: (code: string, name: string) => unknown) { imageHandler = () => handler('ZZ', 'Testland'); }
    onClose() {}
    showLoading() { note('loading'); }
    show(name: string, code: string) { currentCode = code; note('show', name, code); }
    getCode() { return currentCode; }
    getTimelineMount() { return {}; }
    updateStock(stock: unknown) { note('stock', stock); }
    updateMarkets(markets: unknown) { note('markets', markets); }
    updateNews(news: unknown) { note('news', news); }
    updateInfrastructure(code: string) { note('infrastructure', code); }
    updateBrief(brief: unknown) { note('brief', brief); }
  }
  const deps = {
    CountryBriefPage: Page,
    CountryTimeline: class {
      destroy() { note('destroy timeline'); }
      render(events: unknown) { note('timeline', events); }
    },
    TIER1_COUNTRIES: { ZZ: '' },
    ME_STRIKE_BOUNDS: {},
    hasCountryGeometry: () => false,
    getCountryAtCoordinates: () => ({ code: 'ZZ', name: 'Testland' }),
    calculateCII: () => [],
    getCountryData: () => null,
    signalAggregator: { getCountryClusters: () => [], getRegionalConvergence: () => [] },
    dataFreshness: { hasSufficientData: () => true },
    fetchWorldBankProfile: async () => {
      note('economy request');
      if (scenario.economy === 'reject') throw new Error('synthetic economy unavailable');
      return scenario.economy === 'available' || scenario.economy === 'format-failure' ? {} : scenario.economy === 'empty' ? null : undefined;
    },
    formatWorldBankContext: () => {
      note('format economy');
      if (scenario.economy === 'format-failure') throw new Error('synthetic financial formatting failure');
      return 'Synthetic economic context';
    },
    MarketServiceClient: class {
      async getCountryStockIndex(req: unknown) {
        note('stock request', req);
        if (scenario.economy === 'reject') throw new Error('synthetic stock unavailable');
        return scenario.economy === 'available'
          ? { available: true, code: 'ZZ', symbol: 'TEST', indexName: 'Synthetic', price: 10, weekChangePercent: 0, currency: 'USD' }
          : { available: false, code: '', symbol: '', indexName: '', price: 0, weekChangePercent: 0, currency: '' };
      }
    },
    fetchCountryMarkets: async (country: string) => {
      note('markets request', country);
      if (scenario.economy === 'reject') throw new Error('synthetic markets unavailable');
      return [];
    },
    BETA_MODE: false,
    mlWorker: {
      isAvailable: true,
      isModelLoaded: () => true,
      summarize: async (prompt: unknown) => {
        note('summarize', prompt);
        if (scenario.summaryReject) throw new Error('synthetic summary failure');
        return [scenario.summary];
      },
    },
    t: (key: string, vars?: unknown) => vars ? key + JSON.stringify(vars) : key,
    trackCountrySelected: (...args: unknown[]) => note('selected', ...args),
    trackCountryBriefOpened: (...args: unknown[]) => note('opened', ...args),
    collectStoryData: () => { note('collect image'); return {}; },
    renderStoryToCanvas: async () => { note('render image'); throw new Error('synthetic image failure'); },
    ...loggerExports,
  };
  const exports: Record<string, any> = {};
  new Function('require', 'exports', 'fetch', 'console', 'Date', 'Intl', compiled)(
    () => deps, exports, async (path: string, options: { method: string }) => {
      // No real data or endpoint requests; capture exact synthetic payload/order.
      note('brief request', decodeURIComponent(path), options.method);
      if (scenario.serverReject) throw new Error('synthetic server failure');
      return { ok: true, json: async () => ({ brief: scenario.response }) };
    }, fixtureConsole, FrozenDate, { DisplayNames: class { of(code: string) { return code; } } },
  );
  const ctx = {
    countryBriefPage: null, countryTimeline: null, allNews: scenario.news ? [{ title: 'Testland library opens' }, { title: 'Testland park grows' }] : [],
    latestClusters: [], latestPredictions: [], intelligenceCache: {}, panels: {},
    map: {
      onCountryClicked(handler: (x: unknown) => unknown) { countryClick = handler; },
      setRenderPaused(value: boolean) { note('pause', value); },
      highlightCountry(code: string) { note('highlight', code); },
    },
  };
  const manager = new exports.CountryIntelManager(ctx);
  manager.init();
  await manager.openCountryBriefByCode('ZZ', 'Testland');
  await nextTurn();
  // Sequential reopening exercises public UI order with fresh synthetic provider outcomes.
  await manager.openCountryBriefByCode('ZZ', 'Testland');
  await nextTurn();
  if (scenario.exportFailure) {
    imageHandler?.();
    await nextTurn();
  }
  assert.ok(countryClick, 'map listener registered');
  return { calls, diagnostics };
}
// Frozen offline UI/provider call and payload traces captured from pre-cleanup
// d184e662. Capture includes both sequential opens, exact request context,
// output, provider fallback order, and timeline teardown. No live input.
const baselineBriefTraces: Record<string, string> = {
  "server success": "60829791765fe61ee8c0cbcf79564fa05ebad58f9de88de95fc3a3c4b3527355",
  "undefined response": "e6f0144fad2ea8c58c1a3bf9030881d2fe3af209a52cebd430794f2dac8eecde",
  "null response": "e6f0144fad2ea8c58c1a3bf9030881d2fe3af209a52cebd430794f2dac8eecde",
  "empty response": "e6f0144fad2ea8c58c1a3bf9030881d2fe3af209a52cebd430794f2dac8eecde",
  "blank response falls back to headlines": "acfad8c6e72c3ee24bdf524ad7b6db2d96fed1e1f9e78718a58b6f99d3ee920b",
  "server failure uses local summary": "fe363261c71bc66c1b21cd5df14dcdfbffb29cfade98fbded479e7812adce8c5",
  "local summary fails": "acfad8c6e72c3ee24bdf524ad7b6db2d96fed1e1f9e78718a58b6f99d3ee920b",
  "economic formatting failure stays diagnostic": "286378f679a7ed46289281187758c5cb7e161f6c3fc4e1eab16e517f7c3b861f",
  "image export failure stays diagnostic": "b7fb7a8c193751655b2b420a02047e414e77d58e07dd7c3ebf07471179f1fac5"
};

for (const scenario of briefCases) test(`Country Brief lint parity: ${scenario.name}`, async () => {
  const actual = await runCountryBriefTrace(candidateCountryBrief, scenario);
  if (scenario.loggerFailure) {
    const ordinary = await runCountryBriefTrace(candidateCountryBrief, { ...scenario, loggerFailure: false });
    assert.deepEqual(actual.calls, ordinary.calls, 'logger transport failure must not change UI or provider calls');
    assert.deepEqual(actual.calls.filter(c => c[0] === 'brief').map(c => c[1]), [
      { brief: '', country: 'Testland', code: 'ZZ', error: 'Failed to generate brief' },
      { brief: '', country: 'Testland', code: 'ZZ', error: 'Failed to generate brief' },
    ]);
    assert.equal(actual.diagnostics.length, 3, 'each failure attempts the error diagnostic even when console throws');
    return;
  }
  const trace = JSON.stringify(actual.calls);
  assert.equal(createHash('sha256').update(trace).digest('hex'), baselineBriefTraces[scenario.name], trace);
  const expectedFaults = scenario.economy === 'format-failure' ? 2 : scenario.exportFailure ? 1 : 0;
  const consoleRecords = actual.diagnostics.filter(d => d[0] === 'console');
  assert.equal(consoleRecords.length, expectedFaults, 'one error diagnostic per fault');
  assert.equal(actual.diagnostics.filter(d => d[0] === 'desktop').length, expectedFaults);
  assert.equal(actual.diagnostics.filter(d => d[0] === 'breadcrumb').length, expectedFaults);
  for (const record of consoleRecords) {
    const data = JSON.parse(String(record[1]));
    assert.equal(data.level, 'error');
    assert.equal(data.cat, 'country-brief');
    assert.equal(data.msg, scenario.exportFailure ? 'Image export failed' : 'Brief generation failed');
    assert.deepEqual(Object.keys(data), ['at', 'level', 'cat', 'msg'], 'no raw error or context payload');
  }
});

const countryIntel = ts.transpileModule(readFileSync(new URL('../country-intel.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function countryBriefFixture() {
  type Geo = { code: string; country: string } | null;
  const requests: ((value: Geo) => void)[] = [];
  const events: string[] = [];
  class Page {
    code: string | null = null;
    close!: () => void;
    onClose(fn: () => void) { this.close = fn; }
    setShareStoryHandler() {}
    setExportImageHandler() {}
    showLoading() { this.code = 'loading'; }
    show(_name: string, code: string) { this.code = code; }
    hide() { this.code = null; this.close(); }
    getCode() { return this.code; }
    getTimelineMount() { return null; }
    updateStock() {}
    updateMarkets() {}
    updateInfrastructure() {}
    updateBrief() {}
  }
  const deps = {
    CountryBriefPage: Page,
    reverseGeocode: () => new Promise<Geo>(resolve => requests.push(resolve)),
    getCountryAtCoordinates: () => null, hasCountryGeometry: () => false,
    TIER1_COUNTRIES: {}, calculateCII: () => [], getCountryData: () => null,
    signalAggregator: { getCountryClusters: () => [], getRegionalConvergence: () => [] },
    fetchCountryMarkets: async () => [],
    fetchWorldBankProfile: async () => null,
    MarketServiceClient: class { async getCountryStockIndex() { return { available: false }; } },
    trackCountryBriefOpened: (code: string) => events.push('opened ' + code),
  };
  const exports: any = {};
  new Function('require', 'exports', 'fetch', countryIntel)(
    () => deps, exports, async () => ({ ok: false }),
  );
  const ctx = {
    countryBriefPage: null as Page | null, allNews: [], latestClusters: [], intelligenceCache: {}, panels: {},
    map: {
      onCountryClicked() {},
      setRenderPaused: (paused: boolean) => events.push('pause ' + paused),
      highlightCountry: (code: string) => events.push('highlight ' + code),
      clearCountryHighlight: () => events.push('clear'),
    },
  };
  const manager = new exports.CountryIntelManager(ctx);
  manager.init();
  return { manager, ctx, events, requests };
}

for (const result of ['success', 'miss']) {
  const geo = result === 'success' ? { code: 'ZZ', country: 'Testland' } : null;
  for (const action of ['direct', 'destroy', 'reinit', 'close', 'latest', 'current']) {
    test(`Country Brief geocoding ${result} after ${action}`, async () => {
      const { manager, ctx, events, requests } = countryBriefFixture();
      const old = manager.openCountryBrief(0, 0);
      assert.equal(ctx.countryBriefPage?.code, 'loading');
      assert.equal(requests.length, 1);
      if (action === 'direct') await manager.openCountryBriefByCode('XZ', 'Otherland');
      if (action === 'destroy' || action === 'reinit') manager.destroy();
      if (action === 'reinit') manager.init();
      if (action === 'close') ctx.countryBriefPage!.hide();
      if (action === 'latest') {
        const latest = manager.openCountryBrief(1, 1);
        requests[1]!({ code: 'XZ', country: 'Otherland' });
        await latest;
      }
      const before = events.length;
      requests[0]!(geo);
      const [outcome] = await Promise.allSettled([old]);
      assert.equal(outcome.status, 'fulfilled', 'late geocoding must settle safely');
      await nextTurn();
      if (action === 'current') {
        assert.equal(ctx.countryBriefPage?.code, geo?.code ?? null);
        assert.ok(events.includes(geo ? 'highlight ZZ' : 'pause false'));
        return;
      }
      const expected = action === 'destroy' ? undefined : action === 'close' || action === 'reinit' ? null : 'XZ';
      assert.equal(ctx.countryBriefPage?.code, expected, 'stale geocoding changed the brief');
      assert.equal(events.length, before, 'stale geocoding changed map or analytics');
    });
  }
}

type Enrichment = 'stock' | 'market' | 'bank' | 'remote' | 'summary';

function countryBriefEnrichmentFixture(failure?: 'closed', held?: Enrichment) {
  const gate = deferred();
  const calls: Enrichment[] = [];
  const signals: AbortSignal[] = [];
  const waitFor = async (stage: Enrichment) => {
    const first = !calls.includes(stage);
    calls.push(stage);
    if (stage === held && first) await gate.promise;
    return first ? 'first' : 'second';
  };
  const logs: unknown[][] = [];
  const rawErrors: unknown[][] = [];
  const failures: string[] = [];
  const fail = (stage: string) => {
    failures.push(stage);
    throw new Error('private fixture payload');
  };
  const events: string[] = [];
  class Page {
    code: string | null = null;
    close!: () => void;
    onClose(fn: () => void) { this.close = fn; }
    setShareStoryHandler() {}
    setExportImageHandler() {}
    showLoading() { this.code = 'loading'; }
    signal = new AbortController().signal;
    show(_name: string, code: string) { this.code = code; this.signal = new AbortController().signal; }
    hide() { this.code = null; this.close(); }
    getCode() { return this.code; }
    getTimelineMount() { return null; }
    stocks: string[] = [];
    markets: string[][] = [];
    briefs: string[] = [];
    updateStock(data: { indexName: string }) { this.stocks.push(data.indexName); }
    updateMarkets(data: string[]) { this.markets.push(data); }
    updateNews() {}
    updateInfrastructure() {}
    error?: string;
    updateBrief(data: { error?: string; brief: string }) { this.error = data.error; this.briefs.push(data.brief); }
  }
  const deps = {
    CountryBriefPage: Page,
    getCountryAtCoordinates: () => null, hasCountryGeometry: () => false,
    TIER1_COUNTRIES: {}, calculateCII: () => [], getCountryData: () => null,
    signalAggregator: { getCountryClusters: () => [], getRegionalConvergence: () => [] },
    fetchCountryMarkets: async () => [await waitFor('market')],
    fetchWorldBankProfile: async () => {
      await waitFor('bank');
      return failure === 'closed' ? {} : null;
    },
    formatWorldBankContext: () => {
      if (failure === 'closed') ctx.countryBriefPage!.hide();
      return fail('fetch');
    },
    t: (key: string) => key,
    mlWorker: {
      isAvailable: true, isModelLoaded: () => true,
      summarize: async () => [await waitFor('summary') + ' local summary for Testland'],
    },
    slog: (...args: unknown[]) => logs.push(args),
    MarketServiceClient: class {
      async getCountryStockIndex() { return { available: false, indexName: await waitFor('stock') }; }
    },
    trackCountryBriefOpened: (code: string) => events.push('opened ' + code),
  };
  const exports: any = {};
  new Function('require', 'exports', 'fetch', 'console', 'Intl', candidateCountryBrief)(
    () => deps, exports, async (_url: string, init: RequestInit) => {
      if (init.signal) signals.push(init.signal);
      const label = await waitFor('remote');
      return { ok: !!held && held !== 'summary', json: async () => ({ brief: label }) };
    }, { error: (...args: unknown[]) => rawErrors.push(args) }, { DisplayNames: class { of(code: string) { return code; } } },
  );
  const ctx = {
    countryBriefPage: null as Page | null,
    allNews: held ? [{ title: 'Testland one' }, { title: 'Testland two' }] : [],
    latestClusters: [], intelligenceCache: {}, panels: {},
    map: {
      onCountryClicked() {},
      setRenderPaused: (paused: boolean) => events.push('pause ' + paused),
      highlightCountry: (code: string) => events.push('highlight ' + code),
      clearCountryHighlight: () => events.push('clear'),
    },
  };
  const manager = new exports.CountryIntelManager(ctx);
  manager.init();
  return { manager, ctx, events, logs, rawErrors, failures, calls, gate, signals };
}

for (const stage of ['stock', 'market', 'bank', 'remote', 'summary'] as const) {
  for (const result of ['resolve', 'reject'] as const) {
    test(`Country Brief ignores stale ${stage} ${result} after reopening the same country`, async () => {
      const { manager, ctx, logs, calls, gate, signals } = countryBriefEnrichmentFixture(undefined, stage);
      const first = manager.openCountryBriefByCode('ZZ', 'Testland');
      await nextTurn();
      assert.ok(calls.includes(stage), 'first brief reached the deferred stage');
      const page = ctx.countryBriefPage!;
      const prior = page.signal;
      await manager.openCountryBriefByCode('ZZ', 'Testland');
      await nextTurn();
      assert.notEqual(page.signal, prior);
      assert.equal(page.stocks.at(-1), 'second');
      assert.deepEqual(page.markets.at(-1), ['second']);
      assert.equal(signals.at(-1), page.signal);
      const current = page.briefs.at(-1);
      if (stage === 'summary') assert.equal(current, 'second local summary for Testland');
      else assert.equal(current, stage === 'stock' || stage === 'bank' ? 'first' : 'second');
      const before = [page.stocks.length, page.markets.length, page.briefs.length];
      const issued = calls.length;
      if (result === 'reject') gate.reject(new Error('late failure'));
      else gate.resolve();
      await first;
      await nextTurn();
      assert.equal(page.stocks.length, before[0], 'stale stock update');
      assert.equal(page.markets.length, before[1], 'stale market update');
      assert.equal(calls.length, issued, 'stale follow-up request');
      assert.equal(page.briefs.length, before[2], 'stale brief update');
      assert.deepEqual(logs, []);
    });
  }
}

for (const change of ['page', 'code', 'destroy'] as const) {
  test(`Country Brief discards pending summary after ${change} change`, async () => {
    const { manager, ctx, logs, calls, gate } = countryBriefEnrichmentFixture(undefined, 'summary');
    const first = manager.openCountryBriefByCode('ZZ', 'Testland');
    await nextTurn();
    assert.ok(calls.includes('summary'));
    const page = ctx.countryBriefPage!;
    if (change === 'page') {
      manager.init();
      ctx.countryBriefPage!.show('Testland', 'ZZ');
      assert.notEqual(ctx.countryBriefPage, page);
    } else if (change === 'code') page.showLoading();
    else manager.destroy();
    gate.reject(new Error('late summary failure'));
    await first;
    assert.deepEqual(logs, [], 'stale summary failure logged');
    assert.deepEqual(page.briefs, [], 'stale fallback written to original page');
    if (ctx.countryBriefPage) assert.deepEqual(ctx.countryBriefPage.briefs, [], 'stale fallback written to current page');
  });
}

test('Country Brief closing during context failure suppresses stale error output', async () => {
  const { manager, ctx, logs, failures } = countryBriefEnrichmentFixture('closed');
  await manager.openCountryBriefByCode('ZZ', 'Testland');
  assert.deepEqual(failures, ['fetch']);
  assert.equal(ctx.countryBriefPage!.code, null);
  assert.deepEqual(logs, [], 'stale context failure logged');
  assert.deepEqual(ctx.countryBriefPage!.briefs, [], 'stale context error rendered');
});

for (const stage of ['market', 'remote', 'summary'] as const) {
  test(`Country Brief retains current ${stage} failure handling`, async () => {
    const { manager, ctx, calls, logs, gate } = countryBriefEnrichmentFixture(undefined, stage);
    const opened = manager.openCountryBriefByCode('ZZ', 'Testland');
    await nextTurn();
    assert.ok(calls.includes(stage));
    gate.reject(new Error('unavailable'));
    await opened;
    await nextTurn();
    const page = ctx.countryBriefPage!;
    if (stage === 'market') assert.deepEqual(page.markets, [[]]);
    if (stage === 'remote') assert.deepEqual(page.briefs, ['first local summary for Testland']);
    if (stage === 'summary') assert.match(page.briefs[0]!, /Testland one/);
    assert.deepEqual(logs, []);
  });
}
