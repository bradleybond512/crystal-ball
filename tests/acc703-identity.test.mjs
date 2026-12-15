import assert from 'node:assert/strict';
import test from 'node:test';
import { readinessGaps } from '../scripts/acc703-readiness.mjs';
import { makeEvidence } from './fixtures/acc703-evidence.mjs';

function expectGap(change) {
  const evidence = makeEvidence();
  change(evidence);
  const gaps = readinessGaps(evidence);
  assert.ok(Array.isArray(gaps) && gaps.length > 0);
  for (const reason of gaps) assert.ok(typeof reason === 'string' && reason.trim().length > 0);
}

test('cohort identity is independent of weekly row order', () => {
  const evidence = makeEvidence();
  evidence.weeks[2].cohorts.reverse();
  assert.deepEqual(readinessGaps(evidence), []);
});

test('a retained working set or missing manifest cannot qualify', () => {
  expectGap((e) => { delete e.manifest; });
  for (const flag of [false, 'true', undefined]) {
    expectGap((e) => { e.manifest.proofWindowEligible = flag; });
  }
});

test('matching but invalid evaluator and policy identifiers are not evidence', () => {
  for (const [field, value] of [
    ['installedEvaluationRevision', null],
    ['installedEvaluationRevision', 'z'.repeat(40)],
    ['installedEvaluationRevision', 'a'.repeat(39)],
    ['policyVersion', '  '],
  ]) {
    expectGap((e) => {
      e.manifest[field] = value;
      for (const week of e.weeks) week[field] = value;
    });
  }
});

test('temporary evaluator or monitoring policy changes interrupt coverage', () => {
  expectGap((e) => {
    const revision = e.manifest.installedEvaluationRevision;
    e.weeks[1].installedEvaluationRevision = (revision[0] === 'a' ? 'b' : 'a') + revision.slice(1);
  });
  expectGap((e) => { e.weeks[2].policyVersion += '-changed'; });
});

for (const field of ['forecaster', 'domain', 'horizon', 'modelVersion']) {
  test('cohort requires a stable, nonblank ' + field, () => {
    expectGap((e) => { e.weeks[2].cohorts[1][field] += '-changed'; });
    expectGap((e) => {
      e.manifest.cohorts[0][field] = ' ';
      for (const week of e.weeks) week.cohorts[0][field] = ' ';
    });
  });
}

test('empty, duplicated or missing cohorts cannot establish continuity', () => {
  expectGap((e) => {
    e.manifest.cohorts = [];
    for (const week of e.weeks) week.cohorts = [];
  });
  expectGap((e) => { e.manifest.cohorts.push({ ...e.manifest.cohorts[0] }); });
  expectGap((e) => { e.weeks[1].cohorts.pop(); });
  expectGap((e) => { e.weeks[1].cohorts.push({ ...e.weeks[1].cohorts[0], domain: 'new-domain' }); });
  expectGap((e) => {
    const rows = e.weeks[3].cohorts;
    rows[1] = { ...rows[0] };
  });
  expectGap((e) => { e.weeks[1].cohorts[0].continuous = false; });
  expectGap((e) => { e.weeks[2].cohorts[0].continuous = 'true'; });
  expectGap((e) => { delete e.weeks[4].cohorts[1].continuous; });
});

test('weekly snapshots cannot replace seven complete and distinct recent UTC days', () => {
  expectGap((e) => { delete e.resolverDays; });
  expectGap((e) => { e.resolverDays.splice(2, 1); });
  expectGap((e) => { e.resolverDays[3] = { ...e.resolverDays[2] }; });
  expectGap((e) => { e.resolverDays[4].complete = false; });
  expectGap((e) => { e.resolverDays[4].complete = 'true'; });
  expectGap((e) => { e.resolverDays[1].dayStart += 1; });
  expectGap((e) => { e.asOf += 86_400_000; });
});

test('a transient overdue job or an unknown maximum invalidates a clean week-end', () => {
  for (const value of [1, null, '0', undefined]) {
    expectGap((e) => { e.resolverDays[3].maxOverdue = value; });
  }
});

test('the latest weekly report cannot contradict zero overdue daily maxima', () => {
  expectGap((e) => { e.weeks[4].report.predictions.endOfWeek.overduePending = 1; });
  expectGap((e) => { e.weeks[4].report.predictions.changeDuringWeek.overduePending = -1; });
});

test('midweek assessment checks the rolling seven days, including the last weekly endpoint', () => {
  const evidence = makeEvidence();
  const shift = 2 * 86_400_000;
  evidence.asOf += shift;
  for (const day of evidence.resolverDays) day.dayStart += shift;
  const predictions = evidence.weeks[4].report.predictions;
  predictions.changeDuringWeek.overduePending = -1;
  assert.deepEqual(readinessGaps(evidence), []);
  predictions.endOfWeek.overduePending = 1;
  assert.ok(readinessGaps(evidence).length > 0);
});
