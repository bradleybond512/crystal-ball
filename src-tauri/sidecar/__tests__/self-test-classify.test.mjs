/**
 * Tests for the diagnostics self-test classifier. The fan-out probe is
 * exercised end-to-end via the live server tests; here we lock the pure
 * verdict / summary helpers so future tweaks can't drift silently.
 */
import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  SELF_TEST_TARGETS,
  classifySelfTestResult,
  summarizeSelfTest,
} from '../local-api-server.mjs';

test('SELF_TEST_TARGETS exposes the spec-mandated ≥ 10 routes', () => {
  assert.ok(SELF_TEST_TARGETS.length >= 10, `expected ≥10 targets, got ${SELF_TEST_TARGETS.length}`);
});

test('SELF_TEST_TARGETS each define route / method / domain / timeoutMs', () => {
  for (const t of SELF_TEST_TARGETS) {
    assert.match(t.route, /^\/api\//);
    assert.equal(t.method, 'GET');
    assert.ok(t.domain.length > 0);
    assert.ok(t.timeoutMs > 0 && t.timeoutMs <= 10_000);
  }
});

test('classifySelfTestResult flags any error as fail', () => {
  assert.equal(classifySelfTestResult(0, 100, 'ECONNREFUSED'), 'fail');
  assert.equal(classifySelfTestResult(200, 100, 'timeout after 1500ms'), 'fail');
});

test('classifySelfTestResult flags 4xx/5xx responses as fail', () => {
  assert.equal(classifySelfTestResult(404, 100, null), 'fail');
  assert.equal(classifySelfTestResult(503, 100, null), 'fail');
});

test('classifySelfTestResult flags slow-but-2xx responses as degraded', () => {
  assert.equal(classifySelfTestResult(200, 6000, null), 'degraded');
  assert.equal(classifySelfTestResult(200, 3000, null), 'degraded');
});

test('classifySelfTestResult flags fast 2xx responses as ok', () => {
  assert.equal(classifySelfTestResult(200, 50, null), 'ok');
  assert.equal(classifySelfTestResult(204, 800, null), 'ok');
});

test('summarizeSelfTest rolls up per-verdict counts', () => {
  const results = [
    { verdict: 'ok' }, { verdict: 'ok' }, { verdict: 'degraded' },
    { verdict: 'fail' }, { verdict: 'fail' },
  ];
  assert.deepEqual(summarizeSelfTest(results), { total: 5, ok: 2, degraded: 1, fail: 2 });
});

test('summarizeSelfTest copes with an empty result set', () => {
  assert.deepEqual(summarizeSelfTest([]), { total: 0, ok: 0, degraded: 0, fail: 0 });
});

// Exercise the actual fan-out against a disposable loopback server, never a
// configured provider or the running application.
test('fan-out reports malformed, failed, stale and unobservable payloads truthfully', async (t) => {
  const { createServer } = await import('node:http');
  const { runSidecarSelfTest } = await import('../local-api-server.mjs');
  const now = new Date().toISOString();
  const fixtures = {
    '/api/health': { ok: true },
    '/api/spaceweather/status': { asOf: now, subfeeds: { xray: true, kp: false, cme: true } },
    '/api/spaceweather/alerts': { alerts: [], asOf: now },
    '/api/freight-stress': { components: [{ series: 'PPIACO', observationCount: 0, current: null, asOf: null }], overallScore: 0, asOf: null },
    '/api/dark-vessels': { events: [], sampleSize: 0, asOf: now },
    '/api/space-weather-feeds': { kp: null, wind: null, xray: null, alerts: null },
    '/api/donki-events': [],
    '/api/security/cves': { records: [], asOf: now, error: 'provider failed' },
    '/api/security/vulners': { records: [], asOf: '2000-01-01T00:00:00Z' },
    '/api/openphish-feed': [],
  };
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(fixtures[req.url.split('?')[0]]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { results } = await runSidecarSelfTest(server.address().port);
  assert.deepEqual(Object.fromEntries(results.map(r => [r.route.split('?')[0], r.verdict])), {
    '/api/health': 'degraded',
    '/api/spaceweather/status': 'degraded',
    '/api/spaceweather/alerts': 'degraded',
    '/api/freight-stress': 'degraded',
    '/api/dark-vessels': 'degraded',
    '/api/space-weather-feeds': 'fail',
    '/api/donki-events': 'degraded',
    '/api/security/cves': 'fail',
    '/api/security/vulners': 'degraded',
    '/api/openphish-feed': 'degraded',
  });
});

test('fan-out accepts legitimate quiet samples and rejects invalid JSON without echoing bodies', async (t) => {
  const { createServer } = await import('node:http');
  const { runSidecarSelfTest } = await import('../local-api-server.mjs');
  const now = new Date().toISOString();
  const fixtures = {
    '/api/health': { ok: true, authenticated: true, degraded: false, feeds: [] },
    '/api/spaceweather/status': { asOf: now, subfeeds: { xray: true, kp: true, cme: true }, geomag: { observedAt: now, kp: 0 }, xray: { peakAt: now, peakFlux: 1e-8 }, earthwardCmes: [] },
    '/api/spaceweather/alerts': { alerts: [], asOf: now },
    '/api/freight-stress': { components: [{ series: 'PPIACO', observationCount: 12, current: 100, asOf: now }], overallScore: 0, asOf: now },
    '/api/dark-vessels': { events: [], sampleSize: 100, asOf: now },
    '/api/space-weather-feeds': { kp: null, wind: null, xray: null, alerts: null },
    '/api/donki-events': [{ id: 'test', type: 'flare', startTime: now }],
    '/api/security/cves': { records: [], asOf: now },
    '/api/security/vulners': { records: [{ id: 'CVE-2026-0001', epssScore: 0 }], asOf: now },
    '/api/openphish-feed': [{ id: 'test', source: 'openphish', indicator: 'https://example.invalid', lastSeen: now }],
  };
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/spaceweather/alerts') res.end('<html>synthetic-private-body</html>');
    else res.end(JSON.stringify(fixtures[req.url.split('?')[0]]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { results } = await runSidecarSelfTest(server.address().port);
  assert.deepEqual(Object.fromEntries(results.map(r => [r.route.split('?')[0], r.verdict])), {
    '/api/health': 'ok', '/api/spaceweather/status': 'ok', '/api/spaceweather/alerts': 'fail',
    '/api/freight-stress': 'ok', '/api/dark-vessels': 'ok', '/api/space-weather-feeds': 'fail',
    '/api/donki-events': 'ok', '/api/security/cves': 'ok', '/api/security/vulners': 'ok', '/api/openphish-feed': 'ok',
  });
  assert.equal(results.find(r => r.route === '/api/spaceweather/alerts').error, 'Invalid JSON route response');
  assert.ok(!JSON.stringify(results).includes('synthetic-private-body'));
});
