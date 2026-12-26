import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import '../../../tests/panels/register-hook.mjs';
import type { DashboardSnapshot } from '../../services/storage';

const storage = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/src/services/storage.ts')) return nextLoad(url, context);
    return {
      format: 'module', shortCircuit: true,
      source: 'export const snapshots = []; export async function getSnapshots() { return snapshots.slice(); }',
    };
  },
});
const { PlaybackControl } = await import('../PlaybackControl');
const { snapshots } = await import('../../services/storage') as unknown as { snapshots: DashboardSnapshot[] };
storage.deregister();

async function playback(t: TestContext, count = 3) {
  const browser = new Window();
  const globals = { document: browser.document, Element: browser.Element, KeyboardEvent: browser.KeyboardEvent, Event: browser.Event };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(async () => {
    snapshots.length = 0;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await browser.happyDOM.abort();
  });
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (let timestamp = count; timestamp > 0; timestamp--) {
    snapshots.push({ timestamp, events: [], predictions: [], marketPrices: {}, hotspotLevels: {} });
  }
  const control = new PlaybackControl();
  const root = control.getElement();
  document.body.append(root);
  const calls: (number | null)[] = [];
  control.onSnapshot(snapshot => calls.push(snapshot?.timestamp ?? null));
  const button = (name: string) => root.querySelector<HTMLButtonElement>('.playback-' + name)!;
  const dots = () => [...root.querySelectorAll<HTMLButtonElement>('.playback-dot')];
  const active = () => dots().filter(dot => dot.classList.contains('active')).map(dot => Number(dot.dataset.index));
  const toggle = async () => {
    button('toggle').click();
    await new Promise(resolve => setImmediate(resolve));
  };
  await toggle();
  return { button, dots, active, calls, toggle, slider: root.querySelector<HTMLInputElement>('.playback-slider')! };
}

test('selecting a snapshot keeps the focused button through auto advance and return to live', async t => {
  const { button, dots, active, calls, slider } = await playback(t);
  const first = dots()[0]!;
  first.focus();
  first.click();
  assert.ok(first === document.activeElement && first === dots()[0]);
  assert.deepEqual(active(), [0]);
  assert.deepEqual(calls, [1]);
  button('play').click();
  t.mock.timers.tick(1200);
  assert.ok(first === document.activeElement && first === dots()[0]);
  assert.equal(slider.value, '1');
  assert.deepEqual(active(), [1]);
  assert.deepEqual(calls, [1, 1, 2]);
  button('live').click();
  t.mock.timers.tick(1200);
  assert.ok(first === document.activeElement && first === dots()[0]);
  assert.equal(slider.value, '2');
  assert.deepEqual(active(), [2]);
  assert.deepEqual(calls, [1, 1, 2, null]);
  assert.equal(document.body.classList.contains('playback-mode'), false);
});

test('sparse dots track snapshot indexes including endpoints and clear on an omitted index', async t => {
  const { dots, active, calls, slider } = await playback(t, 38);
  const original = dots();
  assert.deepEqual(original.map(dot => Number(dot.dataset.index)), [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 37]);
  assert.deepEqual(active(), [37]);
  original[0]!.click();
  assert.deepEqual(active(), [0]);
  original[1]!.click();
  assert.deepEqual(active(), [3]);
  slider.value = '1';
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  assert.deepEqual(active(), []);
  original.at(-1)!.click();
  assert.deepEqual(active(), [37]);
  assert.deepEqual(calls, [1, 4, 2, 38]);
});

test('reopening refreshes the saved list and old detached dots cannot select new entries', async t => {
  const { dots, active, calls, toggle } = await playback(t);
  const old = dots()[0]!;
  await toggle();
  snapshots.splice(1);
  await toggle();
  assert.equal(old.isConnected, false);
  assert.equal(dots().length, 1);
  assert.deepEqual(active(), [0]);
  old.click();
  assert.deepEqual(calls, []);
  dots()[0]!.click();
  assert.deepEqual(calls, [3]);
});

test('only repeated Enter on a dot suppresses native activation', async t => {
  const { button, dots, calls } = await playback(t);
  const dot = dots()[0]!;
  dot.focus();
  const allowed = (target: HTMLButtonElement, key: string, repeat: boolean) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
  assert.equal(allowed(dot, 'Enter', true), false);
  assert.equal(allowed(dot, 'Enter', false), true);
  assert.equal(allowed(dot, ' ', false), true);
  assert.equal(allowed(dot, ' ', true), true);
  assert.equal(allowed(button('play'), 'Enter', true), true);
  assert.deepEqual(calls, []);
});
