import assert from 'node:assert/strict';
import test, { beforeEach, type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { fetchAmtrakAlerts } from '../amtrak-alerts.ts';
import { dataFreshness } from '../data-freshness.ts';

beforeEach((t) => {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  const source = dataFreshness.getSource('amtrak-alerts')!;
  const saved = { ...source };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    Object.assign(source, saved);
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  dataFreshness.setEnabled('amtrak-alerts', true);
});

test('Amtrak strips markup before classifying full Atom and RSS descriptions', async (t) => {
  const padding = 'a'.repeat(500);
  const atom = `<feed>
    <entry><title>Acela delay</title><link href="https://example.org/1"/>
      <summary> &lt;b&gt;Can&lt;i&gt;cel&lt;/i&gt;led&lt;/b&gt;&lt;&gt; after 3 hours &lt;unfinished </summary></entry>
    <entry><title>Late</title><link href="https://example.org/2"/>
      <content> x1HR then &lt;b&gt;12&lt;/b&gt;hrs </content></entry>
  </feed>`;
  const rss = `<rss><channel>
    <item><title>Duplicate</title><link>https://example.org/1</link></item>
    <item><title>Delay</title><link>https://example.org/3</link>
      <description> &lt;b&gt;${padding}&lt;/b&gt;x2 Hours late </description></item>
    <item><title>Delayed</title><link>https://example.org/4</link>
      <description> &lt;x&lt;y&gt;x10hrs &lt;&lt;tail </description></item>
  </channel></rss>`;
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) =>
    new Response(String(url).endsWith('.atom') ? atom : rss));

  const alerts = await fetchAmtrakAlerts();
  assert.equal(alerts.length, 4);
  assert.deepEqual(Object.fromEntries(alerts.map(a => [a.title, [a.description, a.alertType, a.severity]])), {
    'Acela delay': ['Cancelled after 3 hours <unfinished', 'cancellation', 'critical'],
    Late: ['x1HR then 12hrs', 'delay', 'medium'],
    Delay: [padding, 'delay', 'high'],
    Delayed: ['x10hrs <<tail', 'delay', 'high'],
  });
  assert.equal(await fetchAmtrakAlerts(), alerts);
  assert.equal(requests.mock.callCount(), 2);
});

const TTL = 600_000;
const emptyAtom = '<feed/>';
const emptyRss = '<rss><channel/></rss>';
const cancellation = '<feed><entry><title>Acela cancelled</title><link href="https://example.org/a"/></entry></feed>';
const notice = '<rss><channel><item><title>Station update</title><link>https://example.org/b</link></item></channel></rss>';
type Reply = string | number | Error;

async function rail(t: TestContext, atom: Reply, rss: Reply) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16) });
  const url = new URL('../amtrak-alerts.ts', import.meta.url);
  url.searchParams.set('fixture', t.name);
  const service: typeof import('../amtrak-alerts.ts') = await import(url.href);
  const requests = t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const reply = String(url).endsWith('.atom') ? atom : rss;
    if (reply instanceof Error) throw reply;
    return typeof reply === 'number' ? new Response(null, { status: reply }) : new Response(reply);
  });
  return {
    ...service,
    calls: () => requests.mock.callCount(),
    freshness: () => dataFreshness.getSource('amtrak-alerts')!,
    refresh(nextAtom: Reply, nextRss: Reply, elapsed = TTL) {
      atom = nextAtom;
      rss = nextRss;
      t.mock.timers.tick(elapsed);
      return service.fetchAmtrakSnapshot();
    },
  };
}

test('denial, failed transport and malformed documents cannot certify an empty service', async (t) => {
  const feed = await rail(t, 403, new Error('private transport details'));
  const failed = await feed.fetchAmtrakSnapshot();
  assert.equal(failed.coverage, 'unavailable');
  assert.deepEqual(failed.feeds, { atom: 'denied', rss: 'unavailable' });
  assert.equal(failed.lastCompleteAt, null);
  assert.deepEqual(failed.current, []);
  assert.deepEqual(failed.history, []);
  assert.equal((await feed.fetchAmtrakStatus()).operational, null);
  assert.equal(feed.freshness().status, 'error');
  assert.doesNotMatch(feed.freshness().lastError!, /private transport/);
  for (const [atom, rss] of [
    ['<html><body>blocked</body></html>', '<rss/>'],
    [emptyRss, emptyAtom],
    ['<feed><record/></feed>', '<rss><channel>busy</channel></rss>'],
    ['<feed><item/></feed>', '<rss><channel><entry/></channel></rss>'],
    ['<feed><title><entry/></title></feed>', '<rss><channel><description><item/></description></channel></rss>'],
    ['<feed xmlns="urn:invalid"/>', '<rss><channel/><channel/></rss>'],
    [cancellation.replace('Acela cancelled', ' '), notice.replace('Station update', '&lt;b&gt;')],
    [cancellation.replace('</entry>', '<updated/></entry>'), notice.replace('</item>', '<pubDate>bad</pubDate></item>')],
    [cancellation.replace('</entry>', '<published>2026-12-15</published><updated>bad</updated></entry>'),
      notice.replace('</item>', '<pubDate>2026-12-15</pubDate><pubDate>2026-12-16</pubDate></item>')],
  ] as const) {
    const invalid = await feed.refresh(atom, rss);
    assert.deepEqual(invalid.feeds, { atom: 'malformed', rss: 'malformed' }, `${atom} / ${rss}`);
    assert.equal(invalid.coverage, 'unavailable');
    assert.deepEqual(invalid.current, []);
  }
  assert.equal(feed.freshness().lastUpdate, null);
});

test('partial coverage keeps serious disruptions actionable but never infers an all-clear', async (t) => {
  const feed = await rail(t, emptyAtom, 403);
  const atomOnly = await feed.fetchAmtrakSnapshot();
  assert.equal(atomOnly.coverage, 'incomplete');
  assert.deepEqual(atomOnly.feeds, { atom: 'empty', rss: 'denied' });
  assert.equal((await feed.fetchAmtrakStatus()).operational, null);
  const rssOnly = await feed.refresh(503, emptyRss);
  assert.equal(rssOnly.coverage, 'incomplete');
  assert.deepEqual(rssOnly.feeds, { atom: 'unavailable', rss: 'empty' });
  assert.equal((await feed.fetchAmtrakStatus()).operational, null);
  const serious = await feed.refresh(cancellation, 401);
  assert.equal(serious.coverage, 'incomplete');
  assert.deepEqual(serious.current.map(a => a.title), ['Acela cancelled']);
  assert.equal((await feed.fetchAmtrakStatus()).operational, false);
  const mixed = await feed.refresh(403, notice);
  assert.equal(mixed.coverage, 'incomplete');
  assert.deepEqual(mixed.current.map(a => a.title), ['Station update']);
  assert.deepEqual(mixed.history.map(h => [h.alert.title, h.acquiredAt]), [['Acela cancelled', serious.checkedAt]]);
  assert.equal((await feed.fetchAmtrakStatus()).operational, null);
  assert.equal(mixed.lastCompleteAt, null);
  assert.equal(feed.freshness().lastUpdate, null);
  assert.equal(feed.freshness().status, 'error');
  const offline = await feed.refresh(503, 503);
  assert.deepEqual(offline.history.map(h => [h.alert.title, h.acquiredAt]).sort(),
    [['Acela cancelled', serious.checkedAt], ['Station update', mixed.checkedAt]]);
});

test('a malformed sibling cannot hide valid alerts or certify complete coverage', async (t) => {
  const feed = await rail(t, cancellation.replace('</feed>', '<entry/></feed>'), 403);
  const result = await feed.fetchAmtrakSnapshot();
  assert.deepEqual(result.feeds, { atom: 'malformed', rss: 'denied' });
  assert.equal(result.coverage, 'incomplete');
  assert.deepEqual(result.current.map(a => a.title), ['Acela cancelled']);
  assert.equal((await feed.fetchAmtrakStatus()).operational, false);
});

test('current alerts supersede duplicate history from a failed source', async (t) => {
  const atom = cancellation.replace('<feed>', '<feed xmlns="http://www.w3.org/2005/Atom"><title>Service notices</title>');
  const feed = await rail(t, atom, emptyRss);
  const full = await feed.fetchAmtrakSnapshot();
  assert.equal(full.coverage, 'complete');
  assert.deepEqual(full.current.map(a => a.title), ['Acela cancelled']);
  const partial = await feed.refresh(403, notice.replace('example.org/b', 'example.org/a'));
  assert.deepEqual(partial.current.map(a => a.title), ['Station update']);
  assert.deepEqual(partial.history, []);
  assert.equal((await feed.fetchAmtrakStatus()).operational, null);
});

test('settled snapshots share the request budget and retain dated history until verified recovery', async (t) => {
  const feed = await rail(t, cancellation, notice);
  const pending = Promise.all([feed.fetchAmtrakSnapshot(), feed.fetchAmtrakAlerts()]);
  t.mock.timers.tick(2_000);
  const [first, current] = await pending;
  assert.equal(feed.calls(), 2);
  assert.equal(first.coverage, 'complete');
  assert.deepEqual(first.feeds, { atom: 'populated', rss: 'populated' });
  assert.deepEqual(current.map(a => a.title), ['Acela cancelled', 'Station update']);
  assert.equal(first.checkedAt, Date.now());
  assert.equal(first.lastCompleteAt, first.checkedAt);
  assert.equal(feed.freshness().lastUpdate?.getTime(), first.checkedAt);
  t.mock.timers.tick(TTL - 1);
  assert.equal((await feed.fetchAmtrakSnapshot()).checkedAt, first.checkedAt);
  assert.equal(feed.calls(), 2);

  const failed = await feed.refresh(403, 403, 1);
  assert.equal(failed.coverage, 'unavailable');
  assert.equal(failed.checkedAt, Date.now());
  assert.equal(failed.lastCompleteAt, first.checkedAt);
  assert.deepEqual(failed.history.map(h => [h.alert.title, h.acquiredAt]).sort(),
    [['Acela cancelled', first.checkedAt], ['Station update', first.checkedAt]]);
  assert.deepEqual(await feed.fetchAmtrakAlerts(), []);
  t.mock.timers.tick(60_000);
  const status = await feed.fetchAmtrakStatus();
  assert.equal(status.operational, null);
  assert.equal(status.alertCount, 0);
  assert.equal(status.fetchedAt.getTime(), failed.checkedAt);
  assert.equal(feed.calls(), 4);
  assert.equal(feed.freshness().status, 'error');
  assert.equal(feed.freshness().lastUpdate?.getTime(), first.checkedAt);

  const partial = await feed.refresh(emptyAtom, 503);
  assert.deepEqual(partial.history.map(h => [h.alert.title, h.acquiredAt]), [['Station update', first.checkedAt]]);
  assert.equal(partial.lastCompleteAt, first.checkedAt);
  const recovered = await feed.refresh(emptyAtom, emptyRss);
  assert.equal(recovered.coverage, 'complete');
  assert.deepEqual(recovered.feeds, { atom: 'empty', rss: 'empty' });
  assert.deepEqual(recovered.current, []);
  assert.deepEqual(recovered.history, []);
  assert.equal(recovered.lastCompleteAt, Date.now());
  assert.equal((await feed.fetchAmtrakStatus()).operational, true);
  assert.equal(feed.freshness().lastUpdate?.getTime(), Date.now());
  assert.equal(feed.freshness().status, 'fresh');
  assert.equal(feed.freshness().lastBatchItemCount, 0);
  assert.equal(feed.calls(), 8);
});

test('valid alerts at the seven-day cutoff are filtered, distinct from an empty feed or invalid date', async (t) => {
  const old = cancellation.replace('</entry>', '<updated>2026-12-09T00:00:00Z</updated></entry>');
  const feed = await rail(t, old, emptyRss);
  const snapshot = await feed.fetchAmtrakSnapshot();
  assert.deepEqual(snapshot.feeds, { atom: 'filtered', rss: 'empty' });
  assert.equal(snapshot.coverage, 'complete');
  assert.deepEqual(snapshot.current, []);
});
