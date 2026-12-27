import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Window } from 'happy-dom';
import { fetchIaeaEvents } from '../iaea-nuclear.ts';

test('IAEA strips markup before filtering, classifying and clipping RSS descriptions', async t => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });

  const date = new Date().toISOString();
  const descriptions = [
    '  reac<b>to</b><i>r</i> emer<x>gency in New <i>Zealand</i>. <> <<tail  ',
    '<nuclear>weather',
    'incident in Canada. (Japan)',
    'nuclear in Bad7 in United States – alert',
    'nuclear in Rome in Italy,',
    'nuclear in Canada—alert',
    'nuclear in X.',
    'nuclear in X .',
    'x'.repeat(505) + ' radioactive leak in France',
    'nuclear in Peru-alert',
  ];
  const entries = descriptions.map((text, id) => `<item><title>Bulletin ${id}</title>
    <description>${text.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</description>
    <link>https://example.test/${id}</link><pubDate>${date}</pubDate></item>`);
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const rows = String(url).includes('pressreleases') ? [entries[0], ...entries.slice(5)] : entries.slice(0, 5);
    return new Response(`<rss><channel>${rows.join('')}</channel></rss>`);
  });

  const events = await fetchIaeaEvents();
  assert.deepEqual(events.map(e => [e.title, e.country]), [
    ['Bulletin 0', 'New Zealand'], ['Bulletin 2', 'Japan'], ['Bulletin 3', 'United States'],
    ['Bulletin 4', 'Rome in Italy'], ['Bulletin 5', 'Unknown'], ['Bulletin 6', 'Unknown'],
    ['Bulletin 7', 'X'], ['Bulletin 8', 'France'], ['Bulletin 9', 'Peru'],
  ]);
  assert.equal(events[0]!.description, 'reactor emergency in New Zealand. <> <<tail');
  assert.equal(events[0]!.category, 'reactor');
  assert.equal(events[0]!.severity, 'critical');
  assert.equal(events[7]!.description, 'x'.repeat(500));
  assert.equal(events[7]!.category, 'radiological');
  assert.equal(events[7]!.severity, 'high');
  assert.equal(await fetchIaeaEvents(), events);
  assert.equal(requests.mock.callCount(), 2);
});

test('IAEA bounds unmatched markup and resumes country matching after a long invalid run', () => {
  const service = new URL('../iaea-nuclear.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchIaeaEvents } from ${JSON.stringify(service.href)};
    const rows = ['in A '.repeat(40_000) + '! in France.', '<'.repeat(200_000)]
      .map((description, id) => ({ title: 'Nuclear', description, link: 'https://example.test/' + id }));
    globalThis.fetch = async () => ({ ok: true, text: async () => '' });
    globalThis.DOMParser = class {
      parseFromString() {
        return {
          querySelector: () => null,
          querySelectorAll: () => rows.map(row => ({
            querySelector: key => key in row ? { textContent: row[key] } : null,
          })),
        };
      }
    };
    const start = performance.now();
    const items = await fetchIaeaEvents();
    assert.ok(performance.now() - start < 2000, 'IAEA processing exceeded 2s');
    assert.equal(items.length, 2);
    assert.equal(items.find(e => e.id === 'iaea-0')?.country, 'France');
    assert.equal(items.find(e => e.id === 'iaea-1')?.description, '<'.repeat(500));`;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    encoding: 'utf8', timeout: 17_000, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
