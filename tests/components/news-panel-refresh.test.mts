import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after, type TestContext } from 'node:test';
import { getFetchCalls, happyWindow } from '../panels/setup-dom.mts';
import type { NewsItem } from '@/types';

const { buildClusterEvidencePack } = await import('@/services/evidence-pack.ts');
const summaryModule = 'data:text/javascript,' + encodeURIComponent(`
  export * from "${new URL('../../src/services/index.ts', import.meta.url).href}";
  export const generator = { run() { throw Error('Unexpected summary request'); } };
  export const generateSummary = (...args) => generator.run(...args);
`);
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/services' && context.parentURL?.endsWith('/NewsPanel.ts')) {
      return { url: summaryModule, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { NewsPanel } = await import('@/components/NewsPanel.ts');
hook.deregister();
const { generator } = await import(summaryModule);
after(() => happyWindow.close());

const { analysisWorker, activityTracker } = await import('@/services');
const { mlWorker } = await import('@/services/ml-worker.ts');

function article(title: string, pubDate = new Date()): NewsItem {
  return { title, source: 'Fixture', link: 'https://example.org/' + title, pubDate, isAlert: false };
}

function summaryArticles(headlines: string[]): NewsItem[] {
  // News renders newest first; give the intended headline order distinct timestamps.
  const newest = Date.now();
  return headlines.map((title, index) => article(title, new Date(newest - index)));
}

function delayedNews(t: TestContext, stage: 'clustering' | 'sentiment') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release!: () => void;
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
  const cluster = t.mock.method(analysisWorker, 'clusterNews', async (items: NewsItem[]) => {
    if (stage === 'clustering' && items[0]?.title === 'Old') await pending;
    return items.map(item => ({
      evidence: buildClusterEvidencePack({ primaryTitle: item.title, firstSeen: item.pubDate, lastUpdated: item.pubDate, topSources: [] }),
      id: item.title, primaryTitle: item.title, primarySource: item.source, primaryLink: item.link,
      firstSeen: item.pubDate, lastUpdated: item.pubDate, sourceCount: 1, topSources: [], allItems: [item], isAlert: false,
    }));
  });
  t.mock.getter(mlWorker, 'isAvailable', () => true);
  const classify = t.mock.method(mlWorker, 'classifySentiment', async (titles: string[]) => {
    if (stage === 'sentiment' && titles[0] === 'Old') await pending;
    return [];
  });
  const flush = async () => {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(200);
  };
  const mount = () => {
    const panel = new NewsPanel('world', 'World');
    t.after(() => panel.destroy());
    return panel;
  };
  return { panel: mount(), mount, flush, release, fail, cluster, classify };
}

for (const stage of ['clustering', 'sentiment'] as const) {
  for (const outcome of ['current', 'empty', 'filtered', 'disabled', 'replacement'] as const) {
    test(`late ${stage} cannot overwrite ${outcome} news`, async t => {
      const { panel, mount, release, flush, classify } = delayedNews(t, stage);
      panel.renderNews([article('Old')]);
      await flush();
      assert.equal(panel.getContentElement().querySelector('.item-title')?.textContent, 'Old');
      assert.equal(classify.mock.callCount(), stage === 'sentiment' ? 1 : 0);

      let current = panel;
      if (outcome === 'replacement') {
        panel.destroy();
        current = mount();
      }
      if (outcome === 'empty') current.renderNews([]);
      else if (outcome === 'filtered') current.renderFilteredEmpty('Filtered');
      else if (outcome === 'disabled') current.showError('Sources disabled');
      else current.renderNews([article('Current')]);
      await flush();

      const expected = {
        empty: 'common.noNewsAvailable', filtered: 'Filtered', disabled: 'Sources disabled',
        current: 'Current', replacement: 'Current',
      }[outcome];
      const visible = () => current.getContentElement()
        .querySelector('.item.clustered .item-title, .panel-empty, .error-message')?.textContent;
      assert.equal(visible(), expected);
      const calls = classify.mock.callCount();
      release();
      await flush();
      assert.equal(visible(), expected);
      assert.equal(activityTracker.isNewItem('world', 'Old'), false);
      assert.equal(activityTracker.isNewItem('world', 'Current'), expected === 'Current');
      assert.equal(classify.mock.callCount(), calls);
    });
  }
}

test('late calls on a destroyed news panel leave its replacement alone', async t => {
  const { panel, mount, cluster, flush } = delayedNews(t, 'sentiment');
  panel.destroy();
  const next = mount();
  next.renderNews([article('Current')]);
  await flush();
  assert.ok(activityTracker.isNewItem('world', 'Current'));
  panel.destroy();
  assert.ok(activityTracker.isNewItem('world', 'Current'));
  panel.renderFilteredEmpty('Late filter');
  assert.ok(!panel.getElement().querySelector('.panel-data-badge.live'), 'late filter must not mark a destroyed panel live');
  panel.showError('Late error');
  assert.ok(!panel.getContentElement().querySelector('.error-message'), 'late error must not replace destroyed panel content');
  panel.renderNews([article('Late')]);
  await flush();
  assert.equal(cluster.mock.callCount(), 1);
  assert.ok(activityTracker.isNewItem('world', 'Current'));
});

for (const stale of [true, false]) {
  test(`clustering failure keeps ${stale ? 'newer clusters' : 'the current flat list'}`, async t => {
    const { panel, fail, flush } = delayedNews(t, 'clustering');
    const warn = t.mock.method(console, 'warn', () => {});
    panel.renderNews([article('Old')]);
    if (stale) panel.renderNews([article('Current')]);
    await flush();
    fail(new Error('Offline fixture'));
    await flush();
    assert.equal(panel.getContentElement().querySelector('.item-title')?.textContent, stale ? 'Current' : 'Old');
    assert.equal(warn.mock.callCount(), stale ? 0 : 1);
  });
}

const { getPanelHealthRegistry } = await import('@/services/diagnostics/diagnostics-state.ts');
const { WindowedList } = await import('@/components/VirtualList.ts');
const { Panel } = await import('@/components/Panel.ts');

function articles(size: number) {
  return Array.from({ length: size }, (_, i) => article('Batch' + i));
}

const settleWorkers = () => new Promise<void>(resolve => setImmediate(resolve));

for (const size of [1, 15, 16]) {
  for (const outcome of ['disabled', 'empty', 'filtered'] as const) {
    test(`queued ${size}-item news cannot overwrite ${outcome} state`, async t => {
      const { panel, flush } = delayedNews(t, 'sentiment');
      panel.renderNews(articles(size));
      await settleWorkers();
      assert.ok(activityTracker.isNewItem('world', 'Batch0'));
      if (outcome === 'disabled') panel.showError('Sources disabled');
      else if (outcome === 'empty') panel.renderNews([]);
      else panel.renderFilteredEmpty('Filtered');
      const expected = { disabled: 'Sources disabled', empty: 'common.noNewsAvailable', filtered: 'Filtered' }[outcome];
      const visible = () => panel.getContentElement().querySelector('.error-message, .panel-empty')?.textContent;
      if (outcome !== 'filtered') assert.equal(visible(), expected);
      await flush();
      assert.equal(visible(), expected);
      assert.equal(getPanelHealthRegistry().get('world')?.lastError, outcome === 'filtered' ? undefined : expected);
    });
  }

  test(`${size}-item news recovers from an error and keeps its evidence controls`, async t => {
    const registry = getPanelHealthRegistry();
    registry.clear();
    const { panel, flush } = delayedNews(t, 'sentiment');
    document.body.append(panel.getElement());
    t.after(() => panel.getElement().remove());
    panel.showError('Previous error');
    panel.renderNews(articles(size));
    await settleWorkers();
    const root = panel.getContentElement();
    const why = root.querySelector<HTMLButtonElement>('.cluster-why-btn');
    if (size === 16) {
      assert.ok(why);
      why.focus();
      assert.ok(document.activeElement === why);
    } else {
      assert.ok(!why, 'small batches still use the HTML debounce');
    }
    await flush();
    assert.equal(root.querySelectorAll('.cluster-why-btn').length, size);
    if (why) assert.ok(document.activeElement === why && why.isConnected, 'retain the focused evidence control');
    assert.ok(activityTracker.isNewItem('world', 'Batch0'));
    const health = registry.get('world');
    assert.ok(health?.lastRenderAt && health.lastDataUpdateAt);
    assert.equal(health.lastError, undefined);
  });
}

test('windowed news records a successful render before any subsequent HTML flush', async t => {
  const registry = getPanelHealthRegistry();
  registry.clear();
  const { panel } = delayedNews(t, 'sentiment');
  const fresh = t.mock.method(panel, 'markFresh');
  panel.showError('Previous error');
  panel.renderNews(articles(16));
  await settleWorkers();
  assert.equal(panel.getContentElement().querySelectorAll('.cluster-why-btn').length, 16);
  assert.equal(fresh.mock.callCount(), 1);
  const health = registry.get('world');
  assert.equal(health?.lastError, undefined);
  assert.ok(health?.lastRenderAt && health.lastDataUpdateAt);
});

test('identical flat markup after a windowed render replaces obsolete evidence controls', async t => {
  const { panel, flush, release, classify } = delayedNews(t, 'sentiment');
  const items = articles(16);
  items[0] = article('Old');
  for (const item of items) item.pubDate = new Date(Date.now() - 2 * 86_400_000);
  const root = panel.getContentElement();
  panel.renderNews(items);
  await flush();
  assert.equal(root.querySelectorAll('.item:not(.clustered)').length, 16);
  release();
  await flush();
  assert.equal(root.querySelectorAll('.cluster-why-btn').length, 16);
  let resume!: () => void;
  const next = new Promise<void>(resolve => { resume = resolve; });
  classify.mock.mockImplementationOnce(async () => { await next; return []; });
  panel.renderNews(items);
  await flush();
  assert.equal(root.querySelectorAll('.item:not(.clustered)').length, 16);
  assert.equal(root.querySelectorAll('.cluster-why-btn').length, 0);
  resume();
  await flush();
  assert.equal(root.querySelectorAll('.cluster-why-btn').length, 16);
});

test('a throwing windowed renderer leaves the pending flat fallback available', async t => {
  const { panel, flush } = delayedNews(t, 'sentiment');
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(WindowedList.prototype, 'setItems', () => { throw new Error('Render failed'); });
  panel.renderNews(articles(16));
  await flush();
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(panel.getContentElement().querySelectorAll('.item:not(.clustered)').length, 16);
});

test('failed window creation after clearing a settled flat list restores identical articles', async t => {
  const { panel, flush, release } = delayedNews(t, 'sentiment');
  const items = articles(16);
  items[0] = article('Old');
  for (const item of items) item.pubDate = new Date(Date.now() - 2 * 86_400_000);
  const root = panel.getContentElement();
  panel.renderNews(items);
  await flush();
  assert.equal(root.querySelectorAll('.item:not(.clustered)').length, 16);
  const warn = t.mock.method(console, 'warn', () => {});
  const append = t.mock.method(root, 'append', () => { throw new Error('Chunk insertion failed'); }, { times: 1 });
  release();
  await flush();
  assert.equal(append.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(root.querySelectorAll('.item:not(.clustered)').length, 16);
  assert.equal(root.querySelector('.item-title')?.textContent, 'Old');
  panel.renderNews(items);
  await flush();
  assert.equal(root.querySelectorAll('.cluster-why-btn').length, 16);
});

for (const outcome of ['error', 'windowed'] as const) {
  test(`foregrounding a panel does not revive HTML retired by ${outcome} news`, async t => {
    const { panel, flush } = delayedNews(t, 'sentiment');
    let hidden = true;
    t.mock.getter(document, 'visibilityState', () => hidden ? 'hidden' : 'visible');
    document.dispatchEvent(new Event('visibilitychange'));
    const rendered = t.mock.fn();
    try {
      if (outcome === 'windowed') panel.renderNews(articles(16));
      panel.setContent('<div>Obsolete</div>', rendered);
      if (outcome === 'error') panel.showError('Unavailable');
      await flush();
    } finally {
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    }
    await flush();
    assert.equal(rendered.mock.callCount(), 0);
    const root = panel.getContentElement();
    if (outcome === 'error') assert.equal(root.querySelector('.error-message')?.textContent, 'Unavailable');
    else assert.equal(root.querySelectorAll('.cluster-why-btn').length, 16);
    panel.setContent('<div>Latest</div>', rendered);
    await flush();
    assert.equal(root.textContent, 'Latest');
    assert.equal(rendered.mock.callCount(), 1);
  });
}

test('offscreen articles stay retired when an empty panel scrolls back into view', async t => {
  const original = globalThis.IntersectionObserver;
  let intersect!: (visible: boolean) => void;
  globalThis.IntersectionObserver = class extends original {
    constructor(private callback: IntersectionObserverCallback) { super(callback); }
    override observe(target: Element): void {
      intersect = isIntersecting => this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this);
    }
  };
  t.after(() => { globalThis.IntersectionObserver = original; });
  const { panel, flush } = delayedNews(t, 'sentiment');
  intersect(false);
  panel.renderNews(articles(1));
  await flush();
  assert.ok(!panel.getContentElement().querySelector('.item-title'), 'wait for visibility');
  panel.renderNews([]);
  intersect(true);
  await flush();
  assert.equal(panel.getContentElement().querySelector('.error-message')?.textContent, 'common.noNewsAvailable');
});

test('ordinary presentation-only renders run the current callback without marking data fresh', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  class Presentation extends Panel {
    protected override renderUpdatesData(): boolean { return false; }
  }
  const panel = new Presentation({ id: 'presentation', title: 'Presentation' });
  t.after(() => panel.destroy());
  const fresh = t.mock.method(panel, 'markFresh');
  const rendered: string[] = [];
  panel.setContent('<p>Older</p>', () => rendered.push('Older'));
  panel.setContent('<p>Current</p>', () => rendered.push(panel.getContentElement().textContent!));
  assert.deepEqual(rendered, []);
  t.mock.timers.tick(200);
  assert.deepEqual(rendered, ['Current']);
  assert.equal(fresh.mock.callCount(), 0);
  const health = getPanelHealthRegistry().get('presentation');
  assert.ok(health?.lastRenderAt);
  assert.equal(health.lastDataUpdateAt, undefined);
});

async function summaryFixture(t: TestContext, headlines = ['Current']) {
  const { panel, mount, flush } = delayedNews(t, 'sentiment');
  const root = panel.getElement();
  document.body.append(root);
  const key = 'panel_summary_v3_full_world_en';
  const fetches = getFetchCalls().length;
  t.after(() => {
    root.remove();
    localStorage.removeItem(key);
    assert.equal(getFetchCalls().length, fetches);
  });
  type Result = { summary: string };
  const requests: Array<{ titles: string[]; id: string; resolve: (result: Result) => void; reject: (error: Error) => void }> = [];
  t.mock.method(generator, 'run', (titles: string[], _options: unknown, id: string) => {
    return new Promise<Result>((resolve, reject) => requests.push({ titles, id, resolve, reject }));
  });
  panel.renderNews(summaryArticles(headlines));
  await flush();
  const button = root.querySelector<HTMLButtonElement>('.panel-summarize-btn')!;
  const summary = root.querySelector<HTMLElement>('.panel-summary')!;
  const start = () => {
    const count = requests.length;
    button.click();
    assert.equal(requests.length, count + 1);
    assert.deepEqual(requests[count]!.titles, headlines);
    assert.equal(requests[count]!.id, 'world');
    assert.ok(button.disabled && summary.querySelector('.panel-summary-loading'));
    return requests[count]!;
  };
  const error = async (kind: 'reject' | 'empty') => {
    const request = start();
    if (kind === 'reject') request.reject(new Error('Offline failure'));
    else request.resolve({ summary: '' });
    await settleWorkers();
    assert.equal(button.disabled, false);
    assert.equal(summary.querySelector('.panel-summary-error')?.textContent,
      kind === 'reject' ? 'Summary failed' : 'Could not generate summary');
    assert.equal(summary.style.display, 'block');
    assert.equal(localStorage.getItem(key), null);
  };
  return { panel, key, button, summary, requests, start, error, mount, flush };
}

for (const kind of ['reject', 'empty'] as const) {
  for (const retry of ['none', 'pending', 'success', 'cached']) {
    test(`summary ${kind} expires only its own error with retry ${retry}`, async t => {
      const { summary, button, key, requests, start, error } = await summaryFixture(t);
      await error(kind);
      if (retry === 'none') {
        t.mock.timers.tick(2999);
        assert.ok(summary.querySelector('.panel-summary-error'));
        t.mock.timers.tick(1);
        assert.equal(summary.style.display, 'none');
        assert.equal(summary.textContent, '');
        return;
      }
      const result = { summary: 'New result' };
      if (retry === 'cached') {
        localStorage.setItem(key, JSON.stringify({ ...result, timestamp: Date.now(), headlineSignature: '["Current"]' }));
        button.click();
        assert.equal(requests.length, 1);
      } else {
        const next = start();
        button.click();
        assert.equal(requests.length, 2);
        if (retry === 'pending') {
          t.mock.timers.tick(3100);
          assert.ok(button.disabled && summary.querySelector('.panel-summary-loading'));
          assert.equal(summary.style.display, 'block');
        }
        next.resolve(result);
        await settleWorkers();
      }
      assert.equal(summary.querySelector('.panel-summary-text')?.textContent, result.summary);
      t.mock.timers.tick(3100);
      assert.equal(summary.style.display, 'block');
      assert.equal(summary.querySelector('.panel-summary-text')?.textContent, result.summary);
      assert.equal(JSON.parse(localStorage.getItem(key)!).summary, result.summary);
      assert.equal(button.disabled, false);
    });
  }
}

test('a later summary error gets its own full three seconds', async t => {
  const { error, summary } = await summaryFixture(t);
  await error('reject');
  t.mock.timers.tick(1000);
  await error('empty');
  t.mock.timers.tick(2999);
  assert.equal(summary.querySelector('.panel-summary-error')?.textContent, 'Could not generate summary');
  t.mock.timers.tick(1);
  assert.equal(summary.style.display, 'none');
});

test('destroy retires the summary error timer without changing detached content', async t => {
  const { error, panel, summary } = await summaryFixture(t);
  await error('reject');
  panel.destroy();
  const previous = summary.innerHTML;
  t.mock.timers.tick(3100);
  assert.equal(summary.innerHTML, previous);
});

test('a summary rejected after teardown cannot render an error', async t => {
  const { start, panel, summary, button } = await summaryFixture(t, ['Alpha', 'Bravo']);
  const pending = start();
  panel.destroy();
  panel.getElement().remove();
  const launcher = button.outerHTML;
  const previous = summary.innerHTML;
  pending.reject(new Error('Late rejection'));
  await settleWorkers();
  assert.equal(summary.innerHTML, previous);
  assert.equal(button.outerHTML, launcher);
  t.mock.timers.tick(3100);
  assert.equal(summary.innerHTML, previous);
});

async function openSummary(t: TestContext) {
  const fixture = await summaryFixture(t);
  fixture.start().resolve({ summary: 'Current result' });
  await settleWorkers();
  const close = fixture.summary.querySelector<HTMLButtonElement>('.panel-summary-close')!;
  close.focus();
  assert.ok(document.activeElement === close);
  return { ...fixture, close };
}

test('summary Close restores focus to Summarize', async t => {
  const { close, button, summary } = await openSummary(t);
  close.click();
  assert.equal(summary.style.display, 'none');
  assert.equal(summary.textContent, '');
  assert.ok(document.activeElement === button);
});

test('summary Close preserves outside focus', async t => {
  const { button, close, summary } = await openSummary(t);
  close.blur();
  assert.ok(document.activeElement === document.body);
  close.click();
  assert.equal(summary.style.display, 'none');
  assert.ok(document.activeElement === document.body);
  button.click();
  const current = summary.querySelector<HTMLButtonElement>('.panel-summary-close')!;
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  current.click();
  assert.equal(summary.style.display, 'none');
  assert.ok(document.activeElement === outside);
});

for (const state of ['disabled', 'hidden'] as const) {
  test(`summary Close skips a ${state} launcher`, async t => {
    const { button, close, summary } = await openSummary(t);
    button[state] = true;
    const focus = t.mock.method(button, 'focus');
    close.click();
    assert.equal(summary.style.display, 'none');
    assert.equal(focus.mock.callCount(), 0);
    assert.ok(document.activeElement !== button);
  });
}

test('summary Close is inert after teardown', async t => {
  const { button, panel, summary, close } = await openSummary(t);
  panel.destroy();
  const previous = summary.innerHTML;
  close.click();
  assert.equal(summary.innerHTML, previous);
  assert.ok(document.activeElement !== button);
});

test('obsolete summary Close cannot dismiss identical cached text', async t => {
  const { button, summary, close, requests } = await openSummary(t);
  close.click();
  button.click();
  const current = summary.querySelector<HTMLButtonElement>('.panel-summary-close')!;
  assert.ok(current && current !== close);
  current.focus();
  close.click();
  assert.equal(requests.length, 1);
  assert.equal(summary.style.display, 'block');
  assert.equal(summary.querySelector('.panel-summary-text')?.textContent, 'Current result');
  assert.ok(document.activeElement === current);
  current.click();
  assert.equal(summary.style.display, 'none');
});

test('Summarize consumes repeated Enter and permits a fresh press', async t => {
  const { button, summary, close, requests } = await openSummary(t);
  close.click();
  button.focus();
  const press = (key: string, repeat: boolean) => {
    const event = new window.KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(press('Enter', true), true);
  assert.equal(press('Enter', true), true);
  assert.equal(summary.style.display, 'none');
  assert.equal(press('Tab', true), false);
  assert.equal(press('Enter', false), false);
  button.click();
  assert.equal(requests.length, 1);
  assert.equal(summary.style.display, 'block');
});

test('a destroyed idle panel cannot start a summary', async t => {
  const { panel, button, summary, requests, key } = await summaryFixture(t, ['Alpha', 'Bravo']);
  panel.destroy();
  panel.getElement().remove();
  const previous = [button.outerHTML, summary.outerHTML];
  assert.equal(button.disabled, false);
  button.click();
  await settleWorkers();
  assert.equal(requests.length, 0);
  assert.deepEqual([button.outerHTML, summary.outerHTML], previous);
  assert.equal(localStorage.getItem(key), null);
});

for (const replacement of ['none', 'same', 'different'] as const) {
  test(`late summary success after destruction with replacement signature ${replacement}`, async t => {
    const headlines = ['Alpha', 'Bravo'];
    const { panel, start, button, summary, key, requests, mount, flush } = await summaryFixture(t, headlines);
    const old = start();
    panel.destroy();
    panel.getElement().remove();
    assert.ok(!button.isConnected && !summary.isConnected);
    const detached = [button.outerHTML, summary.outerHTML];
    const current = replacement === 'none' ? null : mount();
    if (current) {
      const root = current.getElement();
      document.body.append(root);
      t.after(() => root.remove());
      const updated = replacement === 'same' ? headlines : ['Alpha', 'Charlie'];
      current.renderNews(summaryArticles(updated));
      await flush();
      root.querySelector<HTMLButtonElement>('.panel-summarize-btn')!.click();
      assert.equal(requests.length, 2);
      assert.equal(requests[1]!.id, old.id);
      assert.deepEqual(requests[1]!.titles, updated);
      requests[1]!.resolve({ summary: 'Replacement result' });
      await settleWorkers();
      const cached = JSON.parse(localStorage.getItem(key)!);
      assert.equal(cached.summary, 'Replacement result');
      assert.equal(cached.headlineSignature, JSON.stringify(updated));
    }
    const saved = localStorage.getItem(key);
    if (!current) assert.equal(saved, null);
    old.resolve({ summary: 'Retired result' });
    await settleWorkers();
    assert.equal(localStorage.getItem(key), saved);
    assert.deepEqual([button.outerHTML, summary.outerHTML], detached);
    if (!current) return;
    const root = current.getElement();
    const visible = () => root.querySelector('.panel-summary-text')?.textContent;
    assert.equal(visible(), 'Replacement result');
    root.querySelector<HTMLButtonElement>('.panel-summary-close')!.click();
    assert.equal(visible(), undefined);
    root.querySelector<HTMLButtonElement>('.panel-summarize-btn')!.click();
    await settleWorkers();
    assert.equal(requests.length, 2);
    assert.equal(visible(), 'Replacement result');
    assert.equal(localStorage.getItem(key), saved);
  });
}

test('a live panel ignores a late summary after its headlines change', async t => {
  const { panel, start, button, summary, key, flush } = await summaryFixture(t, ['Alpha', 'Bravo']);
  const pending = start();
  panel.renderNews(summaryArticles(['Alpha', 'Charlie']));
  await flush();
  pending.resolve({ summary: 'Retired result' });
  await settleWorkers();
  assert.equal(localStorage.getItem(key), null);
  assert.equal(summary.style.display, 'none');
  assert.equal(summary.textContent, '');
  assert.equal(button.disabled, false);
});
