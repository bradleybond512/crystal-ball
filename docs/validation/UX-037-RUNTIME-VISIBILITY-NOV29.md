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

The four replay cases use the actual class with production styles at 2048×1111 and 640×360. They check initial/closed computed display, zero bounds, no pointer ownership, no focus/Tab entry, palette smoke, existing toggle/snapshot behavior, five-minute keyboard slider movement, close/exit, reopening and toggle-close. With Home visible, closed-state and palette checks run first; Home is then hidden before the existing replay lifecycle, preserving its existing higher stacking level. An initial test incorrectly expected open replay to win over Home and produced `2 failed / 2 passed (19.3s)`; that unsupported expectation was corrected with root/architect authorization, without changing production stacking.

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

## Remaining validation

Clean-tree mutation proofs, full browser suite, named agentic gate, typechecks, independent review and actual Sonnet verdict are pending. No completion or publication claim is made by this checkpoint.

## Limits, manual verification and rollback

No updated native/WebKit build was installed or tested. After separately authorized installation, verify the palette is visibly centered and interactive after Cmd+K, hides on Escape, and the untouched native style policy remains enforced. Verify Replay is absent before opening, opens from its existing control in Classic, accepts slider input, and disappears when closed. Home's existing higher stacking level is preserved; this change does not claim open replay pointer access above Home.

Rollback is a revert of the scoped selector, static CSS relocation and their corresponding metadata/tests. No stored data, migration, cleanup, or network provider changes are involved. Reverting restores the two known visibility defects.

Raw logs, screenshots, private nonce-probe JSON and checksum metadata are in the session artifacts under `next-nov29c/replay-hidden/` and `next-nov29c/palette/`.
