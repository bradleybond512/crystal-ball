# UX-078 globe handoff and review shelf

Draft [#1941](https://github.com/bradleybond512/crystal-ball/pull/1941) qualifies the view handoff and review presentation. It does not complete UX-078's native responsiveness or resize exit condition.

## Behavior

Home suspends before God's Vision enters and returns on exit or failed entry. Classic remains the source when opened from Classic. The review trail starts compact over the globe, expands on request, and opens its selected panel in a visible view. Urgent warning banners remain visible; no notification eligibility, acknowledgment, persistence, or delivery rule changes.

## Local validation

The view-fix named agentic gate reported `Agentic validation gate passed.` Its selected suites reported `test:pwa-deployment` 26 pass / 0 fail, `test:review-trail` 25/0, `test:repair12` 128/0, `test:homeshell` 140/0, and GDELT 2/0. Type checks, strict lint, secret scan, and build passed. Both independent Sol and exact-tip Sonnet reviews found zero blockers on that published code tip.

The combined Stage A work passed `test:globe-entry-work` 4/0, `test:globe` 53/0, `test:cesium-descriptions` 43/0, `test:repair12` 128/0, `test:review-trail` 25/0, `test:pwa-deployment` 26/0, `test:homeshell` 140/0 plus GDELT 2/0, and `test:roadmap-controller` 135/0. Browser globe E2E passed 13/0, including DPR 1/2/3 and resize. The final named agentic gate, including the new `test:globe-entry-work` script, reported `Agentic validation gate passed.` Hosted selection mapping now runs that test for both changed production files. Independent Sol review found zero code blockers on the combined diff. A fresh exact-tip Sonnet verdict is required before publication.

Detecting mutations were confirmed in `git diff` and restored to matching SHA256 and a clean tree:

| Source and restored SHA256 | Removed behavior | Green → red |
| --- | --- | --- |
| `src/App.ts` `64f3c96c93c2ed224122ea5e8fdcb9c1341e311a9468efbe57f653ec591915f6` | Home suspension | 12/0 → 9/3 |
| `src/App.ts` same checksum | Home restoration | 12/0 → 10/2 |
| `src/components/AttentionNavigator.ts` `247cfee9b09917bcbb6ca73d5ff8ca0332bce20e18baa5dbcb6dac60d565f8e4` | Details expansion | 25/0 → 24/1 |
| `src/App.ts` `f3296fdb2be6f82fd2eb997a7ed870f8cccbbbaefba73376120589463efc7fb1` | Visible Home panel routing | 16/0 → 15/1 |
| `src/styles/alerts.css` `c6b03b1f10f6504d2f197c077d22dc11075bc6b70f8a1afaa5df114fa4216558` | Globe review collapse | 1/0 → 0/1 |
| `src/components/CesiumGlobe.ts` `6c0c169f029b726236bf9a58f81983aaa362c0e9b01028f365e90901b75e0885` | Pixel-read timing log | 4/0 → 2/2 |
| `src/components/GlobeDataManager.ts` `8cd4e28f36c33043acd69302133346b1bd696475bf418fa85583c4e66ae08fc0` | No eager building request | 4/0 → 3/1 |

The stylesheet mutation used the actual CSS in a computed-style browser fixture. Its failing assertion was `'flex' !== 'none'`. The fixture uses synthetic warning rows and does not establish installed notification delivery.

## Native check and open work

`npm run desktop:build:app:full` produced an arm64 app signed by `Crystal Ball Dev`; strict code-signature verification passed. Run directly from the build folder at 1440×900 points, the candidate displayed textured Earth, a compact review trail, expanded details on request, and opened Situation Awareness in the restored Home focus view. Escape returned to Home. The original installed app was relaunched afterward; the candidate was not installed.

Three inspector-closed captures following entry took about 5.4, 9.8, and 14.3 seconds, versus 0.6 seconds on a steady globe. Desktop logs recorded a separate 6.316-second main-thread gap after a 0.715-second entry. Capture overhead prevents assigning the full delay to rendering.

Stage A's signed candidate passed strict code-signature verification and ran directly from its build folder. Ten Home → globe → Escape cycles, including nine warm reentries, returned to the intended view and showed textured Earth. UI automation measured entry calls at roughly 6.7–14.1 seconds, including capture overhead. The desktop log recorded ten entries: the first initialization was 3,861 ms, the next nine were 53–123 ms; setup was 658–1,041 ms. Ten startup pixel reads took 3–253 ms. Nine separate frame gaps lasted 5,260–7,440 ms. The measured pixel-read calls alone do not account for those gaps. The frame-gap detector measures a one-second timer delay and cannot assign cause; accessibility and screenshot automation overlapped this run. No eager building-load messages appeared during the cycles. The 3D BLDG control was clickable, but actual building tiles were not verified without a configured provider. The original installed app was restored afterward; the candidate was not installed. A 60-second Home idle control on the installed app logged zero timer gaps; a 60-second candidate-globe idle interval with no screen inspection also logged zero. Textured Earth remained visible after the globe interval. This supports an automation-related measurement confound, but does not establish first-visible-imagery latency. Intermittent user-visible delay, full native resize acceptance, and VoiceOver focus remain open. No performance fix is claimed.

Initial hosted CI found an outdated deployment test fixture and critical `cross-spawn` findings already in main's root, marketing, and MCP graphs. The fixture is repaired and locally validated. The separate lockfile repair is published as draft [#1942](https://github.com/bradleybond512/crystal-ball/pull/1942); its required CI checks passed, but it is not merged. On the next #1941 tip, hosted roadmap reconciliation found UX-078 active evidence still linked merged #1934. The active evidence now names only draft #1941; the merged links remain in the task history. Local reference export excludes #1934/#1935 and includes #1941. Hosted recheck is pending. Keep this PR draft until its exact published tip and all required gates pass.

Rollback is a revert of the handoff, navigator, and globe-specific CSS commits. No migration or persistent user-data change is involved.
