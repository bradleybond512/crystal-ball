import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import ts from 'typescript';

import { bindGodsVisionControls } from '../gods-vision-events.ts';

test('God\'s Vision button toggles once and teardown detaches both listeners', () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const document = window.document;
  document.body.innerHTML = '<button id="godsVisionBtn"><span>Open globe</span></button>';
  let toggles = 0;

  const release = bindGodsVisionControls(document, () => {
    toggles += 1;
  });
  const label = document.querySelector('#godsVisionBtn span');
  assert.ok(label);

  label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(toggles, 1);

  release();
  label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  document.dispatchEvent(new window.CustomEvent('cb:toggle-gods-vision'));
  assert.equal(toggles, 1);
});

test('App owns and releases the God\'s Vision control binding', () => {
  const appSource = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');

  assert.match(appSource, /this\.releaseGodsVisionControls = bindGodsVisionControls\(/);
  assert.match(appSource, /this\.releaseGodsVisionControls\(\)/);
  assert.match(appSource, /addEventListener\('cb:navigate-panel', this\.handleGlobeNavigation, true\)/);
  assert.match(appSource, /removeEventListener\('cb:navigate-panel', this\.handleGlobeNavigation, true\)/);
});

function makeGlobeNavigationHandler() {
  const source = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('App.ts', source, ts.ScriptTarget.Latest, true);
  const app = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'App');
  assert.ok(app && ts.isClassDeclaration(app));
  const property = app.members.find(node => ts.isPropertyDeclaration(node)
    && node.name.getText(parsed) === 'handleGlobeNavigation');
  assert.ok(property, 'App needs a globe navigation handoff');
  const compiled = ts.transpileModule(`class Subject { ${property.getText(parsed)} }\nreturn Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function('document', 'CustomEvent', compiled);
}

test('review navigation exits globe into visible Home focus or Classic grid', () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const { document } = window;
  const Subject = makeGlobeNavigationHandler()(document, window.CustomEvent);
  for (const startsHome of [true, false]) {
    let homeVisible = false;
    let globeActive = true;
    let classicNavigations = 0;
    let focusedPanel = '';
    const subject = new Subject();
    subject.state = { isDestroyed: false };
    subject.globeSourceHome = startsHome;
    subject.godsVisionView = {
      get isActive() { return globeActive; },
      exit() {
        globeActive = false;
        if (subject.globeSourceHome) homeVisible = true;
      },
    };
    const classic = () => { assert.equal(globeActive, false); classicNavigations++; };
    const home = (event: Event) => {
      assert.equal(globeActive, false);
      assert.equal(homeVisible, true);
      focusedPanel = (event as CustomEvent<{ panelKey: string }>).detail.panelKey;
    };
    document.addEventListener('cb:navigate-panel', subject.handleGlobeNavigation, true);
    document.addEventListener('cb:navigate-panel', classic);
    document.addEventListener('cb:open-panel', home);
    document.dispatchEvent(new window.CustomEvent('cb:navigate-panel', { detail: { panelKey: 'air-quality' } }));
    assert.equal(globeActive, false);
    assert.equal(homeVisible, startsHome);
    assert.equal(focusedPanel, startsHome ? 'air-quality' : '');
    assert.equal(classicNavigations, startsHome ? 0 : 1);
    document.removeEventListener('cb:navigate-panel', subject.handleGlobeNavigation, true);
    document.removeEventListener('cb:navigate-panel', classic);
    document.removeEventListener('cb:open-panel', home);
  }
});

test('Home shortcut and dossier intent close globe before exposing Home', () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const { document } = window;
  const Subject = makeGlobeNavigationHandler()(document, window.CustomEvent);
  let visible = false;
  let active = true;
  let toggleCount = 0;
  let dossierOpened = false;
  const subject = new Subject();
  subject.state = { isDestroyed: false };
  subject.globeSourceHome = true;
  subject.godsVisionView = {
    get isActive() { return active; },
    exit() { active = false; visible = true; },
  };
  for (const name of ['cb:toggle-home-shell', 'cb:open-dossier']) {
    document.addEventListener(name, subject.handleGlobeNavigation, true);
  }
  document.addEventListener('cb:toggle-home-shell', () => { toggleCount++; visible = !visible; });
  document.addEventListener('cb:open-dossier', () => { dossierOpened = visible && !active; });
  document.dispatchEvent(new window.CustomEvent('cb:toggle-home-shell'));
  assert.equal(visible, true);
  assert.equal(toggleCount, 0);
  active = true;
  visible = false;
  document.dispatchEvent(new window.CustomEvent('cb:open-dossier', { detail: { situationId: 'x' } }));
  assert.equal(dossierOpened, true);
});

test('Classic Home shortcut exits globe and opens Home exactly once', () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const { document } = window;
  const Subject = makeGlobeNavigationHandler()(document, window.CustomEvent);
  let active = true;
  let homeVisible = false;
  let shows = 0;
  const subject = new Subject();
  subject.state = { isDestroyed: false };
  subject.globeSourceHome = false;
  subject.godsVisionView = { get isActive() { return active; }, exit() { active = false; } };
  document.addEventListener('cb:toggle-home-shell', subject.handleGlobeNavigation, true);
  document.addEventListener('cb:toggle-home-shell', () => {
    assert.equal(active, false);
    homeVisible = !homeVisible;
    shows++;
  });
  document.dispatchEvent(new window.CustomEvent('cb:toggle-home-shell'));
  assert.equal(homeVisible, true);
  assert.equal(shows, 1);
});

test('Diagnostics uses the globe handoff before navigating a hidden grid', () => {
  const source = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('panel-layout.ts', source, ts.ScriptTarget.Latest, true);
  const layout = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PanelLayoutManager');
  assert.ok(layout && ts.isClassDeclaration(layout));
  const method = layout.members.find(node => ts.isMethodDeclaration(node)
    && node.name.getText(parsed) === 'openDiagnostics');
  assert.ok(method);
  const compiled = ts.transpileModule(`class Subject { ${method.getText(parsed)} }\nreturn Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const window = new Window({ url: 'http://127.0.0.1/' });
  const Subject = new Function('document', 'CustomEvent', compiled)(window.document, window.CustomEvent);
  let eventName = '';
  let directNavigations = 0;
  const subject = new Subject();
  subject.homeShell = { isVisible: () => false };
  subject.navigateToPanel = () => { directNavigations++; };
  window.document.body.classList.add('gods-vision-lock');
  window.document.addEventListener('cb:navigate-panel', (event: Event) => {
    eventName = (event as CustomEvent<{ panelKey: string }>).detail.panelKey;
  });
  subject.openDiagnostics();
  assert.equal(eventName, 'system-diagnostic');
  assert.equal(directNavigations, 0);
});

function appToggle() {
  const source = readFileSync(new URL('../../App.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('App.ts', source, ts.ScriptTarget.Latest, true);
  const app = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'App');
  assert.ok(app && ts.isClassDeclaration(app));
  const method = app.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'toggleGodsVision');
  assert.ok(method);
  const compiled = ts.transpileModule(`class Subject { ${method.getText(parsed)} }\nreturn Subject.prototype.toggleGodsVision;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return (View: new (token?: string) => unknown, events: string[]) => new Function(
    'require', 'window', 'deploymentAssetUrl', 'getRuntimeConfigSnapshot', compiled,
  )((id: string) => {
    assert.equal(id, '@/components/GodsVisionView');
    events.push('import');
    return { GodsVisionView: View };
  }, {}, () => { events.push('base-url'); return '/cesium/'; }, () => ({ secrets: {} }));
}

const makeToggle = appToggle();

test('panel layout suspends only a visible Home and restores only the prior Home view', () => {
  const source = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('panel-layout.ts', source, ts.ScriptTarget.Latest, true);
  const layout = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PanelLayoutManager');
  assert.ok(layout && ts.isClassDeclaration(layout));
  const methods = layout.members.filter(node => ts.isMethodDeclaration(node)
    && ['suspendHomeForGlobe', 'restoreHomeAfterGlobe'].includes(node.name.getText(parsed)));
  assert.equal(methods.length, 2);
  const compiled = ts.transpileModule(`class Subject { ${methods.map(node => node.getText(parsed)).join('\n')} }\nreturn Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const Subject = new Function(compiled)();
  const subject = new Subject();
  const calls: string[] = [];
  let visible = true;
  subject.homeShell = {
    isVisible() { return visible; },
    hide() { calls.push('hide'); visible = false; },
    show() { calls.push('show'); visible = true; },
  };
  subject.destroyed = false;
  const wasHome = subject.suspendHomeForGlobe();
  assert.equal(wasHome, true);
  assert.deepEqual(calls, ['hide']);
  subject.restoreHomeAfterGlobe(wasHome);
  assert.deepEqual(calls, ['hide', 'show']);
  assert.equal(subject.suspendHomeForGlobe(), true);
  subject.destroyed = true;
  subject.restoreHomeAfterGlobe(true);
  assert.deepEqual(calls, ['hide', 'show', 'hide']);
  subject.destroyed = false;
  subject.restoreHomeAfterGlobe(false);
  assert.deepEqual(calls, ['hide', 'show', 'hide']);
});

test('Home globe entry suspends Home and Escape exit restores it once', async () => {
  const events: string[] = [];
  class View {
    isActive = false;
    constructor(_token?: string, private onExit?: () => void) { events.push('create'); }
    async enter(onLocked: () => void) { this.isActive = true; events.push('enter'); onLocked(); }
    exit() { if (!this.isActive) return; this.isActive = false; events.push('exit'); this.onExit?.(); }
    destroy() { this.exit(); events.push('destroy'); }
  }
  const subject = {
    godsVisionView: null as View | null,
    panelLayout: {
      suspendHomeForGlobe() { events.push('suspend'); return true; },
      resetGlobeReviewDetails() { events.push('reset-review'); },
      restoreHomeAfterGlobe(wasHome: boolean) { if (wasHome) events.push('restore'); },
    },
    state: { isDestroyed: false },
    globeSourceHome: false,
    godsVisionTogglePending: false,
  };
  await makeToggle(View, events).call(subject);
  assert.equal(subject.godsVisionView?.isActive, true);
  assert.deepEqual(events, ['base-url', 'import', 'create', 'suspend', 'enter', 'reset-review']);
  subject.godsVisionView?.exit();
  subject.godsVisionView?.exit();
  assert.deepEqual(events.slice(-2), ['exit', 'restore']);
  await makeToggle(View, events).call(subject);
  assert.equal(events.filter((event) => event === 'reset-review').length, 2);
  assert.deepEqual(events.slice(-3), ['suspend', 'enter', 'reset-review']);
});

test('Classic globe exit and failed initialization do not strand the prior view', async () => {
  for (const startsHome of [false, true]) {
    const events: string[] = [];
    class FailedView {
      isActive = false;
      constructor(_token?: string, _onExit?: () => void) { events.push('create'); }
      async enter(onLocked: () => void) { events.push('enter'); onLocked(); events.push('failed-enter'); }
      destroy() { events.push('destroy'); }
    }
    const subject = {
      godsVisionView: null as FailedView | null,
      panelLayout: {
        suspendHomeForGlobe() { events.push('suspend'); return startsHome; },
        resetGlobeReviewDetails() { events.push('reset-review'); },
        restoreHomeAfterGlobe(wasHome: boolean) { if (wasHome) events.push('restore'); },
      },
      state: { isDestroyed: false },
      globeSourceHome: false,
      godsVisionTogglePending: false,
    };
    await makeToggle(FailedView, events).call(subject);
    assert.equal(subject.godsVisionView, null);
    assert.deepEqual(events, ['base-url', 'import', 'create', 'suspend', 'enter', 'reset-review', 'failed-enter', 'destroy', ...(startsHome ? ['restore'] : [])]);
  }
});

test('repeated globe toggles during entry create one view and preserve Home ownership', async () => {
  const events: string[] = [];
  let finishEntry: (() => void) | undefined;
  class View {
    isActive = false;
    constructor(_token?: string, private onExit?: () => void) { events.push('create'); }
    async enter(onLocked: () => void) { events.push('enter'); onLocked(); await new Promise<void>(resolve => { finishEntry = resolve; }); this.isActive = true; }
    destroy() { this.isActive = false; events.push('destroy'); this.onExit?.(); }
  }
  const subject = {
    godsVisionView: null as View | null,
    panelLayout: {
      suspendHomeForGlobe() { events.push('suspend'); return true; },
      resetGlobeReviewDetails() { events.push('reset-review'); },
      restoreHomeAfterGlobe(wasHome: boolean) { if (wasHome) events.push('restore'); },
    },
    state: { isDestroyed: false },
    globeSourceHome: false,
    godsVisionTogglePending: false,
  };
  const toggle = makeToggle(View, events);
  const first = toggle.call(subject);
  await Promise.resolve();
  await toggle.call(subject);
  await Promise.resolve();
  assert.equal(events.filter(event => event === 'create').length, 1);
  assert.deepEqual(events.slice(-2), ['enter', 'reset-review']);
  finishEntry?.();
  await first;
  assert.equal(subject.godsVisionView?.isActive, true);
  await toggle.call(subject);
  assert.equal(subject.godsVisionView, null);
  assert.equal(events.filter(event => event === 'restore').length, 1);
});


function diagnosticSubject(className: string, methods: string[], bindings: Record<string, unknown>) {
  const source = readFileSync(new URL(`../../components/${className}.ts`, import.meta.url), 'utf8');
  const parsed = ts.createSourceFile(`${className}.ts`, source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
  assert.ok(declaration && ts.isClassDeclaration(declaration));
  const selected = declaration.members.filter(node => ts.isPropertyDeclaration(node)
    || (ts.isMethodDeclaration(node) && methods.includes(node.name.getText(parsed))));
  for (const name of methods) assert.ok(selected.some(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === name), `${className}.${name} exists`);
  const compiled = ts.transpileModule(`class Subject { ${selected.map(node => node.getText(parsed)).join('\n')} }\nreturn Subject;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(...Object.keys(bindings), compiled)(...Object.values(bindings));
}

function sceneDiagnostics() {
  let now = 0;
  const events = Object.fromEntries(['preUpdate', 'postUpdate', 'preRender', 'postRender'].map(name => {
    const listeners = new Set<() => void>();
    return [name, { listeners, addEventListener(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); } }];
  }));
  const forbidden = () => assert.fail('scene diagnostics must not schedule work or emit per-frame logs');
  const Subject = diagnosticSubject('CesiumGlobe', ['startPerformanceTracking', 'stopPerformanceTracking', 'getPerformanceSnapshot', 'destroy'], {
    performance: { now: () => now }, setTimeout: forbidden, setInterval: forbidden,
    requestAnimationFrame: forbidden, logToDesktop: forbidden,
  });
  const subject = new Subject();
  let destroyed = false;
  subject.viewer = { scene: events, isDestroyed: () => destroyed, destroy: () => { destroyed = true; } };
  subject.log = forbidden;
  const emit = (name: string, at: number) => {
    now = at;
    const event = events[name];
    assert.ok(event);
    for (const listener of event.listeners) listener();
  };
  return { subject, events, emit, destroyed: () => destroyed };
}

const EMPTY_PHASES = { updates: 0, renders: 0, updateMaxMs: 0, renderMaxMs: 0, cycleMaxMs: 0, betweenMaxMs: 0 };

test('globe diagnostics measure exact scene phases and keep skipped-render gaps separate', () => {
  const { subject, emit } = sceneDiagnostics();
  assert.deepEqual(subject.getPerformanceSnapshot(), EMPTY_PHASES);
  subject.startPerformanceTracking();
  emit('preUpdate', 0); emit('postUpdate', 3); emit('preRender', 4); emit('postRender', 9);
  assert.deepEqual(subject.getPerformanceSnapshot(), { updates: 1, renders: 1, updateMaxMs: 3, renderMaxMs: 5, cycleMaxMs: 9, betweenMaxMs: 0 });
  emit('preUpdate', 20); emit('postUpdate', 22);
  emit('preUpdate', 40); emit('postUpdate', 45); emit('preRender', 50); emit('postRender', 54);
  assert.deepEqual(subject.getPerformanceSnapshot(), { updates: 3, renders: 2, updateMaxMs: 5, renderMaxMs: 5, cycleMaxMs: 14, betweenMaxMs: 11 });
  subject.destroy();
});

test('globe phase snapshots round durations and cannot mutate retained aggregates', () => {
  const { subject, emit } = sceneDiagnostics();
  subject.startPerformanceTracking();
  emit('preUpdate', 0.2); emit('postUpdate', 3.8); emit('preRender', 5.1); emit('postRender', 10.9);
  const snapshot = subject.getPerformanceSnapshot();
  assert.deepEqual(snapshot, { updates: 1, renders: 1, updateMaxMs: 4, renderMaxMs: 6, cycleMaxMs: 11, betweenMaxMs: 0 });
  snapshot.updates = 999;
  assert.equal(subject.getPerformanceSnapshot().updates, 1);
  subject.destroy();
});

test('globe diagnostics release all scene listeners and reset aggregates on actual destroy', () => {
  const { subject, events, emit, destroyed } = sceneDiagnostics();
  subject.startPerformanceTracking();
  for (const event of Object.values(events)) assert.equal(event.listeners.size, 1);
  emit('preUpdate', 10); emit('postUpdate', 12); emit('preRender', 14); emit('postRender', 17);
  const retainedCallbacks = Object.values(events).flatMap(event => [...event.listeners]);
  subject.destroy();
  assert.equal(destroyed(), true);
  for (const event of Object.values(events)) assert.equal(event.listeners.size, 0);
  emit('preUpdate', 100); emit('postUpdate', 200); emit('preRender', 300); emit('postRender', 400);
  for (const staleCallback of retainedCallbacks) staleCallback();
  assert.deepEqual(subject.getPerformanceSnapshot(), EMPTY_PHASES);
  subject.destroy();
  assert.deepEqual(subject.getPerformanceSnapshot(), EMPTY_PHASES);
  const source = readFileSync(new URL('../../components/CesiumGlobe.ts', import.meta.url), 'utf8');
  const parsed = ts.createSourceFile('CesiumGlobe.ts', source, ts.ScriptTarget.Latest, true);
  const declaration = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'CesiumGlobe');
  assert.ok(declaration && ts.isClassDeclaration(declaration));
  const initialize = declaration.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === 'initialize');
  assert.ok(initialize);
  assert.match(initialize.getText(parsed), /this\.startPerformanceTracking\(\)/, 'real initialization wires the measured scene events');
});

type DiagnosticLog = { level: string; label: string; context: Record<string, number> };

function viewDiagnostics(failInitialize = false, mountWebcams = () => Promise.resolve()) {
  let now = 100;
  const logs: DiagnosticLog[] = [];
  const order: string[] = [];
  const window = new Window({ url: 'http://127.0.0.1/' });
  let intervals = 0;
  class Resource {
    element = window.document.createElement('div');
    mount() {} destroy() {} initialize() {} onChange() {} stop() {} isEnabled() { return false; }
  }
  const callbacks = ['setOnExit', 'setOnLayerToggle', 'setOnAutoFollowSkip', 'setOnClusterToggle', 'setOnTerminatorToggle', 'setOnBuildingsToggle', 'setOnAlertClick', 'setOnScreenshot', 'setOnArcsToggle', 'setOnHeatmapToggle', 'setOnSeismicWavesToggle', 'setSeismicWavesEnabled', 'setOnNavigationToggle', 'setOnClose', 'setOnSatellitesToggle', 'setOnAudioToggle', 'setOnTargetChange', 'setOnStatusChange'];
  for (const name of callbacks) Object.defineProperty(Resource.prototype, name, { value() {} });
  class WebcamLayer {
    destroys = 0;
    mount() { return mountWebcams(); }
    destroy() { this.destroys++; }
  }
  class Globe {
    cesiumViewer = {};
    canvas = {};
    async initialize() { now += 7; if (failInitialize) throw new Error('fixture initialization failed'); }
    destroy() { order.push('viewer'); now += 13; }
    getPerformanceSnapshot() { order.push('snapshot'); return { updates: 3, renders: 2, updateMaxMs: 5, renderMaxMs: 5, cycleMaxMs: 14, betweenMaxMs: 11 }; }
  }
  const resourceNames = ['GlobeDataManager', 'GlobePulse', 'GlobeArcs', 'GlobeHeatmap', 'GlobeAlertClusters', 'GlobeReactorBeacons', 'GlobeSeismicWaves', 'AutoFollowEngine', 'BuildingTileManager', 'FlyModeController', 'GlobeTimeMachine', 'TimeScrubberHud', 'GlobeTimelineSync', 'GlobeHeatmapToggle', 'GlobeSearch', 'GlobeHUD', 'Globe4DManager', 'NavigationHUD', 'NavigationPanel', 'StreetTileManager', 'GpsTracker', 'GlobeSatellites', 'GlobeMiniMap', 'GlobeAudio'];
  const Subject = diagnosticSubject('GodsVisionView', ['enter', 'exit', 'closeWebcamViewer'], {
    GlobeWebcamLayer: WebcamLayer,
    ...Object.fromEntries(resourceNames.map(name => [name, Resource])), CesiumGlobe: Globe,
    performance: { now: () => now }, document: window.document,
    window: { setInterval() { intervals += 1; return 1; }, addEventListener() {}, removeEventListener() {} },
    clearInterval() {}, getMode: () => 'fixture',
    logToDesktop: (level: string, label: string, context: Record<string, number>) => logs.push({ level, label, context }),
    console: { error() {} },
  });
  const subject = new Subject();
  subject.container = window.document.createElement('div');
  for (const name of ['attachZoomHandlers', 'attachKeyboardHandlers', 'attachClickToFly', 'handleModeChange', 'deactivateNavigation']) subject[name] = () => {};
  subject.applyModeTheme = () => { now += 11; };
  return { subject, logs, order, window, advance: (ms: number) => { now += ms; }, intervals: () => intervals };
}

function assertBoundedDiagnostic(log: DiagnosticLog, label: string, expected: Record<string, number>) {
  assert.equal(log.level, 'INFO');
  assert.equal(log.label, label);
  assert.deepEqual(log.context, expected);
  assert.ok(Object.values(log.context).every(value => typeof value === 'number' && Number.isFinite(value)));
  assert.ok(JSON.stringify(log.context).length < 500, 'numeric context fits the existing desktop-log serialization budget');
}

test('globe entry exposes the review control once before constructing Cesium', async () => {
  const { subject, window } = viewDiagnostics();
  const events: string[] = [];
  const onLocked = () => {
    assert.ok(window.document.body.classList.contains('gods-vision-lock'));
    assert.equal(subject.globe, null);
    events.push('locked');
  };
  const entry = subject.enter(onLocked);
  assert.deepEqual(events, ['locked']);
  await entry;
  assert.equal(subject.active, true);
  await subject.enter(onLocked);
  assert.deepEqual(events, ['locked']);
});

test('actual globe entry emits one bounded numeric summary after initialization and setup', async () => {
  const { subject, logs, intervals } = viewDiagnostics();
  await subject.enter();
  await subject.enter();
  assert.equal(logs.length, 1);
  assertBoundedDiagnostic(logs[0]!, '[globe-perf] enter', { startMs: 100, endMs: 118, initializeElapsedMs: 7, setupElapsedMs: 11 });
  assert.equal(intervals(), 1, 'diagnostics add no timer to the existing HUD timer');
});

test('actual globe exit measures ordered cleanup phases and snapshots before viewer destruction', () => {
  const { subject, logs, order, advance } = viewDiagnostics();
  subject.onExit = () => order.push('restore-source-view');
  subject.active = true;
  subject.cleanupHandlers = [() => { order.push('handler'); advance(8); }];
  subject.deactivateNavigation = () => { order.push('navigation'); advance(2); };
  subject.autoFollow = { destroy() { order.push('auto-follow'); advance(7); } };
  subject.dataManager = { destroy() { order.push('data-manager'); advance(11); } };
  subject.globe = {
    getPerformanceSnapshot() { order.push('snapshot'); return { updates: 3, renders: 2, updateMaxMs: 5, renderMaxMs: 5, cycleMaxMs: 14, betweenMaxMs: 11 }; },
    destroy() { order.push('viewer'); advance(13); },
  };
  subject.exit(); subject.exit();
  assert.equal(logs.length, 1);
  assertBoundedDiagnostic(logs[0]!, '[globe-perf] exit', { startMs: 100, endMs: 141, handlersMs: 8, resourcesMs: 20, viewerMs: 13, updates: 3, renders: 2, updateMaxMs: 5, renderMaxMs: 5, cycleMaxMs: 14, betweenMaxMs: 11 });
  assert.ok(order.indexOf('snapshot') < order.indexOf('viewer'));
  assert.deepEqual(order.filter(name => name !== 'snapshot'), ['handler', 'navigation', 'auto-follow', 'data-manager', 'viewer', 'restore-source-view']);
});

test('failed initialization and thrown cleanup keep existing failure behavior without success summaries', async () => {
  const failed = viewDiagnostics(true);
  await failed.subject.enter();
  assert.equal(failed.subject.active, false);
  assert.deepEqual(failed.logs, []);
  const cleanup = viewDiagnostics();
  cleanup.subject.active = true;
  cleanup.subject.cleanupHandlers = [() => { throw new Error('cleanup fixture failure'); }];
  assert.throws(() => cleanup.subject.exit(), /cleanup fixture failure/);
  assert.deepEqual(cleanup.logs, []);
});

test('webcam startup failure retires only that layer and logs one fixed warning', async () => {
  const pending = Promise.withResolvers<void>();
  const { subject, logs, intervals } = viewDiagnostics(false, () => pending.promise);
  await subject.enter();
  const layer = subject.webcamLayer;
  assert.ok(layer && subject.hud && subject.timeScrubber);
  assert.equal(intervals(), 1);
  const hud = subject.hud;
  pending.reject(new Error('private fixture detail'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(subject.active, true);
  assert.equal(subject.hud, hud);
  assert.equal(subject.webcamLayer, null);
  assert.equal(layer.destroys, 1);
  subject.exit();
  assert.equal(layer.destroys, 1);
  assert.deepEqual(logs.filter(log => log.level !== 'INFO'), [
    { level: 'WARN', label: '[GodsVisionView] Webcam layer unavailable', context: undefined },
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /private fixture detail/);
});

for (const reopen of [false, true]) {
  test(`webcam rejection after ${reopen ? 'reentry' : 'exit'} leaves the current globe untouched`, async () => {
    const pending = Promise.withResolvers<void>();
    let starts = 0;
    const { subject, logs } = viewDiagnostics(false, () => ++starts === 1 ? pending.promise : Promise.resolve());
    await subject.enter();
    const retired = subject.webcamLayer;
    subject.exit();
    assert.equal(retired.destroys, 1);
    assert.equal(subject.webcamLayer, null);
    if (reopen) await subject.enter();
    const replacement = subject.webcamLayer;
    pending.reject(new Error('retired'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(subject.active, reopen);
    assert.equal(subject.webcamLayer, replacement);
    assert.equal(retired.destroys, 1);
    assert.equal(starts, reopen ? 2 : 1);
    if (reopen) {
      assert.notEqual(replacement, retired);
      assert.equal(replacement.destroys, 0);
      subject.exit();
      assert.equal(replacement.destroys, 1);
    }
    assert.deepEqual(logs.filter(log => log.level !== 'INFO'), []);
  });
}
