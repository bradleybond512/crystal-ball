# Tauri CLI 2.12.5 qualification

The CLI update passed an isolated, full ARM64 app build with the existing stable signing identity. Independent exact-tip review and hosted CI are pending. This successor supersedes the proposed 2.12.4 update in PR1750; it does not change the application Tauri runtime or authorize installation or release.

## Scope and upstream evidence

Base: `7c0dccee47851a6d69cbb124f9299bc473e954d2`. The root CLI request changes from `^2.11.4` to `^2.12.5`. Exactly 13 lock records change: the root request, CLI wrapper and 11 existing platform binaries. Package names, every unrelated lock record, Cargo files, overrides, vendor, `.npmrc`, capabilities and signing/build/install policy remain unchanged. Five Linux records add official registry libc selectors that were absent from the baseline lock.

The 2.12.4 candidate was held because its attested upstream lock contained Zstandard dependencies within examined Linux RPM advisory ranges; macOS exploitability was not claimed. Version 2.12.5 was published November 16, 2026, more than 13 days before qualification. It is the next patch and the smallest mature version verified clear of the examined advisory families.

All 12 official tarballs matched SHA512 integrity and SHA1 metadata. All 12 registry signatures and npm/Sigstore attestations verified, identifying official `tauri-apps/tauri` commit `4acdc0a2230ced11567a90962b07eedfa53dc3d2`. The attested lock contains zip9.4.1, zstd0.14.3, zstd-safe8.2.0 and zstd-sys2.1.2+zstd.1.5.7. The recorded range verifier reported `19 advisory range checks: 19 clear / 0 affected`. This is limited to the named ZIP/Zstd families, not a universal vulnerability claim.

All 12 packages declare Apache-2.0 OR MIT, Node>=10 and no preinstall/install/postinstall/prepare hooks. The wrapper includes dual license files; binary archives declare that license without standalone license files. Only Node22.23.1 was runtime-tested. The wrapper has no required npm dependencies. The platform package set is unchanged. Mac signer dependency2.4.3 is unchanged between2.12.4 and2.12.5; the actual build below qualifies the larger2.11.4→2.12.5 change.

Primary sources: [official npm manifest](https://registry.npmjs.org/@tauri-apps%2fcli/2.12.5), [official releases](https://v2.tauri.app/release/@tauri-apps/cli/all-versions/) and [attested Cargo lock](https://github.com/tauri-apps/tauri/blob/4acdc0a2230ced11567a90962b07eedfa53dc3d2/Cargo.lock).

## Executed validation

Commands used Node22.23.1/npm10.9.8 and TMPDIR=/private/tmp in an isolated worktree. npm used private empty user/global configs and the unchanged tracked ignore-scripts/legacy-peer-deps policy. Installation did not modify manifest, lock, npm policy or Cargo hashes.

| Command | Actual output or measured result |
| --- | --- |
| `npm run lockfile:check` | exit0; `[lockfile:check] package-lock.json version fields look valid.` |
| `npm ci --ignore-scripts --no-fund --no-audit` | exit0; `added 934 packages in 18s` |
| `npm ls --all --json` | exit0; full raw tree retained; recursive problems/missing/invalid/extraneous analysis: `[]` |
| `npm audit signatures --json` | exit0; `{"invalid":[],"missing":[]}` |
| `npm audit --audit-level=high --json` | exit0; vulnerability metadata: `{"info":0,"low":1,"moderate":14,"high":0,"critical":0,"total":15}` |
| `npm run version:check` | exit0; `[version:check] OK. package.json, package-lock.json, tauri.conf.json, Cargo.toml, Cargo.lock, and Info.plist are all 2.25.148.` |
| `python3 test-cli-behavior.py` | six real CLI checks passed: version/help/build-help/bundle-help/native resolution; invalid command returned expected exit2 |
| `npm run bundle:check` | `total: 5.12 MB / 6.00 MB`; `eager: 3.7 KB / 2.85 MB`; `All bundle-size policies satisfied.` |

Fresh baseline lock-only audit at7c0dccee and candidate audit have exactly equal complete vulnerability objects. An earlier graph-audit snapshot differed only in two affected-dependent lists; a fresh baseline comparison resolved that attribution drift without filtering diagnostics or changing policy. Existing15 low/moderate findings remain; no high/critical finding was suppressed.

The actual installed Darwin ARM64 module matches the independently verified archive, SHA256 `8dc4b2f6668bc42c07c334f94b79ec7f7733ad1b7ab5550904d292c1d3d062d0`. The CLI reports `tauri-cli 2.12.5`.

The exact gate command was:

```sh
bash scripts/agentic-validate.sh --tests "test:dependency-graph test:install-scripts test:signing-phase-a test:desktop-identity"
```

Actual suite summaries: dependency graph `# pass 13 / # fail 0`; install scripts `# pass 63 / # fail 0`; signing phase A `# pass 22 / # fail 0` and `# pass 4 / # fail 0`; desktop identity `# pass 46 / # fail 0`, `# pass 15 / # fail 0`, `# pass 24 / # fail 0`. Total187pass/0fail. Strict lint, all type checks, secrets scan, cross-agent preflight, docs, roadmap and web build also passed. Final output: `Agentic validation gate passed.`

No repository behavior test or production function changes in this dependency-only update. The external acceptance test executes the selected project's real CLI: baseline2.11.4 produced `# pass 0 / # fail 1` with expected2.12.5/actual2.11.4; candidate produced `# pass 1 / # fail 0`. This establishes selected-version detection, not a source mutation proof or proof of every upstream behavior. Existing signing/packaging adversarial tests were executed unchanged.

## Actual signed app build

A fresh private APFS clone of the existing release cache was created with6702 distinct file inodes; no symlink resolves into the donor. Only the copied destination bundle directory was removed before building. The donor stayed clean and its selected Cargo/compiler/executable/app hashes remained unchanged. No shared target directory was used.

```sh
env -u CARGO_TARGET_DIR PATH="/opt/homebrew/opt/node@22/bin:$PATH" TMPDIR=/private/tmp npm run desktop:build:app:full -- --require-stable-identity
```

Exit0 in87.1seconds. Actual native output: `Finished release profile [optimized] target(s) in 32.16s`; fresh bundle `Crystal Ball.app (138.14 MiB)`. The unchanged wrapper verified the Node download, rebuilt self-contained wgrib2, built frontend/sidecar/native code and signed with `Crystal Ball Dev` using hardened runtime. No bypass or fallback flag was used.

Post-build checks passed: repository `verifyAppBundle`, `assertStableSignedApp`, fresh `verifyMacApp`, `codesign --verify --deep --strict`, ARM64 architecture, identifier `com.bradleybond.crystalball`, version2.25.148 and exact configured entitlements (`allow-jit` and location). All245 configured resource entries (242unique files) match their build inputs by SHA256. Bundled Node's own signature verifies. Candidate app directory SHA256: `e3ea7740c2101b2b41cfde8496e50fd5359c6d28cc673539921e8a3698ec84df`.

The earlier donor app predates the graph repair, so differing application assets cannot be attributed solely to the CLI; this is not a reproducible-build or same-source binary comparison. Resource completeness, architecture, identity, entitlements and signature were measured on the new output. Only the macOS ARM64 app build was executed locally; other platform archive provenance is verified, but their packaging behavior is not locally exercised. No app was installed or launched, and no release artifact was published.

## Evidence and rollback

Raw evidence is retained under session artifact `next-nov29b/pr1750/candidate-2.12.5` (registry manifests, archives, attestations, advisory JSON/range results) and `next-nov29b/pr1750/implementation` (unfiltered npm tree/audits, preservation proof, CLI red/green, full gate, build command/log, signed app receipt, resource and donor verification). These local artifacts are supplementary; the exact command summaries above remain in the repository for reviewers.

Manual follow-up is limited to reviewing the recorded build/signature evidence; application launch/installation is outside this qualification. Rollback restores only the prior CLI manifest request, root lock request and12 lock package records while retaining the graph repair, then reruns the packaging checks. A signing or packaging failure blocks acceptance rather than weakening the existing policy.
