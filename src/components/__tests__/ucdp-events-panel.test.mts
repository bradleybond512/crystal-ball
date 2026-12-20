import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { UcdpGeoEvent } from '../../types';
import { Window } from 'happy-dom';
import '../../../tests/panels/register-hook.mjs';

const happyWindow = new Window({ url: 'https://crystalball.app/' });
const globals = globalThis as unknown as Record<string, unknown>;
Object.assign(globals, {
  window: happyWindow,
  document: happyWindow.document,
  HTMLElement: happyWindow.HTMLElement,
  Element: happyWindow.Element,
  Node: happyWindow.Node,
  Event: happyWindow.Event,
  CustomEvent: happyWindow.CustomEvent,
  localStorage: happyWindow.localStorage,
  sessionStorage: happyWindow.sessionStorage,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  IntersectionObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
});
Object.defineProperty(globalThis, 'navigator', { value: happyWindow.navigator, configurable: true });
Object.defineProperty(globalThis, 'location', { value: happyWindow.location, configurable: true });
globals.getComputedStyle = happyWindow.getComputedStyle.bind(happyWindow);
globals.matchMedia = happyWindow.matchMedia.bind(happyWindow);

const { UcdpEventsPanel } = await import('../UcdpEventsPanel.ts');

test('web construction resolves to a static desktop-required state', () => {
  const panel = new UcdpEventsPanel();
  try {
    const content = panel.getContentElement();
    assert.match(content.textContent, /desktop app/i);
    assert.equal(content.querySelector('.panel-loading-radar'), null);
    assert.equal(content.querySelector('.config-error-settings-btn'), null);
  } finally {
    panel.destroy();
  }
});

test('desktop construction without a UCDP token resolves to actionable configuration', () => {
  Object.defineProperty(happyWindow, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  const panel = new UcdpEventsPanel();
  try {
    const content = panel.getContentElement();
    assert.match(content.textContent, /UCDP API token/i);
    assert.equal(content.querySelector('.panel-loading-radar'), null);
    assert.match(content.querySelector('.config-error-settings-btn')?.textContent ?? '', /settings/i);
  } finally {
    panel.destroy();
    delete (happyWindow as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  }
});

const stateEvent: UcdpGeoEvent = {
  id: 'a', country: 'First', type_of_violence: 'state-based', latitude: 0, longitude: -3,
  date_start: '2026-01-01', date_end: '2026-01-01', side_a: 'A', side_b: 'B',
  deaths_best: 2, deaths_low: 1, deaths_high: 3, source_original: 'fixture',
};
const nonStateEvent: UcdpGeoEvent = {
  ...stateEvent, id: 'b', country: 'Second', type_of_violence: 'non-state', latitude: 12, longitude: 0,
};

function mountEvents(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = new UcdpEventsPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const clicks: number[][] = [];
  panel.setEventClickHandler((lat, lon) => clicks.push([lat, lon]));
  const render = () => t.mock.timers.tick(200);
  const click = (selector: string) => {
    const target = root.querySelector<HTMLElement>(selector);
    assert.ok(target, selector);
    target.click();
  };
  panel.setEvents([stateEvent, nonStateEvent]);
  render();
  assert.equal(root.querySelector('.ucdp-country')?.textContent, 'First');
  return { panel, root, clicks, render, click };
}

test('the first category count click switches rows and leaves the new category interactive', (t) => {
  const { root, clicks, render, click } = mountEvents(t);
  click('[data-tab="non-state"] .ucdp-tab-count');
  render();
  assert.equal(root.querySelector('.ucdp-tab-active')?.getAttribute('data-tab'), 'non-state');
  assert.equal(root.querySelector('.ucdp-country')?.textContent, 'Second');
  click('.ucdp-deaths span');
  assert.deepEqual(clicks, [[12, 0]]);
  click('[data-tab="state-based"]');
  render();
  assert.equal(root.querySelector('.ucdp-country')?.textContent, 'First');
});

test('first and replaced rows send only their current coordinates to the current map handler', (t) => {
  const { panel, clicks, render, click } = mountEvents(t);
  click('.ucdp-country');
  assert.deepEqual(clicks, [[0, -3]]);
  panel.setEvents([{ ...stateEvent, latitude: -5, longitude: 40 }]);
  render();
  const replacement: number[][] = [];
  panel.setEventClickHandler((lat, lon) => replacement.push([lat, lon]));
  click('.ucdp-country');
  assert.deepEqual(replacement, [[-5, 40]]);
  assert.deepEqual(clicks, [[0, -3]]);
});

test('identical event refreshes still produce exactly one map action per row click', (t) => {
  const { panel, clicks, render, click } = mountEvents(t);
  for (let i = 0; i < 2; i++) {
    panel.setEvents([stateEvent, nonStateEvent]);
    render();
  }
  click('.ucdp-range');
  assert.deepEqual(clicks, [[0, -3]]);
});
