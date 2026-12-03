# December 2026 `ws` audit repair — draft #1942

## Behavior and scope

The new [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) marks `ws` 8.x below 8.23.0 vulnerable to memory exhaustion. Draft #1942's earlier `cross-spawn` patch removed its critical finding, but a fresh hosted rerun still found eight high findings: two in root, four in marketing, one in scripts, and one in cb-control. They are `ws` or packages that inherit it.

Commit `e328fb436` pins `ws` 8.23.0 in root, scripts, and cb-control direct dependencies, root's existing override, marketing's new override, and the four corresponding lockfiles. The root, marketing, and MCP `cross-spawn` 7.1.0 repair remains intact. No runtime source, endpoint, permission, audit threshold, install setting, or user data changes. `ws` remains MIT licensed. The patched 8.23.0 release is older than seven days; the newer 8.23.1 was deliberately left out to keep this repair bounded.

## Actual validation

The first root `npm ci --ignore-scripts` attempt used system Node 26 and failed with `ENOSPC`; the first commit hook also could not find `tsc` before dependencies were installed. After clearing the regenerable npm cache, the Node 22 script-disabled root install succeeded and the commit hook passed type checks. Clean installs reported `added 934 packages` in root, `added 494 packages` in marketing, `added 47 packages` in scripts, and `added 41 packages` in cb-control. `npm ls ws --package-lock-only --all --depth=20` passed in all four graphs and resolved the patched version. `npm run lockfile:check` reported `[lockfile:check] package-lock.json version fields look valid.` The staged secret scan passed eight files; the full secret scan passed 6,337 files.

`npm run audit:locks` ran after the candidate commit because the audit reads tracked Git blobs. It exited 0. The output below is quoted from `/tmp/ws-audit-final-tip.log` on the test Mac. Moderate findings remain under the existing threshold; the gate was not changed.

    [npm-audit] .: 1045 dependencies; 0 info, 0 low, 15 moderate, 0 high, 0 critical (@eslint/config-array:moderate, @typescript-eslint/eslint-plugin:moderate, @typescript-eslint/parser:moderate, @typescript-eslint/type-utils:moderate, @typescript-eslint/typescript-estree:moderate, @typescript-eslint/utils:moderate, eslint:moderate, eslint-plugin-sonarjs:moderate, fast-xml-parser:moderate, glob:moderate, minimatch:moderate, terser:moderate, typescript-eslint:moderate, vite-plugin-pwa:moderate, workbox-build:moderate)
    [npm-audit] .github/tools/codex: 7 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
    [npm-audit] marketing-site: 627 dependencies; 0 info, 0 low, 9 moderate, 0 high, 0 critical (@typescript-eslint/eslint-plugin:moderate, @typescript-eslint/parser:moderate, @typescript-eslint/type-utils:moderate, @typescript-eslint/typescript-estree:moderate, @typescript-eslint/utils:moderate, minimatch:moderate, next:moderate, terser:moderate, typescript-eslint:moderate)
    [npm-audit] scripts: 47 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
    [npm-audit] tools/cb-control: 41 dependencies; 0 info, 0 low, 0 moderate, 0 high, 0 critical
    [npm-audit] tools/mcp-server: 93 dependencies; 0 info, 0 low, 2 moderate, 0 high, 0 critical (@hono/node-server:moderate, hono:moderate)

Focused behavior checks reported the following literal runner output:

`npm run test:dependency-graph`:

    # pass 13
    # fail 0

`npm run test:dependency-runtime-contracts`:

    # pass 8
    # fail 0

`npm run test:ux054`:

    # pass 22
    # fail 0

`npm run test:supply-chain-gates`:

    # pass 27
    # fail 0

`npm run test:marketing`:

    # pass 51
    # fail 0

`npm --prefix marketing-site run build`:

    Build complete.

The final named `bash scripts/agentic-validate.sh --tests 'test:desktop-identity test:domain-retirement test:e2e:ci-wiring test:install-scripts test:supply-chain-gates test:ux054 test:workflow-security test:dependency-graph test:dependency-runtime-contracts test:marketing'` exited 0. Its Node runner totals, in output order, were:

```text
# pass 46
# fail 0
# pass 15
# fail 0
# pass 24
# fail 0
# pass 2
# fail 0
# pass 25
# fail 0
# pass 63
# fail 0
# pass 27
# fail 0
# pass 22
# fail 0
# pass 127
# fail 0
# pass 13
# fail 0
# pass 8
# fail 0
# pass 51
# fail 0
Agentic validation gate passed.
```

The gate includes type checks, lint, documentation, secret scan, and root build. Raw focused logs are `/tmp/ws-{dependency-graph,dependency-runtime,ux054,supply-chain-gates,marketing-tests,marketing-build}.log`; final gate output is `/tmp/ws-final-gate.log`.

## Detecting mutation

In a clean disposable worktree at `e328fb436`, the six-lock audit reported **0 high / 0 critical**. The test engineer recorded SHA256 for all eight scoped files, restored only those files from pre-repair `df8b44045`, inspected and saved the nonempty 5,197-byte diff, and committed the scratch mutation because the audit reads HEAD. The same audit exited 1 with **8 high / 0 critical** (root 2, marketing 4, scripts 1, cb-control 1). Returning to `e328fb436` restored all eight SHA256 values and an empty `git status --short`. Evidence: `/tmp/ws-audit-mutation-index.md`, `-applied.patch`, `-green.log`, `-red.log`, and baseline/restored hash files on the test Mac. No mutation remains in #1942's worktree.

## Review, limits, and rollback

Independent review and exact-tip Sonnet verdict remain before publication. The scripts and cb-control runtime graph suites require hosted Linux, so local Mac installs do not establish their native behavior. Hosted audit and CI must be rerun on the reviewed tip. Registry or audit unavailability remains a failure. Do not merge or install while this gate is unresolved.

Revert the `ws` commit only if replacing it with another tested patched version; otherwise the high advisory returns. The earlier `cross-spawn` commit is independent. Proposed draft update: describe both bounded dependency repairs, zero high/critical six-lock result, the eight-high detecting mutation, and open hosted acceptance. Merging, auto-merge, releases, deployment, and installation remain paused.
