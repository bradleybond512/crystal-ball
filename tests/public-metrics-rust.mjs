import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  derivePublicMetrics, renderMetricsJson, renderMetricsBlock, checkMetricsFiles, START_MARKER, END_MARKER,
} from '../scripts/public-metrics.mjs';

const old = 'const SUPPORTED_SECRET_KEYS: [&str; 1] = ["OLD_SLOT"];';
const current = 'pub const SUPPORTED_SECRET_KEYS: [&str; 2] = ["NEW_SLOT", "EXTRA_SLOT",];';
const fixture = {
  packageSource: JSON.stringify({ scripts: { 'test:fixture': 'node --test fixture.test.mjs' } }),
  curatedSource: "export const CURATED_PANEL_IDS = ['item'] as const;",
  variantSource: "const SITE_VARIANTS = new Set(['full', 'tech', 'finance', 'happy']);",
  panelsSource: ['FULL', 'TECH', 'FINANCE', 'HAPPY'].map(name =>
    `const ${name}_PANELS = { item: { enabled: true } };`).join('\n') + '\nconst FULL_MAP_LAYERS = { item: true };',
  i18nSource: "const SUPPORTED_LANGUAGES = ['en'] as const;",
  localeFiles: ['en.json'],
  rustSource: current,
  toolCatalog: { demo: { category: 'Read', annotations: { readOnlyHint: true } } },
  openApiFiles: ['demo.openapi.json', 'demo.openapi.yaml'],
  workflowFiles: ['build-desktop.yml'],
  buildWorkflowSource: `jobs:
  build-tauri:
    strategy:
      matrix:
        include:
          - platform: macos-latest
            node_target: "aarch64-apple-darwin"`,
};

function drift(previous, updated) {
  return checkMetricsFiles({
    metrics: updated,
    snapshot: renderMetricsJson(previous),
    readme: `${START_MARKER}\n${renderMetricsBlock(previous)}\n${END_MARKER}`,
  });
}

test('commented Rust slots cannot shadow a change to the active declaration', () => {
  const before = derivePublicMetrics({ ...fixture, rustSource: old });
  for (const prefix of [
    '// ' + old, `/* ${old} */`, `/* /* nested */ ${old} */`,
    `const EXAMPLE: &str = r#"${old}"#;`, 'const URL: &str = "https://example.org/*";',
  ]) {
    const rustSource = prefix + '\n' + current;
    const after = derivePublicMetrics({ ...fixture, rustSource });
    assert.equal(after.keySlots, 2);
    assert.equal(drift(before, after).length, 2);
  }
});

test('an empty Rust slot list cannot silently erase inventory', () => {
  const rustSource = 'const SUPPORTED_SECRET_KEYS: [&str; 0] = [];';
  assert.throws(() => derivePublicMetrics({ ...fixture, rustSource }), /must not be empty/);
});

test('missing, ambiguous or malformed active Rust declarations fail closed', () => {
  for (const rustSource of [
    '// ' + current, `/* ${current} */`, `${current}\n${current}`,
    `// ${current}\n${current.replace('2]', '3]')}`,
    `${current}\nconst SUPPORTED_SECRET_KEYS: &[&str] = &[];`,
    `${current}\n/* unfinished`,
  ]) assert.throws(() => derivePublicMetrics({ ...fixture, rustSource }));
});

test('docs freshness uses the same active slot names and count under advisory mode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'slots-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src-tauri', 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs'));
  const check = (rust, count, names) => {
    writeFileSync(join(dir, 'src-tauri', 'src', 'main.rs'), rust);
    writeFileSync(join(dir, 'README.md'), `| Supported secret keys | ${count} |\n`);
    writeFileSync(join(dir, 'docs', 'API_KEYS.md'), `${count} API keys\n${names}`);
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('../scripts/check-docs-freshness.mjs', import.meta.url)), '--json', '--changelog-advisory',
    ], { encoding: 'utf8', env: { ...process.env, CB_DOCS_ROOT: dir } });
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, report.issues.length ? 1 : 0);
    return report.issues;
  };
  const rust = `// ${old}\n${current}`;
  assert.deepEqual(check(rust, 2, 'NEW_SLOT EXTRA_SLOT'), []);
  assert.deepEqual(check(rust, 2, 'NEW_SLOT OLD_SLOT'), [
    'docs/API_KEYS.md is missing 1 key(s): EXTRA_SLOT',
  ]);
  assert.deepEqual(check(rust, 1, 'OLD_SLOT'), [
    'README says 1 secret keys, main.rs has 2',
    'docs/API_KEYS.md references 1 keys, main.rs has 2',
    'docs/API_KEYS.md is missing 2 key(s): NEW_SLOT, EXTRA_SLOT',
  ]);
  assert.match(check(`${current}\n${current}`, 2, 'NEW_SLOT EXTRA_SLOT')[0], /exactly one supported secret slots declaration/);
  assert.match(check('const SUPPORTED_SECRET_KEYS: [&str; 0] = [];', 0, '')[0], /must not be empty/);
});
