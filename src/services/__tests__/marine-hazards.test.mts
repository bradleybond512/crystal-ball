import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fetchMarineHazards } from '../marine-hazards.ts';

test('NWS alerts use the first range and its maximum, while offshore forecasts use the second endpoint', async t => {
  const cases = [
    ['High Surf Warning', '10 to 20 feet at 05 TO 008 MPH'],
    ['High Surf Advisory', '25to10FT 20.5mph'],
    ['Dense Fog Advisory', '1 ft then 88 ft and 4 mph then 34 MPH'],
    ['Gale Warning', 'wind 2 to 15 to 40mph 3to5to10feet'],
    ['Storm Warning', '99 kts 9 m'],
    ['Hurricane Force Wind Warning', '0002 FT 0mph'],
    ['Rip Current Statement', 'x21feetx 400mphx'],
    ['High Surf Warning', '8\u00a0TO\n12 FEET, 20\tMPH'],
    ['Gale Warning', 'expired'],
  ];
  const features = cases.map(([event, description], id) => ({
    id: String(id),
    properties: { event, description, expires: new Date(Date.now() + (description === 'expired' ? -1 : 1) * 3600000).toISOString() },
  }));
  const product = 'https://example.test/hsf';
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (String(url).includes('/alerts/')) return Response.json({ features });
    if (String(url).includes('/products?')) return Response.json({ '@graph': [{ '@id': product }] });
    return url === product ? Response.json({ productText: '20 ft, 25 to 10 FEET' }) : new Response(null, { status: 404 });
  });
  const items = await fetchMarineHazards();
  assert.deepEqual(items.map(a => [a.id, a.waveHeight, a.windSpeed, a.severity]), [
    ['marine-1', '25 to 10 ft', '5 mph', 'critical'],
    ['marine-6', '21 ft', '400 mph', 'critical'],
    ['marine-3', '5 to 10 ft', '15 to 40 mph', 'high'],
    ['marine-4', null, null, 'high'],
    ['marine-5', '0002 ft', '0 mph', 'high'],
    ['marine-0', '10 to 20 ft', '05 to 008 mph', 'medium'],
    ['marine-7', '8 to 12 ft', '20 mph', 'medium'],
    ['marine-2', '1 ft', '4 mph', 'low'],
  ]);
  assert.equal(await fetchMarineHazards(), items);
  assert.equal(requests.mock.callCount(), 3);
  assert.equal(requests.mock.calls[2]?.arguments[0], product);
});

for (const field of ['wave', 'wind', 'forecast']) {
  test(`NWS ${field} scan bounds invalid runs and preserves adjacent offshore matches`, () => {
    const service = new URL('../marine-hazards.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchMarineHazards } from ${JSON.stringify(service.href)};
      const field = ${JSON.stringify(field)};
      const invalid = '9'.repeat(200_000) + 'x 9' + ' '.repeat(200_000) + 'x ';
      const description = field === 'wave' ? '14mph ' + invalid + '5ft' : '5ft ' + (field === 'wind' ? invalid : '') + '14mph';
      const productText = (field === 'forecast' ? invalid : '') + '5ft21ft';
      const expires = new Date(Date.now() + 3600000).toISOString();
      const features = ['Gale Warning', 'Storm Warning', 'Hurricane Force Wind Warning', 'High Surf Warning']
        .map((event, id) => ({ id: String(id), properties: { event, description: id ? '5ft' : description, expires } }));
      const product = 'https://example.test/hsf';
      globalThis.fetch = async url => {
        if (url.includes('/alerts/')) return Response.json({ features });
        if (url.includes('/products?')) return Response.json({ '@graph': [{ '@id': product }] });
        assert.equal(url, product);
        return Response.json({ productText });
      };
      const start = performance.now();
      const items = await fetchMarineHazards();
      assert.ok(performance.now() - start < 2000, 'NWS ${field} processing exceeded 2s');
      assert.deepEqual(items.map(a => a.severity), ['critical', 'critical', 'critical', 'medium']);
      assert.equal(items[0].waveHeight, '5 ft');
      assert.equal(items[0].windSpeed, '14 mph');`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
