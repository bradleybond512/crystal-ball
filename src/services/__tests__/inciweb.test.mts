import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchInciwebIncidents } from '../inciweb.ts';

test('InciWeb keeps the first staffing counts and prefers helicopters to an earlier aircraft count', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const main = `<rss><channel>
    <item><guid>a</guid><title>Fire A</title><description>x,,,1,,2,30, personnel 9 people 08 engines 7 aircraft 03 helicopters</description></item>
    <item><guid>b</guid><title>Fire B</title><description>0 firefighters 5 assigned 0 engine 2 engines 8 aircraft 0 helicopter 3 helicopters</description></item>
    <item><guid>c</guid><title>Fire C 45</title><description>PEOPLE 1,234 engines 1,005 AIRCRAFT</description></item>
    <item><guid>d</guid><title>Fire D</title><description>,,, personnel 7engines 2helicopters</description></item>
    <item><guid>e</guid><title>Fire E</title><description>1 assigned</description></item>
  </channel></rss>`;
  const evac = `<rss><channel>
    <item><guid>e</guid><title>Fire E</title><description>Evacuation order 1,002 assigned 4 engine 0 aircraft</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) =>
    new Response(decodeURIComponent(String(input)).endsWith('?evac=1') ? evac : main));
  const incidents = await fetchInciwebIncidents();
  assert.deepEqual(incidents.map(i => [i.id, i.personnel, i.engines, i.helicopters]), [
    ['inciweb-e', 1002, 4, 0],
    ['inciweb-a', 1230, 8, 3],
    ['inciweb-b', 0, 0, 0],
    ['inciweb-c', 45, 234, 5],
    ['inciweb-d', null, null, null],
  ]);
  assert.equal(incidents[0]?.severity, 'critical');
  assert.equal(await fetchInciwebIncidents(), incidents);
  assert.equal(requests.mock.callCount(), 2);
});

for (const [field, before, after] of [
  ['personnel', '2 engines 3 helicopters', '1 FIREFIGHTERS'],
  ['engines', '1 assigned 3 helicopters', '2 engines'],
  ['helicopters', '1 assigned 2 engines 8 aircraft', '3 helicopters'],
  ['aircraft', '1 assigned 2 engines', '3 aircraft'],
] as const) {
  test(`InciWeb finds ${field} after a long malformed number within a bounded time`, () => {
    const service = new URL('../inciweb.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchInciwebIncidents } from ${JSON.stringify(service.href)};
      const description = '1 acre burned 2% contained ${before} ' + '9'.repeat(200_000) + 'x ${after}';
      const item = { querySelector: key => key === 'description' ? { textContent: description } : null };
      globalThis.DOMParser = class {
        parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
      };
      let calls = 0;
      globalThis.fetch = async () => ({ ok: ++calls === 1, text: async () => '' });
      const start = performance.now();
      const items = await fetchInciwebIncidents();
      assert.ok(performance.now() - start < 2000, 'InciWeb ${field} processing exceeded 2s');
      assert.deepEqual(items.map(i => [i.acresBurned, i.percentContained, i.personnel, i.engines, i.helicopters]), [[1, 2, 1, 2, 3]]);`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
