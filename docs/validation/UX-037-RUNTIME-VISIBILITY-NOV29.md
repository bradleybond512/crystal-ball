# UX-037 bounded runtime visibility follow-up

Assessment: 2026-11-30 UTC. Standard presentation correction, approved after source discovery, architect review, and a private browser reproduction. [Design](../plans/2026-11-29-ux037-replay-hidden.md). Full UX-037 and updated installed-app acceptance remain open; releases and deployment remain paused.

## Behavior and architecture

The real AlertReplayScrubber mounted with `hidden=true` but computed `display:flex`, occupying a hit-testable 34px bar before any replay action. A scoped `.replay-scrubber[hidden] { display: none; }` restores the existing closed-state contract. Component state, slider calculations, snapshots, close/toggle handlers, and stacking levels are unchanged.

CommandPalettePanel injected its CSS through an unnonced runtime style element. Read-only discovery traced nonce transformation in the exact installed Tauri source/binary. A paired Chromium fixture with actual components and same-origin linked production styles showed that adding a nonce source to style-src blocks that injection: one enforced `style-src-elem` violation (`blockedURI: inline`), a null style.sheet, static/zauto overlay, retained search focus, and input pointer hits intercepted by the app surface. The unsafe-inline control had fixed/z10005 styling and input hit ownership. The fixture confirms the styling/focus/pointer mechanism; its unstyled controls at the top are not an exact reproduction of the installed screenshot's visual absence. The effective installed response header was not captured.

The exact palette CSS now lives in the already eagerly imported `src/styles/library.css`; obsolete injection code and constants are removed from CommandPalettePanel. Lifecycle, catalog, keyboard and selectors are unchanged. No CSP, native configuration, provider, notification, or replay logic changes were made.

Metadata relocation retains 213 stacking declarations and the existing palette owner/10005 level. The six color literals move from the component allowance to library.css; total allowance remains 7770. After substituting the existing width constant with literal `400px` and trimming outer whitespace, before/after palette CSS SHA-256 is identical:

`3f131ba682f6a615fed6ef87fb15537574a8d593c30650da751a82a92987fd38`

## Tests and observed results

All qualified runs use Node `v22.23.1`, `PATH=/opt/homebrew/opt/node@22/bin:$PATH`, and `TMPDIR=/private/tmp`. The private node_modules directory links read-only packages from an exact-lockfile donor and keeps writable Vite caches local. No install or dependency changes were made.

`npm run test:ux032-browser -- --grep 'Alert Replay.*classic at 2048'` before the selector:

```text
Expected: "none"
Received: "flex"
1 failed
```

`npm run test:ux032-browser -- --grep 'Alert Replay|Command palette honors nonce CSP'` before the palette relocation, with the replay selector applied:

```text
2 failed
4 passed (23.1s)
```

Both palette cases failed the fixed-position assertion because computed position was static. The same command after relocation:

```text
6 passed (12.3s)
```

The four replay cases use the actual class with production styles at 2048×1111 and 640×360. They check initial/closed computed display, zero bounds, no pointer ownership, no focus/Tab entry, palette smoke, existing toggle/snapshot behavior, five-minute keyboard slider movement, close/exit, reopening and toggle-close. With Home visible, closed-state and palette checks run first; Home is then hidden before the existing replay lifecycle, preserving its existing higher stacking level. An initial test incorrectly expected open replay to win over Home and produced `2 failed / 2 passed (19.3s)`; that unsupported expectation was corrected with root authorization, without changing production stacking.

The two nonce-policy cases use same-origin stylesheet links, validate an allowed static nonce style, and exercise actual palette focus, pointer ownership, fixed viewport bounds, Tab/Shift+Tab, empty search, resizing and Escape. They assert no style-policy violations. The existing Smoke interaction job already runs this file; no routing or CI changes are needed.

`npm run test:repair12`:

```text
# tests 114
# pass 114
# fail 0
```

This includes existing real palette lifecycle/catalog loading, failure/retry, cancellation and keyboard tests. `npm run lint:colors`:

```text
[lint:colors] OK — 452 files with 7729 baselined literals, none exceeded. 7 file(s) improved — consider --update to ratchet the baseline down.
```

`npm run lint:stacking`:

```text
Stacking inventory: 2174 files, 213 declarations, 0 errors
```

The initial diagnostic shell default Node 26 run is exploratory only and excluded from qualification; its worker teardown stalled and was stopped. Qualified red/green evidence above was rerun on supported Node 22.

## Clean-tree mutation proofs

Both mutations started from clean committed `d6aa9f87a` on base `7827b4ad`. Each applied diff was inspected before running the targeted suite; neither mutation changed its tests. Each restoration matched the recorded SHA-256 and `test -z "$(git status --short)"` exited 0.

- Replay: remove only `.replay-scrubber[hidden] { display: none; }` from `src/styles/main.css`. Applied diff: `mutation-replay.diff`. `npm run test:ux032-browser -- --grep 'Alert Replay'` reports `4 failed`, each expecting display none and receiving flex: **4 pass / 0 fail → 0 pass / 4 fail**. Restored SHA-256: `2dced3faf8cb38a323a8979aeed32cb810f34a9bdabff9564859e9aac53397b0`.
- Palette: restore the original runtime style block/injection in `src/components/CommandPalettePanel.ts` and remove only the relocated block from `src/styles/library.css`. Applied diff: `mutation-palette.diff` (31 component lines added, 18 stylesheet lines removed). `npm run test:ux032-browser -- --grep 'Command palette honors nonce CSP'` reports `2 failed`, each expecting fixed position and receiving static: **2 pass / 0 fail → 0 pass / 2 fail**. Restored component SHA-256: `81013d3e9a34f93cf4cca89be3390b4b13f110bed12dbead6a2475a5e5d6a8c7`; stylesheet SHA-256: `839efb81ab0300df2926585fc64ac7389ac44856f23bf175608b9753dc9b98f5`.

The mutation commands used explicit session-artifact output directories to preserve failed screenshots/traces. Raw logs, applied diffs, and before/restored checksum files are retained under the session artifact directory.

Commit hooks completed `npm run typecheck:all` (`tsc --noEmit && tsc --noEmit -p tsconfig.api.json`), staged secret scanning, JSON/Markdown lint, and staged ESLint with exit 0 before the mutation checkpoint. The subsequent rebase onto merged #1921 (`efe3f6e9`) preserves all three source checksums above. The dependency donor was replaced by read-only links to the qualified #1921 graph, whose lockfile SHA-256 exactly matches the candidate: `9d5b361d164fedc3203c24a0f533c09c20e3a5244e6afa3b809b6ec1e5cc8816`. Its Vite caches remain private to this worktree.

## Final-base gate

Final base: merged #1896 `c0043698` (including #1921). The qualified read-only #1896 dependency donor exactly matches lockfile SHA-256 `145d5223589bb434a945bb3d2a3d05915de826526ea0629b47e56d3f7fd0a0a6`. All three mutation-source checksums remain unchanged after both dependency rebases.

Command: `bash scripts/agentic-validate.sh --tests "test:repair12 test:ux032-browser"`, with the Node 22 environment above, private browser port 4398 and session screenshot output. Exit status: **0**. Actual output:

```text
# tests 114
# pass 114
# fail 0
20 passed (47.2s)
Secret scan passed for 6324 file(s).
Stacking inventory: 2174 files, 213 declarations, 0 errors
✓ 5784 modules transformed.
✓ built in 15.43s
Agentic validation gate passed.
Tests run: test:repair12 test:ux032-browser
```

The gate completed lockfile validation, strict lint, both TypeScript configurations (`tsc --noEmit && tsc --noEmit -p tsconfig.api.json`), secret scanning, cross-agent configuration checks, documentation/roadmap checks and production build. The build also runs `tsc`. Logs retain the existing Node MockTimers/color-environment and Vite native-import warnings plus roadmap reminders; none caused the gate to fail, and no guard was relaxed.

Production artifact inspection confirms the emitted CSS contains fixed/inset-zero palette positioning, display flex, z-index 10005 and the hidden display-none rule. No emitted JavaScript contains the old `cmdk-v2-style` injection ID. An initial ad-hoc prefix check assumed a declaration order that the CSS minifier changes; inspection was corrected to compare the actual declaration map. Values and browser assertions were not changed. See session `build-style-evidence.json`.

This gate ran with the final production/test files. Subsequent edits are evidence/tracker documentation only; commit hooks rerun typechecks and the relevant documentation checks. Preliminary independent review found no blockers and independently verified code/hash/mutation evidence. Final tip review and actual Sonnet verdict are required before publication; their exact conclusions are recorded separately to avoid modifying reviewed code afterward.

## Limits, manual verification and rollback

No updated native/WebKit build was installed or tested. After separately authorized installation, verify the palette is visibly centered and interactive after Cmd+K, hides on Escape, and the untouched native style policy remains enforced. Verify Replay is absent before opening, opens from its existing control in Classic, accepts slider input, and disappears when closed. Home's existing higher stacking level is preserved; this change does not claim open replay pointer access above Home.

Rollback is a revert of the scoped selector, static CSS relocation and their corresponding metadata/tests. No stored data, migration, cleanup, or network provider changes are involved. Reverting restores the two known visibility defects.

Raw logs, screenshots, private nonce-probe JSON and checksum metadata are in the session artifacts under `next-nov29c/replay-hidden/` and `next-nov29c/palette/`.
