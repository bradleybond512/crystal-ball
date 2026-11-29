# PR 1913 — Native fallback respects selected notification action

Risk: high assurance. Approved bounded corrective design; no new notification eligibility, source-priority policy, permissions, dependencies, storage or delivery-channel settings.

## Outcome and architecture

When the browser Notification API is absent and a usable Tauri bridge exists, eligible dispatcher notifications use the existing native transport. Selected banner actions explicitly request silence; sound+banner retains Basso for critical severity and Ping otherwise. Browser immediate and delayed-permission delivery preserve the same action. Native lane priority follows the existing source/evidence mapping: life-safety sources can use critical, breaking news is capped at high, unsupported/malformed evidence defaults to normal. Severity sound and native lane are independent.

Ghost/unknown mode, domain-off, in-app-only, ownership, inactive warnings, badges, silent and derived routes retain their holds. Existing approved critical mute/quiet-hour exceptions remain. Browser denial, constructor or permission errors do not gain native fallback. Failed/rate-limited native attempts are not reported delivered; no retries, queue or replay is added. Delivered means process handoff, not verified visible presentation.

Dispatcher and native helper carry optional silence to Rust. The new pure `notification_script` formatter preserves sanitization order, byte limits and legacy false/omitted sound behavior; true omits the AppleScript sound clause. Trusted-window checks and native lane admission remain before process spawning. The new contract is in both the exact native inventory and the focused Rust runner; existing inventory assertions increase only for that added target.

## Executed validation

`npm run typecheck:all`: exit 0; actual command `tsc --noEmit && tsc --noEmit -p tsconfig.api.json`.

The named gate ran each script below and reported these literal runner lines:

| Command | Actual runner output |
| --- | --- |
| `npm run test:warning-delivery` | `# pass 249` / `# fail 0` |
| `npm run test:ux058` | `# pass 294` / `# fail 0` |
| `npm run test:quiet-hours` | `# pass 355` / `# fail 0` |
| `npm run test:native-notify` | `# pass 8` / `# fail 0`, then `# pass 92` / `# fail 0` |
| `npm run test:native-ci-driver` | `# pass 21` / `# fail 0` |
| `npm run test:native-ci-workflow` | `# pass 4` / `# fail 0` |
| `npm run test:native-crypto-boundary` | `# pass 3` / `# fail 0` |

Both isolated Rust contracts reported `test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s`.

```text
bash scripts/agentic-validate.sh --tests "test:warning-delivery test:ux058 test:quiet-hours test:native-notify test:native-ci-driver test:native-ci-workflow test:native-crypto-boundary"
Agentic validation gate passed.
Tests run: test:warning-delivery test:ux058 test:quiet-hours test:native-notify test:native-ci-driver test:native-ci-workflow test:native-crypto-boundary
```

Exit 0 includes lockfile, strict lint, root/API types, secret scans, cross-agent configuration, documentation, roadmap and web build. Existing dynamic-import/build and roadmap-review advisories remain; this is not a warning-free claim. The Rust runner was also tested with missing rustc: two failing contracts, no leftover temporary directories.

## Mutation proof

All eleven proofs began and ended with empty `git status --short` at code commit `7f0592c40663312887bf41cfc89d7c35da27660b`. Each edit matched once, its applied diff was inspected before running, its targeted assertions failed, and original SHA256 was restored. Counts below are pass/fail. The workflow-only rebase onto `b3758595bd468440abbfe70ee43bbbb4859d2680` preserved every changed source/test byte; hashes were compared after reconciliation.

| Mutation | File | Green | Mutated red |
| --- | --- | ---: | ---: |
| 01-browser-silence | `src/services/notification-dispatcher.ts` | 248/0 | 246/2 |
| 02-deferred-action | `src/services/notification-dispatcher.ts` | 248/0 | 246/2 |
| 03-native-silence | `src/services/notification-dispatcher.ts` | 248/0 | 245/3 |
| 04-severity-sound | `src/services/notification-dispatcher.ts` | 248/0 | 246/2 |
| 05-breaking-ceiling | `src/services/notification-dispatcher.ts` | 248/0 | 246/2 |
| 06-hazard-evidence | `src/services/notification-dispatcher.ts` | 248/0 | 243/5 |
| 07-in-app-hold | `src/services/notification-dispatcher.ts` | 1/0 | 0/1 |
| 08-native-outcome | `src/services/notification-dispatcher.ts` | 248/0 | 243/5 |
| 09-helper-silence | `src/services/native-notify.ts` | 8/0 | 6/2 |
| 10-rust-silence | `src-tauri/src/notification_script.rs` | 7/0 | 4/3 |
| 11-rust-command-seam | `src-tauri/src/main.rs` | 6/0 | 5/1 |

Rust formatter row reports actual embedded Rust counts; its Node wrapper changed 2/0 to 1/1. Final restored dispatcher/helper run reported 256/0, native boundary/Rust runner 8/0, both Rust contracts 7/0. Full applied diffs, assertions, commands, output and hashes are retained in local `next-nov29/pr1913-mutations/` receipts; gate output is `next-nov29/pr1913-gate.log` under the task evidence directory.

## Review, remaining acceptance and rollback

Exact-tip independent Sol and Sonnet reviews and hosted Linux/macOS native compilation/checks are required before delivery. Their real conclusions are recorded separately after this report is committed; this document does not pre-claim their outcomes. No full Tauri compilation, installed notification banner/sound test, live provider probe or real profile read/write was performed in these fixture tests.

The existing installed main991a app passed basic visual startup, map/workspace rendering and Cmd+K keyboard verification; that is not verification of this uninstalled repair. Source-coverage and Safety Review warnings remained visible. Manual acceptance after a qualified build should verify startup and, only under separately approved fixture notification conditions, selected silence and native presentation. Visible/audible OS delivery remains open until observed; fake transports and generated scripts do not prove it.

Roll back renderer and native transport together to the previous qualified signed app; no storage migration exists. Keep public releases and deployment paused and leave PR1920 untouched. Proposed PR description: restore missing-API native fallback while preserving selected interruption intent, existing eligibility and honest delivery outcomes; include the quoted validation/mutation evidence and actual review/hosted results at publication.

## Hosted discovery and bounded CI repair

First publication736ce9ab passed Linux native276/0 and Mac native279/0, both strict Clippy stages, and the native aggregate. Downloaded receipts were independently aggregated with `EXPECTED_SOURCE_SHA=e426521b5b8824de9a016515358bb946dec50e0f`; output was `{"passed":true,"failures":[]}`. That synthetic checkout and published736ce9ab both have tree09a4708ed2a712da5f86d03eebffaed9d3fd6de4. These are historical hosted results, not a pre-claim for the later repair tip.

The broader targeted run exposed one real stale expectation: the pipeline contract still required the old Rust-cache pin after separately reviewed PR1910 updated the workflow. Hosted output: `# pass 85` / `# fail 1`. The correction retains an exact SHA assertion and all existing workspace, cache-on-failure, permission and provisioning checks. It also adds `test:agentic-pipeline` to the existing targeted-workflow routing while retaining both previous routes. A regression exercises actual script/override selection so later pin changes cannot miss this contract again. No workflow settings, dependency graph or notification production code change.

The repaired pipeline, under Node22 and canonical TMPDIR, reports `# pass 87` / `# fail 0`. A separate local fixture initially exposed the macOS /var versus /private/var temporary-path alias; using canonical TMPDIR resolved it without changing any assertion. The final full gate includes all original scripts plus `test:agentic-pipeline` and exited0 with `Agentic validation gate passed.` Raw output: local next-nov29/pr1913-repair-gate.log.

Two additional clean proofs at525e0cf65a725eae7160fdbc3be903642190859b: replacing the actual workflow action SHA with a wrong40-hex value changed the focused strict-pin test1/0→0/1; removing only the added workflow route changed the focused selection test1/0→0/1. Both diffs were inspected before execution, both files restored to identical SHA256, and status was empty after each. Final full pipeline87/0. Full raw receipts are in local next-nov29/pr1913-repair-mutations/. Actual final reviews and fresh hosted checks remain required before protected closeout.
