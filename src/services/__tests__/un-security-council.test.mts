import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchUnSecurityCouncil } from '../un-security-council.ts';

test('UN feeds normalize markup before relevance and classify before shortening descriptions', async (t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const padding = 'x'.repeat(400);
  const news = `<rss><channel>
    <item><title>Update</title><description>Security&lt;b&gt;Council&lt;/b&gt; &lt;&gt; A&lt;x&lt;y&gt;B &lt;&lt;tail</description></item>
    <item><title>Unrelated</title><description>Security&lt;&gt;Council</description></item>
  </channel></rss>`;
  const press = `<feed>
    <entry><title>Decision</title><summary>Emergency session</summary>
      <content>${padding}&lt;br&gt;Sanctions on Haiti</content></entry>
    <entry><title>Report</title><summary>Security Council briefing</summary></entry>
  </feed>`;
  const council = `<feed><entry><title>Notice</title>
    <content> A&amp;nbsp; &amp;amp;lt;b&amp;amp;gt; &amp;quot;B&amp;quot; </content>
  </entry></feed>`;
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const feed = decodeURIComponent(String(url));
    if (feed.includes('news.un.org/')) return new Response(news);
    if (feed.includes('/press/')) return new Response(press);
    if (feed.includes('/securitycouncil/')) return new Response(council);
    return new Response(null, { status: 404 });
  });

  const items = await fetchUnSecurityCouncil();
  assert.equal(items.length, 4);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.title, [i.description, i.itemType, i.region, i.severity]])), {
    Update: ['Security Council <> A B <<tail', 'general', 'Global', 'low'],
    Decision: [padding, 'sanctions', 'Haiti', 'high'],
    Report: ['Security Council briefing', 'briefing', 'Global', 'medium'],
    Notice: ['A <b> "B"', 'general', 'Global', 'low'],
  });
  assert.equal(await fetchUnSecurityCouncil(), items);
  assert.equal(requests.mock.callCount(), 3);
});
