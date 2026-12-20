import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';
import type { CountryDisplacement, UnhcrSummary } from '../../services/displacement/index.ts';

const { DisplacementPanel } = await import('../DisplacementPanel.ts');
after(() => happyWindow.close());

const origin: CountryDisplacement = {
  code: 'AAA', name: 'Origin & <West>', refugees: 200_000, asylumSeekers: 50_000, idps: 0,
  stateless: 0, totalDisplaced: 250_000, hostRefugees: 0, hostAsylumSeekers: 0, hostTotal: 0, lat: 0, lon: 0,
};
const host = {
  ...origin, code: 'BBB', name: 'Host', refugees: 0, asylumSeekers: 0, totalDisplaced: 0,
  hostRefugees: 200_000, hostAsylumSeekers: 50_000, hostTotal: 250_000, lat: -12, lon: 30,
};
const summary: UnhcrSummary = {
  year: 2025, countries: [origin, host], topFlows: [],
  globalTotals: { refugees: 200_000, asylumSeekers: 50_000, idps: 0, stateless: 0, total: 250_000 },
};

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
  const panel = new DisplacementPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const calls: [number, number][] = [];
  panel.setCountryClickHandler((lat, lon) => calls.push([lat, lon]));
  const content = panel.getContentElement();
  const render = () => t.mock.timers.tick(200);
  const tab = (key: string) => content.querySelector<HTMLButtonElement>(`.disp-tab[data-tab="${key}"]`)!;
  return { panel, content, calls, render, tab, visible };
}

test('first delayed render exposes native country and tab buttons with nested click targets', t => {
  const { panel, content, calls, render, tab } = mount(t);
  panel.setData(summary);
  assert.ok(!content.querySelector('.disp-row'));
  render();
  const button = content.querySelector<HTMLButtonElement>('.disp-name > button')!;
  assert.ok(button);
  assert.equal(button.type, 'button');
  assert.equal(button.textContent, origin.name);
  button.focus();
  assert.ok(document.activeElement === button);
  button.click();
  assert.deepEqual(calls, [[0, 0]]);
  assert.equal(tab('origins').getAttribute('aria-pressed'), 'true');
  assert.equal(tab('hosts').getAttribute('aria-pressed'), 'false');
  const nested = document.createElement('span');
  tab('hosts').append(nested);
  nested.click();
  render();
  assert.equal(tab('hosts').getAttribute('aria-pressed'), 'true');
  assert.equal(tab('origins').getAttribute('aria-pressed'), 'false');
  assert.equal(content.querySelector('.disp-name button')?.textContent, host.name);
  assert.equal(content.querySelector('.disp-count')?.textContent, '250K');
  content.querySelector<HTMLElement>('.disp-badge')!.click();
  button.click();
  assert.deepEqual(calls, [[0, 0], [-12, 30]]);
  tab('origins').click();
  render();
  assert.equal(content.querySelector('.disp-name button')?.textContent, origin.name);
});

test('identical refreshes dispatch once, deferred updates use the newest coordinates and destroy releases clicks', t => {
  const { panel, content, calls, render, visible } = mount(t);
  panel.setData(summary);
  render();
  const count = content.querySelector<HTMLElement>('.disp-count')!;
  for (let i = 0; i < 3; i++) panel.setData(summary);
  render();
  assert.ok(content.querySelector('.disp-count') === count);
  count.click();
  assert.deepEqual(calls, [[0, 0]]);
  visible(false);
  for (const lon of [20, 90]) panel.setData({ ...summary, countries: [{ ...origin, lat: 15, lon }] });
  render();
  assert.ok(content.querySelector('.disp-count') === count);
  visible(true);
  render();
  const next = content.querySelector<HTMLElement>('.disp-count')!;
  count.click();
  next.click();
  assert.deepEqual(calls, [[0, 0], [15, 90]]);
  panel.destroy();
  next.click();
  assert.deepEqual(calls, [[0, 0], [15, 90]]);
});

test('invalid locations stay readable and inert while zero and inclusive boundaries remain clickable', t => {
  const { panel, content, calls, render } = mount(t);
  const invalid = [[undefined, 0], [1, undefined], [null, 0], [1, ''], ['0', 1], [NaN, 0], [0, Infinity],
    [-90.01, 0], [90.01, 0], [0, -180.01], [0, 180.01]];
  const valid = [[-90, 180], [90, -180], [0, 12], [20, 0]];
  const countries = [...invalid, ...valid].map(([lat, lon], i) =>
    ({ ...origin, name: 'Country ' + i, lat, lon } as CountryDisplacement));
  panel.setData({ ...summary, countries });
  render();
  const rows = [...content.querySelectorAll<HTMLElement>('.disp-row')];
  assert.equal(rows.length, countries.length);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.querySelector('.disp-name')?.textContent, countries[i]!.name);
    assert.equal(!!row.querySelector('button'), i >= invalid.length);
    row.click();
  }
  assert.deepEqual(calls, valid);
});

test('tab activation restores focus at the delayed flush unless the user moved away', t => {
  const { panel, render, tab } = mount(t);
  panel.setData(summary);
  render();
  tab('hosts').focus();
  tab('hosts').click();
  render();
  assert.ok(document.activeElement === tab('hosts'));
  tab('origins').focus();
  tab('origins').click();
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  render();
  assert.equal(tab('origins').getAttribute('aria-pressed'), 'true');
  assert.ok(document.activeElement === outside);
});

test('displacement badges keep count thresholds and an empty tab remains available', t => {
  const { panel, content, render, tab } = mount(t);
  const countries = [1_000_000, 500_000, 100_000, 99_999].map(totalDisplaced => ({
    ...origin, totalDisplaced, refugees: totalDisplaced, asylumSeekers: 0,
  }));
  panel.setData({ ...summary, countries });
  render();
  assert.deepEqual([...content.querySelectorAll('.disp-status')].map(cell =>
    cell.querySelector('.disp-badge')?.className), [
    'disp-badge disp-crisis', 'disp-badge disp-high', 'disp-badge disp-elevated', undefined,
  ]);
  tab('hosts').click();
  render();
  assert.ok(content.querySelector('.panel-empty'));
  assert.ok(!content.querySelector('.disp-row'));
  tab('origins').click();
  render();
  assert.equal(content.querySelectorAll('.disp-row').length, 4);
});

test('delegation rejects unknown tabs and corrupted row coordinates', t => {
  const { panel, content, render, tab, calls } = mount(t);
  panel.setData(summary);
  render();
  const invalid = tab('hosts');
  invalid.dataset.tab = 'unknown';
  invalid.click();
  render();
  assert.equal(tab('origins').getAttribute('aria-pressed'), 'true');
  const row = content.querySelector<HTMLElement>('.disp-row')!;
  for (const [lat, lon] of [['', '0'], ['1', '  '], ['Infinity', '0'], ['1', 'NaN'], ['91', '0'], ['0', '-181']] as const) {
    row.dataset.lat = lat;
    row.dataset.lon = lon;
    row.click();
  }
  assert.deepEqual(calls, []);
});

test('country focus follows the same map action across ranking changes unless focus left before the flush', t => {
  const { panel, content, calls, render } = mount(t);
  const rival = { ...origin, code: 'CCC', name: 'Rival', refugees: 100_000, lat: 12, lon: -20 };
  const buttons = () => content.querySelectorAll<HTMLButtonElement>('.disp-name > button');
  panel.setData({ ...summary, countries: [origin, rival] });
  render();
  buttons()[0]!.focus();
  panel.setData({ ...summary, countries: [origin, { ...rival, refugees: 500_000 }] });
  render();
  const retained = buttons()[1]!;
  assert.equal(retained.textContent, origin.name);
  assert.ok(document.activeElement === retained);
  retained.click();
  assert.deepEqual(calls, [[0, 0]]);

  retained.focus();
  panel.setData(summary);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  render();
  assert.equal(buttons().length, 1);
  assert.ok(document.activeElement === outside);
});

test('changed, missing or ambiguous country actions return focus to the pressed tab', t => {
  const { panel, content, calls, render, tab } = mount(t);
  panel.setData(summary);
  render();
  tab('hosts').click();
  render();
  const checkFallback = (before: CountryDisplacement[], after: CountryDisplacement[], reason: string) => {
    panel.setData({ ...summary, countries: before });
    render();
    const button = content.querySelector<HTMLButtonElement>('.disp-name > button')!;
    button.focus();
    assert.ok(document.activeElement === button);
    panel.setData({ ...summary, countries: after });
    render();
    assert.equal(tab('hosts').getAttribute('aria-pressed'), 'true');
    assert.ok(document.activeElement === tab('hosts'), reason);
  };
  checkFallback([host], [{ ...host, code: 'CCC' }], 'code changed');
  checkFallback([host], [{ ...host, name: 'Renamed' }], 'name changed');
  checkFallback([host], [{ ...host, lat: 8 }], 'latitude changed');
  checkFallback([host], [{ ...host, lon: 0 }], 'longitude changed');
  checkFallback([host], [{ ...host, lat: NaN }], 'location unavailable');
  checkFallback([host], [], 'country removed');
  checkFallback([host], [host, { ...host }], 'new list ambiguous');
  checkFallback([host, { ...host }], [host], 'old list ambiguous');
  assert.deepEqual(calls, []);
});
