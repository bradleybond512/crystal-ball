import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { DomainDependencyPanel } = await import('../DomainDependencyPanel.ts');

function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(window, 'setInterval', globalThis.setInterval);
  const panel = new DomainDependencyPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const content = panel.getContentElement();
  const render = () => t.mock.timers.tick(200);

  function selector() {
    const select = content.querySelector<HTMLSelectElement>('#domainDependencySelect');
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
    assert.equal(selector().querySelector('option[selected]')?.getAttribute('value'), domain);
    const text = content.textContent ?? '';
    for (const heading of ['From', 'Into', 'Reachable paths from']) {
      assert.ok(text.includes(`${heading} ${domain}`), `${heading} ${domain}`);
    }
    const paths = Array.from(content.querySelectorAll('li'), row => row.textContent?.trim().replace(/\s+/g, ' ') ?? '')
      .filter(row => /^\d+ hops?\s/.test(row));
    if (domain === 'aviation') {
      assert.deepEqual(paths, []);
      assert.match(text, /No outgoing paths/);
    } else {
      assert.ok(paths.length > 0);
      for (const path of paths) assert.ok(path.replace(/^\d+ hops? /, '').startsWith(`${domain} →`), path);
    }
  }

  render();
  check('aviation');
  return { panel, render, selector, choose, check };
}

test('source changes update both edge lists and every reachable path on successive renders', t => {
  const { choose, render, check } = mount(t);
  for (const domain of ['cyber', 'earthquake', 'aviation']) {
    choose(domain);
    render();
    check(domain);
  }
});

test('the latest source wins rapid changes and keeps focus on the selector', t => {
  const { selector, choose, render, check } = mount(t);
  selector().focus();
  choose('earthquake');
  choose('cyber');
  render();
  check('cyber');
  assert.equal(document.activeElement === selector(), true);
});

test('a source redraw does not steal focus from another control', t => {
  const { selector, choose, render, check } = mount(t);
  const outside = document.createElement('button');
  document.body.append(outside);
  t.after(() => outside.remove());
  selector().focus();
  choose('cyber');
  outside.focus();
  render();
  check('cyber');
  assert.equal(document.activeElement === outside, true);
});

test('periodic refreshes leave one source action and teardown leaves none', t => {
  const { panel, choose, render, check, selector } = mount(t);
  t.mock.timers.tick(30_000);
  render();
  t.mock.timers.tick(30_000);
  render();
  const writes = t.mock.method(panel, 'setContent');
  choose('cyber');
  render();
  assert.equal(writes.mock.callCount(), 1);
  check('cyber');
  const retained = selector();
  panel.destroy();
  retained.value = 'aviation';
  retained.dispatchEvent(new Event('change', { bubbles: true }));
  t.mock.timers.tick(30_000);
  assert.equal(writes.mock.callCount(), 1);
});

test('clearing the selection restores the current source without scheduling a redraw', t => {
  const { panel, choose, render, selector } = mount(t);
  choose('cyber');
  render();
  const writes = t.mock.method(panel, 'setContent');
  const select = selector();
  select.selectedIndex = -1;
  assert.equal(select.selectedIndex, -1);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  assert.equal(select.value, 'cyber');
  assert.equal(writes.mock.callCount(), 0);
});
