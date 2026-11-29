# Source reliability multipliers reward base rates, not skill

> Status: PROPOSED, NOT VALIDATED. Awaiting Bradley's decisions.
> Documentation reconciliation on November 29, 2026; no implementation,
> scoring-policy approval, benchmark change or roadmap claim is included.
> Author: Claude (independent audit of `main` at `92ff943df`, November 15, 2026)
> Proposed roadmap task: a new `ACC-5xx` entry in
> `docs/PREDICTION_ACCURACY_ROADMAP.md` (not claimed here; the board is unchanged).

## Why this needs a decision

`perSourceMultipliers` in `src/services/intelligence/forecast-calibration.ts`
feeds the live correlation path: `correlation/correlation-calibration.ts` calls
it per rule and per regime, and the result scales rule confidence. Changing it
can change live correlation confidence and what the app alerts on, so it is
High Assurance and needs approval before implementation. The current frozen
correlation benchmark does not inject the optional reliability provider; it
cannot by itself validate this multiplier path.

## Evidence

The original table records the November 15 audit at `92ff943df`. A
November 29 read-only fixture replay at `135d8ebe` reproduced these six existing
multipliers. These synthetic examples are not measured production accuracy.

| Source | Behaviour | Resolved | Brier | Multiplier |
| --- | --- | --- | --- | --- |
| `rare-no-skill` | 5% base rate, always predicts 5% | 100 | 0.048 | 1.404 |
| `rare-always-zero` | 5% base rate, always predicts 0%, misses every event | 100 | 0.050 | 1.400 |
| `even-skilled` | 50% base rate, 80/20 forecasts, calibrated | 100 | 0.160 | 1.180 |
| `n5-lucky` | five 90% forecasts, all true | 5 | 0.010 | 1.480 |
| `n5-one-miss` | five 90% forecasts, four true | 5 | 0.170 | 1.160 |
| `n5-two-miss` | five 90% forecasts, three true | 5 | 0.330 | 0.840 |

Four scoring properties need review; their desired replacements remain undecided.

1. **Base rate is ignored.** The multiplier is `clamp(0.5, 1.5, 1.5 - 2 * brier)`,
   anchored on a Brier of 0.25 as "fair coin". That anchor is only correct when
   events occur half the time. A source that never predicts a rare event, and
   misses every one, earns 1.40x. A skilled source on balanced events earns
   1.18x.
2. **Five outcomes move the weight across most of its range.** With
   `MIN_REGIME_RESOLVED = 5`, one resolution moves the multiplier from 1.48 to
   1.16, and a second to 0.84.
3. **Per-domain `calibrationError` measures bias only.** It is
   `|mean(probability) - hitRate|`. A domain that says 90% half the time and
   10% the other half, with a 50% hit rate either way, reports an error of 0
   with a Brier of 0.41.
4. **An empty score needs its count to be interpreted.** The forecast
   `brierScore([])` returns `score: 0` with zero resolved/evaluated counts. Zero
   is also the best possible nonempty score. Whether any caller displays or
   sorts empty evidence as flawless requires a separate consumer audit; this
   document does not establish that blanket claim.

## Proposal

### 1. Skill-based multiplier

Score each source against a climatological reference built from the pooled
base rate of the records passed in (all rules, or all rules in a regime):

- `baseRate` = fraction of resolved records that resolved true, over the pool.
- `brierRef` = mean of `(baseRate - outcome)^2` over the **source's** outcomes.
- `skill` = `1 - brier / brierRef`, clipped to `[-1, 1]`. When `brierRef` is 0
  the skill is undefined and the multiplier stays 1.0.

### 2. Shrinkage in place of a hard threshold

- `shrunk` = `skill * n / (n + k)` with `k = 10`.
- `multiplier` = `clamp(0.5, 1.5, 1 + 0.5 * shrunk)`.

The multiplier then moves gradually from 1.0 as outcomes accumulate.
`minResolvedForMultiplier` is kept as a floor so existing callers are
unaffected below it.

The original desired results were: both rare-event sources near 1.0 or below,
`even-skilled` above 1.0, and the five-outcome sources within roughly 0.1 of 1.0.
Those are goals, not verified results of this formula.

A November 29 arithmetic counterexample combines all six fixture groups into
one pool: 72 positive outcomes among 315 records, or a base rate of 0.228571.
Using the table's rounded Brier scores and the proposed `k = 10` gives:

| Source | Proposed multiplier in that combined pool |
| --- | --- |
| `rare-no-skill` | 1.179715 |
| `rare-always-zero` | 1.168264 |
| `n5-lucky` | 1.163866 |

This pool is a constructed counterexample, not a claim about the records a
particular live rule receives. It shows that the proposed formula does not
guarantee the stated goals for arbitrary pooled cohorts. Comparable outcomes,
reference-cohort selection and sparse-regime behavior need explicit design and
replay evidence before choosing the formula or shrinkage constant.

### 3. Binned calibration error per domain

Replace the bias measure with `calibrationErrorFromRecords(...).ece` from
`proper-scoring.ts`, and keep the old value under a new `bias` field so nothing
that displays it loses information.

### 4. `null` for no data

`brierScore` returns `score: null` when nothing is resolved. Callers that sort
or render it handle `null` explicitly. This is the widest change (type-level)
and can ship as its own PR.

### 5. One scoring module

`forecast-calibration.ts` and `proper-scoring.ts` both define `brierScore`, but
a direct re-export is not a compatible replacement. The first accepts
`PredictionRecord[]`, evaluates resolved records and returns `resolvedCount`
and `evaluated` with a score rounded to three decimals. The second accepts
`BinaryForecast[]`, returns `count`, clamps probabilities and rounds to four
decimals. Any consolidation needs a caller/rounding/input audit and a separate
migration design; no API replacement is approved here.

## Decisions for Bradley

1. Keep the current formula or commission a revised skill-based design
   addressing the counterexample; sections 1 and 2 are not validated for adoption.
2. Define comparable reference cohorts before selecting a pooled rate or the
   hierarchical base-rate model from ACC-301.
3. Shrinkage constant `k`: 10 (proposed).
4. Whether section 4 ships with this work or separately.

## Verification plan

- Unit tests for every row of the evidence table, before and after.
- `npm run bench:correlation` before and after; any precision or recall change
  recorded in the PR, with the ACC-501 baseline regenerated only if approved.
- Exercise the actual reliability-provider path in a separate replay; a stable
  frozen-benchmark result alone does not prove that path is unchanged.
- `npm run test:intelligence` and `npm run typecheck:all`.
- Audit no-data consumers and both Brier APIs before approving sections 3–5.
- Rollback must be scoped to the eventual implementation. Sections 1–2 affect
  multiplier behavior; sections 3–5 also affect fields, types, consumers and
  module interfaces. Revert the corresponding implementation and any separately
  approved benchmark changes together. This documentation-only PR changes none
  of those surfaces.
