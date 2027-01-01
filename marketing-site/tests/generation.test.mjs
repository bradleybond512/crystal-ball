import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deriveSpecs, projectMetrics, generateSiteData, generateFromFiles, resolveRelease } from '../scripts/generate-site-data.mjs';

const github = 'https://github.com/bradleybond512/crystal-ball';
const metrics = { schemaVersion: 1, panels: { full: { catalog: 2, defaultEnabled: 1 }, tech: { catalog: 1, defaultEnabled: 1 }, finance: { catalog: 1, defaultEnabled: 0 }, happy: { catalog: 1, defaultEnabled: 1 } }, mcp: { total: 3, read: 2, analystAdditional: 1, categories: 2 }, variants: 4, desktopBuildFamilies: 2 };
const workflowSource = `jobs:
  build-tauri:
    strategy:
      matrix:
        include:
          - platform: macos-15
            node_target: 'aarch64-apple-darwin'
          - platform: macos-latest
            node_target: 'x86_64-apple-darwin'
          - platform: windows-latest
            node_target: 'x86_64-pc-windows-msvc'`;
const base = { urls: { github }, release: { version: 'old', appleSilicon: 'stale.dmg' }, counts: { panels: { full: -1 } } };
const input = { base, metrics, tauriConfig: { bundle: { macOS: {} } }, workflowSource };
const asset = { name: 'Crystal.Ball_3.0_arm64.dmg', size: 12345, browser_download_url: `${github}/releases/download/v3.0/Crystal.Ball_3.0_arm64.dmg` };
const manifestAsset = { name: 'release-manifest.json', size: 200, browser_download_url: `${github}/releases/download/v3.0/release-manifest.json` };
const latest = { tag_name: 'v3.0', published_at: '2026-10-18T00:00:00Z', assets: [asset, manifestAsset] };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

test('canonical metrics preserve catalog versus configured default, and MCP profile counts', () => {
  assert.deepEqual(projectMetrics(metrics), { panels: { full: 2, tech: 1, finance: 1, happy: 1 }, mcp: { total: 3, read: 2, analyst: 1, categories: 2 }, editions: 4, platforms: 2 });
});

test('invalid canonical metrics fail before release discovery', async () => {
  for (const mutate of [m => { m.schemaVersion++; }, m => { delete m.panels.tech; }, m => { m.panels.full.defaultEnabled = 3; }, m => { m.mcp.analystAdditional++; }, m => { m.variants--; }, m => { m.desktopBuildFamilies++; }]) {
    const invalid = structuredClone(metrics);
    mutate(invalid);
    let calls = 0;
    await assert.rejects(generateSiteData({ ...input, metrics: invalid, fetchImpl: async () => { calls++; return json(latest); } }));
    assert.equal(calls, 0);
  }
});

test('file generation rejects stale inventory or README before fetch or output', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cb-public-metrics-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = path.join(root, 'marketing-site');
  const files = ['config/public-metrics.json', 'README.md', 'src-tauri/tauri.conf.json', '.github/workflows/build-desktop.yml', 'marketing-site/data/site.json'];
  for (const name of files) {
    const destination = path.join(root, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, await readFile(new URL(`../../${name}`, import.meta.url)));
  }
  const snapshot = path.join(root, 'config/public-metrics.json');
  const readme = path.join(root, 'README.md');
  const pristine = await readFile(snapshot, 'utf8');
  const originalReadme = await readFile(readme, 'utf8');
  let calls = 0;
  const fetchImpl = async () => { calls++; return json({}, 503); };
  const output = path.join(site, 'data/generated.json');
  const options = { fetchImpl };
  const changed = JSON.parse(pristine);
  changed.panels.full.catalog++;
  await writeFile(snapshot, JSON.stringify(changed, null, 2) + '\n');
  await assert.rejects(generateFromFiles(site, options), /public-metrics.json is stale/);
  await writeFile(snapshot, pristine);
  await writeFile(readme, originalReadme.replace('<!-- BEGIN GENERATED PUBLIC METRICS -->', 'missing marker'));
  await assert.rejects(generateFromFiles(site, options), /metrics start marker/);
  assert.equal(calls, 0);
  await assert.rejects(access(output), { code: 'ENOENT' });
  await writeFile(readme, originalReadme);
  const generated = await generateFromFiles(site, options);
  assert.equal(calls, 1);
  assert.deepEqual(generated.counts, projectMetrics(JSON.parse(pristine)));
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), generated);
});

test('specs use explicit minimums and build targets, not runner OS versions', () => {
  const specs = deriveSpecs({ bundle: { macOS: { minimumSystemVersion: '14.0' } } }, workflowSource + "\nplatform: 'ubuntu-24.04'");
  assert.equal(specs.platforms[0].minimumOS, '14.0');
  assert.deepEqual(specs.platforms[0].architectures, ['aarch64', 'x86_64']);
  assert.equal(specs.platforms[1].minimumOS, null);
  assert.equal(specs.platforms.some((platform) => platform.id === 'Linux'), false);
});

test('desktop matrix preserves both architectures when one scalar becomes unquoted', async () => {
  const source = workflowSource.replace("'x86_64-apple-darwin'", 'x86_64-apple-darwin # active');
  const data = await generateSiteData({ ...input, workflowSource: source, fetchImpl: async () => json({}, 503) });
  assert.deepEqual(data.specs.platforms[0].architectures, ['aarch64', 'x86_64']);
});

for (const [context, extra] of [
  ['a comment', "\n          # node_target: 'aarch64-pc-windows-msvc'"],
  ['a similar key', "\n            previous_node_target: 'aarch64-pc-windows-msvc'"],
  ['another job', `
  diagnostic:
    strategy:
      matrix:
        include:
          - platform: windows-latest
            node_target: 'aarch64-pc-windows-msvc'`],
  ['a script', `
    steps:
      - run: |
          node_target: 'aarch64-pc-windows-msvc'`],
]) {
  test(`desktop matrix excludes architecture text in ${context}`, () => {
    const specs = deriveSpecs(input.tauriConfig, workflowSource + extra);
    assert.deepEqual(specs.platforms.find(platform => platform.id === 'Windows').architectures, ['x86_64']);
  });
}

for (const [kind, field] of [
  ['missing', ''], ['null', 'node_target: null'], ['array', 'node_target: [bad]'], ['unknown', 'node_target: unknown'],
]) {
  test(`desktop matrix rejects ${kind} targets before release discovery`, async () => {
    const source = workflowSource + '\n          - platform: ubuntu-latest\n            ' + field;
    let calls = 0;
    await assert.rejects(generateSiteData({
      ...input, workflowSource: source, fetchImpl: async () => { calls++; return json({}, 503); },
    }));
    assert.equal(calls, 0);
  });
}

test('latest release assets and checksums come from API and matching manifest', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return json(url.endsWith('/latest') ? latest : { tag: latest.tag_name, assets: [{ name: asset.name.replace('Crystal.Ball', 'Crystal Ball'), size: asset.size, sha256: 'a'.repeat(64) }] });
  };
  const data = await generateSiteData({ ...input, fetchImpl });
  assert.equal(data.release.available, true);
  assert.equal(data.release.version, '3.0');
  assert.equal(data.release.assets.appleSilicon.url, asset.browser_download_url);
  assert.equal(data.release.assets.appleSilicon.sizeBytes, asset.size);
  assert.equal(data.release.assets.appleSilicon.sha256, 'a'.repeat(64));
  assert.equal(data.release.signingStatus, 'unverified');
  assert.deepEqual(data.counts, projectMetrics(metrics));
  assert.equal(data.counts.editions, Object.keys(data.counts.panels).length);
  assert.deepEqual(data.editions[0], { id: 'full', panelCount: 2 });
  assert.equal(data.counts.platforms, data.specs.platforms.length);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((url) => !url.endsWith('.dmg')), 'no binary downloads');
});

test('API errors and timeout discard stale version-specific assets', async () => {
  for (const fetchImpl of [async () => json({}, 503), async () => { throw new DOMException('Timed out', 'TimeoutError'); }]) {
    const data = await generateSiteData({ ...input, fetchImpl });
    assert.equal(data.release.available, false);
    assert.equal(data.release.latestUrl, `${github}/releases/latest`);
    assert.deepEqual(data.release.assets, {});
    assert.equal(data.release.version, undefined);
    assert.equal(data.release.appleSilicon, undefined);
    assert.equal(data.release.manifestUrl, null);
    assert.ok(data.release.error);
    assert.equal(JSON.stringify(data).includes('stale.dmg'), false);
  }
});

test('manifest fetch failure or wrong version fails closed without stale downloads', async () => {
  for (const manifestResponse of [() => json({}, 404), () => json({ tag: 'v2.0', assets: [] })]) {
    const release = await resolveRelease({ github, fetchImpl: async (url) => url.endsWith('/latest') ? json(latest) : manifestResponse() });
    assert.equal(release.available, false);
    assert.deepEqual(release.assets, {});
    assert.equal(release.version, undefined);
  }
});

test('missing manifest and absent architectures are disclosed rather than invented', async () => {
  const release = await resolveRelease({ github, fetchImpl: async () => json({ ...latest, assets: [asset] }) });
  assert.equal(release.available, true);
  assert.equal(release.manifestAvailable, false);
  assert.equal(release.manifestUrl, null);
  assert.equal(release.assets.appleSilicon.sha256, null);
  assert.equal(release.assets.intel, undefined);
});


test('malformed asset URLs cannot become download links', async () => {
  const malicious = { ...asset, browser_download_url: asset.browser_download_url + '\" onclick=\"alert(1)' };
  const release = await resolveRelease({ github, fetchImpl: async () => json({ ...latest, assets: [malicious] }) });
  assert.equal(release.assets.appleSilicon, undefined);
  assert.deepEqual(release.assets, {});
});
