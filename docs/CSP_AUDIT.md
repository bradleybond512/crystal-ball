# Content-Security-Policy audit

This file records the known reasons for Crystal Ball's CSP exceptions and
remaining qualification gaps. It is not evidence that every exception is
necessary or that removal is safe. The December 28, 2026 source-only review
(main `13f8717c39aea5f57aae760c8862ab02294cc4b7`) confirmed the static policy
and the locked Cesium version, not effective runtime behavior. No policy,
permissions, provider behavior, or packaged app changed in this review.

## TL;DR

These observations describe the primary desktop configuration and main
HTML source policy. Auxiliary HTML entries differ, as documented below.

- `unsafe-eval` on `script-src` — **PRESENT**. The historical audit was for Cesium 1.140.0; current lockfile is 1.143.0. Necessity and removability on the current version are not revalidated.
- `wasm-unsafe-eval` on `script-src` — **PRESENT**. Historically attributed to Cesium WASM workers (KTX2 transcoder, etc.); current necessity is unverified.
- `unsafe-inline` on `style-src` — **PRESENT**; existing inline styles are the historical justification. Current scope and migration remain open.
- `unsafe-inline` on `script-src` — **ABSENT in the primary source policies**.
  The main HTML entry's meta policy includes a pinned SHA-256 script hash,
  not blanket inline-script permission. This does not describe every HTML entry.

## Where the CSP is set

The following source inventory was rechecked on December 30, 2026 at
`ce3240a0ed99d307cd58d23f07e3de876a9d3145`; the earlier runtime qualification
gaps remain open.

1. **Desktop (Tauri webview):** [`src-tauri/tauri.conf.json`](../src-tauri/tauri.conf.json)
   → `app.security.csp`. This is the desktop CSP configuration input;
   the effective policy of a packaged webview was not inspected.

2. **Main web / dev HTML entry:** [`index.html`](../index.html) declares a
   `Content-Security-Policy` meta tag. Builds may transform its origin list.
   Its source policy differs from desktop on allowed origins and inline-script
   hashes; the inline bootstrap is covered by a pinned SHA-256 script hash.

3. **Auxiliary HTML entries:** [`live-channels.html`](../live-channels.html)
   declares `script-src 'self' 'unsafe-inline'` in its own meta policy and
   includes an inline theme bootstrap. [`settings.html`](../settings.html)
   has an inline theme bootstrap but no CSP meta tag in its source.
   The production HTML transform tests in
   [`tests/csp-allowlist.test.mjs`](../tests/csp-allowlist.test.mjs)
   check that both auxiliary entries retain their source meta policy
   (including absence) in the tested web and desktop transform paths.

These are source and transform observations, not evidence about the effective
CSP headers or script execution of a deployed site, packaged app or auxiliary
window. No policy change or removal qualification is established.

## Historical rationale for `unsafe-eval`

The earlier audit documented runtime dynamic-code evaluation in Cesium
1.140.0, including these three call paths:

1. **Shader compilation pipeline.** Cesium synthesises GLSL fragments from
   user-provided properties (entity descriptions, materials, label fonts)
   and compiles them via dynamic function constructors inside
   `cesium/Build/Cesium/Cesium.js`. Replacing this would require Cesium to
   ship strict-CSP shader builds. The previously audited version (1.140.0) did not provide this path.
2. **Bundled protobuf dispatch.** The vendored `protobuf.js` lite runtime
   uses dynamic function construction for fast tag-dispatch.
3. **KTX2 / Draco worker compilation.** Asynchronous worker payloads in
   `cesium/Build/Cesium/Workers/transcodeKTX2.js` instantiate Emscripten
   modules via runtime function factories. This call site is partially
   covered by `wasm-unsafe-eval` but the surrounding glue still requires
   full `unsafe-eval` in the previously audited version.

That historical audit reported a black map view, broken labels and KTX2
texture errors when removing `unsafe-eval`. Do not infer that removal now
works, or claim that it is still impossible: the current lockfile resolves
Cesium 1.143.0 and no current-version removal trial or signed macOS
verification was performed. The current policy remains unchanged.

### What would let us remove `unsafe-eval`

- Cesium ships an official strict-CSP build (tracked upstream as a long-
  standing open issue). When that lands, swap the bundle path and drop the
  directive.
- OR: replace Cesium with a globe engine that does not need runtime eval
  (e.g. MapLibre + a terrain extension). Out of scope for security work; a
  product decision.

The current policy retains both directives. The narrower `wasm-unsafe-eval`
exception cannot be considered independently validated by the historical
full-eval result. Any narrowing requires a separately approved design and
current-version runtime qualification.

## Why `unsafe-inline` on `style-src` is still present

A large number of panel components compose inline `style="…"` strings as
part of the table / pill / chip rendering. A nonce-based migration is
mechanical but invasive — inline style attributes need a supported
alternative, such as classes backed by stylesheets. The migration is tracked separately; this audit contains no
incident-rate evidence for inline-style abuse.

The style exception is not equivalent to arbitrary script execution, but
CSS may load external resources and can introduce privacy or UI-integrity
risks. Those remain relevant on a single-user desktop. A compromised
trusted renderer or same-user process is not excluded by the credential
boundary; see [Security](../SECURITY.md) and [Privacy](../PRIVACY.md).

### What would let us remove `unsafe-inline`

- Inventory inline style callsites and migrate them to classnames and
  stylesheet rules; the current migration size is unverified.
- OR: qualify a nonce-based stylesheet/style-element policy; inline style
  attributes still require a supported alternative. The migration needs
  separate design and verification.

## Other current directive observations

The desktop and web source policies both include scheme-wide HTTPS allowances
for images, fonts and media, as well as data/blob sources where listed in the
configuration. The current necessity of each allowance is not established by
this audit. Connect and frame source origins are enumerated, with web-specific
data/blob entries in connect-src. Static tests cover connect/frame allowlists
and the production HTML transform (`tests/csp-allowlist.test.mjs`); that is not
a complete per-directive or native runtime necessity test.

The unresolved CSP follow-up is already tracked by
[#1769](https://github.com/bradleybond512/crystal-ball/pull/1769) and the
[security checkpoint](SECURITY_SCAN_ROUND_4_FOR_CODEX.md). This documentation
correction neither changes its hold nor establishes that its proposed
restrictions are safe to implement.

## Historical CORS posture (sidecar)

The following is the May 12, 2026 audit snapshot, not a current CORS inventory.

Documented here for completeness because CORS and CSP are commonly audited
together.

- **No `CORS_ALLOW_ALL` env override exists.** Searched the entire
  sidecar; the only fallback is to reflect `tauri://localhost` for
  non-matching origins, which is fail-closed in any real browser.
- **Allowlist (as of 2026-05-12):**
  - `tauri://localhost`, `asset://localhost`, `*.tauri.localhost`
    (webview origins)
  - The five enumerated production hosts: `crystalball.app`,
    `tech.crystalball.app`, `finance.crystalball.app`,
    `happy.crystalball.app`, `api.crystalball.app`
  - `localhost` / `127.0.0.1` **only on the known dev-server ports**
    (3000, 1420, 5173, 46123, and port-80 bare). Other localhost ports
    are denied.
- The `crystalball.app` single-subdomain glob has been replaced with an
  explicit set so a future DNS / certificate misconfiguration cannot
  silently grant CORS to an unrelated subdomain.

The Vercel-preview regex lives in `api/_cors.js` (cloud functions, not the
sidecar) and is anchored to trusted user suffixes — left unchanged in this
pass.

## Removal criteria checklist

When candidate removal criteria are met, reconcile the held work and obtain
current-version evidence and design approval before changing the
corresponding directive:

| Directive | Owner | Remove when … |
|---|---|---|
| `script-src 'unsafe-eval'` | renderer | Cesium ships strict-CSP build, OR we replace Cesium |
| `script-src 'wasm-unsafe-eval'` | renderer | Cesium ships pure-JS shader/texture path |
| `style-src 'unsafe-inline'` | renderer | Inline-style sweep complete or qualified stylesheet/style-element alternative |
