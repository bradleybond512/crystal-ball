import { utcWeekStart, validateWeeklyEvaluationReport } from '../tools/mcp-server/weekly-evaluation-report.mjs';

const DAY = 24 * 60 * 60_000;
const WEEK = 7 * DAY;
const CADENCE = 15 * 60_000;
const WINDOW_WEEKS = 5;

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime());
}

function nonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function cohortKeys(rows, weekly) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const keys = new Set();
  for (const row of rows) {
    const fields = [row?.forecaster, row?.domain, row?.horizon, row?.modelVersion];
    if (!fields.every(field => nonblank(field)) || (weekly && row.continuous !== true)) return null;
    keys.add(JSON.stringify(fields));
  }
  return keys.size === rows.length ? keys : null;
}

function completeCoverage(report, maxGap) {
  const { weekStart, weekEnd } = report.period;
  const { observations, fresh, stale, unavailable, firstObservedAt, lastObservedAt } = report.coverage;
  return report.availability === 'complete'
    && report.limitations.every(code => ['no_rejection_ledger', 'roadmap_metadata_unavailable', 'catchup_truncated'].includes(code))
    && observations >= WEEK / CADENCE && fresh === observations && stale === 0 && unavailable === 0
    && firstObservedAt !== null && firstObservedAt >= weekStart && firstObservedAt <= weekStart + CADENCE
    && lastObservedAt !== null && lastObservedAt >= weekEnd - CADENCE && lastObservedAt < weekEnd
    && Number.isSafeInteger(maxGap) && maxGap <= 2 * CADENCE
    && maxGap * (observations - 1) >= lastObservedAt - firstObservedAt;
}

function completeResolverDays(days, start) {
  if (!Array.isArray(days) || days.length !== 7) return false;
  const expected = new Set(Array.from({ length: 7 }, (_, i) => start + i * DAY));
  for (const day of days) {
    if (!expected.delete(day?.dayStart) || day.complete !== true || day.maxOverdue !== 0) return false;
  }
  return true;
}

function checkIdentity(week, manifest, cohorts, gaps) {
  if (week.installedEvaluationRevision !== manifest?.installedEvaluationRevision) gaps.add('evaluation_revision');
  if (week.policyVersion !== manifest?.policyVersion) gaps.add('policy_version');
  const observed = cohortKeys(week.cohorts, true);
  if (!observed || observed.size !== cohorts?.size || [...observed].some(key => !cohorts.has(key))) {
    gaps.add('cohort_continuity');
  }
}

function consistentPredictions(report, resolverStart) {
  const { availability, endOfWeek, changeDuringWeek } = report.predictions;
  if (availability !== 'available' || !endOfWeek || !changeDuringWeek) return false;
  const last = endOfWeek.overduePending;
  const first = last - changeDuringWeek.overduePending;
  if (last > endOfWeek.pending || first < 0 || first > endOfWeek.pending - changeDuringWeek.pending) return false;
  // During a midweek assessment the first observation can precede the seven-day window.
  return (report.coverage.lastObservedAt < resolverStart || last === 0)
    && (report.coverage.firstObservedAt < resolverStart || first === 0);
}

function checkWeeks(weeks, { start, asOf, resolverStart, manifest, cohorts }, gaps) {
  if (!Array.isArray(weeks) || weeks.length !== WINDOW_WEEKS) {
    gaps.add('weekly_window');
    return;
  }
  const expected = new Set(Array.from({ length: WINDOW_WEEKS }, (_, i) => start + i * WEEK));
  for (const week of weeks) {
    const report = week?.report;
    if (!validateWeeklyEvaluationReport(report)) {
      gaps.add('invalid_report');
      continue;
    }
    const { weekStart, weekEnd } = report.period;
    if (!expected.delete(weekStart)) gaps.add('weekly_window');
    if (report.generatedAt < weekEnd || report.generatedAt > asOf) gaps.add('report_time');
    if (!completeCoverage(report, week.maxObservationGapMs)) gaps.add('weekly_coverage');
    if (!consistentPredictions(report, resolverStart)) gaps.add('resolver_report');
    checkIdentity(week, manifest, cohorts, gaps);
  }
}

// Synthetic evidence only. An empty list cannot authorize collection or sign off production proof.
export function readinessGaps(input) {
  if (!timestamp(input?.asOf)) return ['assessment_time'];
  const { asOf, mergeAt, authorizedAt, manifest, weeks, resolverDays } = input;
  const end = utcWeekStart(asOf);
  const start = end - WINDOW_WEEKS * WEEK;
  const resolverStart = asOf - asOf % DAY - WEEK;
  const gaps = new Set();
  if (!timestamp(mergeAt) || mergeAt > start) gaps.add('merge_time');
  if (!timestamp(authorizedAt) || authorizedAt > start) gaps.add('collection_start');
  if (manifest?.proofWindowEligible !== true || !timestamp(manifest.recordedAt) || manifest.recordedAt > start) {
    gaps.add('eligible_manifest');
  }
  if (typeof manifest?.installedEvaluationRevision !== 'string'
    || !/^[a-f0-9]{40}$/.test(manifest.installedEvaluationRevision)) gaps.add('evaluation_revision');
  if (!nonblank(manifest?.policyVersion)) gaps.add('policy_version');
  const cohorts = cohortKeys(manifest?.cohorts, false);
  if (!cohorts) gaps.add('manifest_cohorts');
  if (!completeResolverDays(resolverDays, resolverStart)) gaps.add('resolver_days');

  checkWeeks(weeks, { start, asOf, resolverStart, manifest, cohorts }, gaps);
  return [...gaps];
}
