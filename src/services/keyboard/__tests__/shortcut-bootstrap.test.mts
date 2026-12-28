import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { Window } from 'happy-dom';
import { matchesChord } from '../shortcut-registry.ts';

const browser = new Window({ url: 'http://127.0.0.1/' });
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
const observers: TestObserver[] = [];
class TestObserver {
  connected = false;
  constructor(readonly callback: () => void) { observers.push(this); }
  observe() { this.connected = true; }
  disconnect() { this.connected = false; }
}
Object.assign(globalThis, {
  window: browser, document: browser.document, localStorage: browser.localStorage,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
  CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, CSS: browser.CSS,
  MutationObserver: TestObserver,
  requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; },
  cancelAnimationFrame: (id: number) => frames.delete(id),
});
const { installShortcuts, getActiveRegistry } = await import('../shortcut-bootstrap.ts');
const { HelpOverlay } = await import('../../../components/HelpOverlay.ts');
let handles: ReturnType<typeof installShortcuts> | null = null;
const cleanups: (() => void)[] = [];
afterEach(() => {
  handles?.destroy(); handles = null;
  cleanups.splice(0).forEach((cleanup) => cleanup());
  document.body.replaceChildren();
  frames.clear(); observers.length = 0;
});
after(() => browser.happyDOM.abort());

function count(name: string) {
  let calls = 0;
  const listener = () => calls++;
  document.addEventListener(name, listener);
  cleanups.push(() => document.removeEventListener(name, listener));
  return () => calls;
}
function button(parent = document.body) {
  const element = document.createElement('button');
  parent.append(element); element.focus(); return element;
}
function key(init: KeyboardEventInit, target = document.activeElement ?? document.body) {
  const event = new browser.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event); return event;
}
function flushFrames() {
  const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback(0));
}

test('real bootstrap dispatches each feature once and keeps the desktop Ghost callback distinct', () => {
  let legacy = 0;
  const hud = count('cb:toggle-analyst-hud');
  const ghost = count('wm:toggle-ghost-mode');
  const globe = count('cb:toggle-gods-vision');
  handles = installShortcuts({ isDesktopApp: true, toggleLegacyGhost: () => legacy++ });
  button();
  assert.equal(key({ key: 'A', metaKey: true, shiftKey: true }).defaultPrevented, true);
  key({ key: 'a', ctrlKey: true, shiftKey: true });
  key({ key: 'G', metaKey: true, shiftKey: true });
  key({ key: 'g', ctrlKey: true, shiftKey: true });
  key({ key: 'g' });
  key({ key: 'm', metaKey: true });
  assert.deepEqual([hud(), ghost(), globe(), legacy], [2, 2, 1, 1]);
  assert.equal(key({ key: 'm', ctrlKey: true }).defaultPrevented, false);
  assert.equal(key({ key: 'm', ctrlKey: true, metaKey: true }).defaultPrevented, false);
  assert.equal(legacy, 1);
});

test('web leaves Cmd+M to the browser and Help describes exactly the installed registry', () => {
  let legacy = 0;
  handles = installShortcuts({ isDesktopApp: false, toggleLegacyGhost: () => legacy++ });
  button();
  assert.equal(key({ key: 'm', metaKey: true }).defaultPrevented, false);
  assert.equal(legacy, 0);
  const help = new HelpOverlay(handles.registry);
  help.mount(document.body); help.show();
  const labels = [...document.querySelectorAll('.help-label')].map((element) => element.textContent).sort();
  assert.deepEqual(labels, handles.registry.list().map((binding) => binding.label).sort());
  assert.ok(labels.includes('Toggle Analyst HUD'));
  assert.ok(labels.includes('Toggle Ghost Mode'));
  assert.ok(labels.includes("Toggle God's Vision"));
  assert.ok(!handles.registry.list().some((binding) => binding.id === 'ghost-mode-legacy'));
  help.destroy();
  assert.equal(document.querySelector('.help-overlay') === null, true);
});

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`Help toggles once per fresh ${modifier}+/ press after shortcut reinstallation`, () => {
    const first = installShortcuts();
    handles = installShortcuts();
    first.destroy();
    const help = new HelpOverlay(handles.registry);
    help.mount(document.body);
    const overlay = document.querySelector<HTMLElement>('.help-overlay')!;
    const toggle = () => help.toggle();
    const toggles = count('cb:toggle-help');
    document.addEventListener('cb:toggle-help', toggle);
    cleanups.push(() => {
      document.removeEventListener('cb:toggle-help', toggle);
      help.destroy();
    });

    const chord = { key: '/', [modifier]: true };
    const target = button();
    assert.equal(key(chord).defaultPrevented, true);
    assert.equal(overlay.hidden, false);
    assert.equal(toggles(), 1);
    assert.equal(key({ ...chord, repeat: true }).defaultPrevented, false);
    assert.equal(key({ ...chord, isComposing: true }).defaultPrevented, false);
    assert.equal(document.activeElement === overlay.querySelector('.help-close'), true);
    document.activeElement!.addEventListener('keydown', event => event.preventDefault(), { once: true });
    assert.equal(key(chord).defaultPrevented, true);
    assert.equal(toggles(), 1);
    assert.equal(overlay.hidden, false);

    assert.equal(key(chord).defaultPrevented, true);
    assert.equal(overlay.hidden, true);
    assert.equal(toggles(), 2);
    assert.equal(key({ ...chord, repeat: true }).defaultPrevented, false);
    const input = document.createElement('input');
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    document.body.append(input, editor);
    input.focus();
    assert.equal(key(chord).defaultPrevented, false);
    assert.equal(key(chord, button(editor)).defaultPrevented, false);
    handles.destroy();
    target.focus();
    assert.equal(key(chord).defaultPrevented, false);
    assert.equal(toggles(), 2);
    assert.equal(overlay.hidden, true);
  });
}

test('feature bindings ignore consumed, repeated, composing and editable key events', () => {
  const hud = count('cb:toggle-analyst-hud');
  const globe = count('cb:toggle-gods-vision');
  handles = installShortcuts();
  const target = button();
  for (const extra of [{ repeat: true }, { isComposing: true }]) {
    assert.equal(key({ key: 'g', ...extra }, target).defaultPrevented, false);
    key({ key: 'a', metaKey: true, shiftKey: true, ...extra }, target);
  }
  target.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
  key({ key: 'g' }, target);
  for (const tag of ['input', 'textarea', 'select']) {
    const input = document.createElement(tag); document.body.append(input); input.focus();
    assert.equal(key({ key: 'g' }, input).defaultPrevented, false);
    key({ key: 'a', metaKey: true, shiftKey: true }, input);
  }
  const editor = document.createElement('div'); editor.setAttribute('contenteditable', 'true');
  document.body.append(editor);
  const nested = button(editor);
  key({ key: 'g' }, nested); key({ key: 'a', metaKey: true, shiftKey: true }, nested);
  assert.deepEqual([hud(), globe()], [0, 0]);
});

test('actual visible foreground roots block background actions; only HUD close toggle is allowed inside HUD', () => {
  const hud = count('cb:toggle-analyst-hud');
  const ghost = count('wm:toggle-ghost-mode');
  const globe = count('cb:toggle-gods-vision');
  handles = installShortcuts();
  for (const markup of [
    '<div id="unifiedSettingsModal" class="active"></div>',
    '<div class="cmdk-v2-overlay"></div>', '<div class="help-overlay"></div>',
    '<div role="dialog" aria-labelledby="cb-welcome-title"></div>',
  ]) {
    const host = document.createElement('div'); host.innerHTML = markup; document.body.append(host);
    button(host.firstElementChild as HTMLElement);
    key({ key: 'g' }); key({ key: 'G', metaKey: true, shiftKey: true }); key({ key: 'A', metaKey: true, shiftKey: true });
    host.remove();
  }
  assert.deepEqual([hud(), ghost(), globe()], [0, 0, 0]);
  const modal = document.createElement('div'); modal.className = 'analyst-hud'; document.body.append(modal);
  button(modal);
  key({ key: 'A', metaKey: true, shiftKey: true });
  key({ key: 'g' }); key({ key: 'G', metaKey: true, shiftKey: true });
  assert.deepEqual([hud(), ghost(), globe()], [1, 0, 0]);
  button(); key({ key: 'A', metaKey: true, shiftKey: true });
  assert.equal(hud(), 1, 'an open HUD does not allow background focus to toggle it');
});

test('inactive, hidden, closing and unrelated dialogs do not claim feature shortcuts', () => {
  const globe = count('cb:toggle-gods-vision');
  handles = installShortcuts();
  document.body.innerHTML = '<div id="unifiedSettingsModal"></div><div class="help-overlay" hidden></div>'
    + '<div class="cmdk-v2-overlay" style="display:none"></div><div class="closing"><div role="dialog" aria-labelledby="cb-welcome-title"></div></div>'
    + '<div role="dialog" aria-modal="true"></div>';
  button(); key({ key: 'g' });
  assert.equal(globe(), 1);
});

test('effective installed chords do not collide and unrelated flight/navigation keys stay unhandled', () => {
  handles = installShortcuts({ isDesktopApp: true, toggleLegacyGhost: () => {} });
  button();
  const featureIds = ['analyst-hud', 'ghost-mode', 'gods-vision', 'ghost-mode-legacy'];
  assert.equal(handles.registry.list().filter((binding) => featureIds.includes(binding.id)).length, 4);
  for (const key of 'abcdefghijklmnopqrstuvwxyz123456789/,\\') {
    for (let flags = 0; flags < 16; flags++) {
      const event = { key, metaKey: Boolean(flags & 1), ctrlKey: Boolean(flags & 2), shiftKey: Boolean(flags & 4), altKey: Boolean(flags & 8) };
      const matches = handles.registry.list().filter((binding) => matchesChord(event, binding.chord) && (!binding.canRun || binding.canRun(event)));
      assert.ok(matches.length <= 1, `${key}/${flags}: ${matches.map((binding) => binding.id)}`);
    }
  }
  for (const keyName of ['Escape', 'f', 'w', 'a', 's', 'd', 'q', 'e', '1']) {
    assert.equal(key({ key: keyName }).defaultPrevented, false, keyName);
  }
});

test('reinstall/destroy remove complete listeners, observers and queued repaint work', () => {
  document.body.innerHTML = '<aside class="mac-sidebar"><button class="mac-sidebar-panel-item" data-panel-key="system-diagnostic"></button></aside>';
  const globe = count('cb:toggle-gods-vision');
  const palette = count('cb:toggle-cmdk');
  const first = installShortcuts();
  const oldObservers = [...observers]; oldObservers[0]!.callback();
  assert.equal(frames.size, 1);
  handles = installShortcuts();
  assert.ok(oldObservers.every((observer) => !observer.connected));
  flushFrames();
  assert.ok(oldObservers.every((observer) => !observer.connected), 'old callbacks never re-observe');
  first.destroy(); button(); key({ key: 'g' }); key({ key: 'k', metaKey: true });
  assert.deepEqual([globe(), palette()], [1, 1]);
  observers.at(-1)!.callback();
  handles.destroy(); flushFrames();
  key({ key: 'g' }); key({ key: 'k', metaKey: true });
  assert.deepEqual([globe(), palette()], [1, 1]);
  assert.ok(observers.every((observer) => !observer.connected));
  assert.equal(getActiveRegistry(), null);
});

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`visible Settings consumes ${modifier}+Shift+O without switching the workspace`, () => {
    const toggles = count('cb:toggle-home-shell');
    handles = installShortcuts({ isDesktopApp: true });
    const press = () => key({ key: 'O', shiftKey: true, [modifier]: true });
    const modal = document.createElement('div');
    modal.id = 'unifiedSettingsModal';
    document.body.append(modal);
    const outside = button();
    assert.equal(press().defaultPrevented, true);
    assert.equal(toggles(), 1);
    modal.classList.add('active');
    const close = button(modal);
    assert.equal(press().defaultPrevented, true);
    assert.equal(toggles(), 1);
    assert.ok(document.activeElement === close);
    const input = document.createElement('input');
    modal.append(input);
    input.focus();
    assert.equal(press().defaultPrevented, false);
    assert.equal(toggles(), 1);
    outside.focus();
    modal.hidden = true;
    press();
    assert.equal(toggles(), 2);
    modal.hidden = false;
    modal.classList.remove('active');
    press();
    assert.equal(toggles(), 3);
  });
}

function libraryFixture() {
  const launcher = button();
  const library = document.createElement('div');
  library.className = 'library-overlay';
  const decoy = library.cloneNode() as HTMLElement;
  decoy.hidden = true;
  document.body.append(decoy, library);
  const close = button(library);
  return { launcher, library, close };
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`visible Library defers globe and ${modifier}+Shift+A until dismissal`, () => {
    const globe = count('cb:toggle-gods-vision');
    const hud = count('cb:toggle-analyst-hud');
    handles = installShortcuts();
    const { launcher, library, close } = libraryFixture();
    const pressHud = () => key({ key: 'A', shiftKey: true, [modifier]: true });
    for (const target of [close, launcher]) {
      target.focus();
      assert.equal(key({ key: 'g' }).defaultPrevented, false);
      assert.equal(pressHud().defaultPrevented, false);
      assert.deepEqual([globe(), hud()], [0, 0]);
      assert.ok(document.activeElement === target);
    }
    library.hidden = true;
    assert.equal(key({ key: 'g' }).defaultPrevented, true);
    assert.equal(pressHud().defaultPrevented, true);
    assert.deepEqual([globe(), hud()], [1, 1]);
  });

  test(`visible Library consumes ${modifier}+Shift+O until dismissal`, () => {
    const home = count('cb:toggle-home-shell');
    handles = installShortcuts({ isDesktopApp: true });
    const { launcher, library, close } = libraryFixture();
    const press = () => key({ key: 'O', shiftKey: true, [modifier]: true });
    for (const target of [close, launcher]) {
      target.focus();
      assert.equal(press().defaultPrevented, true);
      assert.equal(home(), 0);
      assert.ok(document.activeElement === target);
    }
    library.hidden = true;
    assert.equal(press().defaultPrevented, true);
    assert.equal(home(), 1);
  });
}

test('visible Library preserves both Ghost shortcuts and the distinct desktop callback', () => {
  let legacy = 0;
  const ghost = count('wm:toggle-ghost-mode');
  handles = installShortcuts({ isDesktopApp: true, toggleLegacyGhost: () => legacy++ });
  const { close } = libraryFixture();
  assert.equal(key({ key: 'G', metaKey: true, shiftKey: true }).defaultPrevented, true);
  assert.equal(key({ key: 'G', ctrlKey: true, shiftKey: true }).defaultPrevented, true);
  assert.deepEqual([ghost(), legacy], [2, 0]);
  assert.equal(key({ key: 'm', metaKey: true }).defaultPrevented, true);
  assert.equal(key({ key: 'm', ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual([ghost(), legacy], [2, 1]);
  assert.ok(document.activeElement === close);
});

function countryBriefFixture() {
  document.body.innerHTML = `
    <aside class="mac-sidebar">
      <button class="mac-sidebar-panel-item" data-panel-key="weather"></button>
    </aside>
    <div class="country-brief-overlay active" hidden></div>
    <div class="country-brief-overlay active" role="dialog">
      <button class="cb-close">Close</button>
      <input value="Fixture">
    </div>`;
  const close = document.querySelector<HTMLButtonElement>('.cb-close')!;
  const brief = close.parentElement!;
  const input = brief.querySelector('input')!;
  const outside = button();
  close.focus();
  return { brief, input, close, outside };
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`active Country Brief defers globe and ${modifier} HUD and Home actions`, () => {
    const { brief, input, close, outside } = countryBriefFixture();
    const globe = count('cb:toggle-gods-vision');
    const hud = count('cb:toggle-analyst-hud');
    const home = count('cb:toggle-home-shell');
    handles = installShortcuts({ isDesktopApp: true });
    const press = () => [
      key({ key: 'g' }).defaultPrevented,
      key({ key: 'A', shiftKey: true, [modifier]: true }).defaultPrevented,
      key({ key: 'O', shiftKey: true, [modifier]: true }).defaultPrevented,
    ];
    for (const target of [close, outside]) {
      target.focus();
      const consumed = press();
      assert.equal(globe() + hud() + home(), 0, 'no workspace change behind Country Brief');
      assert.deepEqual(consumed, [false, false, true]);
      assert.ok(document.activeElement === target);
    }
    input.focus();
    assert.deepEqual(press(), [false, false, false]);
    assert.deepEqual([globe(), hud(), home()], [0, 0, 0]);
    outside.focus();
    brief.hidden = true;
    assert.deepEqual(press(), [true, true, true]);
    assert.deepEqual([globe(), hud(), home()], [1, 1, 1]);
    brief.hidden = false;
    brief.classList.remove('active');
    assert.deepEqual(press(), [true, true, true]);
    assert.deepEqual([globe(), hud(), home()], [2, 2, 2]);
  });

  test(`active Country Brief consumes ${modifier} panel numbers until dismissal`, () => {
    const { brief, input, close, outside } = countryBriefFixture();
    const navigate = count('cb:navigate-panel');
    handles = installShortcuts({ isDesktopApp: true });
    const press = () => key({ key: '1', [modifier]: true }).defaultPrevented;
    for (const target of [close, outside]) {
      target.focus();
      assert.equal(press(), true);
      assert.equal(navigate(), 0, 'no panel navigation behind Country Brief');
      assert.ok(document.activeElement === target);
    }
    input.focus();
    assert.equal(press(), false);
    assert.equal(navigate(), 0);
    outside.focus();
    brief.hidden = true;
    assert.equal(press(), true);
    assert.equal(navigate(), 1);
    brief.hidden = false;
    brief.classList.remove('active');
    assert.equal(press(), true);
    assert.equal(navigate(), 2);
  });
}

test('active Country Brief preserves Ghost shortcuts and the desktop alias', () => {
  const { close } = countryBriefFixture();
  const ghost = count('wm:toggle-ghost-mode');
  let legacy = 0;
  handles = installShortcuts({ isDesktopApp: true, toggleLegacyGhost: () => legacy++ });
  assert.equal(key({ key: 'G', shiftKey: true, metaKey: true }).defaultPrevented, true);
  assert.equal(key({ key: 'G', shiftKey: true, ctrlKey: true }).defaultPrevented, true);
  assert.deepEqual([ghost(), legacy], [2, 0]);
  assert.equal(key({ key: 'm', metaKey: true }).defaultPrevented, true);
  assert.equal(key({ key: 'm', ctrlKey: true }).defaultPrevented, false);
  assert.deepEqual([ghost(), legacy], [2, 1]);
  assert.ok(document.activeElement === close);
});

function helpFixture() {
  handles = installShortcuts({ isDesktopApp: true });
  const help = new HelpOverlay(handles.registry);
  const launcher = button();
  help.mount(document.body);
  cleanups.push(() => help.destroy());
  const overlay = document.querySelector<HTMLElement>('.help-overlay')!;
  const close = overlay.querySelector<HTMLButtonElement>('.help-close')!;
  const body = overlay.querySelector<HTMLElement>('.help-body')!;
  return { help, launcher, overlay, close, body };
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  const press = () => key({ key: 'O', shiftKey: true, [modifier]: true });

  test(`visible Help consumes ${modifier}+Shift+O until dismissal`, () => {
    const toggles = count('cb:toggle-home-shell');
    const { help, launcher, overlay, close, body } = helpFixture();
    const decoy = document.createElement('div');
    decoy.className = 'help-overlay';
    decoy.hidden = true;
    overlay.before(decoy);
    help.show();
    assert.ok(document.activeElement === close);
    for (const target of [close, body, launcher]) {
      target.focus();
      assert.equal(press().defaultPrevented, true);
      assert.equal(toggles(), 0);
      assert.ok(document.activeElement === target && !overlay.hidden);
    }
    close.focus();
    key({ key: 'Escape' });
    assert.ok(overlay.hidden && document.activeElement === launcher);
    assert.equal(press().defaultPrevented, true);
    assert.equal(toggles(), 1);
  });

  test(`visible Welcome consumes ${modifier}+Shift+O outside editors and releases hidden owners`, () => {
    const toggles = count('cb:toggle-home-shell');
    handles = installShortcuts({ isDesktopApp: true });
    const outside = button();
    const wrapper = document.createElement('div');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-labelledby', 'cb-welcome-title');
    const decoy = dialog.cloneNode() as HTMLElement;
    decoy.hidden = true;
    const unrelated = dialog.cloneNode() as HTMLElement;
    unrelated.setAttribute('aria-labelledby', 'other-title');
    wrapper.append(dialog);
    document.body.append(decoy, unrelated, wrapper);
    const skip = button(dialog);
    for (const target of [skip, outside]) {
      target.focus();
      assert.equal(press().defaultPrevented, true);
      assert.equal(toggles(), 0);
      assert.ok(document.activeElement === target);
    }
    const input = document.createElement('input');
    input.value = 'Fixture';
    dialog.append(input);
    input.focus();
    input.setSelectionRange(1, 4);
    assert.equal(press().defaultPrevented, false);
    assert.ok(document.activeElement === input);
    assert.deepEqual([input.selectionStart, input.selectionEnd, toggles()], [1, 4, 0]);
    outside.focus();
    wrapper.hidden = true;
    assert.equal(press().defaultPrevented, true);
    assert.equal(toggles(), 1);
    wrapper.hidden = false;
    dialog.classList.add('closing');
    assert.equal(press().defaultPrevented, true);
    assert.equal(toggles(), 2);
  });
}

test('Help focuses Close, retains the original opener on repeated show and restores it on Escape', () => {
  const { help, launcher, overlay, close, body } = helpFixture();
  help.show();
  assert.equal(document.activeElement === close, true);
  help.show();
  const bubbled = count('keydown');
  for (const target of [close, body]) {
    assert.equal(key({ key: 'Escape', repeat: true }).defaultPrevented, true);
    assert.equal(overlay.hidden, false);
    assert.ok(document.activeElement === target);
    assert.equal(key({ key: 'Tab', repeat: true }).defaultPrevented, true);
    assert.ok(document.activeElement === (target === close ? body : close));
  }
  assert.equal(bubbled(), 0);
  assert.equal(key({ key: 'Escape' }).defaultPrevented, true);
  assert.equal(overlay.hidden, true);
  assert.equal(document.activeElement === launcher, true);
});

test('Help redirects root focus to Close without intercepting the shortcut list or changing the launcher', t => {
  const { help, launcher, overlay, close, body } = helpFixture();
  help.show();
  assert.equal(overlay.getAttribute('tabindex'), '-1');
  const focus = t.mock.method(close, 'focus');
  body.focus();
  assert.ok(document.activeElement === body);
  overlay.focus();
  assert.ok(document.activeElement === close);
  assert.deepEqual(focus.mock.calls.map(call => call.arguments), [[{ preventScroll: true }]]);
  assert.equal(key({ key: 'Escape' }).defaultPrevented, true);
  assert.equal(overlay.hidden, true);
  assert.ok(document.activeElement === launcher);
  overlay.dispatchEvent(new browser.FocusEvent('focus'));
  assert.equal(focus.mock.callCount(), 1, 'hidden Help ignores delayed root focus');
});

test('Help does not redirect root focus while another dialog owns the keyboard', t => {
  const { help, overlay, close } = helpFixture();
  help.show();
  const palette = document.createElement('div');
  palette.className = 'cmdk-v2-overlay';
  document.body.append(palette);
  button(palette);
  const focus = t.mock.method(close, 'focus');
  overlay.focus();
  assert.equal(focus.mock.callCount(), 0);
  assert.equal(key({ key: 'Escape' }).defaultPrevented, false);
  assert.equal(overlay.hidden, false);
  palette.hidden = true;
  overlay.blur();
  overlay.focus();
  assert.ok(document.activeElement === close);
});

test('Help close button, backdrop and toggle return focus to the current launcher', () => {
  const { help, launcher, overlay, close, body } = helpFixture();
  help.show();
  const bubbled = count('keydown');
  assert.equal(key({ key: 'Enter', repeat: true }).defaultPrevented, true);
  assert.equal(key({ key: 'Enter', repeat: true }).defaultPrevented, true);
  assert.equal(bubbled(), 2);
  assert.equal(overlay.hidden, false);
  assert.ok(document.activeElement === close);
  assert.equal(key({ key: 'Enter', repeat: true, isComposing: true }).defaultPrevented, false);
  assert.equal(key({ key: ' ', repeat: true }).defaultPrevented, false);
  body.focus();
  assert.equal(key({ key: 'Enter', repeat: true }).defaultPrevented, false);
  close.focus();
  assert.equal(key({ key: 'Enter' }).defaultPrevented, false);
  close.click();
  assert.ok(document.activeElement === launcher);
  for (const dismiss of [() => close.click(), () => overlay.click(), () => help.toggle()]) {
    const opener = button();
    help.show();
    dismiss();
    assert.equal(overlay.hidden, true);
    assert.equal(document.activeElement === opener, true);
  }
});

test('Help never tries to restore a removed, disabled or inert launcher', t => {
  const { help, launcher, close } = helpFixture();
  for (const state of ['disabled', 'inert', 'removed']) {
    launcher.focus();
    help.show();
    assert.equal(document.activeElement === close, true);
    const focus = t.mock.method(launcher, 'focus');
    if (state === 'removed') launcher.remove();
    else launcher.setAttribute(state, '');
    help.hide();
    assert.equal(focus.mock.callCount(), 0, state);
    focus.mock.restore();
    launcher.removeAttribute(state);
  }
});

test('Help teardown does not steal newer focus or handle keys after removal', () => {
  const { help, overlay } = helpFixture();
  help.show();
  const other = button();
  help.destroy();
  assert.equal(overlay.isConnected, false);
  assert.equal(document.activeElement === other, true);
  assert.equal(key({ key: 'Tab' }).defaultPrevented, false);
  assert.equal(key({ key: 'Escape' }).defaultPrevented, false);
});

test('Help releases its root focus and keyboard handlers on every teardown and supports remount', t => {
  const added = t.mock.method(browser.HTMLElement.prototype, 'addEventListener').mock;
  const removed = t.mock.method(browser.HTMLElement.prototype, 'removeEventListener').mock;
  const { help, launcher, overlay, close, body } = helpFixture();
  const capture = (options?: boolean | EventListenerOptions) =>
    typeof options === 'boolean' ? options : Boolean(options?.capture);
  for (const remount of [false, true]) {
    if (remount) help.mount(document.body);
    help.show();
    overlay.focus();
    assert.ok(document.activeElement === close);
    assert.equal(key({ key: 'Tab' }).defaultPrevented, true);
    assert.ok(document.activeElement === body);
    removed.resetCalls();
    help.destroy();
    assert.ok(document.activeElement === launcher);
    for (const type of ['focus', 'keydown']) {
      const listeners = added.calls.filter(call => call.this === overlay && call.arguments[0] === type);
      assert.ok(listeners.length > 0, type);
      for (const { arguments: [, callback, options] } of listeners) {
        assert.ok(removed.calls.some(call => call.this === overlay && call.arguments[0] === type
          && call.arguments[1] === callback && capture(call.arguments[2]) === capture(options)), type);
      }
    }
    help.destroy();
    overlay.dispatchEvent(new browser.FocusEvent('focus'));
    assert.equal(key({ key: 'Tab' }, overlay).defaultPrevented, false);
    assert.ok(document.activeElement === launcher);
    added.resetCalls();
  }
});

test('both Tab directions cycle through the scrollable shortcut list and Escape closes from it', () => {
  const { help, launcher, overlay, close, body } = helpFixture();
  help.show();
  assert.equal(overlay.getAttribute('role'), 'dialog');
  assert.equal(overlay.getAttribute('aria-label'), 'Keyboard shortcuts');
  assert.equal(overlay.hasAttribute('aria-modal'), false);
  assert.equal(body.tabIndex, 0);
  assert.equal(body.getAttribute('role'), 'region');
  assert.equal(body.getAttribute('aria-label'), 'Shortcut list');
  for (const shiftKey of [false, true]) {
    assert.equal(key({ key: 'Tab', shiftKey }).defaultPrevented, true);
    assert.equal(document.activeElement === body, true);
    for (const name of ['ArrowDown', 'PageDown', 'End']) {
      assert.equal(key({ key: name }).defaultPrevented, false, name);
    }
    assert.equal(key({ key: 'Tab', shiftKey }).defaultPrevented, true);
    assert.equal(document.activeElement === close, true);
  }
  key({ key: 'Tab' });
  assert.equal(key({ key: 'Escape' }).defaultPrevented, true);
  assert.equal(overlay.hidden, true);
  assert.equal(document.activeElement === launcher, true);
});

test('composing and canceled keys leave Help open and focused until teardown', () => {
  const { help, launcher, overlay, close } = helpFixture();
  help.show();
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    for (const shiftKey of [false, true]) {
      assert.equal(key({ key: 'Tab', [modifier]: true, shiftKey }).defaultPrevented, false, modifier);
      assert.equal(overlay.hidden, false);
      assert.equal(document.activeElement === close, true);
    }
  }
  for (const name of ['Tab', 'Escape']) {
    assert.equal(key({ key: name, isComposing: true }).defaultPrevented, false);
    close.addEventListener('keydown', event => event.preventDefault(), { once: true });
    key({ key: name });
    assert.equal(overlay.hidden, false);
    assert.equal(document.activeElement === close, true);
  }
  help.destroy();
  assert.equal(document.activeElement === launcher, true);
});

test('Help defers to visible foreground dialogs and ignores their hidden ancestors', () => {
  const { help, overlay, close } = helpFixture();
  for (const markup of [
    '<div id="unifiedSettingsModal" class="active"></div>',
    '<div role="dialog" aria-labelledby="cb-welcome-title"></div>',
    '<div class="cmdk-v2-overlay"></div>',
    '<div class="analyst-hud"></div>',
    '<div class="setup-wizard-overlay"></div>',
    '<div class="library-overlay"></div>',
    '<div id="savedPlaceModal" class="active"></div>',
    '<div class="hs-focus--open"></div>',
    '<div class="hs-dossier--open"></div>',
  ]) {
    const host = document.createElement('div');
    host.innerHTML = markup;
    document.body.append(host);
    const active = button(host.firstElementChild as HTMLElement);
    help.show();
    assert.equal(overlay.hidden, true, markup);
    assert.equal(document.activeElement === active, true, markup);
    host.hidden = true;
    button();
    help.show();
    assert.equal(document.activeElement === close, true, markup);
    host.hidden = false;
    assert.equal(key({ key: 'Escape' }).defaultPrevented, false, markup);
    assert.equal(overlay.hidden, false, markup);
    help.hide();
    host.remove();
  }
});

test('inactive, closing, inert or visually hidden owners allow Help to open', () => {
  const { help, close } = helpFixture();
  document.body.insertAdjacentHTML('beforeend', `
    <div id="unifiedSettingsModal"></div>
    <div class="closing"><div class="library-overlay"></div></div>
    <div inert><div class="analyst-hud"></div></div>
    <div aria-hidden="true"><div class="cmdk-v2-overlay"></div></div>
    <div style="display:none"><div class="setup-wizard-overlay"></div></div>
    <div style="visibility:hidden"><div role="dialog" aria-labelledby="cb-welcome-title"></div></div>`);
  help.show();
  assert.equal(document.activeElement === close, true);
});

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`Help consumes registered ${modifier} panel numbers and releases the reordered sidebar on dismissal`, () => {
    const sidebar = document.createElement('aside');
    sidebar.className = 'mac-sidebar';
    for (const panel of ['weather', 'fire']) {
      const row = button(sidebar);
      row.className = 'mac-sidebar-panel-item';
      row.dataset.panelKey = panel;
    }
    document.body.append(sidebar);
    const { help, launcher, overlay, close, body } = helpFixture();
    const decoy = document.createElement('div');
    decoy.className = 'help-overlay';
    decoy.hidden = true;
    overlay.before(decoy);
    const visits: string[] = [];
    const record = (event: Event) => visits.push((event as CustomEvent).detail.panelKey);
    document.addEventListener('cb:navigate-panel', record);
    cleanups.push(() => document.removeEventListener('cb:navigate-panel', record));
    const press = (digit: string, options: KeyboardEventInit = {}) =>
      key({ key: digit, [modifier]: true, ...options }).defaultPrevented;
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather']);
    help.show();
    assert.ok(document.activeElement === close);
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather']);
    sidebar.prepend(sidebar.lastElementChild!);
    observers[0]!.callback();
    flushFrames();
    assert.equal(sidebar.firstElementChild!.textContent, '⌘1');
    key({ key: 'Tab' });
    assert.ok(document.activeElement === body);
    assert.equal(press('2'), true);
    assert.equal(press('1', { repeat: true }), true);
    assert.equal(press('3'), false);
    assert.equal(press('1', { altKey: true }), false);
    assert.equal(press('1', { shiftKey: true }), false);
    assert.ok(document.activeElement === body && !overlay.hidden);
    launcher.focus();
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather']);
    close.focus();
    key({ key: 'Escape' });
    assert.ok(overlay.hidden && document.activeElement === launcher);
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    assert.equal(press('1'), false);
    launcher.focus();
    assert.equal(press('1'), true);
    assert.equal(press('2'), true);
    assert.deepEqual(visits, ['weather', 'fire', 'weather']);
  });
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  for (const owner of ['Settings', 'Welcome']) {
    test(`${owner} consumes registered ${modifier} panel numbers through sidebar reorder until dismissal`, () => {
      const sidebar = document.createElement('aside');
      sidebar.className = 'mac-sidebar';
      for (const panel of ['weather', 'fire']) {
        const row = button(sidebar);
        row.className = 'mac-sidebar-panel-item';
        row.dataset.panelKey = panel;
      }
      document.body.append(sidebar);
      handles = installShortcuts({ isDesktopApp: true });
      const visits: string[] = [];
      const record = (event: Event) => visits.push((event as CustomEvent).detail.panelKey);
      document.addEventListener('cb:navigate-panel', record);
      cleanups.push(() => document.removeEventListener('cb:navigate-panel', record));
      const press = (digit: string, options: KeyboardEventInit = {}) =>
        key({ key: digit, [modifier]: true, ...options }).defaultPrevented;
      const launcher = button();
      assert.equal(press('1'), true);
      assert.deepEqual(visits, ['weather']);

      const settings = '<div id="unifiedSettingsModal" class="active"></div>';
      const welcome = '<div role="dialog" aria-labelledby="cb-welcome-title"></div>';
      const wrapper = document.createElement('div');
      wrapper.innerHTML = owner === 'Settings' ? settings : welcome;
      const decoy = document.createElement('div');
      decoy.innerHTML = owner === 'Settings' ? welcome : settings;
      decoy.hidden = true;
      document.body.append(decoy, wrapper);
      const dialog = wrapper.firstElementChild as HTMLElement;
      const control = button(dialog);
      assert.equal(press('1'), true);
      assert.deepEqual(visits, ['weather']);
      assert.ok(document.activeElement === control);
      assert.equal(press('3'), false);
      assert.equal(press('1', { altKey: true }), false);
      assert.equal(press('1', { shiftKey: true }), false);

      sidebar.prepend(sidebar.lastElementChild!);
      observers[0]!.callback();
      flushFrames();
      decoy.hidden = false;
      decoy.classList.add('closing');
      control.blur();
      assert.ok(document.activeElement === document.body);
      assert.equal(press('2'), true);
      assert.equal(press('1', { repeat: true }), true);
      assert.deepEqual(visits, ['weather']);
      assert.ok(document.activeElement === document.body);

      const input = document.createElement('input');
      dialog.append(input);
      input.value = 'Fixture';
      input.focus();
      input.setSelectionRange(1, 4);
      assert.equal(press('1'), false);
      assert.ok(document.activeElement === input);
      assert.deepEqual([input.selectionStart, input.selectionEnd], [1, 4]);
      assert.deepEqual(visits, ['weather']);

      launcher.focus();
      wrapper.hidden = true;
      assert.equal(press('1'), true);
      assert.deepEqual(visits, ['weather', 'fire']);
      wrapper.hidden = false;
      if (owner === 'Settings') dialog.classList.remove('active');
      else dialog.classList.add('closing');
      assert.equal(press('2'), true);
      assert.deepEqual(visits, ['weather', 'fire', 'weather']);
    });
  }
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`visible Analyst HUD consumes ${modifier} panel numbers through reorder until dismissal`, () => {
    document.body.innerHTML = `
      <aside class="mac-sidebar">
        <button class="mac-sidebar-panel-item" data-panel-key="weather"></button>
        <button class="mac-sidebar-panel-item" data-panel-key="fire"></button>
      </aside>
      <div class="analyst-hud" hidden></div>
      <section>
        <div class="analyst-hud" tabindex="-1" hidden>
          <button class="analyst-hud-settings-btn-inline"></button>
          <button class="analyst-hud-close"></button>
        </div>
      </section>`;
    const sidebar = document.querySelector('aside')!;
    const wrapper = document.querySelector('section')!;
    const hud = wrapper.querySelector<HTMLElement>('.analyst-hud')!;
    const launcher = button();
    handles = installShortcuts({ isDesktopApp: true });
    const visits: string[] = [];
    const record = (event: Event) => visits.push((event as CustomEvent).detail.panelKey);
    document.addEventListener('cb:navigate-panel', record);
    cleanups.push(() => document.removeEventListener('cb:navigate-panel', record));
    const press = (digit: string, options: KeyboardEventInit = {}) =>
      key({ key: digit, [modifier]: true, ...options }).defaultPrevented;
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather']);

    hud.hidden = false;
    for (const target of [hud, ...hud.querySelectorAll('button')]) {
      target.focus();
      assert.equal(press('1'), true);
      assert.deepEqual(visits, ['weather']);
      assert.ok(document.activeElement === target);
    }
    sidebar.prepend(sidebar.lastElementChild!);
    observers[0]!.callback();
    flushFrames();
    const card = document.createElement('div');
    card.className = 'analyst-hud-settings-card';
    card.tabIndex = -1;
    hud.append(card);
    card.focus();
    assert.equal(press('1'), true);
    assert.equal(press('2'), true);
    assert.equal(press('1', { repeat: true }), true);
    assert.equal(press('3'), false);
    assert.ok(document.activeElement === card);
    assert.deepEqual(visits, ['weather']);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    card.append(checkbox);
    checkbox.focus();
    assert.equal(press('1'), false);
    assert.ok(document.activeElement === checkbox);
    launcher.focus();
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather']);
    wrapper.style.visibility = 'hidden';
    assert.equal(press('1'), true);
    assert.deepEqual(visits, ['weather', 'fire']);
    wrapper.style.visibility = '';
    hud.hidden = true;
    assert.equal(press('2'), true);
    assert.deepEqual(visits, ['weather', 'fire', 'weather']);
  });
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`visible Library consumes ${modifier} panel numbers outside Search until dismissal`, () => {
    document.body.innerHTML = `
      <aside class="mac-sidebar">
        <button class="mac-sidebar-panel-item" data-panel-key="weather"></button>
        <button class="mac-sidebar-panel-item" data-panel-key="fire"></button>
      </aside>
      <div class="library-overlay" hidden></div>
      <div class="library-overlay" hidden>
        <input type="search" class="library-search" value="weather">
        <button class="library-close">Close</button>
      </div>`;
    const sidebar = document.querySelector('aside')!;
    const close = document.querySelector<HTMLButtonElement>('.library-close')!;
    const library = close.parentElement!;
    const search = document.querySelector<HTMLInputElement>('.library-search')!;
    const launcher = button();
    handles = installShortcuts({ isDesktopApp: true });
    const visits: string[] = [];
    const record = (event: Event) => visits.push((event as CustomEvent).detail.panelKey);
    document.addEventListener('cb:navigate-panel', record);
    cleanups.push(() => document.removeEventListener('cb:navigate-panel', record));
    const press = () => key({ key: '1', [modifier]: true }).defaultPrevented;
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather']);

    library.hidden = false;
    search.focus();
    search.setSelectionRange(1, 4);
    assert.equal(press(), false);
    assert.ok(document.activeElement === search);
    assert.deepEqual([search.selectionStart, search.selectionEnd], [1, 4]);
    assert.deepEqual(visits, ['weather']);
    close.focus();
    assert.equal(press(), true);
    assert.ok(document.activeElement === close);
    assert.deepEqual(visits, ['weather']);
    sidebar.prepend(sidebar.lastElementChild!);
    observers[0]!.callback();
    flushFrames();
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather']);

    library.hidden = true;
    launcher.focus();
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather', 'fire']);
  });
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`Saved Place consumes ${modifier} panel numbers only while the ordinary editor is visible`, () => {
    document.body.innerHTML = `
      <aside class="mac-sidebar">
        <button class="mac-sidebar-panel-item" data-panel-key="weather"></button>
        <button class="mac-sidebar-panel-item" data-panel-key="fire"></button>
      </aside>
      <div id="savedPlaceModal" class="modal-overlay" role="dialog">
        <button class="modal-close" data-action="close">Close</button>
        <input id="spm-name" type="text" value="Fixture">
      </div>`;
    const sidebar = document.querySelector('aside')!;
    const editor = document.getElementById('savedPlaceModal')!;
    const close = editor.querySelector('button')!;
    const name = editor.querySelector('input')!;
    const launcher = button();
    handles = installShortcuts({ isDesktopApp: true });
    const visits: string[] = [];
    const record = (event: Event) => visits.push((event as CustomEvent).detail.panelKey);
    document.addEventListener('cb:navigate-panel', record);
    cleanups.push(() => document.removeEventListener('cb:navigate-panel', record));
    const press = () => key({ key: '1', [modifier]: true }).defaultPrevented;
    editor.classList.add('active');
    name.focus();
    name.setSelectionRange(1, 4);
    assert.equal(press(), false);
    assert.ok(document.activeElement === name);
    assert.deepEqual([name.selectionStart, name.selectionEnd], [1, 4]);
    assert.deepEqual(visits, []);
    close.focus();
    assert.equal(press(), true);
    assert.ok(document.activeElement === close);
    assert.deepEqual(visits, []);

    launcher.focus();
    editor.classList.add('spm-pick-mode');
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather']);
    editor.classList.remove('spm-pick-mode');
    editor.hidden = true;
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather', 'weather']);
    editor.hidden = false;
    sidebar.prepend(sidebar.lastElementChild!);
    observers[0]!.callback();
    flushFrames();
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather', 'weather']);
    editor.classList.remove('active');
    assert.equal(press(), true);
    assert.deepEqual(visits, ['weather', 'weather', 'fire']);
  });
}
