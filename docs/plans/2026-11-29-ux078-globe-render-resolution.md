# UX-078 — Apply globe display scaling once

Status: [draft claim #1934](https://github.com/bradleybond512/crystal-ball/pull/1934)
published before production implementation. Bounded source/browser evidence is
[recorded](../validation/UX-078-GLOBE-RENDER-RESOLUTION.md); installed acceptance
remains open under MONITOR.
Standard workflow; Medium risk. Owner: Codex UI specialist.
Repository discovery: `globe_native_discovery`; design: `globe_render_design`;
fixture ownership: `globe_native_repro`. Baseline: main `6f29fd9185`.

## Goal and measured defect

The installed globe is dark and slow. This bounded repair addresses one proven
rendering-cost defect without claiming to explain all native symptoms.
`CesiumGlobe` disables Cesium's browser-recommended resolution, then assigns
`resolutionScale = min(devicePixelRatio, 2)`. Cesium multiplies DPR again.
At DPR2, a 640×400 CSS fixture draws 2560×1600 pixels rather than 1280×800.
The paired fixture measured 21 frames in 15.214 seconds versus 5.656 seconds;
both versions rendered Earth. Native darkness remains unresolved.

## Design and ownership

Set `useBrowserRecommendedResolution: true` in `src/components/CesiumGlobe.ts`.
Retain the explicit two-times resolution cap. Initial DPR1/2/3 produces drawing
buffer scales 1×/2×/2×. No new abstraction, render-loop work or dependency.
The UI owner edits this option and task documentation; the test owner adds
isolated regression coverage. Coordinate commits and the single heavy test chain.

Preserve camera, terrain, lighting, imagery fallback, MSAA/FXAA, view teardown,
keyboard/focus ownership, provider state and warning priority. Loading, empty,
degraded and error behavior remains with existing views. Resizing must retain
the selected bounded scale and visible Earth. Cross-display DPR adaptation is
outside this initialization-only change.

## Acceptance and bounded tasks

1. Publish this draft claim before implementation.
2. Test owner demonstrates actual canvas dimensions and Earth pixels at DPR1/2/3,
   including CSS resize, camera equivalence and page/render errors. Confirm the
   unchanged option fails the resolution contract before the UI owner edits it.
3. Run the focused browser regression, complete globe E2E, `test:repair12` and
   `test:ux016`, then `bash scripts/agentic-validate.sh --tests
   "test:repair12 test:ux016"`. Record browser commands separately.
4. On a clean committed tree, restore only the old option, inspect the applied
   diff, record detecting failures, and restore the checksum and clean tree.
5. Obtain exact-tip independent Sol and genuine Sonnet reviews, record the
   required verdict, publish and use protected closeout after hosted checks.
6. Parent rebuilds accepted main through the signed installer with rollback and
   checks actual native Earth visibility, responsiveness, Escape and reentry.

No native acceptance is inferred from fixture Chromium or isolated WebKit.
Paired timings are evidence, not a brittle absolute-FPS test threshold. A private
nonpersistent WKWebView fixture may isolate the native renderer using synthetic
localhost data; it changes no production security or native configuration.

## Constraints, unknowns and rollback

No hidden-map pause ownership, warning z-index, camera, provider, Cesium version,
Node requirement, CSP, permission, profile, persistence or native IPC changes.
Dark Earth, native asset/worker completion and device-specific GPU behavior remain
open until measured. Scope expansion returns to design. Releases and deployment
remain paused; background main sync stays disabled.

No migration is required. Revert the single option if needed, retain detecting
tests/evidence, and preserve the verified installed-app rollback. This task does
not complete broader globe, source-health or roadmap acceptance.
