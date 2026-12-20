import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import { happyWindow } from '../panels/setup-dom.mts';
import type { NewsItem } from '@/types';

const { buildClusterEvidencePack } = await import('@/services/evidence-pack.ts');
const { NewsPanel } = await import('@/components/NewsPanel.ts');
after(() => happyWindow.close());

const { analysisWorker, activityTracker } = await import('@/services');
const { mlWorker } = await import('@/services/ml-worker.ts');

function article(title: string): NewsItem {
  return { title, source: 'Fixture', link: 'https://example.org/' + title, pubDate: new Date(), isAlert: false };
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
