# UX-078 — Globe render-resolution evidence

## Outcome and scope

Draft [#1934](https://github.com/bradleybond512/crystal-ball/pull/1934) claimed
UX-078 before implementation. This Standard repair changes one Cesium viewer
option: browser-recommended resolution is enabled while the existing explicit
`min(devicePixelRatio, 2)` scale remains. DPR1/2/3 now use 1×/2×/2× backing
resolution rather than 1×/4×/6×. No new render-loop work, dependencies, provider,
native, security, camera, imagery, antialiasing or notification changes.

The installed dark globe is not explained by this change. Native Earth visibility,
responsiveness and complete live imagery acceptance remain open. Fixtures prove
bounded rendering cost and visible synthetic Earth; they do not qualify the
installed application. Releases and deployment remain paused.

Changed production: `src/components/CesiumGlobe.ts` (one option). Tests append
three actual-Cesium cases to existing `e2e/gods-vision-mode.spec.ts`; the existing
ten interaction/lifecycle cases remain unchanged. Existing loading, empty,
degraded, error, keyboard and focus behavior is preserved. Resize is covered;
cross-display DPR adaptation is not changed.

## Measured evidence

Synthetic 640×400 CSS / DPR2 Chromium fixture: baseline 2560×1600 buffer,
21 frames in 15.214 seconds; initial scale-only candidate 1280×800, 21 frames in
5.656 seconds (equivalent at DPR2 only). Subsequent paired trials tested the
exact approved browser-recommended-resolution option.
Hardware Chromium Metal on Apple M1 Pro, 1440×900 CSS / DPR2: baseline
5760×3600, 22 frames in 9325.6 ms; candidate 2880×1800, 22 frames in 617.4 ms.
Both retained the same camera and visible Earth pixels with no page/render errors.
`tilesLoaded:false` in both runs means these timings do not establish complete
imagery loading. Timings are observations, not absolute frame-rate promises.

Private nonpersistent WKWebView, identical synthetic fixture: baseline
5760×3600, 22 frames in 8236 ms; candidate 2880×1800, 22 frames in 598 ms.
Both rendered colored Earth with no render errors. No app, profile or credentials
were accessed by these fixtures. Raw evidence is under external artifact path
`next-nov29e/globe-repro/` (`results.json`, `gpu-results.json`,
`wk-baseline.json`, `wk-candidate.json`, `REPRODUCTION.md`).

Full actual GodsVision view in isolated WKWebView, corrected option: 52 sources
and 607 static entities retained colored Earth with synthetic imagery and a
shaded globe with forced imagery503; zero page/rejection/render errors. This
no-key HTTP fixture excludes Ion/Google, custom scheme and background DeckGL.
It did not reproduce installed darkness; its different startup timing samples
are not a performance comparison (`wk-fullgreen.json`, `wk-fullfailed.json`).

## Commands and actual results

Evidence root: `/Users/bradleybond/.codex/visualizations/2026/11/01/01a198d2-bc4c-72e3-b3e6-09b3625b5098/next-nov29e/`.
Node 22; worktree `globe-native-render-nov29/crystalball`. Commands and raw
stdout/stderr are retained in `globe-fix/commands.json` and named logs.

- `npm run test:roadmap-controller`: `# pass 135`, `# fail 0`.
- `npm run test:repair12`: `# pass 117`, `# fail 0`.
- `npm run test:ux016`: `# pass 15`, `# fail 0`.
- Before production edit, `E2E_PORT=4297 npx playwright test e2e/gods-vision-mode.spec.ts --grep 'Globe render budget'`: `2 failed`, `1 passed (1.4m)`. DPR2 expected width640, received1280; DPR3 expected640, received1920.
- After the option change, the same focused command: `3 passed (24.3s)`.
- `E2E_PORT=4298 npx playwright test e2e/gods-vision-mode.spec.ts`: `13 passed (4.5m)`.
- `bash scripts/agentic-validate.sh --tests "test:repair12 test:ux016"`: `# pass 117`, `# fail 0`, `# pass 15`, `# fail 0`, `Agentic validation gate passed.`, `Tests run: test:repair12 test:ux016` (exit0). Includes lockfile checks, strict lint, all TypeScript configurations, secret scan, cross-agent rules, docs/roadmap checks and production build.

Fixture provider errors, unsupported geometry warnings and unavailable Tauri
bridge warnings remain visible in full browser logs; no page errors were accepted.
Build emitted dynamic-import and plugin-timing warnings without failing the gate.
No assertions, checks or security policies were weakened.

## Mutation, review and remaining verification

Clean committed source `ff259572e86b6f5875987f0b3926773ee6282072`:
`src/components/CesiumGlobe.ts` SHA256 `a3f2f96849356d62bce3c82174bdae70def14d66dbac64a42e917a9399f38c06`.
The saved and inspected `mutation.diff` changes exactly the repaired option from
true back to false. `E2E_PORT=4299 npx playwright test e2e/gods-vision-mode.spec.ts
--grep 'Globe render budget'` produced `2 failed`, `1 passed (1.3m)` (exit1):
DPR2 and DPR3 again exceeded expected width640. Thus green **3 pass / 0 fail**
became **1 pass / 2 fail**. Restoration matched the identical SHA256 and
`git status --short` was empty. See `mutation-proof.json`, `mutation.diff` and
`mutation-red.log`; no mutation remains in the branch.

Exact-tip independent Sol and genuine Sonnet review are publication gates.
Their actual concluding output is retained externally; the required Sonnet
verdict-only commit must pin the reviewed parent. Publication remains subject to
those reviews and hosted checks, with no native acceptance inferred.

Native manual acceptance: after protected merge and the signed main build, verify
Earth visibility, rotate/zoom responsiveness, keyboard Escape/G and button reentry,
HUD visibility and window resize on Bradley's Mac. Parent owns this check; it is
not claimed here. No migration is required. Rollback is the single option revert
through review, plus the retained verified installed-app rollback if necessary.

Proposed PR description: Apply display scaling once so Retina globe buffers stop
multiplying device pixel ratio twice. Preserve the two-times cap and all other
viewer settings. Actual DPR1/2/3, resized synthetic Earth and existing lifecycle
tests pass; native dark Earth acceptance remains open.
