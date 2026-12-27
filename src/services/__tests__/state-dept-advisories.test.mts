import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchTravelAdvisories } from '../state-dept-advisories.ts';

test('State Dept ranks the highest advisory per country and cleans summaries before truncation', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const padding = 'x'.repeat(300);
  const proxy = (url: string) => `/api/rss-proxy?url=${encodeURIComponent(url)}`;
  const feeds = new Map([
    [proxy('https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html/_jcr_content/traveladvisories.html'), `<rss><channel>
      <item><title>Alba - Level 2</title><description>&lt;b&gt;${padding}overflow</description></item>
      <item><title>Chad - Level 2</title><description>Superseded</description></item>
      <item><title>East-West – Level 3</title><description> &amp;amp;lt;alias&amp;amp;gt; &amp;nbsp; &amp;quot;Don&amp;#039;t&amp;quot; &amp;amp; it&amp;apos;s </description></item>
      <item><title>Normal - Level 1</title></item>
      <item><title>Invalid - Level 5</title></item>
      <item><title>North-East\n — lEvEl\t3</title></item>
      <item><title>West\nBank - Level 4</title></item>
      <item><title>- Level 3</title></item>
      <item><title>-- Level 4</title></item>
      <item><title>Delta – Level 42</title></item>
      <item><title>Echo - Level 5 - Level 2</title></item>
      <item><title>Foxtrot - Level X - Level 3</title></item>
      <item><title>Golf - Level 1 - Level 4</title></item>
    </channel></rss>`],
    [proxy('https://travel.state.gov/content/travel/en/traveladvisories.rss.xml'), `<rss><channel>
      <item><title>CHAD — Level 4: Do Not Travel</title><description>West&lt;b&gt;Bank &lt;&gt; A&lt;&lt;b&gt;B &lt;&lt;tail</description></item>
    </channel></rss>`],
  ]);
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const xml = feeds.get(String(input));
    return xml ? new Response(xml) : new Response(null, { status: 404 });
  });

  const items = await fetchTravelAdvisories();
  assert.deepEqual(items.map(({ country, level, severity, summary }) => [country, level, severity, summary]), [
    ['CHAD', 4, 'critical', 'West Bank <> A B <<tail'],
    ['-', 4, 'critical', ''],
    ['Delta', 4, 'critical', ''],
    ['East-West', 3, 'high', `<alias> "Don't" & it's`],
    ['North-East', 3, 'high', ''],
    ['Foxtrot - Level X', 3, 'high', ''],
    ['Alba', 2, 'medium', padding],
  ]);
  assert.equal(await fetchTravelAdvisories(), items);
  assert.equal(requests.mock.callCount(), 2);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]).sort(), [...feeds.keys()].sort());
});

test('State Dept skips long whitespace without a level delimiter and keeps the next advisory', () => {
  const service = new URL('../state-dept-advisories.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchTravelAdvisories } from ${JSON.stringify(service.href)};
    const titles = ['Malformed' + ' '.repeat(200_000) + 'X', 'Control - Level 3'];
    globalThis.fetch = async () => ({ ok: true, text: async () => '' });
    globalThis.DOMParser = class {
      parseFromString() {
        return {
          querySelector: () => null,
          querySelectorAll: () => titles.map(textContent => ({
            querySelector: key => key === 'title' ? { textContent } : null,
          })),
        };
      }
    };
    const start = performance.now();
    const items = await fetchTravelAdvisories();
    assert.ok(performance.now() - start < 2000, 'State Dept advisory processing exceeded 2s');
    assert.deepEqual(items.map(a => [a.country, a.level]), [['Control', 3]]);`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
