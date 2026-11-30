# UX-077 — Globe reentry qualification

PR [#1932](https://github.com/bradleybond512/crystal-ball/pull/1932), Standard
workflow, Medium risk. The documentation claim was published as a draft before
production implementation. Read-only discovery and architecture review preceded
implementation. This is a source/browser checkpoint; independent Sol review found
no blocking findings. Exact-tip Sonnet verdict and protected hosted closeout remain
required before merge.

## Change and invariants

After Escape or the HUD exit, one G or globe-button activation now replaces the
inactive view and enters the globe. An activation while active still destroys
and closes it. `src/App.ts` reads `isActive` before destroy/clear and returns only
when that prior state was active. App owns recreation; the view owns its existing
exit and cleanup. No render-loop work, dependency, provider, intelligence, styling,
focus, permission or native change is introduced.

Loading, empty/degraded provider presentation and initialization/import error
handling remain in the existing view/entry paths. Keyboard ownership and Escape
precedence remain unchanged. Browser coverage includes button and G activation,
Escape/HUD exit, active G close, repeated cycles and a 960×640 resized window.
It requires exactly one active container, visible HUD exit and one visible Cesium
canvas. It waits for the actual enabled control and fresh controls-wired boot
breadcrumb, without pre-importing the globe. Every final browser case asserts
an empty `page.pageErrors()` result.

## Executed evidence

Node 22.23.1, private temporary/cache directories, full variant, fixture Chromium.
Installed packages are borrowed read-only from the qualified PR1896 graph;
worktree-local Vite caches prevent donor mutation. Final validation ran after
rebasing onto main `b79892eacf6b0327468063245129cdfeb41abba5`, at implementation
`368ed4c31acce31e5976c00ab54022519e7e05e3`.

Actual commands and terminal excerpts:

```text
node --import tsx --test src/app/__tests__/gods-vision-events.test.mts
# pass 4
# fail 1

# pass 5
# fail 0

E2E_PORT=4287 VITE_VARIANT=full ./node_modules/.bin/playwright test e2e/gods-vision-mode.spec.ts --grep 'reopens|repeated' --reporter=list
3 failed
Expected: 1
Received: 0

E2E_PORT=4287 VITE_VARIANT=full ./node_modules/.bin/playwright test e2e/gods-vision-mode.spec.ts --reporter=list
10 passed (3.2m)

npm run test:repair12
# pass 117
# fail 0

bash scripts/agentic-validate.sh --tests test:repair12
# pass 117
# fail 0
Agentic validation gate passed.
Tests run: test:repair12

npm run bundle:check
✓ All bundle-size policies satisfied.

E2E_PORT=4287 VITE_VARIANT=full ./node_modules/.bin/playwright test e2e/gods-vision-mode.spec.ts --reporter=list
10 passed (3.2m)
```

The first browser green predates the explicit page-error assertion. The final
repeat includes it and the merged UI1933 changes. The named gate includes strict
lint, `typecheck:all`, secret scans, docs/roadmap checks and the production web
build. The complete browser command is separately evidenced above; it is not
represented as a named test executed by that gate.

Live roadmap reconciliation used a complete, non-truncated snapshot of 119 PRs
with candidate #1932 and returned `"blocking": []`. Overdue-task advisories remain
visible; no roadmap rules were changed.

Independent read-only `gpt-6.1-sol` review inspected the complete source/test diff,
plan/tracker/qualification, lifecycle callers and raw evidence. Its conclusion:
`No blocking findings.` It did not rerun suites or access the network.

## Detecting mutation

From a clean initial implementation commit `68d632d08c0a6e9f0302f390e1186e69b9e33b30`,
recorded `src/App.ts` SHA-256:

```text
a9a7f11e044974bfcd79fbda57026e9860462c6fa5f03bd976d67a6e3aca8a55
```

Removed the captured state and restored the unconditional return. The applied
`git diff` was inspected and saved before running the test. Actual counts:
**5 pass / 0 fail → 4 pass / 1 fail**, with
`one activation must create the replacement view` failing. Restored identical
bytes/checksum and confirmed an empty working tree. The checksum remains the
same after integration rebase. The three pre-fix browser reentry cases also
failed on unchanged production, each receiving zero containers after one
activation.

Raw logs, commands with timestamps/status, the applied mutation diff and hash
receipt are retained in private session evidence under `next-nov29c/ux077`.

## Limits, manual checks and rollback

These fixture runs intercept external requests. Expected provider-shape failures,
Tauri-unavailable warnings and Cesium geometry warnings remain in raw logs; no
live-provider or imagery acceptance is claimed. Native WebKit/GPU, installed
focus/key delivery and assistive-technology acceptance were not run. Initial-entry
in-flight races and focus redesign are outside this bounded post-entry repair.
No resource-leak profiling or all-variant/native equivalence is claimed.

When installed verification is separately authorized: enter via button, Escape,
then one G; exit through HUD, then one button; close via active G; repeat and
resize. Verify a single visible globe and working HUD each time. Releases and
deployment remain paused; installation remains separately held.

Rollback is the bounded PR revert; no storage or data migration is involved.
Proposed source commit: `fix: reopen an exited globe on the first activation`.
