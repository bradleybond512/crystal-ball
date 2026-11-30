# UX-078 — Bounded phase diagnostics evidence

Follow-up [#1935](https://github.com/bradleybond512/crystal-ball/pull/1935) claimed
before implementation, after merged DPR repair #1934. Standard, Medium risk.
Main cf5c5b4bd0 renders textured Earth and supports Escape/reentry on Bradley's
Mac; observed 7.574s and 12.447s timer gaps keep responsiveness acceptance open.
Those gaps include the normal one-second interval and are not frame duration.

## Change and limits

Only production changes: GodsVisionView measures successful entry/exit phases;
CesiumGlobe owns four removable scene-event listeners, counters and maxima.
Existing logToDesktop receives one fixed `[globe-perf] enter` and one
`[globe-perf] exit` numeric context per successful lifecycle. No per-frame logging,
new timers/rAF, stored profiles, provider data, identifiers, coordinates, tokens,
URLs, dependencies, native transport, forced renders or readPixels.

Enter fields: startMs, endMs, initializeElapsedMs, setupElapsedMs. Exit fields:
startMs, endMs, handlersMs, resourcesMs, viewerMs, updates, renders, updateMaxMs,
renderMaxMs, cycleMaxMs, betweenMaxMs. Numbers are rounded nonnegative integers;
contexts remain below the existing 500-character budget. Counts distinguish
updates from renders. Skipped-render updates do not invent completed renders.
Listeners detach and state resets before viewer destruction; stale callbacks
cannot mutate a later lifetime. Existing cleanup order and thrown errors remain.
Failed initialization or cleanup does not emit a successful summary.

Elapsed intervals are not CPU timings. Initialization includes awaited work;
scene callbacks may contain JavaScript and GPU waits. betweenMaxMs includes
unknown idle/scheduling/outside-callback time. Its boundary is consumed by the
first subsequent preUpdate, so skipped-render work cannot overlap that interval. CesiumWidget initializeFrame,
clock.tick and DataSourceDisplay.update occur before Scene.render and are not
measured by these listeners. Exit ends before the later container.remove() and
accessibility/layout aftermath. These are not whole input-latency measurements.
Loading/empty/degraded/error views, camera, keyboard/focus, resize and variants
retain existing behavior. Full native performance acceptance remains MONITOR.

## Actual validation

Evidence directory: `/Users/bradleybond/.codex/visualizations/2026/11/01/01a198d2-bc4c-72e3-b3e6-09b3625b5098/next-nov29g/globe-diagnostics/`.
Raw commands/timestamps/statuses in commands.json and named logs. Initial test-first
red is also retained in `next-nov29e/globe-repro/diagnostic-red.log`.

- Before production edit, `node --test --import tsx src/app/__tests__/gods-vision-events.test.mts`: `# pass 6`, `# fail 4` (missing tracking methods and enter/exit summaries).
- Initial implementation: `# pass 10`, `# fail 0`; final strengthened focused suite: `# pass 11`, `# fail 0`.
- `npm run test:repair12`: `# pass 123`, `# fail 0`.
- `npm run typecheck:all`: exit0.
- `E2E_PORT=4298 npx playwright test e2e/gods-vision-mode.spec.ts`: `13 passed (5.5m)`. This run preceded the single timing-boundary reset below; renderer behavior was unchanged.
- Clarified next-preUpdate boundary: focused `# pass 10`, `# fail 1` (expected11ms, actual31ms), then one reset produced `# pass 11`, `# fail 0`.
- Final `bash scripts/agentic-validate.sh --tests test:repair12`: `# pass 123`, `# fail 0`, `Agentic validation gate passed.`, `Tests run: test:repair12` (exit0), including final source typechecks/build.
- Fresh live roadmap snapshot: 14 open main PRs plus108 references,121 total entries, candidate1935; `blocking: []`, exit0.

Tests execute actual extracted methods with controlled clocks/events and fake
resource constructors. They verify exact numeric fields/values/size, rounding,
copy isolation, skipped renders, no new scheduling/per-frame IPC, listener removal,
stale callbacks, cleanup order and exception behavior. The full browser suite
exercises existing real globe interaction, resize, Earth pixels and teardown.

## Detecting mutations and review

Each mutation began at clean commit `75f0285d1d9f3033ca038649e44728cae8c0c310`,
with shasum recorded and the applied diff inspected before the focused command.
Each changed **11 pass / 0 fail → 10 pass / 1 fail** (exit1):

- GodsVisionView initialize duration changed to whole-entry elapsed: expected7ms, actual18ms.
- CesiumGlobe omitted consumed postRender boundary: expected11ms, actual31ms.
- CesiumGlobe destroy omitted listener removal: expected0 listeners, actual1.

Every restore matched original bytes and empty `git status --short`:
GodsVisionView SHA256 `ba28aa28e266f5517bf532f15fdc9aed4d1b07e7e4ef7d719a160d1aefe0d1c1`;
CesiumGlobe SHA256 `bd76e548ed99c2379a41f0437fcf4f394e26861ba364ae819f47a97bae46eaba`.
Actual applied diffs, raw failed assertions, command and restoration metadata are
retained in `mutation-{initialize-phase,interval-boundary,listener-cleanup}.{diff,log,json}`.

Exact-tip independent Sol and genuine Sonnet review remain publication gates;
actual conclusions are preserved externally and the required Sonnet verdict pins
the reviewed parent. No native performance improvement is claimed by these tests.

## Native follow-up and rollback

After protected merge and required main checks, rebuild through the existing
signed Mac installer and capture only allowlisted aggregate lifecycle fields.
Check visible Earth, rotation, exit/reentry and responsiveness. Parent owns this
cycle. A later performance repair must be justified by measured evidence; this
instrumentation does not close it. Revert these two-file diagnostics independently
of the DPR repair if necessary. No migration or user-state changes. Releases and
deployment remain paused.

PR summary: Add bounded numeric globe lifecycle and scene diagnostics to locate
remaining native delay, preserving behavior and privacy. Fixed summaries,
constant-space counters and listener cleanup are tested; no performance fix or
full acceptance is inferred.

## Hosted fixture compatibility repair — cycle 1

First hosted smoke run at verdict tip4a36136e1 reported `# pass 16618`,
`# fail 3`. All three failures came from UX-016's peripheral fixture treating
newly imported logToDesktop as a class. Local `npm run test:ux016` reproduced
`# pass 12`, `# fail 3`. Its callable logger and zero-valued Cesium performance
snapshot fake now match the real interfaces: `# pass 15`, `# fail 0`.
Existing timeline, keyboard, controller and reentry assertions remain unchanged.
No production source changed. The expanded named gate includes both Repair12
and UX-016: `# pass 123`, `# fail 0`, `# pass 15`, `# fail 0`,
`Agentic validation gate passed.` (exit0), including all typechecks and build.
Final exact-tip reviews and fresh hosted checks remain required.
Raw evidence: `ci-smoke-failed.log`, `ux016-fixture-red.log`,
`ux016-fixture-green.log` and `repair-gate.log` in the same evidence directory.
