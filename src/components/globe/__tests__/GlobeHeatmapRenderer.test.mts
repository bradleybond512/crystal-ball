import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { Color, CustomDataSource, Viewer } from 'cesium';
import { Window, type HTMLButtonElement, type HTMLInputElement } from 'happy-dom';
import { GlobeHeatmapToggle, type GlobeHeatmapChangedEvent } from '../../gods-vision/GlobeHeatmapToggle.ts';

import { GlobeHeatmapRenderer, mapToggleDomain, GLOBE_HEATMAP_CHANGED_EVENT } from '../GlobeHeatmapRenderer.ts';

// ── mapToggleDomain ───────────────────────────────────────────────────

test('mapToggleDomain: seismic stays seismic', () => {
  assert.equal(mapToggleDomain('seismic'), 'seismic');
});

test('mapToggleDomain: legacy "fire" maps to wildfire', () => {
  assert.equal(mapToggleDomain('fire'), 'wildfire');
});

test('mapToggleDomain: native "wildfire" passes through', () => {
  assert.equal(mapToggleDomain('wildfire'), 'wildfire');
});

test('mapToggleDomain: weather + infrastructure pass through', () => {
  assert.equal(mapToggleDomain('weather'), 'weather');
  assert.equal(mapToggleDomain('infrastructure'), 'infrastructure');
});

test('mapToggleDomain: legacy unmapped tags (cyber/conflict) → null', () => {
  assert.equal(mapToggleDomain('cyber'), null);
  assert.equal(mapToggleDomain('conflict'), null);
});

test('mapToggleDomain: null / undefined / empty → null', () => {
  assert.equal(mapToggleDomain(null), null);
  assert.equal(mapToggleDomain(undefined), null);
  assert.equal(mapToggleDomain(''), null);
});

test('GLOBE_HEATMAP_CHANGED_EVENT: stable event name', () => {
  assert.equal(GLOBE_HEATMAP_CHANGED_EVENT, 'wm:globe-heatmap-changed');
});

const dom = new Window();
Object.assign(globalThis, { document: dom.document, CustomEvent: dom.CustomEvent });
after(() => dom.happyDOM.abort());

const points = [{ lat: 0, lon: 0, intensity: 2 }, { lat: 4, lon: 3, intensity: 7 }];

function mount(t: TestContext) {
  let source!: CustomDataSource;
  const requests: { signal: AbortSignal; resolve: (data: typeof points) => void }[] = [];
  const fetcher = (_base: string, signal: AbortSignal) =>
    new Promise<typeof points>(resolve => requests.push({ signal, resolve }));
  const viewer = { dataSources: { add(data: CustomDataSource) { source = data; }, remove() {} } };
  const renderer = new GlobeHeatmapRenderer(viewer as unknown as Viewer, {
    baseUrl: () => '',
    fetchers: { seismic: fetcher, wildfire: fetcher, weather: fetcher, infrastructure: fetcher },
  });
  const toggle = new GlobeHeatmapToggle(document.body);
  const events: GlobeHeatmapChangedEvent['detail'][] = [];
  const record = (event: Event) => events.push((event as GlobeHeatmapChangedEvent).detail);
  document.addEventListener(GLOBE_HEATMAP_CHANGED_EVENT, record);
  renderer.mount();
  toggle.mount();
  t.after(() => {
    document.removeEventListener(GLOBE_HEATMAP_CHANGED_EVENT, record);
    toggle.destroy();
    renderer.destroy();
  });
  const slider = dom.document.querySelector<HTMLInputElement>('input[type=range]')!;
  function button(domain: string) {
    const control = dom.document.querySelector<HTMLButtonElement>(`button[data-domain="${domain}"]`);
    assert.ok(control, domain);
    return control;
  }
  return {
    renderer, requests, slider, toggle, events, button,
    select(domain: string) { button(domain).click(); },
    slide(percent: number) {
      slider.value = String(percent);
      slider.dispatchEvent(new dom.Event('input'));
    },
    entities: () => [...source.entities.values],
    colors: () => source.entities.values.map(entity => entity.rectangle!.material!.getValue().color as Color),
  };
}

function checkOpacity(colors: Color[], scale: number) {
  assert.equal(colors.length, 2);
  for (const [i, intensity] of [0.35, 0.75].entries()) {
    assert.ok(Math.abs(colors[i]!.alpha - intensity * scale) <= 1 / 255,
      `cell ${i} alpha ${colors[i]!.alpha} should be ${intensity} × ${scale}`);
  }
}

test('heatmap slider scales both intensities locally and restores them from zero', async t => {
  const h = mount(t);
  h.select('seismic');
  h.requests[0]!.resolve(points);
  await settle();
  const cells = h.entities();
  const rgb = () => h.colors().map(c => [c.red, c.green, c.blue]);
  const original = rgb();
  assert.equal(h.slider.value, '60');
  checkOpacity(h.colors(), 0.6);
  for (const percent of [0, 100, 25, 60]) {
    h.slide(percent);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(rgb(), original);
    for (const [i, entity] of cells.entries()) assert.ok(h.entities()[i] === entity);
    checkOpacity(h.colors(), percent / 100);
  }
});

test('pending heatmap uses the latest slider value and real domain changes clear cells', async t => {
  const h = mount(t);
  h.select('seismic');
  h.slide(0);
  h.slide(25);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]!.signal.aborted, false);
  h.requests[0]!.resolve(points);
  await settle();
  checkOpacity(h.colors(), 0.25);
  h.select('fire');
  assert.equal(h.renderer.getActiveDomain(), 'wildfire');
  assert.equal(h.renderer.cellCount(), 0);
  assert.equal(h.requests.length, 2);
  h.requests[1]!.resolve([]);
  await settle();
  assert.equal(h.renderer.cellCount(), 0);
  h.select('fire');
  assert.equal(h.renderer.getActiveDomain(), null);
  assert.equal(h.requests.length, 2);
});

test('same-domain refresh cannot be overwritten by a superseded heatmap response', async t => {
  const h = mount(t);
  const older = h.renderer.setDomain('seismic');
  const newer = h.renderer.setDomain('seismic');
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[0]!.signal.aborted, true);
  h.requests[1]!.resolve(points);
  await newer;
  checkOpacity(h.colors(), 1);
  h.requests[0]!.resolve([]);
  await older;
  checkOpacity(h.colors(), 1);
});

test('destroyed heatmap ignores late data and slider events', async t => {
  const h = mount(t);
  h.select('seismic');
  h.renderer.destroy();
  assert.equal(h.renderer.getActiveDomain(), null);
  assert.equal(h.requests[0]!.signal.aborted, true);
  h.requests[0]!.resolve(points);
  await settle();
  assert.equal(h.renderer.cellCount(), 0);
  h.slide(10);
  assert.equal(h.requests.length, 1);
});

test('event opacity stays bounded and legacy events retain the current scale', async t => {
  const h = mount(t);
  h.select('seismic');
  h.requests[0]!.resolve(points);
  await settle();
  for (const [opacity, scale] of [[undefined, 0.6], [3, 1], [-1, 0], [NaN, 0], [Infinity, 0], ['1', 0]] as const) {
    const state = opacity === undefined ? { selected: 'seismic' } : { selected: 'seismic', opacity };
    document.dispatchEvent(new CustomEvent(GLOBE_HEATMAP_CHANGED_EVENT, { detail: { state } }));
    assert.equal(h.requests.length, 1);
    checkOpacity(h.colors(), scale);
  }
});

test('Heatmap groups four named choices with only Seismic and Fire enabled', t => {
  const { button, events } = mount(t);
  const buttons = [...dom.document.querySelectorAll<HTMLButtonElement>('button')];
  assert.deepEqual(buttons.map(b => b.textContent), ['Seismic', 'Fire', 'Cyber', 'Conflict']);
  assert.deepEqual(buttons.map(b => b.disabled), [false, false, true, true]);
  const group = button('seismic').closest('[role="group"]');
  assert.equal(group?.getAttribute('aria-label'), 'Heatmap');
  for (const control of buttons) {
    assert.equal(control.type, 'button');
    assert.equal(control.getAttribute('aria-pressed'), 'false');
    if (control.disabled) assert.equal(control.title, 'Unavailable on the globe');
    assert.ok(group?.contains(control));
  }
  assert.equal(events.length, 0);
});

test('supported heatmaps announce selection, switch layers and toggle off without losing focus', async t => {
  const h = mount(t);
  const seismic = h.button('seismic');
  const fire = h.button('fire');
  for (const [control, selected, layer] of [[seismic, 'seismic', 'seismic'], [fire, 'fire', 'wildfire'], [fire, null, null]] as const) {
    control.focus();
    control.click();
    assert.equal(h.requests.length, selected === 'seismic' ? 1 : 2);
    if (selected) h.requests[h.requests.length - 1]!.resolve(points);
    await settle();
    assert.ok(dom.document.activeElement === control);
    assert.equal(seismic.getAttribute('aria-pressed'), String(selected === 'seismic'));
    assert.equal(fire.getAttribute('aria-pressed'), String(selected === 'fire'));
    assert.equal(h.events.length, 1);
    const { state, configs } = h.events.shift()!;
    assert.equal(state.selected, selected);
    assert.deepEqual(configs.map(c => c.id), ['heatmap-seismic', 'heatmap-fire', 'heatmap-cyber', 'heatmap-conflict']);
    assert.deepEqual(configs.filter(c => c.visible).map(c => c.id), selected ? ['heatmap-' + selected] : []);
    assert.equal(h.renderer.getActiveDomain(), layer);
    assert.equal(h.renderer.cellCount(), selected ? 2 : 0);
  }
});

for (const [active, layer, unsupported] of [['seismic', 'seismic', 'cyber'], ['fire', 'wildfire', 'conflict']] as const) {
  test(`${unsupported} cannot interrupt pending or rendered ${active} cells`, async t => {
    const h = mount(t);
    h.select(active);
    function tryUnsupported() {
      h.select(unsupported);
      // happy-dom suppresses MouseEvent on disabled buttons. Deliver a synthetic click to catch stray listeners.
      assert.equal(h.button(unsupported).dispatchEvent(new dom.Event('click', { bubbles: true })), true);
      assert.equal(h.events.length, 1);
      assert.equal(h.requests.length, 1);
      assert.equal(h.requests[0]!.signal.aborted, false);
      assert.equal(h.toggle.getState().selected, active);
      assert.equal(h.renderer.getActiveDomain(), layer);
      assert.equal(h.button(active).getAttribute('aria-pressed'), 'true');
      assert.equal(h.button(unsupported).getAttribute('aria-pressed'), 'false');
    }
    tryUnsupported();
    h.requests[0]!.resolve(points);
    await settle();
    const cells = h.entities();
    assert.equal(cells.length, 2);
    tryUnsupported();
    assert.equal(h.renderer.cellCount(), 2);
    for (const [i, cell] of cells.entries()) assert.ok(h.entities()[i] === cell);
  });
}
