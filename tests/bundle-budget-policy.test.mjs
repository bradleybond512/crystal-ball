import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = path.resolve(import.meta.dirname, '..');
const policyPath = path.join(repoRoot, 'scripts', 'bundle-budget-policy.mjs');

test('bundle budget policy resolves exact manifest chunk names independent of entry order', async () => {
  assert.equal(
    existsSync(policyPath),
    true,
    'bundle budget policy module should provide manifest-based chunk resolution',
  );

  const { resolveManifestChunkFile } = await import(pathToFileURL(policyPath).href);
  const manifest = {
    '_panels-security.js': { file: 'assets/panels-security-AAAA1111.js', name: 'panels-security' },
    '_panels.js': { file: 'assets/panels-BBBB2222.js', name: 'panels' },
    '_panels-analysis.js': { file: 'assets/panels-analysis-CCCC3333.js', name: 'panels-analysis' },
  };

  assert.equal(resolveManifestChunkFile(manifest, 'panels'), 'assets/panels-BBBB2222.js');
  assert.equal(
    resolveManifestChunkFile(Object.fromEntries(Object.entries(manifest).reverse()), 'panels'),
    'assets/panels-BBBB2222.js',
  );
});

test('bundle budget policy rejects missing and duplicate exact manifest names', async () => {
  assert.equal(existsSync(policyPath), true);
  const { resolveManifestChunkFile } = await import(pathToFileURL(policyPath).href);

  assert.throws(
    () => resolveManifestChunkFile({ other: { file: 'assets/panels-AAAA1111.js', name: 'other' } }, 'panels'),
    /exactly one manifest chunk named "panels"; found 0/,
  );
  assert.throws(
    () => resolveManifestChunkFile({
      first: { file: 'assets/one.js', name: 'panels' },
      second: { file: 'assets/two.js', name: 'panels' },
    }, 'panels'),
    /exactly one manifest chunk named "panels"; found 2/,
  );
});

function startupManifest() {
  return {
    'index.html': {
      file: 'assets/bootstrap-fixture.js', name: 'bootstrap', src: 'index.html',
      isEntry: true, dynamicImports: ['src/main.ts'],
    },
    'src/main.ts': {
      file: 'assets/main-fixture.js', name: 'main', src: 'src/main.ts', isDynamicEntry: true,
    },
  };
}

function checkSize(cwd) {
  const result = spawnSync(process.execPath, ['scripts/check-bundle-size.mjs'], {
    cwd, encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
  });
  assert.ifError(result.error);
  return result;
}

test('bundle CLI rejects an eager preload regression while all other size caps still pass', { timeout: 30_000 }, () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'bundle-eager-budget-'));
  try {
    mkdirSync(path.join(fixture, 'scripts'));
    const assetsDir = path.join(fixture, 'dist', 'assets');
    mkdirSync(assetsDir, { recursive: true });
    copyFileSync(path.join(repoRoot, 'scripts', 'check-bundle-size.mjs'), path.join(fixture, 'scripts', 'check-bundle-size.mjs'));
    const entry = Buffer.from('export const ready = true;\n');
    const assets = new Map([['main-fixture.js', entry]]);
    for (let chunk = 1; chunk <= 4; chunk++) {
      const bytes = Buffer.alloc(800 * 1024);
      let state = chunk;
      for (let index = 0; index < bytes.length; index++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        bytes[index] = state & 255;
      }
      assets.set(`payload-${chunk}.js`, Buffer.from(`export default ${JSON.stringify(bytes.toString('base64'))};\n`));
    }
    const gzipSizes = [...assets.values()].map(value => gzipSync(value).length);
    assert.ok(gzipSizes[0] < 460 * 1024, 'entry must stay below its independent cap');
    assert.ok(gzipSizes.slice(1).every(size => size > 760 * 1024 && size < 900 * 1024), 'payloads must be near 800 KiB and below the 1200 KiB chunk cap');
    const bootstrap = Buffer.from('void import("./main-fixture.js");');
    assets.set('bootstrap-fixture.js', bootstrap);
    const total = gzipSizes.reduce((sum, size) => sum + size, gzipSync(bootstrap).length);
    assert.ok(total < 6 * 1024 * 1024, 'all assets must stay below the total cap');
    assert.ok(total - gzipSizes[4] < 2.85 * 1024 * 1024, 'three preloads must fit the eager cap');
    assert.ok(total > 2.85 * 1024 * 1024, 'four preloads must exceed only the eager cap');
    for (const [name, content] of assets) writeFileSync(path.join(assetsDir, name), content);
    const hashes = () => [...assets.keys()].map(name => createHash('sha256').update(readFileSync(path.join(assetsDir, name))).digest('hex'));
    const initialHashes = hashes();
    const manifest = startupManifest();
    for (let chunk = 1; chunk <= 4; chunk++) {
      manifest[`payload-${chunk}`] = { file: `assets/payload-${chunk}.js` };
    }
    mkdirSync(path.join(fixture, 'dist', '.vite'));
    const manifestFile = path.join(fixture, 'dist', '.vite', 'manifest.json');
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const threePreloads = '<script type="module" src="/assets/bootstrap-fixture.js"></script>\n'
      + [1, 2, 3].map(chunk => `<link rel="modulepreload" href="/assets/payload-${chunk}.js">`).join('\n');
    const htmlPath = path.join(fixture, 'dist', 'index.html');
    writeFileSync(htmlPath, threePreloads);
    const check = () => checkSize(fixture);
    const below = check();
    assert.ifError(below.error);
    assert.equal(below.status, 0, below.stdout + below.stderr);
    assert.match(below.stdout, /eager:.*\/ 2\.85 MB.*\(5 chunks,/);
    assert.match(below.stdout, /All bundle-size policies satisfied/);

    writeFileSync(htmlPath, threePreloads + '\n<link rel="modulepreload" href="/assets/payload-4.js">');
    assert.deepEqual(hashes(), initialHashes, 'preloading must not change any asset bytes');
    const above = check();
    assert.ifError(above.error);
    assert.equal(above.status, 1, `Only the eager path grew: ${above.stdout}${above.stderr}`);
    assert.match(above.stdout, /eager:.*\/ 2\.85 MB.*\(6 chunks,/);
    const violations = above.stderr.split('\n').filter(line => line.startsWith('  - '));
    assert.equal(violations.length, 1, above.stderr);
    assert.match(violations[0], /Eager startup JS .* > 2\.85 MB budget across 6 chunk\(s\)/);
    assert.deepEqual(hashes(), initialHashes, 'the checker must leave assets unchanged');

    writeFileSync(htmlPath, threePreloads);
    manifest['src/main.ts'].imports = ['payload-1'];
    manifest['payload-1'].imports = ['payload-4'];
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const transitive = check();
    assert.equal(transitive.status, 1, transitive.stdout + transitive.stderr);
    assert.match(transitive.stderr, /Eager startup JS .* > 2\.85 MB budget across 6 chunk\(s\)/);
    assert.deepEqual(hashes(), initialHashes, 'changing startup imports must not modify the payloads');

    writeFileSync(htmlPath, '<script type="module" src="/assets/bootstrap-fixture.js"></script>');
    manifest['src/main.ts'].imports = [];
    manifest['src/main.ts'].file = 'assets/payload-4.js';
    manifest['payload-4'].file = 'assets/main-fixture.js';
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const oversizedMain = check();
    assert.equal(oversizedMain.status, 1, oversizedMain.stdout + oversizedMain.stderr);
    assert.match(oversizedMain.stderr, /Main entry payload-4\.js .* > 460(?:\.0)? KB limit/);

    writeFileSync(htmlPath, '<script type="module" src="/assets/payload-4.js"></script>');
    manifest['src/main.ts'].file = 'assets/main-fixture.js';
    manifest['index.html'].file = 'assets/payload-4.js';
    manifest['payload-4'].file = 'assets/bootstrap-fixture.js';
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const oversizedBootstrap = check();
    assert.equal(oversizedBootstrap.status, 1, oversizedBootstrap.stdout + oversizedBootstrap.stderr);
    assert.match(oversizedBootstrap.stderr, /Bootstrap entry payload-4\.js .* > 460\.0 KB limit/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function startupFixture(t) {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'bundle-startup-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  for (const dir of ['scripts', 'dist/.vite', 'dist/assets']) mkdirSync(path.join(fixture, dir), { recursive: true });
  copyFileSync(path.join(repoRoot, 'scripts/check-bundle-size.mjs'), path.join(fixture, 'scripts/check-bundle-size.mjs'));
  writeFileSync(path.join(fixture, 'dist/index.html'), [
    '<script type="module" src="/assets/bootstrap-fixture.js"></script>',
    '<link rel="modulepreload" href="/assets/preload.js">',
    '<link rel="modulepreload" href="/assets/shared.js">',
  ].join('\n'));
  const manifest = startupManifest();
  manifest['index.html'].imports = ['prelude'];
  manifest['index.html'].dynamicImports.push('optional');
  manifest['src/main.ts'].imports = ['app'];
  manifest['src/main.ts'].dynamicImports = ['lazy'];
  manifest.prelude = { file: 'assets/prelude.js', imports: ['shared'] };
  manifest.app = { file: 'assets/app.js', imports: ['shared', 'leaf'] };
  manifest.shared = { file: 'assets/shared.js', imports: ['app'] };
  for (const key of ['leaf', 'preload', 'optional', 'lazy']) manifest[key] = { file: `assets/${key}.js` };
  for (const { file } of Object.values(manifest)) writeFileSync(path.join(fixture, 'dist', file), 'export {};');
  const check = () => {
    writeFileSync(path.join(fixture, 'dist/.vite/manifest.json'), JSON.stringify(manifest));
    return checkSize(fixture);
  };
  return { fixture, manifest, check };
}

test('startup counts both static graphs and HTML preloads once through cycles, excluding optional imports', t => {
  const { check } = startupFixture(t);
  const result = check();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /eager:.*\(7 chunks,/);
});

test('startup fails closed for missing manifest, either missing root and missing transitive output', t => {
  const { fixture, manifest, check } = startupFixture(t);
  const missing = checkSize(fixture);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /manifest/i);
  for (const key of ['index.html', 'src/main.ts', 'leaf']) {
    const saved = manifest[key];
    delete manifest[key];
    const result = check();
    assert.notEqual(result.status, 0, key);
    assert.ok(result.stderr.includes(key), result.stderr);
    manifest[key] = saved;
  }
  manifest.app.imports = 'leaf';
  const malformed = check();
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /app/);
  manifest.app.imports = ['shared', 'leaf'];
  rmSync(path.join(fixture, 'dist/assets/leaf.js'));
  const absent = check();
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /leaf\.js/);
});

test('startup cannot silently omit an HTML-only modulepreload missing from disk', t => {
  const { fixture, check } = startupFixture(t);
  rmSync(path.join(fixture, 'dist/assets/preload.js'));
  const absent = check();
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /preload\.js/);
});

test('startup rejects HTML missing its manifest launcher even when the application is present', t => {
  const { fixture, check } = startupFixture(t);
  writeFileSync(path.join(fixture, 'dist/index.html'), '<script type="module" src="/assets/main-fixture.js"></script>');
  const result = check();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /index\.html/);
});
