import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchDamSafetyAlerts } from '../dam-safety.ts';

test('FERC filters and classifies full cleaned descriptions before clipping and merging with NWS', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const padding = 'x'.repeat(400);
  const proxy = `/api/rss-proxy?url=${encodeURIComponent('https://www.ferc.gov/rss/news-releases.xml')}`;
  const rss = `<rss><channel>
    <item><title>Report:</title><pubDate>2026-01-03T00:00:00Z</pubDate>
      <description>  &lt;b&gt;${padding}&lt;/b&gt; Eagle D&lt;&gt;am fa&lt;i&gt;ilure CA 90210  </description></item>
    <item><title>Inspection:</title><pubDate>2026-01-01T00:00:00Z</pubDate>
      <description>  Pine D&lt;&lt;b&gt;am  &lt;failure&gt;  TX 75001 &amp;lt;text&amp;gt; &lt;&lt;tail  </description></item>
    <item><title>Unrelated</title><description>&lt;dam failure&gt; nothing else</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    if (input === proxy) return new Response(rss);
    if (input === '/api/nws-alerts') return Response.json([{
      id: '1', event: 'Dam Break', headline: 'Eagle Dam', description: '',
      severity: 'Severe', areaDesc: 'CA 90210', onset: '2026-01-02T00:00:00Z',
    }]);
    return new Response(null, { status: 404 });
  });

  const items = await fetchDamSafetyAlerts();
  assert.deepEqual(items.map(({ source, title, description, damName, state, alertType, severity }) =>
    [source, title, description, damName, state, alertType, severity]), [
    ['FERC', 'Report:', padding, 'Eagle Dam', 'CA', 'dam_break', 'high'],
    ['NWS', 'Dam Break', 'Eagle Dam', 'Eagle Dam', 'CA', 'dam_break', 'critical'],
    ['FERC', 'Inspection:', 'Pine Dam    TX 75001 &lt;text&gt; <<tail', 'Pine Dam', 'TX', 'inspection', 'medium'],
  ]);
  assert.equal(await fetchDamSafetyAlerts(), items);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]).sort(), ['/api/nws-alerts', proxy]);
});
