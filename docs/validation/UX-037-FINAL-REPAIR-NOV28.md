# UX-037 final review repair — November 28, 2026

This is authorized repair cycle 2, following the earlier lexical-scope repair.
Publication of `86be635ae612d49ab1d026a782eb94177803147f` stopped when final review
identified two scanner bypasses. Sonnet listed them as non-blocking, but direct
reproduction and independent Sol review confirmed both as blocking P2 defects.
Previously reviewed bytes did not make either acceptable. The parent authorized
these bounded corrections and the architect confirmed the existing contract.
No third automatic repair cycle is allowed if a blocker remains.

## Confirmed defects and bounded correction

A Node 22 subprocess through a symlinked checkout silently exited 0 without
running the CLI, while canonical invocation rejected the same unowned declaration
with exit 1. Compare canonical filesystem paths for both module URL and argv;
an argv existence guard preserves stdin/import-only use. Source/inventory path
containment and symlink rejection within scanned files are unchanged.

Actual Chromium 147.0.7727.15 CSSOM execution confirmed
`setProperty('Z-INDEX', '9')` sets `style.zIndex` to `9`, while the scanner emitted
no declaration or error. Custom `--Z-modal` remained distinct from `--z-modal`.
Recognize case-insensitive standard `z-index` only at the CSSOM call boundary,
retaining original anchor spelling. The dynamic fallback recognizes that same
case family as unsupported; boundaries exclude uppercase custom-property names.
Global JavaScript matching and the exact custom `--z-` convention are unchanged.

Only four scanner lines change, plus 18 focused cases. The original 277-case test
content, lexical loop/switch/catch/var repair and all 213 current inventory entries
remain intact. No inventory regeneration, application/native source, dependency,
lock, permission, storage, workflow or package-mapping changes occur in this repair.

## Tests, gate and mutations

Tests were added before the scanner change. The 18 new cases emitted `5 pass /
13 fail`: five literal names (including escapes/wrappers/templates), two dynamic
names and six symlink CLI cases failed. Existing case-sensitive/custom-property,
ordinary JS, import-only and preserve-symlinks-main controls passed. After repair:

```text
npm run test:stacking
# tests 295
# pass 295
# fail 0

npm run lint:stacking
Stacking inventory: 2174 files, 213 declarations, 0 errors

Agentic validation gate passed.
Tests run: test:stacking test:agentic-pipeline test:workflow-security test:roadmap-controller
```

The affected direct suites emitted 295/0, 86/0, 127/0 and 135/0. Source/test ESLint
exited 0. The named full gate reran those suites, strict lint, all type configs,
secrets, docs, roadmap and production build. Normal commit hooks passed on repair
source `40746773f3ccebe2d78c14f9c8a8681fd9423a2d`.

Each mutation began with an empty `git status --short`. Only the existing
node_modules symlink was locally ignored; no source/test/evidence exclusions or
tracked policy changes were made. Each applied diff was inspected before running
the complete suite. Both proofs restore the exact source hash and empty status:

| Reverted fix | Baseline | Mutated | Restored |
| --- | ---: | ---: | ---: |
| CSSOM literal/dynamic case recognition | 295 / 0 | 288 / 7 | 295 / 0 |
| Canonical CLI entry-point comparison | 295 / 0 | 289 / 6 | 295 / 0 |

Restored scanner SHA-256:
`2b3ac0fdc4313e291cb3f13d243bca64670992601de54fd1e74334f1fcdd5a51`.
Inventory remains SHA-256
`844d5104888ed8e9f8cbc8cd51cda2cb6815325b8dbf795903d8815360d58634`.
The [proof receipt](UX037-FINAL-REPAIR-PROOF.json) embeds both applied diffs,
actual failures, restored counts and checksums. Raw logs and browser/CLI repros
are retained under session `next-nov28/ux037-delivery/cycle2`.

The original 32 mutations and lexical `277/0 → 264/13 → 277/0` proof remain
historical. The earlier 18-script current-main gate and five combined UI suites
remain valid evidence for unchanged application/policy integration; this repair
reran the four affected suites and complete gate, not all 18 scripts again.

## Acceptance and rollback

Final exact-tip Sol/Sonnet reviews and all hosted workflows are still required.
A surviving blocker stops delivery for escalation. No new browser/native runtime
acceptance is claimed; the CSSOM reproduction only establishes property semantics.
Computed stacking, modal/banner/focus and installed acceptance remain open under
MONITOR. Existing scan exclusions, dynamic/alias limitations and branch-controlled
policy are not a tamper-proof guarantee. Node 22 remains the actual workflow target.

Rollback removes the bounded ratchet integration without application migration.
Reverting either final repair alone restores its demonstrated bypass and is not
equivalent qualification. No release, deployment, installation or cleanup occurred.
