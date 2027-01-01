import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeStage, isolatedEnvironment } from './dependency-test-runner.mjs';
import { parseResult, validateManifest } from './foundation-test-counts.mjs';

async function measureSuite({ name, files }, root, execute) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'foundation-test-'));
  try {
    const stage = {
      id: name,
      bin: process.execPath,
      args: ['--import', './tests/helpers/loopback-only.mjs', '--import', 'tsx', '--test-reporter=tap', '--test', ...files],
      timeoutMs: 120_000,
    };
    const result = await execute(stage, { cwd: root, env: { ...isolatedEnvironment(temporary), TZ: 'UTC' } });
    assert.ok(result.status === 'passed' && result.exitCode === 0 && result.overflow === false && result.signal == null,
      `Incomplete foundation suite: ${name}`);
    assert.ok(!result.stderr.split('\n').some(line => line.trimStart().startsWith('Bail out!')), `TAP bailout in ${name}`);
    return { name, files: files.length, ...parseResult(result.stdout) };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function writeReceipt(target, contents) {
  const staging = mkdtempSync(path.join(path.dirname(target), '.foundation-'));
  try {
    const file = path.join(staging, 'receipt.json');
    writeFileSync(file, contents);
    renameSync(file, target);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function checkTarget(target, mode) {
  const config = path.dirname(target);
  assert.ok(lstatSync(config).isDirectory() && realpathSync(config) === config, 'Expected a local config directory');
  const existing = lstatSync(target, { throwIfNoEntry: false });
  assert.ok(existing ? existing.isFile() : mode === '--write', 'Missing or invalid foundation receipt');
}

export async function runMeasurement(mode, root, execute = executeStage) {
  assert.ok(mode === '--write' || mode === '--verify', 'Use --write or --verify');
  const target = path.join(realpathSync(root), 'config', 'foundation-test-counts.json');
  checkTarget(target, mode);
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const suites = [];
  for (const suite of validateManifest(scripts, root)) {
    suites.push(await measureSuite(suite, root, execute));
  }
  const receipt = { schemaVersion: 1, suites };
  const contents = JSON.stringify(receipt, null, 2) + '\n';
  checkTarget(target, mode);
  if (mode === '--write') writeReceipt(target, contents);
  else assert.ok(readFileSync(target, 'utf8') === contents, 'Foundation test counts are stale');
  return receipt;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  try {
    assert.equal(process.argv.length, 3, 'Use --write or --verify');
    const receipt = await runMeasurement(process.argv[2], root);
    console.log(`[foundation] Measured ${receipt.suites.length} suites.`);
  } catch (error) {
    console.error('[foundation]', error.message);
    process.exitCode = 1;
  }
}
