Crystal Ball
Copyright (C) 2026 Bradley Bond

This software is based on **World Monitor** by Elie Habib.

---

## Original Work

**World Monitor** — Real-time global intelligence dashboard
Copyright (C) 2024–2026 Elie Habib
Source: https://github.com/koala73/worldmonitor
License: GNU Affero General Public License v3.0 (AGPL-3.0)

The original World Monitor codebase is the foundation of this project.
All original copyright notices, license terms, and attributions have
been retained in accordance with the AGPL-3.0 license requirements.

---

## Crystal Ball Modifications

The following additions and modifications were made by Bradley Bond
for the Crystal Ball project (https://github.com/bradleybond512/crystal-ball):

- macOS native Tauri desktop application shell
- Air Strikes & Drone Monitoring panel (ACLED integration)
- Peace / Finance / War monitoring modes with auto-triggers
- Cyber Threat Intelligence panel (IOC feeds)
- Alert Center with persistent signal history
- World Bank country profile enrichment
- AI Summary overlay for all panels
- In-app Help guide
- Check for Updates from macOS Help menu
- macOS Window menu (Minimize, Zoom, Close)
- Open Logs Folder menu item
- Low Power Mode toggle
- Removal of all license key / premium feature gating
- Satellite and terrain basemap options
- Intelligence & OSINT live news channel category
- YouTube account sign-in support

---

## License

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

See the LICENSE file for the full text of the AGPL-3.0 license.

## Additional source-level project modifications

The following non-exhaustive inventory supplements the modification list above.
It identifies systems present in the Crystal Ball source; it does not change the
existing copyright notices, attribution or license terms. Source presence is
not evidence of released-artifact availability or runtime performance.

- Tauri desktop packaging and variant identity checks, including
  [desktop identity verification](scripts/check-desktop-identity.mjs),
  [Tech configuration](src-tauri/tauri.tech.conf.json) and
  [Finance configuration](src-tauri/tauri.finance.conf.json).
- MCP companion integration, with a [canonical tool catalog](tools/mcp-server/tool-catalog.mjs)
  and [generated tool documentation](tools/mcp-server/generate-docs.mjs).
- Evidence and confidence presentation, including the
  [evidence graph panel](src/components/EvidenceGraphPanel.ts) and
  [confidence explanations](src/services/intelligence/confidence-explanation.ts).
- Civilian weather-warning reliability work, including
  [weather warning diagnostics](src/services/weather/weather-warning-diagnostics.ts).
- Alert and notification trace presentation, including the
  [alert trace panel](src/components/AlertTracePanel.ts) and
  [notification trace registry](src/services/diagnostics/notification-trace.ts).
- Diagnostic logging and export facilities, including
  [sidecar log handling](src-tauri/sidecar/sidecar-logger.mjs),
  [diagnostic export bundles](src/services/diagnostics/export-bundle.ts) and
  [offline incident export support](tools/mcp-server/incident-bundle.mjs).
- Desktop navigation and workspace presentation, including the
  [Home Shell](src/components/HomeShellOverlay.ts) and
  [command palette](src/components/CommandPalettePanel.ts).
