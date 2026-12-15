import assert from 'node:assert/strict';
import test from 'node:test';
import { readinessGaps } from '../scripts/acc703-readiness.mjs';
import { makeEvidence } from './fixtures/acc703-evidence.mjs';

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

function expectGap(evidence, code) {
  const gaps = readinessGaps(evidence);
  assert.ok(Array.isArray(gaps) && gaps.length > 0, 'expected at least one missing-evidence reason');
  assert.ok(gaps.includes(code), `expected ${code}, got ${gaps.join(', ')}`);
  for (const gap of gaps) assert.ok(typeof gap === 'string' && gap.trim().length > 0);
}

test('the five latest closed UTC weeks qualify at the inclusive calendar and cadence boundaries', () => {
  const evidence = makeEvidence();
  const start = evidence.weeks[0].report.period.weekStart;
  evidence.mergeAt = start;
  evidence.authorizedAt = start;
  evidence.manifest.recordedAt = start;
  const week = evidence.weeks[2];
  week.report.coverage.firstObservedAt = start + 2 * WEEK + 15 * MINUTE;
  week.report.coverage.lastObservedAt = start + 3 * WEEK - 15 * MINUTE;
  week.maxObservationGapMs = 30 * MINUTE;
  assert.deepEqual(readinessGaps(evidence), []);
  week.report.coverage.observations++;
  week.report.coverage.fresh++;
  evidence.asOf += 12 * 60 * MINUTE;
  assert.deepEqual(readinessGaps(evidence), []);
});

for (const [field, code] of [
  ['mergeAt', 'merge_time'],
  ['authorizedAt', 'collection_start'],
  ['recordedAt', 'eligible_manifest'],
]) {
  test(`a week starting even one millisecond before ${field} cannot count`, () => {
    const evidence = makeEvidence();
    const record = field === 'recordedAt' ? evidence.manifest : evidence;
    record[field] = evidence.weeks[0].report.period.weekStart + 1;
    expectGap(evidence, code);
    delete record[field];
    expectGap(evidence, code);
  });
}

test('five previously complete weeks expire at the next Monday even with up-to-date resolver days', () => {
  const evidence = makeEvidence();
  evidence.asOf += WEEK;
  for (const day of evidence.resolverDays) day.dayStart += WEEK;
  expectGap(evidence, 'weekly_window');
});

test('an absent or invalid assessment timestamp never defaults to the current clock', () => {
  for (const asOf of [undefined, '2027-01-25', NaN, Number.MAX_SAFE_INTEGER]) {
    expectGap({ ...makeEvidence(), asOf }, 'assessment_time');
  }
});

test('an unfinished week cannot be counted at assessment', () => {
  const evidence = makeEvidence();
  evidence.asOf -= 1;
  expectGap(evidence, 'weekly_window');
});

test('missing or duplicate intervals break continuity', () => {
  const missing = makeEvidence();
  missing.weeks.splice(2, 1);
  expectGap(missing, 'weekly_window');
  const duplicate = makeEvidence();
  duplicate.weeks[2] = structuredClone(duplicate.weeks[1]);
  expectGap(duplicate, 'weekly_window');
});

for (const [reason, change, code = 'weekly_coverage'] of [
  ['a contradictory partial week', (r) => { r.limitations.push('partial_week'); }],
  ['missing final predictions', (r) => { r.predictions.endOfWeek = null; }, 'resolver_report'],
  ['missing prediction changes', (r) => { r.predictions.changeDuringWeek = null; }, 'resolver_report'],
  ['unavailable predictions', (r) => { r.predictions.availability = 'unavailable'; }, 'resolver_report'],
  ['more overdue than pending', (r) => {
    r.predictions.endOfWeek.overduePending = 3;
    r.predictions.changeDuringWeek.overduePending = 3;
  }, 'resolver_report'],
  ['an implied negative overdue count', (r) => { r.predictions.changeDuringWeek.overduePending = 1; }, 'resolver_report'],
  ['an impossible starting backlog', (r) => { r.predictions.changeDuringWeek.overduePending = -3; }, 'resolver_report'],
  ['partial report with complete period', (r) => { r.availability = 'partial'; }],
  ['malformed report outside the coverage fields', (r) => { delete r.drift; }, 'invalid_report'],
  ['1009 observations above the compiler limit', (r) => { r.coverage.fresh = r.coverage.observations = 1009; }, 'invalid_report'],
  ['premature generation', (r) => { r.generatedAt = r.period.weekEnd - 1; }, 'report_time'],
  ['future generation', (r, e) => { r.generatedAt = e.asOf + 1; }, 'report_time'],
  ['671 fresh observations', (r) => { r.coverage.fresh = r.coverage.observations = 671; }],
  ['one stale observation', (r) => { r.coverage.fresh--; r.coverage.stale++; }],
  ['one unavailable observation', (r) => { r.coverage.fresh--; r.coverage.unavailable++; }],
  ['missing last timestamp', (r) => { r.coverage.lastObservedAt = null; }],
  ['missing first timestamp', (r) => { r.coverage.firstObservedAt = null; }],
  ['first observation too late', (r) => { r.coverage.firstObservedAt = r.period.weekStart + 15 * MINUTE + 1; }],
  ['last observation too early', (r) => { r.coverage.lastObservedAt = r.period.weekEnd - 15 * MINUTE - 1; }],
  ['observation before week', (r) => { r.coverage.firstObservedAt = r.period.weekStart - 1; }],
  ['observation in next week', (r) => { r.coverage.lastObservedAt = r.period.weekEnd; }],
]) {
  test(`an interior week cannot hide ${reason}`, () => {
    const evidence = makeEvidence();
    evidence.weeks[2].maxObservationGapMs = 30 * MINUTE;
    change(evidence.weeks[2].report, evidence);
    expectGap(evidence, code);
  });
}

test('a complete report still needs bounded evidence for the longest observation gap', () => {
  for (const gap of [undefined, null, -1, 0, 15 * MINUTE - 1, 30 * MINUTE + 1]) {
    const evidence = makeEvidence();
    evidence.weeks[2].maxObservationGapMs = gap;
    expectGap(evidence, 'weekly_coverage');
  }
});
