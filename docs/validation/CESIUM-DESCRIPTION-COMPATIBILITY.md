# Cesium description consumer compatibility

Standard prerequisite for dependency PR1895. This changes no dependency, engine requirement, lockfile, renderer architecture, permissions, forecast/scoring policy or installed application. The Cesium upgrade itself remains held for separate qualification.

## Behavior and files

Two GlobeDataManager readers and AutoFollowEngine now accept an already-resolved string description or evaluate a Property once at the same existing JulianDate. A small module-local GDM helper returns unknown so its existing string checks/fallbacks remain intact. AutoFollow retains its old nullish fallback and non-null, non-string Property-result runtime behavior. Empty strings and HTML remain unchanged. Positions, filtering, timestamps, scores and independent clock reads are preserved.

Changed production: `src/components/GlobeDataManager.ts`, `src/components/gods-vision/AutoFollowEngine.ts`. The consumer fixture executes the actual GDM methods/helper through the existing AST convention and directly exercises inactive AutoFollow refresh/public getters. Raw plain-entity fixtures expose the bug that Cesium Entity setters would otherwise hide by wrapping strings in ConstantProperty. Tests also use real ConstantProperty and time-dependent properties. Test registration and routing are additive.

## Actual validation

Initial consumer run: 34 pass / 6 fail at all three raw-string reads. Expanded final suite: 43 pass / 0 fail.

| Command | Literal output |
| --- | --- |
| `npm run test:cesium-descriptions` | `# pass 43` / `# fail 0` |
| `npm run test:globe` | `# pass 53` / `# fail 0` |
| `npm run test:ux016` | `# pass 15` / `# fail 0` |

```text
bash scripts/agentic-validate.sh --tests "test:cesium-descriptions test:globe test:ux016"
Agentic validation gate passed.
Tests run: test:cesium-descriptions test:globe test:ux016
```

Exit0 includes lockfile, strict lint, `tsc --noEmit && tsc --noEmit -p tsconfig.api.json`, secret/config/documentation/roadmap checks and current-dependency build. Existing bundler/import and roadmap advisories remain. Tests do not request providers, touch user storage, start a viewer or move the camera. Original targeted ESLint and final diff checks also exited0.

## Clean mutation proofs

Code commit `45f95241912349f58dc92c7942d3917f5f0bbbe4`, based on main b3758595. Each mutation began with empty status, recorded SHA256, matched exactly once, and had its applied diff inspected before execution. Each restored the checksum and empty status. Full receipts/diffs/assertions/logs are retained in local `next-nov29/pr1895-consumer-mutations/`; command was `npm run test:cesium-descriptions` under Node22 and canonical TMPDIR.

| Mutated fix | File | Green pass/fail | Red pass/fail |
| --- | --- | ---: | ---: |
| Shared string guard | GlobeDataManager.ts | 43/0 | 39/4 |
| Timestamp reader call site | GlobeDataManager.ts | 43/0 | 41/2 |
| Event-block reader call site | GlobeDataManager.ts | 43/0 | 41/2 |
| AutoFollow string guard | gods-vision/AutoFollowEngine.ts | 43/0 | 41/2 |

Failures were actual raw HTML/empty-string `getValue is not a function` exceptions, not compiler failures or timeouts. Final restored run: 43 pass / 0 fail.

## Review, limits and rollback

Actual final independent Sol/Sonnet review and hosted gates remain required before publication/merge; conclusions are recorded separately after committing this report. This does not qualify Cesium1.147, its new packages or raised Node minimum. No candidate-dependency install/build, full browser rendering or packaged app verification is claimed by these fixtures. Original PR1895 remains separate until its remaining supply-chain and runtime requirements pass.

Rollback restores the three prior reads while retaining current dependencies. No migration exists. Manual acceptance should inspect globe labels/timeline/AutoFollow with representative fixtures and separately verify any future dependency update. Public releases/deployment remain paused; PR1920 is untouched. Proposed PR description: support both Cesium description representations while preserving existing evaluation and fallback behavior, with43consumer tests,53globe tests,15timeline tests and four mutation proofs.
