import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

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
