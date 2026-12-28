import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyReleaseProvenance, createGithubReleaseReader } from '../scripts/release-provenance.mjs';

const repo = 'bradleybond512/crystal-ball';
const version = '2.25.148';
const tag = 'v' + version;
const commit = 'a'.repeat(40);
const tagObject = 'b'.repeat(40);
const ref = 'refs/tags/' + tag;
const workflow = '.github/workflows/build-desktop.yml';
const manifestName = 'release-manifest.json';
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assetFacts = (id, name, bytes, platform) => ({ id, name, size: bytes.length, sha256: sha(bytes), ...(platform ? { platform } : {}) });
const copy = value => structuredClone(value);

function fixture() {
  const macBytes = Buffer.from('synthetic mac fixture, not an executable');
  const linuxBytes = Buffer.from('synthetic linux fixture, not an executable');
  const mac = assetFacts(11, 'Crystal.Ball_2.25.148_aarch64.dmg', macBytes, 'macOS-ARM64');
  const linux = assetFacts(12, 'Crystal Ball_2.25.148_amd64.AppImage', linuxBytes, 'Linux-x64');
  const manifest = {
    version, variant: 'full', tag, commitSha: commit, generatedAt: '2026-12-28T00:00:00.000Z',
    capabilities: { schemaVersion: 1, sourceCommit: commit, components: {
      desktop: { version, bundled: true, variant: 'full' },
      companion: { sourceCommit: commit, bundled: false, requiresSeparateInstallation: true },
    } },
    assets: [
      { name: mac.name, path: '/fictional/build/mac', size: mac.size, sha256: mac.sha256,
        nativeIdentity: { productName: 'Crystal Ball', identifier: 'com.bradleybond.crystalball', version } },
      { name: linux.name, path: '/fictional/build/linux', size: linux.size, sha256: linux.sha256 },
    ],
  };
  const localManifest = encode(manifest);
  const expected = {
    repo, repositoryId: 101, version, variant: 'full', tag, tagObjectSha: tagObject, commitSha: commit,
    run: { id: 202, attempt: 1, event: 'push', sourceRef: ref },
    release: { id: 303, draft: true, prerelease: false, immutable: false },
    platforms: ['macOS-ARM64', 'Linux-x64'],
    manifest: assetFacts(10, manifestName, localManifest),
    assets: [mac, linux],
  };
  const facts = [expected.manifest, ...expected.assets];
  const remoteAssets = facts.map(asset => ({ id: asset.id, name: asset.name, size: asset.size,
    digest: 'sha256:' + asset.sha256, state: 'uploaded' }));
  const snapshot = {
    repository: { id: expected.repositoryId, full_name: repo },
    tagRef: { ref, object: { type: 'tag', sha: tagObject } },
    tag: { sha: tagObject, tag, object: { type: 'commit', sha: commit } },
    run: { id: expected.run.id, run_attempt: 1, event: 'push', head_sha: commit, head_branch: tag,
      path: workflow, status: 'completed', conclusion: 'success', repository: { id: 101, full_name: repo },
      head_repository: { id: 101, full_name: repo } },
    release: { id: 303, tag_name: tag, draft: true, prerelease: false, immutable: false, assets: copy(remoteAssets) },
    assets: copy(remoteAssets),
  };
  const resultFor = asset => [{
    verificationResult: {
      signature: { certificate: {
        issuer: 'https://token.actions.githubusercontent.com', runnerEnvironment: 'github-hosted',
        sourceRepositoryURI: 'https://github.com/' + repo, sourceRepositoryIdentifier: '101',
        sourceRepositoryDigest: commit, sourceRepositoryRef: ref, buildTrigger: 'push',
        buildSignerURI: 'https://github.com/' + repo + '/' + workflow + '@' + ref,
        buildSignerDigest: commit, buildConfigURI: 'https://github.com/' + repo + '/' + workflow + '@' + ref,
        buildConfigDigest: commit, runInvocationURI: 'https://github.com/' + repo + '/actions/runs/202/attempts/1',
      } },
      verifiedTimestamps: [{ timestamp: '2026-12-28T00:00:00Z', type: 'Tlog' }],
      statement: { predicateType: 'https://slsa.dev/provenance/v1', subject: [{ name: 'fictional/' + asset.name, digest: { sha256: asset.sha256 } }] },
    },
  }];
  let observations = 0;
  const calls = [];
  const state = {
    expected, snapshot, manifest, localManifest, uploadedManifest: Buffer.from(localManifest),
    observe: () => copy(snapshot),
    attest: asset => resultFor(asset),
    localAsset: asset => ({ size: asset.size, sha256: asset.sha256 }),
    readers: {
      observe: async () => { observations++; return state.observe(observations); },
      readUploadedManifest: async asset => { calls.push(['uploaded', asset.id]); return state.uploadedManifest; },
      readLocalManifest: async () => state.localManifest,
      readLocalAsset: async asset => state.localAsset(asset),
      verifyAttestation: async asset => state.attest(asset),
    },
    calls, observations: () => observations,
  };
  return state;
}
const verify = f => verifyReleaseProvenance(f.expected, f.readers);

test('matches independent manifest bytes, exact draft metadata, each asset and a second observation', async () => {
  const f = fixture();
  const result = await verify(f);
  assert.equal(result.commitSha, commit);
  assert.equal(result.releaseId, 303);
  assert.deepEqual(result.platforms, ['macOS-ARM64', 'Linux-x64']);
  assert.deepEqual(result.withheldPlatforms.sort(), ['Linux-ARM64', 'Windows-x64', 'macOS-x64'].sort());
  assert.equal(f.observations(), 2);
  assert.deepEqual(f.calls, [['uploaded', 10]], 'only the manifest may be downloaded');
  assert.equal(result.localCandidateAttestedAssets.length, 3);
  assert.equal(result.uploadedExecutableBytesVerified, false);
  assert.equal(result.nativeAcceptanceVerified, false);
  assert.equal(result.tagProtectionVerified, false);
  assert.equal(result.publicationAuthorized, false);
});

test('fails closed on wrong or moved annotated tag, wrong repo, run or draft identity/state', async () => {
  const mutations = [
    s => { s.repository.id++; },
    s => { s.tagRef.object.type = 'commit'; },
    s => { s.tagRef.object.sha = 'c'.repeat(40); },
    s => { s.tag.object.type = 'tag'; },
    s => { s.tag.object.sha = 'c'.repeat(40); },
    s => { s.tag.tag = 'v2.25.147'; },
    s => { s.run.head_sha = 'c'.repeat(40); },
    s => { s.run.run_attempt++; },
    s => { s.run.path = '.github/workflows/untrusted.yml'; },
    s => { s.run.head_repository.id++; },
    s => { s.run.conclusion = 'failure'; },
    s => { s.release.id++; },
    s => { s.release.draft = false; },
    s => { s.release.tag_name = 'v2.25.147'; },
    s => { delete s.release.immutable; },
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f.snapshot);
    await assert.rejects(verify(f), /release-provenance/);
    assert.equal(f.calls.length, 0, 'invalid metadata must fail before downloading any asset');
  }
  const f = fixture(); f.observe = n => {
    const s = copy(f.snapshot); if (n === 2) s.tag.object.sha = 'c'.repeat(40); return s;
  };
  await assert.rejects(verify(f), /tag/);
});

test('rejects mismatched, noncanonical and self-consistent wrong-source manifests', async () => {
  for (const mutate of [
    f => { f.uploadedManifest = Buffer.concat([f.uploadedManifest, Buffer.from(' ')]); },
    f => { f.expected.manifest.sha256 = 'f'.repeat(64); },
    f => { f.localManifest = Buffer.from('not JSON'); },
    f => { f.expected.variant = 'tech'; },
    f => { f.expected.platforms.push('Windows-x64'); },
  ]) {
    const f = fixture(); mutate(f); await assert.rejects(verify(f), /release-provenance/);
  }
  // Both manifest byte hashes and remote metadata are internally consistent,
  // but none of these claims authorizes a different source commit.
  const f = fixture();
  f.manifest.commitSha = 'c'.repeat(40);
  f.localManifest = f.uploadedManifest = encode(f.manifest);
  f.expected.manifest.size = f.localManifest.length;
  f.expected.manifest.sha256 = sha(f.localManifest);
  for (const assets of [f.snapshot.assets, f.snapshot.release.assets]) {
    assets[0].size = f.localManifest.length;
    assets[0].digest = 'sha256:' + sha(f.localManifest);
  }
  await assert.rejects(verify(f), /manifest source/);
});

test('rejects missing, extra, swapped, altered and canonical-colliding asset metadata', async () => {
  for (const mutate of [
    s => s.assets.pop(),
    s => s.assets.push({ ...s.assets[1], id: 99, name: 'extra.zip' }),
    s => { s.assets[1].id = 99; },
    s => { s.assets[1].size++; },
    s => { s.assets[1].digest = 'sha256:' + 'f'.repeat(64); },
    s => { delete s.assets[1].digest; },
    s => { s.assets[1].state = 'new'; },
    s => { s.assets[1].name = 'Crystal Ball_2.25.148_aarch64.dmg'; },
    s => s.assets.push({ ...s.assets[1], id: 99, name: 'Crystal Ball_2.25.148_aarch64.dmg' }),
  ]) {
    const f = fixture(); mutate(f.snapshot); await assert.rejects(verify(f), /asset/);
  }
  const f = fixture();
  f.localAsset = asset => ({ size: asset.size, sha256: 'f'.repeat(64) });
  await assert.rejects(verify(f), /local asset/);
});

test('rejects unsupported or missing attestation evidence; signed subject and certificate must match exact candidate', async () => {
  const mutations = [
    r => { r.length = 0; },
    r => { delete r[0].verificationResult.signature; },
    r => { r[0].verificationResult.signature.certificate.sourceRepositoryURI = 'https://github.com/example/other'; },
    r => { r[0].verificationResult.signature.certificate.sourceRepositoryIdentifier = '999'; },
    r => { r[0].verificationResult.signature.certificate.sourceRepositoryDigest = 'c'.repeat(40); },
    r => { r[0].verificationResult.signature.certificate.sourceRepositoryRef = ref.toUpperCase(); },
    r => { r[0].verificationResult.signature.certificate.buildSignerURI = 'https://github.com/example/untrusted'; },
    r => { r[0].verificationResult.signature.certificate.runInvocationURI += '0'; },
    r => { r[0].verificationResult.signature.certificate.runnerEnvironment = 'self-hosted'; },
    r => { r[0].verificationResult.statement.subject[0].digest.sha256 = 'f'.repeat(64); },
    r => { r[0].verificationResult.statement.subject[0].name = 'other'; },
    r => { r[0].verificationResult.statement.subject.push(copy(r[0].verificationResult.statement.subject[0])); },
    r => { r[0].verificationResult.statement.predicateType = 'unknown'; },
    r => { r[0].verificationResult.verifiedTimestamps = []; },
  ];
  for (const mutate of mutations) {
    const f = fixture(); const good = f.attest;
    f.attest = asset => { const result = good(asset); mutate(result); return result; };
    await assert.rejects(verify(f), /attestation/);
  }
});

test('metadata and attestation reader failures, missing readers and post-verification movement stop acceptance', async () => {
  for (const field of ['observe', 'readLocalManifest', 'readUploadedManifest', 'readLocalAsset', 'verifyAttestation']) {
    const f = fixture();
    f.readers[field] = async () => { throw new Error('synthetic failure'); };
    await assert.rejects(verify(f), /release-provenance/);
  }
  const f = fixture(); f.observe = n => {
    const s = copy(f.snapshot); if (n === 2) s.assets[1].id = 888; return s;
  };
  await assert.rejects(verify(f), /asset/);
});

test('live reader adapter is bounded and only requests the selected manifest, using local attestation file', async () => {
  const f = fixture(); const commands = [];
  const reader = createGithubReleaseReader(f.expected, '/fictional/approved-directory', {
    api: async (endpoint, options) => {
      commands.push([endpoint, options]);
      if (endpoint.endsWith('/releases/assets/10')) return f.uploadedManifest;
      const base = 'repos/' + repo;
      const mapping = new Map([
        [base, f.snapshot.repository],
        [base + '/git/ref/tags/' + tag, f.snapshot.tagRef],
        [base + '/git/tags/' + tagObject, f.snapshot.tag],
        [base + '/actions/runs/202', f.snapshot.run],
        [base + '/releases/303', f.snapshot.release],
        [base + '/releases/303/assets?per_page=100', f.snapshot.assets],
      ]);
      assert.ok(mapping.has(endpoint), 'unexpected endpoint ' + endpoint);
      return copy(mapping.get(endpoint));
    },
    localEvidence: async (_root, asset) => ({ size: asset.size, sha256: asset.sha256 }),
    attestation: async (_root, asset, args) => { commands.push(['attestation', args]); return f.attest(asset); },
  });
  await assert.rejects(reader.readUploadedManifest(f.expected.manifest), /manifest/);
  await reader.observe();
  assert.equal(commands.length, 6);
  assert.ok((await reader.readUploadedManifest(f.expected.manifest)).equals(f.uploadedManifest));
  await assert.rejects(reader.readUploadedManifest(f.expected.assets[0]), /manifest/);
  await reader.verifyAttestation(f.expected.assets[0]);
  assert.equal(commands[6][0], 'repos/' + repo + '/releases/assets/10');
  assert.equal(commands[6][1].binary, true);
  const args = commands[7][1];
  assert.ok(args.includes('--source-digest') && args.includes(commit));
  assert.ok(args.includes('--source-ref') && args.includes(ref));
  assert.ok(args.includes('--signer-workflow') && args.includes(repo + '/' + workflow));
  assert.ok(args.includes('--deny-self-hosted-runners'));
});

test('candidate reader hashes actual tiny synthetic bytes and rejects redirected and ambiguous local files', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'release-provenance-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = fixture();
  const asset = f.expected.assets[0];
  const file = path.join(dir, asset.name);
  const manifest = path.join(dir, manifestName);
  await writeFile(file, 'synthetic mac fixture, not an executable');
  await writeFile(manifest, f.localManifest);
  const reader = createGithubReleaseReader(f.expected, dir, {
    api: async () => { throw new Error('offline fixture: no GitHub requests'); },
    attestation: async () => { throw new Error('offline fixture: no verifier invocation'); },
  });
  assert.deepEqual(await reader.readLocalAsset(asset), { size: asset.size, sha256: asset.sha256 });
  assert.ok((await reader.readLocalManifest()).equals(f.localManifest));
  const hard = path.join(dir, 'synthetic-hardlink');
  await link(file, hard);
  await assert.rejects(reader.readLocalAsset(asset), /regular/);
  await rm(hard); await rm(file);
  await symlink(manifest, file);
  await assert.rejects(reader.readLocalAsset(asset), /symlink/);
});

test('rejects canonical name collisions, unsupported platforms and a signature without its offered package', async () => {
  for (const mutate of [
    e => e.assets.push({ ...e.assets[0], id: 99, name: 'Crystal Ball_2.25.148_aarch64.dmg' }),
    e => { e.assets[0].platform = 'macOS-x64'; },
    e => { e.assets[0].name = 'Crystal.Ball_2.25.148_aarch64.dmg.sig'; },
    e => { e.assets[0].name = 'Crystal.Ball_2.25.148_aarch64.zip'; },
    e => { e.assets[0].name = '../Crystal.Ball_2.25.148_aarch64.dmg'; },
    e => { e.platforms = ['macOS-ARM64']; },
    e => { e.commitSha += '\n'; },
    e => { e.commitSha = [commit]; },
    e => { e.tagObjectSha += '\n'; },
    e => { e.version += '\n'; e.tag += '\n'; },
    e => { e.assets[0].sha256 += '\n'; },
    e => { e.assets[0].sha256 = [e.assets[0].sha256]; },

  ]) {
    const f = fixture(); mutate(f.expected); await assert.rejects(verify(f), /release-provenance/);
    assert.equal(f.observations(), 0);
  }
});

test('rejects noncanonical duplicate-key bytes even when independently supplied digest and metadata agree', async () => {
  const f = fixture();
  const duplicate = f.localManifest.toString('utf8').replace('{\n', '{\n  "version": "0.0.0",\n');
  f.localManifest = f.uploadedManifest = Buffer.from(duplicate);
  Object.assign(f.expected.manifest, { size: f.localManifest.length, sha256: sha(f.localManifest) });
  for (const assets of [f.snapshot.assets, f.snapshot.release.assets]) {
    Object.assign(assets[0], { size: f.localManifest.length, digest: 'sha256:' + sha(f.localManifest) });
  }
  await assert.rejects(verify(f), /noncanonical/);
});
