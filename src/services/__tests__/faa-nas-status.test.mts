import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchNasStatus } from '../faa-nas-status.ts';

test('NAS delays use the first full digit run per recognized unit and retain severity thresholds', async (t) => {
  const cases = new Map<string, [string, number | null, string]>([
    ['ATL', ['x12hrs15mins', 735, 'critical']],
    ['LAX', ['0 mins', 0, 'low']],
    ['ORD', ['1 hr 1 min 2 hrs 45 mins', 61, 'high']],
    ['DFW', ['gate42:30 MINUTES', 30, 'medium']],
    ['JFK', ['2 hours', null, 'low']],
    ['SFO', ['1 HR', 60, 'medium']],
    ['SEA', ['180 mins', 180, 'high']],
    ['DEN', ['9'.repeat(4096) + ' ms', null, 'low']],
    ['LAS', ['9'.repeat(4096) + 'x07mins', 7, 'low']],
  ]);
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const airport = new URL(String(url)).pathname.split('/').pop() ?? '';
    const entry = cases.get(airport);
    return Response.json(entry ? { delay: true, status: [{ avgDelay: entry[0] }] } : { delay: false });
  });

  const status = await fetchNasStatus();
  const byAirport = new Map(status.delays.map(delay => [delay.airport, delay]));
  assert.equal(status.totalDelayed, cases.size);
  for (const [airport, [, minutes, severity]] of cases) {
    const delay = byAirport.get(airport);
    assert.equal(delay?.avgDelayMinutes, minutes, airport);
    assert.equal(delay?.severity, severity, airport);
  }

  const count = requests.mock.callCount();
  assert.equal(await fetchNasStatus(), status);
  assert.equal(requests.mock.callCount(), count);
});
