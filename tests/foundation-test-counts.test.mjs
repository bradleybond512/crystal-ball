import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseResult, validateManifest } from '../scripts/foundation-test-counts.mjs';

const names = ['test:intelligence', 'test:weather', 'test:insights', 'test:insights6', 'test:shortage'];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'foundation-counts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src', '__tests__'), { recursive: true });
  const suites = names.map(name => {
    const file = 'src/__tests__/' + name.slice(5) + '.test.mts';
    writeFileSync(join(root, file), '');
    return { name, files: [file] };
  });
  const scripts = Object.fromEntries(suites.map(({ name, files }) => [name, 'tsx --test ' + files.join(' ')]).reverse());
  return { root, suites, scripts };
}

test('uses the documented foundation order and retains each explicit file in script order', t => {
  const { root, suites, scripts } = fixture(t);
  const extra = 'src/__tests__/additional.test.mts';
  writeFileSync(join(root, extra), '');
  suites[0].files.push(extra);
  scripts[names[0]] += ' ' + extra;
  scripts['test:other'] = 'node unrelated.mjs';
  assert.deepEqual(validateManifest(scripts, root), suites);
});

for (const [reason, change] of [
  ['missing suite', ({ scripts }) => { delete scripts[names[0]]; }],
  ['missing path beside an existing file', ({ scripts }) => { scripts[names[0]] += ' src/__tests__/missing.test.mts'; }],
  ['wrong runner', ({ scripts }) => { scripts[names[0]] = scripts[names[0]].replace('tsx --test', 'node --test'); }],
  ['empty suite', ({ scripts }) => { scripts[names[0]] = 'tsx --test'; }],
  ['duplicate within a suite', ({ scripts, suites }) => { scripts[names[0]] += ' ' + suites[0].files[0]; }],
  ['duplicate across suites', ({ scripts, suites }) => { scripts[names[1]] += ' ' + suites[0].files[0]; }],
  ['shell expansion even when the literal file exists', ({ scripts, root }) => {
    const file = 'src/__tests__/$name.test.mts';
    writeFileSync(join(root, file), '');
    scripts[names[0]] += ' ' + file;
  }],
  ['shell chaining', ({ scripts }) => { scripts[names[0]] += ' && echo ignored'; }],
  ['parent segments', ({ scripts }) => { scripts[names[0]] = 'tsx --test src/__tests__/../__tests__/intelligence.test.mts'; }],
  ['symlink', ({ scripts, root, suites }) => {
    const link = 'src/__tests__/linked.test.mts';
    symlinkSync(join(root, suites[0].files[0]), join(root, link));
    scripts[names[0]] = 'tsx --test ' + link;
  }],
  ['symlinked parent', ({ root, scripts }) => {
    symlinkSync(join(root, 'src', '__tests__'), join(root, 'src', 'linked'), 'dir');
    scripts[names[0]] = 'tsx --test src/linked/intelligence.test.mts';
  }],
  ['pre-test hook', ({ scripts }) => { scripts['pre' + names[0]] = 'node extra.mjs'; }],
  ['post-test hook', ({ scripts }) => { scripts['post' + names[0]] = 'node extra.mjs'; }],
]) {
  test('rejects a manifest with ' + reason, t => {
    const f = fixture(t);
    change(f);
    assert.throws(() => validateManifest(f.scripts, f.root));
  });
}

const complete = `TAP version 13
# Subtest: example
ok 1 - example
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 12.5
`;

const nested = complete.replace('ok 1 - example', '    ok 1 - nested\n    1..1\nok 1 - example')
    .replace('# suites 0', '# suites 1');

test('counts completed test cases separately from their enclosing suite', () => {
  const result = { tests: 1, suites: 0, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  assert.deepEqual(parseResult(complete), result);
  assert.deepEqual(parseResult(nested), { ...result, suites: 1 });
});

for (const [reason, stdout] of [
  ['zero tests', complete.replace('ok 1 - example\n', '').replace('1..1', '1..0').replace('# tests 1', '# tests 0').replace('# pass 1', '# pass 0')],
  ['skipped case', complete.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1')],
  ['failed case', complete.replace('ok 1', 'not ok 1').replace('# pass 1', '# pass 0').replace('# fail 0', '# fail 1')],
  ['cancelled case', complete.replace('# pass 1', '# pass 0').replace('# cancelled 0', '# cancelled 1')],
  ['todo case', complete.replace('# pass 1', '# pass 0').replace('# todo 0', '# todo 1')],
  ['missing header', complete.replace('TAP version 13\n', '')],
  ['late header', complete.replace('TAP version 13\n', '').replace('1..1', 'TAP version 13\n1..1')],
  ['malformed number', complete.replace('ok 1', 'ok 1x')],
  ['wrong nested plan', nested.replace('    1..1', '    1..2')],
  ['missing nested plan', nested.replace('    1..1\n', '')],
  ['repeated header', 'TAP version 13\n' + complete],
  ['plan reset with matching totals', complete.replace('1..1', '1..1\nok 1 - second\n1..1')
    .replace('# tests 1', '# tests 2').replace('# pass 1', '# pass 2')],
  ['failure hidden before a valid record', complete.replace('ok 1 - example', 'not ok 1 - broken\nok 1 - example')],
  ['malformed number hidden before a valid record', complete.replace('ok 1 - example', 'ok 1x\nok 1 - example')],
  ['repeated plan', complete.replace('1..1', '1..1\n1..1')],
  ['out-of-sequence record', complete.replace('ok 1', 'ok 2')],
  ['skipped record despite green totals', complete.replace('ok 1 - example', 'ok 1 - example # SKIP')],
  ['failed record despite green totals', complete.replace('ok 1', 'not ok 1')],
  ['extra nested record despite green totals', complete.replace('ok 1', '    ok 1 - nested\nok 1')],
  ['missing result line', complete.replace('ok 1 - example\n', '')],
  ['wrong plan', complete.replace('1..1', '1..2')],
  ['wrong total', complete.replace('# tests 1', '# tests 2').replace('# pass 1', '# pass 2')],
  ['partial summary', complete.slice(0, complete.indexOf('# duration_ms'))],
  ['duplicate summary', complete.replace('1..1', '# tests 1\n1..1')],
  ['two complete TAP runs', complete + complete],
]) {
  test('rejects TAP output with ' + reason, () => {
    assert.throws(() => parseResult(stdout));
  });
}
