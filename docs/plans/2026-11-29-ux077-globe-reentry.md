# UX-077 — Single-activation globe reentry

Status: implemented and locally validated; independent review found no blockers.
Exact-tip Sonnet review and protected closeout remain required.
Standard workflow; Medium risk. [PR #1932](https://github.com/bradleybond512/crystal-ball/pull/1932);
[qualification evidence](../validation/UX-077-GLOBE-REENTRY.md).
Owner: Codex UI specialist. Read-only discovery: `globe_lifecycle_discovery`;
design: `globe_lifecycle_design`. Main baseline: `c0043698`.

## Goal and evidence

After Escape or the HUD exit closes God's Vision, one G or globe-button
activation must reopen it. Private paired qualification reproduced the retained
inactive-reference defect with Cesium1.143 and1.147. Key diagnostics showed G,
no modifiers, button focus and an eligible registered shortcut. The existing
browser spec also intermittently times out on unrelated header/sidebar selectors.

`GodsVisionView.exit()` releases rendering resources and sets active false but
leaves App's reference intact. `App.toggleGodsVision()` currently destroys any
existing instance and returns, consuming the next activation.

## Bounded design and ownership

In `App.toggleGodsVision`, capture the existing view's `isActive` before destroy
and clear. Return only if it was active. An inactive instance falls through to
the existing base-URL, lazy import, create and enter path. App retains ownership;
the view retains exit and cleanup. Only `src/App.ts` changes in production.

Codex owns the implementation, focused behavioral tests in the existing globe
event test and browser spec, and this task's claim/evidence. Preserve concurrent
work and existing component, state, styling and variant conventions.

## Acceptance and behavior

- Button and G open once through the real lazy import; active G closes once.
- Escape then one G, and HUD exit then one button, reopen the globe.
- Repeated cycles retain one active container and canvas, with stale containers
  removed before recreation.
- Tests wait for the actual enabled globe control and fresh
  `workspace:controls-wired` breadcrumb. Active means active class, visible HUD
  exit control and visible canvas; no direct globe pre-import.
- Loading, empty and degraded provider presentation stay with existing views.
  Initialization failure leaves an inactive shell that a later toggle can clear
  before retrying; import-failure behavior stays unchanged.
- Keyboard ownership and Escape precedence for fly mode/Tier2 stay intact.
  Existing focus and resize behavior are preserved; no focus redesign.

## Non-goals and constraints

No Cesium/Node/dependency/provider/intelligence/native/permission/persistence
changes. No initialization-in-flight race expansion, live profile/API tokens,
release, deployment or installation. New findings outside this post-entry
transition require bounded redesign. No render-loop work or new dependencies;
the change adds one boolean read to the existing toggle path.

## Validation sequence

1. Publish this documentation claim as a draft before production implementation.
2. Add behavior tests; demonstrate the reentry failure on unchanged production.
3. Implement the narrow branch; run focused helper/component and full globe
   interaction tests, including a repeated browser run for startup reliability.
4. Run `test:repair12`, typechecks and
   `bash scripts/agentic-validate.sh --tests "test:repair12"`. Record the complete
   separately executed globe spec command and result alongside the named gate.
5. From a clean committed tree, record the App checksum, restore the unconditional
   return, inspect the applied diff and record detecting red counts. Restore the
   checksum and clean tree; retain actual output.
6. Obtain independent review and exact-source Sonnet review, record the required
   verdict, then use protected PR closeout after hosted checks.

Native WebKit/GPU, live imagery and installed acceptance are not established by
fixture Chromium tests. No migration is needed. Rollback reverts the bounded
App transition; retain useful detecting tests and evidence.
