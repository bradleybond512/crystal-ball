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
`ENTITY_HEAT_BROWSER=webkit npm run test:entity-heat-keyboard` with the pinned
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

- `src/components/EntityHeatRail.ts`: `c4f9ea90afbacfa669ea883fc1c0cf0d08327181dfe614a8bca8cad5ddf70954`

- `src/styles/main.css`: `61e33d5e1d22c1d4f8abe975032dfe999d605b3c8a48051d10e9dfd6a07321b6`

## Limits and rollback

The browser component fixture is not signed Tauri app, VoiceOver or installed
acceptance. For manual installed acceptance once separately authorized, seed
two entities in the test profile, Tab to an entity, refresh with its rank
changed, activate with Enter/Space, and confirm the new alert set opens. Verify
the rail remains out of the focus order while triage hides it.

Revert this isolated PR to roll back; no migration or data change is involved.
