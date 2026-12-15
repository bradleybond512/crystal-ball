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

## December 15 checkpoint

At [cc41eeed94](https://github.com/bradleybond512/crystal-ball/tree/cc41eeed94), `npm run roadmap:check` reports 118 entries. There are 64 done and 54 open (41 monitoring, eight waiting, four to do and one blocked). No task is eligible for automatic assignment. The [hosted controller](https://github.com/bradleybond512/crystal-ball/actions/runs/49582445958) passed on the last PR. [Issue #1680](https://github.com/bradleybond512/crystal-ball/issues/1680) still showed the earlier counts at inspection. Compare again after the scheduled report.

All six claims merged and remain in monitoring. Record each acceptance decision on its own board.

| Owner | Merged work | Next observation |
| --- | --- | --- |
| Desktop | UX-034 #1946 and UX-080 #1952 | Stack warnings with Just In, Related and Entity Heat. Resize and verify every visible action remains reachable. |
| Desktop | UX-078 #1941 | Time first imagery, resize, leave and reenter the globe. Check the review shelf with VoiceOver. |
| Desktop | UX-079 #1950 and UX-081 #1953 | Keep keyboard focus on a reordered entity. Check Enter on one current Library result and on ambiguous input. Record WebKit Tab behavior separately. |
| Forecast | ACC-506 #1951 | Keep live defaults fixed. Complete the remaining safety fixtures and chronological evaluation on settled outcomes. |

On that revision, `npm run` scripts `test:roadmap-controller`, `test:ux047`, `test:ux058`, `test:ux050`, `test:ux016`, `test:ux036`, `test:ux053`, `test:ux057`, `test:ux018`, `test:ux062`, `test:ux044` and `test:home-posture` recorded 1,309 passes, zero failures and zero skips across overlapping suites. `npm run typecheck:all` and `node scripts/check-bundle-size.mjs` passed. Installed acceptance remains open. Prepare one verified macOS 27 candidate with adequate free build space and follow the [first-run protocol](2026-09-15-ux000-packaged-acceptance.md). Use #1725 as the failure baseline. Keep background sync paused.

## Work packages in priority order

Each open UX row appears once below. Group evidence collection on one build where possible. Keep individual tracker decisions and PRs separate. For each row record build, observation, pass criterion, evidence link and decision. Close only with evidence. Otherwise name the specific defect or missing observation and set a review date.

| Owner and rows | Work and exit test |
| --- | --- |
| Safety and feeds, UX-014, 015, 021, 026, 040, 043, 047, 050, 051, 052, 058 | Test stale, missing and rate-limited sources, saved-place impact, muted states, advisory then warning, update and expiry. Run `npm run test:ux047`, `npm run test:ux058`, `npm run test:ux050` and verify actual displayed outcomes with fixtures. No false reassurance or silent loss. |
| Desktop acceptance, UX-000, 031, 032, 033, 034, 037, 044, 076, 078 through 081 | Verify useful zero-key Home and map, light/dark, reduced motion/transparency, keyboard, VoiceOver, stacked warnings, draft retention and globe exit/reentry. Use `npm run test:ux032-browser`, `npm run test:ux044`, `npm run test:globe`. Capture native delay separately from browser timing. Apply the [Mac plan](2026-09-14-macos27-adoption.md). |
| Home and personal relevance, UX-001, 002, 005, 016 | After UX-000 passes, verify the existing [#1821](https://github.com/bradleybond512/crystal-ball/pull/1821) posture, evidence and explicit commitment in HomeShellOverlay. Run `npm run test:home-posture`. Resolve stable identity and timeline opacity design before enabling the personal lens. Run `npm run test:ux016` across time changes and overlapping places. |
| Performance, UX-035, 036, 042, 053, 056, 057, 073 | Compare identical cold starts, idle and battery sessions, hidden panels and storage growth. Run `npm run test:ux036`, `npm run test:ux053`, `npm run test:ux057` and compare against each row's thresholds. Require unchanged coverage and retained evidence. |
| Release and recovery, UX-066, 068 through 072, 074 | Maintain the verified UX-067 checks and verify CI coverage, reviewed dependency changes, branch inventory, isolated fixture restore and shipped artifact inventory. Run `npm run audit:locks` and inspect actual hosted runs and artifacts. A source inventory alone cannot establish backup recovery or shipped SBOM coverage. |
| Forecast evidence, UX-018, 019, 020, 062 | Verify timely resolutions, separate direct outcomes from proxies, collect entity and analog evidence, and show underperformance. Run `npm run test:ux018` and `npm run test:ux062`. Recalibrate only after clean held-out comparisons pass. |

**Security work in parallel.** Reconcile [Round 3](../SECURITY_SCAN_ROUND_3_FOR_CODEX.md) and [Round 4](../SECURITY_SCAN_ROUND_4_FOR_CODEX.md) against current code before scheduling repairs. Vault coordination merged in #1774. Verify remaining shadow-vault work, weather fallback and numeric rendering. Reconstruct outstanding CSP/trusted-domain changes from #1769 and quota changes from #1761 before #1770 on fresh main. Check #1889 separately. Record merged, partial, superseded or unresolved for each finding with regression evidence. Avoid replaying stale branches wholesale.

## Accuracy and calendar

- Review ACC-510 production observations and ACC-506 offline replay separately. Use the offline fixtures merged in #1951.
- Refresh ACC-601 readiness by cohort. The November 2 checkpoint's 424 retained records were dominated by proxy outcomes. Evaluate ACC-602 through 605 only where the board's sample, provenance and dependency requirements hold. Document supported rejection decisions and preserve the baseline when evidence is weak.
- ACC-703 requires five consecutive complete UTC weeks (35 days) covering every required cohort and version, ending with the latest completed week. Missing or partial observations break continuity. A material model change restarts affected coverage. Verify seven days without overdue resolvers and all earlier exit criteria. ACC-704 archives only after every other decision is terminal.
- [RC-2 #1805](https://github.com/bradleybond512/crystal-ball/pull/1805) merged October 17 at 13:40:05 UTC. The [November 2 manifest](../validation/ACC-008-2026-11-02.json) explicitly sets `proofWindowEligible` to false. An authorized start remains unverified. The four weekly reports starting November 9 through November 30 were partial. The December 7 report had zero fresh observations out of 665. The week of December 14 already has gaps. Fresh observations resumed December 15. A missing evaluation projection can produce the same unavailable label as a closed app.
- Obtain an eligible cohort and version manifest and verify the authorized start before counting weeks. If both are in place by December 21 at 00:00 UTC, the earliest possible five-week boundary is January 25, 2027 at 00:00 UTC. Recalculate from the next qualifying Monday after any gap. No historical week was credited.

## Final acceptance

Ask an uncoached tester to explain a changed risk, identify the affected saved place, use Home to select one action, inspect its outcome and repeat offline with stale data. Record completion, hesitation and incorrect conclusions for each step. Link failures to the owning row. Before signing off run `npm run typecheck:all`, `npm run build`, `node scripts/check-bundle-size.mjs` and the repository validation gate with affected tests. Require reviewed fixes and green hosted checks. Report product acceptance and accuracy closure separately.
