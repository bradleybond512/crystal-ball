import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../scripts/foundation-test-counts.mjs';
import './foundation-test-counts.test.mjs';
import './measure-foundation-tests.test.mjs';
import './public-metrics-rust.mjs';
import {
  derivePublicMetrics, readPublicMetricsInputs, renderMetricsJson,
  renderMetricsBlock, replaceMetricsBlock, START_MARKER, END_MARKER,
  checkMetricsFiles,
} from '../scripts/public-metrics.mjs';

const registry = names => `const SITE_VARIANTS = new Set<SiteVariant>(${JSON.stringify(names)});`;

const fixture = {
  variantSource: registry(['full', 'tech', 'finance', 'happy']),
  panelsSource: `const FULL_PANELS = { a: { enabled: true }, 'b': { enabled: false } };
const TECH_PANELS = { c: { enabled: true }, f: { enabled: false } };
const FINANCE_PANELS = { d: { enabled: true } };
const HAPPY_PANELS = { e: { enabled: true } };
const DEFAULT_PANELS = FULL_PANELS;
const FULL_MAP_LAYERS = { a: true, b: false /* comment: true */ };`,
  curatedSource: "export const CURATED_PANEL_IDS = ['a'] as const;",
  packageSource: JSON.stringify({ scripts: {
    'test:one': 'node --test one.test.mjs',
    'test:alias': 'npm run test:one',
    'test:visual:update': 'playwright test --update-snapshots',
    test: 'npm run test:one',
    'lint:test': 'node lint-tests.mjs',
  } }),
  i18nSource: "const SUPPORTED_LANGUAGES = ['en', 'de'] as const;",
  localeFiles: ['cs.json', 'de.json', 'en.json'],
  rustSource: 'const SUPPORTED_SECRET_KEYS: [&str; 2] = ["A_KEY", "B_KEY"];',
  toolCatalog: {
    one: { category: 'Read', annotations: { readOnlyHint: true } },
    two: { category: 'Write', annotations: { readOnlyHint: false } },
  },
  workflowFiles: ['lint.yml', 'build.yaml', 'notes.txt'],
  openApiFiles: ['One.openapi.json', 'One.openapi.yaml'],
  buildWorkflowSource: `jobs:
  build-tauri:
    strategy:
      matrix:
        include:
          - platform: macos-15
            node_target: 'aarch64-apple-darwin'
          - platform: macos-latest
            node_target: 'x86_64-apple-darwin'
          - platform: ubuntu-latest
            node_target: 'x86_64-unknown-linux-gnu'`,
};

test('derives explicitly qualified inventory without counting comments or disabled entries as enabled', () => {
  const result = derivePublicMetrics(fixture);
  assert.deepEqual(result, {
    schemaVersion: 1,
    panels: { full: { catalog: 2, defaultEnabled: 1, defaultDisabled: 1 }, tech: { catalog: 2, defaultEnabled: 1, defaultDisabled: 1 }, finance: { catalog: 1, defaultEnabled: 1, defaultDisabled: 0 }, happy: { catalog: 1, defaultEnabled: 1, defaultDisabled: 0 } },
    freshFullContentPanels: 1,
    rootTestScriptDefinitions: 3,
    fullMapLayers: 2,
    mcp: { total: 2, read: 1, analystAdditional: 1, categories: 2 },
    locales: { supportedCount: 2, fileCount: 3 },
    keySlots: 2, openApiPairs: 1, ciWorkflowFiles: 2, desktopBuildFamilies: 2, variants: 4,
  });
  assert.doesNotMatch(renderMetricsJson(result), /A_KEY|B_KEY/);
  assert.match(renderMetricsBlock(result), /catalog/i);
  assert.match(renderMetricsBlock(result), /Full variant map-layer flags \| 2 \| Non-mobile defaults, including disabled flags/);
  assert.doesNotMatch(renderMetricsBlock(result), /God's Vision map layers/);
  assert.match(renderMetricsBlock(result), /supported interface languages/i);
  assert.match(renderMetricsBlock(result), /Catalog enabled flags by variant.*1 full \/ 1 tech \/ 1 finance \/ 1 happy/);
  assert.match(renderMetricsBlock(result), /Catalog disabled flags by variant.*1 full \/ 1 tech \/ 0 finance \/ 0 happy/);
  assert.match(renderMetricsBlock(result), /Fresh Full content selection.*\| 1 \|.*map.*not.*runtime/i);
  assert.match(renderMetricsBlock(result), /Root npm .*test:\*.*script definitions.*\| 3 \|.*not executed test cases/i);
});

test('rejects duplicate, spread, computed, missing or ambiguous catalogs and invalid enabled flags', () => {
  for (const replacement of [
    'a: { enabled: true }, a: { enabled: false }',
    '...other',
    '[dynamic]: { enabled: true }',
    'a: { enabled: Boolean(value) }',
    'a: {}',
  ]) {
    assert.throws(() => derivePublicMetrics({
      ...fixture, panelsSource: fixture.panelsSource.replace("a: { enabled: true }, 'b': { enabled: false }", replacement),
    }));
  }
  assert.throws(() => derivePublicMetrics({ ...fixture, panelsSource: fixture.panelsSource.replace('FULL_PANELS', 'UNKNOWN') }));
  assert.throws(() => derivePublicMetrics({ ...fixture, panelsSource: fixture.panelsSource + '\nconst FULL_PANELS = {};' }));
});

test('curated Full selection is distinct from registry flags and only accepts static unique Full members', () => {
  const curatedSource = "export const CURATED_PANEL_IDS = ['a', /* not an ID: 'ghost' */ 'b'] as const;";
  const metrics = derivePublicMetrics({ ...fixture, curatedSource });
  assert.equal(metrics.freshFullContentPanels, 2, 'a registry-disabled entry may be selected by the fresh seed');
  assert.equal(metrics.panels.full.defaultEnabled, 1, 'registry flags are not rewritten by the seed');
  for (const invalid of [
    "const CURATED_PANEL_IDS = ['a', 'a'] as const;",
    "const CURATED_PANEL_IDS = ['c'] as const;", // exists only in Tech
    "const CURATED_PANEL_IDS = [a] as const;", // dynamic identifier matching a real ID
    "const CURATED_PANEL_IDS = ['a', dynamic] as const;",
    "const CURATED_PANEL_IDS = ['a', ...other] as const;",
    "const CURATED_PANEL_IDS = [] as const;",
    "const CURATED_PANEL_IDS = new Set(['a']);",
    "const OTHER_IDS = ['a'] as const;",
    "const CURATED_PANEL_IDS = ['a']; const CURATED_PANEL_IDS = ['b'];",
  ]) assert.throws(() => derivePublicMetrics({ ...fixture, curatedSource: invalid }));
  const panelsSource = fixture.panelsSource.replace("'b': { enabled: false }", "'b': { enabled: false }, map: { enabled: true }");
  assert.throws(() => derivePublicMetrics({
    ...fixture, panelsSource, curatedSource: "const CURATED_PANEL_IDS = ['a', 'map'] as const;",
  }), /map/i, 'map is excluded even when it exists in the Full catalog');
});

test('test script definitions count names, including aliases and updates, not executed cases', () => {
  const metrics = derivePublicMetrics(fixture);
  assert.equal(metrics.rootTestScriptDefinitions, 3);
  const packageSource = JSON.stringify({ scripts: { ...JSON.parse(fixture.packageSource).scripts, 'test:another': 'npm run test:alias' } });
  assert.equal(derivePublicMetrics({ ...fixture, packageSource }).rootTestScriptDefinitions, 4);
  for (const invalid of ['{}', '{"scripts":[]}', '{"scripts":{"build":"vite build"}}', '{"scripts":{"test:one":" "}}', 'not JSON']) {
    assert.throws(() => derivePublicMetrics({ ...fixture, packageSource: invalid }));
  }
});

test('commented-out desktop targets do not inflate build families', () => {
  const metrics = derivePublicMetrics({
    ...fixture, buildWorkflowSource: fixture.buildWorkflowSource + "\n# node_target: 'x86_64-pc-windows-msvc'",
  });
  assert.equal(metrics.desktopBuildFamilies, 2);
});

test('validates declared key count, supported locale registration, MCP annotations and spec pairing', () => {
  for (const input of [
    { rustSource: fixture.rustSource.replace('2]', '3]') },
    { rustSource: fixture.rustSource.replace('B_KEY', 'A_KEY') },
    { localeFiles: ['en.json', 'cs.json'] },
    { i18nSource: fixture.i18nSource.replace("'de'", "'en'") },
    { toolCatalog: { one: { category: 'Read', annotations: { readOnlyHint: 'true' } } } },
    { openApiFiles: ['One.openapi.json', 'Two.openapi.yaml'] },
    { buildWorkflowSource: fixture.buildWorkflowSource.replace('x86_64-unknown-linux-gnu', 'unknown') },
  ]) assert.throws(() => derivePublicMetrics({ ...fixture, ...input }));
});

const wrap = block => `before\n${START_MARKER}\n${block}\n${END_MARKER}\nafter\n`;

const desktopMetrics = buildWorkflowSource => derivePublicMetrics({ ...fixture, buildWorkflowSource });
const windowsEntry = `
          - platform: windows-latest
            node_target: 'x86_64-pc-windows-msvc'`;

for (const [style, entry] of [
  ['unquoted', windowsEntry.replace("'x86_64-pc-windows-msvc'", 'x86_64-pc-windows-msvc # active')],
  ['first key', `
          - node_target: 'x86_64-pc-windows-msvc'
            platform: windows-latest`],
]) {
  test(`desktop matrix counts a target with ${style} syntax`, () => {
    assert.equal(desktopMetrics(fixture.buildWorkflowSource + entry).desktopBuildFamilies, 3);
  });
}

for (const [context, extra] of [
  ['another job', `
  diagnostic:
    strategy:
      matrix:
        include:` + windowsEntry],
  ['a script', `
    steps:
      - run: |
          node_target: 'x86_64-pc-windows-msvc'`],
]) {
  test(`desktop matrix removal invalidates both inventories despite a matching target in ${context}`, () => {
    const before = desktopMetrics(fixture.buildWorkflowSource + windowsEntry);
    const metrics = desktopMetrics(fixture.buildWorkflowSource + extra);
    const snapshot = renderMetricsJson(before);
    const readme = wrap(renderMetricsBlock(before));
    assert.deepEqual(checkMetricsFiles({ metrics, snapshot, readme }), [
      'config/public-metrics.json is stale', 'README metrics block is stale',
    ]);
    assert.equal(metrics.desktopBuildFamilies, 2);
  });
}

for (const [kind, field] of [
  ['missing', ''], ['null', 'node_target: null'], ['array', 'node_target: [bad]'], ['unknown', 'node_target: unknown'],
]) {
  test(`desktop matrix rejects ${kind} targets even alongside valid targets`, () => {
    const source = fixture.buildWorkflowSource + '\n          - platform: windows-latest\n            ' + field;
    assert.throws(() => desktopMetrics(source));
  });
}

for (const [kind, source] of [
  ['duplicate targets', fixture.buildWorkflowSource + windowsEntry + windowsEntry],
  ['duplicate keys', fixture.buildWorkflowSource + "\n            node_target: 'aarch64-unknown-linux-gnu'"],
  ['unknown YAML tag', fixture.buildWorkflowSource + windowsEntry.replace('node_target:', 'node_target: !custom')],
  ['unsupported architecture', fixture.buildWorkflowSource + windowsEntry.replace('x86_64', 'mips')],
  ['unsupported pairing', fixture.buildWorkflowSource + windowsEntry.replace('x86_64', 'aarch64')],
  ['extra axis', fixture.buildWorkflowSource + '\n        profile: [full, tech]'],
  ['exclusions', fixture.buildWorkflowSource + '\n        exclude: [{ platform: ubuntu-latest }]'],
  ['wrong job', fixture.buildWorkflowSource.replace('build-tauri:', 'diagnostic:')],
  ['empty list', 'jobs: { build-tauri: { strategy: { matrix: { include: [] } } } }'],
  ['invalid entry', fixture.buildWorkflowSource + '\n          - null'],
  ['non-list include', fixture.buildWorkflowSource.replace(/include:[\s\S]+/, "include:\n          node_target: 'x86_64-apple-darwin'")],
]) {
  test(`desktop matrix refuses ${kind}`, () => {
    assert.throws(() => desktopMetrics(source));
  });
}

test('strict drift detects stale JSON, stale README and missing or duplicate markers', () => {
  const metrics = derivePublicMetrics(fixture);
  const block = renderMetricsBlock(metrics);
  const json = renderMetricsJson(metrics);
  const readme = wrap(block);
  assert.deepEqual(checkMetricsFiles({ metrics, snapshot: json, readme }), []);
  assert.notDeepEqual(checkMetricsFiles({ metrics, snapshot: '{}\n', readme }), []);
  assert.notDeepEqual(checkMetricsFiles({ metrics, snapshot: json, readme: readme.replace('2 full', '99 full') }), []);
  assert.notDeepEqual(checkMetricsFiles({ metrics, snapshot: json, readme: readme.replace(START_MARKER, '') }), []);
  assert.throws(() => replaceMetricsBlock(readme + readme, block));
  assert.throws(() => replaceMetricsBlock('no markers', block));
  assert.equal(replaceMetricsBlock(readme, block), readme);
  assert.equal(replaceMetricsBlock(wrap('old'), block), readme);
});

test('real source changes invalidate both generated surfaces, including profile and locale distinctions', () => {
  const baseline = derivePublicMetrics(fixture);
  const snapshot = renderMetricsJson(baseline);
  const readme = wrap(renderMetricsBlock(baseline));
  const changes = [
    { panelsSource: fixture.panelsSource.replace("'b': { enabled: false }", "'b': { enabled: true }, c: { enabled: false }") },
    { panelsSource: fixture.panelsSource.replace("'b': { enabled: false }", "'b': { enabled: true }") },
    { toolCatalog: { ...fixture.toolCatalog, two: { category: 'Write', annotations: { readOnlyHint: true } } } },
    { localeFiles: [...fixture.localeFiles, 'it.json'] },
    { i18nSource: fixture.i18nSource.replace("'de'", "'de', 'cs'") },
    { workflowFiles: [...fixture.workflowFiles, 'another.yml'] },
    { curatedSource: "const CURATED_PANEL_IDS = ['a', 'b'] as const;" },
    { packageSource: JSON.stringify({ scripts: { ...JSON.parse(fixture.packageSource).scripts, 'test:another': 'npm run test:one' } }) },
  ];
  for (const input of changes) {
    const metrics = derivePublicMetrics({ ...fixture, ...input });
    assert.notEqual(renderMetricsJson(metrics), snapshot);
    assert.notEqual(renderMetricsBlock(metrics), renderMetricsBlock(baseline));
    assert.equal(checkMetricsFiles({ metrics, snapshot, readme }).length, 2);
  }
});

test('real checkout snapshot and README match canonical source inventory', () => {
  const metrics = derivePublicMetrics(readPublicMetricsInputs());
  const snapshot = readFileSync(new URL('../config/public-metrics.json', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.deepEqual(checkMetricsFiles({ metrics, snapshot, readme }), []);
  assert.ok(readme.includes('| `Cmd+' + String.fromCodePoint(92) + '` | Toggle sidebar |'));
});

test('all documented literal root test script names in README exist in package.json', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const documented = [...new Set(readme.match(/\btest:[A-Za-z0-9][A-Za-z0-9:_-]*/g) ?? [])];
  assert.ok(documented.length > 0, 'retain the documented suite entry points');
  assert.deepEqual(documented.filter(name => !Object.hasOwn(scripts, name)), []);
});

test('saved foundation counts match the current suite manifest and record only complete runs', () => {
  const root = new URL('../', import.meta.url);
  const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const manifest = validateManifest(scripts, fileURLToPath(root));
  const receipt = JSON.parse(readFileSync(new URL('config/foundation-test-counts.json', root), 'utf8'));
  const suites = manifest.map(({ name, files }, index) => {
    const { tests, suites: groups } = receipt.suites[index];
    assert.ok(Number.isSafeInteger(tests) && tests > 0);
    assert.ok(Number.isSafeInteger(groups) && groups >= 0);
    return { name, files: files.length, tests, suites: groups, pass: tests, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  });
  assert.deepEqual(receipt, { schemaVersion: 1, suites });
});

const inventoryLink = '[generated source inventory](../README.md#by-the-numbers)';

function publicDoc(name) {
  return readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
}

test('operator manual links catalog and MCP counts to canonical source inventory', () => {
  const manual = publicDoc('USER_MANUAL.md');
  assert.equal(manual.split(inventoryLink).length - 1, 2);
  assert.ok(manual.includes('[Full variant map-layer flags](../README.md#by-the-numbers)'));
  assert.doesNotMatch(manual, /full map catalog has \d+ flags|larger layer set/);
  assert.doesNotMatch(manual, /The source catalogs contain \d+ unique full entries/);
  assert.doesNotMatch(manual, /canonical registry has \d+ tools across \d+/);
  assert.doesNotMatch(manual, /direct access to every\s+feed/);
  assert.match(manual, /catalog sizes, not\s+counts of working feeds/);
  assert.match(manual, /default-enabled and default-disabled registry flags/);
  assert.match(manual, /Fresh Full content excludes the independent map/);
  assert.match(manual, /named commands, not executed test cases/);
  assert.match(manual, /read-only profile by default/);
});

test('marketing claims link canonical inventory with separate source-only scopes', () => {
  const claims = readFileSync(new URL('../marketing-site/CLAIMS.md', import.meta.url), 'utf8');
  assert.ok(claims.includes('[`config/public-metrics.json`](../config/public-metrics.json)'));
  assert.match(claims, /fresh Full content selection is separately generated and excludes the independent map/);
  assert.match(claims, /not an executed test count or a runtime acceptance claim/);
});

test('agent and pipeline docs link inventory without repeating mutable tool counts', () => {
  const agent = publicDoc('AGENT_ACCESS.md');
  const pipeline = publicDoc('MCP_PIPELINE.md');
  assert.ok(agent.includes(inventoryLink));
  assert.ok(pipeline.includes(inventoryLink));
  assert.doesNotMatch(agent, /registers only the \d+ tools/);
  assert.doesNotMatch(agent, /give one client the \d+ tools/);
  assert.doesNotMatch(pipeline, /MCP server \(\d+ tools across \d+ categories\)/);
  assert.match(agent, /\*\*read\*\* profile/);
});

test('community copy uses the canonical inventory rather than stale source counts', () => {
  const guide = publicDoc('COMMUNITY-PROMOTION-GUIDE.md');
  assert.ok(guide.includes(inventoryLink));
  assert.doesNotMatch(guide, /\b\d+\+ news feeds/);
  assert.doesNotMatch(guide, /Interactive Globe with \d+\+ Data Layers/);
  assert.doesNotMatch(guide, /Full UI in \d+ languages/);
  assert.doesNotMatch(guide, /^### 4\. \d+ Languages Support/m);
  assert.match(guide, /registered interface languages and locale-file inventory/);
});

const extraPanel = 'const FIXTURE_PANELS = { g: { enabled: true }, h: { enabled: true }, i: { enabled: false } };';
const derive = (variantSource, panelsSource = fixture.panelsSource) =>
  derivePublicMetrics({ ...fixture, variantSource, panelsSource });

test('a fifth registered panel catalog invalidates both generated inventories', () => {
  const baseline = derivePublicMetrics(fixture);
  const next = derive(registry(['full', 'tech', 'finance', 'happy', 'fixture']), fixture.panelsSource + '\n' + extraPanel);
  assert.equal(next.variants, 5);
  assert.deepEqual(next.panels.fixture, { catalog: 3, defaultEnabled: 2, defaultDisabled: 1 });
  assert.match(renderMetricsBlock(next), /Panel catalog variants \| 5 \|/);
  const block = renderMetricsBlock(next);
  assert.ok(block.includes('| Panel catalog inventory | 2 full / 2 tech / 1 finance / 1 happy / 3 fixture |'));
  assert.ok(block.includes('| Catalog enabled flags by variant | 1 full / 1 tech / 1 finance / 1 happy / 2 fixture |'));
  assert.ok(block.includes('| Catalog disabled flags by variant | 1 full / 1 tech / 0 finance / 0 happy / 1 fixture |'));
  const snapshot = renderMetricsJson(baseline);
  const readme = wrap(renderMetricsBlock(baseline));
  assert.equal(checkMetricsFiles({ metrics: next, snapshot, readme }).length, 2);
});

test('registry order determines the JSON and README order independently of catalog declaration order', () => {
  const order = ['tech', 'happy', 'full', 'finance'];
  const next = derive(registry(order));
  assert.deepEqual(Object.keys(JSON.parse(renderMetricsJson(next)).panels), order);
  const block = renderMetricsBlock(next);
  assert.ok(block.includes('| Panel catalog inventory | 2 tech / 1 happy / 2 full / 1 finance |'));
  assert.ok(block.includes('| Catalog enabled flags by variant | 1 tech / 1 happy / 1 full / 1 finance |'));
  assert.ok(block.includes('| Catalog disabled flags by variant | 1 tech / 0 happy / 1 full / 0 finance |'));
  const baseline = derivePublicMetrics(fixture);
  const snapshot = renderMetricsJson(baseline);
  const readme = wrap(renderMetricsBlock(baseline));
  assert.equal(checkMetricsFiles({ metrics: next, snapshot, readme }).length, 2);
});

test('requires exactly one SITE_VARIANTS declaration', () => {
  assert.throws(() => derive(''), /exactly one SITE_VARIANTS/);
  assert.throws(() => derive(fixture.variantSource + '\n' + fixture.variantSource), /exactly one SITE_VARIANTS/);
});

test('rejects malformed variant registries', () => {
  for (const source of [
    'const SITE_VARIANTS = new Set(names);',
    'const SITE_VARIANTS = new Map(["full", "tech", "finance", "happy"]);',
    'const SITE_VARIANTS = new Set(["full", "tech", "finance", "happy"], extra);',
  ]) assert.throws(() => derive(source), /SITE_VARIANTS must be a literal Set/);
});

test('rejects computed or malformed names in SITE_VARIANTS', () => {
  assert.throws(() => derive('const SITE_VARIANTS = new Set(["full", ...others]);'), /SITE_VARIANTS names/);
  assert.throws(() => derive(registry(['full', 'TECH', 'finance', 'happy'])), /SITE_VARIANTS names/);
});

test('rejects duplicate registrations before they collapse into a Set', () => {
  assert.throws(() => derive(registry(['full', 'full', 'tech', 'finance', 'happy'])), /SITE_VARIANTS names must be unique/);
});

test('requires full even when the remaining catalogs and registry agree', () => {
  const withoutFull = fixture.panelsSource.replace(/^const FULL_PANELS.*\n/, '').replace('= FULL_PANELS;', '= TECH_PANELS;');
  assert.throws(() => derive(registry(['tech', 'finance', 'happy']), withoutFull), /SITE_VARIANTS must include full/);
  assert.throws(() => derive(registry([])), /SITE_VARIANTS must include full/);
});

test('rejects an orphan panel catalog', () => {
  assert.throws(() => derive(fixture.variantSource, fixture.panelsSource + '\n' + extraPanel), /FIXTURE_PANELS/);
});

test('requires a matching catalog for every registration', () => {
  assert.throws(() => derive(registry(['full', 'tech', 'finance', 'happy', 'missing'])), /MISSING_PANELS/);
});
