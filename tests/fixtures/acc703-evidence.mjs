const DAY = 24 * 60 * 60_000;
const WEEK = 7 * DAY;
const CADENCE = 15 * 60_000;

function weeklyReport(weekStart) {
  const weekEnd = weekStart + WEEK;
  return {
    schemaVersion: 1,
    reportType: 'weekly_evaluation',
    generatedAt: weekEnd,
    period: { weekStart, weekEnd, timezone: 'UTC', complete: true },
    availability: 'complete',
    coverage: {
      observations: 672, fresh: 672, stale: 0, unavailable: 0,
      firstObservedAt: weekStart, lastObservedAt: weekEnd - CADENCE,
    },
    championChallenger: {
      availability: 'available', active: { model: 'production', version: '1.0.0' }, challengers: [],
    },
    predictions: {
      availability: 'available',
      endOfWeek: { pending: 2, overduePending: 0, expired: 0 },
      changeDuringWeek: { pending: 0, overduePending: 0, expired: 0 },
    },
    drift: {
      model: {
        availability: 'available', brierStart: 0.2, brierEnd: 0.2, brierDelta: 0,
        resolutionCoverageStart: 0.98, resolutionCoverageEnd: 0.98, largestVersionLossShare: 0.6,
      },
      providers: { availability: 'unavailable', rows: [] },
    },
    changes: {
      promoted: { availability: 'available', count: 0, rows: [], omitted: 0 },
      rejected: { availability: 'unavailable', count: null, reasonCode: 'no_runtime_rejection_history' },
    },
    nextRecommendedTask: {
      availability: 'available', scope: 'operational', code: 'collect_more_evidence', roadmapTask: null,
    },
    limitations: ['no_rejection_ledger', 'roadmap_metadata_unavailable'],
  };
}

export function makeEvidence() {
  const asOf = Date.UTC(2027, 0, 25);
  const start = asOf - 5 * WEEK;
  const identity = { installedEvaluationRevision: 'a'.repeat(40), policyVersion: 'policy-v1' };
  const cohorts = [
    { forecaster: 'storm', domain: 'weather', horizon: '24h', modelVersion: '1.0.0' },
    { forecaster: 'grid', domain: 'outage', horizon: '48h', modelVersion: '2.0.0' },
  ];
  return {
    asOf,
    mergeAt: start - 3 * DAY,
    authorizedAt: start - DAY,
    manifest: { recordedAt: start - 2 * DAY, proofWindowEligible: true, ...identity, cohorts },
    weeks: Array.from({ length: 5 }, (_, i) => ({
      report: weeklyReport(start + i * WEEK),
      maxObservationGapMs: CADENCE,
      ...identity,
      cohorts: cohorts.map((cohort) => ({ ...cohort, continuous: true })),
    })),
    resolverDays: Array.from({ length: 7 }, (_, i) => ({
      dayStart: asOf - WEEK + i * DAY, complete: true, maxOverdue: 0,
    })),
  };
}
