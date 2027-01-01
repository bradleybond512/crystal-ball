import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runMeasurement } from '../scripts/measure-foundation-tests.mjs';

const names = ['test:intelligence', 'test:weather', 'test:insights', 'test:insights6', 'test:shortage'];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'measure-foundation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'config'));
  const files = names.map(name => ['src/' + name.slice(5) + '.test.mts']);
  files[0].push('src/extra.test.mts');
  for (const file of files.flat()) writeFileSync(join(root, file), '');
  const scripts = Object.fromEntries(names.map((name, i) => [name, 'tsx --test ' + files[i].join(' ')]));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }));
  return { root, files, output: join(root, 'config', 'foundation-test-counts.json') };
}

function passed(count = 1) {
  const records = Array.from({ length: count }, (_, i) => 'ok ' + (i + 1) + ' - sample');
  const stdout = ['TAP version 13', ...records, '1..' + count, '# tests ' + count, '# suites 0',
    '# pass ' + count, '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 2', ''].join('\n');
  return { status: 'passed', exitCode: 0, overflow: false, stdout, stderr: '' };
}

test('measures each declared suite in isolation and publishes only complete case counts', async t => {
  const { root, files, output } = fixture(t);
  const homes = new Set();
  const calls = [];
  const expected = { schemaVersion: 1, suites: names.map((name, i) => ({
    name, files: files[i].length, tests: i + 2, suites: 0, pass: i + 2, fail: 0, cancelled: 0, skipped: 0, todo: 0,
  })) };
  const result = await runMeasurement('--write', root, async (stage, { cwd, env }) => {
    const index = calls.length;
    assert.equal(existsSync(output), false);
    assert.equal(cwd, root);
    assert.equal(env.TZ, 'UTC');
    assert.ok(env.HOME && env.HOME !== process.env.HOME);
    homes.add(env.HOME);
    assert.equal(stage.bin, process.execPath);
    assert.equal(stage.timeoutMs, 120000);
    assert.deepEqual(stage.args, ['--import', './tests/helpers/loopback-only.mjs', '--import', 'tsx',
      '--test-reporter=tap', '--test', ...files[index]]);
    calls.push(stage.id);
    return passed(index + 2);
  });
  assert.deepEqual(calls, names);
  assert.equal(homes.size, names.length);
  for (const home of homes) assert.equal(existsSync(home), false);
  assert.deepEqual(result, expected);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), expected);
  const verify = await runMeasurement('--verify', root, async stage => passed(names.indexOf(stage.id) + 2));
  assert.deepEqual(verify, expected);
});

for (const [reason, changes] of [
  ['failed process', { status: 'failed' }],
  ['timeout', { status: 'timed_out' }],
  ['nonzero exit', { exitCode: 1 }],
  ['signal termination', { status: 'failed', exitCode: null, signal: 'SIGTERM' }],
  ['signal despite a successful exit', { signal: 'SIGTERM' }],
  ['overflow', { overflow: true }],
  ['stderr bailout', { stderr: 'diagnostic\nBail out! setup failed\n' }],
  ['skipped test', { stdout: passed().stdout.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1') }],
  ['truncated summary', { stdout: passed().stdout.split('# duration_ms')[0] }],
  ['missing test records', { stdout: passed().stdout.replace('ok 1 - sample\n', '') }],
]) {
  test('preserves the previous receipt when the last suite reports ' + reason, async t => {
    const { root, output } = fixture(t);
    const previous = '{"previous":true}\n';
    writeFileSync(output, previous);
    const calls = [];
    await assert.rejects(runMeasurement('--write', root, async stage => {
      calls.push(stage.id);
      return stage.id === names.at(-1) ? { ...passed(), ...changes } : passed();
    }));
    assert.deepEqual(calls, names);
    assert.equal(readFileSync(output, 'utf8'), previous);
  });
}

test('an interrupted run leaves no partial receipt', async t => {
  const { root, output } = fixture(t);
  await assert.rejects(runMeasurement('--write', root, async stage => {
    if (stage.id === names[2]) throw new Error('interrupted');
    return passed();
  }), /interrupted/);
  assert.equal(existsSync(output), false);
});

test('verification rejects a missing or stale receipt without writing one', async t => {
  const { root, output } = fixture(t);
  await assert.rejects(runMeasurement('--verify', root, async () => passed()));
  assert.equal(existsSync(output), false);
  await runMeasurement('--write', root, async () => passed());
  const previous = readFileSync(output, 'utf8');
  await assert.rejects(runMeasurement('--verify', root, async () => passed(2)));
  assert.equal(readFileSync(output, 'utf8'), previous);
});

test('unsupported modes and a missing final file stop before any suite starts', async t => {
  const { root, files, output } = fixture(t);
  let calls = 0;
  const execute = async () => { calls++; return passed(); };
  for (const mode of [undefined, '--update']) await assert.rejects(runMeasurement(mode, root, execute));
  rmSync(join(root, files.at(-1)[0]));
  await assert.rejects(runMeasurement('--write', root, execute));
  assert.equal(calls, 0);
  assert.equal(existsSync(output), false);
});

for (const redirect of ['config directory', 'receipt file']) {
  test('rejects a redirected ' + redirect + ' before measurement', async t => {
    const { root, output } = fixture(t);
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    const other = join(target, 'foundation-test-counts.json');
    writeFileSync(other, 'unchanged');
    if (redirect === 'config directory') {
      const config = join(root, 'config');
      rmSync(config, { recursive: true });
      symlinkSync(target, config, 'dir');
    } else {
      symlinkSync(other, output);
    }
    let calls = 0;
    const execute = async () => { calls++; return passed(); };
    for (const mode of ['--verify', '--write']) await assert.rejects(runMeasurement(mode, root, execute));
    assert.equal(calls, 0);
    assert.equal(readFileSync(other, 'utf8'), 'unchanged');
    assert.equal(readFileSync(output, 'utf8'), 'unchanged');
  });
}

test('checks the receipt location again after the last suite completes', async t => {
  const { root, output } = fixture(t);
  const other = join(root, 'other.json');
  writeFileSync(other, 'untouched');
  await assert.rejects(runMeasurement('--write', root, async stage => {
    if (stage.id === names.at(-1)) symlinkSync(other, output);
    return passed();
  }));
  assert.equal(readFileSync(output, 'utf8'), 'untouched');
  assert.equal(readFileSync(other, 'utf8'), 'untouched');
});

test('invalid modes reject before execution even when a valid receipt exists', async t => {
  const { root, output } = fixture(t);
  await runMeasurement('--write', root, async () => passed());
  const previous = readFileSync(output, 'utf8');
  let calls = 0;
  const execute = async () => { calls++; return passed(); };
  for (const mode of [undefined, '--update']) await assert.rejects(runMeasurement(mode, root, execute));
  assert.equal(calls, 0);
  assert.equal(readFileSync(output, 'utf8'), previous);
});
