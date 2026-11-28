# UX-037 lexical constant scope repair — November 28, 2026

November 28 delivery supersession: this record preserves the earlier preparation
and repair evidence. Current-main reconciliation and fresh results are in
[delivery QA](UX-037-DELIVERY-NOV28.md). The 277-case suite and recorded mutation
red/green history remain intact; historical results are not new executions.

Review/repair cycle 1 follows the initial integration commit
`158b44b33967daed5db79a9347f9b2b1962ff4f2`. Independent review found that two
sibling loop headers declaring `const LEVEL = 5` and `const LEVEL = 9` were both
resolved as 9. Changing the first initializer to 6 left the extracted inventory
unchanged and reconciliation falsely passed. This violates the approved local
constant ratchet; no application/UI behavior is involved.

The parent approved a bounded repair within the existing scanner contract. The
architect approved explicit scope ownership: const/let loop headers belong to
For/ForIn/ForOf; switch lexical declarations to the shared CaseBlock; catch
parameters to CatchClause. Function-scoped var skips all block/loop/catch/case
scopes to its function/source. Ancestor lookup, declaration identities, inventory
schema and approved entries remain unchanged. No dependency or permission change.
Destructured constants remain outside resolution; an uppercase unresolved case
still fails closed. This is not a general JavaScript semantic analyzer.

Only `scripts/lint-stacking.mjs`, `tests/lint-stacking.test.mjs` and repair evidence
change after the preserved integration commit. Scope tests cover sibling/nested
loops, unbraced bodies, conditions/updates, loop/catch shadowing, switch discriminant
and lexical body, outer constants and var hoisting. A separate test builds an
inventory before the original 5-to-6 change and requires reconciliation to reject
it, without relying on a direct binding-value assertion.

Before production edits, the first 11 regressions emitted `# pass 3` / `# fail 8`.
The architect-expanded 15 emitted `# pass 4` / `# fail 11`. Two condition/update
cases were then added; the clean-tree mutation below detects both. Existing inventory lint still reports:

```text
Stacking inventory: 2168 files, 214 declarations, 0 errors
```

The inventory was not regenerated. Final scanner tests emitted `# tests 277`,
`# pass 277`, `# fail 0`; targeted ESLint exited 0. The named full gate exited 0:

```text
Agentic validation gate passed.
Tests run: test:stacking
```

Typecheck, strict lint, secrets, docs, roadmap and build passed within that gate.
The clean-tree mutation is complete; independent final repair approval remains
pending. Original 32 mutation proofs remain historical and do not cover this
new repair. Normal commit hooks remain enabled.

Full runtime stacking/focus/modal/banner and installed acceptance remain open.
Review after November 29, 2026. Parent will request independent review of the
repaired exact tip. Rollback reverts this bounded scanner/test repair; it restores
the demonstrated blind spot and therefore must not be described as equivalent
qualification. No application, storage or schema migration is required.

## Clean-tree mutation proof

Source commit `f97c4e6dcc93fb2d777fd168599aa1f32c0d227d` began with an empty status.
Only the scope-owner fix was reverted. The applied eight-line diff was inspected
and is embedded in the [proof receipt](UX037-LEXICAL-SCOPE-PROOF.json). Running the
full suite changed `277 pass / 0 fail` to `264 pass / 13 fail` (exit 1), including:

```text
changing the first loop constant must not retain a valid inventory
```

Restoration returned `277 pass / 0 fail` (exit 0), identical scanner SHA-256
`b49cd819964cc5119e361380291234c63c147f838168d34f2a3254defc5729db`
and an empty status. The original inventory hash remains unchanged. No allowance
or baseline was regenerated, no test weakened and no UI source changed.
Both the initial code commit and this evidence update use normal hooks. The
source was typechecked/built before mutation and restored byte-for-byte afterward.
The parent owns final exact-tip independent review and publication; no publication
or installed acceptance is claimed here.
