import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import ts from 'typescript';

const source = readFileSync(new URL('../src/components/SearchModal.ts', import.meta.url), 'utf8');
const script = new vm.Script(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

function mount(t: TestContext) {
  const window = new Window({ url: 'https://fixture.invalid/' });
  const { document, localStorage } = window;
  localStorage.setItem('crystalball_recent_searches', JSON.stringify(['river', 'flood']));
  const observers: Observer[] = [];
  class Observer {
    observe = t.mock.fn();
    disconnect = t.mock.fn();
    constructor(readonly notify: () => void) { observers.push(this); }
  }
  const exports = {} as typeof import('../src/components/SearchModal.ts');
  script.runInNewContext({
    exports, window, document, localStorage, ResizeObserver: Observer,
    require: (id: string) => id === '@/services/i18n' ? { t: (key: string) => key } : {},
  });
  const modal = new exports.SearchModal(document.body as unknown as HTMLElement);
  t.after(() => { modal.close(); window.close(); });

  function open() {
    const index = observers.length;
    modal.open();
    const observer = observers[index];
    const input = document.querySelector('.search-input');
    const list = document.querySelector('.search-results');
    assert.ok(input instanceof window.HTMLInputElement && list instanceof window.HTMLElement);
    assert.ok(observer && observers.length === index + 1);
    assert.equal(observer.observe.mock.callCount(), 1);
    assert.ok(observer.observe.mock.calls[0]?.arguments[0] === list);
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp' }));
    const row = list.querySelector('.search-result-item.selected');
    assert.ok(row instanceof window.HTMLElement && row.dataset.recent === 'flood');
    list.getBoundingClientRect = () => new window.DOMRect(0, 10, 200, 80);
    row.getBoundingClientRect = () => new window.DOMRect(0, 82.5, 200, 32);
    list.scrollTop = 10;
    return { input, list, observer, row };
  }
  return { document, modal, open };
}

test('Classic Search reveals the current selection only while the input owns focus', t => {
  const { document, open } = mount(t);
  const { input, list, observer, row } = open();
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  observer.notify();
  assert.equal(list.scrollTop, 10);
  assert.ok(document.activeElement === button);
  input.focus();
  observer.notify();
  assert.equal(list.scrollTop, 35);
  assert.ok(document.activeElement === input && row.classList.contains('selected'));
  list.remove();
  observer.notify();
  assert.equal(list.scrollTop, 35);
});

test('Classic Search disconnects each results observer exactly once', t => {
  const { modal, open } = mount(t);
  const first = open();
  assert.equal(first.observer.disconnect.mock.callCount(), 0);
  modal.close();
  assert.equal(first.observer.disconnect.mock.callCount(), 1);
  modal.close();
  const second = open();
  assert.equal(first.observer.disconnect.mock.callCount(), 1);
  assert.equal(second.observer.disconnect.mock.callCount(), 0);
  modal.close();
  assert.equal(second.observer.disconnect.mock.callCount(), 1);
});

test('a queued resize from an old search cannot scroll either list after reopening', t => {
  const { document, modal, open } = mount(t);
  const first = open();
  modal.close();
  first.observer.notify();
  assert.equal(first.list.scrollTop, 10);
  const current = open();
  document.body.append(first.list);
  first.observer.notify();
  assert.equal(first.list.scrollTop, 10);
  assert.equal(current.list.scrollTop, 10);
  current.observer.notify();
  assert.equal(current.list.scrollTop, 35);
  assert.ok(document.activeElement === current.input);
});
