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
  return { actions, document, click, comma, settings };
}

test('desktop toolbar Search updates the index and opens once', t => {
  const { actions, document, click } = mount(t);
  click('.mac-content-toolbar #searchBtn');
  assert.deepEqual(actions, ['index', 'open']);
  assert.equal(document.querySelectorAll('#searchBtn').length, 1);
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
