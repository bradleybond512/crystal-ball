# UX-078 globe handoff and review shelf

Draft [#1941](https://github.com/bradleybond512/crystal-ball/pull/1941) qualifies the view handoff and review presentation. It does not complete UX-078's native responsiveness or resize exit condition.

## Behavior

Home suspends before God's Vision enters and returns on exit or failed entry. Classic remains the source when opened from Classic. The review trail starts compact over the globe, expands on request, and opens its selected panel in a visible view. Urgent warning banners remain visible; no notification eligibility, acknowledgment, persistence, or delivery rule changes.

## Local validation

The view-fix named agentic gate reported `Agentic validation gate passed.` Its selected suites reported `test:pwa-deployment` 26 pass / 0 fail, `test:review-trail` 25/0, `test:repair12` 128/0, `test:homeshell` 140/0, and GDELT 2/0. Type checks, strict lint, secret scan, and build passed. Both independent Sol and exact-tip Sonnet reviews found zero blockers on that published code tip.

The combined Stage A work passed `test:globe-entry-work` 4/0, `test:globe` 53/0, `test:cesium-descriptions` 43/0, `test:repair12` 128/0, `test:review-trail` 25/0, `test:pwa-deployment` 26/0, `test:homeshell` 140/0 plus GDELT 2/0, and `test:roadmap-controller` 135/0. Browser globe E2E passed 13/0, including DPR 1/2/3 and resize. The final named agentic gate, including the new `test:globe-entry-work` script, reported `Agentic validation gate passed.` Hosted selection mapping now runs that test for both changed production files. Independent Sol review found zero code blockers on the combined diff. A fresh exact-tip Sonnet verdict is required before publication.

Detecting mutations were confirmed in `git diff` and restored to matching SHA256 and a clean tree:

| Source and restored SHA256 | Removed behavior | Green → red |
| --- | --- | --- |
| `src/App.ts` `64f3c96c93c2ed224122ea5e8fdcb9c1341e311a9468efbe57f653ec591915f6` | Home suspension | 12/0 → 9/3 |
| `src/App.ts` same checksum | Home restoration | 12/0 → 10/2 |
| `src/components/AttentionNavigator.ts` `247cfee9b09917bcbb6ca73d5ff8ca0332bce20e18baa5dbcb6dac60d565f8e4` | Details expansion | 25/0 → 24/1 |
| `src/App.ts` `f3296fdb2be6f82fd2eb997a7ed870f8cccbbbaefba73376120589463efc7fb1` | Visible Home panel routing | 16/0 → 15/1 |
| `src/styles/alerts.css` `c6b03b1f10f6504d2f197c077d22dc11075bc6b70f8a1afaa5df114fa4216558` | Globe review collapse | 1/0 → 0/1 |
| `src/components/CesiumGlobe.ts` `6c0c169f029b726236bf9a58f81983aaa362c0e9b01028f365e90901b75e0885` | Pixel-read timing log | 4/0 → 2/2 |
| `src/components/GlobeDataManager.ts` `8cd4e28f36c33043acd69302133346b1bd696475bf418fa85583c4e66ae08fc0` | No eager building request | 4/0 → 3/1 |

The stylesheet mutation used the actual CSS in a computed-style browser fixture. Its failing assertion was `'flex' !== 'none'`. The fixture uses synthetic warning rows and does not establish installed notification delivery.

## Native check and open work

`npm run desktop:build:app:full` produced an arm64 app signed by `Crystal Ball Dev`; strict code-signature verification passed. Run directly from the build folder at 1440×900 points, the candidate displayed textured Earth, a compact review trail, expanded details on request, and opened Situation Awareness in the restored Home focus view. Escape returned to Home. The original installed app was relaunched afterward; the candidate was not installed.

Three inspector-closed captures following entry took about 5.4, 9.8, and 14.3 seconds, versus 0.6 seconds on a steady globe. Desktop logs recorded a separate 6.316-second main-thread gap after a 0.715-second entry. Capture overhead prevents assigning the full delay to rendering.

Stage A's signed candidate passed strict code-signature verification and ran directly from its build folder. Ten Home → globe → Escape cycles, including nine warm reentries, returned to the intended view and showed textured Earth. UI automation measured entry calls at roughly 6.7–14.1 seconds, including capture overhead. The desktop log recorded ten entries: the first initialization was 3,861 ms, the next nine were 53–123 ms; setup was 658–1,041 ms. Ten startup pixel reads took 3–253 ms. Nine separate frame gaps lasted 5,260–7,440 ms. The measured pixel-read calls alone do not account for those gaps. The frame-gap detector measures a one-second timer delay and cannot assign cause; accessibility and screenshot automation overlapped this run. No eager building-load messages appeared during the cycles. The 3D BLDG control was clickable, but actual building tiles were not verified without a configured provider. The original installed app was restored afterward; the candidate was not installed. A 60-second Home idle control on the installed app logged zero timer gaps; a 60-second candidate-globe idle interval with no screen inspection also logged zero. Textured Earth remained visible after the globe interval. This supports an automation-related measurement confound, but does not establish first-visible-imagery latency. Intermittent user-visible delay, full native resize acceptance, and VoiceOver focus remain open. No performance fix is claimed.

Initial hosted CI found an outdated deployment test fixture and critical `cross-spawn` findings already in main's root, marketing, and MCP graphs. The fixture is repaired and locally validated. The separate lockfile repair is published as draft [#1942](https://github.com/bradleybond512/crystal-ball/pull/1942); its required CI checks passed, but it is not merged. On the next #1941 tip, hosted roadmap reconciliation found UX-078 active evidence still linked merged #1934. The active evidence now names only draft #1941; the merged links remain in the task history. Local reference export excludes #1934/#1935 and includes #1941. Hosted `validate` now passes; `npm-audit` remains red on the inherited lockfile findings, with other jobs still running at this check. Keep this PR draft until its exact published tip and all required gates pass.

## Stage B native readiness measurement

The follow-up measures two scene milestones without changing provider selection, rendering, or user-facing readiness: first Cesium `postRender` after entry and a frame following an observed positive tile queue that drains to zero. The latter remains unavailable when no positive queue is observed, it does not drain, or the provider changes before a valid drain. These are scene/queue proxies, not proof of visible imagery or provider success. Each entry logs a fixed-size summary per reached milestone; listeners detach on exit. No URLs, tokens, coordinates, or tile payloads enter the new logs.

The signed arm64 candidate passed `codesign --verify --deep --strict --verbose=2` and ran directly from the build folder. The native visual check showed textured Earth and working Escape/reentry. It was not installed; the original installed app was restored. One cold entry logged 2,660 ms from entry start through setup, 358 ms to first scene render, and 6,412 ms to observed tile-queue drain. Eight warm entries logged roughly 0.5–0.7 seconds of initialization/setup and 1,312–2,249 ms to first scene render. Four observed tile-queue drain at 4,143–10,272 ms; four reported `queue-not-drained` on exit. Warm startup pixel reads were 3–166 ms. The ion imagery path was selected throughout the warm sample. This measures the combined imagery queue, which includes satellite and label tiles. It does not establish how long the globe looked blank, identify the upstream cost, or reproduce the prior 5–14-second user-visible delay. Native resize and VoiceOver focus remain open.

An isolated signed comparison build temporarily omitted only the ArcGIS labels overlay. Its native screenshot still showed textured Earth; eight warm entries had six observed queue drains at 4,908–8,255 ms and two unavailable on exit. The ranges overlap the normal build, so this small sequential comparison does not support shipping a labels change. Source was restored to its original `CesiumGlobe.ts` SHA256 `69637c8c127e4b28a561afadb51c8c19088462f5f9360d5cc5d7863a40f87349` with a clean tree. Neither variant established the first visible textured frame time under a capture-free protocol.

Stage B used test-first development (`0 pass / 3 fail` before the helper existed, then `3/0`; a provider-switch regression was `9/1` before its repair and `10/0` afterward). The final combined branch ran `bash scripts/agentic-validate.sh --tests 'test:globe-entry-work test:globe-readiness test:globe test:cesium-descriptions test:repair12 test:review-trail test:pwa-deployment test:homeshell test:roadmap-controller'`; exact Node totals, in that command's test order (with the GDELT test between Home and roadmap), were:

```text
ℹ pass 4
ℹ fail 0
ℹ pass 6
ℹ fail 0
ℹ pass 53
ℹ fail 0
ℹ pass 43
ℹ fail 0
ℹ pass 128
ℹ fail 0
ℹ pass 25
ℹ fail 0
ℹ pass 26
ℹ fail 0
ℹ pass 140
ℹ fail 0
ℹ pass 2
ℹ fail 0
ℹ pass 135
ℹ fail 0
Agentic validation gate passed.
```

The separately run `npx playwright test e2e/gods-vision-mode.spec.ts --workers=1` reported `13 passed (4.3m)`, including DPR 1/2/3 and resize. The gate included passing type checks, lint, secret scan, and build. Raw outputs are `/tmp/ux078-stageb-final-gate.log` and `/tmp/globe-stage-b-e2e.log` on the test Mac. On the exact final code tip `78be82473`, the combined command `npx --no-install tsx --test src/components/__tests__/globe-entry-work.test.mts src/components/__tests__/globe-readiness-timing.test.mts` reported `ℹ pass 10` and `ℹ fail 0`. Seven detecting mutations began at that clean tip; each nonempty applied diff was inspected, its red assertion saved, and the original checksum and clean tree restored:

| Removed behavior | Green → red | Restored SHA256 |
| --- | --- | --- |
| First-render milestone | 10/0 → 5/5 | `globe-readiness-timing.ts` `7106d1e8faa7e117605464d0b62f64c7b99df4478942cbb042fa462d0010c922` |
| Tile-queue drain guard | 10/0 → 8/2 | same checksum |
| Provider-switch queue reset | 10/0 → 9/1 | same checksum |
| Pending-provider guard | 10/0 → 9/1 | same checksum |
| Listener teardown | 10/0 → 9/1 | `CesiumGlobe.ts` `69637c8c127e4b28a561afadb51c8c19088462f5f9360d5cc5d7863a40f87349` |
| Entry-start correlation | 10/0 → 9/1 | `GodsVisionView.ts` `92cd82a797d7c63c160fcddc618b7c2d9d07bbbcc3431eae9fc47d22d7d269bc` |
| ArcGIS provider-path reporting | 10/0 → 9/1 | same `CesiumGlobe.ts` checksum |

Actual mutation patches are indexed in `/tmp/globe-stage-b-mutation-index.md`; final-tip green and red outputs are `/tmp/globe-stageb-final-{green,first-render-red,queue-drain-red,provider-reset-red,pending-provider-red,teardown-red,entry-origin-red,arcgis-path-red}.log` on the test Mac. Independent Sol review found zero blockers on the isolated Stage B tip. A genuine exact-tip Sonnet verdict and fresh combined-branch checks are required before a new push. Roll back Stage B by reverting its four instrumentation commits; no migration or persisted data is involved. Proposed draft update: add bounded globe-readiness timing and native measurements to #1941 while keeping full UX-078 responsiveness acceptance open.

Rollback is a revert of the handoff, navigator, and globe-specific CSS commits. No migration or persistent user-data change is involved.

## Reconciliation with the dependency repair

On 2026-12-03 UTC, the final #1941 tree was applied to main `3fefd5be6f`, after #1942 merged. At that integration tip, all 18 non-package UX-078 files matched the former draft tip `851f028f72` byte-for-byte. `package.json` retains both globe test scripts and main's `ws` 8.23.0 pins. Five historical SHA-keyed verdict files were omitted. No runtime behavior was added by the integration commit. The later reentry correction below changes the Review trail files, so their original checksums describe the earlier tip only; the other unchanged-path mutation records remain applicable.

The committed integration tip `b354964a28` passed `npm run lockfile:check` with `[lockfile:check] package-lock.json version fields look valid.` The six-lock `npm run audit:locks` output included:

```text
[npm-audit] .: 1045 dependencies; 0 info, 0 low, 15 moderate, 0 high, 0 critical
[npm-audit] .github/tools/codex: 7 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
[npm-audit] marketing-site: 627 dependencies; 0 info, 0 low, 9 moderate, 0 high, 0 critical
[npm-audit] scripts: 47 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
[npm-audit] tools/cb-control: 41 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
[npm-audit] tools/mcp-server: 93 dependencies; 0 info, 0 low, 2 moderate, 0 high, 0 critical
```

Each line above quotes the actual path/count/severity portion of the runner output; advisory names were omitted. Focused runners reported `# pass 4` / `# fail 0` for `test:globe-entry-work`, `# pass 6` / `# fail 0` for `test:globe-readiness`, and `# pass 25` / `# fail 0` for `test:review-trail`.

`bash scripts/agentic-validate.sh --tests 'test:globe-entry-work test:globe-readiness test:globe test:cesium-descriptions test:repair12 test:review-trail test:pwa-deployment test:homeshell test:roadmap-controller'` ended with `Agentic validation gate passed.` Its actual runner totals, in execution order including the selected GDELT suite, were:

```text
# pass 4
# fail 0
# pass 6
# fail 0
# pass 53
# fail 0
# pass 43
# fail 0
# pass 128
# fail 0
# pass 25
# fail 0
# pass 26
# fail 0
# pass 140
# fail 0
# pass 2
# fail 0
# pass 135
# fail 0
Agentic validation gate passed.
```

The gate included type checks, lint, secret scan, and build. `npx playwright test e2e/gods-vision-mode.spec.ts --workers=1` ended with `13 passed (6.4m)`, including DPR 1/2/3 resize cases. Raw local outputs: `/tmp/pr1941-reconcile-gate.log` and `/tmp/pr1941-reconcile-browser.log`.

This reconciles the inherited critical/high lockfile findings that failed #1941's older hosted `npm-audit` run; hosted CI on the new tip remains to be checked. UX-078 still needs installed native first-imagery timing, compact-window/resize, and VoiceOver acceptance. Roll back this integration by restoring #1941's prior branch tip `851f028f72`; the #1942 security repair on main remains intact.

## Review trail reentry correction

Independent review of the reconciled draft found that expanding Review details persisted across globe exit and reentry. Commit `7babd800ce` resets the visual class and `aria-expanded` before each globe entry and attempts to move focus from a review row to the Review details button. The focused three-file run reported `ℹ pass 42` and `ℹ fail 0`; `npm run typecheck:all` and `git diff --check` passed. The full validation gate ended with `Agentic validation gate passed.` and reported selected suites 4/0, 6/0, 53/0, 43/0, 128/0, 26/0, 26/0, 140/0, 2/0, and 135/0, in order. Its raw output is `/tmp/pr1941-reentry-gate.log`.

The detecting mutation started from the clean `7babd800ce` tree. `src/App.ts` had SHA256 `ed55ed1a3a564718fd252b252cee4b583ed8a594fc6dcd4a584c3e616edda0b3`. Removing only `this.panelLayout.resetGlobeReviewDetails();` produced a confirmed one-line `git diff`; `node --import tsx --test src/app/__tests__/gods-vision-events.test.mts` changed from `ℹ pass 16` / `ℹ fail 0` to `ℹ pass 14` / `ℹ fail 2`. The missing `reset-review` event caused both failures. Restoring the file returned the same SHA256 and a clean tree; the green rerun was 16/0. Raw logs: `/tmp/pr1941-reentry-mutation-red.log` and `/tmp/pr1941-reentry-mutation-green.log`. Roll back the correction by reverting `7babd800ce`; no stored state changes.

The second independent review found the same compact-entry blocker in a focused-row case. The reset runs before `view.enter()` adds `gods-vision-lock`, when the Review details button is hidden. Chromium does not move focus to that hidden button; focus stays in the list and the `:focus-within` rule leaves the wide shelf visible. A real-component Chromium fixture returned `{"before":{"focus":"review","detailsDisplay":"none"},"after":{"focus":"review","expanded":"false","listDisplay":"block","focusWithin":true}}`. The happy-dom test accepts the hidden-button focus and misses this behavior. The post-fix browser suite was stopped once the blocker was confirmed; it is not a passing result. Per the two-cycle review limit, #1941 is held for human direction before another repair. The local correction has not been pushed.

## December 14 reentry repair

After the renewed repair request, the browser case reproduced the prior focus failure.
The shell used in browser tests omits sidebar heat. The case mounts the real
AttentionNavigator in the notification stack with a synthetic row and exercises
the App toggle method with a controlled panel layout and the real globe view.
It checks that an outside control keeps focus, clicking Details expands the list,
and reentry from a focused review row collapses it without deleting the row.

The view now signals when the globe controls are visible, synchronously before
Cesium construction. App resets the review list at that point. Waiting until
initialization finishes could disrupt a later user action. No change to
notification policy, persistence or the installed application is involved.

At 08405f749f, the focused unit command was
`node --import tsx --test src/app/__tests__/gods-vision-events.test.mts`.
The Chromium command was `CI=1 E2E_PORT=4376 node_modules/.bin/playwright test e2e/gods-vision-mode.spec.ts --project=chromium -g 'globe reentry collapses' --trace off --timeout 90000`.
Before repair the unit suite reported 13 passed and 4 failed. Chromium reported
one failure at the Details focus assertion. After repair both suites passed.

| Inspected temporary diff | Green to red to restored | Restored SHA-256 |
| --- | --- | --- |
| GodsVisionView.ts moved onLocked before adding gods-vision-lock | Unit 17/0 → 16/1 → 17/0. Chromium 1/0 → 0/1 → 1/0. Details expected focused, received inactive. | 12af33d9f405e72eca2403049d7293b164572fbf18d5cefb9074f70b708970a0 |
| App.ts reinstated the separate reset before view.enter() | Unit 17/0 → 14/3 → 17/0. Home, Classic and repeated entry lost the callback. | 2e1ededc3967732b356c74178af2e22c91b7f776419886c649ab16adc3d78a7d |

Both mutations began and ended with a clean working tree. Revert the callback
and App wiring together if needed. Installed responsiveness, resizing and
VoiceOver focus still need native acceptance. On the Mac, expand Review details,
exit, focus a review row and reopen. Check for a compact list and spoken Details
focus, then repeat with focus outside the list and verify it stays there.

The complete Chromium run used the focused command above without the name filter.
It covered repeated entry, resizing and Earth imagery at DPR 1, 2 and 3.

```text
14 passed (3.0m)
```

With Node 22 and VITE_VARIANT=full, the named validation command was
`bash scripts/agentic-validate.sh --tests 'test:globe-entry-work test:globe-readiness test:globe test:cesium-descriptions test:repair12 test:review-trail test:pwa-deployment test:homeshell test:roadmap-controller'`.
The test groups reported 4/0, 6/0, 53/0, 43/0, 129/0, 26/0, 26/0,
140/0 plus 2/0 and 135/0 respectively. The final build was checked with
`node scripts/check-bundle-size.mjs`.

```text
Agentic validation gate passed.
Tests run: test:globe-entry-work test:globe-readiness test:globe test:cesium-descriptions test:repair12 test:review-trail test:pwa-deployment test:homeshell test:roadmap-controller
    main-DkEm0uNb.js  raw=1.55 MB  gzip=455.4 KB
✓ All bundle-size policies satisfied.
```

### Reentry evidence excerpts

Code reviewed at `08405f749f`. The documentation checkpoint `aee621ca7f` and
these excerpts change no runtime code. Original failing unit run, temporary
lock mutation, temporary App mutation and restored run in order:

```text
# pass 13
# fail 4

# pass 16
# fail 1

# pass 14
# fail 3

# pass 17
# fail 0
```

Focused Chromium failure with the lock mutation and the restored run:

```text
    Expected: focused
    Received: inactive
  1 failed
  1 passed (17.6s)
```

Inspected changes applied separately and then reversed:

```diff
+ onLocked?.();
  document.body.classList.add('gods-vision-lock');

  try {
  // The Review details button becomes focusable only under gods-vision-lock.
- onLocked?.();
```

```diff
- await view.enter(() => this.panelLayout.resetGlobeReviewDetails());
+ this.panelLayout.resetGlobeReviewDetails();
+ await view.enter();
```

Independent review found no remaining code or evidence blockers for the
reentry repair. The history reconciliation at `689c579e9d` preserves the
published draft tip `851f028f72` as an ancestor. Relative to `06882c4f8f`,
only the five historical review records were added. None supplies the
required fresh cross-agent review for the integrated branch.
