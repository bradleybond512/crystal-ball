# Crystal Ball finish plan for December 13, 2026

The finish line is one uncoached journey. A person opens the installed Mac app with no keys, sees what changed near them, checks confidence and freshness, chooses a next move, and later sees how it turned out. The same journey should be honest when offline. Ship that experience as soon as it passes acceptance. Keep forecast qualification open until it earns its own signoff.

## Baseline

Reviewed [main at 3fefd5be6f](https://github.com/bradleybond512/crystal-ball/tree/3fefd5be6f), [controller #1680](https://github.com/bradleybond512/crystal-ball/issues/1680), the [UX board](../USABILITY_UPLIFT_FOR_CODEX.md) and [accuracy board](../PREDICTION_ACCURACY_ROADMAP.md). This is a planning snapshot. Update those two boards in the owning PRs.

| Board | Done | Monitoring | Waiting | Blocked | To do | Open |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Usability | 29 | 36 | 2 | 1 | 4 | 43 |
| Accuracy | 34 | 1 | 8 | 0 | 0 | 9 |
| Total | 63 | 37 | 10 | 1 | 4 | 52 |

The 115 entries weight a keyboard fix and months of evidence equally. All 47 monitoring and waiting rows have overdue reviews. There are also three unregistered drafts, UX-079 through UX-081. Including all three would bring the open count to 55. The 31 open PRs (14 drafts) overlap this work and include maintenance. The security scans are historical inventories with overlapping fixes. No additional total is inferred from them.

## December 14 progress

[PR #1948](https://github.com/bradleybond512/crystal-ball/pull/1948) merged at aba3c18e85. The Cargo lockfile matches #1947 and the resolved DOMPurify and cross-spawn entries match #1944 and #1954. Those duplicates were closed. PR #1955 also closed. The merged lock resolves Convex 1.48.0 and retains the existing manifest range. The [strict release checks](https://github.com/bradleybond512/crystal-ball/actions/runs/49418204604) satisfy UX-067. This moves one waiting row to done relative to the baseline. The live boards take precedence over these historical counts.

## First three working sessions

1. **Restore the merge path.** Reconfirm [#1948](https://github.com/bradleybond512/crystal-ball/pull/1948) with `gh pr checks 1948` and check its reviewed tip. Seven required checks and both audits passed at inspection. Use protected closeout, verify main, then compare #1947, #1944 and #1954 against the landed lockfiles. Retain only distinct fixes. Refresh #1951 and #1946 before diagnosing residual failures. Both audits failed on #1951 at inspection.
2. **Repair the work list.** Run `npm run roadmap:check` and compare #1680 with `gh pr list --limit 100`. Reconcile UX-034 (#1946), UX-078 (#1941) and ACC-506 (#1951) with their claimed status. Register or explicitly retire UX-079 (#1950), UX-080 (#1952) and UX-081 (#1953). Validate with `npm run test:roadmap-controller` and the hosted report. Exit when all six claims have an owner, correct state and next test. Follow controller priority whenever work becomes eligible.
3. **Find out which clocks are already running.** Verify RC-2 merge time, ACC-008 cohort/version manifest, authorized collection start and the latest ACC-702 weekly reports. Record the earliest qualifying Monday and gaps. In parallel prepare one packaged macOS 27 candidate and the [first-run protocol](2026-09-15-ux000-packaged-acceptance.md). Reuse the recorded #1725 run as a failure baseline. Test the repaired build before requesting any repeat of account setup.

## Work packages in priority order

Each open UX row appears once below. Group evidence collection on one build where possible. Keep individual tracker decisions and PRs separate. For each row record build, observation, pass criterion, evidence link and decision. Close only with evidence. Otherwise name the specific defect or missing observation and set a review date.

| Owner and rows | Work and exit test |
| --- | --- |
| Safety and feeds, UX-014, 015, 021, 026, 040, 043, 047, 050, 051, 052, 058 | Test stale, missing and rate-limited sources, saved-place impact, muted states, advisory then warning, update and expiry. Run `npm run test:ux047`, `npm run test:ux058`, `npm run test:ux050` and verify actual displayed outcomes with fixtures. No false reassurance or silent loss. |
| Desktop acceptance, UX-000, 031, 032, 033, 034, 037, 044, 076, 078 | Verify useful zero-key Home and map, light/dark, reduced motion/transparency, keyboard, VoiceOver, stacked warnings, draft retention and globe exit/reentry. Use `npm run test:ux032-browser`, `npm run test:ux044`, `npm run test:globe`. Capture native delay separately from browser timing. Apply the [Mac plan](2026-09-14-macos27-adoption.md). |
| Home and personal relevance, UX-001, 002, 005, 016 | After UX-000 passes, verify the existing [#1821](https://github.com/bradleybond512/crystal-ball/pull/1821) posture, evidence and explicit commitment in HomeShellOverlay. Run `npm run test:home-posture`. Resolve stable identity and timeline opacity design before enabling the personal lens. Run `npm run test:ux016` across time changes and overlapping places. |
| Performance, UX-035, 036, 042, 053, 056, 057, 073 | Compare identical cold starts, idle and battery sessions, hidden panels and storage growth. Run `npm run test:ux036`, `npm run test:ux053`, `npm run test:ux057` and compare against each row's thresholds. Require unchanged coverage and retained evidence. |
| Release and recovery, UX-066, 068 through 072, 074 | Maintain the verified UX-067 checks and verify CI coverage, reviewed dependency changes, branch inventory, isolated fixture restore and shipped artifact inventory. Run `npm run audit:locks` and inspect actual hosted runs and artifacts. A source inventory alone cannot establish backup recovery or shipped SBOM coverage. |
| Forecast evidence, UX-018, 019, 020, 062 | Verify timely resolutions, separate direct outcomes from proxies, collect entity and analog evidence, and show underperformance. Run `npm run test:ux018` and `npm run test:ux062`. Recalibrate only after clean held-out comparisons pass. |

**Security work in parallel.** Reconcile [Round 3](../SECURITY_SCAN_ROUND_3_FOR_CODEX.md) and [Round 4](../SECURITY_SCAN_ROUND_4_FOR_CODEX.md) against current code before scheduling repairs. Vault coordination merged in #1774. Verify remaining shadow-vault work, weather fallback and numeric rendering. Reconstruct outstanding CSP/trusted-domain changes from #1769 and quota changes from #1761 before #1770 on fresh main. Check #1889 separately. Record merged, partial, superseded or unresolved for each finding with regression evidence. Avoid replaying stale branches wholesale.

## Accuracy and calendar

- Review ACC-510 production observations and ACC-506 offline replay separately. Resolve #1951 against current main without changing live scoring from an exploratory result.
- Refresh ACC-601 readiness by cohort. The November 2 checkpoint's 424 retained records were dominated by proxy outcomes. Evaluate ACC-602 through 605 only where the board's sample, provenance and dependency requirements hold. Document supported rejection decisions and preserve the baseline when evidence is weak.
- ACC-703 requires five consecutive complete UTC weeks (35 days) covering every required cohort and version, ending with the latest completed week. Missing or partial observations break continuity. A material model change restarts affected coverage. Verify seven days without overdue resolvers and all earlier exit criteria. ACC-704 archives only after every other decision is terminal.
- If starting fresh on Monday December 14 UTC, the earliest five-week boundary is January 18, 2027 UTC. Existing valid weeks may shorten the wait. Missing data may extend it. Reforecast after the first three sessions using verified coverage and the number of rows requiring code changes.

## Final acceptance

Ask an uncoached tester to explain a changed risk, identify the affected saved place, use Home to select one action, inspect its outcome and repeat offline with stale data. Record completion, hesitation and incorrect conclusions for each step. Link failures to the owning row. Before signing off run `npm run typecheck:all`, `npm run build`, `node scripts/check-bundle-size.mjs` and the repository validation gate with affected tests. Require reviewed fixes and green hosted checks. Report product acceptance and accuracy closure separately.
