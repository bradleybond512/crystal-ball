# UX-079: Entity Heat keyboard filters

Draft [#1950](https://github.com/bradleybond512/crystal-ball/pull/1950)
is limited to Entity Heat semantics, focus restoration and a keyboard regression.
It does not change the rail's position, entity ranking, filter payload, refresh
timing, alert behavior or installed app.

## Behavior

Entity filters are native buttons with a visible keyboard outline. Native Enter
and Space activation use the same click listener as pointer activation. On
refresh, focus returns only to the matching visible entity if it is still in
the rail. A removed entity does not activate or transfer focus to another
entity. Refresh does not steal outside focus. Anomaly indicators remain
non-interactive spans.

## Evidence

`npm run test:entity-heat-keyboard` under Node 22 ran the actual component,
ranking function, and rail stylesheet rules in a network-isolated fixture with
synthetic alerts and anomaly data. Chromium had **3 passed, 0 failed**.
`npx playwright test --config playwright.entity-heat.config.mjs --project=webkit`
with the pinned
Playwright WebKit build also had **3 passed, 0 failed** (Option+Tab on macOS).
The suite checks Tab reachability, Enter/Space/pointer payloads, identity
through subscriber and timer reordering, filtering with fresh IDs, and
focus when an entity is removed or the rail is hidden.

In the isolated clone, each mutation was confirmed by its diff and reverted
to the same source checksums and clean tree:

| Mutation | Chromium result | Detecting assertion |
|---|---|---|
| Replace the entity button with the former span | 0 passed, 3 failed | Tab lands after the rail instead of on USA |
| Remove focus restoration | 2 passed, 1 failed | Updating alert ranks loses focus on USA |
| Remove the keyboard outline rule | 2 passed, 1 failed | Keyboard outline width is no longer 2 px |

SHA-256 after restoration:

- `src/components/EntityHeatRail.ts`: `079b314ccaff801713f716dfddf9f0537c53c8b8537246db951b5bb054c0f15d`
- `src/styles/main.css`: `5ab0796b46323776026bdd6eb6349d59f092b19dc0e84cd4aa0618e61837ccfa`

## Hosted test placement

The Accessibility job invokes the focused Chromium Playwright suite after
installing Chromium. The browserless targeted job retains its regular
component and workflow coverage. The CI wiring tests enforce that split.
The production renderer's anomaly loop is a separate helper to stay under
the unchanged ESLint complexity limit.

## Limits and rollback

The browser component fixture is not signed Tauri app, VoiceOver or installed
acceptance. For manual installed acceptance once separately authorized, seed
two entities in the test profile, Tab to an entity, refresh with its rank
changed, activate with Enter/Space, and confirm the new alert set opens. Verify
the rail remains out of the focus order while triage hides it.

Revert this isolated PR to roll back; no migration or data change is involved.
