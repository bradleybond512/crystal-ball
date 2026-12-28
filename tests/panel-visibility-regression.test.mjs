import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const panelsSrc = readFileSync(resolve(root, 'src/config/panels.ts'), 'utf8');
const appSrc = readFileSync(resolve(root, 'src/App.ts'), 'utf8');
const unifiedSettingsSrc = readFileSync(resolve(root, 'src/components/UnifiedSettings.ts'), 'utf8');
const eventHandlersSrc = readFileSync(resolve(root, 'src/app/event-handlers.ts'), 'utf8');
const readmeSrc = readFileSync(resolve(root, 'README.md'), 'utf8');

function extractObjectBody(source, name) {
  const match = source.match(new RegExp(`const ${name}:[\\s\\S]*?= \\{([\\s\\S]*?)\\n\\};`));
  assert.ok(match, `expected to find ${name}`);
  return match[1];
}

function extractPanelKeys(objectBody) {
  return [...objectBody.matchAll(/^\s*'?([a-zA-Z0-9-]+)'?:\s*\{/gm)].map((match) => match[1]);
}

function extractDisabledPanelKeys(objectBody) {
  return [...objectBody.matchAll(/^\s*'?([a-zA-Z0-9-]+)'?:\s*\{[^\n]*enabled:\s*false/gm)].map((match) => match[1]);
}

function extractCategorizedPanelKeys(source) {
  const categoryBody = source.match(/export const PANEL_CATEGORY_MAP:[\s\S]*?= \{([\s\S]*?)\n\};/);
  assert.ok(categoryBody, 'expected to find PANEL_CATEGORY_MAP');
  const arrays = [...categoryBody[1].matchAll(/panelKeys:\s*\[([^\]]*)\]/gm)].map((match) => match[1]);
  return new Set(arrays.flatMap((entry) => [...entry.matchAll(/'([^']+)'/g)].map((match) => match[1])));
}

describe('full variant panel visibility regressions', () => {
  it('keeps every configured full-variant panel reachable from a sidebar category', () => {
 const fullPanels = extractPanelKeys(extractObjectBody(panelsSrc, 'FULL_PANELS')).filter((key) => key !== 'map');
 const categorizedKeys = extractCategorizedPanelKeys(panelsSrc);
 const uncategorized = fullPanels.filter((key) => !categorizedKeys.has(key));

 assert.deepEqual(
 uncategorized,
 [],
 `every full-variant panel should appear in PANEL_CATEGORY_MAP, missing: ${uncategorized.join(', ')}`,
 );
  });

  it('keeps only explicitly retired full-variant panels disabled by default', () => {
 const disabled = extractDisabledPanelKeys(extractObjectBody(panelsSrc, 'FULL_PANELS')).filter((key) => key !== 'map');

 assert.deepEqual(
 disabled,
 ['maritime-intel'],
 `unexpected default-disabled panels: ${disabled.join(', ')}`,
 );
  });

  it('does not force-enable the catalog over previously stored Full choices', () => {
 const startup = appSrc.slice(appSrc.indexOf('const fullWorkspace ='), appSrc.indexOf('} else if (storedVariant === currentVariant)'));
 assert.match(startup, /initializeFullWorkspace\(localStorage, DEFAULT_PANELS\)/);
 assert.match(startup, /panelSettings = fullWorkspace\.settings/);
 assert.doesNotMatch(startup, /removeItem|saveToStorage/);
 assert.doesNotMatch(appSrc, /panelSettings\[key\]\.enabled = true/);
  });

  it('shows panel visibility counts and bulk enable controls in settings', () => {
 assert.match(
 unifiedSettingsSrc,
 /id="usPanelsCounter"/,
 'panels settings should show a visible enabled\/total counter',
 );
 assert.match(
 unifiedSettingsSrc,
 /class="panels-select-all"/,
 'panels settings should expose a bulk enable action',
 );
 assert.match(
 unifiedSettingsSrc,
 /class="panels-select-none"/,
 'panels settings should expose a bulk disable action',
 );
 assert.match(
 unifiedSettingsSrc,
 /setPanelsEnabled:\s*\(keys: string\[\], enabled: boolean\) => void;/,
 'settings config should support bulk panel toggles',
 );
 assert.match(
 eventHandlersSrc,
 /setPanelsEnabled:\s*\(keys,\s*enabled\)\s*=>/,
 'event handlers should wire bulk panel toggles through app state persistence',
 );
  });

  it('keeps volatile panel and layer counts out of published README metadata', () => {
 assert.doesNotMatch(
 readmeSrc,
 /\b\d+\s+(?:interactive\s+)?(?:panels|geospatial(?: 3D globe)? layers)\b/i,
 'README should describe the generated feature catalog without hand-maintained counts',
 );
  });
});
