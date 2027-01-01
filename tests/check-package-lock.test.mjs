import test from 'node:test';
import assert from 'node:assert/strict';

import { findMissingPackageLockVersions } from '../scripts/check-package-lock.mjs';

test('findMissingPackageLockVersions accepts valid package entries', () => {
  const failures = findMissingPackageLockVersions({
 packages: {
 '': { name: 'crystal-ball', version: '2.5.25' },
 'node_modules/esbuild': { version: '0.27.3', dev: true },
 'node_modules/example-link': { link: true }
 },
 dependencies: {
 esbuild: { version: '0.27.3' },
 'example-link': { link: true }
 }
  });

  assert.deepEqual(failures, []);
});

test('findMissingPackageLockVersions ignores optional package entries but still reports dependency entries with empty versions', () => {
  const failures = findMissingPackageLockVersions({
 packages: {
 '': { name: 'crystal-ball', version: '2.5.25' },
 'node_modules/@esbuild/linux-mips64el': { optional: true, version: '' },
 'node_modules/@esbuild/win32-ia32': { optional: true }
 },
 dependencies: {
 '@esbuild/linux-mips64el': { version: '' },
 '@esbuild/win32-ia32': {}
 }
  });

  assert.deepEqual(failures, [
 'dependencies.@esbuild/linux-mips64el',
 'dependencies.@esbuild/win32-ia32'
  ]);
});

test('findMissingPackageLockVersions reports missing, whitespace, non-string, and null required versions', () => {
  const fixture = {
 packages: {
 '': { version: null },
 'node_modules/missing-pkg': {},
 'node_modules/whitespace-pkg': { version: '   \t\n ' },
 'node_modules/number-pkg': { version: 123 },
 'node_modules/bool-pkg': { version: true },
 'node_modules/null-pkg': { version: null },
 'node_modules/link-pkg': { link: true, version: null },
 'node_modules/optional-pkg': { optional: true, version: '   ' },
 'node_modules/valid-pkg': { version: '1.0.0' }
 },
 dependencies: {
 'missing-dep': {},
 'whitespace-dep': { version: '  ' },
 'number-dep': { version: 456 },
 'object-dep': { version: {} },
 'null-dep': { version: null },
 'link-dep': { link: true, version: null },
 'valid-dep': { version: '2.0.0' }
 }
  };
  const snapshot = structuredClone(fixture);

  const failures = findMissingPackageLockVersions(fixture);

  assert.deepEqual(failures, [
 'packages.node_modules/missing-pkg',
 'packages.node_modules/whitespace-pkg',
 'packages.node_modules/number-pkg',
 'packages.node_modules/bool-pkg',
 'packages.node_modules/null-pkg',
 'dependencies.missing-dep',
 'dependencies.whitespace-dep',
 'dependencies.number-dep',
 'dependencies.object-dep',
 'dependencies.null-dep'
  ]);
  assert.deepEqual(fixture, snapshot);
});

test('findMissingPackageLockVersions handles empty lockfile objects without mutating input', () => {
  const fixture = {};
  const failures = findMissingPackageLockVersions(fixture);
  assert.deepEqual(failures, []);
  assert.deepEqual(fixture, {});
});
