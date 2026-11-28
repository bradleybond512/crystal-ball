# UX-073 delivery qualification — November 28, 2026

Candidate #1926 is reconciled onto current main
`2a8b9bbf49fd240506da777053df146c2a5e1322`, following the timeline stage. All two
production files, characterization test and frozen fixture match the original
reviewed source `2a1281f4eb8c09c232448e646d912223c628d852` byte for byte.
The current map/test baseline equals the original pre-extraction baseline.
Only the atlas test mapping is appended; package/locks, every inherited mapping,
other roadmap tasks and security/native/provider integration are preserved.
No conflict, new runtime behavior, dependency or design adjustment was needed.

Fresh validation and direct same-environment comparisons passed.
The pre-extraction full build passed. The existing three map harness cases emitted
`3 passed (47.5s)`. Baseline canvas is 704 by 32 with 7,369 nonzero-alpha pixels,
RGBA SHA-256 `6b1ea2595ee6b88cb8a21e4db72d2eab8df46aea94ebd649444180323c54fdff`.
Candidate pixels and PNG bytes are identical. The candidate smoke emitted
`3 passed (48.3s)` for the same boot, nonempty-layer and repaint-loop cases.
Durations are not controlled latency benchmarks or a startup improvement claim.
This baseline was captured from the reviewed timeline branch, whose merged tree
was subsequently verified identical. Chromium 147.0.7727.15 used a 1280 by 720
viewport; atlas capture blocked external requests.

The original 12 mutation proofs and original 52-script execution are historical,
not rerun claims. Earlier dependency-link failures and restored proofs remain in
[integration QA](UX-073-SAFE-INTEGRATION.md). The existing donor symlink is unchanged;
Node 22 uses the matching lock and canonical `/private/tmp`.

The task remains MONITOR. Full real map/browser and installed WKWebView acceptance
remain open; fixture smoke and atlas pixels do not establish full application
ordering, performance or native focus. Loading, empty, degraded, error, keyboard,
focus and resize behavior retain existing component ownership. Review after
November 29, 2026; broader extractions require separate approval.

Manual acceptance: nonempty layers, context recovery, map keyboard/focus and
resizing on the installed app. Rollback reunites the original atlas block and
removes its import/module while preserving characterization expectations. No
stored-data migration is needed. Exact-tip independent reviews and all hosted
checks remain required before protected closeout.

## Fresh validation

Node 22.23.1, full variant, UTC, fixed build timestamp
`2026-11-28T00:00:00.000Z`, matching installed dependencies and canonical temp path.
Every focused script exited 0, both directly and in the named full gate:

```text
test:map-compatibility: # pass 26 / # fail 0
test:local-basemap: # pass 17 / # fail 0
test:map-clarity: # pass 27 / # fail 0; # pass 7 / # fail 0
test:ux016: # pass 15 / # fail 0
test:ux062: # pass 14 / # fail 0
test:playback: # pass 14 / # fail 0
test:globe: # pass 53 / # fail 0
Agentic validation gate passed.
Tests run: test:map-compatibility test:local-basemap test:map-clarity test:ux016 test:ux062 test:playback test:globe
```

Command: `bash scripts/agentic-validate.sh --tests "test:map-compatibility test:local-basemap test:map-clarity test:ux016 test:ux062 test:playback test:globe"`.
The gate passed strict lint, all types, secrets, docs, roadmap and production
build. Source/test ESLint separately exited 0. Existing Vite and fixture warnings
were retained; no rules, golden expectations or frozen fixture bytes changed.
Baseline `build:full` and candidate gate `build` both execute TypeScript and Vite
with the same explicit full variant and timestamp. Both bundle checks emitted
`✓ All bundle-size policies satisfied.`

| JavaScript measurement | Raw baseline / candidate | Gzip baseline / candidate |
| --- | ---: | ---: |
| Total, 126 chunks | 19,180,997 / 19,180,997 | 5,375,658 / 5,375,514 |
| HTML eager preload | 7,441 / 7,441 | 3,812 / 3,807 |
| DeckGL chunk, non-eager | 184,791 / 184,791 | 51,447 / 51,323 |

Exact cache/drawing continuity remains characterized: 22 symbols, 354 operations,
21 paired consumers, lazy first use, stable identity, both accessor orders and
failure/retry. The fixture hash remains
`03b3c75049ef7b43ec4f9c5765f40ed99b9d8f2d4dd20559a7420fb0a4653d97`.
No performance improvement is inferred from compressed-size variation.

The durable session packet `next-nov28/ux073-delivery` contains raw gate/test
logs, paired pixels, bundle measurements and byte-preservation provenance.
Normal commit hooks and fresh exact-tip Sol/Sonnet reviews follow this evidence
commit; those later results are recorded separately, not predicted here.
