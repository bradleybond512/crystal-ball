# Settings via CLI, MCP, and GUI — Design

Date: 2026-12-21
Status: Approved architecture, revised after cross-agent design review

## Goal

Every setting in the Crystal Ball secrets vault, including API keys, can be
changed in three ways: a shell command, MCP tools, or the Settings GUI. All
three share the single native vault writer.

## Decisions

| Question | Decision |
|---|---|
| Scope | All `SUPPORTED_SECRET_KEYS`, including API keys |
| CLI form | Shell command (`crystalball config …`) and MCP tools |
| Authorization | The existing sidecar token only. No in-app approval prompt |
| Reading values | Only an explicit non-sensitive allowlist is shown in full. Everything else is masked |
| Transport | A Unix domain socket served by the Rust core (macOS/Unix only) |

## 1. Control socket (`src-tauri/src/control_socket.rs`, `#[cfg(unix)]`)

### Lifecycle

- **Path:** `~/Library/Application Support/com.bradleybond.crystalball/control/control.sock`.
- **Startup:** the socket starts after `SecretsCache` is managed. It does not
  wait for the vault to load. Requests made before the load finishes return
  `loading`.
  - The `control/` directory is created with mode 0700. If it already exists,
    it is checked with `lstat`. It must be a real directory (not a symlink),
    owned by the current uid, with mode 0700. If it fails any check, the
    socket is disabled and the reason is logged, with no value in the log.
  - An existing `control.sock` is checked with `lstat`. A symlink or
    non-socket is refused, which disables the socket. For a real socket,
    connecting tells whether it is live. If the connect succeeds, another
    instance owns it, so it is left in place and this instance's socket is
    disabled. If the connect is refused, the file is stale and is unlinked.
  - Bind, then `chmod 0600`.
- **Path length:** macOS `sun_path` holds at most 104 bytes. The path is
  checked before binding. On this Mac it is 95 bytes. If a home directory
  makes it longer, the socket is disabled and the log names the cause. The
  CLI reports the same limit.
- **Shutdown:** the socket is owned by the native process, not the sidecar.
  Node sidecar restarts never touch it. The file is unlinked only on native app
  exit (`RunEvent::Exit`), and only if its inode is still the one this process
  bound.
- **Sidecar restart:** the socket keeps serving. A write during a restart
  still persists to the vault. The coordinator's existing launch push delivers
  the value to the new sidecar.
- **App relaunch:** a new launch rebinds the socket using the stale-file rules
  above. The CLI reads the token fresh on every request, so a token that
  changed at relaunch needs no client action.
- **Missing token:** if the sidecar token is not yet generated, or is empty or
  whitespace-only, the server responds `unavailable`.
- **Simultaneous launch:** two instances started at the same moment can race
  for the socket path, because there is no single-instance plugin. The inode
  check keeps exit cleanup safe: an instance only unlinks the socket it bound.
  This race is accepted.
- **Ownership check:** `libc` is not a direct dependency of `src-tauri`, and
  none is added. The `control/` directory owner is therefore compared against
  the owner of the app data directory (the current user's), not against
  `geteuid()`.
- **Non-Unix builds:** the module is compiled out. The CLI reports
  "settings control is not supported on this platform" (exit 2).
  Windows builds are unaffected.

### Protocol and limits

- One connection carries exactly one request.
- The request is a single line of JSON. The server reads at most 64 KiB and
  rejects anything longer with `too_large`, without buffering the rest.
- The response is a single line of JSON, at most 256 KiB.
- Socket I/O has a single total deadline of 5 s per connection, shared across
  read and write. The write budget is the deadline minus the time the read
  took (with a 500 ms floor). Request handling time is excluded. It is
  bounded separately:
  - reads (`list`, `get`) return immediately from the cache
  - writes wait at most the coordinator's `SECRET_SAVE_WAIT` (15 s), then
    return `pending` or `busy`

  The worst case for a connection is therefore about 20 s.
- At most 4 connections run at once. Any extra connection gets `busy` and is
  closed.
- **Request:**
  `{"token": string, "op": "list"|"get"|"set"|"unset", "key"?: string, "value"?: string}`.
  Unknown fields are rejected.
- **Auth:** the server takes the SHA-256 of both the presented token and the
  real token with the existing `sha2` crate. It compares the two 32-byte
  digests with a fixed-length XOR accumulate that never exits early. It uses
  `std::hint::black_box`, so no new dependency enters the approval-gated
  `Cargo.toml`/`Cargo.lock`. A mismatch returns `unauthorized`. Tokens never
  appear in responses or logs.

### Outcomes

Every response has `ok` and `code`. The write codes mirror the coordinator's
`MutateOutcome`:

| `code` | `ok` | Meaning | Client action |
|---|---|---|---|
| `saved` | true | Persisted to the vault | — |
| `pending` | false | Save started but not confirmed in time, finishes in the background | Do **not** retry. Run `config get` later |
| `busy` | false | Save never started and will never run later | Safe to retry |
| `refused` / `saves_gated` | false | Vault loading, in shadow fallback, or failed load | Reload from Keychain in Settings |
| `failed` | false | Keychain or storage error (message has no value) | Investigate |
| `unknown_key`, `invalid_value`, `bad_request`, `too_large`, `unauthorized`, `unavailable`, `loading` | false | Request rejected before save | Fix the request |

- `saved` means the value is **persisted to the vault**. It does not mean the
  running sidecar has the value. The sidecar push is the coordinator's
  existing best-effort ordered push, and the response reports it as
  `"sidecarSync": "queued"`.
- Clients never retry a write automatically. That covers both the CLI and
  `control-client.mjs`.
- **Validation:**
  - `key` must be in `SUPPORTED_SECRET_KEYS`.
  - `set` requires a value that is non-empty after trimming, at most 4096
    bytes, and free of control characters and of bidi/format characters (U+061C,
    U+200B..U+200F, U+2028..U+202E, U+2060..U+2069, U+FEFF). An empty `set` is
    `invalid_value`. Deleting a key requires `unset`.

### Notifying the GUI

- `VaultCoordinator` gains an on-commit callback. It fires on the writer thread
  whenever a mutation actually commits. That includes a `pending` write that
  completes after its caller gave up, and it applies to GUI and socket writes
  alike.
- `main.rs` wires the callback to emit `settings-changed` with
  `{ keys: [..] }` (key names only) to every trusted window.
- The socket handler does not emit anything itself.

## 2. Reading values back

- **`CLI_READABLE_KEYS` (Rust, new):** an explicit list of non-sensitive keys,
  kept separate from `RENDERER_READABLE_KEYS`, which contains real API keys
  and the private Patreon RSS URL. Initial contents:
  - `OLLAMA_API_URL`
  - `OLLAMA_MODEL`
  - `CLAUDE_MODEL`
  - `WS_RELAY_URL`
  - `VITE_WS_RELAY_URL`
  - `VITE_OPENSKY_RELAY_URL`
  - `S2U_TAK_URL`
  - `S2U_TLS_INSECURE_OPT_IN`
- URL values in that list are shown as `scheme://host[:port]` only. Userinfo,
  path, query, and fragment are all dropped, because a path can carry a
  credential.
  - Any readable `*_URL` value that `mask_url` rejects is masked to plain
    `set`, with or without `://` (never a tail, since it may embed
    credentials).
  - The renderer still receives the full value through its own boundary.
- **Read provenance:** every `list` and `get` response includes
  `"source": "vault"|"absent"|"shadow"|"pending"|"unavailable"` (from
  `VaultSource`; `unavailable` is also reported when the vault writer is gone,
  because the pending count is then unknown),
  `"revision": <committed revision>` and `"pendingWrites": <n>` (from
  `WriteState`).
  - Human CLI output prints a warning line when the source is not `vault` or
    `absent`, or when `pendingWrites > 0`. In those cases the values may not
    be the current settings.
  - Values, source and revision are read from the cache under one lock
    (`VaultState::consistent_view`), so a concurrent commit can never pair
    old values with its newer revision.
- Every other key is a credential or identifier:
  - `"unset"` when absent or empty.
  - `"set"` when shorter than 20 characters.
  - `"set (…XXXX)"` otherwise, showing the last 4 characters.

  This applies to `ACLED_EMAIL`, `S2U_XMPP_JID`, `S2U_TAK_USERNAME`,
  `PATREON_AUDIO_RSS_URL`, and every API key or token.
- `mask_setting(key, value) -> String` is a pure function with unit tests.
  The renderer boundary keeps using `RENDERER_READABLE_KEYS` unchanged.

## 3. Shell CLI (`tools/mcp-server/cli.mjs`)

```
crystalball config list [--json]
crystalball config get KEY [--json]
crystalball config set KEY [VALUE]
crystalball config unset KEY
```

- **Value input:**
  - With a positional `VALUE`, an empty string (`""`) is rejected with a hint
    to use `unset`. For keys outside `CLI_READABLE_KEYS`, the CLI warns on
    stderr that positional values can appear in shell history and process
    listings.
  - Without `VALUE` on a TTY, the CLI shows a hidden prompt. Raw mode is
    turned off and echo restored in a `finally` block and on
    SIGINT/SIGTERM. Ctrl-C, EOF, or pressing Enter on an empty line aborts
    with no change and exits 130 (Ctrl-C) or 1 (empty or EOF).
  - Without `VALUE` from a pipe, the CLI reads all of stdin (up to 4096 bytes
    plus 1) and strips one trailing newline. An empty pipe is an error, never
    a deletion.
- **Shared client:** `tools/mcp-server/control-client.mjs` sends one request
  and returns the parsed response. It has a 25 s client timeout, which is
  longer than the server's worst case, so a slow save is reported as
  `pending` rather than a client timeout. A client timeout is itself
  reported as `pending` (outcome unknown, don't retry). It never retries. The CLI and MCP tools both use it. Error strings it produces never
  include the request value.
- **Exit codes:**

  | Exit | Meaning |
  |---|---|
  | 0 | Saved, or read succeeded |
  | 1 | Rejected, failed, or saves gated |
  | 2 | App not running or unsupported platform |
  | 3 | Unauthorized |
  | 4 | Pending: printed as "Save not yet confirmed. Don't retry. Check with `crystalball config get KEY`." |

## 4. MCP tools (`tools/mcp-server/tools/stateful.mjs`)

- `settings_get({ key? })`: `readOnlyHint: true`, masked like the CLI. It
  lists every key when `key` is omitted, and it is available in the default
  `read` profile.
- `settings_set({ key, value })`: both arguments are required, and an
  omitted or empty `value` fails schema validation. It is not read-only and
  is marked `destructiveHint: true`.
- `settings_unset({ key })`: explicit deletion, not read-only, and marked
  `destructiveHint: true`.
- `settings_set` and `settings_unset` are registered only under the `analyst`
  profile (`CRYSTALBALL_MCP_PROFILE=analyst`). The default `read` profile
  withholds them, following the existing `toolAllowed` rule.
- The `settings_set` description warns that values passed to it appear in the
  agent transcript, and recommends `crystalball config set KEY` (hidden
  prompt) for secrets.
- Outcome codes from section 1 pass through unchanged. A `pending` response
  tells the agent not to retry.
- The tool catalog and docs are regenerated.

## 5. GUI

- **Setup Wizard:** add `OLLAMA_MODEL` to the `llm` group in `KEY_CATEGORIES`
  (`src/services/settings-constants.ts`). The wizard then shows the existing
  model select.
- **Reload on `settings-changed`:** every trusted window listens for it and
  reloads native state. It runs the same path as the existing cross-window
  `wm-secrets-updated` handler in `runtime-config.ts`, which consists of three
  calls:
  - `invalidateCheck(changed keys)`, which drops stale credential-verification
    results for those keys
  - `keychainService.invalidateAll()`
  - `loadDesktopSecrets()`

  The Settings window and `RuntimeConfigPanel` then refresh each row's
  presence and value. A row whose input holds an unsaved draft keeps the
  draft and shows a "changed elsewhere" notice instead of overwriting it.
- **Own late save.** Losing a draft is worse than a spurious hint, so a draft is
  dropped on a notice only when this window's own save ended "pending" (outcome
  unknown) and the refreshed renderer-readable value equals the submission. A
  definitely failed save is never remembered, and secret keys cannot be
  compared, so their draft is always kept with the hint.
- **New plaintext key `CLAUDE_MODEL`.** Add it to:
  - Rust: `SUPPORTED_SECRET_KEYS`, `RENDERER_READABLE_KEYS`, `CLI_READABLE_KEYS`
  - TS: `PLAINTEXT_KEYS`, the supported and readable key sets in
    `runtime-config.ts`, and `HUMAN_LABELS`. It appears as a text input in the
    `llm` group
  - Sidecar: `ALLOWED_ENV_KEYS` (`local-api-server.mjs`), so the native push
    reaches `process.env`
  - `tests/secret-boundary.test.mjs` expectations
- **`CLAUDE_MODEL` consumers.** The override applies only on the Anthropic
  path. Each consumer resolves `CLAUDE_MODEL` per request, with its current
  model ID as the fallback:
  - `api/claude-agent.js`: replace the module-level `AGENT_MODEL` use at its
    three call sites with a resolver that runs once per agent run, so a
    `CLAUDE_MODEL` change between turns never mixes models inside one run. The AI brief already
    reaches Anthropic through `llm-adapter` → `runClaudeAgent` →
    `/api/claude-agent`, so this covers it.
  - The sidecar's two direct Anthropic calls (around lines 11122 and 11194)
    read `process.env.CLAUDE_MODEL` at call time.
  - The unused `AI_BRIEF_MODEL` export in `ai-brief-generator.ts` is removed.
  - Ollama, Groq, and OpenRouter request builders are not touched.
  - Any response cache on these paths includes the resolved model in its key.
    The AI brief cache fingerprint is prefixed with the configured
    `CLAUDE_MODEL`, so changing it regenerates instead of serving a brief
    labelled with the old model. Each sidecar call site resolves the model
    once per request.
    The implementation plan audits each path and lists the caches found.

## 6. Error handling (CLI human output)

| Code | Message | Exit |
|---|---|---|
| socket missing/refused | Crystal Ball isn't running. | 2 |
| unsupported platform | Settings control is not supported on this platform. | 2 |
| `unauthorized` | Token mismatch — restart Crystal Ball. | 3 |
| `loading` / `saves_gated` / `refused` | Saves are paused. Open Settings and click Reload from Keychain. | 1 |
| `pending` | Save not yet confirmed. Don't retry. Check with `crystalball config get KEY`. | 4 |
| `busy` | Crystal Ball is busy; the save did not start. Try again. | 1 |
| `unknown_key` | Unknown setting KEY. Run `crystalball config list`. | 1 |
| `invalid_value` | Value rejected: <reason, never the value>. | 1 |

## 7. Testing

### Rust

- Unit tests:
  - request parsing, including unknown fields, oversized input, and malformed
    JSON
  - validation
  - `mask_setting`, including URL userinfo stripping
  - the token digest comparison
- Lifecycle tests, all in a temporary directory:
  - directory owner and mode checks
  - symlink refusal
  - live-instance detection
  - stale-socket cleanup
  - unlink only when the inode matches
- Concurrency limit and total-deadline tests.
- Path-length tests: a path of exactly 104 bytes or longer is refused, and
  the real default path fits.
- `mask_setting` URL cases:
  - path-embedded token
  - userinfo
  - query and fragment
  - malformed URL (no scheme, embedded sentinel) masked to exactly `set`
- Sidecar restart: kill and relaunch the sidecar child while the socket is
  bound. The socket stays connectable, a `set` during the restart persists,
  and the new sidecar receives the value.
- Read provenance: `source`, `revision` and `pendingWrites` reflect shadow
  fallback and a pending write.
- Coordinator tests using the real `VaultCoordinator` with fake storage:
  - concurrent GUI and socket writes to the same key commit in order
  - gated saves return `saves_gated`
  - a slow store produces `pending`, then the on-commit callback fires
  - a failed sidecar push still returns `saved` with `sidecarSync: "queued"`
  - after a coordinator restart, the socket serves the reloaded cache

### Node (`tools/mcp-server/__tests__/`)

- `control-client` against a fake socket server: every outcome code, EOF, and
  timeout.
- CLI:
  - exit codes per the table
  - positional empty value is rejected
  - empty pipe is rejected
  - prompt cancellation (Ctrl-C and EOF) makes no request
  - terminal echo is restored after SIGINT, using a pseudo-TTY harness
- MCP:
  - schemas reject an omitted `value`
  - the `read` profile exposes only `settings_get`
  - the `analyst` profile exposes all three tools
- No-leak test: a sentinel secret value is set through the CLI and through
  MCP. It must not appear in any output:
  - JSON or human-readable output
  - error output, including forced failures
  - captured stderr
  - the app log under `~/Library/Logs/com.bradleybond.crystalball` (fake
    root)

### GUI (`src/services/__tests__/`)

- `settings-changed` with two open trusted windows: both reload presence and
  values, and verification results for the changed keys are invalidated.
- A row with an unsaved draft keeps the draft.

### CLAUDE_MODEL

- Set, change, and unset each take effect on the next Anthropic request
  without a restart. Unset falls back to the default.
- Captured outbound Ollama, Groq, and OpenRouter request bodies are identical
  before and after `CLAUDE_MODEL` changes.

### Gates

`npm run typecheck:all`, `cargo test`, `npm run test:sidecar`, and the MCP
server tests must all pass. A Windows `cargo check` must confirm the
`cfg(unix)` gating compiles.

## Security note

The socket accepts writes from any process that runs as the same user and can
read the sidecar token, and such a process can already call the sidecar. This
change adds the ability to replace or delete settings. Credentials are never
returned in readable form, and values passed to MCP tools may persist in agent
transcripts. The default MCP profile cannot write.

## Out of scope

- An in-app approval prompt (declined by the user)
- Remote or networked access
- Non-vault preferences, such as layout, panels, and localStorage settings
