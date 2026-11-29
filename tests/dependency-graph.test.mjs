import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { assertCleanGraph, graphFixture, optionalSubtreeFixture, sharpChild, sharpParents, sharpRuntime } from './helpers/dependency-graph-fixture.mjs';
import { deriveScriptIndex, mergeOverrides, OVERRIDES, selectScripts } from '../scripts/targeted-tests.mjs';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const npmrc = read('.npmrc');

test('the actual root lock resolves all dependency and peer edges without npm problems', t => {
  const fixture = graphFixture(t, npmrc);
  fixture.write('package.json', manifest);
  fixture.write('package-lock.json', lock);
  mkdirSync(join(fixture.root, 'vendor/texture-compressor-safe'), { recursive: true });
  fixture.write('vendor/texture-compressor-safe/package.json', read('vendor/texture-compressor-safe/package.json'));
  const before = fixture.hashes();
  assertCleanGraph(fixture.npm(['ls', '--all', '--package-lock-only', '--json', '--offline', '--ignore-scripts']));
  assert.deepEqual(fixture.hashes(), before);
});

test('required WebGPU is directly owned under the existing legacy peer installation policy', () => {
  assert.match(npmrc, /^legacy-peer-deps=true$/m);
  const peer = lock.packages['node_modules/@luma.gl/gpgpu'].peerDependencies['@luma.gl/webgpu'];
  assert.ok(peer, 'gpgpu requires a WebGPU peer');
  assert.equal(manifest.dependencies['@luma.gl/webgpu'], lock.packages['node_modules/@luma.gl/webgpu']?.version);
  assert.ok(manifest.dependencies['@luma.gl/webgpu'], 'legacy peer installs require an explicit direct owner');
  assert.equal(lock.packages[''].dependencies['@luma.gl/webgpu'], manifest.dependencies['@luma.gl/webgpu']);
  assert.ok(!lock.packages['node_modules/@luma.gl/webgpu'].peer, 'a directly installed peer cannot remain peer-only');
});

test('Sharp retains both platform parents with identical optional child and runtime subtrees', () => {
  const parentRecords = sharpParents.map(name => lock.packages[`node_modules/${name}`]);
  assert.deepEqual(parentRecords[0].os, ['freebsd']);
  assert.deepEqual(parentRecords[1].cpu, ['wasm32']);
  const subtrees = sharpParents.map(name => {
    const parent = lock.packages[`node_modules/${name}`];
    assert.equal(parent.optional, true);
    const child = lock.packages[`node_modules/${name}/node_modules/${sharpChild}`];
    assert.ok(child, `${name} must own its optional child`);
    const runtime = lock.packages[`node_modules/${name}/node_modules/${sharpChild}/node_modules/${sharpRuntime}`];
    assert.ok(runtime, `${name} must retain its child's runtime`);
    assert.equal(child.optional, true);
    assert.equal(runtime.optional, true);
    assert.equal(parent.dependencies[sharpChild], child.version);
    for (const entry of [child, runtime]) assert.match(entry.integrity, /^sha512-/);
    return { child, runtime };
  });
  assert.deepEqual(subtrees[0], subtrees[1]);
  assert.ok(!lock.packages[`node_modules/${sharpChild}`], 'inactive parents cannot leave a shared hoisted child');
});

for (const active of [[], [0], [1], [0, 1]]) {
  test(`actual optional lock placement installs cleanly with active parents ${JSON.stringify(active)}`, t => {
    const fixture = graphFixture(t, npmrc);
    const versions = optionalSubtreeFixture(fixture, lock, active);
    const before = fixture.hashes();
    for (let attempt = 0; attempt < 2; attempt++) {
      const install = fixture.npm(['ci', '--ignore-scripts', '--offline', '--no-audit', '--no-fund']);
      assert.equal(install.status, 0, install.stderr);
      assertCleanGraph(fixture.npm(['ls', '--all', '--json', '--offline', '--ignore-scripts']));
      assert.deepEqual(fixture.hashes(), before);
      const rootRequire = createRequire(join(fixture.root, 'package.json'));
      assert.equal(JSON.parse(readFileSync(rootRequire.resolve(`${sharpRuntime}/package.json`), 'utf8')).version, '2.0.0');
      for (const [i, parent] of sharpParents.entries()) {
        const parentPath = join(fixture.root, 'node_modules', parent, 'package.json');
        assert.equal(existsSync(parentPath), active.includes(i));
        if (!active.includes(i)) continue;
        const childPath = createRequire(parentPath).resolve(`${sharpChild}/package.json`);
        const runtimePath = createRequire(childPath).resolve(`${sharpRuntime}/package.json`);
        assert.equal(childPath, join(fixture.root, 'node_modules', parent, 'node_modules', sharpChild, 'package.json'));
        assert.equal(runtimePath, join(fixture.root, 'node_modules', parent, 'node_modules', sharpChild, 'node_modules', sharpRuntime, 'package.json'));
        assert.equal(JSON.parse(readFileSync(childPath, 'utf8')).version, versions.childVersion);
        assert.equal(JSON.parse(readFileSync(runtimePath, 'utf8')).version, versions.runtimeVersion);
      }
    }
  });
}

test('graph manifest, lock, policy and fixture changes select the graph regression suite', () => {
  const index = deriveScriptIndex(manifest.scripts);
  const overrides = mergeOverrides(OVERRIDES, JSON.parse(read('scripts/targeted-tests-overrides.json')));
  for (const file of ['package.json', 'package-lock.json', '.npmrc', 'tests/dependency-graph.test.mjs', 'tests/helpers/dependency-graph-fixture.mjs', 'tests/loaders-worker-compatibility.test.mjs']) {
    const selected = selectScripts([file], index, overrides);
    assert.ok(selected.scripts.includes('test:dependency-graph'), `${file} must select test:dependency-graph`);
  }
});
