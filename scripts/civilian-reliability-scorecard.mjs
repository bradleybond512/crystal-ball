// Offline report-only scaffold. There is deliberately no real-data input or runtime integration.
const AS_OF = '2026-12-28T00:00:00Z';
const SOURCE_BASELINE = '7c4ba59e8edc16218432ed1a149f50ba10a8d4d8';
const WEATHER = 'civilian_weather';
const METRICS = [
  ['weather_brier', WEATHER, 'independent_resolution', 'ratio', 'no_authorized_direct_outcomes'],
  ['weather_calibration_by_band', WEATHER, 'independent_resolution', 'ratio', 'no_authorized_band_evidence'],
  ['weather_alert_precision', WEATHER, 'independent_warning_review', 'ratio', 'no_independent_warning_cohort'],
  ['weather_alert_false_alert_rate', WEATHER, 'independent_warning_review', 'ratio', 'no_independent_warning_cohort'],
  ['weather_source_to_app_latency', WEATHER, 'source_to_app', 'milliseconds', 'no_observed_timestamp_pairs'],
  ['weather_app_to_os_ack_latency', WEATHER, 'app_to_os_ack', 'milliseconds', 'no_observed_timestamp_pairs'],
  ['weather_feed_health', WEATHER, 'scheduled_feed_observation', 'state_counts', 'no_scheduled_attempt_census'],
  ['environment_feed_health', 'environment', 'scheduled_feed_observation', 'state_counts', 'no_scheduled_attempt_census'],
  ['infrastructure_feed_health', 'public_infrastructure_feed_health', 'scheduled_feed_observation', 'state_counts', 'no_scheduled_attempt_census'],
  ['civilian_cluster_merge_split', WEATHER, null, 'state_counts', 'no_independent_cluster_labels'],
  ['civilian_truth_score', WEATHER, null, 'ratio', 'no_independent_truth_labels'],
];

export function createUnavailableScorecard() {
  return {
    schemaVersion: 1,
    reportType: 'civilian_reliability_scorecard',
    scope: ['civilian_weather', 'environment', 'public_infrastructure_feed_health'],
    evidenceMode: 'unavailable',
    updatedAt: AS_OF,
    window: { start: null, end: null },
    sourceCommit: SOURCE_BASELINE,
    methodologyVersion: 1,
    limitations: ['no_authorized_aggregate', 'no_empirical_sample', 'not_operational_assurance'],
    metrics: METRICS.map(([metricId, domain, , unit, reasonCode]) => ({
      metricId, domain, status: 'unavailable', numerator: null, denominator: null,
      n: null, value: null, unit, evidenceOrigin: 'none', coverage: null,
      reasonCode, period: { start: null, end: null },
    })),
  };
}

export function serializeScorecard() {
  return JSON.stringify(createUnavailableScorecard(), null, 2) + '\n';
}

// The following validator exists solely for synthetic aggregate contract tests.
// Its numeric floor deliberately belongs to fixtures, not a real cohort or privacy policy.
// This module does not calculate or change any production score.
const MAX_COUNT = 1_000_000;
const FIXTURE_MIN_N = 5;
const MAX_DURATION_MS = 86_400_000;
const QUALITY_COUNTS = ['direct', 'proxy', 'manual', 'llm', 'pending', 'expired'];
const ALERT_COUNTS = ['confirmed', 'verifiedNegative', 'proxy', 'dismissed'];
const LATENCY_COUNTS = ['paired', 'missing', 'invalid'];
const FEED_COUNTS = ['success', 'validEmpty', 'failure', 'cached', 'stale', 'partial', 'degraded', 'unconfigured', 'unknown'];

function requireFixture(condition) {
  if (!condition) throw new Error('Invalid synthetic scorecard fixture');
}
function exact(value, keys) {
  requireFixture(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
  const own = Reflect.ownKeys(value);
  requireFixture(own.length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
  requireFixture(keys.every((key) => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')));
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;
}
function bounded(value, max = 1) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
}
function day(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
    && value <= AS_OF.slice(0, 10);
}
function checkCounts(details, fields, observed) {
  requireFixture(fields.every((field) => count(details[field])));
  requireFixture(fields.reduce((sum, field) => sum + details[field], 0) === observed);
}
function checkValue(value, n, max = 1) {
  requireFixture(value === null || (n > 0 && bounded(value, max)));
}
function fixtureSummary(n, value, coverage, available = true) {
  if (!available || n === 0 || coverage.expected === null) {
    return { synthetic: true, status: 'fixture_unavailable', n, value: null };
  }
  if (n < FIXTURE_MIN_N || value === null) {
    return { synthetic: true, status: 'fixture_insufficient', n, value: null };
  }
  return { synthetic: true, status: 'fixture_eligible', n, value };
}
function quality(input) {
  const { details, metricId, n, coverage } = input;
  const band = metricId === 'weather_calibration_by_band';
  exact(details, [...QUALITY_COUNTS, 'value', ...(band ? ['lower', 'upper', 'observedPositive'] : [])]);
  checkCounts(details, QUALITY_COUNTS, coverage.observed);
  requireFixture(n === details.direct);
  checkValue(details.value, n);
  if (band) {
    requireFixture(bounded(details.lower) && bounded(details.upper) && details.lower < details.upper);
    requireFixture(count(details.observedPositive) && details.observedPositive <= n);
  }
  return fixtureSummary(n, details.value, coverage);
}
function warning(input) {
  const { details, n, coverage } = input;
  exact(details, [...ALERT_COUNTS, 'negativeCoverage', 'value']);
  checkCounts(details, ALERT_COUNTS, coverage.observed);
  requireFixture(n === details.confirmed + details.verifiedNegative);
  requireFixture(['complete', 'unknown'].includes(details.negativeCoverage));
  requireFixture(details.negativeCoverage === 'complete' || details.value === null);
  checkValue(details.value, n);
  return fixtureSummary(n, details.value, coverage, details.negativeCoverage === 'complete');
}
function latency(input) {
  const { details, n, coverage } = input;
  exact(details, [...LATENCY_COUNTS, 'durationMs']);
  checkCounts(details, LATENCY_COUNTS, coverage.observed);
  requireFixture(n === details.paired);
  checkValue(details.durationMs, n, MAX_DURATION_MS);
  return fixtureSummary(n, details.durationMs, coverage);
}
function feed(input) {
  const { details, n, coverage } = input;
  exact(details, FEED_COUNTS);
  checkCounts(details, FEED_COUNTS, coverage.observed);
  requireFixture(n === coverage.observed);
  const complete = coverage.expected === n && details.unconfigured === 0 && details.unknown === 0;
  if (!complete || n === 0) return { synthetic: true, status: 'fixture_unavailable', n, value: null };
  if (n < FIXTURE_MIN_N) return { synthetic: true, status: 'fixture_insufficient', n, value: null };
  // Counts only. Even complete synthetic counts are not a measured uptime rate.
  return { synthetic: true, status: 'fixture_eligible', n, value: null, feedStates: Object.fromEntries(FEED_COUNTS.map((field) => [field, details[field]])) };
}

export function validateSyntheticFixture(input) {
  exact(input, ['synthetic', 'metricId', 'domain', 'source', 'window', 'n', 'coverage', 'details']);
  requireFixture(input.synthetic === true);
  const metric = METRICS.find(([id]) => id === input.metricId);
  requireFixture(metric && metric[2] !== null && input.domain === metric[1] && input.source === metric[2]);
  exact(input.window, ['start', 'end']);
  requireFixture(day(input.window.start) && day(input.window.end) && input.window.start <= input.window.end);
  exact(input.coverage, ['observed', 'expected']);
  const { observed, expected } = input.coverage;
  requireFixture(count(input.n) && count(observed) && input.n <= observed);
  requireFixture(expected === null || (count(expected) && observed <= expected));
  switch (input.source) {
    case 'independent_resolution': { return quality(input); }
    case 'independent_warning_review': { return warning(input); }
    case 'source_to_app':
    case 'app_to_os_ack': { return latency(input); }
    case 'scheduled_feed_observation': { return feed(input); }
    default: { throw new Error('Invalid synthetic scorecard fixture'); }
  }
}
