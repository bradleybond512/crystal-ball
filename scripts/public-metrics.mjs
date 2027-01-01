import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMap, isSeq, parseDocument } from 'yaml';
import { rustKeySlots } from './rust-key-slots.mjs';
import { TOOL_CATALOG } from '../tools/mcp-server/tool-catalog.mjs';

export const START_MARKER = '<!-- BEGIN GENERATED PUBLIC METRICS -->';
export const END_MARKER = '<!-- END GENERATED PUBLIC METRICS -->';

function parseSource(name, input) {
  const parsed = ts.createSourceFile(name, input, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(parsed.parseDiagnostics.length, 0, `${name} must parse`);
  return parsed;
}

function variableDeclarations(source) {
  return source.statements.filter(statement => ts.isVariableStatement(statement))
    .flatMap(statement => [...statement.declarationList.declarations])
    .filter(declaration => ts.isIdentifier(declaration.name));
}

function uniqueDeclaration(source, name) {
  const declarations = variableDeclarations(source).filter(declaration => declaration.name.text === name);
  assert.equal(declarations.length, 1, `Expected exactly one ${name} declaration`);
  return declarations[0].initializer;
}

function staticProperties(object, label) {
  assert.ok(object && ts.isObjectLiteralExpression(object), `${label} must be an object literal`);
  const entries = new Map();
  for (const property of object.properties) {
    assert.ok(ts.isPropertyAssignment(property), `${label} entries must be explicit properties`);
    assert.ok(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name), `${label} names must be static`);
    const name = property.name.text;
    assert.ok(!entries.has(name), `${label} names must be unique: ${name}`);
    entries.set(name, property.initializer);
  }
  return entries;
}

function literalBoolean(node, label) {
  assert.ok(node && (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword),
    `${label} must be a literal boolean`);
  return node.kind === ts.SyntaxKind.TrueKeyword;
}

function readVariants(variantSource) {
  const value = uniqueDeclaration(parseSource('variant.ts', variantSource), 'SITE_VARIANTS');
  assert.ok(value && ts.isNewExpression(value) && ts.isIdentifier(value.expression)
    && value.expression.text === 'Set' && value.arguments?.length === 1
    && ts.isArrayLiteralExpression(value.arguments[0]), 'SITE_VARIANTS must be a literal Set');
  const variants = value.arguments[0].elements.map(element => {
    assert.ok(ts.isStringLiteral(element) && /^[a-z][a-z0-9_]*$/.test(element.text),
      'SITE_VARIANTS names must be static lowercase identifiers');
    return element.text;
  });
  assert.ok(variants.includes('full'), 'SITE_VARIANTS must include full');
  assert.equal(new Set(variants).size, variants.length, 'SITE_VARIANTS names must be unique');
  return variants;
}

export function derivePanelInventories(panelsSource, variantSource) {
  const source = parseSource('panels.ts', panelsSource);
  const variants = readVariants(variantSource);
  const catalogs = variableDeclarations(source)
    .map(declaration => declaration.name.text)
    .filter(name => name.endsWith('_PANELS') && name !== 'DEFAULT_PANELS');
  const expected = new Set(variants.map(variant => `${variant.toUpperCase()}_PANELS`));
  for (const name of catalogs) assert.ok(expected.has(name), `Unregistered panel catalog: ${name}`);
  let fullCatalogIds;
  const panels = Object.fromEntries(variants.map(variant => {
    const name = `${variant.toUpperCase()}_PANELS`;
    const entries = staticProperties(uniqueDeclaration(source, name), name);
    assert.ok(entries.size, `${name} must not be empty`);
    if (variant === 'full') fullCatalogIds = new Set(entries.keys());
    const enabled = [...entries.entries()].filter(([key, value]) => {
      const properties = staticProperties(value, `${name}.${key}`);
      return literalBoolean(properties.get('enabled'), `${name}.${key}.enabled`);
    }).length;
    return [variant, { catalog: entries.size, defaultEnabled: enabled, defaultDisabled: entries.size - enabled }];
  }));
  const layers = staticProperties(uniqueDeclaration(source, 'FULL_MAP_LAYERS'), 'FULL_MAP_LAYERS');
  assert.ok(layers.size, 'FULL_MAP_LAYERS must not be empty');
  for (const [key, value] of layers) literalBoolean(value, `FULL_MAP_LAYERS.${key}`);
  return { panels, fullMapLayers: layers.size, fullCatalogIds };
}

function deriveCuratedCount(curatedSource, fullCatalogIds) {
  const source = parseSource('curated-workspace.ts', curatedSource);
  const declaration = uniqueDeclaration(source, 'CURATED_PANEL_IDS');
  const array = declaration && ts.isAsExpression(declaration) ? declaration.expression : declaration;
  assert.ok(array && ts.isArrayLiteralExpression(array), 'CURATED_PANEL_IDS must be an array literal');
  const ids = array.elements.map(element => {
    assert.ok(ts.isStringLiteral(element), 'Curated content IDs must be literal');
    return element.text;
  });
  assert.ok(ids.length, 'CURATED_PANEL_IDS must not be empty');
  assert.equal(new Set(ids).size, ids.length, 'Curated content IDs must be unique');
  assert.ok(!ids.includes('map'), 'Curated content IDs must exclude the independently configured map');
  for (const id of ids) assert.ok(fullCatalogIds.has(id), `Curated content ID missing from Full catalog: ${id}`);
  return ids.length;
}

function deriveRootTestScriptDefinitions(packageSource) {
  const { scripts } = JSON.parse(packageSource);
  assert.ok(scripts && typeof scripts === 'object' && !Array.isArray(scripts), 'Root package scripts must be an object');
  const entries = Object.entries(scripts).filter(([name]) => name.startsWith('test:'));
  assert.ok(entries.length && entries.every(([name, command]) => name.length > 'test:'.length
    && typeof command === 'string' && command.trim().length > 0), 'Root test:* script definitions must be nonempty commands');
  return entries.length;
}

export function deriveMcpCounts(catalog) {
  const tools = Object.values(catalog);
  assert.ok(tools.length, 'Tool catalog must not be empty');
  assert.ok(tools.every(tool => typeof tool.annotations?.readOnlyHint === 'boolean'
    && typeof tool.category === 'string' && tool.category.length > 0), 'Tool classification must be explicit');
  const read = tools.filter(tool => tool.annotations.readOnlyHint).length;
  return { total: tools.length, read, analystAdditional: tools.length - read, categories: new Set(tools.map(tool => tool.category)).size };
}

function deriveLocaleCounts(i18nSource, localeFiles) {
  const source = parseSource('i18n.ts', i18nSource);
  const declaration = uniqueDeclaration(source, 'SUPPORTED_LANGUAGES');
  const array = declaration && ts.isAsExpression(declaration) ? declaration.expression : declaration;
  assert.ok(array && ts.isArrayLiteralExpression(array), 'SUPPORTED_LANGUAGES must be an array literal');
  const supported = array.elements.map(element => {
    assert.ok(ts.isStringLiteral(element), 'Language codes must be literal');
    return element.text;
  });
  assert.ok(supported.length, 'SUPPORTED_LANGUAGES must not be empty');
  assert.equal(new Set(supported).size, supported.length, 'Supported language codes must be unique');
  const files = new Set(localeFiles.filter(name => /^[\w-]+\.json$/.test(name)));
  for (const language of supported) assert.ok(files.has(`${language}.json`), `Missing locale for ${language}`);
  return { supportedCount: supported.length, fileCount: files.size };
}

function deriveOpenApiPairs(files) {
  const json = new Set(files.filter(name => name.endsWith('.openapi.json')).map(name => name.slice(0, -5)));
  const yaml = new Set(files.filter(name => name.endsWith('.openapi.yaml')).map(name => name.slice(0, -5)));
  assert.ok(json.size, 'OpenAPI inventory must not be empty');
  assert.deepEqual([...json].sort(), [...yaml].sort(), 'OpenAPI JSON/YAML inventories must match');
  return json.size;
}

const desktopTargets = new Set([
  'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc',
  'x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu',
]);

export function deriveDesktopTargets(workflow) {
  const document = parseDocument(workflow);
  assert.ok(!document.errors.length && !document.warnings.length, 'Invalid desktop workflow YAML');
  const matrix = document.getIn(['jobs', 'build-tauri', 'strategy', 'matrix']);
  assert.ok(isMap(matrix) && matrix.items.length === 1, 'Expected an include-only desktop matrix');
  const include = matrix.get('include');
  assert.ok(isSeq(include) && include.items.length, 'Expected a nonempty desktop target list');
  const targets = include.items.map(entry => {
    assert.ok(isMap(entry), 'Expected a desktop matrix entry');
    const target = entry.get('node_target');
    assert.ok(desktopTargets.has(target), 'Missing or unsupported desktop target');
    return target;
  });
  assert.equal(new Set(targets).size, targets.length, 'Duplicate desktop target');
  return targets;
}

function deriveDesktopFamilies(workflow) {
  return new Set(deriveDesktopTargets(workflow).map(target => target.slice(target.indexOf('-')))).size;
}

export function derivePublicMetrics(input) {
  const { panels, fullMapLayers, fullCatalogIds } = derivePanelInventories(input.panelsSource, input.variantSource);
  return {
    schemaVersion: 1, panels,
    freshFullContentPanels: deriveCuratedCount(input.curatedSource, fullCatalogIds),
    rootTestScriptDefinitions: deriveRootTestScriptDefinitions(input.packageSource),
    fullMapLayers,
    mcp: deriveMcpCounts(input.toolCatalog),
    locales: deriveLocaleCounts(input.i18nSource, input.localeFiles),
    keySlots: rustKeySlots(input.rustSource).length,
    openApiPairs: deriveOpenApiPairs(input.openApiFiles),
    ciWorkflowFiles: new Set(input.workflowFiles.filter(name => /\.ya?ml$/.test(name))).size,
    desktopBuildFamilies: deriveDesktopFamilies(input.buildWorkflowSource),
    variants: Object.keys(panels).length,
  };
}

const repoRoot = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, repoRoot), 'utf8');
const files = name => readdirSync(new URL(name, repoRoot), { withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => entry.name);

export function readPublicMetricsInputs() {
  return {
    panelsSource: read('src/config/panels.ts'),
    variantSource: read('src/config/variant.ts'),
    curatedSource: read('src/app/curated-workspace.ts'),
    packageSource: read('package.json'),
    i18nSource: read('src/services/i18n.ts'),
    localeFiles: files('src/locales/'),
    rustSource: read('src-tauri/src/main.rs'),
    toolCatalog: TOOL_CATALOG,
    openApiFiles: files('docs/api/'),
    workflowFiles: files('.github/workflows/'),
    buildWorkflowSource: read('.github/workflows/build-desktop.yml'),
  };
}

export function renderMetricsJson(metrics) {
  return `${JSON.stringify(metrics, null, 2)}\n`;
}

export function renderMetricsBlock(metrics) {
  const variants = Object.keys(metrics.panels);
  const catalogs = variants.map(name => `${metrics.panels[name].catalog} ${name}`).join(' / ');
  const enabled = variants.map(name => `${metrics.panels[name].defaultEnabled} ${name}`).join(' / ');
  const disabled = variants.map(name => `${metrics.panels[name].defaultDisabled} ${name}`).join(' / ');
  return [
    '| Metric | Value | Source |',
    '|--------|-------|--------|',
    `| Panel catalog inventory | ${catalogs} | Unique entries, including disabled, in \`src/config/panels.ts\` |`,
    `| Catalog enabled flags by variant | ${enabled} | Registry flags, not the curated first-run workspace or active panels |`,
    `| Catalog disabled flags by variant | ${disabled} | Registry flags, not experimental status or measured runtime availability |`,
    `| Fresh Full content selection | ${metrics.freshFullContentPanels} | Static first-run content IDs in \`CURATED_PANEL_IDS\`; excludes the independent map, not runtime or existing-profile counts |`,
    `| Root npm \`test:*\` script definitions | ${metrics.rootTestScriptDefinitions} | Named commands, including overlapping aliases, platform and update commands; not executed test cases |`,
    `| Full variant map-layer flags | ${metrics.fullMapLayers} | Non-mobile defaults, including disabled flags |`,
    `| Panel catalog variants | ${metrics.variants} | Configured panel catalogs |`,
    `| MCP tools | ${metrics.mcp.total} | \`tools/mcp-server/tool-catalog.mjs\` (${metrics.mcp.categories} categories) |`,
    `| MCP read-only tools | ${metrics.mcp.read} | Canonical read-only tool annotations |`,
    `| MCP non-read-only tools | ${metrics.mcp.analystAdditional} | Canonical non-read-only tool annotations |`,
    `| Supported secret keys | ${metrics.keySlots} | Declared slots in \`src-tauri/src/main.rs\` |`,
    `| Supported interface languages | ${metrics.locales.supportedCount} | Registered languages in \`src/services/i18n.ts\` |`,
    `| Locales | ${metrics.locales.fileCount} | JSON files in \`src/locales/\`; not all are registered |`,
    `| Generated OpenAPI specs | ${metrics.openApiPairs} | Matching JSON/YAML pairs in \`docs/api/\` |`,
    `| Desktop build families | ${metrics.desktopBuildFamilies} | Configured OS target families; not release or feature-parity evidence |`,
    `| CI/CD workflows | ${metrics.ciWorkflowFiles} | YAML workflow files in \`.github/workflows/\` |`,
  ].join('\n');
}

export function replaceMetricsBlock(readme, block) {
  const start = readme.split(START_MARKER);
  assert.equal(start.length, 2, 'README must contain exactly one metrics start marker');
  const end = start[1].split(END_MARKER);
  assert.equal(end.length, 2, 'README must contain exactly one metrics end marker after start marker');
  assert.ok(!start[0].includes(END_MARKER), 'README metrics markers must be in order');
  return `${start[0]}${START_MARKER}\n${block}\n${END_MARKER}${end[1]}`;
}

export function checkMetricsFiles({ metrics, snapshot, readme }) {
  const issues = [];
  if (snapshot !== renderMetricsJson(metrics)) issues.push('config/public-metrics.json is stale');
  try {
    if (replaceMetricsBlock(readme, renderMetricsBlock(metrics)) !== readme) issues.push('README metrics block is stale');
  } catch (error) {
    issues.push(error.message);
  }
  return issues;
}

export const publicMetricsPaths = {
  snapshot: fileURLToPath(new URL('config/public-metrics.json', repoRoot)),
  readme: fileURLToPath(new URL('README.md', repoRoot)),
};
