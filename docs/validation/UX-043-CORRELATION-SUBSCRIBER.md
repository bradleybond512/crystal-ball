# UX-043 — bounded correlation subscriber efficiency

The November 17 results below are historical evidence, not a rerun on the November 28 integration. Its historical publication holds and IN PROGRESS status describe that checkpoint; the current MONITOR candidate and remaining acceptance are tracked in the UX-043 roadmap entry.

November 17, 2026. Draft #1914. Implemented and validated source:
`7e34a6c4ee3e3cf59e0c5c8266b2c8f9708dd4d3`.

## Result and scope

The approved slice replaces repeated alert-store scans in the correlation-feedback
subscriber with one callback-local lookup. The original alert references, scan
order, acknowledgment-before-pin processing, equations, thresholds, persistence
format and delivery policy remain unchanged. Full UX-043 stays IN PROGRESS:
broader subscriber contracts and application-wide fan-out acceptance remain open.
No live application, user data, credentials or native execution was used.
Merging, auto-merge, releases, deployment and installation remain paused.

Only production file `src/services/correlation-feedback.ts` changes: one local
Map populated during the existing correlation-alert scan, then two ID lookups.
It is discarded after each callback; no shared snapshot or cross-delivery cache.
Fixtures in `tests/helpers/correlation-feedback-fixture.mts` use fresh worker
processes, real store/feedback modules and fake storage, clock, archive and
notification effects. Network fetch is forbidden. The focused test file is
`src/services/__tests__/correlation-feedback-subscriber.test.mts`; measurement
entry point is `scripts/measure-alert-feedback.mts`. Package and targeted mappings
wire this coverage into `test:ux043`. No dependency or lockfile changed.

## Measured baseline and candidate

Both use Node 22.23.1 / V8 12.4.254.21-node.56, macOS arm64, synthetic full store
of 500 alerts. Baseline source `02dbd2bcc6ca8b96cbe6f8c4cd3637e814dfb2f9`
retains the original production callback. The expanded fixture was replayed on
that source in a detached checkout. Callback-specific reads are counted separately
from two observer subscribers; setup reads are excluded from delivery counts.

| Simultaneous acknowledgment/pin transitions | Callback getAll calls, before → after | Array references, before → after | Fixture fan-out getAll calls, before → after |
| --- | --- | --- | --- |
| 0 | 1 → 1 | 500 → 500 | 3 → 3 |
| 1 | 3 → 1 | 1500 → 500 | 5 → 3 |
| 500 | 1001 → 1 | 500500 → 500 | 1003 → 3 |

The candidate still builds a bounded index; the table counts getAll arrays and
references, not all allocations or bytes. Statistics, multipliers and saves
match exactly: zero transitions gives no statistics/write and multiplier 1;
one gives ack/fastAck/pinned = 1/1/1, one write and multiplier 1; 500 gives
500/500/500, one write and multiplier 0.6. Broader replay has exact stable-field
parity across six scenarios and 27 steps, including serialized statistics,
storage, alert state/order, restart and observer behavior. Wall times are retained
as supplementary instrumented samples, not a statistical speed or energy claim.

## Actual validation

Initial detecting tests against the original code:

```text
# tests 3
# pass 1
# fail 2
```

The two failures were the one-scan assertions: actual 3 and 1001 versus expected 1.
After the production change the initial three passed. Expanded focused suite:
9 pass / 0 fail. Combined `npm run test:ux043`: actual `# pass 79`, `# fail 0`.

Executed full gate:

```sh
bash scripts/agentic-validate.sh --tests "test:ux043 test:acc505 test:correlation test:agentic-pipeline test:sidecar-ci test:domain-retirement test:roadmap-controller"
```

Actual excerpts in script order:

```text
# pass 79
# fail 0
# pass 23
# fail 0
# pass 476
# fail 0
# pass 85
# fail 0
# pass 16
# fail 0
# pass 2
# fail 0
# pass 135
# fail 0
Agentic validation gate passed.
Tests run: test:ux043 test:acc505 test:correlation test:agentic-pipeline test:sidecar-ci test:domain-retirement test:roadmap-controller
```

The two domain-retirement tests are outer orchestration results; child output is
retained in the raw log. All type configurations, lockfile checks, strict lint,
secret scans, agent checks, documentation and build passed. Existing build timing,
chunk and dynamic-import warnings remain; no check was weakened. Scoped production
ESLint passed. The existing ESLint config ignores the measurement `.mts` script
(one warning); no lint coverage is claimed for it. The actual measurement CLI ran
on baseline and candidate. Final strict selection listed 52 suites including
UX-043, ACC-505 and correlation; the seven named suites were run locally, not all 52.

`npm run bench:correlation` ran before and after without reseeding or changing
benchmark data. Both actual outputs ended:

```text
PASS — within tolerance of committed baseline (src/services/correlation/__bench__/bench-correlation-baseline.json).
```

The frozen benchmark covers 11 streams / 504 observations: six planted couplings
and 22 emitted pairs, each with 100% precision/recall in this fixture. This is a
regression safeguard, not evidence of improved production accuracy.

## Applied mutation proofs

All proofs start from clean source `7e34a6c4ee` in a disposable checkout. The
candidate tree was never mutated. Each applied diff, red assertion/log, restored
checksum and clean status is preserved. Counts below are pass/fail.

| Mutation in correlation-feedback.ts | Before | Mutated |
| --- | --- | --- |
| restore-ack-full-scan | 9/0 | 2/7 |
| restore-pin-full-scan | 9/0 | 3/6 |
| ack-deduplication | 9/0 | 5/4 |
| pin-deduplication | 9/0 | 7/2 |
| lost-ack-transition | 9/0 | 1/8 |
| lost-pin-transition | 9/0 | 3/6 |
| fast-ack-strict-boundary | 9/0 | 8/1 |
| stale-cross-delivery-index | 9/0 | 7/2 |
| first-seen-removal-cleanup | 9/0 | 8/1 |
| pin-before-ack-order | 9/0 | 8/1 |
| pair-key-order | 9/0 | 1/8 |
| absent-pair-rejection | 9/0 | 7/2 |

All 12 controls were detected; zero survivors. Final restored output: 9 pass /
0 fail. Every restored source checksum matches the before checksum:

```text
040670ae9a7eb7eede6f4c3f6c1e1110bad64c29818f8fa8ccce9e56be16de45
```

Representative actual failing assertions:

```text
not ok 2 - full500 delivery with 1 ack/pin transitions uses one feedback scan
not ok 6 - fast acknowledgment is strictly before10000ms and multiplier bounds remain unchanged
not ok 7 - real retention removal and reintroduction reset the first-seen acknowledgment window
```

## Reviews, CI and remaining acceptance

Independent Sol and actual Sonnet must review the completed evidence before the
final exact-tip verdict and code-publication request. Conclusions are retained
separately to avoid changing the reviewed source after approval. The documentation
claim passed both reviews. Its first Sonnet run stalled loading a helper and was
terminated; the retry failed from context thrashing. A compact direct Sonnet
review succeeded; failures were not represented as approvals.

Published documentation claim `02dbd2bcc6` completed 13/14 workflows. Security
Audit alone failed on unchanged marketing `react-server-dom-webpack` (one critical;
other five npm projects have zero high/critical). The separate repair remains
outside this PR. Implementation CI awaits separately approved code publication.

Full subscriber optimization remains open. No application-wide CPU, energy,
warning latency, installed-app behavior or live prediction gain was established.

## Reproduce, rollback and proposed publication

Run `npm run test:ux043`, then `node --import tsx scripts/measure-alert-feedback.mts`.
Inspect per-callback counts, stable serialized behavior and fixture limitations.
Do not launch the installed app or touch live storage for this fixture check.
Rollback restores the original callback; no migration or data conversion exists.

Proposed commit purpose: keep feedback lookup work linear per delivery.
Proposed PR summary: preserve correlation-learning behavior while replacing
per-transition full-store scans with one local index; prove exact fixture parity
and measured read-count reduction, retaining full UX-043 and delivery holds.

Raw evidence is retained under local task artifacts `next-nov17/ux043/`:
`first-red.log`, baseline/candidate initial and expanded JSON, `behavior-parity.json`,
`focused-expanded.log`, `integrated-tests.log`, `final-gate.log`, both frozen benchmark
logs, `selected-suites.log`, `claim-ci.json`, and `mutations/results.json` with every
applied `.diff`, actual red log and restored-green log. No test outcome is inferred
from source inspection alone.

## November 28 mechanical integration

Candidate evidence remains #1914. The preserved original branch head is
`ec39251acaa90e23b613fa4366a237f2b25a3f26`; its historical Sonnet verdict reviews
`31b0ce689ee4ff4248675b670f8e7c8baa5c7ebc`. Integration initially started at canonical main
`05231e11dd8a5f3417bf5d13b1e0fe677454424a` and was mechanically rebased before
commit onto actual main `bda25b90e3039a3ffc21131ce858dfa85a945922` after #1903
merged. The branch is `codex/ux043-safe-merge-nov28`. Historical verdict commits
are not transplanted.
Fresh exact-tip review and hosted checks are separate merge prerequisites.

Only the approved task is transplanted. Main's native/security fixes, unrelated
tracker rows and existing test scripts/mappings are retained. The UX-043 entry
is MONITOR with Candidate #1914 as its sole evidence PR, explicit remaining
subscriber-contract/fan-out acceptance, and review after November 29. The
historical brief/design retain their original approval scope; November 28
protected safe-merge authorization supersedes their publication hold, without
expanding the feature. Public release/deployment and destructive cleanup remain
held. This preparation does not launch/install the app or access live user state.

The production file, focused suite, fixture, measurement CLI and approved plans
are byte-identical to the original reviewed head. SHA-256 provenance:

```text
040670ae9a7eb7eede6f4c3f6c1e1110bad64c29818f8fa8ccce9e56be16de45  src/services/correlation-feedback.ts
29fed7f73cb60735303073d67d62ddc61af3c0e38c7ab5ab676af73849553d6f  src/services/__tests__/correlation-feedback-subscriber.test.mts
4b84606a47ab0ce6f0cb0d5678ee0953298f70c942cb685b21e35aff27327ffb  tests/helpers/correlation-feedback-fixture.mts
296ae05d853c13541e4a70a5a606e7ab552e18394bb74d6a3c87c8bb1acbef7b  scripts/measure-alert-feedback.mts
```

The 12 applied mutation controls above are historical, not rerun for this
byte-identical integration. No new production behavior or fixture change is
introduced. The existing production checksum still matches their restored
checksum. Rollback remains restoration of the original callback with no migration.

Node `v22.23.1` and canonicalized TMPDIR were used. Existing dependencies were
reused without installation after the source, main and donor lockfile hashes
matched `fa90017e8b7ea9e549e94d2decacc839194d48310df589ecb0f744396b0c8d78`;
all 935 installed package version/integrity metadata entries matched the lock.
Actual lock check output:

```text
[lockfile:check] package-lock.json version fields look valid.
```

Fresh `npm run test:ux043`, `npm run test:acc505`, and
`npm run test:correlation` outputs, respectively:

```text
# tests 79
# pass 79
# fail 0
# tests 23
# pass 23
# fail 0
# tests 476
# pass 476
# fail 0
```

`npm run typecheck:all` exited 0 with actual command output:

```text
> tsc --noEmit && tsc --noEmit -p tsconfig.api.json
```

Fresh `npm run bench:correlation`, without reseeding, exited 0:

```text
PASS — within tolerance of committed baseline (src/services/correlation/__bench__/bench-correlation-baseline.json).
```

`node --import tsx scripts/measure-alert-feedback.mts` exited 0. Its synthetic
capacity cases (0/1/500 transitions) each observed one callback getAll call and
500 array references, with three fixture fan-out reads. The 500-transition result
retained ack/fastAck/pinned = 500/500/500, multiplier 0.6, one save and zero callback
errors. Six behavior scenarios exercised 27 steps. These measurements do not
establish app-wide CPU/energy, installed-app acceptance or live learning gains.

Fresh raw logs and measurement JSON are under
`/tmp/ux043-safe-merge-nov28/`. Manual reproduction uses the fixture commands above;
packaged/live acceptance remains outside this integration. Proposed integration
commit: preserve reviewed feedback lookup efficiency on current main. Draft PR
summary: mechanically integrate the approved one-lookup subscriber optimization,
retain current-main safeguards, and preserve full UX-043 acceptance as open.

Additional fresh targeted runs `npm run test:agentic-pipeline`,
`npm run test:sidecar-ci`, `npm run test:domain-retirement` and
`npm run test:roadmap-controller` exited 0, respectively:

```text
# tests 85
# pass 85
# fail 0
# tests 16
# pass 16
# fail 0
# tests 2
# pass 2
# fail 0
# tests 135
# pass 135
# fail 0
```

Domain-retirement counts refer to its two outer orchestration tests.

The first November 28 full gate stopped at Markdown lint because the integration
appendix introduced two consecutive blank lines (MD012). The whitespace-only
repair preserves all code and test bytes; the full gate was rerun afterward.

The fresh full gate rerun exited 0:

```sh
bash scripts/agentic-validate.sh --tests "test:ux043 test:acc505 test:correlation test:agentic-pipeline test:sidecar-ci test:domain-retirement test:roadmap-controller"
```

Actual concluding output:

```text
Agentic validation gate passed.
Tests run: test:ux043 test:acc505 test:correlation test:agentic-pipeline test:sidecar-ci test:domain-retirement test:roadmap-controller
This gate does NOT prove a new test fails without its fix — attach a mutation proof (AGENTS.md).
```

The rerun again reported 79/23/476/85/16/2/135 passing tests and zero failures,
then passed strict lint, all type configurations, secret scanning, cross-agent
configuration, documentation, roadmap and production build. Build warnings about
native config import extensions, bundler group naming, dynamic imports and chunk
sizes remain visible in `gate-final.log`; no rule was weakened. The evidence-only
appendix was checked again with Markdown lint and documentation validation before
commit. Current exact-tip independent review remains the parent coordinator's
next gate; the historical verdict is provenance, not approval of this new tip.

### Final-base reconciliation

The complete gate above ran on the initial main base. Before the first commit,
fetch detected main `bda25b90e3039a3ffc21131ce858dfa85a945922` and stopped the
old-base commit. Reconciliation applied cleanly: current-main UX-070 metadata,
all dependency-coverage scripts/mappings, security/native fixes and unrelated
tracker entries are preserved. The six reviewed production/test/fixture/plan
files remain byte-identical. The saved pre-rebase stash is retained; no cleanup
or other worktree edit was performed.

Per the coordinator's instruction, the unchanged source does not require another
full gate/build. Final-base checks cover the subscriber integration, changed
pipeline/selection contracts, dependency coverage, all types, documentation and
roadmap. Their results are recorded below, separately from the initial-base gate.

The first final-base `test:ux043` run reported `# tests 79`, `# pass 78`,
`# fail 1`. The unchanged batching test failed with the literal assertion:

```text
ingest+flush of 5,000 alerts under budget, took 610ms
```

Its existing threshold remains `<500ms`; neither this test nor the alert store
changed between bases. The nine focused subscriber tests passed in that run.
Concurrent validation/build work was reported by the coordinator as a possible
load factor, not a proven root cause. An isolated rerun of that same assertion
reported `# tests 1`, `# pass 1`, `# fail 0`, with test duration 461.430625ms
(the internal elapsed value is not printed on success). A single full-suite
retry follows; the original failure remains in `final-base-ux043.log`.

The one full-suite retry passed unchanged. Final-base commands and literal counts:

```text
npm run test:ux043
# tests 79
# pass 79
# fail 0
npm run test:agentic-pipeline
# tests 86
# pass 86
# fail 0
npm run test:dependency-coverage
# tests 19
# pass 19
# fail 0
npm run test:dependency-coverage-workflow
# tests 12
# pass 12
# fail 0
```

Direct targeted-selector assertions on the four UX-043 source/test paths passed:
zero unmapped paths and required `test:ux043`, `test:acc505`, `test:correlation`
selections retained. The selector returned 44 suites; that is selection evidence,
not a claim that all 44 were executed. All current-main package script and override
entries were checked unchanged, with only the one UX-043 script and four reviewed
mappings added. The original timing failure is a retained intermittent risk; the
successful rerun does not establish a production timing improvement.

Final-base `npm run typecheck:all`, `npm run lint:strict`,
`npm run docs:check -- --changelog-advisory`, and `npm run roadmap:check` all
exited 0. The same TypeScript process was temporarily stopped and resumed under
coordinator resource throttling; it was neither replaced nor waived. Actual
check excerpts:

```text
> tsc --noEmit && tsc --noEmit -p tsconfig.api.json
[lint:md] Checked 354 Markdown file(s).
[lint:colors] OK — 453 files with 7730 baselined literals, none exceeded. 7 file(s) improved — consider --update to ratchet the baseline down.
[docs:check] Documentation appears fresh.
```

The roadmap command's existing overdue monitor notices remain visible in
`final-base-roadmap.log`; they are not UX-043 acceptance. No new production or
fixture behavior changed during reconciliation, so the historical mutation
provenance remains explicitly historical. The current branch is ready for fresh
independent review and protected hosted checks, with the timing flake and broader
subscriber acceptance still disclosed.
