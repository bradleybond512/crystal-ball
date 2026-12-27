import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchHurricaneRecon } from '../noaa-buoys.ts';

test('NHC recon preserves raw latitude IDs, markup boundaries and the first complete decimal coordinates', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  const date = '2026-12-25T12:00:00Z';
  const xml = `<rss><channel>
    <item><title>HURRICANE ALPHA NOAA43</title><pubDate>${date}</pubDate>
      <description>8&lt;b&gt;01.20n 0.00 w 9.1N 77.7W 1000FT MSLP: 972 MB SFC WND: 60 KT FLVL WND: 85 KT</description></item>
    <item><guid>nested</guid><title>1.2.3N</title><description>4.5.6W</description></item>
    <item><guid>literal</guid><description>7.8&lt;&gt;N 0.0 N 1.2&lt;&gt;W 70.5 W</description></item>
    <item><description>23N 65.5W</description></item>
    <item><description>23.0N 65W</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(xml));
  const fixes = await fetchHurricaneRecon();
  assert.deepEqual(fixes.map(f => [f.id, f.lat, f.lon]), [
    [`recon-${date}-01.20`, 1.2, -0],
    ['recon-nested', 2.3, -5.6],
    ['recon-literal', 0, -70.5],
  ]);
  const first = fixes[0]!;
  assert.equal(first.stormName, 'ALPHA');
  assert.equal(first.aircraft, 'NOAA43');
  assert.equal(first.altitudeFt, 1000);
  assert.equal(first.minPressureMb, 972);
  assert.equal(first.surfaceWindKts, 60);
  assert.equal(first.flightLevelWindKts, 85);
  assert.equal(first.observedAt.toISOString(), '2026-12-25T12:00:00.000Z');
  assert.equal(await fetchHurricaneRecon(), fixes);
  assert.equal(requests.mock.callCount(), 1);
});

for (const [field, before, after] of [
  ['markup', '', '1.2N 3.4W'],
  ['latitude', '3.4W', '1.2N'],
  ['longitude', '1.2N', '3.4W'],
] as const) {
  test(`NHC recon recovers after a long malformed ${field} run within a bounded time`, () => {
    const service = new URL('../noaa-buoys.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchHurricaneRecon } from ${JSON.stringify(service.href)};
      const description = '${before} ' + '${field === 'markup' ? '<' : '9'}'.repeat(200_000) + 'x ${after}';
      const item = { querySelector: key => key === 'description' ? { textContent: description } : null };
      globalThis.DOMParser = class {
        parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
      };
      globalThis.fetch = async () => new Response('');
      const start = performance.now();
      const fixes = await fetchHurricaneRecon();
      assert.ok(performance.now() - start < 2000, 'NHC recon ${field} processing exceeded 2s');
      assert.deepEqual(fixes.map(f => [f.lat, f.lon]), [[1.2, -3.4]]);`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
