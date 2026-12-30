import test from 'node:test';
import assert from 'node:assert/strict';

import {
  readCargoPackageMetadata,
  updateCargoLockVersion,
  updateCargoPackageVersion,
  updatePackageLockVersion,
} from '../scripts/sync-desktop-version-lib.mjs';

test('updatePackageLockVersion updates both root version fields', () => {
  const packageLock = {
 name: 'crystal-ball',
 version: '2.6.1',
 packages: {
 '': {
 name: 'crystal-ball',
 version: '2.6.1',
 },
 'node_modules/esbuild': {
 version: '0.27.3',
 },
 },
  };

  const result = updatePackageLockVersion(packageLock, '2.7.0');

  assert.equal(result.changed, true);
  assert.equal(result.currentVersion, '2.6.1');
  assert.equal(result.updatedLockfile.version, '2.7.0');
  assert.equal(result.updatedLockfile.packages[''].version, '2.7.0');
  assert.equal(result.updatedLockfile.packages['node_modules/esbuild'].version, '0.27.3');
});

test('updateCargoLockVersion only updates the app package block', () => {
  const cargoLock = `[[package]]
name = "serde"
version = "1.0.0"

[[package]]
name = "crystal-ball"
version = "2.6.1"
dependencies = [
 "serde",
]

[[package]]
name = "crystal-ball-helper"
version = "9.9.9"
`;

  const result = updateCargoLockVersion(cargoLock, 'crystal-ball', '2.7.0');

  assert.equal(result.changed, true);
  assert.equal(result.currentVersion, '2.6.1');
  assert.match(result.updatedLock, /name = "crystal-ball"\nversion = "2.7.0"/);
  assert.match(result.updatedLock, /name = "crystal-ball-helper"\nversion = "9.9.9"/);
});

test('same-version inputs are byte-identical no-ops and do not mutate fixtures', () => {
  const packageLock = {
    name: 'crystal-ball',
    version: '2.7.0',
    packages: {
      '': { name: 'crystal-ball', version: '2.7.0' },
      'node_modules/esbuild': { version: '0.27.3' },
    },
  };
  const lockSnapshot = structuredClone(packageLock);
  const pkgResult = updatePackageLockVersion(packageLock, '2.7.0');
  assert.equal(pkgResult.changed, false);
  assert.equal(pkgResult.updatedLockfile, packageLock);
  assert.deepEqual(packageLock, lockSnapshot);

  const cargoToml = `[package]
name = "crystal-ball"
version = "2.7.0"
edition = "2021"

[dependencies]
serde = "1.0"
`;
  const tomlResult = updateCargoPackageVersion(cargoToml, '2.7.0');
  assert.equal(tomlResult.changed, false);
  assert.equal(tomlResult.updatedToml, cargoToml);

  const cargoLock = `[[package]]
name = "crystal-ball"
version = "2.7.0"
`;
  const cargoLockResult = updateCargoLockVersion(cargoLock, 'crystal-ball', '2.7.0');
  assert.equal(cargoLockResult.changed, false);
  assert.equal(cargoLockResult.updatedLock, cargoLock);
});

test('updateCargoPackageVersion updates only the [package] version and preserves other sections', () => {
  const cargoToml = `[package]
name = "crystal-ball"
version = "2.6.1"
edition = "2021"

[dependencies]
version = "0.1.0"
serde = "1.0"
`;
  const result = updateCargoPackageVersion(cargoToml, '2.7.0');
  assert.equal(result.changed, true);
  assert.equal(result.currentVersion, '2.6.1');
  assert.match(result.updatedToml, /\[package\]\nname = "crystal-ball"\nversion = "2\.7\.0"/);
  assert.match(result.updatedToml, /\[dependencies\]\nversion = "0\.1\.0"\nserde = "1\.0"/);
});

test('missing metadata or target blocks throw specific errors', () => {
  assert.throws(
    () => readCargoPackageMetadata('[dependencies]\nserde = "1.0"\n'),
    /Could not find \[package\] section/
  );
  assert.throws(
    () => readCargoPackageMetadata('[package]\nversion = "1.0.0"\n'),
    /Could not find package name/
  );
  assert.throws(
    () => readCargoPackageMetadata('[package]\nname = "crystal-ball"\n'),
    /Could not find package version/
  );
  assert.throws(
    () => updateCargoPackageVersion('[dependencies]\nserde = "1.0"\n', '2.0.0'),
    /Could not find \[package\] section/
  );
  assert.throws(
    () => updateCargoLockVersion('[[package]]\nname = "other"\nversion = "1.0.0"\n', 'crystal-ball', '2.0.0'),
    /Could not find crystal-ball package version/
  );
});
