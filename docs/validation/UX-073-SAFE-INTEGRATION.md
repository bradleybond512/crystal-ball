# UX-073 safe integration — November 28, 2026

November 28 delivery supersession: the preparation below is historical. Current
main reconciliation, fresh comparisons and remaining acceptance are recorded in
[delivery QA](UX-073-DELIVERY-NOV28.md). Earlier failures and proof counts remain
unchanged; they are not new execution results.

Candidate #1926 replays the reviewed icon-atlas extraction on main
`0999cda5a433324e202c20e7142076fa978128d0`. Reviewed source:
`2a1281f4eb8c09c232448e646d912223c628d852`. Original branch
`codex/ux073-module-scope` remains at
`4dfc9ba3255070775c3115820458be09e3e4b572`; its clean worktree is reused on the
new branch `codex/ux073-safe-merge-nov28`.

Both production files, characterization tests and frozen fixture match reviewed
bytes exactly. Current main's pre-extraction map and test equal the original
baseline. The only mapping addition covers the new atlas module. Package commands,
locks, current security/native/SPC and dependency-policy changes and every other
task's metadata remain unchanged. No UX-076 correction or old verdict is replayed.

The extraction preserves 22 icons, 354 drawing operations, all 21 paired layer
consumers, lazy allocation, cache identity, failure/retry and the lazy map import
boundary. The type-only DeckGL boundary remains exactly as reviewed. There is no
new behavior or design adjustment in this replay. Loading, empty, degraded,
error, keyboard, focus and resized-window behaviors retain existing ownership.

Fresh map suites, the named full gate, bundle budget and three fixture browser
smoke cases passed. Final exact-tip independent review remains pending. The
original 12 mutation proofs, 52 selected scripts and paired pixel/bundle comparisons
remain historical; they have not been rerun here. Full current-main paired
browser/bundle comparison and installed map acceptance remain open. The task is
MONITOR with review after November 29, 2026.

Dependency setup briefly created a symlink cycle because UX074 already linked
through this worktree. The first npm invocation exited 194 without TAP; a direct
diagnostic retry reported 0 pass / 1 fail with missing TypeScript. Restoring the
exact original link resolved the cycle; lock equality and actual module resolution
were verified. No dependency installation or source repair was required. Fresh
results after that restoration are recorded separately.

Manual acceptance: exercise nonempty map layers, initial boot and context recovery,
keyboard/focus and window resizing; compare atlas pixels and bundle/lazy boundaries
on matching environments, then qualify the installed app. No application/profile,
merge, install, release or deployment action was performed in this preparation.
Rollback reunites the original block and removes its import/module while retaining
frozen characterization expectations; no stored-data migration is needed.
Proposed PR summary: isolate icon drawing/cache ownership without changing pixels,
allocation behavior, map consumers or provider/native boundaries.

Current main advanced with the UX-062 merge. The replay required only a mechanical
append conflict in test mappings: all current-main mappings were retained and
the atlas mapping appended. Production map/test baseline and root lock were
unchanged. The refreshed canonical dependency donor has the identical root lock;
its original verified symlink chain is preserved.

## Fresh qualification

Node 22.23.1, full variant and UTC; canonical `/private/tmp`. Actual output:

```text
npm run test:map-compatibility
# tests 26
# pass 26
# fail 0

npm run test:local-basemap
# tests 17
# pass 17
# fail 0

npm run test:map-clarity
# tests 27
# pass 27
# fail 0
# tests 7
# pass 7
# fail 0
Agentic validation gate passed.
Tests run: test:map-compatibility test:local-basemap test:map-clarity
```

The gate executed strict lint, typecheck, secret scan, configuration, docs, roadmap
and build checks. Targeted source/test ESLint also exited 0. Current bundle output:

```text
chunks: 126
total:  5.12 MB / 6.00 MB
eager:  3.7 KB / 2.85 MB  (5 chunks, 7.3 KB raw)
✓ All bundle-size policies satisfied.
```

Existing map-harness boot, nonempty-layer and repaint-loop cases ran with one
Chromium worker (Chrome for Testing 147.0.7727.15) at 1280 by 720. Actual summary: `3 passed (52.0s)`. No golden
expectations changed. This fresh candidate smoke run is not a new paired pixel or
startup-performance comparison. The source still emits exactly 7,565 bytes equal
to the original atlas block, SHA-256
`76e4d0070fc72597f3eec6aa7be9f92239f5a827313b735100dc56854cc947f1`.
The frozen fixture remains SHA-256
`03b3c75049ef7b43ec4f9c5765f40ed99b9d8f2d4dd20559a7420fb0a4653d97`.

The current selector names 52 scripts with zero unmapped paths; selection is not
execution. This preparation reran the three map scripts above, not that broader
52-script set. Fresh fetch before commit confirmed the recorded main base.
[Provenance](UX073-SAFE-PROVENANCE.json) preserves exact reviewed bytes and scope;
[validation](UX073-SAFE-VALIDATION.json) records output and log hashes. Normal
commit hooks remain enabled; no review verdict or publication is claimed.
