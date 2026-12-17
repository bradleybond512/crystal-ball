import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchSanctions } from '../ofac-sanctions.ts';

test('OFAC filters and classifies full RSS and Atom text before truncating descriptions', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const padding = 'x'.repeat(400);
  const proxy = (url: string) => `/api/rss-proxy?url=${encodeURIComponent(url)}`;
  const feeds = new Map([
    [proxy('https://home.treasury.gov/news/press-releases.xml'), `<rss><channel>
      <item><title>Release</title><description>Treasury&lt;b&gt;action on North&lt;i&gt;Korea &lt;&gt; A&lt;&lt;b&gt;B &lt;&lt;tail</description></item>
      <item><title>Unrelated</title><description>Treasury&lt;&gt;action</description></item>
    </channel></rss>`],
    [proxy('https://home.treasury.gov/policy-issues/financial-sanctions/recent-actions/rss'), `<feed><entry>
      <title>Notice</title><summary>OFAC Iran</summary>
      <content> OFAC&lt;b&gt; &amp;amp;lt;alias&amp;amp;gt; &amp;amp; &amp;quot;Example&amp;quot; </content>
    </entry></feed>`],
    [proxy('https://home.treasury.gov/system/files/126/ofac.xml'), `<feed><entry>
      <title>Bulletin</title><summary>${padding} OFAC cyber</summary>
    </entry></feed>`],
  ]);
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const xml = feeds.get(String(input));
    return xml ? new Response(xml) : new Response(null, { status: 404 });
  });

  const items = await fetchSanctions();
  assert.deepEqual(items.map(({ title, description, program, severity }) => [title, description, program, severity]), [
    ['Release', 'Treasury action on North Korea <> A B <<tail', 'North Korea', 'critical'],
    ['Bulletin', padding, 'Cyber', 'high'],
    ['Notice', 'OFAC <alias> & "Example"', 'Other', 'low'],
  ]);
  assert.equal(await fetchSanctions(), items);
  assert.equal(requests.mock.callCount(), 3);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]).sort(), [...feeds.keys()].sort());
});
