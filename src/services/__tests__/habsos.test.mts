import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchHabObservations } from '../habsos.ts';

test('HABSOS falls back to RSS, normalizes plain text and preserves CDATA', async (t) => {
  const rss = `<rss><channel>
    <item><title> FL red<b>tide </title><description>beach<<b>closure</description></item>
    <item><description> WA <> &amp;lt;x&amp;gt; <unfinished </description></item>
    <item><title><![CDATA[ CA <i>Alexandrium</i> &amp; beach<b>closure ]]></title></item>
  </channel></rss>`;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = new URL(String(input), 'https://example.org');
    requests.push(url.searchParams.get('url') ?? url.hostname);
    if (url.hostname === 'habsos.noaa.gov') return Response.json({ features: [] });
    if (url.pathname === '/api/rss-proxy') return new Response(rss);
    return new Response(null, { status: 404 });
  });

  const observations = await fetchHabObservations();
  assert.deepEqual(observations.map(({ description, state, region, species, impacts, severity }) =>
    [description, state, region, species, impacts, severity]), [
    ['FL red tide', 'FL', 'Gulf of Mexico', 'Karenia', ['Beach closure'], 'high'],
    ['CA <i>Alexandrium</i> &amp; beach<b>closure', 'CA', 'Pacific Coast', 'Alexandrium', [], 'medium'],
    ['WA <> <x> <unfinished', 'WA', 'Pacific Coast', 'Unknown', [], 'low'],
  ]);
  assert.equal(await fetchHabObservations(), observations);
  assert.deepEqual(requests, [
    'habsos.noaa.gov',
    'https://coastalscience.noaa.gov/research/coastal-ecology/habs/rss/',
  ]);
});
