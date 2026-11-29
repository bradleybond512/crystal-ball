import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function graphFixture(t, npmrc) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cb-graph-')));
  for (const file of ['user.npmrc', 'global.npmrc']) writeFileSync(join(root, file), '');
  writeFileSync(join(root, '.npmrc'), npmrc);
  const env = { ...process.env, npm_config_cache: join(root, 'cache'),
    npm_config_userconfig: join(root, 'user.npmrc'), npm_config_globalconfig: join(root, 'global.npmrc'),
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true', npm_config_registry: 'http://127.0.0.1:9',
    npm_config_update_notifier: 'false' };
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    write(file, value) {
      writeFileSync(join(root, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
    },
    npm(args, cwd = root) {
      const result = process.env.npm_execpath
        ? spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024 })
        : spawnSync('npm', args, { cwd, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
      assert.ifError(result.error);
      return result;
    },
    hashes() {
      return Object.fromEntries(['package.json', 'package-lock.json', '.npmrc'].map(file =>
        [file, createHash('sha256').update(readFileSync(join(root, file))).digest('hex')]));
    },
  };
}

export function assertCleanGraph(result) {
  const graph = JSON.parse(result.stdout);
  assert.deepEqual(graph.problems ?? [], [], 'unfiltered npm dependency problems');
  assert.equal(result.status, 0, result.stderr);
  const visit = (node) => {
    assert.ok(!node.invalid && !node.missing && !node.extraneous, JSON.stringify(node));
    for (const child of Object.values(node.dependencies ?? {})) visit(child);
  };
  visit(graph);
  return graph;
}

export const sharpParents = ['@img/sharp-freebsd-wasm32', '@img/sharp-webcontainers-wasm32'];
export const sharpChild = '@img/sharp-wasm32';
export const sharpRuntime = '@emnapi/runtime';

export function optionalSubtreeFixture(fixture, lock, active) {
  const { root } = fixture;
  const source = lock.packages;
  const childPaths = Object.keys(source).filter(key => key.endsWith(`node_modules/${sharpChild}`));
  const runtimePaths = Object.keys(source).filter(key => key.includes(`${sharpChild}/node_modules/${sharpRuntime}`));
  assert.ok(childPaths.length > 0 && runtimePaths.length > 0, 'retain Sharp child and runtime lock records');
  const child = source[childPaths[0]];
  const runtime = source[runtimePaths[0]];
  const archives = join(root, 'archives');
  mkdirSync(archives);
  const archivePaths = Object.fromEntries(['consumer', 'first', 'second', 'shared', 'runtime-one', 'runtime-two']
    .map(name => [name, join(archives, `${name}.tgz`)]));
  const file = name => `file:${archivePaths[name]}`;
  const manifests = {
    consumer: { name: '@graph-fixture/consumer', version: '1.0.0', optionalDependencies: Object.fromEntries(sharpParents.map((name, i) => [name, file(i === 0 ? 'first' : 'second')])) },
    first: { name: sharpParents[0], version: source[`node_modules/${sharpParents[0]}`].version,
      os: [active.includes(0) ? process.platform : `!${process.platform}`], dependencies: { [sharpChild]: file('shared') } },
    second: { name: sharpParents[1], version: source[`node_modules/${sharpParents[1]}`].version,
      cpu: [active.includes(1) ? process.arch : `!${process.arch}`], dependencies: { [sharpChild]: file('shared') } },
    shared: { name: sharpChild, version: child.version, dependencies: { [sharpRuntime]: file('runtime-one') } },
    'runtime-one': { name: sharpRuntime, version: runtime.version },
    'runtime-two': { name: sharpRuntime, version: '2.0.0' },
  };
  const records = {};
  for (const [id, manifest] of Object.entries(manifests)) {
    const directory = join(root, id);
    mkdirSync(directory);
    writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest));
    const packed = fixture.npm(['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', archives], directory);
    assert.equal(packed.status, 0, packed.stderr);
    const output = JSON.parse(packed.stdout)[0];
    assert.deepEqual(output.files.map(entry => entry.path), ['package.json']);
    const archive = readFileSync(join(archives, output.filename));
    writeFileSync(archivePaths[id], archive);
    const { name: _name, ...metadata } = manifest;
    records[id] = { ...metadata, resolved: file(id), integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}` };
  }
  const manifest = { name: 'optional-subtree-fixture', version: '1.0.0', private: true,
    dependencies: { '@graph-fixture/consumer': file('consumer'), [sharpRuntime]: file('runtime-two') } };
  const packages = { '': manifest, 'node_modules/@graph-fixture/consumer': records.consumer,
    [`node_modules/${sharpRuntime}`]: records['runtime-two'] };
  for (const [i, name] of sharpParents.entries()) {
    packages[`node_modules/${name}`] = { ...records[i === 0 ? 'first' : 'second'], optional: source[`node_modules/${name}`].optional };
  }
  for (const path of childPaths) packages[path] = { ...records.shared, optional: source[path].optional };
  for (const path of runtimePaths) packages[path] = { ...records['runtime-one'], optional: source[path].optional };
  fixture.write('package.json', manifest);
  fixture.write('package-lock.json', { name: manifest.name, version: manifest.version, lockfileVersion: 3, requires: true, packages });
  return { childVersion: child.version, runtimeVersion: runtime.version };
}
