import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchNtsbInvestigations } from '../ntsb-investigations.ts';

test('NTSB RSS and Atom severity uses the first matching count for each outcome', async (t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const press = `<rss><channel>
    <item><title>Plane x12dead</title><description>14 Injuries</description></item>
    <item><title>Train</title><description>0 fatalities, 4 killed, 0 injured, 2 injuries</description></item>
  </channel></rss>`;
  const news = '<feed><entry><title>Bus</title><summary>x03INJURED</summary></entry></feed>';
  const investigations = '<rss><channel><item><title>Ferry 21</title><description>KiLlEd</description></item></channel></rss>';
  const updates = `<feed>
    <entry><title>Pipeline</title><summary>${'9'.repeat(4096)} suspects</summary></entry>
    <entry><title>2 Fatalities</title><summary>1 injured</summary></entry>
  </feed>`;
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('/press-releases/')) return new Response(press);
    if (url.includes('/news/rss.xml')) return new Response(news);
    if (url.includes('/investigations/')) return new Response(investigations);
    if (url.includes('go.ntsb.gov/rss/')) return new Response(updates);
    return new Response(null, { status: 404 });
  });

  const items = await fetchNtsbInvestigations();
  assert.equal(items.length, 6);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.title, [i.fatalities, i.injuries, i.severity]])), {
    'Plane x12dead': [12, 14, 'critical'],
    Train: [0, 0, 'low'],
    Bus: [0, 3, 'high'],
    'Ferry 21': [21, 0, 'critical'],
    Pipeline: [0, 0, 'low'],
    '2 Fatalities': [2, 1, 'critical'],
  });
  assert.equal(await fetchNtsbInvestigations(), items);
  assert.equal(requests.mock.callCount(), 4);
});
