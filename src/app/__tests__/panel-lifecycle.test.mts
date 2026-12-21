import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, type TestContext } from 'node:test';
import ts from 'typescript';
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
