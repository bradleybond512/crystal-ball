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
  return { hud, root, owner, container, control, first, last };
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

function homeReturnFixture(t: import('node:test').TestContext, source: 'palette' | 'restore' | 'launcher' | 'classic') {
  const home = document.createElement('main');
  home.className = 'home-shell';
  const command = document.createElement('button');
  command.className = 'home-shell-cmdk';
  const library = document.createElement('button');
  library.className = 'home-shell-library';
  home.append(command, library);
  const palette = document.createElement('div');
  palette.className = 'cmdk-v2-overlay';
  const input = document.createElement('input');
  input.className = 'cmdk-v2-input';
  palette.append(input);
  palette.hidden = true;
  const classic = document.createElement('button');
  document.body.append(classic, palette);
  const events: boolean[] = [];
  const record = (event: Event) => events.push((event as CustomEvent).detail.visible);
  document.addEventListener('cb:analyst-hud-visibility', record);
  const hud = new AnalystHUD();
  const root = rootOf(hud);
  t.after(() => {
    document.removeEventListener('cb:analyst-hud-visibility', record);
    hud.destroy();
    home.remove();
    classic.remove();
    palette.remove();
    document.body.classList.remove('home-shell-active');
    localStorage.removeItem(OPEN_KEY);
  });

  localStorage.setItem(OPEN_KEY, source === 'restore' ? '1' : '0');
  assert.ok(document.activeElement === document.body);
  hud.mount(document.body);
  // Startup restores the HUD before the Home shell is mounted.
  if (source === 'restore') assert.ok(document.activeElement === root);
  document.body.append(home);
  if (source === 'classic') home.hidden = true;
  else document.body.classList.add('home-shell-active');
  if (source === 'palette') {
    palette.hidden = false;
    input.focus();
    palette.hidden = true;
  } else if (source === 'launcher') library.focus();
  else if (source === 'classic') classic.focus();
  if (source !== 'restore') document.dispatchEvent(new CustomEvent('cb:toggle-analyst-hud'));
  assert.ok(document.activeElement === root);
  const dismiss = (via: 'Escape' | 'Close') => {
    if (via === 'Escape') {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      root.dispatchEvent(event);
      assert.ok(event.defaultPrevented);
    } else root.querySelector<HTMLButtonElement>('.analyst-hud-close')!.click();
    assert.equal(root.hidden, true);
    assert.equal(localStorage.getItem(OPEN_KEY), '0');
    assert.deepEqual(events, [true, false]);
  };
  return { home, command, library, classic, root, dismiss };
}

for (const source of ['palette', 'restore'] as const) {
  for (const via of ['Escape', 'Close'] as const) {
    test(`HUD ${via} returns focus to the Home command button after ${source}`, t => {
      const { command, dismiss } = homeReturnFixture(t, source);
      dismiss(via);
      assert.ok(document.activeElement === command, 'Home command button must receive focus');
    });
  }
}

test('HUD dismissal prefers a usable Home launcher over the command button', t => {
  const { library, dismiss } = homeReturnFixture(t, 'launcher');
  dismiss('Escape');
  assert.ok(document.activeElement === library);
});

test('HUD dismissal preserves a newer destination selected by a visibility listener', t => {
  const { home, dismiss } = homeReturnFixture(t, 'launcher');
  const destination = document.createElement('button');
  home.append(destination);
  document.addEventListener('cb:analyst-hud-visibility', () => destination.focus(), { once: true });
  dismiss('Close');
  assert.ok(document.activeElement === destination, 'newer focus must win over the previous launcher');
});

test('HUD dismissal preserves Classic focus when Home is inactive', t => {
  const { classic, dismiss } = homeReturnFixture(t, 'classic');
  dismiss('Escape');
  assert.ok(document.activeElement === classic);
});

for (const state of ['inactive', 'hidden', 'disabled', 'inert', 'detached']) {
  test(`HUD dismissal skips the Home command button when ${state}`, t => {
    const { home, command, dismiss } = homeReturnFixture(t, 'restore');
    if (state === 'inactive') document.body.classList.remove('home-shell-active');
    if (state === 'hidden') home.hidden = true;
    if (state === 'disabled') command.disabled = true;
    if (state === 'inert') home.setAttribute('inert', '');
    if (state === 'detached') command.remove();
    const focus = t.mock.method(command, 'focus');
    dismiss('Close');
    assert.equal(focus.mock.callCount(), 0);
  });
}

test('HUD dismissal preserves focus already moved outside the HUD', t => {
  const { home, dismiss } = homeReturnFixture(t, 'launcher');
  const destination = document.createElement('button');
  home.append(destination);
  destination.focus();
  dismiss('Close');
  assert.ok(document.activeElement === destination);
});

test('HUD dismissal skips a connected Classic launcher now covered by Home', t => {
  const { home, classic, command, dismiss } = homeReturnFixture(t, 'classic');
  home.hidden = false;
  document.body.classList.add('home-shell-active');
  const focus = t.mock.method(classic, 'focus');
  dismiss('Escape');
  assert.equal(focus.mock.callCount(), 0);
  assert.ok(document.activeElement === command);
});

test('HUD dismissal leaves a now-hidden Home launcher alone after switching to Classic', t => {
  const { home, library, command, dismiss } = homeReturnFixture(t, 'launcher');
  home.hidden = true;
  document.body.classList.remove('home-shell-active');
  const focus = t.mock.method(library, 'focus');
  dismiss('Escape');
  assert.equal(focus.mock.callCount(), 0, 'hidden Home launcher must not receive focus');
  assert.ok(document.activeElement !== command);
});

for (const owner of ['modal-overlay active', 'hs-focus--open', 'hs-dossier--open']) {
  for (const source of ['restore', 'launcher'] as const) {
    test(`HUD dismissal leaves focus recovery to ${owner} after ${source}`, t => {
      const { home, library, command, dismiss } = homeReturnFixture(t, source);
      const layer = document.createElement('div');
      layer.className = owner;
      if (owner === 'modal-overlay active') layer.id = 'unifiedSettingsModal';
      home.append(layer);
      dismiss('Close');
      assert.ok(document.activeElement !== command);
      assert.ok(document.activeElement !== library);
    });
  }
}

for (const attribute of ['data-evoi-panel', 'data-evidence-panel']) {
  test(`HUD navigation through ${attribute} skips Home dismissal fallback`, t => {
    const { root, command } = homeReturnFixture(t, 'restore');
    const link = document.createElement('button');
    link.setAttribute(attribute, 'weather');
    root.append(link);
    const panels: string[] = [];
    document.addEventListener('cb:open-panel', e => panels.push((e as CustomEvent).detail.panelKey), { once: true });
    link.click();
    assert.deepEqual(panels, ['weather']);
    assert.ok(root.hidden);
    assert.ok(document.activeElement !== command);
  });
}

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

function hudPreferences(t: TestContext) {
  const fixture = hudKeyFixture(t, 'library-overlay');
  const { owner, first, root } = fixture;
  owner.hidden = true;
  first.focus();
  const cog = () => root.querySelector<HTMLButtonElement>('.analyst-hud-settings-btn-inline')!;
  const card = () => root.querySelector<HTMLElement>('.analyst-hud-settings-card')!;
  const close = () => card().querySelector<HTMLButtonElement>('.analyst-hud-settings-close')!;
  const redraw = () => document.dispatchEvent(new CustomEvent('cb:hypothesis-feedback'));
  return { ...fixture, card, cog, close, redraw };
}

for (const entry of ['pointer', 'metaKey', 'ctrlKey']) {
  test(`HUD preferences focus a named dialog via ${entry} and return to the rebuilt cog`, t => {
    const { root, first, card, cog, close } = hudPreferences(t);
    if (entry === 'pointer') first.click();
    else {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ',', [entry]: true });
      first.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    }
    assert.ok(document.activeElement === card());
    assert.equal(card().getAttribute('role'), 'dialog');
    assert.equal(card().getAttribute('aria-modal'), 'true');
    assert.equal(cog().getAttribute('aria-haspopup'), 'dialog');
    assert.equal(card().getAttribute('tabindex'), '-1');
    assert.equal(card().getAttribute('aria-label'), 'Analyst HUD settings');
    assert.equal(cog().getAttribute('aria-label'), 'Analyst HUD settings');
    assert.equal(card().querySelector('input[type="range"]')?.getAttribute('aria-label'), 'Daily cloud-LLM cap');
    if (entry === 'pointer') root.querySelector<HTMLElement>('.analyst-hud-settings')!.click();
    else if (entry === 'metaKey') close().click();
    else {
      assert.equal(pressHudKey('Escape', false, true).defaultPrevented, true);
      assert.ok(document.activeElement === card());
      assert.equal(pressHudKey('Escape').defaultPrevented, true);
    }
    assert.ok(!first.isConnected && !card() && !root.hidden);
    assert.ok(document.activeElement === cog());
    assert.equal(pressHudKey('Escape', false, true).defaultPrevented, true);
    assert.ok(document.activeElement === cog());
    assert.equal(pressHudKey('Escape').defaultPrevented, true);
    assert.ok(root.hidden);
  });
}

test('HUD preferences cycle Tab at the card edges without reaching covered controls', t => {
  const { first, root, card, close, cog } = hudPreferences(t);
  first.click();
  // Give all controls layout, including the ones underneath preferences.
  for (const control of root.querySelectorAll('button, input')) {
    Object.defineProperty(control, 'offsetParent', { value: root });
  }
  const checkbox = card().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  for (const [from, reverse, to] of [
    [card(), false, checkbox], [card(), true, close()],
    [checkbox, true, close()], [close(), false, checkbox],
    [cog(), false, checkbox],
  ] as const) {
    from.focus();
    assert.equal(pressHudKey('Tab', reverse).defaultPrevented, true);
    assert.ok(document.activeElement === to);
  }
  checkbox.focus();
  assert.equal(pressHudKey('Tab').defaultPrevented, false);
});

test('HUD preferences keep the same owned control through redraws and defer to newer focus', t => {
  const { first, owner, control, card, redraw } = hudPreferences(t);
  first.click();
  const targets = () => [card(), ...card().querySelectorAll<HTMLElement>('input, button')];
  for (const i of targets().keys()) {
    const old = targets()[i]!;
    old.focus();
    redraw();
    assert.ok(!old.isConnected && document.activeElement === targets()[i]);
  }
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  redraw();
  assert.ok(document.activeElement === outside);
  card().querySelector('input')!.focus();
  owner.hidden = false;
  redraw();
  assert.ok(!card().contains(document.activeElement));
  control.focus();
  redraw();
  assert.ok(document.activeElement === control);
  assert.equal(pressHudKey('Escape').defaultPrevented, false);
  assert.ok(document.activeElement === control && card().isConnected);
});

function populatedHud(t: TestContext) {
  const fixture = hudPreferences(t);
  const { first, hud, redraw, root } = fixture;
  const id = 'fixture';
  const timestamp = 1_700_000_000_000;
  const internals = hud as unknown as {
    snapshot: import('@/services/analyst-loop').AnalystSnapshot;
    analogCache: Map<string, { recalls: never[]; loadedAt: number }>;
    expandedProjection: Set<string>;
    expandedEnsemble: Set<string>;
  };
  internals.analogCache.set(id, { recalls: [], loadedAt: Date.now() });
  internals.snapshot = { timestamp, aiEnriched: false, hypotheses: [
    { id, kind: 'cross-domain-cluster', statement: 'Offline fixture', confidence: 0.8, risk: 'high', evidence: [], timestamp },
  ] };
  redraw();
  assert.ok(!first.isConnected && root.querySelector('.analyst-hud-hyp-selected'));
  return { ...fixture, internals };
}

test('HUD Close keeps native activation without redrawing or expanding a selected hypothesis', t => {
  const { root, internals } = populatedHud(t);
  const close = root.querySelector<HTMLButtonElement>('.analyst-hud-close')!;
  const row = root.querySelector('.analyst-hud-hyp-selected')!;
  close.focus();
  for (const [key, shift] of [['Enter', false], ['Enter', true], [' ', false]] as const) {
    assert.equal(pressHudKey(key, shift).defaultPrevented, false);
    assert.equal(pressHudKey(key, shift, true).defaultPrevented, true);
    assert.ok(document.activeElement === close && close.isConnected && row.isConnected);
    assert.equal(internals.expandedProjection.size, 0);
    assert.equal(internals.expandedEnsemble.size, 0);
    assert.equal(root.hidden, false);
  }
  close.click();
  assert.equal(root.hidden, true);
  assert.equal(localStorage.getItem(OPEN_KEY), '0');
});

test('HUD cog and preferences keep native activation with a selected hypothesis', t => {
  const { cog, card, close } = populatedHud(t);
  for (const target of [cog, close]) {
    const button = target();
    button.focus();
    for (const key of ['Enter', ' ']) {
      assert.equal(pressHudKey(key).defaultPrevented, false);
      assert.equal(pressHudKey(key, false, true).defaultPrevented, true);
    }
    assert.ok(document.activeElement === button && button.isConnected);
    if (card()) {
      assert.equal(pressHudKey('ArrowDown').defaultPrevented, false);
      assert.ok(document.activeElement === button);
    }
    button.click();
  }
  assert.ok(!card() && document.activeElement === cog());
  assert.equal(pressHudKey(' ', false, true).defaultPrevented, true);
  assert.ok(!card() && document.activeElement === cog());
});

test('HUD preferences honor canceled, composing, held and covered shortcuts', t => {
  const { first, owner, control, card, cog, hud, redraw } = hudPreferences(t);
  const press = (init: KeyboardEventInit = {}, cancel = false) => {
    const event = new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true, cancelable: true, ...init });
    if (cancel) event.preventDefault();
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  redraw();
  assert.ok(!first.isConnected && document.activeElement === cog());
  assert.equal(press({}, true), true);
  assert.ok(!card());
  assert.equal(press({ isComposing: true }), false);
  assert.ok(!card());
  assert.equal(press({ repeat: true }), true);
  assert.ok(!card());
  owner.hidden = false;
  control.focus();
  assert.equal(press(), false);
  assert.ok(document.activeElement === control && !card());
  owner.hidden = true;
  cog().focus();
  assert.equal(press(), true);
  assert.ok(document.activeElement === card());
  hud.hide(false);
  hud.show(false);
  assert.ok(document.activeElement === card());
  assert.equal(press(), true);
  assert.ok(!card() && document.activeElement === cog());
});

function navigationFixture(t: TestContext, ownerClass: string) {
  const fixture = hudKeyFixture(t, ownerClass);
  const state = fixture.hud as unknown as {
    snapshot: import('@/services/analyst-loop').AnalystSnapshot;
    analogCache: Map<string, { recalls: never[]; loadedAt: number }>;
    selectedHypothesisIndex: number;
    expandedProjection: Set<string>;
    expandedEnsemble: Set<string>;
  };
  const selected = () => fixture.root.querySelector('.analyst-hud-hyp-selected');
  function populate() {
    const timestamp = 1_700_000_000_000;
    const ids = ['A', 'B'];
    for (const id of ids) state.analogCache.set(id, { recalls: [], loadedAt: Date.now() });
    state.snapshot = { timestamp, aiEnriched: false, hypotheses: ids.map(id => ({
      id, kind: 'cross-domain-cluster', statement: 'Offline ' + id,
      confidence: 0.8, risk: 'high', evidence: [], timestamp,
    })) };
    document.dispatchEvent(new CustomEvent('cb:hypothesis-feedback'));
    assert.ok(selected()?.textContent?.includes('Offline A'));
  }
  function unchanged(row: Element | null, index = 0) {
    assert.ok(row?.isConnected && selected() === row, 'no HUD redraw');
    assert.equal(state.selectedHypothesisIndex, index);
    assert.equal(state.expandedProjection.size, 0);
    assert.equal(state.expandedEnsemble.size, 0);
  }
  return { ...fixture, state, populate, selected, unchanged };
}

for (const layer of ['library-overlay', 'cmdk-v2-overlay']) {
  test(`populated HUD leaves Enter and arrows to ${layer} including body focus`, t => {
    const { owner, control, selected, populate, unchanged } = navigationFixture(t, layer);
    populate();
    for (const [index, key] of ['ArrowDown', 'ArrowUp'].entries()) {
      const row = selected();
      control.focus();
      for (const target of [control, document.body]) {
        if (target === document.body) control.blur();
        for (const repeat of [false, true]) {
          assert.equal(pressHudKey(key, false, repeat).defaultPrevented, false, key);
          for (const shift of [false, true]) {
            assert.equal(pressHudKey('Enter', shift, repeat).defaultPrevented, false, 'foreground Enter');
          }
          assert.ok(document.activeElement === target);
          unchanged(row, index);
        }
      }
      owner.hidden = true;
      assert.equal(pressHudKey(key, false, true).defaultPrevented, true, 'held arrows still navigate');
      assert.ok(selected()?.textContent?.includes(index === 0 ? 'Offline B' : 'Offline A'));
      owner.hidden = false;
    }
  });
}

test('populated HUD ignores navigation canceled while the foreground owner closes', t => {
  const { owner, control, populate, selected, unchanged } = navigationFixture(t, 'cmdk-v2-overlay');
  populate();
  const row = selected();
  control.addEventListener('keydown', event => {
    event.preventDefault();
    owner.hidden = true;
    control.blur();
  });
  for (const key of ['Enter', 'ArrowDown']) {
    owner.hidden = false;
    control.focus();
    assert.equal(pressHudKey(key).defaultPrevented, true);
    assert.ok(owner.hidden && document.activeElement === document.body);
    unchanged(row);
  }
});

test('uncovered HUD leaves composition keys alone', t => {
  const { owner, populate, selected, unchanged } = navigationFixture(t, 'library-overlay');
  owner.remove();
  populate();
  const row = selected();
  for (const key of ['Enter', 'ArrowDown', 'ArrowUp']) {
    const event = new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, key);
    unchanged(row);
  }
});

for (const shift of [false, true]) {
  test(`HUD waits for fresh ${shift ? 'Shift+' : ''}Enter after Library closes and results arrive`, t => {
    const { owner, control, populate, selected, unchanged, state } = navigationFixture(t, 'library-overlay');
    control.addEventListener('keydown', () => owner.remove(), { once: true });
    assert.equal(pressHudKey('Enter', shift).defaultPrevented, false);
    assert.ok(document.activeElement === document.body);
    assert.equal(pressHudKey('Enter', shift, true).defaultPrevented, false, 'empty HUD');
    populate();
    const row = selected();
    assert.equal(pressHudKey('Enter', shift, true).defaultPrevented, true, 'consume repeated Enter');
    unchanged(row);
    assert.equal(pressHudKey('Enter', shift).defaultPrevented, true);
    assert.deepEqual([...state.expandedProjection], shift ? [] : ['A']);
    assert.deepEqual([...state.expandedEnsemble], shift ? ['A'] : []);
  });
}
