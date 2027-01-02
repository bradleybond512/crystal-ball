# Contributing to Crystal Ball

Thanks for contributing. This repository accepts fixes, features, data-source improvements, docs updates, and testing work.

The project is easiest to work in if you preserve three traits:

- typed interfaces over ad hoc request wiring
- graceful degradation over brittle feature flags
- documentation that stays close to the implementation

## Before You Start

- Read [AGENTS.md](AGENTS.md) for task claims, scope, risk classification and agent review.
- Read [README.md](README.md) for the current product and command overview.
- Read [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) for the docs map.
- If you are changing security-sensitive behavior, read [SECURITY.md](SECURITY.md).
- If you are changing RPC contracts, read [docs/ADDING_ENDPOINTS.md](docs/ADDING_ENDPOINTS.md) before editing code.

## Setup

The root project requires Node.js 22.x (see the engines field in
[package.json](package.json)). For most frontend and docs work:

```bash
npm ci
npm run dev
```

The dev server runs at [http://localhost:3000](http://localhost:3000).

If you are touching protobuf contracts, generated clients, or Playwright browsers, install the full toolchain:

```bash
make install
```

That installs Buf, the Sebuf codegen plugins, npm dependencies, proto deps, and the default Playwright browser.

## Common Commands

### Run variants

```bash
npm run dev
npm run dev:tech
npm run dev:finance
npm run dev:happy
```

### Verify changes

```bash
npm run lint:strict
npm run typecheck:all
npm run test:data
npm run test:sidecar
npm run test:e2e:runtime
```

With the merged [protected-Git scanner repair (#1815)](https://github.com/bradleybond512/crystal-ball/pull/1815), `npm run secrets:scan` supports only the canonical `/usr/bin/git` installation on macOS/Linux. It checks the executable and its ancestors for trusted ownership and permissions before launching Git. Native Windows, custom or symlinked Git installations, and missing or untrusted system Git fail closed. Changing `PATH` or supplying another Git executable does not provide a fallback. Mac checks and synthetic Linux policy cases do not establish native Windows or Linux acceptance.

Run Cargo-backed native test wrappers one at a time per checkout, with other writers quiescent. The native sidecar supervisor contract wrapper, updated in [#1814](https://github.com/bradleybond512/crystal-ball/pull/1814), preserves a prior regular XMPP bundle and guards its own generated output, while retaining the real build and Cargo assertions. Its separate filesystem checks and renames are not transactional and do not coordinate other native wrappers through an interprocess lock. A passing wrapper does not establish installed-app acceptance.

### Desktop

```bash
npm run desktop:dev
npm run desktop:build:full
npm run desktop:build:tech
npm run desktop:build:finance
```

For release bundles and signing, use [docs/RELEASE_PACKAGING.md](docs/RELEASE_PACKAGING.md).

## Repository Map

| Path | Purpose |
| --- | --- |
| `src/` | Frontend app, services, config, workers, and UI components |
| `src/components/` | Dashboard panels, settings UI, maps, and modal flows |
| `src/services/` | Data-fetching, summarization, runtime, analysis, and alert logic |
| `src/config/` | Variant settings, feeds, map data, static datasets, and commands |
| `src/locales/` | Locale JSON files and type metadata; see the [generated source inventory](README.md#by-the-numbers) for registered languages and file counts |
| `src/generated/` | Generated Sebuf clients and server bindings. Do not hand-edit |
| `proto/` | Protobuf service and message definitions |
| `server/` | Sebuf handler implementations |
| `api/` | Vercel routes, gateway entrypoints, and legacy non-RPC endpoints |
| `src-tauri/` | Tauri desktop app, Rust shell, and local sidecar integration |
| `docs/` | Public docs plus generated OpenAPI artifacts |
| `research/` | Repeatable evaluation tracks and results history |
| `tests/` and `e2e/` | Data tests, runtime tests, and Playwright coverage |

## Working on APIs

All JSON RPC endpoints should go through Sebuf.

If you change `.proto` files:

```bash
make check
```

That lints the contracts and regenerates the TypeScript clients, server bindings, and OpenAPI output.

When adding a new endpoint, follow [docs/ADDING_ENDPOINTS.md](docs/ADDING_ENDPOINTS.md). Keep generated files in sync with the proto definitions in the same branch.

## Working on Desktop Features

- Desktop secrets and feature availability are documented in [docs/DESKTOP_CONFIGURATION.md](docs/DESKTOP_CONFIGURATION.md).
- Relay-specific environment variables live in [docs/RELAY_PARAMETERS.md](docs/RELAY_PARAMETERS.md).
- Cloud API access rules are documented in [docs/API_KEY_DEPLOYMENT.md](docs/API_KEY_DEPLOYMENT.md).

## Documentation Expectations

- Update the relevant docs when behavior, commands, or public interfaces change.
- Prefer linking to a focused guide instead of copying large feature lists into multiple files.
- Run `npm run lint:md` when you touch Markdown.
- Run `npm run lint:strict` before opening a PR.

## Pull Requests

Start from the current canonical main branch in a fresh feature branch. External
contributors can work in a fork and open a PR targeting main without write
access to the canonical remote. Follow the task-claim rules in
[AGENTS.md](AGENTS.md): check the roadmap first. Claim an ACC task in a draft PR
before prediction-related implementation; for UI work, claim one UX task per
PR. Keep claims and completion evidence in the relevant tracker as required. Discuss unclaimed
or ambiguous work with a maintainer first. High-assurance changes require
human design approval before implementation; scope those changes with the
maintainer.

GitHub-hosted checks on external fork PRs may [await maintainer approval](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/approve-runs-from-forks).
Until those checks execute on the PR's exact head, report them as pending and
list local test commands and results separately. A maintainer reviews the
proposed changes before authorizing workflow execution. Do not bypass the gate.

Before opening a PR:

1. Run the checks that cover your change.
2. Update docs for any user-facing, operational, or API changes.
3. Call out which variants are affected: `full`, `tech`, `finance`, and/or `happy`.
4. Keep the branch focused on one change set.

In your PR description, include:

- What changed
- Why it changed
- The exact commit SHA tested, commands run, and results (including failures or
  skips); distinguish local, hosted CI, and manual/native checks
- Any follow-up work, risks, or checks you could not perform

Use local or preview evidence from your change, not an existing production
deployment as proof of an unmerged change. Redact credentials, private
configuration, personal data, and sensitive logs or screenshots. Report
vulnerabilities privately using [SECURITY.md](SECURITY.md).

### Cross-agent review

Disclose AI-assisted work and follow the branch and reviewer conventions in
[AGENTS.md](AGENTS.md). The
[cross-agent review workflow](.github/workflows/cross-agent-review.yml) requires
independent review for agent branches: Codex Sol reviews Claude branches;
Claude Sonnet reviews Codex branches; either allowed reviewer can review
Copilot branches. AGENTS.md expects medium reasoning or effort for these
reviews. Ordinary non-agent branches do not require a cross-agent receipt,
but all applicable PR checks still apply. A reviewer must examine the
exact code commit, not just the PR description. The current accepted model
rules are in [the verdict verifier](scripts/verify-review-verdict.mjs).

For a genuine review with zero blocking findings, use the verifier's
`--record` command documented in AGENTS.md to record the actual reviewer
conclusion as a separate receipt commit pinned to the reviewed code SHA.
Do not fabricate conclusions, use self-review, or rename an agent branch
to evade the gate. Any subsequent code change requires fresh review.
The optional CI-side Codex review path is available only to eligible
same-repository branches with the maintainer's configured CI credentials;
forks must not rely on those credentials.

If you cannot run the required reviewer or record a valid receipt, open or
leave the PR as a draft and state what is missing. A maintainer can arrange
an authentic independent review and coordinate the reviewed receipt or
a maintainer-owned delivery branch with a fresh review of its exact tip.
Do not share private credentials,
invent evidence, or bypass failing checks. Local receipt validation does not
by itself authenticate the reviewer independently; the review must have
actually happened.

Maintainers handle protected closeout after the reviewed branch and required
checks are ready. The stock [closeout script](scripts/pr-closeout.sh) requires
the exact verified tip on the canonical remote plus authority to arm auto-merge;
an external fork contributor should hand off rather than try to merge the PR.

## Coding Expectations

- Follow the existing TypeScript and file-organization patterns in the repo.
- Keep new code and docs as small and direct as possible.
- Avoid hand-editing generated output unless the generation step explicitly requires it.
- Prefer source-backed statements in docs over marketing copy that can drift.

## Code of Conduct

Participation in this project is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
