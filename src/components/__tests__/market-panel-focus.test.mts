import assert from 'node:assert/strict';
import test from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';

const { MarketPanel } = await import('../MarketPanel.ts');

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
    happyWindow.close();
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
