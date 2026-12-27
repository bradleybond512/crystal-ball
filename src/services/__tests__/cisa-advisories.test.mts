import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchCisaAdvisories } from '../cisa-advisories.ts';

test('advisory display joins markup, uses the first score and keeps the newest row per URL in stable order', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  const now = Date.now();
  const item = (id: string, text: string, age = 0) => `<item><title>Notice ${id}:</title>
    <guid>${id}</guid><link>https://example.test/${id}</link>
    <pubDate>${new Date(now - age * 86400000).toISOString()}</pubDate>
    <description>${text.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</description></item>`;
  const feeds = new Map([
    ['all.xml', [
      item('a', '  No<b>r</b><i>th</i> <> <<tail; CVSS v3 score: 4.5; CVSS 9  '),
      item('b', 'Old copy', 1),
      item('c', 'CVSS 11; CVSS 8.5'),
      item('old', 'Expired', 31),
    ]],
    ['ics-advisories.xml', [
      item('b', 'Orchid Labs   devices; Orchid Labs systems; Cedar software; Fourth product. CVSS v2 base – 0'),
      item('d', 'x'.repeat(504) + '; CVSS - 7; Coral firmware'),
    ]],
    ['alerts.xml', [item('e', ''), item('a', 'Duplicate')]],
  ]);
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const rows = feeds.get(decodeURIComponent(String(url)).split('/').pop()!);
    return rows ? new Response(`<rss><channel>${rows.join('')}</channel></rss>`) : new Response(null, { status: 404 });
  });
  const items = await fetchCisaAdvisories();
  assert.deepEqual(items.map(i => [i.id, i.cvssScore, i.severity, i.affectedVendors]), [
    ['cisa-a', 4.5, 'medium', []],
    ['cisa-c', null, 'low', []],
    ['cisa-b', 0, 'low', ['Orchid Labs', 'Cedar']],
    ['cisa-d', 7, 'high', ['Coral']],
    ['cisa-e', null, 'low', []],
  ]);
  assert.equal(items[0]?.description, 'North <> <<tail; CVSS v3 score: 4.5; CVSS 9');
  assert.equal(items[3]?.description, 'x'.repeat(500));
  assert.equal(items[4]?.description, '');
  assert.equal(await fetchCisaAdvisories(), items);
  assert.equal(requests.mock.callCount(), 3);
});

for (const field of ['markup', 'score', 'vendor']) {
  test(`advisory display bounds a long ${field} run without losing later fields`, () => {
    const service = new URL('../cisa-advisories.ts', import.meta.url);
    const code = `
      import assert from 'node:assert/strict';
      import { fetchCisaAdvisories } from ${JSON.stringify(service.href)};
      const field = ${JSON.stringify(field)};
      const gap = ' '.repeat(200_000);
      const vendor = field === 'vendor' ? 'Orchid' + gap + 'Labs' : 'Orchid Labs';
      const prefix = field === 'markup' ? '<'.repeat(200_000) : field === 'score' ? 'CVSS' + gap + 'x' : '';
      const description = prefix + '; CVSS score: 4.5; ' + vendor + ' devices';
      const item = { querySelector: key => key === 'description' ? { textContent: description } : null };
      globalThis.DOMParser = class {
        parseFromString() { return { querySelector: () => null, querySelectorAll: () => [item] }; }
      };
      let calls = 0;
      globalThis.fetch = async () => ({ ok: ++calls === 1, text: async () => '' });
      const start = performance.now();
      const items = await fetchCisaAdvisories();
      assert.ok(performance.now() - start < 2000, 'advisory ${field} processing exceeded 2s');
      assert.equal(items.length, 1);
      assert.equal(items[0].description, description.slice(0, 500));
      assert.equal(items[0].cvssScore, 4.5);
      assert.deepEqual(items[0].affectedVendors, [vendor]);`;
    const result = spawnSync(process.execPath, ['--input-type=module', '--import', 'tsx', '-e', code], {
      encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}
