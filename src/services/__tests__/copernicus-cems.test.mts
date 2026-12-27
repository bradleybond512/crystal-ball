import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchCemsActivations } from '../copernicus-cems.ts';

test('CEMS prefers JSON, fills gaps from RSS and expires its cached result after 20 minutes', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const cutoff = now - 180 * 86_400_000;
  const date = (ms: number) => new Date(ms).toISOString();
  const json = {
    features: [
      { properties: { activationCode: 'EMSR1', title: 'Mapping', type: 'Earthquake', date: date(cutoff + 1),
        status: 'Still Ongoing', country: 'A', latitude: 5, longitude: 6, affectedArea: '12.5 km²',
        lastModifiedDate: date(now) }, geometry: { coordinates: [0, -7] } },
      { properties: { activationCode: 'EMSR2', status: 'Completed work', type: 'Flood', date: date(now),
        latitude: '12', longitude: 0 } },
      { properties: { date: 'bad date' } },
    ],
    activations: [
      { activationCode: 'EMSR3', latitude: '12', longitude: '-9.5', status: 'ongoing', date: date(now - 1) },
      { latitude: 0, longitude: 'unknown', date: date(now - 2) },
      { activationCode: 'EMSR4', date: date(cutoff) },
    ],
  };
  const xml = `<rss><channel>
    <item><title>EMSR1 duplicate</title></item>
    <item><title>EMSR5 quake</title><description>earthquake fl&lt;b&gt;ood</description></item>
    <item><title>EMSR6</title><description>fl&lt;&gt;ood fire earthquake</description></item>
    <item><title>Storm fire</title><link>https://example.invalid/EMSR7</link></item>
    <item><title>volcano storm</title></item>
    <item><title>volcano</title></item>
    <item><title>Unknown</title><pubDate>invalid</pubDate></item>
    <item/>
  </channel></rss>`;
  let malformed = false;
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/activations-rapid/json')) return Response.json(malformed ? { features: [{ properties: { status: 5 } }] } : json);
    return new Response(xml);
  });
  const items = await fetchCemsActivations();
  const byId = (id: string) => {
    const item = items.find(entry => entry.id === id);
    assert.ok(item, id);
    return item;
  };
  assert.equal(items.length, 10);
  assert.deepEqual(items.slice(-3).map(i => [i.id, i.title, i.status, i.severity, i.lat, i.lon]), [
    ['cems-EMSR1', 'Mapping', 'Ongoing', 'critical', -7, 0],
    ['cems-EMSR2', 'EMSR2', 'Completed', 'medium', null, 0],
    ['cems-EMSR3', 'EMSR3', 'Delineation', 'low', 12, -9.5],
  ]);
  const first = byId('cems-EMSR1');
  assert.equal(first.requestingCountry, 'A');
  assert.equal(first.affectedAreaKm2, 12.5);
  assert.equal(first.lastUpdateDate.getTime(), now);
  const missing = byId('cems-4');
  assert.deepEqual([missing.title, missing.hazard, missing.status, missing.lat, missing.lon],
    ['CEMS Activation', 'Other', 'Ongoing', 0, null]);
  assert.equal(missing.lastUpdateDate.getTime(), missing.activationDate.getTime());
  assert.equal(byId('cems-EMSR5').hazard, 'Flood');
  assert.equal(byId('cems-EMSR6').hazard, 'Earthquake');
  assert.equal(byId('cems-EMSR7').hazard, 'Wildfire');
  assert.equal(byId('cems-cems-rss-4').hazard, 'Storm');
  assert.equal(byId('cems-cems-rss-5').hazard, 'Volcanic Eruption');
  assert.equal(byId('cems-cems-rss-7').hazard, 'Other');
  malformed = true;
  now += 20 * 60_000 - 1;
  assert.equal(await fetchCemsActivations(), items);
  assert.equal(requests.mock.callCount(), 2);
  now++;
  const fallback = await fetchCemsActivations();
  assert.equal(requests.mock.callCount(), 4);
  assert.equal(fallback.length, 7);
  assert.equal(fallback.find(i => i.id === 'cems-EMSR1')?.title, 'EMSR1 duplicate');
});

test('CEMS bounds unmatched RSS markup and preserves the following hazard', () => {
  const service = new URL('../copernicus-cems.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchCemsActivations } from ${JSON.stringify(service.href)};
    const description = '<'.repeat(200_000) + ' earthquake';
    const item = { querySelector: key => key === 'description' ? { textContent: description } : null };
    globalThis.DOMParser = class {
      parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
    };
    globalThis.fetch = async url => ({ ok: url.startsWith('/api/'), text: async () => '' });
    const start = performance.now();
    const items = await fetchCemsActivations();
    assert.ok(performance.now() - start < 2000, 'CEMS processing exceeded 2s');
    assert.deepEqual(items.map(i => i.hazard), ['Earthquake']);`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
