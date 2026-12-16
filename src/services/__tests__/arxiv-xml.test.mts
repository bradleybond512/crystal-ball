import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';

const cacheModule = `data:text/javascript,${encodeURIComponent(`
  export const outcomes = [];
  export async function cachedFetchJson(key, ttl, fetcher) {
    const result = await fetcher();
    outcomes.push(result);
    return result;
  }
`)}`;
const { outcomes } = await import(cacheModule);
const hook = registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    if (context.parentURL?.endsWith('/research/v1/list-arxiv-papers.ts')
      && resolved.url.endsWith('/server/_shared/redis.ts')) {
      return { url: cacheModule, shortCircuit: true };
    }
    return resolved;
  },
});
const { listArxivPapers } = await import('../../../server/crystalball/research/v1/list-arxiv-papers.ts')
  .finally(() => hook.deregister());

async function readFixture(t: TestContext, xml: string) {
  outcomes.length = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(xml));
  const result = await listArxivPapers(
    { request: new Request('https://fixture.invalid/'), headers: {}, pathParams: {} },
    { query: '', category: 'cs.AI', pageSize: 2, cursor: '' },
  );
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(outcomes.length, 1);
  return result;
}

test('arXiv preserves singleton Atom fields and decodes XML entities', async (t) => {
  const result = await readFixture(t, `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>https://example.org/abs/1234.56789v1</id>
      <title>Networks &amp;
        Learning</title>
      <summary>One   example</summary>
      <published>2026-01-02T03:04:05Z</published>
      <author><name>Sam Lee</name></author>
      <category term="cs.AI"/>
      <link rel="alternate" href="https://example.org/paper"/>
    </entry>
  </feed>`);
  assert.deepEqual(result.papers, [{
    id: '1234.56789v1',
    title: 'Networks & Learning',
    summary: 'One example',
    publishedAt: Date.UTC(2026, 0, 2, 3, 4, 5),
    authors: ['Sam Lee'],
    categories: ['cs.AI'],
    url: 'https://example.org/paper',
  }]);
  assert.deepEqual(outcomes[0], result);
});

test('arXiv keeps ordered authors and categories and prefers alternate links over PDFs', async (t) => {
  const result = await readFixture(t, `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>https://example.org/abs/first</id>
      <author><name>Zen</name></author><author><name>Ada</name></author>
      <category term="cs.LG"/><category term="cs.AI"/>
      <link rel="related" href="https://example.org/first.pdf"/>
      <link rel="alternate" href="https://example.org/first"/>
    </entry>
    <entry>
      <id>https://example.org/abs/second</id>
      <link rel="related" href="https://example.org/second.pdf"/>
    </entry>
  </feed>`);
  assert.equal(result.papers.length, 2);
  assert.deepEqual(result.papers[0]?.authors, ['Zen', 'Ada']);
  assert.deepEqual(result.papers[0]?.categories, ['cs.LG', 'cs.AI']);
  assert.equal(result.papers[0]?.url, 'https://example.org/first');
  assert.equal(result.papers[1]?.url, 'https://example.org/abs/second');
  assert.deepEqual(outcomes[0], result);
});

test('arXiv returns null to the cache when a successful response lacks an Atom feed', async (t) => {
  const result = await readFixture(t, '<html><body>Unavailable</body></html>');
  assert.deepEqual(result.papers, []);
  assert.equal(outcomes[0], null);
});
