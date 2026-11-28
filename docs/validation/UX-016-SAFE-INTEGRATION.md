# UX-016 — Protected integration preparation

November 28 delivery supersession: the preparation below is historical.
[Current delivery evidence](UX-016-DELIVERY-NOV28.md) records the final
reconciliation onto the merged security, native, RSS and UKPN baseline.
The original unrelated UX-076 metadata edits remain excluded.

November 28, 2026. Bradley authorized safe protected merges and a new Mac build.
This preparation replays only the previously approved current-record timeline
control stage from Candidate #1922. Full timeline and installed acceptance remain
OPEN under MONITOR; review after November 29.

## Provenance and scope

Integration base: `05231e11dd` (canonical main at assignment).
Original reviewed code/evidence: `b6626ab46b7cea9907a2eea75a34f1fcf7f9b418`.
Original verdict: `8280f2e916d43a9cef8a6942cc69b66da53b80c6` is retained on its
original branch and was not replayed or treated as review of this integration.
The original `roadmap-next-nov25` worktree remains untouched.

[SHA-256 provenance](UX016-SAFE-PROVENANCE.json) confirms all five production
files at the integration base equal the original `ffb3f3ccb4` feature base.
The replayed production files and focused test equal the reviewed candidate
byte for byte. No source conflict or semantic design change was required.
The package change adds only `test:ux016`; all other scripts, existing test
mappings, dependency locks, unrelated roadmap text and native/security changes
remain unchanged. The original unrelated UX-076 tracker edits were not replayed.

The approved design, brief and original QA are historical records with a dated
integration note. Their 19 mutation proofs, 54-suite run and earlier audit/hold
statements are not represented as fresh results or current security findings.
Current integration uses the already-reviewed native/security main baseline.

## Fresh validation

Node 22.23.1; canonical realpath TMPDIR. Existing UX074 root dependencies were
symlinked after exact root package-lock equality. No installation, dependency
change, network provider probe, profile access or application launch was needed.
Fresh commands and actual output:

```text
npm run test:ux016
# tests 15
# pass 15
# fail 0
npm run test:playback
# tests 14
# pass 14
# fail 0
npm run test:globe
# tests 53
# pass 53
# fail 0
npm run typecheck:all
> tsc --noEmit && tsc --noEmit -p tsconfig.api.json
(exit 0)
bash scripts/agentic-validate.sh --tests 'test:ux016 test:playback test:globe'
Agentic validation gate passed.
Tests run: test:ux016 test:playback test:globe
```

Direct ESLint on all four changed TypeScript components and the focused test
also exited 0. The full gate ran lockfile validation, strict lint, all type
configurations, secret scan, cross-agent configuration, docs/roadmap checks and
the production build. Existing extensionless-import and bundler timing warnings
were emitted without suppression. The cross-agent configuration pass is not an
independent review result.

The roadmap parser reports `MONITOR`, `evidencePrs: [1922]`,
`reviewAfter: 2026-11-29` and no errors. The only PR evidence is the candidate;
the original unrelated UX-076 correction was excluded. Before this local commit,
a fresh canonical fetch resolved main to
`05231e11dd8a5f3417bf5d13b1e0fe677454424a`, exactly this preparation's base.

[Validation manifest](UX016-SAFE-VALIDATION.json) records commands, results and
raw-log SHA-256 values. The original 54 selected suites and 19 mutation proofs
remain historical reviewed-source evidence; they were not rerun or relabeled as
new executions. Production and test bytes still match those reviewed sources.
The fresh mounted fixture suite runs real controller/HUD/bridge and host
enter/exit paths with fixed clocks and peripheral stubs, not real WebGL.

## Remaining acceptance and review

The passive HUD and single controller filter timestamps in currently loaded
records. They preserve the fixed range, bounded timer, keyboard ownership,
hidden pause and teardown contracts described in the approved design. They do
not provide historical positions or restore every entity opacity.

Full cursor/opacity composition, true base alpha, 4D writer ordering, newly
arriving entities, complete reset and timeline/lens identity remain unfinished.
Real WebGL layout, screen-reader speech, installed macOS acceptance, ordinary
map support and historical replay are not newly verified here. The MONITOR exit
condition explicitly preserves this work and the narrow/wide, keyboard/focus,
playback/seek/Latest, hidden pause and exit/re-entry acceptance.

Fresh independent and exact-tip cross-agent review, required hosted checks and
parent-controlled protected integration remain pending. No push, merge, install,
public release or deployment was performed in this preparation.

Rollback reverts only this bounded UI/test slice. No data migration or security
baseline rollback is needed. Restoring the prior controls also restores their
known disconnected ownership, so rollback requires its own validation.
