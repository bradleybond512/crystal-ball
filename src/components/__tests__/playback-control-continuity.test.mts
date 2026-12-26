import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import '../../../tests/panels/register-hook.mjs';
import type { DashboardSnapshot } from '../../services/storage';

interface Read {
  resolve(rows: DashboardSnapshot[]): void;
  reject(error: Error): void;
}
const storage = registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/src/services/storage.ts')) return nextLoad(url, context);
    return {
      format: 'module', shortCircuit: true,
      source: 'export const reads = []; export function getSnapshots() { return new Promise((resolve, reject) => reads.push({resolve, reject})); }',
    };
  },
});
const { PlaybackControl } = await import('../PlaybackControl');
const { reads } = await import('../../services/storage') as unknown as { reads: Read[] };
storage.deregister();

const selected = Date.UTC(2026, 3, 4, 10, 20);
const older = selected - 60000;
const newer = selected + 60000;

function mount(t: TestContext) {
  const browser = new Window();
  const globals = { document: browser.document, Element: browser.Element, Event: browser.Event };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  t.after(async () => {
    reads.length = 0;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await browser.happyDOM.abort();
  });
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const control = new PlaybackControl();
  const root = control.getElement();
  document.body.append(root);
  const calls: (number | null)[] = [];
  control.onSnapshot(snapshot => calls.push(snapshot?.timestamp ?? null));
  const button = (name: string) => root.querySelector<HTMLButtonElement>('.playback-' + name)!;
  const slider = root.querySelector<HTMLInputElement>('.playback-slider')!;
  const time = () => root.querySelector('.playback-time')!.textContent!;
  const narrative = () => root.querySelector('.playback-narrative')!.textContent!;
  const active = () => root.querySelector<HTMLElement>('.playback-dot.active')?.dataset.index;
  const open = () => {
    button('toggle').click();
    const read = reads.shift();
    assert.ok(read);
    return async (times: number[] | Error, criticalCount = 0) => {
      if (times instanceof Error) read.reject(times);
      else read.resolve(times.map(timestamp => ({
        timestamp, events: [], predictions: [], marketPrices: {}, hotspotLevels: {},
        watchlistSummary: { criticalCount, highCount: 0, watchedCountries: [] },
      })));
      await new Promise(resolve => setImmediate(resolve));
    };
  };
  const select = async () => {
    await open()([newer, selected, older]);
    button('dot[data-index="1"]').click();
    assert.deepEqual(calls, [selected]);
    assert.ok(narrative().includes(new Date(selected).toISOString()));
  };
  const locked = () => {
    assert.ok(root.querySelector('.playback-dot') === null);
    assert.equal(slider.disabled, true);
    for (const action of ['start', 'prev', 'play', 'next', 'end']) {
      assert.equal(button('btn[data-action="' + action + '"]').disabled, true, action);
    }
    for (const name of ['live', 'close', 'toggle']) assert.equal(button(name).disabled, false, name);
  };
  return { control, calls, button, slider, time, narrative, active, open, select, locked };
}

test('refresh keeps the exact timestamp across index changes and cannot activate old controls while reading', async t => {
  const { calls, button, slider, time, narrative, active, open, select, locked } = mount(t);
  await select();
  const prior = { time: time(), narrative: narrative() };
  const stale = button('dot');
  button('toggle').click();
  const finish = open();
  assert.match(time(), /common\.loading/);
  locked();
  stale.click();
  button('play').click();
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  assert.deepEqual(calls, [selected]);
  await finish([newer, older, selected, older - 60000], 3);
  assert.equal(slider.disabled, false);
  assert.equal(slider.value, '2');
  assert.equal(active(), '2');
  assert.deepEqual({ time: time(), narrative: narrative() }, prior);
  assert.deepEqual(calls, [selected]);
  button('btn[data-action="next"]').click();
  assert.deepEqual(calls, [selected, newer]);
});

for (const action of ['close', 'live']) test(action + ' retires a pending refresh even if it settles after reopening', async t => {
  const { calls, button, slider, time, active, open, select, control } = mount(t);
  await select();
  button('toggle').click();
  const late = open();
  button(action).click();
  assert.equal(control.isInPlaybackMode(), false);
  assert.equal(document.body.classList.contains('playback-mode'), false);
  assert.deepEqual(calls, [selected, null]);
  if (action === 'live') button('toggle').click();
  await open()([newer, older]);
  assert.equal(active(), '1');
  button('dot').click();
  const current = time();
  await late(action === 'close' ? [selected] : new Error('obsolete'));
  assert.equal(slider.max, '1');
  assert.equal(active(), '0');
  assert.equal(time(), current);
  assert.deepEqual(calls, [selected, null, older]);
});

test('Live and collapsing playback each invalidate delayed reads before any subsequent open', async t => {
  const { calls, button, time, open, select, locked } = mount(t);
  await select();
  button('toggle').click();
  const hidden = open();
  button('toggle').click();
  await hidden([selected]);
  locked();
  assert.deepEqual(calls, [selected]);
  const pending = open();
  button('live').click();
  await pending([selected]);
  assert.equal(time(), 'components.playback.live');
  locked();
  assert.deepEqual(calls, [selected, null]);
});

for (const [name, response] of [
  ['one millisecond off', [selected + 1, newer]],
  ['empty', []],
  ['rejected', new Error('private storage failure')],
] as const) test(name + ' refresh marks history unavailable until the exact time returns', async t => {
  const { calls, button, time, narrative, active, open, select, locked, control } = mount(t);
  await select();
  const prior = time();
  const originalNarrative = narrative();
  button('toggle').click();
  await open()(response instanceof Error ? response : [...response]);
  assert.equal(control.isInPlaybackMode(), true);
  assert.equal(document.body.classList.contains('playback-mode'), true);
  assert.ok(time().includes(response instanceof Error ? 'common.failedToLoad' : 'common.noDataAvailable'));
  assert.ok(time().includes(prior));
  assert.doesNotMatch(time() + narrative(), /2026-04-04|private storage failure/);
  locked();
  assert.deepEqual(calls, [selected]);
  button('toggle').click();
  await open()([selected, newer], 3);
  assert.equal(active(), '0');
  assert.equal(time(), prior);
  assert.equal(narrative(), originalNarrative);
  assert.deepEqual(calls, [selected]);
  button('live').click();
  assert.deepEqual(calls, [selected, null]);
});
