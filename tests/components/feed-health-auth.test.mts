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

test('the actual feed panel preserves snapshots while public diagnostics are pending, then consumes authenticated updates', async () => {
  const definition = FEED_CATALOG.find((feed) => feed.sidecarKey === 'usgs');
  assert.ok(definition);
  const snapshot: FeedSnapshot = { id: definition.id, lastSuccessAt: 100, lastAttemptAt: 100, lastError: null };
  // Exercise the real response method without starting the component's
  // polling timers or unrelated Panel UI services.
  const panel = Object.create(FeedHealthPanel.prototype) as PanelProbe;
  Object.assign(panel, { snapshots: { [definition.id]: snapshot }, lastFetchAt: 100,
    lastFetchError: null, diagnosticsPending: false, render() {} });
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
    const panel = Object.create(FeedHealthPanel.prototype) as PanelProbe;
    const renders: FeedSnapshot[] = [];
    Object.assign(panel, { snapshots: {}, render() {
      const row = panel.snapshots[definition.id];
      if (row) renders.push({ ...row });
    } });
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
