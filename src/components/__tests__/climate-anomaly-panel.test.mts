import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';
import type { ClimateAnomaly } from '../../services/climate/index.ts';

const { ClimateAnomalyPanel } = await import('../ClimateAnomalyPanel.ts');
after(() => happyWindow.close());

function anomaly(zone: string, severity: ClimateAnomaly['severity']): ClimateAnomaly {
  return { zone, severity, lat: 0, lon: 0, tempDelta: 2.5, precipDelta: -5, type: 'mixed', period: '2025-12' };
}

test('Climate ranks extreme zones first and keeps incoming order within each severity', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = new ClimateAnomalyPanel();
  document.body.append(panel.getElement());
  t.after(() => { panel.destroy(); panel.getElement().remove(); });
  const content = panel.getContentElement();
  const observations = [
    anomaly('West', 'moderate'), anomaly('South', 'extreme'),
    anomaly('East', 'moderate'), anomaly('North', 'extreme'),
  ];
  const original = structuredClone(observations);
  panel.setAnomalies(observations);
  assert.equal(content.querySelectorAll('.climate-row').length, 0);
  t.mock.timers.tick(200);
  const zones = () => [...content.querySelectorAll('.climate-zone')].map(cell => cell.lastChild?.textContent);
  assert.deepEqual(zones(), ['South', 'North', 'West', 'East']);
  assert.deepEqual(observations, original);
  assert.equal(content.querySelectorAll('.climate-extreme-row .severity-extreme').length, 2);
  assert.equal(content.querySelectorAll('.severity-moderate').length, 2);

  const unknown = anomaly('Unknown', 'unrecognized' as ClimateAnomaly['severity']);
  panel.setAnomalies([unknown, anomaly('Plain', 'normal'), ...observations.slice().reverse()]);
  t.mock.timers.tick(200);
  assert.deepEqual(zones(), ['North', 'South', 'East', 'West', 'Unknown', 'Plain']);
  panel.setAnomalies([]);
  t.mock.timers.tick(200);
  assert.deepEqual(zones(), []);
  assert.ok(content.querySelector('.panel-empty'));
});
