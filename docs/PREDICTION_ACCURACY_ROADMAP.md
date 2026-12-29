# Prediction Accuracy Roadmap

> Status: ACTIVE
> Updated: 2026-10-16
> Owners: Codex and Claude
> Scope: Forecast accuracy, outcome resolution, calibration, model comparison,
> correlation quality, safe promotion, and production monitoring.

This file is the single source of truth for prediction-accuracy work. Codex and
Claude must read it before changing forecast, calibration, correlation, or
self-tuning behavior. Detailed historical designs remain useful references,
but task ownership and completion evidence live here.

Read the [December 27 Codex Address List](plans/2026-12-27-public-trust-and-release.md)
for Bradley's shared P0/P1/P2 release, trust and focus phase, including the
public calibration and reliability scorecard. The P0 freeze prohibits new
panels or data providers while P0 objectives remain open unless Bradley
explicitly overrides it. Reconcile overlapping evidence with the tasks here;
do not bypass the existing High Assurance, evaluation or promotion gates.

## Goal

Make Crystal Ball demonstrably better at forecasting future events from API
data while preserving explainability, provenance, safety, and fast diagnosis.

The target architecture is hybrid:

- deterministic rules for safety constraints, deduplication, source fusion,
  and known causal relationships;
- statistical models for calibrated probabilities and time-to-event estimates;
- LLMs for evidence extraction, hypothesis generation, contradiction finding,
  and explanations, never as the only source of ground truth;
- champion/challenger evaluation so a model changes production behavior only
  after beating a relevant baseline on unseen, time-ordered outcomes.

## Definition of complete

This roadmap is complete only when all of the following are true:

1. Every production forecast type declares a stable target, horizon, algorithm
   version, and resolvable criteria at emit time.
2. Market, weather, conflict, shortage, and mode-forecast predictions have
   deterministic outcome resolvers or an explicit documented reason they
   require manual review.
3. The evaluation workbench reports Brier score, log loss, Brier skill score,
   calibration error, resolution coverage, expiration rate, and lead time by
   source, domain, horizon, and algorithm version.
4. Every promoted model has at least 200 paired resolved forecasts overall and
   at least 100 in each domain where it is allowed to affect production.
5. Every promoted challenger has positive out-of-sample Brier skill versus the
   domain-and-horizon base-rate model, does not regress log loss, and passes a
   paired bootstrap no-regression gate against the incumbent.
6. Rare-event models show no regression in safety-event recall or median
   warning lead time on frozen replay fixtures.
7. Automatic promotion is reversible, version-scoped, bounded, and fail-closed
   when evidence is insufficient or diagnostics are unhealthy.
8. The 30-day production report has no overdue resolver jobs for seven
   consecutive days and no unexplained prediction cohort loss.
9. `npm run doctor -- --deep`, the cognition/correlation benchmarks, and all
   required GitHub checks are green apart from explicitly accepted provider
   configuration warnings.
10. Remaining model candidates are either promoted or rejected with recorded
    out-of-sample evidence. Rejection is a valid completed result.

## Current production baseline

Captured from installed main `081d9db3` on 2026-07-26:

| Measure | Baseline |
|---|---:|
| Forecast records | 55 |
| Resolved | 44 |
| Pending | 2 |
| Expired | 9 |
| Overdue pending | 0 |
| Aggregate Brier | 0.456 |
| Analyst-loop Brier | 0.569 over 32 resolved |
| Security mode-forecast Brier | 0.153 over 12 resolved |
| Runtime algorithm evaluations | 3,202 |
| Ground-truth-graded runtime evaluations | 0 |

Interpretation:

- The security forecast is promising but undersampled.
- The analyst loop is materially miscalibrated on its current resolved cohort.
- Forty-four resolved predictions are enough to expose problems, not enough to
  justify a complex learned model.
- The runtime ledger has good execution coverage but needs authoritative
  outcome adapters before it can drive tuning.

Do not compare future raw Brier values to this table across a different event
mix. Use matched cohorts and Brier skill against a baseline trained only on the
earlier portion of the same time-ordered evaluation window.

### 2026-11-02 UTC refresh (ACC-008)

Installed release 2.25.147, measured `2026-11-02T00:07:25.253Z`; manifest
recorded `2026-11-02T00:07:25.263Z`. This retained working set contains
500 records: 424 resolved (49 direct, 375 proxy), 2 pending and 74 expired.

| Forecaster / version | Resolved | Direct | Proxy | Manual | Retained Brier | Direct Brier | Proxy Brier |
|---|---:|---:|---:|---:|---:|---:|---:|
| analyst-loop / 2.0.0 | 26 | 0 | 26 | 0 | 0.722500 | unavailable (n=0; insufficient_evidence) | 0.722500 |
| hierarchical-base-rate / 1.0.0 | 115 | 14 | 101 | 0 | 0.488865 | unavailable (n=14; insufficient_evidence) | 0.556621 |
| mode-forecast:disaster / 1.0.0 | 43 | 0 | 43 | 0 | 0.155626 | unavailable (n=0; insufficient_evidence) | 0.155626 |
| mode-forecast:security / 1.0.0 | 36 | 0 | 36 | 0 | 0.133913 | unavailable (n=0; insufficient_evidence) | 0.133913 |
| nws-warning / 1.0.0 | 204 | 35 | 169 | 0 | 0.421373 | 0.090000 | 0.490000 |

Full [paired-baseline metrics, cohort/version manifest and acquisition command](validation/ACC-008-PRODUCTION-BASELINE.md)
include 115 exact pairs across six cohorts. Champion/challenger decision state
is unavailable for every forecaster; the registry is missing. Installed
evaluation revision is unavailable. `proofWindowEligible` remains false.
Counts include shared outcomes across models and do not establish training
readiness. ACC-601–605 were reassessed on November 2 UTC and remain WAITING.

## Coordination protocol

### Claiming work

1. Start from current `main` on a fresh `codex/*` or `claude/*` branch.
2. Take the lowest-numbered unblocked task unless another task has higher
   ground-truth compounding value.
3. Search open PRs for the task id before starting.
4. Claim the task by opening a draft PR whose title or body contains
   `Roadmap task: ACC-NNN`. The draft PR is the live in-progress signal.
5. One agent owns a task at a time. Do not create overlapping implementations.
6. Move the task to `DONE` and add its PR plus verification evidence in the
   same implementation PR. A local commit is not completion.

### Status values

- `TODO`: unclaimed and dependencies are satisfied.
- `WAITING`: blocked on another task or a stated data threshold.
- `IN REVIEW`: an open PR owns the task.
- `MONITOR`: code is merged; completion requires a production evidence window.
- `DONE`: merged to `main` and its acceptance checks passed.
- `REJECTED`: evaluated and intentionally not shipped, with evidence recorded.

### Handoffs

Every implementation PR must include:

- roadmap task id;
- before/after metric or behavior;
- files and data contracts changed;
- tests and benchmark commands run;
- known limitations and rollback path;
- exact next unblocked task;
- cross-agent review or an explicit human waiver accepted by repository policy.

If a task reaches a data threshold wait, mark it `MONITOR` with the exact exit
condition and continue with another unblocked task.

## Key systems

| System | Responsibility |
|---|---|
| `src/services/intelligence/forecast-calibration.ts` | Durable forecast records and outcomes |
| `src/services/intelligence/forecast-calibration-adapter.ts` | Persistence and shared store access |
| `src/services/intelligence/hypothesis-prediction-bridge.ts` | Analyst forecast targets and dedupe |
| `src/services/cognition/superforecast.ts` | Multi-persona probabilistic challenger |
| `src/services/cognition/shadow-rollout.ts` | Paired live/shadow comparison and flip reports |
| `src/services/cognition/recalibration.ts` | Reliability-curve recalibration |
| `src/services/algorithms/algorithm-evaluation-ledger.ts` | Runtime algorithm evidence |
| `src/services/intelligence/evidence-journal.ts` + `src-tauri/sidecar/evidence-store.mjs` | Durable, append-only, hash-chained evidence journal behind the forecast, alert-outcome and EMA ledgers (R4-LOW-008); rebuilds them after a WebKit reset and exports JSONL |
| `src/services/algorithms/algorithm-diagnostics.ts` | Version-scoped runtime and calibration diagnostics |
| `src/components/BeliefCalibrationPanel.ts` | Existing calibration surface to extend |
| `src/components/calibration-report-view.ts` | Pure calibration view models |
| `scripts/doctor.mjs` and `tools/mcp-server/` | Agent-readable production diagnostics |
| `src/services/correlation/` | Correlation kernel, outcomes, and learned rules |
| `src/services/ops/replay-harness.ts` | Frozen safety and missed-event replay |

## Delivery order

Ground-truth collection and evaluation tooling can proceed in parallel. Model
promotion cannot.

```text
Phase 1 Ground truth ─┬─> Phase 3 Baselines ─> Phase 4 Promotion ─> Phase 6 Models
Phase 2 Evaluation ──┘               │
                                     └─> Phase 7 Production proof

Phase 2 Evaluation ─> Phase 5 Correlation benchmark ─> Correlation changes
```

## Phase 0 — Stabilize the measurement spine

Purpose: ensure forecasts survive reload, comparable models share outcomes, and
historical versions cannot contaminate current health or tuning.

| ID | Status | Work | Evidence |
|---|---|---|---|
| ACC-001 | DONE | Wire shortage and mode-forecast calibration bridges | PR #1495 |
| ACC-002 | DONE | Surface live kernel-scored correlation pairs | PR #1498 |
| ACC-003 | DONE | EVOI ranking, domain report card, recalibration shadow pairs | PR #1499 |
| ACC-004 | DONE | Align episode and situation entity vocabularies | PR #1500 |
| ACC-005 | DONE | Durable shared-target analyst/superforecast truth spine | PR #1510, main `3a34c1e7` |
| ACC-006 | DONE | Separate runtime from lifecycle and isolate algorithm versions | PR #1511, main `081d9db3` |
| ACC-007 | DONE | Establish this shared execution roadmap and agent pointers | PR #1512 |

Phase exit: ACC-001 through ACC-007 are on main; ACC-008 refreshes the baseline.

### ACC-008 — Refresh the production baseline

Status: `DONE`

Owner: Codex

Branch: `codex/acc008-production-baseline-nov1`

Scope: [read-only acquisition plan](plans/2026-11-01-acc008-production-baseline.md).
Evidence: #1843. [Production measurement and manifest](validation/ACC-008-PRODUCTION-BASELINE.md)
collected 2026-11-02 UTC; [validation and review](validation/ACC-008-QA-QC.md)
recorded locally. This candidate records the completed read-only baseline acquisition
and ACC-601–605 reassessment for delivery in #1843. Missing champion/evaluation
metadata remains explicit; completion does not qualify ACC-703, establish model
readiness, or authorize installation or delivery.

Priority: S

Dependencies: none

Measure the installed app read-only, the way ACC-404 did
(`scripts/acc404-first-decision.mts` and its decision record), or use the
latest ACC-702 scheduled evaluation report if it covers every field below.
Add a new dated table under "Current production baseline" and keep the
2026-07-26 table unchanged.

- Per forecaster: resolved count (direct and proxy separate), Brier, the
  ACC-303 paired-baseline Brier, Brier skill, and the ACC-403
  champion/challenger state.
- Include an aggregate required-cohort manifest (forecaster, domain, horizon,
  model/evaluation version) and actual UTC measurement/manifest-recorded
  timestamps for ACC-703. Identify unavailable metadata explicitly; an
  incomplete manifest does not qualify a proof window.
- Aggregates only: no forecast text, entities, places or locations.
- If neither the installed app nor the report is reachable read-only, stop and
  hand off to Bradley. Never substitute dev or fixture data.
- Done when the table, manifest and a decision-log row land, and the PR names
  the exact command that reproduces the numbers and manifest. Its completion PR must also reassess
  ACC-601 to ACC-605, record the actual measurement/review UTC date, and set
  each exact review date no more than 30 days after that assessment, never an
  unknown future merge date.

## Phase 1 — Expand authoritative ground truth

Purpose: replace label scarcity and generic LLM grading with deterministic,
target-specific outcomes from data Crystal Ball already ingests.

### ACC-101 — Resolver contract and market-move resolver

Status: `DONE`

Evidence: PR #1514

Verification: 503 intelligence tests and 12,675 renderer tests passed;
provider, algorithm, cognition, MCP diagnostics, strict lint, full TypeScript,
production build, and no-lookahead/continuous-coverage checks passed.

Dependencies: ACC-005

Create or modify:

- `src/services/intelligence/forecast-calibration.ts`
- `src/services/intelligence/outcome-resolvers.ts`
- `src/services/market/spot-price-store.ts`
- `src/services/intelligence/hypothesis-prediction-bridge.ts`
- `src/services/cognition/superforecast.ts`
- `src/services/providers/fusion-ingest.ts`
- `src/services/algorithms/algorithm-diagnostics.ts`
- the existing slow dispatch cadence in `src/app/panel-layout.ts`

Deliver:

- typed resolution criteria declared at forecast emission;
- a pure resolver registry and dispatch function;
- deterministic market threshold/direction resolution against fused price data;
- provenance and `resolutionNote` distinguishing direct and proxy outcomes;
- dedupe and no-lookahead tests.

Verify:

- focused resolver and bridge tests;
- `npm run test:intelligence`;
- `npm run typecheck:all`.

Reference: `docs/PREDICTION_UPLIFT_PLAN.md`, Workstream B1.

### ACC-102 — Weather verification resolver

Status: `DONE`

Owner: Codex

Branch: `codex/acc-102-weather-resolver`

Evidence: PR #1515

Verification: bounded warning-ingest, current IEM LSR code mapping, direct
positive, no-lookahead, complete-coverage proxy, malformed-input,
nationwide-cap, persistence-size, CLI doctor, and MCP diagnostics fixtures
passed. Live NWS and IEM payloads were schema-checked; `npm run test:weather`,
`npm run test:intelligence`, `npm run test:algorithms`,
`npm run test:diagnostics`, and `npm run typecheck:all` passed.

Dependencies: ACC-101

Create or modify:

- `src/services/weather/warning-verification-bridge.ts`
- `src/services/intelligence/outcome-resolvers.ts`
- NWS/SPC loader wiring in `src/app/data-loader.ts`
- algorithm, doctor, and MCP diagnostics

Deliver:

- bounded, simplified warning polygons;
- matching NWS warning type, location, and time window to SPC/LSR reports;
- direct positive labels and explicitly proxy-marked absence labels;
- nationwide record caps and persistence-size tests.

Verify:

- weather resolver fixtures;
- `npm run test:weather`;
- `npm run test:intelligence`;
- `npm run typecheck:all`.

Reference: `docs/PREDICTION_UPLIFT_PLAN.md`, Workstream B2.

### ACC-103 — Conflict and geospatial event resolver

Status: `DONE`

Owner: Codex

Branch: `codex/acc-103-geospatial-resolver`

Evidence: PR #1518

Dependencies: ACC-101 and ACC-004

Create or modify:

- `src/services/intelligence/outcome-resolvers.ts`
- hypothesis criteria stamping at the relevant prediction bridge
- observation-query adapters for conflict, military, and security events

Deliver:

- conservative entity, region, event-type, and horizon matching;
- minimum independent-evidence requirement;
- unresolved output instead of guessed negative labels;
- durable proxy provenance.

Verify:

- conflict resolver fixtures covering near matches and false joins;
- `npm run test:intelligence`;
- `npm run typecheck:all`.

Verification: conflict, military, security, protest, and corroborated-news
adapters feed a bounded resolver that requires exact target matching and two
independent sources. Intelligence, cognition, renderer, reasoning, situations,
news, algorithm, diagnostics, weather, security, strict lint, TypeScript,
production build, lockfile, and secret-scan gates passed.

Reference: `docs/PREDICTION_UPLIFT_PLAN.md`, Workstream B3.

### ACC-104 — Grade runtime algorithms from authoritative outcomes

Status: `DONE`

PR: #1521

Owner: Codex

Branch: `codex/acc-104-authoritative-grading`

Dependencies: ACC-101 through ACC-103

Create or modify:

- adapters under `src/services/algorithms/`
- `algorithm-evaluation-ledger.ts`
- prediction/outcome bridge integration

Deliver:

- link forecast targets to relevant runtime evaluations without exposing raw
  input hashes in diagnostics;
- preserve exact algorithm version;
- prefer direct API outcomes, retain bounded LLM grading as fallback evidence;
- report direct, proxy, manual, and LLM label counts separately.

Acceptance:

- the production algorithm ledger begins accumulating non-LLM graded records;
- no outcome can grade a different target, horizon, or version.

Verification: PR #1521 links emitted forecasts to opaque ledger evaluations,
requires exact target, horizon, and algorithm-version attribution at grade time,
and backfills persisted forecasts idempotently at startup. Direct, proxy, manual,
and LLM origins are persisted and reported separately while diagnostics omit raw
forecast identifiers and input hashes. One bounded LLM runner remains
(five labels per 12 hours, after 48 hours), and authoritative-linked records are
ineligible for it. Algorithm, intelligence, cognition, shortage, weather,
diagnostics, security, 12,722 renderer tests, strict/full lint, TypeScript,
production build, offline smoke, lockfile, and secret-scan gates passed.

### ACC-105 — Resolution-quality audit

Status: `DONE`

PR: #1523

Owner: Codex

Branch: `codex/acc-105-resolution-quality-audit`

Dependencies: ACC-101 through ACC-104

Deliver:

- deterministic fixtures for label leakage, duplicated outcomes, late data,
  contradictory providers, and proxy-label uncertainty;
- a report of resolution coverage and label source by domain;
- fail-closed behavior when observations are malformed or ambiguous.

Phase exit:

- market, weather, and conflict resolvers are live;
- at least one direct outcome and one safe proxy outcome are proven end to end;
- direct/proxy/LLM/manual label origin is visible in diagnostics.

Verification: PR #1523 adds deterministic leakage, duplicate-outcome,
late-data, contradictory-provider, and uncertain-proxy fixtures. Structured
resolution metadata now fails closed unless bounded evidence explicitly
supports the label, while ambiguous mode and shortage window closures expire
without contaminating Brier scores. Privacy-safe diagnostics and the doctor/MCP
tools report resolution coverage, label origins, and quality defects by domain.
The live market, weather, and conflict resolvers retain direct and corroborated
proxy paths established in ACC-103/104. Intelligence, shortage, algorithm,
diagnostic, security, 12,732 renderer tests, strict/full lint, TypeScript,
production build, bundle budgets, offline smoke, lockfile, dependency audit,
and secret-scan gates passed.

## Phase 2 — Build the forecast evaluation workbench

Purpose: make error analysis and model comparison fast enough that tuning is
driven by evidence instead of intuition.

### ACC-201 — Proper-scoring and cohort metrics

Status: `DONE`

PR: #1524

Owner: Codex

Branch: `codex/acc-201-forecast-evaluation`

Dependencies: ACC-005

Create:

- `src/services/intelligence/forecast-evaluation.ts`
- `src/services/intelligence/__tests__/forecast-evaluation.test.mts`

Deliver pure functions for:

- Brier score and per-record Brier contribution;
- clipped binary log loss;
- empirical base rate and Brier skill score;
- equal-mass expected calibration error;
- calibration slope/intercept when the cohort is large enough;
- resolution and expiration coverage;
- paired bootstrap confidence intervals using a seeded PRNG;
- grouping by target, source, domain, horizon bucket, and algorithm version.

Guardrails:

- calculate baselines from the training window only;
- return `insufficient_evidence`, not a persuasive number, below declared
  sample floors;
- exclude proxy labels by default, with an explicit option to include them.

Verify:

- known-answer metric fixtures;
- seed-repeatability tests;
- `npm run test:intelligence`;
- `npm run typecheck:all`.

Verification: PR #1524 adds a deterministic, wall-clock-independent evaluation
contract with per-record Brier and clipped-log-loss contributions, empirical
training baselines, Brier skill, equal-mass ECE, calibration slope/intercept,
resolution and expiration coverage, and seeded paired bootstrap intervals.
Training labels must be resolved before the evaluation window begins, proxy
labels are excluded unless explicitly enabled, malformed horizons remain
visible in an `invalid` cohort, and every aggregate returns
`insufficient_evidence` below its declared floor. Target, source, domain,
horizon, and version rollups share the same guardrails. Sixteen known-answer
fixtures within 556 intelligence tests, plus 302 algorithm, 395 diagnostic,
12,748 renderer, strict and changed-file lint, TypeScript, production build,
offline smoke, bundle/precache/sidecar budgets, 114 security tests, dependency
audit, lockfile, documentation, and secret-scan gates passed.

### ACC-202 — Per-forecast workbench UI

Status: `DONE`

PR: #1525

Owner: Codex

Branch: `codex/acc-202-forecast-workbench`

Dependencies: ACC-201

Extend:

- `src/components/BeliefCalibrationPanel.ts`
- `src/components/calibration-report-view.ts`
- their existing tests

Deliver:

- filters for source, domain, horizon, version, and resolution method;
- sortable forecast rows showing probability, observed outcome, Brier
  contribution, evidence age, target, and resolution note;
- reliability chart and cohort comparison;
- worst-error and high-confidence-miss drilldowns;
- explicit insufficient-sample states.

No new panel is needed unless the existing panel becomes unusably dense.

Verification: PR #1525 turns the existing Belief Calibration panel into a
wide, interactive forecast workbench without creating another panel. Five
cohort filters, deterministic sorting, explicit training/proxy/unscored metric
exclusions, a Wilson-interval reliability chart, overall-versus-selected
holdout metrics, and bounded error drilldowns all share ACC-201's fixed 60/40
chronological evaluation contract. Seventeen focused component fixtures within
12,756 renderer tests, plus 556 intelligence, 302 algorithm, 395 diagnostic,
strict and changed-file lint, TypeScript, production build, offline smoke,
bundle/precache/sidecar budgets, 114 security tests, dependency audit,
lockfile, documentation, and secret-scan gates passed. Live browser checks
also exercised all filters, sorting, proxy exclusions, insufficient-evidence
rendering, chart accessibility, and the wide-panel layout without root
overflow.

### ACC-203 — Diagnostics and MCP evaluation export

Status: `DONE`

PR: #1527

Owner: Codex

Branch: `codex/acc-203-evaluation-diagnostics`

Dependencies: ACC-201

Extend:

- `src/services/algorithms/algorithm-diagnostics.ts`
- `scripts/doctor-core.mjs`
- `tools/mcp-server/tools/diagnostics.mjs`
- related tests and privacy redaction

Deliver:

- bounded agent-readable cohort metrics;
- worst-performing source/domain/horizon pairs;
- resolution backlog and label-origin counts;
- no claims, evidence bodies, secrets, or high-precision locations in exports.

Verification: PR #1527 adds a shared chronological 60/40 split, aggregate
holdout Brier, log loss, base rate, Brier skill, equal-mass ECE, calibration
fit, coverage, exclusions, resolution backlog, label origins, and the ten
worst evidenced source/domain/horizon cohorts to renderer diagnostics, the
doctor report, and the MCP tools. Cohorts below ACC-201's evidence floors stay
explicitly `insufficient_evidence`; proxy labels remain excluded; agent
boundaries allowlist the aggregate schema and strip injected raw fields.
Privacy fixtures prove that claims, resolution notes, evidence references,
target keys, scored records, and high-precision warning coordinates are
absent. Twenty-four focused evaluator/diagnostic fixtures within 557
intelligence and 304 algorithm tests, 396 diagnostic tests, 12,780 renderer
tests, changed-file ESLint, strict lint, TypeScript, production build, offline
smoke, bundle/precache/sidecar budgets, 69 security tests, dependency audit,
lockfile, and secret-scan gates passed. The documentation freshness gate
continues to report only the pre-existing main-branch omission for PR #1526.

### ACC-204 — Time-ordered replay corpus and benchmark

Status: `DONE`

Owner: Codex

Branch: `codex/acc-204-replay-benchmark`

Evidence: PR #1529

Verification: `npm run bench:forecast` replays a privacy-safe frozen
120-record corpus through four expanding windows with strict prediction-time
cutoffs and passes committed Brier-skill, log-loss, resolution-coverage, and
high-confidence-miss gates. The 80-record evaluation window resolves 71
records and scores 65 direct/manual labels (88.75% resolution coverage),
with Brier 0.237735, log loss 0.698403, and Brier skill 0.005795. Loss
attribution identifies the analyst loop as 75.4% of total Brier loss
(Brier 0.448, skill -0.906, eight high-confidence misses) while the security
mode retains positive 0.796 Brier skill. The Belief Calibration panel, CLI
doctor, and MCP diagnostics now expose bounded source/domain/horizon/version
loss attribution. Five hundred sixty-two intelligence tests, 304 algorithm
tests, 12,786 renderer tests, 106 MCP tests, diagnostics suites, strict lint,
full TypeScript, production build, offline smoke, cognition and forecast
benchmarks, bundle/precache/sidecar budgets, 69 security tests, dependency
audit, lockfile, and secret-scan gates passed. Documentation freshness now
reports only the pre-existing main-branch omission for PR #1526.

Dependencies: ACC-201 and ACC-101

Create:

- frozen forecast/outcome fixtures under
  `src/services/intelligence/__bench__/`
- a benchmark runner under `scripts/`
- committed baseline JSON
- `npm run bench:forecast`

Deliver:

- expanding-window or walk-forward splits;
- no random train/test shuffle;
- source, domain, horizon, and version metrics;
- a regression gate for Brier skill, log loss, resolution coverage, and
  high-confidence misses.

Phase exit:

- one command reproduces the forecast benchmark;
- the UI and MCP surface explain exactly where the analyst loop's current
  Brier loss comes from.

## Phase 3 — Establish hard-to-beat baselines

Purpose: prove that sophisticated forecasting adds value beyond simple,
well-calibrated alternatives.

### ACC-301 — Hierarchical base-rate model

Status: `DONE`

Owner: Codex

Branch: `codex/acc-301-hierarchical-base-rate`

Evidence: PR #1530

Verification: `hierarchical-base-rate@1.0.0` requires 30 direct/manual
resolved outcomes, deduplicates shared target/window labels, rejects proxy and
future-known evidence and malformed forecast windows, applies a Beta(1,1)
global prior, falls back globally below 20 domain outcomes, and shrinks
domain/horizon cells only after 10 matching outcomes. Eligible production
forecasts emit one versioned baseline on the same target and horizon;
hypothesis, mode, shortage, market, and warning resolution paths grade or
expire the pair together. The frozen four-fold walk-forward corpus reports
hierarchical baseline Brier 0.238945 versus 0.238997 for the global Beta
baseline, with a hard regression gate if the hierarchy trails global. The
incumbent forecast remains only narrowly positive against the stronger
baseline (Brier skill 0.005062); this task does not promote a learned model.
Final verification passed `typecheck:all`, strict repository linters, scoped
ESLint, 12,801 renderer tests, the intelligence, algorithm, shortage,
diagnostics, and security suites, production build, offline smoke, both
deterministic benchmarks, dependency and secret scans, scenario coverage, and
bundle/PWA/sidecar budgets. Repository-wide `npm run lint` still reports the
pre-existing legacy/generated-file baseline (1,577 findings); no finding is in
the ACC-301 change set.

Dependencies: ACC-201 and ACC-204

Deliver:

- Bayesian-smoothed empirical event rates by domain and horizon bucket;
- global fallback for sparse domains;
- strict time cutoff so future outcomes cannot enter earlier predictions;
- versioned predictions written through the same target spine.

### ACC-302 — Persistence and momentum baselines

Status: `DONE`

Owner: Claude

Branch: `claude/acc-302-persistence-momentum`

Evidence: PR #1533

Verification: `persistence-baseline@1.0.0` covers state-like advisory targets
(criteria-less `mode:*`/`shortage:*` targetKeys) with a Laplace-smoothed
recent-window rate over the target's own prior resolutions, filtered by the
exact ACC-301 leakage predicate narrowed to the targetKey. `momentum-baseline@1.0.0`
covers directional `market_move` targets: least-squares slope over pre-forecast
fused spot prices (6h lookback, ≥5 samples, hard `observedAt < predictedAt`
filter inside the model AND a bounded accessor at the adapter), projected over
the horizon against the criteria threshold and squashed through a bounded tanh
map. All other target kinds (event occurrence, warning verification,
hypothesis) return `not_applicable` (null) by construction, with tests pinning
each gate. Both models clone the production record (targetKey/window/criteria
inheritance → paired resolution and expiry for free), emit through the single
`recordPrediction(s)` choke point behind distinct id namespaces
(`persistence:`/`momentum:` alongside `base-rate:`), and are registered with
`forecast_calibration` health domains so ledger grading engages. The shared
`BASELINE_SOURCE_IDS` family exclusion prevents any baseline training on any
other baseline (hierarchical included; corpus-neutral — `npm run
bench:forecast` passes with the ACC-301 committed metrics unchanged).
Deferred to ACC-303 by design: replay-corpus evaluation of the new families —
the frozen corpus carries no repeated targetKeys or price series, so
persistence/momentum corpus fixtures land with the pairing work. Verified:
`typecheck:all`, 17 new fixture tests plus hierarchical/adapter/calibration/
momentum suites (51), algorithm-registry suite, scoped ESLint, and the frozen
forecast replay benchmark, all green.

Dependencies: ACC-301

Deliver only where the domain contract supports it:

- persistence baseline for state-like targets;
- recent-trend/momentum baseline for directional market or pressure targets;
- clear `not_applicable` results for event types without a defensible baseline.

### ACC-303 — Pair all baselines with production forecasts

Status: `DONE`

Owner: Claude

Branch: `claude/acc-303-baseline-pairing`

Evidence: PR #1536

Verification: emission-side pairing has been live since ACC-301/302 (every
eligible production forecast emits its applicable baselines on the same
targetKey and window through the recordPrediction choke point). This task adds
the three missing pieces. (1) Shadow-rollout run
`production-vs-{hierarchical-base-rate,persistence-baseline,momentum-baseline}`
(one run PER baseline model): one pair pushed per emitted baseline, whose
input carries the STABLE join fields (targetKey, predictedAt, resolveBy,
production/baseline source ids + versions) ACC-401's exact joins require —
wired fire-and-forget from the adapter via lazy import (no store cycle),
kill-switch respected. (2) A dedicated deterministic walk-forward benchmark
(`npm run bench:baselines`, corpus `baseline-pairing-v1`, 72 closed-form
fixtures with repeated targetKeys and embedded pre-forecast price series —
the structures the frozen ACC-301 corpus lacks) reporting record count, Brier,
and Brier SKILL vs the production incumbent per model, gated by a committed
JSON (synthetic incumbent 0.152317; hierarchical −0.115069, momentum
−0.057487, persistence −0.238375 skill). The corpus incumbent is a DISCLOSED
outcome-informed oracle — skill here is a fixed regression reference, not a
claim about real production skill; the live per-model shadow runs
(production-vs-{hierarchical,persistence,momentum}) measure the real thing,
each family in its own run so per-model aggregation and ACC-401 joins never
mix. Gate fails closed on baseline Brier, record drift, missing models,
incumbent drift, and skill drift; run in CI beside bench:forecast. (3) Phase-exit
coverage proof as a test: every production emitter family (mode, shortage,
hypothesis/superforecast market and non-market, warning verification) yields
at least one relevant baseline from the real builders. The frozen ACC-301
replay benchmark is untouched and still passes. Verified: typecheck:all, the
new pairing suite (5), adapter + shadow-rollout suites, both deterministic
benchmarks, scoped ESLint.

Dependencies: ACC-301 and ACC-302

Extend the existing shadow-rollout path so incumbent, superforecast, base-rate,
and applicable persistence/momentum models emit predictions for the same
`targetKey` and horizon.

Phase exit:

- every production model has at least one relevant baseline;
- benchmark reports Brier skill, not raw Brier alone.

## Phase 4 — Champion/challenger promotion

Purpose: make model replacement measurable, reversible, and resistant to
selection bias.

### ACC-401 — Exact paired-outcome joins

Status: `DONE`

Owner: Claude

Branch: `claude/acc-401-exact-joins`

Evidence: PR #1564

Verification: `ShadowComparison` gains a first-class optional `ShadowJoinKey`
(targetKey, predictedAt, resolveBy, live/shadow model ids + versions,
feature-set version) persisted through compare/clone/hydrate — never an
approximate hash. The three ACC-303 baseline runs now verdict through
`exactPairedVerdict`: resolved calibration records are indexed by exact
identity (targetKey ⊕ predictedAt ⊕ resolveBy ⊕ producing sourceId, with
conflicting-outcome identities dropped whole per ACC-301 semantics),
comparisons join only on that identity, pairs produced at-or-after the
outcome observation are excluded, and both models score on the identical
joined cohort by construction (one comparison carries both probabilities).
Verdict `pairs` for these runs now means JOINED resolved pairs — the
evidence count ACC-402's promotion gate consumes — and the ACC-303 fence is
removed. The regression that motivated the task is pinned: two forecasts at
p=0.6 resolving oppositely join to their own outcomes with exact Brier
(0.26 vs 0.41 on the fixture). Legacy runs (recalibration/superforecast/
schema) keep their existing joins unchanged — migrating their producers to
join keys is ACC-402-adjacent follow-on. Verified: typecheck:all, shadow
suite 24/24 incl. post-outcome exclusion, identity-conflict drop, model-id
mismatch, and min-pairs honesty; adapter + pairing suites; both
deterministic benchmarks unchanged; scoped ESLint.

Dependencies: ACC-303

Extend `src/services/cognition/shadow-rollout.ts`:

- join by stable target and horizon, never approximate hashes;
- carry model id, algorithm version, feature-set version, and prediction time;
- require both models to be scored on the same resolved target cohort;
- exclude records produced after the outcome observation.

### ACC-402 — Promotion and rollback gate

Status: `DONE`

PR: #1566

Owner: Claude
Branch: `claude/acc-402-promotion-gate`

Dependencies: ACC-401 (DONE — #1564)

Deliver:

- minimum 200 paired outcomes overall and 100 per enabled domain;
- positive Brier skill versus base rate;
- challenger log loss no worse than incumbent;
- paired bootstrap lower bound at or above the no-regression floor;
- safety replay recall and lead-time gates;
- one-click or configuration-based rollback to the previous version;
- no automatic promotion from proxy-only cohorts.

Evidence: `src/services/cognition/promotion-gate.ts` —
`evaluatePromotionGate()` runs seven explained gates (min-pairs overall
200 / per enabled domain 100, strict Brier skill vs the cohort base
rate, log-loss no-regression vs the incumbent, one-sided 95% paired
bootstrap lower bound on per-pair Brier improvement with a deterministic
seeded PRNG, safety replay recall + lead-time floors that fail closed
when no safety fixtures ran, and a direct-outcomes gate so a proxy-only
cohort can never auto-promote). Evidence flows from ACC-401's exact
joins via `collectJoinedEvidence()` in shadow-rollout.ts, which now
attributes per-pair domain and resolution provenance kind (direct
dominates proxy on a shared identity; conflicts still drop).
`safetyEvidenceFromReplayReport()` distills the ops replay harness
report. `src/services/cognition/champion-registry.ts` is the single
configuration mutator: `promote()` refuses any non-'promote' decision
and stores the full gate evidence for audit; `rollback(slot)` is the
one-call restore of the previous distinct champion (version included),
persisted under `crystalball-champion-registry-v1` and surviving
rehydration. Shadow-ledger retention is now PER RUN
(`MAX_COMPARISONS_PER_RUN` 300 + global ceiling 1800 in
shadow-mode.ts) so one chatty run can no longer evict another run's
promotion evidence — the ACC-401 review's evidence-starvation concern.
Verified: 53 tests across promotion-gate/champion-registry/
shadow-rollout suites, full test:cognition 632/632, adapter + ACC-302
suites, frozen bench:forecast + bench:baselines unchanged,
typecheck:all, scoped ESLint.

### ACC-403 — Champion/challenger status surface

Status: `DONE`

PR: #1571

Owner: Claude
Branch: `claude/acc-403-status-surface`

Dependencies: ACC-402 (DONE — #1566)

Show:

- active champion and version;
- challengers and evidence counts;
- metric deltas with confidence intervals;
- promotion, rejection, rollback, and insufficient-evidence reasons.

Evidence: `src/services/cognition/champion-status-view.ts` —
`buildChampionStatusView()` is the pure view-model: active champion +
version + activation reason (or an honest "no champion installed —
awaiting ACC-404" state), per-challenger evidence counts (overall +
per-domain + proxy share), Brier and log-loss deltas each with a
two-sided 90% paired-bootstrap confidence interval (deterministic
seeded PRNG shared with the gate; `pairedBootstrapInterval` +
`brierImprovementDiffs`/`logLossImprovementDiffs` added to
promotion-gate.ts, with the gate's one-sided lower bound refactored
onto the same resample core — bench-verified unchanged), and
promotion / rejection / insufficient-evidence reasons taken verbatim
from the ACC-402 gate results (min-pairs failures map to
insufficient-evidence; rollbacks and promotions surface through the
registry history as recent-activity rows). Rendered as the
"Champion / Challenger" section of `AlgorithmDiagnosticPanel`
(existing panel — no new panel wiring), composed live from
`getChampionRegistry()` + `collectJoinedEvidence()` per shadow run +
`evaluatePromotionGate()` with real safety evidence from
`runReplay(buildCatalogReplayFixtures())`. Verified: 12-test
champion-status-view suite + bootstrap-addition tests (66 across the
four cognition suites touched), typecheck:all, scoped ESLint, frozen
bench:forecast + bench:baselines unchanged.

### ACC-404 — First production promotion decision

Status: `DONE`

PR: #1592

Owner: Claude
Branch: `claude/acc-404-first-decision`

Dependencies: ACC-402 (DONE — #1566) and the data threshold

Outcome:

- promote the superforecast or another challenger only if it passes;
- otherwise record `REJECTED` or continue `MONITOR` with the exact missing
  evidence. A no-promotion result can complete this task.

Phase exit:

- the first evidence-backed promote-or-reject decision is recorded;
- rollback is tested against the installed app.

Evidence: the first evidence-backed decision is **MONITOR** (no
promotion), recorded durably in
`docs/decisions/2026-07-29-acc404-first-promotion-decision.md` with the
full machine record. The ACC-402 gate ran against the installed app's
REAL evidence (read-only extraction from the production WKWebView
localStorage): superforecast 0 joined pairs (its comparisons carry no
join keys yet), hierarchical-base-rate 14/200 (87 raw comparisons, only
the 14 post-ACC-401 rows join), persistence/momentum 0 (emission path
not yet exercised in the installed build) — each verdict carries the
exact missing evidence verbatim from the gate.
`src/services/cognition/first-promotion-decision.ts` is the pure
recorder (per-challenger PROMOTE/REJECTED/MONITOR semantics, overall
precedence, persistence under `crystalball-acc404-first-decision-v1`);
`scripts/acc404-first-decision.mts` re-runs the decision from any
localStorage export using the live modules. Running against real data
exposed and fixed an ACC-403 safety-evidence flaw: the replay catalog's
fixtures are intentionally-failing historical-miss cases (raw recall 0/4,
lead −1440 min), so the gate now consumes
`safetyEvidenceFromBaselineRegression` — no-NEW-regressions vs the
committed replay baseline (5/5, lead-time only from passing warnings) —
in both the panel composition and the decision script. Rollback is
tested against the installed app via the new `champion_rollback`
self-test probe (SystemDiagnostic → Self-Test):
`runChampionRollbackSelfTestFixture()` proves setInitial → promote →
rollback restores the previous champion on an isolated in-memory
registry inside the shipped bundle. Verified: 34 tests across the
first-promotion-decision + self-test suites (self-test regression guard
updated to the 10-probe set), typecheck:all, scoped ESLint, frozen
benches unchanged.

## Phase 5 — Correlation quality and statistical controls

Purpose: improve event relationship discovery without converting correlation
noise into confident forecasts.

These tasks retain their detailed designs in
`docs/PREDICTION_UPLIFT_PLAN.md`.

| ID | Status | Work | Dependencies |
|---|---|---|---|
| ACC-501 | DONE | Frozen correlation benchmark and `bench:correlation` CI gate | ACC-201 |
| ACC-502 | DONE | Multiple-comparison correction and inhibitory edges | ACC-501 (DONE) |
| ACC-503 | DONE | Multi-hop mediation/confounder filtering | ACC-501 (DONE) |
| ACC-504 | DONE | Dispersion correction for bursty streams | ACC-501 (DONE) |
| ACC-505 | DONE | Per-regime correlation reliability | ACC-501 (DONE) |
| ACC-506 | MONITOR | Bounded correlation-kernel tunables and safety fixtures | ACC-505 (DONE); #1951 offline fixture slice only |
| ACC-507 | DONE | Bounded cross-event correlation ingestion and liveness proof | ACC-502 (DONE) |
| ACC-508 | DONE | Near-threshold coupling recall gate | ACC-503 (DONE), ACC-504 (DONE) |
| ACC-509 | DONE | Stable situation identity under delayed and repeated input | #1738; #1743 performance follow-up; [evidence](validation/ACC-509-IDENTITY.md); UX-059 integration hold |
| ACC-510 | MONITOR | Evidence-based domain for news-derived situations | #1858; bounded code evidence complete, production monitoring open |

Safety invariant: learned inhibitory evidence remains shadow-only and cannot
change operational scores, confidence, posture, alerts, or delivery rungs.

Phase exit:

- correlation changes improve or preserve frozen precision/recall;
- false learned edges fall on confounded and bursty streams;
- live ingestion supplies bounded cross-event batches and diagnostics witness
  learned-rule pair production;
- tuning cannot bypass the benchmark or safety fixtures.

### ACC-501 — Frozen correlation benchmark and `bench:correlation` CI gate

Status: `DONE`

Owner: Claude
Branch: `claude/acc-501-correlation-benchmark`
PR: #1596

Dependencies: ACC-201 (DONE)

Outcome — delivered:

- `src/services/correlation/__bench__/golden-streams.ts` — 10 frozen
  streams, 378 observations over a fixed 30-day span, with **two levels**
  of planted truth: domain-level `PLANTED_COUPLINGS` (5 causal, plus
  independent / confounded / mediated / inhibitory traps) grading the
  lead-lag miner, and event-level `plantedTruePairKeys()` /
  `decoyEventIds()` grading the engine's built-in rules. Fixed-seed
  jitter, no clock reads, no fetch.
- `src/services/correlation/bench-correlation.ts` — pure replay through
  the **real** miner and two **real** `CorrelateEngine` instances
  (`timer: () => 0`, fixed `now`): pass A built-ins only, pass B with the
  learned rules mined from the same corpus.
- `src/services/correlation/bench-correlation-baseline.ts` +
  `__bench__/bench-correlation-baseline.json` — committed baseline with
  **one-sided** tolerances and exact-equality identity checks (corpus digest,
  rule inventory, whole-report digest) that short-circuit before any metric
  comparison. Identity is the strict half: any change that moves ANY reported
  number — regression *or* improvement — fails and must be re-seeded via
  `npm run bench:correlation -- --seed` into
  `/tmp/bench-correlation-baseline.candidate.json`. Before emitting JSON, the
  seed path compares the candidate against the PREVIOUS reviewed baseline;
  the one-sided tolerances decide whether the new numbers may replace the old.
- `npm run bench:correlation` (`scripts/correlation-benchmark.mts`),
  wired as a step in `.github/workflows/smoke.yml`. Exit codes mirror
  `bench:cognition`: 0 pass / 1 regression / 2 baseline unreadable.
- 174 unit tests in
  `src/services/correlation/__tests__/bench-correlation.test.mts`,
  covering both the corpus (the traps still trap) and the gate (one-sided
  tolerances, zero-tolerance decoy leakage, corpus-drift short-circuit, a
  regression per demonstrated PASS-on-nothing across thirteen review rounds, and
  an exhaustive leaf sweep proving the report digest covers every field).

Gate hardening from the Codex cross-agent review (baseline `schemaVersion: 2`).
Every item below is a way the first cut would have reported PASS on a benchmark
that had stopped measuring anything:

- **Corpus identity is a content digest, not three counts.**
  `goldenCorpusDigest()` (FNV-1a over every observation field, every planted
  coupling, every true-pair key, every decoy id) — timestamps, domains and
  truth labels can all be edited while stream / observation / coupling counts
  hold steady, which is how an easier corpus passes as an improvement.
- **Fails closed on non-finite numbers.** `NaN > tolerance` is false, so a
  missing baseline field or a corrupt report used to satisfy every directional
  check. Both sides of every gated metric are now validated finite first.
  `cappedZ` likewise throws on `NaN` / `−Infinity` instead of mapping them to
  the cap.
- **Usefulness is gated, not only blast radius.** A pipeline that emits zero
  learned rules has zero false positives and zero pair volume — perfect on
  every "lower is better" gate, and dead. `causalLearnedRuleCount` and
  `meanTruePairConfidence` are gated against shrink, so neither the rule
  pipeline nor the confidence kernel can quietly disappear.
- **Discrete false-edge growth is gated at zero.** 22 → 24 significant edges
  moves precision 0.2273 → 0.2083, inside the 0.02 ratio tolerance; on a
  deterministic corpus that is still two new false edges.
- **A perfect miner scores as an improvement.** Zero false edges makes
  evidence separation `null`; coercing it to 0 reported an 8.49 regression for
  achieving exactly what ACC-502..504 exist to achieve.
- **Pair precision divides by DISTINCT pairs.** Two legitimate rules matching
  one planted pair inflated the denominator without the numerator.
- **`--json` emits only JSON on stdout** — the verdict goes to stderr; exit
  codes are unchanged.

Second-round hardening from the same reviewer (baseline `schemaVersion: 3`).
Each of these was demonstrated live: the reviewer edited the corpus or the
report, and the gate still returned PASS.

- **The digest is JSON-encoded, not delimiter-joined.** `['a','b']` and
  `['a,b']` flatten to the same delimited string, so content could move across
  an array boundary — an entity id into a tag, a tag into the next field —
  without moving the hash. `JSON.stringify` quotes and escapes every element,
  so array shape is part of the hashed bytes. Digest `206cda25` → `13cd95ef`.
- **A missing gated metric fails closed, not just a null one.** The separation
  operand excused `null` (legitimate: a perfect miner) via a coercion that also
  excused `undefined`. Deleting `edgeEvidenceSeparation` outright returned
  `{ok: true, reasons: []}`. The null case is now matched exactly and everything
  else falls through to the finite check.
- **Learned rules are gated on FIRING, not on being synthesised.** Counting
  synthesised rules cannot see the install → match path go dark. The new
  `causalLearnedRulePairCount` is gated as *liveness* — no shrink tolerance,
  because shrinking total pair volume is a goal — and trips only when the
  baseline emitted pairs and the live run emits zero while still synthesising
  causal rules.
- **The report must agree with itself.** The perfect-miner exemption trusted
  `falseEdgeCount === 0` without reconciling the five breakdown fields that sum
  to it; setting that one field bought the exemption while 17 false edges sat
  in the detail. Four cross-checks now run before any gate: the false-edge
  breakdown must sum to the total, causal + FP learned rules must equal the
  learned-rule count, and both causal-subset counts must not exceed their
  supersets.
- **The tolerance block is validated too.** It is untyped JSON on disk;
  `couplingRecallDrop: "garbage"` made its comparison `NaN`, and `NaN > tol`
  is false, so the gate reported PASS on a real recall collapse. Unknown keys
  and non-finite / negative values are now rejected before any comparison runs.
- **The distinct-pair denominator has an exercising test.** The live corpus
  emits exactly one pair per key (22 === 22), so the existing
  `distinct <= raw` assertion would stay green if the fix were reverted;
  `gradeEnginePairs` is now driven directly with one pair matched by two rules.

Third-round hardening from the same reviewer (baseline `schemaVersion: 4`).
The round-2 fixes held, but the reviewer demonstrated seven further live PASS
results — each one an edit that removed real measurement while the gate stayed
green.

- **The digest is 128-bit.** A 32-bit FNV digest is brute-forceable in seconds,
  and the reviewer found a preimage: replacing the decoy id `s10-wildfire-wa`
  with a 7-character string reproduced `13cd95ef` exactly, dropping that decoy
  from grading with corpus identity intact. FNV-1a now runs at 128 bits over
  BigInt (still no `node:crypto`, so the module stays renderer-importable).
  Digest `13cd95ef` → `9bf277acf1747bf73f19e30e511b934f`.
- **Causal-rule liveness is proportional, not exactly-zero.** 19 → 1 causal
  learned-rule pairs is the same dead install/match path as 19 → 0, with one
  survivor, and the exact-zero check passed it. Gated at a 0.5 shrink ratio.
- **The baseline must ARM every gate it feeds.** Every gate here is
  baseline-relative, so re-seeding `causalLearnedRulePairCount: 0` disabled its
  gate permanently — and a re-seed is reviewed by a human reading numbers.
  Fifteen baseline fields must now be positive or the run fails.
- **Summaries reconcile against the row-level ledger.** Zeroing
  `falseEdgeCount` *and* all five breakdown fields made the report agree with
  itself and bought the perfect-miner exemption while `edges` still listed 17
  false verdicts. The ledger is now cross-checked, as is `couplingPrecision`
  against the edge counts it is derived from.
- **Positive pair rates require pairs behind them.** Both engine pair counts at
  0 with precision and recall at 1.0 passed — `0 > 0` satisfied the only
  consistency check. Distinct emissions are now a gated metric with a
  zero shrink tolerance, and positive rates over zero pairs are rejected.
- **Impossible values are rejected, not scored as improvements.**
  `pairPrecision: 2` is finite and reads as better than 1.0 against every
  directional check. Rates are range-checked to [0,1] and counts to
  non-negative integers, on both sides.
- **Tolerance validation runs in both directions.** It validated only the keys
  that were present, so `tolerances: null`, a scalar, or a block missing half
  its keys fell back to the compiled defaults and could still pass. The block
  must now be a complete object.
- **The distinct-pair denominator test drives production code.** The round-2
  test computed its own ratio, so reverting the production line to
  `graded.pairCount` left it green. Precision is now computed by an exported
  `enginePairPrecision()` that the report assembly calls, pinned on a graded set
  where the two counts differ.

Fourth-round hardening from the same reviewer (baseline `schemaVersion: 5`).
Eight more live PASS results. The theme has not changed — a gate that reports
PASS on a benchmark that measured nothing — but each round reaches one level
deeper into the reconciliation.

- **The digest is LENGTH-PREFIXED, not separator-framed.** Width was never the
  issue: a separator byte is just another code unit, so hashing `decoy:first`
  then `decoy:second` reaches exactly the state of hashing the single record
  `decoy:first_decoy:second` — two real decoy ids replaced by one synthetic id,
  both traps removed from grading, digest unmoved. Prefixing each record with
  its length makes the encoding injective, so no regrouping of the corpus can
  collide. Digest `9bf277acf1747bf73f19e30e511b934f` → `a0e284431f365d35e1706fe6ca79adc4`.
- **Every tolerance has a ceiling.** Validating tolerances as finite and
  non-negative only stops the NaN class. A block of individually plausible wide
  values (`causalLearnedRulePairShrinkRatio: 1`, `enginePairShrink: 22`, rate
  drops of `1`) disarms every liveness gate at once while the baseline still
  looks armed. Each key now has a per-key ceiling above which it is rejected.
- **An empty edge ledger cannot carry positive miner rates.** Clearing `edges`
  takes every row-level reconciliation with it, and zeroed summaries agree with
  each other — but a miner that reported no edges cannot have scored 22.7%
  precision on them.
- **Coupling recall and the learned-rule summaries reconcile against detail.**
  Recall now cross-checks against the couplings the report itself names as
  missing, and `learnedRuleCount` / `causalLearnedRuleCount` against the
  `edges[].becameLearnedRule` rows that claim them.
- **Pair precision and recall must agree on the count they both imply.**
  `precision × distinct` and `recall × truePairUniverse` are two independent
  routes to the same quantity (true pairs emitted). Requiring agreement, and
  capping the implied count at the universe size, makes `distinct: 23` at
  precision and recall 1.0 — arithmetically impossible, previously a clean pass
  — fail.
- **The causal-pair liveness floor applies PER RULE.** Volumes are 7/6/6 = 19;
  a 0.5 aggregate shrink ratio floors at 9.5, so one rule dying entirely
  (19 → 13) passed. Sums hide their own zeros. The same proportional floor now
  applies to the weakest rule, and the per-rule tally is seeded from the rule
  IDs rather than from emitted pairs — a rule that fired nothing has no pairs
  to group by, and grouping by emission would drop it from the tally entirely.
- **Separation is bounded and each component is range-checked.** z-scores are
  clamped to [2,50], so a separation of means lives in [−48,48]:
  `edgeEvidenceSeparation: 1e300` is not a large separation but a fabricated
  one, and higher-is-better made it read as an improvement. Separately,
  `confoundedFalsePositives: -1` against `unplantedFalsePositives: +3` preserved
  `falseEdgeCount` exactly, satisfying the sum reconciliation with a negative
  count.
- **`edgeEvidenceSeparation` joined the must-arm set.** Re-seeding both sides at
  0 while 17 false edges remain retires the 8.49 → 0 collapse permanently.

One residual is documented rather than claimed fixed: the live corpus emits 22
raw / 22 distinct pairs, so **no** end-to-end assertion driven through
`runCorrelationBenchmark()` can distinguish the raw pair denominator from the
distinct one. It is mitigated structurally — precision is computed in exactly
one place, `enginePairPrecision()` takes a `Pick<>` that does not have the raw
count in scope, and the pair-arithmetic reconciliation fires on any corpus where
the two counts differ — but a corpus that exercises the difference end-to-end
would be a stronger proof.

Fifth-round hardening from the same reviewer (baseline `schemaVersion: 5`, now
pinned by exact equality rather than a floor). Six more findings, four of them
live PASS results on a benchmark that had stopped measuring.

- **Schema version is pinned, and the digest must be a digest.** A baseline
  written before a field existed reads that field as `undefined`, which is not
  a number, which no directional comparison rejects; `schemaVersion` is now
  compared against a pinned `CORRELATION_BENCH_SCHEMA_VERSION` constant. Worse,
  corpus identity was checked with `===` on two values that could both be
  absent — `undefined === undefined` is the identity gate passing on the absence
  of identity. Both operands must now match a 32-hex-character pattern before
  any number below them is treated as comparable.
- **Every must-arm field is paired with its tolerance floor.** A field seeded
  positive still disarms its gate if the tolerance that reads it is itself set
  to the width of the metric. The must-arm set and the per-key ceilings are now
  one table, so a gate cannot be armed on one side and disarmed on the other.
- **Internal consistency is checked on the BASELINE too, not only the report.**
  Every reconciliation ran against the live run; the committed baseline — the
  side a human edits — was trusted. `learnedRuleFalsePositives: 99` in the
  baseline sailed through.
- **A rate implies a whole number of things.** A rate is a ratio of two
  integers, so `rate × denominator` must land on an integer within the 4dp
  rounding slack. `pairPrecision: 0.5123` over 22 distinct pairs implies 11.27
  true pairs — a value no grading pass can produce, and previously a clean
  improvement over 0.2273.
- **The gate re-derives the summaries from a row-level ledger.** Round 4 caught
  summaries that disagreed with each other; the reply was summaries that agreed
  because they were all written by the same hand. `CorrelationBenchReport` now
  carries `edges[]` and `pairs[]` — per-edge support/lift/z/verdict and per-pair
  rule ids/confidences — and the gate re-derives `edgeEvidenceSeparation`,
  `pairPrecision`, `pairRecall`, `meanTruePairConfidence`, `enginePairCount` and
  `decoyPairsEmitted` from them, checks every row against the miner's own
  thresholds (`minLift 2` / `minZ 2` / `minSupport 3`), and rejects
  `minedEdgeCount` below the number of edges that survived them. Forging a
  summary now means forging a self-consistent corpus of rows behind it.
- **The digest claims unique decodability, not collision resistance.** The
  round-4 length-prefix framing makes the encoding injective — a regrouping of
  the corpus can no longer collide for free. That is a property of the framing.
  The recurrence itself is a custom FNV-like function over UTF-16 code units,
  not a cryptographic hash, and the comments no longer imply otherwise.

Sixth-round hardening from the same reviewer (baseline `schemaVersion: 6`,
corpus digest `a0e2844…` → `8411c23a6f009f2245ec779a7593685e`). Round 5 answered
"the summaries agree with each other" with a row-level ledger; round 5's ledger
then answered for itself. Five P1 + two P2 findings, all one defect: **the rows
carried their own conclusions.** Each row stated its own `verdict`, its own
`isTruePair`, its own `decoyEmissions`, and the gate believed them — so
rewriting every endpoint to a fabricated id still returned PASS, because the
rows and the summaries were written by the same pass and only ever checked
against each other.

- **The gate imports planted truth and derives every conclusion.**
  `bench-correlation-baseline.ts` now imports `plantedCouplingIndex`,
  `plantedTruePairKeys`, `decoyEventIds` and `pairKeyFor` from
  `__bench__/golden-streams.ts` directly. Each edge row's verdict is re-graded
  from its `from`/`to` endpoints; each pair row now carries `eventIdA`/`eventIdB`
  so the gate can rebuild its key, re-look-up planted truth, and re-derive
  whether the pair touches a near-miss decoy. Truth comes from the corpus or it
  is not truth.
- **The five false-positive categories reconcile individually.** They summed to
  `falseEdgeCount`, so any reassignment between them was free — and the sum is
  what hides which trap the miner actually fell into. Each category is now
  reconciled against the rows that carry that verdict, and the causal row count
  against the recovered count implied by `couplingRecall` and `missingCouplings`.
- **Edge dedupe keys on the directed pair alone.** It included the lag window,
  so one causal coupling reported at two windows counted twice — padding that
  raises precision. The miner emits one edge per pair; a repeat is now rejected.
- **The built-in rule inventory is pinned by exact set equality.** Deleting a
  rule deletes the pairs it would have emitted, which reads as a smaller — and
  therefore better — denominator. The report carries `builtInRuleIds`, and a
  baseline that omits the list, or ships an empty one, fails closed.
- **`minedEdgeCount` is a gated metric, not just a floor.** A miner that stops
  mining improves precision *and* separation: fewer candidates, fewer false
  positives. The candidate count is the only number that falls, so it now has
  its own shrink tolerance and its own must-arm entry.
- **Decoy leakage is absolute zero on both sides.** The check was
  baseline-relative, so a baseline that admitted one leak licensed one leak
  forever. Neither operand may emit a decoy pair.
- **`pairKeyFor` is injective.** `${a}::${b}` made `('a','b::c')` and
  `('a::b','c')` one key, silently merging two distinct pairs into one ledger
  row. Each id is now length-prefixed, the same framing the corpus digest uses.
  This is what moved the digest, and the baseline was re-seeded for it.

Seventh-round hardening from the same reviewer (baseline `schemaVersion: 7`,
corpus digest unchanged at `8411c23a6f009f2245ec779a7593685e` — nothing here
perturbs the corpus). Round 6 made every EDGE and PAIR conclusion derivable from
planted truth. The reviewer then showed that the conclusions round 6 did not
reach were still authored by the pass that reported them: three P1 + two P2 + one
P3, each demonstrated as a mutation that PASSED the round-6 gate.

- **Pass B has a row ledger too.** The four learned-rule counters (`101 / 19 /
  [7,6,6] / 6`) had no row-level witness at all: forcing the second engine pass
  to emit nothing and restoring the four numbers returned PASS. The report now
  persists `learnedPairs` — one row per (learned rule, event pair) with both
  endpoints — and the gate derives all four counters from it. The row key is
  length-prefixed (`${ruleId.length}:${ruleId}${key}`) for the same reason
  `pairKeyFor` is: a bare separator is not a boundary.
- **The causal roster is re-derived from the graded edge rows.** It decides
  which learned emissions count as causal volume, so authoring it next to the
  grading launders a false rule's pairs. `checkCausalLearnedRoster` rebuilds it
  with `learnedRuleId()` from the edges graded causal against planted truth.
- **Rules are probed, not just inventoried.** An id in `builtInRuleIds` proves a
  rule is REGISTERED, not that its matcher still decides anything: five of the
  nine built-ins fire nowhere in the corpus, and forcing all five to return
  false left every number — and the verdict — unchanged. `__bench__/rule-probes.ts`
  gives each of the nine a positive fixture and a near-miss violating exactly one
  clause; the fixtures sit OUTSIDE the corpus, so they perturb no metric and no
  digest. A missing probe fails as loudly as a failing one. `ruleCoverage` (which
  four rules actually emit) is pinned by set equality and re-derived from the
  pair ledger, and a pair emission attributed to a rule the graded pass never
  registered is rejected.
- **Confidence cannot be a placeholder.** An exact 0 or 1, or one constant
  across the whole ledger, means the kernel ranked nothing — and every mean-based
  gate reads that as a clean score.
- **The baseline's false-positive breakdown is gated per category.** Rewriting
  `2/1/0/0/14` to `0/0/0/0/17` preserved the total the gate read and retired the
  confounded and mediated traps in silence. Each category now has its own
  zero-growth gate.
- **Edge rows validate their own window and their null coupling.** `windowHours`
  must be one of the miner's configured windows (`DEFAULT_WINDOWS_MS`), and
  `lift` and `zScore` are the same zero-chance-rate division — nulling every
  lift while keeping 22 finite z-scores bought the infinity exemption.

Eighth-round hardening from the same reviewer (corpus digest still unchanged).
Round 7 gave every conclusion a row-level witness. The reviewer then showed the
remaining soft spots are the numbers the gate never RE-DERIVES — five mutations,
each demonstrated as a PASS against the round-7 gate:

- **The mined-candidate count has a ceiling, not just a floor.** It was gated
  for shrink only, so `minedEdgeCount: Number.MAX_SAFE_INTEGER` passed. The
  miner tests each ordered pair of OBSERVED domains at each configured window,
  and that product (1088 here) is a hard upper bound on any run.
- **Pinned rosters are sets on the live side too.** Set equality is
  symmetric-difference, so a repeated id is invisible to it — and the inventory
  is what the per-rule counters are denominated in. Repeats are now rejected.
- **Coverage probes must name a registered rule.** Probes are counted, so an
  invented passing probe was free coverage; a probe outside the inventory the
  graded pass registered is rejected.
- **Edge evidence has to look like a measurement.** Every threshold on a row is
  a per-row FLOOR, so one admissible constant repeated across all 22 rows
  cleared all of them, and separation — derived from those same z-scores —
  agreed. A constant `support`, `lift` or `zScore` column is rejected: a miner
  that ranked nothing is not mining.
- **Edge endpoints must be domains the corpus observed.** "Not in the planted
  index" and "not in the corpus" were the same answer, so renaming the 14
  false-positive rows to invented domains kept them graded `unplanted` and
  reconciled against every summary.

Ninth-round hardening, and the one that ends the sequence. Eight rounds all
found the same shape of defect, because eight rounds all answered the same
question: *could* a run have produced these numbers? A careful enough forgery
answers yes every time — the reviewer deranged all 22 pair attributions onto
other registered rules, replaced every edge-evidence field with varied
admissible values and recomputed the separation off them, rebuilt the 101-row
pass-B ledger out of four rows citing a nonexistent rule, and deleted seven
advertised measurements outright. Each returned PASS.

The corpus is frozen and `runCorrelationBenchmark()` is deterministic and takes
no inputs, so the gate does not have to keep inferring. It now RE-RUNS the
benchmark and requires the submitted report to reproduce it field for field
(`checkReportIsReproducible`, memoized, reported as field paths). Every
self-authored number becomes uncheckable-in-principle → impossible. This runs
LAST: the named checks above still fire first, because a specific reason is what
a human re-seeding a baseline needs to read.

Two consequences worth stating plainly:

- **It does not block a real improvement.** The comparator re-runs the same
  miner the report came from, so when ACC-502 corrects the miner, both sides
  move together and only the baseline-relative gates have an opinion. What it
  blocks is a report that no run produced.
- **The constant-column heuristic was deleted, not kept as defence in depth.**
  It rejected a legitimate report whose ten edge rows naturally shared a support
  of 6. A heuristic that guesses at "did this measure anything" is strictly
  worse than re-deriving the answer, and worse than nothing when it is wrong.

Three gaps re-derivation does not close, because they are on the BASELINE side —
a committed file, with no run to reproduce it from — and each is now checked
directly: `minedEdgeCount` below its own `significantEdgeCount` (which licensed
the live candidate population collapsing from 256 to 22), `minedEdgeCount` above
what the corpus can produce (the ceiling was ordered-pairs × windows; the miner
returns one best window per ordered pair, so it is 272, not 1088), and a padded
pinned roster (the set check ran on the live side only).

Tenth-round hardening — the last circular seam. Re-derivation proves the report
matches THIS commit's producer, and nothing more: a change *inside*
`runCorrelationBenchmark()` moves the report and the comparator's re-run
identically, and the gate agrees with itself. The reviewer injected the
round-nine forgeries into the producer instead of the report — deranged pair
attribution, 101 learned-pair rows collapsed to four (one citing
`learned:not-real->not-real`), forged probe text, an advertised metric deleted —
and every one returned `ok: true, reasons: []`. None of them move an aggregate
the committed file pins.

`reportDigest` (`schemaVersion: 9`) is the anchor that lives outside the
process: a 128-bit digest over the WHOLE report, written into
`bench-correlation-baseline.json` by the human who re-seeded it, so no source
change can move it along with itself. Both producer-side forgeries above now
fail the gate.

Round 11 found the first cut of this anchor pinned the wrong half. At
`schemaVersion: 8` it covered only the row-level ledgers (edges / pairs /
learned pairs / probes), which left the SUMMARY layer — where the advertised
measurements live — pinned by nothing but in-process re-derivation: deleting
`meanCausalEdgeStrength` or `meanCausalEdgeZ` inside the producer, or forging
`causalCouplingsLostToCap`, still returned `ok: true, reasons: []`. It now
covers every field, containers included: an array emits its length and an
object its sorted key list before their contents, so a deleted field reads as a
changed shape rather than merely as a shorter run. An exhaustive leaf sweep in
the test file perturbs every leaf of the live report in turn and requires the
digest to move, so the coverage claim is asserted field by field rather than by
argument.

Numbers enter the digest rounded to 9 dp. At the original 4 dp a uniform
`strength - 0.00001` across the producer reproduced the committed digest
exactly; values live in `[0, 50]` where a ULP is ~1e-14, so 9 dp keeps about
five orders of margin over the last-bit noise of `Math.log`/`Math.exp` — which
are implementation-defined, and a digest that flaked between a macOS seed and
Linux CI would be deleted within a week — while shrinking the blind band to
1e-9.

The walk that compares a report to its re-run is descriptor-based
(`Reflect.ownKeys` + `getOwnPropertyDescriptor`, data descriptors only, value
read once from `descriptor.value`), so an accessor cannot answer the shape check
and the value check differently, and a non-enumerable own property cannot ride
along invisibly. A Proxy that lies CONSISTENTLY through both traps is out of
scope and documented as such — it would have to reproduce the live run field for
field, which is what the digest is computed over.

Re-seeding is one command rather than a hand-transcription of thirty numbers:
`npm run bench:correlation -- --seed` emits the complete baseline block from the
live run, carrying `note` and `tolerances` over verbatim because those encode
human judgement. A test round-trips the emitter against the committed file field
for field, so a hand-edit that quietly widens a tolerance shows up as a test
failure rather than as a gate measuring something nobody reviewed.

The cost is explicit and intended, and it revises the header contract: a real
change to the miner now fails on IDENTITY and must be re-seeded in a reviewed
diff. Tolerances stay one-sided and still govern everything after a re-seed;
what is gone is the ability for a change that moves the ledgers to pass in
silence. The failure message says which reading applies.

Two narrower defects closed in the same round:

- **A perfect miner could pass the gate and then not become the baseline.**
  Zero false edges means `edgeEvidenceSeparation` is `null`, and the committed
  side demanded a finite, positive number — so the ACC-502..504 goal state was
  un-seedable. It is nullable now, legal *only* when the same baseline pins
  `falseEdgeCount: 0`, with the separation gate ceding to `falseEdgeGrowth`.
- **The reproduction walk accepted a report that owned none of its fields.**
  `Object.create(realReport)` has zero own keys, serializes as `{}`, and answers
  every read from the prototype — it reproduced exactly. The walk now compares
  own enumerable key SETS, rejects non-plain prototypes, symbol keys and extra
  own properties (including array-object properties), and uses `Object.is`, so
  `-0` no longer equals `0`.

Round 12 (`schemaVersion: 10`) closed the last two places where the digest
covered a *field* but not the *claim* that field stood for. No graded number
moved in the re-seed — every metric in the table below is identical to
`schemaVersion: 9`'s.

- **Rule coverage probes recorded verdicts, not what was tested.** Each probe
  carried two booleans and free text, so a near-miss fixture could be re-aimed
  at a clause the rule still has — move `n1b.sourceId` off GDACS *and* delete
  the earthquake→tsunami distance clause, and both booleans stay true about a
  clause that no longer exists, with the report byte-identical. Probes now carry
  `fixtureDigest`: a digest over every field of the positive and negative
  fixtures plus the expected outcomes, canonicalised key-order-insensitively.
  Re-aiming a fixture lands in a reviewed diff.
- **The pair ledger erased direction and edge semantics before hashing.** Rows
  stored a sorted key with parallel `ruleIds` / `confidences` arrays, so
  rewriting a rule from `causal-candidate cause→effect` to
  `contradicts effect→cause` — two different claims, mapped differently into the
  evidence graph at `situation-store-v2.ts:335` — produced an identical report.
  Emissions are first-class rows now (`ruleId`, `edgeType`, and the endpoints in
  EMISSION order), and the gate rejects an emission whose endpoints do not build
  the row's own key. The pair KEY stays unordered on purpose: planted truth is
  about two events being related, not about which came first.

Two narrower items from the same round:

- **The digest said "something moved" without saying what.** A `witnessed` block
  now pins by value the five advertised-but-otherwise-ungated measurements
  (`meanCausalEdgeStrength`, `meanCausalEdgeZ`, `meanFalsePairConfidence`,
  `confidenceSeparation`, `causalCouplingsLostToCap`) plus one digest per
  ledger, and is checked immediately *before* the whole-report digest — so a
  re-seed diff names which measurement moved instead of only asserting that one
  did.
- **A tolerance test asserted its own input.** It fed the committed tolerances
  back through the seeder and checked they came out unchanged, which passes for
  any value. It now feeds a hand-edited block and proves the seeder transcribes
  rather than generates, and a second test proves the real defense —
  `TOLERANCE_CEILINGS` rejects a widened tolerance that tries to launder itself
  through a re-seed.

Round 13 (`schemaVersion: 11`) found that each round-12 fix had been applied to
half of the surface it named. Every case below was reproduced as a live
`{ok: true, reasons: []}` against the shipped `schemaVersion: 10` gate. No
graded number moved in the re-seed.

- **The learned-pair ledger still counted.** Round 12 made emissions
  first-class rows in `BenchPairRow` and missed `BenchLearnedPairRow`, which
  kept `emissions: number`. Rewriting every learned rule from
  `causal-candidate` to `contradicts` — the opposite assertion, and a different
  evidence edge downstream — left all 101 rows and the report digest
  byte-identical. Learned rows now carry the same `BenchPairEmission[]`, and
  every emission must name its own row's rule and hash to its own row's key.
- **Probes pinned what was asked, not what was answered.** Five of the nine
  shipped rules never fire over the golden corpus, so the probe row is their
  only observation anywhere in the benchmark. Inverting `airquality-wildfire`
  to `contradicts` preserved both probe booleans, the fixture digest and the
  report digest. Probes now record `positiveEdgeType` and `positiveDirection`
  (the emitted endpoints in EMISSION order), and the gate range-checks both.
- **One clause per rule is not coverage.** The earthquake→tsunami near-miss
  held the GDACS source gate valid and varied only distance, so deleting the
  source clause left the rule accepting any nearby humanitarian event while the
  probe still reported a clean rejection. Near-misses are now *patches* on the
  positive fixture, one per independently-defeatable clause — **59 clauses
  across 9 rules**, up from 9 — so a near-miss cannot drift from its positive
  except in the field it names. Two clauses per rule is an enforced floor and
  duplicate clause labels are refused.
- **A measured engine finding fell out of writing those fixtures.**
  `domainMatches()` (`correlate-engine.ts:208`) is a DISJUNCTION over the pair:
  `domainSet.has(a.domain) || domainSet.has(b.domain)`. Moving one event out of
  a rule's declared domains does not reject the pair — `CorrelationRule.domains`
  constrains considerably less than its name suggests. The domain-gate
  near-misses move both events.
- **The witnessed list comparison was not injective.** `causalCouplingsLostToCap`
  was compared through `.join(',')`, so the single element
  `"macro->maritime,space->infra"` compared equal to the real two-element array
  and passed. Lists now compare through JSON, which keeps element boundaries.

Round 14 closed the reseed bypass found in the final independent review. The
normal exact-identity comparator was sound, but `--seed` generated a candidate
from the live report and never compared its metrics to the baseline it was
replacing. Redirecting stdout directly onto the tracked JSON was worse: the
shell truncated the previous evidence before the process could read it.

- `compareCorrelationBenchReseedToPrevious()` validates the previous reviewed
  anchors, substitutes only the candidate's `reportDigest`, `witnessed`, and
  `ruleCoverage` into a private comparison view, and then runs the unchanged
  normal comparator. Schema, corpus identity, built-in rule inventory, all old
  metric values, all old tolerances, liveness floors, and blast-radius ceilings
  remain the reference. Same-corpus improvement may seed; regression,
  malformed prior evidence, and corpus drift fail closed.
- `--seed` refuses a disallowed candidate with exit 1 and no JSON on stdout.
  Every instruction writes to
  `/tmp/bench-correlation-baseline.candidate.json`, never to the tracked
  baseline.
- Pull-request and merge-queue CI extract the baseline from the base commit
  whenever the tracked baseline changes and run this reseed guard before the
  normal exact-identity benchmark. Editing the candidate and then comparing it
  only to itself cannot bypass the previous baseline in CI.
- Focused red/green and strict mutation evidence is recorded in
  `docs/validation/ACC-501-MUTATION-PROOFS.md`.

Round 15 (`schemaVersion: 13`) attacked the round-13 gate itself — a separate
audit from the round-14 reseed work above, landed after it. Every case below was
reproduced as a live `{ok: true, reasons: []}` against the shipped gate. No
graded number moved in the re-seed: round 15 adds observations, it does not
change engine behaviour.

- **The probes reported without being asked.** Deleting all 73 near-miss engine
  executions and hardcoding `rejected: true` left every digest in the report
  byte-identical, because the honest answer to those questions was also `true`.
  Truthful output is not evidence that a question was asked. The gate now runs
  the fixtures itself (`__bench__/rule-probe-verify.ts`, a deliberate second
  implementation) and refuses any verdict its own execution does not reproduce.
- **Near-misses were not boundary-adjacent, and disjunctions had no per-branch
  positive.** A near-miss at 400 km against a 150 km radius cannot see the
  radius widen to 200 km; a positive satisfying BOTH branches of an OR cannot
  see one branch die. Clauses went 59 → 73 with boundary-adjacent cases
  (155 km, 24 h 1 min), and every disjunctive branch now has its own isolated
  positive.
- **Every fixture was antecedent-first.** `correlate-engine.ts:177` retries
  `(b, a)` when `(a, b)` misses; deleting that branch changed nothing in the
  benchmark. Each positive is now also fed back-to-front and `reversedMatched`
  is pinned.
- **The evidence projection was unobserved.** Inverting `EDGE_TYPE_MAP` in
  `situation-store-v2.ts` made every situation edge assert the opposite
  relationship while every benchmark number held. Emissions now carry the real
  `pairToEdge()` output, checked against a restated table the gate owns — the
  second opinion, not an import of the map under test.
- **Learned-rule RETIREMENT was never exercised.** `runEngine()` builds a fresh
  engine per pass, so every learned-rule number described an install. Removing
  `engine.unregisterRule()` from `syncLearnedRules()` moved nothing here while a
  retired coupling stayed registered and kept matching live events — and the
  function still reported it removed. A live resync probe now reads the engine's
  inventory after a retirement instead of trusting the returned counters.
- **`detectedAt` and the confidence BREAKDOWN left no trace.** `new Date(0)` on
  every pair moved no count and no digest, though live pairs would have been
  discarded as ancient; and the scalar confidence hid which factor produced it.
  Both are in the emission ledger now.
- **`--seed` could not gate itself.** Found independently in this audit; already
  closed by the round-14 reseed guard above, so round 15 changed nothing here.

Seed measurements (uncorrected miner, 2026-07-30):

| Metric | Value |
|---|---|
| Coupling precision | 22.7% (5 causal of 22 significant, 256 mined) |
| Coupling recall | 100% (no planted causal coupling missed) |
| False positives | confounded 2 · mediated 1 · independent 0 · inhibitory 0 · unplanted 14 |
| Edge evidence separation (mean z) | 8.49 (causal 15.11 vs false 6.62) |
| Learned rules | 12 synthesised, 9 from non-causal edges |
| Engine pair precision / recall | 100% / 100%, 0 decoy pairs |
| Learned-rule pair blast radius | 101 pairs |

Findings the benchmark surfaced, each now a concrete target:

- `significantEdges()` applies **no** multiple-comparisons correction and
  **no** de-clustering — only three fixed thresholds (`minLift 2`,
  `minZ 2`, `minSupport 3`). CLAUDE.md and `docs/CORRELATION_NEXTGEN_PLAN.md`
  describe Bonferroni correction and de-clustered trials that do not exist
  in the code; **ACC-502 is what makes those claims true.**
- Of the 14 unplanted edges, 6 are a *systematic* near-coincidence that
  will survive a Bonferroni correction (z=4.63 vs z_crit≈3.66 at 256
  tests) and 8 are weak incidental noise a correction should kill — so
  ACC-502 alone is not sufficient.
- `LeadLagEdge.strength` **saturates**: every causal edge scores exactly
  1.0 and false edges average 0.9498, a separation of 0.05. That nearly
  flat ranking is what decides which 12 edges survive
  `MAX_LEARNED_RULES`, and it is why two genuinely causal couplings
  (`macro->maritime`, `space->infra`) were evicted in favour of burst
  artefacts. The gated separation metric therefore runs on the raw
  z-score, which has real dynamic range; `edgeStrengthSeparation` is kept
  as reported-only evidence of the defect.
- The engine's built-in rules are already perfect on event-level truth,
  so **all** the available headroom in Phase 5 is in the miner.

### ACC-502 — Multiple-comparison correction and inhibitory edges

Status: `DONE`

Owner: Codex
Branch: `codex/acc-502-multiple-testing-inhibition`
PR: #1624

Dependencies: ACC-501 (DONE)

Outcome — delivered:

The shadow-only operational boundary was explicitly approved on 2026-08-04
after independent review showed that dampening an observed A+B compound would
reverse the semantics of “A suppresses future B.”

- the lead-lag miner now reports the complete pre-filter hypothesis family and
  applies a two-tailed Gaussian union-bound threshold across every eligible
  ordered domain pair and configured lag window;
- zero-support candidates remain in the family denominator, while promoting
  and inhibitory results use separate discriminated types and fail closed on
  invalid configuration;
- inhibitory evidence requires at least five antecedents, a 20% expected event
  rate, lift at or below 0.5, and a negative z-score beyond both the fixed and
  family-adjusted thresholds;
- inhibitory absence is right-censored against an explicit observation end:
  incomplete follow windows remain pending, post-boundary events are excluded,
  and silent covered time contributes to the inhibitory base rate without
  changing promoting-edge statistics. Calls without a coverage boundary fail
  closed for inhibition;
- only promoting edges can become learned correlation rules; inhibitory
  evidence is bounded, expiring, fail-safe-on, and evaluated in shadow with
  direction- and window-aware confirmed/refuted/pending counts. It has no path
  into operational scores, confidence, posture, alerts, or delivery;
- successful refreshes that admit no inhibition now clear both the active
  snapshot and its diagnostics atomically; disabled and error paths retain
  distinct statuses, and invalid publication times fail closed;
- identifier-free liveness diagnostics distinguish offline replay from live
  ingestion and flag three consecutive singleton live batches when learned
  rules are installed but cannot produce event pairs;
- the frozen benchmark migrated once from schema 11 to 12, pinning the prior
  corpus/report/stream digests and permitting only the reviewed inhibitory
  fixture change.

Verification evidence:

- `npm run test:correlation`: 384 pass / 0 fail;
- `npm run test:intelligence`: 587 pass / 0 fail;
- `npm run test:algorithms`: 307 pass / 0 fail;
- `npm run test:diagnostics`: 384 renderer pass / 0 fail plus 27 MCP/sidecar
  diagnostics pass / 0 fail;
- restored ACC-502 mutation selection: 33 pass / 0 fail after 29 independently
  applied and checksum-restored mutations;
- `npm run typecheck:all`: pass;
- `npm run bench:correlation`: PASS over 10 streams / 469 observations, with
  5/5 causal promoting couplings recovered, 1/1 inhibitory coupling recovered,
  0 inhibitory false positives, 12 promoting false positives, and no decoy
  event-pair emissions. The family contained 272 ordered pairs x 4 windows =
  1,088 hypotheses and used `zcrit = 4.6218991511`; the right-censored S9
  inhibitor retained 28 mature trials with expected rate 0.503415 and
  `z = -5.327765`.

Known limitation and rollback:

- production currently calls `SituationStoreV2.ingest()` with singleton event
  batches. ACC-502 diagnoses this fail-closed instead of adding unbounded
  history or work to the hot path; ACC-507 owns the bounded ingestion repair;
- rollback is removal of inhibition snapshot publication/shadow diagnostics and
  restoration of the schema-11 benchmark, without changing operational scores
  or built-in safety-notification rules.

### ACC-503 — Multi-hop mediation/confounder filtering

Status: `DONE`

Landed: main `a7947ac4` ("fix: prevent spurious correlation rules"), jointly
with ACC-504. Recorded retroactively — the implementation shipped without the
tracker row being flipped, and this section documents it after the fact.

PR: #1661

Dependencies: ACC-501 (DONE)

Outcome — delivered:

- `lead-lag.ts` gained a `RedundancyKind` discriminator (`chain`, `fork`,
  `reciprocal`, `inhibitory-reverse`) and an `EdgeRedundancy` annotation
  carrying the mediator and the explained fraction;
- `explainedByChain()` demotes a direct A→B when compatible A→M and M→B edges
  account for it, and `explainedByFork()` demotes it when a common antecedent
  drives both endpoints — the observed-fork case that a family-wise correction
  cannot reach, because a real common cause produces a genuinely significant
  shortcut;
- reciprocal within-burst pairs are demoted as directionally ambiguous, and a
  promoting edge cannot survive alongside its own significant inhibitory
  reverse;
- redundancy is applied in stages (inhibitory-reverse and reciprocal first,
  then chain, then fork over the chain-filtered set) so a demoted edge cannot
  serve as another edge's explanation;
- demoted edges are **retained as evidence** and excluded only from
  `promoting`, so `learnedRulesFromEdges()` cannot synthesise a rule from a
  mediated or confounded shortcut while the observation itself survives for
  inspection.

The six systematic near-coincidence edges (z = 4.63) that the ACC-501 baseline
flagged — the S2 grid-storm anchors sitting a fixed interval ahead of the S8
chain triplets — are indeed rejected in the schema-13 result, but **not by this
filter**: they carry no redundancy annotation, and it is ACC-504's admission
gates that reject them (Holm-adjusted p ≈ 0.216, posterior ≈ 0.785, negative
expected utility). Cross-agent review corrected an earlier draft that credited
the rejection to ACC-503 and asserted the edges would survive "any"
multiple-comparisons correction; the exact-binomial-Holm result disproves that
assertion.

### ACC-504 — Dispersion correction for bursty streams

Status: `DONE`

Landed: main `a7947ac4`, jointly with ACC-503.

PR: #1661

Dependencies: ACC-501 (DONE)

Outcome — delivered:

- automatic per-domain declustering (`inferDeclusterGaps()` +
  `declusterDomainEvents()`, enabled by default via `decluster ?? true`)
  collapses burst pseudo-replication before any rate is estimated, so a single
  storm system or market shock contributes one independent antecedent rather
  than dozens;
- the significance test moved from the normal approximation to **exact
  binomial tails**, which is what the low-single-digit support counts in this
  corpus actually warrant;
- each ordered domain pair is treated as **one hypothesis across lag windows**
  rather than four, and **Holm** family-wise correction is applied over the
  eligible pair family, with Benjamini-Hochberg q-values retained as
  diagnostics. This supersedes the two-tailed Gaussian union bound recorded
  under ACC-502;
- zero-support candidates are padded into the family denominator so the
  correction cannot be weakened by candidates that never generated a test;
- `strength` became a beta-binomial posterior probability (bounded), and
  ranking moved to `rankingScore = posteriorLogOdds` — unsaturated, which
  repairs the near-flat cap ordering that `edgeStrengthSeparation = 0.05`
  measured. Expected utility enforces a 4:1 false-positive cost at the
  promotion decision.

Combined ACC-503 + ACC-504 benchmark movement, at unchanged recall 1.0:

| Metric | ACC-502 (schema 12) | ACC-503 + ACC-504 (schema 13) |
|---|---|---|
| Coupling precision | 0.2941 | 1.0 |
| Significant edges | 17 | 5 |
| False edges | 12 | 0 |
| Learned rules | 12 | 5 |
| False learned rules | 7 | 0 |
| Learned-pair blast radius | 102 | 32 |

All five planted causal couplings and the planted inhibitory edge remain
recovered; inhibitory precision and recall stay at 1.0/1.0.

Correction (cross-agent review, 2026-08-24): an earlier draft of this table
claimed cap evictions fell from 2 to 0. That was wrong — the schema-12 baseline
already recorded `causalCouplingsLostToCap: []`, so no causal coupling was ever
evicted at `MAX_LEARNED_RULES` and the movement was 0 to 0. The precision gain
came from rejecting false edges, not from freeing cap slots.

Verification evidence (re-run independently on a clean worktree at main
`8da854fe`, 2026-08-24):

- `npm run test:correlation`: 430 pass / 0 fail;
- `npm run bench:correlation`: PASS within tolerance of the committed
  schema-13 baseline — 5 significant of 257 mined, 5/5 planted couplings
  recovered, 0 false positives in every category (confounded, mediated,
  independent, inhibitory, unplanted), 5 rules synthesised with 0 from
  non-causal edges, pair blast radius 32.

Known limitation:

- benchmark recall is measured only against couplings that clear the admission
  gate by a wide margin. Recall near the decision boundary is unmeasured —
  ACC-508 owns closing that gate.

Note on the decision boundary (corrected in cross-agent review, 2026-08-24):
promotion is a conjunction, not a z threshold —

```text
lift >= 2 && support >= 3 && zScore >= minZ (default 2)
  && adjustedPValue <= alpha (0.05, Holm over the eligible pair family)
  && posteriorProbability >= 0.8
  && expectedUtility > 0
```

`criticalAbsZ` (4.6219) gates **inhibitory** edges only — see
`isInhibitorySignificant()`. Any reasoning that treats `criticalAbsZ` as the
promoting-edge threshold, including margin ratios computed against it, is
measuring the wrong boundary.

### ACC-505 — Per-regime correlation reliability

Status: `DONE`

Claim: draft [#1856](https://github.com/bradleybond512/crystal-ball/pull/1856), `codex/acc505-regime-reliability`. Approved design: [regime reliability](plans/2026-11-04-acc505-regime-reliability.md). Local implementation verified: 21 focused checks, 453 correlation checks, 51 selected suites and 33 caught mutations. [QA and replay evidence](validation/ACC-505-REGIME-RELIABILITY.md). Scoped acceptance covers the five-outcome threshold, unchanged pooled fallback and bounds, immutable outcome-time tags, bounded aggregates, chronological replay, mutation evidence, type checks and independent reviews. Prospective production uplift remains unproven. Bradley authorized reconciliation, publication and merging; installation and deployment remain paused.

Evidence: #1856 (candidate completion PR); [QA and replay evidence](validation/ACC-505-REGIME-RELIABILITY.md). DONE records the bounded code/replay acceptance, not production accuracy uplift.

Priority: A

Dependencies: ACC-501 (DONE)

`reliabilityForRule()` returns a single unconditional multiplier in `[0.5, 1.5]`
per rule, neutral at 1.0 until the rule has ≥5 resolved outcomes. A rule that is
reliable during a calm epoch and unreliable during a regime shift — the case the
product most needs to distinguish — is averaged into one number, so the engine
applies calm-epoch reliability to shift-epoch predictions and vice versa.

Tag each `correlation-calibration.ts` ledger entry with the active BOCPD shift
state at outcome-record time (`RegimeShift` already carries `metric`,
`detectedAt`, `direction`, and `changeProbability`). Compute per-rule Brier both
overall and per-regime; the engine's reliability provider prefers the
regime-conditional bucket when that bucket's n is large enough to be worth
trusting, and falls back to the overall multiplier otherwise, keeping the
existing shrinkage so a thin bucket cannot swing the multiplier. The fallback
threshold must be stated in the code and asserted in a test, not left implicit.

Constraint: the regime tag is recorded at outcome time, never back-filled from
the current regime at read time — back-filling would let a later shift rewrite
the reliability of predictions that resolved under different conditions.

### ACC-506 — Bounded correlation-kernel tunables and safety fixtures

Status: `MONITOR`

Evidence: #1951 covers offline spatial decay only.
Review after: 2026-12-28
Exit condition: Verify the remaining bounded parameters and safety fixtures,
then complete chronological evaluation on settled outcomes before considering
any live promotion. Retain the fixed defaults pending that evidence.

Priority: A

Dependencies: ACC-505

Claim: [PR #1951](https://github.com/bradleybond512/crystal-ball/pull/1951), `codex/acc506-offline-dec8`. ACC-505 is DONE: [PR #1856](https://github.com/bradleybond512/crystal-ball/pull/1856) merged with its five-outcome regime threshold and pooled fallback covered by [verification evidence](validation/ACC-505-REGIME-RELIABILITY.md). This resolves the former waiting condition.

Offline evidence: [spatial-decay fixture and mutation proof](validation/ACC-506-OFFLINE-SPATIAL-DECAY.md). The remaining knobs and chronological validation are still open.

Approved scope for this slice: offline spatial-decay fixtures only, using the real kernel. The live entry point must keep its fixed defaults even when an offline candidate or stored override exists. No production registry, automatic tuning, live data, or promotion. The full task remains open; this slice does not prove production accuracy gains.

The `edge-confidence.ts` kernel multiplies six factors —
`base × temporal × spatial × entity × reliability × regime`, clamped to
`[0.2, 1]`. Several of those factors are dynamic inputs; what is hard-coded is
the kernel's own parameters (the per-factor clamp bounds and the value floor).

Two things are missing, and both are required: the kernel parameters are not
declared as bounded tunables, **and** no correlation edge algorithm is
registered in `algorithm-registry` at all — the closest entry is
`correlation-feedback`, which is a different algorithm. So the self-tuning loop
does not report `no_tunable` for the edge kernel; it has nothing to report on,
because the algorithm does not exist as a tuning target.

There are no per-factor weights to declare: the kernel is a plain product of the
six factors. The tunable surface is the set of named **shape constants** that
determine how each factor is computed, plus the clamps —
`SPATIAL_NEUTRAL_KM` (25), `SPATIAL_DECAY_KM` (400), `SPATIAL_FLOOR` (0.5),
`ENTITY_BOOST_PER_SHARED` (0.15), `ENTITY_BOOST_MAX_SHARED` (2), `VALUE_FLOOR`
(0.2), the temporal half-life kernel's shape, and the `reliability` `[0.5, 1.5]`
and `regime` `[1, 1.15]` bounds.

Declare those as bounded tunables in `tunable-params-store` with defaults equal
to the current constants, so an empty store is byte-identical to today's
behaviour (the established convention). Introducing new per-factor weights is an
alternative, but only with neutral defaults and the same byte-identical
guarantee — and it should be justified rather than assumed, since it adds
degrees of freedom the outcome ledger may not be able to identify.

Register a correlation edge algorithm in `algorithm-registry` (none exists
today), graded from the correlation outcome ledger.

Each knob needs a safety-fixture suite following the `episodic-analog:minSim`
discriminating pattern — the suite must block clearly-bad values and allow
adjacent ones, so it proves discrimination rather than merely passing. A knob
without a passing suite fails closed to `held_for_approval` and is never
auto-applied.

### ACC-507 — Bounded cross-event correlation ingestion and liveness proof

Status: `DONE`

Owner: Codex
Branch: `codex/acc-507-bounded-correlation`
PR: #1665

Dependencies: ACC-502 (DONE)

Production `SituationStoreV2.ingest()` is invoked with one event at a time, so
the correlation engine cannot form learned-rule pairs even when rules are
installed. The live producer is `situation-hypothesis-bridge.ts`, whose queue
calls `store.ingest([event])` once per `schedule()` tick.

The singleton shape is deliberate, not an oversight: a single `ingest()` runs
the correlate engine plus a full `SituationStoreV2` notify fan-out
(meta-confidence, counterfactuals, bias, panels), and a boot burst of events
run synchronously through it previously wedged the main thread for 30s+ and
tripped the renderer-watchdog reload loop. Any fix that simply widens the batch
at this call site reintroduces that hang, so the handoff must decouple pair
formation from the synchronous fan-out rather than enlarging it. Introduce a bounded, time-windowed event handoff that preserves
startup and ingest latency, deduplicates events, expires history, and never
allows learned correlation to delay safety-critical ingestion. Prove the live
path with a deterministic multi-call fixture and require liveness diagnostics
to recover from degraded to healthy after a learned pair is emitted.

Outcome — delivered:

- a 512-event, 14-day in-memory handoff deduplicates IDs, rejects non-finite
  timestamps, clamps future-dated retention ages without changing event time,
  expires old evidence, and evicts the oldest retained event under capacity
  pressure;
- incremental correlation evaluates only the current event against retained
  history, bounding each event to 512 candidates per installed rule instead of
  recomputing history-to-history pairs;
- normal singleton situation ingestion completes before the lower-priority
  handoff drains, and correlation-only publication does not mutate situations,
  schedule persistence, or notify situation listeners;
- deterministic multi-call coverage proves a learned weather-to-infrastructure
  pair moves live liveness from `learned_rules_dormant_on_singletons` to
  `learned_rules_active`, including out-of-order arrival;
- mutation proofs independently removed handoff wiring, deduplication, expiry,
  capacity eviction, incremental-only matching, ingress priority, and liveness
  publication; each corresponding focused test failed before restoration;
- `test:correlation`, `test:intelligence`, `test:algorithms`,
  `test:diagnostics`, and the unchanged frozen `bench:correlation` gate pass.

### ACC-508 — Near-threshold coupling recall gate

Status: `DONE`

Claim: draft [#1857](https://github.com/bradleybond512/crystal-ball/pull/1857), `codex/acc508-coupling-recall`. [Approved design](plans/2026-11-05-acc508-near-threshold-recall.md). Local implementation verified: 21 focused checks, 459 correlation checks, 38 selected suites and 33 caught behavior reversals. [QA, calibration and proof evidence](validation/ACC-508-COUPLING-RECALL.md). The reviewed metadata repair is already on main. Bradley authorized reconciliation, publication and merging; installation, release and deployment remain paused.

Evidence: #1857 (candidate completion PR); [QA, calibration and proof evidence](validation/ACC-508-COUPLING-RECALL.md). DONE records scoped frozen-benchmark recovery/margin and schema-migration acceptance. Production accuracy uplift remains unproven.

Priority: A

Dependencies: ACC-503 (DONE), ACC-504 (DONE)

ACC-502 through ACC-504 moved the miner's failure mode from false positives to
possible false negatives, and the frozen benchmark cannot currently see the new
mode. No planted promoting coupling exercises the admission boundary: every one
clears it comfortably, so `couplingRecall: 1.0` and `couplingRecallDrop: 0`
certify only that the miner still finds couplings it could not plausibly miss.

The operational risk this leaves open is specific: a real but statistically
marginal coupling — which is what a novel cross-domain signal looks like on
first appearance, and the case the product exists to catch — can be discarded
silently while the gate reports a clean 1.0/1.0.

**Target the real gate.** Promotion requires all six of `lift >= 2`,
`support >= 3`, `zScore >= minZ`, `adjustedPValue <= alpha`,
`posteriorProbability >= 0.8`, and `expectedUtility > 0`. A near-threshold
fixture must be calibrated against whichever of these actually binds for a
marginal coupling — in this corpus the Holm-adjusted exact p-value and the
posterior floor bind long before `minZ` does — and the recorded margin must be
the distance to that binding gate, not a ratio against `criticalAbsZ`, which
governs inhibition and is not a promotion threshold at all.

Deliverables:

- plant at least one additional causal coupling in `__bench__/golden-streams.ts`
  sitting just inside the admission boundary, with its planted truth asserted
  explicitly alongside the existing decoys and confounders so it is
  distinguishable from them rather than inferred;
- gate on its recovery, and record in the baseline **which gate binds** and the
  realised margin to it, so a future tightening that would drop the coupling
  fails the gate rather than passing it;
- the calibration must be stable under family-size drift. Adding a stream
  changes `eligibleOrderedPairs`, which moves the Holm threshold, so a fixture
  pinned to an absolute p-value would silently drift across the boundary.
  Calibrate and assert against the realised margin recomputed from the run, and
  fail the gate if the margin moves outside a recorded tolerance in either
  direction — too far inside means the fixture has stopped testing the boundary.

### ACC-509 — Stable situation identity under delayed and repeated input

Performance follow-up: #1743 (`codex/acc509-protected-admissions-20260927`).
[Approved bounded design](plans/2026-09-27-acc509-protected-admissions.md): avoid
repeated scans when every resident identity is protected. Preserve admission,
retention and warning behavior and the existing 500 ms budget.
[Validation and mutation evidence](validation/ACC-509-PROTECTED-ADMISSIONS.md).

Status: `DONE`

Evidence: #1738 — [replay, review repairs and 70 mutation proofs](validation/ACC-509-IDENTITY.md); #1743 — [protected-admission performance follow-up](validation/ACC-509-PROTECTED-ADMISSIONS.md). Delivery requires the linked UX-059 integration gate, final opposite-agent verdict and required CI.

Source: PR1731 H10/H16/H22. Codex is taking over PR1732 via a current-main
replacement draft PR1738 on `codex/acc509-identity-20260925`; original PR1732 remains
held. Approved design: [implementation brief](plans/2026-09-25-acc509-stable-identity.md).
High assurance: Bradley approved the design on 2026-09-25 before implementation.
Coordinate with the existing PR owner; do not start a competing loop repair.

Separate event time from processing time and preserve bounded source identity
across store eviction/re-ingest. Repeated delayed reports for one event must not
mint repeated situations or derived notifications. Retain real geography and
reject spurious Global/0,0 defaults; never merge distinct events merely because
their titles match. Include old/fresh reports, same-title different localities,
zero coordinates, delayed updates, cap churn, restart and bounded retention.
Compare false merges, duplicate situations and notification counts on a frozen
replay; document rollback and any migration independently. H17 retention work
in UX-059 must coordinate with this store path. No accuracy-gate weakening.

### ACC-510 — Evidence-based domain for news-derived situations

Status: `MONITOR`

Claim: draft [#1858](https://github.com/bradleybond512/crystal-ball/pull/1858), `codex/acc510-news-domain`. [Approved design](plans/2026-11-06-acc510-news-domain-evidence.md). Local implementation validated: [QA and replay evidence](validation/ACC-510-NEWS-DOMAIN-EVIDENCE.md). Synthetic replay reduces false unrest positives from 13 to 0, with four added misses explicitly retained. Bradley authorized publication, reconciliation and merging. The validated bounded code slice is ready for its final review/check gates; production-accuracy monitoring and installed-app acceptance remain open. Installation, tags, releases, build dispatch and deployment remain paused.

Evidence: #1858; [bounded QA and synthetic replay](validation/ACC-510-NEWS-DOMAIN-EVIDENCE.md). MONITOR preserves the open production and installation acceptance; it does not claim a measured accuracy gain.

Priority: A
Review after: 2026-11-14
Exit condition: After separately authorized delivery, verify supported/unknown news, history migration and authoritative-warning behavior, then review labeled production observations before claiming accuracy uplift.

Dependencies: ACC-509

Source: PR1731 M13. High assurance; a keyword spike alone is insufficient to
classify civil unrest. Design topic-supported or neutral classification with
provenance and uncertainty; do not replace one unconditional mapping with
another. Replay generic news spikes and actual unrest examples, report false
positives and missed cases, retain rollback and obtain approval before changing
production inference. Keep its claim separate from ACC-509.

## Phase 6 — Evaluate better statistical models

Purpose: add complexity only where data volume and out-of-sample evidence
justify it.

### ACC-601 — Model-readiness report

Status: `WAITING`

Dependencies: ACC-204

Exit condition: The current production cohort contains enough resolved and
class-balanced evidence to issue a model-readiness verdict for every domain.

Review after: 2026-11-16

Reviewed 2026-11-02 UTC against the [ACC-008 production receipt](validation/ACC-008-2026-11-02.json),
measured `2026-11-02T00:07:25.253Z`. Measured 500 retained records, 424 resolved (49 direct and 375 proxy).
The manifest separates ten source/version/domain/horizon cohorts; it does not
establish unique training outcomes, prediction-time feature availability,
missingness or provider drift. Model readiness remains unestablished.
This is a review reminder, not a readiness claim or completion forecast.

For every domain, report:

- resolved outcomes and class balance;
- feature availability at prediction time;
- missingness and provider drift;
- defensible model families;
- whether the cohort meets the data gate below.

### ACC-602 — Bayesian/logistic challenger for sparse domains

Status: `WAITING`

Dependencies: ACC-601 and at least 200 resolved, class-balanced-enough outcomes

Exit condition: ACC-601 is `DONE` and records at least 200 resolved outcomes
with usable class balance for an eligible domain.

Review after: 2026-11-16

Reviewed 2026-11-02 UTC against the [ACC-008 production receipt](validation/ACC-008-2026-11-02.json),
measured `2026-11-02T00:07:25.253Z`. NWS has 204 resolved records across two horizons (35 positive and
169 negative; separately, 35 direct and 169 proxy); its largest individual horizon has 126. Other live
forecasters have 26, 36 or 43 resolved records. These descriptive counts do
not establish usable class balance or prediction-time features for training.
ACC-601 remains WAITING, so no eligible logistic cohort is accepted.
This is a review reminder, not a readiness claim or completion forecast.

Use regularized or hierarchical logistic prediction with domain/horizon priors.
It must expose coefficients or feature contributions and run in shadow mode.

### ACC-603 — Survival or hazard challenger

Status: `WAITING`

Dependencies: ACC-601 and at least 300 timestamped event/censoring records

Exit condition: ACC-601 is `DONE` and records at least 300 usable timestamped
event or censoring records.

Review after: 2026-11-16

Reviewed 2026-11-02 UTC against the [ACC-008 production receipt](validation/ACC-008-2026-11-02.json),
measured `2026-11-02T00:07:25.253Z`. The retained snapshot has 424 resolved and 74 expired records, but
it does not establish 300 usable event/censoring records with defensible
durations and feature provenance. ACC-601 remains WAITING; expired forecasts
are not automatically valid censored training examples.
This is a review reminder, not a readiness claim or completion forecast.

Use a time-to-event model for questions such as escalation within a horizon.
Score both occurrence probability and timing. Keep censoring explicit.

### ACC-604 — Gradient-boosted tabular challenger

Status: `WAITING`

Dependencies: ACC-601 and at least 1,000 resolved records with at least 100
positive and 100 negative outcomes in the training cohort

Exit condition: ACC-601 is `DONE` and records at least 1,000 resolved outcomes,
including at least 100 outcomes in each class, for an eligible cohort.

Review after: 2026-11-16

Reviewed 2026-11-02 UTC against the [ACC-008 production receipt](validation/ACC-008-2026-11-02.json),
measured `2026-11-02T00:07:25.253Z`. The collector reads the bounded 500-record working set, with 424
resolved records across models of shared outcomes. It cannot establish the
1,000-record historical training gate or 100 usable outcomes of each class
within an eligible cohort. ACC-601 remains WAITING.
This is a review reminder, not a readiness claim or completion forecast.

Use only lagged, prediction-time-available features. Compare against the
regularized model and base rate. Reject it if the added complexity does not
improve the frozen walk-forward benchmark.

### ACC-605 — LLM feature-extraction ablation

Status: `WAITING`

Dependencies: ACC-602 or ACC-604

Exit condition: ACC-602 or ACC-604 is `DONE` with a frozen comparison cohort
that can support the ablation.

Review after: 2026-11-16

Reviewed 2026-11-02 UTC against the [ACC-008 production receipt](validation/ACC-008-2026-11-02.json),
measured `2026-11-02T00:07:25.253Z`. ACC-602 and ACC-604 remain WAITING after this production measurement.
No eligible completed model or frozen comparison cohort supports the
feature-extraction ablation; no LLM-generated label is introduced.
This is a review reminder, not a readiness claim or completion forecast.

Compare:

- structured API features only;
- API features plus deterministic text features;
- API features plus LLM-extracted structured evidence.

LLM prose and self-grades are never labels. Retain LLM features only when the
ablation shows out-of-sample uplift without unacceptable cost or latency.

Model data gates:

| Model | Minimum evidence before implementation |
|---|---|
| Smoothed base rate | 30 resolved globally; sparse domains shrink to global |
| Regularized/hierarchical logistic | 200 resolved with usable class balance |
| Survival/hazard | 300 timestamped event and censoring records |
| Gradient-boosted trees | 1,000 resolved; at least 100 per class |
| Neural sequence model | 10,000+ resolved and proven incremental value |

A model task may close as `REJECTED` when its data gate or benchmark result
shows it is not appropriate.

Phase exit:

- every eligible model family has an out-of-sample promote-or-reject record;
- no model is promoted because it sounds more advanced.

## Phase 7 — Production monitoring and closure

### ACC-701 — Drift and cohort-health monitor

Status: `DONE`

Owner: Codex

Branch: `codex/acc-701-mcp-hardening`

Evidence: PR #1597

Merged: `93d94aa1`

Verification: the MCP monitor persists bounded snapshots and deduplicated
findings for holdout Brier regression, feed readiness changes, evaluation
missingness, prediction-volume shifts, resolution-coverage drops, algorithm
version loss concentration, and explicit derived-output quarantine. It records
recoveries and fails closed when live collection or algorithm diagnostics are
unavailable. The same safety envelope blocks quarantined analyst hypotheses
and forecasts while preserving independent authoritative observations. A
15-minute macOS LaunchAgent runs the portable monitor command outside agent
sessions. The MCP surface is generated from one 59-tool registry with safety
annotations, structured output, capability discovery, compact diagnostics,
and an approved read-only route policy. Verified with the full MCP suite,
portable installed-binary handshake, dependency audit, strict lint, explicit
ESLint, secret scan, typecheck, and production build.

Dependencies: ACC-201 and ACC-402

Detect:

- calibration and base-rate drift;
- source/provider behavior drift;
- feature missingness changes;
- prediction volume and resolution coverage changes;
- version cohort loss or contamination.

### ACC-702 — Scheduled evaluation report

Status: `DONE`

Owner: Codex

Branch: `codex/acc-702-scheduled-evaluation-report`

Evidence: PR #1618

Implementation: `59a822eb`, `b8ce8d05`, `4676530f`

Mutation evidence: `docs/validation/ACC-702-MUTATION-PROOFS.md`

Verification: weekly UTC aggregation, bounded catch-up and retention,
privacy allowlists, stale and unavailable diagnostics, committed-generation
gating, immutable mode-0600 persistence, CLI/MCP registration, portable
package installation, cadence-completeness enforcement, and fifteen mutation
proofs passed. Repaired weekly and monitor validation finished at 46 pass / 0
fail; the full MCP suite finished at 199 pass / 0 fail. Cognition regression
finished at 654 pass / 0 fail and the frozen benchmark remained Brier 0.1681,
conformal coverage 100.0%, analog precision@5 75.0%, and schema TPR 75.0%.

Dependencies: ACC-701

Generate a privacy-safe weekly report through CLI and MCP with:

- champion/challenger metrics;
- unresolved/expired predictions;
- model and provider drift;
- rejected/promoted changes;
- next recommended task.

### ACC-703 — Thirty-day production proof

Status: `MONITOR`

Evidence: #1963 adds the [offline readiness checker](../scripts/acc703-readiness.mjs) and [synthetic evidence](../tests/fixtures/acc703-evidence.mjs). Production qualification remains waiting. D3 early collection remains pending.

Reviewed 2026-12-15. The November 2 retained working set is ineligible.
There is no qualifying production start or end to report. The checker takes
in-memory inputs only. It cannot authenticate them, start collection, change
scores, authorize a promotion or close this task. A complete synthetic input
returns an empty list of gaps. Missing evidence returns reason codes.

Run `npm run test:acc703` for the synthetic cases. To see why five weekly
reports alone are insufficient, run this example from the repository root.

```sh
node --input-type=module <<'JS'
import { makeEvidence } from './tests/fixtures/acc703-evidence.mjs'
import { readinessGaps } from './scripts/acc703-readiness.mjs'
const sample = makeEvidence()
sample.weeks = sample.weeks.map(({ report }) => ({ report }))
delete sample.resolverDays
console.log(readinessGaps(sample))
JS
```

All dates are UTC epoch milliseconds. Each report needs separate evidence
for its maximum gap, evaluator revision, monitoring policy and uninterrupted
coverage of the exact manifest cohorts. Each of the seven latest closed UTC
days needs complete resolver coverage and a zero maximum overdue count.
The weekly snapshots cannot establish those daily maxima. These are fixture
inputs only. Production reports and their schema are unchanged.

Dependencies: all earlier phases required by the completion definition

Exit condition: All earlier required phases are terminal and a complete,
fresh production evidence window spanning at least thirty consecutive days is
available for every required cohort and the existing closure checks, using the
post-merge UTC coverage policy below. Early collection alone does not complete
ACC-703, any correlation task, or ACC-704.

Review after: 2027-01-04

Reviewed 2026-10-16: Earlier required phases remain nonterminal; the ACC-008
cohort/version manifest and a complete, fresh qualifying production
evidence window are not established by this docs-only review. This is a
provisional progress check, not the end of a future proof window or a
readiness claim. D3 early collection remains PENDING.

Record:

- matched-cohort benchmark versus the 2026-07-26 starting point;
- Brier skill and calibration by active domain;
- safety recall and lead-time results;
- provider and outcome-resolution coverage;
- every promoted and rejected model decision.

Post-merge UTC coverage policy for the later, explicitly authorized evidence task:

- Record the actual UTC RC-2 merge timestamp and the timestamp of the ACC-008
  aggregate cohort/version manifest. A qualifying window starts at the first
  UTC Monday 00:00 not earlier than either timestamp or the authorized
  collection start. Reports generated after merge may contain pre-merge
  observations; generation time alone never qualifies them. Earlier collection
  may be retained as context but does not backfill this proof window.
- ACC-702 emits weekly UTC reports, not daily reports. Use five consecutive
  complete weekly intervals (35 days) to establish at least 30 days of
  contiguous coverage. The latest interval must be the most recently ended
  UTC week at assessment time. Do not count an unfinished boundary week,
  duplicate interval, gap or missing report; do not create a new daily cadence.
- Validate the actual reports from the production compiler. Each must have
  `availability: complete`, fresh observations equal to total observations,
  no stale/unavailable observations, and cadence coverage meeting the existing
  ACC-702 compiler thresholds. A file's existence or `period.complete: true`
  is insufficient: the compiler also persists partial/unavailable reports and
  sets that period flag independently of observation completeness.
- Cover every required forecaster/domain/horizon cohort and model version in
  the ACC-008 manifest. Explain additions, removals and version transitions;
  restart the affected cohort's qualifying window after a version or material
  monitoring-policy change. Partial/unavailable weeks or gaps break continuity.
  Preserve the completion definition's no-overdue-resolver requirement for
  seven consecutive days and no unexplained prediction cohort loss, together
  with all other closure evidence and promotion/rejection gates.
- If the available aggregates cannot prove a cohort, freshness, resolver or
  coverage condition, leave the proof incomplete and identify the missing
  evidence. Do not infer health from missing fields, fabricate results or
  change the collector, providers or reporting schema in this docs-only PR.
  Any additional access, collection or implementation needs its own approval.

D3 early collection remains PENDING. These RC-2 document edits do not collect
anything, create schedules, call providers or authorize new access. Early
collection can start only after Bradley separately authorizes it.

In the later authorized ACC-703 evidence-update PR, record the actual
qualifying start/end and assessment date, and refresh the exact review date
to no more than 30 days after that assessment if proof is still incomplete.
Refresh stale dates before merge. Never guess a merge date or mark the task
done merely because time passed.

### ACC-704 — Close and archive the program

Status: `WAITING`

Dependencies: ACC-703 and all tasks `DONE` or `REJECTED`

Exit condition: ACC-703 is `DONE` and every other roadmap task is `DONE` or
evidence-backed `REJECTED`.

Review after: 2026-11-15

Reviewed 2026-10-16: ACC-703 remains `WAITING` and other required roadmap
tasks remain nonterminal; the closure exit condition is not met. This is
a provisional progress reminder, not a completion or acceptance claim.

Update this document to `COMPLETE`, move superseded implementation details to
the archive, update `ROADMAP.md`, `AGENTS.md`, and `CLAUDE.md`, and leave the
weekly monitoring path active.

### ACC-705 — Civilian retrospective reliability scorecard

Status: `MONITOR`

Priority: S

Owner: Codex

Branch: `codex/p0-5-acc705-linear-provenance-dec29`

Dependencies: ACC-102, ACC-104, ACC-105, ACC-203, ACC-702

Evidence: PR #2300 — [offline civilian scorecard](validation/CIVILIAN_RELIABILITY_SCORECARD.md). Empirical evidence remains unavailable.

Scope: [December 27 Codex Address List, P0 #5](plans/2026-12-27-public-trust-and-release.md#5-publish-a-calibration-and-reliability-scorecard). Owner-approved reporting design, December 28, 2026. Provide a reproducible, conservative public scorecard for retrospective civilian weather/environment and public, non-tactical infrastructure feed reliability. Keep this claim PR in draft until the completed implementation and its review are present. This claim is not implementation or empirical evidence; it does not replace the scheduled reporting work in ACC-702, satisfy ACC-703 or authorize actual data collection.

Acceptance for the first, offline reporting slice:

- Produce a versioned, deterministic machine-readable scorecard plus methodology in `docs/validation/`; link the report from README and the operator manual. The initial repository scorecard marks real-metric rows explicitly unavailable; fixture scores remain solely in a separate synthetic validation artifact, never as empirical app performance. Do not publish or deploy a website as part of this slice.
- Cover weather Brier and reliability by probability band, independent alert precision/false-alert evidence, observed source issue-to-app receipt and separately app-to-OS acknowledgement, feed health/staleness/cadence coverage, clustering merge/split and truth-score evidence. Without qualifying evidence, say unavailable with a reason; zero samples do not produce a zero metric. Do not reinterpret absolute average probability bias as calibration across bands, a dismissed warning or proxy absence as a verified negative, an OS acknowledgement as user receipt, or last-seen feed state as uptime.
- Use a strict allowlist of weather/environment and public non-tactical infrastructure feed-health metric identifiers and source categories, bounded validated counts and values, UTC date windows, coverage/provenance, and reason codes. Reject mixed cohorts, unknown domains and unknown fields before generating output, with bounded generic errors that do not echo input or write a partial report. The initial generator has no real-input mode; only repository-owned synthetic fixtures and the unavailable template are supported. Probability-band evidence requires explicit band limits and counts; unsupported or too-small bands remain unavailable. Distinguish missing observations from verified empty results. Do not read profile stores, user/device/event identifiers, saved places, precise locations, raw records, free text, URLs, secrets, or private logs. No live provider calls, new collection or user-data export. Any later actual aggregate input requires separate approval, demonstrably de-identified provenance and an agreed privacy floor; it is not authorized by this claim.
- Document methodology, denominators and exclusions, selection/missingness biases, and at least three historical engineering regressions with corrective evidence; do not convert regression fixtures into estimated incident rates. Existing reporting and prediction/alert semantics remain unchanged; no new panels or providers, no operational or tactical work, no model or score changes.
- Test the actual offline generator/check entry point with fixed synthetic fixtures: empty/small samples, missing scope/provenance/coverage, mixed domains, invalid count/date/duration values, proxy/manual/LLM evidence, missing cadence, valid empty versus cached/stale/degraded/unconfigured results, privacy injection, deterministic serialization and explicit unavailable results. Record mutation proofs, focused tests, exact SHA-pinned independent review, and regular repository validation (`npm run docs:check -- --changelog-advisory`, `npm run typecheck:all`, `npm run secrets:scan`, and `scripts/agentic-validate.sh` with the focused tests). The report must not depend on a user's installed app.

Verification: the offline report and synthetic-only contract tests are linked above. No real aggregate evidence is claimed. The public-trust roadmap scorecard objective remains empirically incomplete.

Exit condition: Bradley separately approves aggregate-data use, an explicit reviewed cohort/privacy and coverage specification with numeric thresholds and date windows is established, and all scorecard acceptance metrics have independently reviewed qualifying civilian-only aggregate evidence or documented exclusions agreed by Bradley. Never substitute synthetic counts or invent thresholds to declare closure.

Review after: 2027-01-28

The review date is for aggregate evidence eligibility, not automatic closure. Never mark the original thirty-day production proof complete from this report.

## Global verification matrix

Every task runs focused tests first, then the smallest relevant rows:

| Change area | Required commands |
|---|---|
| Forecast/calibration core | `npm run test:intelligence`, `npm run typecheck:all` |
| Cognition or model comparison | `npm run test:cognition`, `npm run bench:cognition` |
| Algorithm health/tuning | `npm run test:algorithms`, `npm run test:diagnostics` |
| Correlation engine | focused correlation tests, then `npm run bench:correlation` (ACC-501, gated in CI) |
| Runtime/sidecar/MCP | `npm run test:diagnostics`, `npm run smoke` |
| UI surface | focused view-model tests, `npm run test:renderer`, relevant smoke/axe checks |
| Every PR | `npm run lint:ci`, `npm run typecheck:all`, `npm run secrets:scan:staged`, `git diff --check` |
| Before production claim | GitHub required checks, install merged `main`, `npm run doctor -- --deep --json` |

## Open risks and assumptions

- Event prevalence changes over time; raw Brier comparisons across unmatched
  periods are misleading.
- Proxy outcomes increase volume but can encode confirmation bias. Direct and
  proxy cohorts must remain separable.
- API history may be incomplete or revised after publication. Store the
  prediction-time observation identity and timestamp.
- Rare events make accuracy and ROC-AUC look deceptively good. Use proper
  scoring, precision/recall, and warning lead time.
- The current prediction store is local to the app. Do not assume cloud-scale
  sample volume or add infrastructure before local evidence proves the need.
- Model training and evaluation must remain reproducible on Apple Silicon and
  must not require uploading private user data.
- Provider credentials affect coverage. Missing optional providers should be
  labeled, not silently imputed as healthy evidence.

## Decision log

| Date | Decision | Reason |
|---|---|---|
| 2026-07-26 | Use this file as the single prediction-accuracy execution board | Existing roadmaps overlapped and had stale trackers |
| 2026-07-26 | Start deterministic resolvers and evaluation metrics in parallel | Labels compound with time; metrics can be built against current records |
| 2026-07-26 | Require baselines and walk-forward evaluation before model promotion | Raw accuracy and in-sample fit are insufficient |
| 2026-07-26 | Keep LLMs out of the ground-truth role | LLM judgment is useful fallback evidence, not authoritative API truth |
| 2026-07-26 | Make advanced model tasks conditional | Current 44 resolved forecasts cannot support complex ML responsibly |
| 2026-11-02 | Refresh ACC-008 from the installed app; retain ACC-601–605 as WAITING | 424 retained resolved records are proxy-dominated; exact pairs and missing champion/evaluation metadata do not establish training readiness or a proof window |
