# UX-078 — Bounded globe phase diagnostics

Status: [draft #1935](https://github.com/bradleybond512/crystal-ball/pull/1935)
published before implementation. [Validation evidence](../validation/UX-078-GLOBE-PHASE-DIAGNOSTICS.md)
records bounded diagnostic correctness; native delay remains open.
Standard, Medium risk. Baseline main `cf5c5b4bd0` includes merged DPR repair #1934.
User authorized fixing the globe and rebuilding/native verification; releases and
deployment remain paused. UX-078 remains MONITOR, not completed by diagnostics.

## Goal and limits

Attribute remaining installed globe delay using fixed numeric lifecycle summaries
and constant-space scene timing counters. Native main `cf5c5b4bd0` now renders textured, bright Earth through entry,
rotation and reentry; Escape and G work. Performance remains open: observed timer
gaps of 7.574s and 12.447s include the normal one-second interval and cannot be
called frame duration or attributed to a callback. Instrumentation alone is not
a repair.
No raw entity data, IDs, coordinates, provider contents, URLs, profile or credentials
are recorded. Existing log bridge transports summaries, without new storage or IPC.

`performance.now()` measures elapsed intervals, not CPU time. Awaited initialize
includes idle/network time. Scene sections may include JavaScript and GPU waits.
CesiumWidget initializeFrame, clock.tick and DataSourceDisplay.update run before
Scene.render and are unmeasured by scene callbacks. The interval between prior
postRender and next preUpdate is unknown idle/scheduling/outside-callback time,
not an attribution to rendering or a frame-duration metric.

## Exact design

Only production files: `src/components/GodsVisionView.ts` and
`src/components/CesiumGlobe.ts`.

Successful enter emits one fixed `[globe-perf] enter` log through existing
`logToDesktop`, with numeric `startMs`, `endMs`, `initializeElapsedMs`,
`setupElapsedMs`. Successful exit emits one `[globe-perf] exit` with numeric
`startMs`, `endMs`, `handlersMs`, `resourcesMs`, `viewerMs`, `updates`, `renders`,
`updateMaxMs`, `renderMaxMs`, `cycleMaxMs`, `betweenMaxMs`. Context is shorter than
500 characters. Fixed labels and rounded numbers only. Preserve existing cleanup
order and thrown errors; diagnostics do not catch or mask application failures.
Exit ends before destroy() later removes the container and before accessibility/
layout aftermath; it is not whole input latency.

Measure cleanupHandlers separately, then remaining cleanup through dataManager,
then viewer destruction. Capture the scene snapshot before destroying the viewer.
CesiumGlobe registers preUpdate/postUpdate/preRender/postRender listeners after
initialization. Retain counters and maxima only: updateMax covers preUpdate to
postUpdate; renderMax covers preRender to postRender; cycleMax covers preUpdate
to postRender; betweenMax covers prior postRender to next preUpdate, skipping the
first absent boundary and consuming it at that first preUpdate. Skipped-render
updates never fabricate render counts or extend an already-consumed interval.
Remove all diagnostic listeners and clear timing state on destroy.

No per-frame logs, retained frames, new timers/rAF, forced renders/readPixels,
scheduler changes, native changes, dependency changes or provider changes. Keep
DPR repair, camera, imagery, focus/keyboard, loading/empty/degraded/error displays,
resize and rendering behavior intact. No new UI state or variant divergence.

## Owners and validation

- UI owner: the two production files and UX-078 documentation, after draft claim.
- Test owner: append actual-method/fake-clock/event tests to existing
  `src/app/__tests__/gods-vision-events.test.mts`, preserving existing cases.
- Parent: signed accepted-main rebuild and aggregate-only native verification.

Tests first: exact summary fields/count/size, known phase spans, skipped renders,
maxima, between-callback interval, no per-frame IPC, listener cleanup, no updates
after destroy and preserved failure/order behavior. Record actual red before
production. Run focused tests, Repair12, full globe browser and named validation
gate/typechecks. One heavy chain at a time. Three clean-tree mutations must detect
phase timing, event-boundary and listener-cleanup omissions; record applied diffs,
red counts and identical restored hashes. Exact-tip Sol and genuine Sonnet reviews,
verdict and protected closeout remain required; report concrete result before push.

## Acceptance and rollback

Accept only bounded diagnostic correctness and lifecycle preservation. Remaining
native performance acceptance stays open until a reproducible installed cycle
attributes delay and a separately justified repair passes. Missing summaries on
failed initialization/cleanup are not successful completion evidence. Revert this
instrumentation independently of #1934; no migration or user-state change.
