import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import ts from 'typescript';
import { escapeHtml } from '../src/utils/sanitize.ts';

function compile(path: string) {
  const source = readFileSync(new URL(`../src/${path}.ts`, import.meta.url), 'utf8');
  return new vm.Script(ts.transpileModule(source.replaceAll('import.meta.env', 'viteEnv'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { filename: path });
}

const search = compile('components/SearchModal');
const searchManager = compile('app/search-manager');
const layout = compile('app/layout/html');
const handlers = compile('app/event-handlers');
const shortcuts = compile('services/keyboard/shortcut-registry');
const theme = compile('utils/theme-manager');

function mount(t: TestContext, desktop = true, variant = 'full') {
  const window = new Window({ url: 'https://fixture.invalid/' });
  const { document, localStorage, location, Element, CustomEvent } = window;
  const actions: string[] = [];
  const dependencies: Record<string, unknown> = {
    '@/config': { SITE_VARIANT: variant, DEFAULT_PANELS: {} },
    '@/utils/sanitize': { escapeHtml },
    '@/config/panels': { PANEL_CATEGORY_MAP: {} },
    '@/services/i18n': { t: (key: string) => key },
    '@/services/mode-manager': { getMode: () => null },
    '@/services/home-shell/shell-gate': { isHomeShellAvailable: () => true },
    '@/services/app-activity': { onActivityChange: () => () => {} },
    '@/services/analytics': { trackThemeChanged: (next: string) => actions.push(next) },
    '@/components/ui/icons': { icon: () => '' },
    '@/components/DownloadBanner': { detectPlatform: () => 'mac', allButtons: () => [], buttonsForPlatform: () => [] },
    './theme-colors': { invalidateColorCache: () => {} },
  };
  function load(script: vm.Script) {
    const exports = {};
    script.runInNewContext({
      exports, require: (id: string) => dependencies[id] ?? {}, __APP_VERSION__: 'fixture',
      window, document, localStorage, location, Element, CustomEvent, setTimeout, clearTimeout,
      HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement, viteEnv: {},
    });
    return exports;
  }
  dependencies['@/services/keyboard/shortcut-registry'] = load(shortcuts);
  const colors = load(theme);
  dependencies['@/utils/theme-manager'] = colors;
  dependencies['@/utils'] = { ...colors, debounce: () => () => {}, rafSchedule: () => () => {} };
  const { buildDesktopLayout, buildWebLayout } = load(layout) as typeof import('../src/app/layout/html.ts');
  const { EventHandlerManager } = load(handlers) as typeof import('../src/app/event-handlers.ts');
  const ctx = {
    isDesktopApp: desktop, container: document.body, panelSettings: {},
    searchModal: { open: () => actions.push('open') },
    tvMode: { active: false, updatePanelKeys() {}, destroy() {}, toggle() { this.active = true; actions.push('tv'); } },
  } as unknown as import('../src/app/app-context.ts').AppContext;
  document.body.innerHTML = desktop ? buildDesktopLayout(ctx) : buildWebLayout(ctx);
  const owner = new EventHandlerManager(ctx, {
    updateSearchIndex: () => actions.push('index'),
  } as import('../src/app/event-handlers.ts').EventHandlerCallbacks);
  t.after(() => { owner.destroy(); window.close(); });
  owner.init();
  function click(selector: string) {
    const button = document.querySelector(selector);
    assert.ok(button instanceof window.HTMLButtonElement, selector);
    assert.equal(button.closest('[hidden], [aria-hidden="true"]'), null);
    button.click();
  }
  function comma(options: ConstructorParameters<typeof window.KeyboardEvent>[1] = {}, target = document.activeElement, canceled = false) {
    const event = new window.KeyboardEvent('keydown', {
      key: ',', metaKey: true, bubbles: true, cancelable: true, ...options,
    });
    if (canceled) event.preventDefault();
    (target ?? document).dispatchEvent(event);
    return event.defaultPrevented;
  }
  function settings(label: string) {
    ctx.unifiedSettings = { open: () => actions.push(label), destroy() {} } as unknown as typeof ctx.unifiedSettings;
  }
  return { actions, document, click, comma, settings, window, ctx, owner, load, dependencies };
}

test('desktop toolbar Search updates the index and opens once', t => {
  const { actions, document, click } = mount(t);
  click('.mac-content-toolbar #searchBtn');
  assert.deepEqual(actions, ['index', 'open']);
  assert.equal(document.querySelectorAll('#searchBtn').length, 1);
});

function mountSearch(t: TestContext, desktop = true, recent: string[] = []) {
  const { actions, document, window, ctx, owner, load, dependencies } = mount(t, desktop, 'happy');
  if (recent.length) window.localStorage.setItem('crystalball_recent_searches', JSON.stringify(recent));
  const trackSearchUsed = t.mock.fn();
  dependencies['@/services/analytics'] = { trackSearchUsed };
  dependencies['@/config/commands'] = {
    COMMANDS: [{ id: 'fixture', keywords: ['invoke'], label: 'Fixture', category: 'actions', icon: '' }],
  };
  dependencies['@/services/country-instability'] = { calculateCII: () => [], TIER1_COUNTRIES: {} };
  dependencies['@/services/saved-places'] = { getSavedPlaces: () => [] };
  dependencies['@/components'] = load(search);
  Object.assign(ctx, { panels: {}, allNews: [], latestPredictions: [], latestMarkets: [] });
  const { SearchManager } = load(searchManager) as typeof import('../src/app/search-manager.ts');
  const manager = new SearchManager(ctx, { openCountryBriefByCode() {} });
  manager.init();
  t.after(() => manager.destroy());
  const modal = ctx.searchModal!;
  const button = document.querySelector(desktop ? '.mac-content-toolbar #searchBtn' : '.header #searchBtn');
  assert.ok(button instanceof window.HTMLButtonElement);
  button.getBoundingClientRect = () => new window.DOMRect(20, 10, 80, 24);
  document.elementFromPoint = () => button.querySelector('kbd')!;
  const other = document.createElement('button');
  document.body.append(other);
  function key(target: InstanceType<typeof window.Element>, name: string, repeat = false) {
    const event = new window.KeyboardEvent('keydown', {
      key: name, metaKey: name === 'k', bubbles: true, cancelable: true, repeat,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  function controls() {
    const input = document.querySelector('.search-input');
    const overlay = document.querySelector('.search-overlay');
    assert.ok(input instanceof window.HTMLInputElement && overlay instanceof window.HTMLElement);
    assert.ok(document.activeElement === input);
    return { input, overlay };
  }
  return { actions, document, window, owner, modal, button, other, key, controls, trackSearchUsed };
}

for (const desktop of [true, false]) {
  test(`${desktop ? 'desktop' : 'web'} Classic Search returns to its launcher on Escape and backdrop`, t => {
    const { actions, document, button, other, key, controls } = mountSearch(t, desktop);
    button.focus();
    button.click();
    assert.equal(key(controls().input, 'Escape'), true);
    assert.ok(document.activeElement === button);
    other.focus();
    button.click();
    const { input, overlay } = controls();
    input.click();
    assert.ok(overlay.isConnected);
    input.blur();
    overlay.click();
    assert.ok(!overlay.isConnected && document.activeElement === button);
    assert.deepEqual(actions, ['index', 'index']);
  });
}

test('Classic Search ignores stale input and backdrop events after reopening', t => {
  const { button, key, controls, document } = mountSearch(t);
  button.click();
  const old = controls();
  old.overlay.click();
  button.click();
  const current = controls();
  old.overlay.click();
  key(old.input, 'Escape');
  assert.ok(current.overlay.isConnected && document.activeElement === current.input);
  current.overlay.click();
  assert.ok(document.activeElement === button);
});

test('Classic Search leaves newer focus and inaccessible or replaced launchers alone', t => {
  const { button, other, controls, document, key, window } = mountSearch(t);
  const host = button.parentElement!;
  const covered = document.elementFromPoint;
  const rect = button.getBoundingClientRect;
  let returns = 0;
  button.addEventListener('focus', () => returns++);
  button.click();
  const { overlay } = controls();
  other.focus();
  overlay.click();
  assert.ok(!overlay.isConnected && document.activeElement === other);
  for (const [attr, value] of [
    ['hidden', ''], ['inert', ''], ['aria-hidden', 'true'],
    ['style', 'display:none'], ['style', 'visibility:hidden'], ['style', 'visibility:collapse'], ['style', 'opacity:0'],
  ] as const) {
    button.click();
    host.setAttribute(attr, value);
    key(controls().input, 'Escape');
    host.removeAttribute(attr);
    assert.equal(returns, 0, attr + value);
  }
  for (const attr of ['disabled', 'aria-disabled']) {
    button.click();
    button.setAttribute(attr, 'true');
    controls().overlay.click();
    button.removeAttribute(attr);
    assert.equal(returns, 0, attr);
  }
  button.click();
  document.body.classList.add('home-shell-active');
  controls().overlay.click();
  document.body.classList.remove('home-shell-active');
  assert.equal(returns, 0, 'Home');
  button.click();
  document.elementFromPoint = () => other;
  controls().overlay.click();
  document.elementFromPoint = covered;
  assert.equal(returns, 0, 'covered');
  button.click();
  button.getBoundingClientRect = () => new window.DOMRect();
  controls().overlay.click();
  button.getBoundingClientRect = rect;
  assert.equal(returns, 0, 'empty bounds');
  button.click();
  const replacement = button.cloneNode(true);
  button.replaceWith(replacement);
  key(controls().input, 'Escape');
  assert.ok(document.activeElement !== replacement);
  assert.equal(returns, 0);
});

test('Classic Search public close and shortcut opens never inherit a launcher', t => {
  const { button, key, controls, modal } = mountSearch(t);
  button.click();
  let returns = 0;
  button.addEventListener('focus', () => returns++);
  modal.close();
  assert.equal(returns, 0);
  button.focus();
  assert.equal(key(button, 'k'), true);
  button.click();
  key(controls().input, 'Escape');
  assert.equal(returns, 1);
  button.click();
  assert.equal(key(controls().input, 'k'), true);
  assert.equal(modal.isOpen(), false);
  assert.equal(returns, 1);
});

test('Classic Search result and command destinations receive focus without a launcher detour', t => {
  const { document, window, button, key, other, controls, modal } = mountSearch(t);
  const visits: string[] = [];
  button.addEventListener('focus', () => visits.push('launcher'));
  modal.registerSource('place', [{ id: 'river', title: 'River', data: {} }]);
  modal.setOnSelect(result => { visits.push(result.id); other.focus(); });
  modal.setOnCommand(command => { visits.push(command.id); other.focus(); });
  for (const query of ['river', 'invoke']) {
    button.click();
    const { input } = controls();
    input.value = query;
    input.dispatchEvent(new window.Event('input'));
    if (query === 'river') key(input, 'Enter');
    else document.querySelector<InstanceType<typeof window.HTMLElement>>('.command-item')!.click();
    assert.ok(!modal.isOpen() && document.activeElement === other);
  }
  assert.deepEqual(visits, ['river', 'fixture']);
});

test('Classic Search suppresses held Enter only while bound and invalidates stale returns on teardown', t => {
  const { actions, document, button, controls, key, owner } = mountSearch(t);
  button.click();
  const { input } = controls();
  owner.destroy();
  key(input, 'Escape');
  assert.ok(document.activeElement !== button);
  button.click();
  assert.equal(key(button, 'Enter', true), false);
  assert.deepEqual(actions, ['index']);
  owner.init();
  button.click();
  controls().overlay.click();
  assert.ok(document.activeElement === button);
  assert.equal(key(button, 'Enter', true), true);
  assert.equal(key(button, 'Enter'), false);
  assert.equal(key(button, ' ', true), false);
  assert.deepEqual(actions, ['index', 'index']);
});

test('Classic Search ignores held Enter on recents, results and commands only for launcher opens', t => {
  const { window, button, key, other, controls, modal } = mountSearch(t);
  const visits: string[] = [];
  modal.registerSource('place', [{ id: 'river', title: 'River', data: {} }]);
  modal.setOnSelect(result => visits.push(result.id));
  modal.setOnCommand(command => visits.push(command.id));
  button.click();
  const first = controls().input;
  first.value = 'river';
  first.dispatchEvent(new window.Event('input'));
  key(first, 'Enter');
  assert.deepEqual(visits, ['river']);
  button.click();
  const { input } = controls();
  assert.equal(key(input, ' ', true), false);
  for (let i = 0; i < 2; i++) assert.equal(key(input, 'Enter', true), true);
  assert.equal(input.value, '');
  assert.ok(modal.isOpen());
  key(input, 'Enter');
  assert.equal(input.value, 'river');
  assert.equal(key(input, 'Enter', true), true);
  assert.ok(modal.isOpen());
  assert.deepEqual(visits, ['river']);
  key(input, 'Enter');
  assert.deepEqual(visits, ['river', 'river']);
  button.click();
  const command = controls().input;
  command.value = 'invoke';
  command.dispatchEvent(new window.Event('input'));
  assert.equal(key(command, 'Enter', true), true);
  assert.ok(modal.isOpen());
  key(command, 'Enter');
  assert.deepEqual(visits, ['river', 'river', 'fixture']);
  other.focus();
  key(other, 'k');
  const shortcut = controls().input;
  key(shortcut, 'Enter', true);
  assert.equal(shortcut.value, 'river');
});

for (const [prior, arrow] of [
  ['', ''], ['', 'ArrowUp'], ['', 'ArrowDown'], ['river', 'ArrowUp'], ['invoke', 'ArrowDown'],
] as const) {
  test(`Classic Search ignores hidden recents after ${prior || 'blank'} → no matches with ${arrow || 'no arrow'} and two fresh Enters`, t => {
    const history = ['riv', 'invoke', 'river'];
    const { window, button, key, controls, modal, trackSearchUsed } = mountSearch(t, true, history);
    const visits: string[] = [];
    modal.registerSource('place', [{ id: 'river', title: 'River', data: {} }]);
    modal.setOnSelect(result => visits.push(result.id));
    modal.setOnCommand(command => visits.push(command.id));
    button.click();
    const { input, overlay } = controls();
    if (prior) {
      input.value = prior;
      input.dispatchEvent(new window.Event('input'));
      assert.ok(overlay.querySelector('.search-result-item.selected:not(.recent)'));
    }
    const writes = t.mock.method(window.Storage.prototype, 'setItem');
    const query = '  unmatched  ';
    input.value = query;
    input.dispatchEvent(new window.Event('input'));
    assert.ok(overlay.querySelector('.search-empty'));
    assert.equal(overlay.querySelector('.search-result-item'), null);
    assert.equal(trackSearchUsed.mock.callCount(), prior ? 2 : 1);
    if (arrow) assert.ok(key(input, arrow));
    assert.ok(key(input, 'Enter'));
    const afterFirst = input.value;
    assert.ok(key(input, 'Enter'));
    assert.deepEqual(visits, []);
    assert.equal(afterFirst, query);
    assert.equal(input.value, query);
    assert.equal(trackSearchUsed.mock.callCount(), prior ? 2 : 1);
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(window.localStorage.getItem('crystalball_recent_searches'), JSON.stringify(history));
    assert.ok(modal.isOpen() && window.document.activeElement === input && overlay.querySelector('.search-empty'));
  });
}

test('Classic Search still hydrates visible blank and whitespace history before executing the selected match', t => {
  const { window, button, key, controls, modal, trackSearchUsed } = mountSearch(t, false, ['river', 'invoke']);
  const visits: string[] = [];
  modal.registerSource('place', [{ id: 'river', title: 'River', data: {} }]);
  modal.setOnSelect(result => visits.push(result.id));
  modal.setOnCommand(command => visits.push(command.id));
  for (const blank of ['', '   ']) {
    button.click();
    const { input, overlay } = controls();
    if (blank) {
      input.value = blank;
      input.dispatchEvent(new window.Event('input'));
      key(input, 'ArrowDown');
    }
    const term = blank ? 'invoke' : 'river';
    assert.equal(overlay.querySelector('.recent.selected')?.getAttribute('data-recent'), term);
    assert.ok(key(input, 'Enter'));
    assert.equal(input.value, term);
    assert.ok(overlay.querySelector('.search-result-item.selected:not(.recent)'));
    assert.ok(modal.isOpen() && window.document.activeElement === input);
    assert.ok(key(input, 'Enter'));
    assert.ok(!modal.isOpen());
  }
  assert.deepEqual(visits, ['river', 'fixture']);
  assert.equal(trackSearchUsed.mock.callCount(), 2);
});

function openClassicSearch(t: TestContext, overflow = true, recent = ['river', 'delta']) {
  const fixture = mountSearch(t, true, recent);
  fixture.button.click();
  const { input, overlay } = fixture.controls();
  const { window } = fixture;
  const list = overlay.querySelector('.search-results');
  assert.ok(list instanceof window.HTMLElement);
  Object.defineProperties(list, {
    clientHeight: { value: 96 },
    scrollHeight: { value: overflow ? 420 : 96 },
  });
  function press(target: InstanceType<typeof window.HTMLElement>, name: string,
    options: ConstructorParameters<typeof window.KeyboardEvent>[1] = {}, canceled = false) {
    const event = new window.KeyboardEvent('keydown', {
      key: name, bubbles: true, cancelable: true, ...options,
    });
    if (canceled) event.preventDefault();
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { ...fixture, input, list, press };
}

test('Classic Search keeps both Tab directions on the input when results fit', t => {
  const { input, document, press, key, modal, button } = openClassicSearch(t, false);
  for (const shiftKey of [false, true]) {
    assert.ok(press(input, 'Tab', { shiftKey }));
    assert.ok(document.activeElement === input);
  }
  assert.ok(key(input, 'Escape', true));
  assert.ok(modal.isOpen() && document.activeElement === input);
  assert.ok(key(input, 'Escape'));
  assert.ok(!modal.isOpen() && document.activeElement === button);
});

test('Classic Search cycles both Tab directions through overflow and reveals the same selection on return', t => {
  const { input, document, list, key, window, press } = openClassicSearch(t);
  key(input, 'ArrowDown');
  const selected = list.querySelector('.recent.selected');
  assert.ok(selected);
  assert.equal(selected.getAttribute('data-recent'), 'delta');
  list.getBoundingClientRect = () => new window.DOMRect(0, 50, 200, 96);
  selected.getBoundingClientRect = () => new window.DOMRect(0, 100 - list.scrollTop, 200, 30);
  for (const shiftKey of [false, true]) {
    assert.ok(press(input, 'Tab', { shiftKey }));
    assert.ok(document.activeElement === list);
    assert.equal(list.tabIndex, 0);
    list.scrollTop = 180;
    assert.ok(press(list, 'Tab', { shiftKey }));
    assert.ok(document.activeElement === input);
    assert.equal(list.tabIndex, -1);
    assert.equal(input.value, '');
    assert.ok(list.querySelector('.recent.selected') === selected);
    assert.ok(selected.getBoundingClientRect().top >= list.getBoundingClientRect().top);
  }
  assert.ok(key(input, 'Tab'));
  input.focus();
  assert.equal(list.tabIndex, -1);
  key(input, 'Enter');
  assert.equal(input.value, 'delta');
});

test('Classic Search list keeps scroll keys native, shields underlying actions and dismisses only on fresh Escape', t => {
  const { input, list, document, key, press, button, modal, window, controls } = openClassicSearch(t);
  const leaked: string[] = [];
  document.addEventListener('keydown', event => { if (event instanceof window.KeyboardEvent) leaked.push(event.key); });
  assert.ok(key(input, 'Tab'));
  assert.ok(document.activeElement === list);
  for (const name of ['ArrowDown', 'ArrowUp', 'Enter']) assert.equal(key(list, name), false);
  assert.equal(leaked.length, 0);
  for (const name of ['g', ' ', 'PageDown', 'End']) assert.equal(key(list, name), false);
  assert.equal(press(list, 'G', { shiftKey: true }), false);
  assert.equal(press(list, 'ArrowDown', { metaKey: true }), false);
  assert.equal(press(list, 'ArrowUp', { altKey: true }), false);
  assert.equal(press(list, 'Enter', { ctrlKey: true }), false);
  assert.equal(leaked.length, 0, 'plain and list navigation keys must stay in Search');
  assert.equal(press(list, '/', { ctrlKey: true }), false);
  assert.equal(press(list, '/', { metaKey: true }), false);
  assert.equal(press(list, 'g', { altKey: true }), false);
  assert.equal(leaked.join(''), '//g');
  assert.equal(input.value, '');
  assert.equal(list.querySelector('.recent.selected')?.getAttribute('data-recent'), 'river');
  assert.ok(key(list, 'Escape', true));
  assert.ok(modal.isOpen() && document.activeElement === list);
  assert.ok(key(list, 'Escape'));
  assert.ok(!modal.isOpen() && document.activeElement === button);
  assert.ok(!leaked.includes('Escape'));

  button.click();
  const reopened = controls().overlay.querySelector('.search-results');
  assert.ok(reopened instanceof window.HTMLElement);
  reopened.tabIndex = 0;
  reopened.focus();
  assert.ok(press(reopened, 'k', { ctrlKey: true }));
  assert.equal(leaked.at(-1), 'k');
  assert.ok(!modal.isOpen());
});

test('Classic Search ignores modified Tab, composition and prior keyboard cancellation', t => {
  const { input, list, document, modal, press } = openClassicSearch(t);
  for (const target of [input, list]) {
    target.focus();
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      assert.equal(press(target, 'Tab', options), false);
    }
    for (const name of ['Tab', 'Escape', 'Enter', 'ArrowDown']) {
      assert.equal(press(target, name, { isComposing: true }), false);
      press(target, name, {}, true);
      assert.ok(modal.isOpen() && document.activeElement === target);
      assert.equal(input.value, '');
      assert.equal(list.querySelector('.recent.selected')?.getAttribute('data-recent'), 'river');
    }
  }
});

for (const recent of [true, false]) {
  test(`Classic Search ${recent ? 'recent' : 'tip'} clicks return to editing and stale controls leave a reopened query alone`, t => {
    const { input, list, window, document, button, modal, key, controls, other, trackSearchUsed } =
      openClassicSearch(t, true, recent ? ['river'] : []);
    const row = list.querySelector(recent ? '.recent' : '.tip-item');
    assert.ok(row instanceof window.HTMLElement);
    const term = recent ? 'river' : row.dataset.tipExample;
    if (recent) input.blur();
    else {
      assert.ok(key(input, 'Tab'));
      assert.ok(document.activeElement === list);
    }
    row.click();
    assert.equal(input.value, term);
    assert.ok(document.activeElement === input);
    assert.equal(list.tabIndex, -1);
    input.value = 'invoke';
    input.dispatchEvent(new window.Event('input'));
    const command = list.querySelector('.command-item');
    assert.ok(command instanceof window.HTMLElement);
    modal.close();
    button.click();
    const current = controls();
    current.input.value = 'invoke';
    current.input.dispatchEvent(new window.Event('input'));
    const count = trackSearchUsed.mock.callCount();
    key(list, 'Tab');
    key(list, 'Escape');
    key(input, 'Tab');
    input.dispatchEvent(new window.Event('input'));
    row.click();
    command.click();
    assert.equal(current.input.value, 'invoke');
    assert.equal(trackSearchUsed.mock.callCount(), count);
    assert.ok(modal.isOpen() && document.activeElement === current.input);
    current.input.value = '';
    current.input.dispatchEvent(new window.Event('input'));
    const fresh = current.overlay.querySelector(recent ? '.recent' : '.tip-item');
    assert.ok(fresh instanceof window.HTMLElement);
    other.focus();
    fresh.click();
    assert.ok(document.activeElement === other);
  });
}

test('Classic Search reveals selection during residual keyboard scrolling but yields to new interaction or timeout', t => {
  const { list, window, key, input, other, document } = openClassicSearch(t);
  let now = 100;
  Object.defineProperty(window, 'performance', { value: { now: () => now } });
  const selected = list.querySelector('.recent.selected');
  assert.ok(selected);
  list.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 96);
  selected.getBoundingClientRect = () => new window.DOMRect(0, -list.scrollTop, 200, 24);
  function scroll() {
    list.scrollTop = 180;
    list.dispatchEvent(new window.Event('scroll'));
    return list.scrollTop;
  }
  for (const action of ['wheel', 'pointerdown', 'blur', 'timeout']) {
    key(input, 'Tab');
    assert.ok(document.activeElement === list);
    assert.equal(key(list, 'End'), false);
    key(list, 'Tab');
    assert.ok(document.activeElement === input);
    now += 80;
    assert.equal(scroll(), 0);
    if (action === 'timeout') now += 1000;
    else if (action === 'blur') { other.focus(); input.focus(); }
    else list.dispatchEvent(new window.Event(action));
    assert.equal(scroll(), 180, action);
    assert.ok(document.activeElement === input);
  }
});

test('Classic Search ignores malformed history and shows four distinct usable tips', t => {
  const { window, document, load, dependencies } = mount(t);
  dependencies['@/config/commands'] = { COMMANDS: [] };
  dependencies['@/services/analytics'] = { trackSearchUsed() {} };
  const { SearchModal } = load(search) as typeof import('../src/components/SearchModal.ts');
  const invalid = JSON.stringify(['sample', 42]);
  window.localStorage.setItem('crystalball_recent_searches', invalid);
  const modal = new SearchModal(document.body as unknown as HTMLElement);
  modal.open();
  const tips = Array.from(document.querySelectorAll<InstanceType<typeof window.HTMLElement>>('.tip-item'));
  assert.equal(tips.length, 4);
  assert.equal(new Set(tips.map(tip => tip.dataset.tipExample)).size, 4);
  const example = tips[0]!.dataset.tipExample;
  tips[0]!.click();
  assert.equal(document.querySelector<InstanceType<typeof window.HTMLInputElement>>('.search-input')!.value, example);
  assert.equal(window.localStorage.getItem('crystalball_recent_searches'), invalid);
  modal.close();
});

test('desktop sidebar Theme and collapsed toolbar each switch the visible icon once', t => {
  const { actions, document, click } = mount(t);
  click('.mac-sidebar #headerThemeToggle');
  assert.deepEqual(actions, ['light']);
  assert.equal(document.querySelectorAll('#headerThemeToggle').length, 1);
  assert.ok(document.querySelector('.mac-sidebar #headerThemeToggle svg path'));
  click('#sidebarCollapseBtn');
  assert.ok(document.body.classList.contains('sidebar-collapsed'));
  click('#toolbarThemeBtn');
  assert.deepEqual(actions, ['light', 'dark']);
  assert.ok(document.querySelector('.mac-sidebar #headerThemeToggle svg circle'));
});

test('Happy desktop sidebar TV toggles once and marks the visible button active', t => {
  const { actions, document, click } = mount(t, true, 'happy');
  click('.mac-sidebar #tvModeBtn');
  assert.deepEqual(actions, ['tv']);
  assert.equal(document.querySelectorAll('#tvModeBtn').length, 1);
  assert.ok(document.querySelector('.mac-sidebar #tvModeBtn.active'));
});

test('Happy web header retains Search, Theme and TV', t => {
  const { actions, click } = mount(t, false, 'happy');
  click('.header #searchBtn');
  click('.header #headerThemeToggle');
  click('.header #tvModeBtn');
  assert.deepEqual(actions, ['index', 'open', 'light', 'tv']);
});

for (const variant of ['full', 'happy', 'finance', 'tech']) {
  test(`Command+Comma opens the current ${variant} web Settings once`, t => {
    const { actions, comma, settings } = mount(t, false, variant);
    settings('first');
    assert.equal(comma(), true);
    settings('replacement');
    assert.equal(comma(), true);
    assert.deepEqual(actions, ['first', 'replacement']);
  });
}

test('desktop leaves Command+Comma to the native menu', t => {
  const { actions, comma, settings } = mount(t);
  settings('desktop');
  assert.equal(comma(), false);
  assert.deepEqual(actions, []);
});

test('web Settings ignores modified, repeated, composing and canceled keys', t => {
  const { actions, comma, settings } = mount(t, false);
  assert.equal(comma(), false, 'no Settings owner yet');
  settings('web');
  for (const options of [
    { key: '.' }, { metaKey: false }, { metaKey: false, ctrlKey: true },
    { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { repeat: true }, { isComposing: true },
  ]) assert.equal(comma(options), false, JSON.stringify(options));
  comma({}, undefined, true);
  assert.deepEqual(actions, []);
});

test('web Settings respects both editor targets and current typing focus', t => {
  const { actions, document, comma, settings } = mount(t, false);
  settings('web');
  for (const tag of ['input', 'textarea', 'select', 'div']) {
    const editor = document.createElement(tag);
    editor.tabIndex = 0;
    const span = document.createElement('span');
    if (tag === 'div') {
      editor.setAttribute('contenteditable', 'true');
      editor.append(span);
    }
    document.body.append(editor);
    assert.equal(comma({}, tag === 'div' ? span : editor), false, tag);
    editor.focus();
    assert.equal(comma({}, document.body), false, tag);
    editor.remove();
  }
  assert.deepEqual(actions, []);
});

test('web Settings yields to visible foreground owners including a later HUD listener', t => {
  const { actions, document, comma, settings } = mount(t, false);
  settings('web');
  const host = document.createElement('div');
  document.body.append(host);
  const hud = document.createElement('div');
  hud.className = 'analyst-hud';
  host.append(hud);
  document.addEventListener('keydown', event => {
    if (hud.isConnected && !event.defaultPrevented) {
      actions.push('hud');
      event.preventDefault();
    }
  });
  assert.equal(comma(), true);
  assert.deepEqual(actions.splice(0), ['hud']);
  hud.remove();
  for (const markup of [
    '<div id="unifiedSettingsModal" class="active"></div>', '<div role="dialog" aria-modal="true"></div>',
    '<div class="help-overlay" role="dialog"></div>', '<div class="cmdk-v2-overlay" role="dialog"></div>',
    '<div class="library-overlay"></div>', '<div class="search-overlay"></div>',
    '<div class="corr-overlay"></div>', '<div class="country-brief-overlay active"></div>',
  ]) {
    host.innerHTML = markup;
    assert.equal(comma(), false, markup);
  }
  assert.deepEqual(actions, []);
  host.innerHTML = '<div class="analyst-hud" hidden></div><div class="country-brief-overlay"></div>'
    + '<div class="closing"><div class="library-overlay"></div></div>'
    + '<div style="display:none"><div role="dialog"></div></div>';
  assert.equal(comma(), true);
  assert.deepEqual(actions, ['web']);
});
