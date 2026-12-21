import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, before, describe, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import ts from 'typescript';
import { initAppActivity, isAppActive } from '../../services/app-activity.ts';
import { FlyModeController } from '../gods-vision/FlyMode/FlyModeController.ts';

function classParts(file: string, className: string) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
  assert.ok(declaration && ts.isClassDeclaration(declaration));
  return { parsed, declaration };
}

function methodText(file: string, className: string, name: string): string {
  const { parsed, declaration } = classParts(file, className);
  const method = declaration.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === name);
  assert.ok(method, `${className}.${name} exists`);
  return method.getText(parsed);
}

function globePixelCallbacks() {
  const { parsed, declaration } = classParts('CesiumGlobe.ts', 'CesiumGlobe');
  const initialize = declaration.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'initialize');
  assert.ok(initialize?.body);
  const statements = initialize.body.statements;
  const startup = statements.find(node => ts.isExpressionStatement(node) && node.getText(parsed).startsWith('setTimeout('));
  const moveEnd = statements.find(node => ts.isExpressionStatement(node) && node.getText(parsed).startsWith('this.viewer.camera.moveEnd.addEventListener('));
  assert.ok(startup && moveEnd);
  const timing = methodText('CesiumGlobe.ts', 'CesiumGlobe', 'readPixelWithTiming');
  const compiled = ts.transpileModule(`class Subject {
    ${timing}
    startup() { const hasToken = false; ${startup.getText(parsed)} }
    moveEnd() { let moveEndDebounceTimer = null; ${moveEnd.getText(parsed)} }
  }
  return Subject;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  return (performance: { now(): number }, setTimeout: (callback: () => void, delay: number) => number) =>
    new Function('performance', 'setTimeout', compiled)(performance, setTimeout) as new () => {
      viewer: unknown;
      log(level: string, message: string): void;
      addFallbackImagery(reason: string): void;
      startup(): void;
      moveEnd(): void;
    };
}

test('startup and camera-move pixel checks record readback duration and preserve pink fallback', () => {
  const durations = [100, 135, 200, 248];
  const scheduled: Array<{ callback: () => void; delay: number }> = [];
  const Subject = globePixelCallbacks()({ now: () => durations.shift() ?? assert.fail('unexpected clock read') },
    (callback, delay) => { scheduled.push({ callback, delay }); return scheduled.length; });
  const subject = new Subject();
  const logs: string[] = [];
  const fallbacks: string[] = [];
  let pixelCalls = 0;
  let onMoveEnd: (() => void) | null = null;
  const gl = {
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    readPixels(_x: number, _y: number, _w: number, _h: number, _format: number, _type: number, px: Uint8Array) {
      pixelCalls += 1;
      if (pixelCalls === 2) px.set([230, 10, 220, 255]);
    },
  };
  subject.viewer = {
    canvas: { width: 100, height: 100, getContext: () => gl },
    imageryLayers: { length: 1 },
    camera: { positionCartographic: { height: 2000 }, moveEnd: { addEventListener: (fn: () => void) => { onMoveEnd = fn; } } },
  };
  subject.log = (_level, message) => { logs.push(message); };
  subject.addFallbackImagery = reason => { fallbacks.push(reason); };

  subject.startup();
  const startupTask = scheduled.shift();
  assert.ok(startupTask);
  assert.equal(startupTask.delay, 3000);
  startupTask.callback();

  subject.moveEnd();
  assert.ok(onMoveEnd);
  onMoveEnd();
  const moveTask = scheduled.shift();
  assert.equal(moveTask?.delay, 500);
  moveTask?.callback();

  assert.equal(pixelCalls, 2);
  assert.deepEqual(fallbacks, ['moveend-pink-sentinel']);
  const timing = logs.filter(message => message.startsWith('[globe-perf] pixel-read | '));
  assert.deepEqual(timing.map(message => JSON.parse(message.split(' | ')[1] ?? '')), [
    { phase: 'startup', elapsedMs: 35 },
    { phase: 'moveEnd', elapsedMs: 48 },
  ]);
});

test('failed pixel readback still records duration and keeps the warning path', () => {
  const times = [10, 25];
  let scheduled: (() => void) | null = null;
  const Subject = globePixelCallbacks()({ now: () => times.shift() ?? assert.fail('unexpected clock read') },
    (callback, delay) => { assert.equal(delay, 3000); scheduled = callback; return 1; });
  const subject = new Subject();
  const logs: Array<[string, string]> = [];
  const gl = {
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    readPixels() { throw new Error('gpu unavailable'); },
  };
  subject.viewer = { canvas: { width: 100, height: 100, getContext: () => gl } };
  subject.log = (level, message) => { logs.push([level, message]); };
  subject.addFallbackImagery = () => assert.fail('a failed sample must not force fallback');
  subject.startup();
  assert.ok(scheduled);
  scheduled();
  assert.deepEqual(logs.map(([level]) => level), ['INFO', 'WARN']);
  assert.deepEqual(JSON.parse(logs[0]?.[1].split(' | ')[1] ?? ''), { phase: 'startup', elapsedMs: 15 });
  assert.match(logs[1]?.[1] ?? '', /pixel sentinel readPixels failed: Error: gpu unavailable/);
});

test('globe data entry does not request buildings while the HUD toggle is off', () => {
  const initialize = methodText('GlobeDataManager.ts', 'GlobeDataManager', 'initialize');
  const compiled = ts.transpileModule(`class Subject { ${initialize} } return Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let buildingRequests = 0;
  const Subject = new Function('BuildingTileManager', 'GlobeHeatmapRenderer', 'loadGodsVisionLayers', 'DEFERRED_LAYER_ALTITUDE', 'document', compiled)(
    class { initialize() { buildingRequests += 1; return Promise.resolve(true); } },
    class { mount() {} },
    () => ({}),
    {},
    { addEventListener() {} },
  ) as new () => Record<string, unknown>;
  const subject = new Subject();
  subject.viewer = {};
  subject.layers = new Map();
  subject.registerLayer = (name: string) => { (subject.layers as Map<string, unknown>).set(name, {}); };
  subject.loadLayer = () => {};
  subject.setupDeferredLayerLoading = () => {};
  subject.initSatellites = () => {};
  subject.initialize();
  assert.equal(buildingRequests, 0);
});

test('the explicit 3D buildings control makes one request and tears it down when disabled', async () => {
  const { parsed, declaration } = classParts('GodsVisionView.ts', 'GodsVisionView');
  const enter = declaration.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'enter');
  assert.ok(enter?.body);
  let toggle: ts.CallExpression | null = null;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(parsed) === 'this.hud.setOnBuildingsToggle') toggle = node;
    ts.forEachChild(node, visit);
  };
  visit(enter.body);
  assert.ok(toggle);
  const callback = toggle.arguments[0];
  assert.ok(callback && ts.isArrowFunction(callback));
  const compiled = ts.transpileModule(`class Subject { bind() { return ${callback.getText(parsed)}; } } return Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const Subject = new Function(compiled)() as new () => {
    buildingTiles: { initialize(): Promise<boolean>; destroy(): void };
    hud: { setBuildingsEnabled(enabled: boolean): void };
    bind(): (enabled: boolean) => void;
  };
  const subject = new Subject();
  let requests = 0;
  let destroys = 0;
  const resets: boolean[] = [];
  subject.buildingTiles = {
    initialize: () => { requests += 1; return Promise.resolve(true); },
    destroy: () => { destroys += 1; },
  };
  subject.hud = { setBuildingsEnabled: enabled => { resets.push(enabled); } };
  const onToggle = subject.bind();
  onToggle(true);
  await Promise.resolve();
  onToggle(false);
  assert.equal(requests, 1);
  assert.equal(destroys, 1);
  assert.deepEqual(resets, []);
});

const cesium = await import('cesium');
const { isUsableLatLon } = await import('../../services/geo/geo-math.ts');
const displacementMethod = methodText('GlobeDataManager.ts', 'GlobeDataManager', 'loadDisplacement');
const { parsed: globeSource } = classParts('GlobeDataManager.ts', 'GlobeDataManager');
const positionHelper = globeSource.statements.find(node => ts.isFunctionDeclaration(node)
  && node.name?.text === 'displacementPosition');
const displacementCode = ts.transpileModule(`
  ${positionHelper?.getText(globeSource) ?? ''}
  class Subject { ${displacementMethod} }
  return new Subject();
`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

async function displacement(countries: unknown[], topFlows: unknown[], ok = true, registered = true) {
  const source = new cesium.CustomDataSource('displacement');
  let requests = 0;
  const bindings = {
    require(id: string) {
      assert.equal(id, '@/services/displacement');
      return { fetchUnhcrPopulation: async () => { requests++; return { ok, data: { countries, topFlows } }; } };
    },
    isUsableLatLon, ICON_DISPLACEMENT: 'fixture', LABEL_OFFSET_SM: new cesium.Cartesian2(),
    C: { displacement: cesium.Color.WHITE, displacementHigh: cesium.Color.RED, displacementFlow: cesium.Color.BLUE },
    Cartesian3: cesium.Cartesian3, Color: cesium.Color, ColorMaterialProperty: cesium.ColorMaterialProperty,
    NearFarScalar: cesium.NearFarScalar, DistanceDisplayCondition: cesium.DistanceDisplayCondition,
    VerticalOrigin: cesium.VerticalOrigin, HorizontalOrigin: cesium.HorizontalOrigin, HeightReference: cesium.HeightReference,
  };
  const subject = new Function(...Object.keys(bindings), displacementCode)(...Object.values(bindings));
  subject.layers = new Map(registered ? [['displacement', { source }]] : []);
  await subject.loadDisplacement();
  assert.equal(requests, registered ? 1 : 0);
  const now = cesium.JulianDate.now();
  return {
    markers: source.entities.values.filter(e => e.billboard).map(e => e.position?.getValue(now)),
    arcs: source.entities.values.filter(e => e.polyline).map(e => e.polyline?.positions?.getValue(now)),
  };
}

const country = (name: string, lat: unknown, lon: unknown, totalDisplaced = 10_000) =>
  ({ name, lat, lon, totalDisplaced, refugees: totalDisplaced, idps: 0 });
const flow = (origin: ReturnType<typeof country>, asylum: ReturnType<typeof country>, refugees = 50_000) => ({
  originName: origin.name, originLat: origin.lat, originLon: origin.lon,
  asylumName: asylum.name, asylumLat: asylum.lat, asylumLon: asylum.lon, refugees,
});

test('displacement renders equator, prime meridian and inclusive boundaries at either end of a flow', async () => {
  const countries = [country('KEN', 0, 38), country('Meridian', 42, 0), country('Zero', 0, 0),
    country('North', 90, 180), country('South', -90, -180)];
  const positions = [[38, 0], [0, 42], [0, 0], [180, 90], [-180, -90]]
    .map(([lon, lat]) => cesium.Cartesian3.fromDegrees(lon!, lat!));
  const som = country('SOM', 5.2, 46.2);
  const anchor = cesium.Cartesian3.fromDegrees(46.2, 5.2);
  const { markers, arcs } = await displacement(countries, countries.flatMap(c => [flow(c, som), flow(som, c)]));
  assert.deepEqual(markers, positions);
  assert.deepEqual(arcs, positions.flatMap(p => [[p, anchor], [anchor, p]]));
});

for (const axis of ['lat', 'lon']) {
  test(`invalid displacement ${axis} cannot place a marker or either end of an arc`, async () => {
    const bound = axis === 'lat' ? 90 : 180;
    const invalid = [undefined, null, '1', true, NaN, Infinity, -Infinity, bound + 0.01, -bound - 0.01]
      .map(value => ({ ...country('invalid', 15, 30), [axis]: value }));
    const valid = country('valid', 5, 12);
    const { markers, arcs } = await displacement([...invalid, valid], invalid.flatMap(c => [flow(c, valid), flow(valid, c)]));
    assert.deepEqual(markers, [cesium.Cartesian3.fromDegrees(12, 5)]);
    assert.deepEqual(arcs, []);
  });
}

test('displacement keeps marker and flow thresholds and limits eligibility to the first 30 flows', async () => {
  const a = country('A', 2, 3);
  const b = country('B', 4, 5, 9999);
  const flows = [...Array.from({ length: 29 }, () => flow(a, b, 49_999)), flow(a, b), flow(b, a)];
  const { markers, arcs } = await displacement([a, b], flows);
  const first = cesium.Cartesian3.fromDegrees(3, 2);
  assert.deepEqual(markers, [first]);
  assert.deepEqual(arcs, [[first, cesium.Cartesian3.fromDegrees(5, 4)]]);
  assert.deepEqual(await displacement([a], flows, false), { markers: [], arcs: [] });
  assert.deepEqual(await displacement([a], flows, true, false), { markers: [], arcs: [] });
});

function pendingRadar() {
  const { parsed, declaration } = classParts('GlobeDataManager.ts', 'GlobeDataManager');
  const members = declaration.members.filter(node => ts.isPropertyDeclaration(node) || ts.isConstructorDeclaration(node)
    || (ts.isMethodDeclaration(node) && ['registerLayer', 'loadWeatherRadar', 'destroy'].includes(node.name.getText(parsed))));
  const compiled = ts.transpileModule(`class Subject { ${members.map(node => node.getText(parsed)).join('\n')} } return Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const events: unknown[] = [];
  let resolve!: (url: string) => void;
  let reject!: (error: Error) => void;
  const frames = new Promise<string>((ok, fail) => { resolve = ok; reject = fail; });
  const Subject = new Function('CustomDataSource', 'fetchRadarFrames', 'getRadarTileUrl', 'UrlTemplateImageryProvider',
    'satellitePropagator', compiled)(
    class {},
    () => { events.push('fetch'); return frames; },
    (url: string) => { events.push('tile'); return url; },
    class { constructor(options: unknown) { events.push(options); } },
    { stop() {} },
  ) as new (viewer: unknown) => {
    layers: Map<string, unknown>;
    weatherImageryLayers: unknown[];
    registerLayer(name: string, load: () => Promise<void>): void;
    loadWeatherRadar(): Promise<void>;
    destroy(): void;
  };
  const image = { alpha: 0 };
  const manager = new Subject({
    dataSources: { add() {}, remove() {} },
    get imageryLayers() {
      events.push('imagery');
      return {
        addImageryProvider() { events.push('add'); return image; },
        remove(layer: unknown, destroy: boolean) { events.push(['remove', layer, destroy]); },
      };
    },
  });
  const register = () => manager.registerLayer('weatherRadar', () => manager.loadWeatherRadar());
  register();
  const pending = manager.loadWeatherRadar();
  assert.deepEqual(events, ['fetch']);
  return { manager, register, pending, resolve, reject, events, image };
}

for (const action of ['destroy', 'replace registration', 'reject']) {
  test(`pending radar cannot attach imagery after teardown: ${action}`, async () => {
    const { manager, register, pending, resolve, reject, events } = pendingRadar();
    manager.destroy();
    assert.equal(manager.layers.size, 0);
    if (action === 'replace registration') register();
    if (action === 'reject') reject(new Error('radar unavailable'));
    else resolve('fixture-tile');
    await pending;
    assert.deepEqual(events, ['fetch']);
    assert.deepEqual(manager.weatherImageryLayers, []);
  });
}

test('current radar adds one translucent image that destroy removes', async () => {
  const { manager, pending, resolve, events, image } = pendingRadar();
  resolve('fixture-tile');
  await pending;
  assert.deepEqual(events, ['fetch', 'tile', { url: 'fixture-tile', maximumLevel: 6 }, 'imagery', 'add']);
  assert.equal(image.alpha, 0.5);
  assert.equal(manager.weatherImageryLayers.length, 1);
  assert.equal(manager.weatherImageryLayers[0], image);
  manager.destroy();
  assert.deepEqual(events.slice(5), ['imagery', ['remove', image, true]]);
  assert.deepEqual(manager.weatherImageryLayers, []);
  await manager.loadWeatherRadar();
  assert.equal(events.length, 7, 'an unregistered layer cannot start another request');
});

test('radar without a tile URL leaves the viewer untouched', async () => {
  const { manager, pending, resolve, events } = pendingRadar();
  resolve('');
  await pending;
  assert.deepEqual(events, ['fetch', 'tile']);
  assert.deepEqual(manager.weatherImageryLayers, []);
  manager.destroy();
});

describe('Fly Mode activity', () => {
  const dom = new Window({ url: 'https://offline.invalid/' });
  const events = new Map<string, () => void>();
  const globals = ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const original = new Map(globals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  let hidden = false;

  before(() => {
    const listen = async (name: string, callback: () => void) => {
      events.set(name, callback);
      return () => events.delete(name);
    };
    Object.assign(dom, { __TAURI__: { event: { listen } } });
    Object.assign(globalThis, { window: dom, document: dom.document });
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    initAppActivity();
  });

  after(async () => {
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await dom.happyDOM.close();
  });

  function focus(active: boolean) {
    events.get(active ? 'tauri://focus' : 'tauri://blur')!();
  }

  function visibility(visible: boolean) {
    hidden = !visible;
    document.dispatchEvent(new dom.Event('visibilitychange') as unknown as Event);
  }

  function mount(t: TestContext) {
    let next = 0;
    const pending = new Map<number, FrameRequestCallback>();
    Object.assign(globalThis, {
      requestAnimationFrame(fn: FrameRequestCallback) {
        const id = next++;
        pending.set(id, fn);
        return id;
      },
      cancelAnimationFrame(id: number) { pending.delete(id); },
    });
    const scene = {
      renders: 0,
      screenSpaceCameraController: { enableZoom: true },
      requestRender() { this.renders++; },
    };
    const viewer = { scene, clock: { currentTime: 0 }, camera: { positionCartographic: { height: 1000 } } };
    const controller = new FlyModeController(viewer as never, document.createElement('canvas'), {} as never, () => []);
    t.after(() => {
      controller.destroy();
      visibility(true);
      focus(true);
    });
    function frame() {
      for (const id of [...pending.keys()]) {
        const fn = pending.get(id);
        pending.delete(id);
        fn?.(performance.now());
      }
    }
    return { controller, scene, pending, frame };
  }

  test('three focus cycles before the first frame still render once and leave one pending frame', t => {
    const { controller, scene, pending, frame } = mount(t);
    controller.enter();
    assert.deepEqual([...pending.keys()], [0]);
    for (let i = 0; i < 3; i++) {
      focus(false);
      focus(true);
    }
    frame();
    assert.equal(scene.renders, 1);
    assert.equal(pending.size, 1);
    controller.exit();
    assert.equal(pending.size, 0);
  });

  test('hidden and blurred together must both clear before flight resumes', t => {
    const { controller, scene, pending, frame } = mount(t);
    controller.enter();
    visibility(false);
    focus(false);
    visibility(true);
    assert.equal(isAppActive(), false);
    assert.equal(pending.size, 0);
    frame();
    assert.equal(scene.renders, 0);
    focus(true);
    focus(true);
    frame();
    assert.equal(scene.renders, 1);
    assert.equal(pending.size, 1);
  });

  test('entering while inactive waits for visibility and exiting while paused never restarts', t => {
    const { controller, scene, pending, frame } = mount(t);
    visibility(false);
    controller.enter();
    assert.equal(pending.size, 0);
    visibility(true);
    frame();
    assert.equal(scene.renders, 1);
    focus(false);
    controller.exit();
    focus(true);
    assert.equal(pending.size, 0);
    assert.equal(scene.screenSpaceCameraController.enableZoom, true);
  });

  test('exit and destroy clear every queued frame even after rapid activity changes', t => {
    const { controller, scene, pending, frame } = mount(t);
    controller.enter();
    for (let i = 0; i < 3; i++) {
      visibility(false);
      visibility(true);
    }
    const stale = [...pending.values()][0]!;
    controller.exit();
    assert.equal(pending.size, 0);
    controller.enter();
    controller.enter();
    stale(0);
    assert.equal(scene.renders, 0);
    frame();
    assert.equal(scene.renders, 1);
    assert.equal(pending.size, 1);
    controller.destroy();
    focus(false);
    focus(true);
    frame();
    assert.equal(scene.renders, 1);
    assert.equal(pending.size, 0);
  });

  test('a canceled frame delivered after resume cannot overwrite the current request', t => {
    const { controller, scene, pending, frame } = mount(t);
    controller.enter();
    const stale = pending.get(0)!;
    focus(false);
    focus(true);
    stale(0);
    assert.equal(scene.renders, 0);
    assert.equal(pending.size, 1);
    frame();
    assert.equal(scene.renders, 1);
    controller.exit();
    assert.equal(pending.size, 0);
  });

  for (const reenter of [false, true]) {
    test('exit during rendering does not reschedule an obsolete frame, reentry ' + reenter, t => {
      const { controller, scene, pending, frame } = mount(t);
      scene.requestRender = () => {
        scene.renders++;
        if (scene.renders > 1) return;
        controller.exit();
        if (reenter) controller.enter();
      };
      controller.enter();
      frame();
      assert.equal(scene.renders, 1);
      assert.equal(pending.size, reenter ? 1 : 0);
      frame();
      assert.equal(scene.renders, reenter ? 2 : 1);
      controller.destroy();
      assert.equal(pending.size, 0);
    });
  }
});
