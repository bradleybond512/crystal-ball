# Dependency graph repair validation

Status: focused implementation and mutation validation complete. **Named gate, type checks, build and bundle checks passed. Browser acceptance passed; independent final review and hosted CI remain pending.** This draft is not merge readiness or approval of other dependency upgrades.

Code tip: `4d0d88c5c174a0aa3a046a748ae98a7019baa833`, rebased onto `158ff004220aac2af06173aa6c261b8749cb1d7b` after the documentation-only PR1906 merge. Initial install/archive qualification used135d8ebe; the clean-tip suite and mutations below ran on4d0d88c5.

## Change and preservation

The original graph had invalid Loaders/AJV peers, a missing required WebGPU peer, and two optional-platform child packages installed without their parents. The repair adds direct WebGPU9.4.2 ownership, updates20 root Loaders packages4.5.1→4.5.2, relocates existing AJV versions and localizes exact Sharp child/runtime records beneath each optional platform parent. Total36 lock records affected. Test registration/routing is additive.

Tracked npm policy remains `legacy-peer-deps=true` and `ignore-scripts=true`; overrides/vendor are unchanged. Existing25 Sharp platform records, Deck8/Luma16/Math7/meshoptimizer3/Tauri12 records are unchanged. Nested Loaders4.4.5 and schema4.5.1 remain. TypeScript6.0.3 changes only dev→devOptional metadata. No postinstall cleanup, optional omission, filtered diagnostics or lifecycle-script enablement.

## Source and runtime assessment

The dependency owner inspected22 official archives:20 Loaders packages plus WebGPU/types. All SHA512 values match the candidate lock; inspected manifests have no install lifecycle hooks. Loaders/WebGPU are MIT, WebGPU types BSD-3-Clause; versions are at least70.15days old. License and source evidence is retained. Fresh npm signature verification is separate from registry metadata provenance claims.

Eighteen updated Loaders source trees are unchanged. Five source files change in loader-utils/worker-utils: per-request parser selection with default preservation, string-only module overrides merged over defaults, absent-options handling and loader identity serialization, and optional browser workerFile selection. Node worker filenames and explicit workerUrl precedence remain. Thus this is not merely a metadata repair.

Five actual public-export tests exercise those branches using bounded Node workers, including error recovery and malformed module values. Only the parseWithWorker transport is replaced to inspect its real serialization. URLs are not fetched. Browser URL calculation uses an isolated simulated browser environment; separate application browser results are required below. Installing WebGPU does not prove renderer selection or tree-shaking behavior.

## Executed validation

Node22.23.1/npm10.9.8; canonical TMPDIR=/private/tmp. Install checks used private empty npm configs and the unchanged tracked policy.

| Exact command | Observed result |
| --- | --- |
| `npm run lockfile:check` | exit0; `[lockfile:check] package-lock.json version fields look valid.` |
| `npm ci --ignore-scripts --no-fund --no-audit` | exit0; `added 934 packages in 33s` |
| `npm ls --all --json` | exit0; zero raw/recursive missing, invalid, extraneous or problems diagnostics |
| `npm audit signatures --json` | exit0; `{"invalid":[],"missing":[]}` |
| `npm audit --audit-level=high --json` | exit0;14moderate/1low/0high/0critical; complete vulnerability objects equal135d baseline |
| `node --test tests/dependency-graph.test.mjs` before candidate | `# tests 8`, `# pass 0`, `# fail 8`; expected baseline defects |
| `npm run test:dependency-graph` on clean4d0d88c5, after all restorations | `# tests 13`, `# pass 13`, `# fail 0`, `# skipped 0` |
| `npm run test:agentic-pipeline` during implementation | `# tests 87`, `# pass 87`, `# fail 0`, `# skipped 0` |
| `node_modules/.bin/eslint tests/dependency-graph.test.mjs tests/helpers/dependency-graph-fixture.mjs tests/loaders-worker-compatibility.test.mjs` | exit0; no output |

All three test/helper files also passed `node --check`. Install input hashes remained identical before/after; final script registration followed the install checksum check. Earlier private proof independently ran two fresh installations with identical zero-problem graphs. Six manifest-only tarballs model actual optional lock placement with neither/either/both parents active; each state runs two offline npm ci installs and verifies actual parent/child resolution and unchanged tracked bytes. No foreign native binaries were executed.

## Full validation gate and bundle

`bash scripts/agentic-validate.sh --tests "test:dependency-graph test:agentic-pipeline test:map-compatibility test:globe test:ux016 test:cesium-descriptions"` exited0; actual final output: `Agentic validation gate passed.`

Actual targeted counts:

| Suite | Pass | Fail |
| --- | ---: | ---: |
| dependency-graph | 13 | 0 |
| agentic-pipeline | 87 | 0 |
| map-compatibility | 26 | 0 |
| globe | 53 | 0 |
| ux016 | 15 | 0 |
| cesium-descriptions | 43 | 0 |
| Total | 237 | 0 |

The same gate then passed lockfile, strict lint, both TypeScript checks, secrets scan, cross-agent consistency, docs, roadmap and production web build. Existing Vite configuration/import-extension and bundler timing warnings remain in the full log; no warning-suppression settings changed.

`npm run bundle:check` exited0:126chunks,5.12MiB total gzip/6MiB limit, main454.9KiB/460KiB limit, eager3.7KiB/2.85MiB limit. Output: “All bundle-size policies satisfied.” `npm run test:bundle-budget-policy` exited0 with3pass/0fail.

Actual recorded Vite web-build reports versus135d baseline each include122 JavaScript output rows (distinct from126 files measured by the bundle policy). No normalized chunk name added/removed. Rounded reported aggregate raw delta+0.04kB, gzip delta−0.03kB. Deck stack raw+0.04kB/gzip+0.02kB. This is a rounded log comparison, not a byte-exact identical-environment experiment; current exact artifact budget independently passes. Duplicate normalized main.js names are retained in comparison evidence.

Translation package records remain exactly unchanged: i18next26.0.8, language detector8.2.1. No dedicated translation test script/file exists in this checkout. Browser/map validation remains assigned to UI owner. Native desktop packaging is outside this graph validation.

## Browser acceptance

Actual `VITE_VARIANT=<variant> E2E_PORT=<isolated port> npm run test:e2e:map:ci -- --project=chromium --output=<artifact directory>` runs exited0. Full: `1 skipped`, `26 passed (4.0m)`; tech: `1 skipped`, `26 passed (3.6m)`; finance: `27 passed (4.7m)`. Total79 passed,2 conditional finance-only skips, no retries. Existing fixtures cover renderer/runtime/layers/interactions and local basemap states; external map-asset warnings remain recorded. No golden updates. These dev-server browser fixtures do not establish packaged production CSP or native acceptance. Raw logs are in session artifacts `next-nov29b/graph-implementation/browser/`.

## Mutation proof

An exclusive clean-commit window exercised13 separate controls across6 physical files:5 tracked controls (Loaders peer, AJV topology, WebGPU ownership, shared Sharp placement, lock routing) and8 installed-source controls (parser selection, module merge, string allowlist, missing options, identity, browser filename, nested-worker default, error protocol).

**Every focused control recorded1pass/0fail →0pass/1fail.** All5 consumer tests were observed failing through the source controls. Default-worker/error-protocol controls protect retained behavior, not newly introduced upstream changes. Every edit had an inspected diff before the red run; installed-source changes used actual `git diff --no-index` against before copies. Original SHA256 and empty Git status were verified after each restoration. Final13/0 ran on unchanged4d0d88c5; no mutant remains.

| Control | Baseline → mutated | Observed failure |
| --- | --- | --- |
| ajv-topology | 1pass/0fail → 0pass/1fail | npm reports invalid ajv@6.15.0 |
| loaders-peer | 1pass/0fail → 0pass/1fail | npm reports invalid @loaders.gl/core@4.5.2 |
| routing | 1pass/0fail → 0pass/1fail | package-lock.json does not select test:dependency-graph |
| sharp-shared | 1pass/0fail → 0pass/1fail | npm reports2extraneous packages: Sharp WASM child and nested runtime |
| webgpu-owner | 1pass/0fail → 0pass/1fail | direct dependency is undefined instead of9.4.2 |
| worker-default | 1pass/0fail → 0pass/1fail | nested core.worker true instead of false |
| worker-error | 1pass/0fail → 0pass/1fail | parser failure emits done instead of error |
| worker-filename | 1pass/0fail → 0pass/1fail | browser uses fixture-worker.js instead of shared-worker.js |
| worker-identity | 1pass/0fail → 0pass/1fail | transported _workerLoaderId undefined instead of fixture |
| worker-module-filter | 1pass/0fail → 0pass/1fail | serialized object/null/number/boolean/array leak into modules |
| worker-modules | 1pass/0fail → 0pass/1fail | URL override/extra module missing; default URL returned |
| worker-options | 1pass/0fail → 0pass/1fail | undefined options throws JSON.parse SyntaxError |
| worker-selection | 1pass/0fail → 0pass/1fail | fallback parser returned instead of alternate |

Before/restored SHA256 for all six mutated files:

- `package-lock.json`: `d0e4ab3ae291421fcc358f7c410c37d4df3e3c03d0f9e27cc8d8f0e6c46ef652`
- `scripts/targeted-tests-overrides.json`: `44ebb06b0211dc85bbfbce197b1cb0ea78160ab271a764c5a7d401fb5cd204f5`
- `package.json`: `d12d01c816c7872424b68a432e5cb55d261184849f823a1ecb650014087a6195`
- `node_modules/@loaders.gl/loader-utils/dist/lib/worker-loader-utils/create-loader-worker.js`: `1f1a6a3fdff9f9a36b25455804dfcdc5fe3aa5471af0e433a2d65e3b1263b553`
- `node_modules/@loaders.gl/worker-utils/dist/lib/worker-api/get-worker-url.js`: `22395c55fcfb7df1c6eec77485b3f13e6d74149c039351024ca3d03041f6c80e`
- `node_modules/@loaders.gl/loader-utils/dist/lib/worker-loader-utils/parse-with-worker.js`: `292f2d0a2419f30976fcd6ac0a99ec5506e78d99ce582a062a9a8ae22b3dd48a`

Candidate fingerprints:

```text
package.json d12d01c816c7872424b68a432e5cb55d261184849f823a1ecb650014087a6195
package-lock.json d0e4ab3ae291421fcc358f7c410c37d4df3e3c03d0f9e27cc8d8f0e6c46ef652
.npmrc 6419ddc02dda19275615e6ab18f1fdce0de6ed1671092a98f910912d20a86f66
```

Exact commands/counts, individual failure assertions, inspected diffs and six restored-file hashes are in `next-nov29b/graph-tests/MUTATION-REPORT.md`, `mutation-summary.json`, and `mutations/all-receipts.json`. Implementation evidence is in `graph-implementation/IMPLEMENTATION-STATUS.md`, `ARCHIVE-SOURCE-REVIEW.md`, preservation-proof.json and raw install logs.

## Pending acceptance, risks and rollback

Independent exact-tip reviews and hosted acceptance remain pending at report authoring; the publication verdict and PR checks must establish them before merge. Lower-severity audit findings remain unresolved; a passing high threshold is not a vulnerability-free claim. Real alternate-platform Sharp binaries and complete application behavior are outside the synthetic fixture proof. No renderer, CSP, provider, scoring, notification, app installation or release behavior was changed.

Manual acceptance should verify the existing map/model path and variants through the assigned browser owner; do not infer it from dependency tests. Rollback is a reviewed revert of bounded package/lock/test/routing changes, explicitly reopening the known graph defects. No storage migration or production-data rollback is needed. Suggested rationale: “Repair invalid dependency peers without changing install policy.”
