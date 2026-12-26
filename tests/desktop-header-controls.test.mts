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
  return { actions, document, click };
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
