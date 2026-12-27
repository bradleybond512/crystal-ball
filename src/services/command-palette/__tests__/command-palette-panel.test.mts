/**
 * Panel-level integration tests using happy-dom. Covers the keyboard model
 * (↑/↓/Enter/Escape) and the show/hide visibility lifecycle.
 */

import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { Window } from 'happy-dom';
import type { PaletteCommand } from '../command-registry.ts';

// Install happy-dom onto globalThis BEFORE importing the panel module.
const happyWindow = new Window({ url: 'http://127.0.0.1/' });
after(() => happyWindow.happyDOM.abort());
const G = globalThis as unknown as Record<string, unknown>;
G.window = happyWindow;
G.document = happyWindow.document;
G.HTMLElement = happyWindow.HTMLElement;
G.HTMLInputElement = happyWindow.HTMLInputElement;
G.HTMLButtonElement = happyWindow.HTMLButtonElement;
G.Element = happyWindow.Element;
G.Node = happyWindow.Node;
G.Event = happyWindow.Event;
G.CustomEvent = happyWindow.CustomEvent;
G.KeyboardEvent = happyWindow.KeyboardEvent;

const { CommandPalettePanel } = await import('../../../components/CommandPalettePanel.ts');
const { createCommandRegistry } = await import('../command-registry.ts');
const { buildBuiltinCommands } = await import('../built-in-commands.ts');
const builtinCatalog = await import('../built-in-commands.ts');

class DeferredCatalogPanel extends CommandPalettePanel {
  readonly requests: {
    promise: Promise<typeof builtinCatalog>;
    resolve: (catalog: typeof builtinCatalog) => void;
    reject: (error: Error) => void;
  }[] = [];

  constructor(registry: ReturnType<typeof createCommandRegistry>) {
    super({ registry, lazyBuiltins: true });
  }

  protected override loadBuiltinCatalog(): Promise<typeof builtinCatalog> {
    let resolve!: (catalog: typeof builtinCatalog) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<typeof builtinCatalog>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    this.requests.push({ promise, resolve, reject });
    return promise;
  }

  async resolveCatalog(index = 0): Promise<void> {
    const request = this.requests[index]!;
    request.resolve(builtinCatalog);
    await request.promise;
    await Promise.resolve();
  }

  async rejectCatalog(error: Error, index = 0): Promise<void> {
    const request = this.requests[index]!;
    request.reject(error);
    await assert.rejects(request.promise, error);
    await Promise.resolve();
  }

  retainedRow(command: PaletteCommand): HTMLElement {
    // Exercise the real row-click closure even while partial rows are hidden.
    return (this as unknown as { makeRow: (entry: PaletteCommand, index: number) => HTMLElement }).makeRow(command, 0);
  }
}

function buildPanel() {
  const registry = createCommandRegistry();
  let aCalls = 0; let bCalls = 0; let cCalls = 0;
  registry.register({ id: 'a', title: 'Run Self-Test', keywords: ['diagnostic'], category: 'action', action: () => { aCalls += 1; } });
  registry.register({ id: 'b', title: 'Open Markets',  keywords: ['mark'],       category: 'panel',  action: () => { bCalls += 1; } });
  registry.register({ id: 'c', title: 'Go to Globe',   keywords: ['nav'],        category: 'navigation', action: () => { cCalls += 1; } });
  const panel = new CommandPalettePanel({ registry });
  panel.mount(happyWindow.document.body as unknown as HTMLElement);
  return {
    panel,
    counts: () => ({ a: aCalls, b: bCalls, c: cCalls }),
  };
}

test('show() makes the overlay visible and hide() hides it', () => {
  const { panel } = buildPanel();
  assert.equal(panel.isVisible(), false);
  panel.show();
  assert.equal(panel.isVisible(), true);
  assert.equal(panel.element().hidden, false);
  panel.hide();
  assert.equal(panel.isVisible(), false);
  assert.equal(panel.element().hidden, true);
});

test('toggle() flips visibility', () => {
  const { panel } = buildPanel();
  panel.toggle();
  assert.equal(panel.isVisible(), true);
  panel.toggle();
  assert.equal(panel.isVisible(), false);
});

test('Escape closes the palette', () => {
  const { panel } = buildPanel();
  panel.show();
  const handled = panel.handleKey({ key: 'Escape' });
  assert.equal(handled, true);
  assert.equal(panel.isVisible(), false);
});

function pressListKey(button: HTMLElement, key: string, options: KeyboardEventInit = {}, canceled = false) {
  button.focus();
  assert.equal(document.activeElement === button, true);
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options });
  if (canceled) event.preventDefault();
  let reachedDocument = false;
  const listener = () => { reachedDocument = true; };
  document.addEventListener('keydown', listener);
  try { button.dispatchEvent(event); } finally { document.removeEventListener('keydown', listener); }
  return { reachedDocument, prevented: event.defaultPrevented };
}

const consumed = { reachedDocument: false, prevented: true };

test('Escape closes a focused result even when already canceled by a parent dialog', t => {
  const { panel, counts } = buildPanel();
  t.after(() => panel.unmount());
  for (const canceled of [false, true]) {
    panel.show();
    const row = panel.element().querySelector<HTMLElement>('[data-command-id]')!;
    assert.deepEqual(pressListKey(row, 'Escape', {}, canceled), consumed);
    assert.equal(panel.isVisible(), false);
    assert.equal(panel.element().hidden, true);
    assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
  }
});

test('focused Retry keeps numbered shortcuts out of the sidebar and Escape dismisses without retrying', async t => {
  t.mock.method(console, 'error', () => {});
  const panel = new DeferredCatalogPanel(createCommandRegistry());
  t.after(() => panel.unmount());
  panel.mount(document.body);
  for (const canceled of [false, true]) {
    panel.show();
    const index = Number(canceled);
    await panel.rejectCatalog(new Error('Offline'), index);
    const retry = panel.element().querySelector<HTMLElement>('[data-action="retry-builtin-catalog"]')!;
    for (const chord of [{ metaKey: true }, { ctrlKey: true }]) {
      assert.deepEqual(pressListKey(retry, '1', chord), consumed);
      assert.equal(panel.isVisible(), true);
    }
    assert.deepEqual(pressListKey(retry, 'Escape', {}, canceled), consumed);
    assert.equal(panel.isVisible(), false);
    assert.equal(panel.requests.length, index + 1);
  }
});

test('Cmd and Ctrl numbers on the second result use visible order and never reach document shortcuts', t => {
  for (const chord of [{ metaKey: true }, { ctrlKey: true }]) {
    const { panel, counts } = buildPanel();
    t.after(() => panel.unmount());
    for (const [index, digit] of [...'123'].entries()) {
      panel.show();
      const second = panel.element().querySelectorAll<HTMLElement>('[data-command-id]')[1]!;
      assert.equal(second.dataset.commandId, 'b');
      for (const missing of '456789') {
        assert.deepEqual(pressListKey(second, missing, chord), consumed);
        assert.equal(panel.isVisible(), true);
      }
      assert.deepEqual(pressListKey(second, digit, chord), consumed);
      assert.deepEqual(counts(), { a: Number(index >= 2), b: Number(index >= 1), c: 1 });
      assert.equal(panel.isVisible(), false);
    }
  }
});

test('composing, repeated and previously canceled shortcuts cannot run a result or leak to the document', t => {
  const { panel, counts } = buildPanel();
  t.after(() => panel.unmount());
  panel.show();
  const row = panel.element().querySelector<HTMLElement>('[data-command-id]')!;
  for (const key of ['Escape', '1']) {
    assert.deepEqual(pressListKey(row, key, { ctrlKey: key === '1', isComposing: true }),
      { reachedDocument: false, prevented: false });
  }
  assert.deepEqual(pressListKey(row, '1', { ctrlKey: true, repeat: true }), consumed);
  assert.deepEqual(pressListKey(row, '1', { metaKey: true }, true), consumed);
  assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
  assert.equal(panel.isVisible(), true);
});

test('focused result leaves native activation, arrows and modified number chords alone', t => {
  const { panel, counts } = buildPanel();
  t.after(() => panel.unmount());
  panel.show();
  const row = panel.element().querySelectorAll<HTMLElement>('[data-command-id]')[1]!;
  const untouched = { reachedDocument: true, prevented: false };
  for (const key of ['Enter', ' ', 'ArrowUp', 'ArrowDown', '1']) {
    assert.deepEqual(pressListKey(row, key), untouched);
  }
  assert.deepEqual(pressListKey(row, '1', { ctrlKey: true, altKey: true }), untouched);
  assert.deepEqual(pressListKey(row, '1', { metaKey: true, shiftKey: true }), untouched);
  assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
  row.click();
  assert.deepEqual(counts(), { a: 0, b: 1, c: 0 });
});

test('handleKey returns false when palette is hidden', () => {
  const { panel } = buildPanel();
  assert.equal(panel.handleKey({ key: 'ArrowDown' }), false);
});

test('ArrowDown advances the cursor, ArrowUp retreats', () => {
  const { panel } = buildPanel();
  panel.show();
  // First active row by default
  const active0 = panel.element().querySelector('.is-active');
  assert.ok(active0, 'expected an initially active row');
  panel.handleKey({ key: 'ArrowDown' });
  const active1 = panel.element().querySelector('.is-active');
  assert.notEqual(active0?.getAttribute('data-command-id'), active1?.getAttribute('data-command-id'));
  panel.handleKey({ key: 'ArrowUp' });
  const active2 = panel.element().querySelector('.is-active');
  assert.equal(active2?.getAttribute('data-command-id'), active0?.getAttribute('data-command-id'));
});

test('Enter runs the selected command and closes the palette', () => {
  const { panel, counts } = buildPanel();
  panel.show();
  // First row in render order is the navigation one (category order: navigation, panel, action, search).
  panel.handleKey({ key: 'Enter' });
  assert.equal(panel.isVisible(), false);
  // Exactly one command should have fired.
  const c = counts();
  const fired = (c.a ? 1 : 0) + (c.b ? 1 : 0) + (c.c ? 1 : 0);
  assert.equal(fired, 1);
});

test('Cmd+1 jumps directly to the first visible result', () => {
  const { panel, counts } = buildPanel();
  panel.show();
  panel.handleKey({ key: '1', metaKey: true });
  assert.equal(panel.isVisible(), false);
  const c = counts();
  const fired = (c.a ? 1 : 0) + (c.b ? 1 : 0) + (c.c ? 1 : 0);
  assert.equal(fired, 1);
});

test('rendered results are grouped with category section headers', () => {
  const { panel } = buildPanel();
  panel.show();
  const sections = [...panel.element().querySelectorAll('.cmdk-v2-section')].map(el => el.textContent);
  // Section labels follow PALETTE_CATEGORY_ORDER (navigation, panel, action, search).
  assert.deepEqual(sections, ['Navigate', 'Panels', 'Actions']);
});

test('rendered rows include a category badge', () => {
  const { panel } = buildPanel();
  panel.show();
  const badges = [...panel.element().querySelectorAll('.cmdk-v2-badge')].map(el => el.textContent);
  assert.ok(badges.length >= 3);
  assert.ok(badges.includes('NAV'));
  assert.ok(badges.includes('PANEL'));
  assert.ok(badges.includes('ACTION'));
});

test('rows expose data-command-id for selection assertions', () => {
  const { panel } = buildPanel();
  panel.show();
  const ids = [...panel.element().querySelectorAll('[data-command-id]')].map(el => el.getAttribute('data-command-id'));
  assert.deepEqual(new Set(ids), new Set(['a', 'b', 'c']));
});

test('unmount() removes the overlay from the DOM', () => {
  const { panel } = buildPanel();
  panel.mount(happyWindow.document.body as unknown as HTMLElement);
  panel.unmount();
  // Overlay should no longer be in the body.
  assert.equal(panel.element().isConnected, false);
});

function homeLauncher(t: import('node:test').TestContext) {
  const home = document.createElement('div');
  home.className = 'home-shell';
  home.innerHTML = '<header class="home-shell-topbar"><button class="home-shell-cmdk" data-action="cmdk">Commands</button></header>';
  const button = home.querySelector('button')!;
  const outside = document.createElement('button');
  document.body.classList.add('home-shell-active');
  document.body.append(home, outside);
  t.after(() => {
    document.body.classList.remove('home-shell-active');
    home.remove();
    outside.remove();
  });
  t.mock.method(button, 'getBoundingClientRect', () => new happyWindow.DOMRect(10, 10, 100, 32));
  const hit = t.mock.method(document, 'elementFromPoint', () => button);
  const h = localSearchFixture(t);
  function open(launcher?: HTMLElement) {
    h.panel.toggle(launcher);
    t.mock.timers.tick(0);
    assert.equal(document.activeElement === h.input, true);
  }
  return { ...h, button, home, outside, open, hit };
}

test('explicit Home cancellation returns to the launcher even without pointer focus', t => {
  const h = homeLauncher(t);
  for (const cancel of ['Escape', 'toggle', 'backdrop', 'Back', 'scope']) {
    h.outside.focus();
    h.open(h.button);
    const focus = t.mock.method(h.button, 'focus');
    if (cancel === 'scope') h.enter('alerts');
    if (cancel === 'Back') {
      h.enter('situations', 'click');
      h.root.querySelector<HTMLButtonElement>('.cmdk-v2-back')!.click();
      assert.equal(focus.mock.callCount(), 0);
    }
    if (cancel === 'toggle') h.panel.toggle();
    else if (cancel === 'backdrop') { h.input.blur(); h.root.click(); }
    else h.press('Escape');
    assert.equal(document.activeElement === h.button, true, cancel);
    assert.equal(focus.mock.callCount(), 1);
    assert.equal(focus.mock.calls[0]?.arguments[0]?.preventScroll, true);
    focus.mock.restore();
  }
});

test('Home cancellation skips stale, covered and unavailable launchers', t => {
  const h = homeLauncher(t);
  for (const state of ['disabled', 'hidden', 'inactive', 'covered', 'replaced', 'hidden at launch']) {
    h.home.hidden = state === 'hidden at launch';
    h.open(h.button);
    const focus = t.mock.method(h.button, 'focus');
    const copy = h.button.cloneNode(true) as HTMLButtonElement;
    const replacement = t.mock.method(copy, 'focus');
    h.home.hidden = state === 'hidden';
    h.button.disabled = state === 'disabled';
    if (state === 'inactive') document.body.classList.remove('home-shell-active');
    if (state === 'covered') h.hit.mock.mockImplementationOnce(() => h.outside);
    if (state === 'replaced') {
      h.button.replaceWith(copy);
      t.mock.method(copy, 'getBoundingClientRect', () => h.button.getBoundingClientRect());
      h.hit.mock.mockImplementation(() => copy);
    }
    h.press('Escape');
    assert.equal(focus.mock.callCount() + replacement.mock.callCount(), 0, state);
    focus.mock.restore();
    copy.replaceWith(h.button);
    h.hit.mock.mockImplementation(() => h.button);
    h.home.hidden = h.button.disabled = false;
    document.body.classList.add('home-shell-active');
  }
});

test('global palette shortcuts, newer focus and teardown never reclaim the Home launcher', t => {
  const h = homeLauncher(t);
  h.button.focus();
  h.open();
  const focus = t.mock.method(h.button, 'focus');
  h.press('Escape');
  assert.equal(focus.mock.callCount(), 0);
  h.open(h.button);
  h.outside.focus();
  h.panel.hide();
  assert.equal(document.activeElement === h.outside, true);
  h.open(h.button);
  h.type('River [4]');
  t.mock.timers.tick(50);
  h.press('Enter');
  assert.equal(h.actions(), 1);
  assert.equal(h.panel.isVisible(), false);
  assert.equal(focus.mock.callCount(), 0);
  h.open(h.button);
  h.panel.unmount();
  assert.equal(focus.mock.callCount(), 0);
});

function paletteOverHelp(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const help = document.createElement('div');
  help.className = 'help-overlay';
  help.innerHTML = '<button class="help-close">Close</button><div class="help-body" tabindex="0"></div>';
  const close = help.querySelector<HTMLButtonElement>('button')!;
  const body = help.querySelector<HTMLElement>('.help-body')!;
  const outside = document.createElement('button');
  document.body.append(help, outside);
  const { panel, counts } = buildPanel();
  t.after(() => { panel.unmount(); help.remove(); outside.remove(); close.remove(); });
  const input = panel.element().querySelector('input')!;
  function open(from: HTMLElement) {
    from.focus();
    panel.show();
    t.mock.timers.tick(0);
    assert.equal(document.activeElement === input, true);
  }
  return { panel, counts, help, close, body, outside, input, open };
}

test('canceling the palette restores the original Help control without scrolling it', t => {
  const { panel, counts, close, body, input, open } = paletteOverHelp(t);
  for (const opener of [close, body]) {
    for (const cancel of ['Escape', 'backdrop', 'toggle']) {
      open(opener);
      panel.show();
      t.mock.timers.tick(0);
      const focus = t.mock.method(opener, 'focus');
      if (cancel === 'Escape') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (cancel === 'toggle') panel.toggle();
      if (cancel === 'backdrop') { input.blur(); panel.element().click(); }
      assert.equal(panel.isVisible(), false, cancel);
      assert.equal(document.activeElement === opener, true, cancel);
      assert.equal(focus.mock.callCount(), 1);
      assert.equal(focus.mock.calls[0]!.arguments[0]?.preventScroll, true);
      focus.mock.restore();
    }
  }
  assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
});

test('early cancellation keeps Help focused and later sessions never reclaim stale focus', t => {
  const { panel, close, outside, open } = paletteOverHelp(t);
  close.focus();
  panel.show(); panel.toggle();
  t.mock.timers.tick(5);
  assert.equal(document.activeElement === close, true);
  open(close);
  outside.focus();
  panel.hide();
  assert.equal(document.activeElement === outside, true);
  const oldFocus = t.mock.method(close, 'focus');
  outside.blur();
  panel.hide();
  assert.equal(oldFocus.mock.callCount(), 0, 'a second hide cannot revive the previous opener');
  open(outside);
  panel.hide();
  assert.equal(oldFocus.mock.callCount(), 0);
  assert.equal(document.activeElement === outside, false, 'non-Help launchers keep the existing behavior');
});

test('closing the palette skips unavailable Help controls and controls moved out of Help', t => {
  const { panel, close, help, open } = paletteOverHelp(t);
  for (const state of ['hidden', 'inert', 'aria-hidden', 'closing', 'display', 'visibility', 'disabled', 'removed', 'moved']) {
    open(close);
    const focus = t.mock.method(close, 'focus');
    if (state === 'disabled') close.disabled = true;
    else if (state === 'removed') close.remove();
    else if (state === 'moved') document.body.append(close);
    else if (state === 'closing') help.classList.add('closing');
    else if (state === 'display') help.style.display = 'none';
    else if (state === 'visibility') help.style.visibility = 'hidden';
    else help.setAttribute(state, 'true');
    panel.hide();
    assert.equal(focus.mock.callCount(), 0, state);
    focus.mock.restore();
    help.prepend(close);
    close.disabled = false;
    help.classList.remove('closing');
    help.removeAttribute('style');
    help.removeAttribute(state);
  }
});

test('executing a command and unmounting never return focus to Help, even transiently', t => {
  const { panel, close, open, counts } = paletteOverHelp(t);
  open(close);
  const focus = t.mock.method(close, 'focus');
  panel.handleKey({ key: 'Enter' });
  assert.deepEqual(counts(), { a: 0, b: 0, c: 1 });
  assert.equal(focus.mock.callCount(), 0);
  open(close);
  focus.mock.resetCalls();
  panel.unmount();
  t.mock.timers.tick(5);
  assert.equal(focus.mock.callCount(), 0);
});

test('selection hides palette before action and its pending focus cannot steal the destination', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  const destination = document.createElement('button'); document.body.append(destination);
  let calls = 0;
  const panel = new CommandPalettePanel({ registry });
  registry.register({ id: 'diagnostics', title: 'Open Diagnostics', keywords: [], category: 'navigation', action: () => {
    calls++; assert.equal(panel.isVisible(), false); destination.focus();
  } });
  panel.mount(document.body); panel.show();
  const nested = panel.element().querySelector('.cmdk-v2-row span') as HTMLElement;
  nested.click();
  t.mock.timers.tick(5);
  assert.equal(calls, 1);
  assert.equal(document.activeElement === destination, true);
  panel.unmount(); destination.remove();
});

test('live built-in commands dispatch exactly once through nested palette clicks after it closes', () => {
  for (const [id, event] of [
    ['navigation:diagnostics', 'cb:open-diagnostics'], ['nav:gods-vision', 'cb:toggle-gods-vision'],
    ['action:toggle-analyst-hud', 'cb:toggle-analyst-hud'], ['action:toggle-ghost-mode', 'wm:toggle-ghost-mode'],
  ]) {
    const registry = createCommandRegistry();
    const panel = new CommandPalettePanel({ registry });
    const calls = [];
    const command = buildBuiltinCommands({ panels: {}, dispatch: (name) => {
      calls.push([name, panel.isVisible()]);
    } }).find((entry) => entry.id === id);
    assert.ok(command); registry.register(command);
    panel.mount(document.body); panel.show();
    (panel.element().querySelector('.cmdk-v2-row span') as HTMLElement).click();
    assert.deepEqual(calls, [[event, false]]); panel.unmount();
  }
});

test('lazy catalog admission opens the real input immediately and preserves buffered query, focus and live commands', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  for (const id of ['place:home', 'guide:tornado', 'situation:active']) {
    registry.register({ id, title: id, keywords: [], category: 'navigation', action: () => {} });
  }
  const panel = new DeferredCatalogPanel(registry);
  t.after(() => panel.unmount());
  panel.mount(document.body);
  assert.equal(panel.requests.length, 0, 'mount does not acquire the builtin catalog');
  panel.show();
  const input = panel.element().querySelector<HTMLInputElement>('input')!;
  assert.equal(panel.requests.length, 1);
  assert.equal(panel.isVisible(), true);
  assert.equal(panel.element().hidden, false);
  assert.equal(panel.element().getAttribute('aria-busy'), 'true');
  const loadingStatus = panel.element().querySelector('[role="status"]');
  assert.equal(loadingStatus !== null, true, 'pending catalog has a visible status');
  assert.match(loadingStatus!.textContent!, /Loading commands/);
  assert.equal(panel.element().querySelectorAll('[data-command-id]').length, 0, 'partial catalog is not presented');
  t.mock.timers.tick(0);
  assert.equal(document.activeElement === input, true);
  input.value = 'diagnostics';
  input.dispatchEvent(new happyWindow.Event('input', { bubbles: true }));
  t.mock.timers.tick(50);
  await panel.resolveCatalog();
  assert.equal(input.value, 'diagnostics', 'catalog readiness does not call show or reset the query');
  assert.equal(document.activeElement === input, true, 'catalog readiness does not change focus');
  assert.equal(panel.element().getAttribute('aria-busy'), 'false');
  assert.ok(panel.currentResults().some((entry) => entry.command.id === 'navigation:diagnostics'));
  assert.equal(panel.element().querySelector('[role="status"]') === null, true);
  for (const id of ['place:home', 'guide:tornado', 'situation:active']) {
    assert.ok(registry.getAll().some((command) => command.id === id), `${id} survives builtin registration`);
  }
  panel.hide(); panel.show();
  assert.equal(panel.requests.length, 1, 'the live owner registers builtins only once');
});

test('the common execution sink blocks partial Enter, both number modifiers and real row clicks while pending or failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const registry = createCommandRegistry();
  let calls = 0;
  const command: PaletteCommand = { id: 'place:partial', title: 'Partial place', keywords: [], category: 'navigation', action: () => { calls++; } };
  registry.register(command);
  const panel = new DeferredCatalogPanel(registry);
  t.after(() => panel.unmount());
  panel.mount(document.body); panel.show();
  const row = panel.retainedRow(command);
  for (const phase of ['pending', 'failed']) {
    panel.handleKey({ key: 'Enter' });
    panel.handleKey({ key: '1', metaKey: true });
    panel.handleKey({ key: '1', ctrlKey: true });
    row.click();
    assert.equal(calls, 0, `${phase}: every activation path must reject the partial catalog`);
    assert.equal(panel.isVisible(), true, `${phase}: blocked activation does not close the palette`);
    if (phase === 'pending') await panel.rejectCatalog(new Error('Synthetic catalog import rejection'));
  }
});

test('Escape, double toggle and backdrop cancellation cannot be undone or focused by hidden catalog completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancellation of ['escape', 'double-toggle', 'backdrop']) {
    const registry = createCommandRegistry();
    const panel = new DeferredCatalogPanel(registry);
    panel.mount(document.body); panel.show();
    if (cancellation === 'escape') panel.handleKey({ key: 'Escape' });
    else if (cancellation === 'double-toggle') panel.toggle();
    else panel.element().click();
    const destination = document.createElement('button'); document.body.append(destination); destination.focus();
    await panel.resolveCatalog();
    t.mock.timers.tick(5);
    assert.equal(panel.isVisible(), false, cancellation);
    assert.equal(document.activeElement === destination, true, cancellation);
    assert.ok(registry.getAll().some((command) => command.id === 'navigation:diagnostics'), 'hidden live completion may register');
    panel.show();
    assert.equal(panel.requests.length, 1, 'warm reopening uses the completed catalog');
    panel.unmount(); destination.remove();
  }
});

test('unmount and remount invalidate old catalog registration, rendering and focus without cancelling the new owner', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  const registration = t.mock.method(registry, 'register');
  const panel = new DeferredCatalogPanel(registry);
  t.after(() => panel.unmount());
  panel.mount(document.body); panel.show(); panel.unmount();
  const destination = document.createElement('button'); document.body.append(destination); destination.focus();
  panel.mount(document.body); panel.show();
  assert.equal(panel.requests.length, 2);
  const pendingMarkup = panel.element().innerHTML;
  await panel.resolveCatalog(0);
  assert.equal(registration.mock.callCount(), 0, 'the old owner may not register into the shared registry');
  assert.equal(panel.element().innerHTML, pendingMarkup, 'the old owner may not render into the replacement session');
  assert.equal(document.activeElement === destination, true, 'the old resolution cannot focus');
  await panel.resolveCatalog(1);
  assert.equal(registration.mock.callCount(), buildBuiltinCommands({ dispatch: () => {} }).length);
  assert.equal(panel.element().getAttribute('aria-busy'), 'false');
  destination.remove();
});

test('an unmounted palette rejects a retained ready row and late catalog completion cannot register', async (t) => {
  const { panel, counts } = buildPanel();
  panel.show();
  const row = panel.element().querySelector<HTMLElement>('[data-command-id]')!;
  panel.unmount(); row.click();
  assert.deepEqual(counts(), { a: 0, b: 0, c: 0 }, 'detached row callbacks cannot execute after owner teardown');
  const registry = createCommandRegistry();
  const registration = t.mock.method(registry, 'register');
  const pending = new DeferredCatalogPanel(registry);
  pending.mount(document.body); pending.show(); pending.unmount();
  const markup = pending.element().innerHTML;
  await pending.resolveCatalog();
  assert.equal(registration.mock.callCount(), 0);
  assert.equal(pending.element().innerHTML, markup, 'late completion does not render a detached owner');
});

test('catalog rejection stays visible and explicit retry preserves the query until real canonical commands become ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors = t.mock.method(console, 'error', () => {});
  const registry = createCommandRegistry();
  const panel = new DeferredCatalogPanel(registry);
  t.after(() => panel.unmount());
  panel.mount(document.body); panel.show();
  const input = panel.element().querySelector<HTMLInputElement>('input')!;
  input.value = 'ghost';
  await panel.rejectCatalog(new Error('Synthetic catalog import rejection'));
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(panel.isVisible(), true);
  assert.equal(panel.element().getAttribute('aria-busy'), 'false');
  const errorStatus = panel.element().querySelector('[role="status"]');
  assert.equal(errorStatus !== null, true, 'rejection remains visible');
  assert.match(errorStatus!.textContent!, /Commands unavailable/);
  const retry = panel.element().querySelector<HTMLButtonElement>('[data-action="retry-builtin-catalog"]')!;
  assert.equal(retry !== null, true, 'rejection exposes explicit retry');
  retry.focus(); retry.click();
  assert.equal(panel.requests.length, 2, 'retry starts one new request');
  assert.equal(input.value, 'ghost');
  assert.equal(document.activeElement === input, true, 'explicit retry returns typing to the real input');
  await panel.resolveCatalog(1);
  assert.equal(input.value, 'ghost');
  assert.ok(panel.currentResults().some((entry) => entry.command.id === 'action:toggle-ghost-mode'));
  for (const [id, event] of [
    ['navigation:diagnostics', 'cb:open-diagnostics'], ['nav:gods-vision', 'cb:toggle-gods-vision'],
    ['action:toggle-analyst-hud', 'cb:toggle-analyst-hud'], ['action:toggle-ghost-mode', 'wm:toggle-ghost-mode'],
  ]) {
    let calls = 0;
    const listener = () => { assert.equal(panel.isVisible(), false); calls++; };
    document.addEventListener(event, listener);
    try {
      panel.show();
      const command = registry.getAll().find((entry) => entry.id === id)!;
      assert.ok(command, `${id} is registered by the real factory`);
      input.value = command.title;
      input.dispatchEvent(new happyWindow.Event('input', { bubbles: true }));
      t.mock.timers.tick(50);
      const target = panel.element().querySelector<HTMLElement>(`[data-command-id="${id}"]`)!;
      assert.ok(target, `${id} appears after ready`);
      target.querySelector<HTMLElement>('span')!.click();
      assert.equal(calls, 1, `${id} dispatches its original intent once`);
    } finally { document.removeEventListener(event, listener); }
  }
});

test('the default lazy loader imports the existing builtin factory while custom fixture registries remain eager by default', async (t) => {
  class RealCatalogPanel extends CommandPalettePanel {
    catalogRequest: Promise<typeof builtinCatalog> | null = null;
    protected override loadBuiltinCatalog(): Promise<typeof builtinCatalog> {
      this.catalogRequest = super.loadBuiltinCatalog();
      return this.catalogRequest;
    }
  }
  const registry = createCommandRegistry();
  const panel = new RealCatalogPanel({ registry, lazyBuiltins: true });
  t.after(() => panel.unmount());
  panel.mount(document.body);
  assert.equal(panel.catalogRequest, null);
  panel.show();
  assert.ok(panel.catalogRequest);
  await panel.catalogRequest;
  await Promise.resolve();
  assert.ok(registry.getAll().some((command) => command.id === 'navigation:diagnostics'));
  assert.equal(panel.element().getAttribute('aria-busy'), 'false');
  const fixture = buildPanel();
  fixture.panel.show();
  assert.deepEqual(new Set(fixture.panel.currentResults().map((entry) => entry.command.id)), new Set(['a', 'b', 'c']));
  fixture.panel.unmount();
});

function staleQueryFixture(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  const calls: string[] = [];
  for (const [id, title, category] of [
    ['ghost', 'Toggle Ghost Mode', 'action'],
    ['library', 'Open Library', 'navigation'],
    ['markets', 'Open Markets', 'panel'],
  ] as const) {
    registry.register({ id, title, category, keywords: [], action: () => { calls.push(id); } });
  }
  const panel = new CommandPalettePanel({ registry });
  panel.mount(document.body);
  t.after(() => panel.unmount());
  const input = panel.element().querySelector<HTMLInputElement>('input')!;
  const selected = () => panel.element().querySelector<HTMLElement>('.cmdk-v2-row.is-active')?.dataset.commandId;
  function type(value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function press(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    input.dispatchEvent(event);
    return event;
  }
  panel.show();
  type('Ghost Mode');
  t.mock.timers.tick(50);
  assert.equal(selected(), 'ghost');
  const stale = panel.element().querySelector<HTMLElement>('.cmdk-v2-row .cmdk-v2-title')!;
  return { panel, calls, type, press, selected, stale, input };
}

for (const key of ['Escape', '1']) {
  test(`Tab prepares the latest row before native focus moves, keeping ${key} inside the palette`, t => {
    const h = staleQueryFixture(t);
    h.type('Open');
    assert.equal(h.press('Tab').defaultPrevented, false);
    assert.equal(document.activeElement === h.input, true);
    assert.equal(h.stale.isConnected, false);
    const first = h.panel.element().querySelector<HTMLButtonElement>('.cmdk-v2-row')!;
    assert.equal(first.dataset.commandId, 'library');
    // Happy DOM does not perform the browser's default Tab traversal.
    first.focus();
    t.mock.timers.tick(100);
    assert.equal(document.activeElement === first, true);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(pressListKey(first, key, { metaKey: key === '1' }), consumed);
    assert.deepEqual(h.calls, key === '1' ? ['library'] : []);
    assert.equal(h.panel.isVisible(), false);
  });
}

test('Tab leaves settled rows in place and modified Tab leaves pending results alone', t => {
  const h = staleQueryFixture(t);
  assert.equal(h.press('Tab').defaultPrevented, false);
  assert.equal(h.stale.isConnected, true);
  h.type('Open');
  for (const modifier of ['shiftKey', 'metaKey', 'ctrlKey', 'altKey', 'isComposing']) {
    assert.equal(h.press('Tab', { [modifier]: true }).defaultPrevented, false);
    assert.equal(h.stale.isConnected, true);
  }
  t.mock.timers.tick(50);
  assert.equal(h.selected(), 'library');
  assert.deepEqual(h.calls, []);
});

test('a pending query cannot take focus back from an external control after Tab', t => {
  const h = staleQueryFixture(t);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  h.type('Open');
  assert.equal(h.press('Tab').defaultPrevented, false);
  assert.equal(h.selected(), 'library');
  outside.focus();
  t.mock.timers.tick(100);
  assert.equal(document.activeElement === outside, true);
  assert.deepEqual(h.calls, []);
});

for (const [label, key, modifiers, expected] of [
  ['Enter', 'Enter', {}, 'library'],
  ['Cmd+2', '2', { metaKey: true }, 'markets'],
  ['Ctrl+1', '1', { ctrlKey: true }, 'library'],
] as const) {
  test(`${label} executes the latest query in visible order before debounce`, t => {
    const h = staleQueryFixture(t);
    h.type('Open');
    assert.equal(h.press(key, modifiers).defaultPrevented, true);
    t.mock.timers.tick(100);
    assert.deepEqual(h.calls, [expected]);
    assert.equal(h.panel.isVisible(), false);
  });
}

test('immediate arrows navigate the new query without a delayed cursor reset', t => {
  const h = staleQueryFixture(t);
  h.type('Open');
  h.press('ArrowDown');
  assert.equal(h.selected(), 'markets');
  t.mock.timers.tick(100);
  assert.equal(h.selected(), 'markets');
  h.type('Open Library');
  h.press('ArrowUp');
  assert.equal(h.selected(), 'library');
  h.press('Enter');
  assert.deepEqual(h.calls, ['library']);
});

test('changing the query after ArrowDown resets selection even when both commands still match', t => {
  const h = staleQueryFixture(t);
  h.type('Open');
  h.press('ArrowDown');
  assert.equal(h.selected(), 'markets');
  h.type('Ope');
  h.press('Enter');
  assert.deepEqual(h.calls, ['library']);
});

test('stale rows prevent mousedown from taking focus, current rows retain native behavior', t => {
  const h = staleQueryFixture(t);
  const down = () => new Event('mousedown', { bubbles: true, cancelable: true });
  assert.equal(h.stale.dispatchEvent(down()), true);
  h.type('Open Library');
  assert.equal(h.stale.dispatchEvent(down()), false);
  t.mock.timers.tick(50);
  assert.equal(h.panel.element().querySelector<HTMLElement>('.cmdk-v2-title')!.dispatchEvent(down()), true);
  assert.deepEqual(h.calls, []);
});

for (const delay of [0, 50]) {
  test(`a retained pointer target cannot run its old action or a replacement at the same index after ${delay} ms`, t => {
    const h = staleQueryFixture(t);
    h.type('Open Library');
    t.mock.timers.tick(delay);
    h.stale.click();
    assert.deepEqual(h.calls, []);
    assert.equal(h.panel.isVisible(), true);
    t.mock.timers.tick(50);
    assert.equal(h.selected(), 'library');
    h.panel.element().querySelector<HTMLElement>('.cmdk-v2-title')!.click();
    assert.deepEqual(h.calls, ['library']);
  });
}

test('Escape cancels the queued search before a hidden palette can render it', t => {
  const h = staleQueryFixture(t);
  h.type('Open Library');
  h.press('Escape');
  assert.equal(h.panel.isVisible(), false);
  const results = h.panel.currentResults();
  t.mock.timers.tick(100);
  assert.ok(h.panel.currentResults() === results);
  assert.deepEqual(h.calls, []);
});

test('a pending search cannot reset the selection after Escape and immediate reopen', t => {
  const h = staleQueryFixture(t);
  h.type('Open Markets');
  h.press('Escape');
  assert.equal(h.panel.isVisible(), false);
  h.panel.show();
  h.press('ArrowDown');
  assert.equal(h.selected(), 'markets');
  t.mock.timers.tick(100);
  assert.equal(h.selected(), 'markets');
  h.press('Enter');
  assert.deepEqual(h.calls, ['markets']);
});

test('no-match edits cannot execute the previous result with Enter or number shortcuts', t => {
  const h = staleQueryFixture(t);
  h.type('zzzzzz');
  h.press('Enter');
  h.press('1', { metaKey: true });
  h.press('1', { ctrlKey: true });
  assert.deepEqual(h.calls, []);
  assert.equal(h.panel.isVisible(), true);
  assert.equal(h.selected(), undefined);
  assert.ok(h.panel.element().querySelector('.cmdk-v2-empty'));
});

test('composition keys leave the palette open and let the input method commit text', t => {
  const h = staleQueryFixture(t);
  h.type('Open');
  for (const key of ['ArrowDown', 'Enter', '1']) {
    assert.equal(h.press(key, { isComposing: true, ctrlKey: key === '1' }).defaultPrevented, false);
  }
  assert.equal(h.panel.isVisible(), true);
  assert.deepEqual(h.calls, []);
  h.press('Enter');
  assert.deepEqual(h.calls, ['library']);
});

function editBackToOriginalQuery(t: import('node:test').TestContext) {
  const h = staleQueryFixture(t);
  h.type('Open');
  t.mock.timers.tick(50);
  h.press('ArrowDown');
  assert.equal(h.selected(), 'markets');
  const previous = h.panel.element().querySelector<HTMLElement>('.is-active .cmdk-v2-title')!;
  h.type('Ghost Mode');
  t.mock.timers.tick(10);
  h.type('Open');
  return { ...h, previous };
}

for (const delay of [0, 50]) {
  test(`editing back to the same text resets the command for Enter after ${delay} ms`, t => {
    const h = editBackToOriginalQuery(t);
    t.mock.timers.tick(delay);
    if (delay) assert.equal(h.selected(), 'library');
    h.press('Enter');
    assert.deepEqual(h.calls, ['library']);
    assert.equal(h.panel.isVisible(), false);
  });
}

test('editing back to the same text blocks clicks on rows from the previous search', t => {
  const h = editBackToOriginalQuery(t);
  const down = new Event('mousedown', { bubbles: true, cancelable: true });
  h.previous.dispatchEvent(down);
  h.previous.click();
  assert.deepEqual(h.calls, []);
  assert.equal(down.defaultPrevented, true);
  assert.equal(h.panel.isVisible(), true);
  t.mock.timers.tick(50);
  h.previous.click();
  assert.deepEqual(h.calls, []);
  h.panel.element().querySelector<HTMLElement>('.is-active .cmdk-v2-title')!.click();
  assert.deepEqual(h.calls, ['library']);
});

type LocalScope = 'alerts' | 'situations';

function localSearchFixture(t: import('node:test').TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  builtinCatalog.registerBuiltinCommands(registry, { panels: {} });
  let actions = 0;
  registry.register({ id: 'collision', category: 'action', title: 'River [4]', keywords: [], action: () => { actions++; } });
  const titles: Record<LocalScope, readonly string[] | null> = {
    alerts: ['Other', 'River [4] <b>warning</b>', 'River 4', 'RIVER [4] watch', 'River [4] extra'],
    situations: ['River [4] disruption'],
  };
  const reads: LocalScope[] = [];
  const events: unknown[] = [];
  const record = (event: Event) => events.push((event as CustomEvent).detail);
  document.addEventListener('cb:palette-search-scope', record);
  const panel = new CommandPalettePanel({
    registry, maxVisible: 2, readSearchTitles: (scope: LocalScope) => {
      reads.push(scope);
      return titles[scope];
    },
  });
  panel.mount(document.body);
  t.after(() => {
    panel.unmount();
    document.removeEventListener('cb:palette-search-scope', record);
  });
  const root = panel.element();
  const input = root.querySelector<HTMLInputElement>('.cmdk-v2-input')!;
  const type = (query: string) => {
    input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    input.dispatchEvent(event);
    return event;
  };
  const matches = () => [...root.querySelectorAll('.cmdk-v2-match')].map(row => row.textContent);
  const status = () => root.querySelector('[role="status"]')?.textContent ?? '';
  function enter(scope: LocalScope, via: 'Enter' | 'click' = 'Enter') {
    panel.show();
    t.mock.timers.tick(0);
    type('Search ' + scope);
    t.mock.timers.tick(50);
    const row = root.querySelector<HTMLElement>(`[data-command-id="search:search-${scope}"] .cmdk-v2-title`)!;
    assert.ok(row, 'the real scope command is available');
    if (via === 'click') { row.closest('button')!.focus(); row.click(); }
    else press('Enter');
    assert.equal(panel.isVisible(), true, 'scope selection must leave a search destination');
    assert.equal(input.value, '');
    assert.ok(document.activeElement === input);
    assert.match(input.getAttribute('aria-label') ?? '', scope === 'alerts' ? /filtered alert inbox/i : /active situation/i);
    return row;
  }
  return { panel, root, input, titles, reads, events, type, press, matches, status, enter, actions: () => actions };
}

for (const scope of ['alerts', 'situations'] as const) {
  for (const via of ['Enter', 'click'] as const) {
    test(`${via} on Search ${scope} opens a local literal title search, without executable results`, t => {
      const h = localSearchFixture(t);
      const previous = h.enter(scope, via);
      h.type('riVer [4]');
      t.mock.timers.tick(50);
      assert.deepEqual(h.matches(), scope === 'alerts'
        ? ['River [4] <b>warning</b>', 'RIVER [4] watch'] : ['River [4] disruption']);
      assert.equal(h.status(), scope === 'alerts' ? '2 of 3 matches shown. Refine your search.' : '1 match shown.');
      assert.ok(!h.root.querySelector('.cmdk-v2-match b, [data-command-id], button.cmdk-v2-match'));
      assert.deepEqual(h.panel.currentResults(), []);
      previous.click();
      h.root.querySelector<HTMLElement>('.cmdk-v2-match')!.click();
      h.press('ArrowDown');
      assert.ok(h.press('1', { metaKey: true }).defaultPrevented);
      assert.ok(h.press('1', { ctrlKey: true }).defaultPrevented);
      h.press('Enter');
      assert.equal(h.actions(), 0);
      assert.ok(h.panel.isVisible());
      assert.deepEqual([...new Set(h.reads)], [scope]);
      assert.deepEqual(h.events, [{ scope }]);
    });
  }
}

test('Enter rechecks live titles, including empty, disabled and unavailable sources, without executing a command', t => {
  const h = localSearchFixture(t);
  h.enter('alerts');
  assert.match(h.status(), /type to search/i);
  h.type('R');
  h.input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  h.input.value = 'Ri';
  h.input.dispatchEvent(new happyWindow.InputEvent('input', { isComposing: true }) as unknown as Event);
  t.mock.timers.tick(50);
  assert.deepEqual(h.reads, [], 'a previous debounce must not expose intermediate composition text');
  h.input.value = 'River';
  h.input.dispatchEvent(new Event('compositionend', { bubbles: true }));
  t.mock.timers.tick(50);
  assert.equal(h.matches().length, 2, 'compositionend can commit text without a following input');
  assert.equal(h.status(), '2 of 4 matches shown. Refine your search.');
  h.titles.alerts = ['River update'];
  assert.equal(h.press('Enter', { isComposing: true }).defaultPrevented, false);
  assert.equal(h.matches().length, 2);
  h.press('Enter');
  assert.deepEqual(h.matches(), ['River update']);
  assert.equal(h.status(), '1 match shown.');
  h.titles.alerts = ['River update', 'River crossing'];
  h.press('Enter');
  assert.equal(h.status(), '2 matches shown.', 'an exact fit does not call for refinement');
  h.titles.alerts = [];
  h.press('Enter');
  assert.deepEqual(h.matches(), []);
  assert.equal(h.status(), 'No matches.');
  h.titles.alerts = null;
  h.press('Enter');
  assert.match(h.status(), /search unavailable/i);
  Object.defineProperty(h.titles, 'alerts', { get() { throw new Error('private source details'); } });
  h.press('Enter');
  assert.match(h.status(), /search unavailable/i);
  assert.doesNotMatch(h.root.textContent ?? '', /private source details/);
  assert.ok(h.panel.isVisible());
  assert.equal(h.actions(), 0);
});

test('Tab reaches Back and returns to the search input, Back restores ordinary commands without a pending query', t => {
  const h = localSearchFixture(t);
  const label = h.input.getAttribute('aria-label');
  h.enter('situations');
  h.type('disruption');
  const back = h.root.querySelector<HTMLButtonElement>('button.cmdk-v2-back')!;
  assert.equal(back.textContent, 'Back to commands');
  assert.ok(h.press('Tab').defaultPrevented);
  assert.ok(document.activeElement === back);
  t.mock.timers.tick(50);
  assert.ok(document.activeElement === back, 'results should not replace a focused Back button');
  back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  assert.ok(document.activeElement === h.input);
  h.type('pending');
  back.focus();
  back.click();
  t.mock.timers.tick(50);
  assert.ok(document.activeElement === h.input);
  assert.equal(h.input.getAttribute('aria-label'), label);
  assert.equal(h.input.value, '');
  assert.deepEqual(h.matches(), []);
  assert.ok(h.root.querySelector('[data-command-id]'));
  h.type('River [4]');
  h.press('Enter');
  assert.equal(h.actions(), 1);
  assert.equal(h.panel.isVisible(), false);
});

for (const scope of ['alerts', 'situations'] as const) {
  for (const destination of ['first command', 'external control'] as const) {
    test(`Back from ${scope} focuses commands immediately without reclaiming focus from the ${destination}`, t => {
      const h = localSearchFixture(t);
      h.enter(scope);
      h.type('River');
      const back = h.root.querySelector<HTMLButtonElement>('.cmdk-v2-back')!;
      assert.ok(h.press('Tab').defaultPrevented);
      assert.ok(document.activeElement === back);
      if (destination === 'first command') {
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        assert.ok(back.dispatchEvent(enter), 'Back allows native Enter activation');
      }
      back.click();
      assert.ok(document.activeElement === h.input, 'Back immediately focuses the command input');
      assert.equal(h.input.value, '');
      assert.equal(h.press('Tab').defaultPrevented, false);
      const first = h.root.querySelector<HTMLButtonElement>('button[data-command-id]')!;
      assert.ok(first);
      const next = destination === 'first command' ? first : document.createElement('button');
      if (next !== first) {
        document.body.append(next);
        t.after(() => next.remove());
      }
      // Happy DOM leaves the browser's default Tab movement to the fixture.
      next.focus();
      assert.ok(document.activeElement === next);
      t.mock.timers.tick(0);
      assert.ok(document.activeElement === next, 'Back must not undo the next focus change');
      t.mock.timers.tick(100);
      assert.ok(document.activeElement === next);
      assert.ok(h.panel.isVisible());
      assert.equal(h.actions(), 0);
    });
  }
}

test('overflowing read-only matches are keyboard scrollable and still own Escape and numbered keys', t => {
  const h = localSearchFixture(t);
  h.enter('alerts');
  h.type('River');
  t.mock.timers.tick(50);
  const list = h.root.querySelector<HTMLElement>('.cmdk-v2-list')!;
  Object.defineProperties(list, { scrollHeight: { value: 400 }, clientHeight: { value: 100 } });
  const key = (key: string, options: KeyboardEventInit = {}) => document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  );
  const reachedDocument: string[] = [];
  const observe = (event: KeyboardEvent) => { reachedDocument.push(event.key); };
  document.addEventListener('keydown', observe);
  t.after(() => document.removeEventListener('keydown', observe));
  key('Tab');
  assert.ok(document.activeElement === h.root.querySelector('button.cmdk-v2-back'));
  for (const name of ['Enter', 'ArrowUp', 'ArrowDown']) {
    assert.ok(key(name), `Back retains native ${name}`);
  }
  key('Tab');
  assert.ok(document.activeElement === list);
  for (const name of ['ArrowUp', 'ArrowDown']) {
    assert.ok(key(name), `matches retain native ${name} scrolling`);
  }
  assert.deepEqual(reachedDocument, [], 'scoped keys must not reach the HUD keydown listener');
  assert.ok(key('PageDown'), 'the browser can scroll the list');
  assert.equal(key('1', { metaKey: true }), false);
  assert.equal(h.actions(), 0);
  key('Tab');
  assert.ok(document.activeElement === h.input);
  key('Tab', { shiftKey: true });
  assert.ok(document.activeElement === list);
  assert.equal(key('Escape'), false);
  assert.equal(h.panel.isVisible(), false);
});

test('Escape from the scoped input or Back discards rendered and queued searches without storage writes', t => {
  const h = localSearchFixture(t);
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const previous = Object.getOwnPropertyDescriptor(G, name);
    Object.defineProperty(G, name, { value: happyWindow[name], configurable: true });
    t.after(() => { if (previous) Object.defineProperty(G, name, previous); else delete G[name]; });
  }
  const writes = t.mock.method(happyWindow.Storage.prototype, 'setItem');
  assert.equal(h.input.autocomplete, 'off');
  for (const fromBack of [false, true]) {
    h.enter('alerts');
    h.type('watch');
    t.mock.timers.tick(50);
    assert.deepEqual(h.matches(), ['RIVER [4] watch']);
    const before = h.reads.length;
    h.type('private pending query');
    if (fromBack) h.press('Tab');
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    assert.ok(event.defaultPrevented);
    assert.equal(h.panel.isVisible(), false);
    t.mock.timers.tick(100);
    assert.equal(h.reads.length, before);
    assert.equal(h.input.value, '');
    assert.deepEqual(h.matches(), []);
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(happyWindow.localStorage.length, 0);
    assert.equal(happyWindow.sessionStorage.length, 0);
  }
});

test('scope events reject malformed details and cannot revive an unmounted palette', t => {
  const h = localSearchFixture(t);
  const send = (detail: unknown) => document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail }));
  for (const detail of [null, 'alerts', {}, { scope: ['alerts'] }, { scope: '__proto__' }]) {
    send(detail);
    assert.equal(h.panel.isVisible(), false);
  }
  h.panel.unmount();
  send({ scope: 'alerts' });
  assert.equal(h.panel.isVisible(), false);
  assert.deepEqual(h.reads, []);
  h.panel.mount(document.body);
  send({ scope: 'situations' });
  assert.ok(h.panel.isVisible());
  assert.match(h.input.getAttribute('aria-label') ?? '', /active situation/i);
});

test('late catalog readiness cannot overwrite scoped search or present commands when the source is missing', async t => {
  const panel = new DeferredCatalogPanel(createCommandRegistry());
  t.after(() => panel.unmount());
  panel.mount(document.body);
  panel.show();
  document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'alerts' } }));
  const root = panel.element();
  const input = root.querySelector<HTMLInputElement>('input')!;
  input.value = 'Diagnostics';
  panel.handleKey({ key: 'Enter' });
  await panel.resolveCatalog();
  assert.ok(panel.isVisible());
  assert.equal(input.value, 'Diagnostics');
  assert.match(root.querySelector('[role="status"]')?.textContent ?? '', /search unavailable/i);
  assert.ok(!root.querySelector('[data-command-id]'));
  root.querySelector<HTMLButtonElement>('button.cmdk-v2-back')!.click();
  assert.ok(root.querySelector('[data-command-id]'));
  panel.unmount();
  panel.mount(document.body);
  document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'situations' } }));
  assert.ok(panel.isVisible());
  assert.match(input.getAttribute('aria-label') ?? '', /active situation/i);
});

test('held activation cannot run a command but repeated arrows still navigate', () => {
  const { panel, counts } = buildPanel();
  panel.show();
  for (const chord of [{ key: 'Enter' }, { key: '1', metaKey: true }, { key: '1', ctrlKey: true }]) {
    let prevented = false;
    panel.handleKey({ ...chord, repeat: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(panel.isVisible(), true);
    assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
  }
  const active = () => panel.element().querySelector('.is-active')?.getAttribute('data-command-id');
  const initial = active();
  panel.handleKey({ key: 'ArrowDown', repeat: true });
  assert.notEqual(active(), initial);
  panel.handleKey({ key: 'Enter' });
  const { a, b, c } = counts();
  assert.equal(a + b + c, 1);
  panel.unmount();
});

const { installPlaceCommands } = await import('../place-commands.ts');

function placeFixture(t: import('node:test').TestContext, lazy = false) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const registry = createCommandRegistry();
  const panel = lazy ? new DeferredCatalogPanel(registry) : new CommandPalettePanel({ registry });
  const original = { id: 'a', name: 'Alpha', lat: 0, lon: 0, primary: true };
  const other = { id: 'b', name: 'Bravo', lat: -12, lon: 28, primary: false };
  let places = [original, other];
  let sync!: () => void;
  const events: unknown[] = [];
  const uninstall = installPlaceCommands(registry, {
    getPlaces: () => places,
    subscribe(listener) { sync = listener; return () => {}; },
    dispatch(name, detail) { events.push([name, detail, panel.isVisible()]); },
  });
  panel.mount(document.body);
  t.after(() => { panel.unmount(); uninstall(); });
  panel.show();
  const input = panel.element().querySelector<HTMLInputElement>('input')!;
  input.value = 'saved place';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  t.mock.timers.tick(50);
  const row = () => panel.element().querySelector<HTMLButtonElement>('.cmdk-v2-row.is-active');
  if (!lazy) assert.equal(row()?.dataset.commandId, 'place:a');
  function press(key: string, options: KeyboardEventInit = {}) {
    assert.ok(document.activeElement === input);
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    document.activeElement.dispatchEvent(event);
    return event;
  }
  return {
    panel, registry, input, row, events, original, other, press,
    replace(next: typeof places) { places = next; sync(); },
  };
}

for (const [label, key, modifier] of [
  ['Enter', 'Enter', {}], ['Cmd+1', '1', { metaKey: true }], ['Ctrl+1', '1', { ctrlKey: true }],
] as const) {
  test(`${label} requires a new activation after a saved place moves under the same name and id`, t => {
    const h = placeFixture(t);
    h.replace([{ ...h.original, lat: 14, lon: 82 }, h.other]);
    assert.ok(h.press(key, modifier).defaultPrevented);
    assert.deepEqual(h.events, []);
    assert.equal(h.panel.isVisible(), true);
    assert.equal(h.input.value, 'saved place');
    assert.ok(document.activeElement === h.input);
    assert.ok(h.press(key, { ...modifier, repeat: true }).defaultPrevented);
    assert.deepEqual(h.events, []);
    h.press(key, modifier);
    assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 14, lon: 82 }, false]]);
  });
}

test('deleting a place invalidates its nested click target without activating the next place', t => {
  const h = placeFixture(t);
  const stale = h.row()!;
  stale.focus();
  h.replace([h.other]);
  stale.querySelector<HTMLElement>('.cmdk-v2-title')!.click();
  assert.deepEqual(h.events, []);
  assert.equal(h.panel.isVisible(), true);
  assert.ok(document.activeElement === h.input);
  assert.equal(h.row()?.dataset.commandId, 'place:b');
  assert.equal(stale.isConnected, false);
  stale.click();
  assert.deepEqual(h.events, []);
  h.row()!.click();
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'b', lat: -12, lon: 28 }, false]]);
});

test('a move between pointer down and click cannot dispatch either destination', t => {
  const h = placeFixture(t);
  const stale = h.row()!;
  stale.dispatchEvent(new Event('mousedown', { bubbles: true, cancelable: true }));
  stale.focus();
  h.replace([{ ...h.original, lat: 14, lon: 82 }, h.other]);
  stale.click();
  assert.deepEqual(h.events, []);
  assert.ok(h.panel.isVisible());
  assert.ok(document.activeElement === h.input);
  assert.equal(stale.isConnected, false);
  h.row()!.click();
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 14, lon: 82 }, false]]);
});

test('refreshing stale saved places preserves focus outside the palette', t => {
  const h = placeFixture(t);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  const stale = h.row()!;
  h.replace([h.other]);
  outside.focus();
  stale.click();
  assert.deepEqual(h.events, []);
  assert.ok(h.panel.isVisible());
  assert.equal(h.row()?.dataset.commandId, 'place:b');
  assert.ok(document.activeElement === outside);
});

test('removing every place leaves a no-match query open', t => {
  const h = placeFixture(t);
  h.replace([]);
  h.press('Enter');
  assert.deepEqual(h.events, []);
  assert.equal(h.panel.isVisible(), true);
  assert.equal(h.input.value, 'saved place');
  assert.ok(h.row() === null);
  assert.ok(h.panel.element().querySelector('.cmdk-v2-empty'));
});

test('unrelated registry additions do not block a live saved place at zero coordinates', t => {
  const h = placeFixture(t);
  h.registry.register({ id: 'other', title: 'Help', category: 'action', keywords: [], action: () => h.events.push('other') });
  h.press('Enter');
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 0, lon: 0 }, false]]);
});

test('an identical saved place re-registration requires a fresh activation', t => {
  const h = placeFixture(t);
  h.replace([{ ...h.original }, h.other]);
  h.press('Enter');
  assert.deepEqual(h.events, []);
  assert.ok(h.panel.isVisible());
  h.press('Enter');
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 0, lon: 0 }, false]]);
});

test('a stale second saved place cannot run its replacement even under the same visible name', t => {
  const h = placeFixture(t);
  h.press('ArrowDown');
  assert.equal(h.row()?.dataset.commandId, 'place:b');
  h.replace([h.original, { ...h.other, id: 'c' }]);
  h.press('Enter');
  assert.deepEqual(h.events, []);
  assert.ok(h.panel.isVisible());
  assert.equal(h.panel.element().querySelectorAll('[data-command-id="place:c"]').length, 1);
  h.press('2', { ctrlKey: true });
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'c', lat: -12, lon: 28 }, false]]);
});

test('catalog admission renders the latest saved place and guards subsequent changes', async t => {
  const h = placeFixture(t, true);
  assert.ok(h.panel instanceof DeferredCatalogPanel);
  assert.ok(h.row() === null);
  h.replace([h.other]);
  h.press('Enter');
  assert.deepEqual(h.events, []);
  await h.panel.resolveCatalog();
  assert.equal(h.row()?.dataset.commandId, 'place:b');
  h.replace([h.original]);
  h.press('Enter');
  assert.deepEqual(h.events, []);
  assert.equal(h.row()?.dataset.commandId, 'place:a');
  h.press('Enter');
  assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 0, lon: 0 }, false]]);
});

test('a refreshed situation command keeps its existing activation policy', t => {
  const h = placeFixture(t);
  const register = (version: number) => h.registry.register({
    id: 'situation:one', title: 'Test situation', category: 'navigation', keywords: [],
    action: () => { h.events.push(version); },
  });
  register(1);
  h.input.value = 'Test situation';
  h.input.dispatchEvent(new Event('input', { bubbles: true }));
  t.mock.timers.tick(50);
  assert.equal(h.row()?.dataset.commandId, 'situation:one');
  register(2);
  h.press('Enter');
  assert.deepEqual(h.events, [1]);
  assert.equal(h.panel.isVisible(), false);
});

for (const outcome of ['Escape', 'fresh place'] as const) {
  test(`stale place refresh over Help preserves the opener until ${outcome}`, t => {
    const h = placeFixture(t);
    h.panel.hide();
    const help = document.createElement('div');
    help.className = 'help-overlay';
    help.innerHTML = '<button class="help-close">Close</button><div class="help-body" tabindex="0"></div>';
    document.body.append(help);
    t.after(() => help.remove());
    const opener = help.querySelector<HTMLElement>(outcome === 'Escape' ? '.help-body' : '.help-close')!;
    opener.focus();
    h.panel.show();
    h.input.value = 'saved place';
    h.input.dispatchEvent(new Event('input', { bubbles: true }));
    t.mock.timers.tick(50);
    assert.ok(document.activeElement === h.input);
    let returned = 0;
    opener.addEventListener('focus', () => returned++);
    const stale = h.row()!;
    stale.focus();
    h.replace([{ ...h.original, lat: 14, lon: 82 }, h.other]);
    stale.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(h.events, []);
    assert.equal(stale.isConnected, false);
    assert.equal(h.input.value, 'saved place');
    assert.equal(h.panel.isVisible(), true);
    assert.ok(h.press('1', { ctrlKey: true, repeat: true }).defaultPrevented);
    assert.deepEqual(h.events, []);
    assert.equal(returned, 0);
    if (outcome === 'Escape') {
      h.press('Escape');
      assert.equal(returned, 1, 'stale place must not discard the Help opener');
      assert.ok(document.activeElement === opener);
      assert.deepEqual(h.events, []);
    } else {
      h.press('Enter');
      assert.deepEqual(h.events, [['cb:focus-place', { placeId: 'a', lat: 14, lon: 82 }, false]]);
      assert.equal(returned, 0, 'accepted place must not refocus Help, even transiently');
    }
    assert.equal(h.panel.isVisible(), false);
  });
}

for (const scope of ['alerts', 'situations'] as const) {
  test(`canceling Search ${scope} over Help returns to the launcher only at final dismissal`, t => {
    const h = localSearchFixture(t);
    const help = document.createElement('div');
    help.className = 'help-overlay';
    help.innerHTML = '<button class="help-close">Close</button>';
    document.body.append(help);
    t.after(() => help.remove());
    const close = help.querySelector('button')!;
    close.focus();
    let returns = 0;
    close.addEventListener('focus', () => returns++);
    h.enter(scope, scope === 'alerts' ? 'Enter' : 'click');
    assert.equal(returns, 0);
    if (scope === 'situations') {
      h.root.querySelector<HTMLButtonElement>('.cmdk-v2-back')!.click();
      t.mock.timers.tick(0);
      assert.ok(document.activeElement === h.input);
      assert.equal(returns, 0);
    }
    h.press('Escape');
    assert.equal(returns, 1);
    assert.ok(document.activeElement === close);
  });
}

for (const handoff of ['remount', 'new Help control', 'external focus'] as const) {
  test(`a scoped handoff respects ${handoff}`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const help = document.createElement('div');
    help.className = 'help-overlay';
    help.innerHTML = '<button class="help-close">Close</button><div class="help-body" tabindex="0"></div>';
    const close = help.querySelector('button')!;
    const body = help.querySelector<HTMLElement>('.help-body')!;
    const outside = document.createElement('button');
    const registry = createCommandRegistry();
    const panel = new CommandPalettePanel({ registry, readSearchTitles: () => [] });
    document.body.append(help, outside);
    panel.mount(document.body);
    t.after(() => { panel.unmount(); help.remove(); outside.remove(); });
    const scope = () => document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'alerts' } }));
    registry.register({ id: 'scope', title: 'Search', category: 'search', keywords: [], action: scope });
    registry.register({
      id: 'outer', title: 'Open nested search', category: 'search', keywords: [],
      action() {
        if (handoff === 'remount') {
          panel.unmount();
          panel.mount(document.body);
        }
        if (handoff === 'new Help control') {
          body.focus();
          panel.show();
          panel.element().querySelector<HTMLButtonElement>('[data-command-id="scope"]')!.click();
        } else scope();
      },
    });
    close.focus();
    let returns = 0;
    close.addEventListener('focus', () => returns++);
    panel.show();
    t.mock.timers.tick(0);
    panel.element().querySelector<HTMLButtonElement>('[data-command-id="outer"]')!.click();
    assert.ok(panel.element().querySelector('.cmdk-v2-back'));
    assert.ok(document.activeElement === panel.element().querySelector('input'));
    if (handoff === 'external focus') outside.focus();
    panel.hide();
    assert.equal(returns, 0);
    if (handoff === 'new Help control') assert.ok(document.activeElement === body);
    if (handoff === 'external focus') assert.ok(document.activeElement === outside);
  });
}

test('switching scopes directly while a palette is open retains Help until cancellation', t => {
  const h = localSearchFixture(t);
  const help = document.createElement('div');
  help.className = 'help-overlay';
  help.innerHTML = '<button class="help-close">Close</button>';
  document.body.append(help);
  t.after(() => help.remove());
  const close = help.querySelector('button')!;
  close.focus();
  let returns = 0;
  close.addEventListener('focus', () => returns++);
  h.panel.show();
  t.mock.timers.tick(0);
  for (const scope of ['alerts', 'situations']) {
    document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope } }));
    assert.ok(document.activeElement === h.input);
    assert.equal(returns, 0);
  }
  h.press('Escape');
  assert.equal(returns, 1);
  assert.ok(document.activeElement === close);
});

test('running a command after leaving scoped search never returns to Help', t => {
  const h = localSearchFixture(t);
  const help = document.createElement('div');
  help.className = 'help-overlay';
  help.innerHTML = '<button class="help-close">Close</button>';
  document.body.append(help);
  t.after(() => help.remove());
  const close = help.querySelector('button')!;
  close.focus();
  let returns = 0;
  close.addEventListener('focus', () => returns++);
  h.enter('alerts');
  h.root.querySelector<HTMLButtonElement>('.cmdk-v2-back')!.click();
  h.type('River [4]');
  h.press('Enter');
  t.mock.timers.tick(100);
  assert.equal(h.actions(), 1);
  assert.equal(h.panel.isVisible(), false);
  assert.equal(returns, 0);
});

test('Escape from focused Back restores Help even when clearing the scope removes Back', t => {
  const h = localSearchFixture(t);
  const help = document.createElement('div');
  help.className = 'help-overlay';
  help.innerHTML = '<button class="help-close">Close</button>';
  document.body.append(help);
  t.after(() => help.remove());
  const close = help.querySelector('button')!;
  close.focus();
  h.enter('alerts');
  const back = h.root.querySelector<HTMLButtonElement>('.cmdk-v2-back')!;
  back.focus();
  assert.ok(document.activeElement === back);
  back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(back.isConnected, false);
  assert.equal(h.panel.isVisible(), false);
  assert.ok(document.activeElement === close);
});

test('ordinary Tab wraps only at the settled input and last available result', t => {
  const { panel, counts } = buildPanel();
  t.after(() => panel.unmount());
  panel.show();
  const input = panel.element().querySelector('input')!;
  const rows = panel.element().querySelectorAll<HTMLButtonElement>('[data-command-id]');
  assert.equal(rows.length, 3);
  assert.equal(pressListKey(input, 'Tab').prevented, false);
  assert.equal(pressListKey(rows[0]!, 'Tab', { shiftKey: true }).prevented, false);
  assert.equal(pressListKey(rows[1]!, 'Tab').prevented, false);
  assert.equal(pressListKey(rows[2]!, 'Tab', { shiftKey: true }).prevented, false);
  for (let i = 2; i >= 0; i--) {
    assert.deepEqual(pressListKey(input, 'Tab', { shiftKey: true }), consumed);
    assert.ok(document.activeElement === rows[i]);
    assert.deepEqual(pressListKey(rows[i]!, 'Tab'), consumed);
    assert.ok(document.activeElement === input);
    if (i === 2) rows[i]!.disabled = true;
    else rows[i]!.hidden = true;
  }
  assert.deepEqual(counts(), { a: 0, b: 0, c: 0 });
});

test('ordinary Tab stays on loading search and wraps Retry without starting a new request', async t => {
  t.mock.method(console, 'error', () => {});
  const panel = new DeferredCatalogPanel(createCommandRegistry());
  panel.mount(document.body);
  t.after(() => panel.unmount());
  panel.show();
  const input = panel.element().querySelector('input')!;
  assert.deepEqual(pressListKey(input, 'Tab'), consumed);
  assert.ok(document.activeElement === input);
  await panel.rejectCatalog(new Error('Offline'));
  const retry = panel.element().querySelector<HTMLButtonElement>('[data-action="retry-builtin-catalog"]')!;
  assert.equal(pressListKey(input, 'Tab').prevented, false);
  assert.equal(pressListKey(retry, 'Tab', { shiftKey: true }).prevented, false);
  assert.deepEqual(pressListKey(input, 'Tab', { shiftKey: true }), consumed);
  assert.ok(document.activeElement === retry);
  assert.deepEqual(pressListKey(retry, 'Tab'), consumed);
  assert.ok(document.activeElement === input);
  assert.equal(panel.requests.length, 1);
});

test('ordinary empty search gives only a genuinely overflowing list a keyboard scroll stop', t => {
  const h = staleQueryFixture(t);
  h.type('missing command');
  t.mock.timers.tick(50);
  const list = h.panel.element().querySelector<HTMLElement>('.cmdk-v2-list')!;
  assert.equal(list.querySelector('button'), null);
  let height = 0;
  Object.defineProperties(list, { clientHeight: { get: () => height }, scrollHeight: { value: 100 } });
  for (height of [0, 100, 40]) {
    for (const shiftKey of [false, true]) {
      assert.deepEqual(pressListKey(h.input, 'Tab', { shiftKey }), consumed);
      if (height === 40) {
        assert.ok(document.activeElement === list);
        assert.equal(pressListKey(list, 'PageDown').prevented, false);
        assert.deepEqual(pressListKey(list, 'Tab', { shiftKey }), consumed);
      }
      assert.ok(document.activeElement === h.input);
    }
  }
  assert.deepEqual(h.calls, []);
});

test('ordinary Tab respects modifiers, IME, prior cancellation, pending reverse and external focus', t => {
  const h = staleQueryFixture(t);
  const row = h.stale.closest('button')!;
  for (const [target, shiftKey] of [[h.input, true], [row, false]] as const) {
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'isComposing']) {
      assert.equal(pressListKey(target, 'Tab', { shiftKey, [modifier]: true }).prevented, false);
      assert.ok(document.activeElement === target);
    }
    assert.equal(pressListKey(target, 'Tab', { shiftKey }, true).reachedDocument, true);
    assert.ok(document.activeElement === target);
  }
  h.type('Open');
  assert.equal(pressListKey(h.input, 'Tab', { shiftKey: true }).prevented, false);
  assert.ok(document.activeElement === h.input && row.isConnected);
  t.mock.timers.tick(50);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  assert.equal(h.press('Tab', { shiftKey: true }).defaultPrevented, false);
  assert.ok(document.activeElement === outside);
  assert.deepEqual(h.calls, []);
});

function resizeFixture(t: import('node:test').TestContext) {
  const observers: Observer[] = [];
  class Observer {
    observe = t.mock.fn();
    disconnect = t.mock.fn();
    constructor(readonly notify: () => void) { observers.push(this); }
  }
  const previous = Object.getOwnPropertyDescriptor(G, 'ResizeObserver');
  G.ResizeObserver = Observer;
  t.after(() => {
    if (previous) Object.defineProperty(G, 'ResizeObserver', previous);
    else delete G.ResizeObserver;
  });
  const h = staleQueryFixture(t);
  const list = h.panel.element().querySelector<HTMLElement>('.cmdk-v2-list')!;
  t.mock.method(list, 'getBoundingClientRect', () => new happyWindow.DOMRect(0, 10, 200, 80));
  function current(index: number) {
    assert.equal(observers.length, index + 1);
    const observer = observers[index]!;
    assert.equal(observer.observe.mock.callCount(), 1);
    assert.ok(observer.observe.mock.calls[0]?.arguments[0] === list);
    assert.ok(document.activeElement === h.input);
    const row = list.querySelector<HTMLButtonElement>('.cmdk-v2-row.is-active')!;
    t.mock.method(row, 'getBoundingClientRect', () => new happyWindow.DOMRect(0, 82.5, 200, 32));
    list.scrollTop = 10;
    return { observer, row };
  }
  return { ...h, list, current };
}

test('palette resize disconnects on hide and unmount and ignores queued callbacks after reopening', t => {
  const h = resizeFixture(t);
  const first = h.current(0);
  assert.equal(first.observer.disconnect.mock.callCount(), 0);
  h.panel.hide();
  assert.equal(first.observer.disconnect.mock.callCount(), 1);
  h.panel.show();
  t.mock.timers.tick(0);
  const second = h.current(1);
  first.observer.notify();
  assert.equal(h.list.scrollTop, 10, 'old observer cannot scroll the reopened list');
  second.observer.notify();
  assert.equal(h.list.scrollTop, 35);
  assert.ok(document.activeElement === h.input && second.row.isConnected);
  h.panel.unmount();
  assert.equal(first.observer.disconnect.mock.callCount(), 1);
  assert.equal(second.observer.disconnect.mock.callCount(), 1);
  second.observer.notify();
  assert.equal(h.list.scrollTop, 35);
  assert.deepEqual(h.calls, []);
});

test('palette resize leaves external focus and a pending query alone until filtering settles', t => {
  const h = resizeFixture(t);
  const { observer, row } = h.current(0);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  observer.notify();
  assert.equal(h.list.scrollTop, 10);
  assert.ok(document.activeElement === outside);
  h.input.focus();
  h.type('Open');
  observer.notify();
  assert.equal(h.list.scrollTop, 10, 'pending text must not reveal the previous command');
  assert.ok(document.activeElement === h.input && row.isConnected);
  assert.equal(h.input.value, 'Open');
  assert.equal(h.selected(), 'ghost');
  t.mock.timers.tick(50);
  assert.equal(h.selected(), 'library');
  assert.equal(row.isConnected, false);
  const settled = h.current(0);
  settled.observer.notify();
  assert.equal(h.list.scrollTop, 35);
  assert.ok(document.activeElement === h.input);
  assert.deepEqual(h.calls, []);
});

test('palette resize reveals the focused result without changing the selection', t => {
  const h = resizeFixture(t);
  h.type('Open');
  t.mock.timers.tick(50);
  const { observer, row } = h.current(0);
  const other = h.list.querySelector<HTMLButtonElement>('[data-command-id="markets"]')!;
  t.mock.method(other, 'getBoundingClientRect', () => new happyWindow.DOMRect(0, 4.5, 200, 32));
  for (const element of [h.input, row, h.list]) {
    element.hidden = true;
    assert.ok(document.activeElement === h.input);
    observer.notify();
    assert.equal(h.list.scrollTop, 10, 'hidden controls do not move the list');
    element.hidden = false;
  }
  other.focus();
  observer.notify();
  assert.equal(h.list.scrollTop, 4);
  assert.ok(document.activeElement === other);
  assert.equal(h.selected(), 'library');
  assert.deepEqual(h.calls, []);
});
