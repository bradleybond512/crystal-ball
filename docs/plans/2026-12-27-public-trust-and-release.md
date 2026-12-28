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
