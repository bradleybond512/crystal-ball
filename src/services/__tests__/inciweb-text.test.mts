import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchInciwebIncidents } from '../inciweb.ts';

test('InciWeb preserves field precedence, escaped RSS text, title spacing and evacuation severity', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  const xml = `<rss><channel>
    <item><guid>a</guid><title>Pine Fire West Incident</title>
      <description>90 acres; total area: 23 1,,2,345.5 ac burned containment: 82% 29.5% contained evacuation warning</description></item>
    <item><guid>b</guid><title>Oak Complex South</title>
      <description>3 acres; total size: 1,001.5 containment: 50%</description></item>
    <item><guid>c</guid><title>Fire Ridge</title>
      <description>1.25 acres 0 contained 75% contained</description></item>
    <item><guid>d</guid><title>Bay Incident East</title>
      <description>  0&lt;b&gt;acres&lt;/b&gt;involved 500 acres burned evacuation&lt;i&gt;order &lt;&gt; &lt;&lt;tail  </description></item>
    <item><guid>e</guid><title>Coast</title>
      <description>Evacuation&lt;&gt; order &lt;&lt;tail 100,001 acres burned</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(xml));
  const items = await fetchInciwebIncidents();
  assert.deepEqual(items.map(i => [i.name, i.acresBurned, i.percentContained, i.evacuationOrders, i.evacuationWarnings, i.severity]), [
    ['Coast', 100001, null, false, false, 'critical'],
    ['Bay  Incident  East', 0, null, true, false, 'critical'],
    ['Pine  Fire  West Incident', 12345.5, 29.5, false, true, 'high'],
    ['Oak  Complex  South', 1001.5, 50, false, false, 'medium'],
    ['Fire Ridge', 25, 0, false, false, 'low'],
  ]);
  assert.equal(await fetchInciwebIncidents(), items);
  assert.equal(requests.mock.callCount(), 2);
});

for (const [field, before, after, acres, contained] of [
  ['markup', '1 acre burned 2% contained', 'evacuation order', 1, 2],
  ['primary acreage', '2% contained', '1,200.5 ac burned', 1200.5, 2],
  ['fallback acreage', '2% contained', '1,200 acres', 1200, 2],
  ['containment', '1 acre burned', '12.5% contained', 1, 12.5],
  ['title', '1 acre burned 2% contained', '', 1, 2],
] as const) {
  test(`InciWeb bounds the ${field} scan and preserves following text`, () => {
    const service = new URL('../inciweb.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchInciwebIncidents } from ${JSON.stringify(service.href)};
      const field = ${JSON.stringify(field)};
      const prefix = field === 'title' ? 'A' + ' '.repeat(200_000) + 'x' : 'A';
      const tail = field === 'title' ? '' : (field === 'markup' ? '<' : '9').repeat(200_000) + 'x';
      const row = {
        title: prefix + ' Fire X',
        description: '1 assigned 2 engines 3 helicopters ${before} ' + tail + ' ${after}',
      };
      const item = { querySelector: key => key in row ? { textContent: row[key] } : null };
      globalThis.DOMParser = class {
        parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
      };
      let calls = 0;
      globalThis.fetch = async () => ({ ok: ++calls === 1, text: async () => '' });
      const start = performance.now();
      const items = await fetchInciwebIncidents();
      assert.ok(performance.now() - start < 2000, 'InciWeb ${field} processing exceeded 2s');
      assert.equal(items.length, 1);
      assert.equal(items[0].name, prefix + '  Fire  X');
      assert.equal(items[0].acresBurned, ${acres});
      assert.equal(items[0].percentContained, ${contained});
      assert.equal(items[0].evacuationOrders, field === 'markup');`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
