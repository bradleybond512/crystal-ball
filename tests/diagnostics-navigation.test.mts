import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, afterEach } from 'node:test';
import { Window } from 'happy-dom';
import ts from 'typescript';
import vm from 'node:vm';
import { buildBuiltinCommands } from '../src/services/command-palette/built-in-commands.ts';
import { PANEL_METADATA, LIBRARY_DOMAIN_LABELS } from '../src/config/panel-metadata.ts';
import { DEFAULT_PANELS } from '../src/config/panels.ts';
import { buildLibraryView } from '../src/services/home-shell/library-view.ts';
import { parseDeckPins } from '../src/services/home-shell/deck-view.ts';
import { bindGodsVisionControls } from '../src/app/gods-vision-events.ts';
import { destroyUniquePanels } from '../src/app/panel-lifecycle.ts';
import { icon } from '../src/components/ui/icons.ts';
import { SavedPlacesFilterService } from '../src/services/intelligence/saved-places-filter.ts';
import { createSavedPlacesStore } from '../src/services/saved-places.ts';
import { escapeHtml } from '../src/utils/sanitize.ts';

const browser = new Window({ url: 'http://127.0.0.1/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, HTMLElement: browser.HTMLElement,
  Element: browser.Element, CustomEvent: browser.CustomEvent,
  Node: browser.Node, CSS: browser.CSS, localStorage: browser.localStorage,
  MutationObserver: browser.MutationObserver,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
});
const { installShortcuts } = await import('../src/services/keyboard/shortcut-bootstrap.ts');
const { HelpOverlay } = await import('../src/components/HelpOverlay.ts');
after(() => browser.happyDOM.abort());
const forbiddenActions: string[] = [];
for (const name of ['cb:run-self-test', 'cb:export-diagnostic-bundle', 'cb:restart-local-engine', 'cb:clear-traffic', 'cb:toggle-verbose-log']) {
  document.addEventListener(name, () => forbiddenActions.push(name));
}
afterEach(() => {
  document.body.replaceChildren();
  assert.deepEqual(forbiddenActions.splice(0), [], 'navigation never triggers privileged or diagnostic actions');
});
const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
function methods(file, className, names, globals = {}) {
  const parsed = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find((entry) => ts.isClassDeclaration(entry) && entry.name?.text === className);
  const members = names.map((name) => {
    const method = declaration.members.find((entry) => entry.name?.getText(parsed) === name);
    assert.ok(method, `${className}.${name} exists`); return method.getText(parsed);
  });
  return vm.runInNewContext(ts.transpileModule(`class Subject { ${members.join('\n')} }; Subject.prototype;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, { document, CustomEvent, HTMLElement, ...globals });
}

test('Diagnostics port reaches the existing panel before Home exists and visibly respects disabled/unavailable panels', async () => {
  const toasts = [];
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', ['openDiagnostics', 'navigateToPanel'], {
    DEFAULT_PANELS, showToast: (toast) => toasts.push(toast), flashPanelHighlight: () => {},
  });
  let mounts = 0; let scrolls = 0;
  const element = document.createElement('section'); document.body.append(element);
  Object.defineProperty(element, 'offsetParent', { get: () => document.body });
  element.scrollIntoView = () => scrolls++;
  const panel = { getElement: () => element };
  const enabled = { enabled: true };
  const subject = Object.assign(Object.create(prototype), {
    homeShell: null, ctx: { panels: { 'system-diagnostic': panel }, panelSettings: { 'system-diagnostic': enabled } },
    mountLazyPanel: async () => { mounts++; return null; },
  });
  subject.openDiagnostics(); await Promise.resolve();
  subject.openDiagnostics(); await Promise.resolve();
  assert.deepEqual([scrolls, mounts, toasts.length], [2, 0, 0], 'same mounted panel is reused');
  delete subject.ctx.panels['system-diagnostic']; enabled.enabled = false;
  subject.openDiagnostics(); await Promise.resolve();
  assert.equal(mounts, 0, 'navigation never enables or constructs a disabled panel');
  assert.match(toasts.at(-1).title, /turned off/);
  enabled.enabled = true;
  subject.openDiagnostics(); await new Promise((done) => setTimeout(done, 0));
  assert.equal(mounts, 1); assert.match(toasts.at(-1).message, /unavailable/);
  assert.deepEqual(enabled, { enabled: true });
});

test('visible Home receives the same Diagnostics ID; hidden Home uses classic navigation', () => {
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', ['openDiagnostics']);
  const calls = [];
  const listener = (event) => calls.push(['home', event.detail.panelKey]);
  document.addEventListener('cb:open-panel', listener);
  try {
    let visible = true;
    const subject = Object.assign(Object.create(prototype), {
      homeShell: { isVisible: () => visible }, navigateToPanel: (id) => calls.push(['classic', id]),
    });
    subject.openDiagnostics(); visible = false; subject.openDiagnostics();
    assert.deepEqual(calls, [['home', 'system-diagnostic'], ['classic', 'system-diagnostic']]);
  } finally { document.removeEventListener('cb:open-panel', listener); }
});

test('actual navigation owner reinstall/destroy leaves one Diagnostics listener and one registry-backed Help', () => {
  let navigations = 0;
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', [
    'openDiagnostics', 'installNavigationShortcuts', 'destroyNavigationShortcuts',
  ], { installShortcuts, HelpOverlay, getMode: () => null, setMode: () => assert.fail('navigation changed Ghost mode') });
  const subject = Object.assign(Object.create(prototype), {
    ctx: { isDesktopApp: false }, homeShell: null,
    navigateToPanel: (id) => { assert.equal(id, 'system-diagnostic'); navigations++; },
  });
  try {
    subject.installNavigationShortcuts();
    document.dispatchEvent(new CustomEvent('cb:open-diagnostics'));
    subject.installNavigationShortcuts();
    document.dispatchEvent(new CustomEvent('cb:open-diagnostics'));
    assert.equal(navigations, 2);
    assert.equal(document.querySelectorAll('.help-overlay').length, 1);
    document.dispatchEvent(new CustomEvent('cb:toggle-help'));
    assert.equal(document.querySelector<HTMLElement>('.help-overlay').hidden, false);
    subject.destroyNavigationShortcuts();
    document.dispatchEvent(new CustomEvent('cb:open-diagnostics'));
    document.dispatchEvent(new CustomEvent('cb:toggle-help'));
    assert.equal(navigations, 2);
    assert.equal(document.querySelector('.help-overlay') === null, true);
  } finally { subject.destroyNavigationShortcuts(); }
});

test('desktop rebinding and teardown release proximity controls and never own Settings requests', (t) => {
  const desktop = new Window();
  t.after(() => desktop.happyDOM.abort());
  const places = createSavedPlacesStore(null);
  const first = places.addPlace({ name: 'First', lat: 0, lon: 0 });
  const home = places.addPlace({ name: '<b>Home</b> & work', lat: 1, lon: 1 });
  const filter = new SavedPlacesFilterService({
    adapter: { list: places.getPlaces, get: places.getPlace, subscribe: places.subscribe },
  });
  t.after(() => filter.resetForTesting());
  const changes: (string | null)[] = [];
  t.after(filter.subscribe(ctx => changes.push(ctx.activePlaceId)));
  let hasPrimary = true;
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', [
    '_initModeSelector', 'destroy', 'destroyNavigationShortcuts',
  ], {
    document: desktop.document, icon, escapeHtml, destroyUniquePanels,
    getSavedPlacesFilterService: () => filter, getSavedPlaces: () => [first, home],
    getPrimarySavedPlace: () => hasPrimary ? home : null,
    getMode: () => null, tryInvokeTauri: async () => {}, initModeTransitionCards() {}, initPanelCorrelation() {},
  });
  let opens = 0;
  const requestSettings = () => desktop.document.dispatchEvent(new desktop.CustomEvent('wm:open-settings'));
  const subject = Object.assign(Object.create(prototype), {
    ctx: { isDesktopApp: true, panels: {}, newsPanels: {}, unifiedSettings: { open: () => opens++ } },
    panelDragCleanupHandlers: [], lazyFactories: new Map(), _applyModePanelOrder() {},
  });
  const button = desktop.document.createElement('button');
  button.id = 'savedPlacesFilterBtn';
  desktop.document.body.append(button);
  subject._initModeSelector();
  subject._initModeSelector();
  requestSettings();
  assert.equal(opens, 0, 'the active settings owner alone handles desktop requests');
  assert.equal(button.textContent.trim(), 'Proximity: OFF');
  button.click();
  assert.deepEqual(changes, [home.id]);
  assert.equal(button.textContent.trim(), home.name);
  assert.equal(button.classList.contains('mac-ghost-mode-active'), true);
  button.querySelector('svg')!.dispatchEvent(new desktop.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(changes, [home.id, null]);
  assert.equal(button.classList.contains('mac-ghost-mode-active'), false);

  hasPrimary = false;
  const replacement = desktop.document.createElement('button');
  replacement.id = button.id;
  button.replaceWith(replacement);
  replacement.click();
  assert.equal(replacement.textContent.trim(), first.name);
  subject.destroy();
  subject.destroy();
  requestSettings();
  assert.equal(opens, 0, 'a retired layout cannot reopen Settings');
  replacement.click();
  assert.equal(filter.getContext().activePlaceId, first.id);
  filter.deactivate();
  assert.deepEqual(changes, [home.id, null, first.id, null]);
  assert.equal(replacement.textContent.trim(), first.name, 'the released layout must not repaint');
});

test('successful panel creation defers onboarding until Settings is ready, once per live workspace', async () => {
  const file = 'src/app/panel-layout.ts';
  const parsed = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const layout = parsed.statements.find(entry => ts.isClassDeclaration(entry) && entry.name?.text === 'PanelLayoutManager') as ts.ClassDeclaration;
  const method = (name: string) => layout.members.find(entry => entry.name?.getText(parsed) === name) as ts.MethodDeclaration;
  const statements = method('createPanels').body!.statements;
  const tracker = statements.findIndex(entry => entry.getText(parsed) === 'this.startLastViewedTracker();');
  assert.ok(tracker >= 0);
  const finish = statements.slice(tracker + 1).map(entry => entry.getText(parsed)).join('\n');
  const members = ['wirePlaceCallbacks', 'maybeShowOnboarding', 'destroy', 'destroyNavigationShortcuts'];
  const compiled = ts.transpileModule(`class Subject {
    finish() { ${finish} }
    ${members.map(name => method(name).getText(parsed)).join('\n')}
  }; Subject;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  let loads = 0;
  let shown = 0;
  const errors: unknown[] = [];
  class WelcomeFlow {
    static shouldShow() { return true; }
    show() { shown++; }
  }
  const Subject = vm.runInNewContext(compiled, {
    document, destroyUniquePanels, console: { error: (...args) => errors.push(args) },
    require(id: string) { assert.equal(id, '@/components/WelcomeFlow'); loads++; return { WelcomeFlow }; },
  });
  const workspace = () => Object.assign(new Subject(), {
    ctx: { panels: {}, newsPanels: {} }, panelDragCleanupHandlers: [], lazyFactories: new Map(),
  });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const isolated = workspace();
  const create = () => {};
  const edit = () => {};
  const places: unknown[][] = [];
  isolated._savedPlaceOpenCreate = create;
  isolated._savedPlaceOpenEdit = edit;
  isolated.ctx.unifiedSettings = { setPlaceCallbacks: (...args) => places.push(args) };
  isolated.wirePlaceCallbacks();
  assert.deepEqual(places, [[create, edit]]);
  const live = workspace();
  live.finish();
  live.wirePlaceCallbacks();
  await settle();
  assert.equal(loads, 0, 'onboarding requires successful panel creation and live Settings');
  live.ctx.unifiedSettings = {};
  live.wirePlaceCallbacks();
  live.wirePlaceCallbacks();
  await settle();
  assert.equal(shown, 1, 'missing saved-place callbacks must not block or duplicate onboarding');
  live.destroy();

  const retired = workspace();
  retired.finish();
  retired.destroy();
  retired.ctx.unifiedSettings = {};
  retired.wirePlaceCallbacks();
  await settle();
  assert.equal(loads, 1, 'retired layouts cannot start an import');
  const loading = workspace();
  loading.finish();
  loading.ctx.unifiedSettings = {};
  loading.wirePlaceCallbacks();
  loading.destroy();
  await settle();
  assert.deepEqual(errors, []);
  assert.equal(shown, 1, 'a retired workspace cannot show onboarding even if the import was pending');
});

test('isolated panel boot installs the real globe shortcut and releases its owned listener', () => {
  class IsolatedPanel {
    private readonly element = document.createElement('section');
    getElement(): HTMLElement { return this.element; }
  }
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', [
    'createPanels', 'installNavigationShortcuts', 'destroyNavigationShortcuts',
  ], {
    LiveWebcamsPanel: IsolatedPanel, UnifiedWebcamPanel: IsolatedPanel, PinnedWebcamsPanel: IsolatedPanel,
    installShortcuts, HelpOverlay, getMode: () => null,
    setMode: () => assert.fail('globe shortcut changed Ghost mode'),
  });
  document.body.innerHTML = '<div id="panelsGrid"></div>';
  const leaves: string[] = [];
  const subject = Object.assign(Object.create(prototype), {
    isolatedPanelKeys: ['live-webcams', 'unified-webcams', 'pinned-webcams'],
    ctx: { isDesktopApp: false, panels: {} },
    mountAlertShelf: () => leaves.push('alerts'),
    bindSidebarNavigation: () => leaves.push('sidebar'),
    openDiagnostics: () => assert.fail('globe shortcut opened Diagnostics'),
  });
  let globeActions = 0;
  const releaseControls = bindGodsVisionControls(document, () => { globeActions++; });
  try {
    subject.createPanels();
    const key = new browser.KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true });
    document.body.dispatchEvent(key);
    assert.equal(globeActions, 1, 'isolated boot must route G through the actual globe action owner once');
    assert.equal(key.defaultPrevented, true);
    assert.deepEqual(leaves, ['alerts', 'sidebar']);
    assert.deepEqual(Object.keys(subject.ctx.panels), ['live-webcams', 'unified-webcams', 'pinned-webcams']);
    assert.equal(document.querySelectorAll('#panelsGrid > section').length, 3);
    assert.equal(document.querySelectorAll('.help-overlay').length, 1);
    subject.destroyNavigationShortcuts();
    const afterDestroy = new browser.KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true });
    document.body.dispatchEvent(afterDestroy);
    assert.equal(globeActions, 1, 'owned teardown must remove the isolated boot shortcut');
    assert.equal(afterDestroy.defaultPrevented, false);
    assert.equal(document.querySelector('.help-overlay') === null, true);
  } finally {
    subject.destroyNavigationShortcuts();
    releaseControls();
  }
});

test('registry primary Ghost restores the prior mode while the actual desktop alias retains legacy clearing', () => {
  const exports = {};
  const compiled = ts.transpileModule(source('src/services/mode-manager.ts'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('require', 'exports', compiled)((id) => {
    assert.equal(id, '@/services/comms-plan'); return { buildPrimaryCommsMessage: () => assert.fail('no clipboard action') };
  }, exports);
  const mode = exports as typeof import('../src/services/mode-manager.ts');
  const prototype = methods('src/app/panel-layout.ts', 'PanelLayoutManager', [
    'openDiagnostics', 'installNavigationShortcuts', 'destroyNavigationShortcuts',
  ], { installShortcuts, HelpOverlay, getMode: mode.getMode, setMode: mode.setMode });
  const subject = Object.assign(Object.create(prototype), { ctx: { isDesktopApp: true }, homeShell: null });
  const primary = () => mode.toggleGhostMode();
  document.addEventListener('wm:toggle-ghost-mode', primary);
  const button = document.createElement('button'); document.body.append(button); button.focus();
  const key = (init) => button.dispatchEvent(new browser.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  try {
    subject.installNavigationShortcuts(); mode.setMode('gods-vision');
    key({ key: 'G', metaKey: true, shiftKey: true });
    assert.equal(mode.getMode(), 'ghost'); assert.equal(mode.getGhostRefreshMultiplier(), 5);
    key({ key: 'G', ctrlKey: true, shiftKey: true }); assert.equal(mode.getMode(), 'gods-vision');
    key({ key: 'm', metaKey: true }); assert.equal(mode.getMode(), 'ghost');
    key({ key: 'm', metaKey: true }); assert.equal(mode.getMode(), null);
  } finally {
    subject.destroyNavigationShortcuts(); document.removeEventListener('wm:toggle-ghost-mode', primary);
  }
});

test('nested Home Diagnostics button dispatches only the navigation intent', () => {
  assert.match(source('src/components/HomeShellOverlay.ts'), /button\('home-shell-diagnostics', 'diagnostics', 'Diagnostics'\)/);
  const prototype = methods('src/components/HomeShellOverlay.ts', 'HomeShellOverlay', ['onClick']);
  const target = document.createElement('span');
  const button = document.createElement('button'); button.dataset.action = 'diagnostics'; button.append(target);
  const events = [];
  const listener = () => events.push('diagnostics');
  document.addEventListener('cb:open-diagnostics', listener);
  try { prototype.onClick.call({}, { target }); } finally { document.removeEventListener('cb:open-diagnostics', listener); }
  assert.deepEqual(events, ['diagnostics']);
});

test('live palette Diagnostics/HUD/Ghost/globe commands dispatch the existing action intents only', () => {
  const calls = [];
  const commands = buildBuiltinCommands({ dispatch: (event, detail) => calls.push([event, detail]), panels: DEFAULT_PANELS });
  const expected = [
    ['navigation:diagnostics', 'Open Diagnostics', 'cb:open-diagnostics'],
    ['action:toggle-analyst-hud', 'Toggle Analyst HUD', 'cb:toggle-analyst-hud'],
    ['action:toggle-ghost-mode', 'Toggle Ghost Mode', 'wm:toggle-ghost-mode'],
    ['nav:gods-vision', "Go to God's Vision", 'cb:toggle-gods-vision'],
  ];
  for (const [id, title, event] of expected) {
    const command = commands.find((entry) => entry.id === id);
    assert.ok(command, id); assert.equal(command.title, title); command.action();
    assert.deepEqual(calls.at(-1), [event, undefined]);
  }
  assert.ok(commands.find((entry) => entry.id === 'nav:gods-vision').keywords.includes("god's eye"));
  assert.equal(calls.length, 4);
  assert.ok(calls.every(([event]) => !/self-test|export|restart|debug|clear/.test(event)));
});

test('actual Library projection keeps specialists in More/search and their direct panel commands', () => {
  const inputs = { metadata: PANEL_METADATA, names: DEFAULT_PANELS, domainLabels: LIBRARY_DOMAIN_LABELS };
  const before = JSON.stringify(DEFAULT_PANELS);
  const view = buildLibraryView(inputs, '');
  const system = view.domains.find((domain) => domain.domain === 'system-health');
  assert.deepEqual(system.featured.map(({ panelId }) => panelId).sort(), ['source-confidence', 'system-diagnostic']);
  const calls = [];
  const commands = buildBuiltinCommands({ dispatch: (name, detail) => calls.push([name, detail]), panels: DEFAULT_PANELS });
  for (const panelId of ['algorithm-diagnostic', 'feed-health', 'self-test']) {
    assert.ok(PANEL_METADATA[panelId]);
    assert.ok(system.rest.some((panel) => panel.panelId === panelId), `${panelId} in More`);
    const result = buildLibraryView(inputs, panelId).domains.find((domain) => domain.domain === 'system-health');
    assert.ok(result.rest.some((panel) => panel.panelId === panelId), `${panelId} searchable`);
    commands.find((command) => command.id === `panel:${panelId}`).action();
    assert.deepEqual(calls.at(-1), ['cb:navigate-panel', { panelKey: panelId }]);
  }
  assert.equal(JSON.stringify(DEFAULT_PANELS), before, 'projection and commands preserve enable state');
  const pins = ['self-test', 'feed-health', 'algorithm-diagnostic'];
  assert.deepEqual(parseDeckPins(JSON.stringify(pins), new Set(Object.keys(DEFAULT_PANELS))), pins, 'existing specialist pins survive');
});

async function searchShortcuts(t: import('node:test').TestContext) {
  const { CommandPalettePanel } = await import('../src/components/CommandPalettePanel.ts');
  const { createCommandRegistry } = await import('../src/services/command-palette/command-registry.ts');
  const registry = createCommandRegistry();
  registry.register({ id: 'local', title: 'Local', category: 'action', keywords: [], action: () => assert.fail() });
  const panel = new CommandPalettePanel({ registry });
  panel.mount(document.body);
  const button = document.createElement('button');
  const editor = document.createElement('input');
  document.body.append(button, editor);
  const dependencies: Record<string, unknown> = {
    '@/config': { SITE_VARIANT: 'happy' },
    '@/config/commands': { COMMANDS: [] },
    '@/services/i18n': { t: (key: string) => key },
    '@/services/country-instability': { calculateCII: () => [], TIER1_COUNTRIES: {} },
    '@/services/saved-places': { getSavedPlaces: () => [] },
    '@/services/analytics': { trackSearchUsed() {} },
    '@/utils/sanitize': { escapeHtml },
  };
  function load(file: string) {
    const exports = {};
    const compiled = ts.transpileModule(source(file).replace(/import\.meta\.env/g, 'viteEnv'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    vm.runInNewContext(compiled, {
      document, window, HTMLElement, Element, Node, localStorage, viteEnv: {}, exports,
      require: (id: string) => dependencies[id] ?? {},
    });
    return exports;
  }
  dependencies['@/services/keyboard/shortcut-registry'] = load('src/services/keyboard/shortcut-registry.ts');
  dependencies['@/components'] = load('src/components/SearchModal.ts');
  const { SearchManager } = load('src/app/search-manager.ts') as typeof import('../src/app/search-manager.ts');
  const ctx = {
    container: document.body, panels: {}, allNews: [], latestMarkets: [], latestPredictions: [],
  } as unknown as import('../src/app/app-context.ts').AppContext;
  const manager = new SearchManager(ctx, { openCountryBriefByCode: () => assert.fail() });
  const indexed = t.mock.method(manager, 'updateSearchIndex');
  const toggle = t.mock.fn(() => panel.toggle());
  document.addEventListener('cb:toggle-cmdk', toggle);
  const handles = installShortcuts();
  manager.init();
  const modal = ctx.searchModal!;
  t.after(() => {
    manager.destroy(); handles.destroy();
    document.removeEventListener('cb:toggle-cmdk', toggle);
    panel.unmount(); modal.close();
  });
  const key = (modifier: 'metaKey' | 'ctrlKey', target = document.activeElement!, options = {}, canceled = false) => {
    const event = new browser.KeyboardEvent('keydown', { key: 'k', [modifier]: true, bubbles: true, cancelable: true, ...options });
    if (canceled) event.preventDefault();
    target.dispatchEvent(event as unknown as Event);
    return event.defaultPrevented;
  };
  const counts = () => [toggle.mock.callCount(), indexed.mock.callCount()];
  return { button, editor, panel, modal, handles, manager, key, counts };
}

for (const order of ['registry first', 'Classic first']) {
  test(`held search shortcuts suppress browser defaults without changing ownership (${order})`, async t => {
    const { button, modal, panel, key, counts } = await searchShortcuts(t);
    if (order === 'Classic first') {
      const replacement = installShortcuts();
      t.after(() => replacement.destroy());
    }
    const held = (target: HTMLElement) => {
      target.focus();
      for (const modifier of ['metaKey', 'ctrlKey'] as const) {
        assert.equal(key(modifier, target, { repeat: true }), true, modifier + ' ' + target.className);
        assert.ok(document.activeElement === target);
        assert.deepEqual(counts(), [0, 0]);
      }
    };
    held(button);
    assert.ok(!modal.isOpen() && !panel.isVisible());
    modal.open();
    held(document.querySelector<HTMLInputElement>('.search-input')!);
    assert.ok(modal.isOpen() && !panel.isVisible());
    modal.close();
    panel.show();
    held(panel.element().querySelector('input')!);
    held(panel.element().querySelector('button')!);
    assert.ok(panel.isVisible() && !modal.isOpen());
  });
}

for (const modifier of ['metaKey', 'ctrlKey'] as const) {
  test(`Classic Search consumes ${modifier}+Shift+O outside its input until hidden or closed`, async t => {
    const { button, modal, key, counts } = await searchShortcuts(t);
    const toggle = t.mock.fn();
    document.addEventListener('cb:toggle-home-shell', toggle);
    t.after(() => document.removeEventListener('cb:toggle-home-shell', toggle));
    const press = () => key(modifier, document.activeElement!, { key: 'O', shiftKey: true });
    modal.registerSource('place', [{ id: 'river', title: 'River', data: {} }]);
    modal.open();
    const input = document.querySelector<HTMLInputElement>('.search-input')!;
    const results = document.querySelector<HTMLElement>('.search-results')!;
    input.value = 'river';
    input.dispatchEvent(new browser.Event('input') as unknown as Event);
    assert.ok(results.querySelector('.search-result-item.selected'));
    assert.equal(press(), false, 'typing retains the original input policy');
    assert.ok(document.activeElement === input);
    results.tabIndex = 0;
    results.focus();
    for (const target of [results, document.body, button]) {
      if (target === document.body) results.blur();
      if (target === button) button.focus();
      assert.ok(document.activeElement === target);
      assert.equal(press(), true);
      assert.equal(toggle.mock.callCount(), 0);
      assert.ok(modal.isOpen() && document.activeElement === target);
      assert.equal(input.value, 'river');
      assert.deepEqual(counts(), [0, 0]);
    }
    const overlay = document.querySelector<HTMLElement>('.search-overlay')!;
    overlay.hidden = true;
    assert.ok(press());
    assert.equal(toggle.mock.callCount(), 1);
    overlay.hidden = false;
    modal.close();
    button.focus();
    assert.ok(press());
    assert.equal(toggle.mock.callCount(), 2);
  });
}

test('reinstalling the registry after Classic Search still leaves Control+K with a single owner', async t => {
  const { button, modal, panel, key, counts } = await searchShortcuts(t);
  const replacement = installShortcuts();
  t.after(() => replacement.destroy());
  button.focus();
  assert.ok(key('ctrlKey'));
  assert.ok(modal.isOpen() && !panel.isVisible());
  assert.deepEqual(counts(), [0, 1]);
  assert.ok(key('ctrlKey'));
  assert.ok(!modal.isOpen() && !panel.isVisible());
  button.focus();
  assert.ok(key('metaKey'));
  assert.ok(panel.isVisible() && !modal.isOpen());
  panel.element().querySelector('button')!.focus();
  assert.ok(key('ctrlKey'));
  assert.ok(!modal.isOpen() && !panel.isVisible());
  assert.deepEqual(counts(), [2, 1]);
});

const inactiveRoots = [
  ['hidden', ''], ['inert', ''], ['aria-hidden', 'true'], ['class', 'closing'],
  ['style', 'display:none'], ['style', 'visibility:hidden'],
] as const;

for (const modifier of ['metaKey', 'ctrlKey'] as const) {
  test(`${modifier}+K opens only the palette and protects its query until a fresh row toggle`, async t => {
    const { button, panel, modal, key, counts } = await searchShortcuts(t);
    button.focus();
    assert.ok(key(modifier));
    assert.deepEqual(counts(), [1, 0]);
    assert.ok(panel.isVisible() && !modal.isOpen());
    await new Promise(resolve => setTimeout(resolve, 0));
    const input = panel.element().querySelector('input')!;
    assert.ok(document.activeElement === input);
    input.value = 'Local';
    input.dispatchEvent(new browser.Event('input', { bubbles: true }) as unknown as Event);
    for (const repeat of [false, true]) {
      assert.ok(key(modifier, input, { repeat }));
      assert.ok(document.activeElement === input && panel.isVisible() && !modal.isOpen());
      assert.equal(input.value, 'Local');
      assert.deepEqual(counts(), [1, 0]);
    }
    const row = panel.element().querySelector('button')!;
    row.focus();
    assert.ok(key(modifier, row, { repeat: true }));
    assert.ok(document.activeElement === row && panel.isVisible());
    assert.deepEqual(counts(), [1, 0]);
    assert.ok(key(modifier));
    assert.deepEqual(counts(), [2, 0]);
    assert.ok(!panel.isVisible() && !modal.isOpen());
  });

  test(`${modifier}+K dismisses visible Classic Search from outside its input without toggling the palette`, async t => {
    const { button, modal, panel, key, counts } = await searchShortcuts(t);
    for (const target of ['body', 'button', 'results']) {
      modal.open();
      const results = document.querySelector<HTMLElement>('.search-results')!;
      results.tabIndex = 0;
      if (target === 'body') document.querySelector<HTMLInputElement>('.search-input')!.blur();
      else (target === 'results' ? results : button).focus();
      assert.ok(document.activeElement === (target === 'body' ? document.body : target === 'results' ? results : button));
      assert.ok(key(modifier));
      assert.deepEqual(counts(), [0, 0], target);
      assert.ok(!panel.isVisible() && !modal.isOpen());
    }
  });

  test(`${modifier}+K ignores inactive Classic Search roots`, async t => {
    const { button, modal, panel, key, counts } = await searchShortcuts(t);
    let toggles = 0;
    for (const [attr, value] of inactiveRoots) {
      modal.open();
      const host = document.createElement('div');
      document.body.append(host);
      host.append(document.querySelector('.search-overlay')!);
      host.setAttribute(attr, value);
      button.focus();
      assert.ok(key(modifier));
      assert.ok(panel.isVisible(), attr + value);
      assert.deepEqual(counts(), [++toggles, 0]);
      panel.hide();
      modal.close();
      host.remove();
    }
  });

  test(`${modifier}+K permits Classic Search when an ancestor hides the palette`, async t => {
    const { editor, modal, panel, key, counts } = await searchShortcuts(t);
    let indexed = 0;
    for (const [attr, value] of inactiveRoots) {
      const host = document.createElement('div');
      document.body.append(host);
      host.append(panel.element());
      host.setAttribute(attr, value);
      panel.show();
      editor.focus();
      assert.ok(key(modifier));
      assert.ok(modal.isOpen(), attr + value);
      assert.deepEqual(counts(), [0, ++indexed]);
      modal.close();
      panel.hide();
      document.body.append(panel.element());
      host.remove();
    }
  });

  test(`${modifier}+K ignores prior cancellation, repeats and composition without indexing`, async t => {
    const { button, editor, modal, panel, key, counts } = await searchShortcuts(t);
    for (const target of [button, editor]) {
      target.focus();
      key(modifier, target, {}, true);
      key(modifier, target, { repeat: true });
      key(modifier, target, { isComposing: true });
      assert.deepEqual(counts(), [0, 0], target.tagName);
      assert.ok(!modal.isOpen() && !panel.isVisible());
    }
  });

  for (const surface of ['pin picker', 'dossier', 'Library']) {
    test(`${modifier}+K preserves the ${surface} editor without opening a background search`, async t => {
      const { button, modal, panel, key, counts } = await searchShortcuts(t);
      const root = document.createElement('div');
      root.className = surface === 'Library' ? 'library-overlay' : 'home-shell';
      if (surface !== 'Library') document.body.classList.add('home-shell-active');
      t.after(() => document.body.classList.remove('home-shell-active'));
      if (surface === 'pin picker') root.innerHTML = '<div class="hs-pin-picker"><input class="hs-pin-input" role="combobox"></div>';
      if (surface === 'dossier') root.innerHTML = '<aside class="hs-dossier hs-dossier--open"><div class="hs-dossier-ask"><input type="search"></div></aside>';
      if (surface === 'Library') root.innerHTML = '<header class="library-topbar"><input type="search" class="library-search"></header>';
      root.append(button);
      document.body.append(root);
      const input = root.querySelector('input')!;
      input.value = 'river levels';
      input.focus();
      input.setSelectionRange(2, 7);
      for (const repeat of [false, true]) {
        assert.ok(key(modifier, input, { repeat }));
        assert.deepEqual(counts(), [0, 0]);
        assert.ok(document.activeElement === input && !modal.isOpen() && !panel.isVisible());
        assert.equal(input.value, 'river levels');
        assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 7]);
      }
      button.focus();
      assert.ok(key(modifier));
      assert.ok(panel.isVisible() && !modal.isOpen());
      assert.deepEqual(counts(), [1, 0]);
    });
  }

  for (const rootClass of ['home-shell', 'library-overlay']) {
    test(`${modifier}+K reaches the reinstalled palette registry from ${rootClass} buttons`, async t => {
      const { button, editor, modal, panel, key, counts } = await searchShortcuts(t);
      const replacement = installShortcuts();
      t.after(() => replacement.destroy());
      const root = document.createElement('div');
      root.className = rootClass;
      if (rootClass === 'home-shell') document.body.classList.add('home-shell-active');
      t.after(() => document.body.classList.remove('home-shell-active'));
      root.append(editor, button);
      document.body.append(root);
      editor.focus();
      assert.ok(key(modifier));
      assert.ok(document.activeElement === editor);
      button.focus();
      assert.ok(key(modifier, button, { repeat: true }));
      assert.deepEqual(counts(), [0, 0]);
      assert.ok(key(modifier));
      assert.deepEqual(counts(), [1, 0]);
      assert.ok(panel.isVisible() && !modal.isOpen());
    });
  }

  test(`${modifier}+K routes outside editors to Classic Search only with inactive Home and Library`, async t => {
    const { editor, modal, panel, key, counts } = await searchShortcuts(t);
    t.after(() => document.body.classList.remove('home-shell-active'));
    let indexed = 0;
    function expectClassic() {
      editor.focus();
      assert.ok(key(modifier));
      assert.ok(modal.isOpen() && !panel.isVisible());
      assert.deepEqual(counts(), [0, ++indexed]);
      modal.close();
    }
    for (const rootClass of ['home-shell', 'library-overlay']) {
      const root = document.createElement('div');
      root.className = rootClass;
      document.body.append(root);
      if (rootClass === 'home-shell') {
        expectClassic();
        document.body.classList.add('home-shell-active');
      }
      editor.focus();
      assert.ok(key(modifier));
      assert.ok(document.activeElement === editor && !modal.isOpen() && !panel.isVisible());
      assert.deepEqual(counts(), [0, indexed]);
      for (const [attr, value] of inactiveRoots) {
        root.setAttribute(attr, attr === 'class' ? rootClass + ' ' + value : value);
        expectClassic();
        root.removeAttribute(attr);
        root.className = rootClass;
      }
      root.remove();
      document.body.classList.remove('home-shell-active');
    }
  });

  test(`${modifier}+K preserves ordinary typing and standalone Classic Search with no active palette`, async t => {
    const { button, editor, modal, panel, handles, manager, key, counts } = await searchShortcuts(t);
    let indexed = 0;
    for (const mode of ['typing', 'hidden', 'unmounted']) {
      if (mode === 'hidden') handles.destroy();
      if (mode === 'unmounted') panel.unmount();
      (mode === 'typing' ? editor : button).focus();
      assert.ok(key(modifier));
      assert.ok(modal.isOpen() && !panel.isVisible());
      assert.ok(document.activeElement?.classList.contains('search-input'));
      assert.ok(key(modifier, document.activeElement!, { repeat: true }));
      key(modifier, document.activeElement!, { isComposing: true });
      key(modifier, document.activeElement!, {}, true);
      assert.ok(modal.isOpen());
      assert.ok(key(modifier));
      assert.ok(!modal.isOpen());
      assert.deepEqual(counts(), [0, ++indexed]);
    }
    manager.destroy();
    button.focus();
    assert.equal(key(modifier), false);
    assert.deepEqual(counts(), [0, indexed]);
  });
}

test('collapsed toolbar opens the current Settings once and releases retired buttons', t => {
  const desktop = new Window();
  t.after(() => desktop.happyDOM.abort());
  const { document, localStorage } = desktop;
  localStorage.setItem('crystalball-sidebar-collapsed', '1');
  document.body.classList.add('is-desktop-macos');
  const prototype = methods('src/app/event-handlers.ts', 'EventHandlerManager', [
    '_initSidebarCollapse', 'destroy',
  ], { document, localStorage, window: desktop });
  const calls: string[] = [];
  const settings = (name: string) => ({ open: () => calls.push(name), destroy() {} });
  const subject = Object.assign(Object.create(prototype), {
    ctx: { isDesktopApp: true, unifiedSettings: settings('initial') },
  });
  const toolbar = source('src/app/layout/html.ts').match(/<button [^>]*id="toolbarSettingsBtn"[^>]*>[^<]*<\/button>/);
  assert.ok(toolbar);
  document.body.innerHTML = toolbar[0];
  const first = document.getElementById('toolbarSettingsBtn');
  assert.ok(first instanceof desktop.HTMLButtonElement);
  const canceled = (button: InstanceType<typeof desktop.HTMLElement>, key = 'Enter', repeat = true) =>
    !button.dispatchEvent(new desktop.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
  subject._initSidebarCollapse();
  assert.equal(document.body.classList.contains('sidebar-collapsed'), true);
  assert.equal(document.getElementById('unifiedSettingsMount'), null);
  first.focus();
  assert.equal(canceled(first), true);
  assert.equal(canceled(first, ' '), false);
  assert.equal(canceled(first, 'Enter', false), false);
  assert.deepEqual(calls, []);
  first.click();
  assert.deepEqual(calls.splice(0), ['initial']);

  subject._initSidebarCollapse();
  subject.ctx.unifiedSettings = settings('current');
  assert.equal(canceled(first), true);
  first.click();
  assert.deepEqual(calls.splice(0), ['current']);
  const replacement = first.cloneNode(true);
  first.replaceWith(replacement);
  subject._initSidebarCollapse();
  assert.equal(canceled(first), false);
  assert.equal(canceled(replacement), true);
  first.click();
  assert.deepEqual(calls, []);
  replacement.click();
  assert.deepEqual(calls.splice(0), ['current']);

  replacement.remove();
  subject._initSidebarCollapse();
  assert.equal(canceled(replacement), false);
  replacement.click();
  assert.deepEqual(calls, []);
  document.body.append(replacement);
  subject._initSidebarCollapse();
  assert.equal(canceled(replacement), true);
  replacement.click();
  assert.deepEqual(calls.splice(0), ['current']);
  subject.destroy();
  subject.destroy();
  subject.ctx.unifiedSettings = settings('next workspace');
  assert.equal(canceled(replacement), false);
  replacement.click();
  assert.deepEqual(calls, []);

  const web = Object.assign(Object.create(prototype), {
    ctx: { isDesktopApp: false, unifiedSettings: settings('web') },
  });
  web._initSidebarCollapse();
  assert.equal(canceled(replacement), false);
  replacement.click();
  assert.deepEqual(calls, []);
  web.destroy();
});

test('navigation listener, shortcut handles and Help have explicit teardown owners and old key owners are absent', () => {
  const layout = source('src/app/panel-layout.ts');
  const handlers = source('src/app/event-handlers.ts');
  assert.match(layout, /addEventListener\('cb:open-diagnostics', this\._onOpenDiagnostics\)/);
  assert.match(layout, /removeEventListener\('cb:open-diagnostics', this\._onOpenDiagnostics\)/);
  assert.match(layout, /removeEventListener\('cb:toggle-help', this\._onHelpToggle\)/);
  assert.match(layout, /this\.shortcuts\?\.destroy\(\)/);
  assert.match(layout, /this\.helpOverlay\?\.destroy\(\)/);
  assert.doesNotMatch(layout, /_onAnalystHudKey/);
  assert.doesNotMatch(handlers, /toggleGhostMode|e\.key === 'g'.*!e\.ctrlKey|e\.key === 'G'.*!e\.altKey/);
  assert.match(layout, /toggleLegacyGhost:\s*\(\) => setMode\(getMode\(\) === 'ghost' \? null : 'ghost'\)/);
});

test('the actual layout opts into deferred builtins while its live pending or failed palette blocks background feature keys', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { CommandPalettePanel } = await import('../src/components/CommandPalettePanel.ts');
  const catalog = await import('../src/services/command-palette/built-in-commands.ts');
  let reject!: (error: Error) => void;
  let loads = 0;
  const pending = new Promise<typeof catalog>((_resolve, onReject) => { reject = onReject; });
  class OwnedPalette extends CommandPalettePanel {
    protected override loadBuiltinCatalog(): Promise<typeof catalog> { loads++; return pending; }
  }
  const file = 'src/app/panel-layout.ts';
  const parsed = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const owner = parsed.statements.find((entry) => ts.isClassDeclaration(entry) && entry.name?.text === 'PanelLayoutManager') as ts.ClassDeclaration | undefined;
  assert.ok(owner);
  const create = owner.members.find((entry) => entry.name?.getText(parsed) === 'createPanels') as ts.MethodDeclaration;
  const assignments = create.body!.statements.filter((entry) => ts.isExpressionStatement(entry)
    && ts.isBinaryExpression(entry.expression) && ts.isNewExpression(entry.expression.right)
    && entry.expression.right.expression.getText(parsed) === 'CommandPalettePanel');
  assert.equal(assignments.length, 1, 'test executes the actual single palette constructor site');
  class Inbox {
    element = document.createElement('div');
    getElement() { return this.element; }
    searchTitles() { return ['Inbox title']; }
  }
  class Situations {
    getElement() { return document.createElement('div'); }
    searchTitles() { return ['Situation name']; }
  }
  const inbox = new Inbox();
  const settings = { 'unified-alert-inbox': { enabled: true }, situations: { enabled: false } };
  const ctx = { panelSettings: settings, panels: { 'unified-alert-inbox': inbox, situations: new Situations() } };
  const subject: { ctx: typeof ctx; cmdkPanel?: InstanceType<typeof OwnedPalette> } = { ctx };
  vm.runInNewContext(ts.transpileModule(`function install() { ${assignments[0]!.getText(parsed)} }; install.call(subject);`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, { subject, CommandPalettePanel: OwnedPalette, UnifiedAlertInboxPanel: Inbox, SituationStorePanel: Situations });
  const panel = subject.cmdkPanel!;
  t.after(() => panel.unmount());
  panel.mount(document.body);
  assert.equal(loads, 0);
  panel.show();
  assert.equal(loads, 1, 'the actual owner opts into first-show catalog loading');
  assert.equal(panel.element().hidden, false);
  assert.equal(panel.element().getAttribute('aria-busy'), 'true');
  assert.equal(create.body!.statements.some((entry) => ts.isExpressionStatement(entry)
    && ts.isCallExpression(entry.expression) && entry.expression.expression.getText(parsed) === 'registerBuiltinCommands'), false,
  'the owner does not seed the builtin factory at boot');
  const calls: string[] = [];
  const listeners = ['cb:toggle-analyst-hud', 'wm:toggle-ghost-mode', 'cb:toggle-gods-vision'].map((name) => {
    const listener = () => calls.push(name);
    document.addEventListener(name, listener);
    return () => document.removeEventListener(name, listener);
  });
  const handles = installShortcuts();
  try {
    for (const phase of ['pending', 'failed']) {
      for (const init of [{ key: 'g' }, { key: 'G', metaKey: true, shiftKey: true }, { key: 'A', metaKey: true, shiftKey: true }]) {
        document.body.dispatchEvent(new browser.KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
      }
      assert.deepEqual(calls, [], `${phase}: the real visible palette claims foreground before and after input focus`);
      if (phase === 'pending') {
        reject(new Error('Synthetic catalog rejection'));
        await assert.rejects(pending, /Synthetic catalog rejection/);
        await Promise.resolve();
      }
    }
    const status = panel.element().querySelector('[role="status"]');
    assert.equal(status !== null, true, 'failed catalog keeps its foreground status visible');
    assert.match(status!.textContent!, /Commands unavailable/);
    const search = (scope: string) => {
      document.dispatchEvent(new browser.CustomEvent('cb:palette-search-scope', { detail: { scope } }));
      const input = panel.element().querySelector('input')!;
      input.value = 'i';
      input.dispatchEvent(new browser.Event('input'));
      panel.handleKey({ key: 'Enter' });
      return Array.from(panel.element().querySelectorAll('.cmdk-v2-match'), row => row.textContent);
    };
    assert.deepEqual(search('alerts'), ['Inbox title']);
    inbox.element.classList.add('hidden');
    assert.deepEqual(search('alerts'), []);
    assert.deepEqual(search('situations'), []);
    ctx.panelSettings = { ...settings, situations: { enabled: true } };
    assert.deepEqual(search('situations'), ['Situation name']);
    Object.assign(ctx.panelSettings.situations, { enabled: 'false' });
    assert.deepEqual(search('situations'), []);
  } finally { handles.destroy(); listeners.forEach((remove) => remove()); }
});
