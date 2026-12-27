import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fetchOilSpills } from '../oil-spill-tracker.ts';

test('NOAA spill severity uses the first gallons match before display clipping, with a million-gallon override', async t => {
  const cases: [string | null, string, string, boolean?][] = [
    ['10,000 gallons', '', 'medium'],
    ['10,001 GALLONS', '', 'critical'],
    ['1 gall', '20,000 gallons', 'medium'],
    [',,, gall', '20,000 gallons', 'medium'],
    ['1 gal', '20,000 gallons', 'critical'],
    ['3 gall', 'million\ngallons', 'critical'],
    ['12345', 'gallons', 'critical'],
    [null, 'x12345\u00a0galley', 'critical'],
    ['1,0,,001gall', '', 'critical'],
    ['12.34567 gallons', '', 'critical'],
    ['9 999 gallons', '', 'medium'],
    ['10,001 gal', '', 'medium'],
    [null, 'x'.repeat(505) + '12000 gallons', 'critical'],
    ['2 million gallons', '', 'low', true],
  ];
  const objects = cases.map(([quantity, description, , closed], id) => ({
    id, name: 'Oil', quantity, description, close_date: closed ? new Date().toISOString() : null,
  }));
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ objects }));
  const items = await fetchOilSpills();
  assert.equal(items.length, cases.length);
  const byId = new Map(items.map(item => [item.id, item]));
  for (const [id, [quantity, description, severity]] of cases.entries()) {
    const item = byId.get('noaa-spill-' + id);
    assert.equal(item?.severity, severity, JSON.stringify({ quantity, description }));
    assert.equal(item?.description, description.slice(0, 500));
  }
  assert.equal(await fetchOilSpills(), items);
  assert.equal(requests.mock.callCount(), 1);
});

test('NOAA skips a long non-gallon number and still finds a later quantity within a bounded time', () => {
  const service = new URL('../oil-spill-tracker.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchOilSpills } from ${JSON.stringify(service.href)};
    const prefix = '9'.repeat(200_000) + 'x';
    const objects = [prefix, prefix + ' 10001 gallons'].map((description, id) => ({ id, name: 'Oil', description }));
    globalThis.fetch = async () => Response.json({ objects });
    const start = performance.now();
    const items = await fetchOilSpills();
    assert.ok(performance.now() - start < 2000, 'NOAA spill processing exceeded 2s');
    assert.deepEqual(items.map(i => [i.id, i.severity]), [['noaa-spill-1', 'critical'], ['noaa-spill-0', 'medium']]);`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
