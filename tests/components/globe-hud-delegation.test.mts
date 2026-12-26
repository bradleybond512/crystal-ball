/**
 * GlobeHUD alert-list delegation tests (happy-dom).
 *
 * Globe alerts refresh every 100ms. The list retains buttons for unchanged
 * destinations and delegates clicks through the stable list container. A
 * refresh between pointerdown and pointerup must preserve the intended
 * destination, including when alert severity or display order changes.
 *
 * Runs with `tsx --import ./tests/panels/register-hook.mjs` because GlobeHUD's
 * import graph pulls the Vite-only `import.meta.glob` in transitive i18n modules
 * that the loader-hook stubs out. happy-dom cannot reproduce WKWebView's
 * cross-render click synthesis, so these tests lock row identity, focus and delegated activation
 * across refreshes.
 */

import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { Window } from 'happy-dom';

const happyWindow = new Window({ url: 'http://127.0.0.1/' });
const G = globalThis as unknown as Record<string, unknown>;
G.window = happyWindow;
G.document = happyWindow.document;
G.HTMLElement = happyWindow.HTMLElement;
G.HTMLDivElement = happyWindow.HTMLDivElement;
G.HTMLButtonElement = happyWindow.HTMLButtonElement;
G.HTMLSpanElement = happyWindow.HTMLSpanElement;
G.HTMLCanvasElement = happyWindow.HTMLCanvasElement;
G.Element = happyWindow.Element;
G.Node = happyWindow.Node;
G.Event = happyWindow.Event;
G.MouseEvent = happyWindow.MouseEvent;
G.CustomEvent = happyWindow.CustomEvent;
G.localStorage = happyWindow.localStorage;
G.getComputedStyle = happyWindow.getComputedStyle.bind(happyWindow);
// Synchronous rAF so any HUD-scheduled work runs inline.
G.requestAnimationFrame = (cb: (t: number) => void): number => { cb(0); return 0; };
G.cancelAnimationFrame = (): void => { /* noop */ };

const { GlobeHUD } = await import('@/components/GlobeHUD.ts');

type AlertItem = { name: string; type: string; severity: number; lat?: number; lon?: number };

interface HudInternals {
  alertListEl: HTMLElement | null;
  renderAlertList(el: HTMLElement, alerts: AlertItem[]): void;
  destroy(): void;
}

const hudsToClean: Array<{ destroy(): void }> = [];
after(() => { for (const h of hudsToClean) h.destroy(); });

function mountHud(): { hud: InstanceType<typeof GlobeHUD>; internals: HudInternals; list: HTMLElement } {
  const container = happyWindow.document.createElement('div');
  happyWindow.document.body.appendChild(container);
  const hud = new GlobeHUD(container as unknown as HTMLElement);
  hudsToClean.push(hud);
  const internals = hud as unknown as HudInternals;
  assert.ok(internals.alertListEl, 'alert list root exists');
  return { hud, internals, list: internals.alertListEl as HTMLElement };
}

function dispatchBubblingClick(el: Element): void {
  el.dispatchEvent(new happyWindow.Event('click', { bubbles: true }));
}

test('positioned alert rows carry the delegated data-alert-* contract', () => {
  const { hud, internals, list } = mountHud();
  internals.renderAlertList(list, [
    { name: 'Quake M6.1', type: 'earthquake', severity: 3, lat: 35.2, lon: 139.7 },
  ]);

  const row = list.querySelector<HTMLElement>('.ge-hud-alert-clickable');
  assert.ok(row, 'clickable row rendered');
  assert.equal(row?.dataset.alertLat, '35.2', 'row carries data-alert-lat');
  assert.equal(row?.dataset.alertLon, '139.7', 'row carries data-alert-lon');
  assert.equal(row?.dataset.alertName, 'Quake M6.1', 'row carries data-alert-name');

  hud.destroy();
});

test('alert click flies to the event via the root delegate after a refresh', () => {
  const { hud, internals, list } = mountHud();
  const calls: Array<[number, number, string]> = [];
  hud.setOnAlertClick((lat, lon, name) => { calls.push([lat, lon, name]); });

  const alerts: AlertItem[] = [{ name: 'Tsunami warning', type: 'tsunami', severity: 4, lat: -12.5, lon: 130.8 }];
  internals.renderAlertList(list, alerts);
  internals.renderAlertList(list, alerts);

  const row = list.querySelector<HTMLElement>('.ge-hud-alert-clickable');
  assert.ok(row, 'clickable row present after refresh');
  assert.equal(calls.length, 0, 'no fly-to fired before dispatch');

  // Swap the live row for a cloneNode(true) copy: clones carry the data-alert-*
  // attributes but DROP directly-bound listeners, so the click can ONLY be
  // serviced by the delegated listener on the stable alertListEl. This is the
  // definitive delegation-vs-per-render distinguisher — the OLD per-render impl
  // also re-bound on every render, so a plain re-render-then-click could not tell
  // the two apart; the listener-stripped clone can. A per-node regression makes
  // this click inert.
  const clone = (row as HTMLElement).cloneNode(true) as HTMLElement;
  (row as HTMLElement).replaceWith(clone);

  // Click the inner text span of the clone, not the row itself: this exercises
  // the delegate's target.closest('.ge-hud-alert-clickable') resolution from a
  // descendant of the listener-stripped clone.
  const text = clone.querySelector<HTMLElement>('.ge-alert-text');
  assert.ok(text, 'alert text present inside the row clone');

  dispatchBubblingClick(text as Element);

  assert.deepEqual(
    calls,
    [[-12.5, 130.8, 'Tsunami warning']],
    'clicking the listener-stripped row clone must re-read data-* and fly to the event via the root delegate',
  );

  hud.destroy();
});

test('an alert without coordinates is not clickable and the delegate ignores it', () => {
  const { hud, internals, list } = mountHud();
  const calls: unknown[] = [];
  hud.setOnAlertClick((lat, lon, name) => { calls.push([lat, lon, name]); });

  internals.renderAlertList(list, [{ name: 'Advisory (no geo)', type: 'advisory', severity: 1 }]);

  const row = list.querySelector<HTMLElement>('.ge-alert-row');
  assert.ok(row, 'row rendered');
  assert.equal(row?.classList.contains('ge-hud-alert-clickable'), false, 'non-positioned row is not clickable');
  assert.equal(row?.dataset.alertLat, undefined, 'no data-alert-lat on a non-positioned row');

  dispatchBubblingClick((row?.querySelector('.ge-alert-text') ?? row) as Element);
  assert.equal(calls.length, 0, 'clicking a non-positioned alert flies nowhere');

  hud.destroy();
});

test('positioned alerts keep their button, focus and full target through refresh and reorder', () => {
  const { hud, list } = mountHud();
  const calls: [number, number, string][] = [];
  hud.setOnAlertClick((lat, lon, name) => calls.push([lat, lon, name]));
  const alert = { name: 'Full name '.repeat(6) + 'A', type: 'fires', severity: 2, lat: 0, lon: 0 };
  const other = { ...alert, name: 'Full name '.repeat(6) + 'B' };
  hud.updateState({ topAlerts: [other, alert] });
  const selected = list.querySelectorAll<HTMLButtonElement>('.ge-alert-row')[1]!;
  assert.equal(selected.tagName, 'BUTTON');
  assert.equal(selected.type, 'button');
  const text = selected.querySelector('.ge-alert-text');
  assert.equal(selected.getAttribute('aria-label'), 'Fly to ' + alert.name + ' (' + alert.type + '), latitude 0, longitude 0');
  selected.focus();
  for (let i = 0; i < 3; i++) hud.updateState({ topAlerts: [{ ...alert, severity: 9 }, { ...other }] });
  assert.ok(list.firstElementChild === selected);
  assert.ok(document.activeElement === selected);
  assert.ok(selected.querySelector('.ge-alert-text') === text);
  assert.ok(selected.querySelector('.ge-alert-dot-critical'));
  assert.equal(selected.dataset.alertName, alert.name);
  selected.click();
  assert.deepEqual(calls, [[0, 0, alert.name]]);
  hud.destroy();
});

test('alerts with missing, malformed or out-of-range coordinates remain readable and inert', () => {
  const { hud, list } = mountHud();
  let flights = 0;
  hud.setOnAlertClick(() => flights++);
  const alert = { name: 'Fixture', type: 'gdacs', severity: 5 };
  for (const [lat, lon] of [[undefined, 0], [0, undefined], [null, 0], [0, ''], ['0', 0], [NaN, 0],
    [0, Infinity], [-90.01, 0], [90.01, 0], [0, -180.01], [0, 180.01]]) {
    hud.updateState({ topAlerts: [{ ...alert, lat, lon } as AlertItem] });
    const row = list.querySelector<HTMLElement>('.ge-alert-row')!;
    assert.equal(row.textContent, alert.name);
    assert.equal(row.matches('button, .ge-hud-alert-clickable, [tabindex]'), false, JSON.stringify([lat, lon]));
    dispatchBubblingClick(row);
  }
  assert.equal(flights, 0);
  for (const [lat, lon] of [[-90, 180], [90, -180], [0, 0]] as const) {
    hud.updateState({ topAlerts: [{ ...alert, lat, lon }] });
    list.querySelector<HTMLButtonElement>('button')!.click();
  }
  assert.equal(flights, 3);
  hud.destroy();
});

test('retired alert rows cannot redirect activation or capture unrelated focus', () => {
  const { hud, list } = mountHud();
  const outside = list.closest('.gods-vision-hud')!.querySelector<HTMLButtonElement>('#geExitBtn')!;
  const alert = { name: 'Fixture', type: 'fires', severity: 2, lat: 0, lon: 10 };
  let flights = 0;
  hud.setOnAlertClick(() => flights++);
  assert.equal(list.getAttribute('role'), 'group');
  assert.equal(list.getAttribute('aria-label'), 'Globe alerts');
  assert.equal(list.getAttribute('tabindex'), '-1');
  for (const next of [[], [{ ...alert, type: 'conflicts' }], [{ ...alert, lon: 11 }], [{ ...alert, name: 'Other' }]]) {
    hud.updateState({ topAlerts: [alert] });
    const stale = list.querySelector<HTMLElement>('.ge-alert-row')!;
    stale.focus();
    hud.updateState({ topAlerts: next });
    assert.equal(stale.isConnected, false);
    assert.ok(document.activeElement === list);
    stale.click();
    assert.equal(flights, 0);
    outside.focus();
    hud.updateState({ topAlerts: [] });
    assert.ok(document.activeElement === outside);
    assert.equal(list.textContent, 'No active alerts');
  }
  hud.updateState({ topAlerts: [alert] });
  const retained = list.querySelector<HTMLElement>('.ge-alert-row')!;
  hud.destroy();
  retained.click();
  assert.equal(flights, 0);
});

test('identically named alerts retain distinct destinations after reorder', () => {
  const { hud, list } = mountHud();
  const calls: number[] = [];
  hud.setOnAlertClick((_lat, lon) => calls.push(lon));
  const west = { name: 'Fire', type: 'fires', severity: 2, lat: 0, lon: -12 };
  const east = { ...west, lon: 12 };
  hud.updateState({ topAlerts: [west, east] });
  const [first, second] = list.querySelectorAll<HTMLButtonElement>('button');
  assert.ok(first && second);
  assert.notEqual(first.getAttribute('aria-label'), second.getAttribute('aria-label'));
  second.focus();
  hud.updateState({ topAlerts: [east, west] });
  assert.ok(list.firstElementChild === second && document.activeElement === second);
  second.click();
  assert.deepEqual(calls, [12]);
  hud.destroy();
});

test('duplicate alert destinations remain distinct and the delegate rejects corrupted coordinates', () => {
  const { hud, list } = mountHud();
  const alert = { name: 'Fixture', type: 'fires', severity: 2, lat: 0, lon: 10 };
  let flights = 0;
  hud.setOnAlertClick(() => flights++);
  hud.updateState({ topAlerts: [alert] });
  const first = list.querySelector<HTMLButtonElement>('button')!;
  assert.ok(first, 'positioned alert is a button');
  first.focus();
  hud.updateState({ topAlerts: [alert, { ...alert }] });
  assert.ok(document.activeElement === first);
  const buttons = [...list.querySelectorAll<HTMLButtonElement>('button')];
  assert.equal(buttons.length, 2);
  hud.updateState({ topAlerts: [{ ...alert }, { ...alert }] });
  assert.equal(list.querySelectorAll('button').length, 2);
  for (const button of buttons) {
    assert.ok(button.isConnected);
    button.click();
  }
  assert.equal(flights, 2);
  assert.ok(buttons[0] === first);
  const second = buttons[1]!;
  second.focus();
  hud.updateState({ topAlerts: [alert] });
  assert.ok(list.firstElementChild === first);
  assert.ok(document.activeElement === list);
  assert.equal(second.isConnected, false);
  second.click();
  for (const [lat, lon] of [['', '1'], ['0', '   '], ['NaN', '1'], ['91', '0'], ['0', '-181']] as const) {
    first.dataset.alertLat = lat;
    first.dataset.alertLon = lon;
    dispatchBubblingClick(first.querySelector('.ge-alert-text')!);
  }
  assert.equal(flights, 2);
  hud.destroy();
});

test('compact threat details are a keyboard region separate from the alert list', () => {
  const { hud, list } = mountHud();
  const details = list.parentElement!.querySelector<HTMLElement>('.ge-hud-threat-details');
  assert.ok(details);
  assert.equal(details.getAttribute('aria-label'), 'Threat assessment');
  assert.equal(details.getAttribute('role'), 'region');
  assert.equal(details.tabIndex, 0);
  assert.ok(details.querySelector('.ge-hud-threat-value'));
  assert.equal(details.contains(list), false);
  hud.destroy();
});

function mountFocusedAlert(t: import('node:test').TestContext) {
  const { hud, list } = mountHud();
  const alerts = Array.from({ length: 5 }, (_, index) => ({
    name: `Alert ${index}`, type: 'fires', severity: 2, lat: index, lon: 0,
  }));
  hud.updateState({ topAlerts: alerts });
  const row = list.querySelector<HTMLButtonElement>('.ge-alert-row')!;
  const scrolls = t.mock.method(row, 'scrollIntoView', () => {});
  row.focus();
  return { hud, list, alerts, row, scrolls };
}

test('only a changed alert position scrolls the retained focused row into view', t => {
  const { hud, list, alerts, row, scrolls } = mountFocusedAlert(t);
  const moved = [...alerts.slice(1), alerts[0]!];
  hud.updateState({ topAlerts: moved });
  assert.ok(list.lastElementChild === row);
  assert.ok(document.activeElement === row);
  assert.equal(scrolls.mock.callCount(), 1);
  assert.deepEqual(scrolls.mock.calls[0]?.arguments, [{ block: 'nearest', inline: 'nearest' }]);
  for (let i = 0; i < 10; i++) {
    hud.updateState({ topAlerts: moved.map(alert => ({ ...alert, severity: i })) });
  }
  assert.equal(scrolls.mock.callCount(), 1, 'unchanged position must not scroll on every tick');
  hud.updateState({ topAlerts: alerts });
  assert.ok(list.firstElementChild === row);
  assert.equal(scrolls.mock.callCount(), 2);
  hud.updateState({ topAlerts: alerts.slice(1) });
  assert.ok(document.activeElement === list);
  assert.equal(scrolls.mock.callCount(), 2, 'retiring a row must not scroll it');
  hud.destroy();
});

test('resize follows only the focused alert and releases its listener on destroy', t => {
  const { hud, list, row, scrolls } = mountFocusedAlert(t);
  const root = list.closest<HTMLElement>('.gods-vision-hud')!;
  const exit = root.querySelector<HTMLButtonElement>('#geExitBtn')!;
  const resize = () => happyWindow.dispatchEvent(new happyWindow.Event('resize'));
  resize();
  assert.equal(scrolls.mock.callCount(), 1);
  assert.deepEqual(scrolls.mock.calls[0]?.arguments, [{ block: 'nearest', inline: 'nearest' }]);
  exit.focus();
  resize();
  assert.ok(document.activeElement === exit);
  assert.equal(scrolls.mock.callCount(), 1);
  hud.destroy();
  document.body.append(root);
  t.after(() => root.remove());
  row.focus();
  assert.ok(document.activeElement === row);
  resize();
  assert.equal(scrolls.mock.callCount(), 1, 'even a retained HUD cannot receive resize after teardown');
});

test('compact resize transfers focus from threat details after the last alert retires', t => {
  const { hud, list } = mountHud();
  const details = list.parentElement!.querySelector<HTMLElement>('.ge-hud-threat-details')!;
  const exit = list.closest('.gods-vision-hud')!.querySelector<HTMLButtonElement>('#geExitBtn')!;
  const originalHeight = happyWindow.innerHeight;
  t.after(() => { happyWindow.innerHeight = originalHeight; hud.destroy(); });
  const resize = (height: number) => {
    happyWindow.innerHeight = height;
    happyWindow.dispatchEvent(new happyWindow.Event('resize'));
  };
  hud.updateState({ topAlerts: [{ name: 'Last', type: 'fires', severity: 1, lat: 0, lon: 0 }] });
  details.focus();
  hud.updateState({ topAlerts: [] });
  assert.equal(list.textContent, 'No active alerts');
  const focus = t.mock.method(list, 'focus');
  resize(280);
  assert.ok(document.activeElement === details);
  resize(279);
  assert.ok(document.activeElement === list);
  assert.deepEqual(focus.mock.calls[0]?.arguments, [{ preventScroll: true }]);
  exit.focus();
  resize(279);
  assert.ok(document.activeElement === exit);
  assert.equal(focus.mock.callCount(), 1);
});

function assertPressed(button: HTMLButtonElement, enabled: boolean): void {
  assert.equal(button.getAttribute('aria-pressed'), String(enabled), button.textContent);
  assert.equal(button.classList.contains('ge-layer-active'), enabled, button.textContent);
}

test('HUD feature toggles announce the same state as clicks, shortcuts and host corrections', () => {
  const { hud, list } = mountHud();
  const buttons = [...list.closest('.gods-vision-hud')!.querySelectorAll<HTMLButtonElement>('#geLayerBar button')];
  const features = [
    ['CLUSTER', true, 'setOnClusterToggle', null],
    ['TERMINATOR', false, 'setOnTerminatorToggle', 'setTerminatorEnabled'],
    ['3D BLDG', false, 'setOnBuildingsToggle', 'setBuildingsEnabled'],
    ['ARCS', false, 'setOnArcsToggle', 'setArcsEnabled'],
    ['HEAT', false, 'setOnHeatmapToggle', 'setHeatmapEnabled'],
    ['SAT', false, 'setOnSatellitesToggle', 'setSatellitesEnabled'],
    ['P/S WAVES', true, 'setOnSeismicWavesToggle', 'setSeismicWavesEnabled'],
    ['AUDIO', false, 'setOnAudioToggle', 'setAudioEnabled'],
  ] as const;
  for (const [name, initial, subscribe, set] of features) {
    const button = buttons.find(el => el.textContent === name)!;
    const calls: boolean[] = [];
    hud[subscribe](enabled => calls.push(enabled));
    assertPressed(button, initial);
    button.click();
    assertPressed(button, !initial);
    button.click();
    assertPressed(button, initial);
    if (set) {
      hud[set](!initial);
      assertPressed(button, !initial);
      hud[set](initial);
      assertPressed(button, initial);
    }
    assert.deepEqual(calls, [!initial, initial], name);
    if (name === 'TERMINATOR') {
      assert.equal(hud.toggleTerminator(), true);
      assertPressed(button, true);
      assert.deepEqual(calls, [true, false, true]);
    }
  }
  hud.destroy();
});

const supportedGlobeLayers = [
  'earthquakes', 'gdacs', 'conflicts', 'airstrikes', 'flights', 'vessels', 'maritimeVessels', 'darkVessels',
  'cyber', 'nuclear', 'fires', 'airQuality', 'volcanoes', 'cyclones', 'protests', 'gpsJamming', 'disease',
  'displacement', 'satChange', 'spaceWeather', 'warRiskZones', 'infrastructure', 'powerInfrastructure',
  'bases', 'cables', 'waterways', 'hotspots', 'autoFollow', 'spaceports', 'minerals', 'satellites',
  'weatherRadar', 'weatherSatellite', 'smokeForecast', 'lightningStrikes', 'redFlagWarnings', 'floodAlerts',
];

test('HUD omits planned layers without discarding their saved flags or hiding empty sources', t => {
  const key = 'crystalball-gods-vision-layers';
  const saved = { terrain: true, aircraft3d: false, entityGraph: true, rfCoverage: false, timeline: true };
  happyWindow.localStorage.setItem(key, JSON.stringify(saved));
  t.after(() => happyWindow.localStorage.removeItem(key));
  for (const remounted of [false, true]) {
    const { hud, list } = mountHud();
    const root = list.closest('.gods-vision-hud')!;
    const keys = () => [...root.querySelectorAll<HTMLButtonElement>('button[data-layer]')].map(btn => btn.dataset.layer);
    assert.deepEqual(keys(), supportedGlobeLayers);
    hud.updateLayerCounts(new Map([['weatherRadar', 0], ['terrain', 5]]));
    assert.deepEqual(keys(), supportedGlobeLayers);
    assert.equal(root.querySelector('[data-layer="weatherRadar"] .ge-layer-count')?.textContent, '');
    const autoFollow = root.querySelector<HTMLButtonElement>('[data-layer="autoFollow"]')!;
    assertPressed(autoFollow, remounted);
    autoFollow.click();
    assertPressed(autoFollow, !remounted);
    const stored = JSON.parse(happyWindow.localStorage.getItem(key)!);
    for (const [name, value] of Object.entries(saved)) assert.equal(stored[name], value, name);
    hud.destroy();
  }
});

test('configured HUD layers expose saved selections on remount and keep them through count refreshes', async t => {
  const { DEFAULT_GODS_VISION_LAYERS } = await import('@/config/gods-vision-layers.ts');
  const configured = Object.entries(DEFAULT_GODS_VISION_LAYERS);
  assert.deepEqual(configured.filter(([, layer]) => layer.planned === true).map(([key]) => key),
    ['terrain', 'aircraft3d', 'entityGraph', 'rfCoverage', 'timeline']);
  const layers = configured.filter(([, layer]) => layer.category !== 'aesthetic' && !layer.planned);
  t.after(() => happyWindow.localStorage.removeItem('crystalball-gods-vision-layers'));
  const { hud, list } = mountHud();
  const root = list.closest('.gods-vision-hud')!;
  const calls: [string, boolean][] = [];
  hud.setOnLayerToggle((key, enabled) => calls.push([key, enabled]));
  for (const [key, layer] of layers) {
    const button = root.querySelector<HTMLButtonElement>(`button[data-layer="${key}"]`)!;
    assertPressed(button, layer.enabled);
    button.click();
    assertPressed(button, !layer.enabled);
  }
  assert.deepEqual(calls, layers.map(([key, layer]) => [key, !layer.enabled]));
  hud.destroy();
  const restored = mountHud();
  const next = restored.list.closest('.gods-vision-hud')!;
  restored.hud.updateLayerCounts(new Map([['earthquakes', 13]]));
  assert.equal(next.querySelector('[data-layer="earthquakes"] .ge-layer-count')?.textContent, '13');
  for (const [key, layer] of layers) {
    assertPressed(next.querySelector<HTMLButtonElement>(`button[data-layer="${key}"]`)!, !layer.enabled);
  }
  restored.hud.destroy();
});

test('HUD commands remain ordinary buttons without a pressed state', () => {
  const { hud, list } = mountHud();
  const root = list.closest('.gods-vision-hud')!;
  const commands = [...root.querySelectorAll<HTMLButtonElement>('button')].filter(button =>
    button.matches('.ge-autofollow-skip, .ge-exit-btn') || ['SNAP', 'NAV'].includes(button.textContent ?? ''),
  );
  assert.equal(commands.length, 4);
  for (const command of commands) {
    assert.equal(command.hasAttribute('aria-pressed'), false, command.textContent);
    command.click();
    assert.equal(command.hasAttribute('aria-pressed'), false, command.textContent);
  }
  hud.destroy();
});
