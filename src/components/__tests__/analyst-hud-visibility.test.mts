/**
 * AnalystHUD visibility regression tests (happy-dom).
 *
 * Covers the "ghost HUD" bug: the HUD auto-opened and Esc/X appeared dead
 * because a blocked cloud-LLM call kept re-dispatching the egress-disclosure
 * event, which force-opened the HUD right after the user closed it. Fixes:
 *   - onEgressDisclosure never force-opens a closed HUD.
 *   - remember-last-state auto-open goes through show() (Esc/X armed).
 *   - the replay-scrubber "now ago" label bug.
 */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { Window } from 'happy-dom';

const happyWindow = new Window({ url: 'http://127.0.0.1/' });
const G = globalThis as unknown as Record<string, unknown>;
G.window = happyWindow;
G.document = happyWindow.document;
G.HTMLElement = happyWindow.HTMLElement;
G.HTMLInputElement = happyWindow.HTMLInputElement;
G.HTMLButtonElement = happyWindow.HTMLButtonElement;
G.HTMLSpanElement = happyWindow.HTMLSpanElement;
G.Element = happyWindow.Element;
G.Node = happyWindow.Node;
G.Event = happyWindow.Event;
G.CustomEvent = happyWindow.CustomEvent;
G.KeyboardEvent = happyWindow.KeyboardEvent;
G.localStorage = happyWindow.localStorage;
// Synchronous rAF so scheduleRender()/render() runs inline in the test.
G.requestAnimationFrame = (cb: (t: number) => void): number => { cb(0); return 0; };
G.cancelAnimationFrame = (): void => { /* noop */ };

const OPEN_KEY = 'cb:analyst-hud-open';

const { AnalystHUD, formatScrubberLabel } = await import('../AnalystHUD.ts');

function rootOf(hud: unknown): HTMLElement {
  return (hud as { root: HTMLElement }).root;
}

function hudKeyFixture(t: import('node:test').TestContext, ownerClass: string) {
  localStorage.setItem(OPEN_KEY, '1');
  const hud = new AnalystHUD();
  hud.mount(document.body);
  const root = rootOf(hud);
  const container = document.createElement('div');
  const owner = document.createElement('div');
  owner.className = ownerClass;
  if (ownerClass === 'modal-overlay active') owner.id = 'unifiedSettingsModal';
  const control = document.createElement('button');
  owner.append(control);
  container.append(owner);
  document.body.append(container);
  t.after(() => {
    container.remove();
    hud.destroy();
    localStorage.removeItem(OPEN_KEY);
  });

  // happy-dom has no layout. Give the real HUD trap two rendered controls.
  const first = root.querySelector<HTMLButtonElement>('.analyst-hud-settings-btn-inline')!;
  const last = root.querySelector<HTMLButtonElement>('.analyst-hud-close')!;
  for (const control of root.querySelectorAll('button, input, select, textarea, a, [tabindex], summary')) {
    Object.defineProperty(control, 'offsetParent', { value: control === first || control === last ? root : null });
  }
  control.focus();
  return { root, owner, container, control, first, last };
}

function pressHudKey(key: string, shiftKey = false, repeat = false) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, shiftKey, repeat });
  document.activeElement!.dispatchEvent(event);
  return event;
}

test('HUD ignores the Escape that already dismissed the palette and handles the next Escape', t => {
  const { owner, control, root } = hudKeyFixture(t, 'cmdk-v2-overlay');
  control.addEventListener('keydown', event => {
    event.preventDefault();
    owner.hidden = true;
    root.focus();
  }, { once: true });
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.equal(owner.hidden, true);
  assert.equal(root.hidden, false, 'consumed Escape must not also dismiss the HUD');
  assert.equal(localStorage.getItem(OPEN_KEY), '1');
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.equal(root.hidden, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '0');
});

for (const ownerClass of ['modal-overlay active', 'setup-wizard-overlay', 'library-overlay', 'cmdk-v2-overlay', 'search-overlay']) {
  test(`HUD leaves Tab and Shift+Tab to ${ownerClass} even when focus falls to body`, t => {
    const { control, root } = hudKeyFixture(t, ownerClass);
    for (const target of [control, document.body]) {
      if (target === document.body) control.blur();
      assert.equal(document.activeElement === target, true);
      for (const reverse of [false, true]) {
        assert.equal(pressHudKey('Tab', reverse).defaultPrevented, false, 'HUD must not trap foreground Tab');
        assert.equal(document.activeElement === target, true, 'HUD must not steal focus');
      }
    }
    assert.equal(root.hidden, false);
  });

  test(`HUD leaves unconsumed Escape to visible ${ownerClass}`, t => {
    const { root, control } = hudKeyFixture(t, ownerClass);
    assert.equal(pressHudKey('Escape').defaultPrevented, false);
    assert.equal(root.hidden, false);
    assert.equal(document.activeElement === control, true);
    assert.equal(localStorage.getItem(OPEN_KEY), '1');
  });
}

for (const state of ['hidden', 'under a hidden ancestor', 'dismissed', 'behind Home']) {
  test(`HUD keeps Tab and Escape when Classic Search is ${state}`, t => {
    const { root, owner, container, first, last } = hudKeyFixture(t, 'search-overlay');
    if (state === 'hidden') owner.hidden = true;
    if (state === 'under a hidden ancestor') container.style.display = 'none';
    if (state === 'dismissed') owner.remove();
    if (state === 'behind Home') {
      const home = document.createElement('div');
      home.className = 'home-shell';
      document.body.classList.add('home-shell-active');
      document.body.append(home);
      t.after(() => {
        document.body.classList.remove('home-shell-active');
        home.remove();
      });
    }
    root.focus();
    assert.equal(pressHudKey('Tab').defaultPrevented, true);
    assert.ok(document.activeElement === first);
    assert.equal(pressHudKey('Tab', true).defaultPrevented, true);
    assert.ok(document.activeElement === last);
    assert.equal(pressHudKey('Escape').defaultPrevented, true);
    assert.equal(root.hidden, true);
    assert.equal(localStorage.getItem(OPEN_KEY), '0');
  });
}

for (const state of ['hidden', 'inert', 'display:none', 'closing']) {
  test(`HUD regains Tab and Escape when the Library ancestor is ${state}`, t => {
    const { root, container, first, last } = hudKeyFixture(t, 'library-overlay');
    if (state === 'display:none') container.style.display = 'none';
    else if (state === 'closing') container.classList.add('closing');
    else container.setAttribute(state, '');
    root.focus();
    assert.equal(pressHudKey('Tab').defaultPrevented, true);
    assert.equal(document.activeElement === first, true);
    assert.equal(pressHudKey('Tab', true).defaultPrevented, true);
    assert.equal(document.activeElement === last, true);
    assert.equal(pressHudKey('Escape').defaultPrevented, true);
    assert.equal(root.hidden, true);
  });
}

test('formatScrubberLabel: live snapshot shows "now", not "now ago"', () => {
  assert.equal(formatScrubberLabel(0, 120, 120), 'now · 120/120');
  assert.equal(formatScrubberLabel(null, 1, 1), 'now · 1/1');
  assert.equal(formatScrubberLabel(10_000, 120, 120), 'now · 120/120'); // <30s rounds to "now"
  assert.equal(formatScrubberLabel(5 * 60_000, 60, 120).includes(' ago'), true);
});

test('remember-last-state auto-open, then Esc closes it (Esc is armed)', () => {
  localStorage.setItem(OPEN_KEY, '1');
  const hud = new AnalystHUD();
  hud.mount(happyWindow.document.body as unknown as HTMLElement);

  // Restore path opened it via show() → visible + shown.
  assert.equal(rootOf(hud).hidden, false, 'HUD should auto-open when last state was open');

  // Esc must close it — the ghost bug was Esc being dead on auto-open.
  happyWindow.document.dispatchEvent(new happyWindow.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(rootOf(hud).hidden, true, 'Esc should close the auto-opened HUD');

  hud.destroy();
});

test('egress disclosure does NOT re-open a HUD the user closed', () => {
  localStorage.setItem(OPEN_KEY, '0');
  const hud = new AnalystHUD();
  hud.mount(happyWindow.document.body as unknown as HTMLElement);
  assert.equal(rootOf(hud).hidden, true, 'HUD starts closed when last state was closed');

  // The blocked-cloud-call event must not force it open (the dead-Esc root cause).
  happyWindow.document.dispatchEvent(new happyWindow.CustomEvent('cb:llm-egress-disclosure-needed'));
  assert.equal(rootOf(hud).hidden, true, 'egress disclosure must not force-open a closed HUD');

  hud.destroy();
});

test('closed HUD stays closed by default (no surprise auto-open)', () => {
  localStorage.removeItem(OPEN_KEY);
  const hud = new AnalystHUD();
  hud.mount(happyWindow.document.body as unknown as HTMLElement);
  assert.equal(rootOf(hud).hidden, true, 'HUD defaults closed when no remembered state');
  hud.destroy();
});

function helpFixture(t: TestContext) {
  localStorage.removeItem(OPEN_KEY);
  const hud = new AnalystHUD();
  hud.mount(document.body);
  const host = document.createElement('div');
  host.innerHTML = `
    <div class="help-overlay" role="dialog"><button class="help-close">Close</button></div>
    <div class="cmdk-v2-overlay" hidden><input class="cmdk-v2-input"></div>
    <button id="outside">Outside</button>`;
  document.body.append(host);
  const help = host.querySelector<HTMLElement>('.help-overlay')!;
  const close = host.querySelector<HTMLButtonElement>('.help-close')!;
  const palette = host.querySelector<HTMLElement>('.cmdk-v2-overlay')!;
  const events: boolean[] = [];
  const record = (event: Event) => events.push((event as CustomEvent<{ visible: boolean }>).detail.visible);
  document.addEventListener('cb:analyst-hud-visibility', record);
  t.after(() => {
    document.removeEventListener('cb:analyst-hud-visibility', record);
    hud.destroy();
    host.remove();
    localStorage.removeItem(OPEN_KEY);
  });
  const root = rootOf(hud);
  const toggle = () => document.dispatchEvent(new CustomEvent('cb:toggle-analyst-hud'));
  function blocked() {
    toggle();
    assert.equal(root.hidden, true);
    assert.equal(localStorage.getItem(OPEN_KEY), null);
    assert.deepEqual(events, []);
  }
  return { host, help, close, palette, root, toggle, blocked, events };
}

test('Help recovers body focus without opening, saving or announcing a covered HUD', t => {
  const { close, blocked } = helpFixture(t);
  assert.equal(document.activeElement === document.body, true);
  blocked();
  assert.equal(document.activeElement === close, true);
});

test('Help recovers focus stranded in a dismissed command palette', t => {
  const { close, palette, blocked } = helpFixture(t);
  const input = palette.querySelector('input')!;
  palette.hidden = false;
  input.focus();
  palette.hidden = true;
  assert.equal(document.activeElement === input, true);
  blocked();
  assert.equal(document.activeElement === close, true);
});

test('blocked HUD toggles preserve focus outside Help and inside a live palette', t => {
  const { host, palette, blocked } = helpFixture(t);
  palette.hidden = false;
  for (const target of [palette.querySelector('input')!, host.querySelector<HTMLButtonElement>('#outside')!]) {
    palette.hidden = !palette.contains(target);
    target.focus();
    blocked();
    assert.equal(document.activeElement === target, true);
  }
});

test('a newer dialog keeps ownership when its focus is temporarily on the page', t => {
  const { host, palette, blocked } = helpFixture(t);
  const wizard = document.createElement('div');
  wizard.className = 'setup-wizard-overlay';
  host.append(wizard);
  blocked();
  assert.equal(document.activeElement === document.body, true);
  wizard.remove();
  palette.hidden = false;
  blocked();
  assert.equal(document.activeElement === document.body, true);
});

test('a Help overlay hidden by a styled ancestor does not prevent opening the HUD', t => {
  const { host, root, toggle } = helpFixture(t);
  host.style.display = 'none';
  toggle();
  assert.equal(document.activeElement === root, true);
});

test('a blocked HUD toggle never attempts to focus an unusable Help close button', t => {
  const { close, blocked } = helpFixture(t);
  const focus = t.mock.method(close, 'focus');
  for (const attribute of ['disabled', 'inert', 'hidden']) {
    close.setAttribute(attribute, '');
    blocked();
    assert.equal(focus.mock.callCount(), 0, attribute);
    close.removeAttribute(attribute);
  }
});

test('hidden Help allows HUD opening and visible Help still allows closing after the duplicate guard', t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  const { help, root, toggle, events } = helpFixture(t);
  help.hidden = true;
  toggle();
  assert.equal(document.activeElement === root, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '1');
  now += 249;
  toggle();
  assert.equal(root.hidden, false);
  assert.deepEqual(events, [true]);
  help.hidden = false;
  now++;
  toggle();
  assert.equal(root.hidden, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '0');
  help.hidden = true;
  toggle();
  assert.equal(root.hidden, true);
  assert.deepEqual(events, [true, false]);
});

test('HUD ignores held Escape after a foreground dismissal to body, and still cycles repeated Tab', t => {
  const { owner, control, root, first, last } = hudKeyFixture(t, 'cmdk-v2-overlay');
  assert.equal(pressHudKey('Escape', false, true).defaultPrevented, false);
  assert.ok(document.activeElement === control && !root.hidden);
  control.addEventListener('keydown', event => {
    event.preventDefault();
    owner.remove();
  }, { once: true });
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.ok(document.activeElement === document.body && !root.hidden);
  for (const target of [document.body, first]) {
    assert.ok(document.activeElement === target);
    assert.equal(pressHudKey('Escape', false, true).defaultPrevented, true);
    assert.equal(root.hidden, false);
    assert.equal(localStorage.getItem(OPEN_KEY), '1');
    assert.ok(document.activeElement === target);
    assert.equal(pressHudKey('Tab', target === first, true).defaultPrevented, true);
  }
  assert.ok(document.activeElement === last);
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.equal(root.hidden, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '0');
  assert.equal(pressHudKey('Escape', false, true).defaultPrevented, false);
});

test('HUD preferences and the HUD each require a fresh Escape to dismiss', t => {
  const { owner, root, first } = hudKeyFixture(t, 'library-overlay');
  owner.hidden = true;
  first.click();
  const close = root.querySelector<HTMLButtonElement>('.analyst-hud-settings-close')!;
  close.focus();
  assert.equal(pressHudKey('Escape', false, true).defaultPrevented, true);
  assert.ok(close.isConnected && document.activeElement === close);
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.equal(root.querySelector('.analyst-hud-settings'), null);
  assert.equal(root.hidden, false);
  assert.equal(pressHudKey('Escape', false, true).defaultPrevented, true);
  assert.equal(root.hidden, false);
  assert.equal(localStorage.getItem(OPEN_KEY), '1');
  assert.equal(pressHudKey('Escape').defaultPrevented, true);
  assert.equal(root.hidden, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '0');
});
