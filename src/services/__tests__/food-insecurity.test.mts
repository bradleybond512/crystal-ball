import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchFoodInsecurityAlerts } from '../food-insecurity.ts';

test('FEWS NET preserves country boundaries and classifies full text before clipping alongside IPC alerts', async (t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const prefix = 'x'.repeat(400);
  const rss = `<rss><channel>
    <item><title>A Food</title><description> fa&lt;b&gt;mine </description></item>
    <item><title>A  Food</title><description>fa&lt;&gt;mine</description></item>
    <item><title>South Sudan   – Update</title><description>${prefix} famine</description></item>
    <item><title>Kenya Food Outlook: July</title><description>wa&lt;&lt;b&gt;tch &lt;tail</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    if (input === `/api/rss-proxy?url=${encodeURIComponent('https://fews.net/rss/all')}`) return new Response(rss);
    if (input === 'https://www.ipcinfo.org/ipc-api/api/v2/population?format=json') {
      return Response.json({ body: [{ country: 'Mali', phase: 2 }, { country: 'Chad', phase: 3, population: 100 }] });
    }
    return new Response(null, { status: 404 });
  });

  const alerts = await fetchFoodInsecurityAlerts();
  const fews = alerts.filter(a => a.source === 'FEWS NET');
  assert.equal(alerts.length, 5);
  assert.deepEqual(Object.fromEntries(fews.map(a => [a.title, [a.country, a.description, a.severity]])), {
    'A Food': ['Unknown', 'famine', 'critical'],
    'A  Food': ['A', 'fa<>mine', 'low'],
    'South Sudan   – Update': ['South Sudan', prefix, 'critical'],
    'Kenya Food Outlook: July': ['Kenya', 'watch <tail', 'medium'],
  });
  const ipc = alerts.find(a => a.source === 'IPC');
  assert.ok(ipc);
  assert.deepEqual([ipc.country, ipc.ipcPhase, ipc.populationAffected, ipc.severity], ['Chad', 3, 100, 'high']);
  assert.equal(await fetchFoodInsecurityAlerts(), alerts);
  assert.equal(requests.mock.callCount(), 2);
});
