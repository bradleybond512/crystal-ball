import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWinterWeatherOutlooks, parseWpcWinterWeatherKml } from '../wpc-winter-weather.ts';

const product = { hazardType: 'snow', threshold: '8in', sourceUrl: 'https://example.org/snow.kml' } as const;
const issued = '<![CDATA[<b>Issued: 0913Z</b><i>TUE<<br>JAN 30, 2024</i>]]>';
const expected = '2024-01-30T09:13:00.000Z';

function kml(...descriptions: string[]) {
  const fields = descriptions.map(value => `<description>${value}</description>`).join('');
  return `<kml><Document>${fields}<Folder><Folder><name>Day 1</name>
    <Placemark><name>High</name><MultiGeometry><Polygon><outerBoundaryIs><LinearRing>
      <coordinates>-97,34 -96,34 -97,35 -97,34</coordinates>
    </LinearRing></outerBoundaryIs></Polygon></MultiGeometry></Placemark>
  </Folder></Folder></Document></kml>`;
}

test('winter issuance separates words across markup but keeps empty angle pairs literal', (t) => {
  const now = '2025-02-01T00:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const timestamp = (xml: string) => parseWpcWinterWeatherKml(xml, product)[0]?.issuedAt.toISOString();
  assert.equal(timestamp(kml(issued)), expected);
  assert.equal(timestamp(kml('Issued: 0913Z&lt;br&gt;TUE JAN 30, 2024')), expected);
  assert.equal(timestamp(kml('<![CDATA[Issued: 0913Z<>TUE JAN 30, 2024]]>')), now);
  assert.equal(timestamp(kml()), now);
});

test('winter issuance rejects duplicate and non-text descriptions', () => {
  for (const xml of [kml(issued, issued), kml('0'), kml('false'), kml('<b>Issued</b>')]) {
    assert.throws(() => parseWpcWinterWeatherKml(xml, product), TypeError);
  }
});

test('a malformed winter product does not discard another product’s issuance', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    new Response(String(url).endsWith('psnow_gt_08_latest.kml') ? kml(issued) : kml(issued, issued)));
  const outlooks = await fetchWinterWeatherOutlooks();
  assert.deepEqual(outlooks.map(o => [o.threshold, o.issuedAt.toISOString()]), [['8in', expected]]);
  assert.equal(requests.mock.callCount(), 4);
});
