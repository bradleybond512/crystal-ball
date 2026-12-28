import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Window } from 'happy-dom';

import { createHomeShellStartupReadiness } from '../HomeShellStartupReadiness.ts';
import { buildContextualDeckView } from '../../services/home-shell/contextual-deck-view.ts';
import type { HomeShellReadinessView } from '../../services/home-shell/startup-readiness-view.ts';
import type { WorldSnapshot } from '../../services/survival/survival-types.ts';

const READY_CONTEXTUAL_PROJECTION = {
  kind: 'ready' as const,
  build: buildContextualDeckView,
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function installDom(): Window {
  const happyWindow = new Window({ url: 'https://crystalball.app/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = happyWindow;
  globals.document = happyWindow.document;
  globals.localStorage = happyWindow.localStorage;
  globals.sessionStorage = happyWindow.sessionStorage;
  globals.HTMLElement = happyWindow.HTMLElement;
  globals.HTMLButtonElement = happyWindow.HTMLButtonElement;
  globals.HTMLInputElement = happyWindow.HTMLInputElement;
  globals.Element = happyWindow.Element;
  globals.Node = happyWindow.Node;
  globals.Event = happyWindow.Event;
  globals.CustomEvent = happyWindow.CustomEvent;
  globals.KeyboardEvent = happyWindow.KeyboardEvent;
  globals.FocusEvent = happyWindow.FocusEvent;
  globals.MutationObserver = happyWindow.MutationObserver;
  globals.getComputedStyle = happyWindow.getComputedStyle.bind(happyWindow);
  globals.matchMedia = happyWindow.matchMedia;
  Object.defineProperty(globalThis, 'navigator', { value: happyWindow.navigator, configurable: true });
  Object.defineProperty(globalThis, 'location', { value: happyWindow.location, configurable: true });
  return happyWindow;
}

const CONTEXT_NOW = Date.UTC(2026, 7, 25, 15);

function contextualSnapshot(level = 80): WorldSnapshot {
  const axisNames = [
    'physical_safety', 'supply', 'financial', 'mobility',
    'comms', 'health', 'energy_water', 'security',
  ] as const;
  const axes = axisNames.map((axis) => ({
    axis,
    level: axis === 'physical_safety' ? level : 0,
    band: axis === 'physical_safety' ? (level >= 80 ? 'critical' : 'elevated') : 'secure',
    trend: 'steady',
    threats: axis === 'physical_safety' && level >= 40 ? [{
      sourceEventId: 'test-physical-safety',
      axis,
      severity: level,
      threatLevel: level >= 75 ? 'warning' : 'advisory',
      hazardKind: 'other',
      hazardLabel: 'Test physical safety threat',
      timeToImpactMins: null,
      arrivalLabel: null,
      why: 'Test support',
      confidenceLabel: 'medium',
    }] : [],
    confidence: { score: 1, factors: [] },
    explanation: { summary: '', factors: [], limitations: [] },
    drivers: [],
  }));
  return {
    version: 1,
    capturedAtMs: CONTEXT_NOW,
    freshness: [{ domain: 'weather', fetchedAtMs: CONTEXT_NOW, ageMs: 0, ok: true }],
    weatherAlerts: [],
    savedPlaces: [],
    posture: {
      axes,
      overallLevel: level,
      overallBand: level >= 80 ? 'critical' : 'elevated',
      worstAxis: 'physical_safety',
      headline: '',
      capturedAtMs: CONTEXT_NOW,
      staleInputs: [],
    },
    plan: { committed: [] },
  } as WorldSnapshot;
}

const ATTENTION: HomeShellReadinessView = {
  state: 'attention',
  label: 'First-run data readiness',
  headline: 'Some first-run coverage needs attention',
  summary: '3 useful Deck cards · 0 loading · 2 need attention',
  setupNote: 'Some adapters do not require configured credentials. Network and upstream availability still apply.',
  sources: [{
    id: 'usgs',
    name: 'USGS Earthquakes',
    state: 'working',
    statusLabel: 'working now · 3 items in latest update',
    nextStep: 'Open Earthquakes to inspect the data.',
    canRetryAllData: false,
  }],
  showRetryAll: true,
};

test('startup readiness keeps controls outside an atomic polite live region', () => {
  const happyWindow = installDom();
  let retries = 0;
  let settingsOpens = 0;
  const presenter = createHomeShellStartupReadiness(ATTENTION, {
    onRetryAll: () => { retries += 1; },
    onOpenSettings: () => { settingsOpens += 1; },
  });
  happyWindow.document.body.append(presenter.element);
  const live = presenter.liveRegion;

  assert.equal(presenter.element.getAttribute('role'), null);
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.getAttribute('aria-atomic'), 'true');
  assert.equal(live.getAttribute('aria-label'), 'First-run data readiness');
  assert.match(live.textContent, /first-run coverage needs attention/i);
  assert.equal(live.querySelector('[data-source-id="usgs"]')?.getAttribute('data-source-state'), 'working');
  assert.match(live.querySelector('[data-source-id="usgs"]')?.textContent ?? '', /working now.*3 items/i);

  const retry = presenter.element.querySelector<HTMLButtonElement>('[data-action="readiness-retry-all"]');
  const settings = presenter.element.querySelector<HTMLButtonElement>('[data-action="readiness-settings"]');
  assert.equal(live.contains(retry), false);
  assert.equal(live.contains(settings), false);
  assert.equal(retry?.textContent, 'Retry all data');
  assert.equal(settings?.textContent, 'Optional setup');
  retry?.click();
  settings?.click();
  assert.equal(retries, 1);
  assert.equal(settingsOpens, 1);
});

test('unchanged readiness retains live-node identity and a changed view replaces it exactly once', () => {
  installDom();
  const presenter = createHomeShellStartupReadiness(ATTENTION, {
    onRetryAll() {},
    onOpenSettings() {},
  });
  const first = presenter.liveRegion;
  assert.equal(presenter.update({ ...ATTENTION }), false);
  assert.equal(presenter.liveRegion, first);

  const changed = { ...ATTENTION, state: 'loading' as const, headline: 'Keyless coverage is still loading', showRetryAll: false };
  assert.equal(presenter.update(changed), true);
  const second = presenter.liveRegion;
  assert.notEqual(second, first);
  assert.equal(presenter.element.querySelectorAll('[role="status"]').length, 1);
  assert.equal(presenter.update({ ...changed }), false);
  assert.equal(presenter.liveRegion, second);
  assert.equal(presenter.element.querySelector('[data-action="readiness-retry-all"]'), null);
});

test('readiness keeps focused actions and transfers focus only when focused Retry disappears', () => {
  installDom();
  const actions: string[] = [];
  const presenter = createHomeShellStartupReadiness(ATTENTION, {
    onRetryAll: () => { actions.push('retry'); },
    onOpenSettings: () => { actions.push('setup'); },
  });
  const outside = document.createElement('input');
  document.body.append(presenter.element, outside);
  const retry = presenter.element.querySelector<HTMLButtonElement>('[data-action="readiness-retry-all"]')!;
  const setup = presenter.element.querySelector<HTMLButtonElement>('[data-action="readiness-settings"]')!;
  const loading = { ...ATTENTION, state: 'loading' as const, showRetryAll: false };
  for (const button of [setup, retry]) {
    button.focus();
    presenter.update({ ...ATTENTION, summary: button.textContent });
    assert.ok(button.isConnected && document.activeElement === button);
    presenter.update(loading);
    assert.equal(retry.isConnected, false);
    assert.ok(document.activeElement === setup);
    if (button === retry) {
      for (const key of [' ', 'Enter', 'Tab']) {
        for (const repeat of [true, false]) {
          const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
          setup.dispatchEvent(event);
          assert.equal(event.defaultPrevented, repeat && key !== 'Tab');
        }
      }
    }
    presenter.update(ATTENTION);
    assert.ok(retry.nextElementSibling === setup && document.activeElement === setup);
  }
  outside.focus();
  presenter.update(loading);
  presenter.update(ATTENTION);
  assert.ok(document.activeElement === outside);
  assert.deepEqual(actions, []);
  retry.click();
  setup.click();
  assert.deepEqual(actions, ['retry', 'setup']);
});

async function mountRefreshingDeck() {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const { dataFreshness } = await import('../../services/data-freshness.ts');
  const parent = document.createElement('main');
  document.body.append(parent);
  const opened: string[] = [];
  let now = Date.now();
  let narrative = '';
  dataFreshness.recordUnknown('usgs', 'test setup');
  const shell = new HomeShellOverlay({
    getPanel: id => id === 'earthquakes' ? { getNarrative: () => narrative } : undefined,
    ensurePanel: async id => { opened.push(id); },
    now: () => now,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  shell.mount(parent);
  shell.show();
  return {
    parent, opened,
    refresh(age?: number, text = '') {
      now += 10_000;
      narrative = text;
      if (age !== undefined) dataFreshness.recordUpdate('usgs', 3, now - age);
      (shell as unknown as { refresh(): void }).refresh();
    },
    destroy() {
      shell.destroy();
      dataFreshness.recordUnknown('usgs', 'test cleanup');
    },
  };
}

test('the 30-second readiness deadline updates the Deck without losing the filtered pin picker', async t => {
  const { parent, refresh, destroy } = await mountRefreshingDeck();
  t.after(destroy);
  const input = parent.querySelector<HTMLInputElement>('.hs-pin-input')!;
  input.focus();
  const label = parent.querySelector('.hs-pin-item')!.textContent;
  input.value = label;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const option = parent.querySelector<HTMLElement>('.hs-pin-item')!;
  const loading = () => parent.querySelectorAll('.hs-card-readiness-loading').length;
  refresh();
  refresh();
  assert.ok(loading() > 0);
  refresh();
  assert.equal(loading(), 0);
  assert.match(parent.querySelector('.hs-readiness-summary')!.textContent, /· 0 loading/);
  assert.ok(document.activeElement === input);
  assert.equal(input.value, label);
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.ok(parent.querySelector('.hs-pin-item') === option);
  option.click();
  assert.ok(parent.querySelector(`.hs-card[data-panel-key="${option.dataset.panelKey}"]`));
});

test('focused Deck actions remain usable while status, tone and narrative change', async t => {
  const { parent, opened, refresh, destroy } = await mountRefreshingDeck();
  t.after(destroy);
  const card = parent.querySelector<HTMLElement>('.hs-card[data-panel-key="earthquakes"]')!;
  const open = card.querySelector<HTMLButtonElement>('.hs-card-open')!;
  open.focus();
  refresh(0, 'Three earthquakes');
  assert.ok(card.matches('.hs-card-ok.hs-card-readiness-useful'));
  assert.match(card.querySelector('.hs-card-status')!.textContent, /working now.*3 items/);
  assert.equal(card.querySelector('.hs-card-narrative')?.textContent, 'Three earthquakes');
  refresh(0, 'Updated report');
  assert.equal(card.querySelector('.hs-card-narrative')?.textContent, 'Updated report');
  refresh(1_800_000);
  assert.ok(card.matches('.hs-card-readiness-attention'));
  assert.doesNotMatch(card.querySelector('.hs-card-status')!.textContent, /working now/);
  assert.equal(card.querySelector('.hs-card-narrative'), null);
  assert.ok(document.activeElement === open);
  assert.deepEqual(opened, []);
  open.click();
  await flushAsync();
  assert.deepEqual(opened, ['earthquakes']);
});

test('an over-budget Deck card uses sibling native actions without a nested button role', async () => {
  installDom();
  const { renderDeckCard } = await import('../HomeShellOverlay.ts');
  const card = renderDeckCard({
    panelId: 'live-news',
    title: 'Live News',
    tone: 'unknown',
    readiness: 'attention',
    hasRenderReport: false,
    canRetryAllData: false,
    statusLabel: 'no recent panel render after 30s · open panel',
  });

  assert.equal(card.tagName, 'ARTICLE');
  assert.equal(card.getAttribute('role'), null);
  assert.equal(card.tabIndex, -1);
  assert.equal(card.querySelector('[role="button"]'), null);
  assert.equal(card.querySelector<HTMLButtonElement>('[data-action="open"]')?.textContent, 'Open panel');
  assert.equal(card.querySelector('[data-action="retry"]'), null);
  assert.doesNotMatch(
    card.querySelector('.hs-card-status')?.textContent ?? '',
    /provider|data|offline|failed|unreachable|usable|live/i,
  );
});

test('the explicit Open panel action mounts a no-report panel in the focus host', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  const panelGrid = happyWindow.document.createElement('div');
  panelGrid.id = 'panelsGrid';
  const panelElement = happyWindow.document.createElement('section');
  panelElement.dataset.panel = 'live-news';
  panelGrid.append(panelElement);
  happyWindow.document.body.append(parent, panelGrid);

  const requested: string[] = [];
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async (panelId) => {
      requested.push(panelId);
      return { getElement: () => panelElement };
    },
  });
  shell.mount(parent);
  const testShell = shell as unknown as { renderDeck(cards: unknown[]): void };
  testShell.renderDeck([{
    panelId: 'live-news',
    title: 'Live News',
    tone: 'unknown',
    readiness: 'attention',
    hasRenderReport: false,
    canRetryAllData: false,
    statusLabel: 'no recent panel render after 30s · open panel',
  }]);

  const open = parent.querySelector<HTMLButtonElement>('[data-action="open"]');
  open?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(requested, ['live-news']);
  assert.equal(parent.querySelector('.hs-focus')?.classList.contains('hs-focus--open'), true);
  assert.equal(parent.querySelector('.hs-focus-body')?.contains(panelElement), true);
  shell.destroy();
});

async function focusHost() {
  installDom();
  const { PanelFocusHost } = await import('../PanelFocusHost.ts');
  const home = document.createElement('main');
  const library = document.createElement('button');
  library.className = 'home-shell-library';
  const other = document.createElement('button');
  const grid = document.createElement('div');
  const panel = document.createElement('section');
  panel.className = 'span-2';
  const action = document.createElement('button');
  panel.append(action);
  grid.append(panel);
  home.append(library, other);
  document.body.append(home, grid);
  const classic: string[] = [];
  const wait = deferred<void>();
  const host = new PanelFocusHost({
    ensurePanel: async (id) => {
      if (id === 'pending') await wait.promise;
      return { getElement: () => panel };
    },
    onOpenClassic: (id) => classic.push(id),
  });
  host.mount(home);
  const frame = home.querySelector<HTMLElement>('.hs-focus')!;
  const escape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { host, home, grid, panel, action, library, other, frame, classic, wait, escape };
}

test('Library focuses a named non-action panel frame and dismissal returns to its launcher', async () => {
  const { host, home, grid, panel, action, library, frame, escape } = await focusHost();
  assert.ok(frame.hasAttribute('inert'));
  const search = document.createElement('input');
  const overlay = document.createElement('div');
  overlay.className = 'library-overlay';
  overlay.append(search);
  document.body.append(overlay);
  for (const via of ['Escape', 'Close', 'scrim']) {
    overlay.hidden = false;
    search.focus();
    overlay.hidden = true;
    assert.ok(await host.open('comms-plan', library));
    assert.equal(frame.hasAttribute('inert'), false);
    assert.equal(frame.getAttribute('tabindex'), '-1');
    assert.equal(frame.getAttribute('aria-label'), 'Tactical Comms');
    assert.ok(document.activeElement === frame);
    assert.ok(frame.contains(panel));
    assert.equal(panel.classList.contains('span-2'), false);
    action.focus();
    if (via === 'Escape') assert.ok(escape());
    else if (via === 'Close') frame.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
    else home.querySelector<HTMLElement>('.hs-focus-scrim')!.click();
    assert.ok(document.activeElement === library, via);
    assert.ok(frame.hasAttribute('inert'));
    assert.ok(grid.firstElementChild === panel && panel.classList.contains('span-2'));
  }
  host.destroy();
});

test('a delayed Library panel respects a newer focus owner and yields Escape to higher overlays', async () => {
  const { host, library, other, frame, wait, escape } = await focusHost();
  const opening = host.open('pending', library);
  other.focus();
  wait.resolve();
  await opening;
  assert.ok(document.activeElement === other);
  assert.ok(host.isOpen());
  host.close();
  library.focus();
  await host.open('comms-plan', library);
  assert.ok(document.activeElement === frame);
  const overlay = document.createElement('div');
  document.body.append(overlay);
  for (const owner of ['help-overlay', 'cmdk-v2-overlay', 'library-overlay', 'setup-wizard-overlay', 'analyst-hud']) {
    overlay.className = owner;
    assert.equal(escape(), false, owner);
    assert.equal(pressEscape(true), false, owner);
    assert.ok(host.isOpen());
  }
  overlay.tabIndex = -1;
  overlay.focus();
  assert.ok(document.activeElement === overlay);
  assert.equal(escape(), false, 'the focused HUD owns Escape');
  assert.ok(host.isOpen() && document.activeElement === overlay);
  overlay.hidden = true;
  frame.focus();
  assert.ok(escape());
  assert.equal(host.isOpen(), false);
  assert.ok(document.activeElement === library);
  await host.open('comms-plan', library);
  assert.ok(document.activeElement === frame);
  other.focus();
  frame.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
  assert.ok(document.activeElement === other);
  host.destroy();

  const late = await focusHost();
  document.body.classList.add('home-shell-active');
  late.home.className = 'home-shell';
  const { HelpOverlay } = await import('../HelpOverlay.ts');
  const { createShortcutRegistry } = await import('../../services/keyboard/shortcut-registry.ts');
  const help = new HelpOverlay(createShortcutRegistry());
  help.mount(document.body);
  late.library.focus();
  const pending = late.host.open('pending', late.library);
  help.show();
  const dialog = document.querySelector<HTMLElement>('.help-overlay')!;
  const close = dialog.querySelector<HTMLButtonElement>('.help-close')!;
  assert.ok(document.activeElement === close);
  late.wait.resolve();
  assert.ok(await pending);
  assert.ok(late.host.isOpen() && document.activeElement === close);
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  close.dispatchEvent(tab);
  assert.ok(tab.defaultPrevented);
  assert.ok(document.activeElement === dialog.querySelector('.help-body'));
  dialog.focus();
  assert.ok(document.activeElement === close);
  assert.ok(late.escape());
  assert.ok(dialog.hidden && late.host.isOpen());
  help.show();
  assert.equal(dialog.hidden, true);
  assert.ok(late.escape());
  assert.equal(late.host.isOpen(), false);
  help.destroy();
  late.host.destroy();
  await checkCountryBriefEscape();
});

async function checkCountryBriefEscape() {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = document.createElement('main');
  const panel = document.createElement('section');
  document.body.append(parent, panel);
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => ({ getElement: () => panel }),
  });
  shell.mount(parent);
  const { CountryBriefPage } = await import('../CountryBriefPage.ts');
  const brief = new CountryBriefPage();
  shell.show();
  document.dispatchEvent(new CustomEvent('cb:open-panel', { detail: { panelKey: 'live-news', source: 'library' } }));
  await flushAsync();
  assert.ok(parent.querySelector('.hs-focus--open'));
  brief.showLoading();
  const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
  assert.ok(brief.isVisible());
  escape();
  assert.equal(brief.isVisible(), false);
  assert.equal(parent.querySelector('.hs-focus')?.classList.contains('hs-focus--open'), true);
  assert.ok(shell.isVisible());
  escape();
  assert.equal(parent.querySelector('.hs-focus')?.classList.contains('hs-focus--open'), false);
  assert.ok(shell.isVisible());
  escape();
  assert.equal(shell.isVisible(), false);
  shell.destroy();
}

test('visible Help blocks delayed focus and focus moved by a resize listener survives dismissal', async () => {
  const { host, library, other, wait, escape } = await focusHost();
  const opening = host.open('pending', library);
  const help = document.createElement('div');
  help.className = 'help-overlay';
  document.body.append(help);
  wait.resolve();
  await opening;
  assert.ok(document.activeElement === document.body);
  help.hidden = true;
  assert.ok(escape());
  assert.ok(document.activeElement === document.body);
  await host.open('comms-plan', library);
  window.addEventListener('resize', () => other.focus(), { once: true });
  assert.ok(escape());
  assert.ok(document.activeElement === other);
  host.destroy();
});

test('superseded Library work cannot redirect a later non-Library panel or reopen after teardown', async () => {
  for (const destroy of [false, true]) {
    const { host, library, frame, wait, escape } = await focusHost();
    const opening = host.open('pending', library);
    if (destroy) host.destroy();
    else await host.open('comms-plan');
    wait.resolve();
    await opening;
    assert.ok(document.activeElement === document.body);
    assert.equal(frame.isConnected, !destroy);
    assert.equal(host.isOpen(), !destroy);
    assert.equal(escape(), !destroy);
    assert.ok(document.activeElement === document.body);
    host.destroy();
  }
});

test('classic navigation, programmatic close and destruction never refocus Library', async () => {
  const { host, library, frame, classic } = await focusHost();
  let returns = 0;
  library.addEventListener('focus', () => { returns++; });
  for (const via of ['classic', 'close', 'destroy']) {
    await host.open('comms-plan', library);
    assert.ok(document.activeElement === frame);
    if (via === 'classic') frame.querySelector<HTMLButtonElement>('[data-action="classic"]')!.click();
    else if (via === 'close') host.close();
    else host.destroy();
    assert.equal(returns, 0, via);
    assert.equal(host.isOpen(), false);
    frame.blur();
  }
  assert.deepEqual(classic, ['comms-plan']);
});

test('a hidden, inert, disabled or detached Library launcher cannot receive focus on dismissal', async () => {
  for (const state of ['hidden', 'inert', 'disabled', 'detached']) {
    const { host, library, frame, escape } = await focusHost();
    await host.open('comms-plan', library);
    assert.ok(document.activeElement === frame);
    if (state === 'detached') library.remove();
    else library.setAttribute(state, '');
    assert.ok(escape());
    assert.ok(document.activeElement !== library, state);
    host.destroy();
  }
});

test('contextual projection stays behind a dynamic production boundary', async () => {
  const source = await readFile(new URL('../HomeShellOverlay.ts', import.meta.url), 'utf8');

  assert.doesNotMatch(
    source,
    /import\s+(?!type\b)[^;]+\sfrom\s*['"]@\/services\/home-shell\/contextual-deck-view['"];/,
  );
  assert.match(
    source,
    /import\(\s*['"]@\/services\/home-shell\/contextual-deck-view['"]\s*\)/,
  );
});

test('lazy contextual projection does no constructor or mount work and loads once on show', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const load = deferred<typeof buildContextualDeckView>();
  const hydrate = deferred<void>();
  let loads = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: {
      kind: 'lazy',
      load: () => { loads += 1; return load.promise; },
    },
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => {},
      hydrate: () => hydrate.promise,
    },
  });

  assert.equal(loads, 0);
  shell.mount(parent);
  assert.equal(loads, 0);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  assert.equal(loads, 1);
  assert.equal(section?.dataset.state, 'checking');
  assert.match(section?.textContent ?? '', /loading contextual guidance/i);

  shell.hide();
  shell.show();
  assert.equal(loads, 1);
  shell.destroy();
  load.resolve(buildContextualDeckView);
  hydrate.resolve();
  await flushAsync();
});

test('lazy projection and hydration use the latest snapshot in either completion order', async () => {
  for (const completionOrder of ['projection-first', 'hydration-first'] as const) {
    const happyWindow = installDom();
    const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
    const parent = happyWindow.document.createElement('main');
    happyWindow.document.body.append(parent);
    const load = deferred<typeof buildContextualDeckView>();
    const hydrate = deferred<void>();
    let current: WorldSnapshot | null = null;
    let loads = 0;
    const shell = new HomeShellOverlay({
      getPanel: () => undefined,
      ensurePanel: async () => undefined,
      now: () => CONTEXT_NOW,
      contextualProjection: {
        kind: 'lazy',
        load: () => { loads += 1; return load.promise; },
      },
      contextualSnapshotSource: {
        get: () => current,
        subscribe: () => () => {},
        hydrate: () => hydrate.promise,
      },
    });
    shell.mount(parent);
    shell.show();
    const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
    assert.equal(section?.dataset.state, 'checking', completionOrder);
    current = contextualSnapshot();

    if (completionOrder === 'projection-first') {
      load.resolve(buildContextualDeckView);
      await flushAsync();
      assert.equal(section?.dataset.state, 'active', completionOrder);
      hydrate.resolve();
    } else {
      hydrate.resolve();
      await flushAsync();
      assert.equal(section?.dataset.state, 'checking', completionOrder);
      load.resolve(buildContextualDeckView);
    }
    await flushAsync();

    assert.equal(loads, 1, completionOrder);
    assert.equal(section?.dataset.state, 'active', completionOrder);
    assert.ok(section?.querySelector('[data-panel-key="local-logistics"]'), completionOrder);
    shell.destroy();
  }
});

test('a hidden lazy resolution caches without touching DOM and renders synchronously on reshow', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const load = deferred<typeof buildContextualDeckView>();
  const hydrate = deferred<void>();
  let gets = 0;
  let loads = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: {
      kind: 'lazy',
      load: () => { loads += 1; return load.promise; },
    },
    contextualSnapshotSource: {
      get: () => { gets += 1; return contextualSnapshot(); },
      subscribe: () => () => {},
      hydrate: () => hydrate.promise,
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  assert.equal(section?.dataset.state, 'checking');
  shell.hide();

  load.resolve(buildContextualDeckView);
  await flushAsync();
  assert.equal(section?.dataset.state, 'checking');
  assert.equal(gets, 0);

  shell.show();
  assert.equal(loads, 1);
  assert.equal(gets, 2);
  assert.equal(section?.dataset.state, 'active');
  shell.destroy();
  hydrate.resolve();
  await flushAsync();
});

test('a hidden lazy rejection preserves checking DOM and renders cached failure on reshow', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const load = deferred<typeof buildContextualDeckView>();
  void load.promise.catch(() => {});
  let gets = 0;
  let loads = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: {
      kind: 'lazy',
      load: () => { loads += 1; return load.promise; },
    },
    contextualSnapshotSource: {
      get: () => { gets += 1; return contextualSnapshot(); },
      subscribe: () => () => {},
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  const checkingNode = section?.firstElementChild;
  const checkingText = section?.textContent;
  assert.equal(section?.dataset.state, 'checking');
  shell.hide();

  load.reject(new Error('contextual chunk unavailable'));
  await flushAsync();
  assert.equal(section?.dataset.state, 'checking');
  assert.equal(section?.firstElementChild, checkingNode);
  assert.equal(section?.textContent, checkingText);
  assert.equal(gets, 0);

  shell.show();
  assert.equal(section?.dataset.state, 'unavailable');
  assert.match(section?.textContent ?? '', /use your deck or library to open panels/i);
  assert.equal(loads, 1);
  shell.hide();
  shell.show();
  assert.equal(loads, 1);
  shell.destroy();
});

test('destroyed lazy projection completions never render or access the detached section', async () => {
  for (const outcome of ['resolve', 'reject'] as const) {
    const happyWindow = installDom();
    const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
    const parent = happyWindow.document.createElement('main');
    happyWindow.document.body.append(parent);
    const load = deferred<typeof buildContextualDeckView>();
    void load.promise.catch(() => {});
    let loads = 0;
    let gets = 0;
    let builderCalls = 0;
    let detachedWrites = 0;
    const builder: typeof buildContextualDeckView = (inputs, now) => {
      builderCalls += 1;
      return buildContextualDeckView(inputs, now);
    };
    const shell = new HomeShellOverlay({
      getPanel: () => undefined,
      ensurePanel: async () => undefined,
      now: () => CONTEXT_NOW,
      contextualProjection: {
        kind: 'lazy',
        load: () => { loads += 1; return load.promise; },
      },
      contextualSnapshotSource: {
        get: () => { gets += 1; return contextualSnapshot(); },
        subscribe: () => () => {},
        hydrate: async () => {},
      },
    });
    shell.mount(parent);
    shell.show();
    const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
    shell.destroy();
    if (section) section.replaceChildren = () => { detachedWrites += 1; };

    if (outcome === 'resolve') load.resolve(builder);
    else load.reject(new Error('contextual chunk unavailable'));
    await flushAsync();

    assert.equal(loads, 1, outcome);
    assert.equal(gets, 0, outcome);
    assert.equal(builderCalls, 0, outcome);
    assert.equal(detachedWrites, 0, outcome);
    assert.equal(parent.querySelector('.home-shell-contextual'), null, outcome);
  }
});

test('a visible lazy rejection is stable, fail-closed, and leaves Your Deck usable', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  const panelGrid = happyWindow.document.createElement('div');
  panelGrid.id = 'panelsGrid';
  const panelElement = happyWindow.document.createElement('section');
  panelGrid.append(panelElement);
  happyWindow.document.body.append(parent, panelGrid);
  const load = deferred<typeof buildContextualDeckView>();
  void load.promise.catch(() => {});
  let loads = 0;
  const requested: string[] = [];
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async (panelId) => {
      requested.push(panelId);
      return { getElement: () => panelElement };
    },
    now: () => CONTEXT_NOW,
    contextualProjection: {
      kind: 'lazy',
      load: () => { loads += 1; return load.promise; },
    },
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => {},
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  load.reject(new Error('contextual chunk unavailable'));
  await flushAsync();

  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  assert.equal(section?.dataset.state, 'unavailable');
  assert.match(section?.textContent ?? '', /use your deck or library to open panels/i);
  assert.equal(section?.querySelector('[data-action="context-open"]'), null);
  assert.equal(section?.querySelector('[data-action*="retry"]'), null);
  const deckOpen = parent.querySelector<HTMLButtonElement>('.home-shell-deck [data-action="open"]');
  assert.ok(deckOpen);
  deckOpen?.click();
  await flushAsync();
  assert.equal(requested.length, 1);

  shell.hide();
  shell.show();
  assert.equal(loads, 1);
  assert.equal(section?.dataset.state, 'unavailable');
  assert.match(section?.textContent ?? '', /use your deck or library to open panels/i);
  shell.destroy();
});

test('contextual posture does no hidden work, subscribes before one hydration, and unsubscribes while hidden', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const order: string[] = [];
  let listener: (() => void) | undefined;
  let unsubscribeCount = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => { order.push('get'); return null; },
      subscribe: (callback) => {
        order.push('subscribe');
        listener = callback;
        return () => { unsubscribeCount += 1; listener = undefined; };
      },
      hydrate: async () => { order.push('hydrate'); },
    },
  });

  assert.deepEqual(order, []);
  shell.mount(parent);
  assert.deepEqual(order, []);
  shell.show();
  assert.deepEqual(order.slice(0, 3), ['subscribe', 'get', 'hydrate']);
  assert.ok(listener);
  await new Promise((resolve) => setTimeout(resolve, 0));
  shell.hide();
  assert.equal(unsubscribeCount, 1);
  shell.show();
  assert.equal(order.filter((entry) => entry === 'subscribe').length, 2);
  assert.equal(order.filter((entry) => entry === 'hydrate').length, 1);
  shell.destroy();
  assert.equal(unsubscribeCount, 2);
});

test('the 10-second shell refresh marks a snapshot stale after time crosses the freshness boundary without a posture event', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  let now = CONTEXT_NOW + 15 * 60_000;
  let postureEvents = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => now,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => { postureEvents += 1; },
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  const testShell = shell as unknown as {
    loop: { inspect(): { intervalMs: number } };
    refresh(): void;
  };
  assert.equal(testShell.loop.inspect().intervalMs, 10_000);
  assert.equal(section?.dataset.state, 'active');

  now += 1;
  testShell.refresh();

  assert.equal(postureEvents, 0);
  assert.equal(section?.dataset.state, 'stale');
  assert.match(section?.textContent ?? '', /verify current conditions before acting/i);
  assert.ok(section?.querySelector('[data-panel-key="local-logistics"]'));
  shell.destroy();
});

async function briefingFixture() {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  shell.mount(document.body);
  shell.show();
  type Briefing = import('../../services/home-shell/briefing-view.ts').BriefingView;
  const renderer = shell as unknown as { renderBriefing(view: Briefing): void };
  const render = (ids: string[], revision: number) => {
    renderer.renderBriefing({
      generatedAt: CONTEXT_NOW + 10_000 * revision,
      bands: [
        {
          kind: 'personal', tone: 'info', label: 'Personal', headline: 'Nearby',
          entries: [{ situationId: 'storm', text: 'Local storm' }], evidenceNote: 'Local evidence',
        },
        {
          kind: 'changed', tone: 'info', label: 'What changed', headline: 'Changes',
          entries: [{ text: `Update ${revision}` }], evidenceNote: 'Change log',
        },
        {
          kind: 'critical', tone: revision ? 'critical' : 'info', label: 'Worldwide',
          headline: `Situation report ${revision}`, evidenceNote: `Coverage ${revision}`,
          entries: ids.map(situationId => ({ situationId, text: `${situationId} ${revision}` })),
        },
      ],
    });
  };
  const bands = () => document.querySelectorAll<HTMLElement>('.hs-band');
  const worldwide = () => bands()[2]!;
  render(['storm', 'wind'], 0);
  const row = worldwide().querySelector<HTMLButtonElement>('button')!;
  row.focus();
  return { shell, render, bands, worldwide, row };
}

test('briefing refresh keeps the active button connected while its position, tone and text change', async t => {
  const { shell, render, bands, worldwide, row } = await briefingFixture();
  t.after(() => shell.destroy());
  let blurs = 0;
  row.addEventListener('blur', () => { blurs++; });
  render(['storm', 'wind'], 0);
  assert.ok(document.activeElement === row && row.isConnected);
  render(['wind', 'storm', 'rain'], 1);
  assert.ok(document.activeElement === row && worldwide().querySelectorAll('button')[1] === row);
  assert.deepEqual([...worldwide().querySelectorAll('.hs-band-line')].map(el => el.textContent),
    ['wind 1', 'storm 1', 'rain 1']);
  assert.ok(worldwide().classList.contains('hs-tone-critical'));
  assert.equal(worldwide().querySelector('.hs-band-headline')?.textContent, 'Situation report 1');
  assert.equal(worldwide().querySelector('.hs-band-stale')?.textContent, 'Coverage 1');
  assert.equal(bands()[1]?.querySelector('.hs-band-line')?.textContent, 'Update 1');
  render(['storm'], 2);
  assert.ok(document.activeElement === row && worldwide().querySelector('button') === row);
  assert.equal(row.textContent, 'storm 2');
  assert.equal(blurs, 0);
  const state = await import('../../services/insights/insights-state.ts');
  const previous = state.getRecentEvents();
  t.after(() => state.setRecentEvents(previous));
  state.setRecentEvents([{ eventId: 'storm', description: 'Storm dossier', domain: 'weather', severity: 90, at: CONTEXT_NOW }]);
  row.click();
  assert.ok(document.querySelector('.hs-dossier--open'));
  assert.equal(document.querySelector('.hs-dossier--open .hs-dossier-title')?.textContent, 'Storm dossier');
});

test('a retired briefing row never redirects focus to the same situation in another band or a new occupant', async t => {
  const { shell, render, bands, worldwide, row } = await briefingFixture();
  t.after(() => shell.destroy());
  render(['wind'], 1);
  assert.equal(row.isConnected, false);
  assert.equal(bands()[0]?.querySelector('button')?.dataset.situationId, 'storm');
  assert.equal(worldwide().querySelector('button')?.dataset.situationId, 'wind');
  assert.equal(document.activeElement?.matches('.hs-band-link'), false);
  row.click();
  assert.equal(document.querySelector('.hs-dossier--open'), null);
  const library = document.querySelector<HTMLButtonElement>('.home-shell-library')!;
  library.focus();
  render(['storm', 'wind'], 2);
  assert.ok(document.activeElement === library);
});

test('ambiguous old or new briefing rows lose focus instead of guessing which button to keep', async t => {
  const { shell, render, worldwide, row } = await briefingFixture();
  t.after(() => shell.destroy());
  render(['storm', 'storm'], 1);
  assert.equal(row.isConnected, false);
  const duplicate = worldwide().querySelector<HTMLButtonElement>('button')!;
  duplicate.focus();
  render(['storm'], 2);
  assert.equal(duplicate.isConnected, false);
  assert.equal(document.activeElement?.matches('.hs-band-link'), false);
  assert.equal(worldwide().querySelector('button')?.textContent, 'storm 2');
});

test('hide and destroy invalidate a pending contextual hydration completion', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  let resolveHydrate!: () => void;
  const pending = new Promise<void>((resolve) => { resolveHydrate = resolve; });
  let gets = 0;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => { gets += 1; return null; },
      subscribe: () => () => {},
      hydrate: () => pending,
    },
  });
  shell.mount(parent);
  shell.show();
  assert.equal(gets, 2);
  shell.hide();
  shell.destroy();
  resolveHydrate();
  await pending;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(gets, 2);
  assert.equal(parent.querySelector('.home-shell-contextual'), null);
});

test('a pending first hydration settles into the currently visible reshow generation', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  let resolveHydrate!: () => void;
  const pending = new Promise<void>((resolve) => { resolveHydrate = resolve; });
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => null,
      subscribe: () => () => {},
      hydrate: () => pending,
    },
  });
  shell.mount(parent);
  shell.show();
  shell.hide();
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  assert.equal(section?.dataset.state, 'checking');

  resolveHydrate();
  await pending;
  await new Promise((resolve) => setTimeout(resolve, 0));

  const settledState = section?.dataset.state;
  const settledText = section?.textContent ?? '';
  shell.destroy();
  assert.equal(settledState, 'unavailable');
  assert.match(settledText, /no posture snapshot yet/i);
});

test('an unchanged contextual projection preserves its focused DOM node and defers changed replacement until focus leaves', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  const outside = happyWindow.document.createElement('button');
  happyWindow.document.body.append(parent, outside);
  let current = contextualSnapshot();
  let listener: (() => void) | undefined;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => current,
      subscribe: (callback) => { listener = callback; return () => { listener = undefined; }; },
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  const first = section?.querySelector<HTMLElement>('[data-panel-key="local-logistics"]');

  current = contextualSnapshot(80.1);
  listener?.();
  const sameProjectionPreserved = section?.querySelector('[data-panel-key="local-logistics"]') === first;

  const currentOpen = section?.querySelector<HTMLButtonElement>('[data-action="context-open"]');
  currentOpen?.focus();
  const focusedBeforeUpdate = happyWindow.document.activeElement === currentOpen;

  current = contextualSnapshot(60);
  listener?.();
  const focusedUpdateDeferred = section?.querySelector('[data-panel-key="local-logistics"]') === first;
  outside.focus();
  const changedProjectionReplaced = section?.querySelector('[data-panel-key="local-logistics"]') !== first;
  const outsideFocused = happyWindow.document.activeElement === outside;
  shell.destroy();
  assert.equal(sameProjectionPreserved, true);
  assert.equal(focusedBeforeUpdate, true);
  assert.equal(focusedUpdateDeferred, true);
  assert.equal(changedProjectionReplaced, true);
  assert.equal(outsideFocused, true);
});

test('a focused contextual A to B to A update cancels the obsolete deferred B view', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  let current = contextualSnapshot(80);
  let listener: (() => void) | undefined;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => current,
      subscribe: (callback) => { listener = callback; return () => { listener = undefined; }; },
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector<HTMLElement>('.home-shell-contextual');
  const initialCard = section?.querySelector<HTMLElement>('[data-panel-key="local-logistics"]');
  const open = section?.querySelector<HTMLButtonElement>('[data-action="context-open"]');
  open?.focus();

  current = contextualSnapshot(60);
  listener?.();
  current = contextualSnapshot(80);
  listener?.();
  const testShell = shell as unknown as { pendingContextualView: unknown };

  const finalCard = section?.querySelector('[data-panel-key="local-logistics"]');
  const finalText = section?.textContent ?? '';
  const pendingView = testShell.pendingContextualView;
  shell.destroy();
  assert.equal(finalCard, initialCard);
  assert.match(finalText, /critical \(80\)/i);
  assert.equal(pendingView, null);
});

async function editableDeck(t: import('node:test').TestContext) {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const key = 'crystalball-deck-pins';
  const storage = localStorage;
  storage.setItem(key, '["live-news","markets","earthquakes"]');
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  shell.mount(document.body);
  shell.show();
  const writes = t.mock.fn(storage.setItem.bind(storage));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, writable: true, value: { getItem: storage.getItem.bind(storage), setItem: writes },
  });
  t.after(() => {
    globalThis.localStorage = storage;
    shell.destroy();
  });
  const control = (panel: string, action: string) =>
    document.querySelector<HTMLButtonElement>(`.hs-deck-grid button[data-panel-key="${panel}"][data-action="${action}"]`)!;
  const check = (expected: string[], count: number) => {
    const cards = document.querySelectorAll<HTMLElement>('.hs-deck-grid .hs-card');
    assert.deepEqual([...cards].map(card => card.dataset.panelKey), expected);
    assert.equal(storage.getItem(key), JSON.stringify(expected));
    assert.equal(writes.mock.calls.filter(call => call.arguments[0] === key).length, count);
  };
  return { shell, control, check };
}

test('moving a Deck card keeps focus on the same edit action and persists once per change', async t => {
  const { control, check } = await editableDeck(t);
  const left = control('markets', 'move-left');
  left.focus();
  left.click();
  check(['markets', 'live-news', 'earthquakes'], 1);
  assert.ok(document.activeElement === control('markets', 'move-left'));
  const right = control('markets', 'move-right');
  right.focus();
  right.click();
  check(['live-news', 'markets', 'earthquakes'], 2);
  assert.ok(document.activeElement === control('markets', 'move-right'));
  const external = document.querySelector<HTMLButtonElement>('.home-shell-library')!;
  external.focus();
  control('markets', 'move-right').click();
  check(['live-news', 'earthquakes', 'markets'], 3);
  assert.ok(document.activeElement === external);
  control('markets', 'unpin').click();
  check(['live-news', 'earthquakes'], 4);
  assert.ok(document.activeElement === external);
});

test('unpin focuses the next title, previous title at the end, then the empty Deck heading', async t => {
  const { control, check } = await editableDeck(t);
  const remove = (panel: string) => {
    const unpin = control(panel, 'unpin');
    unpin.focus();
    unpin.click();
    assert.equal(document.activeElement?.getAttribute('tabindex'), '-1');
    assert.equal(document.activeElement?.closest('button'), null);
  };
  remove('markets');
  check(['live-news', 'earthquakes'], 1);
  assert.ok(document.activeElement?.matches('.hs-card[data-panel-key="earthquakes"] .hs-card-title'));
  remove('earthquakes');
  check(['live-news'], 2);
  assert.ok(document.activeElement?.matches('.hs-card[data-panel-key="live-news"] .hs-card-title'));
  remove('live-news');
  check([], 3);
  assert.ok(document.activeElement?.matches('.hs-deck-header > span:first-child'));
  assert.equal(document.activeElement?.textContent, 'Your Deck');
});

test('boundary and stale Deck edits neither replace controls nor write unchanged preferences', async t => {
  const { control, check } = await editableDeck(t);
  const original = ['live-news', 'markets', 'earthquakes'];
  for (const [panel, action] of [['live-news', 'move-left'], ['earthquakes', 'move-right']] as const) {
    const button = control(panel, action);
    button.focus();
    button.click();
    check(original, 0);
    assert.ok(document.activeElement === button && button.isConnected);
  }
  for (const action of ['move-left', 'move-right', 'unpin']) {
    const stale = control('markets', action);
    stale.dataset.panelKey = 'retired';
    stale.click();
    check(original, 0);
    assert.ok(stale.isConnected);
  }
});

test('Home command button consumes held Enter but keeps fresh activation, Space and composition', async t => {
  await editableDeck(t);
  const command = document.querySelector<HTMLButtonElement>('.home-shell-cmdk')!;
  const launchers: HTMLElement[] = [];
  const record = (event: Event) => launchers.push((event as CustomEvent).detail.launcher);
  document.addEventListener('cb:toggle-cmdk', record);
  t.after(() => document.removeEventListener('cb:toggle-cmdk', record));
  command.focus();
  const press = (init: KeyboardEventInit) => command.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
  );
  assert.equal(press({ repeat: true }), false);
  assert.equal(press({ repeat: true, shiftKey: true }), false);
  assert.equal(press({ repeat: true, isComposing: true }), true);
  assert.equal(press({ key: ' ', repeat: true }), true);
  assert.equal(press({}), true);
  assert.ok(document.activeElement === command && command.isConnected);
  assert.equal(launchers.length, 0);
  command.click();
  assert.equal(launchers.length, 1);
  assert.ok(launchers[0] === command);
});

test('holding Enter suppresses repeated Deck edits without canceling fresh activation', async t => {
  const { shell, control, check } = await editableDeck(t);
  for (const action of ['move-left', 'move-right', 'unpin']) {
    const button = control('markets', action);
    button.focus();
    const enter = (repeat: boolean) => button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }),
    );
    assert.equal(enter(true), false, action);
    assert.equal(enter(false), true, action);
  }
  check(['live-news', 'markets', 'earthquakes'], 0);
  const repeated = () => new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat: true });
  assert.ok(control('markets', 'open').dispatchEvent(repeated()));
  const oldButton = control('markets', 'move-left');
  shell.destroy();
  assert.ok(oldButton.dispatchEvent(repeated()));
});

test('the Deck hint reveals actionable contextual suggestions before falling through to saved cards', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  let current = contextualSnapshot(80);
  let listener: (() => void) | undefined;
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => current,
      subscribe: (callback) => { listener = callback; return () => { listener = undefined; }; },
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const hint = parent.querySelector<HTMLButtonElement>('.home-shell-deck-hint');
  const contextual = parent.querySelector<HTMLElement>('.home-shell-contextual');
  const deck = parent.querySelector<HTMLElement>('.home-shell-deck');
  const reached: string[] = [];
  if (contextual) contextual.scrollIntoView = () => { reached.push('contextual'); };
  if (deck) deck.scrollIntoView = () => { reached.push('deck'); };

  hint?.click();
  current = contextualSnapshot(0);
  listener?.();
  hint?.click();

  shell.destroy();
  assert.deepEqual(reached, ['contextual', 'deck']);
});

test('contextual Open leaves persisted pins byte-for-byte unchanged and exposes no pin controls', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  const panelGrid = happyWindow.document.createElement('div');
  panelGrid.id = 'panelsGrid';
  const panelElement = happyWindow.document.createElement('section');
  panelElement.dataset.panel = 'local-logistics';
  panelGrid.append(panelElement);
  happyWindow.document.body.append(parent, panelGrid);
  const rawPins = '["live-news","markets"]';
  happyWindow.localStorage.setItem('crystalball-deck-pins', rawPins);
  const requested: string[] = [];
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async (panelId) => { requested.push(panelId); return { getElement: () => panelElement }; },
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => {},
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  const section = parent.querySelector('.home-shell-contextual');
  assert.equal(section?.querySelector('[data-action="move-left"]'), null);
  assert.equal(section?.querySelector('[data-action="move-right"]'), null);
  assert.equal(section?.querySelector('[data-action="unpin"]'), null);
  const contextualOpen = section?.querySelector<HTMLButtonElement>('[data-action="context-open"]');
  assert.equal(
    contextualOpen?.getAttribute('aria-label'),
    'Open Disaster Lifelines — Physical safety critical (80).',
  );
  contextualOpen?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(requested, ['local-logistics']);
  assert.equal(happyWindow.localStorage.getItem('crystalball-deck-pins'), rawPins);
  shell.destroy();
});

async function pinPicker() {
  const win = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const storageKey = 'crystalball-deck-pins';
  localStorage.setItem(storageKey, '["live-news"]');
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  shell.mount(document.body);
  shell.show();
  const input = () => document.querySelector<HTMLInputElement>('.hs-pin-input')!;
  const list = () => document.querySelector<HTMLElement>('.hs-pin-list')!;
  const options = () => [...list().querySelectorAll<HTMLElement>('[role="option"]')];
  const pins = () => JSON.parse(localStorage.getItem(storageKey)!) as string[];
  const filter = (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (key: string, init: KeyboardEventInit & { canceled?: boolean; keyCode?: number } = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    if (init.keyCode) Object.defineProperty(event, 'keyCode', { value: init.keyCode });
    if (init.isComposing) Object.defineProperty(event, 'isComposing', { value: true });
    if (init.canceled) event.preventDefault();
    input().dispatchEvent(event);
    return event.defaultPrevented;
  };
  input().focus();
  return { win, shell, input, list, options, pins, filter, press };
}

test('pin picker announces arrow selection and only explicit Enter pins once, returning to the closed picker', async t => {
  const { shell, input, list, options, pins, filter, press } = await pinPicker();
  t.after(() => shell.destroy());
  const original = input();
  filter('Weather');
  assert.equal(original.getAttribute('role'), 'combobox');
  assert.equal(original.getAttribute('aria-label'), 'Pin a panel');
  assert.equal(original.getAttribute('aria-autocomplete'), 'list');
  assert.equal(original.getAttribute('aria-expanded'), 'true');
  assert.equal(list().getAttribute('role'), 'listbox');
  assert.ok(list().id && original.getAttribute('aria-controls') === list().id);
  const choices = options();
  assert.ok(choices.length > 2);
  assert.equal(original.hasAttribute('aria-activedescendant'), false);
  press('Enter');
  assert.deepEqual(pins(), ['live-news']);
  for (const [key, index] of [['ArrowUp', -1], ['ArrowDown', 0], ['ArrowDown', 1], ['ArrowUp', 0]] as const) {
    assert.ok(press(key));
    assert.ok(document.activeElement === original);
    const choice = choices[index === -1 ? choices.length - 1 : index]!;
    assert.ok(choice.id && original.getAttribute('aria-activedescendant') === choice.id);
    assert.ok(document.getElementById(choice.id) === choice);
    assert.equal(list().querySelectorAll('[aria-selected="true"]').length, 1);
    assert.equal(choice.getAttribute('aria-selected'), 'true');
  }
  assert.deepEqual(pins(), ['live-news']);
  const storage = localStorage;
  const writes = t.mock.fn(storage.setItem.bind(storage));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, writable: true, value: { getItem: storage.getItem.bind(storage), setItem: writes },
  });
  t.after(() => { globalThis.localStorage = storage; });
  const scroll = t.mock.method(HTMLInputElement.prototype, 'scrollIntoView');
  window.resizeTo(800, 300);
  assert.ok(press('Enter'));
  assert.deepEqual(pins(), ['live-news', choices[0]!.dataset.panelKey]);
  assert.ok(!original.isConnected && document.activeElement === input());
  assert.equal(scroll.mock.callCount(), 1);
  assert.ok(scroll.mock.calls[0]?.this === input());
  assert.deepEqual(scroll.mock.calls[0]?.arguments, [{ block: 'nearest', inline: 'nearest' }]);
  assert.equal(input().value, '');
  assert.equal(input().getAttribute('aria-expanded'), 'false');
  assert.ok(list().hidden);
  assert.equal(input().hasAttribute('aria-activedescendant'), false);
  press('Enter', { repeat: true });
  assert.deepEqual(pins(), ['live-news', choices[0]!.dataset.panelKey]);
  assert.equal(writes.mock.calls.filter(call => call.arguments[0] === 'crystalball-deck-pins').length, 1);
});

test('pin picker guards canceled, modified, composing and held commits even with a single result', async t => {
  const { shell, filter, press, pins, options } = await pinPicker();
  t.after(() => shell.destroy());
  filter('Tactical Comms');
  assert.equal(options().length, 1);
  press('Enter');
  assert.deepEqual(pins(), ['live-news']);
  for (const init of [{ isComposing: true }, { keyCode: 229 }, { canceled: true }, { repeat: true },
    { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }]) {
    filter('Tactical Comms');
    press('ArrowDown');
    assert.equal(options()[0]?.getAttribute('aria-selected'), 'true');
    press('Enter', init);
    assert.deepEqual(pins(), ['live-news'], JSON.stringify(init));
  }
});

test('Escape dismisses the pin list first, and composition or a held Escape cannot dismiss Home', async t => {
  const { shell, input, list, filter, press, pins } = await pinPicker();
  t.after(() => shell.destroy());
  filter('Weather');
  press('ArrowDown');
  for (const init of [{ isComposing: true }, { keyCode: 229 }, { canceled: true }]) {
    press('Escape', init);
    assert.ok(shell.isVisible() && !list().hidden);
  }
  const scroll = t.mock.method(input(), 'scrollIntoView');
  window.resizeTo(800, 300);
  assert.ok(press('Escape'));
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [[{ block: 'nearest', inline: 'nearest' }]]);
  assert.ok(list().hidden && shell.isVisible());
  assert.equal(list().querySelector('[aria-selected="true"]'), null);
  assert.ok(document.activeElement === input());
  assert.equal(input().getAttribute('aria-expanded'), 'false');
  assert.equal(input().hasAttribute('aria-activedescendant'), false);
  press('Escape', { repeat: true });
  assert.ok(shell.isVisible());
  press('Enter');
  assert.deepEqual(pins(), ['live-news']);
  press('Escape');
  assert.equal(shell.isVisible(), false);
});

test('changing the filter or invalidating a selected pin prevents stale keyboard activation', async t => {
  const { shell, input, options, filter, press, pins } = await pinPicker();
  t.after(() => shell.destroy());
  filter('Weather');
  press('ArrowDown');
  filter('Tactical Comms');
  assert.equal(input().hasAttribute('aria-activedescendant'), false);
  press('Enter');
  assert.deepEqual(pins(), ['live-news']);
  for (const change of ['query', 'removed', 'hidden', 'id', 'text', 'key']) {
    filter('Tactical Comms');
    press('ArrowDown');
    const active = options()[0]!;
    if (change === 'query') input().value = 'Tactical';
    else if (change === 'removed') active.remove();
    else if (change === 'hidden') active.hidden = true;
    else if (change === 'id') active.id = 'stale-option';
    else if (change === 'text') active.textContent = 'Stale option';
    else active.dataset.panelKey = 'weather-radar';
    press('Enter');
    assert.deepEqual(pins(), ['live-news'], change);
  }
});

test('leaving the picker clears selection and pointer activation still pins the clicked result', async t => {
  const { win, shell, input, list, options, filter, press, pins } = await pinPicker();
  t.after(() => shell.destroy());
  filter('Weather');
  press('ArrowDown');
  const scroll = t.mock.method(input(), 'scrollIntoView');
  document.querySelector<HTMLButtonElement>('.home-shell-library')!.focus();
  assert.equal(scroll.mock.callCount(), 0);
  assert.ok(list().hidden);
  assert.equal(input().hasAttribute('aria-activedescendant'), false);
  assert.deepEqual(pins(), ['live-news']);
  input().focus();
  press('ArrowDown');
  const second = options()[1]!;
  const down = new win.MouseEvent('mousedown', { bubbles: true, cancelable: true });
  second.dispatchEvent(down as unknown as MouseEvent);
  assert.ok(down.defaultPrevented && document.activeElement === input());
  second.click();
  assert.deepEqual(pins(), ['live-news', second.dataset.panelKey]);
});

test('persisting a pin immediately removes its canonical contextual suggestion', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => {},
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  assert.ok(parent.querySelector('.home-shell-contextual [data-panel-key="local-logistics"]'));
  const testShell = shell as unknown as { setPins(pins: string[]): void };
  testShell.setPins(['local-logistics']);
  const removed = parent.querySelector('.home-shell-contextual [data-panel-key="local-logistics"]') === null;
  shell.destroy();
  assert.equal(removed, true);
});

test('a runtime-disabled contextual panel uses the existing classic fallback', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const parent = happyWindow.document.createElement('main');
  const panelGrid = happyWindow.document.createElement('div');
  panelGrid.id = 'panelsGrid';
  const disabled = happyWindow.document.createElement('section');
  disabled.classList.add('hidden');
  panelGrid.append(disabled);
  happyWindow.document.body.append(parent, panelGrid);
  const navigations: string[] = [];
  happyWindow.document.addEventListener('cb:navigate-panel', (event) => {
    navigations.push((event as CustomEvent<{ panelKey: string }>).detail.panelKey);
  }, { once: true });
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => ({ getElement: () => disabled }),
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: {
      get: () => contextualSnapshot(),
      subscribe: () => () => {},
      hydrate: async () => {},
    },
  });
  shell.mount(parent);
  shell.show();
  parent.querySelector<HTMLButtonElement>('.home-shell-contextual [data-action="context-open"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(navigations, ['local-logistics']);
  assert.equal(shell.isVisible(), false);
  shell.destroy();
});


const DOSSIER_STORM = {
  id: 'storm-1', title: 'Synthetic storm', severityScore: 95, category: 'severe_weather', confidence: 'high',
} as const;

test('Home returns to the matching refreshed briefing row, never another band or situation', async (t) => {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const state = await import('../../services/insights/insights-state.ts');
  const profile = state.getPersonalProfile();
  const events = state.getRecentEvents();
  const location = { latitude: 0, longitude: 12 };
  const storm = {
    eventId: DOSSIER_STORM.id, description: DOSSIER_STORM.title, domain: 'weather',
    at: CONTEXT_NOW, severity: 95, location,
  };
  const second = { ...storm, eventId: 'storm-2', description: 'Second storm' };
  const panels: string[] = [];
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async (key) => { panels.push(key); return undefined; },
    now: () => CONTEXT_NOW,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  t.after(() => {
    shell.destroy();
    state.setPersonalProfile(profile);
    state.setRecentEvents(events);
  });
  state.setPersonalProfile({ ...profile, savedPlaces: [{ placeId: 'fixture', label: 'Fixture', ...location }] });
  state.setRecentEvents([second, storm]);
  shell.mount(document.body);
  shell.show();
  const rows = () => document.querySelectorAll<HTMLButtonElement>('.hs-band-link[data-situation-id="storm-1"]');
  assert.equal(rows().length, 2);
  const original = rows()[1]!;
  const drawer = document.querySelector<HTMLElement>('.hs-dossier')!;
  assert.ok(drawer.hasAttribute('inert'));
  const locations: unknown[] = [];
  document.addEventListener('cb:map-focus', (event) => locations.push((event as CustomEvent).detail));
  original.focus();
  original.click();
  assert.ok(document.activeElement === drawer);
  assert.equal(drawer.getAttribute('tabindex'), '-1');
  assert.equal(drawer.getAttribute('aria-label'), storm.description);
  assert.equal(drawer.hasAttribute('inert'), false);
  assert.deepEqual(locations, [{ lat: 0, lon: 12 }]);
  const help = document.createElement('div');
  help.className = 'help-overlay';
  document.body.append(help);
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  help.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, false);
  assert.ok(shell.isVisible());
  assert.ok(drawer.classList.contains('hs-dossier--open'));
  help.remove();
  const refreshing = shell as unknown as { refresh(): void };
  refreshing.refresh();
  assert.equal(original.isConnected, false);
  const replacement = rows()[1]!;
  const ask = drawer.querySelector<HTMLInputElement>('.hs-dossier-ask input')!;
  ask.focus();
  ask.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(document.activeElement === replacement);
  assert.ok(drawer.hasAttribute('inert'));
  assert.ok(shell.isVisible());

  replacement.click();
  state.setRecentEvents([second]);
  refreshing.refresh();
  assert.equal(rows().length, 0);
  drawer.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
  assert.ok(document.activeElement === document.body);
  const next = document.querySelector<HTMLButtonElement>('.hs-band-link[data-situation-id="storm-2"]')!;
  next.focus();
  next.click();
  assert.equal(drawer.getAttribute('aria-label'), second.description);
  const evidence = drawer.querySelector<HTMLButtonElement>('.hs-card[data-panel-key]')!;
  let returns = 0;
  next.addEventListener('focus', () => { returns++; });
  evidence.focus();
  evidence.click();
  await flushAsync();
  assert.deepEqual(panels, [evidence.dataset.panelKey]);
  assert.equal(returns, 0);
  assert.ok(drawer.hasAttribute('inert'));

  const { HelpOverlay } = await import('../HelpOverlay.ts');
  const { createShortcutRegistry } = await import('../../services/keyboard/shortcut-registry.ts');
  const { getCommandRegistry } = await import('../../services/command-palette/command-registry.ts');
  const shortcuts = new HelpOverlay(createShortcutRegistry());
  shortcuts.mount(document.body);
  t.after(() => shortcuts.destroy());
  shell.show();
  const duplicate = { ...storm, description: 'Duplicate storm' };
  const critical = () => [...rows()].filter(row => row.dataset.bandKind === 'critical');
  for (const [before, after] of [[2, 2], [2, 1], [1, 2]] as const) {
    state.setRecentEvents(before === 2 ? [storm, duplicate] : [storm]);
    refreshing.refresh();
    assert.equal(critical().length, before);
    const opener = critical()[before - 1]!;
    opener.focus();
    opener.click();
    assert.ok(document.activeElement === drawer);
    if (before !== after) {
      state.setRecentEvents(after === 2 ? [storm, duplicate] : [storm]);
      refreshing.refresh();
    }
    assert.equal(critical().length, after);
    assert.equal(opener.isConnected, before === after);
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.ok(drawer.hasAttribute('inert'));
    assert.ok(document.activeElement === (before === after ? opener : document.body),
      `critical row count ${before} to ${after} must not redirect focus`);
  }
  state.setRecentEvents([second]);
  refreshing.refresh();

  const active = { ...DOSSIER_STORM, id: second.eventId, title: second.description };
  (shell as unknown as { syncSituationCommand(value: typeof active): void }).syncSituationCommand(active);
  const command = getCommandRegistry().getAll().find(entry => entry.id === 'situation:active');
  assert.ok(command);
  assert.equal(command.title, 'Dossier: Second storm');
  const requests: string[] = [];
  document.addEventListener('cb:open-dossier', event => requests.push((event as CustomEvent).detail.situationId), true);
  shortcuts.show();
  const close = document.querySelector<HTMLButtonElement>('.help-close')!;
  assert.ok(document.activeElement === close);
  close.blur();
  assert.ok(document.activeElement === document.body);
  command.action();
  assert.equal(requests.length, 0);
  assert.ok(document.activeElement === close);
  assert.ok(drawer.hasAttribute('inert'));
  const newer = document.createElement('button');
  document.body.append(newer);
  newer.focus();
  command.action();
  assert.equal(requests.length, 0);
  assert.ok(document.activeElement === newer);
  shortcuts.hide();
  command.action();
  assert.deepEqual(requests, [second.eventId]);
  assert.ok(drawer.classList.contains('hs-dossier--open'));
  assert.equal(drawer.getAttribute('aria-label'), second.description);
});

async function dossierFixture() {
  installDom();
  const { SituationDossier } = await import('../SituationDossier.ts');
  const dossier = new SituationDossier({ getNarrative: () => undefined, onOpenPanel: () => assert.fail() });
  const launcher = document.createElement('button');
  const other = document.createElement('button');
  document.body.append(launcher, other);
  dossier.mount(document.body);
  const drawer = document.querySelector<HTMLElement>('.hs-dossier')!;
  const open = () => {
    launcher.focus();
    dossier.open(DOSSIER_STORM, () => launcher);
    assert.ok(document.activeElement === drawer);
  };
  const escape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { dossier, drawer, launcher, other, open, escape };
}

function pressEscape(repeat = false) {
  const event = new KeyboardEvent('keydown', { key: 'Escape', repeat, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

test('a held Escape leaves the focused Library panel mounted until a fresh press', async t => {
  const { host, library, panel, frame, action, grid } = await focusHost();
  t.after(() => host.destroy());
  library.focus();
  assert.ok(await host.open('comms-plan', library));
  action.focus();
  for (let i = 0; i < 2; i++) {
    assert.equal(pressEscape(true), true, 'the panel consumes repeated Escape');
    assert.ok(host.isOpen() && frame.contains(panel) && !frame.hasAttribute('inert'));
    assert.ok(document.activeElement === action);
  }
  assert.ok(pressEscape());
  assert.equal(host.isOpen(), false);
  assert.ok(grid.firstElementChild === panel && panel.classList.contains('span-2'));
  assert.ok(document.activeElement === library);
});

test('a held Escape leaves the Dossier and focused question in place until a fresh press', async t => {
  const { dossier, drawer, launcher, open } = await dossierFixture();
  t.after(() => dossier.destroy());
  open();
  const input = drawer.querySelector<HTMLInputElement>('.hs-dossier-ask input')!;
  input.value = 'Fixture question';
  input.focus();
  for (let i = 0; i < 2; i++) {
    assert.equal(pressEscape(true), true, 'the Dossier consumes repeated Escape');
    assert.ok(dossier.isOpen() && drawer.contains(input) && !drawer.hasAttribute('inert'));
    assert.ok(document.activeElement === input);
    assert.equal(input.value, 'Fixture question');
  }
  assert.ok(pressEscape());
  assert.equal(dossier.isOpen(), false);
  assert.ok(document.activeElement === launcher);
});

test('Home ignores held Escape on a briefing row and hides on a fresh press', async t => {
  const { shell, row } = await briefingFixture();
  t.after(() => shell.destroy());
  for (let i = 0; i < 2; i++) {
    assert.equal(pressEscape(true), false);
    assert.ok(shell.isVisible() && document.body.classList.contains('home-shell-active'));
    assert.ok(document.activeElement === row);
  }
  assert.equal(pressEscape(), false);
  assert.equal(shell.isVisible(), false);
  assert.equal(document.body.classList.contains('home-shell-active'), false);
});

test('Dossier restores on Close and scrim but not internal close, command replacement or teardown', async () => {
  const { dossier, drawer, launcher, open, escape } = await dossierFixture();
  for (const selector of ['.hs-dossier-actions [data-action="close"]', '.hs-dossier-scrim']) {
    open();
    document.querySelector<HTMLElement>(selector)!.click();
    assert.ok(document.activeElement === launcher);
    assert.ok(drawer.hasAttribute('inert'));
  }
  for (const via of ['close', 'command', 'destroy']) {
    open();
    let returns = 0;
    launcher.addEventListener('focus', () => { returns++; }, { once: true });
    if (via === 'close') dossier.close();
    else if (via === 'command') {
      dossier.open({ ...DOSSIER_STORM, id: 'another' });
      assert.ok(escape());
    } else dossier.destroy();
    assert.equal(returns, 0, via);
    assert.equal(escape(), false);
  }
  assert.equal(drawer.isConnected, false);
});

test('Dossier yields Escape to higher overlays and preserves newer focus', async () => {
  const { dossier, drawer, other, launcher, open, escape } = await dossierFixture();
  const owner = document.createElement('div');
  owner.className = 'help-overlay';
  document.body.append(owner);
  other.focus();
  dossier.open(DOSSIER_STORM, () => launcher);
  assert.ok(document.activeElement === other);
  dossier.close();
  owner.hidden = true;
  open();
  owner.hidden = false;
  for (const name of ['help-overlay', 'digest-overlay', 'library-overlay', 'cmdk-v2-overlay', 'hs-focus--open', 'analyst-hud']) {
    owner.className = name;
    assert.equal(escape(), false, name);
    assert.equal(pressEscape(true), false, name);
    assert.ok(dossier.isOpen());
  }
  owner.tabIndex = -1;
  owner.focus();
  assert.ok(document.activeElement === owner);
  assert.equal(escape(), false, 'the focused HUD owns Escape');
  assert.ok(dossier.isOpen() && document.activeElement === owner);
  owner.hidden = true;
  drawer.focus();
  assert.ok(escape());
  assert.equal(dossier.isOpen(), false);
  assert.ok(document.activeElement === launcher);
  open();
  owner.remove();
  other.focus();
  drawer.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
  assert.ok(document.activeElement === other);
  dossier.destroy();
});

test('Dossier cannot restore a stale or unavailable briefing row', async () => {
  for (const state of ['hidden', 'disabled', 'inert', 'removed']) {
    const { dossier, launcher, open, escape } = await dossierFixture();
    open();
    if (state === 'removed') launcher.remove();
    else launcher.setAttribute(state, '');
    assert.ok(escape());
    assert.ok(document.activeElement !== launcher, state);
    dossier.destroy();
  }
});

test('Home renders fresh audited contributor evidence without mounting or rendering its hidden panel', async () => {
  const happyWindow = installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const { dataFreshness } = await import('../../services/data-freshness.ts');
  const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
  const registry = getPanelHealthRegistry();
  registry.clear();
  registry.register({ panelId: 'earthquakes' });
  dataFreshness.recordUpdate('usgs', 3);
  dataFreshness.recordUpdate('rss', 3);
  dataFreshness.recordUpdate('weather', 3);
  const parent = happyWindow.document.createElement('main');
  happyWindow.document.body.append(parent);
  const mounted: string[] = [];
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async (id) => { mounted.push(id); return undefined; },
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  try {
    shell.mount(parent);
    shell.show();
    const card = parent.querySelector('[data-panel-key="earthquakes"].hs-card');
    assert.equal(card?.classList.contains('hs-card-readiness-useful'), true);
    assert.match(card?.querySelector('.hs-card-status')?.textContent ?? '', /data contributor working now.*3 items/);
    assert.equal(registry.get('earthquakes')?.lastRenderAt, undefined);
    assert.deepEqual(mounted, []);
    for (const unrelated of ['live-news', 'nws-alerts']) {
      assert.equal(parent.querySelector(`[data-panel-key="${unrelated}"].hs-card`)?.classList.contains('hs-card-readiness-useful'), false);
    }
    const open = card?.querySelector<HTMLButtonElement>('[data-action="open"]');
    open?.focus();
    assert.equal(happyWindow.document.activeElement, open);
    open?.click();
    await flushAsync();
    assert.deepEqual(mounted, ['earthquakes']);
  } finally {
    shell.destroy();
    registry.clear();
    for (const source of ['usgs', 'rss', 'weather'] as const) dataFreshness.recordUnknown(source, 'test cleanup');
  }
});

async function homeMapFixture() {
  installDom();
  const { HomeShellOverlay } = await import('../HomeShellOverlay.ts');
  const { MapPopup } = await import('../MapPopup.ts');
  const classic = document.createElement('main');
  const map = document.createElement('div');
  map.id = 'mapContainer';
  const entry = document.createElement('button');
  entry.className = 'map-feature-list-entry';
  map.append(entry);
  classic.append(map);
  document.body.append(classic);
  const shell = new HomeShellOverlay({
    getPanel: () => undefined,
    ensurePanel: async () => undefined,
    contextualProjection: READY_CONTEXTUAL_PROJECTION,
    contextualSnapshotSource: { get: () => null, subscribe: () => () => {}, hydrate: async () => {} },
  });
  shell.mount(document.body);
  const popup = new MapPopup(map);
  async function showPopup(fromFeatureList: boolean) {
    entry.focus();
    popup.show({
      type: 'earthquake', x: 100, y: 100, fromFeatureList,
      data: { id: 'fixture', place: 'Fixture', magnitude: 3, depthKm: 5, occurredAt: CONTEXT_NOW, sourceUrl: '' },
    });
    await flushAsync();
    return document.querySelector<HTMLElement>('.map-popup')!;
  }
  return { shell, map, classic, entry, showPopup, destroy() { popup.hide(); shell.destroy(); } };
}

for (const order of ['Home first', 'viewer first']) {
  for (const target of ['Close', 'BODY']) {
    test(`Escape dismisses map feature details before Home (${order}, ${target})`, async t => {
      const { shell, map, classic, entry, showPopup, destroy } = await homeMapFixture();
      t.after(destroy);
      if (order === 'Home first') shell.show();
      const viewer = await showPopup(true);
      if (order === 'viewer first') shell.show();
      assert.ok(viewer.matches('.map-popup.map-popup-from-features'));
      const close = viewer.querySelector<HTMLButtonElement>('.popup-close')!;
      assert.ok(document.activeElement === close);
      if (target === 'BODY') close.blur();
      assert.ok(document.activeElement === (target === 'BODY' ? document.body : close));
      assert.ok(map.closest('.home-shell-map'));
      assert.equal(pressEscape(), false);
      assert.equal(viewer.isConnected, false);
      assert.ok(shell.isVisible() && map.closest('.home-shell-map'));
      assert.ok(document.activeElement === (target === 'BODY' ? document.body : entry));
      assert.equal(pressEscape(), false);
      assert.equal(shell.isVisible(), false);
      assert.ok(map.parentElement === classic);
    });
  }
}

for (const state of ['ordinary', 'hidden']) {
  test(`Home Escape ignores the ${state} map popup`, async t => {
    const { shell, showPopup, destroy } = await homeMapFixture();
    t.after(destroy);
    shell.show();
    const viewer = await showPopup(state === 'hidden');
    if (state === 'hidden') {
      viewer.hidden = true;
      viewer.querySelector<HTMLButtonElement>('.popup-close')!.blur();
    }
    assert.equal(viewer.classList.contains('map-popup-from-features'), state === 'hidden');
    assert.equal(pressEscape(), false);
    assert.equal(shell.isVisible(), false);
  });
}

for (const order of ['Home first', 'brief first']) {
  test(`Escape dismisses the palette before Country Brief and Home (${order})`, async t => {
    const { shell, map, classic, destroy } = await homeMapFixture();
    t.after(destroy);
    const { CountryBriefPage } = await import('../CountryBriefPage.ts');
    const { CommandPalettePanel } = await import('../CommandPalettePanel.ts');
    const { createCommandRegistry } = await import('../../services/command-palette/command-registry.ts');
    if (order === 'Home first') shell.show();
    const brief = new CountryBriefPage();
    if (order === 'brief first') shell.show();
    const closed = t.mock.fn();
    brief.onClose(closed);
    brief.showLoading();
    const signal = brief.signal;
    const palette = new CommandPalettePanel({ registry: createCommandRegistry() });
    palette.mount(document.body);
    t.after(() => palette.unmount());
    const input = palette.element().querySelector('input')!;
    const assertBriefOpen = (reason: string) => {
      assert.equal(brief.isVisible(), true, reason);
      assert.equal(closed.mock.callCount(), 0);
      assert.equal(signal.aborted, false);
      assert.ok(shell.isVisible() && map.closest('.home-shell-map'));
    };

    palette.show();
    await flushAsync();
    assert.ok(document.activeElement === input);
    assert.equal(pressEscape(), true);
    assert.equal(palette.isVisible(), false);
    assertBriefOpen('palette consumed Escape');
    assert.equal(pressEscape(true), false);
    assertBriefOpen('held Escape');
    for (const [field, value] of [['isComposing', true], ['keyCode', 229], ['canceled', true]] as const) {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      if (field === 'canceled') event.preventDefault();
      else Object.defineProperty(event, field, { value });
      document.body.dispatchEvent(event);
      assertBriefOpen(field);
    }

    document.querySelector<HTMLButtonElement>('.country-brief-overlay.active .cb-close')!.focus();
    palette.show();
    assert.equal(pressEscape(), false);
    assertBriefOpen('palette visible before its input takes focus');
    await flushAsync();
    assert.equal(pressEscape(), true);
    assertBriefOpen('second palette dismissal');
    assert.ok(document.activeElement === input && palette.element().hidden);
    assert.equal(pressEscape(), false);
    assert.equal(closed.mock.callCount(), 1);
    assert.equal(signal.aborted, true);
    assert.equal(brief.isVisible(), false);
    assert.ok(shell.isVisible() && map.closest('.home-shell-map'));
    assert.equal(pressEscape(), false);
    assert.equal(shell.isVisible(), false);
    assert.ok(map.parentElement === classic);
    assert.equal(closed.mock.callCount(), 1);
  });

  for (const target of ['Close', 'BODY']) {
    test(`Escape dismisses Country Brief before Home (${order}, ${target})`, async t => {
      const { shell, map, classic, destroy } = await homeMapFixture();
      t.after(destroy);
      const { CountryBriefPage } = await import('../CountryBriefPage.ts');
      if (order === 'Home first') shell.show();
      const brief = new CountryBriefPage();
      if (order === 'brief first') shell.show();
      const closed = t.mock.fn();
      brief.onClose(closed);
      brief.showLoading();
      const close = document.querySelector<HTMLButtonElement>('.country-brief-overlay.active .cb-close')!;
      if (target === 'Close') close.focus();
      else close.blur();
      assert.ok(document.activeElement === (target === 'Close' ? close : document.body));
      assert.equal(document.querySelector('.hs-focus--open'), null);
      assert.ok(map.closest('.home-shell-map'));
      assert.equal(pressEscape(), false);
      assert.equal(brief.isVisible(), false);
      assert.equal(closed.mock.callCount(), 1);
      assert.equal(shell.isVisible(), true, 'Home stays open after Country Brief dismissal');
      assert.ok(map.closest('.home-shell-map'));
      assert.equal(pressEscape(), false);
      assert.equal(shell.isVisible(), false);
      assert.ok(map.parentElement === classic);
      assert.equal(closed.mock.callCount(), 1);
    });
  }
}

for (const state of ['inactive', 'hidden']) {
  test(`Home Escape ignores the ${state} Country Brief`, async t => {
    const { shell, map, classic, destroy } = await homeMapFixture();
    t.after(destroy);
    const { CountryBriefPage } = await import('../CountryBriefPage.ts');
    shell.show();
    const brief = new CountryBriefPage();
    brief.showLoading();
    if (state === 'inactive') brief.hide();
    else document.querySelector<HTMLElement>('.country-brief-overlay.active')!.hidden = true;
    assert.equal(pressEscape(), false);
    assert.equal(shell.isVisible(), false);
    assert.ok(map.parentElement === classic);
  });
}
