import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const browser = new Window({ url: 'http://127.0.0.1/' });
Object.assign(globalThis, {
  __BUILD_VARIANT__: 'full', __APP_VERSION__: 'test', __BUILD_COMMIT_SHA__: 'test', __BUILD_TAG__: 'test', __BUILD_TIMESTAMP__: 'test',
  window: browser, document: browser.document, localStorage: browser.localStorage,
  location: browser.location,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
  CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; },
});
// Happy DOM has no layout; browser tests cover the actual CSS visibility filter.
browser.HTMLElement.prototype.getClientRects = function () {
  return (this.hidden || this.style.display === 'none' ? [] : [{}]) as never;
};
Object.defineProperty(globalThis, 'navigator', { value: browser.navigator, configurable: true });
// The full Settings class runs unchanged; provider/native panels are isolated because
// their import graph includes Vite worker modules unavailable to Node.
const i18n = await import('../../services/i18n.ts');
const sanitize = await import('../../utils/sanitize.ts');
const savedPlaces = await import('../../services/saved-places.ts');
const thresholds = await import('../../services/config/alert-thresholds.ts');
const dependencies: Record<string, unknown> = {
  '@/services/i18n': i18n, '@/utils/sanitize': sanitize, '@/services/saved-places': savedPlaces,
  '@/services/config/alert-thresholds': thresholds,
  '@/config/feeds': { FEEDS: {}, INTEL_SOURCES: [], SOURCE_REGION_MAP: {} },
  '@/config/panels': { PANEL_CATEGORY_MAP: {} }, '@/config/variant': { SITE_VARIANT: 'full' },
  '@/services/ai-flow-settings': { getAiFlowSettings: () => ({}), getStreamQuality: () => 'auto', STREAM_QUALITY_OPTIONS: [] },
  '@/services/cognition/cognition-settings': { isCognitionEnabled: () => true },
  '@/components/SummaryStrip': { isSummaryStripEnabled: () => true },
  '@/services/always-on': { isAlwaysOn: () => false },
  '@/services/analytics': { hasAnalyticsConsent: () => false },
  './RuntimeConfigPanel': { RuntimeConfigPanel: class { getContentElement() { return document.createElement('div'); } destroy() {} } },
  './StatusPanel': { feedDisplayName: (name: string) => name },
  '@/services/youtube-account': await import('../../services/youtube-account.ts'),
  '@/services/imessage-bridge': {
    getImessageSettings: () => ({ enabled: false, recipient: '' }),
    refreshImessageSettings: async () => ({ ok: true }),
    getLegacyImessageSuggestion: () => null, getImessagePauseState: () => ({ paused: false }),
  },
  '@/services/runtime': { getApiBaseUrl: () => '' }, '@/services/tauri-bridge': {},
  '@/services/intelligence/saved-places-filter': { getSavedPlacesFilterService: () => ({ getDefaultRadius: () => 50 }) },
  '@/services/proximity-filter': { loadProximityConfig: () => ({ location: null }) },
  '@/services/geonames': {},
};
const compiled = ts.transpileModule(readFileSync(new URL('../UnifiedSettings.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports: Record<string, unknown> = {};
new Function('require', 'exports', compiled)((id: string) => {
  assert.ok(id in dependencies, `Unconfigured Settings dependency: ${id}`);
  return dependencies[id];
}, exports);
const UnifiedSettings = exports.UnifiedSettings as typeof import('../UnifiedSettings.ts').UnifiedSettings;
const { SavedPlaceModal } = await import('../SavedPlaceModal.ts');
const { CommandPalettePanel } = await import('../CommandPalettePanel.ts');
const { createCommandRegistry } = await import('../../services/command-palette/command-registry.ts');
const { paletteCaptureNet } = await import('../../services/keyboard/shortcut-bootstrap.ts');
const { default: i18next } = await import('i18next');
await i18next.init({ lng: 'en', resources: { en: { translation: JSON.parse(readFileSync(new URL('../../locales/en.json', import.meta.url), 'utf8')) } } });
after(() => browser.happyDOM.abort());
const mounted: InstanceType<typeof UnifiedSettings>[] = [];
function mount(overrides = {}) {
  const config: import('../UnifiedSettings.ts').UnifiedSettingsConfig = {
    getPanelSettings: () => ({}), togglePanel: () => {}, setPanelsEnabled: () => {},
    getDisabledSources: () => new Set<string>(), toggleSource: () => {}, setSourcesEnabled: () => {},
    getAllSourceNames: () => [], getLocalizedPanelName: (_key, fallback) => fallback,
    isDesktopApp: false, ...overrides,
  };
  const settings = new UnifiedSettings(config);
  mounted.push(settings);
  const trigger = settings.getButton();
  document.body.append(trigger);
  trigger.focus();
  return { settings, trigger, config, overlay: document.getElementById('unifiedSettingsModal')! };
}
function key(name: string, shiftKey = false) {
  const event = new browser.KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}
function repeatEscape() {
  const event = new browser.KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true });
  browser.document.activeElement!.dispatchEvent(event);
  return event;
}
afterEach(() => {
  mounted.splice(0).forEach(settings => settings.destroy());
  document.body.replaceChildren();
});

test('Settings describes optional usage events and the installation ID without implying anonymity', () => {
  const { settings, overlay } = mount();
  settings.open();
  overlay.querySelector<HTMLButtonElement>('[data-tab="general"]')!.click();
  const toggle = overlay.querySelector<HTMLInputElement>('#us-analytics-consent')!;
  const label = overlay.querySelector('#us-analytics-consent-label')!;
  const description = overlay.querySelector('#us-analytics-consent-desc')!;
  assert.equal(toggle.type, 'checkbox');
  assert.equal(toggle.checked, false);
  assert.equal(toggle.getAttribute('aria-labelledby'), label.id);
  assert.equal(toggle.getAttribute('aria-describedby'), description.id);
  assert.equal(label.textContent, 'Share optional usage analytics');
  assert.equal(description.textContent, 'Configured analytics services may receive limited usage events. PostHog uses a random installation ID. Off by default.');
  assert.doesNotMatch(`${label.textContent} ${description.textContent}`, /anonymous|aggregate counts|no personal data|no key names/i);
});

test('Help credits World Monitor and retains the Crystal Ball source and license links', () => {
  const { settings, overlay } = mount();
  settings.open();
  overlay.querySelector<HTMLButtonElement>('[data-tab="help"]')!.click();
  const section = [...overlay.querySelectorAll('.us-help-section')].find(candidate =>
    candidate.querySelector('h3')?.textContent === 'Open Source & Contributing');
  assert.ok(section, 'Open Source & Contributing is present in Help');
  assert.match(section.textContent ?? '', /World Monitor by Elie Habib/);
  const credit = section.querySelector<HTMLAnchorElement>('a[href="https://github.com/koala73/worldmonitor"]');
  assert.equal(credit?.textContent, 'World Monitor');
  assert.equal(credit?.target, '_blank');
  assert.equal(credit?.rel, 'noopener');
  const links = [...section.querySelectorAll<HTMLAnchorElement>('a')];
  for (const href of [
    'https://github.com/bradleybond512/crystal-ball',
    'https://github.com/bradleybond512/crystal-ball/blob/main/LICENSE',
    'https://github.com/bradleybond512/crystal-ball/blob/main/NOTICE.md',
  ]) {
    const link = links.find(candidate => candidate.getAttribute('href') === href);
    assert.equal(link?.target, '_blank');
    assert.equal(link?.rel, 'noopener');
  }
  assert.match(section.textContent ?? '', /AGPL-3\.0 License/);
  assert.doesNotMatch(section.textContent ?? '', /Originally forked from bradleybond512/);
});

test('README attribution links the existing license and notice', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  const attribution = readme.slice(readme.indexOf('## License and Attribution'));
  assert.match(attribution, /\[koala73\/worldmonitor\]\(https:\/\/github\.com\/koala73\/worldmonitor\) by Elie Habib/);
  assert.match(attribution, /\[LICENSE\]\(LICENSE\)/);
  assert.match(attribution, /\[NOTICE\]\(NOTICE\.md\)/);
});

test('opening identifies a modal and focuses a named close button', () => {
  const { settings, overlay } = mount();
  settings.open();
  assert.equal(overlay.getAttribute('aria-modal'), 'true');
  const close = overlay.querySelector('.unified-settings-close')!;
  assert.equal(close.getAttribute('aria-label'), 'Close');
  assert.equal(document.activeElement === close, true);
});

test('Settings opener and active Close ignore held Enter while fresh presses and unrelated controls stay native', () => {
  const { trigger, overlay } = mount();
  const canceled = (name = 'Enter', repeat = true) => {
    const event = new browser.KeyboardEvent('keydown', { key: name, repeat, bubbles: true, cancelable: true });
    browser.document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(canceled(), true);
  assert.equal(canceled(' '), false);
  assert.equal(canceled('Enter', false), false);
  trigger.click();
  const close = overlay.querySelector<HTMLButtonElement>('.unified-settings-close')!;
  assert.ok(document.activeElement === close);
  assert.equal(canceled(), true);
  assert.equal(canceled(' '), false);
  assert.equal(overlay.classList.contains('active'), true);
  const tab = overlay.querySelector<HTMLButtonElement>('[data-tab="places"]')!;
  tab.focus();
  assert.ok(document.activeElement === tab);
  assert.equal(canceled(), false);
  assert.ok(document.activeElement === tab);
  close.focus();
  assert.equal(canceled('Enter', false), false);
  close.click();
  assert.equal(overlay.classList.contains('active'), false);
  assert.ok(document.activeElement === trigger);
  assert.equal(canceled(), true);
  assert.equal(canceled('Enter', false), false);
  trigger.click();
  assert.equal(overlay.classList.contains('active'), true);
  assert.equal(canceled(), true, 'the recreated Close button retains repeat protection');
});

test('nested Debug Diagnostics entry closes Settings before handing navigation focus off', () => {
  const { settings, trigger, overlay } = mount();
  settings.open('debug');
  const destination = document.createElement('button'); document.body.append(destination);
  let calls = 0;
  const listener = () => {
    calls++;
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(document.activeElement === trigger, true, 'Settings completes its existing restoration first');
    destination.focus();
  };
  document.addEventListener('cb:open-diagnostics', listener);
  try {
    const button = overlay.querySelector<HTMLElement>('#us-open-diagnostics'); assert.ok(button);
    const nested = document.createElement('span'); button.append(nested); nested.click();
    assert.equal(calls, 1); assert.equal(document.activeElement === destination, true);
  } finally { document.removeEventListener('cb:open-diagnostics', listener); }
});

test('Escape beats earlier document capture handlers and restores the original invoker across repeated opens', () => {
  let escaped = 0;
  const listener = (event: Event) => { if ((event as KeyboardEvent).key === 'Escape') escaped++; };
  document.addEventListener('keydown', listener, true);
  try {
    const { settings, overlay } = mount();
    const trigger = document.createElement('button');
    trigger.textContent = 'Independent Settings invoker';
    document.body.append(trigger);
    trigger.focus();
    settings.open();
    settings.open('places');
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(escaped, 0);
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(document.activeElement === trigger, true);
    key('Escape');
    assert.equal(escaped, 1, 'closed Settings releases the listener');
  } finally { document.removeEventListener('keydown', listener, true); }
});

test('Tab wraps current usable controls, including outside focus and an empty dialog', () => {
  const { settings, overlay, trigger } = mount();
  settings.open();
  overlay.innerHTML = '<button hidden>Hidden</button><button id="first">First</button><button disabled>Disabled</button><div inert><button>Inert</button></div><button id="last">Last</button><button tabindex="-1">Skipped</button>';
  const first = overlay.querySelector<HTMLElement>('#first')!;
  const last = overlay.querySelector<HTMLElement>('#last')!;
  last.focus();
  assert.equal(key('Tab').defaultPrevented, true);
  assert.equal(document.activeElement === first, true);
  key('Tab', true);
  assert.equal(document.activeElement === last, true);
  trigger.focus();
  key('Tab');
  assert.equal(document.activeElement === first, true);
  trigger.focus();
  key('Tab', true);
  assert.equal(document.activeElement === last, true);
  overlay.innerHTML = '';
  key('Tab');
  assert.equal(document.activeElement === overlay, true);
});

// Inherited fieldset :disabled is covered in Chromium; Happy DOM does not model it.
for (const [reason, skipped] of [
  ['hidden ancestor', '<div hidden><button>Hidden descendant</button></div>'],
  ['inert ancestor', '<div inert><button>Inert descendant</button></div>'],
  ['disabled control', '<button disabled>Disabled</button>'],
  ['negative tab index', '<button tabindex="-1">Programmatic only</button>'],
]) {
  test(`Tab wrap ignores a ${reason} at both boundaries`, () => {
    const { settings, overlay } = mount();
    settings.open();
    overlay.innerHTML = `${skipped}<button id="first">First</button><button id="last">Last</button>${skipped}`;
    const first = overlay.querySelector<HTMLElement>('#first')!;
    const last = overlay.querySelector<HTMLElement>('#last')!;
    last.focus();
    assert.equal(key('Tab').defaultPrevented, true);
    assert.equal(document.activeElement === first, true);
    first.focus();
    assert.equal(key('Tab', true).defaultPrevented, true);
    assert.equal(document.activeElement === last, true);
  });
}

for (const kind of ['panel', 'source'] as const) {
  for (const direction of ['ltr', 'rtl'] as const) {
    test(`Settings ${direction} ${kind} results have one Tab stop and keep focus on the toggled key`, async () => {
      const names = ['Alpha', 'Bravo & <West>', 'Charlie'];
      const panels = Object.fromEntries(names.map(name => [name, { name, enabled: true }]));
      const disabled = new Set<string>();
      const calls: string[] = [];
      const { settings, overlay } = mount({
        setPanelsEnabled: () => calls.push('bulk panels'),
        setSourcesEnabled: () => calls.push('bulk sources'),
        getPanelSettings: () => panels,
        togglePanel(name: string) {
          calls.push(name);
          panels[name]!.enabled = !panels[name]!.enabled;
        },
        getAllSourceNames: () => names,
        getDisabledSources: () => disabled,
        toggleSource(name: string) {
          calls.push(name);
          if (disabled.has(name)) disabled.delete(name);
          else disabled.add(name);
        },
      });
      settings.open(kind === 'panel' ? 'panels' : 'sources');
      const rows = () => [...overlay.querySelectorAll<HTMLButtonElement>(`.${kind}-toggle-item`)];
      const tabStops = () => rows().filter(row => row.tabIndex === 0).map(row => row.dataset[kind]);
      assert.deepEqual(tabStops(), ['Alpha']);
      for (const [i, row] of rows().entries()) {
        assert.equal(row.tagName, 'BUTTON');
        assert.equal(row.type, 'button');
        assert.equal(row.getAttribute('aria-pressed'), 'true');
        assert.equal(row.querySelector(`.${kind}-toggle-label`)?.textContent, names[i]);
        assert.equal(row.querySelector(`.${kind}-toggle-checkbox`)?.getAttribute('aria-hidden'), 'true');
      }
      const toolbar = rows()[0]!.closest('[role=toolbar]');
      assert.equal(toolbar?.getAttribute('aria-label'), kind === 'panel' ? 'Panels' : 'Sources');
      const grid = rows()[0]!.parentElement!;
      overlay.dir = direction === 'rtl' ? 'ltr' : 'rtl';
      grid.style.direction = direction;
      const next = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      const previous = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
      rows()[0]!.focus();
      for (const [press, index] of [
        [previous, 0], [next, 1], [previous, 0], ['ArrowUp', 0], ['ArrowDown', 1],
        ['End', 2], [next, 2], ['ArrowDown', 2], ['ArrowUp', 1], ['Home', 0], [next, 1],
      ] as const) {
        assert.equal(key(press).defaultPrevented, true, press);
        assert.deepEqual(tabStops(), [names[index]]);
        assert.ok(document.activeElement === rows()[index]);
      }
      for (const options of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, {}]) {
        const event = new browser.KeyboardEvent('keydown', { key: next, bubbles: true, cancelable: true, ...options });
        const canceled = Object.keys(options).length === 0;
        if (canceled) event.preventDefault();
        rows()[1]!.dispatchEvent(event);
        assert.equal(event.defaultPrevented, canceled);
        assert.ok(document.activeElement === rows()[1]);
        assert.deepEqual(tabStops(), [names[1]]);
      }
      assert.equal(key('Enter').defaultPrevented, false);
      assert.equal(key(' ').defaultPrevented, false);
      assert.equal(key('Tab').defaultPrevented, false);
      assert.equal(key('Tab', true).defaultPrevented, false);
      assert.deepEqual(calls, []);
      const retired = rows()[1]!;
      retired.querySelector<HTMLElement>(`.${kind}-toggle-label`)!.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(calls, ['Bravo & <West>']);
      assert.deepEqual(tabStops(), ['Bravo & <West>']);
      assert.ok(document.activeElement === rows()[1]);
      assert.equal(rows()[1]!.getAttribute('aria-pressed'), 'false');
      rows()[1]!.click();
      assert.equal(rows()[1]!.getAttribute('aria-pressed'), 'true');
      assert.ok(document.activeElement === rows()[1]);
      assert.deepEqual(calls, [names[1], names[1]]);
      assert.equal(key(previous).defaultPrevented, true);
      assert.ok(document.activeElement === rows()[0]);
      assert.deepEqual(tabStops(), ['Alpha']);
      retired.click();
      assert.deepEqual(calls, [names[1], names[1]]);
    });
  }
}

test('malformed enabled flags cannot add attributes or override the announced panel state', () => {
  const { settings, overlay } = mount({
    getPanelSettings: () => ({
      alpha: { name: 'Alpha', enabled: 'false" data-fixture="unexpected' },
      bravo: { name: 'Bravo', enabled: null },
    }),
  });
  settings.open('panels');
  const rows = [...overlay.querySelectorAll('.panel-toggle-item')];
  assert.deepEqual(rows.map(row => row.getAttribute('aria-pressed')), ['true', 'false']);
  assert.deepEqual(rows.map(row => row.classList.contains('active')), [true, false]);
  assert.ok(!overlay.querySelector('[data-fixture]'));
});

test('Settings yields arrows to a wizard or palette before focus moves to the foreground', () => {
  const palette = mountPalette();
  const wizard = document.createElement('div');
  wizard.className = 'setup-wizard-overlay';
  try {
    const { settings, overlay } = mount({ getAllSourceNames: () => ['Alpha', 'Bravo'] });
    settings.open('sources');
    const rows = overlay.querySelectorAll<HTMLButtonElement>('.source-toggle-item');
    rows[0]!.focus();
    document.body.append(wizard);
    assert.equal(key('ArrowDown').defaultPrevented, false);
    assert.ok(document.activeElement === rows[0]);
    wizard.remove();
    assert.equal(key('ArrowDown').defaultPrevented, true);
    assert.ok(document.activeElement === rows[1]);
    palette.open();
    assert.ok(document.activeElement === rows[1]);
    assert.equal(key('ArrowUp').defaultPrevented, false);
    assert.ok(document.activeElement === rows[1]);
  } finally {
    wizard.remove();
    palette.destroy();
  }
});

test('external panel refresh preserves a surviving key, recovers to search and leaves unrelated focus alone', async () => {
  const panels = new Map([['alpha', { name: 'Alpha', enabled: true }], ['bravo', { name: 'Bravo', enabled: true }]]);
  const { settings, overlay } = mount({ getPanelSettings: () => Object.fromEntries(panels) });
  settings.open('panels');
  const refresh = async () => {
    settings.refreshPanelToggles();
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  const bravo = () => overlay.querySelector<HTMLElement>('[data-panel="bravo"]')!;
  bravo().focus();
  panels.delete('alpha');
  panels.set('alpha', { name: 'Alpha', enabled: true });
  panels.set('bravo', { name: 'Bravo', enabled: false });
  await refresh();
  assert.ok(document.activeElement === bravo());
  assert.equal(bravo().tabIndex, 0);
  assert.equal(bravo().getAttribute('aria-pressed'), 'false');
  panels.delete('bravo');
  await refresh();
  assert.ok(document.activeElement === overlay.querySelector('.panels-search input'));
  const bulk = overlay.querySelector<HTMLButtonElement>('.panels-select-all')!;
  bulk.focus();
  panels.clear();
  await refresh();
  assert.ok(document.activeElement === bulk);
  assert.equal(overlay.querySelectorAll('.panel-toggle-item').length, 0);
});

test('a removed focused control recovers inside Settings without stealing focus on unrelated updates', async () => {
  const { settings, overlay, trigger } = mount();
  settings.open();
  overlay.querySelector<HTMLElement>('.unified-settings-close')!.remove();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(overlay.contains(document.activeElement), true);
  const lastFocused = document.activeElement!;
  trigger.focus();
  lastFocused.remove();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(document.activeElement === trigger, true);
});

test('native/body launch and removed invokers fall back to the visible Settings button', () => {
  const { settings, trigger } = mount();
  const invoker = document.createElement('button');
  document.body.append(invoker);
  invoker.focus();
  settings.open();
  invoker.remove();
  settings.close();
  assert.equal(document.activeElement === trigger, true);
  trigger.blur();
  settings.open();
  settings.close();
  assert.equal(document.activeElement === trigger, true);
});

for (const [opener, toolbar, expected] of [
  ['sidebar', 'visible', 'toolbarSettingsBtn'],
  ['removed', 'visible', 'toolbarSettingsBtn'],
  ['sidebar', 'disabled', 'sidebarCollapseBtn'],
  ['outside', 'visible', 'outside'],
  ['sidebar', 'behind Home', null],
] as const) {
  test(`Settings Escape after collapse with ${opener} opener and toolbar ${toolbar}`, t => {
    const originalClass = document.body.className;
    t.after(() => { document.body.className = originalClass; });
    document.body.classList.add('is-desktop-macos');
    const { settings, trigger, overlay } = mount({ isDesktopApp: true });
    document.body.insertAdjacentHTML('beforeend', `
      <aside class="mac-sidebar"><span id="unifiedSettingsMount"></span></aside>
      <button id="sidebarCollapseBtn">Toggle sidebar</button>
      <div id="toolbarSidebarOverflow" hidden><button id="toolbarSettingsBtn">Settings</button></div>
      <button id="outside">Outside</button>`);
    document.getElementById('unifiedSettingsMount')!.append(trigger);
    const outside = document.getElementById('outside')!;
    const invoker = opener === 'sidebar' ? trigger : outside;
    invoker.focus();
    assert.equal(document.activeElement === invoker, true);
    settings.open();
    assert.equal(overlay.contains(document.activeElement), true);
    document.body.classList.add('sidebar-collapsed');
    document.querySelector('.mac-sidebar')!.setAttribute('inert', '');
    document.getElementById('toolbarSidebarOverflow')!.hidden = false;
    if (opener === 'removed') outside.remove();
    if (toolbar === 'disabled') document.querySelector<HTMLButtonElement>('#toolbarSettingsBtn')!.disabled = true;
    if (toolbar === 'behind Home') document.body.classList.add('home-shell-active');
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(overlay.classList.contains('active'), false);
    if (expected) assert.equal(document.activeElement?.id, expected);
    else assert.equal(document.activeElement?.matches('#toolbarSettingsBtn, #sidebarCollapseBtn'), false);
  });
}

async function sourceSync(t: import('node:test').TestContext, beforeSetup?: string | null, dropFirstWrite = false) {
  const { NewsSnapshot } = await import('../../services/news-snapshot.ts');
  const newsSnapshot = new NewsSnapshot();
  const names = ['Alpha News', 'Bravo News'];
  const key = 'crystalball-disabled-feeds';
  const writes: string[][] = [];
  const ctx = {
    container: document.body, panelSettings: {}, panels: {}, isDesktopApp: false,
    newsSnapshot, disabledSources: new Set<string>(), unifiedSettings: null,
  } as unknown as import('../../app/app-context.ts').AppContext;
  if (beforeSetup === null) {
    localStorage.setItem(key, '["Alpha News"]');
    ctx.disabledSources.add('Alpha News');
  }
  newsSnapshot.bindScope(() => ({
    scope: { variant: 'full', language: 'en', query: '', configSignature: 'fixture' },
    sources: names.map(label => ({
      sourceId: label, label, category: 'news', configuredUrl: 'https://fixture.invalid/',
      enabled: !ctx.disabledSources.has(label),
    })),
  }));
  const snapshotsAtWrite: (string[] | undefined)[] = [];
  const snapshots: string[][] = [];
  newsSnapshot.subscribe(view => snapshots.push(view.sources.filter(row => !row.enabled).map(row => row.label)));
  const reads = t.mock.method(newsSnapshot, 'getSnapshot');
  const modules: Record<string, unknown> = {
    '@/components/UnifiedSettings': { UnifiedSettings },
    '@/config': { STORAGE_KEYS: { disabledFeeds: key }, FEEDS: { news: names.map(name => ({ name })) }, INTEL_SOURCES: [] },
    '@/services/app-activity': { onActivityChange: () => () => {} },
    '@/utils': {
      debounce: () => () => {},
      saveToStorage(name: string, value: string[]) {
        assert.equal(name, key);
        snapshotsAtWrite.push(snapshots[snapshots.length - 1]);
        writes.push([...value]);
        if (dropFirstWrite && writes.length === 1) return;
        localStorage.setItem(name, JSON.stringify(value));
      },
    },
  };
  const source = readFileSync(new URL('../../app/event-handlers.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source.replace(/import\.meta\.env/g, 'viteEnv'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = {} as typeof import('../../app/event-handlers.ts');
  new Function('require', 'exports', 'viteEnv', compiled)((id: string) => modules[id] ?? {}, module, {});
  const owner = new module.EventHandlerManager(ctx, {} as import('../../app/event-handlers.ts').EventHandlerCallbacks);
  t.after(() => { owner.destroy(); newsSnapshot.destroy(); localStorage.removeItem(key); });
  if (beforeSetup === null) deliver(null, browser.localStorage, null);
  else if (beforeSetup !== undefined) deliver(beforeSetup);
  owner.setupUnifiedSettings();
  owner.init();
  const settings = ctx.unifiedSettings!;
  settings.open('sources');
  const root = document.getElementById('unifiedSettingsModal')!;
  const row = (name: string) => root.querySelector<HTMLElement>(`[data-source="${name} News"]`)!;
  const count = () => root.querySelector('#usSourcesCounter')?.textContent;
  function deliver(raw: string | null, area = browser.localStorage, eventKey: string | null = key, newValue = raw) {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    browser.dispatchEvent(new browser.StorageEvent('storage', { key: eventKey, storageArea: area, newValue }));
  }
  return { owner, settings, ctx, root, row, count, deliver, snapshots, snapshotsAtWrite, reads, writes, key };
}

test('delivered source preferences preserve the filtered view and later bulk writes retain other changes', async t => {
  const { root, row, count, deliver, snapshots, reads, writes, key } = await sourceSync(t);
  const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
  filter.focus();
  filter.value = 'bravo';
  filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
  const bravo = row('Bravo');
  const none = root.querySelector<HTMLButtonElement>('.sources-select-none')!;
  deliver('["Alpha News"]');
  assert.ok(document.activeElement === filter);
  assert.equal(filter.value, 'bravo');
  assert.ok(!row('Alpha') && row('Bravo') === bravo);
  assert.deepEqual(snapshots, [['Alpha News']]);
  assert.deepEqual(writes, []);
  none.click();
  assert.deepEqual(writes.map(names => names.sort()), [['Alpha News', 'Bravo News']]);
  assert.equal(count(), '0/2 enabled');
  assert.deepEqual(snapshots.at(-1), ['Alpha News', 'Bravo News']);
  const readCount = reads.mock.callCount();
  none.click();
  filter.value = 'no matches';
  filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
  root.querySelector<HTMLButtonElement>('.sources-select-all')!.click();
  assert.equal(writes.length, 1);
  assert.equal(reads.mock.callCount(), readCount);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)!).sort(), ['Alpha News', 'Bravo News']);
});

test('remote source updates use current storage, retain focused rows and handle removals without echo', async t => {
  const { row, count, deliver, snapshots, writes, key } = await sourceSync(t);
  const alpha = row('Alpha');
  alpha.tabIndex = 0;
  alpha.setAttribute('aria-pressed', 'true');
  alpha.focus();
  deliver('["Alpha News"]', browser.localStorage, key, '["Bravo News"]');
  assert.ok(row('Alpha') === alpha && document.activeElement === alpha);
  assert.equal(alpha.classList.contains('active'), false);
  assert.equal(alpha.getAttribute('aria-pressed'), 'false');
  assert.equal(alpha.querySelector('.source-toggle-checkbox')?.textContent, '');
  assert.equal(count(), '1/2 enabled');
  deliver(null);
  assert.equal(alpha.classList.contains('active'), true);
  assert.equal(alpha.getAttribute('aria-pressed'), 'true');
  assert.equal(alpha.querySelector('.source-toggle-checkbox')?.textContent, '✓');
  assert.equal(count(), '2/2 enabled');
  deliver('["Bravo News"]');
  deliver(null, browser.localStorage, null);
  assert.equal(count(), '2/2 enabled');
  assert.deepEqual(snapshots, [['Alpha News'], [], ['Bravo News'], []]);
  assert.deepEqual(writes, []);
});

test('source sync ignores malformed, unrelated and unchanged storage, then detaches on destroy', async t => {
  const { owner, ctx, count, deliver, snapshots, reads, writes } = await sourceSync(t);
  deliver('["Alpha News"]');
  const readCount = reads.mock.callCount();
  for (const raw of ['{', '{}', 'null', '"Alpha News"', '["Bravo News",null]', '["Alpha News","Alpha News"]']) deliver(raw);
  deliver('[]', browser.sessionStorage);
  deliver('[]', browser.localStorage, 'unrelated');
  assert.equal(count(), '1/2 enabled');
  assert.deepEqual(ctx.disabledSources, new Set(['Alpha News']));
  assert.equal(reads.mock.callCount(), readCount);
  owner.destroy();
  deliver('["Bravo News"]');
  assert.deepEqual(ctx.disabledSources, new Set(['Alpha News']));
  assert.deepEqual(snapshots, [['Alpha News']]);
  assert.deepEqual(writes, []);
});

test('closed Settings preserves unknown disabled source names across a later individual change', async t => {
  const { settings, row, deliver, snapshots, writes } = await sourceSync(t);
  settings.close();
  const previous = row('Alpha');
  deliver('["Alpha News","Retired","Alpha News"]');
  assert.deepEqual(snapshots, [['Alpha News']]);
  assert.deepEqual(writes, []);
  assert.ok(previous.classList.contains('active'));
  settings.open('sources');
  assert.equal(row('Alpha').classList.contains('active'), false);
  row('Alpha').click();
  assert.deepEqual(writes, [['Retired']]);
  assert.deepEqual(snapshots, [['Alpha News'], []]);
});

test('hidden Sources reflects updates on return without stealing focus or saving preferences', async t => {
  const { root, row, count, deliver, writes } = await sourceSync(t);
  root.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  const search = root.querySelector<HTMLInputElement>('.panels-search input')!;
  search.focus();
  deliver('["Alpha News"]');
  assert.ok(document.activeElement === search);
  root.querySelector<HTMLButtonElement>('[data-tab="sources"]')!.click();
  assert.equal(row('Alpha').classList.contains('active'), false);
  assert.equal(count(), '1/2 enabled');
  assert.deepEqual(writes, []);
});

test('place callbacks run after Settings closes and preserve the Places tab', () => {
  const seen: boolean[] = [];
  const { settings, overlay } = mount({ openCreatePlace: () => seen.push(overlay.classList.contains('active')), openEditPlace: (id: string) => { assert.equal(id, 'place-1'); seen.push(overlay.classList.contains('active')); } });
  settings.open('places');
  overlay.querySelector<HTMLElement>('[data-places-action="add"]')!.click();
  assert.deepEqual(seen, [false]);
  settings.open();
  assert.equal(overlay.querySelector('.unified-settings-tab.active')?.getAttribute('data-tab'), 'places');
  const edit = document.createElement('button');
  edit.dataset.placesAction = 'edit'; edit.dataset.placeId = 'place-1';
  overlay.append(edit); edit.click();
  assert.deepEqual(seen, [false, false]);
});

test('editing a saved place transfers focus to the real editor after Settings closes', () => {
  const place = savedPlaces.addSavedPlace({ name: 'Keyboard edit fixture', lat: 0, lon: 0 });
  const editor = new SavedPlaceModal({ onPickLocationMode: () => {} });
  try {
    const { settings, overlay } = mount({ openEditPlace: (id: string) => {
      const selected = savedPlaces.getSavedPlace(id);
      assert.ok(selected);
      editor.openEdit(selected);
    } });
    settings.open('places');
    overlay.querySelector<HTMLElement>(`[data-place-id="${place.id}"] [data-places-action="edit"]`)!.click();
    const dialog = document.getElementById('savedPlaceModal')!;
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(dialog.classList.contains('active'), true);
    assert.equal(document.activeElement === dialog.querySelector('[data-field="name"]'), true,
      'Edit must focus its name field after Settings restores the invoker');
  } finally {
    editor.close();
    savedPlaces.removeSavedPlace(place.id);
  }
});

test('missing place callbacks leave Settings open', () => {
  const { settings, overlay } = mount();
  settings.open('places');
  overlay.querySelector<HTMLElement>('[data-places-action="add"]')!.click();
  assert.equal(overlay.classList.contains('active'), true);
});

test('destroy restores focus and releases keyboard ownership', () => {
  const { settings, trigger } = mount();
  settings.open(); settings.destroy();
  assert.equal(document.activeElement === trigger, true);
  assert.equal(key('Tab').defaultPrevented, false);
  assert.equal(key('Escape').defaultPrevented, false);
});

test('destroyed Settings cannot reopen from an old trigger or reclaim the keyboard', () => {
  const { settings, trigger, overlay } = mount();
  settings.open('places');
  settings.destroy();
  try {
    trigger.click();
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(localStorage.getItem('wm-settings-open'), null);
    assert.equal(document.activeElement === trigger, true);
    assert.equal(key('Escape').defaultPrevented, false);
  } finally {
    settings.close();
  }
});

test('repeated teardown leaves replacement Settings open and focused', () => {
  const original = mount();
  original.settings.destroy();
  const replacement = mount();
  replacement.settings.open('places');
  original.settings.destroy();
  assert.equal(localStorage.getItem('wm-settings-open'), '1');
  assert.equal(document.activeElement === replacement.overlay.querySelector('.unified-settings-close'), true);
  assert.equal(key('Escape').defaultPrevented, true);
  assert.equal(document.activeElement === replacement.trigger, true);
  assert.equal(localStorage.getItem('wm-settings-open'), null);
});

test('Panels coalesces hidden changes and refreshes enabled flags and totals once on return', () => {
  const panels = {
    alpha: { name: 'Alpha', enabled: true },
    bravo: { name: 'Bravo', enabled: false },
  };
  const labels: string[] = [];
  const { settings, overlay } = mount({
    getPanelSettings: () => panels,
    getLocalizedPanelName(key: string, fallback: string) { labels.push(key); return fallback; },
  });
  settings.open('sources');
  labels.length = 0;
  const search = overlay.querySelector<HTMLInputElement>('.sources-search input')!;
  search.focus();
  panels.alpha.enabled = false;
  panels.bravo.enabled = true;
  settings.refreshPanelToggles();
  panels.bravo.enabled = false;
  settings.refreshPanelToggles();
  assert.ok(document.activeElement === search);
  assert.deepEqual(labels, []);
  overlay.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  assert.deepEqual(labels, ['alpha', 'bravo']);
  overlay.querySelector<HTMLButtonElement>('[data-tab="sources"]')!.click();
  overlay.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  assert.deepEqual(labels, ['alpha', 'bravo']);
  const active = [...overlay.querySelectorAll<HTMLElement>('.panel-toggle-item.active')];
  assert.deepEqual(active.map(row => row.dataset.panel), []);
  assert.equal(overlay.querySelector('#usPanelsCounter')?.textContent, '0/2 enabled');
});

test('visible Panels refreshes immediately, closed Settings defers changes and reopening clears pending updates', () => {
  const panels = { alpha: { name: 'Alpha', enabled: true } };
  const { settings, overlay, trigger } = mount({ getPanelSettings: () => panels });
  const row = () => overlay.querySelector<HTMLElement>('[data-panel="alpha"]')!;
  settings.open('panels');
  panels.alpha.enabled = false;
  settings.refreshPanelToggles();
  assert.equal(row().classList.contains('active'), false);
  settings.close();
  const closedRow = row();
  panels.alpha.enabled = true;
  settings.refreshPanelToggles();
  assert.ok(row() === closedRow);
  assert.ok(document.activeElement === trigger);
  settings.open('panels');
  assert.equal(row().classList.contains('active'), true);
  overlay.querySelector<HTMLButtonElement>('[data-tab="sources"]')!.click();
  panels.alpha.enabled = false;
  settings.refreshPanelToggles();
  settings.close();
  settings.open('sources');
  const reopened = row();
  assert.equal(reopened.classList.contains('active'), false);
  overlay.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  assert.ok(row() === reopened);
});

test('returning to Panels retains category and search and shows every key the bulk action affects', t => {
  const catalog = dependencies['@/config/panels'] as Record<string, unknown>;
  const initial = catalog.PANEL_CATEGORY_MAP;
  t.after(() => { catalog.PANEL_CATEGORY_MAP = initial; });
  catalog.PANEL_CATEGORY_MAP = { weather: { labelKey: 'Weather', panelKeys: ['north', 'south', 'radar'] } };
  const panels = new Map([
    ['north', { name: 'North forecast', enabled: true }],
    ['other', { name: 'Market forecast', enabled: true }],
    ['radar', { name: 'Radar', enabled: true }],
  ]);
  const calls: Array<[string[], boolean]> = [];
  const { settings, overlay } = mount({
    getPanelSettings: () => Object.fromEntries(panels),
    setPanelsEnabled(keys: string[], enabled: boolean) {
      calls.push([keys, enabled]);
      for (const key of keys) panels.get(key)!.enabled = enabled;
    },
  });
  const rows = () => [...overlay.querySelectorAll<HTMLElement>('.panel-toggle-item')]
    .map(row => [row.dataset.panel, row.classList.contains('active')]);
  const search = () => browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.panels-search input')!;
  settings.open('panels');
  overlay.querySelector<HTMLButtonElement>('[data-panel-cat="weather"]')!.click();
  search().value = 'forecast';
  search().dispatchEvent(new browser.Event('input', { bubbles: true }));
  assert.deepEqual(rows(), [['north', true]]);
  overlay.querySelector<HTMLButtonElement>('[data-tab="sources"]')!.click();
  panels.get('north')!.enabled = false;
  panels.set('south', { name: 'South forecast', enabled: true });
  settings.refreshPanelToggles();
  overlay.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  assert.equal(search().value, 'forecast');
  assert.ok(overlay.querySelector('[data-panel-cat="weather"].active'));
  const shown = rows();
  assert.equal(calls.length, 0);
  overlay.querySelector<HTMLButtonElement>('.panels-select-none')!.click();
  assert.deepEqual({ shown, calls }, {
    shown: [['north', false], ['south', true]],
    calls: [[['north', 'south'], false]],
  });
  assert.deepEqual(rows(), [['north', false], ['south', false]]);
  assert.equal(panels.get('other')!.enabled, true);
  assert.equal(panels.get('radar')!.enabled, true);
  assert.equal(overlay.querySelector('#usPanelsCounter')?.textContent, '2/4 enabled');
});

test('a hidden refresh drops a vanished category without broadening its bulk scope', t => {
  const catalog = dependencies['@/config/panels'] as Record<string, unknown>;
  const initial = catalog.PANEL_CATEGORY_MAP;
  t.after(() => { catalog.PANEL_CATEGORY_MAP = initial; });
  catalog.PANEL_CATEGORY_MAP = { alerts: { labelKey: 'Alerts', panelKeys: ['alert'] } };
  const panels = new Map([
    ['alert', { name: 'Alert', enabled: true }],
    ['other', { name: 'Other', enabled: true }],
  ]);
  const affected: string[] = [];
  const { settings, overlay } = mount({
    getPanelSettings: () => Object.fromEntries(panels),
    setPanelsEnabled(keys: string[]) { affected.push(...keys); },
  });
  settings.open('panels');
  overlay.querySelector<HTMLButtonElement>('[data-panel-cat="alerts"]')!.click();
  overlay.querySelector<HTMLButtonElement>('[data-tab="sources"]')!.click();
  panels.delete('alert');
  settings.refreshPanelToggles();
  overlay.querySelector<HTMLButtonElement>('[data-tab="panels"]')!.click();
  assert.equal(overlay.querySelectorAll('[data-panel-cat="alerts"]').length, 0);
  assert.equal(overlay.querySelectorAll('.panel-toggle-item').length, 0);
  assert.ok(!overlay.querySelector('[data-panel-cat="all"].active'));
  overlay.querySelector<HTMLButtonElement>('.panels-select-none')!.click();
  assert.deepEqual(affected, []);
  overlay.querySelector<HTMLButtonElement>('[data-panel-cat="all"]')!.click();
  assert.equal(overlay.querySelector<HTMLElement>('.panel-toggle-item')?.dataset.panel, 'other');
});

test('saved places refresh closed and reopened Settings but leave destroyed Settings untouched', () => {
  const { settings, trigger, overlay } = mount();
  settings.open('places');
  const place = savedPlaces.addSavedPlace({ name: 'Open fixture', lat: 0, lon: 0 });
  const row = `.us-place-row[data-place-id="${place.id}"] .us-place-name`;
  const seen: string[] = [];
  const unsubscribe = savedPlaces.subscribeSavedPlaces(places => {
    const updated = places.find(entry => entry.id === place.id);
    if (updated) seen.push(updated.name);
  });
  try {
    assert.match(overlay.querySelector(row)!.textContent!, /Open fixture/);
    settings.close();
    savedPlaces.updateSavedPlace(place.id, { name: 'Closed fixture' });
    assert.match(overlay.querySelector(row)!.textContent!, /Closed fixture/);
    assert.equal(document.activeElement === trigger, true);
    settings.open('places');
    savedPlaces.updateSavedPlace(place.id, { name: 'Reopened fixture' });
    assert.match(overlay.querySelector(row)!.textContent!, /Reopened fixture/);
    settings.destroy();
    assert.equal(overlay.isConnected, false);
    assert.equal(savedPlaces.getSavedPlace(place.id)?.name, 'Reopened fixture');
    const replacement = mount();
    replacement.settings.open('places');
    savedPlaces.updateSavedPlace(place.id, { name: 'Replacement fixture' });
    assert.match(replacement.overlay.querySelector(row)!.textContent!, /Replacement fixture/);
    assert.match(overlay.querySelector(row)!.textContent!, /Reopened fixture/);
    assert.deepEqual(seen, ['Closed fixture', 'Reopened fixture', 'Replacement fixture']);
  } finally {
    unsubscribe();
    savedPlaces.removeSavedPlace(place.id);
  }
});

function youtubeEvent(action: 'signed-in' | 'signed-out') {
  browser.document.dispatchEvent(new browser.Event(`wm:youtube-${action}`));
}

test('desktop YouTube events update live Settings and preserve connection state between mounts', () => {
  Object.assign(browser, { __TAURI_INTERNALS__: {} });
  try {
    const { settings, overlay, trigger } = mount({ isDesktopApp: true });
    settings.open('general');
    assert.equal(overlay.querySelector('#us-yt-connect')?.textContent, 'Connect');
    youtubeEvent('signed-in');
    assert.equal(overlay.querySelector('#us-yt-disconnect')?.textContent, 'Disconnect');
    settings.close();
    youtubeEvent('signed-out');
    assert.equal(overlay.querySelector('#us-yt-connect')?.textContent, 'Connect');
    assert.equal(document.activeElement === trigger, true);
    settings.open('general');
    youtubeEvent('signed-in');
    const disconnect = overlay.querySelector('#us-yt-disconnect');
    assert.ok(disconnect);
    settings.destroy();
    assert.equal(overlay.isConnected, false);
    youtubeEvent('signed-out');
    assert.equal(localStorage.getItem('wm-youtube-connected'), 'false');
    assert.equal(overlay.querySelector('#us-yt-disconnect') === disconnect, true);
    youtubeEvent('signed-in');
    assert.equal(localStorage.getItem('wm-youtube-connected'), 'true');
    assert.equal(overlay.querySelector('#us-yt-disconnect') === disconnect, true);

    const replacement = mount({ isDesktopApp: true });
    replacement.settings.open('general');
    assert.equal(replacement.overlay.querySelector('#us-yt-disconnect')?.textContent, 'Disconnect');
    settings.destroy();
    youtubeEvent('signed-out');
    assert.equal(replacement.overlay.querySelector('#us-yt-connect')?.textContent, 'Connect');
    assert.equal(overlay.querySelector('#us-yt-disconnect') === disconnect, true);
  } finally {
    Reflect.deleteProperty(browser, '__TAURI_INTERNALS__');
    localStorage.removeItem('wm-youtube-connected');
  }
});

test('web Settings keep the browser session control across desktop YouTube events', () => {
  const { settings, overlay } = mount();
  settings.open('general');
  const control = overlay.querySelector('#us-yt-connect');
  assert.equal(control?.textContent, 'Open YouTube');
  try {
    youtubeEvent('signed-in');
    youtubeEvent('signed-out');
    assert.equal(overlay.querySelector('#us-yt-connect') === control, true);
    assert.equal(overlay.querySelector('.yt-status-text')?.textContent, 'Via browser');
  } finally {
    localStorage.removeItem('wm-youtube-connected');
  }
});

for (const kind of ['feed', 'API']) {
  test(`Settings shows the ${kind} status in text on open and after each refresh`, () => {
    const name = `Fixture <b>${kind}</b> & more`;
    let status = 'ok';
    const { settings, overlay } = mount({ statusPanel: {
      getFeeds: () => kind === 'feed' ? new Map([[name, {
        name, status, itemCount: status === 'disabled' ? 0 : 3, lastUpdate: status === 'disabled' ? null : new Date(),
      }]]) : new Map(),
      getApis: () => kind === 'API' ? new Map([[name, { name, status, latency: 32 }]]) : new Map(),
      formatTime: () => 'just now',
    } });
    settings.open('status');
    const close = overlay.querySelector('.unified-settings-close')!;
    function check(label: string) {
      const row = overlay.querySelector('#usStatusContent .status-row')!;
      assert.equal(row.querySelector('.status-name')?.textContent, name);
      assert.equal(row.querySelector(`.status-dot.${status}`)?.getAttribute('aria-hidden'), 'true');
      assert.deepEqual([...row.querySelectorAll('.us-status-level')].map(el => el.textContent), [label]);
      const level = row.querySelector('.us-status-level')!;
      assert.equal(level.closest('[hidden], [aria-hidden="true"]'), null);
      const count = status === 'disabled' ? '0 items' : '3 items';
      assert.equal(row.querySelector('.status-detail')?.textContent, kind === 'feed' ? count : '32ms');
      if (kind === 'feed') assert.equal(row.querySelector('.status-time')?.textContent, status === 'disabled' ? 'Never' : 'just now');
      assert.equal(overlay.querySelector('#usStorageInfo .us-status-level'), null);
      assert.equal(document.activeElement === close, true);
    }
    check('OK');
    for (const [next, label] of [['warning', 'Warning'], ['error', 'Error'], ['disabled', 'Inactive'], ['ok', 'OK']] as const) {
      status = next;
      settings.refreshStatusTab();
      check(label);
    }
  });
}

test('destroy releases borrowed status data without changing the caller’s configuration', () => {
  let reads = 0;
  const statusPanel = {
    getFeeds() { reads++; return new Map(); },
    getApis() { reads++; return new Map(); },
    formatTime() { return 'just now'; },
  };
  const { settings, trigger, config } = mount({ statusPanel });
  settings.open('status');
  settings.close();
  assert.equal(document.activeElement === trigger, true);
  const beforeReopen = reads;
  settings.open('status');
  assert.ok(reads > beforeReopen);
  const beforeRefresh = reads;
  settings.refreshStatusTab();
  assert.ok(reads > beforeRefresh);
  const beforeDestroy = reads;
  settings.destroy();
  settings.refreshStatusTab();
  assert.equal(reads, beforeDestroy);
  assert.equal(config.statusPanel, statusPanel);
  assert.equal(document.activeElement === trigger, true);
});

test('Saved Place Escape precedes document capture and exits picking before closing', () => {
  let escaped = 0;
  const listener = () => escaped++;
  document.addEventListener('keydown', listener, true);
  const modes: boolean[] = [];
  const modal = new SavedPlaceModal({ onPickLocationMode: active => modes.push(active) });
  try {
    modal.openCreate();
    const overlay = document.getElementById('savedPlaceModal')!;
    overlay.querySelector<HTMLElement>('[data-action="pick-map"]')!.click();
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(escaped, 0);
    assert.equal(overlay.classList.contains('active'), true);
    assert.deepEqual(modes, [true, false]);
    key('Escape');
    assert.equal(escaped, 0);
    assert.equal(overlay.classList.contains('active'), false);
    key('Escape');
    assert.equal(escaped, 1);
  } finally { modal.close(); document.removeEventListener('keydown', listener, true); }
});


function mountPalette(registry?: ReturnType<typeof createCommandRegistry>) {
  const panel = new CommandPalettePanel({ registry });
  panel.mount(document.body);
  const toggle = () => panel.toggle();
  window.addEventListener('keydown', paletteCaptureNet, true);
  document.addEventListener('cb:toggle-cmdk', toggle);
  return {
    panel,
    open() {
      document.activeElement!.dispatchEvent(new browser.KeyboardEvent('keydown', {
        key: 'k', metaKey: true, bubbles: true, cancelable: true,
      }));
      assert.equal(panel.isVisible(), true, 'real capture net must dispatch the palette toggle');
    },
    destroy() {
      window.removeEventListener('keydown', paletteCaptureNet, true);
      document.removeEventListener('cb:toggle-cmdk', toggle);
      panel.unmount();
    },
  };
}

for (const kind of ['panel', 'source'] as const) {
  function mountPills(t: import('node:test').TestContext) {
    const panels = dependencies['@/config/panels'] as Record<string, unknown>;
    const feeds = dependencies['@/config/feeds'] as Record<string, unknown>;
    const originalPanels = { ...panels };
    const originalFeeds = { ...feeds };
    t.after(() => {
      Object.assign(panels, originalPanels);
      Object.assign(feeds, originalFeeds);
    });
    const names = ['Alpha', 'Bravo', 'Charlie'];
    const grouped = names.slice(0, 2);
    panels.PANEL_CATEGORY_MAP = {
      extra: { labelKey: 'Extra', panelKeys: ['Delta'] },
      alerts: { labelKey: 'Alerts', panelKeys: grouped },
      more: { labelKey: 'More', panelKeys: ['Charlie'] },
    };
    feeds.FEEDS = { us: grouped.map(name => ({ name })), more: [{ name: 'Charlie' }] };
    feeds.SOURCE_REGION_MAP = {
      us: { labelKey: 'US', feedKeys: ['us'] },
      more: { labelKey: 'More', feedKeys: ['more'] },
    };
    const calls: unknown[] = [];
    const { settings, overlay } = mount({
      getPanelSettings: () => Object.fromEntries(names.map(name => [name, { name, enabled: true }])),
      getAllSourceNames: () => names,
      togglePanel: () => calls.push('panel'),
      toggleSource: () => calls.push('source'),
      setPanelsEnabled: (keys: string[], enabled: boolean) => calls.push([keys, enabled]),
      setSourcesEnabled: () => calls.push('all sources'),
    });
    const tab = kind === 'panel' ? 'panels' : 'sources';
    settings.open(tab);
    const attribute = kind === 'panel' ? 'data-panel-cat' : 'data-region';
    const choice = kind === 'panel' ? 'alerts' : 'us';
    const pill = (value: string) => overlay.querySelector<HTMLButtonElement>(`button[${attribute}="${value}"]`)!;
    const rows = () => [...overlay.querySelectorAll<HTMLElement>(`.${kind}-toggle-item`)].map(row => row.dataset[kind]);
    const input = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>(`.${tab}-search input`)!;
    return { settings, tab, names, grouped, choice, pill, rows, input, calls, overlay } as const;
  }

  test(`Settings ${kind} filters announce the single active choice on open, change and reopen`, t => {
    const { settings, tab, choice, pill, calls, overlay } = mountPills(t);
    const other = kind === 'panel' ? 'data-region' : 'data-panel-cat';
    function check(current: string) {
      for (const name of ['all', choice, 'more']) {
        assert.equal(pill(name).classList.contains('active'), name === current);
        assert.equal(pill(name).getAttribute('aria-pressed'), String(name === current));
        assert.equal(pill(name).type, 'button');
      }
      assert.equal(overlay.querySelector(`[${other}="all"]`)?.getAttribute('aria-pressed'), 'true');
    }
    check('all');
    pill(choice).click();
    check(choice);
    settings.close();
    settings.open(tab);
    check(choice);
    pill('all').click();
    check('all');
    assert.deepEqual(calls, []);
  });

  test(`Settings ${kind} filters retain focus and clear search even when reselected`, async t => {
    const { names, grouped, choice, pill, rows, input, calls } = mountPills(t);
    for (const value of [choice, choice, 'all']) {
      input.focus();
      input.value = 'bravo';
      input.dispatchEvent(new browser.Event('input', { bubbles: true }));
      assert.deepEqual(rows(), ['Bravo']);
      const button = pill(value);
      button.focus();
      button.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(input.value, '');
      assert.deepEqual(rows(), value === 'all' ? names : grouped);
      assert.ok(button === pill(value));
      assert.ok(document.activeElement === pill(value), `focus stays on ${value}`);
      assert.deepEqual(calls, []);
    }
  });

  test(`Settings ${kind} scrolls an intermediate filter into view on focus before activation`, t => {
    const { pill, choice, names, rows, calls } = mountPills(t);
    const middle = pill(choice);
    assert.ok(middle.previousElementSibling && middle.nextElementSibling);
    const scroll = t.mock.method(middle, 'scrollIntoView', () => {});
    middle.focus();
    assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ block: 'nearest', inline: 'nearest' }]]);
    assert.equal(pill('all').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(rows(), names);
    assert.deepEqual(calls, []);
  });

  if (kind === 'panel') {
    test('Settings keeps a surviving category focused and never widens a vanished category to All', t => {
      const { names, grouped, choice, pill, rows, overlay, calls } = mountPills(t);
      pill(choice).focus();
      names.push('Delta');
      pill(choice).click();
      assert.ok(pill('extra'));
      assert.ok(document.activeElement === pill(choice));
      assert.equal(pill(choice).getAttribute('aria-pressed'), 'true');
      assert.deepEqual(rows(), grouped);
      names.splice(0, grouped.length);
      pill(choice).click();
      assert.ok(!pill(choice));
      assert.equal(pill('all').getAttribute('aria-pressed'), 'false');
      assert.deepEqual(rows(), []);
      overlay.querySelector<HTMLButtonElement>('.panels-select-none')!.click();
      assert.deepEqual(calls, [[[], false]]);
    });
  }
}

test('foreground palette owns Escape and Tab above Settings, including its delayed-focus interval', async () => {
  const registry = createCommandRegistry();
  registry.register({ id: 'diagnostics', title: 'Open Diagnostics', keywords: [], category: 'navigation', action: () => {} });
  const palette = mountPalette(registry);
  const { settings, overlay } = mount();
  let underlyingEscapes = 0;
  const underlying = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === 'Escape' && !keyEvent.defaultPrevented) underlyingEscapes++;
  };
  document.addEventListener('keydown', underlying);
  try {
    settings.open();
    palette.open();
    assert.equal(key('Escape').defaultPrevented, true, 'pre-focus Escape must protect the underlying Home handler');
    assert.equal(overlay.classList.contains('active'), true);
    assert.equal(palette.panel.isVisible(), true, 'pre-focus Escape is deferred until palette input receives focus');
    assert.equal(underlyingEscapes, 0);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(document.activeElement?.classList.contains('cmdk-v2-input'), true);
    const input = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.cmdk-v2-input')!;
    const row = document.querySelector<HTMLButtonElement>('button.cmdk-v2-row[data-command-id="diagnostics"]');
    assert.ok(row && !row.disabled && row.tabIndex >= 0);
    assert.equal(key('Tab').defaultPrevented, false, 'Settings must not hijack palette Tab');
    assert.equal(document.activeElement?.classList.contains('cmdk-v2-input'), true);
    input.value = 'zz-no-match';
    input.dispatchEvent(new browser.Event('input', { bubbles: true }));
    assert.equal(key('Tab').defaultPrevented, true);
    assert.ok(document.querySelector('.cmdk-v2-empty'));
    assert.equal(row.isConnected, false);
    for (const shift of [false, true]) {
      const atInput: boolean[] = [];
      input.addEventListener('keydown', event => atInput.push(event.defaultPrevented), { once: true });
      const tab = key('Tab', shift);
      assert.deepEqual(atInput, [false], 'Settings capture must yield to the palette');
      assert.equal(tab.defaultPrevented, true, 'the empty palette contains Tab in both directions');
      assert.ok(browser.document.activeElement === input);
    }
    key('Escape');
    assert.equal(palette.panel.isVisible(), false);
    assert.equal(overlay.classList.contains('active'), true);
    assert.equal(underlyingEscapes, 0);
    assert.equal(key('Tab').defaultPrevented, true, 'Settings recaptures Tab from a now-hidden palette input');
    assert.equal(document.activeElement === overlay.querySelector('.unified-settings-close'), true);
    key('Escape');
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(underlyingEscapes, 0);
  } finally {
    document.removeEventListener('keydown', underlying);
    palette.destroy();
  }
});

test('held Escape after palette dismissal stays in Settings until a fresh press', t => {
  const palette = mountPalette(createCommandRegistry());
  t.after(() => palette.destroy());
  const { settings, overlay, trigger } = mount();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  settings.open();
  palette.open();
  t.mock.timers.tick(1);
  const input = palette.panel.element().querySelector('.cmdk-v2-input');
  assert.ok(input && document.activeElement === input);
  assert.equal(key('Escape').defaultPrevented, true);
  assert.equal(palette.panel.element().hidden, true);
  assert.equal(overlay.classList.contains('active'), true);
  let escaped = 0;
  const countEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') escaped++;
  };
  document.addEventListener('keydown', countEscape, true);
  t.after(() => document.removeEventListener('keydown', countEscape, true));
  for (let i = 0; i < 2; i++) {
    assert.ok(document.activeElement === input);
    assert.equal(repeatEscape().defaultPrevented, true);
    assert.equal(overlay.classList.contains('active'), true);
    assert.equal(escaped, 0);
    assert.ok(document.activeElement === input);
  }
  assert.equal(key('Tab').defaultPrevented, true);
  assert.ok(document.activeElement === overlay.querySelector('.unified-settings-close'));
  assert.equal(key('Escape').defaultPrevented, true);
  assert.equal(escaped, 0);
  assert.equal(overlay.classList.contains('active'), false);
  assert.ok(document.activeElement === trigger);
});

test('foreground palette preserves a saved-place draft and map-pick state until the editor owns Escape again', async () => {
  const palette = mountPalette();
  const modes: boolean[] = [];
  const editor = new SavedPlaceModal({ onPickLocationMode: active => modes.push(active) });
  let underlyingEscapes = 0;
  const underlying = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === 'Escape' && !keyEvent.defaultPrevented) underlyingEscapes++;
  };
  document.addEventListener('keydown', underlying);
  try {
    editor.openCreate();
    const overlay = document.getElementById('savedPlaceModal')!;
    const name = overlay.querySelector<HTMLInputElement>('[data-field="name"]')!;
    name.value = 'Unsaved draft';
    name.dispatchEvent(new browser.Event('input', { bubbles: true }));
    overlay.querySelector<HTMLElement>('[data-action="pick-map"]')!.click();
    overlay.querySelector<HTMLElement>('[data-action="pick-cancel"]')!.focus();
    palette.open();
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(overlay.classList.contains('active'), true);
    assert.deepEqual(modes, [true]);
    assert.equal(underlyingEscapes, 0);
    await new Promise(resolve => setTimeout(resolve, 10));
    key('Escape');
    assert.equal(palette.panel.isVisible(), false);
    assert.equal(overlay.classList.contains('active'), true);
    assert.deepEqual(modes, [true]);
    assert.equal(underlyingEscapes, 0);
    overlay.querySelector<HTMLElement>('[data-action="pick-cancel"]')!.focus();
    key('Escape');
    assert.deepEqual(modes, [true, false]);
    assert.equal(overlay.querySelector<HTMLInputElement>('[data-field="name"]')!.value, 'Unsaved draft');
    assert.equal(overlay.classList.contains('active'), true);
    key('Escape');
    assert.equal(overlay.classList.contains('active'), false);
  } finally {
    editor.close();
    palette.destroy();
    document.removeEventListener('keydown', underlying);
  }
});

for (const [title, pick, viaPalette] of [
  ['Saved Place keeps the draft on held Escape after palette dismissal', false, true],
  ['Saved Place keeps map picking on held Escape after palette dismissal', true, true],
  ['Saved Place keeps the draft on held Escape after leaving map picking', true, false],
] as const) {
  test(title, t => {
    const modes: boolean[] = [];
    const editor = new SavedPlaceModal({ onPickLocationMode: active => modes.push(active) });
    t.after(() => editor.close());
    editor.openCreate();
    const overlay = document.getElementById('savedPlaceModal')!;
    const name = () => overlay.querySelector<HTMLInputElement>('[data-field="name"]')!;
    name().value = 'Draft';
    name().dispatchEvent(new browser.Event('input', { bubbles: true }));
    if (pick) overlay.querySelector<HTMLElement>('[data-action="pick-map"]')!.click();
    overlay.querySelector<HTMLElement>(pick ? '[data-action="pick-cancel"]' : '.modal-close')!.focus();

    if (viaPalette) {
      const palette = mountPalette(createCommandRegistry());
      t.after(() => palette.destroy());
      t.mock.timers.enable({ apis: ['setTimeout'] });
      palette.open();
      t.mock.timers.tick(1);
      assert.ok(document.activeElement === palette.panel.element().querySelector('.cmdk-v2-input'));
      assert.equal(key('Escape').defaultPrevented, true);
      assert.equal(palette.panel.isVisible(), false);
    } else {
      assert.equal(key('Escape').defaultPrevented, true);
    }

    let escaped = 0;
    const onKey = () => escaped++;
    document.addEventListener('keydown', onKey, true);
    t.after(() => document.removeEventListener('keydown', onKey, true));
    const focus = document.activeElement;
    const picking = pick && viaPalette;
    for (let i = 0; i < 2; i++) {
      assert.equal(repeatEscape().defaultPrevented, true);
      assert.equal(escaped, 0);
      assert.equal(overlay.classList.contains('active'), true);
      assert.equal(overlay.classList.contains('spm-pick-mode'), picking);
      assert.deepEqual(modes, picking ? [true] : pick ? [true, false] : []);
      assert.ok(document.activeElement === focus);
      if (!picking) assert.equal(name().value, 'Draft');
    }

    if (picking) assert.equal(key('Escape').defaultPrevented, true);
    assert.deepEqual(modes, pick ? [true, false] : []);
    assert.equal(overlay.classList.contains('active'), true);
    assert.equal(name().value, 'Draft');
    assert.equal(key('Escape').defaultPrevented, true);
    assert.equal(overlay.classList.contains('active'), false);
    assert.equal(escaped, 0);
    assert.equal(key('Escape').defaultPrevented, false);
    assert.equal(escaped, 1);
  });
}

for (const [region, name] of [['topical', 'MIT Tech Review'], ['intel', 'Chatham House']] as const) {
  test(`Sources shows and bulk toggles each ${region} name once across feeds`, t => {
    const feeds = dependencies['@/config/feeds'] as Record<string, unknown>;
    const original = { ...feeds };
    t.after(() => { Object.assign(feeds, original); });
    Object.assign(feeds, {
      FEEDS: {
        tech: [{ name: 'MIT Tech Review' }, { name: 'Alpha' }],
        research: [{ name: 'MIT Tech Review' }],
      },
      INTEL_SOURCES: [{ name: 'Chatham House' }, { name: 'Alpha' }, { name: 'Chatham House' }],
      SOURCE_REGION_MAP: {
        topical: { feedKeys: ['tech', 'research'], labelKey: 'Topical' },
        intel: { feedKeys: [], labelKey: 'Intel' },
      },
    });
    const calls: Array<[string[], boolean]> = [];
    const disabled = new Set<string>();
    const { settings, overlay } = mount({
      getDisabledSources: () => disabled,
      getAllSourceNames: () => ['Alpha', 'Chatham House', 'MIT Tech Review'],
      setSourcesEnabled(names: string[], enabled: boolean) {
        calls.push([names, enabled]);
        for (const source of names) {
          if (enabled) disabled.delete(source);
          else disabled.add(source);
        }
      },
    });
    settings.open('sources');
    overlay.querySelector<HTMLButtonElement>(`[data-region="${region}"]`)!.click();
    const rows = () => [...overlay.querySelectorAll<HTMLElement>('.source-toggle-item')].map(row => row.dataset.source);
    const counter = () => overlay.querySelector('#usSourcesCounter')?.textContent;
    assert.equal(counter(), '3/3 enabled');
    const before = rows();
    overlay.querySelector<HTMLButtonElement>('.sources-select-none')!.click();
    assert.equal(counter(), '1/3 enabled');
    const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
    filter.value = name.toLowerCase();
    filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
    overlay.querySelector<HTMLButtonElement>('.sources-select-all')!.click();
    assert.deepEqual({ before, filtered: rows(), calls }, {
      before: ['Alpha', name], filtered: [name], calls: [[['Alpha', name], false], [[name], true]],
    });
    assert.equal(counter(), '2/3 enabled');
    const otherRegion = region === 'topical' ? 'intel' : 'topical';
    overlay.querySelector<HTMLButtonElement>(`[data-region="${otherRegion}"]`)!.click();
    assert.deepEqual(rows(), ['Alpha', otherRegion === 'intel' ? 'Chatham House' : 'MIT Tech Review']);
    assert.equal(overlay.querySelector('[data-source="Alpha"]')?.classList.contains('active'), false);
    assert.equal(counter(), '2/3 enabled');
  });
}

test('credential wizard gets first use of Tab and Escape above Settings', () => {
  const { settings, overlay } = mount();
  settings.open();
  const wizard = document.createElement('div');
  wizard.className = 'setup-wizard-overlay';
  const input = document.createElement('input');
  wizard.append(input);
  document.body.append(wizard);
  try {
    input.focus();
    assert.equal(key('Tab').defaultPrevented, false);
    assert.ok(document.activeElement === input);
    assert.equal(repeatEscape().defaultPrevented, false);
    key('Escape');
    assert.equal(overlay.classList.contains('active'), true);
  } finally { wizard.remove(); settings.close(); }
});

test('Sources counts only current names while individual and filtered bulk changes preserve retired preferences', () => {
  const disabled = new Set(['Retired feed']);
  const { settings, overlay } = mount({
    getAllSourceNames: () => ['Alpha News', 'Bravo News'],
    getDisabledSources: () => disabled,
    toggleSource(name: string) {
      if (disabled.has(name)) disabled.delete(name);
      else disabled.add(name);
    },
    setSourcesEnabled(names: string[], enabled: boolean) {
      assert.deepEqual(names, ['Alpha News']);
      for (const name of names) {
        if (enabled) disabled.delete(name);
        else disabled.add(name);
      }
    },
  });
  settings.open('sources');
  const count = () => overlay.querySelector('#usSourcesCounter')?.textContent;
  assert.equal(overlay.querySelectorAll('.source-toggle-item.active').length, 2);
  assert.equal(count(), '2/2 enabled');
  const bravo = () => overlay.querySelector<HTMLElement>('[data-source="Bravo News"]')!;
  bravo().click();
  assert.equal(bravo().classList.contains('active'), false);
  assert.equal(count(), '1/2 enabled');
  bravo().click();
  const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
  filter.value = 'alpha';
  filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
  assert.equal(overlay.querySelectorAll('.source-toggle-item').length, 1);
  assert.equal(count(), '2/2 enabled');
  overlay.querySelector<HTMLButtonElement>('.sources-select-none')!.click();
  assert.equal(count(), '1/2 enabled');
  assert.deepEqual(disabled, new Set(['Retired feed', 'Alpha News']));
  overlay.querySelector<HTMLButtonElement>('.sources-select-all')!.click();
  assert.equal(count(), '2/2 enabled');
  assert.deepEqual(disabled, new Set(['Retired feed']));
});

test('Sources stays at zero with an empty catalog and retired preferences', () => {
  const disabled = new Set(['Retired feed']);
  const { settings, overlay } = mount({ getDisabledSources: () => disabled });
  settings.open('sources');
  assert.equal(overlay.querySelectorAll('.source-toggle-item').length, 0);
  assert.equal(overlay.querySelector('#usSourcesCounter')?.textContent, '0/0 enabled');
  assert.deepEqual(disabled, new Set(['Retired feed']));
});

for (const action of ['row', 'filtered None']) {
  for (const timing of ['before setup', 'queued', 'queued same source']) {
    test(`source preferences: ${action} respects a remote disable (${timing})`, async t => {
      const same = timing === 'queued same source';
      const remote = same ? '["Bravo News"]' : '["Alpha News"]';
      const { root, row, count, ctx, key, writes, snapshots, snapshotsAtWrite } =
        await sourceSync(t, timing === 'before setup' ? remote : undefined);
      if (timing === 'before setup') {
        assert.equal(count(), '1/2 enabled');
        assert.equal(row('Alpha').getAttribute('aria-pressed'), 'false');
        assert.deepEqual(snapshots, [['Alpha News']]);
      }
      const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
      filter.value = 'bravo';
      filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
      assert.ok(!row('Alpha'));
      assert.equal(row('Bravo').getAttribute('aria-pressed'), 'true');
      if (timing !== 'before setup') localStorage.setItem(key, remote);
      if (action === 'row') row('Bravo').click();
      else root.querySelector<HTMLButtonElement>('.sources-select-none')!.click();

      const expected = same ? ['Bravo News'] : ['Alpha News', 'Bravo News'];
      assert.deepEqual(JSON.parse(localStorage.getItem(key)!).sort(), expected);
      assert.deepEqual(ctx.disabledSources, new Set(expected));
      assert.deepEqual(writes.map(names => names.sort()), same ? [] : [expected]);
      assert.deepEqual(snapshotsAtWrite, same ? [] : [expected], 'news scope changes before persistence');
      assert.deepEqual(snapshots[snapshots.length - 1], expected);
      assert.equal(row('Bravo').getAttribute('aria-pressed'), 'false');
      assert.equal(count(), same ? '1/2 enabled' : '0/2 enabled');
      if (timing !== 'before setup') {
        const published = snapshots.length;
        browser.dispatchEvent(new browser.StorageEvent('storage', { key, storageArea: browser.localStorage, newValue: remote }));
        assert.deepEqual(ctx.disabledSources, new Set(expected));
        assert.equal(snapshots.length, published);
        assert.equal(writes.length, same ? 0 : 1);
      }
    });
  }
}

test('source preferences: a clear before listener setup removes the stale startup selection', async t => {
  const { ctx, row, count, snapshots, writes, key } = await sourceSync(t, null);
  assert.equal(localStorage.getItem(key), null);
  assert.deepEqual(ctx.disabledSources, new Set());
  assert.equal(row('Alpha').getAttribute('aria-pressed'), 'true');
  assert.equal(count(), '2/2 enabled');
  assert.deepEqual(snapshots, [[]]);
  assert.deepEqual(writes, []);
});

test('source preferences: filtered All enables a remotely disabled source even when local memory is unchanged', async t => {
  const { ctx, root, row, count, writes, key } = await sourceSync(t);
  const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
  filter.value = 'bravo';
  filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
  assert.ok(!row('Alpha'));
  localStorage.setItem(key, '["Bravo News"]');
  assert.deepEqual(ctx.disabledSources, new Set());
  root.querySelector<HTMLButtonElement>('.sources-select-all')!.click();
  assert.deepEqual(writes, [[]]);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)!), []);
  assert.deepEqual(ctx.disabledSources, new Set());
  assert.equal(row('Bravo').getAttribute('aria-pressed'), 'true');
  assert.equal(count(), '2/2 enabled');
});

for (const action of ['row', 'filtered None']) {
  for (const remote of ['none', 'queued', 'delivered']) {
    test(`source preferences: ${action} retains a failed disable (remote change: ${remote})`, async t => {
      const { ctx, root, row, key, writes, count, snapshotsAtWrite, deliver } = await sourceSync(t, undefined, true);
      row('Alpha').click();
      assert.equal(localStorage.getItem(key), null);
      assert.equal(row('Alpha').getAttribute('aria-pressed'), 'false');
      const unrelated = '["Retired"]';
      if (remote === 'delivered') deliver(unrelated);
      if (remote === 'queued') localStorage.setItem(key, unrelated);
      assert.deepEqual(writes, [['Alpha News']], 'no automatic retry');
      assert.equal(count(), '1/2 enabled');
      if (action === 'row') row('Bravo').click();
      else {
        const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
        filter.value = 'bravo';
        filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
        assert.ok(!row('Alpha'));
        root.querySelector<HTMLButtonElement>('.sources-select-none')!.click();
      }
      const expected = ['Alpha News', 'Bravo News'];
      if (remote !== 'none') expected.push('Retired');
      assert.deepEqual(JSON.parse(localStorage.getItem(key)!).sort(), expected);
      assert.deepEqual(ctx.disabledSources, new Set(expected));
      assert.deepEqual(snapshotsAtWrite, [['Alpha News'], ['Alpha News', 'Bravo News']]);
      assert.equal(count(), '0/2 enabled');
      if (remote === 'queued') {
        browser.dispatchEvent(new browser.StorageEvent('storage', { key, storageArea: browser.localStorage, newValue: unrelated }));
        assert.deepEqual(ctx.disabledSources, new Set(expected));
      }
      deliver('["Bravo News"]');
      assert.deepEqual(ctx.disabledSources, new Set(['Bravo News']));
      assert.equal(writes.length, 2);
    });
  }
}

test('source preferences: a failed enable followed by a disable persists a same-size swap', async t => {
  const { row, ctx, key, writes, snapshotsAtWrite } = await sourceSync(t, '["Alpha News"]', true);
  row('Alpha').click();
  assert.equal(localStorage.getItem(key), '["Alpha News"]');
  assert.equal(row('Alpha').getAttribute('aria-pressed'), 'true');
  row('Bravo').click();
  assert.deepEqual(writes, [[], ['Bravo News']]);
  assert.deepEqual(snapshotsAtWrite, [[], ['Bravo News']]);
  assert.deepEqual(ctx.disabledSources, new Set(['Bravo News']));
  assert.equal(localStorage.getItem(key), '["Bravo News"]');
});

test('source preferences: undoing a failed disable needs no write and leaves no pending edit', async t => {
  const { row, count, key, writes, ctx } = await sourceSync(t, undefined, true);
  row('Alpha').click();
  row('Alpha').click();
  assert.equal(count(), '2/2 enabled');
  assert.deepEqual(writes, [['Alpha News']]);
  assert.equal(localStorage.getItem(key), null);
  row('Bravo').click();
  assert.deepEqual(ctx.disabledSources, new Set(['Bravo News']));
  assert.deepEqual(writes, [['Alpha News'], ['Bravo News']]);
});

test('source preferences: remote acknowledgement retires a failed edit before a later remote reversal', async t => {
  const { row, count, writes, deliver, ctx } = await sourceSync(t, undefined, true);
  row('Alpha').click();
  deliver('["Alpha News"]');
  assert.equal(count(), '1/2 enabled');
  deliver('[]');
  assert.equal(row('Alpha').getAttribute('aria-pressed'), 'true');
  row('Bravo').click();
  assert.deepEqual(ctx.disabledSources, new Set(['Bravo News']));
  assert.deepEqual(writes, [['Alpha News'], ['Bravo News']]);
});

test('source preferences: filtered None on an already disabled pending row does not retry or republish', async t => {
  const { row, root, reads, snapshots, writes, key } = await sourceSync(t, undefined, true);
  row('Alpha').click();
  const readCount = reads.mock.callCount();
  const filter = browser.document.querySelector<typeof browser.HTMLInputElement.prototype>('.sources-search input')!;
  filter.value = 'alpha';
  filter.dispatchEvent(new browser.Event('input', { bubbles: true }));
  assert.ok(!row('Bravo'));
  root.querySelector<HTMLButtonElement>('.sources-select-none')!.click();
  assert.deepEqual(writes, [['Alpha News']]);
  assert.equal(localStorage.getItem(key), null);
  assert.equal(reads.mock.callCount(), readCount);
  assert.deepEqual(snapshots, [['Alpha News']]);
  assert.equal(row('Alpha').getAttribute('aria-pressed'), 'false');
});

function placePicker(t: import('node:test').TestContext) {
  const modes: boolean[] = [];
  let select: ((lat: number, lon: number) => void) | null = null;
  const editor = new SavedPlaceModal({
    onPickLocationMode: (active, callback) => { modes.push(active); select = callback; },
  });
  t.after(() => editor.close());
  editor.openCreate();
  const overlay = document.getElementById('savedPlaceModal')!;
  const field = (key: string) => overlay.querySelector<HTMLInputElement>(`[data-field="${key}"]`)!;
  const pin = () => overlay.querySelector<HTMLButtonElement>('[data-action="pick-map"]')!;
  const cancel = () => overlay.querySelector<HTMLButtonElement>('[data-action="pick-cancel"]')!;
  field('name').value = 'Named draft';
  browser.document.querySelector('#spm-name')!.dispatchEvent(new browser.Event('input', { bubbles: true }));
  const focus = t.mock.fn();
  overlay.addEventListener('focusin', focus);
  return { editor, field, pin, cancel, modes, focus, pick: () => select!(0, 0) };
}

test('Saved Place picker focuses Cancel', t => {
  const { pin, cancel, modes } = placePicker(t);
  pin().focus();
  pin().click();
  assert.equal(document.activeElement === cancel(), true, 'Cancel focused');
  assert.deepEqual(modes, [true]);
});

for (const via of ['Escape', 'Cancel', 'map']) {
  test(`Saved Place picker returns to Pin after ${via}`, t => {
    const { pin, cancel, modes, pick, field } = placePicker(t);
    const original = pin();
    original.click();
    cancel().focus();
    if (via === 'Escape') assert.equal(key('Escape').defaultPrevented, true);
    if (via === 'Cancel') cancel().click();
    if (via === 'map') {
      const map = document.createElement('button');
      document.body.append(map);
      map.focus();
      pick();
    }
    assert.equal(original.isConnected, false);
    assert.equal(document.activeElement === pin(), true, 'Pin focused');
    assert.deepEqual(modes, [true, false]);
    assert.equal(field('name').value, 'Named draft');
    for (const coord of ['lat', 'lon']) assert.equal(field(coord).value, via === 'map' ? '0.000000' : '');
  });
}

test('Saved Place picker closes without transient focus', t => {
  const { editor, pin, cancel, focus, modes } = placePicker(t);
  pin().click();
  cancel().focus();
  focus.mock.resetCalls();
  editor.close();
  assert.equal(focus.mock.callCount(), 0, 'close transfers');
  assert.deepEqual(modes, [true, false]);
});

test('Saved Place picker yields to the palette', t => {
  const { pin, pick, focus, modes, field } = placePicker(t);
  const palette = mountPalette(createCommandRegistry());
  t.after(() => palette.destroy());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pin().click();
  palette.open();
  t.mock.timers.tick(1);
  const input = palette.panel.element().querySelector('.cmdk-v2-input')!;
  assert.equal(document.activeElement === input, true);
  focus.mock.resetCalls();
  pick();
  assert.equal(focus.mock.callCount(), 0, 'palette transfers');
  assert.equal(document.activeElement === input, true);
  assert.deepEqual(modes, [true, false]);
  assert.equal(field('name').value, 'Named draft');
});

for (const state of ['returned', 'closed', 'palette']) {
  test(`Saved Place picker ignores a stale name frame when ${state}`, t => {
    const frames: FrameRequestCallback[] = [];
    t.mock.method(globalThis, 'requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    const { editor, pin, cancel, focus } = placePicker(t);
    if (state === 'returned') {
      pin().click();
      cancel().click();
    } else if (state === 'closed') editor.close();
    else {
      const palette = mountPalette(createCommandRegistry());
      t.after(() => palette.destroy());
      palette.open();
    }
    focus.mock.resetCalls();
    assert.ok(frames.length > 0);
    for (const frame of frames) frame(0);
    assert.equal(focus.mock.callCount(), 0, 'stale frame transfers');
  });
}

for (const target of ['Pin', 'Cancel']) {
  test(`Saved Place picker blocks held Enter on ${target}`, t => {
    const { pin, cancel, field } = placePicker(t);
    const dispatch = (key = 'Enter', repeat = true) => {
      const event = new browser.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
      browser.document.activeElement!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    field('name').focus();
    assert.equal(dispatch(), false);
    if (target === 'Cancel') pin().click();
    const button = target === 'Pin' ? pin() : cancel();
    button.focus();
    assert.equal(dispatch(), true, 'held Enter blocked');
    assert.equal(dispatch('Enter', false), false);
    assert.equal(dispatch(' '), false);
    assert.equal(document.activeElement === button, true);
  });
}
