import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { extractDeclarations, scanRepository, reconcileInventory } from '../scripts/lint-stacking.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const cli = path.join(repoRoot, 'scripts/lint-stacking.mjs');

function fixture(t, files = { 'src/overlay.css': '.overlay { z-index: 42; }' }) {
  const root = mkdtempSync(path.join(tmpdir(), 'stacking-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  for (const [name, source] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), source);
  }
  return root;
}

function extract(source, file = 'src/overlay.ts') {
  const result = extractDeclarations(source, { path: file });
  assert.deepEqual(result.errors, [], 'valid syntax must extract without errors');
  return result.declarations;
}

function inventoryFor(scan) {
  return {
    version: 1,
    entries: scan.declarations.map(({ path, kind, anchor, expression, count, bindings }) => ({
      path, kind, anchor, expression, count, bindings,
      classification: kind === 'unsupported' ? 'unsupported' : 'dom',
      owner: 'Fixture overlay',
      context: 'Unknown parent stacking context',
      rationale: 'Reviewed fixture declaration',
      evidence: [{ path, anchor, fact: 'The declaration appears at this structural anchor' }],
    })),
  };
}

function writeInventory(root, inventory) {
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, 'scripts/stacking-inventory.json'), JSON.stringify(inventory));
}

function runCli(root, args = []) {
  return spawnSync(process.execPath, [cli, '--root', root, ...args], {
    cwd: repoRoot, encoding: 'utf8', timeout: 15000,
  });
}

function rejects(errors, message) {
  assert.ok(errors.length > 0, message);
  assert.ok(errors.every(error => typeof error === 'string' && error.trim()), 'diagnostics must be actionable strings');
}

test('CSS extraction preserves nested selectors, tokens, values and priority', () => {
  const rows = extract(':root { --z-modal: 1200; } @media (min-width: 1px) { .shell { .dialog { z-index: var(--z-modal) !important; } } }', 'src/a.css');
  assert.equal(rows.length, 2);
  const token = rows.find(row => row.kind === 'css-token');
  const overlay = rows.find(row => row.kind === 'css-z-index');
  assert.equal(token.expression, '1200');
  assert.match(overlay.anchor, /@media.*\.shell.*\.dialog/);
  assert.match(overlay.expression, /var\(--z-modal\).* !important/);
  assert.deepEqual(overlay.tokens, ['--z-modal']);
});

test('CSS property escapes are decoded without counting comments or quoted values', () => {
  const rows = extract(String.raw`.a { z-\69 ndex: -1; content: "z-index: 900"; } /* .b { z-index: 99; } */`, 'src/a.css');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'css-z-index');
  assert.equal(rows[0].expression, '-1');
});

test('CSS numeric zero, auto and calc expressions remain distinct declarations', () => {
  const rows = extract('.zero { z-index: 0; } .auto { z-index: auto; } .calc { z-index: calc(var(--z-modal) + 1); }', 'src/a.css');
  assert.deepEqual(rows.map(row => row.expression).sort(), ['0', 'auto', 'calc(var(--z-modal) + 1)'].sort());
});

for (const [label, source] of [
  ['object key', 'const overlay = { zIndex: 7 };'],
  ['quoted object key', 'const overlay = { "z-index": 7 };'],
  ['literal computed object key', 'const overlay = { ["zIndex"]: 7 };'],
  ['escaped property', String.raw`const overlay = { z\u0049ndex: 7 };`],
  ['dot assignment', 'overlay.style.zIndex = "7";'],
  ['literal bracket assignment', 'overlay.style["z-index"] = "7";'],
  ['setProperty', 'overlay.style.setProperty("z-index", "7");'],
  ['escaped setProperty', String.raw`overlay.style.setProperty("z-\u0069ndex", "7");`],
]) {
  test(`JavaScript recognizes ${label}`, () => {
    const rows = extract(source);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'js-z-index');
    assert.match(rows[0].expression, /7/);
    assert.equal(rows[0].count, 1);
  });
}

test('JSX style objects are inventoried', () => {
  const rows = extract('const Panel = () => <div style={{ zIndex: 4 }} />;', 'src/Panel.tsx');
  assert.equal(rows.length, 1);
  assert.match(rows[0].anchor, /Panel/);
});

test('comments and type-only zIndex members do not become declarations', () => {
  const rows = extract('interface Style { zIndex: number; } type Level = { "z-index": string }; // zIndex: 999\n/* el.style.zIndex = 333; */ const text = "z-index is a property";');
  assert.deepEqual(rows, []);
});

test('CSS strings and interpolated templates preserve stacking expressions', () => {
  const rows = extract('const styles = `.dialog { z-index: ${active ? 100 : 200}; }`; const plain = ".tip { z-index: 9; }";');
  assert.equal(rows.length, 2);
  assert.ok(rows.some(row => /active/.test(row.expression) && /100/.test(row.expression) && /200/.test(row.expression)));
  assert.ok(rows.some(row => row.expression === '9'));
});

test('HTML style attributes and style blocks are inventoried', () => {
  const rows = extract('<style>.dialog { z-index: 10; }</style><div style="position:fixed; z-index: 11"></div>', 'src/shell.html');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.expression).sort(), ['10', '11']);
});

test('local constant dependencies include initializer fingerprints', () => {
  const rows = extract('const BASE = 40; const LEVEL = BASE + 2; overlay.style.zIndex = String(LEVEL);');
  assert.equal(rows.length, 1);
  assert.ok(rows[0].bindings.some(binding => /LEVEL/.test(binding.name) && /BASE/.test(binding.expression)));
  assert.ok(rows[0].bindings.some(binding => /BASE/.test(binding.name) && /40/.test(binding.expression)));
});

test('same-named constants in different lexical scopes keep their own values', () => {
  const rows = extract('function first() { const LEVEL = 10; overlay.style.zIndex = String(LEVEL); } function second() { const LEVEL = 20; overlay.style.zIndex = String(LEVEL); }');
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].anchor, rows[1].anchor);
  for (const [name, value] of [['first', '10'], ['second', '20']]) {
    const row = rows.find(row => row.anchor.includes(name));
    assert.ok(row.bindings.some(binding => binding.expression === value));
  }
});

test('line shifts and comments preserve declaration identity', t => {
  const root = fixture(t);
  const before = scanRepository(root);
  writeFileSync(path.join(root, 'src/overlay.css'), '\n/* explanatory comment */\n.overlay { z-index: 42; }');
  const after = scanRepository(root);
  assert.notEqual(after.declarations[0].line, before.declarations[0].line);
  assert.deepEqual(reconcileInventory(after, inventoryFor(before), { root }), []);
});

test('exact inventory accepts reviewed declarations', t => {
  const root = fixture(t);
  const scan = scanRepository(root);
  assert.deepEqual(scan.errors, []);
  assert.deepEqual(reconcileInventory(scan, inventoryFor(scan), { root }), []);
});

for (const [label, before, after] of [
  ['same-count replacement', '.a { z-index: 1; }', '.a { z-index: 2; }'],
  ['selector replacement', '.a { z-index: 1; }', '.b { z-index: 1; }'],
  ['priority change', '.a { z-index: 1; }', '.a { z-index: 1 !important; }'],
  ['nested context change', '@media print { .a { z-index: 1; } }', '@media screen { .a { z-index: 1; } }'],
  ['duplicate addition', '.a { z-index: 1; }', '.a { z-index: 1; z-index: 1; }'],
  ['duplicate removal', '.a { z-index: 1; z-index: 1; }', '.a { z-index: 1; }'],
  ['stale allowance', '.a { z-index: 1; }', '.a { color: red; }'],
]) {
  test(`inventory rejects ${label}`, t => {
    const root = fixture(t, { 'src/a.css': before });
    const inventory = inventoryFor(scanRepository(root));
    writeFileSync(path.join(root, 'src/a.css'), after);
    rejects(reconcileInventory(scanRepository(root), inventory, { root }), label);
  });
}

for (const [label, before, after] of [
  ['changed conditional branch', 'el.style.zIndex = ready ? "4" : "5";', 'el.style.zIndex = ready ? "4" : "6";'],
  ['changed constant initializer', 'const LEVEL = 40; el.style.zIndex = String(LEVEL);', 'const LEVEL = 41; el.style.zIndex = String(LEVEL);'],
  ['changed transitive initializer', 'const BASE = 40; const LEVEL = BASE + 2; el.style.zIndex = String(LEVEL);', 'const BASE = 41; const LEVEL = BASE + 2; el.style.zIndex = String(LEVEL);'],
  ['changed setProperty priority', 'el.style.setProperty("z-index", "4");', 'el.style.setProperty("z-index", "4", "important");'],
  ['changed literal contents', 'el.style.zIndex = "1 2";', 'el.style.zIndex = "12";'],
  ['changed template branch', 'const css = `.a { z-index: ${ready ? 4 : 5}; }`;', 'const css = `.a { z-index: ${ready ? 4 : 6}; }`;'],
]) {
  test(`inventory rejects ${label}`, t => {
    const root = fixture(t, { 'src/a.ts': before });
    const inventory = inventoryFor(scanRepository(root));
    writeFileSync(path.join(root, 'src/a.ts'), after);
    rejects(reconcileInventory(scanRepository(root), inventory, { root }), label);
  });
}

test('repeated identical declarations carry exact multiplicity', () => {
  const rows = extract('.a { z-index: 1; z-index: 1; }', 'src/a.css');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 2);
});

for (const [label, mutate] of [
  ['missing version', inventory => { delete inventory.version; }],
  ['unknown version', inventory => { inventory.version = 2; }],
  ['non-array entries', inventory => { inventory.entries = {}; }],
  ['duplicate entries', inventory => { inventory.entries.push(structuredClone(inventory.entries[0])); }],
  ['zero count', inventory => { inventory.entries[0].count = 0; }],
  ['fractional count', inventory => { inventory.entries[0].count = 1.5; }],
  ['unknown classification', inventory => { inventory.entries[0].classification = 'skip'; }],
  ['empty owner', inventory => { inventory.entries[0].owner = ''; }],
  ['missing context', inventory => { delete inventory.entries[0].context; }],
  ['missing rationale', inventory => { delete inventory.entries[0].rationale; }],
  ['missing evidence', inventory => { inventory.entries[0].evidence = []; }],
  ['missing evidence file', inventory => { inventory.entries[0].evidence[0].path = 'src/missing.ts'; }],
  ['missing evidence anchor', inventory => { inventory.entries[0].evidence[0].anchor = 'nonexistent-anchor'; }],
  ['outside evidence path', inventory => { inventory.entries[0].evidence[0].path = '../outside.ts'; }],
  ['outside declaration path', inventory => { inventory.entries[0].path = '../outside.ts'; }],
  ['invalid bindings', inventory => { inventory.entries[0].bindings = [{ name: 'LEVEL' }]; }],
]) {
  test(`inventory fails closed on ${label}`, t => {
    const root = fixture(t);
    const scan = scanRepository(root);
    const inventory = inventoryFor(scan);
    mutate(inventory);
    rejects(reconcileInventory(scan, inventory, { root }), label);
  });
}

test('non-dom classification cannot waive another declaration', t => {
  const root = fixture(t, { 'src/lens.ts': 'const metadata = { zIndex: 4 };' });
  const inventory = inventoryFor(scanRepository(root));
  inventory.entries[0].classification = 'non-dom';
  assert.deepEqual(reconcileInventory(scanRepository(root), inventory, { root }), []);
  writeFileSync(path.join(root, 'src/lens.ts'), 'const metadata = { zIndex: 4 }; overlay.style.zIndex = "5";');
  rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'non-dom waiver must be declaration-scoped');
});

test('overlay token references require inventoried definitions', t => {
  const root = fixture(t, { 'src/a.css': '.a { z-index: var(--z-missing); }' });
  const scan = scanRepository(root);
  rejects(reconcileInventory(scan, inventoryFor(scan), { root }), 'undefined overlay token');
});

test('overlay token definitions and references reconcile together', t => {
  const root = fixture(t, { 'src/a.css': ':root { --z-modal: 100; } .a { z-index: var(--z-modal); }' });
  const scan = scanRepository(root);
  assert.deepEqual(reconcileInventory(scan, inventoryFor(scan), { root }), []);
  writeFileSync(path.join(root, 'src/a.css'), ':root { --z-modal: 101; } .a { z-index: var(--z-modal); }');
  rejects(reconcileInventory(scanRepository(root), inventoryFor(scan), { root }), 'definition changes require review');
});

test('unsupported recognizable syntax cannot silently pass an empty inventory', t => {
  const root = fixture(t, { 'src/a.ts': 'const styles = { get zIndex() { return 99; } };' });
  const scan = scanRepository(root);
  assert.ok(scan.errors.length || scan.declarations.some(row => row.kind === 'unsupported'));
  rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'getter must fail closed');
});

for (const [file, source] of [
  ['src/a.ts', 'const style = { zIndex: ;'],
  ['src/a.css', '.a { z-index: 7;'],
]) {
  test(`malformed ${path.extname(file)} source fails closed`, t => {
    const root = fixture(t, { [file]: source });
    const scan = scanRepository(root);
    assert.ok(scan.errors.length > 0);
    rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'parse errors must survive reconciliation');
  });
}

test('repository traversal is sorted and excludes tests and declarations', t => {
  const root = fixture(t, {
    'src/z.ts': 'el.style.zIndex = "2";',
    'src/a.css': '.a { z-index: 1; }',
    'src/types.d.ts': 'interface Style { zIndex: number; }',
    'src/a.test.ts': 'el.style.zIndex = "999";',
    'src/__tests__/b.ts': 'el.style.zIndex = "998";',
  });
  const scan = scanRepository(root);
  assert.deepEqual(scan.errors, []);
  assert.deepEqual(scan.declarations.map(row => row.path), ['src/a.css', 'src/z.ts']);
});

test('source symlinks outside the repository fail closed', t => {
  const root = fixture(t, {});
  const outside = fixture(t, { 'outside.css': '.a { z-index: 900; }' });
  symlinkSync(path.join(outside, 'outside.css'), path.join(root, 'src/escape.css'));
  const scan = scanRepository(root);
  assert.ok(scan.errors.length > 0, 'external symlink must not be read or silently skipped');
});

test('CLI succeeds read-only with a valid inventory', t => {
  const root = fixture(t);
  writeInventory(root, inventoryFor(scanRepository(root)));
  const before = readFileSync(path.join(root, 'scripts/stacking-inventory.json'), 'utf8');
  const result = runCli(root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1/);
  assert.equal(readFileSync(path.join(root, 'scripts/stacking-inventory.json'), 'utf8'), before);
  assert.deepEqual(readdirSync(path.join(root, 'scripts')), ['stacking-inventory.json']);
});

test('CLI diagnostics are deterministic for identical invalid input', t => {
  const root = fixture(t, { 'src/z.css': '.z { z-index: 2; }', 'src/a.css': '.a { z-index: 1; }' });
  writeInventory(root, { version: 1, entries: [] });
  const first = runCli(root);
  const second = runCli(root);
  assert.notEqual(first.status, 0);
  assert.equal(second.status, first.status);
  assert.equal(second.stderr, first.stderr);
  assert.equal(second.stdout, first.stdout);
  assert.match(first.stdout + first.stderr, /src\/a\.css/);
  assert.match(first.stdout + first.stderr, /src\/z\.css/);
});

for (const [label, inventory] of [['missing', undefined], ['invalid JSON', '{'], ['null', 'null']]) {
  test(`CLI rejects ${label} inventory`, t => {
    const root = fixture(t);
    if (inventory !== undefined) {
      mkdirSync(path.join(root, 'scripts'));
      writeFileSync(path.join(root, 'scripts/stacking-inventory.json'), inventory);
    }
    const result = runCli(root);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /inventory|JSON|schema/i);
  });
}

test('CLI refuses update, unknown flags and outside inventory paths', t => {
  const root = fixture(t);
  writeInventory(root, inventoryFor(scanRepository(root)));
  for (const args of [['--update'], ['--unknown'], ['--inventory', '../outside.json'], ['--inventory']]) {
    const result = runCli(root, args);
    assert.notEqual(result.status, 0, JSON.stringify(args));
    assert.ok((result.stdout + result.stderr).trim());
  }
});

test('strict lint and static-lint enforce stacking without removing existing gates', () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['lint:stacking'], 'node scripts/lint-stacking.mjs');
  assert.equal(pkg.scripts['test:stacking'], 'node --test tests/lint-stacking.test.mjs');
  for (const gate of ['conflicts', 'json', 'yaml', 'shell', 'md', 'colors', 'stacking']) {
    assert.ok(pkg.scripts['lint:strict'].split(' && ').includes(`npm run lint:${gate}`));
  }
  const workflow = readFileSync(path.join(repoRoot, '.github/workflows/lint.yml'), 'utf8');
  assert.match(workflow, /\n  pull_request:/);
  assert.match(workflow, /\n  merge_group:/);
  assert.match(workflow, /static-lint:[\s\S]*- run: npm run test:stacking\s+- run: npm run lint:stacking/);
  for (const gate of ['conflicts', 'json', 'yaml', 'shell', 'colors']) {
    assert.ok(workflow.includes(`- run: npm run lint:${gate}`));
  }
  const overrides = JSON.parse(readFileSync(path.join(repoRoot, 'scripts/targeted-tests-overrides.json'), 'utf8'));
  for (const file of ['scripts/lint-stacking.mjs', 'scripts/stacking-inventory.json', 'tests/lint-stacking.test.mjs', '.github/workflows/lint.yml']) {
    assert.ok(overrides[file]?.includes('test:stacking'), file);
  }
});

test('null and non-object inventory inputs produce diagnostics rather than exceptions', t => {
  const root = fixture(t);
  const scan = scanRepository(root);
  for (const inventory of [null, [], 'inventory', 1, true]) {
    rejects(reconcileInventory(scan, inventory, { root }), 'invalid root schema');
  }
});

test('an unsupported allowance covers only its exact fingerprint', t => {
  const root = fixture(t, { 'src/a.ts': 'const styles = { get zIndex() { return 99; } };' });
  const scan = scanRepository(root);
  assert.ok(scan.declarations.some(row => row.kind === 'unsupported'));
  const inventory = inventoryFor(scan);
  assert.deepEqual(reconcileInventory(scan, inventory, { root }), []);
  writeFileSync(path.join(root, 'src/a.ts'), 'const styles = { get zIndex() { return 100; } };');
  rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'changed unsupported getter');
});

test('comments in HTML do not create stacking declarations', () => {
  assert.deepEqual(extract('<!-- <div style="z-index: 99"></div><style>.x { z-index: 98; }</style> --><p>content</p>', 'src/a.html'), []);
});

test('all supported source extensions are scanned', t => {
  const sources = Object.fromEntries(['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx'].map(extension => [`src/a.${extension}`, 'const a = { zIndex: 5 };']));
  const root = fixture(t, sources);
  const scan = scanRepository(root);
  assert.deepEqual(scan.errors, []);
  assert.equal(scan.declarations.length, Object.keys(sources).length);
});

test('a source tree that is missing or not a directory fails closed', t => {
  const root = fixture(t, {});
  rmSync(path.join(root, 'src'), { recursive: true });
  assert.ok(scanRepository(root).errors.length > 0);
  writeFileSync(path.join(root, 'src'), 'not a source directory');
  assert.ok(scanRepository(root).errors.length > 0);
});

test('CSS interpolation dependencies cannot hide changed constants', t => {
  const root = fixture(t, { 'src/a.ts': 'const LEVEL = 50; const css = `.a { z-index: ${LEVEL}; }`;' });
  const before = scanRepository(root);
  assert.ok(before.declarations[0].bindings.some(binding => /LEVEL/.test(binding.name) && binding.expression === '50'));
  const inventory = inventoryFor(before);
  assert.deepEqual(reconcileInventory(before, inventory, { root }), []);
  writeFileSync(path.join(root, 'src/a.ts'), 'const LEVEL = 51; const css = `.a { z-index: ${LEVEL}; }`;');
  rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'template constant initializer changed');
});

test('evidence symlinks cannot escape the repository', t => {
  const root = fixture(t);
  const outside = fixture(t, { 'evidence.md': 'outside evidence' });
  symlinkSync(path.join(outside, 'evidence.md'), path.join(root, 'evidence.md'));
  const scan = scanRepository(root);
  const inventory = inventoryFor(scan);
  inventory.entries[0].evidence = [{ path: 'evidence.md', anchor: 'file', fact: 'Outside file must be rejected' }];
  rejects(reconcileInventory(scan, inventory, { root }), 'symlink evidence must be rejected');
});

test('CLI refuses an inventory symlink outside the repository', t => {
  const root = fixture(t);
  const outside = fixture(t, {});
  writeInventory(outside, inventoryFor(scanRepository(root)));
  mkdirSync(path.join(root, 'scripts'));
  symlinkSync(path.join(outside, 'scripts/stacking-inventory.json'), path.join(root, 'scripts/stacking-inventory.json'));
  const result = runCli(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symlink|unsafe|outside/i);
});

test('unresolved and circular required constants fail closed', t => {
  for (const source of [
    'el.style.zIndex = String(MISSING_LEVEL);',
    'const LEVEL = OTHER; const OTHER = LEVEL; el.style.zIndex = String(LEVEL);',
  ]) {
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.ok(scan.errors.length > 0);
    rejects(reconcileInventory(scan, inventoryFor(scan), { root }), 'invalid constant dependency');
  }
});

test('source scanning never executes source code or resolves external imports', t => {
  const root = fixture(t, { 'src/a.ts': 'import LEVEL from "../../../not-a-real-file.js"; throw new Error("must not execute"); el.style.zIndex = String(LEVEL);' });
  const scan = scanRepository(root);
  assert.deepEqual(scan.errors, []);
  assert.equal(scan.declarations.length, 1);
  assert.match(scan.declarations[0].expression, /LEVEL/);
});

test('stale expression is rejected even when its structural anchor still exists', t => {
  const root = fixture(t, { 'src/a.css': '.a { z-index: 1; z-index: 2; }' });
  const inventory = inventoryFor(scanRepository(root));
  writeFileSync(path.join(root, 'src/a.css'), '.a { z-index: 2; }');
  rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'removed expression must be stale independently of evidence validation');
});

test('CSS string concatenation fingerprints local constant dependencies', t => {
  const root = fixture(t, { 'src/a.ts': 'const LEVEL = 5; const css = "z-index:" + LEVEL + ";";' });
  const before = scanRepository(root);
  assert.deepEqual(before.errors, []);
  assert.equal(before.declarations.length, 1);
  assert.ok(before.declarations[0].bindings.some(binding => /LEVEL/.test(binding.name) && binding.expression === '5'));
  const inventory = inventoryFor(before);
  assert.deepEqual(reconcileInventory(before, inventory, { root }), []);
  writeFileSync(path.join(root, 'src/a.ts'), 'const LEVEL = 6; const css = "z-index:" + LEVEL + ";";');
  rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'concatenated level changed');
});

test('unrelated CSS template interpolation does not alter stacking identity', t => {
  const root = fixture(t, { 'src/a.ts': 'const COLOR = "red"; const LEVEL = 5; const css = `.a { color: ${COLOR}; z-index: ${LEVEL}; }`;' });
  const before = scanRepository(root);
  assert.deepEqual(before.errors, []);
  assert.equal(before.declarations.length, 1);
  assert.ok(before.declarations[0].bindings.some(binding => /LEVEL/.test(binding.name)));
  assert.ok(before.declarations[0].bindings.every(binding => !/COLOR/.test(binding.name)));
  writeFileSync(path.join(root, 'src/a.ts'), 'const COLOR = "blue"; const LEVEL = 5; const css = `.a { color: ${COLOR}; z-index: ${LEVEL}; }`;');
  assert.deepEqual(reconcileInventory(scanRepository(root), inventoryFor(before), { root }), []);
});

test('array-joined style changes preserve unrelated stacking identity', t => {
  const root = fixture(t, { 'src/a.ts': 'const css = ["color:red", "z-index:5"].join(";");' });
  const before = scanRepository(root);
  assert.deepEqual(before.errors, []);
  assert.equal(before.declarations.length, 1);
  writeFileSync(path.join(root, 'src/a.ts'), 'const css = ["color:blue", "z-index:5"].join(";");');
  assert.deepEqual(reconcileInventory(scanRepository(root), inventoryFor(before), { root }), []);
});

test('unquoted HTML style attributes cannot silently escape inventory', t => {
  const root = fixture(t, { 'src/a.html': '<div style=z-index:7></div>' });
  const scan = scanRepository(root);
  assert.ok(scan.declarations.length > 0 || scan.errors.length > 0, 'unquoted style requires extraction or explicit unsupported diagnostics');
  rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'unquoted style is not an empty source');
});

test('unterminated HTML style blocks fail closed', t => {
  const root = fixture(t, { 'src/a.html': '<style>.a { z-index: 7; }' });
  const scan = scanRepository(root);
  assert.ok(scan.errors.length > 0 || scan.declarations.length > 0, 'incomplete style block cannot disappear');
  rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'unterminated style block');
});

test('existing evidence outside the repository remains forbidden', t => {
  const root = fixture(t);
  const outside = fixture(t, { 'evidence.md': 'outside evidence' });
  const scan = scanRepository(root);
  const inventory = inventoryFor(scan);
  inventory.entries[0].evidence = [{ path: path.relative(root, path.join(outside, 'evidence.md')), anchor: 'file', fact: 'Existing outside evidence must be rejected' }];
  rejects(reconcileInventory(scan, inventory, { root }), 'existing outside evidence');
});

test('CLI rejects an existing valid inventory outside the repository', t => {
  const root = fixture(t);
  const outside = fixture(t, {});
  writeInventory(outside, inventoryFor(scanRepository(root)));
  const result = runCli(root, ['--inventory', path.relative(root, path.join(outside, 'scripts/stacking-inventory.json'))]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unsafe|outside|path/i);
});

for (const property of ['z&#45;index', '&#122;-index', 'z&#x2d;index']) {
  for (const file of ['src/a.html', 'src/a.ts']) {
    test(`HTML entity property ${property} in ${path.extname(file)} cannot escape inventory`, t => {
      const markup = `<div style="${property}:9"></div>`;
      const source = file.endsWith('.html') ? markup : `const template = ${JSON.stringify(markup)};`;
      const root = fixture(t, { [file]: source });
      const scan = scanRepository(root);
      assert.ok(scan.declarations.length > 0 || scan.errors.length > 0, 'browser-active entity property cannot disappear');
      rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'entity-encoded stacking declaration');
    });
  }
}

test('named HTML entities in interpolated templates cannot escape inventory', t => {
  const root = fixture(t, { 'src/a.ts': 'const template = `<div style="z&hyphen;index:9">${body}</div>`;' });
  const scan = scanRepository(root);
  assert.ok(scan.declarations.length > 0 || scan.errors.length > 0, 'named entity template requires explicit extraction or unsupported handling');
  rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'interpolated entity-encoded stacking declaration');
});

for (const [label, source] of [
  ['literal', 'const css = \'.dialog::before { content: "<span>"; z-index:9; }\';'],
  ['template', 'const css = `.dialog::before { content: "<span>"; color: ${color}; z-index:9; }`;'],
]) {
  test(`CSS ${label} containing quoted markup retains its stacking declaration`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.declarations.length, 1);
    assert.equal(scan.declarations[0].kind, 'css-z-index');
    assert.equal(scan.declarations[0].expression, '9');
    rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'CSS quoted markup cannot hide stacking');
  });
}

for (const [label, source, changed] of [
  ['prefix increment', '++el.style.zIndex;', '--el.style.zIndex;'],
  ['postfix increment', 'el.style["z-index"]++;', 'el.style["z-index"]--;'],
  ['prefix decrement', '--el.style["z-index"];', '++el.style["z-index"];'],
  ['postfix decrement', 'el.style.zIndex--;', 'el.style.zIndex++;'],
]) {
  test(`stacking ${label} requires an exact unsupported allowance`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.declarations.length, 1);
    assert.equal(scan.declarations[0].kind, 'unsupported');
    assert.match(scan.declarations[0].expression, /\+\+|--/);
    rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'stacking update requires review');
    const inventory = inventoryFor(scan);
    assert.deepEqual(reconcileInventory(scan, inventory, { root }), []);
    writeFileSync(path.join(root, 'src/a.ts'), changed);
    rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'changed update operator requires review');
  });
}

test('runtime class heritage expressions retain stacking object properties', t => {
  const root = fixture(t, { 'src/a.ts': 'class A extends Base({ zIndex: 5 }) {}' });
  const scan = scanRepository(root);
  assert.deepEqual(scan.errors, []);
  assert.equal(scan.declarations.length, 1);
  assert.equal(scan.declarations[0].kind, 'js-z-index');
  assert.equal(scan.declarations[0].expression, '5');
  rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'runtime heritage declaration requires review');
});

test('type-only class and interface heritage do not create stacking declarations', () => {
  const source = 'interface I extends Base<{ zIndex: 5 }> {} class A implements Base<{ zIndex: 6 }> {} class B extends Base<{ zIndex: 7 }> {}';
  assert.deepEqual(extract(source), []);
});

for (const [label, source] of [
  ['literal', `const html = "It's <div style='z-index:9'></div>";`],
  ['template', "const html = `It's <div style='z-index:9'>${body}</div>`;"],
]) {
  test(`HTML ${label} preceded by an apostrophe cannot hide stacking`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.ok(scan.declarations.length > 0 || scan.errors.length > 0, 'apostrophe-prefixed HTML requires extraction or explicit unsupported handling');
    rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'apostrophe-prefixed HTML stacking requires review');
    if (scan.errors.length === 0) {
      const inventory = inventoryFor(scan);
      assert.deepEqual(reconcileInventory(scan, inventory, { root }), []);
      writeFileSync(path.join(root, 'src/a.ts'), source.replace('z-index:9', 'z-index:10'));
      rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'changed HTML fallback fingerprint requires review');
    }
  });
}

const recognitionWrappers = [
  ['parentheses', value => `(${value})`],
  ['as', value => `(${value} as any)`],
  ['angle assertion', value => `(<any>${value})`],
  ['non-null', value => `${value}!`],
  ['satisfies', value => `(${value} satisfies any)`],
  ['nested', value => `((<any>(${value} as any))! satisfies any)`],
];
const wrappedOperations = [
  ['assignment', target => `${target} = 9;`, 'js-z-index'],
  ['compound assignment', target => `${target} += 9;`, 'unsupported'],
  ['logical and assignment', target => `${target} &&= 9;`, 'unsupported'],
  ['logical or assignment', target => `${target} ||= 9;`, 'unsupported'],
  ['nullish assignment', target => `${target} ??= 9;`, 'unsupported'],
  ['prefix increment', target => `++${target};`, 'unsupported'],
  ['postfix increment', target => `${target}++;`, 'unsupported'],
  ['prefix decrement', target => `--${target};`, 'unsupported'],
  ['postfix decrement', target => `${target}--;`, 'unsupported'],
];

for (const [wrapperName, wrap] of recognitionWrappers) {
  for (const [accessName, access] of [['dot', 'overlay.style.zIndex'], ['bracket', 'overlay.style["z-index"]']]) {
    for (const [operationName, operation, kind] of wrappedOperations) {
      test(`wrapper revision ${wrapperName} ${accessName} ${operationName}`, t => {
        const source = operation(wrap(access));
        const root = fixture(t, { 'src/a.ts': source });
        const scan = scanRepository(root);
        assert.deepEqual(scan.errors, []);
        assert.equal(scan.declarations.length, 1, source);
        assert.equal(scan.declarations[0].kind, kind);
        rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'wrapped operation requires ownership');
        assert.deepEqual(reconcileInventory(scan, inventoryFor(scan), { root }), []);
        if (kind === 'unsupported') {
          assert.match(scan.declarations[0].expression, /overlay\.style/);
          assert.match(scan.declarations[0].expression, /\+\+|--|\+=|&&=|\|\|=|\?\?=/);
          if (wrapperName === 'as' || wrapperName === 'nested') assert.match(scan.declarations[0].expression, /\bas\b/);
          if (wrapperName === 'satisfies' || wrapperName === 'nested') assert.match(scan.declarations[0].expression, /\bsatisfies\b/);
        } else assert.equal(scan.declarations[0].expression, '9');
      });
    }
  }
  for (const [context, source] of [
    ['computed object key', `const style = { [${wrap('"zIndex"')}]: 9 };`],
    ['computed assignment key', `overlay.style[${wrap('"z-index"')}] = 9;`],
    ['setProperty callee', `${wrap('overlay.style.setProperty')}("z-index", "9");`],
    ['setProperty property argument', `overlay.style.setProperty(${wrap('"z-index"')}, "9");`],
    ['computed setProperty callee key', `overlay.style[${wrap('"setProperty"')}]("z-index", "9");`],
  ]) {
    test(`wrapper revision ${wrapperName} ${context}`, t => {
      const root = fixture(t, { 'src/a.ts': source });
      const scan = scanRepository(root);
      assert.deepEqual(scan.errors, []);
      assert.equal(scan.declarations.length, 1, source);
      assert.equal(scan.declarations[0].kind, 'js-z-index');
      assert.match(scan.declarations[0].expression, /9/);
      rejects(reconcileInventory(scan, { version: 1, entries: [] }, { root }), 'wrapped static name requires ownership');
      assert.deepEqual(reconcileInventory(scan, inventoryFor(scan), { root }), []);
    });
  }
}

for (const [context, operation] of [
  ['assignment', '((overlay.style.zIndex as any)!) = LEVEL;'],
  ['compound', '((overlay.style.zIndex as any)!) += LEVEL;'],
  ['call', '(overlay.style.setProperty as any)(("z-index" satisfies string), String(LEVEL));'],
]) {
  test(`wrapper revision ${context} preserves dependencies and ignores line shifts`, t => {
    const source = `const BASE = 8; const LEVEL = BASE + 1; ${operation}`;
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.declarations.length, 1);
    assert.ok(scan.declarations[0].bindings.some(binding => /BASE/.test(binding.name) && binding.expression === '8'));
    assert.ok(scan.declarations[0].bindings.some(binding => /LEVEL/.test(binding.name) && /BASE/.test(binding.expression)));
    const inventory = inventoryFor(scan);
    writeFileSync(path.join(root, 'src/a.ts'), `\n// explanation\n${source}`);
    assert.deepEqual(reconcileInventory(scanRepository(root), inventory, { root }), []);
    writeFileSync(path.join(root, 'src/a.ts'), source.replace('BASE = 8', 'BASE = 9'));
    rejects(reconcileInventory(scanRepository(root), inventory, { root }), 'wrapped dependency change');
  });
}

test('wrapper revision keeps target spelling and unsupported operation identity', t => {
  for (const [before, after] of [
    ['(overlay.style.zIndex as any) = 9;', '(overlay.style.zIndex satisfies any) = 9;'],
    ['(overlay.style.zIndex as any) += 9;', '(overlay.style.zIndex as any) ||= 9;'],
    ['(overlay.style.zIndex as any)++;', '++(overlay.style.zIndex as any);'],
    ['(overlay.style.zIndex as any)++;', '(other.style.zIndex as any)++;'],
  ]) {
    const root = fixture(t, { 'src/a.ts': before });
    const scan = scanRepository(root);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.declarations.length, 1);
    writeFileSync(path.join(root, 'src/a.ts'), after);
    rejects(reconcileInventory(scanRepository(root), inventoryFor(scan), { root }), 'operation or original target changed');
  }
});

for (const [wrapperName, wrap] of recognitionWrappers) {
  test(`wrapper revision ${wrapperName} does not turn reads or nonstacking writes into declarations`, () => {
    const source = `const read = ${wrap('overlay.style.zIndex')}; ${wrap('overlay.style.opacity')} = 9; ${wrap('overlay.style.opacity')}++; // (overlay.style.zIndex) = 20;\n const example = "(overlay.style.zIndex as any)++";`;
    assert.deepEqual(extract(source), []);
  });
}

test('wrapper revision preserves type-only exclusions', () => {
  const source = 'type Shape = { zIndex: number }; interface Style { zIndex: number; } const value = data as { zIndex: number }; const other = data satisfies { zIndex: number };';
  assert.deepEqual(extract(source), []);
});

test('wrapper revision does not treat calls, conditionals or comma expressions as transparent names', () => {
  for (const source of [
    'overlay.style[(choose("z-index"))] = 9;',
    'overlay.style[(ready ? "z-index" : "opacity")] = 9;',
    'overlay.style[(sideEffect(), "z-index")] = 9;',
    'const KEY = "z-index"; overlay.style[KEY] = 9;',
  ]) {
    const rows = extract(source);
    assert.ok(rows.every(row => row.kind === 'unsupported'), source);
  }
});

for (const [wrapperName, wrap] of recognitionWrappers.filter(([name]) => name !== 'angle assertion' && name !== 'nested')) {
  test(`wrapper revision ${wrapperName} remains valid in TSX`, () => {
    const rows = extract(`${wrap('overlay.style.zIndex')} = 9; const panel = <div />;`, 'src/a.tsx');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'js-z-index');
  });
}

test('wrapper revision TSX angle assertion ambiguity fails closed', () => {
  const result = extractDeclarations('(<any>overlay.style.zIndex) = 9;', { path: 'src/a.tsx' });
  assert.ok(result.errors.length > 0);
});

for (const source of ['(overlay.style.zIndex as) = 9;', '(<any>overlay.style.zIndex = 9;', '(overlay.style.zIndex satisfies)++;']) {
  test(`wrapper revision malformed expression fails closed: ${source}`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const scan = scanRepository(root);
    assert.ok(scan.errors.length > 0);
    rejects(reconcileInventory(scan, inventoryFor(scan), { root }), 'malformed wrapper syntax');
  });
}

for (const [context, before, after] of [
  ['computed object key', 'const style = { ["zIndex"]: 9 };', 'const style = { [("zIndex" as string)]: 9 };'],
  ['setProperty name argument', 'overlay.style.setProperty("z-index", "9");', 'overlay.style.setProperty(("z-index" as string), "9");'],
]) {
  test(`wrapper revision preserves original ${context} spelling`, t => {
    const root = fixture(t, { 'src/a.ts': before });
    const scan = scanRepository(root);
    assert.deepEqual(scan.errors, []);
    assert.equal(scan.declarations.length, 1);
    writeFileSync(path.join(root, 'src/a.ts'), after);
    const changed = scanRepository(root);
    assert.deepEqual(changed.errors, []);
    assert.equal(changed.declarations.length, 1);
    assert.notEqual(changed.declarations[0].anchor, scan.declarations[0].anchor);
    rejects(reconcileInventory(changed, inventoryFor(scan), { root }), 'wrapper spelling change requires review');
  });
}

test('wrapper revision excludes assertion type aliases from runtime dependencies', () => {
  const rows = extract('type LEVEL = number; const BASE = 5; (overlay.style.zIndex as LEVEL) = (BASE as LEVEL);');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].bindings.length, 1);
  assert.ok(rows[0].bindings[0].name.includes('BASE'));
  assert.equal(rows[0].bindings[0].expression, '5');
});


for (const [label, source, expected] of [
  ['sibling for loops', 'for (const LEVEL = 5; ready;) { first.style.zIndex = String(LEVEL); } for (const LEVEL = 9; ready;) { second.style.zIndex = String(LEVEL); }', ['5', '9']],
  ['loop and outer constant', 'const LEVEL = 11; for (const LEVEL = 5; ready;) { inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);', ['5', '11']],
  ['nested loops', 'for (const LEVEL = 5; ready;) { first.style.zIndex = String(LEVEL); for (const LEVEL = 9; ready;) { second.style.zIndex = String(LEVEL); } third.style.zIndex = String(LEVEL); }', ['5', '9', '5']],
  ['switch and outer constant', 'const LEVEL = 11; switch (state) { case 1: const LEVEL = 5; inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);', ['5', '11']],
  ['switch discriminant', 'const LEVEL = 5; switch (outside.style.zIndex = String(LEVEL)) { case 1: const LEVEL = 9; inside.style.zIndex = String(LEVEL); }', ['9', '5']],
  ['unbraced loops', 'for (const LEVEL = 5; ready;) first.style.zIndex = String(LEVEL); for (const LEVEL = 9; ready;) second.style.zIndex = String(LEVEL);', ['5', '9']],
  ['loop conditions', 'for (const LEVEL = 5; (first.style.zIndex = String(LEVEL), ready);) {} for (const LEVEL = 9; (second.style.zIndex = String(LEVEL), ready);) {}', ['5', '9']],
  ['loop updates', 'for (const LEVEL = 5; ready; first.style.zIndex = String(LEVEL)) {} for (const LEVEL = 9; ready; second.style.zIndex = String(LEVEL)) {}', ['5', '9']],
]) {
  test(`lexical binding repair tracks ${label} independently`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const before = scanRepository(root);
    assert.deepEqual(before.errors, []);
    const values = before.declarations.map(row => row.bindings.map(binding => binding.expression));
    assert.deepEqual(values, expected.map(value => [value]));
    writeFileSync(path.join(root, 'src/a.ts'), source.replace('= 5', '= 6'));
    const after = scanRepository(root);
    assert.deepEqual(after.errors, []);
    rejects(reconcileInventory(after, inventoryFor(before), { root }), 'local constant change must require review');
  });
}

for (const [label, source] of [
  ['for-of', 'const LEVEL = 5; for (const LEVEL of values) { inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);'],
  ['for-in', 'const LEVEL = 5; for (const LEVEL in values) { inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);'],
  ['catch', 'const LEVEL = 5; try { work(); } catch (LEVEL) { inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);'],
]) {
  test(`lexical binding repair confines ${label} shadowing`, t => {
    const root = fixture(t, { 'src/a.ts': source });
    const before = scanRepository(root);
    assert.deepEqual(before.errors, []);
    assert.deepEqual(before.declarations.map(row => row.bindings.map(binding => binding.expression)), [[], ['5']]);
    writeFileSync(path.join(root, 'src/a.ts'), source.replace('= 5', '= 6'));
    const after = scanRepository(root);
    assert.deepEqual(after.errors, []);
    rejects(reconcileInventory(after, inventoryFor(before), { root }), 'outer constant change must require review');
  });
}

for (const loop of ['for (var LEVEL = 5; ready;)', 'for (var LEVEL of values)', 'for (var LEVEL in values)']) {
  test(`lexical binding repair preserves surrounding var binding: ${loop}`, () => {
    const rows = extract(`function draw() { ${loop} { inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL); }`);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.bindings.length === 0), 'mutable var is not a constant fingerprint');
  });
}


test('lexical binding repair rejects a formerly invisible loop-local constant change', t => {
  const source = 'for (const LEVEL = 5; ready;) { first.style.zIndex = String(LEVEL); } for (const LEVEL = 9; ready;) { second.style.zIndex = String(LEVEL); }';
  const root = fixture(t, { 'src/a.ts': source });
  const before = scanRepository(root);
  assert.deepEqual(before.errors, []);
  const inventory = inventoryFor(before);
  assert.deepEqual(reconcileInventory(before, inventory, { root }), []);
  writeFileSync(path.join(root, 'src/a.ts'), source.replace('= 5', '= 6'));
  const after = scanRepository(root);
  assert.deepEqual(after.errors, []);
  rejects(reconcileInventory(after, inventory, { root }), 'changing the first loop constant must not retain a valid inventory');
});


test('lexical binding repair keeps nested-block var in its function scope', () => {
  const rows = extract('const LEVEL = 5; function draw() { { var LEVEL = 9; } inside.style.zIndex = String(LEVEL); } outside.style.zIndex = String(LEVEL);');
  assert.equal(rows.length, 2);
  const inside = rows.find(row => row.anchor.includes('inside.style.zIndex'));
  const outside = rows.find(row => row.anchor.includes('outside.style.zIndex'));
  assert.deepEqual(inside.bindings, [], 'hoisted mutable var shadows the outer constant throughout the function');
  assert.deepEqual(outside.bindings.map(binding => binding.expression), ['5']);
});

test('lexical binding repair does not claim destructured constant resolution', () => {
  const scan = extractDeclarations('const { LEVEL } = config; overlay.style.zIndex = String(LEVEL);', { path: 'src/a.ts' });
  assert.ok(scan.errors.some(error => error.includes('unresolved constant binding LEVEL')));
  rejects(reconcileInventory(scan, inventoryFor(scan)), 'unresolved destructured constant remains fail-closed');
});


for (const spelling of ['"Z-INDEX"', '"Z-InDeX"', '"Z-\\u0049NDEX"', '("Z-INDEX" as string)', '`Z-INDEX`']) {
  test(`CSSOM case repair inventories ${spelling} and rejects changed values`, () => {
    const source = `overlay.style.setProperty(${spelling}, "9");`;
    const before = extractDeclarations(source, { path: 'src/case.ts' });
    assert.deepEqual(before.errors, []);
    assert.equal(before.declarations.length, 1, 'case-insensitive CSSOM z-index must be inventoried');
    assert.equal(before.declarations[0].kind, 'js-z-index');
    const inventory = inventoryFor(before);
    assert.deepEqual(reconcileInventory(before, inventory), []);
    rejects(reconcileInventory(before, { version: 1, entries: [] }), 'empty inventory cannot accept active CSSOM z-index');
    const after = extractDeclarations(source.replace('"9"', '"10"'), { path: 'src/case.ts' });
    rejects(reconcileInventory(after, inventory), 'changing a mixed-case CSSOM value requires review');
  });
}

for (const argument of ['flag ? "Z-INDEX" : "color"', 'choose("Z-InDeX")']) {
  test(`CSSOM case repair fails closed for dynamic ${argument}`, () => {
    const rows = extract(`overlay.style.setProperty(${argument}, "9");`);
    assert.equal(rows.length, 1, 'recognizable dynamic CSSOM z-index must not disappear');
    assert.equal(rows[0].kind, 'unsupported');
  });
}

test('CSSOM case repair preserves custom-property and ordinary JS name case', () => {
  for (const property of ['--Z-modal', '--Z-INDEX', '--Z-Index']) {
    assert.equal(extract(`overlay.style.setProperty("${property}", "9");`).length, 0);
  }
  assert.equal(extract('overlay.style.setProperty(flag ? "--Z-INDEX" : "color", "9");').length, 0);
  assert.equal(extract('overlay.style.ZIndex = 9; const style = { ZIndex: 9 };').length, 0);
  const rows = extract('overlay.style.setProperty("--z-Modal", "9"); overlay.style.setProperty("--z-modal", "10");');
  assert.equal(rows.length, 2);
  assert.ok(rows.some(row => row.anchor.endsWith('--z-Modal')));
  assert.ok(rows.some(row => row.anchor.endsWith('--z-modal')));
});

for (const entry of ['checkout', 'script']) {
  for (const inventoryKind of ['unowned', 'invalid', 'valid']) {
    test(`CLI path repair executes ${entry} symlink with ${inventoryKind} inventory`, t => {
      const root = fixture(t);
      writeInventory(root, inventoryKind === 'valid' ? inventoryFor(scanRepository(root)) : { version: inventoryKind === 'invalid' ? 999 : 1, entries: [] });
      const linked = entry === 'checkout' ? path.join(root, 'checkout') : path.join(root, 'scanner.mjs');
      symlinkSync(entry === 'checkout' ? repoRoot : cli, linked, entry === 'checkout' ? 'dir' : 'file');
      const entryPath = entry === 'checkout' ? path.join(linked, 'scripts/lint-stacking.mjs') : linked;
      const direct = runCli(root);
      const result = spawnSync(process.execPath, [entryPath, '--root', root], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 });
      assert.equal(direct.status, inventoryKind === 'valid' ? 0 : 1);
      assert.equal(result.status, direct.status, 'symlink invocation must retain canonical CLI rejection');
      assert.equal(result.stdout, direct.stdout, 'symlink invocation must actually scan, including valid inventories');
      assert.equal(result.stderr, direct.stderr);
      assert.match(result.stdout, /Stacking inventory: 1 files, 1 declarations/);
    });
  }
}

test('CLI path repair supports preserve-symlinks-main checkout invocation', t => {
  const root = fixture(t);
  writeInventory(root, { version: 1, entries: [] });
  const linked = path.join(root, 'checkout');
  symlinkSync(repoRoot, linked, 'dir');
  const result = spawnSync(process.execPath, ['--preserve-symlinks-main', path.join(linked, 'scripts/lint-stacking.mjs'), '--root', root], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 1, 'canonical module and argv paths must agree under either Node symlink mode');
  assert.match(result.stderr, /Unowned declaration/);
});

for (const invocation of ['file', 'stdin', 'eval']) {
  test(`CLI path repair leaves ${invocation} imports inert`, t => {
    const root = fixture(t);
    writeInventory(root, { version: 999, entries: [] });
    const program = `await import(${JSON.stringify(pathToFileURL(cli).href)}); console.log('import-only');`;
    const entry = path.join(root, 'import-only.mjs');
    writeFileSync(entry, program);
    const args = invocation === 'file' ? [entry] : ['--input-type=module', invocation === 'stdin' ? '-' : '--eval', ...(invocation === 'eval' ? [program] : [])];
    const result = spawnSync(process.execPath, args, { cwd: root, input: invocation === 'stdin' ? program : undefined, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, 'importing must not execute the CLI against the invalid current fixture');
    assert.equal(result.stdout, 'import-only\n');
    assert.equal(result.stderr, '');
  });
}
