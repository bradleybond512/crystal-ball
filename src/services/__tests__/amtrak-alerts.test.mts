import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchAmtrakAlerts } from '../amtrak-alerts.ts';

test('Amtrak strips markup before classifying full Atom and RSS descriptions', async (t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const padding = 'a'.repeat(500);
  const atom = `<feed>
    <entry><title>Acela delay</title><link href="https://example.org/1"/>
      <summary> &lt;b&gt;Can&lt;i&gt;cel&lt;/i&gt;led&lt;/b&gt;&lt;&gt; after 3 hours &lt;unfinished </summary></entry>
    <entry><title>Late</title><link href="https://example.org/2"/>
      <content> x1HR then &lt;b&gt;12&lt;/b&gt;hrs </content></entry>
  </feed>`;
  const rss = `<rss><channel>
    <item><title>Duplicate</title><link>https://example.org/1</link></item>
    <item><title>Delay</title><link>https://example.org/3</link>
      <description> &lt;b&gt;${padding}&lt;/b&gt;x2 Hours late </description></item>
    <item><title>Delayed</title><link>https://example.org/4</link>
      <description> &lt;x&lt;y&gt;x10hrs &lt;&lt;tail </description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    new Response(String(url).endsWith('.atom') ? atom : rss));

  const alerts = await fetchAmtrakAlerts();
  assert.equal(alerts.length, 4);
  assert.deepEqual(Object.fromEntries(alerts.map(a => [a.title, [a.description, a.alertType, a.severity]])), {
    'Acela delay': ['Cancelled after 3 hours <unfinished', 'cancellation', 'critical'],
    Late: ['x1HR then 12hrs', 'delay', 'medium'],
    Delay: [padding, 'delay', 'high'],
    Delayed: ['x10hrs <<tail', 'delay', 'high'],
  });
  assert.equal(await fetchAmtrakAlerts(), alerts);
  assert.equal(requests.mock.callCount(), 2);
});
