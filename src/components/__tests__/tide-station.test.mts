import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { TideData } from '../../services/tide-predictions';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';

const { TidePredictionsPanel } = await import('../TidePredictionsPanel.ts');
const time = new Date('2026-01-03T12:00:00Z');
const first: TideData = {
  station: { id: '8518750', name: 'The Battery, NY', lat: 40.7, lon: -74.01, state: 'NY' },
  predictions: [{ time, height: 1.2, type: 'H' }],
  fetchedAt: time,
};

function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = new TidePredictionsPanel();
  const root = panel.getElement();
  document.body.append(root);
  t.after(() => { panel.destroy(); root.remove(); });
  const content = panel.getContentElement();
  const count = () => root.querySelector('.panel-count')?.textContent;
  function update(data: TideData | null) {
    panel.update(data);
    t.mock.timers.tick(200);
  }
  return { content, count, update };
}

test('tide readings identify the returned station as literal text above the table', t => {
  const { content, update } = mount(t);
  const name = 'Harbor <b>West</b> & East';
  update({ ...first, station: { ...first.station, name } });
  assert.equal(content.querySelectorAll('b').length, 0);
  const text = content.textContent ?? '';
  assert.ok(text.includes(name));
  assert.match(text, /NOAA CO-OPS/);
  assert.match(text, /1\.2 ft/);
  assert.ok(text.indexOf(name) < text.indexOf('Type'));
});

test('neither the populated nor the empty state offers a station picker', t => {
  const { content, update } = mount(t);
  for (const data of [first, null]) {
    update(data);
    assert.equal(content.querySelectorAll('select, [role="combobox"]').length, 0);
  }
});

test('missing tide data clears the count, readings and station attribution', t => {
  const { content, count, update } = mount(t);
  update(first);
  assert.equal(count(), '1');
  update(null);
  assert.equal(count(), '0');
  assert.equal(content.querySelectorAll('table').length, 0);
  assert.match(content.textContent, /No tide data available/);
  assert.doesNotMatch(content.textContent, /The Battery|1\.2 ft/);
});

test('recovery shows only the new station and its own predictions', t => {
  const { content, count, update } = mount(t);
  update(first);
  update(null);
  update({
    station: { id: '9414290', name: 'San Francisco, CA', lat: 37.81, lon: -122.47, state: 'CA' },
    predictions: [{ time, height: 5.4, type: 'H' }, { time, height: -0.1, type: 'L' }],
    fetchedAt: time,
  });
  assert.equal(count(), '2');
  assert.equal(content.querySelectorAll('tbody tr').length, 2);
  assert.match(content.textContent, /San Francisco, CA[\s\S]*HIGH[\s\S]*5\.4 ft[\s\S]*LOW[\s\S]*-0\.1 ft/);
  assert.doesNotMatch(content.textContent, /The Battery|1\.2 ft|No tide data/);
});
