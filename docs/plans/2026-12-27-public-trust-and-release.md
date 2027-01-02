# Crystal Ball — Codex Address List

Source: independent review of `bradleybond512/crystal-ball` on 2026-12-27.
Goal: shift from adding breadth to proving trust, focus, and releasability.

## Working rules for Codex

- Follow the repository's `AGENTS.md` for branching, task claiming, review
  verdicts, and delivery. One task per PR unless Bradley explicitly combines
  them.
- Do not add new panels or data providers while P0 items remain open, unless
  Bradley explicitly overrides the freeze.
- Every user-facing claim changed in code must be updated in the README,
  operator manual, website copy, and GitHub repository description in the
  same PR where applicable.
- Prefer generated evidence over hand-maintained numbers.
- For each task, report: what changed, tests run, screenshots or generated
  artifacts where relevant, and any claim that could not be verified.

---

## P0 — Ship and establish trust

### 1. Cut a current public release or beta

**Why:** `main` is actively developed, but the latest public release found in
review was v2.25.147 from 2026-07-20. Users cannot evaluate current work.

**Done when:**

- A signed/notarized macOS build is published from a tagged commit, or a
  clearly labeled beta channel is published if release blockers remain.
- Release notes summarize user-visible changes since v2.25.147.
- Checksums/release manifest are published and verified.
- README download links point to the new release.
- Known limitations and experimental-platform status are stated plainly.
- A repeatable release cadence or beta-promotion rule is documented.

### 2. Create one source of truth for public metrics

**Why:** Public copy disagrees: the GitHub description says 185 panels and
600+ tests, while the README reports a 409-panel full catalog and variable
foundation-test counts.

**Done when:**

- Panel counts by variant, default-enabled counts, map layers, MCP tools,
  supported secret keys, locales, workflows, and deterministic test counts are
  generated from code/config.
- README, website, operator manual, and GitHub description use the generated
  values or link to a generated metrics file.
- CI fails when committed public metrics drift from generated metrics.
- Metrics distinguish catalog entries, enabled-by-default entries, live panels,
  and experimental/disabled entries.

### 3. Fix license detection and refresh attribution

**Why:** GitHub reports the license as `NOASSERTION` despite AGPL-3.0
badging. `NOTICE.md` also understates Crystal Ball's current modifications.

**Done when:**

- `LICENSE` contains the standard AGPL-3.0 text in a form GitHub detects.
- Project copyright and World Monitor attribution live in `NOTICE.md`.
- `NOTICE.md` accurately lists major Crystal Ball additions: Tauri desktop,
  MCP server, reasoning/intelligence layers, weather remediation, alert trace,
  diagnostics, variants, and other substantial systems.
- README license language matches the actual license grant.

### 4. Make the default workspace curated, not exhaustive

**Why:** 408 default-enabled full-variant panels overwhelm first-run users and
bury the core operator loops.

**Done when:**

- A fresh profile starts with a curated mission workspace of roughly 12–20
  panels, organized around: current posture, local/personal risk, evidence,
  and what changed.
- Users can choose a mission preset during onboarding, including a no-API-key
  path that still produces a useful first sitrep.
- The full catalog remains searchable and addable from the library.
- Existing users keep their layouts; migration does not silently remove or
  rearrange panels.
- First-run screenshots/GIFs in README show the curated experience, not only
  maximum-density dashboards.
- Panel polling/refresh work for non-visible, non-enabled panels is measured
  and minimized.

### 5. Publish a calibration and reliability scorecard

**Why:** Truth scores, compound risk, relevance, and forecasts need empirical
evidence, not only deterministic formulas and unit tests.

**Done when:**

- A public scorecard reports, with sample sizes and date ranges:
  - forecast Brier score and calibration by domain;
  - alert precision/false-alert rate where measurable;
  - warning latency for selected authoritative feeds;
  - feed uptime, staleness, and failure rates;
  - situation-clustering merge/split error examples;
  - truth-score performance against resolved outcomes.
- Methodology, exclusions, and known biases are documented.
- The scorecard is generated from stored outcomes where possible and shows
  “last updated.”
- README links to the scorecard and avoids accuracy claims beyond the data.
- At least three failure cases are documented with what changed afterward.

---

## P1 — Reduce risk and improve comprehension

### 6. Make MCP access read-only by default

**Why:** 64 MCP tools are powerful; state-changing tools should not share the
same default trust level as read-only situational awareness.

**Done when:**

- Tools are classified as read-only, local-write, external-effect, or
  destructive.
- Default configuration enables read-only tools only.
- Write/external tools require explicit opt-in, scoped permission, and clear
  UI/agent-facing descriptions of side effects.
- Tool calls are audit-logged locally with time, tool, permission tier, and
  result status, without logging secrets.
- Tests cover denied-by-default behavior and permission escalation.

### 7. Audit renderer secrets and CSP exceptions

**Why:** The renderer can access an allowlist of credential values, and CSP
includes `unsafe-eval`/`wasm-unsafe-eval`. Both may be necessary, but the
exceptions should be minimal and continuously justified.

**Done when:**

- Every renderer-visible secret is listed with the feature requiring it and
  whether it can move behind the sidecar/native boundary.
- Unnecessary renderer-visible values are removed.
- CSP directives have per-directive justification and regression tests.
- A short threat model covers renderer compromise, same-user local processes,
  malicious feed content, MCP agents, exports, and update supply chain.
- Security docs match the implemented boundary after changes.

### 8. Establish and publish a performance budget

**Why:** Cesium, MapLibre/[GPU-powered maps and data visualization](https://deck.gl), hundreds of panels, and many polling feeds
can create heavy startup, memory, CPU, battery, and network costs.

**Done when:**

- Baselines are measured on a named Mac configuration for:
  - cold start to usable posture view;
  - idle and active CPU;
  - memory after 5 and 60 minutes;
  - network requests/minute by variant and workspace;
  - globe-open and globe-closed modes.
- Budgets are documented and regressions are checked in CI or a scheduled
  performance job where practical.
- Low Power Mode effects are measured, not only described.
- README/manual state realistic hardware expectations.

### 9. Restructure README around outcomes

**Why:** The README is an impressive feature catalog, but a new visitor must
work too hard to understand the product's three core promises.

**Done when:**

- The first screen answers: who it is for, what job it does, why local-first
  matters, and how to try it.
- Three operator loops lead the page:
  1. Morning sitrep;
  2. “Why was/wasn't I warned?” local alert trace;
  3. Agent-queryable evidence through MCP.
- The exhaustive catalog moves below the fold or into linked docs.
- Screenshots show curated default, alert trace, evidence/calibration, and
  MCP sitrep.
- Early-access and not-for-safety-critical-use warnings remain prominent.

### 10. Audit stale, missing, and failed-feed states

**Why:** An intelligence product must make absence of evidence visibly
different from evidence of absence.

**Done when:**

- Every panel/feed surface distinguishes live, stale, cached, degraded,
  unavailable, unconfigured, and error states.
- Timestamps show source time and fetch time where they differ.
- Correlation/truth scoring visibly downgrades or annotates stale inputs.
- A feed-health view reports last success, last failure, latency, and
  consecutive failures.
- Tests/fixtures cover provider timeout, malformed payload, empty result,
  stale cache, and partial data.

---

## P2 — Distribution, maintainability, and platform clarity

### 11. Decide the variant strategy

**Why:** Full, tech, finance, and happy variants multiply QA, docs, release,
and positioning costs.

**Done when:**

- Each variant has an owner-level rationale, target user, support tier, and
  release/test matrix.
- Experimental variants are labeled as such in downloads and docs.
- Shared-code assumptions are tested per variant in CI.
- Any variant without a clear user is paused, merged, or removed from public
  positioning.

### 12. Clarify Windows/Linux support

**Why:** Builds exist, but macOS is primary and feature parity is not
established by CI targets alone.

**Done when:**

- A platform matrix lists install, update, secrets, notifications, location,
  sidecar, MCP, globe, and known gaps per OS.
- Download pages label experimental builds clearly.
- Smoke-test evidence exists for each published platform artifact.

### 13. Triage the public issue/PR queue for contributors

**Why:** Outside contributors need a legible entry point; a large queue can
signal abandonment even when development is active.

**Done when:**

- Open issues/PRs are labeled by type, priority, area, and contributor
  suitability.
- Stale or superseded items are closed with a brief reason/link.
- At least five well-scoped `good first issue` tasks exist with acceptance
  criteria and test commands.
- CONTRIBUTING explains the agent-review workflow without requiring insider
  knowledge.

### 14. Accessibility pass on core operator loops

**Why:** Keyboard and screen-reader access should cover the main workflows,
not only isolated panels.

**Done when:**

- Onboarding, posture view, alert inbox/trace, command palette, settings,
  and evidence drawer are keyboard-operable with visible focus.
- Critical status is not conveyed by color alone.
- Reduced-motion and low-power preferences are respected.
- Automated accessibility checks run on representative routes/states, with
  manual findings documented.

### 15. Measure activation without weakening privacy

**Why:** Distribution is behind engineering. You need to know where new users
drop off, while preserving opt-in/Ghost commitments.

**Done when:**

- Privacy-preserving, opt-in funnel events cover download → first launch →
  onboarding complete → first sitrep → first alert trace → return visit.
- No coordinates, saved-place names, prompts, keys, or alert contents are
  collected.
- Ghost Mode and consent revocation behavior are tested.
- A monthly review note records the top three onboarding friction points and
  what changed.

---

## Suggested execution order

1. Release/beta (#1)
2. Metrics source of truth (#2)
3. License/attribution (#3)
4. Curated default workspace (#4)
5. README outcome restructure (#9)
6. Calibration/reliability scorecard (#5)
7. MCP read-only default (#6)
8. Feed-state audit (#10)
9. Performance budget (#8)
10. Renderer secrets/CSP audit (#7)
11. Remaining P2 items by user impact

## Definition of success for this phase

Crystal Ball should be easy to describe in one sentence, easy to try in five
minutes, current in its public release, consistent in its claims, and able to
show evidence for how well its warnings and forecasts actually perform.

---

## Handoff and tracking

**Planning status: OPEN.** Bradley asked to add this address list to the shared
roadmap. All 15 numbered priorities are recorded here as open acceptance
objectives; none is closed by capturing the list. The source statements above
are observations from the December 27 review, not verified current inventories,
release metadata, platform claims, or measured product outcomes. Recheck them
against the exact revision and applicable release or local artifact before
implementing or closing an objective.

This is a cross-cutting delivery phase, not a replacement for the existing
[usability board](../USABILITY_UPLIFT_FOR_CODEX.md),
[prediction accuracy board](../PREDICTION_ACCURACY_ROADMAP.md), or
[`AGENTS.md`](../../AGENTS.md). Follow the controller, existing task claims, and
the P0 freeze above. The numbered items are phase-local references, not new
controller task IDs. Reuse and update an applicable existing task before
proposing a new one; reconcile overlapping or already shipped work with its
actual evidence, and do not substitute a newly opened draft or a hosted browser
pass for any required native acceptance. Each implementation PR must identify
its objective, affected canonical task(s), precise scope, and verifiable
acceptance evidence. Required independent review, release/signing, human
approval for High Assurance designs, data privacy, deployment and installation
gates remain in force. This document does not authorize those actions by itself.

Existing roadmap overlap to reconcile before claiming work (not closure or
proof of full coverage):

- Release integrity and packaging (#1): UX-017, UX-067 and UX-074.
- Public metrics and curated first run (#2, #4): UX-006, UX-000, UX-001,
  UX-004 and UX-042.
- Empirical calibration/reliability (#5): ACC-008, ACC-105, ACC-201 through
  ACC-204, ACC-701 through ACC-704, UX-018, UX-019 and UX-062.
- Performance and degraded/missing feed truth (#8, #10): UX-012, UX-021,
  UX-035, UX-036, UX-040, UX-042, UX-043, UX-049, UX-051 and UX-053.
- Contributor workflow and accessible/privacy-preserving operator loops
  (#13–#15): UX-068, UX-069, UX-032, UX-044, UX-050, UX-060 and the later
  keyboard- and focus-specific UX tasks.

These are starting points, not a fabricated one-to-one coverage map. For the
remaining objectives, inspect actual implementation and the relevant existing
security, contributor, variant, release and product documents before claiming
a task. The generated artifacts and tests specified under each objective are
proposed completion evidence until the actual results are recorded.

Scope acceptance work to general-purpose informational research, public
documentation, consumer usability, reliability, privacy, and transparent
evidence; do not introduce or enhance weapon-specific or tactical functionality.
Preserve all early-access and not-for-safety-critical-use limitations.

## Evidence checkpoint: December 28, 2026

Bradley's priorities are to finish release/security acceptance and consolidate
existing usability work rather than expand the task list. This audit used
`main` at `6ce3673b3bdad7113b87ed66579c36e8632cb5c7` and the then-current
reviewed draft heads. It records source and hosted-check evidence, not a
runtime, installed-app, deployed-site or public-release acceptance report.
All 15 objectives remain open. Exact-main hosted Release Integrity
([52367144284](https://github.com/bradleybond512/crystal-ball/actions/runs/52367144284)),
Variant E2E (all four identity jobs) and Accessibility passed; Security Audit
failed and Smoke was still running at the snapshot. No new tests against live
providers, private user data or installed artifacts were performed for this
audit.

**December 29 follow-up (UTC):** #2290 and #2281 are merged. Exact main
`a2e16f0efdec8f665512bd877ae9d077829d77e4` passed [Security Audit
52425804122](https://github.com/bradleybond512/crystal-ball/actions/runs/52425804122),
including Cargo audit/deny and all six npm projects. Root has nine moderate
findings and zero high/critical; the other five npm projects have zero findings.
Hosted [Native Tests 52425805206](https://github.com/bradleybond512/crystal-ball/actions/runs/52425805206)
and [Smoke 52425804134](https://github.com/bradleybond512/crystal-ball/actions/runs/52425804134)
also passed. These are main CI results, not a signed build, installed-app, or
public-release acceptance. Clean protobufjs replacement #2297 passes candidate
audit with five moderate findings but remains unmerged and subject to the
owner-only install-script approval. See [issue #119](https://github.com/bradleybond512/crystal-ball/issues/119#issuecomment-8173203843)
for remaining manual dependencies and retained synthetic evaluation limits.

| Objective | Evidence and current state | Outstanding acceptance |
| --- | --- | --- |
| P0 #1 Release | **Blocked.** Public v2.25.147 remains the latest; the 2.25.148 [readiness notes](../releases/2.25.148-readiness.md) and changelog supplement (#2278) are on main, and automated publication is hard-paused. A historical v2.25.147 manifest named a different commit than the peeled tag; metadata matched, but artifact bytes were not checked. This is a provenance discrepancy, not evidence of compromise. #2281 and #2290 are now merged; the December 29 follow-up confirms main npm high/critical and Cargo advisory gates are green. The five remaining candidate moderates are not yet a main result. No signed artifact, native installed-app acceptance or publication is established. | Security remediation, required evidence and current-main integration, independently verified tag/manifest/source and artifact identity, signing/notarization, checksums, clean upgrade/rollback, and separately authorized acceptance and publication. Build-only output is not a signed/notarized guarantee or a public beta; beta delivery still needs its separately approved acceptance design. Do not unpause release automation here. |
| P0 #2 Public metrics | **Partial.** [Generated source inventory](../../config/public-metrics.json), README/manual links, repository marketing copy and count-free repository description are in place; #2277 adds required drift checks in [Release Integrity](../../.github/workflows/release-integrity.yml). #2282 remains a reviewed draft repairing the stale documentation map. | Verify actual public site copy, define deterministic per-suite test counts, and distinguish configured catalog/defaults from measured live and experimental/disabled availability. Do not substitute source counts for runtime evidence. |
| P0 #3 License and attribution | **Partial.** [NOTICE](../../NOTICE.md) contains copyright, attribution and a factual source modification inventory (#2265, #2268). Layout-only #2280 is now merged; both GitHub repository and license metadata report `AGPL-3.0` at the follow-up main `561b61090112a0046b0be133e79f731132585be8` (`LICENSE` blob `0eea67353623979d7b3e4c19f2195973b3bc45ed`). The existing grant was preserved. | Reconcile the existing version-3-or-later vs version-3-only wording with an owner-approved provenance/legal determination. Detection alone does not resolve the metadata/grant wording discrepancy; no license grant change or legal conclusion in this audit. |
| P0 #4 Curated workspace | **Draft / native acceptance pending.** Main still has the broad default configuration; #2274 (`98cb6f82`) is the reviewed fresh-Full curated workspace draft with 14 existing panels, preservation checks and synthetic/browser evidence. It is not on main. | Complete protected integration and native checks; verify useful first keyless briefing, mission-preset choice, existing/ambiguous/legacy and other-variant layouts, verified first-run imagery, and measured constructor/refresh/polling work. |
| P0 #5 Reliability scorecard | **Draft / evidence unavailable.** #2276 (`03a4fbab`) is a civilian retrospective report-only template with methodology and three engineering failure examples. All 11 empirical rows have unavailable values and null sample/period/coverage fields; tests are synthetic, not actual outcomes. | Complete protected integration, then separately authorize a privacy-safe civilian aggregate evidence design. Report observed sample sizes, dates, coverage, limitations and actual values only from qualifying evidence. No real data collection, scoring change, or accuracy claim authorized by this template. |
| P1 #6 MCP default permissions | **Partial.** [Profile registration](../../tools/mcp-server/profile.mjs) defaults to read-only, rejects unknown names, and the registry supplies generic permission labels; existing source fixtures cover default denial and explicit profile selection. | Broad client opt-in is not scoped per-call authorization; metadata-only local call audit and denial/escalation evidence are not established. Any new security boundary requires separately approved design and isolated tests. No tool activation or runtime access was tested. |
| P1 #7 Renderer secrets and CSP | **Partial.** #2269 updates the [configuration boundary](../DESKTOP_CONFIGURATION.md) and [CSP audit](../CSP_AUDIT.md) using current source declarations, existing parity evidence and historical rationale. | Per-value necessity and safe boundary reduction, current necessity/removability of exceptions, per-directive verification, complete threat model and packaged runtime acceptance remain open. No permission, credential or policy change here. |
| P1 #8 Performance budget | **Partial.** Static bundle/precache bounds and synthetic browser startup checks exist; earlier measurements are historical, not a current named-Mac baseline. | Measure current cold-start usability, idle/active CPU, memory at 5/60 minutes, network workload, globe-open/closed rendering and Low Power Mode on an identified test configuration, with a repeatable budget and realistic hardware guidance. No current measurements claimed. |
| P1 #9 README outcomes | **Partial.** [README](../../README.md) already describes the Mac product, local/outbound-data caveats, warnings and download/web/manual links, but explicitly remains the feature catalog. The core workflow descriptions are separated further down. | Once core experience is accepted, lead with the three informational operator loops and verified current screenshots, with catalog below; retain prominent caveats. No feature expansion or unverified artifact imagery. |
| P1 #10 Feed states | **Partial.** #2271 adds [operator guidance](../USER_MANUAL.md#reading-feed-health); source freshness/health and health contract fixtures cover several status/failure distinctions. | Comprehensive per-surface live/stale/cached/degraded/unavailable/unconfigured/error behavior, source vs fetch times, stale-input annotation, health coverage and timeout/malformed/empty/partial-cache fixtures remain unverified. No model/threshold or operational behavior change here. |
| P2 #11 Variants | **Partial.** Four source web variants and three supported desktop identities; current [Variant E2E](https://github.com/bradleybond512/crystal-ball/actions/runs/52367144395) passed all four identity jobs, not full workflow parity. Repository marketing copy describes audiences. | Owner-approved rationale/support tiers, shared-runtime release/test matrix, experimental download labels and retain/pause/disposition decision. Do not infer artifact release parity or drop variants from identity tests. |
| P2 #12 Platforms | **Partial.** #2272 provides the [source capability matrix](../RELEASE_PACKAGING.md#platform-support-source-inventory) across install, updates, credentials, notifications, location, sidecar, companion and rendering; cited source paths remain unchanged. Repository download copy labels Windows/Linux experimental. | Verify actual deployed download labels and per-published-artifact install/runtime smoke, signing/trust and known gaps on supported platforms; neither packaging targets nor browser tests establish that evidence. |
| P2 #13 Contributors | **Partial.** #2273 updates [CONTRIBUTING](../../CONTRIBUTING.md) with external-fork and authentic review/maintainer handoff instructions. Observed queue classification remains incomplete; private candidate descriptions are not public `good first issue` entries. | Reconcile active work against source/claim evidence, classify the live queue, justify any separately approved closure with preserved history, and publish five scoped starter issues with tests only after checking for duplicates and obtaining authorization. No issue changes in this audit. |
| P2 #14 Accessibility | **Partial.** Existing merged general-interface keyboard/focus repairs and hosted Accessibility passed. #2283 (`0153f5e7`) is a reviewed source accessibility-label draft, not merged. The signed-package tracker still contains individual MONITOR conditions. | Verify core general UI accessibility on an accepted signed candidate with keyboard and VoiceOver, visible focus/status alternatives, reduced-motion and Low Power behavior; record per-condition results. Browser tests are not native accessibility evidence. |
| P2 #15 Private activation | **Partial.** Existing consent/Ghost Mode source safeguards and policy distinguish optional telemetry; #2284 (`955e04be`) is the reviewed disclosure-parity draft, with synthetic tests, not merged. It changes no collection or consent behavior. | Full opt-in funnel, minimization/revocation acceptance, authorized aggregate evidence and monthly friction review are not established. No new data collection or backfill; separate approval of privacy-preserving design before implementing one. |

The #2274 and #2276 ordinary source checks and Linux native checks had passed;
macOS jobs were cancelled before execution due to hosted runner capacity. Their
aggregate native evidence gates therefore failed. Reconcile current-base
comparisons and all applicable gates before merge; never treat a missing Mac
receipt or stale comparison as permission to bypass a check.

### Delivery focus and signed-candidate acceptance

Freeze new minor UX claims while the security and signed-candidate acceptance
bottlenecks remain. Finish already claimed approved work without opening new
incremental tasks merely to increase a count. If a concrete regression blocks
acceptance, reconcile the existing task first. Keep the original controller
headings, IDs, statuses, dependencies, claim history and evidence; do not
remove, renumber, reclassify or close tasks/PRs from this checkpoint. Continue
one task per PR and the existing exact-review and protected-delivery rules.

The usability tracker has 178 MONITOR rows at this source snapshot; 130 exit
conditions explicitly mention signed Mac/macOS and 95 also mention VoiceOver.
These are conditions, not results or claims that a single build satisfies
them. High-assurance, performance, data/privacy, variant, platform and live or
other special acceptance remain separate.

One conservative group of 26 already-merged general-interface tasks can share
an eventual separately authorized Full Mac candidate: UX-032, UX-081, UX-144,
UX-145, UX-148, UX-160, UX-169, UX-170, UX-182, UX-204, UX-209, UX-211,
UX-212, UX-213, UX-216, UX-217, UX-219, UX-221, UX-223, UX-225, UX-229,
UX-232, UX-233, UX-234, UX-236 and UX-244. Each has an existing tracker exit
condition and merged PR evidence; none was native-accepted in this audit.
Freeze one exact source SHA and verify the actual candidate artifact digest,
provenance, signing and notarization before use. In an approved isolated test
profile with synthetic benign data, record each task's actual exit condition,
artifact/source identity, app/OS context, keyboard/VoiceOver conditions where
applicable, command or reproduction, observed result and remaining gaps. A
shared artifact does not imply a shared pass. Do not use a real personal
profile, live credentials or operational data, or mark a MONITOR row DONE
without its required evidence. Use the existing task evidence and signed
candidate records rather than creating additional tiny task claims.

This checkpoint changes neither release policy nor approvals. Actual build or
signing, upgrade/installation, publication, public site deployment, new data
collection and High Assurance implementation still require the existing
separate approvals and verified acceptance. Keep early-access and
not-for-safety-critical-use limitations.

## Evidence checkpoint: December 29, 2026 (17:03 UTC)

This follow-up updates the dated evidence states in the previous matrix. All
15 acceptance objectives remain open; the P0 freeze and release policy remain
unchanged. The earlier main `7018b0c58c22ac4fb246e2a9ab363f931c777a43` passed
[Security Audit 52558772389](https://github.com/bradleybond512/crystal-ball/actions/runs/52558772389),
[Smoke 52558772173](https://github.com/bradleybond512/crystal-ball/actions/runs/52558772173),
[Release Integrity 52558772488](https://github.com/bradleybond512/crystal-ball/actions/runs/52558772488),
[Accessibility 52558772325](https://github.com/bradleybond512/crystal-ball/actions/runs/52558772325)
and [Variant E2E 52558772327](https://github.com/bradleybond512/crystal-ball/actions/runs/52558772327).
At this checkpoint, main was `3aa207f8a379f2dd03665496aa803a5b75fd8c41` after
PR #2304 merged; its push workflows were still running. These are hosted source
checks, not signed artifact or installed-app acceptance.

- **P0 #1:** [#2299](https://github.com/bradleybond512/crystal-ball/pull/2299)
  strengthened independent release-provenance verification. Public
  [v2.25.147](https://github.com/bradleybond512/crystal-ball/releases/tag/v2.25.147)
  remains the latest release (July 20, 2026); no current signed candidate or
  publication is established. Retain release pauses, artifact acceptance and
  owner authorization gates.
- **P0 #2:** [#2302](https://github.com/bradleybond512/crystal-ball/pull/2302)
  replaces #2282 and links the documentation map to the generated source
  inventory. [Release Integrity](../../.github/workflows/release-integrity.yml)
  checks that inventory. The 408 Full catalog enabled flags are not a curated
  first-run count or active panels. GitHub's repository description is
  count-free; actual deployed site copy, deterministic test counts, and
  measured runtime availability remain unverified.
- **P0 #3:** GitHub repository metadata reports `AGPL-3.0`. The prior
  [NOTICE](../../NOTICE.md) attribution inventory remains in place. Detected
  SPDX identity does not resolve the version-3-only versus version-3-or-later
  wording discrepancy; no license grant change or legal conclusion here.
- **P0 #4:** [#2301](https://github.com/bradleybond512/crystal-ball/pull/2301)
  replaces #2274 and implements the source-level fresh-Full Daily overview
  with 14 existing content panels and optional onboarding. The existing
  tracker retains its native acceptance condition; signed Mac acceptance,
  independent variant layout evidence, and actual polling and constructor
  measurements remain outstanding.
- **P0 #5:** [#2300](https://github.com/bradleybond512/crystal-ball/pull/2300)
  replaces #2276; the
  [civilian retrospective scorecard](../validation/CIVILIAN_RELIABILITY_SCORECARD.md)
  documents methodology and three engineering failure examples. All 11
  empirical rows remain unavailable, with no measured accuracy, warning
  receipt or uptime claim.
- **P1 #10:** [#2305](https://github.com/bradleybond512/crystal-ball/pull/2305)
  addresses future timestamps masking Feed Health failures. It does not
  establish exhaustive feed-state acceptance.
- **P2 #14:** [#2304](https://github.com/bradleybond512/crystal-ball/pull/2304)
  replaces #2283. It merged at `3aa207f8a379f2dd03665496aa803a5b75fd8c41`;
  the resulting tree equals the reviewed receipt tree
  `44011d1b217234236d6bcc23c4f58801d4ac0490`. Exact-head
  [Accessibility 52564425634](https://github.com/bradleybond512/crystal-ball/actions/runs/52564425634),
  [Targeted tests 52564426220](https://github.com/bradleybond512/crystal-ball/actions/runs/52564426220)
  and ready-trigger
  [Cross-agent review 52570081674](https://github.com/bradleybond512/crystal-ball/actions/runs/52570081674)
  passed. Synthetic checks cover nine public action names, native HTML button
  identity, and no verification or write calls from rendering and refresh.
  Signed Mac and VoiceOver acceptance remain open.
- **P2 #15:** [#2303](https://github.com/bradleybond512/crystal-ball/pull/2303)
  replaces #2284; truthful optional analytics disclosures are on main with
  unchanged consent and collection mechanics. Packaged layout, focus and
  VoiceOver acceptance, the full opt-in funnel, and measured friction evidence
  remain unverified. No new collection or backfill.

The [roadmap controller repair #2306](https://github.com/bradleybond512/crystal-ball/pull/2306)
landed before #2304 and retains the complete 512-entry snapshot bound without
changing task status or weakening required checks. #2304's
[Roadmap controller 52564426287](https://github.com/bradleybond512/crystal-ball/actions/runs/52564426287)
passed. Use the existing task tracker and signed-candidate acceptance group;
this is not a new claim or closure. Recheck actual artifact and source identity
after main moves. No deployment, installation, release, new provider/panel,
collection, or High Assurance design is authorized by this checkpoint.

## Evidence checkpoint: December 30, 2026 (06:50 UTC) — selected test counts

P0 #2 remains open. [PR #2313](https://github.com/bradleybond512/crystal-ball/pull/2313)
distinguishes configured catalog flags, curated content selection and named
`test:*` script definitions. The 278 definitions in the generated source
inventory at this revision are not executed tests, unique test coverage,
active panels or live availability.

To establish narrow empirical repeatability, ran exactly three existing
generic source-check commands twice each against clean, unchanged main
`e98b4c835fca4333ac251f85b98de04ab368d14a` (tree
`f66f40b839b9f7ed02ac8f100a788967334d90d8`), before adding this note.
Environment: Node v22.23.1, npm 10.9.8, macOS 27.0
(`darwin/arm64`), existing local dependencies; no
installation or native application run. Root `package-lock.json` SHA-256
`d52134449e11f4f955c414d8b39fa81dab3182a0567e59bc39f5397b5803ddf3` was
unchanged before and after. This lock identity is not independent verification
of installed dependency bytes. The exact three commands below use the fixed
test files declared in `package.json`. Each execution was a fresh subprocess
with its own isolated temporary home/config/cache and a bounded output and
120-second timeout; npm lifecycle scripts and online dependency operations
were disabled. No personal profile, live feeds, provider credentials or
operational data were used.

The existing [complete TAP parser](../../scripts/dependency-test-runner.mjs)
(`parseTestCounts`) validated each successful exit's full positive TAP
summary without bailouts, truncation, failures, cancellations, skips or
todos. All six processes exited zero, with no stderr bytes, signal or output
overflow. The seven counters below are **tests / suites / pass / fail /
cancelled / skipped / todo**, in that order. Times are UTC on December 30.

| Round | Exact command | Start–end (UTC) | Exit | TAP counters | Raw stdout SHA-256 |
| --- | --- | --- | --- | --- | --- |
| 1 | `npm --ignore-scripts run test:public-metrics` | 06:50:05.956–06:50:06.583 | 0 | 14 / 0 / 14 / 0 / 0 / 0 / 0 | `2c06739503e0beb69fbcee520f59153fdf7e0f18a84d5d64c03e3945453c6459` |
| 1 | `npm --ignore-scripts run test:notice-attribution` | 06:50:06.585–06:50:06.924 | 0 | 2 / 0 / 2 / 0 / 0 / 0 / 0 | `1c36ae47cc4e3601ade68b80309ba23fe739c66c884e4511f400a753a6d14b5e` |
| 1 | `npm --ignore-scripts run test:release-doc-sync` | 06:50:06.926–06:50:07.325 | 0 | 33 / 0 / 33 / 0 / 0 / 0 / 0 | `1b9ab3d48ce317f1bdf5f33589244b876bc149c4eb059ff33cc0a282a00071f6` |
| 2 | `npm --ignore-scripts run test:public-metrics` | 06:50:07.326–06:50:07.920 | 0 | 14 / 0 / 14 / 0 / 0 / 0 / 0 | `b546f9ffbb43eb0b72e2485ff634110f9de24283cf63287fda3df27c75efeb30` |
| 2 | `npm --ignore-scripts run test:notice-attribution` | 06:50:07.921–06:50:08.247 | 0 | 2 / 0 / 2 / 0 / 0 / 0 / 0 | `62bffb7a8cf86f0096a16ec49fbd6dd0671abe9c7f4d7ff1a5722d0f9b375ac7` |
| 2 | `npm --ignore-scripts run test:release-doc-sync` | 06:50:08.248–06:50:08.614 | 0 | 33 / 0 / 33 / 0 / 0 / 0 / 0 | `24562d501f1b9f29f6bbd1fce290c44ec369fefbf42e09b19e00ff2ecd7b3f98` |

Each pair had exactly equal parsed counter objects: 14 passing public-metrics
tests, two passing notice-attribution tests, and 33 passing release-doc-sync
tests. The stdout hashes identify the six captured byte streams; their differing
timing output is not expected to be byte-identical between executions. Raw
outputs were captured in a temporary local directory, not committed or retained
as a public artifact; the hashes are trace identifiers and cannot independently
verify the original bytes without those outputs. This checkpoint records the
observations, not an ongoing CI measurement. The commands and identities make
the check reproducible, but only the executed commands and recorded revision
are evidenced. No broad or deduplicated total is asserted. The full generated
per-suite test-count inventory, actual deployed website claims, active-panel
and live/experimental availability remain unverified. No release, install,
signing, deployment or acceptance status change follows from this evidence.

## Evidence checkpoint: January 1, 2027 (01:03 UTC) — delivery and remaining gates

This is a dated reconciliation, not a completion declaration. The inspected
canonical main is `7004eb97e86403ecd8348d96f47b8f9c40c5139e` (tree
`b806bae3008b1e21db63296b974b6174d9f5adfb`). All nine ordinary push
workflows for this source completed successfully, including
[Security Audit 52931760296](https://github.com/bradleybond512/crystal-ball/actions/runs/52931760296)
(all four jobs), [Release Integrity 52931760221](https://github.com/bradleybond512/crystal-ball/actions/runs/52931760221),
[Smoke 52931760328](https://github.com/bradleybond512/crystal-ball/actions/runs/52931760328),
[Accessibility 52931760243](https://github.com/bradleybond512/crystal-ball/actions/runs/52931760243),
and [Variant E2E 52931760298](https://github.com/bradleybond512/crystal-ball/actions/runs/52931760298).
[#2334](https://github.com/bradleybond512/crystal-ball/pull/2334) cleared
additional high-severity npm findings on the current dependency baseline;
[#2335](https://github.com/bradleybond512/crystal-ball/pull/2335) strengthened
registry/catalog consistency checks and supersedes the source changes in #2333.
No threshold, review gate, release pause or tracker status changes here.

### P0 #1: distinguish build, local installation and public release

The separately authorized Full build-only
[run 52734155256](https://github.com/bradleybond512/crystal-ball/actions/runs/52734155256)
used `workflow_dispatch`, `publish_mode=build`, and source
`dfdb6419629a2dbc803d2f3c0312c68a844f0434`, confirmed by its
[release-context job](https://github.com/bradleybond512/crystal-ball/actions/runs/52734155256/job/163210900436).
Attempt 1 succeeded on four targets; Apple Silicon was cancelled before
runner allocation, with no executed steps. Attempt 2 succeeded on that target
and the run concluded success. The publisher was skipped. All seven Actions
artifact ZIPs were independently downloaded at the previous verification;
measured byte sizes and SHA-256 matched the reported metadata for every archive.
Rechecked the archive metadata on January 1; these are archive digests, not
installer-payload or installed-app digests. The two 283-byte screenshot
archives are not evidence of a usable screenshot; no image content or visual
acceptance is established. No public tag or publish result follows from them.

| Artifact | ID | Archive bytes | SHA-256 |
| --- | --- | ---: | --- |
| macOS ARM64 bundle | `18237153068` | 58464643 | `258935b83595cb6f45160d26bd16fc95d1c92b3d3e8b6a7a57907c2697f8fa09` |
| macOS x64 bundle | `18233069791` | 60299013 | `0e049b87e57e1238db0c7d8a880cf9bfd9521895dc2b102f609fe29c15906b63` |
| Windows x64 bundle | `18232889673` | 95706616 | `f31e0a927caf381c6e7cac7dbd5e4bc386482f4770e8a0b515e7fcec6257386b` |
| Linux x64 bundle | `18234895480` | 221815528 | `61f0af974048ee9607369b64357ef182f32e68b67403b023c761fd626d636dcd` |
| Linux ARM64 bundle | `18233524506` | 212621497 | `b4e35f84a5b8492117673ba06dfae1bfe93d888c5768e8e012692f2e6f5222d8` |
| Linux x64 smoke screenshot archive | `18234695807` | 283 | `a9384d41801d71e83442772209e1af1db720a9b564b88bc79027074b2da9a4af` |
| Linux ARM64 smoke screenshot archive | `18235335203` | 283 | `bae4f6ffefd48a2f5fbb57d55cdb29981f703edefc406bac3ddb088fc5f66f00` |

A separate local ARM64 build of v2.25.148 on the newer `7004eb97` source
passed lockfile verification, `npm ci`, typecheck, frontend build, native
packaging and strict/deep signature verification. The owner separately
approved replacing the local native app; the existing local signing identity,
hardened runtime, entitlements and rollback copy were verified. The installed
binary and Dock path were verified without launching the app. This is a private
local installation, not Developer ID signing, notarization, distribution,
clean-profile startup, native functional acceptance, or an upgrade test. No
private machine paths, certificate identifiers or profile data are included.
The newest public release still observed via GitHub is
[v2.25.147](https://github.com/bradleybond512/crystal-ball/releases/tag/v2.25.147).
The earlier five-target build does not cover subsequent security and metrics
changes. Keep public release held under the existing readiness gates.

### P0 #2: re-run selected source inventory checks on the newer main

Ran the three fixed, generic source suites from the previous checkpoint twice
on unchanged `7004eb97` using Node v22.23.1 and npm 10.9.8, with fresh
temporary homes/config/cache, npm offline,
no lifecycle scripts, no package installation and a 120-second per-command
limit. The root lockfile SHA-256 was unchanged:
`14472b79f76ddeb930aa8e929a148b593caab85dbc4fc515c6e66f454545c9e4`.
Both runs of `npm --ignore-scripts run metrics:check` also exited zero. All six
TAP test processes exited zero with complete seven-counter summaries, no
stderr, failures, skips, cancellations or todos. The two rounds agreed:

| Command (`npm --ignore-scripts run`) | Round 1 pass / tests | Round 2 pass / tests |
| --- | ---: | ---: |
| `test:public-metrics` | 23 / 23 | 23 / 23 |
| `test:notice-attribution` | 2 / 2 | 2 / 2 |
| `test:release-doc-sync` | 33 / 33 | 33 / 33 |

These are selected command results, not the full per-suite inventory or a
unique project test total. The test run did not measure live availability,
website deployment, native runtime behavior or calibration.

### Remaining acceptance, by objective

All 15 objectives remain open against their original done-when criteria. This
makes the next evidence work visible without spawning additional small UX
claims or conflating source progress with acceptance.

| Objective | Current evidence | Remaining decision or acceptance |
| --- | --- | --- |
| 1. Release/beta | Build-only archive and private Mac evidence above | Current artifact provenance and native platform, update/rollback, public signing and publication gates; no public release yet. |
| 2. Public metrics | #2313, #2320, #2328, #2329, #2335; regenerated inventory and selected repeatable tests | Full executed-case inventory, live availability and deployed copy verification. |
| 3. License | GitHub detects AGPL-3.0 and attribution inventory exists | [#675](https://github.com/bradleybond512/crystal-ball/issues/675): reconcile actual grant/provenance and version-only versus version-or-later wording with owner/legal determination. |
| 4. Curated workspace | #2301 source-level 14-content-panel fresh Full preset | Isolated keyless first run, migration, variants, verified screenshots and polling measurements. |
| 5. Reliability scorecard | #2300 documented methodology and unavailable rows | Separately approved benign civilian outcome evidence; no claim of measured accuracy or reliability. |
| 6. Read-only MCP | Existing source policy and tests | Scoped opt-in, audit/minimization and permission escalation acceptance under separately approved security design. |
| 7. Renderer and CSP | #2317 and #2328 source inventory/documentation | Separately approved security boundary review, runtime CSP and minimal necessary exceptions. |
| 8. Performance | Build timing only, not product performance | Named-Mac isolated startup, CPU, memory, network, low-power evidence and budgets. |
| 9. README outcomes | #2315 outcome-first source copy | Current verified native screenshots and deployed copy. |
| 10. Feed states | #2314 and #2332 targeted synthetic UI regression fixes | Exhaustive generic status, timestamps and degradation acceptance. |
| 11. Variant strategy | #2318 source edition distinctions | Owner rationale/tier decision and verified shared-runtime acceptance. |
| 12. Platform clarity | #2316 platform matrix and older five-target build | Actual offered-artifact installation/smoke evidence and deployed labels. |
| 13. Contributor queue | #2319 contributor docs and starter issues #2321–#2325 | Queue classification and separately authorized stale/duplicate disposition; external contributor CI and review. |
| 14. Accessibility | #2304 targeted synthetic and hosted checks | Packaged keyboard, focus and VoiceOver acceptance; no inferred native pass. |
| 15. Activation privacy | #2303 disclosure correction | Separately approved minimal opt-in/revocation evidence and aggregate review; no new collection authorized. |

The controller [#1680](https://github.com/bradleybond512/crystal-ball/issues/1680)
reported 119 DONE, 185 MONITOR, 4 TODO and 7 WAITING, no next eligible item.
Outside-contributor PRs #2326, #2327, #2331 and #2336 each had 15 exact-head
hosted workflow runs requiring authorization; no executed hosted pass was
established. #2333's three source files match merged #2335; no duplicate
closure is performed here. Dependency age, install-script and other owner
controls remain unchanged. The most valuable next acceptance lane is a
separately approved, isolated native candidate with benign synthetic fixtures
and per-row evidence; it must not use or disrupt a live personal profile.
No new release, data collection, native execution, deployment or status closure
is authorized by this checkpoint.

### January 1 follow-up (23:31 UTC) — source evidence refreshed

The newer canonical main inspected for this follow-up is
`dc4cc3c5e11631213d2d1a9a8f924311a1bae59e` (tree
`41c77e7126846c40c15547e55de3527a674c8250`). Nine ordinary push workflows
completed successfully, including [Security Audit 53204376103](https://github.com/bradleybond512/crystal-ball/actions/runs/53204376103)
(all four jobs), [Release Integrity 53204376161](https://github.com/bradleybond512/crystal-ball/actions/runs/53204376161)
and [Smoke 53204376030](https://github.com/bradleybond512/crystal-ball/actions/runs/53204376030).
The nine merged PRs since the earlier checkpoint are #2337 (active Rust key
slots), #2339 (release-test selection), #2340 (null diagnostic row
handling), #2341 (measured foundation count drift checks), #2342 (platform
claims derived from the build matrix), #2343 (Markdown lint selection),
PR #2344 (operator manual clarification), #2294 (Vite 8.4.4 to 8.4.6), and
PR #2345 (workflow scanner and its hash source). The root lockfile changed
in #2342 and #2294. The earlier #2333 draft was closed at 01:11 UTC
after the initial checkpoint; its three source blobs match merged #2335.
The owner-approved [pointer comment](https://github.com/bradleybond512/crystal-ball/pull/2333#issuecomment-8269854786)
records that disposition.

On the refreshed documentation branch at
`05142a9cd27f2256496b94e6af394ef6a418466a` (using that main's source, with
no product changes relative to main), ran the following selected commands twice
with Node 22.23.1, npm 10.9.8, a temporary home/config/cache, npm offline and
lifecycle scripts disabled. The root lockfile SHA-256 was
`413f77b0edc1141f2443efe26798ee8a082ae5086d8a85cda94c87148dec9218`,
unchanged by the tests; the existing local dependencies were not reinstalled.

| Direct test command | Round 1 pass / tests | Round 2 pass / tests |
| --- | ---: | ---: |
| `node --test tests/public-metrics.test.mjs` | 105 / 105 | 105 / 105 |
| `node --test tests/notice-attribution.test.mjs` | 2 / 2 | 2 / 2 |
| `node --test tests/release-doc-sync.test.mjs tests/check-package-lock.test.mjs tests/sync-desktop-version.test.mjs` | 37 / 37 | 37 / 37 |

All six TAP processes exited zero with no stderr, failures, cancellations,
skips or todos. Both `npm --ignore-scripts run metrics:check` invocations
and `npm --ignore-scripts run docs:check` exited zero. Both checks were
repeated after the documentation edit and passed. These counts cover a
different command scope from the earlier checkpoint and are not comparable
as changes in total test count. The public-metrics
test command here exercises the direct inventory and receipt-parser fixtures;
it is not the full npm wrapper or an independent rerun of the five foundation
suites. The committed [foundation count manifest](../../config/foundation-test-counts.json)
now supplies five named suite receipts, not a unique full-project test count.
This is additional source and CI evidence, not measured live availability,
native acceptance, or evidence of the current deployed site.

The current public release remains v2.25.147. The earlier installed native
v2.25.148 candidate is still evidence only for the earlier source; none of
the nine subsequent merges is claimed to be installed, accepted or released.
The controller #1680 still reports 119 DONE, 185 MONITOR, 4 TODO, 7 WAITING,
no eligible item and no blocking entries. No acceptance objectives are closed
by these source checks; the isolated native test session, actual public artifact
acceptance/publication, and owner decisions remain separate gates.
