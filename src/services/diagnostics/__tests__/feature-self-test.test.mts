import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFeatureCatalog } from '../feature-health-registry.ts';
import { runFeatureSelfTest, type FeatureSelfTestSnapshot } from '../feature-self-test.ts';
import type { HealthStatus } from '../system-health-types.ts';

const NOW = 1_800_000_000_000;
const catalog = defaultFeatureCatalog();
const statusMap = (...ids: string[]) => new Map(ids.map(id => [id, 'healthy' as HealthStatus]));
function snapshot(overrides: Partial<FeatureSelfTestSnapshot> = {}): FeatureSelfTestSnapshot {
  return {
    capturedAt: NOW,
    featureStatuses: statusMap('weather_warning', 'adsb_aggregation'),
    context: {
      panelStatuses: statusMap('nws-alerts', 'personal-storm-mode', 'flights'),
      serviceStatuses: statusMap('weather-warning-router', 'nws-polygon-match', 'adsb-merge'),
      sourceStatuses: statusMap('weather', 'flights'),
      providerStatuses: statusMap('nws-alerts', 'opensky', 'adsbexchange'),
    },
    ...overrides,
  };
}

test('selects one registered feature and reports each dependency, deterministically offline', async () => {
  const input = snapshot();
  const first = await runFeatureSelfTest('weather_warning', catalog, input, NOW);
  assert.equal(first.status, 'pass');
  assert.deepEqual(first.results.map(r => r.id), [
    'snapshot', 'feature:weather_warning', 'panel:nws-alerts', 'panel:personal-storm-mode',
    'service:weather-warning-router', 'service:nws-polygon-match', 'source:weather', 'provider:nws-alerts',
  ]);
  assert.equal(first.generatedAt, NOW);
  assert.equal(first.totalDurationMs, 0);
  assert.deepEqual(await runFeatureSelfTest('weather_warning', catalog, input, NOW), first);
});

test('missing and stale dependencies never read green; a failed dependency remains visible even when feature is healthy', async () => {
  const input = snapshot({ context: {
    panelStatuses: new Map([['nws-alerts', 'healthy'], ['personal-storm-mode', 'stale']]),
    serviceStatuses: new Map([['weather-warning-router', 'failing']]),
    sourceStatuses: new Map([['weather', 'unknown']]),
    providerStatuses: new Map([['nws-alerts', 'blind']]),
  } });
  const report = await runFeatureSelfTest('weather_warning', catalog, input, NOW);
  assert.equal(report.status, 'fail');
  const codes = Object.fromEntries(report.results.map(r => [r.id, [r.status, r.detail?.reasonCode]]));
  assert.deepEqual(codes['panel:personal-storm-mode'], ['warn', 'stale']);
  assert.deepEqual(codes['service:nws-polygon-match'], ['warn', 'missing']);
  assert.deepEqual(codes['service:weather-warning-router'], ['fail', 'failing']);
  assert.deepEqual(codes['source:weather'], ['warn', 'unknown']);
  assert.deepEqual(codes['provider:nws-alerts'], ['fail', 'blind']);
});

test('unknown selector fails without echoing it or reading unrelated snapshot values', async () => {
  const report = await runFeatureSelfTest('unknown-secret-canary', catalog, snapshot(), NOW);
  assert.equal(report.status, 'fail');
  assert.equal(report.results[0]?.detail?.reasonCode, 'unknown_feature');
  assert.ok(!JSON.stringify(report).includes('unknown-secret-canary'));
});

test('invalid or expired snapshot blocks dependency evaluation and cannot pass', async () => {
  for (const capturedAt of [NOW - 180_001, NOW + 1, Number.NaN]) {
    const report = await runFeatureSelfTest('weather_warning', catalog, snapshot({ capturedAt }), NOW);
    assert.equal(report.status, 'warn');
    assert.equal(report.results.length, 1);
    assert.equal(report.results[0]?.id, 'snapshot');
    assert.equal(report.results[0]?.detail?.reasonCode, Number.isFinite(capturedAt) && capturedAt <= NOW ? 'snapshot_stale' : 'snapshot_invalid');
  }
});

test('missing local feature state and empty dependency scope do not imply health', async () => {
  const def = { ...catalog[0]!, dependencies: { panels: [], services: [], sources: [], providers: [] } };
  const report = await runFeatureSelfTest(def.featureId, [def], snapshot({ featureStatuses: new Map() }), NOW);
  assert.equal(report.status, 'warn');
  assert.deepEqual(report.results.map(row => row.detail?.reasonCode), ['snapshot_fresh', 'missing', 'no_dependencies']);
});

test('duplicate dependencies do not inflate coverage and oversized scope fails rather than truncates', async () => {
  const duplicate = { ...catalog[0]!, dependencies: { panels: ['nws-alerts', 'nws-alerts'], services: [], sources: [], providers: [] } };
  let report = await runFeatureSelfTest(duplicate.featureId, [duplicate], snapshot(), NOW);
  assert.equal(report.results.filter(r => r.id === 'panel:nws-alerts').length, 1);
  const large = { ...duplicate, dependencies: { ...duplicate.dependencies, panels: Array.from({ length: 101 }, (_, i) => `panel-${i}`) } };
  report = await runFeatureSelfTest(large.featureId, [large], snapshot(), NOW);
  assert.equal(report.status, 'fail');
  assert.equal(report.results.at(-1)?.detail?.reasonCode, 'scope_too_large');
  assert.ok(report.results.length <= 2);
});
