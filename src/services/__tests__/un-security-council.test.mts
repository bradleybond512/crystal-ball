import assert from 'node:assert/strict';
import test, { beforeEach, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { dataFreshness } from '../data-freshness.ts';
import { fetchUnSecurityCouncil } from '../un-security-council.ts';

beforeEach((t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  const source = dataFreshness.getSource('un-security-council')!;
  const saved = { ...source };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    Object.assign(source, saved);
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  dataFreshness.setEnabled('un-security-council', true);
});

test('UN feeds normalize markup before relevance and classify before shortening descriptions', async (t) => {
  const padding = 'x'.repeat(400);
  const news = `<rss><channel>
    <item><title>Update</title><description>Security&lt;b&gt;Council&lt;/b&gt; &lt;&gt; A&lt;x&lt;y&gt;B &lt;&lt;tail</description></item>
    <item><title>Unrelated</title><description>Security&lt;&gt;Council</description></item>
  </channel></rss>`;
  const press = `<feed>
    <entry><title>Decision</title><summary>Emergency session</summary>
      <content>${padding}&lt;br&gt;Sanctions on Haiti</content></entry>
    <entry><title>Report</title><summary>Security Council briefing</summary></entry>
  </feed>`;
  const council = `<feed><entry><title>Notice</title>
    <content> A&amp;nbsp; &amp;amp;lt;b&amp;amp;gt; &amp;quot;B&amp;quot; </content>
  </entry></feed>`;
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const feed = decodeURIComponent(String(url));
    if (feed.includes('news.un.org/')) return new Response(news);
    if (feed.includes('/press/')) return new Response(press);
    if (feed.includes('/securitycouncil/')) return new Response(council);
    return new Response(null, { status: 404 });
  });

  const items = await fetchUnSecurityCouncil();
  assert.equal(items.length, 4);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.title, [i.description, i.itemType, i.region, i.severity]])), {
    Update: ['Security Council <> A B <<tail', 'general', 'Global', 'low'],
    Decision: [padding, 'sanctions', 'Haiti', 'high'],
    Report: ['Security Council briefing', 'briefing', 'Global', 'medium'],
    Notice: ['A <b> "B"', 'general', 'Global', 'low'],
  });
  assert.equal(await fetchUnSecurityCouncil(), items);
  assert.equal(requests.mock.callCount(), 3);
});

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 16);
const empty = '<rss><channel/></rss>';
const news = '<rss><channel><item><title>Security Council emergency session</title></item></channel></rss>';
const press = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Security Council briefing</title></entry></feed>';
const council = '<feed><entry><title>Notice</title></entry></feed>';
const urls = [
  'https://news.un.org/feed/subscribe/en/news/topic/peace-and-security/feed/rss.xml',
  'https://www.un.org/press/en/rss.xml',
  'https://www.un.org/securitycouncil/sites/www.un.org.securitycouncil/files/rss.xml',
].map(url => `/api/rss-proxy?url=${encodeURIComponent(url)}`);
type Reply = string | number | Error | Promise<string>;
type Replies = [Reply, Reply, Reply];

async function fixture(t: TestContext, replies: Replies) {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const url = new URL('../un-security-council.ts', import.meta.url);
  url.searchParams.set('fixture', t.name);
  const service: typeof import('../un-security-council.ts') = await import(url.href);
  const calls = [0, 0, 0];
  const requests = t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const index = urls.indexOf(String(input));
    if (index < 0) throw new Error('unexpected URL');
    calls[index] = (calls[index] ?? 0) + 1;
    const reply = await replies[index];
    if (reply instanceof Error) throw reply;
    return typeof reply === 'number' ? new Response(null, { status: reply }) : new Response(reply);
  });
  return {
    ...service,
    freshness: () => dataFreshness.getSource('un-security-council')!,
    checkCalls(rounds: number) {
      assert.equal(requests.mock.callCount(), 3 * rounds);
      assert.deepEqual(calls, [rounds, rounds, rounds]);
    },
    refresh(next: Replies, minutes = 20) {
      replies = next;
      t.mock.timers.tick(minutes * MINUTE);
      return service.fetchUnSecurityCouncilSnapshot();
    },
  };
}

test('UN cache ages at 15 minutes, refreshes at 20 and keeps failed retrievals separate until recovery', async t => {
  const service = await fixture(t, [news, empty, empty]);
  const pending = Promise.all([service.fetchUnSecurityCouncilSnapshot(), service.fetchUnSecurityCouncil()]);
  t.mock.timers.tick(2_000);
  const [first, rows] = await pending;
  assert.equal(first.coverage, 'complete');
  assert.equal(first.checkedAt, Date.now());
  assert.equal(first.lastCompleteAt, first.checkedAt);
  assert.deepEqual(rows.map(row => row.severity), ['critical']);
  assert.equal(service.freshness().status, 'fresh');
  assert.equal(service.freshness().lastUpdate?.getTime(), first.checkedAt);
  service.checkCalls(1);

  t.mock.timers.tick(15 * MINUTE);
  assert.equal(service.freshness().status, 'stale');
  assert.equal((await service.fetchUnSecurityCouncilSnapshot()).checkedAt, first.checkedAt);
  assert.equal(await service.fetchUnSecurityCouncil(), rows);
  t.mock.timers.tick(5 * MINUTE - 1);
  assert.equal((await service.fetchUnSecurityCouncilSnapshot()).checkedAt, first.checkedAt);
  service.checkCalls(1);

  t.mock.timers.tick(1);
  const failed = await service.refresh([401, new Error('private transport details'), 503], 0);
  assert.equal(failed.coverage, 'unavailable');
  assert.deepEqual(failed.feeds, { news: 'denied', press: 'unavailable', council: 'unavailable' });
  assert.equal(failed.checkedAt, Date.now());
  assert.equal(failed.lastCompleteAt, first.checkedAt);
  assert.deepEqual(failed.acquiredAt, first.acquiredAt);
  assert.deepEqual(failed.history, [{ item: rows[0], acquiredAt: first.checkedAt }]);
  assert.deepEqual(await service.fetchUnSecurityCouncil(), []);
  assert.equal(service.freshness().status, 'error');
  assert.doesNotMatch(service.freshness().lastError!, /private transport/);
  service.checkCalls(2);

  t.mock.timers.tick(MINUTE);
  assert.deepEqual(await service.fetchUnSecurityCouncilSnapshot(), failed);
  assert.equal(service.freshness().lastUpdate?.getTime(), first.checkedAt);
  service.checkCalls(2);

  const recovered = await service.refresh([empty, press, empty], 19);
  assert.equal(recovered.coverage, 'complete');
  assert.equal(recovered.lastCompleteAt, Date.now());
  assert.deepEqual(recovered.current.map(item => item.itemType), ['briefing']);
  assert.deepEqual(recovered.history, []);
  assert.equal(service.freshness().lastUpdate?.getTime(), Date.now());
  assert.equal(service.freshness().status, 'fresh');
  assert.equal(service.freshness().lastError, null);
  service.checkCalls(3);
});

for (const [index, key, title] of [
  [0, 'news', 'Security Council emergency session'],
  [1, 'press', 'Security Council briefing'],
  [2, 'council', 'Notice'],
] as const) {
  test(`UN incomplete coverage with ${key} as the sole survivor and then the sole failed feed`, async t => {
    const sources: Replies = [news, press, council];
    const partial: Replies = [403, 403, 403];
    partial[index] = sources[index];
    const service = await fixture(t, partial);
    const first = await service.fetchUnSecurityCouncilSnapshot();
    assert.equal(first.coverage, 'incomplete');
    assert.equal(first.feeds[key], 'populated');
    assert.deepEqual(first.acquiredAt, { news: null, press: null, council: null, [key]: START });
    assert.deepEqual(first.current.map(i => i.title), [title]);
    assert.equal(service.freshness().lastUpdate, null);

    sources[index] = 403;
    const next = await service.refresh(sources);
    assert.equal(next.coverage, 'incomplete');
    assert.equal(next.lastCompleteAt, null);
    assert.equal(next.feeds[key], 'denied');
    assert.deepEqual(next.acquiredAt, { news: Date.now(), press: Date.now(), council: Date.now(), [key]: START });
    assert.deepEqual(next.history, [{ item: first.current[0], acquiredAt: START }]);
    assert.equal(next.current.length, 2);
    assert.deepEqual(await service.fetchUnSecurityCouncil(), next.current);
    assert.equal(service.freshness().status, 'error');
    assert.equal(service.freshness().lastUpdate, null);
    service.checkCalls(2);
  });
}

test('UN malformed rows and envelopes cannot certify empty results or suppress valid siblings', async t => {
  const service = await fixture(t, ['<html><body>blocked</body></html>', '<rss/>', '<feed><title><entry/></title></feed>']);
  const failed = await service.fetchUnSecurityCouncilSnapshot();
  assert.equal(failed.coverage, 'unavailable');
  assert.deepEqual(failed.feeds, { news: 'malformed', press: 'malformed', council: 'malformed' });
  const invalid = await service.refresh([
    '<rss><channel><item><title>Unrelated</title><pubDate>bad</pubDate></item></channel></rss>',
    press.replace('</entry>', '<updated>2026-12-15</updated><updated>2026-12-16</updated></entry>'),
    '<feed xmlns="urn:invalid"/>',
  ]);
  assert.deepEqual(invalid.feeds, failed.feeds);
  assert.deepEqual(invalid.current, []);
  assert.equal(invalid.partialAt, null);
  const mixed = await service.refresh([
    news.replace('</channel>', '<item><title> </title></item></channel>'),
    press.replace('</entry>', '<updated>invalid</updated></entry>'),
    council.replace('Notice', '&lt;b&gt;'),
  ]);
  assert.deepEqual(mixed.feeds, failed.feeds);
  assert.equal(mixed.coverage, 'incomplete');
  assert.deepEqual(mixed.current.map(item => item.severity), ['critical']);
  assert.deepEqual(mixed.acquiredAt, { news: null, press: null, council: null });
  assert.equal(service.freshness().lastUpdate, null);
});

test('UN discards enclosing rows with nested items and dates surviving siblings by earliest receipt', async t => {
  const service = await fixture(t, [empty, empty, empty]);
  const seed = await service.fetchUnSecurityCouncilSnapshot();
  assert.equal(seed.partialAt, null);
  const badPress = '<entry><title>Sanctions</title><content><entry><title>Nested</title></entry></content></entry>';
  const badCouncil = '<item><title>Bad report</title><description><x:item xmlns:x="urn:test"/></description></item>';
  const pressResponse = Promise.withResolvers<string>();
  const councilResponse = Promise.withResolvers<string>();
  const pending = service.refresh(['<rss/>', pressResponse.promise, councilResponse.promise]);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(1_000);
  councilResponse.resolve(`<rss><channel>${badCouncil}<item><title>Notice</title></item></channel></rss>`);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(3_000);
  pressResponse.resolve(press.replace('</feed>', `${badPress}</feed>`));
  const result = await pending;
  assert.deepEqual(result.current.map(i => i.title), ['Security Council briefing', 'Notice']);
  assert.deepEqual(result.feeds, { news: 'malformed', press: 'malformed', council: 'malformed' });
  assert.equal(result.partialAt, START + 20 * MINUTE + 1_000);
  assert.equal(result.checkedAt, START + 20 * MINUTE + 4_000);
  assert.deepEqual(result.acquiredAt, { news: START, press: START, council: START });
  assert.equal(result.lastCompleteAt, START);
  assert.equal(service.freshness().lastUpdate?.getTime(), START);
});

test('UN accepted empty and filtered responses retire prior rows, keeping the exact 14-day boundary', async t => {
  const dated = (date: string) => council.replace('</entry>', `<published>${date}</published></entry>`);
  const service = await fixture(t, [news, press, dated('2026-12-02T00:00:00Z')]);
  const first = await service.fetchUnSecurityCouncilSnapshot();
  assert.deepEqual(first.current.map(i => i.severity), ['critical', 'medium', 'low']);
  const filtered = await service.refresh([news.replace('Security Council emergency session', 'Unrelated'),
    press.replace('Security Council briefing', 'Unrelated'), dated('2026-12-02T00:00:00Z')]);
  assert.equal(filtered.coverage, 'complete');
  assert.deepEqual(filtered.feeds, { news: 'filtered', press: 'filtered', council: 'filtered' });
  assert.deepEqual(filtered.current, []);
  assert.deepEqual((await service.refresh([403, 403, 403])).history, []);
  await service.refresh([news, press, council]);
  const partial = await service.refresh([403, empty, empty]);
  assert.equal(partial.coverage, 'incomplete');
  assert.deepEqual(partial.history.map(h => h.item.severity), ['critical']);
  const cleared = await service.refresh([empty, '<feed/>', empty]);
  assert.equal(cleared.coverage, 'complete');
  assert.deepEqual(cleared.feeds, { news: 'empty', press: 'empty', council: 'empty' });
  assert.deepEqual(cleared.current, []);
  assert.deepEqual(cleared.history, []);
  assert.equal(service.freshness().lastBatchItemCount, 0);
  assert.equal(service.freshness().status, 'fresh');
});

test('UN normalized title deduplication prefers current reporting over failed-feed history', async t => {
  const duplicate = council.replace('Notice', 'Security Council Briefing!');
  const service = await fixture(t, [empty, press, duplicate]);
  const first = await service.fetchUnSecurityCouncilSnapshot();
  assert.deepEqual(first.current.map(item => item.title), ['Security Council briefing']);
  const dropped = await service.refresh([empty, press, duplicate.replace('</feed>', '<entry/></feed>')]);
  assert.equal(dropped.feeds.council, 'malformed');
  assert.equal(dropped.partialAt, null);
  const partial = await service.refresh([empty, 403, duplicate]);
  assert.deepEqual(partial.current.map(item => item.title), ['Security Council Briefing!']);
  assert.deepEqual(partial.history, []);
});

test('UN limits current rows after sorting by severity and publication time, preserving RSS and Atom links', async t => {
  const entries = Array.from({ length: 51 }, (_, i) => `<entry><title>Notice ${i}</title>
    <published>${new Date(START - MINUTE * (51 - i)).toISOString()}</published>
    <updated>2026-12-16</updated><link href="https://example.org/${i}"/></entry>`);
  const bulletin = news.replace('</item>', '<link>https://example.org/news</link><pubDate>2026-12-03</pubDate></item>');
  const service = await fixture(t, [bulletin, empty, `<feed>${entries.join('')}</feed>`]);
  const current = await service.fetchUnSecurityCouncil();
  assert.equal(current.length, 50);
  assert.deepEqual(current.slice(0, 2).map(i => i.url), ['https://example.org/news', 'https://example.org/50']);
  assert.equal(current.at(-1)?.title, 'Notice 2');
  assert.equal(service.freshness().lastBatchItemCount, 50);
  const capped = await service.refresh([
    bulletin,
    '<feed><entry><title>Security Council</title><published>2026-12-10</published></entry><entry/></feed>',
    `<feed>${entries.join('')}</feed>`,
  ]);
  assert.equal(capped.feeds.press, 'malformed');
  assert.equal(capped.partialAt, null);
});
