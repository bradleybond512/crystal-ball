import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import { happyWindow } from '../panels/setup-dom.mts';
import type { NewsItem } from '@/types';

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
