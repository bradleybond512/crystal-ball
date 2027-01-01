# Crystal Ball — Operator Manual

A task-oriented guide to operating Crystal Ball. The [README](../README.md) describes
*what* every feature is; this manual covers *how to actually use it* — step by step,
for a technical operator who is comfortable with a terminal, API keys, and Claude Code.

> **Scope.** This is the day-to-day operator's manual. For internals (service graphs,
> event bus, storage schemas) see [`docs/reasoning-layer.md`](reasoning-layer.md) and the
> linked design docs. For the full key list see [`docs/API_KEYS.md`](API_KEYS.md).

---

## Table of Contents

1. [Getting Started](#1-getting-started)
2. [The Interface](#2-the-interface)
3. [Working with Panels](#3-working-with-panels)
4. [The 2D Map & Basemaps](#4-the-2d-map--basemaps)
5. [God's Vision — the 3D Globe](#5-gods-vision--the-3d-globe)
6. [Ghost Mode](#6-ghost-mode)
7. [Alerts & Notifications](#7-alerts--notifications)
8. [Watchlists & Saved Places](#8-watchlists--saved-places)
9. [The Analyst HUD](#9-the-analyst-hud)
10. [Settings & API Keys](#10-settings--api-keys)
11. [Claude Code & the MCP Server](#11-claude-code--the-mcp-server)
12. [Keyboard Shortcuts](#12-keyboard-shortcuts)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. Getting Started

### Choose how you run it

| You want… | Do this |
|---|---|
| The full native app (recommended) | Download the latest macOS build from [Releases](https://github.com/bradleybond512/crystal-ball/releases/latest) |
| Zero-install, in a browser | Open the [web version](https://bradleybond512.github.io/crystal-ball/) |
| To build/run from source | Clone the repo and use the dev commands below |

**Desktop vs. web — the operative differences:**

- **Desktop** uses native credential storage and a Node.js sidecar on a published
  loopback port; some features also use direct or cloud provider paths. A separately
  configured **MCP server** connects compatible agents to that sidecar. macOS is the
  primary platform; Windows and Linux builds are experimental, without a parity claim.
  See the [platform support matrix](RELEASE_PACKAGING.md#platform-support-source-inventory).
- **Web** has no keychain and no sidecar, so it cannot host the MCP server. Keys you
  enter live in a passphrase-encrypted in-browser vault (see [§10](#10-settings--api-keys)).
  Feature availability depends on source configuration, network access and proxy
  support; a keyless source is not proof of useful current data.

Telegram integration is temporarily unavailable in this source version due to dependency security. Existing saved settings are preserved.

### Run from source

```bash
npm ci
npm run dev                 # web, full variant (default)
npm run dev:tech            # tech variant
npm run dev:finance         # finance variant
npm run desktop:dev         # Tauri desktop shell, with devtools
npm run desktop:build:app:full # macOS app-only packaging, without install
```

`npm run desktop:build:full` is the full local workflow: it downloads build inputs,
packages, and outside CI installs and relaunches the app. Use it only when intended.
For a deliberately separate install after app-only packaging:

```bash
node scripts/install-built-app.mjs --relaunch
```

This verifies and copies `src-tauri/target/release/bundle/macos/Crystal Ball.app` to
`~/Applications/Crystal Ball.app`. Use the intended reviewed build; a signature or
bundle-ID check alone is not notarization evidence. See [release packaging](RELEASE_PACKAGING.md).

### Variants

The current source defines four web variants and three configured desktop build
identities. `VITE_VARIANT` selects the frontend at build time; `SITE_VARIANT` is
its internal constant. The Full frontend also initializes its presentation's
variant marker from a saved preference or hostname where applicable; this does
not change the native app identity. The [web variant configuration](../src/config/variant.ts)
and [desktop release allowlist](../scripts/release-metadata.mjs) are separate.

| Variant | Focus | Configured desktop identity | Existing local command |
|---|---|---|---|
| `full` | Geopolitics, conflict, cyber, infrastructure, disasters, markets | Crystal Ball (flagship) | `npm run desktop:build:full` |
| `tech` | AI, startups, cloud, service health, dev ecosystems | Tech Monitor | `npm run desktop:build:tech` |
| `finance` | Markets, forex, bonds, commodities, crypto, central banks | Finance Monitor | `npm run desktop:build:finance` |
| `happy` | Positive news, progress, science, conservation | Web only; no configured desktop identity | `VITE_VARIANT=happy npm run dev` |

These are source definitions and existing commands, not a list of verified
packaged releases. The [desktop build workflow](../.github/workflows/build-desktop.yml)
accepts Full, Tech and Finance. The Full local build command can install and
relaunch the app outside CI as noted above; follow the packaging guide for
separate build and installation steps.

The [generated source inventory](../README.md#by-the-numbers) lists the panel catalogs and
default-enabled and default-disabled registry flags by variant, separately from
the fresh Full content selection. These are catalog sizes, not
counts of working feeds. Fresh Full content excludes the independent map and
does not measure active panels or existing profiles. Root npm test script
definitions are named commands, not executed test cases.

[PR #1811](https://github.com/bradleybond512/crystal-ball/pull/1811) integrated
separate Tech and Finance native identities. See [variant-aware outputs](RELEASE_PACKAGING.md#variant-aware-outputs)
for native identity safeguards and [packaged acceptance requirements](RELEASE_PACKAGING.md#profiles-shared-storage-and-packaged-acceptance).
The [Variant E2E workflow](../.github/workflows/variant-e2e.yml) runs browser
identity tests for all four variants; [run 52683370681](https://github.com/bradleybond512/crystal-ball/actions/runs/52683370681)
passed all four identity jobs on main `7659a3c3e64df8880697c90dc74556bec5b4dce2`.
That is not full workflow parity or native acceptance. The dated
[2.25.148 build-only diagnostic](releases/2.25.148-readiness.md#full-build-only-diagnostic-checkpoint-december-30-2026-0031-utc)
covers Full only; it neither establishes Tech or Finance packaged acceptance
nor promotes a public release. The latest public release at that checkpoint
was v2.25.147. Variant support tiers, retain/pause decisions and shared-runtime
acceptance remain open in the [public trust roadmap](plans/2026-12-27-public-trust-and-release.md#11-decide-the-variant-strategy).

The [civilian retrospective reliability scorecard](validation/CIVILIAN_RELIABILITY_SCORECARD.md) identifies what empirical evidence is unavailable and why regression tests do not establish actual accuracy, warning receipt or uptime.

### Your first 60 seconds

1. **Launch.** New Full profiles in the current source tree use the curated Daily overview
   content panels, with the existing map defaults. Other or previously configured
   profiles may differ. Use Settings → Panels to change visibility and Library to
   browse. The Library presentation loads on its first deliberate open;
   optional credentials are not required to finish onboarding. Packaged
   macOS acceptance and cross-variant layout preservation remain unverified.
   Older versions can run legacy layout migrations, so downgrade preservation
   is not guaranteed. Do not reset or delete your saved preferences to switch
   releases.
2. **Press `Cmd+K`** to open the command palette — the fastest way to reach anything
   (jump to a panel, toggle a layer, run an action) without hunting through the UI.
3. **Press `G`** to drop into God's Vision, the 3D globe. Press `Esc` to come back.
4. **Press `Cmd+,`** to open Settings. Add an API key or two (see [§10](#10-settings--api-keys))
   for feeds that require credentials. You can finish onboarding without keys.
   Feed availability depends on your settings, connection and the provider.
5. **Press `Cmd+Shift+A`** to open the Analyst HUD — the cross-domain reasoning layer
   that ranks what matters right now.

---

## 2. The Interface

The desktop chrome (`body.is-desktop-macos`) is active in the Tauri build and in any
desktop browser with a fine pointer at ≥768px width. Touch phones get a mobile layout.

| Region | What it is |
|---|---|
| **Sidebar** | Panel categories and navigation. Toggle with `` Cmd+\ ``. |
| **Toolbar** | App title (drag region), Ghost Mode toggle, settings gear, status. |
| **Panel grid** | The main work area where panels render. |
| **Map** | A MapLibre 2D map underlies the grid; God's Vision (`G`) is the 3D mode. |
| **Notification stack** | A fixed column (top) that owns staleness, offline, and triage banners. They flow in priority order — no single banner covers another. |
| **Command palette** | `Cmd+K` — keyboard-first navigation over every command, panel, and toggle. |

Window dragging is wired through the title bar (Tauri intercepts the mousedown — the
CSS `-webkit-app-region: drag` trick does not work in WKWebView, so that's expected).

---

## 3. Working with Panels

Panels are the modular cards that render each data domain. The full variant groups
them into categories (situational awareness, conflict & military, cyber & threats,
financial, weather & disasters, space, infrastructure, maritime, aviation, energy,
health, and more).

### Choose which panels appear

1. Open **Settings** (`Cmd+,` or the gear icon).
2. Go to the **Panels** tab.
3. Toggle panels on/off. The grid updates live.

### Summarize a panel with AI

Every panel has a **sparkle (summarize) button**. Click it to get an AI summary of that
panel's current data. The model is resolved at runtime through a fallback chain:

```
Ollama (local)  →  Groq (fast cloud)  →  Claude (Anthropic)  →  OpenRouter (100+ models)
```

With only Ollama installed it runs fully offline — no data leaves the machine. Each hop
is an explicit boundary; if one tier has no key or is unreachable, it falls to the next.

### Find a panel fast

Press `Cmd+K` and type the panel name. The command palette jumps you straight there —
faster than scrolling the sidebar, especially in the full variant.

---

## 4. The 2D Map & Basemaps

### Switch the basemap

In the DeckGL map’s layer controls, choose **Base Map**. The first four
choices are saved in `wm-basemap`. If the saved choice is invalid, the map
starts with the current light or dark theme.

| Basemap | Source |
|---|---|
| **Dark** | Basic country outlines (CARTO Dark Matter in Happy) |
| **Light** | Basic country outlines (CARTO Voyager in Happy) |
| **Satellite** | NASA GIBS Blue Marble |
| **Terrain** | OpenTopoMap |
| **Emergency (offline)** | CARTO tiles from the local emergency pack when available |

Select **Emergency (offline)** or choose **Use Emergency map** on the map
error screen. This leaves your saved basemap unchanged. Missing tiles trigger
an online request, so offline coverage depends on the area and zoom levels
you prepared in advance.

### Overlay layers

Use the layer controls to toggle overlays such as fires, submarine cables
and conflicts. Choices vary by edition, and an enabled layer can be empty
when its feed has no data. The globe has separate controls
(see [§5](#5-gods-vision--the-3d-globe)).

---

## 5. God's Vision — the 3D Globe

Press **`G`** (or use the sidebar) to enter the full-viewport Cesium 3D globe. `Esc` exits.

### Layers

Use the globe’s layer bar to choose overlays. Cesium has its own layer registry.
The [Full variant map-layer flags](../README.md#by-the-numbers) count includes
both enabled and disabled settings in the non-mobile defaults. It does not
describe which overlays are available or enabled on the globe.

### Read the HUD

The overlay shows: UTC clock, threat-level assessment (NOMINAL → CRITICAL), camera
altitude and coordinates, sun phase (DAY/GOLDEN/CIVIL/NAUTICAL/ASTRO/NIGHT), local time
at the camera's longitude, the nearest hotspot with haversine distance, a scrolling alert
ticker, and the top-5 active alerts.

### Fly Mode

Press **`F`** to fly. Five submodes:

| Submode | Controls |
|---|---|
| **Free fly** | `WASD` + mouse |
| **Cinema** | Smooth auto-orbit |
| **Autopilot** | Waypoint tour |
| **Targeted** | Fly to a selected entity |
| **Chase** | Track a moving target |

Right-click-drag to look, scroll to change speed, `C` toggles cockpit view.

### Navigate to places

- **Theater presets:** press `1`–`6` to fly to Middle East, Pacific, Europe, Arctic,
  Africa, or Americas.
- **Camera bookmarks:** `Cmd+1`–`5` *save* the current viewpoint to a slot. Pressing the
  unmodified `1`–`5` then *recalls* that saved bookmark; if a slot has no bookmark, the
  key falls through to its theater preset.
- **Waypoints:** `W` drops a waypoint; `Shift+W` starts a tour through them.
- **Turn-by-turn navigation:** press `N`. A 4-tier routing engine
  (OSRM → GraphHopper → Valhalla → straight-line) draws a route with an ETA in the Nav HUD.

### Time Machine

Scrub historical data across a configurable window. **`Space`** plays/pauses.

### Satellites & 3D buildings

- **Satellites:** SGP4 orbital propagation runs in a Web Worker for ISS, Starlink, and
  weather satellites. TLE data comes from CelesTrak — no API key needed.
- **3D buildings:** a 5-tier fallback (Google Photorealistic Tiles → Cesium OSM Buildings
  → 2D extrusions → flat terrain). Photorealistic requires `GOOGLE_MAPS_API_KEY`.

### Spatial audio

Procedural Web Audio responds to what's on screen — sub-bass drone during conflict,
teletype clicks during market activity, sonar pings for map events, geiger ticks on the
radiation layer. Every layer is independently toggleable, with a master mute and a
spatial volume slider (0–100%).

> **Note:** God's Vision uses Cesium. The app's current CSP includes
> `'unsafe-eval'` and `'wasm-unsafe-eval'` for historically documented compatibility
> reasons; necessity on the current locked version has not been revalidated. See the
> [CSP audit](CSP_AUDIT.md) and [Troubleshooting](#13-troubleshooting).

---

## 6. Ghost Mode

Ghost Mode is the app's privacy-and-low-footprint posture. **Press `Cmd+Shift+G`** to
toggle it (also available from the sidebar). When active:

- **Polling intervals multiply by 5×** — far less network chatter. Note this *reduces*
  traffic, it does not stop it; the app is not offline. To go truly quiet, also quit it.
- **App-managed analytics paths are gated.** Ghost stops PostHog capture and
  aborts its in-flight capture requests. The app does not initialize PostHog SDK
  automatic page-leave capture. Ghost does not block every network request.
- **Notifications go silent.**
- **The sidebar switches to dark crimson chrome** so the mode is unmistakable.

Use it when you want to monitor without being monitored. Toggle it off the same way.

---

## 7. Alerts & Notifications

Crystal Ball funnels every alert source — NWS, GDACS, OREF (Israel sirens), ACLED,
ThreatFox, CISA KEV, power grid, cyber, breaking news, and internal correlation
signals — into one unified inbox.

> **Opening alert panels.** New Full profiles start with Alert Inbox, Alert Trace
> and Alert Rules turned off. Enable Inbox or Trace in **Settings → Panels**,
> then press `Cmd+K` and search for its name. For Alert Rules, see
> [Custom rules](#custom-rules) below.

### Triage the inbox

Alerts are scored by `severity × proximity × freshness × novelty × source_trust`, so the
highest-relevance items rise to the top. Inbox shortcuts:

| Key | Action |
|---|---|
| `J` / `K` | Move down / up |
| `A` | Acknowledge |
| `P` | Pin |

You can also snooze, annotate, and bookmark. A snooze **re-escalates** if the situation
worsens, so muting something low isn't a silent drop.

### Situations (auto-clustering)

Related alerts cluster automatically by geography (<100 km), time (<6 hr), and category.
A hurricane making landfall produces **one situation card**, not 15 separate items.

### Geofencing

Set watched locations (home, office, family) in Settings → **Places** (see
[§8](#8-watchlists--saved-places) for the exact add-a-place steps). Alerts near a saved
place are promoted automatically.

### Custom rules

In **Settings → Panels**, enable **Alert Rules**. If two entries share that
name, enable both. Press `Cmd+K` and choose **Open Alert Rules** with the
subtitle `alert-rules`. Select **+ Add Rule** to pair conditions with
an action, or choose **Load Preset…**. The `alert-rules-tuning` panel adjusts
severity thresholds and suppression windows by domain.

In Claude Code, the `analyst` MCP profile supports `/watchlist rule` commands
through `alert_rules_manage`. These manage separate watchlist threshold rules.

### "Why didn't I get warned?" (Alert Trace)

The **Alert Trace** view walks an alert through the full delivery pipeline so you can see
exactly where it was promoted or dropped:

```
source-receipt → normalization → relevance-scoring → quiet-hours → threshold-check → delivery
```

For weather specifically, the diagnostics engine traces 7 stages
(NWS receipt → sidecar → normalize → polygon match → router → quiet hours → relevance)
and gives a per-stage verdict plus a remediation hint.

### Delivery channels

Native desktop notifications, voice alerts, iMessage/SMS command workflows, a digest
view, and notification history. Operator controls include mute and shift-handoff.
History uses IndexedDB persistence and component-specific retention; it is searchable,
filterable and exportable, without a universal retention guarantee.

---

## 8. Watchlists & Saved Places

### Saved / watched places

Add the locations you care about in Settings → **Places**:

1. Open Settings (`Cmd+,`) → **Places**.
2. Enter a **City / State / Country** (it's geocoded to coordinates for you), **or** type
   an explicit **Latitude / Longitude** directly.
3. Give it a **Label** (optional) and save.

Saved places drive:

- **Geofenced alert promotion** (see [§7](#7-alerts--notifications)).
- **Personal Storm Mode** — when severe weather's polygon matches a saved place, Storm
  Mode produces a card with the main threat, an arrival-window estimate (computed from
  storm motion and bearing), and a time-budget-aware action checklist.
- **Personal-impact scoring** — events are mapped to your places, watchlist, portfolio,
  travel routes, and utility dependencies.

### Watchlists

Track specific entities — IPs, tickers, regions, CVEs, vessels, callsigns. Edit the
watchlist with `Cmd+Shift+W`, or manage it from Claude Code:

```
/watchlist                       # interactive management
watchlist_manage / watchlist_check   # MCP tools
```

Watchlist matches feed the Analyst HUD as hypotheses ([§9](#9-the-analyst-hud)) and can
fire alerts ([§7](#7-alerts--notifications)).

---

## 9. The Analyst HUD

Press **`Cmd+Shift+A`**. A persistent reasoning loop fuses the situation engine, anomaly
detection, unified alerts, threat synthesis, and your watchlist into one ranked list of
cross-domain hypotheses.

### What you see

- **Hypotheses** — ranked by `risk × confidence × feedback × outcome-accuracy`. Each has
  clickable evidence chips, a thread badge (e.g. `4c up` = seen across 4 cycles and
  strengthening), and color-coded entity chips (countries, tickers, CVEs, callsigns).
- **Posture advisories** — per-domain pressure (finance / security / disaster / cyber)
  with rolling sparklines and ETA-to-threshold projections.
- **Hot entities** — entities appearing in 2+ concurrent hypotheses.

### What you can do

| Action | How |
|---|---|
| Move the selection | `↑` / `↓` |
| Expand the 24/48h projection | `Enter` (or "simulate ▸") |
| Expand the ensemble | `Shift+Enter` (or "perspectives ▾") — runs analyst / skeptic / pragmatist personas in parallel |
| Vote a hypothesis useful / not | `+` / `−` chips — the ranking learns from your votes over time |
| Ask an investigative question | Click one of the 3 question chips; the answer caches inline |
| Export a thread | `Cmd+Shift+H`, or the HUD's copy action — full markdown (statement + evidence + skeptic + Q&A + playbook + projection) for shift handoff |

- **Auto-briefs** (opt-in) — on a critical-pressure crossover, the HUD generates a
  focused 24h brief.
- **Playbooks** — the HUD learns what you do after each hypothesis and surfaces
  "Last time: opened situation-awareness, voted useful (3×)" when it recurs.
- **Replay scrubber** — slide back through 120 archived snapshots, anchored by timestamp.

### LLM routing and the daily budget

All generation routes through `/api/intel-generate` (Ollama / LM Studio → Groq) before
falling back to the cloud Claude agent — this is the HUD's own local-first route, separate
from the per-panel summarize chain in [§3](#3-working-with-panels). The HUD footer shows
your **daily cloud-call cap**. Open the HUD's settings (gear in the HUD header, or `Cmd+,` while the HUD is open)
to raise/lower the cap or toggle auto-brief and the skeptic pass.

### Diagnostics overlay (`Cmd+Shift+D`)

Press `Cmd+Shift+D` for the reasoning diagnostics overlay — four tabs:

- **Events** — 200-entry ring buffer, filterable by level (info/warn/error) and category.
  Copy-as-JSON or clear.
- **Metrics** — per-op latency (count / p50 / p95 / p99 / mean / last) plus named counters.
- **State** — live shape of every reasoning store (hypothesis count, archive sizes,
  thread/entity counts, accuracy samples, relevance weights, LLM budget) and a
  localStorage-footprint table.
- **Boot** — bootstrap trace with per-service start latency.

The HUD footer shows a live error counter (red when > 0). Errors are mirrored to the
sidecar within ~2s and are readable from Claude Code via `get_reasoning_debug_log` and
`get_reasoning_metrics`. From the DevTools console, `window.cbReasoningDebug.dump()` and
`window.cbReasoningMetrics.snapshot()` also work.

---

## 10. Settings & API Keys

Open Settings with `Cmd+,` or the gear icon. Tabs: **General · Panels · Sources ·
API Keys · Thresholds · Places · Status · Help** (plus a Debug tab).

### Where keys live

- **Desktop:** the consolidated native vault uses Keychain service `crystal-ball`,
  shared by variants using that service. The sidecar receives provider credentials;
  an explicit 18-entry allowlist admits 12 editable settings and six client
  credential slots, including map tokens and connection settings. Editable account
  identifiers and URLs may still be sensitive. See the
  [renderer-readable inventory](DESKTOP_CONFIGURATION.md#renderer-readable-inventory).
  macOS has an AES-GCM encrypted machine-bound
  shadow copy for Keychain-timeout recovery; it does not protect against code running
  as the same user. Rebuilds can cause Keychain prompts depending on signing identity.
- **Web:** there is no keychain, so keys go into a passphrase-encrypted IndexedDB vault
  (AES-GCM-256 over PBKDF2-SHA-256, 600k iterations). If the tab has been hidden for 15+
  minutes, the vault **locks itself when you return to it** — unlock again with your
  passphrase. **There is no recovery** — a lost passphrase means Destroy and re-enter.

That lock occurs on return, not a timer-guaranteed wipe while hidden. The key vault
does not encrypt all application data: saved-place names, coordinates and notes are
stored in localStorage. PostHog capture requires explicit opt-in. Ghost or consent
revocation stops capture and aborts the app's in-flight PostHog requests; it does
not erase events already delivered. DSN-configured
web error reporting uses a separate gate. Features, providers,
AI, exports and connected MCP agents can send data beyond this device. See [Privacy](../PRIVACY.md).

### Add a key

1. Settings → **API Keys**.
2. Paste the key next to the provider. Keys use the standard provider env-var names
   (`ANTHROPIC_API_KEY`, `GROQ_API_KEY`, …).
3. For supported providers (Anthropic, Groq, OpenRouter, Cesium Ion, Mapbox, MapTiler),
   the app runs a live verification probe and shows the result; others show "Saved."

**Keys are feature-specific.** Some sources are keyless; others remain unavailable
until configured, and provider/network failures can still affect either group.
The full list with signup links and free/paid notes is
in [`docs/API_KEYS.md`](API_KEYS.md).

The app also reads its native vault at startup and during explicit recovery. Backup
and restore tooling (`npm run backup-keys` / `npm run restore-keys`) is a separate,
deliberate user operation; this guide does not authorize running it.

### Other tabs at a glance

- **Sources** — enable/disable individual data feeds.
- **Thresholds** — tune alert thresholds.
- **Places** — saved/watched locations (drives geofencing and Storm Mode, [§8](#8-watchlists--saved-places)).
- **Status** — feed health and service status.
- **Help** — in-app pointers.

### Reading feed health

Check Sources for disabled feeds and Status for service health. Where available,
open the **Feed Health** panel for per-feed diagnostics. Its badges report
polling health: **fresh** means a recent successful fetch without a newer
error, **stale** means the last success has aged, **error** means the latest
fetch failed or the last success is too old, and **never** means no fetch
outcome has been recorded in the current snapshot. **Last Poll** is the latest
recorded attempt (including a failure), not necessarily the last success or
the time of the underlying observation.

A recent fetch does not alone establish useful, current data. A valid empty
response, a disabled or unconfigured source, a cached observation, partial
coverage, and an unavailable or failed fetch are different conditions. Consult
the individual panel's available status, source/observation time and retrieval
time before interpreting a result. Not every surface exposes all these
distinctions. If the Feed Health footer says **authenticated diagnostics
pending**, the sidecar is reachable but its authenticated feed inventory has
not yet been refreshed. Missing data is not evidence that nothing happened.

---

## 11. Claude Code & the MCP Server

The desktop app ships an **MCP server** that gives Claude Code access to available
app data within its configured profile. The [generated source inventory](../README.md#by-the-numbers) lists
the canonical tool definitions and categories, not proof that every feed or tool
is currently available. The server uses the read-only profile by default; check
[Agent Access](AGENT_ACCESS.md) for the available profiles.

**Prerequisites:** Crystal Ball (desktop) must be running — the MCP server discovers the
sidecar's port and bearer token from local files on disk (the token file is written
mode `0o600`). Sentinel history and watchlists live in `~/.crystal-ball/`. (The web build
has no sidecar, so no MCP.)

### Discover what's available

```
help()                         # full tool index
help({ tool: "correlate" })    # man page for one tool
help({ topic: "getting-started" })
help({ examples: "cross-domain" })
```

### Tool categories

| Category | Tools |
|---|---|
| **Aggregate** | `get_sitrep`, `get_threat_landscape`, `get_market_overview`, `get_cyber_intel`, `get_weather_environment`, `get_infrastructure_status`, `get_military_posture` |
| **Granular** | `search_conflicts`, `search_news`, `lookup_ip`, `lookup_cve`, `lookup_vessel`, `lookup_flight`, `get_sanctions`, `get_economic_data`, `get_sec_filings`, `get_earthquakes`, `get_disease_outbreaks`, `get_region_brief` |
| **Foundation** | `query_raw`, `chain_query` (use `$prev[N]` references), `compare_snapshots` |
| **Intelligence** | `correlate`, `trend`, `anomaly_scan` |
| **Stateful** | `watchlist_manage` / `watchlist_check`, `alert_rules_manage` / `alert_check` |
| **Analyst** | `get_analyst_hypotheses`, `get_mode_forecast`, `get_analyst_accuracy`, `get_hot_entities` (read); `submit_hypothesis_feedback`, `dismiss_hypothesis`, `run_skeptic_now` (write-back, drained by the renderer every ~10s) |
| **Diagnostic** | `check_feed_health`, `sitrep_bundle`, `get_reasoning_debug_log`, `get_reasoning_metrics` |

### Slash commands

Built on top of the MCP tools:

| Command | What it does |
|---|---|
| `/sitrep` | Full-spectrum daily intelligence brief — parallel collection, triage/enrichment, analyst-voice synthesis. Personalized to your home location, platforms, and watchlist tickers. |
| `/sentinel` | Autonomous sweep: gather sitrep, diff vs. last snapshot, check watchlists + rules, write alerts. Built for scheduled 30-min runs. |
| `/correlate` | Interactive cross-domain correlation with trend context and follow-ups. |
| `/watchlist` | Manage watchlists and alert rules from the CLI. |
| `/alerts` | Check current alerts, clear history, filter by severity. |
| `/watch <place>` | Regional brief for any location (e.g. `/watch Strait of Hormuz`). |
| `/threat-brief` | Top 5 threats with trajectory and recommended watches. |
| `/market-pulse` | Markets snapshot with yield curve and Fed balance sheet. |

---

## 12. Keyboard Shortcuts

### Global

| Shortcut | Action |
|---|---|
| `Cmd+K` | Command palette |
| `G` | Toggle God's Vision (3D globe) |
| `Cmd+Shift+A` | Toggle Analyst HUD |
| `Cmd+Shift+D` | Toggle Reasoning Diagnostics overlay |
| `Cmd+Shift+G` | Toggle Ghost Mode |
| `Cmd+Shift+H` | Export current briefing to clipboard |
| `Cmd+Shift+S` | Toggle Status overlay |
| `Cmd+Shift+T` | Toggle Today view |
| `Cmd+Shift+W` | Toggle Watchlist editor (desktop only — browsers reserve this chord) |
| `Cmd+S` | Copy shareable URL |
| `Cmd+,` | Settings (or Analyst HUD settings if the HUD is open) |
| `` Cmd+\ `` | Toggle sidebar |
| `Esc` | Exit any open overlay or Fly Mode |

### Alerts inbox

| Shortcut | Action |
|---|---|
| `J` / `K` | Navigate down / up |
| `A` | Acknowledge |
| `P` | Pin |

### God's Vision

| Shortcut | Action |
|---|---|
| `F` | Enter Fly Mode |
| `N` | Toggle Navigation |
| `Space` | Play/pause Time Machine |
| `C` | Toggle cockpit view (in Fly Mode) |
| `L` | Toggle day/night terminator |
| `1`–`6` | Fly to theater preset (slots `1`–`5` recall a saved bookmark if one exists) |
| `Cmd+1`–`5` | Save camera bookmark to a slot |
| `W` / `Shift+W` | Drop waypoint / start tour |

### Analyst HUD

| Shortcut | Action |
|---|---|
| `↑` / `↓` | Select hypothesis |
| `Enter` | Expand projection |
| `Shift+Enter` | Expand ensemble (perspectives) |
| `Cmd+,` | HUD settings |
| `Esc` | Close |

---

## 13. Troubleshooting

| Symptom | Likely cause & fix |
|---|---|
| **Panels are blank after a desktop rebuild** | The Keychain re-prompted and access was denied. Reopen the app and grant **Always Allow**, or re-add keys in Settings → API Keys. |
| **A feed shows no data** | Check whether the source is enabled in Settings → Sources and review the available status in Settings → Status and Feed Health. An empty, stale, cached or failed response does not by itself indicate a missing key. Check Settings → API Keys and its verification result only if that source requires a key. |
| **God's Vision is a blank canvas** | Cesium may have failed to initialize. Confirm WebGL is available and check the console for a Cesium/GLSL error. See the [CSP audit](CSP_AUDIT.md); do not relax the policy to troubleshoot. |
| **The web vault keeps locking** | On return after at least 15 minutes hidden, the visibility handler locks it. This is not a guaranteed wipe while hidden. Re-enter your passphrase; a lost passphrase requires destroying and recreating the vault. |
| **MCP tools aren't available in Claude Code** | The desktop app must be running (the MCP server reads the sidecar port/token from disk). The web build has no MCP server. Verify with `check_feed_health`. |
| **A basemap won't load** | Check your connection. If the map error screen appears, choose **Use Emergency map**. Offline coverage depends on previously saved tiles (see [§4](#4-the-2d-map--basemaps)). |
| **Map tiles fail only in the desktop app** | Local resources must use `http://127.0.0.1:{port}`, never `localhost` — the CSP only allows `127.0.0.1`. |
| **Notifications are silent** | Check whether Ghost Mode (`Cmd+Shift+G`) is on — it silences notifications by design. Otherwise use Alert Trace ([§7](#7-alerts--notifications)) to see where delivery stopped. |
| **Reasoning errors** (red HUD footer counter) | Open the Diagnostics overlay (`Cmd+Shift+D`) → Events tab, or query `get_reasoning_debug_log` from Claude Code. |

---

*This manual tracks current product behavior. If you change behavior, update it in the
same branch — see [CONTRIBUTING.md](../CONTRIBUTING.md).*
