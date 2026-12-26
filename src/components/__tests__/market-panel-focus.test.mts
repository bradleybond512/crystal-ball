import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';

const { MarketPanel, CommoditiesPanel } = await import('../MarketPanel.ts');

test('Markets exposes one named scroll region and preserves focus across updates and errors', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  const panel = new MarketPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => {
    panel.destroy();
    root.remove();
    outside.remove();
  });

  const rows = Array.from({ length: 40 }, (_, i) => ({
    symbol: `X${i}`, display: `X${i}`, name: `Example ${i}`, price: 10, change: 1,
  }));
  panel.renderMarkets(rows);
  t.mock.timers.tick(200);
  const region = panel.getContentElement();
  assert.equal(region.id, 'marketsContent');
  assert.equal(region.tabIndex, 0);
  assert.ok(region.classList.contains('markets-scroll'));
  assert.equal(region.getAttribute('role'), 'region');
  assert.equal(root.querySelector('.panel-title')?.textContent, 'panels.markets');
  assert.equal(region.getAttribute('aria-label'), root.querySelector('.panel-title')?.textContent);
  assert.equal(region.querySelectorAll('.market-item').length, rows.length);
  assert.equal(region.querySelector('[tabindex]'), null);
  assert.equal(document.activeElement, outside);

  region.focus();
  panel.renderMarkets(rows.map(row => ({ ...row, name: 'Updated' })));
  t.mock.timers.tick(200);
  assert.equal(region.querySelector('.market-name')?.textContent, 'Updated');
  assert.equal(document.activeElement, region);
  panel.renderMarkets([], true);
  assert.equal(region.querySelector('.error-message')?.textContent, 'common.rateLimitedMarket');
  assert.equal(document.activeElement, region);
});

after(() => happyWindow.close());

function quote(name: string, price: number | null, change: number | null) {
  return { symbol: name, display: name, name, price, change, sparkline: [2, 3] };
}

const unusable = [null, NaN, Infinity, -Infinity].map((price, i) => quote(`Bad${i}`, price, 2));

for (const kind of ['market', 'commodity'] as const) {
  function fixture() {
    const panel = kind === 'market' ? new MarketPanel() : new CommoditiesPanel();
    const render = (rows: ReturnType<typeof quote>[], limited = false) => {
      if (panel instanceof MarketPanel) panel.renderMarkets(rows, limited);
      else panel.renderCommodities(rows);
    };
    return { panel, render, region: panel.getContentElement() };
  }

  test(`${kind}: finite prices survive mixed rows and missing changes stay neutral`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { panel, render, region } = fixture();
    t.after(() => panel.destroy());
    render([
      ...unusable, quote('Zero', 0, 0), quote('Missing', 12, null),
      quote('Unknown', 13, NaN), quote('Down', 14, -2),
    ]);
    t.mock.timers.tick(200);
    const items = [...region.querySelectorAll(`.${kind}-item`)];
    assert.deepEqual(items.map(item => item.querySelector(`.${kind}-name`)?.textContent),
      ['Zero', 'Missing', 'Unknown', 'Down']);
    assert.equal(items[0]?.querySelector(`.${kind}-price`)?.textContent,
      '$' + (0).toLocaleString(undefined, { minimumFractionDigits: 2 }));
    assert.equal(items[0]?.querySelector(`.${kind}-change.up`)?.textContent, '+0.00%');
    assert.equal(items[3]?.querySelector(`.${kind}-change.down`)?.textContent, '-2.00%');
    assert.ok(items[3]?.querySelector('.mini-sparkline'));
    for (const item of items.slice(1, 3)) {
      const change = item.querySelector(`.${kind}-change`);
      assert.equal(change?.textContent, '—');
      assert.equal(change?.matches('.up, .down'), false);
      assert.doesNotMatch(item.querySelector('.mini-sparkline')?.outerHTML ?? '', /--red|--green/);
    }
  });

  for (const limited of kind === 'market' ? [false, true] : [false]) {
    const error = kind === 'commodity' ? 'common.failedCommodities'
      : limited ? 'common.rateLimitedMarket' : 'common.failedMarketData';
    test(`${kind}: ${error} supersedes queued prices and allows an identical retry`, t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { panel, render, region } = fixture();
      t.after(() => panel.destroy());
      const valid = [quote('Available', 9, 1)];
      render(valid);
      render(unusable, limited);
      assert.equal(region.querySelector('.error-message')?.textContent, error);
      t.mock.timers.tick(200);
      assert.equal(region.querySelector('.error-message')?.textContent, error);
      assert.equal(region.querySelectorAll(`.${kind}-item`).length, 0);
      render(valid);
      t.mock.timers.tick(200);
      assert.equal(region.querySelector(`.${kind}-name`)?.textContent, 'Available');
      assert.ok(!region.querySelector('.error-message'));
    });
  }
}

const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
const commodityHealth = () => getPanelHealthRegistry().get('commodities');

for (const message of ['Market data temporarily unavailable (rate limited) — retrying shortly', undefined]) {
  test(`commodity: direct ${message ? 'rate limit' : 'default error'} cancels queued prices without blocking recovery`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const panel = new CommoditiesPanel();
    t.after(() => panel.destroy());
    const content = panel.getContentElement();
    const prices = [quote('Copper', 4, 0)];
    const fresh = t.mock.method(panel, 'markFresh');
    panel.renderCommodities(prices);
    panel.showError(message);
    const expected = message ?? 'common.failedToLoad';
    assert.equal(content.querySelector('.error-message')?.textContent, expected);
    t.mock.timers.tick(200);
    assert.equal(content.querySelector('.error-message')?.textContent, expected);
    assert.ok(!content.querySelector('.commodity-item'));
    assert.equal(commodityHealth()?.lastError, expected);
    assert.equal(fresh.mock.callCount(), 0);
    panel.renderCommodities(prices);
    t.mock.timers.tick(200);
    assert.equal(content.querySelector('.commodity-name')?.textContent, 'Copper');
    assert.equal(commodityHealth()?.lastError, undefined);
    assert.equal(fresh.mock.callCount(), 1);
  });
}

test('commodity: late direct errors from a retired panel do not affect its replacement', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const retired = new CommoditiesPanel();
  retired.destroy();
  const replacement = new CommoditiesPanel();
  t.after(() => replacement.destroy());
  replacement.renderCommodities([quote('Gold', 100, 1)]);
  t.mock.timers.tick(200);
  assert.equal(replacement.getContentElement().querySelector('.commodity-name')?.textContent, 'Gold');
  retired.showError('Expired request');
  assert.equal(commodityHealth()?.lastError, undefined);
  assert.ok(!retired.getContentElement().querySelector('.error-message'));
});
