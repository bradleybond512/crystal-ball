import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { transformSync } from 'esbuild';
import { getRssSuccessfulUpdate, summarizeAdapterDataStates } from '../../src/services/adapter-provenance.ts';
import '../panels/setup-dom.mts';
const { StatusPanel, feedDisplayName } = await import('../../src/components/StatusPanel.ts');
const { t: translate } = await import('../../src/services/i18n.ts');
const { escapeHtml } = await import('../../src/utils/sanitize.ts');
const { Panel } = await import('../../src/components/Panel.ts');
const { NewsSnapshot } = await import('../../src/services/news-snapshot.ts');
const { SystemDiagnosticPanel } = await import('../../src/components/SystemDiagnosticPanel.ts');
const { disclosureService } = await import('../../src/services/ui/progressive-disclosure.ts');
const { MediastackNewsPanel } = await import('../../src/components/MediastackNewsPanel.ts');
after(() => Panel.stopHeartbeatTicker());
const settle = () => new Promise(resolve => setTimeout(resolve, 220));
function response(body: unknown) { return Promise.resolve({ ok: true, json: async () => body } as Response); }
test('legacy empty response remains unknown rather than verified empty', async (t) => {
  globalThis.fetch = () => response({ articles: [] });
  const panel = new MediastackNewsPanel();
  t.after(() => panel.destroy());
  await settle();
  assert.match(panel.getElement().textContent ?? '', /GDELT status unknown/);
  panel.destroy();
});

const scope = { variant: 'full', language: 'en', query: '', configSignature: 'one' };
const configs = [{ sourceId: 'rss', label: 'Example feed', configuredUrl: 'https://news.google.com/rss/search?q=test', enabled: true, category: 'politics' }];
function populated(age = 0) {
  const snapshot = new NewsSnapshot();
  const generation = snapshot.setScope(scope, configs);
  const acquiredAt = Date.now() - age;
  const acquisition = { outcome: 'ok' as const, delivery: 'memory_cache' as const, attemptedAt: acquiredAt, acquiredAt, cacheStoredAt: acquiredAt, acceptedCount: 1 };
  const item = { title: 'Cyber attack report', link: 'https://example.com/report', source: 'Example publisher', pubDate: new Date(), isAlert: false,
    provenance: { ...acquisition, sourceId: 'rss', deliveryGroup: 'google-rss' as const, publicationState: 'missing' as const, publishedAt: null, observedAt: null } };
  snapshot.publish(generation, 'rss', [item], acquisition);
  return { snapshot, generation, item, acquisition };
}
test('verified empty GDELT uses eligible snapshot and subscriptions never fetch', async (t) => {
  let calls = 0;
  globalThis.fetch = () => { calls++; return response({ articles: [], acquisition: { outcome: 'empty', delivery: 'upstream', acquiredAt: Date.now() } }); };
  const { snapshot, generation, item, acquisition } = populated();
  t.after(() => snapshot.destroy());
  const panel = new MediastackNewsPanel(snapshot);
  t.after(() => panel.destroy());
  document.body.append(panel.getElement());
  await settle();
  assert.match(panel.getElement().textContent ?? '', /verified empty.*Fallback.*Example publisher/s);
  assert.match(panel.getElement().textContent ?? '', /Publication time unknown/);
  assert.doesNotMatch(panel.getElement().querySelector('.news-feed')?.textContent ?? '', /Breaking/);
  snapshot.publish(generation, 'rss', [item], acquisition);
  await settle();
  assert.equal(calls, 1);
  snapshot.setScope({ ...scope, language: 'fr' }, configs);
  await settle();
  assert.doesNotMatch(panel.getElement().textContent ?? '', /Cyber attack report/);
  assert.equal(calls, 1);
  panel.destroy(); snapshot.destroy();
});
test('expired snapshot cannot fill an unavailable request', async (t) => {
  globalThis.fetch = async () => { throw new Error('secret upstream failure'); };
  const { snapshot } = populated(2 * 60 * 60_000);
  t.after(() => snapshot.destroy());
  const panel = new MediastackNewsPanel(snapshot);
  t.after(() => panel.destroy());
  await settle();
  assert.match(panel.getElement().textContent ?? '', /GDELT unavailable.*No matching eligible fallback/s);
  assert.doesNotMatch(panel.getElement().textContent ?? '', /secret upstream|Cyber attack/);
  panel.destroy(); snapshot.destroy();
});
test('observed time is labelled separately and never makes breaking news', async (t) => {
  globalThis.fetch = () => response({ articles: [{ title: 'Cyber news', url: 'https://example.com/observed', seendate: '20261030T120000Z', provenance: { publicationState: 'missing', observedAt: Date.now() } }], acquisition: { outcome: 'ok', delivery: 'server_cache' } });
  const panel = new MediastackNewsPanel();
  t.after(() => panel.destroy());
  await settle();
  const text = panel.getElement().textContent ?? '';
  assert.match(text, /Observed .*Publication time unknown/);
  assert.doesNotMatch(panel.getElement().querySelector('.news-feed')?.textContent ?? '', /Breaking/);
  panel.destroy();
});
test('destroy invalidates queued and in-flight completion', async (t) => {
  let resolve!: (value: Response) => void;
  globalThis.fetch = () => new Promise<Response>(done => { resolve = done; });
  const panel = new MediastackNewsPanel();
  t.after(() => panel.destroy());
  await Promise.resolve();
  const before = panel.getElement().innerHTML;
  panel.destroy();
  resolve({ ok: true, json: async () => ({ articles: [{ title: 'Late news', url: 'https://example.com/late' }] }) } as Response);
  await settle();
  assert.equal(panel.getElement().innerHTML, before);
});
test('Overview reports passive acquisition coverage and shared delivery groups', async (t) => {
  let calls = 0;
  globalThis.fetch = () => { calls++; return response({}); };
  const { snapshot, generation, item, acquisition } = populated();
  t.after(() => snapshot.destroy());
  disclosureService.setLevel('system-diagnostic', 'detail');
  const panel = new SystemDiagnosticPanel(snapshot);
  t.after(() => panel.destroy());
  await settle();
  const section = panel.getElement().querySelector('.news-diagnostic-coverage');
  assert.ok(section);
  assert.match(section.textContent ?? '', /1 enabled feeds.*1 configured delivery groups.*1 eligible fallback rows/s);
  assert.match(section.textContent ?? '', /memory cache.*Acquired.*Cache stored.*google-rss/s);
  assert.match(section.textContent ?? '', /backend independence is unknown/);
  const before = calls;
  snapshot.publish(generation, 'rss', [item], acquisition);
  await settle();
  assert.equal(calls, before);
  panel.destroy(); snapshot.destroy();
});
test('topic and query filter fallback without additional query acquisition', async (t) => {
  let calls = 0;
  globalThis.fetch = () => { calls++; return response({ articles: [], acquisition: { outcome: 'empty' } }); };
  const { snapshot } = populated();
  t.after(() => snapshot.destroy());
  const panel = new MediastackNewsPanel(snapshot);
  t.after(() => panel.destroy());
  await settle();
  panel.getElement().querySelector<HTMLButtonElement>('[data-chip="health"]')?.click();
  await settle();
  assert.equal(calls, 2, 'chip retains its existing fetch behavior');
  assert.equal(panel.getElement().querySelector('.news-row'), null);
  panel.getElement().querySelector<HTMLButtonElement>('[data-chip="security"]')?.click();
  await settle();
  const input = panel.getElement().querySelector<HTMLInputElement>('.news-search-input')!;
  input.value = 'does not match';
  input.dispatchEvent(new Event('input'));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(calls, 3, 'search only filters existing state');
  assert.equal(panel.getElement().querySelector('.news-row'), null);
  panel.destroy(); snapshot.destroy(); localStorage.clear();
});
test('later chip request wins over an older in-flight completion', async (t) => {
  const pending: ((response: Response) => void)[] = [];
  globalThis.fetch = () => new Promise<Response>(resolve => { pending.push(resolve); });
  const panel = new MediastackNewsPanel();
  t.after(() => panel.destroy());
  await settle();
  panel.getElement().querySelector<HTMLButtonElement>('[data-chip="health"]')?.click();
  await Promise.resolve();
  assert.equal(pending.length, 2);
  pending[1]!({ ok: true, json: async () => ({ articles: [{ title: 'Vaccine current report', url: 'https://example.com/current' }], acquisition: { outcome: 'ok' } }) } as Response);
  await settle();
  pending[0]!({ ok: true, json: async () => ({ articles: [{ title: 'Vaccine stale report', url: 'https://example.com/stale' }], acquisition: { outcome: 'ok' } }) } as Response);
  await settle();
  const feed = panel.getElement().querySelector('.news-feed')?.textContent ?? '';
  assert.match(feed, /Vaccine current report/);
  assert.doesNotMatch(feed, /Vaccine stale report/);
  panel.destroy(); localStorage.clear();
});

function newsStatusLoader(statusPanel: InstanceType<typeof StatusPanel>) {
  const source = readFileSync(new URL('../../src/app/data-loader.ts', import.meta.url), 'utf8');
  const start = source.indexOf('private async loadNewsCategory(');
  const end = source.indexOf('// Augment with NewsAPI', start);
  assert.ok(start >= 0 && end > start);
  const { code } = transformSync(`class Loader { ${source.slice(start, end)} } }`, { loader: 'ts' });
  const noop = () => {};
  const updates: unknown[][] = [];
  const deps = {
    SITE_VARIANT: 'full', FEEDS: { politics: [{ name: 'A' }, { name: 'B' }] }, INTEL_SOURCES: [{ name: 'C' }, { name: 'D' }],
    protoItemToNewsItem: (item: unknown) => item, ingestHeadlines: noop, AI_CLASSIFY_MAX_PER_FEED: 0,
    checkBatchForBreakingAlerts: noop, getRssSuccessfulUpdate, summarizeAdapterDataStates,
    dataFreshness: { recordUpdate: (...args: unknown[]) => updates.push(args), recordError: noop },
  };
  const loader = new Function(...Object.keys(deps), code + '\nreturn new Loader();')(...Object.values(deps));
  const ctx = {
    statusPanel, newsPanels: {}, newsByCategory: {} as Record<string, unknown>, disabledSources: new Set<string>(),
    newsSnapshot: { getSnapshot: () => ({ generation: 1 }) },
  };
  const categories = { politics: { items: [{ source: 'A' }] }, intel: { items: [{ source: 'C' }] } };
  Object.assign(loader, {
    ctx, publishNewsFeeds: noop, flashMapForNews: noop,
    renderNewsForCategory: (key: string, items: unknown[]) => { ctx.newsByCategory[key] = items; },
    tryFetchDigest: () => ({ digest: { categories }, dataState: { mode: 'live', timestamp: 1234 } }),
  });
  return { ctx, updates, load: async (...disabled: string[]) => {
    ctx.disabledSources = new Set(disabled);
    await loader.loadNews();
  } };
}

function settingsStatusRows(statusPanel: InstanceType<typeof StatusPanel>) {
  // Execute the real Settings status methods; the rest of Settings needs unrelated
  // native and provider fixtures. Storage is not involved in feed rows.
  const source = readFileSync(new URL('../../src/components/UnifiedSettings.ts', import.meta.url), 'utf8');
  const refreshStart = source.indexOf('public refreshStatusTab()');
  const refreshEnd = source.indexOf('// ── Thresholds tab', refreshStart);
  const renderStart = source.indexOf('private renderStatusTab()');
  const renderEnd = source.indexOf('private async updateStorageInfo()', renderStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart && renderStart >= 0 && renderEnd > renderStart);
  const { code } = transformSync('class Settings { ' + source.slice(refreshStart, refreshEnd)
    + source.slice(renderStart, renderEnd) + ' }', { loader: 'ts' });
  const settings = new Function('t', 'feedDisplayName', 'escapeHtml', code + '\nreturn new Settings();')(
    translate, feedDisplayName, escapeHtml,
  );
  const overlay = document.createElement('div');
  overlay.innerHTML = '<div id="usStatusContent"></div>';
  Object.assign(settings, { overlay, config: { statusPanel }, activeTab: 'status', updateStorageInfo() {} });
  statusPanel.onUpdate = () => settings.refreshStatusTab();
  return (name: string) => {
    const row = [...overlay.querySelectorAll('.status-row')].find(element =>
      element.querySelector('.status-name')?.textContent === name);
    assert.ok(row, 'Settings renders a feed status row for ' + name);
    return {
      status: row.querySelector('.status-dot')?.className,
      detail: row.querySelector('.status-detail')?.textContent,
      time: row.querySelector('.status-time')?.textContent,
    };
  };
}

for (const name of ['Politics', 'Intel']) {
  test(`${name} clears stale status when disabled and distinguishes enabled empty results`, async (t) => {
    const status = new StatusPanel();
    t.after(() => status.destroy());
    const settingsRow = settingsStatusRows(status);
    const { ctx, load, updates } = newsStatusLoader(status);
    const row = () => status.getFeeds().get(name)!;
    const rss = () => status.getApis().get('RSS2JSON')!.status;
    await load();
    assert.equal(row().itemCount, 1);
    assert.ok(row().lastUpdate instanceof Date);
    assert.deepEqual(settingsRow(name), { status: 'status-dot ok', detail: '1 items', time: status.formatTime(row().lastUpdate!) });
    status.updateApi('USGS', { status: 'warning' });
    await load('A', 'B', 'C', 'D');
    assert.equal(row().status, 'disabled');
    assert.equal(row().itemCount, 0);
    assert.equal(row().lastUpdate, null);
    assert.deepEqual(settingsRow(name), { status: 'status-dot disabled', detail: '0 items', time: 'Never' });
    assert.equal(name.toLowerCase() in ctx.newsByCategory, false);
    assert.equal(status.getApis().get('USGS')?.status, 'warning');
    assert.deepEqual(updates, [['rss', 2, 1234]]);

    await load('A', 'C');
    assert.equal(row().status, 'ok');
    assert.equal(row().itemCount, 0);
    assert.ok(row().lastUpdate instanceof Date);
    assert.deepEqual(settingsRow(name), { status: 'status-dot ok', detail: '0 items', time: status.formatTime(row().lastUpdate!) });
    assert.equal(rss(), 'ok');
    assert.deepEqual(updates.at(-1), ['rss', 0, 1234]);
    await load(...(name === 'Politics' ? ['C', 'D'] : ['A', 'B']));
    assert.equal(row().itemCount, 1);
    const other = name === 'Politics' ? 'Intel' : 'Politics';
    assert.equal(status.getFeeds().get(other)?.status, 'disabled');
    assert.deepEqual(settingsRow(name), { status: 'status-dot ok', detail: '1 items', time: status.formatTime(row().lastUpdate!) });
    assert.deepEqual(settingsRow(other), { status: 'status-dot disabled', detail: '0 items', time: 'Never' });
    assert.deepEqual(updates.at(-1), ['rss', 1, 1234]);
  });
}
