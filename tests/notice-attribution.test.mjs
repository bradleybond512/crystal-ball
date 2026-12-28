import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const notice = readFileSync(new URL('NOTICE.md', root), 'utf8');
const marker = '\n## Additional source-level project modifications\n';
const originalNoticeSha256 = 'ed18ec80704f4876470e11e766747dfd71e9f8d728ca6a361eefa3ee90815e0a';

test('factual supplement preserves every byte of the existing notice and grant', () => {
  const sections = notice.split(marker);
  assert.equal(sections.length, 2, 'Expected a single append-only supplement');
  assert.equal(createHash('sha256').update(sections[0]).digest('hex'), originalNoticeSha256,
    'Existing attribution, copyright and grant text must not change in this supplement');
  assert.match(sections[1], /does not change the\s+existing copyright notices, attribution or license terms/);
  assert.match(sections[1], /not evidence of released-artifact availability or runtime performance/);
});

test('supplement references existing source for each neutral project addition', () => {
  const supplement = notice.split(marker)[1] ?? '';
  const expectedSources = [
    'scripts/check-desktop-identity.mjs',
    'src-tauri/tauri.tech.conf.json',
    'src-tauri/tauri.finance.conf.json',
    'tools/mcp-server/tool-catalog.mjs',
    'tools/mcp-server/generate-docs.mjs',
    'src/components/EvidenceGraphPanel.ts',
    'src/services/intelligence/confidence-explanation.ts',
    'src/services/weather/weather-warning-diagnostics.ts',
    'src/components/AlertTracePanel.ts',
    'src/services/diagnostics/notification-trace.ts',
    'src-tauri/sidecar/sidecar-logger.mjs',
    'src/services/diagnostics/export-bundle.ts',
    'tools/mcp-server/incident-bundle.mjs',
    'src/components/HomeShellOverlay.ts',
    'src/components/CommandPalettePanel.ts',
  ];
  const links = [...supplement.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1]);
  assert.deepEqual(links, expectedSources);
  for (const source of expectedSources) {
    assert.ok(readFileSync(new URL(source, root), 'utf8').length > 0, source);
  }
});
