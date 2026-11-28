# UX-056 — fixture storage contract reconciliation

November 28 preparation for [candidate #1916](https://github.com/bradleybond512/crystal-ball/pull/1916).
Protected merging of safe work and a new Mac installation are authorized;
public releases, deployment and destructive cleanup remain held. Historical
design/QA reports retain their original results and then-current holds.

## Scope and provenance

Reviewed source: `fde8d8526e7663bee809f3b58918709ed619cd5c`. Actual main base:
`05231e11dd8a5f3417bf5d13b1e0fe677454424a`. The original clean worktree was
reused on fresh branch `codex/ux056-safe-merge-nov28`; its original branch ref
remains at the reviewed source. The separate UX-072 review worktree is untouched.

Five task files are byte-identical to reviewed source: the isolated module,
fixture test, brief, design and historical QA report. Two old verdict files
were excluded. One package test script and one exact test mapping are additive;
all parent native/security mappings and dependency locks are preserved. Only
UX-056 tracker metadata changes, to MONITOR with an explicit remaining exit
condition and November 29 review checkpoint. Other tracker rows are unchanged.

The module accepts supplied metadata fixtures for ten fixed scopes. It separates
counts, file lengths and origin estimates, protects mixed/unresolved ownership,
preserves unknown measurements and rejects malformed input with bounded errors.
It has no runtime imports or consumer. This adds no collector, profile read,
cleanup, retention policy, storage writer, migration or persisted report.
Live baseline, ownership classification and full UX-056 acceptance remain open
for a separately approved collection design. No storage savings are claimed.

## Current validation

Node 22.23.1 and canonical physical `TMPDIR` are used for tests and hooks.
The old ignored dependency symlink resolved to a checkout with a different
current lockfile, so it was not reused. This worktree instead links to the
existing direct main-sync dependency directory after exact root-lock equality
verification. No dependency installation or native build was performed.

`npm run test:storage-measurement` exited 0 with actual output:

```text
# tests 15
# pass 15
# fail 0
```

The full named gate exited 0:

```sh
bash scripts/agentic-validate.sh --tests "test:storage-measurement test:agentic-pipeline test:roadmap-controller"
```

Actual output, in named-suite order:

```text
# pass 15
# fail 0
# pass 85
# fail 0
# pass 135
# fail 0
Secret scan passed for 6161 file(s).
Agentic validation gate passed.
```

Lockfile consistency, strict lint, both TypeScript configurations, secret scan,
documentation, roadmap and web build passed. Scoped ESLint for the module/test
and `git diff --check` exited 0. The gate includes unchanged source before this
results-only documentation update. No wider selected-suite, hosted or native
execution result is inferred. The original macOS temporary-path alias issue
documented in the historical QA was avoided by using the same directory's
physical path; no test assertions were changed.

## Historical proofs and remaining acceptance

The [original QA mutation evidence](UX-056-STORAGE-MEASUREMENT.md#mutation-evidence)
records all 17 detecting controls, applied diffs, failing assertions and restored
clean states. Examples: missing metrics invented as zero 15/0 → 13/2; mixed
protection removed 15/0 → 11/4; error reflection 15/0 → 14/1; direct filesystem
access 1/0 → 0/1. Whole-suite restoration was 15/0. These historical results
apply to byte-identical source/test files; no fresh mutation campaign is claimed.
Original/restored module SHA256 remains:

```text
d76fd900aba02a3203091d37bdc1a1c772d66be38e614d8715ece7953ce93726
```

Fresh independent reviews, hosted CI and protected merge remain pending.
Live or installed-profile acceptance remains unverified. No application launch,
Keychain access, live storage measurement, cleanup or write occurred here.
Manual verification uses `test:storage-measurement` synthetic metadata only.
Rollback removes this unconnected module/test wiring and checkpoint while
retaining parent security/native repairs; no user data needs reversal.

Current raw logs and byte-provenance receipts reside under
`/tmp/ux056-safe-merge-nov28/`: `provenance.json`, `focused.log`,
`gate-environment.json`, `validation-gate.log` and `scoped-eslint.log`.
Historical proof artifacts remain under
`next-nov18/storage-mutations/` as linked by the original QA report.
