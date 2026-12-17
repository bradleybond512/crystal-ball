import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';

const service = new URL('../reliefweb.ts', import.meta.url).href;
const flags = 'data:text/javascript,export let enabled=true;export function setEnabled(value){enabled=value}export const isFeatureAvailable=id=>enabled&&id==="reliefwebCrises"';
const hook = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL === service && id === '@/services/runtime-config') return { shortCircuit: true, url: flags };
    return next(id, context);
  },
});
const { fetchReliefWebCrises } = await import('../reliefweb.ts');
hook.deregister();
const { setEnabled } = await import(flags);

const desktop = {
  id: '1', title: 'Situation report', date: '2026-12-15T10:00:00Z',
  country: 'Primary', countries: ['Other', 'Primary'], source: 'Agency',
  url: 'https://example.org/report?x=1&y=2', format: 'Update', themes: ['Health'], summary: 'Brief',
};
const web = {
  id: '2', title: 'Web report', date: desktop.date, countries: ['First', 'Second'],
  source: 'Service', link: 'https://example.org/web', themes: ['Food'], body: 'Web summary',
};

function mockResponse(t: TestContext, payload: unknown) {
  return t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
}

test('ReliefWeb preserves desktop fields and primary country independently of country order', async t => {
  const requests = mockResponse(t, [desktop]);
  assert.deepEqual(await fetchReliefWebCrises(), [desktop]);
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(requests.mock.calls[0]?.arguments[0], '/api/reliefweb-crises');
});

test('ReliefWeb maps web reports to panel fields without mixing response shapes', async t => {
  const requests = mockResponse(t, { reports: [web], count: 1 });
  const expected = {
    id: web.id, title: web.title, date: web.date, countries: web.countries, country: 'First',
    source: web.source, url: web.link, format: null, themes: web.themes, summary: web.body,
  };
  assert.deepEqual(await fetchReliefWebCrises(), [expected]);
  const link = '\nhttps://example.org/report';
  const report = { ...web, link, url: desktop.url, summary: desktop.summary, country: desktop.country };
  requests.mock.mockImplementation(async () => Response.json({ degraded: false, reports: [report] }));
  assert.deepEqual(await fetchReliefWebCrises(), [{ ...expected, url: link }], 'preserve raw links for the panel guard');
});

test('ReliefWeb drops unusable rows and keeps malformed optional values out of panel fields', async t => {
  const invalid = [null, [], false, 'item', {}, { title: 1 }, { title: ' \n ' }];
  const malformed = {
    id: 3, title: 'Still usable', country: {}, countries: 'Region', date: [], source: false,
    url: {}, summary: ['bad'], format: ' ', themes: ['Health', null, ' ', 123],
  };
  const requests = mockResponse(t, [...invalid, malformed, desktop]);
  assert.deepEqual(await fetchReliefWebCrises(), [{
    id: null, title: malformed.title, country: null, countries: [], date: null, source: null,
    url: null, summary: null, format: null, themes: ['Health'],
  }, desktop]);
  requests.mock.mockImplementation(async () => Response.json({ reports: [...invalid, {
    title: web.title, countries: [], link: ['bad'], body: {}, themes: null,
  }] }));
  assert.deepEqual(await fetchReliefWebCrises(), [{
    id: null, title: web.title, country: null, countries: [], date: null, source: null,
    url: null, summary: null, format: null, themes: [],
  }]);
});

test('ReliefWeb rejects degraded or unknown envelopes even when they contain usable rows', async t => {
  const requests = mockResponse(t, null);
  for (const invalid of [null, {}, { data: [web] }, { reports: web }, { reports: [web], degraded: true },
    { reports: [web], degraded: 'false' }, { reports: [web], degraded: null }]) {
    requests.mock.mockImplementation(async () => Response.json(invalid));
    assert.deepEqual(await fetchReliefWebCrises(), [], JSON.stringify(invalid));
  }
});

test('ReliefWeb avoids disabled requests and returns empty results on failures', async t => {
  const requests = mockResponse(t, [desktop]);
  setEnabled(false);
  try {
    assert.deepEqual(await fetchReliefWebCrises(), []);
    assert.equal(requests.mock.callCount(), 0);
  } finally {
    setEnabled(true);
  }
  requests.mock.mockImplementation(async () => Response.json([desktop], { status: 503 }));
  assert.deepEqual(await fetchReliefWebCrises(), []);
  requests.mock.mockImplementation(async () => new Response('invalid JSON'));
  assert.deepEqual(await fetchReliefWebCrises(), []);
  requests.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.deepEqual(await fetchReliefWebCrises(), []);
  assert.equal(requests.mock.callCount(), 3);
});
