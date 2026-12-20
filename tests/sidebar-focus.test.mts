import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import ts from 'typescript';

const key = 'crystalball-sidebar-collapsed';
const source = readFileSync(new URL('../src/app/event-handlers.ts', import.meta.url), 'utf8');
const handlers = new vm.Script(ts.transpileModule(source.replaceAll('import.meta.env', 'viteEnv'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

function mount(t: TestContext, saved?: string) {
  const window = new Window({ url: 'https://fixture.invalid/' });
  const { document, localStorage, location, Element, HTMLElement, CustomEvent, AbortController } = window;
  document.body.className = 'is-desktop-macos';
  document.body.innerHTML = `
    <aside class="mac-sidebar"><button id="panel">Weather</button></aside>
    <button id="sidebarCollapseBtn">Toggle sidebar</button>
    <div id="toolbarSidebarOverflow"><button id="toolbarThemeBtn">Theme</button></div>
    <button id="outside">Search</button><input id="editor">`;
  if (saved !== undefined) localStorage.setItem(key, saved);
  const dependencies: Record<string, unknown> = {
    '@/utils': { debounce: () => () => {} },
    '@/services/mode-manager': { getMode: () => null },
    '@/services/app-activity': { onActivityChange: () => () => {} },
  };
  const exports = {} as typeof import('../src/app/event-handlers.ts');
  handlers.runInNewContext({
    exports, require: (id: string) => dependencies[id] ?? {},
    window, document, localStorage, location, Element, HTMLElement, CustomEvent, AbortController,
    setTimeout, clearTimeout,
  });
  const owner = new exports.EventHandlerManager(
    { isDesktopApp: true, container: document.body } as unknown as import('../src/app/app-context.ts').AppContext,
    {} as import('../src/app/event-handlers.ts').EventHandlerCallbacks,
  );
  t.after(() => { owner.destroy(); window.close(); });
  owner.init();
  const toggle = document.getElementById('sidebarCollapseBtn')!;
  const sidebar = document.querySelector('aside')!;
  function check(collapsed: boolean, stored: string | null) {
    assert.equal(document.body.classList.contains('sidebar-collapsed'), collapsed);
    assert.equal(sidebar.inert, collapsed);
    assert.equal(toggle.getAttribute('aria-expanded'), String(!collapsed));
    assert.equal(toggle.title, `${collapsed ? 'Show' : 'Hide'} sidebar (⌘\\)`);
    assert.equal(localStorage.getItem(key), stored);
  }
  const shortcut = (repeat = false) => {
    const event = new window.KeyboardEvent('keydown', { key: '\\', metaKey: true, repeat, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const palette = () => document.dispatchEvent(new CustomEvent('cb:toggle-sidebar'));
  return { owner, document, toggle, check, shortcut, palette, window };
}

test('restore and toolbar clicks keep the disclosure and persisted state in sync', t => {
  const { toggle, check } = mount(t, '1');
  check(true, '1');
  toggle.click();
  check(false, '0');
  toggle.click();
  check(true, '1');
});

test('Cmd+backslash moves focus from either disappearing set of controls to the toggle', t => {
  const { document, toggle, check, shortcut } = mount(t);
  check(false, null);
  document.getElementById('panel')!.focus();
  assert.equal(shortcut(), true);
  check(true, '1');
  assert.equal(document.activeElement?.id, toggle.id);
  document.getElementById('toolbarThemeBtn')!.focus();
  assert.equal(shortcut(), true);
  check(false, '0');
  assert.equal(document.activeElement?.id, toggle.id);
});

test('typing ignores the shortcut and unrelated controls retain focus', t => {
  const { document, check, shortcut } = mount(t);
  document.getElementById('editor')!.focus();
  assert.equal(shortcut(), false);
  check(false, null);
  document.getElementById('outside')!.focus();
  assert.equal(shortcut(), true);
  check(true, '1');
  assert.equal(document.activeElement?.id, 'outside');
});

test('palette toggles are transient and share disclosure and focus behavior', t => {
  const layout = readFileSync(new URL('../src/app/panel-layout.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(layout, /addEventListener\s*\(\s*['"]cb:toggle-sidebar['"]/, 'layout must not toggle the sidebar a second time');
  const { document, toggle, check, palette } = mount(t, '0');
  document.getElementById('panel')!.focus();
  palette();
  check(true, '0');
  assert.equal(document.activeElement?.id, toggle.id);
  palette();
  check(false, '0');
});

test('rebinding keeps a single toggle and teardown removes toolbar, palette and shortcut handlers', t => {
  const { owner, toggle, check, palette, shortcut } = mount(t);
  owner['_initSidebarCollapse']();
  toggle.click();
  check(true, '1');
  palette();
  check(false, '1');
  owner.destroy();
  owner.destroy();
  toggle.click();
  check(false, '1');
  palette();
  check(false, '1');
  assert.equal(shortcut(), false);
  check(false, '1');
});

test('holding the sidebar shortcut toggles once per press', t => {
  const { document, shortcut, window } = mount(t);
  const editor = document.getElementById('editor');
  const panel = document.getElementById('panel');
  assert.ok(editor instanceof window.HTMLInputElement);
  assert.ok(panel instanceof window.HTMLButtonElement);
  editor.focus();
  assert.equal(shortcut(true), false);
  panel.focus();
  assert.equal(shortcut(), true);
  for (let i = 0; i < 2; i++) {
    assert.equal(shortcut(true), true);
    assert.equal(document.body.classList.contains('sidebar-collapsed'), true);
  }
  assert.equal(shortcut(), true);
  assert.equal(document.body.classList.contains('sidebar-collapsed'), false);
});

test('only repeated Enter on the sidebar toggle cancels native activation', t => {
  const { owner, document, toggle, window } = mount(t);
  const canceled = (key: string, repeat: boolean, target = toggle) =>
    !target.dispatchEvent(new window.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
  assert.equal(canceled('Enter', false), false);
  assert.equal(canceled(' ', true), false);
  assert.equal(canceled('Enter', true, document.getElementById('outside')!), false);
  assert.equal(canceled('Enter', true), true);
  owner['_initSidebarCollapse']();
  assert.equal(canceled('Enter', true), true);
  owner.destroy();
  assert.equal(canceled('Enter', true), false);
});
