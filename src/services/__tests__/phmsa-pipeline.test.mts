import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchPipelineIncidents } from '../phmsa-pipeline.ts';

test('PHMSA RSS and Atom use the first matching count across title and description for each outcome', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const news = `<rss><channel>
    <item><title>Pipeline x003FATALITIES</title><description>4\nwounded 05evacuated</description></item>
    <item><title>Incident</title><description>0 deaths, 9 dead, 0 injured, 7 wounded, 0 evacuated, 4 evacuations</description></item>
    <item><title>Pipeline 12</title><description>DeAd</description></item>
    <item><title>Unrelated</title><description>3 injuries</description></item>
  </channel></rss>`;
  const safety = `<feed>
    <entry><title>Gas leak</title><summary>x13INJURED</summary></entry>
    <entry><title>Rupture 24</title><summary>EVACUATIONS</summary></entry>
    <entry><title>2 deaths</title><summary>Pipeline</summary></entry>
  </feed>`;
  const advisories = `<rss><channel>
    <item><title>Advisory</title><description>5 suspects</description></item>
    <item><title>Incident</title><description>4 deaths</description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const url = decodeURIComponent(String(input));
    if (url.endsWith('/news/rss')) return new Response(news);
    if (url.endsWith('/pipeline-safety/rss')) return new Response(safety);
    if (url.endsWith('/news/safety-advisories/rss')) return new Response(advisories);
    return new Response(null, { status: 404 });
  });
  const items = await fetchPipelineIncidents();
  assert.equal(items.length, 7);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.title, [i.fatalities, i.injuries, i.evacuations, i.severity]])), {
    'Pipeline x003FATALITIES': [3, 4, 5, 'critical'],
    Incident: [0, 0, 0, 'low'],
    'Pipeline 12': [12, 0, 0, 'critical'],
    'Gas leak': [0, 13, 0, 'high'],
    'Rupture 24': [0, 0, 24, 'high'],
    '2 deaths': [2, 0, 0, 'critical'],
    Advisory: [0, 0, 0, 'medium'],
  });
  assert.equal(await fetchPipelineIncidents(), items);
  assert.equal(requests.mock.callCount(), 3);
});

for (const [field, before, after] of [
  ['fatalities', '2 injured 3 evacuated', '1 death'],
  ['injuries', '1 dead 3 evacuated', '2 wounded'],
  ['evacuations', '1 death 2 injured', '3 evacuated'],
] as const) {
  test(`PHMSA finds ${field} after a long malformed number within a bounded time`, () => {
    const service = new URL('../phmsa-pipeline.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchPipelineIncidents } from ${JSON.stringify(service.href)};
      const row = { title: 'Pipeline', description: '${before} ' + '9'.repeat(200_000) + 'x ${after}' };
      const item = { querySelector: key => key in row ? { textContent: row[key] } : null };
      globalThis.DOMParser = class {
        parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
      };
      let calls = 0;
      globalThis.fetch = async () => ({ ok: ++calls === 1, text: async () => '' });
      const start = performance.now();
      const items = await fetchPipelineIncidents();
      assert.ok(performance.now() - start < 2000, 'PHMSA ${field} processing exceeded 2s');
      assert.deepEqual(items.map(i => [i.fatalities, i.injuries, i.evacuations]), [[1, 2, 3]]);`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
