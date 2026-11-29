# UX-040 bounded cyclone provenance validation

Original validation source: `19654779ddc3c8ea36a4905e3e2413e05ad667b9`; production source remains identical to `7f364cc6fddf74e4db36f5b31149f1d4b3943d8d` (reconciled on main `158ff`). Fixture test owner was separate from production implementers. No live profile or installed app was accessed. Integrated type checks and the full named validation gate passed. Independent final reviews and hosted checks remain pending.

## Integration after the dependency-graph merge

The graph prerequisite merged as main `7c0dccee47851a6d69cbb124f9299bc473e954d2`. Reconciliation at `11a3517a7ec6bda30401360fead74be4d386200e` resolved one additive conflict in `scripts/targeted-tests-overrides.json`: retain all graph routes and the cyclone provider route on `GlobeDataManager`. Both complete route inventories remain present. All 11 other task payload files matched their pre-rebase SHA256, including every production and behavioral test file. This report is the only subsequent documentation change. The recovery branch retains the earlier reviewed publication.

The earlier published head `eec6735017b9ebec3ba63dea12aad5cade8d2b06` completed 33 successful hosted checks and two expected skips, but could not merge because of that routing conflict. Those are historical hosted results, not acceptance for the reconciled tip. Fresh exact-tip reviews and hosted checks are required.

The reconciled candidate used the approved graph worktree's unchanged dependency tree read-only; package manifest, lockfile and npm configuration matched that donor byte-for-byte. The full named gate was repeated with the graph test included:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp bash scripts/agentic-validate.sh --tests "test:providers test:globe test:agentic-pipeline test:roadmap-controller test:dependency-graph"
```

Actual output excerpts, in execution order:

```text
==> npm run test:providers
# pass 178
# fail 0
==> npm run test:globe
# pass 53
# fail 0
==> npm run test:agentic-pipeline
# pass 87
# fail 0
==> npm run test:roadmap-controller
# pass 135
# fail 0
==> npm run test:dependency-graph
# pass 13
# fail 0
Agentic validation gate passed.
Tests run: test:providers test:globe test:agentic-pipeline test:roadmap-controller test:dependency-graph
```

Exit 0 also covers strict lint, both type-check configurations, lockfile validation, secrets, cross-agent harness, docs, roadmap and production build. Raw receipts are under session artifact `next-nov29b/pr1888/reconcile-graph/`: `identity.json`, `full-gate.log`, and `prior-head-final-ci.json`. The 21 mutation proofs retain their original exact-tip provenance below; unchanged source/test hashes preserve their relevance, without claiming they were all rerun after this mechanical rebase.

## Change and architecture

A failed NHC refresh now withdraws cyclone observations from actionable preparedness and map consumers while retaining dated history for display. Successful empty responses clear old observations. JTWC coverage remains unavailable; no global all-clear is inferred.

- `src/services/tropical-cyclones.ts`: atomic snapshot with current/retained rows and separate attempt/source-success timestamps; existing array API returns current rows only; same five-minute settlement cache and coalescing.
- `src/app/data-loader.ts`: current-only preparedness input; rejection clears cyclone context while preserving buoy/recon fallback; context updates before panel rendering.
- `src/components/TropicalCyclonesPanel.ts`: explicit historical/unconfirmed state, original advisory and retrieval ages, incomplete JTWC coverage.
- `src/components/GlobeDataManager.ts`: completed refresh replaces cyclone entities and removes obsolete tracks/cones.
- Three cyclone test modules plus `tests/data-sources-wiring.test.mjs`: actual-consumer fixtures and provider-alias guard. Additive test selectors, design and UX-040 tracker evidence accompany this change.

No new dependency, persistence schema, severity rule, distance threshold, notification channel, source URL or advisory-age threshold is introduced.

## Actual live response evidence

These are parent-captured November29 bodies, read and checked for this report; no additional live request was issued by the test owner.

| Source | Observed UTC | Request URL | Body shape and observations |
| --- | --- | --- | --- |
| NHC | 2026-11-29T16:50:09.487828Z | `https://www.nhc.noaa.gov/CurrentStorms.json` | 24 bytes; `{"activeStorms":[]}`; zero rows. |
| JTWC | 2026-11-29T16:50:09.591887Z | `https://www.metoc.navy.mil/jtwc/rss/jtwc.rss` | 2357-byte RSS channel, two items: absence bulletin and `TROPICAL-ADVISORIES` regional index; zero admitted storm observations. |

NHC body SHA256: `faea5cf4718512d456018c5081c2b274d7709e4f7f69e4d0bb2556d0d33360d7`.
JTWC body SHA256: `f96e091fd3dd8183999a284fb16a2625cc2ac75008c86812d16424f51d36c707`.
Bodies, headers and probe receipts are in the session artifact directory `next-nov29b/pr1888/`; captured-body replay is `captured-body-replay.json`; no HTTP-status-only health claim is used.

The unchanged NHC adapter consumes `activeStorms` and, for nonempty rows, `id`, `atcf`, `name`, `wallet`, `intensity`, `pressure`, `lat`, `lon`, `movement`, `headline`, `dateTime`. **The captured empty body does not validate those nonempty fields.** Nonempty behavioral tests use explicitly synthetic legacy-shaped rows. JTWC consumes HTTP outcome/body text only and admits no observation fields; diagnostic inspection of `guid/title/pubDate/description` establishes bulletin/index shape, not a qualified observation adapter.

## Actual executions

Focused command: `PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp node --import tsx --test tests/cyclone-source-outcome.test.mts`.

```text
# pass 18
# fail 0
```

Provider alias command: `PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp npm run test:providers` (final restored candidate).

```text
# pass 178
# fail 0
```

The alias-only execution `node --import tsx --test tests/data-sources-wiring.test.mjs` passed42/0 before and after mutations. Test ESLint ran on the four changed test files and exited0 (empty log). Integrated `npm run typecheck:all` exited0; `npm run lint:md` reported `[lint:md] Checked 417 Markdown file(s).`; `npm run docs:check` reported `[docs:check] Documentation appears fresh.`; `npm run test:roadmap-controller` reported `# pass 135`, `# fail 0`. Precommit types and lint passed on the committed source.

The full named gate ran at `19654779ddc3c8ea36a4905e3e2413e05ad667b9`:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp bash scripts/agentic-validate.sh --tests "test:providers test:globe test:agentic-pipeline test:roadmap-controller"
```

Actual output excerpts (in execution order):

```text
==> npm run test:providers
# pass 178
# fail 0
==> npm run test:globe
# pass 53
# fail 0
==> npm run test:agentic-pipeline
# pass 87
# fail 0
==> npm run test:roadmap-controller
# pass 135
# fail 0
Agentic validation gate passed.
Tests run: test:providers test:globe test:agentic-pipeline test:roadmap-controller
```

The gate exited 0 after lockfile validation, strict lint, both TypeScript configs, secret scanning, cross-agent harness checks, documentation and roadmap checks, and the production build. Raw output: session artifact `next-nov29b/pr1888/full-gate.log`. This is local validation, not a hosted-check, browser or installed-app result. No source changed after this execution; the following evidence commit adds this report only.

## Behavior and boundaries

Fixtures execute actual provider and panel modules, AST-selected unchanged loader and Globe methods, and actual preparedness/forecast functions. Only network responses, panel base rendering plumbing and Cesium rendering primitives are fixtures. Covered: current/history separation; 24-hour outage removes urgent cyclone guidance, markers, tracks and cones; recovery and successful empty; rejected requests retain buoy/recon fallback but clear cyclone evidence; unrelated tornado advice remains; throwing panel cannot retain old actionable context; historical advisory/retrieval ages; escaped external text; source settlement vs batch attempt vs cache clocks; coalesced requests; and actual provider-entrypoint import.

The prior implementation defect is independently captured in `../retained-consumer-replay.json`: retained Cat5 produced actionable advice after24-hour failure. Old assertions against the newly implemented snapshot API initially failed8pass/4fail (contract migration, not mutation evidence). New consumer harness initially17pass/1fail due test-only missing `nhc-` ID prefix; corrected test produced18/0. Those logs are retained.

## Clean-tree mutations

Started with empty `git status --short`. Each mutation matched exactly one source fragment, produced a nonempty recorded `git diff`, ran the actual focused suite, and restored identical SHA256 plus empty status before the next mutation. The first 18 controls ran at `7f364cc6f`; exact commands, hashes, red assertions and diffs are in session artifact `next-nov29b/pr1888/tests/mutations/SUMMARY.json`. Those production bytes are unchanged. Three original source-status controls were additionally exercised at test-repair tip `19654779dd`: `tests/original-controls-final/SUMMARY.json` under the same PR artifact directory. Each final control caught failures; no mutant remains applied.

| Mutation | Baseline pass/fail | Mutant pass/fail | Restored pass/fail |
| --- | --- | --- | --- |
| current-gate | 18/0 | 12/6 | 18/0 |
| current-only-wrapper | 18/0 | 16/2 | 18/0 |
| retained-history | 18/0 | 12/6 | 18/0 |
| loader-current-only | 18/0 | 16/2 | 18/0 |
| loader-rejection | 18/0 | 17/1 | 18/0 |
| loader-render-order | 18/0 | 17/1 | 18/0 |
| panel-historical | 18/0 | 16/2 | 18/0 |
| panel-retrieval-age | 18/0 | 17/1 | 18/0 |
| panel-advisory-age | 18/0 | 17/1 | 18/0 |
| globe-markers | 18/0 | 17/1 | 18/0 |
| globe-tracks | 18/0 | 17/1 | 18/0 |
| globe-cones | 18/0 | 17/1 | 18/0 |
| empty-clears-history | 18/0 | 15/3 | 18/0 |
| source-settlement-clock | 18/0 | 17/1 | 18/0 |
| failed-success-clock | 18/0 | 14/4 | 18/0 |
| batch-settlement-cache | 18/0 | 16/2 | 18/0 |
| coalesced-batch | 18/0 | 16/2 | 18/0 |
| providers-import-route | 42/0 | 37/1 | 42/0 |
| jtwc-unsupported | 18/0 | 14/4 | 18/0 |
| aggregate-error | 18/0 | 8/10 | 18/0 |
| malformed-envelope | 18/0 | 17/1 | 18/0 |

The first malformed-envelope control survived at `7f364cc6f` (18 pass / 0 fail): the old assertion checked aggregate failure, which JTWC independently supplied. The test-only repair adds cold NHC status/null-success-clock assertions and warm history/time preservation for null, missing and non-array envelopes. Repeating the same applied mutation at `19654779dd` produced 17 pass / 1 fail (`JTWC failure must not mask a fabricated NHC success`). The original survivor, applied diff and restoration receipt remain in `tests/original-controls/`; this history is not omitted or counted as an original caught proof. No production fix was needed. The parent's untracked QA draft was held outside the worktree during the three proofs and restored byte-for-byte before report updates.

## Limits

These are synthetic transport/render fixtures, not a live nonempty NHC schema qualification, full Cesium/browser render or installed-app result. Current means latest supported successful acquisition; offline advisory aging and malformed nonempty upstream schema remain outside this approved correction. No new severity/distance/notification/persistence policy was tested or introduced. Independent exact-tip review and hosted CI remain acceptance gates. Mutation files and branch are fully restored; see `FINAL-RECEIPT.json`.

## Exact restoration checksums

| File | SHA256 before and after mutation |
| --- | --- |
| `src/services/tropical-cyclones.ts` | `112c59010ed7756dd4571d867830e712cbd85c4dae97f0ed5e779c0d2ed239f3` |
| `src/app/data-loader.ts` | `021dbb08d25610eedc9c94e0fbca3d53692218b833c2b469772c7fad4e91f501` |
| `src/components/TropicalCyclonesPanel.ts` | `beedcbae1a241ebfe8a1442d2e092f71b2fb6dedd65c46dd43e5e4b4eaa2a089` |
| `src/components/GlobeDataManager.ts` | `fe72854783617cc9557864dc2a298b7f49d6654ee23e93afb0c148aec88bc4e0` |
| `tests/cyclone-source-outcome.test.mts` | `8004b64612ff7523286e0f693c61ec6af5ad5bfaa9ae5d43e74764f4b8711332` |

## Outstanding acceptance and rollback

- Full named gate and build passed as quoted above. Independent exact-tip reviews and hosted checks remain pending at report authoring; publication verdict and PR checks must establish them before merge.
- Manual follow-up: inspect historical/unconfirmed, recovery and successful-empty panel states with controlled fixtures; verify map objects disappear after completed unavailable refresh. No installed/live-profile verification claimed here.
- Broader UX040 remains open: nonempty live-schema and coordinate/time admission, **unbounded advisory age**, offline context aging, continuous globe refresh, and complete global coverage. Latest successful acquisition is not proof of a current advisory; no stronger freshness guarantee is claimed.
- No migration exists to roll back. Reverting this correction restores the demonstrated retained-row actionable-advice defect; if final qualification fails, keep the draft unmerged rather than describe rollback as safe behavior.

Proposed PR summary: “Separate retained cyclone history from current preparedness and globe observations. Failed refreshes clear actionable cyclone state while preserving original historical timestamps and explicit coverage gaps; successful empty and recovery replace state consistently.”
