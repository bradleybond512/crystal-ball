# Desktop Packaging and Release Evidence

macOS is the primary desktop platform. Windows and Linux builds are experimental;
build-matrix coverage is not evidence of feature or packaged-runtime parity.

The packaging helper accepts these variant arguments:

- **full** -> `Crystal Ball`
- **tech** -> `Tech Monitor`
- **finance** -> `Finance Monitor`

The packaging CLI accepts `full`, `tech`, and `finance`. `VITE_VARIANT` selects
the frontend; it does not select the native app identity by itself. The native
identity source in this change selects a variant-specific Tauri config through
`scripts/release-metadata.mjs`. Source checks do not establish packaged runtime
acceptance; do not treat non-full examples as verified release procedures without
that separate acceptance evidence.

The helper also accepts `--os linux` and targets AppImage. Windows targets NSIS/MSI.
These supported arguments do not change their experimental product status.

## Platform support (source inventory)

This source inventory was checked against commit
`0ce26281fdb3bbba12c6fa02bf723c9b3c841dd8`; recheck the linked source paths as
the code changes. No packaged runtime behavior, including macOS, was verified
by this inventory. macOS is the primary platform; Windows and Linux remain
experimental. **Not verified** means packaged runtime evidence is missing, not
that the feature is necessarily absent. **Unsupported** means the cited source
explicitly returns an unsupported outcome.

| Capability | macOS (primary) | Windows (experimental) | Linux (experimental) | Source and evidence boundary |
| --- | --- | --- | --- | --- |
| Install packages | Apple Silicon and Intel; app/DMG targets | x64 NSIS/MSI targets | x64 and ARM64 AppImage targets | [Build matrix](../.github/workflows/build-desktop.yml#L113-L139); the [clean-machine checklist](#release-checklist-clean-machine) still applies to each offered artifact. |
| Automatic updates | Full app only; native staging/apply paths | Full-app version check can direct to browser; automatic apply unsupported | Same as Windows | [Native staging](../src-tauri/src/main.rs#L2317-L2336) and [apply](../src-tauri/src/main.rs#L2639-L2650); Tech/Finance automatic channels are unavailable. Actual upgrades, signer continuity and rollback require separate verification. |
| Credential storage | Native Apple keyring backend configured; encrypted shadow copy uses a machine-derived key | Native Windows keyring backend configured; no macOS shadow recovery | Direct Linux Secret Service adapter configured for encrypted sessions; no macOS shadow recovery | [Platform dependencies](../src-tauri/Cargo.toml#L27-L36), [Linux adapter](../src-tauri/src/credential_store.rs#L1-L6) and its [encrypted connection](../src-tauri/src/credential_store.rs#L72-L75), [shadow implementation](../src-tauri/src/main.rs#L790-L865); no hardware-backed protection claim. Backend availability, permission prompts and persistence require packaged verification. |
| Native notifications and iMessage | Native notification handoff to macOS can be rate-limited; iMessage integration exists | Native notification command unsupported; iMessage unavailable | Same as Windows | [Native command and platform branches](../src-tauri/src/main.rs#L1857-L1900); handoff does not prove a notification was displayed. This row does not describe in-app or browser notices. |
| Current location | Native request path; permission and availability dependent | Native request unsupported | Native request unsupported | [Native location command](../src-tauri/src/current_location_native.rs#L12-L33) and [native request](../src/services/location.ts#L139-L147) and [desktop/browser selection](../src/services/location.ts#L180-L182); the desktop service selects native and returns its response or error, without retrying through the browser. |
| Node.js sidecar | Bundled Node runtime expected in non-debug builds | Bundled Node runtime expected in non-debug builds, with Windows resource-layout handling | Bundled Node runtime expected in non-debug builds | [Native runtime resolution](../src-tauri/src/main.rs#L4049-L4111); non-debug builds do not fall back to system Node. Startup, health and recovery are not established for a particular artifact by these paths. |
| MCP companion | Separately installed; [documented macOS workflow](AGENT_ACCESS.md#requirements) requires the desktop app | Companion integration not verified | Companion integration not verified | [Runtime file discovery](../tools/mcp-server/sidecar-client.mjs#L5-L15) defaults to the Mac app's published runtime files; no equivalent non-Mac support claim. |
| Globe | Shared Cesium/WebGL source path | Shared source path; packaged performance and compatibility not verified | Shared source path; packaged performance and compatibility not verified | [Globe initialization](../src/components/GodsVisionView.ts#L145-L165) logs initialization failures and tears down the view. Build success does not prove rendering, interaction or GPU/WebView support on any particular machine. |

The web edition has no desktop credential store or sidecar and cannot host the
MCP server. See the [desktop/web boundary in the operator manual](USER_MANUAL.md#1-getting-started).

### Platform artifact acceptance

Record the source commit, version, variant, OS and architecture, artifact filename,
checksum, and observed result for each offered package. CI is not a substitute
for that record:

- The Windows build's [installer existence check](../.github/workflows/build-desktop.yml#L368-L377)
  requires at least one NSIS or MSI artifact. It is not installation or
  startup evidence.
- The Linux [AppImage smoke step](../.github/workflows/build-desktop.yml#L379-L407)
  launches under Xvfb, attempts a screenshot, and checks process survival after
  a short wait. That is not a complete rendering or feature test, nor does it
  establish behavior on another Linux distribution or desktop session. Retain
  the existing WebKit sandbox warning/refusal acceptance in the readiness ledger.
- macOS identity, signature and notarization checks are distinct from clean-machine
  launch, update/rollback, credential prompts and native interaction checks.

See the [2.25.148 release readiness ledger](releases/2.25.148-readiness.md) for
that candidate's hold and unresolved acceptance. Its [December 30 Full build-only
diagnostic checkpoint](releases/2.25.148-readiness.md#full-build-only-diagnostic-checkpoint-december-30-2026-0031-utc)
records five successful platform build jobs at its identified source commit, not
acceptance of published or installed packages. The per-artifact record must distinguish
not run, failed and passed for installation/startup, sidecar readiness/recovery,
credential storage, the applicable update and native notification/location paths,
MCP companion setup, and globe rendering/interaction. Do not describe an artifact
as verified, signed/notarized or feature-equivalent without its own evidence.

## Prerequisites

- Node.js + npm
- Rust toolchain
- OS-native Tauri build prerequisites:
  - macOS: Xcode command-line tools
  - Windows: Visual Studio Build Tools + NSIS + WiX

Install dependencies (this also installs the pinned Tauri CLI used by desktop scripts):

```bash
npm ci
```

All desktop scripts call the local `tauri` binary from `node_modules/.bin`; no runtime `npx` package download is required after `npm ci`.
If the local CLI is missing, `scripts/desktop-package.mjs` now fails fast with an explicit `npm ci` remediation message.

## Network preflight and remediation

Before running desktop packaging in CI or managed networks, verify connectivity and proxy config:

```bash
npm ping
curl -I https://index.crates.io/
env | grep -E '^(HTTP_PROXY|HTTPS_PROXY|NO_PROXY)='
```

If these fail, use one of the supported remediations:

- Internal npm mirror/proxy.
- Internal Cargo sparse index/registry mirror.
- Pre-vendored Rust crates (`src-tauri/vendor/`) + Cargo offline mode.
- CI artifact/caching strategy that restores required package inputs before build.

See `docs/TAURI_VALIDATION_REPORT.md` for failure classification labels and troubleshooting flow.

## Packaging commands

`npm run desktop:build:full` runs texture-input download, full macOS packaging and
`local-install.mjs`. Outside CI that last step installs and relaunches
`~/Applications/Crystal Ball.app`; CI skips the install. This is an operational
install command, not a build-only check.

Use the separate app-only packaging path when an install is not intended:

```bash
npm run desktop:build:app:full
```

It still builds/signs an app and may download build inputs; it does not install,
relaunch or produce a DMG. Passing `--app-only` through `desktop:build:full` does
not remove that wrapper's later install step.

To view script usage/help:

```bash
npm run desktop:package -- --help
```

### macOS (`.app` + `.dmg`)

```bash
npm run desktop:package:macos:full
npm run desktop:package:macos:tech
# or generic runner
npm run desktop:package -- --os macos --variant full
```

### Windows (`.exe` + `.msi`)

```bash
npm run desktop:package:windows:full
npm run desktop:package:windows:tech
# or generic runner
npm run desktop:package -- --os windows --variant tech
```

The helper's targets are:

- macOS local default: build `app`, sign locally, then create a DMG; `--app-only` stops before DMG creation
- macOS `--sign`: Tauri builds `app,dmg`, followed by signature checks
- Windows: `nsis,msi`
- Linux: `appimage`

## Rust dependency modes (online vs restricted network)

From `src-tauri/`, the project supports two packaging paths:

### 1) Standard online build (default)

Use normal Cargo behavior (crates.io):

```bash
cd src-tauri
cargo generate-lockfile
cargo tauri build --config tauri.conf.json
```

### 2) Restricted-network build (pre-vendored or internal mirror)

An optional vendored source is defined in `src-tauri/.cargo/config.toml`. To use it, first prepare vendored crates on a machine that has registry access:

```bash
# from repository root
cargo vendor --manifest-path src-tauri/Cargo.toml src-tauri/vendor
```

Then enable offline mode using either method:

- One-off CLI override (no file changes):

```bash
cd src-tauri
cargo generate-lockfile --offline --config 'source.crates-io.replace-with="vendored-sources"'
cargo tauri build --offline --config 'source.crates-io.replace-with="vendored-sources"' --config tauri.conf.json
```

- Local override file (recommended for CI/repeatable offline jobs):

```bash
cp src-tauri/.cargo/config.local.toml.example src-tauri/.cargo/config.local.toml
cd src-tauri
cargo generate-lockfile --offline
cargo tauri build --offline --config tauri.conf.json
```

For CI or internal mirrors, publish `src-tauri/vendor/` as an artifact and restore it before the restricted-network build. If your organization uses an internal crates mirror instead of vendoring, point `source.crates-io.replace-with` to that mirror in CI-specific Cargo config and run the same build commands.

## Optional signing/notarization hooks

Signing, notarization and artifact integrity are separate evidence:

- Default local macOS packaging attempts the stable self-signed `Crystal Ball Dev`
  identity (or `CRYSTALBALL_SIGN_IDENTITY`). Interactive builds can fall back to
  ad-hoc signing. `--require-stable-identity` or the corresponding main-sync setting
  refuses that fallback. Neither self-signed nor ad-hoc means Developer ID or Apple
  notarization. See [local signing identity](guides/crystal-ball-dev-signing-identity.md).
- Explicit `--sign` requires configured signing variables and uses the developer
  signing path. Notarization needs its own credentials and successful service
  result; signing success alone does not establish it.
- The [desktop build workflow](../.github/workflows/build-desktop.yml) supports
  build-only candidates that may fall back to ad-hoc signing when credentials are
  unavailable. Publish mode checks for the required Apple Developer ID signing
  and notarization credentials before building; credential presence is not an
  outcome. A green run in either mode does not by itself establish Developer ID
  signing, notarization/stapling or public-release acceptance. Record the evidence
  separately and consult the [2.25.148 release readiness ledger](releases/2.25.148-readiness.md)
  for its source-level pauses and acceptance requirements.

### macOS Apple Developer signing + notarization

Set before packaging (Developer ID signature):

```bash
export TAURI_BUNDLE_MACOS_SIGNING_IDENTITY="Developer ID Application: Your Company (TEAMID)"
export TAURI_BUNDLE_MACOS_PROVIDER_SHORT_NAME="TEAMID"
# optional alternate key accepted by Tauri tooling:
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Company (TEAMID)"
```

For notarization, choose one auth method:

```bash
# Apple ID + app-specific password
export APPLE_ID="you@example.com"
export APPLE_PASSWORD="app-specific-password"
export APPLE_TEAM_ID="TEAMID"

# OR App Store Connect API key
export APPLE_API_KEY="ABC123DEFG"
export APPLE_API_ISSUER="00000000-0000-0000-0000-000000000000"
export APPLE_API_KEY_PATH="$HOME/.keys/AuthKey_ABC123DEFG.p8"
```

Use the explicit developer-signing alias when that is the intended path:

```bash
npm run desktop:package:macos:full:sign
```

### Windows Authenticode signing

Set before packaging (PowerShell):

```powershell
$env:TAURI_BUNDLE_WINDOWS_CERTIFICATE_THUMBPRINT="<CERT_THUMBPRINT>"
$env:TAURI_BUNDLE_WINDOWS_TIMESTAMP_URL="https://timestamp.digicert.com"
# optional: if using cert file + password instead of cert store
$env:TAURI_BUNDLE_WINDOWS_CERTIFICATE="C:\path\to\codesign.pfx"
$env:TAURI_BUNDLE_WINDOWS_CERTIFICATE_PASSWORD="<PFX_PASSWORD>"
```

Use the explicit signing alias when credentials and this experimental target are intended:

```powershell
npm run desktop:package:windows:full:sign
```

## Variant-aware outputs

`VITE_VARIANT` selects the frontend; the shared allowlist in
`scripts/release-metadata.mjs` selects the native config, passed explicitly with
`--config` by local packaging and release CI.

| Variant | Native config | macOS app | Bundle identifier |
| --- | --- | --- | --- |
| full | `src-tauri/tauri.conf.json` | `Crystal Ball.app` | `com.bradleybond.crystalball` |
| tech | `src-tauri/tauri.tech.conf.json` | `Tech Monitor.app` | `com.bradleybond.crystalball.tech` |
| finance | `src-tauri/tauri.finance.conf.json` | `Finance Monitor.app` | `com.bradleybond.crystalball.finance` |

Tech and finance override only product name and identifier, inheriting the base
version, permissions and signing policy. All variants retain the `crystalball`
executable name. Windows/Linux installer coexistence requires separate packaged
validation; distinct display names alone do not establish it. Variant-specific
icons require dedicated `bundle.icon` overrides and assets.

### Identity verification and update channels

`scripts/check-desktop-identity.mjs` checks the effective config
before the build. Its app checks measure `CFBundleName`, `CFBundleIdentifier` and
`CFBundleShortVersionString`, reject mixed or stale output, and verify selected DMG
payloads through read-only mounts. Local app identity verification precedes manual
signing; CI checks the exact architecture output before signature verification,
collection and upload. Tauri's internal signing still occurs during its build.
These checks do not change signing identities, credentials or signature requirements.

Use a fresh output directory when changing variants. A leftover full app or another
variant is an error, even when the requested app also exists. Renaming a full app or
DMG is insufficient. The release manifest binds tag suffix, variant, filename,
measured native identity and artifact checksum; tech/finance releases must not
contain the full app under `Crystal Ball.app` or `CrystalBall.app`.

The repaired native updater serves the full app only. Tech/finance staging, manual
apply and boot-time apply stop before network or staged-data access. A manual check
explains that automatic updates are unavailable for that variant. No variant update
channel is introduced. Full updates and the full-only installer/main-sync target
remain unchanged.

### Profiles, shared storage and packaged acceptance

Tech and finance introduce new native identifiers. Treat WebView preferences,
saved places, alerts and IndexedDB as fresh profiles until packaged verification
establishes platform behavior. No existing profile is copied, migrated, merged or
deleted by this repair. Full retains its existing identifier and profile.

Credentials continue to use the shared `crystal-ball` Keychain service; a new native
identity may request OS permission. Distinct identifiers do not establish complete
data isolation: fixed watchdog/export/monitor paths and the full-default MCP lookup
also remain shared. This repair performs no credential or user-data migration.

`npm run test:desktop-identity` provides focused source/fixture
validation, including a dependency-free native policy fixture. It does not launch
the app or inspect installed profiles. Actual packaged app/DMG, permission-prompt,
profile behavior and Windows/Linux coexistence checks remain separate acceptance
evidence. These source checks do not establish installed or offline behavior.

## Output locations

Artifacts are produced under:

```text
src-tauri/target/release/bundle/
```

Common subfolders:

- `macos/` → macOS `.app`
- `dmg/` → macOS `.dmg`
- `nsis/` → Windows `.exe` installer
- `msi/` → Windows `.msi` installer

Explicit cross targets add their triple before `release`, for example
`src-tauri/target/aarch64-apple-darwin/release/bundle/`. CI verifies that exact
architecture output rather than selecting the first app found under `target`.

## Release checklist (clean machine)

1. Build required OS + variant package(s).
2. Move artifacts to a clean machine (or fresh VM).
3. Install/launch:

   - macOS: mount `.dmg`, drag app to Applications, launch.
   - Windows: run `.exe` or `.msi`, launch from Start menu.

4. Validate startup:

   - App window opens without crash.
   - Map view renders.
   - Initial data loading path does not fatal-error.

5. Validate variant identity:

   - Window title and product name match expected variant.

6. Record signature and notarization evidence separately:

   - Verify code-signing metadata in OS dialogs/properties.
   - For a notarized distribution, record the notarization result and independent
     Gatekeeper/staple verification for that artifact. Do not infer these from
     local signing, an app identifier or the installer succeeding.

## Checksums, provenance and local installation

The release workflow generates `release-manifest.json` with the source commit and
SHA-256 checksums of uploaded artifact files, then creates build-provenance
attestations for those assets and the manifest before publishing. Verify the actual
download's checksum against its manifest entry and its repository provenance, for
example with `gh attestation verify <artifact> --repo bradleybond512/crystal-ball`.
A checksum establishes equality to the listed file; it is not Apple notarization
or a substitute for validating the manifest's origin.

### Independent read-only provenance observation

After a frozen candidate and an exact verification scope are separately approved,
an operator can run the additive verifier against a local, already-present
candidate directory. This does not create a release, retrieve executable assets,
sign, install, or promote anything. It does not replace actual downloaded
artifact verification, native acceptance, tag protection or release approval.

```bash
node scripts/release-provenance.mjs --expected /approved/candidate.json --candidate-dir /approved/artifacts
```

The independently reviewed `candidate.json` must be frozen separately from the
manifest and remote responses. Use UTF-8 JSON with two-space indentation and a
trailing newline. Its required fields are:

- `repo` (canonical repository name), `repositoryId` (numeric ID), `version`,
  `variant`, `tag`, `tagObjectSha` (annotated tag object), and `commitSha` (full
  peeled commit). Both SHA values are 40 lowercase hexadecimal characters.
- `run`: the exact `id`, `attempt`, `event` and `sourceRef`. The current desktop
  workflow must be complete and successful, from the expected commit and
  repository. Only tag push or the existing workflow-dispatch context on the
  exact tag or main is supported.
- `release`: exact numeric `id` and explicit boolean `draft`, `prerelease`, and
  `immutable` state. A subsequent observation of a public release requires an
  independently reviewed expectation for that state.
- `platforms`: distinct, deliberately offered labels from the current desktop
  matrix: `macOS-ARM64`, `macOS-x64`, `Windows-x64`, `Linux-x64`, `Linux-ARM64`.
  Unoffered platforms are listed as withheld; a signature alone does not
  establish package coverage.
- `manifest`: `id`, exact uploaded `name` (`release-manifest.json`), byte
  `size`, and lowercase `sha256`.
- `assets`: one object per expected uploaded artifact, with `id`, exact remote
  `name`, byte `size`, lowercase `sha256` and expected `platform`. Names must
  be unambiguous current Tauri package/architecture names; unsupported package
  shapes fail closed.

Keep the independently measured candidate bytes (manifest and each offered
asset) in that flat local directory under the exact expected uploaded names.
The verifier never follows the producer's manifest paths, asset URLs or
executable download links. It requires bounded regular single-link local files
on a supported POSIX system; the manifest is limited to 256 KiB. It reads
only the identified remote manifest bytes and checks exact equality with the
frozen local manifest, not just an internally consistent set of hashes.
It compares all remote asset IDs, names, sizes, SHA-256 metadata and upload
state, rejecting missing, extra or canonically ambiguous entries. It queries
the exact annotated tag object, peeled commit, workflow and release metadata
twice to detect changes during verification.

The existing trusted, authenticated GitHub CLI is used read-only from a standard
fixed installation path. Its child process inherits the normal local environment
and GitHub CLI configuration; the verifier itself does not inspect token values
or pass them as explicit arguments. Use a trusted CLI installation and environment.
Its attestation command checks each already-present local candidate file, including
the manifest, with the exact repository, workflow, source commit, ref and
provenance predicate constraints. The verifier additionally requires the
verified certificate source/repository ID, workflow and run-attempt identity,
timestamp evidence and exact matching subject digest. Unknown or missing
evidence is a refusal, not an inferred success.

A successful result is a bounded observation: it explicitly reports
`publicationAuthorized: false`, `uploadedExecutableBytesVerified: false`,
`nativeAcceptanceVerified: false` and `tagProtectionVerified: false`. The
remote executable bytes are not retrieved by this tool. The metadata and
verified local candidate attestations must still be supplemented with actual
downloaded artifact checks. Two observations are not an atomic release lock;
separately verify tag/release protection and immutability at final acceptance.
No workflow or release pause is changed by this script.

`scripts/install-built-app.mjs` verifies the app code signature and expected bundle
identifier and can compare its own directory-tree hash before installation. That
directory hash includes relative paths and file contents. It is not the SHA-256
of a DMG, ZIP or other release artifact file; do not pass a DMG checksum as an app
directory checksum. The installer does not perform a notarization/Gatekeeper check.
Treat install/relaunch and signing-identity changes as separate intended operations,
not documentation-validation steps.
