import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createUnavailableScorecard, serializeScorecard, validateSyntheticFixture } from '../scripts/civilian-reliability-scorecard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = (metricId = 'weather_brier', domain = 'civilian_weather', source = 'independent_resolution', details = { direct: 10, proxy: 3, manual: 2, llm: 1, pending: 1, expired: 1, value: 0.41 }) => ({
  synthetic: true, metricId, domain, source, window: { start: '2026-01-01', end: '2026-01-31' },
  n: 10, coverage: { observed: 18, expected: 18 }, details,
});
const eligible = (input) => assert.equal(validateSyntheticFixture(input).status, 'fixture_eligible');
const rejected = (input) => assert.throws(() => validateSyntheticFixture(input), { message: 'Invalid synthetic scorecard fixture' });

test('public artifact is deterministic, unavailable-only and contains every required metric', () => {
  const a = createUnavailableScorecard();
  assert.equal(a.evidenceMode, 'unavailable');
  const generator = readFileSync(new URL('../scripts/civilian-reliability-scorecard.mjs', import.meta.url), 'utf8');
  // A static tripwire, not proof of network isolation.
  assert.doesNotMatch(generator, /\b(?:import|require|fetch|process|XMLHttpRequest|WebSocket|globalThis)\b|node:/);
  assert.deepEqual(a.window, { start: null, end: null });
  assert.deepEqual(a.metrics.map((row) => row.metricId), ['weather_brier', 'weather_calibration_by_band', 'weather_alert_precision', 'weather_alert_false_alert_rate', 'weather_source_to_app_latency', 'weather_app_to_os_ack_latency', 'weather_feed_health', 'environment_feed_health', 'infrastructure_feed_health', 'civilian_cluster_merge_split', 'civilian_truth_score']);
  for (const row of a.metrics) {
    assert.equal(row.status, 'unavailable');
    for (const key of ['n', 'value', 'numerator', 'denominator', 'coverage']) assert.equal(row[key], null, row.metricId + ':' + key);
    assert.deepEqual(row.period, { start: null, end: null });
    assert.equal(row.evidenceOrigin, 'none');
    assert.ok(row.reasonCode);
  }
  assert.equal(a.updatedAt, '2026-12-28T00:00:00Z');
  assert.equal(a.sourceCommit.length, 40);
  assert.equal(serializeScorecard(), serializeScorecard());
  assert.equal(serializeScorecard(), readFileSync(new URL('../docs/validation/civilian-reliability-scorecard.json', import.meta.url), 'utf8'));
});

test('offline CLI checks generated report and rejects input arguments without echoing data', () => {
  const args = ['scripts/generate-civilian-reliability-scorecard.mjs'];
  assert.match(execFileSync(process.execPath, [...args, '--check'], { cwd: root, encoding: 'utf8' }), /matches/);
  const invalid = spawnSync(process.execPath, [...args, '--input', 'secret-canary://private'], { cwd: root, encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /secret-canary|private/);
  assert.equal(readFileSync(new URL('../docs/validation/civilian-reliability-scorecard.json', import.meta.url), 'utf8'), serializeScorecard());
});

test('synthetic independently resolved cohort excludes proxy, manual, LLM and unresolved outcomes', () => {
  eligible(fixture());
  rejected({ ...fixture(), n: 18 });
  rejected({ ...fixture(), source: 'proxy' });
  rejected({ ...fixture(), domain: 'unknown' });
  const empty = fixture(); empty.n = 0; empty.details.direct = 0; empty.details.value = null; empty.coverage.observed = 8;
  assert.equal(validateSyntheticFixture(empty).status, 'fixture_unavailable');
  rejected({ ...empty, details: { ...empty.details, value: 0 } });
  const small = fixture(); small.n = 1; small.details.direct = 1; small.coverage.observed = 9;
  const result = validateSyntheticFixture(small);
  assert.equal(result.status, 'fixture_insufficient');
  assert.equal(result.value, null);
  const edge = fixture(); edge.n = 5; edge.details.direct = 5; edge.coverage.observed = 13;
  eligible(edge);
  edge.n = 4; edge.details.direct = 4; edge.coverage.observed = 12;
  assert.equal(validateSyntheticFixture(edge).status, 'fixture_insufficient');
});

test('probability-band evidence has explicit bounds and n, not scalar aggregate bias', () => {
  const input = fixture('weather_calibration_by_band', 'civilian_weather', 'independent_resolution', { ...fixture().details, lower: 0.8, upper: 1, observedPositive: 5, value: 0.4 });
  eligible(input);
  rejected({ ...input, details: { ...input.details, lower: 1, upper: 0.8 } });
  rejected({ ...input, details: { ...input.details, observedPositive: 11 } });
  rejected({ ...input, details: fixture().details });
  // Synthetic cancellation example only: aggregate mean bias is zero yet band errors are 0.4.
  const examples = [[0.9, 1], [0.9, 0], [0.1, 1], [0.1, 0]];
  const mean = (rows, i) => rows.reduce((sum, row) => sum + row[i], 0) / rows.length;
  assert.equal(mean(examples, 0), mean(examples, 1));
  assert.ok(Math.abs(Math.abs(mean(examples.slice(0, 2), 0) - mean(examples.slice(0, 2), 1)) - 0.4) < 1e-12);
  assert.ok(Math.abs(Math.abs(mean(examples.slice(2), 0) - mean(examples.slice(2), 1)) - 0.4) < 1e-12);
});

test('alert evidence requires independently verified negatives, not dismissals or proxy absence', () => {
  const input = fixture('weather_alert_precision', 'civilian_weather', 'independent_warning_review', { confirmed: 8, verifiedNegative: 2, proxy: 3, dismissed: 5, negativeCoverage: 'complete', value: 0.8 });
  eligible(input);
  rejected({ ...input, n: 15 });
  const unknown = { ...input, details: { ...input.details, negativeCoverage: 'unknown', value: null } };
  assert.equal(validateSyntheticFixture(unknown).status, 'fixture_unavailable');
  rejected({ ...unknown, details: { ...unknown.details, value: 0 } });
});

test('separate latency stages require matching provenance and nonnegative observed durations', () => {
  const input = fixture('weather_source_to_app_latency', 'civilian_weather', 'source_to_app', { paired: 10, missing: 7, invalid: 1, durationMs: 500 });
  eligible(input);
  rejected({ ...input, source: 'app_to_os_ack' });
  rejected({ ...input, details: { ...input.details, durationMs: -1 } });
  rejected({ ...input, details: { ...input.details, durationMs: 86_400_001 } });
  eligible({ ...input, metricId: 'weather_app_to_os_ack_latency', source: 'app_to_os_ack' });
});

test('feed observation states remain distinct and incomplete cadence is not uptime', () => {
  const input = fixture('infrastructure_feed_health', 'public_infrastructure_feed_health', 'scheduled_feed_observation', { success: 2, validEmpty: 1, failure: 1, cached: 1, stale: 1, partial: 1, degraded: 1, unconfigured: 1, unknown: 1 });
  input.coverage = { observed: 10, expected: 10 };
  assert.equal(validateSyntheticFixture(input).status, 'fixture_unavailable');
  const counted = { ...input, details: { ...input.details, success: 4, unconfigured: 0, unknown: 0 } };
  eligible(counted);
  assert.deepEqual(validateSyntheticFixture(counted).feedStates, counted.details);
  assert.equal(validateSyntheticFixture({ ...counted, coverage: { observed: 10, expected: null } }).status, 'fixture_unavailable');
  assert.equal(validateSyntheticFixture({ ...counted, coverage: { observed: 10, expected: 12 } }).status, 'fixture_unavailable');
  rejected({ ...counted, details: { ...counted.details, success: 5 } });
});

test('strict synthetic schema rejects private or arbitrary input without echoing rejected values', () => {
  const original = fixture();
  for (const candidate of [
    { ...original, synthetic: false }, { ...original, metricId: 'civilian_truth_score' }, { ...original, n: -1 }, { ...original, n: 1.5 }, { ...original, n: Number.MAX_SAFE_INTEGER },
    { ...original, notes: 'secret-canary' }, { ...original, details: { ...original.details, eventId: 'secret-canary' } }, { ...original, coverage: { observed: 18, expected: 18, latitude: 1 } },
    { ...original, details: { ...original.details, value: Infinity } }, { ...original, details: { ...original.details, value: 'https://secret-canary' } },
    { ...original, window: { start: '2026-02-30', end: '2026-03-04' } }, { ...original, window: { start: '2026-02-01', end: '2026-01-01' } },
    { ...original, window: { start: '2026-12-29', end: '2027-01-01' } }, { ...original, coverage: { observed: 18, expected: 17 } },
    { ...original, source: 'https://secret-canary' }, { ...original, domain: 'civilian_weather,other' }, { ...original, domain: 'environment' }, { ...original, coverage: undefined },
    { ...original, n: 19 }, { ...original, details: { ...original.details, value: 1.1 } },
  ]) rejected(candidate);
  for (const key of ['domain', 'source', 'coverage']) {
    const omitted = { ...original }; delete omitted[key]; rejected(omitted);
  }
  rejected({ ...original, [Symbol('unexpected')]: true });
  rejected(Object.defineProperty({ ...original }, 'details', { get() { throw new Error('must not execute'); } }));
});

test('disposable CLI rejects drift and symlink paths, regenerates known file and never follows canary', () => {
  const temp = mkdtempSync(join(tmpdir(), 'cb-scorecard-test-'));
  try {
    mkdirSync(join(temp, 'scripts'));
    mkdirSync(join(temp, 'docs', 'validation'), { recursive: true });
    for (const script of ['civilian-reliability-scorecard.mjs', 'generate-civilian-reliability-scorecard.mjs']) {
      copyFileSync(join(root, 'scripts', script), join(temp, 'scripts', script));
    }
    const run = (mode) => spawnSync(process.execPath, ['scripts/generate-civilian-reliability-scorecard.mjs', mode], { cwd: temp, encoding: 'utf8' });
    const output = join(temp, 'docs', 'validation', 'civilian-reliability-scorecard.json');
    const canary = join(temp, 'canary');
    assert.equal(run('--check').status, 1);
    assert.equal(run('--write').status, 0);
    assert.equal(run('--check').status, 0);
    assert.equal(readFileSync(output, 'utf8'), serializeScorecard());
    writeFileSync(output, '{}');
    assert.equal(run('--check').status, 1);
    assert.equal(run('--write').status, 0);
    unlinkSync(output);
    writeFileSync(canary, 'protected fixture');
    symlinkSync(canary, output);
    assert.equal(run('--write').status, 1);
    assert.equal(run('--check').status, 1);
    assert.equal(readFileSync(canary, 'utf8'), 'protected fixture');
    unlinkSync(output);
    linkSync(canary, output);
    assert.equal(run('--write').status, 1);
    assert.equal(run('--check').status, 1);
    assert.equal(readFileSync(canary, 'utf8'), 'protected fixture');
    unlinkSync(output);
    writeFileSync(output, 'x'.repeat(64 * 1024 + 1));
    assert.equal(run('--check').status, 1);
    assert.equal(run('--write').status, 1);
    unlinkSync(output);
    rmSync(join(temp, 'docs', 'validation'), { recursive: true });
    const external = join(temp, 'other');
    mkdirSync(external);
    symlinkSync(external, join(temp, 'docs', 'validation'));
    assert.equal(run('--write').status, 1);
    assert.equal(run('--check').status, 1);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('synthetic mutation certificate has real red counts, applied diffs and matching restoration hashes', () => {
  const report = JSON.parse(readFileSync(new URL('../docs/validation/ACC705-MUTATIONS.json', import.meta.url), 'utf8'));
  assert.equal(report.synthetic, true);
  assert.match(report.codeSha, /^[0-9a-f]{40}$/);
  assert.match(report.testSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(report.baseline, report.restored);
  assert.equal(report.baseline[1], 0);
  assert.ok(report.mutations.length >= 17);
  assert.equal(new Set(report.mutations.map((row) => row.mutation)).size, report.mutations.length);
  for (const row of report.mutations) {
    assert.ok(row.fail > 0);
    assert.equal(row.pass + row.fail, report.baseline[0]);
    assert.match(row.originalSha256, /^[0-9a-f]{64}$/);
    assert.equal(row.originalSha256, row.restoredSha256);
    assert.match(row.appliedDiff, /^diff --git /);
    assert.ok(row.failedAssertions.some((line) => line.startsWith('not ok ')));
  }
});
