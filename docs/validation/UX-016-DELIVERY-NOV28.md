# UX-016 — November 28 serial delivery

This supersedes the earlier preparation checkpoint for Candidate #1922.
Base: `35e45faa378662f23826007ef6269d4a710b33d6`, after RSS and UKPN integration.
Prepared tip: `f428ab41ac04e53b0600dad38a272defc2e458e4`.
Original reviewed source: `b6626ab46b7cea9907a2eea75a34f1fcf7f9b418`.

## Preserved scope

The five production files and focused test are byte-identical to the prepared
and original reviewed source. All five base production files still equal their
pre-feature baseline. No source conflict or behavior change was introduced in
reconciliation. The package adds only `test:ux016`; existing scripts and mappings
are preserved. Only UX-016's section and tracker row are changed. The inherited
69-suite sidecar inventory, locks, providers, native/security changes and all
other task metadata remain untouched. Existing branches and recovery refs remain.

The previous integration logs, 54-suite selection and 19 mutation proofs remain
historical evidence. They are not relabeled as executions on this new base.
The original UX-076 correction and old verdict were not replayed.

## Current verification

Node 22.23.1 with canonical TMPDIR `/private/tmp`; existing dependencies from
`~/.crystalball-main-sync/repo/node_modules` reused after exact root-lock equality.
No dependency installation or donor mutation. Actual fresh output:

```text
npm run test:ux016
# tests 15
# pass 15
# fail 0

npm run test:ux062
# tests 14
# pass 14
# fail 0

npm run test:playback
# tests 14
# pass 14
# fail 0

npm run test:globe
# tests 53
# pass 53
# fail 0

npm run test:map-compatibility
# tests 17
# pass 17
# fail 0

node --test tests/sidecar-ci-inventory.test.mjs
# tests 15
# pass 15
# fail 0
bash scripts/agentic-validate.sh --tests "test:ux016 test:ux062 test:playback test:globe test:map-compatibility"
Agentic validation gate passed.
Tests run: test:ux016 test:ux062 test:playback test:globe test:map-compatibility
```

The named gate exited 0, including strict lint, lockfile, all TypeScript configs,
secrets, review configuration, docs, roadmap and production build. Existing
bundler/import advisories remain visible. No assertion or gate was weakened.
The sidecar fixture confirms 69 files assigned once in groups `[22, 6, 41]`.

Chromium 147.0.7727.15 ran the actual controller and HUD with a stub Cesium clock
and data manager. At 1280×720, 390×844 and 800×400 the HUD stayed within the
viewport. Native ArrowLeft moved the cursor exactly 1000 ms and preserved focus;
Play/Pause/Latest updated shared state and Latest emitted the null filter. No
page errors occurred. This was a bounded DOM/layout smoke, not full World Stage,
real WebGL, screen-reader or installed acceptance. External requests were blocked.

The durable packet is `next-nov28/ux016-delivery` in the session evidence
directory: per-suite and gate logs, source SHA-256 provenance, browser receipt
and three screenshots. Exact-tip Sol/Sonnet reviews and hosted checks remain
required after this code/documentation commit. The original 19 mutation proofs
remain historical; this integration changes no production or focused-test bytes.

## Acceptance and rollback

This bounded control stage remains MONITOR with review after November 29.
Full opacity/arrival/4D composition, complete reset, true historical positions,
ordinary map support, real WebGL layout, VoiceOver and installed macOS acceptance
remain open. Fixtures use real controller/HUD/bridge code with peripheral stubs;
they do not establish native or real WebGL acceptance.

Manual acceptance must exercise narrow/wide layouts, keyboard/native focus,
playback/seek/Latest, hidden pause and exit/re-entry. Reaching the fixed anchor
keeps selected mode; Latest is required to include later-arriving timestamps.
Slider `step=1000` is one second in millisecond epoch units. Manager construction
precedes controller mount; filtering does not require asynchronous registration.
Screen-reader speech and zero-retained-event caveat discoverability remain
manual acceptance items, not newly claimed results.

Rollback is a scoped revert of this UI/test stage, with no migration or change to
the inherited security/native/provider baseline. Publication requires genuine
exact-tip review, all hosted workflows and the protected closeout script.
