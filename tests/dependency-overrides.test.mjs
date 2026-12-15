import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// Exercise npm itself, without fetching packages or executing install scripts.
function inspectTree(name, { direct, override = manifest.overrides[name], version }) {
  const directory = mkdtempSync(join(tmpdir(), 'dependency-override-'));
  const section = name === 'esbuild' ? 'devDependencies' : 'dependencies';
  const transitive = name === 'esbuild' ? '^0.24.0' : '^5.3.6';
  const root = { name: 'override-fixture', version: '1.0.0', [section]: { [name]: direct, consumer: '1.0.0' } };
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ ...root, overrides: { [name]: override } }));
    writeFileSync(join(directory, 'package-lock.json'), JSON.stringify({
      name: root.name, version: root.version, lockfileVersion: 3, requires: true,
      packages: {
        '': root,
        [`node_modules/${name}`]: { version },
        'node_modules/consumer': { version: '1.0.0', dependencies: { [name]: transitive } },
      },
    }));
    const args = ['ls', '--all', '--package-lock-only', '--json', '--offline', '--ignore-scripts'];
    const result = process.env.npm_execpath
      ? spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: directory, encoding: 'utf8', timeout: 30_000 })
      : spawnSync('npm', args, { cwd: directory, encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    return { ...result, tree: JSON.parse(result.stdout) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function assertHealthy(name, result, version) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.tree.dependencies[name].version, version);
  const transitive = result.tree.dependencies.consumer.dependencies[name];
  assert.equal(transitive.version, version);
  assert.equal(result.tree.dependencies[name].overridden, true, 'older transitive request must use the root override');
}

for (const { name, current, floor, older, update } of [
  { name: 'esbuild', current: manifest.devDependencies.esbuild, floor: '0.28.1', older: '0.24.2', update: '0.28.2' },
  { name: 'fast-xml-parser', current: manifest.dependencies['fast-xml-parser'], floor: '5.5.9', older: '5.3.6', update: '5.12.1' },
]) {
  test(`${name} retains the existing direct floor and constrains older transitive requests`, () => {
    const minimum = current.replace(/^[~^]/, '');
    assert.match(minimum, /^\d+\.\d+\.\d+$/, 'review complex ranges explicitly');
    const [major, minor, patch] = minimum.split('.').map(Number);
    const [floorMajor, floorMinor, floorPatch] = floor.split('.').map(Number);
    assert.ok(major > floorMajor || (major === floorMajor && (minor > floorMinor ||
      (minor === floorMinor && patch >= floorPatch))), `retain security floor ${floor} or newer`);
    assertHealthy(name, inspectTree(name, { direct: current, version: minimum }), minimum);
    const belowFloor = inspectTree(name, { direct: current, version: older });
    assert.equal(belowFloor.status, 1);
    assert.equal(belowFloor.tree.error.code, 'ELSPROBLEMS');
    assert.ok(belowFloor.tree.dependencies.consumer.dependencies[name].invalid.includes(minimum));
  });

  for (const direct of [update, `^${update}`]) {
    test(`${name} override follows a simulated updater direct spec ${direct}`, () => {
      assertHealthy(name, inspectTree(name, { direct, version: update }), update);
    });
    test(`npm rejects the former literal ${name} override after direct spec changes to ${direct}`, () => {
      const result = inspectTree(name, { direct, override: `^${floor}`, version: update });
      assert.equal(result.status, 1);
      assert.equal(result.tree.error.code, 'EOVERRIDE');
      assert.match(result.tree.error.summary, /conflicts with direct dependency/);
    });
  }
}
