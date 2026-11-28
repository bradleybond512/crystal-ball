# UX-072 — fixture-only safe merge reconciliation

November 28 preparation for [candidate #1911](https://github.com/bradleybond512/crystal-ball/pull/1911).
Protected merging of safe work and a new Mac installation are now authorized;
public releases, deployment and destructive cleanup remain held. Historical
reports retain their original dates, results and then-current delivery holds.

## Scope and provenance

Reviewed source: `2d344504f211ac633ac5109dc2b953af754626a9`. Actual main parent:
`05231e11dd8a5f3417bf5d13b1e0fe677454424a`, verified tree-identical to the
provisional parent `1fb3d0d344d1032077e6cc988fd2d3e5f93c2191`. All 15 task
files retained their hashes when adopting actual main. Eleven task files were imported
byte-for-byte: three unconnected backup modules, five fixture/test files and
three historical design/evidence files. Two old UX-072 verdict files were
excluded. The package adds only `test:local-backup`; its eight mapping entries
are additive, preserving all parent native and security test mappings.

Parent dependency repairs, native source, CI gates, Zizmor and SPC clock bytes
are unchanged. Only UX-072 tracker metadata changes: MONITOR, explicit remaining
exit condition and review after November 29. No older UX-076 or unrelated
tracker notes were replayed. Actual-main tree equivalence is recorded;
fresh exact-tip reviews and hosted CI remain necessary before protected delivery.

The approved behavior remains an encrypted format and read-only restore preview
for supplied saved-place, entity-watchlist and webcam-pin fixtures. No runtime
adapter, storage handle, writer, upload, UI entrypoint or authorization bypass
is added. Full backup/restore remains open: live adapters/consent, multi-store
consistency, crash recovery, broader history and packaged acceptance require
separate design and verification. No real profile, storage or Keychain data
was accessed during this reconciliation.

## Current validation

Node 22.23.1, existing root dependencies reused only after lockfile identity
verification. `npm run test:local-backup` exited 0 with actual output:

```text
# tests 34
# pass 34
# fail 0
```

The first full gate stopped in an unchanged agentic-pipeline fixture at
`# pass 84` / `# fail 1`: macOS supplied a `/var/folders/...` temporary path,
but the child process reported its equivalent physical `/private/var/folders/...`
working directory. The isolated assertion reproduced `# pass 0` / `# fail 1`.
Setting `TMPDIR` to the physical path of that same directory produced
`# pass 1` / `# fail 0`, with no test, assertion or workflow edits.

With canonical `TMPDIR`, the full command exited 0:

```sh
bash scripts/agentic-validate.sh --tests "test:local-backup test:agentic-pipeline test:sidecar-ci test:domain-retirement test:roadmap-controller"
```

Actual output, in named-suite order:

```text
# pass 34
# fail 0
# pass 85
# fail 0
# pass 16
# fail 0
# pass 2
# fail 0
# pass 135
# fail 0
Secret scan passed for 6167 file(s).
Agentic validation gate passed.
```

The sidecar/domain-retirement counts are outer orchestration results; captured
child output remains in the gate evidence. Lockfile, strict lint, all TypeScript
configs, secrets, documentation, roadmap and build checks passed. Scoped ESLint
for all seven module/test TypeScript files and `git diff --check` exited 0.
No broader selected-suite or native-execution result is inferred. The gate ran
against the identical reconciled code before this results-only documentation
update; actual-main parent-tree equivalence preserves its source applicability.

## Historical detecting proofs and remaining acceptance

The [original QA report](UX-072-FIXTURE-BACKUP.md#mutation-evidence) preserves
the actual mutation campaign: 42 of 43 initial mutations caught, with the
redundant outer-size-bound survivor disclosed, followed by two supplementary
detecting/restored proofs. JSON escape-budget undercount went 12/0 → 11/1 →
12/0; removing both archive/ciphertext bounds went 11/0 → 10/1 → 11/0.
Those are historical results for byte-identical modules/tests, not newly run
mutations. No production behavior was changed by this reconciliation.

Source SHA256 identities retained from that report:

```text
schema.ts    be5ad8cd03f4b6c823406143fe438538565d939f6e364330367691c5703bbabd
codec.ts     afd26bdc12b3dd114be11c12f1f5fd3591bf6306837188e6f8d547b76c2a3309
preflight.ts 5e9a9947ffefd02386ef769754e915ec4fb1f4320fc453424759cb4094a7515c
```

Fresh independent reviews, hosted CI and protected merge remain pending.
Browser/WebKit, installed-app and live restore acceptance remain unverified.
The historical marketing audit failure was repaired on the parent; this task
does not claim fresh audit results merely by inheriting that lockfile.

Raw reconciliation receipts and current logs are retained in
`/tmp/ux072-safe-merge-nov28/`: `provenance.json`,
`actual-main-equivalence.json`, `validation-gate.log` (initial failure),
`pipeline-repro.log`, `pipeline-canonical-temp.log`, `gate-environment.json`,
`validation-gate-canonical-temp.log` and `scoped-eslint.log`.
Historical proof artifacts remain under
`next-nov16/ux072/` as documented in the original report. Manual verification
uses synthetic `test:local-backup` inputs only. Rollback removes the unconnected
modules/test wiring and this bounded checkpoint, retaining parent security
repairs; no live data, format migration or restore transaction needs reversal.
