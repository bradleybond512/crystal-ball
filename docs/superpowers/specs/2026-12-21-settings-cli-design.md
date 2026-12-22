# Settings via CLI, MCP, and GUI — Design

Date: 2026-12-21
Status: Approved (brainstorming)

## Goal

Every setting in the Crystal Ball secrets vault (including API keys) can be
changed from a shell command, from MCP tools, or from the Settings GUI. All
three paths share one native save path.

## Decisions

| Question | Decision |
|---|---|
| Scope | All `SUPPORTED_SECRET_KEYS`, including API keys |
| CLI form | Shell command (`crystalball config …`) and MCP tools |
| Authorization | The existing `sidecar.token` only, with no in-app approval prompt |
| Reading secrets | Masked: plaintext keys are shown in full, other keys as `set (…last4)` or `unset` |
| Transport | A Unix domain socket served by the Rust core |

## 1. Control socket (`src-tauri/src/control_socket.rs`)

- Path: `~/Library/Application Support/com.bradleybond.crystalball/control.sock`.
  The parent directory is set to 0700 and the socket to 0600. A stale socket
  file is removed before binding at startup.
- Protocol: one connection carries one request, which is a single line of JSON
  of at most 64 KB. The server answers with a single line of JSON and closes
  the connection. Reads time out after 5 s.
- Request: `{"token": string, "op": "list"|"get"|"set"|"unset", "key"?: string, "value"?: string}`
- Response: `{"ok": true, ...}` or `{"ok": false, "error": string, "code": string}`
  - `list` returns `{"ok":true,"settings":[{"key","value"}]}`, where `value` is
    already masked as described in section 2
  - `get` returns `{"ok":true,"key","value"}`, also masked
  - `set` and `unset` return `{"ok":true,"key"}`
- Auth: `token` must match the current sidecar token. The comparison runs in
  constant time. A mismatch returns `code: "unauthorized"`.
- Validation (writes):
  - `key` must be in `SUPPORTED_SECRET_KEYS`, otherwise `code: "unknown_key"`
  - `value` is trimmed and must be at most 4096 bytes with no control
    characters, otherwise `code: "invalid_value"`
  - `set` with an empty value after trimming is treated as `unset`, matching
    the GUI's `set_secret` behavior
- A write calls the existing `save_secret_change(app, key, value)`, which runs
  the vault coordinator: Keychain, shadow vault, then a sidecar push. It runs
  on a blocking thread. The vault's error messages pass through unchanged. If
  the vault is still loading, is in shadow fallback, or failed to load, the
  error is returned with `code: "saves_gated"`.
- After a successful write, Rust emits the `settings-changed` event with
  `{ key }` to all windows.

## 2. Masking (shared by `list` and `get`)

- A key in `RENDERER_READABLE_KEYS` returns its full value.
- Any other key returns:
  - `"unset"` when it is absent or empty
  - `"set"` when the value is shorter than 12 characters
  - `"set (…XXXX)"` otherwise, where XXXX is the last 4 characters
- A pure function, `mask_setting(key, value) -> String`, does this and has unit
  tests.

## 3. Shell CLI (`tools/mcp-server/cli.mjs`)

```
crystalball config list [--json]
crystalball config get KEY [--json]
crystalball config set KEY [VALUE]
crystalball config unset KEY
```

- If `set` is called without VALUE, the value is read from stdin: a hidden
  prompt on a TTY, otherwise the full piped stdin. This keeps secrets out of
  shell history.
- The token comes from the existing `SidecarRuntimeFiles.discoverToken()`.
- A new `tools/mcp-server/control-client.mjs` sends a request and returns the
  parsed response. The CLI and the MCP tools both use it.
- Exit codes:
  - 0: success
  - 1: request rejected (`unknown_key`, `invalid_value`, `saves_gated`)
  - 2: the app is not running (the socket is missing or `ECONNREFUSED`)
  - 3: unauthorized

## 4. MCP tools (`tools/mcp-server/tools/stateful.mjs`)

- `settings_get({ key? })`: read-only and masked. With no key, it lists every
  setting.
- `settings_set({ key, value? })`: state-changing. An omitted or empty `value`
  unsets the key. The tool is annotated as destructive so agent clients apply
  their own permission policy. It is registered in the tool catalog, and the
  docs are regenerated.

## 5. GUI

- Add `OLLAMA_MODEL` to the `llm` group in `KEY_CATEGORIES`
  (`src/services/settings-constants.ts`), so the Setup Wizard shows the model
  select (`loadOllamaModelsIntoSelect`).
- The Settings window and `RuntimeConfigPanel` listen for `settings-changed`
  and re-render the row for that key.
- Add a new plaintext key, `CLAUDE_MODEL`:
  - Rust: add it to `SUPPORTED_SECRET_KEYS` and `RENDERER_READABLE_KEYS`
  - TS: add it to `PLAINTEXT_KEYS` and add a label in `HUMAN_LABELS`
  - Show it as a text input in the `llm` group
  - The consumers that currently hardcode a Claude model read `CLAUDE_MODEL` and
    keep their current model ID as the default: sidecar (two sites),
    `api/claude-agent.js`, and `src/services/synthesis/ai-brief-generator.ts`

## 6. Error handling

| Condition | CLI message | Exit |
|---|---|---|
| Socket missing or refused | Crystal Ball isn't running. | 2 |
| `unauthorized` | Token mismatch — restart Crystal Ball. | 3 |
| `saves_gated` | Saves are paused. Open Settings and click Reload from Keychain. | 1 |
| `unknown_key` | Unknown setting KEY. Run `crystalball config list`. | 1 |
| `invalid_value` | Value rejected: <reason>. | 1 |

## 7. Testing

- Rust unit tests:
  - request parsing and validation
  - `mask_setting`
  - constant-time token comparison
- Rust socket round-trip test: a temporary socket path and a stub save function
  that records calls
- Node tests in `tools/mcp-server/__tests__/`:
  - `control-client` against a fake socket server
  - CLI exit codes
  - stdin value reading
  - the MCP `settings_get` and `settings_set` schemas
- Update `tests/secret-boundary.test.mjs` so it still holds with `CLAUDE_MODEL`.
- `npm run typecheck:all`, `cargo test`, and `npm run test:sidecar` must all pass.

## Security note

The socket accepts writes from any process that runs as the same user and can
read `sidecar.token`. Such a process can already call the sidecar. This change
lets it replace or delete settings as well. It still cannot read secret values
back, because the socket returns masked values only.

## Out of scope

- An in-app approval prompt (the user declined it)
- Remote or networked access
- Non-vault preferences, such as layout, panels, and localStorage settings
