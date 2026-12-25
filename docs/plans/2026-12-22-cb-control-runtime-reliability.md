# cb-control runtime reliability roadmap

Date: 2026-12-22. Scope: `tools/cb-control` only. One PR per phase.

## Problem

launchd restarted cb-control about every 11 seconds because `better-sqlite3`
11.10.0 had no native binary for Homebrew Node 26 and does not compile against
it. The error log reached 3.4 GB. Since R4-SEC-002, `ignore-scripts=true` also
means an install run with that setting never fetches the 11.x binary.

## Phases

| Phase | Change | Done when | Status |
| --- | --- | --- | --- |
| 0 | Stopgap on this Mac: rebuild for Node 22, pin the LaunchAgent to `node@22` | Service stays up | Done |
| 1 | `better-sqlite3` 13.2.0 (Node-API, binaries in the package, no install script); Node 22 minimum | Storage tests pass on Node 22 and 26; hosted cb-control graph green | In progress |
| 2 | Restore the execute bit on the node-pty macOS `spawn-helper` without enabling install scripts | PTY test passes after a clean `npm ci --ignore-scripts` | Next |
| 3 | Installer: stable Node path, longer restart delay, capped logs | A forced startup failure cannot grow logs without limit | Planned |
| 4 | Network: bind to 127.0.0.1 and use Tailscale HTTPS for the phone | Phone works; the port is closed to the LAN | Planned |
| 5 | Roll out to the live service, then retire the stopgap | 24 hours with no restarts | Planned |

Do not roll out phase 1 to the live service before phase 2: a clean install
with scripts disabled cannot open terminal sessions on macOS.

## Phase 1 evidence (macOS arm64, Node 22.23.1 and 26.3.0)

- Installed with `--ignore-scripts`; SQLite 3.54.1 loads on both versions.
- Session writes, event reads, full-text search and cascade deletes pass.
- A temporary copy of the live database passes `integrity_check` and the same
  tests. The live database was not opened by the new version.
- Server health check passes; the API returns 401 without a token.
- Install-script drift, dependency age and npm audit checks pass.
- PTY fails with `posix_spawnp failed`; see phase 2.

## Rollback

Revert the PR and reinstall. Back up the database before phase 5.
