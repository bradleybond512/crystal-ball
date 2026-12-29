import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// Import only the small, deliberately dependency-free persistence boundary.
// Fail clearly on the unimplemented baseline before attempting module loading.
const modulePath = new URL('../curated-workspace.ts', import.meta.url);
assert.ok(existsSync(modulePath), 'fresh Full workspace initializer must exist');
const {
  initializeFullWorkspace, projectFullSettings, readFullWorkspaceSettings, CURATED_PANEL_IDS, WORKSPACE_KEYS,
} = await import('../curated-workspace.ts');

const ids = ['saved-places', 'live-news', 'markets', 'economic', 'tech', 'earthquakes', 'climate', 'space-weather', 'air-quality', 'nws-alerts', 'global-weather', 'water-quality', 'feed-health', 'pollen'];
const defaults = Object.fromEntries([...ids, 'map', 'other', 'retired'].map(id => [id, { name: id, enabled: id !== 'retired' }]));
class MemoryStorage {
  map: Map<string, string>;
  writes: string[] = [];
  failAt = -1;
  unavailable = false;
  constructor(initial: Record<string, string> = {}) { this.map = new Map(Object.entries(initial)); }
  getItem(key: string): string | null { if (this.unavailable) throw new Error('denied'); return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.writes.push(key); if (this.writes.length === this.failAt) return; this.map.set(key, value); }
}
const enabled = (settings: ReturnType<typeof initializeFullWorkspace>['settings']) => Object.keys(settings).filter(id => settings[id]?.enabled && id !== 'map');

test('all fourteen starter IDs exist in the Full catalog', () => {
  const config = readFileSync(new URL('../../config/panels.ts', import.meta.url), 'utf8');
  const full = config.match(/const FULL_PANELS:[\s\S]*?= \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(full);
  const keys = new Set([...full.matchAll(/^\s*'?([a-zA-Z0-9-]+)'?:\s*\{/gm)].map(match => match[1]));
  assert.equal(new Set(CURATED_PANEL_IDS).size, 14);
  for (const id of CURATED_PANEL_IDS) assert.ok(keys.has(id), `missing Full registry ID: ${id}`);
});

test('new Full starts with 14 registered existing panels plus unchanged map policy', () => {
  const storage = new MemoryStorage();
  const first = initializeFullWorkspace(storage, defaults);
  assert.deepEqual(CURATED_PANEL_IDS, ids);
  assert.deepEqual(enabled(first.settings), ids);
  assert.equal(first.settings.map?.enabled, true);
  assert.deepEqual(first.initialPins, ids);
  assert.equal(first.seedStatus, 'persisted');
  assert.equal(storage.getItem(WORKSPACE_KEYS.complete), '1');
  assert.equal(storage.writes.at(-1), WORKSPACE_KEYS.complete);
  assert.deepEqual(JSON.parse(storage.getItem(WORKSPACE_KEYS.panels)!), first.settings);
  assert.deepEqual(JSON.parse(storage.getItem(WORKSPACE_KEYS.pins)!), ids);
  storage.writes.length = 0;
  const reload = initializeFullWorkspace(storage, { ...defaults, next: { name: 'Next', enabled: true } });
  assert.deepEqual(enabled(reload.settings), ids);
  assert.deepEqual(storage.writes, []);
  assert.equal(reload.seedStatus, 'existing');
});

test('existing, corrupt, and ambiguous raw layout evidence is never rewritten by initializer', () => {
  for (const raw of ['null', '[]', '', '{bad', '{"markets":null}', '{"markets":{"enabled":false},"unknown":{"enabled":true}}']) {
    const storage = new MemoryStorage({ [WORKSPACE_KEYS.panels]: raw, 'panel-order': '["markets"]', [WORKSPACE_KEYS.pins]: '[]' });
    const before = [...storage.map];
    const result = initializeFullWorkspace(storage, defaults);
    assert.equal(result.seedStatus, 'existing');
    assert.deepEqual([...storage.map], before);
    assert.deepEqual(storage.writes, []);
    assert.equal(typeof result.settings.markets?.enabled, 'boolean');
  }
  for (const [key, value] of [['crystalball-variant','tech'], ['crystalball-panel-col-spans','{}'], ['cb:onboarding-complete','true'], ['wm-analytics-consent','false'], [WORKSPACE_KEYS.pins,'[]'], [WORKSPACE_KEYS.complete,'future-version'], [WORKSPACE_KEYS.pending,'future-version']]) {
    const storage = new MemoryStorage({ [key!]: value! });
    assert.equal(initializeFullWorkspace(storage, defaults).seedStatus, 'existing');
    assert.equal(storage.writes.length, 0);
  }
});

test('legacy known choices survive without importing malformed entries or rewriting original storage', () => {
  const raw = '{"markets":{"enabled":false},"other":{"enabled":true},"retired":{"enabled":"yes"},"future":{"enabled":false}}';
  const storage = new MemoryStorage({ [WORKSPACE_KEYS.panels]: raw });
  const result=initializeFullWorkspace(storage, defaults);
  assert.equal(result.settings.markets?.enabled, false);
  assert.equal(result.settings.other?.enabled, true);
  assert.equal(result.settings.retired?.enabled, false);
  assert.equal('future' in result.settings, false);
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), raw);
  assert.deepEqual(storage.writes, []);
});

test('interrupted seed never writes complete prematurely, only fills absent untouched values', () => {
  for (const n of [1,2,3,4]) {
    const storage = new MemoryStorage(); storage.failAt = n;
    const first=initializeFullWorkspace(storage, defaults);
    assert.equal(first.seedStatus, 'ephemeral');
    assert.deepEqual(enabled(first.settings), ids);
    assert.deepEqual(first.initialPins, ids);
    assert.equal(storage.getItem(WORKSPACE_KEYS.complete), null);
    const already = new Map(storage.map);
    storage.failAt = -1; storage.writes.length = 0;
    const reload = initializeFullWorkspace(storage, defaults);
    assert.equal(reload.seedStatus, 'persisted');
    assert.deepEqual(enabled(reload.settings), ids);
    for (const key of storage.writes) assert.ok(!already.has(key), `must never overwrite ${key}`);
  }
});

test('changed raw data after interrupted seed forbids any recovery write', () => {
  const storage = new MemoryStorage(); storage.failAt=3;
  initializeFullWorkspace(storage, defaults);
  const edited = JSON.stringify({ markets: { enabled: false } });
  storage.map.set(WORKSPACE_KEYS.panels, edited);
  storage.failAt=-1; storage.writes.length=0;
  const result=initializeFullWorkspace(storage, defaults);
  assert.equal(result.seedStatus, 'existing');
  assert.equal(result.settings.markets?.enabled, false);
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), edited);
  assert.deepEqual(storage.writes, []);
});

test('storage denied cannot be treated as new or force writes', () => {
  const storage = new MemoryStorage(); storage.unavailable = true;
  const result=initializeFullWorkspace(storage, defaults);
  assert.equal(result.seedStatus, 'unavailable');
  assert.deepEqual(storage.writes, []);
});

test('curated projection disables absent catalog additions while preserving explicit choices', () => {
  const projected=projectFullSettings(defaults, '{"markets":{"enabled":true},"tech":{"enabled":false}}', true);
  assert.equal(projected.markets?.enabled, true);
  assert.equal(projected.tech?.enabled, false);
  assert.equal(projected.other?.enabled, false);
  assert.equal(projected.map?.enabled, true);
});

test('App integration precedes Full workspace layout initialization and preserves explicit Full startup', () => {
  const app = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');
  assert.match(app, /const fullWorkspace = currentVariant === 'full'\s*\? initializeFullWorkspace\(/);
  assert.match(app, /if \(fullWorkspace\) \{[\s\S]*?panelSettings = fullWorkspace\.settings;[\s\S]*?\} else if \(storedVariant === currentVariant\)/);
  assert.ok(app.indexOf('initializeFullWorkspace(') < app.indexOf('new PanelLayoutManager'));
});

test('malformed order and span roots are projected without interpreting them as valid layouts', async () => {
  const { parseStoredPanelOrder, parseStoredPanelSpans } = await import('../curated-workspace.ts');
  for (const raw of [null, '', 'null', '{}', '42', '{bad', '"text"']) {
    assert.deepEqual(parseStoredPanelOrder(raw), []);
  }
  assert.deepEqual(parseStoredPanelOrder('["markets",42,"tech","markets"]'), ['markets', 'tech']);
  for (const raw of [null, '', 'null', '[]', '42', '{bad']) {
    assert.deepEqual(parseStoredPanelSpans(raw), {});
  }
  assert.deepEqual(parseStoredPanelSpans('{"markets":2,"tech":"bad","pollen":3}'), { markets: 2, pollen: 3 });
});


test('standalone settings projection and cross-window changes preserve disabled new entries without seeding', () => {
  const raw = '{"markets":{"enabled":true}}';
  const storage = new MemoryStorage({ [WORKSPACE_KEYS.complete]: '1', [WORKSPACE_KEYS.panels]: raw });
  assert.equal(readFullWorkspaceSettings(storage, defaults).other?.enabled, false);
  assert.equal(readFullWorkspaceSettings(storage, defaults).markets?.enabled, true);
  assert.equal(readFullWorkspaceSettings(storage, defaults, '{"markets":{"enabled":false}}').markets?.enabled, false);
  assert.deepEqual(storage.writes, []);
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), raw);
});

test('pending intent survives ordinary startup/onboarding evidence without overwriting edited preferences', () => {
  const storage = new MemoryStorage(); storage.failAt = 2;
  assert.equal(initializeFullWorkspace(storage, defaults).seedStatus, 'ephemeral');
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), null);
  storage.map.set('panel-order', '["markets"]');
  storage.map.set('cb:onboarding-complete', 'true');
  storage.failAt = -1; storage.writes.length = 0;
  const retry = initializeFullWorkspace(storage, defaults);
  assert.equal(retry.seedStatus, 'persisted');
  assert.deepEqual(enabled(retry.settings), ids);
  assert.deepEqual(storage.writes, [WORKSPACE_KEYS.panels, WORKSPACE_KEYS.pins, WORKSPACE_KEYS.complete]);
  assert.equal(storage.getItem('panel-order'), '["markets"]');
  assert.equal(storage.getItem('cb:onboarding-complete'), 'true');
});

test('a pending intent never resumes across conflicting variant provenance', () => {
  const storage = new MemoryStorage(); storage.failAt = 2;
  initializeFullWorkspace(storage, defaults);
  storage.map.set('crystalball-variant', 'tech');
  storage.failAt = -1; storage.writes.length = 0;
  const retry = initializeFullWorkspace(storage, defaults);
  assert.equal(retry.seedStatus, 'existing');
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), null);
  assert.deepEqual(storage.writes, []);
});


test('an edited explicit pin list prevents interrupted recovery and remains untouched', () => {
  const storage = new MemoryStorage(); storage.failAt = 2;
  initializeFullWorkspace(storage, defaults);
  storage.map.set(WORKSPACE_KEYS.pins, '[]');
  storage.failAt = -1; storage.writes.length = 0;
  const retry = initializeFullWorkspace(storage, defaults);
  assert.equal(retry.seedStatus, 'existing');
  assert.deepEqual(enabled(retry.settings), ids);
  assert.equal(retry.initialPins, undefined);
  assert.equal(storage.getItem(WORKSPACE_KEYS.pins), '[]');
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), null);
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(enabled(readFullWorkspaceSettings(storage, defaults)), ids);
});

test('explicit Full settings save preserves unknown entries and untouched per-panel fields', async () => {
  const { persistFullWorkspaceChoices } = await import('../curated-workspace.ts');
  const raw = '{"markets":{"name":"old name","enabled":true,"futureFlag":"keep"},"future-panel":{"enabled":true},"other":{"enabled":true,"futureOption":7}}';
  const storage = new MemoryStorage({ [WORKSPACE_KEYS.panels]: raw });
  const settings = readFullWorkspaceSettings(storage, defaults);
  settings.markets!.enabled = false;
  assert.equal(persistFullWorkspaceChoices(storage, settings, ['markets']), true);
  assert.deepEqual(JSON.parse(storage.getItem(WORKSPACE_KEYS.panels)!), {
    markets: { name: 'old name', enabled: false, futureFlag: 'keep' },
    'future-panel': { enabled: true },
    other: { enabled: true, futureOption: 7 },
  });
});

test('explicit save refuses malformed raw layout and reports storage failures', async () => {
  const { persistFullWorkspaceChoices } = await import('../curated-workspace.ts');
  for (const raw of ['null', '[]', '{bad']) {
    const storage = new MemoryStorage({ [WORKSPACE_KEYS.panels]: raw });
    assert.equal(persistFullWorkspaceChoices(storage, defaults, ['markets']), false);
    assert.equal(storage.getItem(WORKSPACE_KEYS.panels), raw);
    assert.deepEqual(storage.writes, []);
  }
  const storage = new MemoryStorage(); storage.failAt = 1;
  assert.equal(persistFullWorkspaceChoices(storage, defaults, ['markets']), false);
  assert.equal(storage.getItem(WORKSPACE_KEYS.panels), null);
});


test('unknown completed seed version preserves choices and does not enable future missing entries', () => {
  const raw = '{"markets":{"enabled":true}}';
  const storage = new MemoryStorage({ [WORKSPACE_KEYS.complete]: 'future-version', [WORKSPACE_KEYS.panels]: raw });
  const result = initializeFullWorkspace(storage, defaults);
  assert.equal(result.seedStatus, 'existing');
  assert.equal(result.settings.markets?.enabled, true);
  assert.equal(result.settings.other?.enabled, false);
  assert.deepEqual(storage.writes, []);
});
