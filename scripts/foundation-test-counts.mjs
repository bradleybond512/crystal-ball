import assert from 'node:assert/strict';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseTestCounts } from './dependency-test-runner.mjs';

const suites = ['test:intelligence', 'test:weather', 'test:insights', 'test:insights6', 'test:shortage'];

export function validateManifest(scripts, root) {
  const base = realpathSync(root);
  const seen = new Set();
  return suites.map(name => {
    assert.ok(Object.hasOwn(scripts, name) && typeof scripts[name] === 'string', `Missing suite: ${name}`);
    assert.ok(!Object.hasOwn(scripts, 'pre' + name) && !Object.hasOwn(scripts, 'post' + name), `Unexpected hook: ${name}`);
    const [runner, flag, ...files] = scripts[name].split(' ');
    assert.ok(runner === 'tsx' && flag === '--test' && files.length > 0, `Invalid command: ${name}`);
    for (const file of files) {
      assert.match(file, /^src\/(?:[\w-]+\/)*[\w-]+\.test\.mts$/);
      const fullPath = path.join(base, file);
      assert.ok(lstatSync(fullPath, { throwIfNoEntry: false })?.isFile() && realpathSync(fullPath) === fullPath,
        `Missing or redirected test file: ${file}`);
      assert.ok(!seen.has(file), `Duplicate test file: ${file}`);
      seen.add(file);
    }
    return { name, files };
  });
}

export function parseResult(stdout) {
  const counts = parseTestCounts(stdout);
  const lines = stdout.trimEnd().split(/\r?\n/);
  const header = lines.indexOf('TAP version 13');
  const summary = lines.findIndex(line => line.startsWith('# tests '));
  assert.equal(summary, lines.length - 8, 'Expected one TAP summary');
  assert.ok(lines[summary - 1].startsWith('1..'), 'Missing final TAP plan');
  const pending = new Map();
  let records = 0;
  for (const [i, line] of lines.entries()) {
    const row = line.trimStart();
    if (row.startsWith('TAP version ')) assert.equal(i, header, 'Expected one TAP run');
    assert.doesNotMatch(row, /^not ok\b/);
    if (!row.startsWith('ok ') && !row.startsWith('1..')) continue;
    assert.ok(i > header, 'TAP record before header');
    const indent = line.length - row.length;
    const previous = pending.get(indent) ?? 0;
    if (row.startsWith('1..')) {
      assert.ok(previous > 0 && row === `1..${previous}`, 'TAP plan mismatch');
      if (!indent) assert.equal(i, summary - 1, 'Unexpected top-level plan');
      pending.delete(indent);
    } else {
      assert.match(row, /^ok [1-9]\d*(?: |$)/);
      assert.doesNotMatch(row, /#\s*(?:SKIP|TODO)\b/i);
      assert.equal(Number(row.split(' ', 2)[1]), previous + 1, 'Nonconsecutive TAP record');
      pending.set(indent, previous + 1);
      records++;
    }
  }
  assert.equal(pending.size, 0, 'Incomplete nested TAP plan');
  assert.equal(records, counts.tests + counts.suites, 'TAP count mismatch');
  return counts;
}
