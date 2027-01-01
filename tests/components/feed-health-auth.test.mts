import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Window } from 'happy-dom';
import type { FeedSnapshot } from '../../src/services/diagnostics/feed-catalog.ts';

const browser = new Window({ url: 'http://127.0.0.1/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage, HTMLElement: browser.HTMLElement,
  Element: browser.Element, Node: browser.Node, Event: browser.Event,
  CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver,
  __viteImportMetaEnv: { DEV: false, PROD: false, MODE: 'test', BASE_URL: '/', VITE_VARIANT: 'full' },
  __POSTHOG_DISABLED: true,
});
const { FeedHealthPanel } = await import('../../src/components/FeedHealthPanel.ts');
const { FEED_CATALOG, classifyFeedHealth } = await import('../../src/services/diagnostics/feed-catalog.ts');

const { dataFreshness } = await import('../../src/services/data-freshness.ts');
after(() => browser.happyDOM.close());

interface PanelProbe {
  snapshots: Record<string, FeedSnapshot>;
  lastFetchAt: number | null;
  lastFetchError: string | null;
  diagnosticsPending: boolean;
  refreshNow(): void;
  fetchSidecarHealth(): Promise<void>;
  renderFooter(): string;
  render(): void;
}

function panelProbe(): PanelProbe {
  return Object.assign(Object.create(FeedHealthPanel.prototype), {
    nextPollId: 0, lastFooterPollId: 0, snapshots: {}, lastFetchAt: 100,
    lastFetchError: null, diagnosticsPending: false, render() {},
  });
}

test('the actual feed panel preserves snapshots while public diagnostics are pending, then consumes authenticated updates', async () => {
  const definition = FEED_CATALOG.find((feed) => feed.sidecarKey === 'usgs');
  assert.ok(definition);
  const snapshot: FeedSnapshot = { id: definition.id, lastSuccessAt: 100, lastAttemptAt: 100, lastError: null };
  // Exercise the real response method without starting the component's
  // polling timers or unrelated Panel UI services.
  const panel = panelProbe();
  panel.snapshots[definition.id] = snapshot;
  const fetchBefore = globalThis.fetch;
  let payload: unknown = { ok: true, feeds: [{ key: 'usgs', lastError: 'must-not-merge' }] };
  globalThis.fetch = async () => Response.json(payload);
  try {
    await panel.fetchSidecarHealth();
    assert.deepEqual(panel.snapshots, { [definition.id]: snapshot });
    assert.equal(panel.lastFetchAt, 100, 'public liveness cannot refresh inventory freshness');
    assert.equal(panel.lastFetchError, null);
    assert.match(panel.renderFooter(), /authenticated diagnostics pending/);

    payload = { ok: true, authenticated: true, feeds: [
      { key: 'usgs', lastSuccessAt: 100, lastAttemptAt: 200, lastError: 'fixture failure' },
    ] };
    await panel.fetchSidecarHealth();
    assert.equal(panel.snapshots[definition.id]?.lastError, 'fixture failure');
    assert.equal(panel.snapshots[definition.id]?.lastAttemptAt, 200);
    assert.equal(panel.diagnosticsPending, false);
    assert.doesNotMatch(panel.renderFooter(), /diagnostics pending/);

    const successfulFetchAt = panel.lastFetchAt;
    const successfulSnapshots = structuredClone(panel.snapshots);
    payload = { ok: true };
    await panel.fetchSidecarHealth();
    assert.deepEqual(panel.snapshots, successfulSnapshots, 'a subsequent public response cannot erase a failure');
    assert.equal(panel.lastFetchAt, successfulFetchAt);
    assert.match(panel.renderFooter(), /diagnostics pending/);
  } finally {
    globalThis.fetch = fetchBefore;
  }
});

test('authenticated feed diagnostics retain valid rows on both sides of a null entry', async t => {
  const panel = panelProbe();
  const now = Date.now();
  const previous = now - 10_000;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    ok: true, authenticated: true, feeds: [
      { key: 'usgs', lastAttemptAt: now, lastSuccessAt: previous, lastError: 'fixture timeout' },
      null,
      { key: 'opensky', lastAttemptAt: now, lastSuccessAt: now, lastError: null },
    ],
  })).mock.mockImplementationOnce(async () => authenticated(previous));

  await panel.fetchSidecarHealth();
  assert.equal(panel.snapshots['usgs-earthquakes']?.lastSuccessAt, previous);
  await panel.fetchSidecarHealth();
  assert.deepEqual(panel.snapshots, {
    'usgs-earthquakes': {
      id: 'usgs-earthquakes', lastAttemptAt: now, lastSuccessAt: previous, lastError: 'fixture timeout',
    },
    opensky: { id: 'opensky', lastAttemptAt: now, lastSuccessAt: now, lastError: null },
  }, panel.renderFooter());
  assert.match(panel.renderFooter(), /feed-health-error-msg/);
  assert.doesNotMatch(panel.renderFooter(), /Cannot read properties|fixture timeout|Sidecar reachable/);
  assert.equal(panel.lastFetchError, 'Incomplete feed diagnostics');
  assert.equal(panel.diagnosticsPending, false);
});

test('a null-only ledger cannot refresh diagnostics, but an empty ledger can', async t => {
  const panel = panelProbe();
  const previous = { id: 'opensky', lastAttemptAt: 99, lastSuccessAt: 99, lastError: null };
  panel.snapshots.opensky = previous;
  let feeds: null[] = [null];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, authenticated: true, feeds }));
  await panel.fetchSidecarHealth();
  assert.equal(panel.lastFetchError, 'Incomplete feed diagnostics');
  assert.equal(panel.lastFetchAt, 100);
  assert.deepEqual(panel.snapshots, { opensky: previous });
  feeds = [];
  await panel.fetchSidecarHealth();
  assert.equal(panel.lastFetchError, null);
  assert.ok(panel.lastFetchAt && panel.lastFetchAt > 100);
  assert.match(panel.renderFooter(), /Sidecar reachable/);
});

for (const priorFailure of [true, false]) {
  const prior = priorFailure ? 'timeout' : 'success';
  test('refresh keeps the newer sidecar ' + prior + ' until a later renderer result', async t => {
    const definition = FEED_CATALOG.find(feed => feed.sidecarKey === 'usgs' && feed.sourceId === 'usgs');
    assert.ok(definition);
    const now = Date.now();
    const older = now - 20_000;
    const newer = now - 5_000;
    const sidecar = {
      lastAttemptAt: newer,
      lastSuccessAt: priorFailure ? older : newer,
      lastError: priorFailure ? 'fixture timeout' : null,
    };
    let rendererAttempt = older;
    t.mock.method(dataFreshness, 'getAllSources', () => [{
      id: 'usgs', name: 'USGS', enabled: true, itemCount: 1, lastBatchItemCount: 1, requiredForRisk: false,
      lastUpdate: new Date(priorFailure ? rendererAttempt : older - 1_000),
      lastError: priorFailure ? null : 'renderer error',
      lastErrorAt: priorFailure ? null : rendererAttempt,
      status: priorFailure ? 'fresh' : 'error',
    }]);
    let payload: unknown = { ok: true, authenticated: true, feeds: [{ key: 'usgs', ...sidecar }] };
    t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
    const panel = panelProbe();
    const renders: FeedSnapshot[] = [];
    panel.render = () => {
      const row = panel.snapshots[definition.id];
      if (row) renders.push({ ...row });
    };
    await panel.fetchSidecarHealth();
    const requests = t.mock.method(panel, 'fetchSidecarHealth', panel.fetchSidecarHealth.bind(panel));
    payload = { ok: true };
    panel.refreshNow();
    await requests.mock.calls.at(-1)?.result;
    assert.equal(panel.diagnosticsPending, true);
    rendererAttempt = now;
    panel.refreshNow();
    await requests.mock.calls.at(-1)?.result;

    const latest = { id: definition.id, lastAttemptAt: now, lastSuccessAt: priorFailure ? now : older - 1_000,
      lastError: priorFailure ? null : 'renderer error' };
    assert.deepEqual(renders.slice(3), [latest, latest], 'a newer renderer attempt replaces the sidecar result');
    const initial = { id: definition.id, ...sidecar };
    assert.deepEqual(renders.slice(0, 3), [initial, initial, initial], 'initial, immediate refresh and public-only renders retain the sidecar result');
    const health = renders.map(row => classifyFeedHealth(row, definition.pollIntervalMs, now));
    assert.deepEqual(health, priorFailure
      ? ['error', 'error', 'error', 'fresh', 'fresh']
      : ['fresh', 'fresh', 'fresh', 'error', 'error']);
  });
}

function authenticated(at: number): Response {
  return Response.json({ ok: true, authenticated: true, feeds: [
    { key: 'usgs', lastSuccessAt: at, lastAttemptAt: at, lastError: null },
  ] });
}

const outcomes = [
  { name: 'partial diagnostics', respond: () => Response.json({ ok: true, authenticated: true,
    feeds: [null, { key: 'opensky', lastSuccessAt: 200, lastAttemptAt: 200, lastError: null }],
  }), pattern: /Incomplete feed diagnostics/ },
  { name: 'HTTP failure', respond: () => new Response(null, { status: 503 }), pattern: /HTTP 503/ },
  { name: 'public response', respond: () => Response.json({ ok: true }), pattern: /authenticated diagnostics pending/ },
  { name: 'malformed diagnostics', respond: () => Response.json({ ok: true, authenticated: true }), pattern: /Unexpected health diagnostics response/ },
  { name: 'invalid JSON', respond: () => new Response('{'), pattern: /feed-health-error-msg/ },
  { name: 'network failure', respond: () => { throw new Error('fixture offline'); }, pattern: /fixture offline/ },
];

for (const { name, respond, pattern } of outcomes) {
  test('late authenticated rows render without replacing a newer ' + name, async t => {
    const panel = panelProbe();
    const delayed = Promise.withResolvers<Response>();
    t.mock.method(globalThis, 'fetch', async () => respond()).mock.mockImplementationOnce(() => delayed.promise);
    const renders: number[] = [];
    panel.render = () => { renders.push(panel.snapshots['usgs-earthquakes']?.lastAttemptAt ?? 0); };
    const first = panel.fetchSidecarHealth();
    await panel.fetchSidecarHealth();
    assert.match(panel.renderFooter(), pattern);
    const settled = panel.renderFooter();
    delayed.resolve(authenticated(300));
    await first;
    assert.equal(panel.renderFooter(), settled);
    assert.equal(panel.lastFetchAt, 100, 'late success cannot advance footer freshness');
    assert.equal(renders.at(-1), 300, 'late authenticated telemetry still renders');
  });

  test('late ' + name + ' cannot displace the newer authenticated footer', async t => {
    const panel = panelProbe();
    const delayed = Promise.withResolvers<void>();
    t.mock.method(globalThis, 'fetch', async () => authenticated(300)).mock.mockImplementationOnce(async () => {
      await delayed.promise;
      return respond();
    });
    const first = panel.fetchSidecarHealth();
    await panel.fetchSidecarHealth();
    const settled = panel.lastFetchAt;
    assert.ok(settled && settled > 100);
    delayed.resolve();
    await first;
    assert.match(panel.renderFooter(), /Sidecar reachable/);
    assert.equal(panel.lastFetchAt, settled);
    assert.equal(panel.lastFetchError, null);
    assert.equal(panel.diagnosticsPending, false);
  });
}

test('a still-pending newer poll does not suppress the last completed result', async t => {
  const panel = panelProbe();
  const delayed = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', () => delayed.promise).mock.mockImplementationOnce(async () => authenticated(300));
  const first = panel.fetchSidecarHealth();
  const second = panel.fetchSidecarHealth();
  await first;
  assert.match(panel.renderFooter(), /Sidecar reachable/);
  const lastSuccess = panel.lastFetchAt;
  assert.ok(lastSuccess && lastSuccess > 100, 'the first completed poll advances freshness while a later poll waits');
  delayed.resolve(new Response(null, { status: 502 }));
  await second;
  assert.match(panel.renderFooter(), /HTTP 502/);
  assert.equal(panel.lastFetchAt, lastSuccess);
});

test('JSON completion cannot rewind newer rows or refresh a newer successful footer', async t => {
  const panel = panelProbe();
  const body = Promise.withResolvers<unknown>();
  const reading = Promise.withResolvers<void>();
  const response = authenticated(200);
  t.mock.method(response, 'json', () => { reading.resolve(); return body.promise; });
  t.mock.method(globalThis, 'fetch', async () => authenticated(300)).mock.mockImplementationOnce(async () => response);
  const first = panel.fetchSidecarHealth();
  await reading.promise;
  await panel.fetchSidecarHealth();
  const settled = panel.lastFetchAt;
  assert.ok(settled);
  t.mock.method(Date, 'now', () => settled + 90_000);
  body.resolve(await authenticated(200).json());
  await first;
  assert.equal(panel.snapshots['usgs-earthquakes']?.lastAttemptAt, 300);
  assert.equal(panel.lastFetchAt, settled);
  assert.match(panel.renderFooter(), /last 1m ago/);
});
