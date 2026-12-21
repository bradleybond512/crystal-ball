import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { GlobalRhythmPanel } = await import('../GlobalRhythmPanel.ts');

const { getGlobalRhythmEngine } = await import('../../services/intelligence/global-rhythm.ts');

function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(window, 'setInterval', globalThis.setInterval);
  const panel = new GlobalRhythmPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const content = panel.getContentElement();
  const render = () => t.mock.timers.tick(200);

  function selector() {
    const select = content.querySelector<HTMLSelectElement>('#globalRhythmDomain');
    assert.ok(select);
    return select;
  }

  function choose(domain: string) {
    const select = selector();
    select.value = domain;
    assert.equal(select.value, domain);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function check(domain: string) {
    const hours = getGlobalRhythmEngine().getPattern(domain)?.expectedSeverityByHour;
    assert.ok(hours);
    assert.equal(hours.length, 24);
    const cells = Array.from(content.querySelectorAll<HTMLElement>('[title*=" UTC · expected "]'));
    assert.equal(cells.length, 24);
    hours.forEach((value, hour) => {
      const label = String(hour).padStart(2, '0');
      assert.equal(cells[hour]?.title, `${label}:00 UTC · expected ${value.toFixed(2)}`, `${domain} at ${label}:00`);
      assert.equal(cells[hour]?.textContent.trim(), (value * 100).toFixed(0));
    });
    assert.equal(selector().querySelector('option[selected]')?.getAttribute('value'), domain);
  }

  render();
  check('earthquake');
  return { panel, render, selector, choose, check };
}

test('domain changes replace all 24 hourly severity values on successive renders', t => {
  const { choose, render, check } = mount(t);
  for (const domain of ['aviation', 'wildfire', 'earthquake']) {
    choose(domain);
    render();
    check(domain);
  }
});

test('the latest domain wins rapid changes and keeps focus on the selector', t => {
  const { selector, choose, render, check } = mount(t);
  selector().focus();
  choose('wildfire');
  choose('aviation');
  render();
  check('aviation');
  assert.equal(document.activeElement === selector(), true);
});

test('a domain redraw does not steal focus from another control', t => {
  const { selector, choose, render, check } = mount(t);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  selector().focus();
  choose('aviation');
  outside.focus();
  render();
  check('aviation');
  assert.equal(document.activeElement === outside, true);
});

test('periodic refreshes leave one domain action and teardown leaves none', t => {
  const { panel, choose, render, check, selector } = mount(t);
  t.mock.timers.tick(30_000);
  render();
  t.mock.timers.tick(30_000);
  render();
  const writes = t.mock.method(panel, 'setContent');
  choose('aviation');
  render();
  assert.equal(writes.mock.callCount(), 1);
  check('aviation');
  const retained = selector();
  panel.destroy();
  retained.value = 'wildfire';
  retained.dispatchEvent(new Event('change', { bubbles: true }));
  t.mock.timers.tick(30_000);
  assert.equal(writes.mock.callCount(), 1);
});

test('clearing the selection keeps the last domain and its hourly pattern', t => {
  const { panel, choose, render, selector, check } = mount(t);
  choose('wildfire');
  render();
  const writes = t.mock.method(panel, 'setContent');
  const select = selector();
  select.selectedIndex = -1;
  assert.equal(select.selectedIndex, -1);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  assert.equal(select.value, 'wildfire');
  check('wildfire');
  assert.equal(writes.mock.callCount(), 0);
});
