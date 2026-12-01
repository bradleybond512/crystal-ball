# UX-078 globe handoff and review shelf

Draft [#1941](https://github.com/bradleybond512/crystal-ball/pull/1941) qualifies the view handoff and review presentation. It does not complete UX-078's native responsiveness or resize exit condition.

## Behavior

Home suspends before God's Vision enters and returns on exit or failed entry. Classic remains the source when opened from Classic. The review trail starts compact over the globe, expands on request, and opens its selected panel in a visible view. Urgent warning banners remain visible; no notification eligibility, acknowledgment, persistence, or delivery rule changes.

## Local validation

The final named agentic gate reported `Agentic validation gate passed.` Its selected suites reported `test:pwa-deployment` 26 pass / 0 fail, `test:review-trail` 25/0, `test:repair12` 128/0, `test:homeshell` 140/0, and GDELT 2/0. Type checks, strict lint, secret scan, and build passed. Both independent Sol and exact-tip Sonnet reviews found zero blockers.

Detecting mutations were confirmed in `git diff` and restored to matching SHA256 and a clean tree:

| Source and restored SHA256 | Removed behavior | Green → red |
| --- | --- | --- |
| `src/App.ts` `64f3c96c93c2ed224122ea5e8fdcb9c1341e311a9468efbe57f653ec591915f6` | Home suspension | 12/0 → 9/3 |
| `src/App.ts` same checksum | Home restoration | 12/0 → 10/2 |
| `src/components/AttentionNavigator.ts` `247cfee9b09917bcbb6ca73d5ff8ca0332bce20e18baa5dbcb6dac60d565f8e4` | Details expansion | 25/0 → 24/1 |
| `src/App.ts` `f3296fdb2be6f82fd2eb997a7ed870f8cccbbbaefba73376120589463efc7fb1` | Visible Home panel routing | 16/0 → 15/1 |
| `src/styles/alerts.css` `c6b03b1f10f6504d2f197c077d22dc11075bc6b70f8a1afaa5df114fa4216558` | Globe review collapse | 1/0 → 0/1 |

The stylesheet mutation used the actual CSS in a computed-style browser fixture. Its failing assertion was `'flex' !== 'none'`. The fixture uses synthetic warning rows and does not establish installed notification delivery.

## Native check and open work

`npm run desktop:build:app:full` produced an arm64 app signed by `Crystal Ball Dev`; strict code-signature verification passed. Run directly from the build folder at 1440×900 points, the candidate displayed textured Earth, a compact review trail, expanded details on request, and opened Situation Awareness in the restored Home focus view. Escape returned to Home. The original installed app was relaunched afterward; the candidate was not installed.

Three inspector-closed captures following entry took about 5.4, 9.8, and 14.3 seconds, versus 0.6 seconds on a steady globe. Desktop logs recorded a separate 6.316-second main-thread gap after a 0.715-second entry. Capture overhead prevents assigning the full delay to rendering. The delay, resize acceptance, and VoiceOver focus remain open. A bounded measurement design is prepared; no performance fix is claimed.

Initial hosted CI found an outdated deployment test fixture and critical `cross-spawn` findings already in main's root, marketing, and MCP graphs. The fixture is repaired and locally validated; a separate dependency repair is under review. Keep this PR draft until its exact published tip and all required gates pass.

Rollback is a revert of the handoff, navigator, and globe-specific CSS commits. No migration or persistent user-data change is involved.
