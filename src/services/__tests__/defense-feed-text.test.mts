import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { fetchAlliedMilitary } from '../allied-military.ts';
import { fetchCombatantCommands } from '../combatant-commands.ts';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function mockFeeds(t: TestContext, feeds: Record<string, string>) {
  const browser = new Window();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
    else Reflect.deleteProperty(globalThis, 'DOMParser');
    browser.close();
  });
  Object.assign(globalThis, { DOMParser: browser.DOMParser });
  const responses = new Map(Object.entries(feeds).map(([url, xml]) => [`/api/rss-proxy?url=${encodeURIComponent(url)}`, xml]));
  return t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    const xml = responses.get(String(input));
    return xml ? new Response(xml) : new Response(null, { status: 503 });
  });
}

test('allied feeds filter and classify cleaned RSS and Atom text before deduplicating titles', async t => {
  const requests = mockFeeds(t, {
    'https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=ministry-of-defence': `<feed>
      <entry><title>Air&lt;&gt;Force</title><updated>${daysAgo(2)}</updated>
        <summary>Exercise&lt;&lt;&gt;Pacific &amp;amp;lt;alias&amp;amp;gt; &amp;#039;wave&amp;#039; &lt;&lt;tail</summary><content>Attack</content></entry>
      <entry><title>Brief</title><summary>Na&lt;&gt;vy</summary></entry>
    </feed>`,
    'https://www.nato.int/cps/en/natolive/news_rss.htm': `<rss><channel>
      <item><title>Update&lt;b&gt;briefing</title><description>Navy&lt;&gt;mission&lt;i&gt;Europe</description><pubDate>${daysAgo(1)}</pubDate></item>
      <item><title>Navy stale</title><pubDate>${daysAgo(15)}</pubDate></item>
    </channel></rss>`,
    'https://www.canada.ca/en/department-national-defence/news.atom': `<feed>
      <entry><title>Note</title><published>${daysAgo(3)}</published><content>Air&lt;&gt;Force&lt;b&gt;contract</content></entry>
      <entry><title>AIR FORCE!</title><content>Navy</content></entry>
    </feed>`,
  });
  const items = await fetchAlliedMilitary();
  assert.deepEqual(items.map(({ country, title, description, category, severity, region }) =>
    [country, title, description, category, severity, region]), [
    ['NATO', 'Update briefing', 'Navy mission Europe', 'operation', 'medium', 'Europe'],
    ['UK', 'Air Force', "Exercise Pacific <alias> 'wave' <<tail", 'exercise', 'medium', 'Indo-Pacific'],
    ['Canada', 'Note', 'Air Force contract', 'procurement', 'low', 'Global'],
  ]);
  assert.equal(await fetchAlliedMilitary(), items);
  assert.equal(requests.mock.callCount(), 7);
});

test('combatant releases keep word boundaries when classifying and ranking RSS items', async t => {
  const requests = mockFeeds(t, {
    'https://www.defense.gov/DesktopModules/ArticleCS/RSS.ashx?ContentType=1&Site=945&max=25': `<rss><channel>
      <item><title>Training&lt;&gt;update</title><description>Str&lt;b&gt;ike&lt;&lt;&gt;Pacific &amp;quot;drill&amp;quot; &lt;&lt;tail</description></item>
      <item><title>Stale warning</title><pubDate>${daysAgo(8)}</pubDate></item>
    </channel></rss>`,
    'https://www.centcom.mil/DesktopModules/ArticleCS/RSS.ashx?ContentType=1&Site=822&max=25': `<rss><channel>
      <item><title>TRAINING UPDATE!</title><description>Strike</description></item>
      <item><title>Mission&lt;b&gt;report</title><description>Relief&lt;&gt;Jordan &amp;amp;lt;note&amp;amp;gt;</description><pubDate>${daysAgo(2)}</pubDate></item>
    </channel></rss>`,
  });
  const items = await fetchCombatantCommands();
  assert.deepEqual(items.map(({ command, title, description, category, severity, region }) =>
    [command, title, description, category, severity, region]), [
    ['CENTCOM', 'Mission report', 'Relief Jordan <note>', 'operation', 'high', 'Middle East'],
    ['DoD', 'Training update', 'Str ike Pacific "drill" <<tail', 'exercise', 'medium', 'Indo-Pacific'],
  ]);
  assert.equal(await fetchCombatantCommands(), items);
  assert.equal(requests.mock.callCount(), 9);
});
