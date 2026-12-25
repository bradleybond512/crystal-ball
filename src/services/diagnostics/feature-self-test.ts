/** Offline inspection of one registered feature's captured health state.
 * The caller supplies a trusted registry catalog, a read-only status snapshot,
 * and an explicit clock. No provider probes or runtime actions are dispatched.
 */
import type { FeatureDefinition, FeatureStatusContext } from './feature-health-registry';
import type { HealthStatus } from './system-health-types';
import { runSelfTests, type SelfTestDefinition, type SelfTestStatus } from './self-test';

export interface FeatureSelfTestSnapshot {
  capturedAt: number;
  featureStatuses: ReadonlyMap<string, HealthStatus>;
  context: FeatureStatusContext;
}

// Match the diagnostics heartbeat's three missed 60s ticks, not the
// individual sources' own (already-computed) freshness budgets.
const SNAPSHOT_MAX_AGE_MS = 180_000;
const MAX_DEPENDENCIES = 100;

function check(id: string, label: string, status: SelfTestStatus, reasonCode: string, reason: string): SelfTestDefinition {
  return { id, label, probe: () => ({ status, reason, detail: { reasonCode } }) };
}

function statusCheck(id: string, status: HealthStatus | undefined): SelfTestDefinition {
  switch (status) {
    case 'healthy': {
      return check(id, id, 'pass', status, 'Recorded healthy in snapshot.');
    }
    case 'degraded':
    case 'stale':
    case 'unknown': {
      return check(id, id, 'warn', status, `Recorded ${status} in snapshot.`);
    }
    case 'failing':
    case 'blind':
    case 'unsafe': {
      return check(id, id, 'fail', status, `Recorded ${status} in snapshot.`);
    }
    default: {
      return check(id, id, 'warn', 'missing', 'No usable status recorded in snapshot.');
    }
  }
}

export function runFeatureSelfTest(
  requestedId: string,
  definitions: readonly FeatureDefinition[],
  snapshot: FeatureSelfTestSnapshot,
  nowMs: number,
) {
  const validClock = Number.isFinite(nowMs) && nowMs >= 0;
  const clock = () => validClock ? nowMs : 0;
  const run = (checks: readonly SelfTestDefinition[]) => runSelfTests(checks, { now: clock });
  const definition = definitions.find(item => item.featureId === requestedId);
  if (!definition) {
    return run([check('feature-selection', 'Feature selection', 'fail', 'unknown_feature', 'Feature is not registered.')]);
  }
  const ageMs = nowMs - snapshot.capturedAt;
  if (!validClock || !Number.isFinite(snapshot.capturedAt) || snapshot.capturedAt < 0 || ageMs < 0) {
    return run([check('snapshot', 'Snapshot freshness', 'warn', 'snapshot_invalid', 'Snapshot time unavailable or invalid; no dependencies verified.')]);
  }
  if (ageMs > SNAPSHOT_MAX_AGE_MS) {
    return run([check('snapshot', 'Snapshot freshness', 'warn', 'snapshot_stale', 'Snapshot older than diagnostics freshness budget; no dependencies verified.')]);
  }
  const checks: SelfTestDefinition[] = [check('snapshot', 'Snapshot freshness', 'pass', 'snapshot_fresh', 'Captured snapshot within diagnostics freshness budget.')];
  const { panels, services, sources, providers } = definition.dependencies;
  const groups = [
    { kind: 'panel', ids: panels, statuses: snapshot.context.panelStatuses },
    { kind: 'service', ids: services, statuses: snapshot.context.serviceStatuses },
    { kind: 'source', ids: sources, statuses: snapshot.context.sourceStatuses },
    { kind: 'provider', ids: providers, statuses: snapshot.context.providerStatuses },
  ];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const id of group.ids) {
      seen.add(`${group.kind}:${id}`);
      if (seen.size > MAX_DEPENDENCIES) {
        return run([...checks, check('feature-scope', 'Feature scope', 'fail', 'scope_too_large', 'Dependency scope exceeds inspection budget; no dependencies verified.')]);
      }
    }
  }
  checks.push(statusCheck(`feature:${definition.featureId}`, snapshot.featureStatuses.get(definition.featureId)));
  if (!seen.size) checks.push(check('feature-scope', 'Feature scope', 'warn', 'no_dependencies', 'No dependencies registered for this feature.'));
  for (const group of groups) {
    for (const id of new Set(group.ids)) {
      checks.push(statusCheck(`${group.kind}:${id}`, group.statuses?.get(id)));
    }
  }
  return run(checks);
}
