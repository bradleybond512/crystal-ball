# Civilian retrospective reliability scorecard

**Evidence status: unavailable.** Last updated: December 28, 2026 (report
methodology revision, not a data collection date). Source baseline:
`7c4ba59e8edc16218432ed1a149f50ba10a8d4d8`.

The [generated JSON scorecard](civilian-reliability-scorecard.json) is a
versioned report template, not an evaluation of real app performance. No
qualifying aggregate cohort, sample size, collection window, measured metric
or coverage has been established for this publication. The fields are null,
not zero. It covers civilian weather and environmental observations and
public, non-tactical infrastructure feed reliability only. The application
remains early access, not for emergency, financial or safety-critical
decisions.

## Regenerate and verify

```sh
npm run scorecard:civilian:generate
npm run scorecard:civilian:check
npm run test:civilian-scorecard
```

The generator has exactly two modes, write and check of the fixed repository
scorecard. It does not accept input paths, user data, feeds, environment
credentials, private store contents or runtime exports. The deterministic
timestamp describes this template revision; the window is absent because no
actual cohort was collected. Source provenance identifies the baseline used
for the reporting design, not a run of the installed application.

Synthetic contract fixtures live in
[`tests/civilian-reliability-scorecard.test.mjs`](../../tests/civilian-reliability-scorecard.test.mjs)
and never feed the generated report. Their numbers demonstrate code behavior
only. Their five-observation test floor is not a sample adequacy standard,
privacy policy, statistical confidence threshold or production acceptance
criterion. Fixture values are deliberately seeded illustrations, not recomputed statistics; any future approved real aggregate contract must define the exact statistic, including latency summary type, and verify arithmetic against qualifying evidence. No runtime score, model, forecast, warning policy, alert delivery,
or source collection is changed by this report. The [synthetic mutation certificate](ACC705-MUTATIONS.json) captures 19 guard reversals, each with an observed failing assertion and restored source checksum; these are test results only.

## Metric coverage and interpretation

Every machine-readable row names a metric, domain, status, unit,
evidence origin, coverage, reason code, sample size and period. The
denominator and numerator are null when not witnessed; metric values are
null when not measured. A separately authorized future reporting design
must validate privacy and cohort eligibility before emitting results.

| Metric | Future evidence required | Current status / limitation |
| --- | --- | --- |
| Weather Brier score | Independently resolved, exact civilian weather cohort; date range and resolved n, with explicit excluded labels | Unavailable; no authorized direct-outcome cohort |
| Weather calibration by probability band | Explicit probability bins, independently resolved sample sizes within each, observed outcomes, uncertainty and sample floor | Unavailable; no qualifying band evidence. Overall mean probability bias is not calibration across bands |
| Warning precision and false-alert rate | Independently adjudicated warnings with confirmed and representative verified-negative cases and exclusions | Unavailable; proxy absence and user dismissal are not verified negatives |
| Source issue to actual app receipt latency | Observed timestamp pairs, missing/invalid counts, date window, selection and censoring limits | Unavailable; no observed pair aggregate |
| Actual app receipt to OS acknowledgement latency | Separately observed pairs and missing/invalid counts | Unavailable; OS acknowledgement is not proof a person saw a notification |
| Weather, environmental, and public infrastructure feed health and staleness | Expected scheduled attempts and valid complete observation census; separate success, valid empty, failed, cached, stale, partial, degraded, unconfigured and unknown observations | Unavailable; a last-seen clock or successful cache hit is not uptime |
| Civilian weather situation clustering merge/split errors | Neutral retrospective examples with independently reviewed cluster labels and exclusions | Unavailable; no approved labelled cohort |
| Civilian weather truth score performance | Independently resolved outcomes, exact provenance and eligible score cohorts | Unavailable; no approved direct truth evidence |

For weather verification, the existing [accuracy roadmap](../PREDICTION_ACCURACY_ROADMAP.md)
distinguishes direct, proxy, manual and LLM labels. Pending, expired,
manual, proxy and LLM labels cannot replace independent ground truth. Incomplete
storm-report coverage biases observed positives and negatives; a missing report
does not prove nothing happened. Rare events, selection into the resolved
cohort and changing provider coverage can distort apparent results. An eventual
report should show the eligible denominator, resolution coverage, exclusions,
sample size and date range alongside each claim. An aggregate with missing
denominators or unknown coverage is not proof of accuracy.

Latency depends on successful observation of both timestamp stages. Do not
treat simulated replay as actual receipt or count an acknowledgement as
human receipt. Feed uptime requires known scheduled attempts across the
reporting window; unconfigured and unknown observations are neither
successes nor failures. A validated live empty result is different from a
provider failure that returned an empty fallback.

Truth-score performance and merge/split rates remain unavailable even if
other rows become supportable. A future approved input contract must admit
only narrow civilian reporting categories with allowlisted aggregate fields,
coarse UTC dates and bounded counts. It must reject raw records, coordinates,
saved-place names, identifiers, free text, URLs, errors, secrets, mixed
cohorts and unrelated domains. Disallow small identifiable cohorts under a
separately approved reporting/privacy floor; no actual data input is enabled
now. Methodology, periods, coverage, missingness and selection bias must be
reviewed before any empirical claim. ACC-703 has its own production acceptance
requirements and is not satisfied by this report.

## Three documented engineering failures and corrective evidence

These historical engineering examples describe observed bugs and regression
tests, not measured operational incident rates. No new live tests or use of
private outcomes were performed for this scorecard.

1. **Outdated cyclone context retained after refresh failure.** The
   [UX-040 evidence](UX-040-CYCLONE-PROVENANCE.md#change-and-architecture)
   describes withdrawal of stale current observations while retaining dated
   history and separating attempt time from successful source time. A valid
   empty response clears old current observations. Synthetic transport/render
   fixtures provided corrective evidence; they do not establish empirical
   feed uptime, current accuracy or installed behavior.
2. **Fallback empty or cached disaster data can be mistaken for a fresh update.**
   The [data-freshness regression fixtures](../../src/services/__tests__/data-freshness.test.mts)
   distinguish unavailable and cached fallbacks from a validated live
   zero-row result. The latter can be a successful empty refresh; the others
   are not fresh success. These source fixtures do not measure how frequently
   the provider fails.
3. **Deferred warning reason missing from the inbox.** The
   [UX-058 evidence](UX-058-DEFERRED-WARNINGS.md#verification) documents two
   historical simulated warning rows with one simulated recording-transport
   call and no cooldown explanation on the base. The repaired acceptance
   recorded 33/33 checks each in Chromium web, desktop-mode Chromium and
   native WKWebView with simulated provider and OS transports. This verifies
   the historical regression behavior, not actual notification receipt,
   alert precision or warning latency.

## Next evidence gate

ACC-705 remains in monitoring after the offline report is merged. The
empirical P0 item is open. Establish an expressly approved, privacy-safe
civilian aggregate specification, review its coverage and measurement
method, and attach sufficient independently reviewed evidence before changing
an unavailable row to measured. Do not turn this template into operational
or delivery assurance or silently substitute fixture results. No new data
collection is scheduled or authorized by this page.
