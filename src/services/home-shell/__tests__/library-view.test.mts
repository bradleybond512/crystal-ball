import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';

import { buildLibraryView } from '../library-view.ts';
import type { LibraryInputs } from '../library-view.ts';
import type { PanelMeta } from '../../../config/panel-metadata.ts';

function meta(overrides: Partial<PanelMeta> = {}): PanelMeta {
  return { domain: 'hazards-weather', tags: ['weather'], tier: 'library', ...overrides };
}

function inputs(): LibraryInputs {
  return {
    metadata: {
      'severe-weather': meta({ featured: true, icon: '⛈️' }),
      earthquakes: meta({ tags: ['seismic', 'usgs'] }),
      markets: meta({ domain: 'markets-economy', featured: true }),
      'self-test': meta({ domain: 'system-health', tier: 'system' }),
    },
    names: {
      'severe-weather': { name: 'Severe Weather' },
      earthquakes: { name: 'Earthquakes' },
      markets: { name: 'Markets' },
      'self-test': { name: 'Self-Test' },
    },
    domainLabels: {
      'personal-safety': 'Personal Safety',
      'analysis-situations': 'Analysis & Situations',
      'conflict-military': 'Conflict & Military',
      'global-intel': 'Geopolitics & Statecraft',
      'security-crime': 'Security & Crime',
      'news-osint': 'News & OSINT',
      'markets-economy': 'Markets & Economy',
      'hazards-weather': 'Hazards & Weather',
      'cyber-infrastructure': 'Cyber & Infrastructure',
      'space-aviation': 'Space & Aviation',
      'health-environment': 'Health & Environment',
      'system-health': 'System Health',
    },
  };
}

test('groups panels into 12 domains with featured first and counts', () => {
  const view = buildLibraryView(inputs(), '');
  assert.equal(view.domains.length, 12);
  const hazards = view.domains.find((d) => d.domain === 'hazards-weather')!;
  assert.equal(hazards.label, 'Hazards & Weather');
  assert.equal(hazards.totalCount, 2);
  assert.deepEqual(hazards.featured.map((p) => p.panelId), ['severe-weather']);
  assert.deepEqual(hazards.rest.map((p) => p.panelId), ['earthquakes']);
  assert.equal(hazards.featured[0]!.icon, '⛈️');
});

test('system-health domain is ordered last', () => {
  const view = buildLibraryView(inputs(), '');
  assert.equal(view.domains[view.domains.length - 1]!.domain, 'system-health');
});

test('query filters by name and tags across all domains, case-insensitive', () => {
  const byTag = buildLibraryView(inputs(), 'USGS');
  const hazards = byTag.domains.find((d) => d.domain === 'hazards-weather')!;
  assert.deepEqual(hazards.rest.map((p) => p.panelId), ['earthquakes']);
  assert.equal(hazards.featured.length, 0);
  assert.equal(byTag.matchCount, 1);
  const byName = buildLibraryView(inputs(), 'market');
  assert.equal(byName.matchCount, 1);
  assert.deepEqual(byName.domains.find((d) => d.domain === 'markets-economy')!.featured.map((p) => p.panelId), ['markets']);
});

test('empty domains are kept (with zero counts) so the nav rail is stable', () => {
  const view = buildLibraryView(inputs(), 'zzz-no-match');
  assert.equal(view.domains.length, 12);
  assert.equal(view.matchCount, 0);
  assert.ok(view.domains.every((d) => d.featured.length === 0 && d.rest.length === 0));
});

test('panels sort alphabetically by title within featured and rest', () => {
  const two = inputs();
  two.metadata['zeta-weather'] = meta();
  two.names['zeta-weather'] = { name: 'Zeta Weather' };
  two.metadata['alpha-weather'] = meta();
  two.names['alpha-weather'] = { name: 'Alpha Weather' };
  const hazards = buildLibraryView(two, '').domains.find((d) => d.domain === 'hazards-weather')!;
  assert.deepEqual(hazards.rest.map((p) => p.title), ['Alpha Weather', 'Earthquakes', 'Zeta Weather']);
});

test('query matches on panelId even when title and tags do not', () => {
  const view = buildLibraryView(inputs(), 'severe-w');
  assert.equal(view.matchCount, 1);
  const hazards = view.domains.find((d) => d.domain === 'hazards-weather')!;
  assert.deepEqual(hazards.featured.map((p) => p.panelId), ['severe-weather']);
});

test('featured placement is retained under a matching query', () => {
  const view = buildLibraryView(inputs(), 'severe');
  const hazards = view.domains.find((d) => d.domain === 'hazards-weather')!;
  assert.deepEqual(hazards.featured.map((p) => p.panelId), ['severe-weather']);
  assert.equal(hazards.rest.length, 0);
});

test('metadata entries absent from names are skipped (not in this variant)', () => {
  const variant = inputs();
  variant.metadata['full-only-panel'] = meta();
  const view = buildLibraryView(variant, '');
  assert.equal(view.matchCount, 4);
  const hazards = view.domains.find((d) => d.domain === 'hazards-weather')!;
  assert.deepEqual(hazards.rest.map((p) => p.panelId), ['earthquakes']);
  assert.ok(!hazards.rest.some((p) => p.panelId === 'full-only-panel'));
});

async function library(t: TestContext) {
  const browser = new Window({ url: 'http://127.0.0.1/' });
  Object.assign(globalThis, {
    window: browser, document: browser.document, HTMLElement: browser.HTMLElement,
    Element: browser.Element, CustomEvent: browser.CustomEvent,
  });
  const { LibraryOverlay } = await import('../../../components/LibraryOverlay.ts');
  const outside = document.createElement('button');
  document.body.append(outside);
  const overlay = new LibraryOverlay();
  t.after(async () => {
    overlay.destroy();
    await browser.happyDOM.abort();
  });
  overlay.mount(document.body);
  overlay.show();
  const root = document.querySelector<HTMLElement>('.library-overlay')!;
  const search = root.querySelector<HTMLInputElement>('.library-search')!;
  const close = root.querySelector<HTMLButtonElement>('.library-close')!;
  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button')];
  function key(value: string, options: KeyboardEventInit = {}) {
    const event = new browser.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  }
  function filter(query: string) {
    search.value = query;
    search.dispatchEvent(new browser.Event('input', { bubbles: true }));
  }
  return { overlay, root, search, close, outside, buttons, key, filter };
}

test('Library Tab steps through controls, wraps in both directions and skips unavailable edges', async t => {
  const { search, close, buttons, outside, key } = await library(t);
  const last = buttons().at(-1)!;
  assert.ok(document.activeElement === search);
  for (const [shiftKey, target] of [[false, close], [true, search], [true, last], [false, search]] as const) {
    assert.equal(key('Tab', { shiftKey }), true);
    assert.ok(document.activeElement === target);
  }
  last.hidden = true;
  buttons().at(-2)!.disabled = true;
  buttons().at(-3)!.style.display = 'none';
  assert.equal(key('Tab', { shiftKey: true }), true);
  assert.ok(document.activeElement === buttons().at(-4));
  search.disabled = true;
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === close);
  outside.focus();
  assert.equal(key('Tab'), false);
});

test('only an active country brief takes keyboard focus from the Library', async t => {
  const { overlay, search, close, outside, key } = await library(t);
  overlay.hide();
  outside.focus();
  const style = document.createElement('style');
  style.textContent = '.country-brief-overlay { opacity: 0; pointer-events: none; }'
    + '.country-brief-overlay.active { opacity: 1; pointer-events: auto; }';
  const brief = document.createElement('div');
  brief.className = 'country-brief-overlay';
  document.body.append(style, brief);
  overlay.show();
  assert.ok(document.activeElement === search);
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === close);
  brief.classList.add('active');
  assert.equal(key('Tab'), false);
  assert.equal(key('Escape'), false);
  assert.equal(overlay.isVisible(), true);
  assert.ok(document.activeElement === close);
  brief.classList.remove('active');
  assert.equal(key('Tab', { shiftKey: true }), true);
  assert.ok(document.activeElement === search);
});

test('Library defers Tab and Escape to the palette and releases keys on hide and teardown', async t => {
  const { overlay, root, search, outside, key } = await library(t);
  for (const extra of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
    assert.equal(key('Tab', extra), false);
  }
  search.addEventListener('keydown', e => e.preventDefault(), { once: true });
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === search);
  const palette = document.createElement('div');
  palette.className = 'cmdk-v2-overlay';
  document.body.append(palette);
  assert.equal(key('Tab'), false);
  assert.equal(key('Escape', { repeat: true }), false);
  assert.equal(key('Escape'), false);
  assert.equal(overlay.isVisible(), true);
  palette.hidden = true;
  assert.equal(key('Escape'), true);
  assert.equal(overlay.isVisible(), false);
  outside.focus();
  assert.equal(key('Escape'), false);
  overlay.show();
  assert.equal(key('Tab'), true);
  overlay.destroy();
  assert.equal(root.isConnected, false);
  outside.focus();
  assert.equal(key('Tab'), false);
  assert.equal(key('Escape'), false);
  overlay.mount(document.body);
  overlay.show();
  document.body.append(root);
  search.focus();
  assert.equal(key('Tab'), false, 'a retained old root cannot control the remounted Library');
  assert.ok(document.activeElement === search);
});

test('holding Escape after palette dismissal leaves Library open until a fresh press', async t => {
  const { overlay, close, search, key } = await library(t);
  const { CommandPalettePanel } = await import('../../../components/CommandPalettePanel.ts');
  const { createCommandRegistry } = await import('../../command-palette/command-registry.ts');
  const palette = new CommandPalettePanel({ registry: createCommandRegistry() });
  palette.mount(document.body);
  t.after(() => palette.unmount());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === close);
  palette.show();
  t.mock.timers.tick(1);
  assert.ok(document.activeElement === palette.element().querySelector('.cmdk-v2-input'));
  assert.equal(key('Escape'), true);
  assert.equal(palette.isVisible(), false);
  assert.equal(overlay.isVisible(), true);

  const afterDismissal = document.activeElement;
  let bubbles = 0;
  const countEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') bubbles++;
  };
  document.addEventListener('keydown', countEscape);
  t.after(() => document.removeEventListener('keydown', countEscape));
  for (let i = 0; i < 2; i++) {
    assert.equal(key('Escape', { repeat: true }), true);
    assert.equal(overlay.isVisible(), true);
    assert.equal(bubbles, 0);
    assert.ok(document.activeElement === afterDismissal);
  }
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === search);
  assert.equal(key('Escape'), true);
  assert.equal(overlay.isVisible(), false);
  assert.equal(bubbles, 1);
  overlay.show();
  assert.equal(key('Tab', { repeat: true }), true);
  assert.ok(document.activeElement === close);
});

for (const from of ['body', 'hidden palette input']) {
  test(`Library recovers both Tab directions from ${from} without overriding another dialog`, async t => {
    const { search, close, buttons, outside, key } = await library(t);
    const palette = document.createElement('div');
    palette.className = 'cmdk-v2-overlay';
    const input = document.createElement('input');
    input.className = 'cmdk-v2-input';
    palette.append(input);
    document.body.append(palette);
    const source = from === 'body' ? document.body : input;
    const last = buttons().pop()!;
    const dismiss = () => {
      palette.hidden = false;
      input.focus();
      palette.hidden = true;
      if (source === document.body) input.blur();
      assert.ok(document.activeElement === source);
    };
    const owners = [
      ['help-overlay', ''], ['active', 'unifiedSettingsModal'], ['active', 'savedPlaceModal'], ['story-modal-overlay', ''],
    ].map(([className, id]) => {
      const owner = document.createElement('div');
      if (id) owner.id = id;
      owner.className = className!;
      owner.hidden = true;
      document.body.append(owner);
      return owner;
    });
    for (const shiftKey of [false, true]) {
      outside.addEventListener('keydown', () => outside.blur(), { once: true });
      outside.focus();
      assert.equal(key('Tab', { shiftKey }), false);
      assert.ok(document.activeElement === document.body);
      dismiss();
      window.addEventListener('keydown', event => event.preventDefault(), { capture: true, once: true });
      assert.equal(key('Tab', { shiftKey }), true);
      assert.ok(document.activeElement === source);
      for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
        assert.equal(key('Tab', { shiftKey, [modifier]: true }), false);
      }
      assert.ok(document.activeElement === source);
      for (const owner of owners) {
        owner.hidden = false;
        assert.equal(key('Tab', { shiftKey }), false, owner.id || owner.className);
        assert.ok(document.activeElement === source);
        owner.hidden = true;
      }
      assert.equal(key('Tab', { shiftKey }), true);
      assert.ok(document.activeElement === (shiftKey ? last : search));
      assert.equal(key('Tab'), true);
      assert.ok(document.activeElement === (shiftKey ? search : close));
      outside.focus();
      assert.equal(key('Tab', { shiftKey }), false);
      assert.ok(document.activeElement === outside);
    }
  });
}

test('Library releases document Tab recovery on hide and teardown', async t => {
  const { overlay, outside, key } = await library(t);
  for (const release of [() => overlay.hide(), () => overlay.destroy()]) {
    outside.focus();
    outside.blur();
    assert.ok(document.activeElement === document.body);
    release();
    assert.equal(key('Tab', { shiftKey: true }), false);
    assert.ok(document.activeElement === document.body);
    overlay.mount(document.body);
    overlay.show();
    outside.focus();
    outside.blur();
    assert.equal(key('Tab'), true);
    assert.ok(document.activeElement === document.querySelector('.library-search'));
  }
});

test('the palette Library command cannot open underneath visible Help', async t => {
  const { overlay, outside, key, search } = await library(t);
  overlay.hide();
  outside.focus();
  const { HelpOverlay } = await import('../../../components/HelpOverlay.ts');
  const { createShortcutRegistry } = await import('../../keyboard/shortcut-registry.ts');
  const { paletteCaptureNet } = await import('../../keyboard/shortcut-bootstrap.ts');
  const { CommandPalettePanel } = await import('../../../components/CommandPalettePanel.ts');
  const { createCommandRegistry } = await import('../../command-palette/command-registry.ts');
  const { buildBuiltinCommands } = await import('../../command-palette/built-in-commands.ts');
  const help = new HelpOverlay(createShortcutRegistry());
  help.mount(document.body);
  help.show();
  const close = document.querySelector<HTMLButtonElement>('.help-close')!;
  close.focus();
  const registry = createCommandRegistry();
  const command = buildBuiltinCommands({
    panels: {}, dispatch: name => document.dispatchEvent(new CustomEvent(name)),
  }).find(entry => entry.id === 'navigation:library')!;
  registry.register(command);
  const palette = new CommandPalettePanel({ registry });
  palette.mount(document.body);
  const togglePalette = () => palette.toggle();
  const toggleLibrary = t.mock.fn(() => overlay.toggle());
  window.addEventListener('keydown', paletteCaptureNet, true);
  document.addEventListener('cb:toggle-cmdk', togglePalette);
  document.addEventListener('cb:toggle-library', toggleLibrary);
  t.after(() => {
    window.removeEventListener('keydown', paletteCaptureNet, true);
    document.removeEventListener('cb:toggle-cmdk', togglePalette);
    document.removeEventListener('cb:toggle-library', toggleLibrary);
    palette.unmount();
    help.destroy();
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(key('k', { metaKey: true }), true);
  t.mock.timers.tick(1);
  assert.ok(document.activeElement === palette.element().querySelector('.cmdk-v2-input'));
  key('Enter');
  assert.equal(toggleLibrary.mock.callCount(), 1);
  assert.equal(palette.isVisible(), false);
  assert.ok(document.querySelector('.help-overlay:not([hidden])'));
  assert.equal(overlay.isVisible(), false);
  assert.ok(document.activeElement === close);
  const list = document.querySelector<HTMLElement>('.help-body')!;
  list.tabIndex = 0;
  list.focus();
  command.action();
  assert.ok(document.activeElement === list);
  outside.focus();
  command.action();
  assert.ok(document.activeElement === outside);
  assert.equal(key('Escape'), false);
  outside.blur();
  const wizard = document.createElement('div');
  wizard.className = 'setup-wizard-overlay';
  document.body.append(wizard);
  command.action();
  assert.ok(document.activeElement === document.body);
  wizard.remove();
  close.hidden = true;
  command.action();
  assert.ok(document.activeElement === document.body);
  close.hidden = false;
  command.action();
  assert.ok(document.activeElement === close);
  close.click();
  command.action();
  assert.equal(overlay.isVisible(), true);
  assert.ok(document.activeElement === search);
});

test('Library restores the chosen domain and moves More focus to the first newly exposed panel', async t => {
  const { root } = await library(t);
  const domain = () => root.querySelector<HTMLButtonElement>('.library-nav [data-domain="hazards-weather"]')!;
  domain().focus();
  domain().querySelector<HTMLElement>('.lib-count')!.click();
  assert.ok(document.activeElement === domain());
  assert.ok(domain().classList.contains('active'));
  const cards = () => [...root.querySelectorAll<HTMLButtonElement>('.lib-card')];
  const initial = cards().map(card => card.dataset.panelKey);
  const more = root.querySelector<HTMLButtonElement>('.lib-more')!;
  more.focus();
  more.click();
  const expanded = cards().filter(card => !initial.includes(card.dataset.panelKey));
  assert.ok(expanded.length > 0);
  assert.ok(document.activeElement === expanded[0]);
  assert.ok(!root.querySelector('.lib-more'));
});

test('delayed Library filtering follows a surviving card, recovers to search and leaves other focus alone', async t => {
  const { root, search, outside, filter } = await library(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const card = root.querySelector<HTMLButtonElement>('.lib-card')!;
  const panelKey = card.dataset.panelKey!;
  filter(panelKey);
  card.focus();
  t.mock.timers.tick(80);
  assert.ok(document.activeElement === root.querySelector(`[data-panel-key="${panelKey}"]`));
  filter('no-such-panel-ux160');
  t.mock.timers.tick(80);
  assert.ok(root.querySelector('.lib-empty'));
  assert.ok(document.activeElement === search);
  filter('');
  outside.focus();
  t.mock.timers.tick(80);
  assert.ok(document.activeElement === outside);
});

test('a palette opening before delayed Library filtering suppresses focus recovery', async t => {
  const { root, search, filter } = await library(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  filter('no-such-panel-ux160');
  root.querySelector<HTMLButtonElement>('.lib-card')!.focus();
  const palette = document.createElement('div');
  palette.className = 'cmdk-v2-overlay';
  document.body.append(palette);
  const focus = t.mock.method(search, 'focus');
  t.mock.timers.tick(80);
  assert.ok(root.querySelector('.lib-empty'));
  assert.equal(focus.mock.callCount(), 0);
});

test('a delayed filter from a destroyed Library cannot redraw the next mount', async t => {
  const { overlay, filter } = await library(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  filter('no-such-panel-ux160');
  overlay.destroy();
  overlay.mount(document.body);
  overlay.show();
  const search = document.querySelector<HTMLInputElement>('.library-search')!;
  const card = document.querySelector<HTMLButtonElement>('.lib-card')!;
  card.focus();
  t.mock.timers.tick(80);
  assert.equal(search.value, '');
  assert.ok(card.isConnected);
  assert.ok(document.activeElement === card);
});

test('Enter routes the current unique Library query once before its delayed redraw', async t => {
  const { overlay, outside, key, filter } = await library(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panels: string[] = [];
  const navigate = (event: Event) => panels.push((event as CustomEvent).detail.panelKey);
  document.addEventListener('cb:navigate-panel', navigate);
  t.after(() => document.removeEventListener('cb:navigate-panel', navigate));
  filter('emergency-readiness');
  assert.equal(key('Enter'), true);
  assert.equal(overlay.isVisible(), false);
  outside.focus();
  t.mock.timers.tick(80);
  assert.deepEqual(panels, ['emergency-readiness']);
  assert.ok(document.activeElement === outside);
});

function coverLibraryWithStory() {
  const story = document.createElement('div');
  story.className = 'story-modal-overlay';
  const hidden = story.cloneNode() as HTMLElement;
  hidden.hidden = true;
  document.body.append(hidden, story);
  return story;
}

test('Library yields Tab and Escape to a visible Story until it closes', async t => {
  const { overlay, search, close, key } = await library(t);
  const story = coverLibraryWithStory();
  assert.equal(key('Tab'), false);
  assert.equal(key('Tab', { shiftKey: true }), false);
  assert.equal(key('Escape', { repeat: true }), false);
  assert.equal(key('Escape'), false);
  assert.ok(overlay.isVisible() && document.activeElement === search);
  story.hidden = true;
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === close);
  assert.equal(key('Escape'), true);
  assert.equal(overlay.isVisible(), false);
});

test('Story blocks Enter on a covered unique Library query without losing the query', async t => {
  const { overlay, search, key, filter } = await library(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panels: string[] = [];
  const navigate = (event: Event) => panels.push((event as CustomEvent).detail.panelKey);
  document.addEventListener('cb:navigate-panel', navigate);
  t.after(() => document.removeEventListener('cb:navigate-panel', navigate));
  filter('emergency-readiness');
  const story = coverLibraryWithStory();
  assert.equal(key('Enter'), false);
  assert.deepEqual(panels, []);
  assert.ok(overlay.isVisible() && document.activeElement === search);
  story.remove();
  assert.equal(key('Enter'), true);
  assert.deepEqual(panels, ['emergency-readiness']);
  assert.equal(overlay.isVisible(), false);
});

test('Library toggle neither closes nor opens Library under a visible Story', async t => {
  const { overlay, outside, search } = await library(t);
  const story = coverLibraryWithStory();
  outside.focus();
  overlay.toggle();
  assert.equal(overlay.isVisible(), true);
  story.style.display = 'none';
  overlay.toggle();
  assert.equal(overlay.isVisible(), false);
  story.style.display = '';
  overlay.toggle();
  assert.equal(overlay.isVisible(), false);
  assert.ok(document.activeElement === outside);
  story.remove();
  overlay.toggle();
  assert.ok(overlay.isVisible() && document.activeElement === search);
});
