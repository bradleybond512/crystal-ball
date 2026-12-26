import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';

const { HeatmapPanel } = await import('../MarketPanel.ts');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
after(() => happyWindow.close());

const sectors = [{ name: 'Energy & <b>Power</b>', change: 0 }, { name: 'Utilities', change: -2 }];
const invalid = [null, NaN, Infinity, -Infinity].map((change, index) => ({ name: `Invalid ${index}`, change }));

function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = globalThis.IntersectionObserver;
  let visible!: (value: boolean) => void;
  Object.assign(globalThis, { IntersectionObserver: class {
    constructor(callback: IntersectionObserverCallback) {
      visible = isIntersecting => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  } });
  t.after(() => { globalThis.IntersectionObserver = original; });
  const registry = getPanelHealthRegistry();
  registry.clear();
  const panel = new HeatmapPanel();
  document.body.append(panel.getElement());
  t.after(() => { panel.destroy(); panel.getElement().remove(); });
  const fresh = t.mock.method(panel, 'markFresh');
  const health = () => registry.get('heatmap');
  return { panel, content: panel.getContentElement(), visible, fresh, health };
}

test('sector cells retain zero and losses, escape labels and omit nonfinite readings', t => {
  const { panel, content, visible } = mount(t);
  visible(true);
  panel.renderHeatmap([...invalid, ...sectors]);
  t.mock.timers.tick(200);
  assert.deepEqual([...content.querySelectorAll('.sector-name')].map(el => el.textContent), sectors.map(row => row.name));
  assert.ok(!content.querySelector('.sector-name b'));
  assert.equal(content.querySelector('.heatmap-cell.up-1 .sector-change.up')?.textContent, '+0.00%');
  assert.equal(content.querySelector('.heatmap-cell.down-3 .sector-change.down')?.textContent, '-2.00%');
});

for (const scenario of ['empty', 'invalid', 'rate limited', 'hidden']) {
  test(`sector heatmap: ${scenario} error survives queued cells until an identical retry`, t => {
    const { panel, content, visible, fresh, health } = mount(t);
    visible(scenario !== 'hidden');
    panel.renderHeatmap(sectors);
    if (scenario === 'hidden') t.mock.timers.tick(200);
    assert.ok(!content.querySelector('.heatmap-cell'));
    const expected = scenario === 'rate limited' ? 'Temporarily rate limited' : 'common.failedSectorData';
    if (scenario === 'rate limited') panel.showError(expected);
    else panel.renderHeatmap(scenario === 'invalid' ? invalid : []);
    assert.equal(content.querySelector('.error-message')?.textContent, expected);
    if (scenario === 'hidden') visible(true);
    t.mock.timers.tick(200);
    assert.equal(content.querySelector('.error-message')?.textContent, expected);
    assert.equal(health()?.lastError, expected);
    assert.equal(health()?.lastDataUpdateAt, undefined);
    assert.equal(fresh.mock.callCount(), 0);

    panel.renderHeatmap(sectors);
    t.mock.timers.tick(200);
    assert.equal(content.querySelectorAll('.heatmap-cell').length, sectors.length);
    assert.ok(!content.querySelector('.error-message'));
    assert.equal(health()?.lastError, undefined);
    assert.equal(health()?.status, 'healthy');
    assert.equal(fresh.mock.callCount(), 1);
  });
}

test('a retired heatmap cannot report a late error against its replacement', t => {
  const { panel, content, health } = mount(t);
  panel.destroy();
  panel.getElement().remove();
  const replacement = new HeatmapPanel();
  t.after(() => replacement.destroy());
  replacement.renderHeatmap(sectors);
  t.mock.timers.tick(200);
  assert.equal(replacement.getContentElement().querySelectorAll('.heatmap-cell').length, sectors.length);
  assert.ok(health()?.lastDataUpdateAt);
  panel.showError('Retired request');
  assert.equal(health()?.lastError, undefined);
  assert.ok(!content.querySelector('.error-message'));
});
