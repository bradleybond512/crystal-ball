# Usability Uplift — Handoff for Codex

- **Date:** 2026-08-23
- **Author:** Claude; corrected after Codex audit of `origin/main` @ `3bf6d23e`
- **Status:** ACTIVE — UX-000 MONITOR after merged PR #1660; packaged desktop verification pending
- **Audience:** Codex / ChatGPT sessions working this repo
- **Companion docs:** [`docs/superpowers/specs/2026-06-14-grand-strategy-survival-os-design.md`](superpowers/specs/2026-06-14-grand-strategy-survival-os-design.md) (the north star this measures against)

---

## How to use this document

Read the [December 27 Codex Address List](plans/2026-12-27-public-trust-and-release.md)
for Bradley's current cross-cutting P0/P1/P2 release, trust and focus phase.
Do not add new panels or data providers while P0 objectives remain open
unless Bradley explicitly overrides the freeze. Reconcile overlapping claims
against this board and follow the plan's acceptance criteria, while preserving
controller task claims and required review/approval gates.

1. Read the **Verified findings** section. It is evidence, not opinion — every
   finding includes either a command you can re-run or the exact code paths and
   method used. Do not re-derive it from scratch; if the evidence now returns
   something different, say so in your PR and update this doc.
2. Pick ONE `UX-NNN` task. Claim it by opening a draft PR whose title names the
   task, and set its row in the Progress Tracker to `IN PROGRESS` in the same PR.
3. Follow the normal delivery path in [`AGENTS.md`](../AGENTS.md): `codex/*` branch,
   PR, cross-agent review verdict (`codex/*` → reviewed by **Claude**), then
   `bash scripts/pr-closeout.sh`.
4. Update the tracker row to `DONE` with the PR number in the same PR that
   completes the work.

**Do not** bundle multiple `UX-NNN` tasks into one PR. They are ordered so each
ships an independently verifiable user outcome or prerequisite gate.

---

## The single finding that frames all of this

**The app's stated centerpiece is not on its default screen.**

The north star defines success as: *open it, and within ~10 seconds you know your
survival posture across every domain, the top threats with time-to-impact and
confidence, the single best move — and you can commit it.*

Measured against the current default surface, posture scores zero. The survival
engine is real, wired, and fed by live data. It is funnelled through one
library-tier panel and one concatenated HTML string.

**This is a surfacing problem, not an engine problem. Do not write new engines.**
The repo's own guardrail from the Surfacing & Coherence cycle — *no engine merges
without a read-surface* — is nominally satisfied and functionally violated here.

---

## Verified findings

Each row was verified against `origin/main` @ `3bf6d23e`. Re-run the shown
commands or inspect the named paths and method to confirm.

### F1 — Posture has zero presence on the default surface

```bash
grep -ci posture src/components/HomeShellOverlay.ts src/services/home-shell/*.ts
```

Returns `0` for all eight files. The Home Shell (default surface since Phase 2 for
the full desktop variant) renders three briefing bands — `personal`, `changed`,
`critical` (see `src/services/home-shell/briefing-view.ts`) — and none of them
carry posture, moves, or time-to-impact.

### F2 — Exactly one surface renders survival posture

```bash
grep -rln "survival-outlook\|SurvivalOutlook" src/components src/app --include="*.ts"
```

Returns only `src/components/StormPosturePanel.ts` (257 lines). Its registration:

- `src/config/panels.ts:321` → `'storm-posture': { name: 'Storm Posture', enabled: true, priority: 1 }`
- `src/config/panel-metadata.ts:403` → `tier: 'library'`, `domain: 'hazards-weather'`

So the multi-axis survival posture is discoverable only by knowing to look for a
weather panel, in the Library tier, among 408 panels.

### F3 — 16 imports collapse into one string

`StormPosturePanel.ts:126-129` calls `renderSurvivalOutlook(...)` and string-concatenates
the result: `` `${banner}${modeChips}${overall}${cards}${movesCard}${outlook}` ``.

`src/services/survival/survival-outlook.ts` aggregates:

```bash
rg -o "from './[^']+'" src/services/survival/survival-outlook.ts \
  | rg -v "survival-types" | sort -u | wc -l
```

```
comms-fallback  comms-fallback-view  decision-consequence  decision-consequence-view
grid-down-certify  grid-down-certify-view  offline-playbook  offline-playbook-view
posture-calibration  posture-trajectory  posture-trajectory-view  projection-calibration
retrospective-digest  retrospective-view  world-branches  world-branches-view
```

The list contains 14 runtime imports and two type-only calibration imports. It is
the currently wired user-visible output of epics **E5** (world branches,
decision-consequence), **E6** (grid-down certification, offline playbook, comms
fallback) and the E7 retrospective view — rendered as a fragment at the bottom
of one panel. Retrospective output is normally empty until a live calibration
store is wired, so this does not establish that all E7 behavior is live.

### F4 — Static reachability leaves 5 modules outside the app graph

Static reachability walk from real app entry points over
`src/services/survival/` (56 modules): **51 reachable, 5 not imported by
non-test app code.** This establishes wiring, not runtime health.

Entry points (imported by non-test app code): `board-events`, `scrubber-view`,
`storm-posture-state`, `survival-map-modes`, `survival-moves`, `survival-outlook`,
`survival-outlook-render`, `survival-types`, `time-scrubber`, `world-snapshot`.

Outside the app graph: `lens-board`, `lens-marker-apply`, `lens-marker-style`,
`scrubber-loop`, `survival-posture-view`.

They do not share one blocker:

- The three `lens-*` modules need a stable identity join between incoming events
  and Cesium entities before they can be mounted reliably.
- `survival-posture-view` is a tested, render-ready projection that UX-001 can
  mount; it does not depend on Cesium identity.
- `scrubber-loop` is pure loop bookkeeping, while `TimeScrubberHud` is already
  mounted in `GodsVisionView`. Treat timeline consolidation and map-cursor wiring
  as a design task, not as an unmounted-module task.

> **Note on method:** an earlier pass of this walk reported 46 unreachable. That
> was wrong — the edge regex missed the `.ts` extension used in relative imports
> (`from './survival-posture.ts'`). If you re-run a reachability check, match
> `from '\./([A-Za-z0-9._-]+?)(?:\.ts|\.js)?'`.

```bash
node --input-type=module - <<'NODE'
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = 'src';
const survival = 'src/services/survival';
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});
const appFile = (path) => path.endsWith('.ts')
  && !path.includes('/__tests__/') && !/\.test\.[cm]?ts$/.test(path);
const files = walk(survival).filter(appFile);
const byName = new Map(
  files.map((path) => [path.slice(survival.length + 1, -3), path]),
);
const importPattern = (prefix) => new RegExp(
  String.raw`(?:from\s*|import\s*\(\s*)['"]${prefix}([A-Za-z0-9._-]+?)(?:\.ts|\.js)?['"]`,
  'g',
);
const entries = new Set();
for (const path of walk(root).filter(
  (file) => appFile(file) && !file.startsWith(`${survival}/`),
)) {
  for (const match of readFileSync(path, 'utf8').matchAll(
    importPattern('@/services/survival/'),
  )) if (byName.has(match[1])) entries.add(match[1]);
}
const reachable = new Set(entries);
const queue = [...entries];
while (queue.length > 0) {
  const current = queue.shift();
  for (const match of readFileSync(byName.get(current), 'utf8').matchAll(
    importPattern('\\./'),
  )) if (byName.has(match[1]) && !reachable.has(match[1])) {
    reachable.add(match[1]);
    queue.push(match[1]);
  }
}
console.log({
  modules: files.length,
  reachable: reachable.size,
  outside: [...byName.keys()].filter((x) => !reachable.has(x)).sort(),
});
NODE
```

### F5 — Panel count is now a usability liability

```bash
sed -n '/^const FULL_PANELS:/,/^const TECH_PANELS:/p' src/config/panels.ts \
  | rg -o ': \{ name:' | wc -l
```

Returns **408**. The earlier 502 command was invalid because it continued through
the tech, finance, happy, and category maps. The `intelligence`
`PANEL_CATEGORY_MAP` entry
in `src/config/panels.ts:1239`
holds 307 panel keys. Library's 12 domains and ⌘K make panels *searchable*,
but you must already know what to search for.

### F6 — `CLAUDE.md` is stale on this point

At the reviewed base, `CLAUDE.md` states 406 panels in the Home Shell / Library
sections. The actual count is 408 (F5). This roadmap-integration PR corrects that
single stale number without reflowing the surrounding prose.

---

## Tasks

### UX-000 — Zero-key first-run contract *(do this before UX-001)*

Exit condition: Packaged desktop verification confirms the merged zero-key
first-run contract on the installed app.

Reviewed 2026-12-20: Offline Home checks reproduced stale card status and lost keyboard focus during refresh. [#2045](https://github.com/bradleybond512/crystal-ball/pull/2045) covers these transitions. A fresh packaged run still needs to demonstrate useful cards and timing on both launches. The review date is a reminder, not an acceptance forecast.
Review after: 2027-01-18

The packaged zero-key runtime was tested on 2026-09-18; useful Home coverage
was not demonstrated ([handoff #1725](https://github.com/bradleybond512/crystal-ball/issues/1725)).
Static wiring shows only that
credentials are not universally required; it does not establish network,
upstream, provider, or data availability: 50 of 58 definitions in
`src/services/providers/provider-registry.ts` use no authentication, 66 of 78
entries in `src/services/runtime-config.ts` require no effective desktop secret,
and a disposable sidecar starts with zero provider/API keys (its local trust
token remains mandatory).

```bash
node --import tsx --input-type=module - <<'NODE'
const { PROVIDER_DEFINITIONS } =
  await import('./src/services/providers/provider-registry.ts');
const { RUNTIME_FEATURES } =
  await import('./src/services/runtime-config.ts');
const noAuth = PROVIDER_DEFINITIONS.filter((x) => x.authType === 'none').length;
const noDesktopKey = RUNTIME_FEATURES.filter(
  (x) => (x.desktopRequiredSecrets ?? x.requiredSecrets).length === 0,
).length;
console.log({ providers: PROVIDER_DEFINITIONS.length, noAuth,
  features: RUNTIME_FEATURES.length, noDesktopKey });
NODE
```

Historical findings before merged PR #1660 (retained as the rationale for the
implemented contract; not new findings against current main):

- `WelcomeFlow` says listed sources work with "no key" while naming NewsAPI and
  OpenWeatherMap; both require configured keys in repository wiring.
- A clean Home Shell begins with an unavailable change digest and all 12 default
  Deck cards marked `not loaded`, without a readiness budget or clear next step.

- **Correct:** distinguish no-key sources from services with free-key tiers.
- **Show:** explicit startup/readiness progress and useful keyless coverage.
- **Require:** every default card settles to useful data or an actionable,
  truthful degraded state within a defined budget; it must not
  remain an indefinite loading placeholder.
- **Non-goal:** a broad provider rewrite. Fix the first-run contract, measure it,
  then proceed to posture surfacing.
- **Done when:** a clean zero-key run tells the user what works now, what is still
  loading, and exactly what an optional key would unlock.

Packaged protocol: [isolated zero-key acceptance](plans/2026-09-15-ux000-packaged-acceptance.md).
The existing source implementation is delivered. The isolated account test completed
with zero loaded credentials, but Home showed zero useful cards and twelve needing
attention on both launches. Timing captures and useful coverage remain incomplete;
no packaged pass is claimed. The test profile is now a used reproduction profile.
[Follow-up discovery](plans/2026-09-18-ux000-test-followup.md) owns bounded repairs.
Home contributor readiness merged in PR #1726;
[request-error preservation](plans/2026-09-19-ux000-request-error-preservation.md)
merged in PR #1728. [Local basic maps](plans/2026-09-20-ux000-local-map.md)
are claimed in PR #1729. UX-001 remains blocked until packaged acceptance passes.

### UX-001 — Posture band on the Home Shell

Dependencies: UX-000

Priority: C

Add survival posture to the default surface as a fourth briefing band.

- **Read from:** `storm-posture-state` — already an entry point, already fed live
  by `src/app/data-loader.ts`. Hydrate persisted posture once for cold/offline
  startup, then subscribe/unsubscribe to shared state; do not add a second fetch
  timer.
- **Reuse:** adapt the existing tested
  `src/services/survival/survival-posture-view.ts` projection, then render it in
  `src/components/HomeShellOverlay.ts`. Do not create a competing view-model.
- **Show:** overall band + the worst 2–3 axes and their lead-threat arrival and
  threat confidence. Do not present `AxisState.confidence` as epistemic
  confidence: production currently aliases its total to threat severity. Omit
  axis confidence until that contract is repaired. Likewise, omit trend unless
  it comes from a real prior-state comparison rather than the default `steady`.
- **Constraint:** the Home Shell is a **read-only** consumer of shared state
  (CommandCenterPanel is the single what-changed snapshot writer). Do not add a
  second writer. A stale, degraded, or non-secure posture must also prevent the
  shell's generic all-clear collapse.
- **Done when:** opening the app with no navigation shows current posture or an
  honest no-snapshot/stale state.

### UX-002 — "Best move now" + commit on the posture band

Dependencies: UX-001

Priority: C

- **Read from:** `buildSurvivalOutlook(...).decision.recommendedMoveId`, whose
  ranking path is `projectPostureTrajectory` → `buildWorldBranches` →
  `evaluateDecisionConsequences`. `null` means Hold.
- **Reuse:** `StormPosturePanel.ts` already implements working commit UI. Extract
  a scoped renderer/commit seam rather than reimplementing or adding another
  document-wide listener. Map the recommended ID back to the exact candidate and
  keep the `commitStormMove` path identical so after-action grading keeps working.
- **Show:** the single top-ranked move with its modeled effect, plus commit.
- **Done when:** the north star's "single best move to make now — and you can
  commit it" is true from the default surface.

### UX-003 — Give Emergency readiness its own reachable surface

Cornerstone #4 is "works at zero bars." Today `grid-down-certify`,
`offline-playbook`, and `comms-fallback` render as a fragment of a string inside a
weather panel (F3). The one thing that must be findable in an emergency is
currently the least findable thing in the app.

- Create one first-class, **read-only Emergency readiness** surface combining
  grid-down certification, offline playbook, comms fallback, and the current
  Lifelines v1 receipt. Show each capability independently with its capture time
  and expiry.
- The v1 receipt proves only a Lifelines snapshot. It must never make the whole
  Emergency Pack read "ready," and UX-003 must not change manifest schemas,
  storage, migration, or fabricate receipts for absent artifacts. UX-009
  exclusively owns the real multi-artifact Pack v2.
- Validate restored survival snapshots before use; do not cast untrusted
  localStorage JSON directly to `WorldSnapshot`.
- Must degrade correctly with the network disabled — that is the whole point of
  the feature. Verify offline, not just in tests.

### UX-004 — Make panels contextual instead of topical

Reuse what already exists rather than adding taxonomy: `src/config/panel-metadata.ts`
already carries `evidenceFor` keyed by `PlaybookCategory` (the situation dossier
consumes it).

- Add an explicit, curated **axis → panels** mapping so a degraded posture axis
  reveals a bounded, deduplicated, ranked set of relevant suggestions on the
  Deck. Keep contextual suggestions separate from persisted user pins.
- Include Disaster Lifelines for relevant supply, mobility, health,
  physical-safety, and energy/water states.
- Goal: panels stop being a 408-item catalog and become consequences of state.
- This is the task that actually pays down the panel count instead of managing it.

### UX-005 — Wire stable identity and mount the personal lens *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE

Evidence: [Design proposal #2011](https://github.com/bradleybond512/crystal-ball/pull/2011) and [identity and appearance contract](plans/2026-12-17-ux005-board-identity.md). Reviewed December 17, 2026. Monitoring tracks the design decision only. Production wiring remains blocked.

Exit condition: Obtain approval and merge the producer-to-renderer identity and timeline composition design before starting any wiring. Require separate implementation approval, proven input provenance, a single visual writer with exact restoration, and installed macOS/WebGL and screen-reader acceptance before closing the task.

Review after: 2027-01-16

The proposed earthquake pilot uses one accepted snapshot for both incoming events and Cesium entities. Renderer IDs alone cannot establish identity. No new lens, timeline opacity or personal scoring behavior is enabled by this document.

### UX-006 — Correct the stale panel count in `CLAUDE.md` *(completed in #1659)*

Update 406 → 408 (F5/F6). PR #1659 makes only that factual `CLAUDE.md` correction.

### UX-007 — Truthful Lifelines discovery *(first Lifelines uplift)*

The server already enforces exact query radii and per-category caps. The panel
currently clamps explicit saved-place requests to 25 km and globally slices its
"All" results, which can hide whole categories.

- Offer explicit 5/10/25/50 km choices. A saved radius is the initial preference,
  not a ceiling on a later user selection.
- Guarantee category representation before filling remaining result slots.
- Show requested radius, returned coverage, and provider coverage/expiry. Say
  "none reported" only inside coverage proven by the current response.
- Put Call and Open in Maps actions directly on eligible result cards; keep the
  existing map-popup actions as well.
- Add no provider, sidecar route, secret, or operational-status inference.

### UX-008 — Immediate, observable Lifelines prewarm

When a user pins a place or explicitly selects Prepare offline, persist the
choice first and enqueue the exact selected Lifelines fingerprint immediately.

- Expose queued/fetching/verifying/ready/partial/failed/cooldown states through
  an accessible live status.
- Verify the written snapshot by reading it back before reporting ready.
- Reuse one coordinator for manual, startup, and storm-triggered preparation.
- Back off failed work with a retry action; never turn failure into a success
  cooldown.

### UX-009 — Real multi-artifact Emergency Pack v2 *(High Assurance)*

Replace the current lifelines-only "pack ready" shortcut with receipts for
artifacts that were actually captured and read-back verified:

- exact Lifelines snapshot;
- scoped alerts;
- validated primary route (alternate optional);
- bounded offline-map coverage;
- bounded comms/contacts export.

Show readiness and expiry per artifact. Migrate v1 manifests as partial,
lifelines-only packs; never promote them to complete. Stage replacement so a
failed refresh cannot erase the last known-good pack. This task requires the
High Assurance storage/migration approval gate before implementation.

### UX-010 — Explicit current-location Lifelines mode *(High Assurance)*

Add a click-initiated, session-only location anchor:

- disclose permission, accuracy, and observation time;
- handle denial, stale fixes, and zero-valued coordinates honestly;
- do not continuously watch, log, analyze, persist, or include the location in a
  pack without a second explicit save/prepare action.

This task requires the precise-location privacy approval gate. Do not add a new
Tauri permission/plugin without a separate design and approval.

### UX-011 — Hazard and closure exposure, never "safe" routing *(High Assurance)*

Keep route computation separate from hazard evidence. Report only:

- reported intersection/impact;
- no reported intersection within the explicitly covered, current feeds; or
- unknown.

Start with existing allowlisted NWS/IPAWS geometry where it is jurisdictionally
applicable. Add 511/WZDx feeds one jurisdiction at a time only after a live body
probe and usage-rights review. Never label a site or route safe, clear, or open
from missing data. This safety-critical reasoning/provider task requires the
High Assurance approval gate.

### UX-012 — Outage coverage matrix and provider telemetry

First surface the evidence already available from ODIN and provider health:
accepted, dropped, and contributed rows; observation time/expiry; covered versus
unknown geography; and the exact source behind every claim. A provider that
contributed zero valid observations must not count as healthy corroboration.

Any new outage origin, sidecar route, allowlist, secret, or cross-provider
reconciliation belongs to tracked High Assurance task UX-015 with live
response-body evidence. Never sum overlapping providers or turn uncovered empty
data into zero outages.

### UX-013 — Hotel operational evidence *(High Assurance provider task)*

Keep OSM lodging as directory-only. Add an operational hotel adapter only if its
license permits the required display/cache behavior and a live probe proves the
consumed schema. Every row must identify source, coverage, observation time, and
expiry. Never infer vacancy, power, access, or availability from a listing,
hours, price, capacity arithmetic, or HTTP 200. If no suitable source exists,
ship only Call/Open in Maps/confirm-directly actions and retain `unknown` status.

### UX-014 — Fuel operational evidence *(High Assurance provider task)*

Status: MONITOR — HIGH ASSURANCE
Evidence: [Candidate #1918](https://github.com/bradleybond512/crystal-ball/pull/1918); [approved documentation checkpoint](plans/2026-11-19-ux014-fuel-qualification.md); [France qualification evidence and open requirements](validation/UX-014-FUEL-SOURCE-QUALIFICATION.md). Rights/schema and snapshot publication verified; operational confirmation, withdrawal and timestamp contracts remain unresolved. Checkpoint publication approved November 19; no provider implementation approved. Full UX-014 acceptance remains open.
Exit condition: Establish operational confirmation, withdrawal and timestamp contracts, then separately approve and validate a provider; this historical qualification checkpoint implements no source.
Review after: 2026-11-29
Priority: C

Keep OSM fuel sites as directory-only. Add operational fuel evidence only behind
the same license, live-probe, bounded-timeout, cache, allowlist, health, and
expiry contract as UX-013. Never infer fuel inventory, power, access, or queue
conditions from a listing, price, hours, or missing report. Hotel and fuel remain
separate PRs so one provider cannot broaden the other's truth boundary.

### UX-015 — New outage provider integration *(High Assurance provider task)*

Status: MONITOR — HIGH ASSURANCE
Approval: November 19, Bradley approved the bounded UKPN design and local implementation; November 28, protected delivery preparation was authorized.
Evidence: [Candidate #1919](https://github.com/bradleybond512/crystal-ball/pull/1919); [approved UKPN design](plans/2026-11-19-ux015-ukpn-design.md); [historical fixture evidence](validation/UX-015-UKPN-REGIONAL-REPORTS.md). Fresh independent review and hosted checks remain required.
Exit condition: Complete sustained live-feed and installed-app acceptance of the bounded regional reports; one coherent live snapshot, fixture checks and source delivery alone do not establish full acceptance.
Review after: 2026-11-29
Reviewed November 28: Mechanically reconciled reviewed candidate for protected delivery. A bounded public three-read probe accepted 11 of 53 records from matching publication metadata; sustained live and installed acceptance remain open. This date is a manual checkpoint, not an automation.
Priority: C

Add at most one new outage origin per PR after a live response-body probe,
coverage/overlap design, and usage-rights review. Normalize at the provider
boundary, record accepted/dropped/contributed counts, and keep the source
independent from ODIN unless evidence proves otherwise. A valid HTTP response
with zero accepted observations cannot cast a healthy corroboration vote.

### UX-016 — Consolidate timeline controller and cursor wiring *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE

Priority: C

Evidence: [Candidate #1922](https://github.com/bradleybond512/crystal-ball/pull/1922); approved [bounded timeline design](plans/2026-11-25-ux016-timeline-design.md), [historical validation](validation/UX-016-TIMELINE-CONTROL.md) and [current integration](validation/UX-016-SAFE-INTEGRATION.md). One controller and passive HUD filter timestamps in current records; this does not establish historical positions or complete the full task. Final review and required hosted checks govern integration.

Exit condition: Complete separately approved coherent cursor opacity and true-base restoration across 4D styling and new entity arrivals, resolve full timeline/lens identity composition, and record installed macOS/WebGL and screen-reader acceptance for one control, playback/seek/Latest, keyboard/focus, hidden pause, exit/re-entry and narrow/wide layouts. Historical replay and ordinary map support remain unverified; the bounded current-record filtering slice alone cannot close this task.

Review after: 2026-11-29

`TimeScrubberHud` is already mounted. Select one timeline controller, connect it
to map-cursor behavior, and remove redundant loop ownership without adding a
second animation loop. Compose its opacity contract with UX-005 lens styling so
two independent writers cannot fight over marker alpha.

### UX-017 — Complete fail-closed Mac main-sync toolchain repair

Implementation merged through PRs #1667 and #1693. Post-merge operational
verification completed on 2026-08-31 from a separate, SHA-pinned controller
checkout.

Dependencies: none

Exit condition: the LaunchAgent installs the merged commit through
`npm run main-sync:run` with Cargo available from
`/Users/bradleybond/.cargo/bin`, Node 22 selected, all required checks green,
and `status.json` recording a successful installation.

Review after: 2026-08-25

- **Change surface:** `scripts/setup-main-sync-agent.mjs`,
  `scripts/sync-main-to-mac.mjs`, and `tests/main-sync-agent.test.mjs` in #1667.
- **Preserve:** the canonical `~/Applications/Crystal Ball.app` target and every
  fail-closed lockfile, typecheck, build, packaging, signing, and required-check
  gate. Do not substitute manual app copying for the installer.
- **Verify:** after merge, stop the worktree-backed job and install from a
  separate controller checkout detached at the exact reviewed, merged SHA.
  Keep the moving `~/.crystalball-main-sync/repo` build clone separate. Use
  absolute Node 22 and `--no-start`, then inspect both the plist and loaded
  launchd state before removing the worktree. Require the canonical target and
  successful phase in `~/.crystalball-main-sync/status.json`, required-check
  provenance, matching installed/build hashes, and a valid strict signature.
- **Operational verification (2026-08-30):** the isolated fail-closed run
  installed canonical `main` at
  `ace938183462b50ef9ce871ab931e297a3e49942`, recorded `phase: installed`,
  preserved required-check evidence from PR #1689, and passed strict signature
  verification. It also proved the repair is incomplete: the Node 22
  coordinator's Cargo-first `PATH` resolves npm and nested package scripts
  through Node 26. See `docs/validation/UX-017-MAIN-SYNC-EVIDENCE.md` and the
  approval-pending design in
  `docs/architecture/UX_017_PINNED_NODE_TOOLCHAIN_BRIEF.md`.
- **Remediation verification (2026-08-31):** the approved pinned-toolchain
  change installed canonical `main` at
  `702dc5b0521f49542d1c6cb73238841006b9a793` with Node 22.23.1, npm 10.9.8,
  and Cargo 1.93.1. The candidate log window contained zero `EBADENGINE`
  warnings, `status.json` recorded `phase: installed`, installed/build
  executable hashes matched, and strict signature verification passed. The
  exact transcript and required-check provenance are in
  `docs/validation/UX-017-MAIN-SYNC-EVIDENCE.md`.
- **Post-merge relocation (2026-08-31):** PR #1693 merged at
  `6357dfa582146155c2f4cd01df52737a3000b61a`. The loaded LaunchAgent now runs
  Node 22.23.1 from the separate detached `controller` checkout while only the
  sibling `repo` is disposable. It installed the merged target with all
  required-check provenance, zero `EBADENGINE` warnings in a fail-closed log
  window, matching executable hashes, a valid strict signature, and launchd
  exit code 0. The exit condition is satisfied.

### UX-018 — Restore timely, authoritative forecast resolution

The 2026-08-24 live diagnostic snapshot reported 320 uncertain proxy labels,
348 late resolutions, and 12 overdue outcomes. Treat those counts as a baseline
to refresh, not immutable acceptance thresholds.

Dependencies: UX-017

Status: MONITOR — HIGH ASSURANCE
Priority: A
Review after: 2026-11-14
Exit condition: Seven consecutive scheduled passes with real eligible opportunities and zero eligible overdue outcomes, classified late causes, improved direct-label coverage in comparable cohorts, and accounting for every proxy or unresolved outcome.
Evidence: #1853 — [local resolver verification](validation/UX-018-RESOLVER-RUNS.md). Seven scheduled production passes and comparable direct-label coverage remain pending.

- **Change surface:** `src/services/intelligence/prediction-resolver.ts`,
  `prediction-resolution-cadence.ts`, `outcome-resolvers.ts`, and the resolution
  quality audit and focused tests.
- **Fix:** make resolver cadence observable and reliable, improve corroboration,
  and increase direct-label collection. Preserve provenance and keep direct,
  proxy, manual, and LLM-derived outcomes separable.
- **Fail closed:** uncertain proxies must never silently become authoritative
  labels or promotion evidence, and stale upstream data must not resolve a
  forecast as though it were current.
- **Done when:** no eligible outcome is overdue for seven consecutive scheduled
  runs; late-resolution causes are classified; direct-label coverage improves;
  and the audit can account for every remaining proxy or unresolved outcome.
- **Verify:** focused resolver/audit tests, `npm run test:intelligence`,
  `npm run test:diagnostics`, `npm run typecheck:all`, and fresh packaged-runtime
  diagnostics after installing merged `main`.

### UX-019 — Recalibrate weak forecast algorithms without lowering safety floors *(High Assurance)*

Use the clean direct/manual evidence produced by UX-018 to replay and, only when
the holdout result supports it, refit `warning-verification`, `analyst-loop`, and
`hierarchical-base-rate`.

Dependencies: UX-018

Priority: A

- **Change surface:** the relevant prediction bridges and algorithm ledger,
  calibration, replay, safe-adjustment, tuning-fixture, and diagnostics modules.
- **Preserve:** current minimum evidence, safety recall, lead-time, calibration,
  and promotion floors. Never make a failing algorithm appear healthy by
  weakening its gate or mixing proxy outcomes into the direct-label cohort.
- **Quarantine:** `warning-verification` remains quarantined until a versioned
  candidate passes the existing safety fixtures and a frozen holdout replay.
- **Done when:** each algorithm has a reproducible before/after decision with
  matched cohorts, Brier/log-loss and calibration evidence, sample counts, and
  an explicit promote, retain, or reject result.
- **Verify:** `npm run test:algorithms`, `npm run test:intelligence`,
  `npm run bench:cognition`, `npm run test:diagnostics`, and the applicable
  champion/challenger promotion gate.

### UX-020 — Grow entity and analog evidence before tuning

The 2026-08-24 snapshot had only 10 entity-trajectory and 24 analyst-loop
evaluations; episodic-analog had 117. These are evidence-collection signals,
not permission to tune against a tiny or repeatedly reused cohort.

Dependencies: UX-018

Priority: A

- **Change surface:** entity-trajectory, episodic-analog, and analyst-loop
  emitters plus their outcome identity, grading, and diagnostics seams.
- **First:** prove eligible forecasts are emitted, uniquely joined, resolved,
  and graded exactly once. Classify missingness before changing weights.
- **Then:** improve evidence weighting only through a versioned challenger and
  frozen, time-ordered holdout comparison after the existing promotion sample
  floor is met. Shared target/window labels must remain deduplicated.
- **Done when:** diagnostics show why any record is excluded, each candidate
  reaches the existing evidence gate, and the resulting promote/retain/reject
  decision is reproducible without proxy-only support.
- **Verify:** focused emitter/grading tests, `npm run test:algorithms`,
  `npm run test:cognition`, `npm run bench:cognition`, and
  `npm run typecheck:all`.

### UX-021 — Classify and recover degraded optional feeds

The 2026-08-24 snapshot reported ACLED, ThreatFox, and AIS as failing, with
AirNow intermittently impaired. A red feed is not automatically a code defect:
the runtime must distinguish absent user-owned credentials, upstream outage,
rate limiting, schema drift, and local adapter failure.

Merged evidence (PR #1692): the MCP implementation reads only the
authenticated, allowlisted missing-key projection and classifies ACLED,
ThreatFox, and AIS as `not_configured` without probing them when required
credentials are explicitly absent. A 2026-08-30 candidate run against the
running desktop sidecar reported 7 healthy, 3 not configured, and 0 degraded
representative feeds. Configured optional feeds now fail closed when ThreatFox
contributes zero observations, AIS is disconnected, or ACLED reports an
upstream failure; malformed feed envelopes cannot disappear from monitoring.
The current ACLED and ThreatFox sidecar adapters erase upstream HTTP 429 status,
so truthful named-feed rate-limit classification remains unresolved pending a
credentialed live probe and a separately approved provider-contract change.
Weekly persistence remains schema v1 and ignores configuration-only
states instead of recording a rollback-incompatible provider outage, while a
separate schema-v1 companion preserves the three-state weekly provider history
for additive MCP output and safe rollback. The ThreatFox registry now truthfully
declares its required key. Focused MCP tests passed 74/74; the full MCP suite
passed 232/232; provider tests passed 157/157; diagnostics passed 418/418 plus
28/28 Node tests; both TypeScript configurations passed.
Repository smoke remained YELLOW because the live `usgs-surface-water` feed
was erroring. PR #1692 merged the completed optional-key and degraded-feed
classification work; the tracker is waiting for a separately approved
High Assurance provider-contract design and credentialed live probe before
implementing truthful HTTP-429 classification.

Dependencies: UX-017

Exit condition: A concrete provider-contract design preserves upstream HTTP-429
evidence for ACLED and ThreatFox, a credentialed live probe confirms the actual
response shape, and the user explicitly approves that High Assurance design.

Reviewed 2026-10-16: PR #1692 covers optional-key and degraded-feed classification; a concrete High Assurance provider-contract design, Bradley's explicit approval, and a credentialed ACLED/ThreatFox HTTP-429 response-body probe remain pending. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15

- **Change surface:** the affected provider adapters and the shared feed health,
  resilience, latency, diagnostics, and dashboard paths. Add provider code only
  where a fresh live response-body probe demonstrates an implementation defect.
- **Credentials:** document actionable setup for missing optional keys without
  storing or printing secrets. Credential absence must remain `not configured`,
  not be misreported as a healthy feed or a retryable outage.
- **Recovery:** keep bounded timeout, retry/backoff, freshness, provenance, and
  fail-closed semantics. Never infer zero events from missing coverage.
- **Done when:** each named feed has a reproducible state classification and
  either returns fresh validated observations or exposes a truthful actionable
  degraded state; intermittent recovery clears only after a healthy live probe.
- **Verify:** focused adapter/resilience tests, `npm run test:diagnostics`,
  `npm run smoke`, `npm run typecheck:all`, and packaged-runtime feed diagnostics
  using only credentials already configured by the user.

### UX-022 — Make OpenAQ sampling truthful and desktop-local

OpenAQ v3 global latest measurements are a changing offset-paginated sample,
not a completeness-proven global ranking. Keep the user-owned API key and
bounded collection in the desktop sidecar, and make web behavior explicitly
inapplicable rather than recording a failed or healthy provider vote.

- **Change surface:** OpenAQ sidecar collection, normalized renderer contract,
  panel loading/error/empty states, runtime fallback policy, and dead v2 route.
- **Security and reliability:** reject redirects before sending the API key;
  cancel rejected response bodies; bound pages, bytes, concurrency, retries,
  and deadline; invalidate cache and in-flight work on credential rotation.
- **Done when:** the panel says `Recent Highs` and discloses best-effort sample
  coverage; strict adapter output drives health; web performs no OpenAQ fetch;
  malformed, stale, partial, oversized, or all-dropped data fail closed.
- **Verify:** live response-body probes, focused renderer/sidecar mutation tests,
  `npm run test:openaq`, `npm run test:airquality`, `npm run test:providers`,
  `npm run test:sidecar`, and `npm run typecheck:all`.

### UX-023 — Truthful automatic Little Snitch local feed *(High Assurance)*

The Little Snitch panel currently tells the user to write an export file, but
the packaged sidecar does not receive the documented path and the legacy
exporter can fail silently after a Homebrew Node upgrade.

- **Change surface:** the Little Snitch exporter/installer, fixed local sidecar
  path wiring, strict snapshot validation, and the panel's missing/stale/empty
  states.
- **Privilege boundary:** no persistent root job may execute Homebrew Node,
  repository JavaScript, or another user-writable path. Automatic collection
  must authorize only a fixed root-owned read helper; sanitization and storage
  stay unprivileged.
- **Privacy and reliability:** raw traffic CSV remains in a bounded process pipe,
  snapshots are allowlisted, private, bounded, and atomically replaced, and a
  failed refresh cannot overwrite the last known-good snapshot.
- **Done when:** the packaged full desktop app discovers the documented export
  without shell environment setup, distinguishes ready/empty/missing/stale/
  invalid/permission states, and a five-minute background refresh survives a
  Node upgrade without restoring the unsafe legacy daemon.
- **Verify:** focused exporter/installer/sidecar/frontend tests with mutation
  proofs, Rust tests, `npm run typecheck:all`, `npm run secrets:scan`, the
  agentic validation gate, and an installed-app live probe that reports only
  schema, count, freshness, ownership, and mode.

### UX-024 — Persistent pane review trail *(High Assurance)*

Turn the existing alert-backed pane promotion into a finite, persistent review
workflow without changing alert scores, thresholds, or acknowledgement state.

- **Show:** every active unreviewed alert-backed pane in a fixed navigator with
  severity counts, Next unreviewed, Open, and Mark reviewed actions. Decorate
  mounted panes and sidebar entries with matching labeled severity accents so
  lower-ranked issues remain discoverable while scrolling.
- **Review semantics:** reviewing records the exact active evidence identities
  for that pane; it never acknowledges, dismisses, pins, or snoozes an alert.
  Newer evidence for the same alert ID reopens the pane.
- **Promotion:** retain at most three eligible panes using the existing score
  bands. Preserve incumbents while eligible; only an urgent-band newcomer may
  replace a standard-band incumbent. Use CSS order only and never mutate the
  user's saved DOM order.
- **Constraints:** reuse `unifiedAlertStore`, `alert-routing`, the current
  sidebar-heat subscription, and its single decay timer. Strictly validate and
  bound persisted review state, navigate through the existing Home Shell-aware
  resolver, use text/icons in addition to color, and respect reduced motion.
- **Non-goals:** pane-native signals that do not emit `UnifiedAlert`, alert
  scoring or calibration changes, provider/Tauri work, and mobile redesign.
- **Done when:** an analyst can review every active alert-backed pane, clear the
  queue without mutating alert truth, and see the pane reopen on new evidence;
  no more than three panes are promoted and saved pane order remains unchanged.
- **Verify:** focused projection, persistence, promotion, component, navigation,
  accessibility, teardown, and performance tests with mutation proofs;
  `npm run test:renderer`, `npm run typecheck:all`, the agentic validation gate,
  and a manual full-desktop review flow.
- **Evidence:** PR #1689 records 24/24 focused tests, 14,690/14,690 renderer
  tests, zero axe violations at full and compact widths, a 457.6 KiB gzip main
  entry plus a separate 3.7 KiB review chunk, and a passing agentic validation
  gate. The complete clean-tree mutation transcript, confirmed diffs, exact
  failing assertions, full restored SHA-256 values, and quoted validation output
  are recorded in `docs/validation/UX-024-MUTATION-PROOFS.md`.

### UX-026 — Location and saved-place impact in alert digests *(High Assurance)*

Status: MONITOR
Evidence: #1704 — reviewed source candidate; local and CI evidence in the PR.
Exit condition: Complete packaged digest expiry, keyboard/focus, cached-camera and partial-source acceptance; resolve or explicitly retain the two conservative NWS data limitations documented by review.
Reviewed 2026-10-16: The cited source/integration evidence does not complete Bradley's packaged digest expiry, keyboard/focus, cached-camera or partial-source acceptance; the two conservative NWS data limitations still require resolution or explicit retention. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15

This is manual acceptance tracking, not a recurring task or monitoring automation.

Make every "Since you last looked" story immediately answer where the event is
and whether current evidence indicates impact to any saved place.

- **Show:** a deterministic location row and saved-place impact row on every
  story. Impact states are `likely`, `possible`, `no reported overlap`,
  `unknown`, or `not evaluated`; never say safe, unaffected, or all clear.
- **Fail closed:** `no reported overlap` requires complete, current affected-area
  evidence evaluated against every saved place. Missing, stale, malformed,
  centroid-only, cold-rehydrated, partial-member, or over-budget evidence is
  `unknown`. A global alert is only `possible` at saved places unless direct
  evidence supports a stronger conclusion.
- **Privacy:** saved-place names, IDs, coordinates, radii, tags, notes, and
  priority stay local. Model output may summarize why a story matters but cannot
  supply or override location, impact state, place names, or evidence wording.
- **Scope:** add a shared pure alert-presentation projection, but wire only the
  digest overlay in this task. Preserve alert ranking, thresholds, cadence,
  acknowledgement, snooze/pin state, dismissal behavior, providers, and polling.
- **Accessibility:** expose the overlay as a labeled modal dialog, render stories
  as semantic articles, trap and restore focus, retain Escape/backdrop/close
  dismissal, and provide bounded scrolling at compact sizes.
- **Done when:** no rendered story can omit either required row; model failure
  falls back to deterministic ranked-alert cards; saved-place or member changes
  reproject locally without another model call; complete negative weather
  coverage is explicitly labeled as not an all-clear.
- **Verify:** focused projection, prompt/privacy, fallback, component,
  accessibility, lifecycle, performance, and mutation tests; `npm run
  test:weather`, `npm run test:renderer`, `npm run typecheck:all`, and the
  agentic validation gate.
- **September 14 resumption:** the approved third repair cycle completed the
  malformed-response, optional-onset and bounded-validation repairs. Candidate
  `b81d9dc28` passed the 15,327-test agentic gate; 25 literal mutation proofs
  were rebuilt on a clean isolated copy. Independent review still blocks
  acceptance on open-digest expiry invalidation and FAA partial-source loading.
  Bradley approved the [fourth-cycle repair](plans/2026-09-14-ux026-fourth-cycle-proposal.md)
  after these findings. Fourth source `a3c3c3c0c` fixes both, but independent
  review found that ordinary healthy GDACS cache hits lose camera hazard context.
  Bradley approved the bounded [cached-context repair](plans/2026-09-14-ux026-cached-gdacs-repair.md);
  source `f977aee1f` passed 15,350 tests and independent source review.
  On September 15 the approved map dependency prerequisite merged to main;
  UX-026 rebased without behavioral changes and passed 15,342 tests in the
  integration gate plus the separate 8-test storm-source suite. The fresh audit
  reports zero vulnerabilities; the 444.4 KB main bundle passes the unchanged
  460 KB limit. Fresh Claude review and publication closeout remain open. See
  [resumption evidence](validation/UX-026-RESUMPTION.md) and
  [literal proofs](validation/UX-026-MUTATION-PROOFS.md). No merge or installation
  occurred; the recurring controller remains deleted.

---

### UX-027 — Evidence-scoped Home reassurance *(High Assurance)*

Replace unsupported Home all-clear claims with the limits of available reports,
while preserving detected threats and their actions. Bradley approved the
[implementation design](plans/2026-09-07-ux027-evidence-scoped-home-design.md)
on 2026-09-07.

- **Scope:** briefing projection, Home rendering, focused behavioral tests.
- **Coverage contract:** report generation is not source freshness. No current
  production input establishes complete per-place coverage; empty, unavailable,
  offline, or freshly recomputed reports cannot produce an all-clear state.
- **Show:** three persistent bands with evidence limitations; distinguish zero
  saved places, missing reports, and empty available reports. Preserve positive
  impacts, worldwide context, severity, action text, and dossier links.
- **Non-goals:** providers, spatial matching, forecasting, posture/planned
  benefit, notifications, storage, and UX-025/UX-026 ownership.
- **Done when:** degraded/empty states never imply clearance; calculation time
  cannot refresh evidence age; positive threats remain visible.
- **Verify:** Home, survival, renderer, actual targeted-suite selection, type
  checks, unchanged bundle budget, mutation proofs, independent review, and
  manual packaged evidence with an identified build.
- **Evidence:** [validation report](validation/UX-027-EVIDENCE-SCOPED-HOME.md) records automated and mutation checks, six native scenarios, restoration, and independent acceptance review.

---

### UX-031 — Reliable system appearance lifecycle

Status: MONITOR
Evidence: #1720 — source merged with clean audit, tests and review.
Exit condition: Verify system appearance switching in the packaged main window and its unified Settings dialog; retain initial-paint and full native visual acceptance as explicitly scoped follow-ups.
Reviewed 2026-10-16: PR #1720 and its automated/module evidence do not replace Bradley's packaged main-window and unified-Settings system-appearance check; initial-paint and full native visual acceptance remain separately open. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15

Source is delivered; packaged acceptance remains open. This status does not start
an automation or claim native acceptance.

Follow repeated system light/dark changes in main and Settings when no manual
choice exists. Preserve explicit choices (including session choices when storage
fails), happy's light default, html-owned theme, and existing theme events.
Correct the affected native light selector groups using the production cascade.
No native bridge, new materials, UX-025 experiment or initial-paint claim.

Acceptance: focused behavioral and real-bootstrap browser tests, applied-diff
mutation proof, packaged appearance verification and independent/Claude review.
Design: [UX-031 appearance brief](plans/2026-09-15-ux031-system-appearance.md).

---

### UX-032 — Settings keyboard containment

Status: MONITOR
Evidence: #1723 — reviewed source candidate and automated/mutation evidence.
Exit condition: Verify Settings focus, Tab, Escape, Places Edit handoff and foreground command palette in the identified packaged main build; retain full VoiceOver and appearance acceptance separately.
Reviewed 2026-10-16: PR #1723 and the merged Settings layering/scroll prerequisite #1801 leave Bradley's identified-packaged-build focus, Tab/Shift-Tab, Escape, Places Edit and foreground-palette acceptance pending; full VoiceOver and appearance acceptance remain separate. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15

This is manual acceptance tracking, not a new scheduled automation.

Packaged main `ee2a7aaac9be` on macOS 27.0 (26A428), September 15:
native menu Settings opens the unified dialog without moving focus inside.
Tab focuses the background Safety review banner. Escape dismisses Settings and
also switches Home to Classic. Reproduced through native UI automation; no
settings values were changed, and Home was restored afterward.

Acceptance: entering Settings moves focus inside; Tab and Shift-Tab remain in
visible enabled controls; Escape dismisses only Settings; closing restores a
connected invoking control; repeated opens and tab changes remain usable.
Keep native appearance acceptance separate. No native bridge or preference
migration is included.

Design: [UX-032 brief](plans/2026-09-15-ux032-settings-keyboard.md).
Evidence: [validation and review](validation/UX-032-SETTINGS-KEYBOARD.md),
[literal mutation proofs](validation/UX-032-MUTATION-PROOFS.md).
October 14 bounded local Settings layering/scroll candidate: [validation](validation/SETTINGS-MODAL-LAYERING.md); UX-032 remains MONITOR pending packaged/native acceptance.

---

## September 22 reliability intake from PR 1731

The [reviewed handoff](https://github.com/bradleybond512/crystal-ball/blob/ac70c0f6a0db3cfb3ff9d46b0f2bad129eb2e94a/docs/UI_PERF_HANDOFF_FOR_CODEX.md)
adds a warning-reliability priority lane. The
[integration brief](plans/2026-09-22-pr1731-integration.md) records corrections,
ownership and approval boundaries. UX-045 is the first design task, followed by
retention, situation identity, authoritative warning lifecycle and truthful
coverage before further reassuring Home surfaces. Existing tasks remain active.

These are accepted investigation/repair tasks, not claims that every historical
count or proposed remedy has been independently verified. PRs1730 and1732 remain
open; a locally installed build is not a merge. H19 was independently reproduced
against current main without real notifications. Correlation work belongs to
ACC-509 and ACC-510 in the prediction tracker, coordinated with PR1732.

The original report's proposed UX-039/UX-041 are intentionally not allocated:
blanket timeout/storage wrappers were undermined by its own later corrections.
UX-038 covers URL handling only; its unrelated persistence work is UX-057.
Do not turn H9 or the disproved sidecar-port/auth theories into tasks.
The seismic magnitude-type mismatch remains a discovery item under the existing
source-fusion program, requiring domain evidence before tolerance changes.

### UX-033 — Keep content reachable during stacked warnings

Status: MONITOR
Exit condition: Verify stacked-warning scrolling, keyboard actions, content/navigation reachability and resize/dismiss behavior in installed macOS/WebKit; retain the validated bounded cap.
Review after: 2026-11-21
Priority: S
Source findings: PR1731 H1.
Implementation update (2026-11-07): PR #1839 caps the measured warning shelf at 40% of the viewport remaining below EEW. Chromium geometry: 5 pass / 0 fail; clean-tree mutation: 0 pass / 5 fail; summary-strip: 8 pass / 0 fail; weather: 411 pass / 0 fail. Full agentic gate passed. The bounded code slice passed independent Sonnet review; installed macOS/WebKit acceptance remains open. MONITOR records the validated slice, not native acceptance or overall completion. Evidence: [UX-033-WARNING-STACK-CAP.md](validation/UX-033-WARNING-STACK-CAP.md).

Acceptance: Cap the measured notification stack and its reserved space together. At small window sizes, stacked warnings remain scrollable while content and navigation remain reachable.

### UX-034 — Assign ownership of top-of-window surfaces

Status: MONITOR — partial layout prerequisite in #1730
Evidence: #1730 — measured posture row, corrected offsets and data-center strip styling. Draft PR #1861 — bounded shelf-follow repair on actual main `5b08d9e8`: [UX034-BREAKING-STACK-FOLLOW.md](validation/UX034-BREAKING-STACK-FOLLOW.md). Qualified `ab0725e3a` tests/build/lint and mutation evidence are reused by verified exact input/build continuity, not fresh full executions; UX044 and UX033 cap remain preserved and browser coverage stays in existing Accessibility CI. Source `b82ae87f` received a genuine zero-blocker Sonnet review; this candidate-evidence metadata correction requires fresh review and hosted checks. Native/full-app/broader-rail acceptance remains open.
Evidence: Candidate PR #1946 (2026-12-08): the measured shelf exposed a Just In rail overlap with the sticky summary. The fix passed Chromium and focused Playwright WebKit with the actual SummaryStrip and a detecting visibility mutation. [UX-034-JUST-IN-SUMMARY-OVERLAP.md](validation/UX-034-JUST-IN-SUMMARY-OVERLAP.md). MONITOR and installed macOS acceptance remain unchanged.
Exit condition: Complete the top-of-window rail inventory and verify remaining overlap and native macOS/WebKit acceptance; keep UX-033 stack-height capping separate.
Reviewed 2026-10-16: PR #1730 and the merged Settings layering/scroll prerequisite #1801 leave the full top-of-window rail inventory, remaining overlap acceptance and Bradley's native macOS/WebKit verification open; UX-033 stack-height capping remains separate. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15
Source findings: PR1731 H2.

Acceptance: Inventory each rail as measured content or an intentional overlay; verify no overlap with summary, controls or navigation. PR #1730 moves the posture banner into the measured stack, corrects summary/breaking offsets and styles the data-center strip. Chromium regression and mutation evidence: [PR-1730-SUMMARY-STACK-LAYOUT.md](validation/PR-1730-SUMMARY-STACK-LAYOUT.md). Full rail inventory, remaining overlap acceptance and native verification are unfinished. October 14 adds bounded local Settings/Places layering and scroll evidence: [validation](validation/SETTINGS-MODAL-LAYERING.md); UX-034 remains MONITOR. UX-033 stack-height capping remains separate; this PR does not complete it.

### UX-035 — Gate background panel work by actual need

Status: MONITOR — HIGH ASSURANCE
Priority: B
Review after: 2026-11-14
Exit condition: Document native background/foreground and broader application acceptance after separately authorized delivery; until then retain the bounded two-panel scope and open acceptance.
Source findings: PR1731 H3.

Landed: [#1859](https://github.com/bradleybond512/crystal-ball/pull/1859) at `8bc006af2f80fdebb6398917c60b39d9797980b4` on 2026-11-07. [Design](plans/2026-11-06-ux035-hidden-presentation.md). Scope is the two profiled Alert Fatigue and Correlation Map presentation timers; broader application acceptance remains open. The reviewed two-panel code slice is merged. Installation, tags, releases, build dispatch and deployment remain paused.

Evidence: [Local QA, profile and browser results](validation/UX-035-HIDDEN-PRESENTATION.md): 45 selected suites passed, 19 behavior mutations caught; three matched profiles reduce invisible builds from 200 to zero with one queued recovery. Native background and application-wide acceptance remain open.

Acceptance: Profile foreground/background behavior before selecting panels. Reduce invisible presentation work while preserving safety monitoring and data dependencies; do not blanket-disable off-screen acquisition.

### UX-036 — Spread refresh work and honor battery policy

Status: MONITOR — HIGH ASSURANCE
Priority: B
Exit condition: Complete actual synchronized-refresh cost and power measurements, separately approved runtime staggering if warranted, real browser/WebKit battery integration and packaged warning-latency acceptance. Fixture evidence alone does not complete acceptance.
Review after: 2026-11-29
Source findings: PR1731 M1/M3.

Acceptance: Measure synchronized refresh cost and introduce bounded staggering through existing scheduling conventions; preserve maximum warning-detection latency and foreground recovery.

Bounded candidate: [Candidate #1912](https://github.com/bradleybond512/crystal-ball/pull/1912); approved [fixture-only design](plans/2026-11-16-ux036-scheduling-evidence-design.md) and [scheduler/battery evidence](validation/UX-036-SCHEDULING-EVIDENCE.md). Production timing is unchanged; full scheduling and power acceptance remains open.

### UX-037 — Prevent new unowned stacking levels

Status: MONITOR — HIGH ASSURANCE
Evidence: Candidate #1923 — 213 current declarations, preserved lexical repair and final CLI/CSSOM bypass corrections; [final repair QA](validation/UX-037-FINAL-REPAIR-NOV28.md). Candidate #1933 — bounded replay/palette runtime visibility follow-up ([runtime QA](validation/UX-037-RUNTIME-VISIBILITY-NOV29.md)); installed acceptance remains open.
Exit condition: Complete full runtime stacking, modal, focus, critical-banner and installed native behavior acceptance; static reconciliation alone does not establish ordering.
Review after: 2026-12-14
Priority: C
Source findings: PR1731 M2.

Acceptance: Inventory intentional stacking contexts and introduce a reviewed ratchet without changing current modal, focus or critical-banner behavior.

Runtime visibility follow-up (reviewed 2026-11-30 UTC): [approved Standard design](plans/2026-11-29-ux037-replay-hidden.md) keeps closed Alert Replay out of layout and moves unchanged palette CSS into the existing static stylesheet under a nonce-bearing style policy. The final-base gate passes 20 browser cases and 114 existing interaction tests ([evidence](validation/UX-037-RUNTIME-VISIBILITY-NOV29.md)); both clean-tree mutations detect the defects and restore matching hashes. Final tip review and publication follow the protected PR path. Existing stacking levels and CSP are unchanged. Updated installed-app verification and full UX-037 acceptance remain open; the review date is a manual progress checkpoint, not an acceptance forecast.

### UX-038 — Constrain video-channel link construction

Status: DONE — HIGH ASSURANCE; PR #1840 — fixed-origin error-link helper, behavioral tests and mutation proofs ([QA](validation/UX-038-LINK-SAFETY.md))
Priority: S
Source findings: PR1731 L1.

Acceptance: Verify configured and external handle paths, encode safe URL components and reject unsafe destinations with behavioral tests. Keep storage optimizations separate.

### UX-040 — Expose unavailable and stale feed outcomes

Status: MONITOR — HIGH ASSURANCE — UN coverage candidate #1994, broader acceptance open
Evidence: #1994 — simulated UN partial coverage, recovery and expiry. #1991 — simulated Amtrak coverage, cache and recovery tests. No live feed verification. #1841 — merged bounded news/status slice; local qualification, independent review and hosted checks passed.
Exit condition: Assess remaining feed-outcome gaps from measured failures; complete any warranted broader work only after separate evidence, design and approval, or document why no further work is needed.
Review after: 2026-12-23
Priority: S
Source findings: PR1731 M4/M8.

Acceptance: Distinguish denied, malformed, unavailable and stale-cache outcomes from a verified empty result. Start with measured failures; never log credentials or treat every isolated catch as a defect.

Bounded approved slice: preserve acquisition, cache and publication provenance;
use already-acquired matching news with verified acquisition age under two hours
when GDELT fails or returns empty; explain coverage and shared delivery groups
in the existing System Diagnostic overview. No new provider, polling, scoring,
navigation, deployment or installation is included. Local implementation preserves
legacy response shapes and analytical dates while the new views use explicit
provenance; proxied or legacy cache timestamps without acquisition proof stay
unknown and cannot qualify for fallback. Shared delivery groups do not establish
independent reporting. The approved slice merged in #1841 at
1509a12e4656a40f6725282c83033f1037018cfc after qualification and opposite-agent
review. Broader feed-outcome acceptance remains open; this evidence does not
establish complete app-wide coverage or a deployment.

#### Bounded cyclone continuation — 2026-11-08

Owner: Codex (`codex/cyclone-source-outcome-nov8`). Actual draft claim #1888 was
verified on 2026-11-08 at 23:47 UTC, with auto-merge disabled. This was explicitly
late: local source `11c5278051c9fc6fd4e1459d1be04b8aaaca9597` was implemented
before any draft claim existed. No preimplementation reservation is implied.

The separately investigated and approved Standard provider/status slice keeps
failed-source last-good observations, distinguishes NHC successful empty results
from failure, preserves the five-minute settled-at request budget and coalescing,
and exposes unavailable/incomplete coverage in the existing cyclone panel. The
current JTWC RSS is a regional bulletin index, not supported storm observations;
no linked bulletin parser or complete global freshness is claimed. Coordinate,
time and valid-track admission changes belong to separate B work. Prediction,
permissions, secrets, deployment and installation remain unchanged.

At the 2026-11-08 23:47 UTC draft-claim checkpoint: nine genuine expected RED
assertion failures, nine-case GREEN, expanded twelve-case GREEN, and normal signed
source hooks passed. Full providers-alias execution, detecting mutations, named
aggregate/build/bundle/lints, final exact-source review and hosted checks were
pending. The PR records subsequent exact-source outcomes. See [bounded A brief](CYCLONE_SOURCE_OUTCOME.md). Previous #1841 evidence
and broader UX-040 acceptance remain open; this continuation is not app-wide DONE.

#### Approved provenance correction — 2026-11-29

A replay found that the earlier retained-row draft could drive fresh urgent
advice after a 24-hour provider failure. Bradley approved separating current
actionable rows from historical display rows, clearing rejected-request cyclone
context, and rebuilding stale globe entities on completed refresh. Existing
cache/coalescing and advisory/retrieval timestamps remain; no new parser, age
threshold, preparedness rule or notification policy is included.

Implementation and integration qualification continue in the same #1888 claim.
The earlier draft-claim timing above remains historical. Live NHC returned zero
storms, so nonempty schema acceptance remains open; JTWC remains unsupported.
Full live-feed, advisory-age, offline-aging and broader UX-040 acceptance are not
complete. See [current bounded design and limits](CYCLONE_SOURCE_OUTCOME.md).

### UX-042 — Construct panels when needed without losing coverage

Status: MONITOR — HIGH ASSURANCE; partial prerequisite in #1714
Evidence: #1714 — five diagnostic factories use asynchronous construction, with browser lifecycle and last-viewed regression evidence. No measured startup savings established; the diagnostic chunk remains reachable from the startup graph.
Exit condition: Complete separately designed and approved construction profiling and any further lifecycle changes; verify service startup, Home contributors, restored layouts and on-demand navigation before declaring this task complete.
Reviewed 2026-10-16: PR #1714 establishes only the five-factory prerequisite; separately designed and approved construction profiling, measured startup impact and broader lifecycle/service/Home/restored-layout/navigation acceptance remain outstanding. The date below is a provisional manual progress check, not an acceptance forecast; on actual completion evidence, record the UTC assessment date and refresh any outstanding reminder to at most 30 days later, before merge if stale.
Review after: 2026-11-15
Source findings: PR1731 M6/H7.

Acceptance: Measure construction time independently from parsing; defer selected presentation objects while preserving service startup, Home contributors, restored layouts and on-demand navigation.

The broader construction program remains unimplemented. This partial evidence
and tracking update do not authorize it. Current bounded evidence and limits:
[PR-1714-INTEGRATION.md](validation/PR-1714-INTEGRATION.md).

### UX-043 — Reduce repeated alert subscriber scans

Status: MONITOR — HIGH ASSURANCE
Approval: November 17, Bradley approved the bounded correlation-feedback lookup design and local implementation; November 28, protected safe merge authorized.
Evidence: [Candidate #1914](https://github.com/bradleybond512/crystal-ball/pull/1914) — bounded correlation subscriber optimization; [approved design](plans/2026-11-17-ux043-correlation-subscriber-design.md) and [validation](validation/UX-043-CORRELATION-SUBSCRIBER.md).
Exit condition: Complete broader subscriber-contract and application-wide fan-out acceptance under a full store, preserving updates, ack/pin changes and failure isolation. The bounded optimization does not complete UX-043.
Review after: 2026-11-29
Priority: B
Source findings: PR1731 M7.

Acceptance: Measure fan-out cost and update subscriber contracts without losing updates, ack/pin changes or failure isolation. Demonstrate behavior and cost under a full store.

### UX-044 — Announce critical UI changes accessibly

Status: MONITOR
Evidence: #1854 — [browser and native verification](validation/UX-044-CRITICAL-ANNOUNCEMENTS.md). Candidate implementation only; manual VoiceOver/NVDA spoken-output and final macOS accessibility-notification acceptance remain open.
Review after: 2026-11-08
Exit condition: Record actual screen-reader spoken-output and final macOS accessibility-notification acceptance for the identified surfaces, including suppression, repeat updates and keyboard focus.
Priority: A
Source findings: PR1731 L3.

Acceptance: Review PR1730 and add missing live-region semantics without repeated announcements or focus theft. Verify screen-reader and keyboard behavior on identified surfaces.

### UX-045 — Keep advisories from suppressing warnings

Status: DONE
Evidence: #1733 — approved badge-only source repair, focused regression tests and three applied mutation proofs.
Approval: September 22, operator approved the badge-only correction; broader notification policy remains separate.
Source findings: PR1731 H19.

Acceptance: Allowed badge-only alerts must not consume the interruptive notification cooldown. Retain duplicate limits, critical bypass and user policies. Queue/coalescing is a separate lifecycle decision, not an implicit expansion of this repair.

### UX-046 — Preserve alert priorities at capacity

Status: DONE — HIGH ASSURANCE
Claim: #1734. The operator approved the bounded capacity policy on September 22, 2026.
Source findings: PR1731 H18. Source-age retention is tracked separately in UX-059.

Acceptance: after the existing capacity-enforcement flush, retain at most 500
alerts, evicting unpinned acknowledged entries before unpinned unacknowledged
entries and pinned entries last. Define all-pinned overflow and exact timestamp
ties explicitly. Preserve existing age, hydration, archive and notification
behavior; this task does not resolve the repeated pruning of old active alerts.
Coordinate with open PR1732 without modifying its hydration purge.
Design: [bounded cap repair](plans/2026-09-22-ux046-alert-cap.md).
Evidence: #1734 — [capacity regression and mutation results](validation/UX-046-ALERT-CAPACITY.md).
Implementation, local gates and independent substantive review pass. Final integration verdict and required CI govern merge.

### UX-047 — Keep national weather warnings current

Status: MONITOR — HIGH ASSURANCE
Owner: Codex (`codex/ux047-warning-freshness-nov1`); draft claim #1844.
Approval: November 2 UTC; complete national snapshots, five-minute base refresh,
offline/restart lifecycle and preserved history/user state.
Design: [approved implementation plan](plans/2026-11-02-ux047-national-warning-lifecycle.md).
Evidence: #1844 — [local validation, 57 mutation proofs and review](validation/UX-047-NATIONAL-WARNINGS.md). [Native port-collision repair and acceptance](validation/UX-047-FALLBACK-PORTS.md) cover acquisition, restart and range exhaustion on the repaired checkpoint.
Review after: 2026-11-14
Candidate evidence PR #1844; local integration validation and independent review govern merge. Historical isolated native receipts do not establish final integrated installed-app acceptance.
Exit condition: Verify the integrated packaged app across offline expiry/restart and normal startup, preserving user state; installation, release and deployment remain paused.
Priority: S
Source findings: PR1731 H12/H13/H14.

Acceptance: Schedule authoritative NWS refresh and reconcile updates, cancellations and expiry across restart; display issued and future-onset times honestly. Preserve national coverage, distinguish partial/failed fetches from an authoritative empty result, and reuse only helpers whose semantics match.

### UX-048 — Restore verified GDACS ingestion

Status: DONE — HIGH ASSURANCE
Claim: #1740 (`codex/gdacs-feed-repair-20260926`); held for final validation and review.
Approval: September 26, operator approved five verified MAP feeds, atomic failure behavior, the observed transfer cost and explicit unavailable volcano coverage.
Design: [approved GDACS repair](plans/2026-09-26-gdacs-map-repair.md).
Source findings: PR1731 H11.

Acceptance: Probe current response bodies and required parameters before choosing an endpoint; retain request, row count and consumed fields. Contract-test successful, malformed and empty responses without caching malformed bodies.

Evidence: #1740 — [live contract, regression and mutation results](validation/UX-048-GDACS.md). Five-hazard scope approved; volcano remains unavailable. Final review and CI govern delivery.

### UX-049 — Distinguish quiet sensors from missing observations

Status: DONE — HIGH ASSURANCE
Priority: S
Source findings: PR1731 H21.

Claim: #1845 (`codex/ux049-sensor-coverage`).

[Approved coverage design and reproduced failure](plans/2026-11-02-ux049-threat-sensor-coverage.md). Bradley approved the four-source implementation on November 2, 2026.

Acceptance: Carry real observation/fetch age and coverage into threat summaries. A failed or stale domain cannot become a freshly checked quiet sensor because aggregation ran. Check all-domain reassurance and partial coverage.

Evidence: #1845 — [verification, source coverage and live probe limits](validation/UX-049-THREAT-COVERAGE.md). Local implementation and validation cover the approved four sources. Final review and required CI govern delivery.

### UX-050 — Make Ghost Mode suppression unmistakable

Status: MONITOR — HIGH ASSURANCE
Review after: 2026-11-14
Exit condition: Verify shared suppression state, unknown-preference hold and notice accounting in the final integrated packaged app after separately authorized delivery. Historical isolated renderer receipts remain feature-head evidence.
Priority: S
Source findings: PR1731 H20.

Claim: #1846. Bradley approved the [critical-notification policy and implementation design](plans/2026-11-02-ux050-ghost-suppression.md) on November 2, 2026.

Acceptance: Approve explicit policy for critical alerts versus privacy/silence preferences; show persistent mode and suppression accounting. Do not silently bypass an existing user-selected privacy mode.

Evidence: #1846 — [Ghost Mode behavior, verification and limitations](validation/UX-050-GHOST-MODE.md). Local acceptance covers the shared dispatcher, eligible analyst nudges and both shell notices. Final review and CI govern delivery.

### UX-051 — Align RSS request budgets across boundaries

Status: MONITOR — HIGH ASSURANCE
Approval: November 17, Bradley approved the bounded eight-second total RSS budget design and local implementation; November 28, safe protected delivery preparation was authorized.
Evidence: [Candidate #1915](https://github.com/bradleybond512/crystal-ball/pull/1915); [approved design](plans/2026-11-17-ux051-rss-total-budget-design.md); [historical fixture validation and limits](validation/UX-051-RSS-REQUEST-BUDGET.md). The reviewed implementation is being mechanically reconciled onto current main; fresh independent review and hosted checks remain required.
Exit condition: Complete live-network and installed-runtime acceptance of the eight-second total deadline, sanitized timeout and existing fallback behavior; source delivery and fixture checks alone do not establish runtime acceptance.
Review after: 2026-11-29
Reviewed November 28: Candidate retained for protected delivery; installed-runtime and live-network acceptance remain open. This date is a manual checkpoint, not an automation.
Priority: B
Source findings: PR1731 M12.

Acceptance: Bound total sidecar redirect/request time below the renderer budget while preserving SSRF, authorization and cancellation checks. Test slow redirects and timely error delivery.

### UX-052 — Restrain derived alert interruptions

Status: MONITOR — HIGH ASSURANCE
Review after: 2026-11-14
Exit condition: Verify derived pacing and source-warning priority with shared Ghost suppression and warning retirement in the final integrated packaged app after separately authorized delivery.
Priority: S
Claim: [Draft PR #1847](https://github.com/bradleybond512/crystal-ball/pull/1847)
Source findings: PR1731 H15 remainder.

Acceptance: Separate derived-notification policy from authoritative warnings; define domain, cooldown, quiet-hour and burst accounting rules. Coordinate with ACC-509; do not change inference severity to mask delivery defects.

### UX-053 — Finish boot without awaiting all data sources

Status: MONITOR — HIGH ASSURANCE
Review after: 2026-11-14
Exit condition: Verify final integrated packaged startup, early warning processing and cancellation with Ghost recovery; historical isolated timing receipts are not installed-app acceptance.
Priority: S
Claim: [Draft #1848](https://github.com/bradleybond512/crystal-ball/pull/1848)
Source findings: PR1731 P0.

Acceptance: Define usable first-screen readiness separately from background acquisition; preserve initialization dependencies and failure visibility. Measure cold/warm boot and warning readiness, not only completion of one promise.

### UX-054 — Cover subproject dependencies in security checks

Status: DONE — HIGH ASSURANCE
Priority: S
Evidence: [#1849](https://github.com/bradleybond512/crystal-ball/pull/1849); [six-lock audit, adversarial controls and dependency assessment](validation/UX-054-DEPENDENCY-AUDIT.md). The candidate completes the bounded audit coverage; lower-severity findings remain visible, and external MCP pin hardening remains separate. No branch-protection, installation or delivery change is included.
Source findings: PR1731 M10.

Acceptance: Inventory all maintained lockfiles and exposed tools; add appropriately scoped audit coverage and resolve confirmed reachable issues without weakening thresholds.

### UX-055 — Surface stale credential validation honestly

Status: DONE — HIGH ASSURANCE
Evidence: candidate #1851 — [implementation, controlled verification and mutation results](validation/UX-055-CREDENTIAL-VALIDATION.md).
Priority: S
Source findings: PR1731 M11.

Acceptance: Show validation age and distinguish unavailable validation from an invalid key. Re-check only with explicit bounded provider behavior; do not rotate credentials or expose values.

### UX-136 — Show hourly patterns for the selected domain

**Status** Implemented in #2044. **Priority** Standard. **Dependencies** None.

After switching from earthquake to aviation or wildfire, all 24 hourly labels retained the earthquake pattern. Verify that the heatmap follows the selection across redraws without changing baseline or anomaly calculations.

### UX-056 — Bound retained storage without losing user evidence

Status: MONITOR — HIGH ASSURANCE
Evidence: [Candidate #1916](https://github.com/bradleybond512/crystal-ball/pull/1916); [bounded measurement contract](validation/UX-056-STORAGE-MEASUREMENT.md); [November 28 reconciliation](validation/UX-056-SAFE-MERGE-RECONCILIATION.md).
Exit condition: Separately design and authorize read-only live collection, establish a current baseline and resolve ownership/classification before claiming full retention acceptance; this fixture-only contract grants no cleanup or write authority.
Review after: 2026-11-29

Priority: B
Source findings: PR1731 M9.

Acceptance: Measure live storage and classify owned cache versus user evidence before proposing retention or cleanup. Backup, migration, deletion and installed profile changes require a separate approved design.

### UX-057 — Persist panel state only when it changes

Status: MONITOR — HIGH ASSURANCE
Priority: B
Source findings: PR1731 L2.

Acceptance: Inspect the six reported timer writers; remove redundant writes while preserving state across reload, failed storage and teardown. Verify each actual writer before changing it. Any cognition or self-tuning writer requires high-assurance design approval before implementation.

Evidence: [Candidate #1917](https://github.com/bradleybond512/crystal-ball/pull/1917); [approved test-only design](plans/2026-11-18-ux057-timer-persistence-design.md) and [six-writer evidence](validation/UX-057-TIMER-PERSISTENCE.md). Reviewed fixtures characterize existing timer writes without changing production behavior; fresh reviews and hosted checks remain required.
Exit condition: Complete separately approved TV storage-failure recovery and cognition teardown contracts, plus integrated lifecycle/storage acceptance. Synthetic timer evidence does not complete full UX-057 acceptance.
Review after: 2026-11-29

---

### UX-058 — Account for deferred and updated warnings

Status: MONITOR — HIGH ASSURANCE
Review after: 2026-11-14
Exit condition: Verify final integrated packaged held-warning accounting, permission cancellation and no replay across warning retirement and Ghost transitions; historical receipts are not installed-app acceptance.
Evidence: #1852 — [implementation and verification](validation/UX-058-DEFERRED-WARNINGS.md); [local dependency integration](validation/UX-058-LOCAL-INTEGRATION.md).
Priority: S
Source findings: PR1731 H19 follow-up and UX-045 scope limits.

Acceptance: design bounded handling of distinct warnings suppressed during an
interruptive cooldown, same-ID severity escalation, explicit channel preferences
and operator-visible suppression accounting. Define event identity, expiry,
cancellation, acknowledgement, mode changes, capacity, restart and teardown before
introducing a queue or digest. Preserve user privacy/silence choices and prevent
burst replay. UX-045 does not claim these behaviors are repaired.

---

### UX-135 — Identify the station behind each tide table

**Status** Implemented in #2043. **Priority** Standard. **Dependencies** None.

The picker can display San Francisco over New York readings. The loader requests a single station and the cache is shared. Show the returned station above its readings and clear the count when unavailable. Actual switching needs separate station-specific caching, request coordination and provider verification.

### UX-059 — Retain active alerts using authoritative lifecycle evidence

Status: DONE
Evidence: #1739 — [retention, provenance and 30 mutation proofs](validation/UX-059-RETENTION.md). Requires linked ACC-509 integration, final review and CI before delivery.
Claim: dependent draft #1739; approved [implementation brief](plans/2026-09-25-ux059-warning-retention.md). Integration hold depends on ACC-509 #1738.
Source findings: PR1731 H17; separated from UX-046's capacity-only correction.

Acceptance: separate event time from verified observation/retention time and
retain active multi-day alerts without notifying on every repoll. Cached replay,
failed fetches and old storm context must not manufacture freshness. Preserve
source chronology, ack/pin state and archive semantics. Define legacy metadata,
expiry, restart and migration behavior in an approved design; coordinate with
UX-047, ACC-509 and PR1732's hydration purge. Do not replace source timestamps
with the current clock or claim capacity ordering alone repairs retention.

---

### UX-060 — Preserve onboarding keyboard ownership against proactive digest

Status: DONE
Evidence: #1735 — [focus regression and mutation results](validation/UX-060-ONBOARDING-FOCUS.md).
Acceptance: first-run Welcome retains keyboard focus against digest handlers and late results. Skip proactive digest on the onboarding boot; preserve explicit post-onboarding opening, focus restoration and cancellation. No automatic resume queue.
Validation: focused 36/0, existing digest 115/0, final Home browser 6/0, twelve applied mutation runs, types and named gate. Earlier browser readiness failures remain documented; native acceptance is not claimed. Independent and substantive Claude review found no blocking findings; final integration verdict and required CI govern merge.

### UX-061 — Truthful, restrained map presentation

Status: DONE — focused implementation in #1802; final SHA-pinned review and required CI govern merge. Installed macOS acceptance is recorded separately after execution.

Repair point locations rendered as invented 500 km areas, retain all source/member IDs through clustering and selection, and distinguish situation confidence from EMA forecast metrics. Add complete keyboard-accessible member details before reducing persistent labels, cluster routine FAA camera context with zoom, and preserve existing urgent-warning geometry, provider acquisition, user layer/basemap choices and alert behavior. Home/readiness layout and forecast/scoring changes remain outside this task.

Evidence: #1802 — [bounded map cleanup](validation/MAP-CLARITY-CLEANUP.md). The affected gate passed with 27/0 model/widget, 7/0 popup, 124/0 geography/ACC-509, 17/0 local-map and six real-renderer browser cases; 45 clean applied mutation proofs restored exactly. Independent Sol medium and Sonnet medium review of the source/evidence candidate found no blocking findings. Final documentation, verdict, required CI and installed macOS acceptance remain separately SHA-pinned; no native WebKit or VoiceOver result is claimed here.

### UX-134 — Keep dependency lists aligned with the selected source

**Status** Implemented in #2042. **Priority** Standard. **Dependencies** None.

With the offline graph, selecting a new source left outgoing and incoming dependencies on aviation. Verify that both lists and reachable paths follow each selection, including after redraws. Leave graph calculations unchanged.

### UX-062 — Label forecasts that trail their own baseline *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE

Priority: S

Dependencies: ACC-008

Exit condition: Complete separately approved exact forecast-identity and matched-cohort evidence alignment, current comparator probability and freshness behavior with beats/trails/unverified/stale fixtures on supported surfaces; record installed macOS acceptance for disclosure keyboard/focus behavior, explanations and preserved probabilities, warnings and actions. The bounded Unverified-labeling slice and its local checks do not complete those requirements.

Review after: 2026-11-29

Claim: [Candidate #1886](https://github.com/bradleybond512/crystal-ball/pull/1886), `codex/ux062-forecast-baseline-labels`; Bradley approved the [bounded Unverified-labeling design](plans/2026-11-07-ux062-unverified-forecast-labels.md), documentation-only draft claim and local implementation on 2026-11-08. This partial slice labels unmatched HUD/Superforecast/scenario estimates and scopes Command Center's historical summary. The actual SituationDossier's categorical confidence stays unchanged. Full matched-cohort beats/trails, current comparator and freshness requirements below remain open; this task is not DONE or REJECTED. On November 28, Bradley authorized safe protected merges and a new Mac build. This slice has passed local validation on the combined security candidate; final review and required hosted checks govern integration. MONITOR retains the remaining baseline-comparison and installed-acceptance work without claiming completion or a merged result.

Evidence: [Candidate #1886](https://github.com/bradleybond512/crystal-ball/pull/1886) — [bounded local implementation and QA](validation/UX-062-UNVERIFIED-FORECAST-LABELS.md): 59 selected suites, 29 mutation proofs and isolated Chromium checks passed. Full baseline comparison acceptance remains open. [Current integration evidence](validation/UX-062-SAFE-INTEGRATION.md) distinguishes fresh checks from the original review artifacts.

The 2026-07-26 baseline put the analyst loop at Brier 0.569 over 32 resolved
forecasts. Answering 50% every time scores 0.25. Until UX-019 records a
promote, retain or reject decision, people should not see those probabilities
presented as calibrated.

- Change surface: the surfaces that show forecaster probabilities to the user
  (analyst HUD hypotheses, situation dossier, Command Center), reading the
  existing ACC-303 pairings and ACC-403 status. No new scoring code.
- Rule: where matched-cohort Brier skill is at or below 0 and the cohort meets
  the existing minimum-evidence floor, show "Trails base rate" and the paired
  baseline's probability next to the forecast. Below the floor, show
  "Unverified".
- Fail closed: unknown or stale skill shows "Unverified", never nothing. Never
  hide, round or change a forecast, and never suppress a warning. This task
  only adds labels.
- If ACC-008 shows every user-visible forecaster beating its baseline, close
  this task as `REJECTED` with that evidence.
- Done when fixture tests cover beats, trails, unverified and stale on each
  surface, and `npm run test:intelligence`, `npm run test:insights` and
  `npm run typecheck:all` pass.

## October 18 delivery-pipeline intake, reconciled November 7

The original read-only intake inspected `7e3bfed` on October 18. This revision
rechecks its premises against main `18f0da9bf` and the November 7 open-PR
inventory. It adds backlog definitions, not permission to implement a new
high-assurance design, change account settings, publish a release or install.
Existing task statuses and acceptance criteria above remain unchanged.

The proposed UX-064 duplicate-tolerant watchdog change is not imported as a
live task: it would weaken an intentional fail-closed check. On November 7,
[the duplicate issue](https://github.com/bradleybond512/crystal-ball/issues/1719)
was closed while [the original tracker](https://github.com/bradleybond512/crystal-ball/issues/1680)
was retained. The unchanged watchdog rerun
[passed](https://github.com/bradleybond512/crystal-ball/actions/runs/42391432447).
Keep duplicate detection fatal; do not arbitrarily select the newest tracker.
This supersedes the October proposal to close the original issue.

The intake does not authorize closing unrelated provenance or outreach issues.
Counts below are dated observations, not permanently current inventory.

November 8 delivery recheck at main `8e042ee29439d01fd3c1ad136665478c3dee358a`:
[PR #1825](https://github.com/bradleybond512/crystal-ball/pull/1825) merged the
scripts IP-address security update, [PR #1790](https://github.com/bradleybond512/crystal-ball/pull/1790)
was closed as fully superseded without deleting its branch, and
[PR #1797](https://github.com/bradleybond512/crystal-ball/pull/1797) merged the
reviewed download-artifact pin. Ten dependency PRs remain open in that dated
snapshot. [PR #1822](https://github.com/bradleybond512/crystal-ball/pull/1822)
also merged the Diagnostics/shortcut integration. These verified deliveries
do not complete the remaining backlog or native/release acceptance.

### UX-063 — Evaluate a bounded CI Sonnet review option *(High Assurance)*

Status: DONE — HIGH ASSURANCE
Evidence: [Candidate #1890](https://github.com/bradleybond512/crystal-ball/pull/1890); [reviewed retained-path decision](validation/UX-063-REVIEW-PATH-DECISION.md). This completes the approved documentation-only evaluation, not a new CI runner. Local Sonnet review remains; future CI credentials, billing or permissions require separately approved design. Exact-tip review and hosted publication acceptance remain required.

Priority: S
Dependencies: none

An October review transmission was denied, but that does not establish that
every Codex PR is blocked. November 7 PRs completed genuine Sonnet CLI reviews
with exact-source verdicts. Supported client/context repairs enabled those
reviews without changing billing or weakening the review gate. A later
individual denial must still be respected; past success is not a bypass.

- Discovery: compare the working existing CLI path with an optional CI path;
  establish whether the latter adds enough reliability to justify its cost.
- Proposed surface, only after approved design: cross-agent workflow and a
  bounded Sonnet reviewer modeled on the existing Codex CI path.
- Preserve exact-source review, Sonnet medium, secret scanning, spend limits,
  fork isolation, trusted base-owned code and minimal permissions. Never run
  untrusted PR code with privileged credentials or use CI to route around a
  denied transmission. Preserve the verdict path when the option is off.
- Any new credential, billing arrangement or persistent permission requires
  its own applicable authorization. Dependency labels follow current standing
  delegation, not the old owner-only wording.
- Done when the approved option has genuine positive and negative-path
  evidence, or a reviewed decision records that the existing path is sufficient.
  This proposal is not a prerequisite for later consolidation work.

### UX-133 — Restore National Debt sorting

**Status** Implemented in #2041. **Priority** Standard. **Dependencies** None.

In an offline fixture, clicking Debt/GDP twice left the same descending order each time. Verify the first click, repeat clicks and refreshed data. Sort the full list before limiting the display to 20 rows. Changing direction must not request new data.

### UX-065 — Reconcile the Round 4 checkpoint and remaining security drafts

Priority: S
Dependencies: none

The October checkpoint is historical evidence, not a current delivered count.
On November 7, seven old security drafts remain open: PRs #1761, #1765,
PRs #1769, #1770, #1778, #1781 and #1783. Some portions landed separately with
stronger repairs. Replaying their old ancestry can overwrite those fixes.

- Add a dated checkpoint with verified merge evidence and exact remaining
  scope per draft. Preserve the original checkpoint as history.
- Reconstruct only undelivered changes; retain main's corrected Unicode
  comparison, newest-attempt sync gate, workflow hardening and later auth/CSP
  integration. Sequence quota step 1 before step 2 and resolve shared owners.
- Require current-base tests, mutation evidence and genuine final reviews.
  New high-assurance decisions return to design approval. Do not mark an old
  full PR delivered merely because a bounded subset merged.
- Done when each draft is safely delivered, superseded with verified coverage,
  or has an explicit unresolved hold. Do not close unique work without approval.

November 9 reconciliation is **DONE** in [draft PR #1899](https://github.com/bradleybond512/crystal-ball/pull/1899): the [dated checkpoint](SECURITY_SCAN_ROUND_4_FOR_CODEX.md#reconciliation-checkpoint--november-9-2026)
records three open and four closed originals, verified replacement receipts,
remaining scopes and explicit ownership/acceptance holds. Independent review
confirmed the dispositions. Completion covers reconciliation and explicit holds;
the underlying security work remains open. November 28 authorization permits protected safe merging and local Mac installation; public releases, deployment and destructive cleanup remain held.

### UX-066 — Clear the dependency backlog in technically reviewed batches

Priority: S
Dependencies: none
Status: MONITOR
Evidence: [Merged #1902](https://github.com/bradleybond512/crystal-ball/pull/1902), November 28 at `6869676878a7e918eb0b297cee731cba9b2aebc9`; [security integration validation](validation/UX-066-SECURITY-INTEGRATION.md). All 16 latest hosted workflows passed before protected closeout.
Exit condition: Qualify remaining dependency updates as merged, held or superseded and complete the accessible-alert review; the merged security batch does not complete the backlog. Leave the separately owned dependency workflow untouched.
Review after: 2026-11-29

The November 7 inventory has 13 open dependency PRs, not the original twelve.
A green bot review gate alone is not a genuine agent review. Old failed checks
must be diagnosed and rerun after reconciliation rather than waived.

- Build a per-PR assessment of necessity, maintenance, license, release age,
  official integrity/provenance, install scripts/bin changes, compatibility,
  build impact, security, current-main conflicts and relevant validation.
- Bradley's October 24 standing delegation permits agents to apply exactly
  `dependency-change-approved` and justified `dependency-age-reviewed` after
  that assessment. `install-scripts-reviewed` remains human-only. Do not add
  an age exception when the ordinary age gate passes.
- Preserve newer safe main versions. The old grouped PR #1790 would have
  downgraded current MCP packages; its unique-scope audit and #1825 delivery
  supported the verified November 8 supersession noted above.
- Done when each current update is merged, explicitly held or verified as
  superseded, and accessible security alerts have been triaged. Do not claim
  alerts were read when access or evidence is missing.

### UX-132 — Keep both hub panels responsive after refresh

**Priority** Standard. **Dependencies** None.

With offline fixtures, a nested click after each delivery of Paris, Paris, Paris and London triggered zero, one, two and zero map actions in both panels. Expect one per current hub click. Preserve separate story links and unchanged activity data.

### UX-067 — Restore a trustworthy release-integrity signal on main

Priority: S
Dependencies: none

Status: DONE

[PR #1898](https://github.com/bradleybond512/crystal-ball/pull/1898) superseded
PR #1838 and prepared version 2.25.148. The [main push at aba3c18e85](https://github.com/bradleybond512/crystal-ball/actions/runs/49418204604)
passed all three strict release-doctor variants (full, tech and finance),
scenario coverage and integrity checks. The main-push steps in
`.github/workflows/release-integrity.yml` omit the PR-only
`--allow-existing-target-release` option. This satisfies the source integrity
exit condition without changing release policy.

Signing/notarization, artifact/SLSA verification, platform smoke, installed
147 upgrade and signer continuity remain separate acceptance. Existing release,
tag, build-dispatch, deployment and installation holds stay in force.

### UX-068 — Inventory stale branches and worktrees before cleanup *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE
Priority: C
Dependencies: none

The October branch/worktree counts are stale. A cleanup workflow already
exists; inspect its current scope before proposing another mechanism.

- Produce a current manifest distinguishing merged, patch-equivalent and
  unique work, with open-PR ownership and verified recovery copies.
- Require applicable approval before deletion. Preserve unique work and
  existing directories; do not treat a prunable metadata record as permission
  to delete its directory. Do not prune while another owner is working.
- Done when approved cleanup is verified against the manifest, no open PR
  loses its head and all unique work remains recoverable.

Evidence: [Candidate #1924](https://github.com/bradleybond512/crystal-ball/pull/1924); [approved bounded design](plans/2026-11-25-ux068-inventory-design.md) and [validation](validation/UX-068-WORKTREE-INVENTORY.md). Reviewed offline inventory tooling grants no cleanup authority; prior partial collection remains historical. Fresh reviews and hosted checks remain required.
Exit condition: Establish current owner/activity evidence, independent verified recovery and adequate status/patch coverage, then obtain separate cleanup approval and verify that no open PR or unique work is lost. Destructive branch/worktree cleanup and cleanup-workflow reactivation remain held.
Review after: 2026-11-29

### UX-131 — Restore UCDP category and map clicks after refresh

Offline event fixtures reproduced an inert first category click and two map callbacks per click after repeated deliveries. Verify that category controls and event rows work once per click across delayed rendering and identical refreshes. Keep event data and map policy unchanged.

### UX-155 — Keep the Setup Wizard visible above Settings

Offline Chromium showed Settings covering focused wizard controls. Use the existing upper modal layer and verify real pointer and keyboard access with simulated configuration. Preserve other dialogs and all credential, storage and network behavior.

### UX-165 — Keep panel actions clear of the Home header

Status: MONITOR
Exit condition: In the installed macOS app, open a Library panel, resize to compact and short windows, and verify the Home header does not intercept Open in classic or Close.
Review after: 2026-12-21

The Home header can cover Close and Open in classic, sending clicks to unrelated controls. Position the frame below the measured header and verify pointer access at compact sizes without changing overlay priority or Ghost Mode behavior.

### UX-183 — Keep Map features reachable in right-to-left layouts

On the Classic desktop map, keep the expanded layer list from covering Map features in right-to-left languages. Preserve compact and Home placement.

Status: MONITOR
Evidence: [#2125](https://github.com/bradleybond512/crystal-ball/pull/2125) exercises pointer access and focus return in local offline Chromium at desktop and compact widths, including with the layer list expanded and collapsed and with the Home map.
Exit condition: In an identified signed Mac build, verify the offline Classic Map fixture in right-to-left layout with the layer list expanded and collapsed, near the compact breakpoint and at a standard width. Confirm pointer access, search focus and Escape focus return. Verify unchanged compact and Home placement.
Review after: 2026-12-28

### UX-149 — Keep RTL desktop navigation clickable under warnings

A simulated stale-data warning intercepted the first sidebar click in an Arabic desktop window at 1200×720. Check both edges of the warning shelf across sidebar and direction changes. Preserve warning actions and narrow layouts.

Status: MONITOR
Evidence: [#2062](https://github.com/bradleybond512/crystal-ball/pull/2062) checks warning placement in both directions with the sidebar expanded and collapsed.
Exit condition: On a signed Mac build, show a simulated stale warning in both text directions. Verify the first sidebar item and warning actions remain reachable with VoiceOver and by pointer across sidebar collapse and narrow widths.
Review after: 2026-12-28

### UX-150 — Restore visible desktop Search, Theme and TV controls

Offline Chromium clicks on visible Search, Theme and Happy TV buttons triggered zero actions. Hidden duplicates received every listener. Verify each visible action fires once while preserving the web header and collapsed toolbar.

Status: MONITOR
Evidence: [#2063](https://github.com/bradleybond512/crystal-ball/pull/2063) exercises Search, Theme and Happy TV through visible controls.
Exit condition: On a signed Mac build, activate Search, Theme and Happy TV in the expanded header and check the collapsed toolbar. Confirm a single response to each activation with keyboard and pointer.
Review after: 2026-12-28

### UX-152 — Return focus to a visible control after exiting Ghost Mode

In a collapsed desktop layout, keyboard exit tries to focus the clipped sidebar. Use the visible mode control and preserve Home, expanded desktop, web and startup recovery focus. Leave privacy, alert and persistence policies unchanged.

Status: MONITOR
Evidence: [#2065](https://github.com/bradleybond512/crystal-ball/pull/2065) checks collapsed desktop exit focus, toolbar fallback and held keys after focus transfers.
Exit condition: On a signed Mac build with an offline fixture, exit Ghost Mode using Enter and Space in both text directions. Verify VoiceOver and keyboard focus return to visible controls in Home and in expanded and collapsed desktop layouts.
Review after: 2026-12-28

### UX-151 — Keep keyboard focus out of the collapsed sidebar

Offline Chromium reproduced Tab reaching hidden panels after collapse and on startup. Return focus to the toggle when its current owner disappears, keep the collapsed sidebar inert and expose the expanded state. Preserve unrelated focus, shortcuts and saved preferences.

Status: MONITOR
Evidence: [#2064](https://github.com/bradleybond512/crystal-ball/pull/2064) checks keyboard focus, session restore, Settings dismissal after collapse, toggling and teardown. Held keys must not reverse sidebar toggles or reopen Settings.
Exit condition: On a signed Mac build, collapse the sidebar with the keyboard and restore a collapsed session. Check Tab, Shift-Tab and VoiceOver navigation, the expanded state and focus after reopening. Open Settings from the sidebar, collapse with Command+Backslash, then press Escape and verify focus returns to the toolbar Settings button.
Review after: 2026-12-28

### UX-153 — Keep Escape and numbered shortcuts inside palette results

Offline Chromium reproduced Escape leaving the palette open and numbered shortcuts navigating the sidebar after Tab to a command or Retry. Keep those keys in the open palette while preserving input behavior and native button activation. Use simulated commands only.

Status: MONITOR
Evidence: [#2066](https://github.com/bradleybond512/crystal-ball/pull/2066) checks Escape and numbered shortcuts from results and Retry.
Exit condition: In a signed Mac build using simulated commands, Tab to a result and Retry. Verify Escape closes only the palette above Settings, numbered shortcuts stay in the palette and Enter still activates the focused button.
Review after: 2026-12-28

### UX-156 — Return keyboard focus to Help after canceling the palette

With the Help focus repair applied, dismissing the command palette can leave focus on the page behind Help. Restore the previous Help control only on cancellation. Preserve command destinations, external focus, teardown and scroll position.

Status: MONITOR
Evidence: [#2069](https://github.com/bradleybond512/crystal-ball/pull/2069) checks cancellation, command execution and teardown with Help open.
Exit condition: In a signed Mac build, open the palette from Help Close and from the scrolled shortcut list. Cancel with Escape and verify focus and scroll position. Confirm a second Escape dismisses Help. Repeat with VoiceOver.
Review after: 2026-12-28

### UX-158 — Pause globe shortcuts while Help is open

With Help visible, globe shortcuts can still start navigation, change modes or toggle playback. Suppress the globe view keyboard handler while Help is visible, then restore it on dismissal. Preserve Help controls, global shortcuts and camera input policy.

Status: MONITOR
Evidence: [#2075](https://github.com/bradleybond512/crystal-ball/pull/2075) checks globe shortcuts and bookmarks while Help is visible and after dismissal.
Exit condition: Verify on a signed Mac with VoiceOver that N, F, L and bookmark shortcuts leave the globe unchanged while Help is open, Space scrolls the focused list and shortcuts resume after dismissal.
Review after: 2026-12-28

### UX-164 — Keep keyboard focus with panels opened from the Library

After a Library result opens in Home, direct keyboard focus to the panel frame and return it to the Library button on dismissal. Keep closed controls out of keyboard navigation. Preserve newer focus, classic routing, and unrelated panel requests.

Status: MONITOR
Evidence: [#2078](https://github.com/bradleybond512/crystal-ball/pull/2078) focuses the named panel frame and returns to the Home Library button on dismissal.
Exit condition: Open Tactical Comms from Library in a signed Mac build. Verify keyboard entry, Tab and VoiceOver. With the Analyst HUD on top, Escape should dismiss only the HUD, then the panel and restore Library focus.
Review after: 2026-12-28

### UX-166 — Keep dossier actions reachable below the Home header

The Home toolbar intercepts clicks intended for dossier actions. Respect its measured height, keep narrow content inside the drawer, and allow scrolling to evidence and Ask in short windows without changing the stacking order.

Status: MONITOR
Evidence: [#2080](https://github.com/bradleybond512/crystal-ball/pull/2080) clears the Home header, keeps compact controls reachable and resets drawer scroll on open.
Exit condition: On a signed Mac with VoiceOver, use a supported window size. Check Share and Close below the toolbar, scroll to Ask, then reopen at the heading.
Review after: 2026-12-28

### UX-167 — Keep keyboard focus with the briefing dossier

Opening a briefing row leaves focus behind the drawer, and hidden actions remain reachable after dismissal. Focus the named drawer on briefing activation, disable closed controls, and return focus to the matching visible row on user dismissal without disturbing newer dialogs.

Status: MONITOR
Evidence: [#2081](https://github.com/bradleybond512/crystal-ball/pull/2081) focuses the open drawer and restores the matching briefing row after a refresh.
Exit condition: On a signed Mac build, open a briefing dossier. Check Tab, VoiceOver and return to the matching row after refresh. Escape should dismiss the Analyst HUD before the dossier.
Review after: 2026-12-28

### UX-168 — Preserve briefing keyboard activation through refresh

The ten-second Home update removes the focused briefing button before Enter or Space can open it. Keep that button connected while its situation remains in the same band. Refresh text and ordering, remove stale targets and never redirect activation to another band. Use offline fixtures and keep timing and data unchanged.

Status: MONITOR
Evidence: [#2082](https://github.com/bradleybond512/crystal-ball/pull/2082) keeps the unique focused button attached while updating both the row and its surroundings.
Exit condition: On a signed Mac with VoiceOver, use a supported window size. Hold Space across a refresh and release it, then check a fresh Enter after refresh. Confirm each action opens the intended briefing.
Review after: 2026-12-28

### UX-069 — Align auto-PR messaging with the actual publication path

Status: DONE
Evidence: #1925 shipped the [publication notices](validation/UX-069-PUBLICATION-NOTICES.md). See the [November reconciliation](validation/UX-069-SAFE-MERGE-RECONCILIATION.md) and [hosted draft observation](validation/UX-069-HOSTED-ACCEPTANCE.md) in #1962.
Verified December 15, 2026. The notice matched the pushed draft. The body, readiness, auto-merge state and strict required checks stayed unchanged.

Priority: C
Dependencies: none

The auto-PR workflow exists, while Actions PR creation/approval is disabled.
Agents currently open drafts themselves. Recheck the exact warning before
changing the workflow; do not enable broader Actions approval permissions.

- Propose accurate notices and documentation while retaining explicit draft
  creation, exact-source review and mandatory protected closeout.
- Workflow changes require technical assessment and the delegated dependency
  label, not a newly invented owner-only label gate.
- Done when a normal authorized agent publication has accurate messaging and
  no accidental ready transition or auto-merge race.

### UX-070 — Design dependency-change and scheduled test coverage *(High Assurance)*

Priority: S
Dependencies: none
Status: MONITOR
Evidence: [Merged #1903](https://github.com/bradleybond512/crystal-ball/pull/1903), [approved design](plans/2026-11-13-ux070-dependency-test-coverage.md) and [historical local checks](validation/UX-070-DEPENDENCY-COVERAGE.md).
Exit condition: The approved dependency checks have hosted evidence. Resolve the remaining scope of broader scheduled browser coverage before retiring this monitoring item. Changes to scheduling or budgets require separate approval.
Review after: 2026-12-23

The dependency workflow supplements the targeted selector. The December 9
and 13 aggregates passed with empty `failures` and `notExecuted` lists under policy
`3fefd5be6f3679c6784f7653c5a1a40b8d1db4b0`.

- [December 9 scheduled run](https://github.com/bradleybond512/crystal-ball/actions/runs/48355993531/job/148496473153)
  used the policy revision for both head and execution. All six npm graphs
  and the fixture job ran 61 stages with 17,594 case executions in 602 seconds
  elapsed and 879 runner-seconds against an 8,400 runner-second ceiling.
- [December 13 mixed selection](https://github.com/bradleybond512/crystal-ball/actions/runs/49058070654/job/150904708175)
  used head `3d8964da3c0dfaff8d9042c98055fbe7702d300c` and execution revision
  `45c5629d3c4572f7d8eedefff037191f277874e7`. Root, marketing and MCP ran
  28 stages with 17,304 case executions in 421 seconds elapsed and 448
  runner-seconds against a 3,840 runner-second ceiling.
- [December 16 manual sweep](https://github.com/bradleybond512/crystal-ball/actions/runs/49782046207/job/153371760752)
  used `d2e2833b2ff83bb6ee9ec779a74f527942ec11bf` for policy and execution
  after the nested dependency updates. All 61 stages passed with 17,636 case
  executions and 617 runner-seconds. The aggregate recorded no failures or
  omitted stages. Manual execution does not establish schedule punctuality.

All three runs peaked at two concurrent execution jobs. Scheduled mutation
controls each produced two failures. For each of two mutations in `scripts`,
passes fell from three to one. For each of three mutations in `cb-control`,
passes fell from four to two. Restoration recovered both clean baselines and
matching hashes. Counts can overlap across scopes. These receipts establish
execution at the cited revisions only. Timing excludes delays before run
creation. UX-071 tracks native Rust execution separately.

- Inventory current npm, Rust, browser and native suites, their environments,
  cost and dependencies before choosing coverage. Compare broad selection with
  bounded dependency-sensitive coverage and a scheduled sweep.
- Obtain design approval before changing the trusted selector, gate budgets,
  scheduling or required checks. Never lower existing checks to fund new ones.
- Done when the approved policy has tested selection, bounded scheduling,
  useful failure reporting and actual execution evidence. Merely enumerating
  scripts is not a successful full test run.

### UX-129 — Hide the Classic map legend when its layer is off

Honor the existing visibility state of the SIGINT legend during layer changes.

### UX-071 — Design safe Rust tests and Clippy coverage in CI *(High Assurance)*

Priority: S
Dependencies: none
Status: MONITOR
Evidence: [Merged #1904](https://github.com/bradleybond512/crystal-ball/pull/1904), [November reconciliation](validation/UX-071-SAFE-MERGE-RECONCILIATION.md), [historical native acceptance](validation/UX-071-CI-ACCEPTANCE.md) and [December 15 native run on main](https://github.com/bradleybond512/crystal-ball/actions/runs/49676971246/attempts/2).
Exit condition: Verify the installed app against the exact main commit selected for acceptance after its hosted checks pass. Record the installed revision and result before closing this task.
Review after: 2026-12-22

The protected merge landed November 28 at `05231e11dd`. On December 15,
the native workflow passed on `ad79fa7a5a` after a macOS runner capacity
retry. macOS passed 279 tests and Linux passed 276, with zero failures or
ignored tests. Strict Clippy passed on both platforms. All nine macOS and
eight Linux controls detected the intended failures and restored the original
hashes. These results cover that source revision only.

Ongoing safeguards

- Identify pure fixture tests separately from Keychain, permissions, native
  services and user-state operations. No CI test may touch the real Keychain.
- Keep locked tests/Clippy with a reviewed runner matrix and honest handling
  of existing warnings. Never suppress a genuine new finding to get green.
- New workflow/required-check decisions follow the existing approval policy.
- Require passing results from approved jobs and a deliberate failing
  fixture that proves failure detection without secrets or native user-state access.

### UX-072 — Design backup and restore for local user state *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE
Evidence: [Candidate #1911](https://github.com/bradleybond512/crystal-ball/pull/1911); [bounded fixture implementation](validation/UX-072-FIXTURE-BACKUP.md); [November 28 reconciliation](validation/UX-072-SAFE-MERGE-RECONCILIATION.md).
Exit condition: Separately design and authorize runtime adapters, live restore consent, multi-store consistency/crash recovery, broader history coverage and packaged acceptance; this fixture-only stage performs no live backup or restore.
Review after: 2026-11-29

Priority: A
Dependencies: none

Existing key-vault backup is not a verified backup of saved places, watchlists,
forecast/outcome history, journal, pins, consent or sidecar evidence. Inventory
stores and ownership before choosing a format or reuse of encryption helpers.

- Design a versioned, encrypted, local-only backup and verified restore with
  explicit merge/replace semantics, migration and rollback. Exclude credentials
  and Keychain access; never silently overwrite newer records or upload data.
- Preserve UX-056 retention constraints. New filesystem/security decisions
  require approval after design; existing key backup permission does not cover
  a new user-state restore action.
- Done when approved fixture round trips, corrupt-input/no-write checks and
  separately authorized packaged acceptance establish the declared coverage.

### UX-073 — Scope cohesive extractions from the largest modules

Status: MONITOR — HIGH ASSURANCE
Evidence: Candidate #1926 — reviewed icon-atlas extraction; [November 28 delivery QA](validation/UX-073-DELIVERY-NOV28.md).
Exit condition: Complete installed map acceptance beyond the passing current-main fixture/browser/bundle comparison; preserve the bounded extraction contract and separately approve any broader module work.
Review after: 2026-11-29

Priority: C
Dependencies: none

Several UI/data-loader modules remain large. Refresh measurements and trace
ownership; file length alone does not justify a refactor or a 1,500-line gate.

- Propose one behavior-preserving extraction at a time, backed by
  characterization tests, import/selector continuity and bundle/performance
  comparison. Check whether apparently parallel map implementations have
  distinct callers before consolidating them.
- Done when a bounded extraction reduces concrete coupling or edit risk with
  unchanged behavior and no weakened checks. Architecture changes require
  their own high-assurance design approval.

### UX-124 — Discard outdated news enrichment

Keep late news analysis from replacing fresh articles, disabled sources or a replacement panel’s activity.

### UX-080 — Keep the Related strip clear of Entity Heat

Status: MONITOR
Priority: B
Dependencies: none
Evidence: Candidate #1952; [browser and mutation validation](validation/UX-080-RELATED-RAILS.md).
Exit condition: Verify placement, keyboard focus and suppression in the installed macOS app.
Review after: 2027-01-07

Scope: Give Related and Entity Heat separate, operable positions; preserve
existing layer priorities, data, and triage suppression. The fix stands alone
on main. Combined browser validation with the separately tracked Entity Heat
keyboard refinement checks focus return to a keyboard-capable entity opener.

Acceptance: Opening Related never covers either entity button at narrow or
wide widths. Forward Tab reaches the visible Related controls; closing or
expiring the strip removes hit targets and returns focus only when it owned
focus. A normal click on the original entity after closing emits exactly one
filter with the current alert IDs. Exercise resize, triage, and teardown using
synthetic alerts only. No release, install, or live-data validation in scope.

### UX-126 — Keep Fires and Air Quality help readable

Keep panel help inside the card in the dashboard grid and Home focus view.

### UX-074 — Design verifiable desktop release SBOMs *(High Assurance)*

Status: MONITOR — HIGH ASSURANCE
Evidence: [Candidate #1927](https://github.com/bradleybond512/crystal-ball/pull/1927); [historical inventory](validation/UX-074-SBOM-PAYLOAD-INVENTORY.md); [current reconciliation](validation/UX-074-SAFE-MERGE.md).
Exit condition: Separately authorized artifact verification proves SBOM coverage of shipped payloads; fifteen source-declared combinations remain unverified.
Review after: 2026-11-29
Priority: C
Dependencies: none

Build provenance is not a complete software bill of materials. Inventory the
actual packaged npm/Rust payloads before choosing generators and attestation.

- Propose format, generator provenance, source/artifact binding and verification
  for each supported variant. New tools retain dependency-age, integrity and
  install-script gates. Do not infer coverage from a manifest alone.
- Done when separately authorized release-artifact verification proves SBOMs
  describe the shipped payload. This task definition authorizes no tag,
  workflow dispatch, public release or installation.

### UX-075 — Remove unsupported lightning tooltip measurement

Priority: A
Dependencies: none

Directly assigned presentation-correctness repair: omit the unsupported `kA`
measurement row from the lightning tooltip rather than inventing another unit.
Preserve the source scalar, parsing, thresholds, colors, time, coordinates and
normal/ghost selection. This does not change provider or prediction policy.

- Acceptance: actual tooltip-method output tests and detecting/restored mutations,
  the complete map-compatibility suite, normal validation and required independent
  review/hosted gates. Source tests are not live-provider or packaged acceptance.
- Late-claim disclosure: implementation and local qualification at `95d5f64167fb`
  preceded this tracker claim. This row records the direct assignment honestly;
  it does not imply a pre-implementation draft existed. Draft PR #1887 now
  records the claim. Bounded implementation is complete. At the pre-merge
  source checkpoint, final exact-tip validation, independent review and hosted
  gates remain required before merge. Historical `95d5f64167fb` evidence establishes
  17 map-compatibility tests and five detecting/restored mutations, not new-tip
  build or browser/native acceptance.
- No release, deployment or installation is authorized. The Pages deployment
  hold must be freshly verified before eventual merge.

## What was NOT verified

State these as open questions rather than treating them as settled:

- **The packaged cold start remains unmeasured.** There are 77 entries in
  `SUPPORTED_SECRET_KEYS` (`src-tauri/src/main.rs:41`). UX-000 records static and
  disposable-sidecar evidence, but not a real packaged desktop run with empty
  keychain/app data and normal provider access.
- The original review covered **structure and reachability, not packaged runtime
  behavior.** The focused browser harness is wired into CI but has not yet run
  on this commit; the packaged desktop UI was not launched.
- Mobile and the non-full site variants were not examined at all.

---

### UX-076 — Preserve failed iMessage setup drafts

Status: MONITOR
Evidence: [Merged #1900](https://github.com/bradleybond512/crystal-ball/pull/1900), November 14, 2026, at `92ff943dfc96c31c1c9f399baf9e1429e75bbd75`; [bounded UI design](plans/2026-11-10-ux076-imessage-draft-recovery.md).
Exit condition: Complete the separately scoped packaged acceptance for failed-save draft recovery, correction, cancellation and confirmed saved authority when delivery holds permit; source merge alone is not packaged acceptance.
Review after: 2026-11-28
Earlier reconciliation reviewed November 25; reverified against GitHub November 27: the source PR is merged. This reconciles stale claim metadata only; no application launch, real message, installed-settings write, release or installation is claimed. The review date is a manual checkpoint, not an automation.

Preserve a submitted recipient after invalid-format, unavailable, persistence, or busy-retry failures so it can be corrected and explicitly retried. Native validation, exact-recipient confirmation, storage authority, cancellation and immediate disable remain unchanged. Test must use only confirmed saved state. Do not persist drafts or send messages during verification.

Acceptance: behavioral regression tests for initial/replacement drafts, retry and successful reopen, cancellation and stale completion, plus mutation evidence, aggregate checks and independent Sonnet review. Packaged acceptance is separate from isolated tests.

---

### UX-125 — Show extreme climate anomalies first

Display extreme anomalies ahead of moderate ones while preserving ties and the input used by other views.

### UX-077 — Reopen the globe with one activation after exit

Priority: A
Status: DONE

Escape and the globe HUD exit release rendering resources but leave an inactive
view referenced by App. The next G or button activation currently consumes that
action clearing the reference. Reproduce against the actual app, then preserve
active-toggle teardown while allowing an inactive view to be replaced and entered
on the same activation. Scope production changes to `App.toggleGodsVision`.

Acceptance: real lazy entry; Escape then one G; HUD exit then one button; active G
closes; repeated cycles retain one active container and canvas. Replace unrelated
E2E startup selectors with the actual control and controls-wired breadcrumb.
Require detecting mutation evidence, complete globe browser coverage, Repair12,
typechecks, the named validation gate and independent review. No dependency,
build-host, focus redesign, initialization-race or native installation changes.

Design: [bounded lifecycle repair](plans/2026-11-29-ux077-globe-reentry.md).

---

### UX-081 — Open the sole Library search result with Enter

Priority: C
Status: MONITOR
Evidence: [Candidate #1953](https://github.com/bradleybond512/crystal-ball/pull/1953) for the validated local browser scope; protected merge and installed macOS acceptance remain unverified.
Exit condition: Verify fresh protected checks and the shortcut on installed macOS; track inherited panel focus and Library Tab order separately.
Review after: 2026-12-21

Open the sole current result from a nonblank Library filter with plain Enter,
using the same Home and Classic routing as a click. Ignore stale rendered
results, global ambiguity, modified or repeating keys, active composition, and
an open command palette. Do not change existing focus destinations.

Local evidence: the immediate Enter case fails on untouched main. Both
shortcut cases passed in Chromium and WebKit. Untouched main reproduces
WebKit's existing Tab-to-map behavior; the separate Chromium Tab round-trip
test still passed. Hosted and packaged acceptance are not claimed.

---

### UX-078 — Apply globe display scaling once

Priority: A
Status: MONITOR
Evidence: [globe handoff draft #1941](https://github.com/bradleybond512/crystal-ball/pull/1941); [validation](validation/UX-078-GLOBE-HANDOFF.md).
Prior work: [Merged #1934](https://github.com/bradleybond512/crystal-ball/pull/1934) and [merged diagnostics #1935](https://github.com/bradleybond512/crystal-ball/pull/1935) established the textured Earth and phase diagnostics.
Exit condition: Attribute and resolve remaining installed globe delay, then verify native responsiveness and resize; visible textured Earth and Escape/reentry were verified on main cf5c5b4bd0.
Review after: 2026-12-28

Actual Cesium fixtures confirm device-pixel ratio is multiplied twice, producing
four times the intended pixel area at DPR2. Use Cesium's recommended resolution
path with the existing explicit two-times cap, preserving all other rendering
and view behavior. Require actual DPR1/2/3 canvas and Earth-pixel tests, resize
coverage, detecting mutation, complete globe E2E, typechecks and independent
review. Native main cf5c5b4bd0 now renders textured Earth and supports
Escape/reentry. Installed responsiveness remains open; fixture success does not
establish it.

Design: [bounded render-resolution repair](plans/2026-11-29-ux078-globe-render-resolution.md).
Follow-up: [bounded phase diagnostics](plans/2026-11-30-ux078-globe-phase-diagnostics.md) were merged in [#1935](https://github.com/bradleybond512/crystal-ball/pull/1935); native latency remains unverified.
The December 14 browser check confirms focus moves from a review row to the visible details control on reentry. The globe handoff draft #1941 keeps Home out of the globe view and compacts routine review details while preserving urgent banners. Native visual and panel navigation passed; intermittent entry delay remains unresolved, so completion is not claimed.

---

### UX-079 — Make Entity Heat filters keyboard operable

Status: MONITOR
Priority: B
Evidence: Candidate #1950; [browser and mutation validation](validation/UX-079-ENTITY-HEAT-KEYBOARD.md).
Exit condition: Verify keyboard focus and activation in the installed macOS app.
Review after: 2027-01-07

Acceptance: Use native buttons for entity filters so Tab, Enter and Space work
without changing pointer activation or filter payloads. Keep focus on the same
entity after an alert refresh or rank change, without moving focus into a hidden
rail or away from controls outside it. Anomaly indicators stay informational.

Scope: Entity Heat interaction and a focused browser fixture. Top-of-window
placement, alert logic and installed-app acceptance are outside this task.

### UX-082 — Deliver results to the ACAPS Crisis Index

At `013b2fbfec`, `src/app/panel-layout.ts` registers `acaps-crises`, while
`loadAcapsCrises` in `src/app/data-loader.ts` looks up `acaps`. Both the
success and error paths skip the panel, leaving its loading message in place.

Deliver results to the registered panel and use its existing empty state for
empty responses and failures. Verify recovery and optional panel absence with
offline fixtures. Keep feed access, scoring and refresh behavior unchanged.

### UX-127 — Keep delayed headlines from replacing newer news states

A pending flat list can erase a newer source error or replace a windowed news list. Retire obsolete updates and keep panel diagnostics aligned with the content on screen.

Status: MONITOR
Evidence: [Candidate #2106](https://github.com/bradleybond512/crystal-ball/pull/2106) adds synthetic regression coverage for delayed updates, source errors, virtual-render freshness, and fallback recovery. Focused source tests passed on the integrated code; hosted checks and packaged Apple WebKit acceptance are unverified.
Exit condition: Verify the landed build in the installed macOS News panel with synthetic fixtures: load a 16-article list, replace it with a source-disabled or empty state within the 150 ms debounce, confirm that state persists after the timer or hide/show, then reload the list and confirm the Why controls and panel diagnostics match the current content.
Review after: 2026-12-27

### UX-128 — Reject stale saved places in the command palette

Deleting or moving a saved place while search is open can leave its old coordinates on a result. Refresh stale results and wait for a fresh activation before moving the map. With the same query, the cursor keeps its row number when possible and moves to the last available row if the list shrinks. Check the refreshed selection before activating it.

Status: MONITOR
Evidence: [Candidate #2099](https://github.com/bradleybond512/crystal-ball/pull/2099) checks navigation events with synthetic saved places in offline Chromium.
Exit condition: Verify the merged build on signed macOS with VoiceOver. Replace or delete a saved place with the palette open. Confirm stale activation leaves the map still and a fresh action uses the newly selected destination.
Review after: 2026-12-28

### UX-185 — Keep desktop playback controls reachable

The sidebar clips the playback panel and the map intercepts clicks. Keep playback inside the desktop content area and above map controls while preserving warning priority.

Status: MONITOR
Evidence: [#2101](https://github.com/bradleybond512/crystal-ball/pull/2101) covers the status bar, map controls, scrolling and warnings in both directions and sidebar states.
Exit condition: In a signed Mac build at 1200 × 720, check playback with both sidebar states in left-to-right and right-to-left layouts. Verify the warning controls remain reachable, the map does not intercept playback and the panel scrolls to Live.
Review after: 2026-12-28

### UX-186 — Keep keyboard focus on playback dots

Selecting a saved time replaces its focused button. Keep buttons stable during selection and prevent a held Enter key from repeatedly restoring the same snapshot.

Status: MONITOR
Evidence: [#2102](https://github.com/bradleybond512/crystal-ball/pull/2102) covers keyboard selection, automatic advancement, sparse dots, Live and held Enter.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Hold Enter on a snapshot dot and check focus through automatic advance and Live.
Review after: 2026-12-28

### UX-187 — Identify historical playback in the desktop toolbar

The desktop toolbar still says Live while showing a historical snapshot. Show a localized playback label until the user returns to Live.

Status: MONITOR
Evidence: [#2103](https://github.com/bradleybond512/crystal-ball/pull/2103) covers visible and accessible status on selection, collapse and return to Live in English, Russian and Arabic.
Exit condition: In a signed Mac build, select a snapshot and collapse playback. Confirm that the toolbar and VoiceOver report historical playback until Live or Close in English, Russian and Arabic.
Review after: 2026-12-28

### UX-188 — Keep playback aligned with the selected time

Reopening playback can show a different snapshot than the dashboard. Match the selected timestamp exactly, ignore late responses and clearly mark unavailable selections without silently switching to Live.

Status: MONITOR
Evidence: [#2104](https://github.com/bradleybond512/crystal-ball/pull/2104) covers exact-time refresh, late responses, unavailable snapshots and explicit recovery.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Reopen the timeline after a catalog change. Check missing and delayed entries, Live and Close.
Review after: 2026-12-28

### UX-189 — Explain why news can update during playback

Selecting a snapshot starts a loading timer for news without requesting a refresh. Keep the existing news state and mark the panel as independent of playback.

Status: MONITOR
Evidence: [#2105](https://github.com/bradleybond512/crystal-ball/pull/2105) covers the source timeout, loading and error preservation, updates and localized disclosure through Live and Close.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Check the compact news disclosure in Russian, Arabic and Polish during playback and after returning to Live.
Review after: 2026-12-28

### UX-123 — Prevent the palette from running an obsolete search result

Resolve pending searches before keyboard selection and discard stale pointer actions and delayed resets.

### UX-083 — Make Markets scrollable by keyboard

The [accessibility check on main](https://github.com/bradleybond512/crystal-ball/actions/runs/50013104925/attempts/1)
flagged `scrollable-region-focusable` on `#marketsContent`. The rows in
`MarketPanel.renderMarkets` contain text and charts without keyboard controls.
The unchanged retry passed, so use enough synthetic rows to force overflow.

Users should be able to reach Markets with Tab, see where focus is, scroll
through the rows and leave with Tab. Refreshes should preserve focus. Keep
the change local to Markets and retain the existing accessibility baseline.

### UX-084 — Keep Lifelines evidence expiry updates on time

Retain pending deadlines across early and late timer callbacks. Prioritize overdue evidence over provider refreshes. Preserve saved-place map clearing, session privacy and the existing thresholds.

### UX-085 — Refresh Emergency Readiness at expiry

Recheck the receipt at projection time and retain pending deadlines through timer scheduling, early callbacks and late wakeups. Preserve expiry thresholds, reentrant tracking and teardown.

### UX-160 — Keep keyboard focus inside the Library

Keep Tab inside Library controls, recover focus after a redraw and defer to any visible overlay above Library. Preserve existing Enter routing and Escape ownership.

Status: MONITOR
Evidence: [Candidate #2130](https://github.com/bradleybond512/crystal-ball/pull/2130) has offline Chromium keyboard coverage and synthetic fixtures using the Help and palette components. It does not bundle the separate Help or palette changes.
Exit condition: In a signed Mac build with offline fixtures, verify Tab and Shift+Tab, focus restoration after redraw, Escape ownership, and Help/palette priority before claiming packaged acceptance. Do not use live feeds.
Review after: 2026-12-27

### UX-169 — Choose a Home panel with the keyboard

Use arrows to select a result from the Home pin picker, Enter to pin the selected result once and Escape to dismiss only the results first. Leave pointer selection, saved pins and refresh behavior intact.

Status: MONITOR
Evidence: [Candidate #2128](https://github.com/bradleybond512/crystal-ball/pull/2128) covers synthetic arrow selection, explicit commits, Escape, stale/canceled/composing events, replacement focus and pointer selection.
Exit condition: In a signed Mac build with isolated fixtures, verify keyboard and VoiceOver announcements, explicit pinning once, dismissal and pointer parity after resizing. Native behavior is not yet verified; use no live feeds.
Review after: 2026-12-27

### UX-170 — Keep keyboard focus after Deck edits

Moving a card keeps focus on its move control. Unpinning focuses a neighboring card title or the Deck title. Moves at the edge leave saved preferences unchanged.

Status: MONITOR
Evidence: [#2084](https://github.com/bradleybond512/crystal-ball/pull/2084) passed 11 offline Chromium keyboard cases with simulated preference writes.
Exit condition: On a signed Mac with VoiceOver, move and unpin cards in an isolated Deck. Check focus after each edit, boundary actions and held Enter.
Review after: 2026-12-28

### UX-184 — Keep Home dossier navigation on the requested situation

When a briefing or command points to an expired situation, skip navigation. Preserve exact current and recent matches and the default active dossier when no ID was requested.

Status: MONITOR
Evidence: [#2100](https://github.com/bradleybond512/crystal-ball/pull/2100) exercises current, recent, missing and expired dossier targets in a synthetic Home fixture.
Exit condition: In an identified signed Mac build using an isolated offline Home fixture, open active and recent dossiers through briefing and palette actions. After removing a target, repeat its original action and verify that no different dossier opens and the map does not move. Verify the untargeted action still opens the active dossier.
Review after: 2026-12-27

### UX-122 — Restore displacement tabs and country map actions

Handle deferred and repeated panel renders once. Keep countries without coordinates visible without moving the map.

### UX-141 — Keep typing and application zoom shortcuts out of globe zoom

Status: MONITOR
Evidence: [#2120](https://github.com/bradleybond512/crystal-ball/pull/2120) and its automated globe keyboard tests cover editors, text composition, canceled keys, modified commands and ordinary repeat zoom. Installed macOS keyboard delivery and overlay focus ownership remain unverified.
Exit condition: On the signed Mac app from verified main, type plus or minus in an editor, including during composition, and invoke the application's modified zoom shortcuts without moving the globe. Focus the globe and hold ordinary and shifted plus or minus keys; confirm that only these move the camera repeatedly. Record the installed revision and result.
Review after: 2026-12-21

Ignore plus and minus shortcuts during editing, composition or a modified application command. Preserve ordinary, shifted and repeated globe zoom keys.

### UX-086 — Validate article links in intelligence panels

Render unsupported destinations as plain text. Permit public HTTP and HTTPS on web and HTTPS on desktop. Reject local, numeric and credentialed destinations. Preserve valid query parameters and existing link controls.

### UX-087 — Restore delivery to seven intelligence panels

Use the registered panel keys for ReliefWeb, Bellingcat and DSCA. Dispatch Congress, Combatant Commands, Foreign Military News and SPC through their typed adapters. Verify populated and failed loads with synthetic data after the shared link guard lands.

### UX-088 — Keep Finance headlines independent from quotes

Keep Markets, Commodities and Crypto quotes and headlines independent in Finance. Create one localized news panel per category. Preserve category lookups, saved panel keys, other variants and network behavior. Verify unique content IDs, independent diagnostics, correct updates and complete teardown with offline fixtures. Standard UI change. Main risk is losing a panel when a quote owner is absent. No migrations or new data sources.

### UX-118 — Count enabled sources from the current catalog

Keep enabled totals accurate when saved preferences include sources absent from the current catalog.

### UX-121 — Show each source once per region in Settings

The same source name can appear twice in one region and reach bulk selection twice. Match the existing name-based preference by listing each exact name once per region. Preserve feed URLs, cross-region membership, sorting and storage.

Status: MONITOR
Evidence: [#2071](https://github.com/bradleybond512/crystal-ball/pull/2071) checks regional rows, search and bulk selection with shared source names.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Check source counts and bulk selection with a repeated name.
Review after: 2026-12-28

### UX-120 — Keep Settings filters focused and visible during selection

Selecting a panel category or source region moved focus to Close. Keep active filters visible and announce their selection. Preserve search reset, bulk selection, changing categories and keyboard navigation. Use offline fixtures only.

Status: MONITOR
Evidence: [#2072](https://github.com/bradleybond512/crystal-ball/pull/2072) checks filter selection, keyboard focus and search resets.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Use Tab to reach the last category and region in both reading directions.
Review after: 2026-12-28

### UX-119 — Make individual panel and source controls keyboard accessible

Tab skips individual panel and source rows. Use keyboard-accessible toggle buttons with a single tab stop per group, directional navigation and focus recovery after refresh. Preserve bulk selection, existing preferences and search. Use simulated state only.

Status: MONITOR
Evidence: [#2073](https://github.com/bradleybond512/crystal-ball/pull/2073) checks individual toggles, directional navigation and focus recovery.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Check arrow keys, Home, End, Enter and Space before and after a refresh.
Review after: 2026-12-28

### UX-157 — Refresh panel selections when returning to Settings

When a panel preference changes in another window, a hidden Panels tab can show stale selections. Refresh it once on return while preserving the category, search and bulk selection scope. Leave storage and synchronization unchanged.

Status: MONITOR
Evidence: [#2074](https://github.com/bradleybond512/crystal-ball/pull/2074) refreshes hidden panel choices once on return, keeping search and bulk actions aligned.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Filter panels, leave the tab and change preferences in another window. Return and check counts and bulk scope.
Review after: 2026-12-28

### UX-162 — Keep disabled sources in sync across windows

When another window changes source preferences, refresh the current selection and invalidate stale news without writing the update back. Skip unchanged bulk writes. Preserve filtering, existing storage format and refresh policy. Simultaneous writes and quota handling remain separate.

Status: MONITOR
Evidence: [#2077](https://github.com/bradleybond512/crystal-ball/pull/2077) updates source choices after another window changes preferences and skips unchanged bulk writes.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Check two windows with synthetic preferences and verify that receiving changes causes no echo write.
Review after: 2026-12-28

### UX-192 — Make Settings switches identifiable

Connect each switch to its existing title and description. Show keyboard focus on the visible slider while preserving native checkbox behavior.

Status: MONITOR
Evidence: [#2110](https://github.com/bradleybond512/crystal-ball/pull/2110) covers accessible names, descriptions, visible keyboard focus and Space activation.
Exit condition: On a signed Mac with VoiceOver, use simulated data. Check English and Arabic switch names, descriptions and keyboard outlines at compact heights.
Review after: 2026-12-28

### UX-089 — Release the status panel on workspace teardown

Detach the status callback and release its panel before disposing of settings. Keep active workspace updates intact and verify partial setup, repeated teardown and replacement with offline fixtures.

### UX-090 — Stop updating saved places in destroyed Settings panels

Stop saved-place notifications from updating destroyed Settings panels. Preserve live, closed and reopened Settings behavior, focus, stored places and other subscribers. Standard cleanup. Verify independent replacement and repeated teardown using synthetic places only. No storage, network or provider changes.

### UX-140 — Handle each globe wheel event once

Keep native canvas zoom and scrollable controls working. Limit application zoom to one bounded movement per wheel event and discard canceled or disabled input.

Status: MONITOR
Evidence: [#2050](https://github.com/bradleybond512/crystal-ball/pull/2050) covers synthetic native-canvas delegation, host zoom ownership, scrollable controls, canceled and disabled input, and wheel zoom limits.
Exit condition: In the identified signed Mac build with offline data, test a notched mouse and trackpad on the canvas and overflowing timeline, HUD and layer controls. Check navigation mode ownership, one bounded host wheel step, and no delayed jump after disabling and re-enabling zoom. Verify native WebKit pinch separately from wheel.
Review after: 2026-12-27

### UX-091 — Release desktop account refreshes on Settings teardown

Stop desktop YouTube account events from retaining and refreshing destroyed Settings instances. Standard UI subscription cleanup. Preserve existing document-scoped connection flag updates even after the last UI subscriber leaves. Keep active and replacement updates, close/reopen and web behavior intact. No native commands, login behavior, cookie, permission, or provider changes. Verify via synthetic events only.

### UX-171 — Discard late webcam pins when the globe closes

Closing or reopening the globe during layer setup or feed loading must leave no orphan pins or stale writes to the next globe. Verify with deferred local fixtures.

Status: MONITOR
Evidence: [#2086](https://github.com/bradleybond512/crystal-ball/pull/2086) covers interrupted layer registration and stale synthetic feed fulfillment and rejection against replacement and retired globe layers.
Exit condition: With a signed Mac build and an isolated offline globe fixture, close and reopen the globe before delayed registration or synthetic feed delivery completes. Verify that only the current layer owns pins and click routing, that a retired layer cannot report an error to the replacement, and that an active-layer error still surfaces. Do not request real camera feeds or snapshots.
Review after: 2026-12-27

### UX-172 — Keep stale wave markers off the globe

Discard delayed seismic overlay snapshots after the layer stops and prevent older polls from replacing newer results. Exercise populated synthetic snapshots without changing the publisher or alert logic.

Status: MONITOR
Evidence: [#2087](https://github.com/bradleybond512/crystal-ball/pull/2087) covers delayed snapshots after disable, restart, remount and out-of-order polling.
Exit condition: In a signed Mac build with populated offline fixtures, disable P/S Waves during a delayed poll and verify that markers stay absent. Restart the layer and deliver two snapshots in reverse order. Confirm that only the newer markers remain.
Review after: 2026-12-28

### UX-173 — Keep globe startup independent of webcam failures

Handle a webcam layer that fails to start without interrupting the globe. Ignore startup rejection from a layer retired by exit or reentry. Keep diagnostics free of error details.

Status: MONITOR
Evidence: [#2127](https://github.com/bradleybond512/crystal-ball/pull/2127) covers active synthetic startup rejection, one cleanup and one fixed warning, and late rejection after exit or reentry.
Exit condition: In a signed Mac build with an offline fixture, verify continued globe and timeline use after a synthetic webcam-layer startup failure. Verify a single generic warning and no stale effect on the replacement after exit and reentry. Do not request real feeds or snapshots.
Review after: 2026-12-27

### UX-117 — Release solar imagery Escape handlers on close

Remove the solar image dialog keyboard listener on every close path, including replacement and panel teardown.

### UX-144 — Open Settings once from the active workspace

Status: MONITOR
Evidence: [#2122](https://github.com/bradleybond512/crystal-ball/pull/2122) covers fixture onboarding, desktop routing, simulated iMessage focus and teardown. Installed macOS acceptance remains open.
Exit condition: In the installed macOS app, verify onboarding starts only after Settings is ready and only once per live workspace. Verify desktop Settings opens once from each existing request, a simulated paused-iMessage request focuses General → iMessage without sending a message, and a retired workspace cannot reopen Settings.
Review after: 2026-12-21

Route onboarding and desktop Settings requests through the active settings owner and release the listener on teardown. Keep iMessage focus desktop-only.

### UX-092 — Release the proximity toggle on layout teardown

Release the desktop proximity button click handler and filter subscription on layout teardown and before rebinding. Preserve live delegated clicks, saved-place selection, escaping, current filter state and other subscribers. Standard UI repair. Verify stale clicks and notifications using a synthetic in-memory filter. No service, permission, alert or persistence changes.

### UX-148 — Open Settings from the collapsed sidebar toolbar

Wire the desktop toolbar button directly to the current Settings panel. Verify one open per activation, including after rebinding, and no action from retired buttons. Keep keyboard shortcuts, native menus and other toolbar controls unchanged. Use offline fixtures only.

Status: MONITOR
Evidence: [#2060](https://github.com/bradleybond512/crystal-ball/pull/2060) covers synthetic single click, replacement and teardown for the desktop toolbar Settings button.
Exit condition: In the identified signed Mac build with offline data, activate the collapsed Settings button by click, Enter and Space. Verify one open per activation, focus after Escape, and no activation from retired buttons after reopening. Confirm ordinary Settings and independent onboarding still work.
Review after: 2026-12-27

### UX-093 — Restore Tab navigation in 4D mode

Both Tab directions cancel focus movement and toggle the swimlane in 4D mode. Restore native keyboard traversal and keep collapse available through the header button with an accurate accessible name and expanded state. Preserve playback, zoom and timeline behavior. Verify with synthetic events and browser keyboard input.

### UX-174 — Show displacement markers and routes on zero coordinates

Keep valid globe markers and both ends of displacement routes on the equator and prime meridian. Preserve population thresholds and skip missing or invalid positions.

Status: MONITOR
Evidence: [#2089](https://github.com/bradleybond512/crystal-ball/pull/2089) covers synthetic zero coordinates at either end, inclusive boundaries, invalid input, population thresholds and the existing route limit.
Exit condition: In the identified signed Mac build, use an offline displacement fixture with an equator marker, a prime-meridian marker, and routes at these boundaries. Verify the expected shapes and tooltips, unchanged threshold behavior and no invalid positions.
Review after: 2026-12-27

### UX-094 — Keep location search typing out of globe shortcuts

Typing in globe search can start navigation, activate 4D or save a waypoint. Flight controls can consume letters too. Preserve native editing, browser traversal, Escape, explicit bookmark commands outside flight and movement key releases. Test with fake dependencies and no live location or search requests.

### UX-116 — Keep unsupported heatmaps from clearing the globe

Make Cyber and Conflict unavailable in the globe heatmap selector. Identify the active choice and keep Seismic and Fire working while retaining all four palette configurations.

### UX-115 — Apply heatmap opacity without reloading data

Adjust current and pending heatmap colors locally while preserving intensity. Ignore superseded results.

### UX-175 — Show disabled news feeds accurately in Settings

Status: MONITOR
Exit condition: In the installed macOS app, disable all sources in a news category and in Intel, refresh, and verify that disabled rows clear their timestamps and counts while enabled rows are unaffected. Re-enable sources and verify that the next refresh restores their ordinary status, timestamps and counts.
Review after: 2026-12-21

When every source in a category or Intel is off, clear its status count and update time on the next refresh. Preserve the normal status of enabled feeds.

### UX-145 — Toggle keyboard help once per press

Status: MONITOR
Evidence: [#2057](https://github.com/bradleybond512/crystal-ball/pull/2057) covers synthetic Command and Control shortcuts, repeats, composition, canceled events and editable fields.
Exit condition: On a signed Mac build, check that holding Command+/ or Control+/ toggles Help once, a fresh press closes it and editing or composing text leaves Help unchanged. Record the build and focused control.
Review after: 2026-12-27

### UX-095 — Announce the selected 4D zoom interval

The five zoom buttons expose identical accessibility states after selection changes. Keep exactly one pressed state synchronized with the visible interval on mount, clicks and keyboard zoom. Preserve button names, native focus and timeline behavior.

### UX-139 — Run globe letter shortcuts once per press

Ignore repeated, composing, consumed and command-modified N, F, C and L keystrokes. Keep these shortcuts out of editors and preserve normal globe and flight controls.

### UX-096 — Retire location searches when the globe closes

Cancel queued searches on teardown and keep retired inputs, result buttons and delayed replies from affecting another mount. Preserve active searches and camera behavior. Verify with simulated timers, fetch responses and camera actions.

### UX-097 — Align narrow globe timeline controls with keyboard order

Keep the full-width slider between Play and speed controls on narrow screens. Restore visible focus outlines and preserve scrolling. The separate 4D overlay overlap remains open.

### UX-113 — Discard radar frames after globe teardown

Allow only the current globe layer to attach completed radar imagery. Preserve ordinary loading and cleanup.

### UX-176 — Read feed and API health without color

Settings shows health with colored dots alone. Give each row a visible localized status that follows refreshes and fits narrow views.

Status: MONITOR
Evidence: [Candidate #2091](https://github.com/bradleybond512/crystal-ball/pull/2091) adds localized visible labels and synthetic Settings refresh coverage. Earlier draft Chromium fixtures covered 320 × 480 and forced colors; that evidence is not a packaged macOS or VoiceOver check.
Exit condition: In the identified installed macOS build, simulate feed and API rows transitioning through OK, Warning, Error and Inactive. At a narrow width, verify readable localized labels and single VoiceOver announcements, including with increased contrast; confirm refresh leaves Close focused and preserves the list scroll position. Record the exact build and distinguish the packaged check from browser-only forced-color emulation.
Review after: 2026-12-27

### UX-098 — Keep globe results tied to the current search

Clear old suggestions immediately on edits and Escape. Ignore superseded replies and errors even when the same text is entered again. Preserve keyboard behavior and the search delay.

### UX-142 — Keep desktop globe heatmaps clear of theater hints

Keep Fire and the opacity slider reachable beside the hint card and expanded search at 1080 × 576 and larger. Preserve compact placement.

### UX-099 — Keep desktop 4D events clear of playback controls

Separate the active 4D event lanes from playback controls at 1200 × 720 and above. Preserve the globe canvas and inactive layout. Smaller windows need separate scrolling work.

### UX-177 — Retain keyboard focus while Welcome locates you

Disabling the focused location button drops keyboard focus behind Welcome. Keep Escape and Tab available while preventing repeated location requests.

Status: MONITOR
Evidence: [#2092](https://github.com/bradleybond512/crystal-ball/pull/2092) keeps Escape and Tab available and blocks repeated requests while pending.
Exit condition: In a signed Mac build using an isolated first-run fixture and simulated location, verify Tab, Shift+Tab, Escape, held Enter and retry after denial with VoiceOver. Do not request device location or reset actual onboarding data.
Review after: 2026-12-28

### UX-180 — Require a fresh Enter press on the next Welcome step

Ignore Enter autorepeat on Interests and Sources so a held key cannot carry into another step. Keep fresh presses and normal Space, Tab and Escape behavior.

Status: MONITOR
Evidence: [#2126](https://github.com/bradleybond512/crystal-ball/pull/2126) covers synthetic held-key events on both steps and the unchanged Escape transition behavior.
Exit condition: In an identified signed Mac build with isolated first-run state, hold Enter into Interests and Sources with normal and reduced motion. Confirm the focused button waits for a fresh press, then check Space, Tab and Escape. Do not reset actual onboarding state.
Review after: 2026-12-28

### UX-178 — Keep focus outside a closing Welcome dialog

When Escape closes Welcome during a step transition, discard the delayed advance so the next step cannot take focus from the opener.

Status: MONITOR
Evidence: [#2093](https://github.com/bradleybond512/crystal-ball/pull/2093) covers Skip and Continue with transition and timer completion, with and without Escape, in a synthetic fixture.
Exit condition: In a signed Mac build using isolated first-run state, open Welcome from its keyboard opener, activate Skip or Continue and immediately press Escape. Check that focus stays on the opener after both the transition and its timeout. Without Escape, confirm that the next step gets focus once. Do not reset actual onboarding data.
Review after: 2026-12-27

### UX-179 — Submit Welcome interests just once

Repeated Continue presses during a transition can send duplicate selections and leave Welcome blank. Accept only the first submission from that step.

Status: MONITOR
Evidence: [#2094](https://github.com/bradleybond512/crystal-ball/pull/2094) prevents duplicate Continue submissions and an empty dialog.
Exit condition: In a signed Mac build with an isolated first-run fixture and VoiceOver, skip location and activate Continue twice by pointer and keyboard. Confirm one submission, one usable Sources step and a working Escape key.
Review after: 2026-12-28

### UX-182 — Open Settings only once from Welcome

The closing Welcome dialog can still receive clicks. Ignore stale Open Settings actions after completion or replacement.

Status: MONITOR
Evidence: [#2097](https://github.com/bradleybond512/crystal-ball/pull/2097) ignores repeat and stale requests during dismissal.
Exit condition: In a signed Mac build with isolated first-run state and VoiceOver, double-click Open Settings. Verify a single request and focus on Settings. Check that stale controls after Skip and Escape cannot open Settings or steal focus.
Review after: 2026-12-28

### UX-100 — Align the NOW marker with the 4D time scale

Center NOW on the same track coordinate used for events and dragging in both text directions. Keep zoom and playback behavior unchanged.

### UX-147 — Stabilize the playback slider during dragging

Keep the time slider under the pointer as playback stops and its labels change. Verify the same physical drag in both directions, including narrow screens. Preserve the time scale, playback controls and wrapping dates. Use offline fixtures only.

Status: MONITOR
Evidence: [#2059](https://github.com/bradleybond512/crystal-ball/pull/2059) covers fixed pointer drags from latest and playing states using an offline Chromium fixture.
Exit condition: In the identified signed Mac build using the offline timeline fixture, drag the slider from latest and from playing at compact and standard widths in both text directions. Check that it stays under the pointer through label changes, including with enlarged text, and that the selected time progresses in the drag direction. Verify supported WebKit behavior separately.
Review after: 2026-12-27

### UX-101 — Keep 4D events clickable during refresh

Keep unchanged events under the pointer during timeline updates. Refresh their details and retire removed events without transferring clicks to replacements.

### UX-109 — Hide globe controls that have no effect

Omit the planned terrain, 3D aircraft, entity graph, RF coverage and timeline buttons from the globe layer bar. Preserve preferences and keep supported layers available even when empty.

### UX-111 — Keep globe alerts reachable as conditions change

Globe refreshes can discard keyboard focus and short windows can hide alerts. Keep the focused alert reachable during reorder and resize, give users a stable destination when it expires, and let them scroll details without moving the globe or starting playback. Preserve alert ranking, data and camera behavior.

Status: MONITOR
Evidence: [#2070](https://github.com/bradleybond512/crystal-ball/pull/2070) checks refresh, reorder, retirement, resizing and scroll ownership.
Exit condition: In a signed Mac build with VoiceOver and synthetic alerts, navigate the alert list and threat details at standard and enlarged text sizes. Check focus after reorder, retirement and resizing, plus scrolling without zoom or playback.
Review after: 2026-12-28

### UX-143 — Keep navigation input on the visible map

Status: MONITOR
Evidence: [#2121](https://github.com/bradleybond512/crystal-ball/pull/2121) covers simulated navigation visibility, keyboard, scroll and gesture input. Installed macOS trackpad behavior and live GPS remain unverified.
Exit condition: On the signed Mac app from verified main, use fixture directions without live GPS. With navigation visible, scroll directions, pinch or scroll the navigation map, and try globe zoom keys; confirm the hidden globe does not move. Hide navigation and verify ordinary globe controls resume, then reopen it and repeat. Record the installed revision and result.
Review after: 2026-12-21

Let the navigation map and directions handle zoom and scrolling while visible. Resume globe controls when the panel hides.

### UX-102 — Stop interrupted 4D timeline drags

Release drag listeners when the primary button is released, focus is lost or the timeline closes. Keep ordinary scrubbing unchanged.

### UX-181 — Preserve Space activation while Entity Heat refreshes

A refresh between keydown and keyup cancels the focused button’s native action. Keep the same visible entity operable with its current alert IDs, including after rank changes.

Status: MONITOR
Evidence: [#2096](https://github.com/bradleybond512/crystal-ball/pull/2096) tests Space activation, refresh, rank changes and removal with offline browser fixtures; packaged macOS behavior is not verified.
Exit condition: In the identified signed Mac build using an offline fixture, hold Space on an entity, refresh the visible entity’s position and IDs, then release. Verify exactly one filter action with the current IDs; repeat after removal and expect no action. Verify focus and VoiceOver during the same flow.
Review after: 2026-12-27

### UX-146 — Keep search results clear of 4D playback

Reserve space when globe search results are visible in compact 4D windows at least 576 px tall. Check that dragging the time slider never selects a place, the last result remains clickable and closing results restores the timeline. Preserve alert clearance and desktop layout. Use simulated search results only.

Status: MONITOR
Evidence: [#2058](https://github.com/bradleybond512/crystal-ball/pull/2058) exercises playback and search selection with offline Chromium fixtures.
Exit condition: On a signed Mac build, check compact WebKit windows at least 576 px tall with enlarged text in both text directions. Drag the timeline under open results with and without alerts. Verify that only a direct click selects the last result and closing results restores the timeline.
Review after: 2026-12-27

### UX-103 — Keep 4D controls reachable in small windows

Allow scrolling between the time controls and event lanes without zooming the globe. Preserve desktop and standalone controls.

### UX-137 — Keep Fly Mode on one animation loop

Rapid loss and recovery of focus must leave at most one pending frame. Stop rendering on observed inactivity and reject canceled callbacks after exit or re-entry.

### UX-108 — Announce globe layer selections

Expose the selected state of globe layer toggles to assistive technology. Preserve the visual selection and exclude action buttons.

### UX-104 — Keep Exit and Skip accessible during Auto-Follow

In small 4D windows, fit Auto-Follow between the drag strip and search. Keep the clock, ticker and keyboard focus visible.

### UX-138 — Release flight controls when focus changes

Clear held movement and right-button drag when the window blurs, the document becomes hidden, editing starts or flight controls deactivate. Require a fresh press before movement resumes.

Status: MONITOR
Evidence: [#2048](https://github.com/bradleybond512/crystal-ball/pull/2048) covers simulated focus loss, hidden views, editing, drag and fresh input in Fly Mode.
Exit condition: In the identified signed Mac build with offline data, hold a movement key or drag, switch focus or hide the view, and return. Verify movement stops and does not resume without fresh input; check text input, right-button drag, and exit and re-entry.
Review after: 2026-12-27

### UX-105 — Open 4D timeline events with the keyboard

Provide one Tab stop per populated lane, chronological arrow navigation and native button activation. Retain focus across refresh without activating replaced events.

### UX-106 — Restore keyboard focus after globe searches

Return keyboard users to the empty search field after selecting a result. Preserve pointer selection and globe shortcuts.

### UX-203 — Return keyboard focus to Home after dismissing the Analyst HUD

After opening the HUD from the palette or restoring a session, Escape left focus on the page body in offline Chromium on 7e483b48. On dismissal, return to an available launcher or the Home command button. Preserve newer focus and navigation destinations. Leave Classic, saved preferences and notification behavior unchanged.

Status: MONITOR
Evidence: [#2150](https://github.com/bradleybond512/crystal-ball/pull/2150) covers Home launchers, hidden palette input, restored sessions and newer focus owners. Offline Chromium reproduced the lost focus on 7e483b48.
Exit condition: In the signed Mac build, use VoiceOver to open the HUD from Home by shortcut, palette and session restore. Verify Escape and Close return to the launcher or Home command button and the next keyboard step reaches a visible control. Check that navigating to a panel keeps its destination.
Review after: 2026-12-28

### UX-204 — Keep covered Classic controls out of Home keyboard navigation

In offline Chromium, reverse traversal from the Home command button reached covered Classic controls after the adopted map. Keep the Classic header, sidebar, toolbar, map pin and summary controls out of keyboard navigation while Home is visible. Restore them on exit and preserve the live announcer and adopted map. Notification actions, EEW and closed dossier controls are separate.

Status: MONITOR
Evidence: [#2151](https://github.com/bradleybond512/crystal-ball/pull/2151) exercises reverse traversal and Classic recovery using offline web and desktop layouts. On d6278811, Shift+Tab reached the covered map pin in six isolated browser cases.
Exit condition: On a signed Mac with VoiceOver, traverse Home in both directions and check that the Classic toolbar, sidebar, map pin and summary controls stay out of the tab order. Confirm status announcements remain available and Classic controls work after leaving Home.
Review after: 2026-12-28

### UX-205 — Search local alerts and active situations from the command palette

Search alerts and Search situations closed the palette without showing a destination in eight offline keyboard and pointer cases across Home and Classic. Offer local, read-only text search with explicit empty and unavailable states. Respect the Inbox filters and disabled panels. Keep queries out of storage and leave alert disposition, scoring and data collection unchanged.

Status: MONITOR
Evidence: [#2152](https://github.com/bradleybond512/crystal-ball/pull/2152) checks the two built-in search commands against local titles, Inbox filters, resolved situations, disabled panels and query cleanup. The original offline Home and Classic runs dispatched all eight actions without a destination. Browser checks also cover held Enter after Back, short windows and English counts in right-to-left layouts.
Exit condition: On a signed Mac using offline fixtures, run both commands by keyboard and pointer from Home and Classic. Verify that VoiceOver announces the scope and match count. Confirm disabled panels stay unavailable, Back restores commands and Escape clears the search.
Review after: 2026-12-28

### UX-219 — Keep the next keyboard destination after Back in command search

A delayed focus call after Back can undo the next Tab. Preserve immediate input focus and let the next selected control keep focus.

Status: MONITOR
Evidence: [#2166](https://github.com/bradleybond512/crystal-ball/pull/2166) checks immediate input focus and the next Tab after leaving alert and situation searches.
Exit condition: In a signed Mac build with VoiceOver, open each search and activate Back with Enter. Press Tab immediately and verify focus stays on the first command. Repeat with a click on Back.
Review after: 2026-12-28

### UX-220 — Require a fresh Escape for each open Home layer

Holding Escape can dismiss a panel, dossier and Home during one press. Preserve each remaining layer until a fresh Escape.

Status: MONITOR
Evidence: [#2167](https://github.com/bradleybond512/crystal-ball/pull/2167) checks held and fresh Escape presses with Home panels and dossiers, including foreground HUD ownership.
Exit condition: In a signed Mac build with VoiceOver, open a dossier, a panel and the Analyst HUD in Home. Hold Escape and verify that only the HUD closes. Release and press again for each remaining layer, checking focus after each dismissal.
Review after: 2026-12-28

### UX-221 — Keep the Home shortcut from switching workspaces behind Help and Welcome

The shortcut can move the map and change the Classic preference behind a visible dialog. Preserve the current workspace until dismissal.

Status: MONITOR
Evidence: [#2168](https://github.com/bradleybond512/crystal-ball/pull/2168) checks Command and Control plus Shift+O with visible, hidden and dismissed dialogs.
Exit condition: In a signed Mac build with VoiceOver, open Help and press Command+Shift+O. Verify focus, map position and workspace stay unchanged. Repeat with Welcome, then dismiss the dialog and verify the shortcut switches workspaces.
Review after: 2026-12-28

### UX-222 — Keep keyboard focus inside Analyst HUD preferences

The preferences panel opens without focus and Tab can reach the covered cog. Keep keyboard navigation on its visible controls and return focus on dismissal.

Status: MONITOR
Evidence: [#2169](https://github.com/bradleybond512/crystal-ball/pull/2169) checks keyboard and pointer entry, focus across redraws, repeated keys, traversal and dismissal.
Exit condition: In a signed Mac build with VoiceOver, open Analyst HUD settings with Enter. Verify that VoiceOver announces the dialog and Tab and Shift+Tab stay within its controls after a refresh. Close with Escape and check that focus returns to the settings button.
Review after: 2026-12-28

### UX-223 — Keep focus in the command palette after search settles

Open the ordinary palette and wait for a search with no results. Tab or Shift+Tab can reach a covered control and Enter can activate it. Check both ends with results too. Preserve native traversal between rows and access to scrolling content.

Status: MONITOR
Evidence: [#2170](https://github.com/bradleybond512/crystal-ball/pull/2170) checks forward and reverse traversal with results, no matches, loading, Retry and scrollable status messages.
Exit condition: In a signed Mac build with VoiceOver, open the command palette and wait for results. Verify Shift+Tab from search reaches the last row and Tab returns to search. With no matches, confirm neither direction reaches covered controls and a long message can be scrolled.
Review after: 2026-12-28

### UX-224 — Keep numbered panel shortcuts from moving the grid behind Help

With a bound sidebar panel below the viewport, open Help and press Command+1 or Control+1. In an offline fixture the covered grid scrolled 440 pixels while Help retained focus. Verify the same shortcut works after dismissal.

Status: MONITOR
Evidence: [#2171](https://github.com/bradleybond512/crystal-ball/pull/2171) checks numbered shortcuts, panel reordering and keyboard focus with visible and hidden Help.
Exit condition: In a signed Mac build with VoiceOver, open Help and press Command+1 with focus on Close and on the shortcut list. Verify the grid and focus remain in place. Dismiss Help and check the same shortcut navigates once to the first sidebar panel.
Review after: 2026-12-28

### UX-225 — Return focus to the Home command button after cancellation

Activate the Home command button with Enter or Space and dismiss the palette with Escape. Focus falls to the document body even when the original button remains available. Verify scoped searches and Back as well as ordinary dismissal.

Status: MONITOR
Evidence: [#2172](https://github.com/bradleybond512/crystal-ball/pull/2172) checks keyboard and pointer activation, ordinary and scoped cancellation, dismissal after Back and successful command destinations.
Exit condition: In a signed Mac build with VoiceOver, open the palette from the Home command button and cancel with Escape. Verify that focus returns to the same button. Repeat with a pointer, a scoped search and Back. Run a command and verify focus stays at its destination.
Review after: 2026-12-28

### UX-226 — Preserve keyboard focus during sanctions panel refreshes

A delayed sanctions refresh can pull keyboard focus away from Download in Classic. Preserve the current control and any newer search draft.

Status: MONITOR
Evidence: [#2182](https://github.com/bradleybond512/crystal-ball/pull/2182) exercises delayed search results, external focus, backward selection, tab navigation and the pending search draft in offline Chromium. The pointer test simulates a webview that leaves the Search tab unfocused on click.
Exit condition: In a signed Mac build with VoiceOver, keep Download focused while search results arrive. Repeat with a selection in the search box and with keyboard focus on each tab. Verify that returning to Search by keyboard or mouse permits typing without changing the query.
Review after: 2026-12-30

### UX-227 — Keep Analyst HUD navigation behind foreground controls

With two synthetic hypotheses loaded, the HUD intercepted Enter and both arrows on Library Close and the Open Library palette result. Holding Enter after Library closed could also expand a hypothesis when the snapshot arrived. Preserve foreground activation and normal HUD navigation after dismissal.

Status: MONITOR
Evidence: [#2183](https://github.com/bradleybond512/crystal-ball/pull/2183) checks foreground controls, canceled keys, composition and held Enter after Library closes.
Exit condition: In a signed Mac build with VoiceOver and a populated HUD, activate Library Close and the Open Library command with Enter. Confirm arrows leave the HUD selection alone and holding Enter through dismissal does not expand a hypothesis. Verify a fresh key still works.
Review after: 2026-12-29

### UX-228 — Let Enter close the Analyst HUD without reopening the Home palette

With hypotheses loaded, Enter on Close expanded the first hypothesis. In an empty HUD, holding Enter through dismissal opened the palette when focus returned to the Home command button. Require a fresh Enter to activate it.

Status: MONITOR
Evidence: [#2185](https://github.com/bradleybond512/crystal-ball/pull/2185) checks the Close button with hypotheses loaded and the Home command button after dismissal.
Exit condition: In a signed Mac build with VoiceOver, open the HUD from the Home command button. Hold Enter on Close. Verify the HUD closes once, focus returns to the launcher and the palette stays closed until a fresh press.
Review after: 2026-12-29

### UX-229 — Keep numbered panel shortcuts behind Settings and Welcome

In Classic, focus Settings Close or a Welcome button and press Command+1 or Control+1. The covered grid scrolled 440 px in an offline fixture while focus remained in the dialog. Keep the shortcut consumed until dismissal.

Status: MONITOR
Evidence: [#2184](https://github.com/bradleybond512/crystal-ball/pull/2184) checks registered panel shortcuts in Settings and Welcome and navigation after dismissal.
Exit condition: In a signed Mac build with VoiceOver, focus Settings Close and then a Welcome button in separate runs. Confirm Command+1 leaves the covered grid still and navigates once after dismissal.
Review after: 2026-12-29

### UX-230 — Preserve composition and undo during sanctions search refreshes

When results arrived during Japanese text entry, canceling left the unfinished text in the query and replacing it appended both versions. Refresh also cleared undo history even though focus and the caret survived. Keep the search field mounted while updating results.

Status: MONITOR
Evidence: [#2186](https://github.com/bradleybond512/crystal-ball/pull/2186) checks undo and simulated Japanese composition cancellation and replacement in offline Chromium, with and without a result refresh.
Exit condition: In a signed Mac build with VoiceOver and a Japanese input source, cancel and replace unfinished text while results arrive. Verify the query matches the final text, Command+Z still works and switching tabs preserves focus behavior.
Review after: 2026-12-30

### UX-231 — Keep a new summary visible when an earlier error expires

When a reader retries within three seconds of an empty or failed summary, the old error timer clears the loading indicator or hides the new summary. Retrying should dismiss the old error and preserve the new result.

Status: MONITOR
Evidence: [#2187](https://github.com/bradleybond512/crystal-ball/pull/2187) checks that errors expire after three seconds and that pending, completed and cached retries survive the earlier deadline. All 44 focused tests passed offline.
Exit condition: In a signed Mac build, retry a failed summary within three seconds. Check that the loading indicator and result stay visible and that a second failure gets its own three seconds.
Review after: 2026-12-31

### UX-232 — Keep Library open when Escape repeats after palette dismissal

Open the command palette from the Close button in Library. Holding Escape dismisses the palette and then closes Library on the next key repeat. Keep Library open until the user presses Escape again.

Status: MONITOR
Evidence: [#2188](https://github.com/bradleybond512/crystal-ball/pull/2188) checks that repeated Escape events leave Library open after the palette closes and that a fresh Escape still dismisses it. All 18 focused tests passed.
Exit condition: In Home and Classic on a signed Mac build, open the palette from the Library Close button. Hold Escape and verify only the palette closes. Release and press Escape again to close Library. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-233 — Keep Settings open when Escape repeats after palette dismissal

Open the command palette from the Close button in Settings. Holding Escape dismisses the palette and then closes Settings on the next key repeat. Keep Settings open until the user presses Escape again.

Status: MONITOR
Evidence: [#2189](https://github.com/bradleybond512/crystal-ball/pull/2189) checks that repeated Escape events leave Settings open after the palette closes and that a fresh Escape still dismisses it. All 78 focused tests passed.
Exit condition: In Home and Classic on a signed Mac build, open the palette from the Settings Close button. Hold Escape and verify only the palette closes. Release and press Escape again to close Settings. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-234 — Keep reverse keyboard navigation in Library after palette dismissal

Open the command palette from Library Close, dismiss it with Escape and press Shift+Tab. Focus leaves the document in Home and reaches a covered editor in Classic. Keep keyboard navigation inside Library without taking focus from another dialog.

Status: MONITOR
Evidence: [#2190](https://github.com/bradleybond512/crystal-ball/pull/2190) checks both Tab directions after palette dismissal, including a hidden input, focus changes, dialog ownership and cleanup. All 21 focused tests passed.
Exit condition: In Home and Classic on a signed Mac, dismiss the palette from Library Close. Check that Shift+Tab reaches the last Library control and Tab reaches Search in separate runs. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-235 — Keep panel shortcuts from moving the grid behind the Analyst HUD

When the Analyst HUD has focus, Command or Control plus a registered panel number can move the covered grid. Keep panel navigation inactive until the HUD closes and preserve normal typing in its controls.

Status: MONITOR
Evidence: [#2191](https://github.com/bradleybond512/crystal-ball/pull/2191) checks both modifiers, sidebar reordering, visibility, typing and dismissal. All 34 focused tests passed.
Exit condition: In Home and Classic on a signed Mac, press Command+1 from the Analyst HUD Close button. Verify panel navigation waits for dismissal and works after a fresh press. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-236 — Keep panel shortcuts from moving the grid behind Library

When Library has focus, Command or Control plus a registered panel number can move the covered grid. Keep panel navigation inactive until Library closes and preserve normal typing in its controls.

Status: MONITOR
Evidence: [#2192](https://github.com/bradleybond512/crystal-ball/pull/2192) checks both modifiers, sidebar reordering, visibility, typing and dismissal. All 36 focused tests passed.
Exit condition: In Home and Classic on a signed Mac, press Command+1 from Library Close button. Verify panel navigation waits for dismissal and works after a fresh press. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-237 — Keep panel shortcuts from moving the grid behind the Saved Place editor

When the Saved Place editor has focus, Command or Control plus a registered panel number can move the covered grid. Keep panel navigation inactive during ordinary editing and preserve typing and map selection.

Status: MONITOR
Evidence: [#2193](https://github.com/bradleybond512/crystal-ball/pull/2193) checks both modifiers, sidebar reordering, visibility, typing and dismissal. All 38 focused tests passed.
Exit condition: In Home and Classic on a signed Mac, press Command+1 from the Saved Place editor Close button. Verify panel navigation waits for dismissal and works after a fresh press. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-238 — Stop pending sanctions searches when the panel closes

Closing the panel before the debounce ends can still start a search. Destroying it during a search leaves the request active. Cancel both when the panel is destroyed, while preserving ordinary tab changes.

Status: MONITOR
Evidence: [#2194](https://github.com/bradleybond512/crystal-ball/pull/2194) checks teardown before the debounce deadline and during a request, detached input, repeated destruction and late completion. All 11 focused Chromium tests passed offline.
Exit condition: In a signed Mac fixture, destroy the panel while a search is pending and during an active request. Verify no delayed dispatch or late result appears. Confirm a newly opened panel can search.
Review after: 2026-12-31

### UX-239 — Keep sanctions results tied to the current search

A failed search can leave the previous query’s hits under the new name. Remove obsolete results as the draft changes and distinguish a pending search or unavailable service from a completed search with no matches.

Status: MONITOR
Evidence: [#2195](https://github.com/bradleybond512/crystal-ball/pull/2195) covers pending, unavailable and empty searches, late responses after retyping a query, tab changes and input composition. All 14 offline Chromium checks passed.
Exit condition: Confirm on a signed Mac that stale results disappear immediately and editing survives delayed responses with a native input method.
Review after: 2026-12-31

### UX-240 — Preserve Saved Place drafts when Escape repeats

Holding Escape after dismissing the command palette can close the underlying editor or exit map picking. Holding it after leaving map picking can also discard a draft. Require a fresh press for each dismissal.

Status: MONITOR
Evidence: [#2197](https://github.com/bradleybond512/crystal-ball/pull/2197) checks the draft, focus, picking state and fresh Escape behavior after palette dismissal or leaving map picking. All 81 keyboard tests passed.
Exit condition: On a signed Mac, hold Escape through palette dismissal and map picking. Confirm each subsequent dismissal requires a fresh press and the draft survives.
Review after: 2026-12-31

### UX-241 — Return focus after closing a News summary

Closing a summary from its focused Close button leaves focus on the page body. A detached Close button can also dismiss a replacement summary. Restore focus to Summarize only for an owned dismissal and ignore obsolete controls.

Status: MONITOR
Evidence: [#2198](https://github.com/bradleybond512/crystal-ball/pull/2198) 51 News panel tests passed, including owned dismissal, stale buttons and repeated Enter.
Exit condition: On a signed Mac, close a summary with Enter and Space. Confirm focus returns to Summarize and holding Enter does not reopen it.
Review after: 2026-12-31

### UX-242 — Keep map details open when dismissing the command palette

Escape from the command palette input can close the map popup underneath it. Holding Escape on a palette result can also close both layers. A fresh Escape should still close map details and return focus to Map features.

Status: MONITOR
Evidence: [#2239](https://github.com/bradleybond512/crystal-ball/pull/2239) Nine popup tests passed, including canceled and repeated Escape, and 28 related map checks passed.
Exit condition: On a signed Mac, dismiss the palette over map details. Confirm the popup remains until a fresh Escape and verify direct dismissal returns focus to Map features.
Review after: 2026-12-31

### UX-243 — Ignore News summaries delivered after panel destruction

After a News panel is destroyed, its delayed result can replace a newer summary cached by a panel with the same ID. Ignore work from destroyed panels without changing how live panels handle headline changes.

Status: MONITOR
Evidence: [#2240](https://github.com/bradleybond512/crystal-ball/pull/2240) tests detached controls and delayed results after destruction, including simulated replacements with identical and different headlines.
Exit condition: On a signed Mac with synthetic replies, destroy a panel during generation and confirm the late reply cannot change the replacement’s summary or cache.
Review after: 2026-12-31

### UX-244 — Require a fresh Escape before confirming setup dismissal

After the palette closes, holding Escape can repeatedly open the setup confirmation. Consume repeated Escape without prompting. Preserve the fresh confirmation and cancellation behavior.

Status: MONITOR
Evidence: [#2241](https://github.com/bradleybond512/crystal-ball/pull/2241) checks palette priority, repeated Escape, fresh cancellation and confirmation. All 14 focused tests passed.
Exit condition: On a signed Mac with a synthetic draft, hold Escape after dismissing the palette. Check that only a fresh press prompts for confirmation.
Review after: 2026-12-31

### UX-245 — Keep Home open when dismissing map details

A single Escape from map feature details closes both the viewer and Home. Leave Home open while dismissing the viewer and preserve ordinary Home dismissal.

Status: MONITOR
Evidence: [#2242](https://github.com/bradleybond512/crystal-ball/pull/2242) checks map details opened before and after Home, keyboard focus on Close and the page body, and ordinary or hidden popups.
Exit condition: On a signed Mac open map details in Home. Check that Escape dismisses only the viewer and a second press closes Home. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-246 — Keep keyboard focus in the foreground Story dialog

Story can appear above Library while focus remains on covered controls. Keep keyboard navigation inside the foreground Story dialog and let Escape dismiss only that dialog.

Status: MONITOR
Evidence: [#2243](https://github.com/bradleybond512/crystal-ball/pull/2243) covers initial focus, Tab navigation, Escape, restoration and Library deferral. All 24 Library tests and five Story tests passed, including held Enter on Close.
Exit condition: On a signed Mac, open Story over Library. Check that Tab stays in Story and Escape restores Library focus without dismissing Home. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-252 — Keep focused warning controls visible on resize

Shrinking the window can hide a focused warning button inside the scrollable shelf. Reveal the focused control without moving focus or scrolling the page.

Status: MONITOR
Evidence: [#2244](https://github.com/bradleybond512/crystal-ball/pull/2244) tests keyboard focus and shelf scrolling after window resizing.
Exit condition: On a signed Mac, Tab to Dismiss in a full warning shelf. Shrink the window and confirm the same button remains focused and visible. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-247 — Keep Story controls reachable in compact windows

The Story Close button can sit above the viewport once an image loads. Keep it visible and reachable without covering the image or losing access to the footer.

Status: MONITOR
Evidence: [#2245](https://github.com/bradleybond512/crystal-ball/pull/2245) covers Close and Save geometry, scrolling and keyboard dismissal in compact windows.
Exit condition: On a signed Mac, verify Story at compact and enlarged text sizes, checking that Close and Save remain reachable in both reading directions.
Review after: 2026-12-31

### UX-248 — Keep late Story renders from replacing newer previews

A delayed result or error can overwrite the current Story preview after replacement. Ignore obsolete frames, render completions and detached Close controls.

Status: MONITOR
Evidence: [#2246](https://github.com/bradleybond512/crystal-ball/pull/2246) covers late frames, replacement previews, rejected renders and detached controls.
Exit condition: On a signed Mac, use synthetic previews and verify that an older render or failure cannot replace a newer preview.
Review after: 2026-12-31

### UX-249 — Keep map details reachable after resizing a window

Shrinking a window can move the focused Close button and map details offscreen. Keep the same viewer, data and focus reachable without reopening it.

Status: MONITOR
Evidence: [#2247](https://github.com/bradleybond512/crystal-ball/pull/2247) tests camera and data center viewers through window resizing, including focus, content and camera requests.
Exit condition: On a signed Mac, shrink and expand Home and Classic with map details open. Verify Close stays visible and focused, then check Escape and focus restoration with VoiceOver.
Review after: 2026-12-31

### UX-250 — Keep data center details readable below long titles

A long data center title can cover every detail even at the end of scrolling. Keep the full title, Close and attribution reachable in compact windows.

Status: MONITOR
Evidence: [#2248](https://github.com/bradleybond512/crystal-ball/pull/2248) checks long data center titles, chip details, attribution and Close on compact sheets and resized desktop viewers, plus synthetic unbroken titles and oversized status labels.
Exit condition: On a signed Mac, open dc-283 at compact height. Scroll through the full title and details to the attribution. Return to the top and dismiss with Close using VoiceOver.
Review after: 2026-12-31

### UX-251 — Keep map sheets open while scrolling back to the top

A downward swipe on scrolled map details dismisses the sheet. Allow scrolling back to the top while preserving intentional dismissal from the handle or the top.

Status: MONITOR
Evidence: [#2249](https://github.com/bradleybond512/crystal-ball/pull/2249) tests downward swipes on scrolled map details and intentional handle dismissal.
Exit condition: On a touch device, scroll down a map sheet and swipe back toward the top. Verify the sheet stays open, then drag its handle to dismiss it.
Review after: 2026-12-31

### UX-253 — Keep focused rail controls visible as space narrows

Narrowing a window or opening Just In can hide the focused control in Related or Entity Heat. Scroll only the affected rail to keep that control visible.

Status: MONITOR
Evidence: [#2250](https://github.com/bradleybond512/crystal-ball/pull/2250) tests focus, visibility and keyboard activation on both rails in left-to-right and right-to-left layouts.
Exit condition: On a signed Mac, focus the last control on each rail and narrow the window. Check that the control stays visible, then repeat with VoiceOver.
Review after: 2026-12-31

### UX-254 — Keep the selected command visible after resizing

Shrinking the window can hide a command that Enter will still run. Reveal the selection or focused command without moving focus or scrolling the page.

Status: MONITOR
Evidence: [#2251](https://github.com/bradleybond512/crystal-ball/pull/2251) checks visibility of the selected command and a separately focused row when the palette shrinks.
Exit condition: On a signed Mac, shrink a window with the last command selected, then repeat with the last row focused by Tab. Verify Enter runs the visible command with VoiceOver.
Review after: 2026-12-31

### UX-255 — Keep focused summary controls visible on resize

Narrowing the window can hide the focused Freshness or Regime button. Scroll only the summary segments so the focused action stays visible.

Status: MONITOR
Evidence: [#2252](https://github.com/bradleybond512/crystal-ball/pull/2252) checks focus and keyboard activation of Freshness and Regime after a resize in both text directions.
Exit condition: In a signed Mac build, focus Freshness and narrow the window. Verify it remains visible and Enter works. Repeat with Regime and VoiceOver.
Review after: 2026-12-31

### UX-256 — Keep Home panel controls clear of Just In alerts

Just In alerts can cover Close, Open in classic and hosted controls. Reserve space for visible rows while a Home panel is open.

Status: MONITOR
Evidence: [#2253](https://github.com/bradleybond512/crystal-ball/pull/2253) checks panel controls and Just In alerts in both text directions.
Exit condition: In a signed Mac build, open Tactical Comms from Library and verify the panel and alerts remain actionable as rows arrive and expire. Repeat at compact sizes with VoiceOver.
Review after: 2026-12-31

### UX-257 — Keep globe, HUD and Home shortcuts out of Library

With Library open, pressing G or Command/Control + Shift + A or O can change the workspace behind the dialog. Defer these actions until dismissal.

Status: MONITOR
Evidence: [#2254](https://github.com/bradleybond512/crystal-ball/pull/2254) checks globe, HUD and Home shortcuts while Library owns focus and after dismissal.
Exit condition: In a signed Mac build, focus Close in Library and verify G, Command Shift A and Command Shift O leave the workspace unchanged. Dismiss Library and repeat with VoiceOver.
Review after: 2026-12-31

### UX-258 — Keep focused Home header actions visible

Tab navigation and resizing can leave focused Home actions outside the window. Reveal the focused header button while preserving the deck position.

Status: MONITOR
Evidence: [#2255](https://github.com/bradleybond512/crystal-ball/pull/2255) checks Home header focus after resizing in both text directions.
Exit condition: In a signed Mac build, focus Diagnostics or Exit and narrow the window. Verify the focused button stays visible, the deck stays put and window controls remain reachable. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-268 — Preserve newer Country Brief selections during geocoding

Ignore stale coordinate results after a newer country selection or manager teardown.

Status: MONITOR
Evidence: [#2257](https://github.com/bradleybond512/crystal-ball/pull/2257) checks delayed map lookups after direct selection and teardown.
Exit condition: In a signed Mac build, select a country while a previous map lookup is pending. Confirm the selection stays open after that lookup resolves. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-269 — Keep late updates out of a reopened Country Brief

Tie stock, market and summary updates to the Country Brief that requested them.

Status: MONITOR
Evidence: [#2258](https://github.com/bradleybond512/crystal-ball/pull/2258) checks delayed stock, market and summary updates after reopening a brief.
Exit condition: In a signed Mac build, open a brief, close it and reopen the same country. Confirm older responses leave the new content intact. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-259 — Fit Just In alerts within compact windows

At 320px wide, Just In alerts extend beyond the window. Keep both gutters visible on Home and Classic.

Status: MONITOR
Evidence: [#2259](https://github.com/bradleybond512/crystal-ball/pull/2259) checks Just In alerts across window sizes in both text directions.
Exit condition: In a signed Mac build, narrow the window and confirm all Just In rows remain inside both gutters and activate once in Home and Classic. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-260 — Make Just In alerts keyboard accessible

Just In rows only respond to clicks. Make each visible alert reachable by Tab and usable with Enter and Space.

Status: MONITOR
Evidence: [#2260](https://github.com/bradleybond512/crystal-ball/pull/2260) adds four offline Chromium Just In keyboard checks (default text direction); the same four passed in a separate temporary RTL fixture.
Exit condition: In a signed Mac build, Tab to a Just In alert and activate once with Enter or Space. Verify focus remains visible as the row ages and no replacement activates after expiry. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-261 — Keep dismissed Country Brief controls out of keyboard navigation

Country Brief uses opacity to dismiss its overlay. Make inactive controls inert so they cannot retain focus or receive Tab after dismissal.

Status: MONITOR
Evidence: [#2261](https://github.com/bradleybond512/crystal-ball/pull/2261) checks the inert-state lifecycle before opening, during loading and rendering, and after dismissal; temporary offline Chromium checks also verified Tab exclusion and Close in four layouts.
Exit condition: In a signed Mac build, open Country Brief, dismiss it and verify Tab skips its controls. Reopen it and confirm Close works. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-262 — Keep Home open when Escape dismisses Country Brief

One Escape can dismiss Country Brief and Home together. Keep the underlying Home view and its map in place.

Status: MONITOR
Evidence: [#2219](https://github.com/bradleybond512/crystal-ball/pull/2219) checks Home and Country Brief Escape handling in both listener orders.
Exit condition: In a signed Mac build, open Country Brief above Home. Verify the first Escape dismisses the brief and the next closes Home. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-263 — Keep keyboard focus inside the active Country Brief

Country Brief can leave keyboard focus on covered controls. Move focus into the active brief and keep Tab navigation within it.

Status: MONITOR
Evidence: [#2220](https://github.com/bradleybond512/crystal-ball/pull/2220) checks focus entry and Tab navigation in loading and rendered Country Brief views.
Exit condition: In a signed Mac build, open Country Brief and verify Close receives focus. Check Tab and Shift Tab across loading and rendered content, including a higher dialog. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-264 — Keep workspace shortcuts out of Country Brief

Workspace shortcuts can act behind an active Country Brief. Defer globe, HUD, Home and numbered panel actions until dismissal.

Status: MONITOR
Evidence: [#2221](https://github.com/bradleybond512/crystal-ball/pull/2221) checks workspace shortcuts while Country Brief is active and after dismissal.
Exit condition: In a signed Mac build, focus Close in Country Brief and check G, Command Shift A, Command Shift O and numbered shortcuts. Verify they resume after dismissal. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-265 — Ignore late sanctions lists after panel teardown

Vessel and aircraft requests can update a destroyed panel. Ignore late results and prevent detached tabs from starting work.

Status: MONITOR
Evidence: [#2222](https://github.com/bradleybond512/crystal-ball/pull/2222) checks late vessel and aircraft responses after panel teardown.
Exit condition: In a signed Mac build, open a sanctions list, close the panel while it loads and verify late responses leave no updates. Reopen the panel and check both tabs. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-266 — Load the saved sanctions list when the panel becomes visible

A restored vessel or aircraft tab can stay on Loading. Request only the selected list once the panel becomes visible.

Status: MONITOR
Evidence: [#2223](https://github.com/bradleybond512/crystal-ball/pull/2223) checks restored vessel and aircraft tabs on first visibility.
Exit condition: In a signed Mac build, restore each sanctions list and verify it loads when shown without switching tabs. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-267 — Keep the Country Brief open when Escape dismisses the palette

Escape can dismiss the palette and the Country Brief beneath it. Dismiss one layer per fresh keypress.

Status: MONITOR
Evidence: [#2224](https://github.com/bradleybond512/crystal-ball/pull/2224) checks one dismissal per fresh Escape.
Exit condition: In a signed Mac build, open the palette over a Country Brief, press and hold Escape and confirm only the palette closes. Press Escape again to dismiss the brief. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-270 — Stop waiting indefinitely for a sanctions search

Give the current SDN search 15 seconds from dispatch through response decoding. Show the existing unavailable state if it expires.

Status: MONITOR
Evidence: [#2227](https://github.com/bradleybond512/crystal-ball/pull/2227) checks the 15-second sanctions search deadline through response decoding.
Exit condition: In a signed Mac build, use a stalled offline search and verify it becomes unavailable after 15 seconds. Check that late results cannot replace a newer search. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-271 — Retry an unavailable sanctions search without editing the query

Provide a native Retry search button alongside the unavailable message. Reuse the current query without changing the search field.

Status: MONITOR
Evidence: [#2228](https://github.com/bradleybond512/crystal-ball/pull/2228) checks explicit retry after an unavailable search.
Exit condition: In a signed Mac build, retry an unavailable search with the keyboard. Confirm the query stays intact and focus returns to the search field. Repeat with VoiceOver.
Review after: 2026-12-31

### UX-272 — Announce completed sanctions searches without reading the table

Update a persistent polite live region with the visible match count or empty result. Keep names and queries out of announcements.

Status: MONITOR
Evidence: [#2229](https://github.com/bradleybond512/crystal-ball/pull/2229) checks polite announcements for completed searches.
Exit condition: In a signed Mac build, use VoiceOver to confirm each visible result count or empty outcome is announced once without reading names or moving focus.
Review after: 2026-12-31

### UX-273 — Keep header and summary controls clear of breaking alerts

Reserve space for the visible breaking banner in Classic without moving the warning shelf or changing alert delivery.

Status: MONITOR
Evidence: [#2230](https://github.com/bradleybond512/crystal-ball/pull/2230) checks concurrent breaking alerts, the warning shelf, header and summary controls.
Exit condition: In a signed Mac build, open Classic with one and three breaking alerts. Check Search, Region, summary status and dismissal with the keyboard and VoiceOver. Confirm the layout recovers when all alerts close.
Review after: 2026-12-31

### UX-274 — Keep Alert Timeline rows within reach

Anchor the dropdown above the fixed timeline and constrain it to the visible viewport while preserving internal scrolling.

Status: MONITOR
Evidence: [#2231](https://github.com/bradleybond512/crystal-ball/pull/2231) checks Alert Timeline dropdown bounds and row hit targets.
Exit condition: In a signed Mac build, open a populated timeline bucket and resize the window. Confirm the menu stays above the rail and scroll to the last row.
Review after: 2026-12-31

### UX-275 — Remove stale Alert Timeline controls when the layout closes

Give the layout ownership of its timeline and retire the popup, listeners, refresh timer and subscription together.

Status: MONITOR
Evidence: [#2232](https://github.com/bradleybond512/crystal-ball/pull/2232) checks timeline ownership and cleanup on layout teardown.
Exit condition: In a signed Mac build, open a populated timeline bucket, leave the workspace and reopen it. Confirm only one timeline remains and old rows cannot route actions.
Review after: 2026-12-31

### UX-276 — Make Alert Timeline buckets and rows keyboard accessible

Use native controls for populated buckets and rows. Allow keyboard activation, explanation toggling and Escape without triggering a second action.

Status: MONITOR
Evidence: [#2233](https://github.com/bradleybond512/crystal-ball/pull/2233) checks keyboard activation and focus in the Alert Timeline.
Exit condition: In a signed Mac build, use Tab, Enter, Space and Escape to open a bucket, read a disclosure and return to the launcher. Check the same flow with VoiceOver.
Review after: 2026-12-31

### UX-277 — Keep Just In clear of the web summary controls

Reserve the visible summary height above the Just In rail in Classic web layouts.

Status: MONITOR
Evidence: [#2234](https://github.com/bradleybond512/crystal-ball/pull/2234) checks web summary controls beside populated Just In rows.
Exit condition: In a signed Mac build, confirm desktop geometry remains unchanged. On web, check that a visible or collapsed summary clears Just In and hiding it releases that space.
Review after: 2026-12-31

### UX-278 — Keep focus through saved place map picking

Focus Cancel when picking starts and return to the map picker button when picking ends without stealing focus from other overlays.

Status: MONITOR
Evidence: [#2235](https://github.com/bradleybond512/crystal-ball/pull/2235) checks focus when entering and leaving saved place map picking.
Exit condition: In a signed Mac build, check Enter, Cancel, map selection and Escape with VoiceOver and verify the draft survives.
Review after: 2026-12-31

### UX-279 — Restore keyboard focus after routing a timeline alert

Restore focus to the timeline launcher after keyboard routing if the destination does not take focus.

Status: MONITOR
Evidence: [#2236](https://github.com/bradleybond512/crystal-ball/pull/2236) checks focus after routing a timeline alert.
Exit condition: In a signed Mac build, route an alert using Enter and Space with VoiceOver. Check that the destination retains focus or the launcher regains it.
Review after: 2026-12-31

### UX-280 — Prevent held Enter from reopening Related

Ignore repeated Enter on Entity Heat chips while preserving fresh activations.

Status: MONITOR
Evidence: [#2237](https://github.com/bradleybond512/crystal-ball/pull/2237) checks held Enter on Entity Heat chips.
Exit condition: In a signed Mac build, close Related by holding Enter and verify it stays closed until a fresh press with VoiceOver.
Review after: 2026-12-31

### UX-281 — Keep keyboard actions inside correlation details

Keep Tab and Shift+Tab inside correlation details and clean up on every dismissal.

Status: MONITOR
Evidence: [#2238](https://github.com/bradleybond512/crystal-ball/pull/2238) checks focus containment and dismissal of correlation details.
Exit condition: In a signed Mac build, use VoiceOver to navigate correlation details and verify underlying alerts remain unchanged.
Review after: 2026-12-31

### UX-282 — Seed a curated workspace for fresh Full profiles

[Public trust and release roadmap, P0 item 4](plans/2026-12-27-public-trust-and-release.md). Bradley approved the bounded High Assurance design on 2026-12-28. This claim is not implementation or acceptance evidence. A genuinely new Full profile should start with the existing Daily overview workspace, not the entire catalog. Target 14 existing content panels: saved-places, live-news, markets, economic, tech, earthquakes, climate, space-weather, air-quality, nws-alerts, global-weather, water-quality, feed-health and pollen. Count any pre-existing map shell separately; catalog availability is not enablement or proof of live data.

- First characterize raw preference reads, writes and startup order. An absent or malformed field is not by itself evidence of a new profile. Preserve existing, explicitly empty, unknown, malformed and ambiguous stored layouts and pins; do not reset or overwrite them when switching mode or variant. If provenance is uncertain, defer seeding. A profile with literally no persisted evidence is indistinguishable from a fresh profile.
- Derive a curated enabled set independently of catalog defaults. Seed only before the first constructor/mount, with a versioned marker written only after successful settings and pin writes. Recover interrupted writes and denied/failed storage without overwriting later user edits, pretending persistence succeeded or altering unrelated state. Preserve existing profiles and other variants; leave all registered panels discoverable and addable explicitly.
- Keep keyless onboarding useful, including skip, without enrolling sources or requiring credentials. Present Daily overview and a way to customize from existing Settings/Library; show truthful degraded/unconfigured states. Browsing disabled entries must not mount or poll them; explicit user enablement remains available. Preserve keyboard and focus behavior, existing consent, and existing map/alert/provider policies.
- Validate injected synthetic storage before product code, with baseline failure and mutation proof for fresh/reload, legacy/customized/empty/corrupt data, interrupted writes or quotas, variant transitions, disabled mount/explicit enable, and keyless onboarding. Exercise offline browser/DOM paths with intercepted external/native requests and existing visibility, pin, keyboard and library regressions; count actual constructors separately from enabled IDs. Keep targeted mapping and required gates. No live profile, API keys, providers, new panels, tactical functionality, security policy, data collection, release, install or performance-threshold changes. No unmeasured performance or feed-quality claims. Rollback uses normal revert and never clears stored preferences; if safe downgrade compatibility cannot be verified, document the limitation rather than promise reversibility.

Priority: S
Status: MONITOR — HIGH ASSURANCE
Evidence: [#2301](https://github.com/bradleybond512/crystal-ball/pull/2301) implements the source-only fresh Full seed, absent-only interrupted storage recovery, existing Full read-only preference projection, explicit empty pins, optional onboarding guidance and first-request-only Library presentation loading. Source and isolated browser evidence do not prove per-variant layout isolation, constructor savings, polling reduction, signed Mac acceptance or live source usefulness.
Exit condition: Source and offline UI regressions prove a curated fresh Full workspace, preserved existing preferences, keyless onboarding and explicit catalog enablement; separately verify the signed macOS app using an approved disposable synthetic profile. Native acceptance remains open until actually demonstrated.
Review after: 2027-01-04

### UX-283 — Make API Keys actions identifiable to assistive technology

In Settings → API Keys, the provider name is visible in each card but the native Test, Save and Clear buttons repeat the same accessible names. A screen-reader button list cannot distinguish the action's card from its name. Keep each visible verb and add the existing public key label (or static key identifier fallback) to that button's accessible name. Do not change inputs, handlers, credential data, verification, storage, permissions, settings layout or signup links.

Priority: B
Status: MONITOR
Evidence: Source-only inspection of [KeyDashboard button construction](https://github.com/bradleybond512/crystal-ball/blob/cd9bcceb767c695092809e2d7e690b4bbfb5f99a/src/components/KeyDashboard.ts#L149-L203) and [Settings dashboard mounting](https://github.com/bradleybond512/crystal-ball/blob/cd9bcceb767c695092809e2d7e690b4bbfb5f99a/src/components/RuntimeConfigPanel.ts#L247-L255). No browser, native or VoiceOver behavior is claimed yet.
Verification: [#2283](https://github.com/bradleybond512/crystal-ball/pull/2283) adds three accessible-name attributes and a mocked DOM fixture for two public display labels and one fallback. Nine exact action names, unchanged visible verbs, native buttons, stable nodes after refresh, no value in names and no verification or write calls are checked. Before implementation the fixture was 14/15; it is now 15/15, and removing each of the three attributes independently reproduces one failure (14/15) with exact restoration. test:ux055 passed 230/230 and test:secret-boundary passed 23/23 + 38/38. No browser accessibility tree or VoiceOver behavior was verified.
Exit condition: Verify these three action names on multiple synthetic cards in a signed Mac build with VoiceOver; native acceptance remains open.
Review after: 2026-12-31

### UX-284 — Describe optional analytics accurately in consent controls

The analytics consent banner and Settings → General → Privacy formerly described anonymous aggregate counts, but the existing source sends limited individual usage events and uses a random persistent PostHog installation ID when configured and explicitly enabled. The existing [privacy policy](../PRIVACY.md) already describes this as pseudonymous, not anonymous. Both visible controls now explain optional usage events and the random installation ID, retaining the off-by-default choice. Bradley authorized this bounded source-copy parity correction, not a new privacy policy or activation-funnel instrumentation. It does not claim actual telemetry transmission or leakage or change consent mechanics, stored consent/version state, collection, event payloads, providers, transport, Ghost Mode, storage or network permissions. Existing opt-ins are not re-prompted under this scope.

Priority: A
Status: MONITOR
Evidence: [#2303](https://github.com/bradleybond512/crystal-ball/pull/2303) corrects the [former consent banner](https://github.com/bradleybond512/crystal-ball/blob/6ce3673b3bdad7113b87ed66579c36e8632cb5c7/src/components/AnalyticsConsentBanner.ts#L95-L99) and [former Settings consent row](https://github.com/bradleybond512/crystal-ball/blob/6ce3673b3bdad7113b87ed66579c36e8632cb5c7/src/components/UnifiedSettings.ts#L1129-L1130). The [existing configured PostHog capture and web Vercel initialization](https://github.com/bradleybond512/crystal-ball/blob/6ce3673b3bdad7113b87ed66579c36e8632cb5c7/src/services/analytics.ts#L388-L425) and [privacy policy](https://github.com/bradleybond512/crystal-ball/blob/6ce3673b3bdad7113b87ed66579c36e8632cb5c7/PRIVACY.md#L39-L57) establish the source contract, not live transmission. This contributes to [December 27 objective 15](https://github.com/bradleybond512/crystal-ball/blob/6ce3673b3bdad7113b87ed66579c36e8632cb5c7/docs/plans/2026-12-27-public-trust-and-release.md#L257-L270), not completion of that objective or UX-050.
Verification: Synthetic dialog and row assertions check the exact optional usage disclosure, accessible names/descriptions, original choice labels and unchecked default, and reject anonymous/aggregate-only and absolute no-personal-data/no-key-names wording. Before the fix, test:analytics-consent returned 39 pass/1 fail and test:ux032 returned 94 pass/1 fail, each failing the intended copy assertion; after the two string edits, both passed (40/40 and 95/95). Individually reverting each production source file to its pre-fix bytes reproduced its single failure; restoring the corrected bytes and rerunning returned 40/40 and 95/95. Existing consent lifecycle and keyboard tests remain intact. No new dependencies or real telemetry.
Exit condition: In a separately authorized packaged build, confirm truthful copy on both visible consent surfaces, wrapping, focus and keyboard/VoiceOver behavior with analytics disabled. Installed acceptance remains open.
Review after: 2026-12-31

### UX-206 — Keep the selected command visible during arrow navigation

In offline Home on 5d3e3cbf, typing “a” and pressing ArrowDown seven times selected a command entirely below the visible list at 1200×720 and 600×360. Scroll the command list to reveal the selection without moving focus from the input. Keep pointer, Tab and command execution behavior unchanged.

Status: MONITOR
Evidence: [#2153](https://github.com/bradleybond512/crystal-ball/pull/2153) exercises grouped commands in both directions at 1200×720 and 600×360.
Exit condition: In the signed Mac build, verify with VoiceOver and increased text size that the selected command remains visible, focus stays on the input and Enter runs the announced command.
Review after: 2026-12-28

### UX-207 — Keep command labels clear of category badges

At 320 CSS pixels wide, OpenSanctions and GDELT Monitor titles overlap the category badge in offline Chromium. Let long titles and subtitles wrap inside the text column while keeping badges readable. Preserve selection, layout at wider sizes and command behavior.

Status: MONITOR
Evidence: [#2154](https://github.com/bradleybond512/crystal-ball/pull/2154) checks title and subtitle bounds next to category badges in offline Chromium.
Exit condition: Verify long command labels and category badges in the signed Mac build at increased text size and in a narrow web viewport. Confirm that wrapping preserves keyboard selection and activation.
Review after: 2026-12-28

### UX-208 — Keep keyboard focus on Home when Commit disappears

A synthetic plan update in offline Chromium hid the focused Commit button and left focus on the document. Move focus to Evidence and plan when the focused action disappears. Preserve unrelated focus, require fresh activation, and leave the model, plan changes and packaged acceptance gates unchanged.

Status: MONITOR
Evidence: [#2155](https://github.com/bradleybond512/crystal-ball/pull/2155) exercises keyboard focus after synthetic snapshot changes without changing a saved plan.
Exit condition: Using synthetic records in the signed Mac build, verify that VoiceOver announces Evidence and plan when the focused Commit action disappears and that activation requires a fresh keypress.
Review after: 2026-12-28

### UX-209 — Keep Settings above the same workspace

In offline Chromium on 89352078, Command+Shift+O on the Settings close button switched the workspace underneath the modal. Escape then focused a covered Classic control. Consume the workspace shortcut while Settings is visible. Keep ordinary Home switching and Settings focus restoration unchanged.

Status: MONITOR
Evidence: [#2156](https://github.com/bradleybond512/crystal-ball/pull/2156) checks the Home shortcut with active, hidden and dismissed Settings.
Exit condition: On a signed Mac, open Settings from Classic, press Command+Shift+O, then Escape. Verify that the workspace stays unchanged, VoiceOver returns to the visible opener and the shortcut works after dismissal.
Review after: 2026-12-28

### UX-210 — Open Settings with Command+Comma on the web

Offline Chromium on 89352078 canceled the delivered shortcut without opening Settings in all four web variants. The renderer queries a retired sidebar button class. Preserve the Analyst HUD preference shortcut and native menu ownership.

Status: MONITOR
Evidence: [#2157](https://github.com/bradleybond512/crystal-ball/pull/2157) exercises delivered Command+Comma events with offline web fixtures and preserves Analyst HUD preferences.
Exit condition: In a Mac browser that delivers Command+Comma, verify one Settings opening, HUD preferences when the HUD is active and no interruption while typing. Confirm native app menu behavior separately.
Review after: 2026-12-28

### UX-211 — Return focus to Classic Search after cancellation

On a08307f4, opening Classic Search from the header and dismissing it with Escape or the backdrop left focus on the document body in eight offline desktop and web cases. Keep focus on the original visible Search button after cancellation. Leave result destinations and the separate command palette alone.

Status: MONITOR
Evidence: [#2158](https://github.com/bradleybond512/crystal-ball/pull/2158) covers header Search cancellation in desktop and web layouts with synthetic data.
Exit condition: In a signed Mac build, open Classic Search from the header by keyboard and pointer. Check the original button regains focus after Escape or backdrop dismissal and VoiceOver announces it. Verify result selection keeps focus at its destination.
Review after: 2026-12-28

### UX-212 — Keep Classic Search and the command palette from opening together

In offline Chromium, Control+K opened both search surfaces. Command+K while typing in the palette also moved focus to a covered Classic Search input. Keep the foreground search in control of the shortcut.

Status: MONITOR
Evidence: [#2159](https://github.com/bradleybond512/crystal-ball/pull/2159) checks shortcut routing with synthetic data, including keys pressed while typing and after focus leaves the Classic Search input.
Exit condition: In a signed Mac build, try Command+K and Control+K from the workspace and from each search. Verify only one search opens, palette text and focus survive a second shortcut in the input, and Classic Search dismisses without opening the palette. Repeat with VoiceOver.
Review after: 2026-12-28

### UX-213 — Keep keyboard focus inside Classic Search

Tab and Shift+Tab move between the search input and results when the list scrolls. When all results fit, focus stays on the input. Returning to the input brings the selected row back into view. Selecting a recent search or tip returns focus to the input.

Status: MONITOR
Evidence: [#2164](https://github.com/bradleybond512/crystal-ball/pull/2164) checks keyboard navigation, continued scrolling after End, cancellation, and focus after dismissing Settings or Help.
Exit condition: On a signed Mac with VoiceOver, check both Tab directions on short and long lists. Press End and immediately return to the input. Confirm the selected result is visible, the HUD stays inactive and Escape dismisses only Search.
Review after: 2026-12-28

### UX-214 — Keep Classic Search results visible in short windows

Offline Chromium on 6d8a03c3 placed the selected last row below the viewport at 600×360 and 800×480. Let the list scroll within the space left by the header and footer.

Status: MONITOR
Evidence: [#2160](https://github.com/bradleybond512/crystal-ball/pull/2160) checks selected recent queries, results, footer visibility and activation in compact and desktop Chromium windows.
Exit condition: Verify Classic Search in the signed Mac build with VoiceOver. In a short window, navigate to the last entry, confirm it remains visible above the footer and activate it. Repeat after resizing.
Review after: 2026-12-28

### UX-215 — Keep hidden recents inactive when Classic Search has no matches

With saved history, pressing Enter twice on an unmatched query could recall and then activate a hidden search. Keep the query unchanged until the user edits it. Clearing the field makes recent searches available again.

Status: MONITOR
Evidence: [#2161](https://github.com/bradleybond512/crystal-ball/pull/2161) checks two fresh Enter presses with and without arrow navigation, using synthetic history. Blank and whitespace-only searches still allow visible recent terms to load.
Exit condition: In a signed Mac build with VoiceOver, enter an unmatched query and press Enter twice. Repeat after pressing each arrow key. Confirm the query and focus stay in place and no command runs. Clear the field and verify that a visible recent search can still be selected and run.
Review after: 2026-12-28

### UX-216 — Keep the Home shortcut from covering Classic Search

When Classic Search owns the screen, keep Command or Control plus Shift and O from switching to Home. Allow the shortcut again after dismissal.

Status: MONITOR
Evidence: [#2162](https://github.com/bradleybond512/crystal-ball/pull/2162) checks the Home shortcut with visible and dismissed search overlays.
Exit condition: In a signed Mac build with VoiceOver, focus the Classic Search results and press Command+Shift+O. Verify the query stays visible. Dismiss search and verify the shortcut opens Home.
Review after: 2026-12-28

### UX-217 — Keep Classic Search from opening behind Home and Library editors

Keep Command or Control plus K from launching a hidden Classic Search while typing in Home or Library. Preserve the ordinary Classic editor shortcut.

Status: MONITOR
Evidence: [#2163](https://github.com/bradleybond512/crystal-ball/pull/2163) checks editor focus, selection and shortcut routing with active and inactive overlays.
Exit condition: In a signed Mac build with VoiceOver, type into the Home pin picker, dossier and Library filter. Select text and press Command+K. Verify that the selection and focus stay in place. Repeat from Library in Classic.
Review after: 2026-12-28

### UX-218 — Keep a held Escape from dismissing the Analyst HUD

After dismissing a foreground dialog, holding Escape can also close HUD preferences or the HUD. Require a fresh Escape press for each dismissal and preserve Tab navigation.

Status: MONITOR
Evidence: [#2165](https://github.com/bradleybond512/crystal-ball/pull/2165) checks repeated Escape, fresh presses, focus traversal and the saved HUD state.
Exit condition: In a signed Mac build with VoiceOver, open a dialog over the HUD and hold Escape. Verify only the dialog closes. Release and press Escape again to dismiss HUD preferences or the HUD. Verify Tab and Shift+Tab still work.
Review after: 2026-12-28

### UX-154 — Keep keyboard navigation inside the shortcut reference

Opening Help left focus behind it, so pressing Enter changed the sidebar preference. Focus Close on open, keep the shortcut list keyboard-scrollable, handle Escape and return focus to the launcher. Defer to visible foreground dialogs and preserve key bindings and modal stacking.

Status: MONITOR
Evidence: [#2067](https://github.com/bradleybond512/crystal-ball/pull/2067) checks keyboard scrolling, pointer focus on the heading and backdrop, dialog ownership and restoration.
Exit condition: On a signed Mac build, open Help, scroll with the keyboard, verify Tab stays inside the shortcut reference and Escape returns focus to the launcher. Check foreground dialogs and VoiceOver.
Review after: 2026-12-28

### UX-199 — Identify the SIGINT legend as an event key

Label the three map swatches as event types so readers can distinguish them from the separate cluster score colors. Verify the rendered key offline. Keep map placement, visibility, sources and scoring unchanged.

Status: MONITOR
Evidence: [#2117](https://github.com/bradleybond512/crystal-ball/pull/2117) checks the event caption and matching swatch-to-point colors with offline fixtures.
Exit condition: In the identified signed Mac build, verify that the Classic map legend shows the event caption and the three matching swatches using offline fixtures. Repeat with increased text size and check that the caption and swatches remain readable without overlap.
Review after: 2026-12-27

### UX-200 — Keep the Analyst HUD from taking focus behind Help

Open Help, open the command palette and select Toggle Analyst HUD. Offline Chromium on 435ade8e focused the covered HUD and left focus on the page after Escape. Keep Help in control until dismissed. Preserve normal HUD toggling, startup restoration and saved preferences.

Status: MONITOR
Evidence: [#2147](https://github.com/bradleybond512/crystal-ball/pull/2147) checks HUD admission, focus recovery and duplicate toggles using simulated services.
Exit condition: On a signed Mac, open Help, select Toggle Analyst HUD from the palette and verify VoiceOver and keyboard focus stay on Help. Dismiss Help and verify the command opens the HUD in Classic.
Review after: 2026-12-28

### UX-201 — Keep the Analyst HUD visible over Home

Offline Chromium on 7e483b48 hit the Home map instead of the HUD Close button after opening by keyboard, command palette or session restore. Verify pointer access and keyboard dismissal with Home open. Preserve Classic layout, notification policy, preferences and foreground dialogs.

Status: MONITOR
Evidence: [#2148](https://github.com/bradleybond512/crystal-ball/pull/2148) checks that the HUD Close button receives pointer hits, Escape dismisses the HUD and keyboard focus returns to the launcher.
Exit condition: On a signed Mac with simulated services, open the Analyst HUD from Home by shortcut and palette, then restore an open session. Check Close, keyboard navigation and VoiceOver in Home and Classic. Verify foreground dialogs remain above the HUD.
Review after: 2026-12-28

### UX-202 — Keep foreground keyboard events out of the Analyst HUD

Open Library or the command palette above the Analyst HUD and press Escape. Offline Chromium on 7e483b48 closed both layers. Tab also moved into the covered HUD from Library, the palette, Settings and the setup wizard. Keep keyboard control with the foreground dialog and return it to the HUD when the dialog closes.

Status: MONITOR
Evidence: [#2149](https://github.com/bradleybond512/crystal-ball/pull/2149) checks consumed Escape events and Tab handling under foreground dialogs.
Exit condition: On a signed Mac, open the palette and Library above the HUD. Verify Tab stays in the front dialog and Escape closes one layer at a time. Check reverse navigation, Settings, setup and VoiceOver.
Review after: 2026-12-28

### UX-107 — Keep globe layers and Auto-Follow reachable outside 4D

Keep the time controls above the layer bar and allow native scrolling without moving the camera. Preserve compact Auto-Follow controls and 4D behavior.

### UX-190 — Keep panel methodology disclosures in sync

Opening Air Quality help and then Fires help leaves both explanations open. Close the previous explanation and expose each button’s target and expanded state to assistive technology.

Status: MONITOR
Evidence: [Candidate #2108](https://github.com/bradleybond512/crystal-ball/pull/2108) adds bounded synthetic coverage for switching disclosures, outside dismissal, and replacement of panels with the same ID. Hosted checks and native VoiceOver acceptance are unverified.
Exit condition: In the identified installed macOS build with VoiceOver, open the Air Quality methodology disclosure, activate the Fires disclosure with Enter, and confirm that only the newer explanation is open and both buttons announce the matching expanded states. Click outside and confirm the active disclosure collapses; reopen a panel and confirm its button points to its own explanation.
Review after: 2026-12-27

### UX-193 — Keep empty hub lists free of stale stories

Retire pending hub results when the latest activity list is empty. Keep the empty message, zero count and panel health consistent when the panel becomes visible again.

Status: MONITOR
Evidence: [#2123](https://github.com/bradleybond512/crystal-ball/pull/2123) covers pending stories, empty states and recovery with synthetic fixtures. Packaged macOS acceptance remains open.
Exit condition: In the identified installed macOS build, populate each hub panel from synthetic data while hidden, clear the list, then reveal the panel and wait through the update timer. Verify the empty message, zero count, matching panel diagnostics and no old links. Restore the identical list and confirm a map action fires exactly once.
Review after: 2026-12-27

### UX-191 — Preserve keyboard focus when summary controls disappear

Keep keyboard users in the same panel when Stop becomes Close. Return focus to the summary button when dismissing the result, unless focus already moved elsewhere.

Status: MONITOR
Evidence: [#2109](https://github.com/bradleybond512/crystal-ball/pull/2109) covers Stop, Close, empty streams, fallback results and stale controls.
Exit condition: In a signed Mac build with VoiceOver and synthetic summaries, verify focus from Stop to Close and back to the launcher. Check empty streams, fallback results and unrelated focus.
Review after: 2026-12-28

### UX-194 — Keep Tech Readiness progress from replacing errors

Keep an empty or failed ranking result visible after the panel becomes active again. Loading progress must not count as fresh rankings.

### UX-195 — Keep partial market quotes from interrupting other panels

Show usable stock and commodity prices including zero, render missing changes neutrally and preserve error states when prices are unavailable. Confirm sector and commodity updates still run with synthetic quotes. This standard UI repair leaves provider data, caches and analysis unchanged.

### UX-196 — Keep stale sector readings out of the heatmap

Retire queued sector cells on errors, including direct rate-limit messages, and accept only finite changes while retaining zero. Verify delayed display, focus-independent recovery and freshness with synthetic sectors. Keep provider requests, credential gates and other panels unchanged.

### UX-197 — Keep sector names stable across the first refresh

Use configured names for known sector symbols when the heatmap starts from cached data. Preserve unknown labels, values and order. Compare initial and refreshed display with offline fixtures. This standard UI repair leaves acquisition, storage and analysis unchanged.

### UX-198 — Make sector labels and percentages readable in light mode

Keep heatmap text at 4.5 to 1 contrast or better across Classic and Home, preserving the dark theme and the distinction between gains and losses. Verify rendered colors with an offline browser fixture. No changes to market data, layout or global theme colors.

## Progress Tracker

Update the row in the same PR that does the work.

### Repair 11 local source addendum — 2026-10-18

Historical checkpoint (2026-10-18): bounded local implementation, with source
validation, publication and packaged acceptance pending at that time. The
numbered repair queue authorizes this single item to cover the UX-001/UX-002
presentation seams together and takes precedence over this document's default
one-UX-task grouping.

Current qualification checkpoint (2026-11-08): existing published Draft #1821
is reconciled with main `1fefd27f`, preserving #1822 Diagnostics ownership and
the #1816 browser/CI coverage. Local qualification passed all 55 selected suites,
the named aggregate, unchanged bundle limits, serial eight-case Home browser
coverage and full ESLint baseline comparison. Earlier concurrent browser failures
and the unchanged serial pass are retained separately in private evidence; no
timeout or assertion was weakened. Bradley authorized protected merge, but
fresh exact-source Sonnet review and hosted checks still govern delivery.
Packaged/native shortcuts, VoiceOver, live-provider and installed/offline
acceptance remain open; source/browser evidence is not packaged acceptance.

The current shell already shares posture hydration and subscription for contextual
Deck guidance; the historical zero-reference finding above describes an earlier
surface. Repair 11 adds a fourth render-only posture band, the exact existing
outlook recommendation, and evidence navigation to the existing Storm Posture
panel. Explicit Commit uses the existing plan action with scoped click ownership.
Modeled/last-known wording separates recorded weather age from unknown source age
and coverage in other domains. It introduces no engine, contributor, refresh loop,
source-freshness promotion, stale-action policy or emergency-action precedence.

UX-000 remains MONITOR with packaged acceptance outstanding. UX-001's dependency
remains unresolved; the rows below are unchanged and are not marked complete by
local source work. Qualified browser controls, bundle budget and source gates
do not establish native keyboard delivery, VoiceOver or packaged behavior.

| Task | Title | Status | PR |
|---|---|---|---|
| UX-000 | Zero-key first-run contract | MONITOR | [#2045](https://github.com/bradleybond512/crystal-ball/pull/2045) keeps focused cards current. Packaged verification pending. #1660; [failed packaged test](https://github.com/bradleybond512/crystal-ball/issues/1725); Home #1726; request errors #1728; basic map #1729; [validation](validation/PR-1729-LOCAL-BASEMAP.md) |
| UX-001 | Posture band on Home Shell | NOT STARTED | — |
| UX-002 | Best move + commit on band | NOT STARTED | — |
| UX-003 | Emergency readiness surface | DONE | #1670 |
| UX-004 | Contextual panel reveal | DONE | #1673 |
| UX-005 | Stable identity + personal lens | MONITOR — HIGH ASSURANCE | [Design proposal #2011](https://github.com/bradleybond512/crystal-ball/pull/2011). Production blocked pending design approval, merge and separate implementation approval. |
| UX-006 | Fix stale panel count in CLAUDE.md | DONE | #1659 |
| UX-007 | Truthful Lifelines discovery | DONE | #1669 |
| UX-008 | Observable Lifelines prewarm | DONE | #1676 |
| UX-009 | Emergency Pack v2 | DONE | #1678 |
| UX-010 | Current-location Lifelines | DONE | #1684 |
| UX-011 | Hazard/closure exposure | DONE | #1688 |
| UX-012 | Outage coverage + telemetry | DONE | #1683 |
| UX-013 | Hotel operational evidence | DONE | #1699 |
| UX-014 | Fuel operational evidence | MONITOR — HIGH ASSURANCE | [Candidate #1918](https://github.com/bradleybond512/crystal-ball/pull/1918); [documentation-only qualification checkpoint](plans/2026-11-19-ux014-fuel-qualification.md); [9,824-station probe and open requirements](validation/UX-014-FUEL-SOURCE-QUALIFICATION.md). Historical November 19 checkpoint; provider implementation unapproved and operational acceptance remains open. |
| UX-015 | New outage provider integration | MONITOR — HIGH ASSURANCE | [Candidate #1919](https://github.com/bradleybond512/crystal-ball/pull/1919); [approved design](plans/2026-11-19-ux015-ukpn-design.md); [historical QA](validation/UX-015-UKPN-REGIONAL-REPORTS.md). Fresh review and hosted checks required. November 28 live probe accepted 11 of 53 records with coherent metadata; sustained-feed and installed acceptance remain open. Review after: 2026-11-29. |
| UX-016 | Timeline controller + cursor wiring | MONITOR — HIGH ASSURANCE | [Candidate #1922](https://github.com/bradleybond512/crystal-ball/pull/1922); [bounded design](plans/2026-11-25-ux016-timeline-design.md) and [current integration](validation/UX-016-SAFE-INTEGRATION.md). Full timeline/opacity/arrival and installed acceptance remain open; exit condition above, review after 2026-11-29. |
| UX-017 | Complete Mac main-sync toolchain repair | DONE | #1693 |
| UX-018 | Timely authoritative forecast resolution | MONITOR — HIGH ASSURANCE | [Local evidence](validation/UX-018-RESOLVER-RUNS.md) · [Draft #1853](https://github.com/bradleybond512/crystal-ball/pull/1853) |
| UX-019 | Safe forecast algorithm recalibration | NOT STARTED — HIGH ASSURANCE | — |
| UX-020 | Entity and analog evidence growth | NOT STARTED | — |
| UX-021 | Optional-feed classification and recovery | WAITING | #1692 |
| UX-022 | Truthful desktop-local OpenAQ sampling | DONE | #1677 |
| UX-023 | Truthful automatic Little Snitch local feed | DONE | #1685 |
| UX-024 | Persistent pane review trail | DONE | #1689 |
| UX-026 | Location + saved-place impact in alert digests | MONITOR | #1704 |
| UX-027 | Evidence-scoped Home reassurance | DONE | #1707 |
| UX-031 | Reliable system appearance lifecycle | MONITOR | #1720 |
| UX-032 | Settings keyboard containment | MONITOR | #1723 |
| UX-033 | Keep content reachable during stacked warnings | MONITOR | #1839 — bounded cap and Chromium geometry validated; installed macOS/WebKit acceptance remains open. |
| UX-034 | Assign ownership of top-of-window surfaces | MONITOR | #1730, #1861; candidate #1946. [Candidate #2061](https://github.com/bradleybond512/crystal-ball/pull/2061) changes the desktop rail origin and reserved width. Offline Chromium fixtures cover Entity Heat, Related, the warning shelf, SummaryStrip and Just In in LTR and RTL. Native macOS/WebKit acceptance remains open. |
| UX-035 | Gate background panel work by actual need | MONITOR — HIGH ASSURANCE | #1859 merged; bounded two-panel slice validated ([QA](validation/UX-035-HIDDEN-PRESENTATION.md)). Native background and broader acceptance remain open; installation/release/deployment paused. |
| UX-036 | Spread refresh work and honor battery policy | MONITOR — HIGH ASSURANCE | [Candidate #1912](https://github.com/bradleybond512/crystal-ball/pull/1912); [approved fixture-only design](plans/2026-11-16-ux036-scheduling-evidence-design.md) and [evidence](validation/UX-036-SCHEDULING-EVIDENCE.md). Reviewed scheduler/battery fixtures preserve production timing. Full runtime staggering, live power/cost, browser/WebKit and packaged warning-latency acceptance remain open; review after 2026-11-29. Fresh reviews and hosted checks remain required. |
| UX-037 | Prevent new unowned stacking levels | MONITOR — HIGH ASSURANCE | Candidate #1923; 213 declarations, lexical repair plus final CLI/CSSOM corrections; 295 scanner tests and detecting mutations passed; candidate #1933 bounded replay/palette visibility follow-up qualified locally: 20 browser / 114 interaction tests, detecting mutations and full gate ([runtime QA](validation/UX-037-RUNTIME-VISIBILITY-NOV29.md)); full behavior/installed acceptance open; review 2026-12-14 ([QA](validation/UX-037-FINAL-REPAIR-NOV28.md)). |
| UX-038 | Constrain video-channel link construction | DONE — HIGH ASSURANCE | PR #1840 — two fixed-origin error links; 12 behavioral/helper tests, 46 HLS regressions, five clean-tree mutations and full validation ([QA](validation/UX-038-LINK-SAFETY.md)). |
| UX-040 | Expose unavailable and stale feed outcomes | MONITOR — HIGH ASSURANCE | Candidate #1994 separates UN coverage from retrieval age. #1991 separates Amtrak alerts from history. Prior #1841 and #1888. Live and broader acceptance open. |
| UX-042 | Construct panels when needed without losing coverage | MONITOR | #1714 |
| UX-043 | Reduce repeated alert subscriber scans | MONITOR | [Candidate #1914](https://github.com/bradleybond512/crystal-ball/pull/1914) — one correlation-feedback lookup per delivery; [validation](validation/UX-043-CORRELATION-SUBSCRIBER.md). Full subscriber-contract and app-wide fan-out acceptance remain open. Review after 2026-11-29. |
| UX-044 | Announce critical UI changes accessibly | MONITOR | [Evidence](validation/UX-044-CRITICAL-ANNOUNCEMENTS.md) · [Draft #1854](https://github.com/bradleybond512/crystal-ball/pull/1854) |
| UX-045 | Keep advisories from suppressing warnings | DONE | #1733 |
| UX-046 | Preserve alert priorities at capacity | DONE — HIGH ASSURANCE | #1734 |
| UX-047 | Keep national weather warnings current | MONITOR — HIGH ASSURANCE | #1844 candidate evidence; [local validation](validation/UX-047-NATIONAL-WARNINGS.md) and [historical isolated native receipts](validation/UX-047-FALLBACK-PORTS.md). Integrated packaged acceptance remains open; installation/release/deployment paused. |
| UX-048 | Restore verified GDACS ingestion | DONE — HIGH ASSURANCE | #1740 — approved five-feed repair; [validation](validation/UX-048-GDACS.md) and [alert burst performance evidence](validation/UX-048-PERFORMANCE.md); final review/CI govern delivery |
| UX-049 | Distinguish quiet sensors from missing observations | DONE — HIGH ASSURANCE | #1845 — [Evidence and verified scope](validation/UX-049-THREAT-COVERAGE.md) |
| UX-050 | Make Ghost Mode suppression unmistakable | MONITOR — HIGH ASSURANCE | #1846 candidate evidence — [Verification and coverage](validation/UX-050-GHOST-MODE.md). Final integrated packaged acceptance remains open; installation/release/deployment paused. |
| UX-051 | Align RSS request budgets across boundaries | MONITOR — HIGH ASSURANCE | [Candidate #1915](https://github.com/bradleybond512/crystal-ball/pull/1915); [approved design](plans/2026-11-17-ux051-rss-total-budget-design.md); [historical fixture evidence](validation/UX-051-RSS-REQUEST-BUDGET.md). Fresh independent review and hosted checks required; live-network and installed-runtime acceptance remain open. Review after: 2026-11-29. |
| UX-052 | Restrain derived alert interruptions | MONITOR — HIGH ASSURANCE | #1847 candidate evidence; [validation and integration evidence](validation/UX-052-DERIVED-ALERTS.md). Final integrated packaged acceptance open; installation/release/deployment paused. |
| UX-053 | Finish boot without awaiting all data sources | MONITOR — HIGH ASSURANCE | #1848 candidate evidence; [startup timings, tests and integration](validation/UX-053-BOOT-READINESS.md). Final integrated packaged acceptance open; installation/release/deployment paused. |
| UX-054 | Cover subproject dependencies in security checks | DONE — HIGH ASSURANCE | #1849; [audit coverage and evidence](validation/UX-054-DEPENDENCY-AUDIT.md). Six npm locks covered; high-severity marketing fixes verified. External MCP pins remain separate. |
| UX-055 | Surface stale credential validation honestly | DONE — HIGH ASSURANCE | [Evidence](validation/UX-055-CREDENTIAL-VALIDATION.md) · [Candidate #1851](https://github.com/bradleybond512/crystal-ball/pull/1851) |
| UX-136 | Show hourly patterns for the selected domain | DONE | [#2044](https://github.com/bradleybond512/crystal-ball/pull/2044) checks 24 hourly values, focus and teardown. |
| UX-056 | Bound retained storage without losing user evidence | MONITOR — HIGH ASSURANCE | [Candidate #1916](https://github.com/bradleybond512/crystal-ball/pull/1916); [November 28 reconciliation](validation/UX-056-SAFE-MERGE-RECONCILIATION.md). Fixture-only measurement contract; live baseline, ownership classification and full acceptance remain open. No profile reads, cleanup or storage writes. Fresh reviews, hosted CI and protected merge pending. |
| UX-057 | Persist panel state only when it changes | MONITOR — HIGH ASSURANCE | [Candidate #1917](https://github.com/bradleybond512/crystal-ball/pull/1917); [six-writer evidence](validation/UX-057-TIMER-PERSISTENCE.md). Fixture-only characterization preserves production behavior; TV storage recovery, cognition teardown and full integrated acceptance remain open. Review after 2026-11-29; fresh reviews and hosted checks required. |
| UX-058 | Account for deferred and updated warnings | MONITOR — HIGH ASSURANCE | [Evidence](validation/UX-058-DEFERRED-WARNINGS.md) · [Draft #1852](https://github.com/bradleybond512/crystal-ball/pull/1852) |
| UX-135 | Identify the station behind each tide table | DONE | [#2043](https://github.com/bradleybond512/crystal-ball/pull/2043) checks station attribution, clearing and recovery. |
| UX-059 | Retain active alerts using authoritative lifecycle evidence | DONE | #1739; [evidence](validation/UX-059-RETENTION.md); ACC-509 integration hold |
| UX-060 | Preserve onboarding keyboard ownership against proactive digest | DONE | #1735 |
| UX-061 | Truthful, restrained map presentation | DONE | #1802; [bounded evidence](validation/MAP-CLARITY-CLEANUP.md); native acceptance recorded separately |
| UX-134 | Keep dependency lists aligned with the selected source | DONE | [#2042](https://github.com/bradleybond512/crystal-ball/pull/2042) checks repeated selections, paths, focus and teardown. |
| UX-062 | Label forecasts that trail their baseline | MONITOR — HIGH ASSURANCE | [Candidate #1886](https://github.com/bradleybond512/crystal-ball/pull/1886); approved bounded Unverified labels; [original QA](validation/UX-062-UNVERIFIED-FORECAST-LABELS.md) and [current integration](validation/UX-062-SAFE-INTEGRATION.md). Full matched-baseline comparison, freshness and installed acceptance remain open; exit condition above, review after 2026-11-29. Safe protected integration is authorized; fresh review and required checks remain gates. |
| UX-063 | Evaluate bounded CI Sonnet review | DONE — HIGH ASSURANCE | [Candidate #1890](https://github.com/bradleybond512/crystal-ball/pull/1890); [retained-path decision](validation/UX-063-REVIEW-PATH-DECISION.md) and [current reconciliation](validation/UX-063-SAFE-MERGE.md). Documentation-only evaluation; no new CI implementation. Exact-tip review and hosted acceptance remain required. |
| UX-133 | Restore National Debt sorting | DONE | [#2041](https://github.com/bradleybond512/crystal-ball/pull/2041) checks sorting, focus and freshness with offline fixtures. |
| UX-065 | Round 4 checkpoint and remaining security drafts | DONE | [Candidate #1899](https://github.com/bradleybond512/crystal-ball/pull/1899); [dated reconciliation checkpoint](SECURITY_SCAN_ROUND_4_FOR_CODEX.md) and [current integration](validation/UX-065-SAFE-MERGE.md). Documentation checkpoint only; underlying security holds remain open. Fresh exact-tip review and hosted checks remain required. |
| UX-066 | Dependabot backlog in reviewed batches | MONITOR | [Merged #1902](https://github.com/bradleybond512/crystal-ball/pull/1902) at `6869676878`; all 16 latest hosted workflows passed before protected closeout. [Evidence](validation/UX-066-SECURITY-INTEGRATION.md). Full backlog remains open; the separately owned dependency workflow stays untouched. Public releases, deployment and cleanup remain held. |
| UX-132 | Restore geographic and technology hub actions | DONE | [#2040](https://github.com/bradleybond512/crystal-ball/pull/2040) checks both panels across redraws and identical deliveries. |
| UX-067 | Green release-integrity signal on main | DONE | #1957 records #1898 and [strict main run](https://github.com/bradleybond512/crystal-ball/actions/runs/49418204604) on aba3c18e85. Release acceptance remains separate. |
| UX-068 | Inventory branches and worktrees before cleanup | MONITOR — HIGH ASSURANCE | [Candidate #1924](https://github.com/bradleybond512/crystal-ball/pull/1924); [validation](validation/UX-068-WORKTREE-INVENTORY.md). Bounded offline evidence only; ownership, independent recovery, status/patch coverage and separately approved cleanup remain open. Destructive cleanup stays held. Review after 2026-11-29; fresh reviews and hosted checks required. |
| UX-124 | Discard outdated news enrichment | DONE | [#2035](https://github.com/bradleybond512/crystal-ball/pull/2035) covers superseded clustering and sentiment, disabled sources and panel replacement. |
| UX-080 | Keep the Related strip clear of Entity Heat | MONITOR | Candidate #1952; [browser and mutation validation](validation/UX-080-RELATED-RAILS.md). Installed acceptance remains open. |
| UX-131 | Restore UCDP category and map clicks | DONE | [#2039](https://github.com/bradleybond512/crystal-ball/pull/2039) tests first render, category changes and repeated deliveries. |
| UX-155 | Keep the Setup Wizard visible above Settings | DONE | [#2068](https://github.com/bradleybond512/crystal-ball/pull/2068) checks keyboard and pointer access above Settings. |
| UX-165 | Keep panel actions clear of the Home header | MONITOR | [Merged #2118](https://github.com/bradleybond512/crystal-ball/pull/2118) contains the measured-header fix and a Chromium regression for both panel actions after viewport resizing. Installed macOS acceptance remains open. |
| UX-183 | Keep Map features reachable in right-to-left layouts | MONITOR | [#2125](https://github.com/bradleybond512/crystal-ball/pull/2125) verifies pointer and focus behavior in offline Chromium; signed Mac acceptance is open. |
| UX-149 | Keep RTL desktop navigation clickable under warnings | MONITOR | [#2062](https://github.com/bradleybond512/crystal-ball/pull/2062) checks warning placement in both directions with the sidebar expanded and collapsed. |
| UX-150 | Restore visible desktop Search, Theme and TV controls | MONITOR | [#2063](https://github.com/bradleybond512/crystal-ball/pull/2063) exercises Search, Theme and Happy TV through visible controls. |
| UX-152 | Return focus to a visible control after exiting Ghost Mode | MONITOR | [#2065](https://github.com/bradleybond512/crystal-ball/pull/2065) checks collapsed desktop exit focus, toolbar fallback and held keys after focus transfers. |
| UX-151 | Keep keyboard focus out of the collapsed sidebar | MONITOR | [#2064](https://github.com/bradleybond512/crystal-ball/pull/2064) checks keyboard focus, session restore, Settings dismissal after collapse, toggling and teardown. |
| UX-153 | Keep Escape and numbered shortcuts inside palette results | MONITOR | [#2066](https://github.com/bradleybond512/crystal-ball/pull/2066) checks Escape and numbered shortcuts from results and Retry. |
| UX-156 | Return keyboard focus to Help after canceling the palette | MONITOR | [#2069](https://github.com/bradleybond512/crystal-ball/pull/2069) checks cancellation, command execution and teardown with Help open. |
| UX-158 | Pause globe shortcuts while Help is open | MONITOR | [#2075](https://github.com/bradleybond512/crystal-ball/pull/2075) suspends globe view shortcuts while Help is visible. Separate camera movement handlers stay unchanged. |
| UX-164 | Keep keyboard focus with panels opened from the Library | MONITOR | [#2078](https://github.com/bradleybond512/crystal-ball/pull/2078) focuses the named panel frame and returns to the Home Library button on dismissal. |
| UX-166 | Keep dossier actions reachable below the Home header | MONITOR | [#2080](https://github.com/bradleybond512/crystal-ball/pull/2080) clears the Home header, keeps compact controls reachable and resets drawer scroll on open. |
| UX-167 | Keep keyboard focus with the briefing dossier | MONITOR | [#2081](https://github.com/bradleybond512/crystal-ball/pull/2081) focuses the open drawer and restores the matching briefing row after a refresh. |
| UX-168 | Preserve briefing keyboard activation through refresh | MONITOR | [#2082](https://github.com/bradleybond512/crystal-ball/pull/2082) keeps the unique focused button attached while updating both the row and its surroundings. |
| UX-069 | Auto-PR workflow warning | DONE | #1925 and [hosted acceptance](validation/UX-069-HOSTED-ACCEPTANCE.md) in #1962. Two draft pushes preserved explicit publication and protected closeout. |
| UX-070 | Design dependency and scheduled test coverage | MONITOR — HIGH ASSURANCE | [Merged #1903](https://github.com/bradleybond512/crystal-ball/pull/1903). [Seven scheduled jobs](https://github.com/bradleybond512/crystal-ball/actions/runs/48355993531) and [mixed selection](https://github.com/bradleybond512/crystal-ball/actions/runs/49058070654) passed at the revisions above. [December 16 full sweep](https://github.com/bradleybond512/crystal-ball/actions/runs/49782046207) passed. [Evidence update #1969](https://github.com/bradleybond512/crystal-ball/pull/1969). Broader browser scheduling remains open. |
| UX-129 | Hide the Classic map legend when its layer is off | DONE | [#2038](https://github.com/bradleybond512/crystal-ball/pull/2038) checks the layer switch and Home suppression. |
| UX-071 | Design safe Rust tests and Clippy CI | MONITOR — HIGH ASSURANCE | [Merged #1904](https://github.com/bradleybond512/crystal-ball/pull/1904) and [hosted native checks](https://github.com/bradleybond512/crystal-ball/actions/runs/49676971246/attempts/2) verified at their respective revisions. [Evidence update #1966](https://github.com/bradleybond512/crystal-ball/pull/1966). Exact-main installed acceptance remains open. |
| UX-072 | Local user-data backup and restore | MONITOR — HIGH ASSURANCE | [Candidate #1911](https://github.com/bradleybond512/crystal-ball/pull/1911); [November 28 reconciliation](validation/UX-072-SAFE-MERGE-RECONCILIATION.md). Bounded encrypted fixture format and read-only restore preview only; full backup/restore remains open. Fresh reviews, hosted acceptance and protected merge pending; no live storage, credential or profile access. |
| UX-073 | Scope cohesive module extractions | MONITOR — HIGH ASSURANCE | Candidate #1926; reviewed atlas extraction; current-main paired fixture pixels/browser/bundle checks passed; installed acceptance remains open; review 2026-11-29 ([QA](validation/UX-073-DELIVERY-NOV28.md)). |
| UX-126 | Keep Fires and Air Quality help readable | DONE | [#2037](https://github.com/bradleybond512/crystal-ball/pull/2037) checks dashboard and Home help text, contrast and dismissal. |
| UX-074 | Release SBOMs | MONITOR — HIGH ASSURANCE | [Candidate #1927](https://github.com/bradleybond512/crystal-ball/pull/1927); [historical inventory evidence](validation/UX-074-SBOM-PAYLOAD-INVENTORY.md); [current reconciliation](validation/UX-074-SAFE-MERGE.md). Documentation checkpoint only: fifteen source-declared combinations, all shipped coverage unverified; full UX-074 remains open. Protected merge and local Mac install now authorized; public release, deployment and destructive cleanup remain held. |
| UX-075 | Remove unsupported lightning tooltip measurement | DONE | #1887; late claim after implementation `95d5f64167fb`. At the pre-merge source checkpoint, final exact-tip validation, independent review and hosted gates remain required before merge. No browser/native acceptance claimed. |
| UX-076 | Preserve failed iMessage setup drafts | MONITOR | [Merged #1900](https://github.com/bradleybond512/crystal-ball/pull/1900); [bounded design](plans/2026-11-10-ux076-imessage-draft-recovery.md). Source merged November 14; separately scoped packaged acceptance remains open. |
| UX-125 | Show extreme climate anomalies first | DONE | [#2036](https://github.com/bradleybond512/crystal-ball/pull/2036) verifies stable severity order, refresh and preservation of source order. |
| UX-193 | Keep empty hub lists free of stale stories | MONITOR | [#2123](https://github.com/bradleybond512/crystal-ball/pull/2123) covers stale content retirement and recovery with synthetic fixtures. Packaged macOS acceptance remains open. |
| UX-077 | Reopen the globe with one activation after exit | DONE | [Draft #1932](https://github.com/bradleybond512/crystal-ball/pull/1932); [bounded design](plans/2026-11-29-ux077-globe-reentry.md). Claimed before implementation; [qualification evidence](validation/UX-077-GLOBE-REENTRY.md): Repair12 117/0, complete globe browser 10/0 twice, detecting mutation 5/0 → 4/1, integrated typechecks/build/bundle passed. Independent Sol review found no blockers. Source/browser scope complete; exact-tip Sonnet verdict and protected closeout required before merge. Native acceptance not claimed. |
| UX-078 | Apply globe display scaling once | MONITOR | [Draft #1941](https://github.com/bradleybond512/crystal-ball/pull/1941) fixes the Home/globe handoff and review shelf. [Stage A validation](validation/UX-078-GLOBE-HANDOFF.md) records ten native entries, 3–253 ms pixel reads, and 5.3–7.4 s timer gaps overlapping UI automation; quiet 60-second Home and globe controls had zero gaps. Earlier scaling and diagnostics work is merged. First-visible-imagery latency, native resize and VoiceOver acceptance remain open. |
| UX-079 | Make Entity Heat filters keyboard operable | MONITOR | Candidate #1950; [browser and mutation validation](validation/UX-079-ENTITY-HEAT-KEYBOARD.md). Installed acceptance is open. |
| UX-081 | Open the sole Library search result with Enter | MONITOR | [Candidate #1953](https://github.com/bradleybond512/crystal-ball/pull/1953): local Chromium/WebKit shortcut proof; protected checks, merge and installed macOS acceptance pending. |
| UX-082 | Deliver results to the ACAPS Crisis Index | DONE | [#1997](https://github.com/bradleybond512/crystal-ball/pull/1997) covers populated, empty and rejected loads, recovery and absent panels in `startup-acquisition.test.mts`. |
| UX-127 | Keep delayed headlines from replacing newer news states | MONITOR | [Candidate #2106](https://github.com/bradleybond512/crystal-ball/pull/2106) has focused synthetic regression evidence; hosted checks and packaged macOS acceptance remain open. |
| UX-128 | Reject stale saved places in the command palette | MONITOR | [Candidate #2099](https://github.com/bradleybond512/crystal-ball/pull/2099) covers stale results and fresh activation. Signed Mac and VoiceOver checks remain open. |
| UX-185 | Keep desktop playback controls reachable | MONITOR | [#2101](https://github.com/bradleybond512/crystal-ball/pull/2101) covers the status bar, map controls, scrolling and warnings in both directions and sidebar states. Signed Mac verification remains open. |
| UX-186 | Keep keyboard focus on playback dots | MONITOR | [#2102](https://github.com/bradleybond512/crystal-ball/pull/2102) covers keyboard selection, automatic advancement, sparse dots, Live and held Enter. |
| UX-187 | Identify historical playback in the desktop toolbar | MONITOR | [#2103](https://github.com/bradleybond512/crystal-ball/pull/2103) covers visible and accessible status on selection, collapse and return to Live in English, Russian and Arabic. Signed Mac verification remains open. |
| UX-188 | Keep playback aligned with the selected time | MONITOR | [#2104](https://github.com/bradleybond512/crystal-ball/pull/2104) covers exact-time refresh, late responses, unavailable snapshots and explicit recovery. |
| UX-189 | Explain why news can update during playback | MONITOR | [#2105](https://github.com/bradleybond512/crystal-ball/pull/2105) covers the source timeout, loading and error preservation, updates and localized disclosure through Live and Close. [#2173](https://github.com/bradleybond512/crystal-ball/pull/2173) keeps focused headlines clear of the resize handle when the compact heading wraps. |
| UX-123 | Prevent the palette from running an obsolete search result | DONE | [#2034](https://github.com/bradleybond512/crystal-ball/pull/2034) covers immediate keyboard actions, stale clicks, composition and reopening. |
| UX-083 | Make Markets scrollable by keyboard | DONE | [#2001](https://github.com/bradleybond512/crystal-ball/pull/2001) verified Tab entry and exit, scrolling, focus retention and the axe scroll check in Chromium and WebKit with synthetic quotes. |
| UX-084 | Keep Lifelines evidence expiry updates on time | DONE | [#2002](https://github.com/bradleybond512/crystal-ball/pull/2002) covers early and late timers, evidence priority, replacement and private repaint. |
| UX-085 | Refresh Emergency Readiness at expiry | DONE | [#2003](https://github.com/bradleybond512/crystal-ball/pull/2003) covers receipt expiry at projection, timer crossings, late wakes, foreground recovery, replacement and cleanup. |
| UX-160 | Keep keyboard focus inside the Library | MONITOR | [Candidate #2130](https://github.com/bradleybond512/crystal-ball/pull/2130) tests offline traversal and redraw focus; packaged macOS and full Help/palette integration remain open. |
| UX-169 | Choose a Home panel with the keyboard | MONITOR | [Candidate #2128](https://github.com/bradleybond512/crystal-ball/pull/2128) verifies synthetic keyboard and pointer selection, dismissal and focus behavior. Signed macOS acceptance remains open. |
| UX-170 | Keep keyboard focus after Deck edits | MONITOR | [#2084](https://github.com/bradleybond512/crystal-ball/pull/2084) retains the active move control, focuses a title after removal and skips unchanged writes. Signed Mac and VoiceOver verification remain open. |
| UX-184 | Keep Home dossier navigation on the requested situation | MONITOR | [#2100](https://github.com/bradleybond512/crystal-ball/pull/2100) ignores expired targets and retains exact matches and open-active requests. |
| UX-122 | Restore displacement tabs and country map actions | DONE | [#2033](https://github.com/bradleybond512/crystal-ball/pull/2033) covers deferred and repeated renders, keyboard actions and missing coordinates. |
| UX-141 | Keep typing and application zoom shortcuts out of globe zoom | MONITOR | [#2120](https://github.com/bradleybond512/crystal-ball/pull/2120) checks editors, composition, canceled keys, modifiers and repeat zoom. Installed macOS acceptance remains open. |
| UX-086 | Validate article links in intelligence panels | DONE | [#2004](https://github.com/bradleybond512/crystal-ball/pull/2004) covers safe article links and plain-text fallbacks in web and desktop modes. |
| UX-087 | Restore delivery to seven intelligence panels | DONE | [#2005](https://github.com/bradleybond512/crystal-ball/pull/2005) covers all seven registered panel adapters, failure, recovery and web, desktop and degraded ReliefWeb responses. |
| UX-088 | Keep Finance headlines independent from quotes | DONE | [#2006](https://github.com/bradleybond512/crystal-ball/pull/2006) verifies six distinct mounted panels, localization, independent quote and news health, missing quotes and teardown. |
| UX-118 | Count enabled sources from the current catalog | DONE | [#2032](https://github.com/bradleybond512/crystal-ball/pull/2032) covers stale preferences, empty catalogs, filtered bulk changes and individual selections. |
| UX-121 | Show each source once per region in Settings | MONITOR | [#2071](https://github.com/bradleybond512/crystal-ball/pull/2071) checks regional rows, search and bulk selection with shared source names. |
| UX-120 | Keep Settings filters focused and visible during selection | MONITOR | [#2072](https://github.com/bradleybond512/crystal-ball/pull/2072) checks filter selection, keyboard focus and search resets. |
| UX-119 | Make individual panel and source controls keyboard accessible | MONITOR | [#2073](https://github.com/bradleybond512/crystal-ball/pull/2073) checks individual toggles, directional navigation and focus recovery. |
| UX-157 | Refresh panel selections when returning to Settings | MONITOR | [#2074](https://github.com/bradleybond512/crystal-ball/pull/2074) refreshes hidden panel choices once on return, keeping search and bulk actions aligned. |
| UX-162 | Keep disabled sources in sync across windows | MONITOR | [#2077](https://github.com/bradleybond512/crystal-ball/pull/2077) updates source choices after another window changes preferences and skips unchanged bulk writes. |
| UX-192 | Make Settings switches identifiable | MONITOR | [#2110](https://github.com/bradleybond512/crystal-ball/pull/2110) covers accessible names, descriptions, visible keyboard focus and Space activation. |
| UX-089 | Release the status panel on workspace teardown | DONE | [#2007](https://github.com/bradleybond512/crystal-ball/pull/2007) verifies single disposal, stale callback isolation, partial setup, shared ticker lifetime and Settings focus. |
| UX-090 | Stop updating saved places in destroyed Settings panels | DONE | [#2008](https://github.com/bradleybond512/crystal-ball/pull/2008) verifies detached Places stops updating, other subscribers remain live and replacement focus and open state survive repeated teardown. |
| UX-140 | Handle each globe wheel event once | MONITOR | [#2050](https://github.com/bradleybond512/crystal-ball/pull/2050) checks simulated wheel ownership, scrollable controls, cancellation and zoom limits. Native Mac input verification remains open. |
| UX-091 | Release desktop account refreshes on Settings teardown | DONE | [#2009](https://github.com/bradleybond512/crystal-ball/pull/2009) covers live, detached and replacement Settings, independent disposal, late flag updates, storage failures and the web path. |
| UX-171 | Discard late webcam pins when the globe closes | MONITOR | [#2086](https://github.com/bradleybond512/crystal-ball/pull/2086) covers interrupted layer registration, delayed feeds and replacement pins across teardown and remount. |
| UX-172 | Keep stale wave markers off the globe | MONITOR | [#2087](https://github.com/bradleybond512/crystal-ball/pull/2087) covers delayed snapshots after disable, restart, remount and out-of-order polling. Signed Mac verification remains open. |
| UX-173 | Keep globe startup independent of webcam failures | MONITOR | [#2127](https://github.com/bradleybond512/crystal-ball/pull/2127) covers synthetic startup rejection and isolation after exit or reentry. Native Mac acceptance remains open. |
| UX-117 | Release solar imagery Escape handlers on close | DONE | [#2031](https://github.com/bradleybond512/crystal-ball/pull/2031) covers keyboard, button, backdrop, replacement and panel teardown. |
| UX-144 | Open Settings once from the active workspace | MONITOR | [#2122](https://github.com/bradleybond512/crystal-ball/pull/2122) covers fixture onboarding, desktop routing, simulated iMessage focus and teardown. Installed macOS acceptance remains open. |
| UX-092 | Release the proximity toggle on layout teardown | DONE | [#2010](https://github.com/bradleybond512/crystal-ball/pull/2010) verifies single toggles after rebinding, nested clicks, escaped names, preserved selection and independent subscribers after teardown. |
| UX-148 | Open Settings from the collapsed sidebar toolbar | MONITOR | [#2060](https://github.com/bradleybond512/crystal-ball/pull/2060) checks synthetic click, rebinding and teardown. Native Mac keyboard and focus verification remains open. |
| UX-093 | Restore Tab navigation in 4D mode | DONE | [#2012](https://github.com/bradleybond512/crystal-ball/pull/2012) covers both Tab directions in active 4D and a persistent collapse button with synchronized accessible state. |
| UX-174 | Show displacement markers and routes on zero coordinates | MONITOR | [#2089](https://github.com/bradleybond512/crystal-ball/pull/2089) covers synthetic coordinates, thresholds and route limits. Packaged Mac verification remains open. |
| UX-094 | Keep location search typing out of globe shortcuts | DONE | [#2013](https://github.com/bradleybond512/crystal-ball/pull/2013) isolates search typing from globe and flight commands while preserving Escape, bookmarks outside flight and movement releases. |
| UX-116 | Keep unsupported heatmaps from clearing the globe | DONE | [#2053](https://github.com/bradleybond512/crystal-ball/pull/2053) checks disabled choices, accessible selection and pending data. |
| UX-115 | Apply heatmap opacity without reloading data | DONE | [#2030](https://github.com/bradleybond512/crystal-ball/pull/2030) updates active and pending cells locally and discards superseded responses. |
| UX-175 | Show disabled news feeds accurately in Settings | MONITOR | [#2090](https://github.com/bradleybond512/crystal-ball/pull/2090) tests disabled category and Intel status, enabled-feed isolation, and recovery after re-enabling. Installed macOS acceptance remains open. |
| UX-145 | Toggle keyboard help once per press | MONITOR | [#2057](https://github.com/bradleybond512/crystal-ball/pull/2057) covers both shortcuts offline. Signed Mac verification remains open. |
| UX-095 | Announce the selected 4D zoom interval | DONE | [#2014](https://github.com/bradleybond512/crystal-ball/pull/2014) covers initial selection, clicks, keyboard zoom and retained focus. |
| UX-139 | Run globe letter shortcuts once per press | DONE | [#2049](https://github.com/bradleybond512/crystal-ball/pull/2049) checks editing, modifiers, held keys and flight transitions. |
| UX-096 | Retire location searches when the globe closes | DONE | [#2015](https://github.com/bradleybond512/crystal-ball/pull/2015) covers canceled timers, detached controls and late responses across teardown and remount. |
| UX-097 | Align narrow globe timeline controls with keyboard order | DONE | [#2016](https://github.com/bradleybond512/crystal-ball/pull/2016) covers narrow and wide keyboard order, visible focus and short-screen scrolling. |
| UX-113 | Discard radar frames after globe teardown | DONE | [#2029](https://github.com/bradleybond512/crystal-ball/pull/2029) covers late responses, replacement owners and ordinary cleanup. |
| UX-176 | Read feed and API health without color | MONITOR | [Candidate #2091](https://github.com/bradleybond512/crystal-ball/pull/2091) adds localized text beside decorative dots; prior forced-color evidence was from a browser fixture, and packaged macOS acceptance remains open. |
| UX-098 | Keep globe results tied to the current search | DONE | [#2017](https://github.com/bradleybond512/crystal-ball/pull/2017) covers edits, Escape, repeated queries, stale replies and detached selections within one active search view. |
| UX-142 | Keep desktop globe heatmaps clear of theater hints | DONE | [#2054](https://github.com/bradleybond512/crystal-ball/pull/2054) checks search and hint clearance in both text directions. |
| UX-099 | Keep desktop 4D events clear of playback controls | DONE | [#2018](https://github.com/bradleybond512/crystal-ball/pull/2018) covers desktop weather event selection, collapse and reopening, and restoration of inactive playback layout. |
| UX-177 | Retain keyboard focus while Welcome locates you | MONITOR | [#2092](https://github.com/bradleybond512/crystal-ball/pull/2092) keeps Escape and Tab available and blocks repeated requests while pending. Signed Mac and VoiceOver checks remain open. |
| UX-180 | Require a fresh Enter press on the next Welcome step | MONITOR | [#2126](https://github.com/bradleybond512/crystal-ball/pull/2126) covers synthetic autorepeat and ordinary keyboard input; signed Mac acceptance is open. |
| UX-178 | Keep focus outside a closing Welcome dialog | MONITOR | [#2093](https://github.com/bradleybond512/crystal-ball/pull/2093) discards delayed step changes after completion. |
| UX-179 | Submit Welcome interests just once | MONITOR | [#2094](https://github.com/bradleybond512/crystal-ball/pull/2094) prevents duplicate Continue submissions and an empty dialog. Signed Mac and VoiceOver checks remain open. |
| UX-182 | Open Settings only once from Welcome | MONITOR | [#2097](https://github.com/bradleybond512/crystal-ball/pull/2097) ignores repeat and stale requests during dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-100 | Align the NOW marker with the 4D time scale | DONE | [#2019](https://github.com/bradleybond512/crystal-ball/pull/2019) covers marker alignment, drag mapping and adjacent targets in both text directions. |
| UX-147 | Stabilize the playback slider during dragging | MONITOR | [#2059](https://github.com/bradleybond512/crystal-ball/pull/2059) checks fixed pointer drags from latest and playing states in an offline Chromium fixture; packaged Mac verification remains open. |
| UX-101 | Keep 4D events clickable during refresh | DONE | [#2020](https://github.com/bradleybond512/crystal-ball/pull/2020) covers held clicks during playback and refresh, updated tooltips and retiring replaced events. |
| UX-109 | Hide globe controls that have no effect | DONE | [#2052](https://github.com/bradleybond512/crystal-ball/pull/2052) checks all 37 supported controls, empty sources, saved preferences and remount. |
| UX-111 | Keep globe alerts reachable as conditions change | MONITOR | [#2070](https://github.com/bradleybond512/crystal-ball/pull/2070) checks refresh, reorder, retirement, resizing and scroll ownership. Signed Mac verification remains open. |
| UX-143 | Keep navigation input on the visible map | MONITOR | [#2121](https://github.com/bradleybond512/crystal-ball/pull/2121) covers simulated navigation visibility and input ownership. Installed macOS acceptance remains open. |
| UX-102 | Stop interrupted 4D timeline drags | DONE | [#2021](https://github.com/bradleybond512/crystal-ball/pull/2021) covers release, interrupted drags, repeated starts and listener cleanup on teardown. |
| UX-181 | Preserve Space activation while Entity Heat refreshes | MONITOR | [#2096](https://github.com/bradleybond512/crystal-ball/pull/2096) covers keyboard activation across simulated refreshes; packaged Mac verification remains open. |
| UX-146 | Keep search results clear of 4D playback | MONITOR | [#2058](https://github.com/bradleybond512/crystal-ball/pull/2058) covers offline drags and result selection. Signed Mac verification remains open. |
| UX-103 | Keep 4D controls reachable in small windows | DONE | [#2022](https://github.com/bradleybond512/crystal-ball/pull/2022) covers keyboard and wheel scrolling to weather events, globe zoom, desktop layout and teardown. |
| UX-137 | Keep Fly Mode on one animation loop | DONE | [#2047](https://github.com/bradleybond512/crystal-ball/pull/2047) checks rapid focus changes, stale callbacks, re-entry and teardown with simulated frames. |
| UX-108 | Announce globe layer selections | DONE | [#2027](https://github.com/bradleybond512/crystal-ball/pull/2027) covers visual and accessible selection parity on mount, clicks, keyboard shortcuts and host corrections. |
| UX-104 | Keep Exit and Skip accessible during Auto-Follow | DONE | [#2023](https://github.com/bradleybond512/crystal-ball/pull/2023) covers keyboard focus, native clicks, clock and ticker clearance and reopening in both text directions. |
| UX-138 | Release flight controls when focus changes | MONITOR | [#2048](https://github.com/bradleybond512/crystal-ball/pull/2048) checks simulated focus loss, editing, drag and fresh input. Native Mac verification remains open. |
| UX-105 | Open 4D timeline events with the keyboard | DONE | [#2024](https://github.com/bradleybond512/crystal-ball/pull/2024) covers chronological navigation, bounded Tab stops, visible focus and activation through refresh. |
| UX-106 | Restore keyboard focus after globe searches | DONE | [#2025](https://github.com/bradleybond512/crystal-ball/pull/2025) covers returning to search after keyboard activation while preserving pointer behavior and unrelated focus. |
| UX-203 | Return keyboard focus to Home after dismissing the Analyst HUD | MONITOR | [#2150](https://github.com/bradleybond512/crystal-ball/pull/2150) covers keyboard focus on dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-204 | Keep covered Classic controls out of Home keyboard navigation | MONITOR | [#2151](https://github.com/bradleybond512/crystal-ball/pull/2151) checks web and desktop keyboard traversal. Signed Mac and VoiceOver verification remain open. |
| UX-205 | Search local alerts and active situations from the command palette | MONITOR | [#2152](https://github.com/bradleybond512/crystal-ball/pull/2152) checks local title search and cleanup. Signed Mac and VoiceOver verification remain open. |
| UX-219 | Keep the next keyboard destination after Back in command search | MONITOR | [#2166](https://github.com/bradleybond512/crystal-ball/pull/2166) checks focus after Back and immediate Tab. Signed Mac and VoiceOver checks remain open. |
| UX-220 | Require a fresh Escape for each open Home layer | MONITOR | [#2167](https://github.com/bradleybond512/crystal-ball/pull/2167) checks held Escape across panels, dossiers and Home. Signed Mac and VoiceOver checks remain open. |
| UX-221 | Keep the Home shortcut from switching workspaces behind Help and Welcome | MONITOR | [#2168](https://github.com/bradleybond512/crystal-ball/pull/2168) checks Home shortcut handling in Help and Welcome. Signed Mac and VoiceOver checks remain open. |
| UX-222 | Keep keyboard focus inside Analyst HUD preferences | MONITOR | [#2169](https://github.com/bradleybond512/crystal-ball/pull/2169) checks preferences navigation, focus across redraws and dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-223 | Keep focus in the command palette after search settles | MONITOR | [#2170](https://github.com/bradleybond512/crystal-ball/pull/2170) checks keyboard traversal at both ends of the command palette. Signed Mac and VoiceOver checks remain open. |
| UX-224 | Keep numbered panel shortcuts from moving the grid behind Help | MONITOR | [#2171](https://github.com/bradleybond512/crystal-ball/pull/2171) checks panel shortcuts with Help visible and dismissed. Signed Mac and VoiceOver checks remain open. |
| UX-225 | Return focus to the Home command button after cancellation | MONITOR | [#2172](https://github.com/bradleybond512/crystal-ball/pull/2172) checks return focus after Home command cancellation. Signed Mac and VoiceOver checks remain open. |
| UX-226 | Preserve keyboard focus during sanctions panel refreshes | MONITOR | [#2182](https://github.com/bradleybond512/crystal-ball/pull/2182) covers delayed results, keyboard focus and draft preservation. Signed Mac verification remains open. |
| UX-227 | Keep Analyst HUD navigation behind foreground controls | MONITOR | [#2183](https://github.com/bradleybond512/crystal-ball/pull/2183) checks Enter and arrows above a populated HUD and held Enter after dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-228 | Let Enter close the Analyst HUD without reopening the Home palette | MONITOR | [#2185](https://github.com/bradleybond512/crystal-ball/pull/2185) checks Close activation and held Enter on the Home launcher. Signed Mac and VoiceOver verification remain open. |
| UX-229 | Keep numbered panel shortcuts behind Settings and Welcome | MONITOR | [#2184](https://github.com/bradleybond512/crystal-ball/pull/2184) checks Settings and Welcome shortcuts. Signed Mac and VoiceOver verification remain open. |
| UX-230 | Preserve composition and undo during sanctions search refreshes | MONITOR | [#2186](https://github.com/bradleybond512/crystal-ball/pull/2186) checks native undo and simulated composition across result refreshes. Signed Mac, input method and VoiceOver checks remain open. All three controls passed. |
| UX-231 | Keep a new summary visible when an earlier error expires | MONITOR | [#2187](https://github.com/bradleybond512/crystal-ball/pull/2187) checks retry visibility and error expiry. Signed Mac verification remains open. |
| UX-232 | Keep Library open when Escape repeats after palette dismissal | MONITOR | [#2188](https://github.com/bradleybond512/crystal-ball/pull/2188) checks held and fresh Escape events. Signed Mac and VoiceOver checks remain open. |
| UX-233 | Keep Settings open when Escape repeats after palette dismissal | MONITOR | [#2189](https://github.com/bradleybond512/crystal-ball/pull/2189) checks held and fresh Escape events. Signed Mac and VoiceOver checks remain open. |
| UX-234 | Keep reverse keyboard navigation in Library after palette dismissal | MONITOR | [#2190](https://github.com/bradleybond512/crystal-ball/pull/2190) checks keyboard navigation after palette dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-235 | Keep panel shortcuts from moving the grid behind the Analyst HUD | MONITOR | [#2191](https://github.com/bradleybond512/crystal-ball/pull/2191) checks registered panel navigation while the HUD is visible. Signed Mac and VoiceOver checks remain open. |
| UX-236 | Keep panel shortcuts from moving the grid behind Library | MONITOR | [#2192](https://github.com/bradleybond512/crystal-ball/pull/2192) checks registered panel navigation while Library is visible. Signed Mac and VoiceOver checks remain open. |
| UX-237 | Keep panel shortcuts from moving the grid behind the Saved Place editor | MONITOR | [#2193](https://github.com/bradleybond512/crystal-ball/pull/2193) checks registered panel navigation while the Saved Place editor is visible. Signed Mac and VoiceOver checks remain open. |
| UX-238 | Stop pending sanctions searches when the panel closes | MONITOR | [#2194](https://github.com/bradleybond512/crystal-ball/pull/2194) checks delayed and active request cancellation. Signed Mac verification remains open. |
| UX-239 | Keep sanctions results tied to the current search | MONITOR | [#2195](https://github.com/bradleybond512/crystal-ball/pull/2195) cleared 14 offline Chromium checks. Signed Mac verification remains open. |
| UX-240 | Preserve Saved Place drafts when Escape repeats | MONITOR | [#2197](https://github.com/bradleybond512/crystal-ball/pull/2197) passed 81 keyboard tests. Signed Mac verification remains open. |
| UX-241 | Return focus after closing a News summary | MONITOR | [#2198](https://github.com/bradleybond512/crystal-ball/pull/2198) 51 News panel tests passed, including owned dismissal, stale buttons and repeated Enter. Signed Mac verification remains open. |
| UX-242 | Keep map details open when dismissing the command palette | MONITOR | [#2239](https://github.com/bradleybond512/crystal-ball/pull/2239) Nine popup tests passed, including canceled and repeated Escape, and 28 related map checks passed. Signed Mac verification remains open. |
| UX-243 | Ignore News summaries delivered after panel destruction | MONITOR | [#2240](https://github.com/bradleybond512/crystal-ball/pull/2240) covers delayed replies and replacement caches. Signed Mac verification remains open. |
| UX-244 | Require a fresh Escape before confirming setup dismissal | MONITOR | [#2241](https://github.com/bradleybond512/crystal-ball/pull/2241) covers repeat suppression and fresh confirmation. Signed Mac verification remains open. |
| UX-245 | Keep Home open when dismissing map details | MONITOR | [#2242](https://github.com/bradleybond512/crystal-ball/pull/2242) covers map dismissal in both listener orders. Signed Mac verification remains open. |
| UX-246 | Keep keyboard focus in the foreground Story dialog | MONITOR | [#2243](https://github.com/bradleybond512/crystal-ball/pull/2243) covers Story focus and Library keyboard handling. Signed Mac verification remains open. |
| UX-252 | Keep focused warning controls visible on resize | MONITOR | [#2244](https://github.com/bradleybond512/crystal-ball/pull/2244) covers focused warning controls. Signed Mac verification remains open. |
| UX-247 | Keep Story controls reachable in compact windows | MONITOR | [#2245](https://github.com/bradleybond512/crystal-ball/pull/2245) covers Close and Save geometry, scrolling and keyboard dismissal in compact windows. Signed Mac verification remains open. |
| UX-248 | Keep late Story renders from replacing newer previews | MONITOR | [#2246](https://github.com/bradleybond512/crystal-ball/pull/2246) covers late frames, replacement previews, rejected renders and detached controls. Signed Mac verification remains open. |
| UX-249 | Keep map details reachable after resizing a window | MONITOR | [#2247](https://github.com/bradleybond512/crystal-ball/pull/2247) covers map viewer resizing. Signed Mac verification remains open. |
| UX-250 | Keep data center details readable below long titles | MONITOR | [#2248](https://github.com/bradleybond512/crystal-ball/pull/2248) covers compact data center details. Signed Mac verification remains open. |
| UX-251 | Keep map sheets open while scrolling back to the top | MONITOR | [#2249](https://github.com/bradleybond512/crystal-ball/pull/2249) covers touch scrolling in map sheets. Signed Mac verification remains open. |
| UX-253 | Keep focused rail controls visible as space narrows | MONITOR | [#2250](https://github.com/bradleybond512/crystal-ball/pull/2250) covers focused rail controls. Signed Mac verification remains open. |
| UX-254 | Keep the selected command visible after resizing | MONITOR | [#2251](https://github.com/bradleybond512/crystal-ball/pull/2251) covers palette resizing. Signed Mac verification remains open. |
| UX-255 | Keep focused summary controls visible on resize | MONITOR | [#2252](https://github.com/bradleybond512/crystal-ball/pull/2252) covers summary controls after resize. Signed Mac verification remains open. |
| UX-256 | Keep Home panel controls clear of Just In alerts | MONITOR | [#2253](https://github.com/bradleybond512/crystal-ball/pull/2253) covers Home panel and alert overlap. Signed Mac verification remains open. |
| UX-257 | Keep globe, HUD and Home shortcuts out of Library | MONITOR | [#2254](https://github.com/bradleybond512/crystal-ball/pull/2254) covers Library shortcut ownership. Signed Mac verification remains open. |
| UX-258 | Keep focused Home header actions visible | MONITOR | [#2255](https://github.com/bradleybond512/crystal-ball/pull/2255) covers Home header focus. Signed Mac verification remains open. |
| UX-268 | Preserve newer Country Brief selections during geocoding | MONITOR | [#2257](https://github.com/bradleybond512/crystal-ball/pull/2257) covers Country Brief selection ordering. Signed Mac verification remains open. |
| UX-269 | Keep late updates out of a reopened Country Brief | MONITOR | [#2258](https://github.com/bradleybond512/crystal-ball/pull/2258) covers stale Country Brief updates. Signed Mac verification remains open. |
| UX-259 | Fit Just In alerts within compact windows | MONITOR | [#2259](https://github.com/bradleybond512/crystal-ball/pull/2259) covers compact alert width. Signed Mac verification remains open. |
| UX-260 | Make Just In alerts keyboard accessible | MONITOR | [#2260](https://github.com/bradleybond512/crystal-ball/pull/2260) covers Just In keyboard activation. Signed Mac verification remains open. |
| UX-261 | Keep dismissed Country Brief controls out of keyboard navigation | MONITOR | [#2261](https://github.com/bradleybond512/crystal-ball/pull/2261) covers inactive Country Brief controls. Signed Mac verification remains open. |
| UX-262 | Keep Home open when Escape dismisses Country Brief | MONITOR | [#2219](https://github.com/bradleybond512/crystal-ball/pull/2219) covers Country Brief Escape ownership. Signed Mac verification remains open. |
| UX-263 | Keep keyboard focus inside the active Country Brief | MONITOR | [#2220](https://github.com/bradleybond512/crystal-ball/pull/2220) covers Country Brief focus containment. Signed Mac verification remains open. |
| UX-264 | Keep workspace shortcuts out of Country Brief | MONITOR | [#2221](https://github.com/bradleybond512/crystal-ball/pull/2221) covers Country Brief shortcut ownership. Signed Mac verification remains open. |
| UX-265 | Ignore late sanctions lists after panel teardown | MONITOR | [#2222](https://github.com/bradleybond512/crystal-ball/pull/2222) covers late sanctions responses. Signed Mac verification remains open. |
| UX-266 | Load the saved sanctions list when the panel becomes visible | MONITOR | [#2223](https://github.com/bradleybond512/crystal-ball/pull/2223) covers restored sanctions tabs. Signed Mac verification remains open. |
| UX-267 | Keep the Country Brief open when Escape dismisses the palette | MONITOR | [#2224](https://github.com/bradleybond512/crystal-ball/pull/2224) covers palette and Country Brief dismissal. Signed Mac verification remains open. |
| UX-270 | Stop waiting indefinitely for a sanctions search | MONITOR | [#2227](https://github.com/bradleybond512/crystal-ball/pull/2227) covers the sanctions search deadline. Signed Mac verification remains open. |
| UX-271 | Retry an unavailable sanctions search without editing the query | MONITOR | [#2228](https://github.com/bradleybond512/crystal-ball/pull/2228) covers manual sanctions search retry. Signed Mac verification remains open. |
| UX-272 | Announce completed sanctions searches without reading the table | MONITOR | [#2229](https://github.com/bradleybond512/crystal-ball/pull/2229) covers sanctions outcome announcements. Signed Mac verification remains open. |
| UX-273 | Keep header and summary controls clear of breaking alerts | MONITOR | [#2230](https://github.com/bradleybond512/crystal-ball/pull/2230) covers breaking alert clearance. Signed Mac verification remains open. |
| UX-274 | Keep Alert Timeline rows within reach | MONITOR | [#2231](https://github.com/bradleybond512/crystal-ball/pull/2231) covers Alert Timeline placement. Signed Mac verification remains open. |
| UX-275 | Remove stale Alert Timeline controls when the layout closes | MONITOR | [#2232](https://github.com/bradleybond512/crystal-ball/pull/2232) covers Alert Timeline cleanup. Signed Mac verification remains open. |
| UX-276 | Make Alert Timeline buckets and rows keyboard accessible | MONITOR | [#2233](https://github.com/bradleybond512/crystal-ball/pull/2233) covers Alert Timeline keyboard access. Signed Mac verification remains open. |
| UX-277 | Keep Just In clear of the web summary controls | MONITOR | [#2234](https://github.com/bradleybond512/crystal-ball/pull/2234) covers web summary clearance. Signed Mac verification remains open. |
| UX-278 | Keep focus through saved place map picking | MONITOR | [#2235](https://github.com/bradleybond512/crystal-ball/pull/2235) covers saved place picker focus. Signed Mac verification remains open. |
| UX-279 | Restore keyboard focus after routing a timeline alert | MONITOR | [#2236](https://github.com/bradleybond512/crystal-ball/pull/2236) covers timeline route focus. Signed Mac verification remains open. |
| UX-280 | Prevent held Enter from reopening Related | MONITOR | [#2237](https://github.com/bradleybond512/crystal-ball/pull/2237) covers Entity Heat activation. Signed Mac verification remains open. |
| UX-281 | Keep keyboard actions inside correlation details | MONITOR | [#2238](https://github.com/bradleybond512/crystal-ball/pull/2238) covers correlation dialog keyboard access. Signed Mac verification remains open. |
| UX-282 | Seed a curated workspace for fresh Full profiles | MONITOR — HIGH ASSURANCE | [#2301](https://github.com/bradleybond512/crystal-ball/pull/2301) source-only fresh Full seed and keyless onboarding; native acceptance, independent variant snapshots and actual polling/constructor measurement remain open. |
| UX-283 | Make API Keys actions identifiable to assistive technology | MONITOR | [#2283](https://github.com/bradleybond512/crystal-ball/pull/2283) checks nine public action names, native button identity and no verification or write calls; signed Mac and VoiceOver acceptance remains open. |
| UX-284 | Describe optional analytics accurately in consent controls | MONITOR | [#2303](https://github.com/bradleybond512/crystal-ball/pull/2303) covers truthful copy, existing consent mechanics and synthetic regression/mutation tests. Packaged layout, focus and VoiceOver remain open. |
| UX-206 | Keep the selected command visible during arrow navigation | MONITOR | [#2153](https://github.com/bradleybond512/crystal-ball/pull/2153) checks selection visibility and activation. Signed Mac and VoiceOver checks remain open. |
| UX-207 | Keep command labels clear of category badges | MONITOR | [#2154](https://github.com/bradleybond512/crystal-ball/pull/2154) checks command text geometry. Signed Mac verification remains open. |
| UX-208 | Keep keyboard focus on Home when Commit disappears | MONITOR | [#2155](https://github.com/bradleybond512/crystal-ball/pull/2155) checks keyboard recovery. Signed Mac and VoiceOver checks remain open. |
| UX-209 | Keep Settings above the same workspace | MONITOR | [#2156](https://github.com/bradleybond512/crystal-ball/pull/2156) checks workspace ownership. Signed Mac and VoiceOver checks remain open. |
| UX-210 | Open Settings with Command+Comma on the web | MONITOR | [#2157](https://github.com/bradleybond512/crystal-ball/pull/2157) covers all four web variants. Mac browser and native verification remain open. |
| UX-211 | Return focus to Classic Search after cancellation | MONITOR | [#2158](https://github.com/bradleybond512/crystal-ball/pull/2158) covers Escape and backdrop dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-212 | Keep Classic Search and the command palette from opening together | MONITOR | [#2159](https://github.com/bradleybond512/crystal-ball/pull/2159) covers both search surfaces. Signed Mac and VoiceOver checks remain open. |
| UX-213 | Keep keyboard focus inside Classic Search | MONITOR | [#2164](https://github.com/bradleybond512/crystal-ball/pull/2164) checks focus, scrolling and dismissal. Signed Mac and VoiceOver checks remain open. |
| UX-214 | Keep Classic Search results visible in short windows | MONITOR | #2160 tests compact and desktop layouts. Signed Mac and VoiceOver checks pending. |
| UX-215 | Keep hidden recents inactive when Classic Search has no matches | MONITOR | [#2161](https://github.com/bradleybond512/crystal-ball/pull/2161) checks unmatched queries and visible history. Signed Mac and VoiceOver verification remain open. |
| UX-216 | Keep the Home shortcut from covering Classic Search | MONITOR | [#2162](https://github.com/bradleybond512/crystal-ball/pull/2162) checks the Home shortcut with visible and dismissed search overlays. Signed Mac and VoiceOver verification remain open. |
| UX-217 | Keep Classic Search from opening behind Home and Library editors | MONITOR | [#2163](https://github.com/bradleybond512/crystal-ball/pull/2163) checks editor focus, selection and shortcut routing with active and inactive overlays. Signed Mac and VoiceOver verification remain open. |
| UX-218 | Keep a held Escape from dismissing the Analyst HUD | MONITOR | [#2165](https://github.com/bradleybond512/crystal-ball/pull/2165) checks repeated Escape and HUD visibility. Signed Mac and VoiceOver checks remain open. |
| UX-154 | Keep keyboard navigation inside the shortcut reference | MONITOR | [#2067](https://github.com/bradleybond512/crystal-ball/pull/2067) checks keyboard scrolling, pointer focus on the heading and backdrop, dialog ownership and restoration. |
| UX-199 | Identify the SIGINT legend as an event key | MONITOR | [#2117](https://github.com/bradleybond512/crystal-ball/pull/2117) checks the event heading and swatch-to-point color matches with offline fixtures. Packaged Mac legend and large-text verification remain open. |
| UX-200 | Keep the Analyst HUD from taking focus behind Help | MONITOR | [#2147](https://github.com/bradleybond512/crystal-ball/pull/2147) checks HUD admission and Help focus after command selection. |
| UX-201 | Keep the Analyst HUD visible over Home | MONITOR | [#2148](https://github.com/bradleybond512/crystal-ball/pull/2148) checks keyboard and pointer access in Home and Classic. |
| UX-202 | Keep foreground keyboard events out of the Analyst HUD | MONITOR | [#2149](https://github.com/bradleybond512/crystal-ball/pull/2149) checks foreground Tab and Escape handling. |
| UX-107 | Keep globe layers and Auto-Follow reachable outside 4D | DONE | [#2026](https://github.com/bradleybond512/crystal-ball/pull/2026) covers diagonal zoom, layer scrolling, standalone timeline access, Auto-Follow activation, Skip and Exit. |
| UX-190 | Keep panel methodology disclosures in sync | MONITOR | [Candidate #2108](https://github.com/bradleybond512/crystal-ball/pull/2108) adds focused synthetic regression coverage; hosted checks and installed macOS VoiceOver acceptance remain open. |
| UX-191 | Preserve keyboard focus when summary controls disappear | MONITOR | [#2109](https://github.com/bradleybond512/crystal-ball/pull/2109) covers Stop, Close, empty streams, fallback results and stale controls. Signed Mac and VoiceOver checks remain open. |
| UX-194 | Keep Tech Readiness progress from replacing errors | DONE | [#2112](https://github.com/bradleybond512/crystal-ball/pull/2112) covers empty rankings, failures, deferred display and retry behavior. |
| UX-195 | Keep partial market quotes from interrupting other panels | DONE | [#2113](https://github.com/bradleybond512/crystal-ball/pull/2113) covers partial quotes, missing changes, zero prices, queued rows, direct commodity rate-limit errors and Finnhub status. |
| UX-196 | Keep stale sector readings out of the heatmap | DONE | [#2114](https://github.com/bradleybond512/crystal-ball/pull/2114) covers finite changes, deferred display, direct rate-limit errors and identical retries. |
| UX-197 | Keep sector names stable across the first refresh | DONE | [#2115](https://github.com/bradleybond512/crystal-ball/pull/2115) covers initial and refreshed sector names, order, zero values and unknown symbols. |
| UX-198 | Make sector labels and percentages readable in light mode | DONE | [#2116](https://github.com/bradleybond512/crystal-ball/pull/2116) checks sector label and value contrast in Classic and Home. |

## Repair 12 — Diagnostics entry and shortcut ownership (2026-10-18)

| Item | Scope | Source status | Packaged acceptance | Draft |
| --- | --- | --- | --- | --- |
| Repair12 — historical 2026-10-18 checkpoint | Existing System Diagnostic destination from Home, live command palette and Settings Debug; registry-owned HUD/Ghost/globe shortcuts and Help | Local implementation and focused source/DOM validation; full gate and independent review pending | Pending: browser/desktop focus, native key delivery and VoiceOver | Not published; remote Draft claims paused pending approval |
| Repair12 — current 2026-11-08 checkpoint | Same bounded Diagnostics navigation and shortcut design, reconciled with main `8eaa227cc` | Integrated local aggregate, full ESLint baseline, full build/bundle budget and 22 browser cases passed; affected fixture failures repaired with fresh detecting mutation proofs. Final exact-source Sonnet review and hosted gates pending | Still open: packaged/native focus and shortcut delivery, VoiceOver, live-provider and installed/offline acceptance. Browser fixtures are not native acceptance | Existing published draft #1822; Bradley authorized repair and protected merge after the required review and checks |

Publication follow-up, November 8: the qualification row above is the frozen
pre-review checkpoint. PR #1822 subsequently passed genuine Sonnet review and
all 27 active hosted checks, then merged as
`5559a864a1012bb37498e2b0bfc642624342a401`. Post-merge security, typecheck,
variant, smoke and accessibility checks passed. Its automatic tag workflow
skipped both tag creation and build dispatch. Native/packaged acceptance and
all release/deployment/installation holds remain unchanged.

The canonical navigation label is **Diagnostics**, backed by the unchanged
`system-diagnostic` panel ID. Algorithm Diagnostic, Feed Health and Self-Test
remain available in Library More/search and direct palette commands; existing
panel enablement and pins remain intact. System Health now features exactly
System Diagnostic and Source Confidence; every other domain retains its existing
featured coverage requirement.

The registry owns Cmd/Ctrl+Shift+A (Analyst HUD), Cmd/Ctrl+Shift+G (Ghost Mode),
bare G (God's Vision), and desktop-only Cmd+M (the existing legacy Ghost alias).
Primary Ghost restoration and the legacy alias's clearing behavior remain
distinct. Help renders the installed registry. Opening Diagnostics does not run
self-test, export, restart, clear logs or change debug/credential settings.

Evidence paths in source: `tests/diagnostics-navigation.test.mts`,
`src/services/keyboard/__tests__/shortcut-bootstrap.test.mts`, the live palette
and Settings keyboard suites, and `npm run test:repair12`. Source tests do not
establish packaged acceptance. UX-000 remains MONITOR with packaged verification
pending; this addendum does not complete UX-032, UX-050, or any unrelated UX task.
