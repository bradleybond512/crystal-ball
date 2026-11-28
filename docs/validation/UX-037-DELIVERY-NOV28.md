# UX-037 delivery qualification — November 28, 2026

Final review supersession: the initial reconciliation and 18-script evidence below
apply to `86be635a`. Two subsequently confirmed bypasses were repaired in the
authorized final cycle; [final repair QA](UX-037-FINAL-REPAIR-NOV28.md) records
295 passing tests, fresh affected gate and both detecting mutation proofs. The
earlier source-equivalence and 277-case statements are historical checkpoints.

Candidate #1923 is reconciled onto main
`e8412bce857e56e3e3611552a04723e971b2b140`, after the timeline and atlas stages.
The scanner and complete 277-case test file exactly match repaired preparation
`e76448febcbc8ca6bb6b3407060c473a3e4542c1`. The approved loop, switch, catch and
function-scoped var ownership repair is preserved without further source edits.

The sole inventory change removes the obsolete timeline badge z-index 8 entry,
whose source declaration was removed by the timeline stage. All other 213 entries
retain their exact fields, order, evidence and rationale. No baseline regeneration
or new allowance occurred. A read-only preflight reported only the expected stale
entry and missing evidence anchor; excluding that one entry yielded zero errors.
The applied removal diff is retained in the durable session packet.

Package commands, strict lint suffix, two existing lint-workflow steps and test
mapping edges are additive. Every inherited package field and mapping is retained.
Application/CSS, lockfiles, native/security/provider integration, timeline controls,
atlas extraction and the 69-file sidecar coverage remain unchanged. No conflicts,
new dependencies, schema changes or new rendering/focus behavior were introduced.

All 18 selected scripts and the named full gate passed. Historical original
32 mutation proofs and lexical repair proof `277 pass / 0 fail` → `264 pass / 13 fail`
→ `277 pass / 0 fail` remain historical; their applied diffs and restored checksum
are preserved in [repair QA](UX-037-LEXICAL-SCOPE-REPAIR.md). Scanner SHA-256 remains
`b49cd819964cc5119e361380291234c63c147f838168d34f2a3254defc5729db`.
Earlier failed attempts, halted gates and subsequent repairs are not erased.

The task remains MONITOR with review after November 29. Static declaration
ownership is not computed stacking, focus or accessibility acceptance. Full
runtime modal/banner, keyboard/focus, loading/empty/degraded/error and resized
window behavior, including installed native acceptance, remain open. No new UI
behavior is introduced; existing components own those paths.

Manual acceptance should exercise existing modals and critical banners across
keyboard/focus and window sizes in the installed app. Rollback reverts the bounded
scanner/inventory/policy addition without application or data migration; reverting
the lexical repair alone would restore its documented blind spot. Exact-tip
Sol/Sonnet review and all hosted gates remain required for protected closeout.

## Fresh validation

Node 22.23.1, full variant, UTC and canonical `/private/tmp`; existing verified
dependency symlink and lock unchanged. Actual focused output below; all scripts
exited 0 and were then rerun by the full gate:

```text
test:stacking
# pass 277
# fail 0
test:agentic-pipeline
# pass 86
# fail 0
test:desktop-identity
# pass 46
# fail 0
# pass 15
# fail 0
# pass 24
# fail 0
test:domain-retirement
# pass 147
# fail 0
# pass 58
# fail 0
# pass 3
# fail 0
# pass 252
# fail 0
# pass 2
# fail 0
test:e2e:ci-wiring
# pass 25
# fail 0
test:eslint-runner
# pass 10
# fail 0
test:install-scripts
# pass 63
# fail 0
test:main-sync-gate
# pass 27
# fail 0
test:roadmap-controller
# pass 135
# fail 0
test:sidecar-ci
# pass 515
# fail 0
# pass 35
# fail 0
# pass 16
# fail 0
test:workflow-security
# pass 127
# fail 0
test:supply-chain-gates
# pass 27
# fail 0
test:ux054
# pass 22
# fail 0
test:ux062
# pass 14
# fail 0
test:ux016
# pass 15
# fail 0
test:playback
# pass 14
# fail 0
test:globe
# pass 53
# fail 0
test:map-compatibility
# pass 26
# fail 0
```

`npm run lint:stacking -- --timing` emitted:

```text
Stacking inventory: 2174 files, 213 declarations, 0 errors
Cold scan: 4748 ms
```

This is an observed local scan duration, not a benchmark or performance promise.
The named gate invoked `bash scripts/agentic-validate.sh --tests` with all 18
scripts listed above and emitted:

```text
Agentic validation gate passed.
Tests run: test:stacking test:agentic-pipeline test:desktop-identity test:domain-retirement test:e2e:ci-wiring test:eslint-runner test:install-scripts test:main-sync-gate test:roadmap-controller test:sidecar-ci test:workflow-security test:supply-chain-gates test:ux054 test:ux062 test:ux016 test:playback test:globe test:map-compatibility
```

Strict lint (including the new inventory ratchet), all TypeScript configs, secret
scan, review configuration, docs, roadmap and production build passed. Existing
Vite module/timing warnings remain unsuppressed. No validation rule was weakened.
The selector reported zero unmapped paths. Package-driven dependency governance
scripts are included; selection is recorded separately from their execution.

No new browser or installed-app run is claimed for this tooling-only stage.
Application bytes are unchanged from the preceding current-main timeline/atlas
integration; its browser/atlas evidence is retained in the earlier delivery QA.
The combined five UI scripts above were freshly rerun on this final tree.

The durable session packet `next-nov28/ux037-delivery` contains preflight errors,
exact inventory removal, parent/source hashes and all raw test/gate logs. Normal
commit hooks and final exact-tip Sol/Sonnet reviews follow this code/evidence
commit; their later outcomes and hosted receipts are recorded separately.
