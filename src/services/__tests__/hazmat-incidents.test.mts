import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchHazmatIncidents } from '../hazmat-incidents.ts';

test('Hazmat joins decoded RSS text and classifies the full description before clipping', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  const now = Date.UTC(2026, 0, 15);
  t.mock.method(Date, 'now', () => now);
  const row = (title: string, description: string, age: number) => `
    <item><title>${title}</title><description>${description}</description>
      <pubDate>${new Date(now - age).toISOString()}</pubDate>
      <link>https://example.invalid/${title}</link></item>`;
  const prefix = 'x'.repeat(400);
  const feeds = new Map([
    ['www.epa.gov', row('West', '  sp&lt;b&gt;ill&lt;/b&gt;  ', 2000) + row('Ignored', 'sp&lt;&gt;ill', 0)],
    ['www.csb.gov', row('East', '  cleanup &lt;&gt; &lt;&lt;tail   ', 3000) + row('West', 'fire', 4000)],
    ['www.phmsa.dot.gov', row('South', prefix + ' extra pipeline ammonia evacuation Ohio', 1000)],
  ]);
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const feed = new URLSearchParams(url.split('?')[1]).get('url');
    const items = feeds.get(new URL(feed!).hostname);
    return new Response(`<rss><channel>${items}</channel></rss>`);
  });
  const incidents = await fetchHazmatIncidents();
  assert.deepEqual(incidents.map(i => [i.id, i.description, i.severity, i.incidentType, i.chemical, i.state]), [
    ['hazmat-phmsa-South', prefix, 'critical', 'pipeline', 'ammonia', 'Ohio'],
    ['hazmat-epa-West', 'spill', 'high', 'unknown', 'Unknown substance', ''],
    ['hazmat-csb-East', 'cleanup <> <<tail', 'medium', 'unknown', 'Unknown substance', ''],
  ]);
  assert.equal(incidents[1]?.reportedAt.getTime(), now - 2000);
  assert.equal(incidents[1]?.url, 'https://example.invalid/West');
  assert.equal(await fetchHazmatIncidents(), incidents);
  assert.equal(requests.mock.callCount(), 3);
});

test('Hazmat bounds unmatched markup and retains a keyword after the malformed tail', () => {
  const service = new URL('../hazmat-incidents.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchHazmatIncidents } from ${JSON.stringify(service.href)};
    const description = '<'.repeat(200_000) + ' spill';
    const item = { querySelector: key => key === 'description' ? { textContent: description } : null };
    globalThis.DOMParser = class {
      parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
    };
    globalThis.fetch = async url => ({ ok: url.includes('epa.gov'), text: async () => '' });
    const start = performance.now();
    const incidents = await fetchHazmatIncidents();
    assert.ok(performance.now() - start < 2000, 'Hazmat processing exceeded 2s');
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].description, '<'.repeat(400));
    assert.equal(incidents[0].severity, 'high');`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
