import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { loadConfigFromFile } from 'vite';

const loaded = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  path.resolve('vite.config.ts'),
);
assert.ok(loaded);
const output = loaded.config.build?.rollupOptions?.output;
assert.ok(output && !Array.isArray(output));
const splitting = output.codeSplitting;
assert.ok(splitting && typeof splitting === 'object');
const manualChunks = splitting.groups?.find(group => typeof group.name === 'function')?.name;
assert.equal(typeof manualChunks, 'function');
const chunkFor = (id: string) => (manualChunks as (id: string) => string | undefined)(id);

test('the HTML bootstrap leaves the main chunk name for the application', () => {
  const input = loaded.config.build?.rollupOptions?.input;
  assert.ok(input && typeof input === 'object' && !Array.isArray(input));
  assert.equal(input.bootstrap, path.resolve('index.html'));
  assert.equal(Object.hasOwn(input, 'main'), false);
});

for (const [panel, group] of [
  ['CommandCenter', 'panels-diagnostic'],
  ['MaritimeIntel', 'panels-transit'],
] as const) {
  test(`only the exact ${panel}Panel module keeps its lazy split`, () => {
    assert.equal(chunkFor(`/repo/src/components/${panel}Panel.ts`), undefined);
    assert.equal(chunkFor(`/repo/src/components/${panel}DetailPanel.ts`), group);
    assert.equal(chunkFor(`/repo/src/components/nested/${panel}Panel.ts`), group);
  });
}

test('manual chunks gives the story renderer its own stable chunk name', () => {
  assert.equal(chunkFor('/repo/src/services/story-renderer.ts'), 'story-renderer');
});

test('story renderer chunk assignment excludes similarly named modules', () => {
  for (const id of [
    '/repo/src/services/story-renderer-helper.ts',
    '/repo/src/services/other-story-renderer.ts',
    '/repo/src/services/story-renderer.ts.backup',
    '/repo/src/components/story-renderer.ts',
    '/repo/src/services/story-data.ts',
    '/repo/src/services/i18n.ts',
  ]) {
    assert.equal(chunkFor(id), undefined, id);
  }
});

test('existing vendor and panel chunk assignments remain intact', () => {
  for (const [id, name] of [
    ['/repo/node_modules/i18next/dist/esm/i18next.js', 'i18n'],
    ['/repo/node_modules/maplibre-gl/dist/maplibre-gl.js', 'maplibre'],
    ['/repo/src/components/SystemDiagnosticPanel.ts', 'panels-diagnostic'],
    ['/repo/src/components/ForecastPanel.ts', 'panels-analysis'],
    ['/repo/src/components/CyberThreatIntelPanel.ts', 'panels-security'],
    ['/repo/src/components/MarketPanel.ts', 'panels-markets'],
  ]) {
    assert.equal(chunkFor(id!), name, id);
  }
});


test('panel configuration ownership includes its exact closed dependency group', () => {
  for (const file of ['panels.ts', 'panel-metadata.ts', 'variant.ts']) {
    assert.equal(chunkFor(`/repo/src/config/${file}`), 'panel-config', file);
  }
});

test('panel configuration ownership excludes similarly named modules', () => {
  for (const id of [
    '/repo/src/config/panels-helper.ts',
    '/repo/src/config/panel-metadata.ts.backup',
    '/repo/src/config/variant.ts.backup',
    '/repo/src/config/variants.ts',
    '/repo/src/components/panels.ts',
    '/repo/src/app/variant.ts',
    '/repo/src/config/tech-geo.ts',
  ]) {
    assert.equal(chunkFor(id), undefined, id);
  }
});

test('panel configuration ownership preserves established vendor precedence', () => {
  assert.equal(chunkFor('/repo/node_modules/i18next/src/config/panels.ts'), 'i18n');
  assert.equal(chunkFor('/repo/node_modules/maplibre-gl/src/config/variant.ts'), 'maplibre');
});
