# UX-037 safe integration — November 28, 2026

November 28 delivery supersession: this record preserves the earlier preparation
and repair evidence. Current-main reconciliation and fresh results are in
[delivery QA](UX-037-DELIVERY-NOV28.md). The 277-case suite and recorded mutation
red/green history remain intact; historical results are not new executions.

Initial replay evidence below applies to commit `158b44b33967daed5db79a9347f9b2b1962ff4f2`.
Independent review subsequently found a lexical constant-scope defect. The
[bounded repair and current qualification](UX-037-LEXICAL-SCOPE-REPAIR.md) supersede
the scanner/test byte-equivalence and review-pending statements below. Inventory,
application source and other task metadata remain unchanged.

Candidate #1923 replays the approved static stacking ratchet on main
`bda25b90e3039a3ffc21131ce858dfa85a945922`. Reviewed source:
`cc72de379af4e770f4eb41540ce2b06db9737759`; original branch tip
`2ca5bc620ab64b358a9f22fde5c97cd10ff56624` remains preserved.

Scanner, inventory and tests are literal reviewed bytes. Package commands,
workflow steps and targeted-test edges are additive. Existing native/security/SPC
source and mappings and unrelated task metadata remain unchanged. No application
source, CSS, dependency lock, runtime behavior or design is changed. Original
plans and QA retain historical results, mutation proofs and review state with an
explicit dated note. Fresh validation and provenance are recorded separately.

Static reconciliation reports 2168 files, 214 declarations, 0 errors. All 14
named test scripts, strict lint, typecheck, secret scan, cross-agent configuration,
docs, roadmap and build passed. The compiler was paused for resource scheduling
and resumed without skipping any check.
The historical 32 mutation proofs are not new executions. There is no new
implementation behavior in this transplant.

Full runtime stacking, modal, focus, critical-banner, loading, empty, degraded,
error, keyboard and resized-window behavior acceptance remains open, including
installed native acceptance. Static reconciliation does not prove computed
ordering, accessibility or focus. Review after November 29, 2026. Final exact-tip
independent review and hosted checks remain the parent's delivery gates.

Manual acceptance should exercise existing modals and banners across keyboard,
focus and window sizes in the installed app. Rollback reverts this bounded
scanner/inventory/tests/wiring addition; no data or application migration.
Proposed PR summary: enforce reviewed ownership of stacking declarations while
preserving current values, rendering and native/security controls.

Main advanced during validation with dependency-coverage policy. The staged
patch replayed cleanly onto the new base; all new commands, mappings, workflow
controls and task metadata are preserved. The old-base gate was intentionally
stopped (exit 143), not passed. Fresh validation follows the replay.

## Actual test output

Node 22.23.1, canonical `/private/tmp`, existing lock-identical dependencies.
The full gate names all 11 scripts selected from current mappings plus three
dependency-policy suites added by the new main. Actual terminal counts:

| Script | Output |
| --- | --- |
| `test:agentic-pipeline` | `# tests 86`; `# pass 86`; `# fail 0` |
| `test:desktop-identity` | `# tests 46`; `# pass 46`; `# fail 0`; `# tests 15`; `# pass 15`; `# fail 0`; `# tests 24`; `# pass 24`; `# fail 0` |
| `test:domain-retirement` | `# tests 2`; `# pass 2`; `# fail 0` |
| `test:e2e:ci-wiring` | `# tests 25`; `# pass 25`; `# fail 0` |
| `test:eslint-runner` | `# tests 10`; `# pass 10`; `# fail 0` |
| `test:install-scripts` | `# tests 63`; `# pass 63`; `# fail 0` |
| `test:main-sync-gate` | `# tests 27`; `# pass 27`; `# fail 0` |
| `test:roadmap-controller` | `# tests 135`; `# pass 135`; `# fail 0` |
| `test:sidecar-ci` | `# tests 16`; `# pass 16`; `# fail 0` |
| `test:stacking` | `# tests 260`; `# pass 260`; `# fail 0` |
| `test:workflow-security` | `# tests 96`; `# pass 96`; `# fail 0` |
| `test:dependency-coverage` | `# tests 19`; `# pass 19`; `# fail 0` |
| `test:dependency-coverage-workflow` | `# tests 12`; `# pass 12`; `# fail 0` |
| `test:dependency-runtime-contracts` | `# tests 8`; `# pass 8`; `# fail 0` |

Domain-retirement and sidecar suites additionally capture their isolated inner
TAP; the counts above are their outer suite summaries. Full console output is
retained locally; provenance records exact source hashes and scope assertions.

Final gate output (exit 0):

```text
Agentic validation gate passed.
Tests run: test:agentic-pipeline test:desktop-identity test:domain-retirement test:e2e:ci-wiring test:eslint-runner test:install-scripts test:main-sync-gate test:roadmap-controller test:sidecar-ci test:stacking test:workflow-security test:dependency-coverage test:dependency-coverage-workflow test:dependency-runtime-contracts
```

Targeted ESLint exited 0 for scanner and tests. The compiler and build ran
sequentially in an assigned resource slot; normal commit hooks remain enabled.
Build timing and extensionless-import notices were advisory. Fresh fetch before
commit confirmed main still equals the recorded base. See
[provenance](UX037-SAFE-PROVENANCE.json) and [validation](UX037-SAFE-VALIDATION.json).
