import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { NationalDebtPanel } = await import('../NationalDebtPanel.ts');

async function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let batch = 'Initial';
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({
    updatedAt: 1,
    countries: Array.from({ length: 21 }, (_, index) => {
      const pct = 90 + (index * 5) % 21;
      return { code: String(index), name: `${batch} <b>${pct}</b>`, debtPctGdp: pct, year: '2025' };
    }),
  }));
  const panel = new NationalDebtPanel();
  const fresh = t.mock.method(panel, 'markFresh');
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const render = () => t.mock.timers.tick(200);
  await setImmediate();
  render();

  function button() {
    const control = root.querySelector<HTMLButtonElement>('[data-sort-debt]');
    assert.ok(control);
    return control;
  }

  function check(direction: '↑' | '↓', fetchCount: number) {
    assert.equal(requests.mock.callCount(), fetchCount);
    assert.equal(button().textContent, direction);
    const names = Array.from(root.querySelectorAll('.debt-table tbody td:first-child'), cell => cell.textContent);
    const expected = Array.from({ length: 20 }, (_, i) => `${batch} <b>${direction === '↑' ? 90 + i : 110 - i}</b>`);
    assert.deepEqual(names, expected);
    assert.equal(fresh.mock.callCount(), fetchCount);
  }

  async function refresh() {
    batch = 'Updated';
    await panel.fetchData();
    render();
  }

  function toggle() {
    button().click();
    render();
  }

  check('↓', 1);
  return { panel, check, refresh, toggle, button, render };
}

test('debt sort switches between the lowest and highest 20 countries without fetching again', async t => {
  const { check, toggle } = await mount(t);
  toggle();
  check('↑', 1);
  toggle();
  check('↓', 1);
});

test('debt sort remains interactive after refreshed country rows replace the table', async t => {
  const { check, refresh, toggle } = await mount(t);
  await refresh();
  check('↓', 2);
  toggle();
  check('↑', 2);
  await refresh();
  check('↑', 3);
  toggle();
  check('↓', 3);
});

test('debt sort announces its current order and retains keyboard focus through a redraw', async t => {
  const { button, toggle, check } = await mount(t);
  const header = () => button().closest('th')?.getAttribute('aria-sort');
  assert.equal(button().getAttribute('aria-label'), 'Sort by debt to GDP ratio');
  assert.equal(header(), 'descending');
  button().focus();
  toggle();
  check('↑', 1);
  assert.equal(header(), 'ascending');
  assert.equal(document.activeElement === button(), true);
  toggle();
  check('↓', 1);
  assert.equal(header(), 'descending');
  assert.equal(document.activeElement === button(), true);
});

test('debt redraw does not reclaim focus after the user leaves the sort button', async t => {
  const { button, render, check } = await mount(t);
  const elsewhere = document.createElement('button');
  document.body.append(elsewhere);
  t.after(() => elsewhere.remove());
  button().focus();
  button().click();
  elsewhere.focus();
  render();
  check('↑', 1);
  assert.equal(document.activeElement === elsewhere, true);
});

test('a retained debt button cannot request a redraw after panel teardown', async t => {
  const { panel, button } = await mount(t);
  const writes = t.mock.method(panel, 'setContent');
  const previous = button();
  panel.destroy();
  previous.click();
  assert.equal(previous.textContent, '↓');
  assert.equal(writes.mock.callCount(), 0);
});
