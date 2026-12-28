import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, type TestContext } from 'node:test';
import ts from 'typescript';
import { Window } from 'happy-dom';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';
import { destroyUniquePanels } from '../panel-lifecycle.ts';

const { Panel } = await import('../../components/Panel.ts');
const { StatusPanel } = await import('../../components/StatusPanel.ts');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
after(() => happyWindow.close());

function statusFixture(t: TestContext, isDesktopApp = false) {
  const refresh = t.mock.fn();
  const stop = t.mock.method(Panel, 'stopHeartbeatTicker');
  const health = getPanelHealthRegistry();
  const ctx = { isDesktopApp, statusPanel: null, unifiedSettings: null } as unknown as import('../app-context.ts').AppContext;
  const disposed: boolean[] = [];
  const opens: unknown[][] = [];
  class UnifiedSettings {
    open(...args: unknown[]) { opens.push(args); }
    refreshStatusTab = refresh;
    destroy() {
      disposed.push(ctx.statusPanel === null && health.get('status')?.mounted === false);
    }
  }
  const dependencies: Record<string, unknown> = {
    '@/components': { StatusPanel },
    '@/components/UnifiedSettings': { UnifiedSettings },
    '@/utils': { debounce: () => () => {} },
  };
  const source = readFileSync(new URL('../event-handlers.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source.replace(/import\.meta\.env/g, 'viteEnv'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = {} as typeof import('../event-handlers.ts');
  new Function('require', 'exports', 'viteEnv', compiled)((id: string) => dependencies[id] ?? {}, module, {});
  function start() {
    const owner = new module.EventHandlerManager(ctx, {} as import('../event-handlers.ts').EventHandlerCallbacks);
    owner.setupStatusPanel();
    const status = ctx.statusPanel;
    assert.ok(status instanceof StatusPanel);
    t.after(() => { if (health.get('status')?.mounted) status.destroy(); });
    assert.equal(health.get('status')?.mounted, true);
    return { owner, status };
  }
  return { start, ctx, refresh, stop, disposed, health, opens };
}

for (const desktop of [false, true]) {
  test(`${desktop ? 'desktop' : 'web'} onboarding and settings requests reach only the current owner`, async t => {
    const { WelcomeFlow } = await import('../../components/WelcomeFlow.ts');
    const { start, opens } = statusFixture(t, desktop);
    const { owner } = start();
    const request = (detail?: unknown) => document.dispatchEvent(new CustomEvent('wm:open-settings', { detail }));
    owner.setupUnifiedSettings();
    document.body.classList.add('animations-paused');
    t.after(() => {
      document.body.classList.remove('animations-paused');
      localStorage.removeItem('cb:onboarding-complete');
      document.querySelector('.cb-backdrop')?.remove();
    });
    new WelcomeFlow().show();
    for (const label of ['Skip for now', 'Continue', 'Open Settings']) {
      const button = [...document.querySelectorAll<HTMLButtonElement>('.cb-backdrop button')]
        .find(control => control.textContent === label);
      assert.ok(button, label);
      button.click();
    }
    assert.equal(WelcomeFlow.shouldShow(), false);
    assert.deepEqual(opens.splice(0), [[]]);
    request();
    request({ focus: 'other' });
    request({ focus: 'imessage' });
    const focused = desktop ? ['general', 'imessage'] : [];
    assert.deepEqual(opens.splice(0), [[], [], focused]);
    owner.destroy();
    owner.destroy();
    request();
    request({ focus: 'imessage' });
    assert.deepEqual(opens, []);

    const next = start();
    next.owner.setupUnifiedSettings();
    request();
    request({ focus: 'imessage' });
    assert.deepEqual(opens.splice(0), [[], focused]);
    next.owner.destroy();
    request();
    assert.deepEqual(opens, []);
  });
}

test('status teardown detaches updates before settings disposal and isolates a replacement workspace', t => {
  const { start, ctx, refresh, stop, disposed } = statusFixture(t);
  const { owner, status } = start();
  const destroy = t.mock.method(status, 'destroy');
  owner.setupUnifiedSettings();
  status.updateApi('Finnhub', { status: 'ok' });
  assert.equal(refresh.mock.callCount(), 1);
  owner.destroy();
  owner.destroy();
  assert.deepEqual(disposed, [true]);
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(stop.mock.callCount(), 1);
  assert.ok(ctx.statusPanel === null && ctx.unifiedSettings === null);
  assert.ok(status.onUpdate === null);

  const next = start();
  next.owner.setupUnifiedSettings();
  status.updateApi('Finnhub', { status: 'error' });
  assert.equal(refresh.mock.callCount(), 1);
  next.status.updateApi('Finnhub', { status: 'ok' });
  assert.equal(refresh.mock.callCount(), 2);
  next.owner.destroy();
  assert.deepEqual(disposed, [true, true]);
  assert.equal(stop.mock.callCount(), 2);
});

test('status teardown releases the last panel even if settings never started', t => {
  const { start, ctx, health, stop } = statusFixture(t);
  const { owner } = start();
  owner.destroy();
  owner.destroy();
  assert.equal(health.get('status')?.mounted, false);
  assert.ok(ctx.statusPanel === null);
  assert.equal(stop.mock.callCount(), 1);
});

test('status teardown keeps the shared ticker running until the remaining panel is destroyed', t => {
  const { start, health, stop } = statusFixture(t);
  const { owner } = start();
  const sibling = new Panel({ id: 'sibling', title: 'Sibling' });
  try {
    owner.destroy();
    assert.equal(health.get('status')?.mounted, false);
    assert.equal(health.get('sibling')?.mounted, true);
    assert.equal(stop.mock.callCount(), 0);
  } finally {
    sibling.destroy();
  }
  assert.equal(health.get('sibling')?.mounted, false);
  assert.equal(stop.mock.callCount(), 1);
});

test('panel teardown destroys every mounted panel exactly once', () => {
  let firstCalls = 0;
  let secondCalls = 0;
  const first = { destroy: () => { firstCalls += 1; } };
  const second = { destroy: () => { secondCalls += 1; } };

  destroyUniquePanels([first, second, first, null, undefined]);

  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 1);
});

test('layout and shared ticker release their panel ownership on teardown', () => {
  const layoutSource = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
  const panelSource = readFileSync(
    new URL('../../components/Panel.ts', import.meta.url),
    'utf8',
  );

  assert.match(layoutSource, /destroyUniquePanels/);
  assert.match(layoutSource, /Object\.values\(this\.ctx\.panels\)/);
  assert.match(layoutSource, /Object\.values\(this\.ctx\.newsPanels\)/);
  assert.match(layoutSource, /private eewStatusBar: EEWStatusBar \| null/);
  assert.match(layoutSource, /this\.eewStatusBar\?\.destroy\(\)/);
  assert.match(layoutSource, /this\.spaceWeatherStatusBarPoller\?\.stop\(\)/);
  assert.match(panelSource, /Panel\.instances\.size === 0/);
  assert.match(panelSource, /Panel\.stopHeartbeatTicker\(\)/);
});

function compileTimelineOwner(path: string) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function('require', 'exports', 'window', 'document', 'CustomEvent', 'setTimeout', compiled);
}

const loadTimeline = compileTimelineOwner('../../components/AlertTimeline.ts');
const loadLayout = compileTimelineOwner('../panel-layout.ts');

function timelineFixture(t: TestContext) {
  const win = new Window();
  t.after(() => win.close());
  const doc = win.document as unknown as Document;
  const add = t.mock.method(doc, 'addEventListener');
  const remove = t.mock.method(doc, 'removeEventListener');
  const listeners = () => {
    const dismiss = new Set<unknown>();
    for (const { arguments: [type, fn] } of add.mock.calls) if (type === 'mousedown') dismiss.add(fn);
    for (const { arguments: [type, fn] } of remove.mock.calls) if (type === 'mousedown') dismiss.delete(fn);
    return [...dismiss] as EventListener[];
  };
  const alerts = [
    { severity: 'high', title: 'Explain', explanation: { why: 'Fixture', relatedEvents: [], sources: [] } },
    { severity: 'high', title: 'Navigate', location: { lat: 0, lon: 0 } },
  ].map(a => ({ ...a, source: 'Fixture', timestamp: Date.now() - 60_000 }));
  const reads = t.mock.fn(() => alerts);
  const routes: string[] = [];
  const timers = new Map<number, () => void>();
  const subscribers = new Set<() => void>();
  const deferred: (() => void)[] = [];
  const unsub = t.mock.fn((fn: () => void) => subscribers.delete(fn));
  let next = 0;
  const clock = {
    innerHeight: 720,
    setInterval(fn: () => void, ms: number) {
      assert.equal(ms, 30_000);
      timers.set(++next, fn);
      return next;
    },
    clearInterval: (id: number) => timers.delete(id),
  };
  const deps = {
    unifiedAlertStore: {
      getAll: reads,
      subscribe(fn: () => void) { subscribers.add(fn); return () => unsub(fn); },
    },
    formatDurationMinutes: String,
    panelForAlert: () => 'fixture',
    jumpToPanel: (id: string) => routes.push(id),
    flashPanel: () => routes.push('flash'),
    pulseAlertOnMap: () => routes.push('pulse'),
  };
  doc.addEventListener('cb:focus-map', () => routes.push('map'));
  const component = {} as typeof import('../../components/AlertTimeline.ts');
  loadTimeline(() => deps, component, clock, doc, win.CustomEvent, (fn: () => void) => deferred.push(fn));
  const timeline = new component.AlertTimeline();
  const layout = {} as typeof import('../panel-layout.ts');
  const layoutDeps = { ...component, debounce: () => () => {}, destroyUniquePanels };
  loadLayout(() => layoutDeps, layout, win, doc, win.CustomEvent);
  const owner = new layout.PanelLayoutManager(
    { panels: {}, newsPanels: {} } as import('../app-context.ts').AppContext,
    {} as import('../panel-layout.ts').PanelLayoutCallbacks,
  ) as unknown as { createPanels(): void; mountAlertTimeline(): void; destroy(): void };
  const mount = () => timeline.mount(doc.body);
  const flush = () => deferred.splice(0).forEach(fn => fn());
  const bar = () => doc.querySelector<HTMLElement>('.at-bar.at-sev-3')!;
  const open = () => {
    bar().click();
    const popup = doc.querySelector<HTMLElement>('.at-dropdown')!;
    const [explain, navigate] = popup.querySelectorAll<HTMLElement>('.at-row');
    return { popup, explain: explain!, navigate: navigate! };
  };
  return { owner, doc, mount, timeline, open, bar, listeners, flush, routes, timers, subscribers, unsub, reads };
}

for (const phase of ['immediate', 'deferred']) {
  test(`Alert timeline ${phase} teardown`, t => {
    const f = timelineFixture(t);
    f.mount();
    f.open();
    if (phase === 'deferred') f.flush();
    f.timeline.destroy();
    f.flush();
    assert.equal(f.doc.querySelectorAll('.at-dropdown').length, 0, 'orphan popups');
    assert.equal(f.listeners().length, 0, 'dismiss listeners');
    assert.equal(f.timers.size, 0, 'refresh timers');
    assert.equal(f.subscribers.size, 0, 'active subscriptions');
    f.timeline.destroy();
    assert.equal(f.unsub.mock.callCount(), 1, 'unsubscribe count');
  });
}

test('Alert timeline retired callbacks', t => {
  const f = timelineFixture(t);
  f.mount();
  const [refresh] = f.timers.values();
  const [notify] = f.subscribers;
  f.timeline.destroy();
  const before = f.reads.mock.callCount();
  refresh!();
  notify!();
  assert.equal(f.reads.mock.callCount() - before, 0, 'stale reads');
});

test('Alert timeline stale bars', t => {
  const f = timelineFixture(t);
  f.mount();
  const old = f.bar();
  const [notify] = f.subscribers;
  notify!();
  assert.equal(old.isConnected, false);
  old.click();
  assert.equal(f.doc.querySelectorAll('.at-dropdown').length, 0, 'obsolete popups');
});

test('Alert timeline retired mount', t => {
  const f = timelineFixture(t);
  f.mount();
  f.mount();
  assert.equal(f.timers.size, 1, 'duplicate timers');
  assert.equal(f.subscribers.size, 1);
  f.timeline.destroy();
  f.mount();
  assert.equal(f.doc.querySelectorAll('.alert-timeline').length, 0, 'retired mount');
});

for (const reason of ['replaced', 'detached', 'removed']) {
  test(`Alert timeline ignores ${reason} rows`, t => {
    const f = timelineFixture(t);
    f.mount();
    const { popup, explain, navigate } = f.open();
    if (reason === 'replaced') {
      f.open();
      f.doc.body.append(popup);
    } else if (reason === 'detached') popup.remove();
    else f.doc.body.append(explain, navigate);
    explain.click();
    navigate.click();
    assert.equal(explain.querySelector<HTMLElement>('.at-row-explain')!.style.display, 'none', 'obsolete explanation');
    assert.equal(f.routes.length, 0, 'obsolete navigation');
  });
}

test('Alert timeline navigates and dismisses live rows', t => {
  const f = timelineFixture(t);
  f.mount();
  const { popup, explain, navigate } = f.open();
  f.flush();
  assert.equal(f.listeners().length, 1);
  explain.dispatchEvent(new Event('mousedown', { bubbles: true }));
  explain.click();
  assert.equal(explain.querySelector<HTMLElement>('.at-row-explain')!.style.display, 'block');
  assert.equal(popup.isConnected, true);
  navigate.click();
  assert.deepEqual(f.routes, ['fixture', 'flash', 'map', 'pulse']);
  assert.equal(popup.isConnected, false, 'route popups');
  assert.equal(f.listeners().length, 0, 'route listeners');
});

test('Alert timeline layout replacement', t => {
  const f = timelineFixture(t);
  assert.equal(f.owner.createPanels.toString().includes('this.mountAlertTimeline()'), true, 'layout mount wired');
  f.owner.mountAlertTimeline();
  const old = f.open();
  f.owner.mountAlertTimeline();
  assert.equal(f.doc.querySelectorAll('.alert-timeline').length, 1, 'replacement timelines');
  assert.equal(old.popup.isConnected, false);
  assert.equal(f.subscribers.size, 1);
  assert.equal(f.timers.size, 1);
  f.open().navigate.click();
  assert.deepEqual(f.routes, ['fixture', 'flash', 'map', 'pulse']);
  f.owner.destroy();
  assert.equal(f.unsub.mock.callCount(), 2);
});

test('Alert timeline layout teardown', t => {
  const f = timelineFixture(t);
  f.owner.mountAlertTimeline();
  f.open();
  f.owner.destroy();
  f.owner.destroy();
  assert.equal(f.doc.querySelectorAll('.alert-timeline').length, 0, 'layout timelines');
  assert.equal(f.doc.querySelectorAll('.at-dropdown').length, 0);
  assert.equal(f.subscribers.size, 0);
  assert.equal(f.timers.size, 0);
  f.owner.mountAlertTimeline();
  assert.equal(f.doc.querySelectorAll('.alert-timeline').length, 0, 'layout retired');
});

test('Alert timeline ignores stale dismissal', t => {
  const f = timelineFixture(t);
  f.mount();
  const old = f.open();
  f.flush();
  const [dismiss] = f.listeners();
  const current = f.open();
  f.flush();
  assert.equal(old.popup.isConnected, false, 'old popup removed');
  assert.equal(f.listeners().length, 1, 'replacement listeners');
  dismiss!(new Event('mousedown'));
  assert.equal(current.popup.isConnected, true, 'stale dismissal');
  f.doc.body.dispatchEvent(new Event('mousedown', { bubbles: true }));
  assert.equal(current.popup.isConnected, false, 'outside dismissal');
  assert.equal(f.listeners().length, 0);
});

for (const state of ['detached', 'moved', 'destroyed']) {
  test(`Alert timeline ignores ${state} bar`, t => {
    const f = timelineFixture(t);
    f.mount();
    const bar = f.bar();
    const root = f.timeline.getElement();
    if (state === 'detached') root.remove();
    if (state === 'moved') f.doc.body.append(bar);
    if (state === 'destroyed') {
      f.timeline.destroy();
      f.doc.body.append(root);
    }
    bar.click();
    assert.equal(f.doc.querySelectorAll('.at-dropdown').length, 0, 'inert bar');
  });
}
