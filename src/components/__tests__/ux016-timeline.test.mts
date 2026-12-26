import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import { JulianDate } from 'cesium';
import { HelpOverlay } from '../HelpOverlay.ts';
import { createShortcutRegistry } from '../../services/keyboard/shortcut-registry.ts';
import { GlobeTimeMachine } from '../GlobeTimeMachine.ts';
import { TimeScrubberHud } from '../TimeScrubberHud.ts';
import { Globe4DManager } from '../gods-vision/Globe4DManager.ts';
import { GlobeSwimlane } from '../gods-vision/GlobeSwimlane.ts';
import { FreeFlyCamera } from '../gods-vision/FlyMode/FreeFlyCamera.ts';
import { GlobeTimelineSync } from '../gods-vision/GlobeTimelineSync.ts';
import { addTimelineEvent, pruneOlderThan } from '../../services/timeline-scrubber.ts';

const NOW = Date.UTC(2026, 10, 25, 12);
const DAY = 86_400_000;
const dom = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom, document: dom.document, HTMLElement: dom.HTMLElement,
  Element: dom.Element, Node: dom.Node, CustomEvent: dom.CustomEvent,
});

function harness(t: TestContext) {
  dom.document.body.replaceChildren();
  let elapsed = 0;
  let wall = NOW;
  let sequence = 0;
  let visibility = 'visible';
  const pending = new Map<number, { at: number; callback: () => void; repeat: number; kind: string }>();
  const schedule = (callback: () => void, delay = 0, repeat = 0, kind = 'timeout') => {
    const id = ++sequence;
    pending.set(id, { at: elapsed + delay, callback, repeat, kind });
    return id;
  };
  const timeout = (callback: () => void, delay = 0) => schedule(callback, delay);
  const interval = (callback: () => void, delay = 0) => schedule(callback, delay, delay, 'interval');
  const cancel = (id: number) => { pending.delete(Number(id)); };
  t.mock.method(Date, 'now', () => wall + elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(globalThis, 'setTimeout', timeout);
  t.mock.method(globalThis, 'clearTimeout', cancel);
  t.mock.method(globalThis, 'setInterval', interval);
  t.mock.method(globalThis, 'clearInterval', cancel);
  t.mock.method(dom, 'setTimeout', timeout);
  t.mock.method(dom, 'clearTimeout', cancel);
  t.mock.method(dom, 'setInterval', interval);
  t.mock.method(dom, 'clearInterval', cancel);
  Object.assign(globalThis, {
    requestAnimationFrame: (cb: (ms: number) => void) => schedule(() => cb(elapsed), 16, 0, 'raf'),
    cancelAnimationFrame: cancel,
  });
  Object.defineProperty(dom.document, 'visibilityState', { configurable: true, get: () => visibility });
  Object.defineProperty(dom.document, 'hidden', { configurable: true, get: () => visibility === 'hidden' });
  pruneOlderThan(-1);
  const parent = dom.document.createElement('div');
  dom.document.body.append(parent);
  const filters: Array<number | null> = [];
  const viewer = { clock: { currentTime: JulianDate.fromDate(new Date(NOW)), shouldAnimate: false, multiplier: 1 } };
  const controller = new GlobeTimeMachine(viewer as never, { applyTimeFilter: (ms: number | null) => filters.push(ms) } as never);
  controller.mount();
  t.after(() => controller.destroy());
  return {
    parent, controller, filters, viewer, pending,
    advance(ms: number) {
      const end = elapsed + ms;
      let executions = 0;
      while (true) {
        const next = [...pending].sort((a, b) => a[1].at - b[1].at).find(([, value]) => value.at <= end);
        if (!next) break;
        assert.ok(++executions < 10000, 'scheduler must remain bounded');
        const [id, task] = next;
        elapsed = task.at;
        pending.delete(id);
        if (task.repeat) pending.set(id, { ...task, at: elapsed + task.repeat });
        task.callback();
      }
      elapsed = end;
    },
    wallJump(ms: number) { wall += ms; },
    visible(value: boolean) {
      visibility = value ? 'visible' : 'hidden';
      dom.document.dispatchEvent(new dom.Event('visibilitychange'));
    },
  };
}

function button(parent: ParentNode, text: string) {
  const result = [...parent.querySelectorAll('button')].find(el => el.textContent === text);
  assert.ok(result, `button ${text} exists`);
  return result;
}

function key(target: EventTarget, value = ' ', extras = {}) {
  const event = new dom.KeyboardEvent('keydown', { key: value, code: value === ' ' ? 'Space' : value, bubbles: true, cancelable: true, ...extras });
  target.dispatchEvent(event);
  return event;
}

test('mounted controller publishes immutable state without duplicate controls', t => {
  const h = harness(t);
  const state = h.controller.getState();
  assert.ok(Object.isFrozen(state));
  assert.deepEqual(state, { cursorMs: NOW, anchorMs: NOW, playing: false, speed: 1, mode: 'latest' });
  assert.equal(h.parent.querySelectorAll('input,button').length, 0);
  const changes: unknown[] = [];
  const stop = h.controller.onStateChange(value => changes.push(value));
  h.controller.setSpeed(4);
  assert.equal(changes.length, 1, 'speed change publishes without moving cursor');
  h.controller.play();
  assert.equal(h.controller.isPlaying(), true);
  h.controller.pause();
  assert.equal((changes.at(-1) as { playing: boolean }).playing, false);
  assert.deepEqual(state, { cursorMs: NOW, anchorMs: NOW, playing: false, speed: 1, mode: 'latest' });
  stop();
  const count = changes.length;
  h.controller.setSpeed(16);
  assert.equal(changes.length, count);
});

test('finite seeks clamp to the fixed anchor and non-finite input preserves state', t => {
  const h = harness(t);
  h.wallJump(DAY * 10);
  h.controller.setTime(NOW - DAY * 2);
  assert.equal(h.controller.getCurrentMs(), NOW - DAY);
  assert.equal(h.filters.at(-1), NOW - DAY, 'explicit seek filters promptly');
  h.controller.setTime(NOW + DAY);
  assert.equal(h.controller.getCurrentMs(), NOW);
  assert.equal(h.controller.getState().anchorMs, NOW);
  for (const value of [NaN, Infinity, -Infinity]) {
    const before = h.controller.getState();
    const calls = h.filters.length;
    h.controller.setTime(value);
    assert.deepEqual(h.controller.getState(), before);
    assert.equal(h.filters.length, calls);
  }
  for (const value of [0, -1, 2, NaN, Infinity]) h.controller.setSpeed(value);
  assert.equal(h.controller.getSpeed(), 1);
  for (const value of [4, 16, 64, 1]) {
    h.controller.setSpeed(value);
    assert.equal(h.controller.getSpeed(), value);
  }
});

test('continuous playback delivers filters and cursor events at five commits per second', t => {
  const h = harness(t);
  h.controller.setTime(NOW - 10_000);
  const times: number[] = [];
  h.controller.onTimeChange(ms => times.push(ms));
  h.controller.play();
  h.filters.length = 0;
  times.length = 0;
  h.advance(199);
  assert.equal(times.length, 0);
  h.advance(801);
  assert.equal(times.length, 5);
  assert.equal(h.filters.length, 5, 'filters must not starve behind resetting debounce');
  assert.deepEqual(h.filters, times);
  assert.deepEqual(times, [200, 400, 600, 800, 1000].map(ms => NOW - 10_000 + ms));
  assert.equal(h.controller.isPlaying(), true, 'internal commits must not invoke pausing seek');
  assert.equal(h.viewer.clock.shouldAnimate, false, 'Cesium cannot advance a second clock');
  assert.equal(JulianDate.toDate(h.viewer.clock.currentTime).getTime(), times.at(-1));
  assert.equal(h.pending.size, 1);
});

test('seek pauses, endpoint playback restarts, and upper endpoint stops without drift', t => {
  const h = harness(t);
  h.controller.play();
  assert.equal(h.controller.getCurrentMs(), NOW - DAY);
  h.advance(200);
  h.controller.setTime(NOW - 100);
  assert.equal(h.controller.isPlaying(), false);
  assert.equal(h.pending.size, 0);
  assert.equal(h.filters.at(-1), NOW - 100);
  h.controller.play();
  h.advance(200);
  assert.equal(h.controller.getCurrentMs(), NOW);
  assert.equal(h.controller.isPlaying(), false);
  assert.equal(h.pending.size, 0);
  h.advance(10000);
  assert.equal(h.controller.getCurrentMs(), NOW);
});

test('Latest moves the anchor, pauses, and resets the manager immediately', t => {
  const h = harness(t);
  h.controller.play();
  h.advance(200);
  h.wallJump(3600000);
  h.controller.snapToNow();
  assert.deepEqual(h.controller.getState(), { cursorMs: NOW + 3600200, anchorMs: NOW + 3600200, playing: false, speed: 1, mode: 'latest' });
  assert.equal(h.filters.at(-1), null);
  assert.equal(h.pending.size, 0);
  assert.ok(JulianDate.equals(h.viewer.clock.currentTime, JulianDate.fromDate(new Date(NOW + 3600200))));
});

test('hidden playback cancels work and requires explicit Play without hidden catch-up', t => {
  const h = harness(t);
  h.controller.setTime(NOW - 10000);
  h.controller.play();
  h.advance(200);
  h.visible(false);
  assert.equal(h.controller.isPlaying(), false);
  assert.equal(h.pending.size, 0);
  const stopped = h.controller.getCurrentMs();
  h.advance(600000);
  h.controller.play();
  assert.equal(h.pending.size, 0, 'Play while hidden remains inert');
  h.visible(true);
  h.advance(1000);
  assert.equal(h.controller.getCurrentMs(), stopped);
  h.controller.play();
  h.advance(200);
  assert.equal(h.controller.getCurrentMs(), stopped + 200);
});

test('destroy removes listeners and makes cancelled callbacks and old controls inert', t => {
  const h = harness(t);
  const hud = new TimeScrubberHud(h.parent as never, h.controller);
  const play = button(h.parent as never, 'Play');
  play.click();
  const late = [...h.pending.values()].map(task => task.callback);
  hud.destroy();
  h.controller.destroy();
  const before = h.controller.getState();
  const filterCount = h.filters.length;
  let notifications = 0;
  const stop = h.controller.onStateChange(() => notifications++);
  for (const cb of late) cb();
  play.click();
  h.visible(false);
  h.controller.setTime(NOW - 5000);
  h.controller.snapToNow();
  assert.deepEqual(h.controller.getState(), before);
  assert.equal(h.filters.length, filterCount);
  assert.equal(notifications, 0);
  assert.equal(h.pending.size, 0);
  stop();
});

test('old callbacks cannot advance or duplicate playback after remount', t => {
  const h = harness(t);
  h.controller.play();
  const late = [...h.pending.values()][0].callback;
  h.controller.destroy();
  h.wallJump(1000);
  h.controller.mount();
  h.controller.mount();
  assert.equal(h.controller.getState().anchorMs, NOW + 1000);
  h.controller.setTime(NOW - 10000);
  h.controller.play();
  const cursor = h.controller.getCurrentMs();
  const calls = h.filters.length;
  late();
  assert.equal(h.controller.getCurrentMs(), cursor);
  assert.equal(h.filters.length, calls);
  assert.equal(h.pending.size, 1);
  h.advance(200);
  assert.equal(h.controller.getCurrentMs(), cursor + 200);
  h.visible(false);
  assert.equal(h.pending.size, 0);
});

test('HUD destruction unsubscribes and removes handlers while the controller remains usable', t => {
  const h = harness(t);
  const hud = new TimeScrubberHud(h.parent as never, h.controller);
  const play = button(h.parent as never, 'Play');
  const slider = h.parent.querySelector('input')!;
  const before = slider.value;
  hud.destroy();
  h.controller.setTime(NOW - 5000);
  assert.equal(slider.value, before, 'detached HUD stops observing state');
  play.click();
  assert.equal(h.controller.isPlaying(), false, 'detached button cannot operate live controller');
  slider.value = String(NOW - DAY);
  slider.dispatchEvent(new dom.Event('input'));
  assert.equal(h.controller.getCurrentMs(), NOW - 5000);
  const replacement = new TimeScrubberHud(h.parent as never, h.controller);
  t.after(() => replacement.destroy());
  button(h.parent as never, 'Play').click();
  assert.equal(h.controller.isPlaying(), true);
  assert.equal(h.pending.size, 1);
});

test('a consumer can pause on cursor delivery without leaving a scheduled playback task', t => {
  const h = harness(t);
  h.controller.setTime(NOW - 10000);
  const stop = h.controller.onTimeChange(() => h.controller.pause());
  h.controller.play();
  h.advance(200);
  assert.equal(h.controller.getCurrentMs(), NOW - 9800);
  assert.equal(h.controller.isPlaying(), false);
  assert.equal(h.pending.size, 0);
  stop();
  h.controller.play();
  h.advance(400);
  assert.equal(h.controller.isPlaying(), true);
  assert.equal(h.controller.getCurrentMs(), NOW - 9400);
});

test('HUD delegates controls, preserves focused slider identity, and describes current-record limits', t => {
  const h = harness(t);
  const hud = new TimeScrubberHud(h.parent as never, h.controller);
  t.after(() => hud.destroy());
  const slider = h.parent.querySelector('input[type=range]')!;
  assert.ok(slider);
  assert.equal(h.parent.querySelectorAll('input[type=range]').length, 1);
  assert.match(h.parent.textContent, /Current records/);
  assert.match(h.parent.textContent, /Filters timestamps in currently loaded data\. Positions are not historical\./);
  assert.doesNotMatch(h.parent.textContent, /\b(LIVE|Replay|Projected|Forecast)\b/i);
  assert.equal(Number(slider.max), NOW);
  assert.equal(Number(slider.min), NOW - DAY);
  slider.focus();
  slider.value = String(NOW - DAY / 2);
  slider.dispatchEvent(new dom.Event('input', { bubbles: true }));
  assert.equal(h.controller.getCurrentMs(), NOW - DAY / 2);
  assert.match(h.parent.textContent, /Selected time/);
  h.controller.setSpeed(4);
  h.controller.play();
  h.advance(200);
  assert.equal(hud.cursorMs, NOW - DAY / 2 + 800);
  assert.equal(h.parent.querySelector('input[type=range]'), slider);
  assert.equal(dom.document.activeElement, slider);
  assert.equal(Number(slider.value), hud.cursorMs);
  assert.equal(button(h.parent as never, 'Pause').getAttribute('aria-pressed'), 'true');
  const speed = h.parent.querySelector('select')!;
  speed.value = '16';
  speed.dispatchEvent(new dom.Event('change', { bubbles: true }));
  assert.equal(h.controller.getSpeed(), 16);
  button(h.parent as never, 'Latest').click();
  assert.equal(h.controller.isLive(), true);
  assert.equal(h.controller.isPlaying(), false);
  assert.equal(h.pending.size, 0, 'HUD owns no playback scheduler');
  assert.match(h.parent.textContent, /2026/);
});

test('timeline bridge uses selected cursor, retains event schema, and reports retained counts', t => {
  const h = harness(t);
  const selected = NOW - 10000;
  addTimelineEvent('fire', 0, 0, selected - 100, 'retained fire', 'high', 'fixture');
  addTimelineEvent('weather', 1, 1, selected + 300, 'future storm', 'medium', 'fixture');
  addTimelineEvent('fire', 2, 2, selected - 6 * 3600000 - 1, 'old fire', 'low', 'fixture');
  h.controller.setTime(selected);
  const events: any[] = [];
  const onCursor = (event: Event) => events.push((event as CustomEvent).detail);
  dom.document.addEventListener('wm:globe-timeline-cursor', onCursor);
  const sync = new GlobeTimelineSync(h.controller, h.parent as never);
  sync.mount();
  t.after(() => { sync.destroy(); dom.document.removeEventListener('wm:globe-timeline-cursor', onCursor); });
  assert.equal(events[0].cursorMs, selected, 'mount must use selected cursor, not wall time');
  assert.deepEqual(Object.keys(events[0]).sort(), ['countsByType', 'cursorMs', 'visible']);
  assert.deepEqual(events[0].visible.map((entry: any) => entry.event.title), ['retained fire']);
  assert.equal(events[0].countsByType.fire, 1);
  assert.match(h.parent.textContent, /1 retained timeline event/);
  h.controller.play();
  events.length = 0;
  h.advance(400);
  assert.equal(events.length, 2);
  assert.equal(events.at(-1).countsByType.weather, 1);
  assert.match(h.parent.textContent, /2 retained timeline events/);
  h.controller.setTime(NOW - DAY);
  assert.match(h.parent.textContent, /0 retained timeline events/);
  sync.destroy();
  const calls = events.length;
  h.controller.setTime(selected);
  assert.equal(events.length, calls);
  sync.mount();
  events.length = 0;
  h.controller.setTime(selected + 1000);
  assert.equal(events.length, 1, 'remount must have one subscription');
});

// Bundle the real host while replacing only unrelated WebGL, provider and overlay
// dependencies. Controller, HUD, bridge and event-store modules remain real.
async function loadHost() {
  const hostPath = path.resolve('src/components/GodsVisionView.ts');
  const source = readFileSync(hostPath, 'utf8');
  const names = new Map<string, string[]>();
  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    names.set(match[2], match[1].split(',').map(value => value.trim()).filter(value => value && !value.startsWith('type ')).map(value => value.split(/\s+as\s+/)[0]));
  }
  const real = new Set(['@/services/keyboard/shortcut-registry', '@/components/GlobeTimeMachine', '@/components/TimeScrubberHud',
    '@/components/gods-vision/GlobeTimelineSync', '@/components/gods-vision/GlobeSearch']);
  const result = await build({
    entryPoints: [hostPath], bundle: true, write: false, format: 'esm', platform: 'node',
    plugins: [{ name: 'ux016-peripheral-fixtures', setup(builder) {
      builder.onResolve({ filter: /^@\/components\/NavigationPanel$/ }, () => ({
        path: path.resolve('src/components/NavigationPanel.ts'),
      }));
      builder.onResolve({ filter: /^(maplibre-gl|\.\/maplibre-worker|@\/services\/runtime-config)$/ }, args => {
        if (args.importer.endsWith('/NavigationPanel.ts')) return { path: args.path, namespace: 'ux016-map' };
      });
      builder.onLoad({ filter: /.*/, namespace: 'ux016-map' }, () => ({ contents: `
        export function configureMapLibreWorker() {}
        export function getRuntimeConfigSnapshot() { return { secrets: {} }; }
        export class Map {
          constructor({ container }) {
            const canvas = document.createElement('canvas');
            canvas.className = 'maplibregl-canvas';
            container.append(canvas);
          }
          addControl() {} remove() {}
        }
        export class NavigationControl {}
        export class ScaleControl {}
      ` }));
      builder.onResolve({ filter: /.*/ }, args => {
        if (args.importer !== hostPath) return;
        if (real.has(args.path)) return { path: pathToFileURL(path.resolve('src', args.path.slice(2) + '.ts')).href, external: true };
        return { path: args.path, namespace: 'ux016-peripheral' };
      });
      builder.onLoad({ filter: /.*/, namespace: 'ux016-peripheral' }, args => ({ contents: (names.get(args.path) ?? []).map(name => {
        if (name === 'CesiumGlobe') return `export class CesiumGlobe { constructor(){this.cesiumViewer=globalThis.__ux016Host.viewer;this.canvas=this.cesiumViewer?.canvas;} async initialize(){} getPerformanceSnapshot(){return {updates:0,renders:0,updateMaxMs:0,renderMaxMs:0,cycleMaxMs:0,betweenMaxMs:0};} destroy(){} }`;
        if (name === 'GlobeWebcamLayer') return 'export class GlobeWebcamLayer { async mount() {} destroy() {} }';
        if (name === 'GlobeDataManager') return `export class GlobeDataManager { initialize(){} destroy(){} applyTimeFilter(ms){globalThis.__ux016Host.filters.push(ms);} }`;
        if (name === 'Globe4DManager') return `export class Globe4DManager {constructor(opts){globalThis.__ux016Host.consumer=opts.timeMachine;globalThis.__ux016Host.overlay=opts.overlayContainer;}onChange(){}destroy(){}hasActiveTier2(){return false;}isActive(){return false;} }`;
        if (name === 'logToDesktop') return 'export function logToDesktop(){}';
        if (name === 'Math') return 'export const Math = { toDegrees: radians => radians * 180 / globalThis.Math.PI };';
        if (name === 'loadBookmarks' || name === 'loadWaypoints') return `export const ${name} = () => [];`;
        if (name === 'saveBookmark') return 'export const saveBookmark = key => globalThis.__ux016Host.actions.push("bookmark " + key);';
        if (name === 'saveWaypoint') return 'export const saveWaypoint = () => globalThis.__ux016Host.actions.push("waypoint");';
        if (name === 'getMode') return 'export const getMode=()=>null;';
        if (name === 'ScreenSpaceEventType') return 'export const ScreenSpaceEventType={LEFT_CLICK:1,MOUSE_MOVE:2};';
        return `export class ${name} { constructor(){return new Proxy(this,{get:(target,key)=>key==='isActive'?false:key==='then'?undefined:()=>undefined});} }`;
      }).join('\n'), loader: 'js' }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const { GodsVisionView } = await loadHost();

function hostFixture(h: ReturnType<typeof harness>, viewer = true) {
  const state = { viewer: viewer ? { ...h.viewer, canvas: dom.document.createElement('canvas') } : null, filters: [] as Array<number | null>, consumer: null as GlobeTimeMachine | null, overlay: null as HTMLElement | null, actions: [] as string[] };
  Object.assign(globalThis, { __ux016Host: state });
  return state;
}

test('real GodsVision mount shares HUD, keyboard and existing consumer state across re-entry', async t => {
  const h = harness(t);
  h.controller.destroy();
  const state = hostFixture(h);
  const view = new GodsVisionView();
  t.after(() => view.destroy());
  await view.enter();
  const parent = dom.document.querySelector('.gods-vision-container')!;
  assert.equal(parent.querySelectorAll('.time-scrubber-hud').length, 1);
  assert.equal(parent.querySelectorAll('.ge-timeline').length, 1);
  assert.equal(parent.querySelectorAll('.ge-timeline > .time-scrubber-hud').length, 1);
  assert.equal(parent.querySelectorAll('input[type=range]').length, 1);
  assert.equal(parent.querySelectorAll('.godsvision-time-machine').length, 0);
  const controller = state.consumer!;
  assert.ok(controller instanceof GlobeTimeMachine, 'existing 4D consumer receives real controller');
  button(parent as never, 'Play').click();
  assert.equal(controller.isPlaying(), true);
  assert.equal([...h.pending.values()].filter(task => task.kind !== 'interval').length, 1);
  h.advance(200);
  assert.equal(state.filters.at(-1), controller.getCurrentMs());
  key(dom.document.body);
  assert.equal(controller.isPlaying(), false);
  assert.ok(button(parent as never, 'Play'));
  view.exit();
  assert.equal(h.pending.size, 0);
  assert.equal(parent.querySelectorAll('.time-scrubber-hud, .ge-timeline').length, 0);
  await view.enter();
  assert.equal(parent.querySelectorAll('.time-scrubber-hud').length, 1);
  assert.equal(parent.querySelectorAll('.ge-timeline').length, 1);
  assert.equal(parent.querySelectorAll('.ge-timeline > .time-scrubber-hud').length, 1);
  key(dom.document.body);
  assert.equal(state.consumer!.isPlaying(), true, 'one Space listener survives re-entry');
  assert.equal(controller.isPlaying(), false, 'old controller stays stopped');
});

test('host Space preserves interactive keys, repeat/modifiers, fly-mode and Escape precedence', async t => {
  const h = harness(t);
  h.controller.destroy();
  const state = hostFixture(h);
  const view = new GodsVisionView();
  t.after(() => view.destroy());
  await view.enter();
  const controller = state.consumer!;
  for (const html of ['<button><span>x</span></button>', '<input type="range">', '<select><option>x</option></select>', '<textarea></textarea>', '<a href="#">x</a>', '<div contenteditable="true"><span>x</span></div>', '<div role="button"><span>x</span></div>']) {
    const parent = dom.document.createElement('div');
    parent.innerHTML = html;
    dom.document.body.append(parent);
    const event = key(parent.querySelector('span') ?? parent.firstElementChild!);
    assert.equal(controller.isPlaying(), false, html);
    assert.equal(event.defaultPrevented, false, html);
    parent.remove();
  }
  for (const extras of [{ repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    key(dom.document.body, ' ', extras);
    assert.equal(controller.isPlaying(), false);
  }
  let flyExits = 0;
  view.flyMode = { isActive: true, exit: () => flyExits++, destroy() {} };
  key(dom.document.body);
  assert.equal(controller.isPlaying(), false);
  key(dom.document.body, 'Escape');
  assert.equal(flyExits, 1);
  assert.equal(view.isActive, true);
  view.flyMode = null;
  let tierClears = 0;
  view.fourD = { hasActiveTier2: () => true, clearTier2: () => tierClears++, destroy() {} };
  key(dom.document.body, 'Escape');
  assert.equal(tierClears, 1);
  assert.equal(view.isActive, true);
  view.fourD = null;
  key(dom.document.body, 'Escape');
  assert.equal(view.isActive, false);
});

async function mountGlobeSearch(t: TestContext) {
  const h = harness(t);
  h.controller.destroy();
  const state = hostFixture(h);
  const view = new GodsVisionView();
  t.after(() => view.destroy());
  await view.enter();
  const input = document.querySelector<HTMLInputElement>('.ge-search-input')!;
  input.focus();
  input.value = 'Synthetic location';
  const { actions } = state;
  view.flyMode = {
    isActive: false, destroy() {},
    enter: () => actions.push('fly'), exit: () => actions.push('exit'),
    switchSubMode: () => actions.push('submode'), toggleCockpit: () => actions.push('cockpit'),
  };
  return { view, state, input, actions };
}

async function mountGlobeHelp(t: TestContext) {
  const { view, canvas, state } = await mountTimelineHost(t);
  const { actions } = state;
  view.toggleNavigation = () => actions.push('navigation');
  view.hud = {
    toggleTerminator: () => actions.push('lighting'), updateFlyMode() {}, destroy() {},
  };
  view.flyMode = {
    isActive: false, destroy() {},
    enter: () => actions.push('fly'), exit: () => actions.push('exit'),
    toggleCockpit: () => actions.push('cockpit'),
    switchSubMode: (mode: number) => actions.push(`mode ${mode}`),
  };
  const help = new HelpOverlay(createShortcutRegistry());
  help.mount(document.body);
  t.after(() => help.destroy());
  help.show();
  const close = document.querySelector<HTMLButtonElement>('.help-close')!;
  const body = document.querySelector<HTMLElement>('.help-body')!;
  close.focus();
  return { help, close, body, canvas, view, actions, playback: state.consumer! };
}

test('visible Help owns shortcut keys even when a key lands on the globe canvas', async t => {
  const { close, canvas, actions } = await mountGlobeHelp(t);
  for (const target of [close, canvas]) {
    for (const letter of ['n', 'f', 'l']) assert.equal(key(target, letter).defaultPrevented, false);
    assert.deepEqual(actions, []);
  }
  close.click();
  for (const letter of ['n', 'f', 'l']) key(canvas, letter);
  assert.deepEqual(actions, ['navigation', 'fly', 'lighting']);
});

test('visible Help leaves bookmark shortcuts to other listeners until hidden or destroyed', async t => {
  const { help, close, body, canvas, view, actions } = await mountGlobeHelp(t);
  view.globe.cesiumViewer.camera = { positionCartographic: { height: 1000, latitude: 0, longitude: 0 }, heading: 0, pitch: 0 };
  const received: string[] = [];
  const observe = (event: KeyboardEvent) => received.push(event.key);
  window.addEventListener('keydown', observe);
  t.after(() => window.removeEventListener('keydown', observe));
  const bookmarks = (target: HTMLElement) => [
    key(target, '1', { metaKey: true }).defaultPrevented,
    key(target, '5', { ctrlKey: true }).defaultPrevented,
  ];
  for (const target of [close, body, canvas]) {
    const consumed = bookmarks(target);
    assert.deepEqual(actions, []);
    assert.deepEqual(consumed, [false, false]);
    assert.deepEqual(received.splice(0), ['1', '5']);
  }
  help.hide();
  assert.deepEqual(bookmarks(canvas), [true, true]);
  assert.deepEqual(actions, ['bookmark 1', 'bookmark 5']);
  help.show();
  assert.deepEqual(bookmarks(canvas), [false, false]);
  assert.deepEqual(actions, ['bookmark 1', 'bookmark 5']);
  help.destroy();
  assert.deepEqual(bookmarks(canvas), [true, true]);
  assert.deepEqual(actions, ['bookmark 1', 'bookmark 5', 'bookmark 1', 'bookmark 5']);
});

test('Space remains available to scroll Help without changing globe playback', async t => {
  const { help, body, canvas, playback } = await mountGlobeHelp(t);
  body.tabIndex = 0;
  body.focus();
  assert.equal(key(body).defaultPrevented, false);
  assert.equal(playback.isPlaying(), false);
  help.hide();
  assert.equal(key(canvas).defaultPrevented, true);
  assert.equal(playback.isPlaying(), true);
  help.show();
  assert.equal(key(canvas).defaultPrevented, false);
  assert.equal(playback.isPlaying(), true);
  help.destroy();
  assert.equal(key(canvas).defaultPrevented, true);
  assert.equal(playback.isPlaying(), false);
});

test('Help protects an active flight until the overlay unmounts', async t => {
  const { help, close, canvas, view, actions } = await mountGlobeHelp(t);
  view.flyMode.isActive = true;
  for (const value of ['c', '2', 'f']) key(close, value);
  assert.deepEqual(actions, []);
  help.destroy();
  for (const value of ['c', '2', 'f']) key(canvas, value);
  assert.deepEqual(actions, ['cockpit', 'mode 2', 'exit']);
});

test('globe search keeps typing local while Escape and explicit bookmarks still reach the host', async t => {
  const { view, state, input, actions } = await mountGlobeSearch(t);
  view.globe.cesiumViewer.camera = { positionCartographic: { height: 1000, latitude: 0, longitude: 0 }, heading: 0, pitch: 0 };
  view.toggleNavigation = () => actions.push('navigation');
  view.flyToTheater = () => actions.push('theater');
  view.fourD.toggle = () => actions.push('4D');
  view.fourD.isActive = () => true;
  view.fourD.setPlaybackMode = () => actions.push('playback');
  view.fourD.swimlaneZoomIn = () => actions.push('zoom');
  const bubbled: string[] = [];
  const observe = (event: KeyboardEvent) => bubbled.push(event.key);
  window.addEventListener('keydown', observe);
  t.after(() => window.removeEventListener('keydown', observe));
  const letters = ['n', 't', 'f', 'w', '1', 'd', '[', ' ', 'Tab'];
  for (const value of letters) assert.equal(key(input, value).defaultPrevented, false, value);
  assert.deepEqual(bubbled, letters);
  assert.equal(key(input, 'F', { metaKey: true }).defaultPrevented, false);
  assert.equal(key(input, 'N', { ctrlKey: true }).defaultPrevented, false);
  assert.equal(key(input, 'w', { altKey: true }).defaultPrevented, false);
  assert.equal(key(input, 'W', { shiftKey: true }).defaultPrevented, false);
  assert.equal(view.waypointTour, null);
  assert.equal(state.consumer!.isPlaying(), false);
  assert.deepEqual(actions, []);
  assert.equal(key(input, '1', { metaKey: true }).defaultPrevented, true);
  assert.equal(key(input, '5', { ctrlKey: true }).defaultPrevented, true);
  assert.deepEqual(actions, ['bookmark 1', 'bookmark 5']);
  input.blur();
  for (const value of ['n', 't', 'f', 'w', '1']) key(document.body, value);
  assert.deepEqual(actions.slice(2), ['navigation', '4D', 'fly', 'waypoint', 'theater']);
  input.focus();
  key(input, 'Escape');
  assert.equal(input.value, '');
  assert.equal(view.isActive, false);
});

test('flight ignores globe search movement and mode keys but honors release after focus moves', async t => {
  const { view, input, actions } = await mountGlobeSearch(t);
  view.flyMode.isActive = true;
  const camera = { positionCartographic: { height: 1000 }, moveForward: (distance: number) => actions.push(`forward ${distance}`) };
  const flight = new FreeFlyCamera({ camera } as never, document.createElement('canvas'));
  flight.activate();
  t.after(() => flight.deactivate());
  for (const value of 'wsadqe') {
    assert.equal(key(input, value, { code: 'Key' + value.toUpperCase() }).defaultPrevented, false, value);
  }
  for (const value of ['f', '1', 'c']) key(input, value);
  assert.equal(key(input, '1', { metaKey: true }).defaultPrevented, false);
  assert.equal(key(input, '5', { ctrlKey: true }).defaultPrevented, false);
  key(input, 'Shift', { code: 'ShiftLeft' });
  flight.update(0.1);
  assert.deepEqual(actions, []);
  input.blur();
  assert.equal(key(document.body, 'w', { code: 'KeyW' }).defaultPrevented, true);
  flight.update(0.1);
  input.focus();
  input.dispatchEvent(new dom.KeyboardEvent('keyup', { key: 'w', code: 'KeyW', bubbles: true }) as unknown as Event);
  flight.update(0.1);
  assert.deepEqual(actions, ['forward 10']);
  key(input, 'Escape');
  assert.equal(input.value, '');
  assert.deepEqual(actions, ['forward 10', 'exit']);
  assert.equal(view.isActive, true);
});

function flight(t: TestContext) {
  const h = harness(t);
  h.controller.destroy();
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  document.body.append(canvas);
  canvas.focus();
  const calls: string[] = [];
  const movement = (name: string) => (amount: number) => calls.push(name + ' ' + amount);
  const camera = {
    positionCartographic: { height: 1000 },
    moveForward: movement('forward'), moveBackward: movement('backward'),
    moveLeft: movement('left'), moveRight: movement('right'),
    moveDown: movement('down'), moveUp: movement('up'),
    lookRight: movement('yaw'), lookDown: movement('pitch'),
  };
  const controller = new FreeFlyCamera({ camera } as never, canvas);
  controller.activate();
  t.after(() => controller.deactivate());
  function key(code: string, target: Element = canvas, type = 'keydown', extras = {}) {
    const event = new dom.KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...extras });
    target.dispatchEvent(event as unknown as Event);
    return event.defaultPrevented;
  }
  function mouse(type: string, target: Element = canvas) {
    const event = new dom.MouseEvent(type, {
      button: 2, buttons: type === 'mouseup' ? 0 : 2, movementX: 10, movementY: -5, bubbles: true, cancelable: true,
    });
    target.dispatchEvent(event as unknown as Event);
    return event.defaultPrevented;
  }
  function tick() {
    controller.update(0.1);
    return calls.splice(0);
  }
  function visibility(hidden: boolean) { h.visible(!hidden); }
  function hold() {
    key('ShiftLeft');
    assert.equal(key('KeyW', canvas, 'keydown', { shiftKey: true }), true);
    mouse('mousedown');
    mouse('mousemove');
    assert.deepEqual(tick(), ['yaw 0.01', 'pitch -0.005', 'forward 100']);
  }
  return { canvas, key, mouse, tick, visibility, hold, controller };
}

for (const reason of ['window blur', 'hidden tab']) {
  test(reason + ' releases movement, speed modifiers and mouse look until fresh input', t => {
    const { canvas, hold, visibility, mouse, tick, key } = flight(t);
    hold();
    if (reason === 'window blur') window.dispatchEvent(new dom.Event('blur') as unknown as Event);
    else visibility(true);
    mouse('mousemove');
    assert.deepEqual(tick(), []);
    if (reason === 'hidden tab') visibility(false);
    else window.dispatchEvent(new dom.Event('focus') as unknown as Event);
    mouse('mousemove');
    assert.deepEqual(tick(), []);
    key('KeyW');
    assert.deepEqual(tick(), ['forward 10']);
    key('ControlRight');
    assert.deepEqual(tick(), ['forward 1']);
    key('ControlRight', canvas, 'keyup');
    key('ShiftRight');
    assert.deepEqual(tick(), ['forward 100']);
    mouse('mousedown');
    mouse('mousemove');
    assert.deepEqual(tick(), ['yaw 0.01', 'pitch -0.005', 'forward 100']);
  });
}

for (const html of [
  '<input class="ge-search-input">', '<input type="range">', '<select><option>1x</option></select>',
  '<textarea></textarea>', '<div contenteditable="true"><span tabindex="0">text</span></div>',
  '<div role="textbox"><span tabindex="0">text</span></div>',
]) {
  test('focusing ' + html + ' stops flight and leaves typing alone', t => {
    const { canvas, hold, tick, key, mouse } = flight(t);
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.append(root);
    const field = root.querySelector<HTMLElement>('span') ?? root.firstElementChild as HTMLElement;
    hold();
    field.focus();
    assert.ok(document.activeElement === field);
    mouse('mousemove');
    assert.deepEqual(tick(), []);
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ControlLeft', 'ShiftRight']) {
      assert.equal(key(code, field), false, code);
    }
    assert.deepEqual(tick(), []);
    canvas.focus();
    key('KeyW');
    assert.deepEqual(tick(), ['forward 10']);
    key('KeyW', field, 'keyup');
    assert.deepEqual(tick(), []);
  });
}

test('visible updates leave flight active, teardown releases all inputs and reactivation works once', t => {
  const { canvas, hold, controller, tick, key, mouse, visibility } = flight(t);
  hold();
  visibility(false);
  assert.deepEqual(tick(), ['forward 100']);
  assert.equal(mouse('contextmenu'), true);
  controller.deactivate();
  assert.equal(key('KeyW'), false);
  assert.equal(mouse('contextmenu'), false);
  mouse('mousedown');
  mouse('mousemove');
  assert.deepEqual(tick(), []);
  controller.activate();
  assert.deepEqual(tick(), []);
  key('ControlLeft');
  key('KeyS', canvas, 'keydown', { ctrlKey: true });
  mouse('mousedown');
  mouse('mousemove');
  assert.deepEqual(tick(), ['yaw 0.01', 'pitch -0.005', 'backward 1']);
  mouse('mouseup');
  mouse('mousemove');
  key('KeyS', canvas, 'keyup');
  assert.deepEqual(tick(), []);
});

test('hidden input cannot queue movement or right drag on return', t => {
  const { canvas, visibility, key, mouse, tick } = flight(t);
  visibility(true);
  key('ControlRight');
  key('KeyD');
  mouse('mousedown');
  visibility(false);
  mouse('mousemove');
  assert.deepEqual(tick(), []);
  key('KeyA', canvas);
  assert.deepEqual(tick(), ['left 10']);
});

test('canceled and composing movement keys stay local and editing right clicks do not start a drag', t => {
  const { canvas, key, mouse, tick } = flight(t);
  canvas.addEventListener('keydown', event => event.preventDefault(), { once: true });
  assert.equal(key('KeyQ'), true);
  assert.equal(key('KeyE', canvas, 'keydown', { isComposing: true }), false);
  assert.deepEqual(tick(), []);
  const field = document.createElement('textarea');
  document.body.append(field);
  field.focus();
  mouse('mousedown', field);
  mouse('mousemove', field);
  assert.deepEqual(tick(), []);
});

test('a repeated Ctrl+W after blur stays consumed without starting flight again', t => {
  const { canvas, key, tick } = flight(t);
  key('ControlLeft');
  assert.equal(key('KeyW', canvas, 'keydown', { ctrlKey: true }), true);
  assert.deepEqual(tick(), ['forward 1']);
  window.dispatchEvent(new dom.Event('blur') as unknown as Event);
  window.dispatchEvent(new dom.Event('focus') as unknown as Event);
  key('ControlLeft', canvas, 'keydown', { repeat: true });
  assert.equal(key('KeyW', canvas, 'keydown', { ctrlKey: true, repeat: true }), true);
  assert.deepEqual(tick(), []);
  key('KeyW', canvas, 'keyup');
  key('ControlLeft', canvas, 'keyup');
  key('KeyW');
  assert.deepEqual(tick(), ['forward 10']);
});

test('repeated movement and speed keys cannot restore held input after the window loses focus', t => {
  const { canvas, key, tick } = flight(t);
  const directions = {
    KeyW: 'forward', KeyS: 'backward', KeyA: 'left', KeyD: 'right', KeyQ: 'up', KeyE: 'down',
  };
  for (const [code, direction] of Object.entries(directions)) {
    key(code);
    key(code, canvas, 'keydown', { repeat: true });
    assert.deepEqual(tick(), [direction + ' 10']);
    window.dispatchEvent(new dom.Event('blur') as unknown as Event);
    window.dispatchEvent(new dom.Event('focus') as unknown as Event);
    assert.equal(key(code, canvas, 'keydown', { repeat: true }), true);
    assert.deepEqual(tick(), [], code);
    key(code, canvas, 'keyup');
  }
  for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight']) {
    key(code, canvas, 'keydown', { repeat: true });
    key('KeyW');
    assert.deepEqual(tick(), ['forward 10'], code);
    key('KeyW', canvas, 'keyup');
    key(code, canvas, 'keyup');
  }
});

test('Command shortcuts never arm flight when the movement key release is lost', t => {
  const { canvas, key, tick } = flight(t);
  key('MetaLeft', canvas, 'keydown', { metaKey: true });
  assert.equal(key('KeyW', canvas, 'keydown', { metaKey: true }), false);
  key('MetaLeft', canvas, 'keyup');
  assert.deepEqual(tick(), []);
  key('KeyD');
  assert.deepEqual(tick(), ['right 10']);
});

for (const code of ['MetaLeft', 'MetaRight']) {
  for (const type of ['keydown', 'keyup']) {
    test(code + ' ' + type + ' releases held flight keys without ending mouse look', t => {
      const { canvas, key, mouse, hold, tick } = flight(t);
      hold();
      assert.equal(key(code, canvas, type), false);
      mouse('mousemove');
      assert.deepEqual(tick(), ['yaw 0.01', 'pitch -0.005']);
      if (type === 'keydown') assert.equal(key(code, canvas, 'keyup'), false);
      key('KeyD');
      assert.deepEqual(tick(), ['right 10']);
    });
  }
}

test('a canceled Command shortcut still releases movement when Command down was missed', t => {
  const { canvas, key, tick } = flight(t);
  key('ControlLeft');
  key('KeyW');
  assert.deepEqual(tick(), ['forward 1']);
  canvas.addEventListener('keydown', event => event.preventDefault(), { once: true });
  assert.equal(key('KeyD', canvas, 'keydown', { metaKey: true }), true);
  assert.deepEqual(tick(), []);
  key('KeyA');
  assert.deepEqual(tick(), ['left 10']);
  assert.equal(key('KeyA', canvas, 'keyup', { metaKey: true }), false);
  assert.deepEqual(tick(), []);
});

test('deactivation unregisters the flight reset listeners', t => {
  const { controller } = flight(t);
  controller.deactivate();
  const windowAdded = t.mock.method(window, 'addEventListener');
  const windowRemoved = t.mock.method(window, 'removeEventListener');
  const documentAdded = t.mock.method(document, 'addEventListener');
  const documentRemoved = t.mock.method(document, 'removeEventListener');
  controller.activate();
  controller.deactivate();
  for (const [event, added, removed] of [
    ['blur', windowAdded, windowRemoved],
    ['visibilitychange', documentAdded, documentRemoved],
    ['focusin', documentAdded, documentRemoved],
  ] as const) {
    const registrations = added.mock.calls.filter(call => call.arguments[0] === event);
    assert.equal(registrations.length, 1, event);
    const callback = registrations[0]!.arguments[1];
    assert.ok(removed.mock.calls.some(call => call.arguments[0] === event && call.arguments[1] === callback), event);
  }
});

function wheel(target: Element, type: string, deltaY: number, { deltaX = 0, wheelDeltaX = 0, wheelDeltaY = undefined as number | undefined, ctrlKey = false, shiftKey = false } = {}) {
  const event = Object.assign(new dom.WheelEvent(type, { bubbles: true, cancelable: true, deltaY, deltaX }), {
    ctrlKey, shiftKey, wheelDeltaX, wheelDeltaY,
  });
  target.dispatchEvent(event as unknown as Event);
  return event.defaultPrevented;
}

async function mountTimelineHost(t: TestContext) {
  const h = harness(t);
  h.controller.destroy();
  const state = hostFixture(h);
  const view = new GodsVisionView();
  t.after(() => view.destroy());
  await view.enter();
  const parent = document.querySelector<HTMLElement>('.gods-vision-container')!;
  const canvas = state.viewer!.canvas as unknown as HTMLCanvasElement;
  parent.append(canvas);
  const zoom: number[] = [];
  view.globe.camera = {
    positionCartographic: { height: 1000 },
    zoomIn: (amount: number) => zoom.push(-amount),
    zoomOut: (amount: number) => zoom.push(amount),
  };
  return { parent, canvas, zoom, view, state };
}

test('globe zoom shortcuts leave typing and nested editable targets alone', async t => {
  const { parent, zoom } = await mountTimelineHost(t);
  for (const html of [
    '<input type="text">', '<input type="number">', '<input type="range">', '<textarea></textarea>', '<select><option>x</option></select>',
    '<div contenteditable="true"><span>text</span></div>', '<div contenteditable=""><span>text</span></div>',
    '<div contenteditable="plaintext-only"><span>text</span></div>', '<div role="textbox"><span>text</span></div>',
  ]) {
    const field = document.createElement('div');
    field.innerHTML = html;
    parent.append(field);
    const target = field.querySelector('span') ?? field.firstElementChild!;
    for (const symbol of ['+', '=', '-', '_']) {
      assert.equal(key(target, symbol).defaultPrevented, false, html);
      assert.deepEqual(zoom, [], html);
    }
    field.remove();
  }
});

for (const modifier of ['isComposing', 'ctrlKey', 'metaKey', 'altKey']) {
  test(`globe zoom leaves ${modifier} key events alone`, async t => {
    const { canvas, zoom } = await mountTimelineHost(t);
    for (const symbol of ['+', '=', '-', '_']) {
      const event = key(canvas, symbol, { [modifier]: true, shiftKey: symbol === '+' || symbol === '_' });
      assert.equal(event.defaultPrevented, false);
    }
    assert.deepEqual(zoom, []);
  });
}

test('a child can cancel zoom before the document handles the shortcut', async t => {
  const { canvas, zoom } = await mountTimelineHost(t);
  canvas.addEventListener('keydown', event => event.preventDefault(), { once: true });
  assert.equal(key(canvas, '+').defaultPrevented, true);
  assert.deepEqual(zoom, []);
  key(canvas, '+');
  assert.deepEqual(zoom, [-400]);
});

test('globe zoom still handles plain and shifted aliases', async t => {
  const { canvas, zoom } = await mountTimelineHost(t);
  key(canvas, '=');
  key(canvas, '+', { shiftKey: true });
  key(canvas, '-');
  key(canvas, '_', { shiftKey: true });
  assert.deepEqual(zoom, [-400, -400, 400, 400]);
});

test('non-editable content still allows repeated globe zoom keys', async t => {
  const { parent, zoom } = await mountTimelineHost(t);
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.innerHTML = '<div contenteditable="false"><span>non-editable</span></div>';
  parent.append(editor);
  const target = editor.querySelector('span')!;
  key(target, '-');
  key(target, '-', { repeat: true });
  assert.deepEqual(zoom, [400, 400]);
});

test('ordinary globe leaves an overflowing scrubber scrollable at both limits', async t => {
  const { parent, canvas, zoom } = await mountTimelineHost(t);
  const hud = parent.querySelector<HTMLElement>('.time-scrubber-hud')!;
  const play = hud.querySelector('button')!;
  let height = 160;
  Object.defineProperties(hud, { clientHeight: { value: 48 }, scrollHeight: { get: () => height } });
  for (const type of ['wheel', 'mousewheel']) {
    hud.scrollTop = 0;
    assert.equal(wheel(play, type, -1), false);
    hud.scrollTop = 112;
    assert.equal(wheel(hud, type, 1), false);
  }
  assert.deepEqual(zoom, []);
  assert.equal(wheel(play, 'wheel', -1, { ctrlKey: true }), true);
  assert.equal(zoom[zoom.length - 1], -500);
  assert.equal(wheel(canvas, 'wheel', 2), true);
  assert.equal(zoom[zoom.length - 1], 1000);
  height = 48;
  assert.equal(wheel(play, 'wheel', -3), true);
  assert.equal(zoom[zoom.length - 1], -1500);
});

for (const region of ['ge-hud-alert-list', 'ge-hud-threat-details']) {
  test(`Space in the focused ${region} leaves playback alone`, async t => {
    const { parent, canvas, state } = await mountTimelineHost(t);
    const area = document.createElement('div');
    area.className = region;
    area.tabIndex = region === 'ge-hud-alert-list' ? -1 : 0;
    parent.append(area);
    area.focus();
    assert.ok(document.activeElement === area);
    assert.equal(key(area).defaultPrevented, false);
    assert.equal(state.consumer!.isPlaying(), false);
    assert.equal(key(canvas).defaultPrevented, true);
    assert.equal(state.consumer!.isPlaying(), true);
    assert.equal(key(area).defaultPrevented, false);
    assert.equal(state.consumer!.isPlaying(), true);
  });

  test(`overflowing ${region} scrolls without moving the globe and keeps Ctrl zoom`, async t => {
    const { parent, canvas, zoom } = await mountTimelineHost(t);
    const area = document.createElement('div');
    area.className = region;
    const label = document.createElement('span');
    area.append(label);
    parent.append(area);
    let height = 160;
    Object.defineProperties(area, { clientHeight: { value: 48 }, scrollHeight: { get: () => height } });
    for (const type of ['wheel', 'mousewheel']) {
      height = 160;
      const before = zoom.length;
      area.scrollTop = 0;
      assert.equal(wheel(label, type, -1), false, type);
      area.scrollTop = 112;
      assert.equal(wheel(area, type, 1), false, type);
      assert.equal(zoom.length, before);
      assert.equal(wheel(label, type, -2, { ctrlKey: true }), true);
      assert.equal(zoom[zoom.length - 1], -1000);
      assert.equal(wheel(canvas, type, 3), true);
      assert.equal(zoom[zoom.length - 1], 1500);
      height = 48;
      assert.equal(wheel(label, type, -4), true);
      assert.equal(zoom[zoom.length - 1], -2000);
    }
  });
}

test('globe layer bar scrolls horizontally and preserves vertical zoom with or without Shift', async t => {
  const { parent, canvas, zoom } = await mountTimelineHost(t);
  const bar = document.createElement('div');
  bar.className = 'ge-layer-bar';
  const layer = document.createElement('button');
  const name = document.createElement('span');
  layer.append(name);
  bar.append(layer);
  parent.append(bar);
  let width = 1200;
  Object.defineProperties(bar, { clientWidth: { value: 300 }, scrollWidth: { get: () => width } });
  for (const type of ['wheel', 'mousewheel']) {
    bar.scrollLeft = 0;
    assert.equal(wheel(name, type, 0, { deltaX: -2 }), false);
    bar.scrollLeft = 900;
    assert.equal(wheel(bar, type, 1, { deltaX: 2 }), false);
  }
  assert.equal(wheel(name, 'mousewheel', 1, { wheelDeltaX: 120 }), false);
  assert.deepEqual(zoom, []);
  assert.equal(wheel(name, 'wheel', -1, { shiftKey: true }), true);
  assert.equal(zoom[zoom.length - 1], -500);
  assert.equal(wheel(name, 'wheel', 1), true);
  assert.equal(zoom[zoom.length - 1], 500);
  assert.equal(wheel(name, 'wheel', -2, { deltaX: 3, ctrlKey: true }), true);
  assert.equal(zoom[zoom.length - 1], -1000);
  assert.equal(wheel(canvas, 'wheel', 3, { shiftKey: true }), true);
  assert.equal(zoom[zoom.length - 1], 1500);
  width = 300;
  assert.equal(wheel(name, 'mousewheel', -4, { deltaX: 5 }), true);
  assert.equal(zoom[zoom.length - 1], -2000);
});

for (const type of ['wheel', 'mousewheel']) {
  test(`overflowing globe layers use the dominant ${type} axis on diagonal gestures`, async t => {
    const { parent, zoom } = await mountTimelineHost(t);
    const bar = document.createElement('div');
    bar.className = 'ge-layer-bar';
    const layer = document.createElement('button');
    bar.append(layer);
    parent.append(bar);
    Object.defineProperties(bar, { clientWidth: { value: 300 }, scrollWidth: { value: 1200 } });
    for (const sign of [-1, 1]) {
      const before = zoom.length;
      assert.equal(wheel(layer, type, -sign, { deltaX: sign * 120 }), false);
      assert.equal(wheel(layer, type, sign, { deltaX: -sign }), false, 'ties preserve horizontal scrolling');
      assert.equal(wheel(layer, type, 0, { wheelDeltaX: sign * 120 }), false);
      assert.equal(wheel(layer, type, sign * 120, { wheelDeltaX: 2, wheelDeltaY: -sign }), false);
      assert.equal(wheel(layer, type, sign * 120, { wheelDeltaX: 2, wheelDeltaY: -sign * 2 }), false);
      assert.equal(zoom.length, before, 'horizontal movement must leave the camera still');
      assert.equal(wheel(layer, type, sign * 120, { deltaX: -sign }), true, 'horizontal noise must not suppress zoom');
      assert.ok(zoom.length > before);
      assert.equal(zoom.at(-1), sign * 60_000);
      const prior = zoom.length;
      assert.equal(wheel(layer, type, sign, { wheelDeltaX: 2, wheelDeltaY: -sign * 120 }), true, 'compare legacy axes in the same units');
      assert.ok(zoom.length > prior);
      assert.equal(zoom.at(-1), sign * 500);
    }
  });
}

for (const type of ['wheel', 'mousewheel']) {
  test(`globe applies one zoom per ${type} and releases the canvas on exit`, async t => {
    const { view, parent, canvas, zoom } = await mountTimelineHost(t);
    assert.equal(wheel(document.body, type, 1), false);
    assert.deepEqual(zoom, []);
    assert.equal(wheel(canvas, type, 2), true);
    assert.equal(wheel(canvas, type, -3), true);
    assert.deepEqual(zoom, [1000, -1500]);

    const camera = view.globe.camera;
    view.exit();
    assert.equal(wheel(parent, type, 1), false);
    assert.deepEqual(zoom, [1000, -1500]);
    await view.enter();
    view.globe.camera = camera;
    parent.append(canvas);
    assert.equal(wheel(canvas, type, 4), true);
    assert.deepEqual(zoom, [1000, -1500, 2000]);
  });

  test(`scrollable controls keep native ${type} but Ctrl zooms exactly once`, async t => {
    const { parent, zoom } = await mountTimelineHost(t);
    const hud = parent.querySelector<HTMLElement>('.time-scrubber-hud')!;
    const play = hud.querySelector('button')!;
    Object.defineProperties(hud, { clientHeight: { value: 48 }, scrollHeight: { value: 160 } });
    const bar = document.createElement('div');
    bar.className = 'ge-layer-bar';
    const layer = document.createElement('button');
    bar.append(layer);
    parent.append(bar);
    Object.defineProperties(bar, { clientWidth: { value: 300 }, scrollWidth: { value: 1200 } });
    assert.equal(wheel(play, type, -1), false);
    assert.equal(wheel(layer, type, 1, { deltaX: 4 }), false);
    assert.deepEqual(zoom, []);
    assert.equal(wheel(play, type, -2, { ctrlKey: true }), true);
    assert.equal(wheel(layer, type, 3, { deltaX: 4, ctrlKey: true }), true);
    assert.deepEqual(zoom, [-1000, 1500]);
  });
}

test('globe captures wheel zoom even when the canvas stops propagation', async t => {
  const { canvas, zoom } = await mountTimelineHost(t);
  canvas.addEventListener('wheel', event => event.stopPropagation(), { once: true });
  assert.equal(wheel(canvas, 'wheel', -2), true);
  assert.deepEqual(zoom, [-1000]);
});

for (const type of ['wheel', 'mousewheel']) {
  test(`globe respects prior cancellation of ${type} and handles non-cancelable events once`, async t => {
    const { canvas, zoom } = await mountTimelineHost(t);
    const canceled = new dom.WheelEvent(type, { bubbles: true, cancelable: true, deltaY: 2 });
    canceled.preventDefault();
    canvas.dispatchEvent(canceled as unknown as Event);
    assert.deepEqual(zoom, []);

    const next = new dom.WheelEvent(type, { bubbles: true, cancelable: false, deltaY: -1 });
    canvas.dispatchEvent(next as unknown as Event);
    assert.equal(next.defaultPrevented, false);
    assert.deepEqual(zoom, [-500]);
  });
}

async function mountControlledGlobe(t: TestContext) {
  const host = await mountTimelineHost(t);
  const controller = {
    enableInputs: true, enableZoom: true,
    minimumZoomDistance: 1500, maximumZoomDistance: 5e7,
  };
  Object.assign(host.view.globe.camera.positionCartographic, { height: 1e6 });
  Object.assign(host.state.viewer!, { scene: { screenSpaceCameraController: controller } });
  return { ...host, controller };
}

for (const metaKey of [false, true]) {
  test(`Cesium owns ${metaKey ? 'Meta' : 'ordinary'} wheel only on its own canvas`, async t => {
    const { canvas, parent, zoom } = await mountControlledGlobe(t);
    const delivered: boolean[] = [];
    canvas.addEventListener('wheel', event => delivered.push(event.defaultPrevented));
    for (const deltaY of [-2, 3]) {
      const event = Object.assign(new dom.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY }), { metaKey });
      canvas.dispatchEvent(event as unknown as Event);
    }
    assert.deepEqual(delivered, [false, false]);
    assert.deepEqual(zoom, []);
    const overlay = document.createElement('canvas');
    parent.append(overlay);
    assert.equal(wheel(overlay, 'wheel', 2), true);
    assert.deepEqual(zoom, [1000]);
  });
}

test('modified canvas wheel and legacy input get a single host zoom', async t => {
  const { canvas, zoom } = await mountControlledGlobe(t);
  for (const modifiers of [{ ctrlKey: true }, { shiftKey: true }, { altKey: true }, { ctrlKey: true, metaKey: true }]) {
    const event = Object.assign(new dom.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -2 }), modifiers);
    canvas.dispatchEvent(event as unknown as Event);
    assert.equal(event.defaultPrevented, true);
  }
  assert.equal(wheel(canvas, 'mousewheel', 3), true);
  assert.deepEqual(zoom, [-1000, -1000, -1000, -1000, 1500]);
});

for (const permission of ['enableInputs', 'enableZoom'] as const) {
  test(`disabling ${permission} blocks host zoom but leaves native HUD scroll available`, async t => {
    const { canvas, parent, controller, zoom } = await mountControlledGlobe(t);
    const hud = parent.querySelector<HTMLElement>('.time-scrubber-hud')!;
    const play = hud.querySelector('button')!;
    Object.defineProperties(hud, { clientHeight: { value: 48 }, scrollHeight: { value: 160 } });
    let canvasEvents = 0;
    let controlEvents = 0;
    canvas.addEventListener('wheel', () => { canvasEvents++; });
    play.addEventListener('wheel', () => { controlEvents++; });
    controller[permission] = false;
    for (const type of ['wheel', 'mousewheel']) {
      assert.equal(wheel(play, type, -1), false);
      assert.equal(wheel(canvas, type, -2), true);
      assert.equal(wheel(canvas, type, 2, { ctrlKey: true }), true);
      assert.equal(wheel(play, type, -3, { ctrlKey: true }), true);
      assert.equal(wheel(parent, type, 3), true);
    }
    assert.deepEqual(zoom, []);
    assert.equal(canvasEvents, 0, 'no movement may be queued on the canvas while disabled');
    assert.equal(controlEvents, 2, 'HUD propagation is unaffected');
    const canceled = new dom.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -3 });
    canceled.preventDefault();
    canvas.dispatchEvent(canceled as unknown as Event);
    assert.equal(canvasEvents, 0, 'a pre-canceled wheel must not queue movement either');
    controller[permission] = true;
    assert.equal(wheel(canvas, 'wheel', -1), false);
    assert.equal(canvasEvents, 1);
    assert.equal(wheel(play, 'wheel', 1), false);
    assert.equal(wheel(play, 'wheel', 1, { ctrlKey: true }), true);
    assert.deepEqual(zoom, [500]);
  });
}

test('a canceled canvas wheel never queues movement on resume', async t => {
  const { canvas, controller, zoom } = await mountControlledGlobe(t);
  let delivered = 0;
  canvas.addEventListener('wheel', () => { delivered++; });
  for (const enabled of [false, true]) {
    controller.enableInputs = enabled;
    const event = new dom.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 1 });
    event.preventDefault();
    canvas.dispatchEvent(event as unknown as Event);
  }
  assert.equal(delivered, 0);
  assert.deepEqual(zoom, []);
});

for (const type of ['wheel', 'mousewheel']) {
  test(type + ' host zoom respects current limits', async t => {
    const { canvas, view, zoom } = await mountControlledGlobe(t);
    for (const [height, deltaY] of [[1500, -1], [2500, -10], [50_000_000, 1], [49_999_999, 3]] as const) {
      view.globe.camera.positionCartographic.height = height;
      assert.equal(wheel(canvas, type, deltaY, { ctrlKey: true }), true);
    }
    assert.deepEqual(zoom, [-1000, 1]);
  });
}

async function mountActive4D(t: TestContext) {
  const host = await mountTimelineHost(t);
  const { view, state } = host;
  view.fourD = new Globe4DManager({
    overlayContainer: state.overlay, timeMachine: state.consumer,
    dataManager: { getEventBlocks: () => [] } as never,
  });
  key(document.body, 't');
  assert.equal(view.fourD.isActive(), true);
  return host;
}

test('overflowing 4D timeline owns wheel scrolling at both limits without taking over zoom', async t => {
  const { parent, view, canvas, zoom } = await mountActive4D(t);
  const timeline = parent.querySelector<HTMLElement>('.ge-timeline')!;
  const lane = timeline.querySelector<HTMLElement>('.ge-swimlane > .ge-swimlane-lanes .ge-lane-track');
  assert.ok(lane, 'the 4D manager must mount its lanes inside the host timeline');
  const play = timeline.querySelector<HTMLButtonElement>('.time-scrubber-hud__play')!;
  let height = 200;
  Object.defineProperties(timeline, {
    clientHeight: { value: 80 },
    scrollHeight: { get: () => height },
  });

  for (const type of ['wheel', 'mousewheel']) {
    timeline.scrollTop = 0;
    assert.equal(wheel(play, type, -1), false, type + ' at the top');
    timeline.scrollTop = 120;
    assert.equal(wheel(lane, type, 1), false, type + ' at the bottom');
  }
  assert.deepEqual(zoom, []);
  assert.equal(wheel(lane, 'wheel', -1, { ctrlKey: true }), true);
  assert.equal(zoom.at(-1), -500);
  const pinch = Object.assign(new dom.Event('gesturechange', { bubbles: true, cancelable: true }), { scale: 1.5 });
  play.dispatchEvent(pinch as unknown as Event);
  assert.equal(pinch.defaultPrevented, true);
  assert.equal(zoom.at(-1), -1500);
  assert.equal(wheel(canvas, 'wheel', 1), true);
  assert.equal(zoom.at(-1), 500);
  height = 80;
  assert.equal(wheel(lane, 'wheel', -2), true);
  assert.equal(zoom.at(-1), -1000);
  view.exit();
  assert.equal(timeline.isConnected, false);
  assert.equal(wheel(parent, 'wheel', 1), false);
  assert.equal(wheel(parent, 'mousewheel', 1), false);
});

async function mountNavigation(t: TestContext) {
  const host = await mountTimelineHost(t);
  const panel = host.view.navPanel;
  host.view.navigationActive = true;
  panel.show();
  const map = host.parent.querySelector<HTMLCanvasElement>('.maplibregl-canvas')!;
  const directions = map.parentElement!.nextElementSibling!;
  assert.equal(window.getComputedStyle(directions).overflowY, 'auto');
  return { ...host, panel, map, directions };
}

for (const type of ['wheel', 'mousewheel']) {
  test(`visible navigation keeps map and directions ${type} away from the globe`, async t => {
    const { map, directions, panel, parent, zoom } = await mountNavigation(t);
    for (const target of [map, directions]) {
      let received = 0;
      target.addEventListener(type, () => { received++; });
      assert.equal(wheel(target, type, 1), false);
      assert.equal(wheel(target, type, -1, { ctrlKey: true }), false);
      assert.equal(received, 2);
    }
    assert.deepEqual(zoom, []);
    panel.hide();
    assert.equal(wheel(parent, type, 2), true);
    assert.ok(zoom.length > 0);
    assert.equal(zoom[zoom.length - 1], 1000);
    const before = zoom.length;
    panel.show();
    assert.equal(wheel(map, type, -2), false);
    assert.equal(zoom.length, before);
  });
}

test('visible navigation preserves pinch defaults and releases them when hidden', async t => {
  const { map, directions, panel, parent, zoom } = await mountNavigation(t);
  function gesture(target: Element, scale?: number) {
    const type = scale === undefined ? 'gesturestart' : 'gesturechange';
    const event = Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), { scale });
    target.dispatchEvent(event as unknown as Event);
    return event.defaultPrevented;
  }
  assert.equal(gesture(map), false);
  assert.equal(gesture(map, 1.25), false);
  assert.equal(gesture(directions, 0.75), false);
  assert.deepEqual(zoom, []);
  panel.hide();
  assert.equal(gesture(parent), true);
  assert.equal(gesture(parent, 0.75), true);
  assert.deepEqual(zoom, [750]);
  panel.show();
  assert.equal(gesture(map), false);
  assert.equal(gesture(map, 0.75), false);
  assert.deepEqual(zoom, [750]);
});

test('navigation protects globe zoom keys only while its map is visible', async t => {
  const { map, directions, panel, zoom } = await mountNavigation(t);
  for (const symbol of ['+', '=', '-', '_']) {
    assert.equal(key(map, symbol).defaultPrevented, false);
    assert.equal(key(directions, symbol).defaultPrevented, false);
  }
  assert.deepEqual(zoom, []);
  panel.hide();
  key(document.body, '+');
  assert.deepEqual(zoom, [-400]);
  panel.show();
  key(document.body, '-');
  assert.deepEqual(zoom, [-400]);
  key(map, 'n');
  assert.equal(panel.visible, false);
  key(document.body, '-');
  assert.deepEqual(zoom, [-400, 400]);
});

function eventLane(t: TestContext) {
  const { parent } = harness(t);
  const lane = new GlobeSwimlane(parent as never);
  lane.mount();
  t.after(() => lane.destroy());
  const events = () => [...document.querySelectorAll<HTMLButtonElement>('.ge-event-block')];
  const stops = () => events().filter(el => el.tabIndex === 0);
  const block = (id: string, offset: number) => ({
    id, layerName: 'fixture', category: 'weather' as const, name: id, severity: 1,
    startMs: NOW + offset, endMs: NOW + offset + 60_000, isForecast: false,
  });
  return { lane, events, stops, block };
}

test('4D keyboard navigation keeps one chronological stop per populated lane without stealing shortcuts', t => {
  const { lane, events, stops, block } = eventLane(t);
  const dense = Array.from({ length: 64 }, (_, i) => block('Storm ' + i, i));
  lane.updateBlocks([{ ...block('Quake', 0), category: 'seismic' }, ...dense.reverse()]);
  assert.equal(events().length, 65);
  assert.equal(stops().length, 2);
  const weather = document.querySelector<HTMLElement>('.ge-lane-weather .ge-lane-track')!;
  const first = stops().find(el => weather.contains(el))!;
  assert.equal(first.type, 'button');
  assert.match(first.getAttribute('aria-label')!, /Storm 0\b/);
  assert.equal(weather.getAttribute('role'), 'toolbar');
  assert.match(weather.getAttribute('aria-label')!, /weather/i);
  first.focus();
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'isComposing']) {
    assert.equal(key(first, 'ArrowRight', { [modifier]: true }).defaultPrevented, false, modifier);
  }
  for (const shortcut of ['Tab', 'Escape', ' ', 'Enter']) {
    assert.equal(key(first, shortcut).defaultPrevented, false, shortcut);
  }
  assert.ok(document.activeElement === first);
  for (const [shortcut, index] of [['ArrowLeft', 0], ['ArrowRight', 1], ['End', 63], ['ArrowRight', 63], ['ArrowLeft', 62], ['Home', 0]] as const) {
    key(document.activeElement!, shortcut);
    assert.match(document.activeElement!.getAttribute('aria-label')!, new RegExp('Storm ' + index + '\\b'));
    assert.equal(stops().length, 2);
    assert.ok(stops().some(el => el === document.activeElement));
  }
});

test('4D event labels and activation follow a focused identity across refresh and reordering', t => {
  const { lane, events, stops, block } = eventLane(t);
  const other = block('Fog', 0);
  const storm = block('Storm', 10_000);
  lane.updateBlocks([other, storm]);
  const selected = events()[1]!;
  selected.focus();
  const renamed = { ...storm, name: '<b>Updated</b>  storm ' + 'x'.repeat(1000) };
  lane.updateBlocks([renamed, other]);
  assert.match(selected.getAttribute('aria-label')!, /Updated storm/);
  assert.doesNotMatch(selected.getAttribute('aria-label')!, /forecast/i);
  const revised = { ...renamed, isForecast: true };
  lane.updateBlocks([revised, other]);
  assert.ok(document.activeElement === selected);
  assert.ok(stops()[0] === selected);
  const label = selected.getAttribute('aria-label')!;
  assert.match(label, /Updated storm/);
  assert.match(label, /forecast/i);
  assert.doesNotMatch(label, /<b>/);
  assert.ok(label.length < 256);
  const later = { ...revised, startMs: NOW + 3_600_000, endMs: NOW + 3_660_000 };
  lane.updateBlocks([later, other]);
  assert.notEqual(selected.getAttribute('aria-label'), label);
  const clicks: number[] = [];
  lane.setOnEventClick(event => clicks.push(event.startMs));
  selected.click();
  assert.deepEqual(clicks, [later.startMs]);
  lane.toggleCollapse();
  assert.ok(document.activeElement === document.querySelector('.ge-swimlane-controls button'));
});

test('4D retirement returns focus to collapse only for a lost event and ignores stale activation', t => {
  const { lane, events, stops, block } = eventLane(t);
  const collapse = document.querySelector('.ge-swimlane-controls button')!;
  const storm = block('Storm', 0);
  const clicks: string[] = [];
  lane.setOnEventClick(event => clicks.push(event.name));
  for (const replacement of [[], [storm, { ...storm, name: 'Duplicate' }]]) {
    lane.updateBlocks([storm]);
    const selected = events()[0]!;
    selected.focus();
    lane.updateBlocks(replacement);
    assert.ok(document.activeElement === collapse);
    assert.equal(selected.isConnected, false);
    assert.equal(stops().length, replacement.length ? 1 : 0);
    selected.click();
    assert.deepEqual(clicks, []);
  }
  const outside = document.createElement('input');
  document.body.append(outside);
  outside.focus();
  lane.updateBlocks([]);
  assert.ok(document.activeElement === outside);
});

function scrubFixture(t: TestContext) {
  const { parent, visible } = harness(t);
  const lane = new GlobeSwimlane(parent as never);
  const times: number[] = [];
  lane.setOnTimeChange(ms => times.push(ms));
  t.after(() => lane.destroy());
  const rect = new dom.DOMRect(20, 0, 100, 18);
  function mount() {
    lane.mount();
    t.mock.method(parent.querySelector('.ge-lane-track')!, 'getBoundingClientRect', () => rect);
    return parent.querySelector('.ge-now-line')!;
  }
  const marker = mount();
  const mouse = (type: string, buttons: number, button = 0) =>
    new dom.MouseEvent(type, { buttons, button, clientX: 60, bubbles: true, cancelable: true });
  const press = (target = marker, buttons = 1, button = 0) => target.dispatchEvent(mouse('mousedown', buttons, button));
  const move = (buttons = 1) => dom.document.dispatchEvent(mouse('mousemove', buttons));
  const release = (buttons = 0, button = 0) => dom.document.dispatchEvent(mouse('mouseup', buttons, button));
  return { lane, times, rect, visible, mount, marker, mouse, press, move, release };
}

test('4D scrubbing belongs to one primary press and ignores unrelated button releases', t => {
  const h = scrubFixture(t);
  h.press(h.marker, 2, 2);
  h.move();
  h.visible(false);
  h.press();
  h.visible(true);
  h.move();
  h.lane.toggleCollapse();
  h.press();
  h.lane.toggleCollapse();
  h.move();
  h.rect.width = 0;
  h.press();
  h.rect.width = 100;
  h.move();
  assert.deepEqual(h.times, []);
  h.press();
  h.press(h.marker.querySelector('.ge-now-label')!);
  h.move(3);
  h.release(1, 2);
  h.move();
  h.release();
  h.move();
  assert.deepEqual(h.times, [NOW - DAY * 0.18, NOW - DAY * 0.18]);
});

test('4D scrubbing stops on lost input, hidden or collapsed lanes, and unrelated presses', t => {
  const h = scrubFixture(t);
  const other = dom.document.createElement('button');
  dom.document.body.append(other);
  other.addEventListener('mousedown', event => event.stopPropagation());
  other.addEventListener('mouseup', event => event.stopPropagation());
  const interruptions = {
    blur: () => dom.dispatchEvent(new dom.Event('blur')),
    hidden: () => { h.visible(false); h.visible(true); },
    collapse: () => { h.lane.toggleCollapse(); h.lane.toggleCollapse(); },
    lostRelease: () => h.move(0),
    lostPrimary: () => h.move(2),
    otherPress: () => h.press(other),
    stoppedRelease: () => other.dispatchEvent(h.mouse('mouseup', 0)),
    noTrack: () => { h.rect.width = 0; h.move(); h.rect.width = 100; },
  };
  for (const [reason, interrupt] of Object.entries(interruptions)) {
    h.press();
    h.move();
    assert.deepEqual(h.times.splice(0), [NOW - DAY * 0.18], reason);
    interrupt();
    h.move();
    assert.deepEqual(h.times, [], reason);
  }
});

test('4D drag listeners detach on teardown and stale callbacks cannot affect a remounted lane', t => {
  const h = scrubFixture(t);
  const observers = [dom.document, dom].map(target => ({
    added: t.mock.method(target, 'addEventListener').mock,
    removed: t.mock.method(target, 'removeEventListener').mock,
  }));
  const captures = (options?: boolean | EventListenerOptions) =>
    typeof options === 'boolean' ? options : Boolean(options?.capture);
  h.press();
  h.lane.destroy();
  for (const { added, removed } of observers) {
    for (const { arguments: args } of added.calls) {
      assert.ok(removed.calls.some(call => {
        const [name, cb, options]: typeof args = call.arguments;
        return name === args[0] && cb === args[1] && captures(options) === captures(args[2]);
      }), `removed ${args[0]}`);
    }
  }
  const retained = observers.flatMap(({ added }) => added.calls.map(call => call.arguments));
  const replacement = h.mount();
  h.press(h.marker);
  h.move();
  assert.deepEqual(h.times, [], 'retired marker cannot start another drag');
  h.press(replacement);
  for (const type of ['mousemove', 'mouseup']) {
    const listener = retained.find(([name]) => name === type)?.[1];
    assert.ok(typeof listener === 'function');
    listener(h.mouse(type, type === 'mousemove' ? 1 : 0));
  }
  assert.deepEqual(h.times, [], 'late move cannot scrub');
  h.move();
  assert.deepEqual(h.times, [NOW - DAY * 0.18], 'late release cannot cancel replacement');
  h.release();
});

test('4D zoom buttons expose one selected interval on mount, click and bracket shortcuts', async t => {
  const { parent } = await mountActive4D(t);
  const group = parent.querySelector<HTMLElement>('.ge-pill-group')!;
  const collapse = parent.querySelector<HTMLButtonElement>('.ge-swimlane-controls button')!;
  function checkZoom(selected: string) {
    const presets = [...group.querySelectorAll('button')];
    assert.deepEqual(presets.map(el => el.textContent), ['1h', '6h', '24h', '7d', '30d']);
    for (const preset of presets) {
      const active = preset.textContent === selected;
      assert.equal(preset.type, 'button');
      assert.equal(preset.getAttribute('aria-pressed'), String(active), preset.textContent!);
      assert.equal(preset.classList.contains('active'), active);
    }
    assert.equal(collapse.hasAttribute('aria-pressed'), false);
  }
  checkZoom('24h');
  const sixHours = button(group, '6h');
  sixHours.focus();
  sixHours.click();
  checkZoom('6h');
  for (const [shortcut, expected] of [['[', '1h'], ['[', '1h'], [']', '6h']] as const) {
    key(sixHours, shortcut);
    checkZoom(expected);
    assert.equal(document.activeElement === sixHours, true);
  }
  const month = button(group, '30d');
  month.focus();
  month.click();
  checkZoom('30d');
  key(month, ']');
  checkZoom('30d');
  assert.equal(document.activeElement === month, true);
});

test('active 4D leaves both Tab directions to the browser and exposes collapse on a persistent button', async t => {
  const { parent } = await mountActive4D(t);
  const toggle = parent.querySelector<HTMLButtonElement>('.ge-swimlane-controls button')!;
  const lanes = parent.querySelector<HTMLElement>('.ge-swimlane-lanes')!;
  const zoom = parent.querySelector<HTMLElement>('.ge-pill-group button')!;
  const slider = parent.querySelector<HTMLInputElement>('input[type=range]')!;
  const search = document.createElement('input');
  search.type = 'search';
  parent.append(search);
  for (const target of [document.body, toggle, zoom, slider, search]) {
    target.focus();
    for (const shiftKey of [false, true]) {
      assert.equal(key(target, 'Tab', { shiftKey }).defaultPrevented, false);
      assert.equal(lanes.style.display === 'none', false);
    }
  }
  toggle.focus();
  assert.equal(toggle.type, 'button');
  function checkState(expanded: boolean) {
    const action = expanded ? 'Collapse swimlane' : 'Expand swimlane';
    assert.equal(toggle.title, action);
    assert.equal(toggle.getAttribute('aria-label'), action);
    assert.equal(toggle.getAttribute('aria-expanded'), String(expanded));
    assert.equal(lanes.style.display !== 'none', expanded);
    assert.equal(document.activeElement === toggle, true);
  }
  checkState(true);
  toggle.click();
  checkState(false);
  toggle.click();
  checkState(true);
});

test('host without a viewer mounts no disconnected timeline control', async t => {
  const h = harness(t);
  h.controller.destroy();
  const state = hostFixture(h, false);
  const view = new GodsVisionView();
  t.after(() => view.destroy());
  await view.enter();
  assert.equal(dom.document.querySelector('.time-scrubber-hud, .ge-timeline'), null);
  assert.equal(state.overlay, null);
  assert.equal(state.consumer, null);
  key(dom.document.body);
  assert.equal([...h.pending.values()].filter(task => task.kind !== 'interval').length, 0);
});

async function mountLetterShortcuts(t: TestContext, flying = false) {
  const { view, parent, canvas, state } = await mountTimelineHost(t);
  const actions: string[] = [];
  view.toggleNavigation = () => actions.push('navigation');
  view.hud = { toggleTerminator: () => actions.push('terminator'), updateFlyMode() {}, destroy() {} };
  view.flyMode = {
    isActive: flying,
    enter(mode: number) { this.isActive = true; actions.push('fly ' + mode); },
    exit() { this.isActive = false; actions.push('exit'); },
    switchSubMode: (mode: number) => actions.push('mode ' + mode),
    toggleCockpit: () => actions.push('cockpit'),
    destroy() {},
  };
  return { view, parent, canvas, actions, state };
}

for (const [letter, flying] of [['n', false], ['l', false], ['f', false], ['f', true], ['c', true]] as const) {
  const context = (flying ? 'flight ' : 'globe ') + letter;
  test(context + ' leaves timeline editing controls and text entry alone', async t => {
    const { parent, actions } = await mountLetterShortcuts(t, flying);
    const speed = parent.querySelector<HTMLSelectElement>('select.time-scrubber-hud__speed')!;
    const track = parent.querySelector<HTMLInputElement>('input.time-scrubber-hud__track')!;
    const field = document.createElement('div');
    field.innerHTML = '<div role="textbox"><span tabindex="0">name</span></div><div contenteditable="true"><b tabindex="0">notes</b></div>';
    parent.append(field);
    for (const target of [speed, track, field.querySelector('span')!, field.querySelector('b')!]) {
      target.focus();
      assert.equal(key(target, letter).defaultPrevented, false);
      assert.equal(key(target, letter.toUpperCase(), { shiftKey: true }).defaultPrevented, false);
      assert.deepEqual(actions, [], target.outerHTML);
      assert.ok(document.activeElement === target);
    }
  });

  test(context + ' respects browser modifiers, composition, repeat and cancellation', async t => {
    const { canvas, actions } = await mountLetterShortcuts(t, flying);
    for (const flag of ['metaKey', 'ctrlKey', 'altKey', 'isComposing', 'repeat']) {
      assert.equal(key(canvas, letter, { [flag]: true }).defaultPrevented, false, flag);
      assert.deepEqual(actions, [], flag);
    }
    canvas.addEventListener('keydown', event => event.preventDefault(), { once: true });
    assert.equal(key(canvas, letter).defaultPrevented, true);
    assert.deepEqual(actions, []);
  });
}

test('globe toggles work from the canvas and a focused timeline button without starting playback', async t => {
  const { canvas, parent, actions, state } = await mountLetterShortcuts(t);
  const play = parent.querySelector<HTMLButtonElement>('.time-scrubber-hud__play')!;
  for (const letter of ['n', 'l', 'c']) key(canvas, letter);
  play.focus();
  for (const letter of ['N', 'L', 'F', 'C']) key(play, letter, { shiftKey: true });
  assert.deepEqual(actions, ['navigation', 'terminator', 'navigation', 'terminator', 'fly 1', 'cockpit']);
  assert.equal(state.consumer!.isPlaying(), false);
  assert.ok(document.activeElement === play);
});

test('holding F across entry and exit never reverses the flight transition', async t => {
  const { canvas, view, actions } = await mountLetterShortcuts(t);
  key(canvas, 'f');
  key(canvas, 'f', { repeat: true });
  assert.deepEqual(actions, ['fly 1']);
  for (const letter of ['n', 'l', '2', 'c']) key(canvas, letter);
  key(canvas, 'c', { repeat: true });
  key(canvas, 'F', { shiftKey: true });
  key(canvas, 'F', { shiftKey: true, repeat: true });
  assert.deepEqual(actions, ['fly 1', 'mode 2', 'cockpit', 'exit']);
  key(canvas, 'f');
  key(canvas, 'Escape');
  assert.deepEqual(actions.slice(4), ['fly 1', 'exit']);
  assert.equal(view.isActive, true);
});
