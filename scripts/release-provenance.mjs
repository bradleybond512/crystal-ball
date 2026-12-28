#!/usr/bin/env node
// Independent, read-only observation of a separately approved frozen release.
// No tag/release writes, installer downloads, execution or publication authority.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertManifestIdentity, canonicalReleaseAssetName } from './release-manifest.mjs';
import { assertReleaseIdentity } from './release-metadata.mjs';

const REPO = 'bradleybond512/crystal-ball';
const WORKFLOW = '.github/workflows/build-desktop.yml';
const MANIFEST = 'release-manifest.json';
const PREDICATE = 'https://slsa.dev/provenance/v1';
const ISSUER = 'https://token.actions.githubusercontent.com';
const PLATFORMS = ['macOS-ARM64', 'macOS-x64', 'Windows-x64', 'Linux-x64', 'Linux-ARM64'];
const MAX_MANIFEST = 256 * 1024;
const MAX_ASSET = 4 * 1024 * 1024 * 1024;
const MAX_ASSETS = 63;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function requireEvidence(condition, reason) {
  if (!condition) throw new Error('[release-provenance] ' + reason);
}

function exactKeys(value, required, optional = []) {
  return isObject(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function fullSha(value) { return typeof value === 'string' && SHA.test(value); }

function fullDigest(value) { return typeof value === 'string' && DIGEST.test(value); }

function safeName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 200
    && !name.startsWith('-') && name !== '.' && name !== '..' && !/[\/\\\u0000-\u001F\u007F]/.test(name);
}

function assertAsset(asset, manifest = false) {
  requireEvidence(exactKeys(asset, ['id', 'name', 'size', 'sha256', ...(manifest ? [] : ['platform'])]), 'invalid expected asset schema');
  requireEvidence(positiveInt(asset.id) && safeName(asset.name) && positiveInt(asset.size)
    && asset.size <= (manifest ? MAX_MANIFEST : MAX_ASSET) && fullDigest(asset.sha256), 'invalid expected asset identity');
  requireEvidence(manifest ? asset.name === MANIFEST : asset.name !== MANIFEST && PLATFORMS.includes(asset.platform), 'invalid expected asset classification');
}

function identities(assets, reason) {
  requireEvidence(Array.isArray(assets), reason);
  const names = new Set();
  const ids = new Set();
  for (const asset of assets) {
    requireEvidence(asset && safeName(asset.name) && positiveInt(asset.id), reason);
    const key = canonicalReleaseAssetName(asset.name);
    requireEvidence(!names.has(key) && !ids.has(asset.id), 'duplicate canonical asset name or ID');
    names.add(key);
    ids.add(asset.id);
  }
}

function assertExpected(input) {
  requireEvidence(exactKeys(input, ['repo', 'repositoryId', 'version', 'variant', 'tag', 'tagObjectSha', 'commitSha',
    'run', 'release', 'platforms', 'manifest', 'assets']), 'invalid expected candidate schema');
  const e = structuredClone(input);
  requireEvidence(e.repo === REPO && positiveInt(e.repositoryId) && safeName(e.version)
    && safeName(e.variant) && safeName(e.tag)
    && fullSha(e.commitSha) && fullSha(e.tagObjectSha) && e.commitSha !== e.tagObjectSha, 'invalid expected source tuple');
  try { assertReleaseIdentity(e); } catch { throw new Error('[release-provenance] invalid expected release identity'); }
  requireEvidence(Boolean(e.tag) && exactKeys(e.run, ['id', 'attempt', 'event', 'sourceRef'])
    && positiveInt(e.run.id) && positiveInt(e.run.attempt)
    && ['push', 'workflow_dispatch'].includes(e.run.event)
    && (e.run.sourceRef === 'refs/tags/' + e.tag || (e.run.event === 'workflow_dispatch' && e.run.sourceRef === 'refs/heads/main')), 'invalid expected workflow identity');
  requireEvidence(exactKeys(e.release, ['id', 'draft', 'prerelease', 'immutable']) && positiveInt(e.release.id)
    && ['draft', 'prerelease', 'immutable'].every(key => typeof e.release[key] === 'boolean')
    && !(e.release.draft && e.release.immutable), 'invalid expected release state');
  requireEvidence(Array.isArray(e.platforms) && e.platforms.length > 0 && new Set(e.platforms).size === e.platforms.length
    && e.platforms.every(platform => PLATFORMS.includes(platform)), 'invalid expected offered platforms');
  requireEvidence(Array.isArray(e.assets) && e.assets.length > 0 && e.assets.length <= MAX_ASSETS, 'invalid expected asset count');
  assertAsset(e.manifest, true);
  for (const asset of e.assets) assertAsset(asset);
  identities([e.manifest, ...e.assets], 'invalid expected asset list');
  assertPlatformCoverage(e);
  return e;
}

// Only recognized current Tauri package/architecture names are supported.
// A detached signature cannot substitute for a package in coverage.
function platformFromName(name, version) {
  const parts = canonicalReleaseAssetName(name).split(version);
  if (parts.length !== 2) return null;
  const tail = parts[1];
  const payload = tail.replace(/\.sig$/, '');
  const arch = [...payload.matchAll(/(?:^|[_.-])(aarch64|arm64|amd64|x86_64|x64)(?=[_.-]|$)/g)].map(match => match[1]);
  if (arch.length !== 1) return null;
  const arm = arch[0] === 'aarch64' || arch[0] === 'arm64';
  if (/\.(?:dmg|app\.tar\.gz)$/.test(payload)) return arm ? 'macOS-ARM64' : 'macOS-x64';
  if (/\.(?:exe|msi)$/.test(payload)) return arm ? null : 'Windows-x64';
  if (/\.(?:AppImage|deb|rpm)$/.test(payload)) return arm ? 'Linux-ARM64' : 'Linux-x64';
  return null;
}

function assertPlatformCoverage(e) {
  const packages = new Set();
  const byName = new Map(e.assets.map(asset => [canonicalReleaseAssetName(asset.name), asset]));
  for (const asset of e.assets) {
    requireEvidence(platformFromName(asset.name, e.version) === asset.platform && e.platforms.includes(asset.platform), 'unsupported or unexpected asset platform');
    if (asset.name.endsWith('.sig')) {
      const packageName = canonicalReleaseAssetName(asset.name.slice(0, -4));
      requireEvidence(byName.get(packageName)?.platform === asset.platform, 'signature has no offered package');
    } else {
      packages.add(asset.platform);
    }
  }
  requireEvidence(e.platforms.every(platform => packages.has(platform)), 'missing offered platform package');
}

function assertAssetBytes(bytes, asset, reason) {
  requireEvidence(Buffer.isBuffer(bytes) && bytes.length === asset.size && bytes.length <= MAX_MANIFEST
    && sha256(bytes) === asset.sha256, reason);
}

function parseManifest(bytes, e) {
  assertAssetBytes(bytes, e.manifest, 'local manifest bytes mismatch');
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    // The current manifest generator writes this exact encoding. Round-trip
    // equality also rejects duplicate JSON keys and unsupported formatting.
    requireEvidence(bytes.equals(Buffer.from(JSON.stringify(manifest, null, 2) + '\n')), 'noncanonical manifest bytes');
  } catch { throw new Error('[release-provenance] invalid or noncanonical manifest'); }
  requireEvidence(exactKeys(manifest, ['version', 'variant', 'tag', 'commitSha', 'generatedAt', 'capabilities', 'assets'])
    && typeof manifest.generatedAt === 'string' && Number.isFinite(Date.parse(manifest.generatedAt)), 'unsupported combined manifest schema');
  requireEvidence(['version', 'variant', 'tag', 'commitSha'].every(key => manifest[key] === e[key]), 'manifest source tuple mismatch');
  const capabilities = manifest.capabilities;
  requireEvidence(capabilities?.schemaVersion === 1 && capabilities.sourceCommit === e.commitSha
    && capabilities.components?.desktop?.version === e.version && capabilities.components.desktop.variant === e.variant
    && capabilities.components.desktop.bundled === true && capabilities.components?.companion?.sourceCommit === e.commitSha
    && capabilities.components.companion.bundled === false
    && capabilities.components.companion.requiresSeparateInstallation === true, 'manifest capability source identity mismatch');
  requireEvidence(Array.isArray(manifest.assets) && manifest.assets.length === e.assets.length, 'manifest asset count mismatch');
  const byName = new Map(e.assets.map(asset => [canonicalReleaseAssetName(asset.name), asset]));
  for (const asset of manifest.assets) {
    requireEvidence(exactKeys(asset, ['name', 'path', 'size', 'sha256'], ['nativeIdentity']) && safeName(asset.name)
      && typeof asset.path === 'string' && asset.path.length <= 4096, 'unsupported manifest asset schema');
    // The manifest's path is a producer-side label, never a local read path.
    const key = canonicalReleaseAssetName(asset.name);
    const expected = byName.get(key);
    requireEvidence(expected && asset.size === expected.size && asset.sha256 === expected.sha256, 'manifest asset identity mismatch');
    byName.delete(key);
  }
  requireEvidence(byName.size === 0, 'missing manifest asset');
  try { assertManifestIdentity(manifest); } catch { throw new Error('[release-provenance] invalid manifest product identity'); }
}

function assertRemoteAssets(actual, e) {
  identities(actual, 'invalid remote asset list');
  const facts = [e.manifest, ...e.assets];
  requireEvidence(actual.length === facts.length, 'remote asset count mismatch');
  const byId = new Map(actual.map(asset => [asset.id, asset]));
  for (const expected of facts) {
    const asset = byId.get(expected.id);
    requireEvidence(asset?.name === expected.name && asset.size === expected.size
      && asset.digest === 'sha256:' + expected.sha256 && asset.state === 'uploaded', 'remote asset identity mismatch');
  }
}

function assertRemoteRepository(snapshot, e) {
  requireEvidence(snapshot?.repository?.id === e.repositoryId && snapshot.repository.full_name === e.repo, 'remote repository identity mismatch');
  const tagRef = snapshot.tagRef;
  const tag = snapshot.tag;
  requireEvidence(tagRef?.ref === 'refs/tags/' + e.tag && tagRef.object?.type === 'tag'
    && tagRef.object.sha === e.tagObjectSha && tag?.sha === e.tagObjectSha && tag.tag === e.tag
    && tag.object?.type === 'commit' && tag.object.sha === e.commitSha, 'remote annotated tag or peeled commit mismatch');
}

function assertRemoteRun(run, e) {
  requireEvidence(run?.id === e.run.id && run.run_attempt === e.run.attempt && run.event === e.run.event
    && run.head_sha === e.commitSha && run.head_branch === e.run.sourceRef.split('/').at(-1)
    && (run.path === WORKFLOW || run.path === WORKFLOW + '@' + e.run.sourceRef)
    && run.status === 'completed' && run.conclusion === 'success', 'remote workflow run mismatch');
  requireEvidence([run.repository, run.head_repository].every(repository => repository?.id === e.repositoryId && repository.full_name === e.repo),
    'remote workflow repository mismatch');
}

function assertSnapshot(snapshot, e) {
  assertRemoteRepository(snapshot, e);
  assertRemoteRun(snapshot.run, e);
  const release = snapshot.release;
  requireEvidence(release?.id === e.release.id && release.tag_name === e.tag
    && ['draft', 'prerelease', 'immutable'].every(key => release[key] === e.release[key]), 'remote release ID or state mismatch');
  assertRemoteAssets(release.assets, e);
  assertRemoteAssets(snapshot.assets, e);
}

function certificateMatches(cert, e) {
  const repoUrl = 'https://github.com/' + e.repo;
  const workflowUrl = repoUrl + '/' + WORKFLOW + '@' + e.run.sourceRef;
  return cert?.issuer === ISSUER && cert.runnerEnvironment === 'github-hosted'
    && cert.sourceRepositoryURI === repoUrl && cert.sourceRepositoryIdentifier === String(e.repositoryId)
    && cert.sourceRepositoryDigest === e.commitSha && cert.sourceRepositoryRef === e.run.sourceRef
    && cert.buildSignerURI === workflowUrl && cert.buildSignerDigest === e.commitSha
    && cert.buildConfigURI === workflowUrl && cert.buildConfigDigest === e.commitSha
    && cert.buildTrigger === e.run.event
    && cert.runInvocationURI === repoUrl + '/actions/runs/' + e.run.id + '/attempts/' + e.run.attempt;
}

function subjectMatches(statement, asset) {
  if (statement?.predicateType !== PREDICATE || !Array.isArray(statement.subject)) return false;
  const subjects = statement.subject.filter(subject => typeof subject?.name === 'string'
    && canonicalReleaseAssetName(path.posix.basename(subject.name)) === canonicalReleaseAssetName(asset.name));
  return subjects.length === 1 && subjects[0].digest?.sha256 === asset.sha256;
}

function assertAttestation(results, asset, e) {
  requireEvidence(Array.isArray(results) && results.some(entry => {
    const result = entry?.verificationResult;
    return certificateMatches(result?.signature?.certificate, e) && Array.isArray(result.verifiedTimestamps)
      && result.verifiedTimestamps.length > 0 && result.verifiedTimestamps.every(stamp => typeof stamp?.timestamp === 'string'
        && Number.isFinite(Date.parse(stamp.timestamp))) && subjectMatches(result.statement, asset);
  }), 'missing or mismatched verified attestation subject, source or workflow');
}

async function observe(reader, label, ...args) {
  try {
    requireEvidence(typeof reader === 'function', 'missing ' + label + ' reader');
    return await reader(...args);
  } catch {
    throw new Error('[release-provenance] ' + label + ' observation failed');
  }
}

export async function verifyReleaseProvenance(expected, readers) {
  const e = assertExpected(expected);
  requireEvidence(isObject(readers), 'missing readers');
  assertSnapshot(await observe(readers.observe, 'remote metadata'), e);
  const local = await observe(readers.readLocalManifest, 'local manifest');
  parseManifest(local, e);
  const uploaded = await observe(readers.readUploadedManifest, 'uploaded manifest', e.manifest);
  assertAssetBytes(uploaded, e.manifest, 'uploaded manifest bytes mismatch');
  requireEvidence(uploaded.equals(local), 'uploaded and expected manifest bytes differ');
  for (const asset of e.assets) {
    const facts = await observe(readers.readLocalAsset, 'local asset', asset);
    requireEvidence(facts?.size === asset.size && facts.sha256 === asset.sha256, 'local asset bytes mismatch');
  }
  const all = [e.manifest, ...e.assets];
  for (const asset of all) {
    assertAttestation(await observe(readers.verifyAttestation, 'attestation', asset), asset, e);
  }
  // Re-observe exact metadata to detect changes during verification. This is
  // not an atomic lock or publication authority.
  assertSnapshot(await observe(readers.observe, 'final remote metadata'), e);
  return {
    repo: e.repo, commitSha: e.commitSha, tag: e.tag, tagObjectSha: e.tagObjectSha,
    version: e.version, variant: e.variant, runId: e.run.id, runAttempt: e.run.attempt,
    releaseId: e.release.id, draft: e.release.draft, prerelease: e.release.prerelease, immutable: e.release.immutable,
    platforms: [...e.platforms], withheldPlatforms: PLATFORMS.filter(platform => !e.platforms.includes(platform)),
    manifestSha256: e.manifest.sha256, localCandidateAttestedAssets: all.map(({ id, name, size, sha256: hash }) => ({ id, name, size, sha256: hash })),
    observations: 2, uploadedExecutableBytesVerified: false, nativeAcceptanceVerified: false,
    tagProtectionVerified: false, publicationAuthorized: false,
  };
}

function createGhRunner(dependencies) {
  const spawn = dependencies.spawn ?? spawnSync;
  const fileExists = dependencies.fileExists ?? existsSync;
  const platform = dependencies.platform ?? process.platform;
  const supportedPaths = platform === 'darwin'
    ? ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
    : ['/usr/bin/gh', '/usr/local/bin/gh'];
  return (args, maxBuffer) => {
    const executable = supportedPaths.find(candidate => fileExists(candidate));
    requireEvidence(executable, 'trusted installed GitHub CLI unavailable');
    const result = spawn(executable, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000, maxBuffer });
    requireEvidence(!result.error && !result.signal && result.status === 0 && Buffer.isBuffer(result.stdout), 'GitHub read-only command failed');
    return result.stdout;
  };
}

function api(runGh, endpoint, { binary = false } = {}) {
  const args = ['api', '--hostname', 'github.com', '--method', 'GET', endpoint];
  if (binary) args.push('--header', 'Accept: application/octet-stream');
  const bytes = runGh(args, binary ? MAX_MANIFEST : 2 * 1024 * 1024);
  return binary ? bytes : JSON.parse(bytes.toString('utf8'));
}

function assertRegular(stat, maxSize) {
  requireEvidence(stat.isFile() && stat.nlink === 1 && positiveInt(stat.size) && stat.size <= maxSize, 'candidate is not a bounded regular single-link file');
}

async function readRegularFile(file, maxSize, includeBytes = false) {
  requireEvidence(Number.isInteger(constants.O_NOFOLLOW) && Number.isInteger(constants.O_NONBLOCK), 'unsupported safe local file reads');
  const before = await lstat(file);
  assertRegular(before, maxSize);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    assertRegular(opened, maxSize);
    requireEvidence(opened.ino === before.ino && opened.dev === before.dev, 'candidate path changed before opening');
    const hash = createHash('sha256');
    const chunks = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      size += chunk.length;
      requireEvidence(size <= maxSize, 'candidate exceeded size bound');
      hash.update(chunk);
      if (includeBytes) chunks.push(chunk);
    }
    const after = await handle.stat();
    const current = await lstat(file);
    requireEvidence(size === opened.size && ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'nlink'].every(key => opened[key] === after[key] && opened[key] === current[key]),
      'candidate changed during read');
    return { size, sha256: hash.digest('hex'), ...(includeBytes ? { bytes: Buffer.concat(chunks) } : {}) };
  } finally { await handle.close(); }
}

async function candidatePath(root, asset) {
  requireEvidence(safeName(asset.name), 'invalid local candidate filename');
  const directory = await realpath(root);
  const directoryStat = await lstat(root);
  requireEvidence(directoryStat.isDirectory(), 'candidate root is not a directory');
  const file = path.join(directory, asset.name);
  requireEvidence(await realpath(file) === file, 'candidate symlink or redirected path');
  return file;
}

async function localEvidence(root, asset, includeBytes = false) {
  return readRegularFile(await candidatePath(root, asset), asset.size, includeBytes);
}

async function attestation(runGh, root, asset, args) {
  const before = await localEvidence(root, asset);
  requireEvidence(before.size === asset.size && before.sha256 === asset.sha256, 'local asset changed before attestation');
  const file = await candidatePath(root, asset);
  const results = JSON.parse(runGh(['attestation', 'verify', file, ...args], 8 * 1024 * 1024).toString('utf8'));
  const after = await localEvidence(root, asset);
  requireEvidence(before.size === after.size && before.sha256 === after.sha256, 'local asset changed during attestation');
  return results;
}

export function createGithubReleaseReader(expected, root, dependencies = {}) {
  const e = assertExpected(expected);
  requireEvidence(typeof root === 'string' && path.isAbsolute(root), 'explicit absolute candidate directory required');
  const runGh = createGhRunner(dependencies);
  const request = dependencies.api ?? ((endpoint, options) => api(runGh, endpoint, options));
  const readLocal = dependencies.localEvidence ?? localEvidence;
  const verify = dependencies.attestation ?? ((directory, asset, args) => attestation(runGh, directory, asset, args));
  const base = 'repos/' + e.repo;
  const args = ['--hostname', 'github.com', '--repo', e.repo, '--signer-workflow', e.repo + '/' + WORKFLOW,
    '--source-digest', e.commitSha, '--source-ref', e.run.sourceRef, '--predicate-type', PREDICATE,
    '--cert-oidc-issuer', ISSUER, '--deny-self-hosted-runners', '--format', 'json'];
  const byId = new Map([e.manifest, ...e.assets].map(asset => [asset.id, asset]));
  let observed = false;
  function approvedAsset(asset) {
    const approved = byId.get(asset?.id);
    requireEvidence(approved?.name === asset?.name && approved?.size === asset?.size && approved?.sha256 === asset?.sha256, 'unapproved asset request');
    return approved;
  }
  return {
    async observe() {
      observed = false;
      const repository = await request(base);
      const tagRef = await request(base + '/git/ref/tags/' + encodeURIComponent(e.tag));
      // Never follow a tag object's arbitrary URL or a lightweight/nested tag.
      requireEvidence(tagRef?.object?.type === 'tag' && tagRef.object.sha === e.tagObjectSha, 'remote annotated tag mismatch');
      const tag = await request(base + '/git/tags/' + e.tagObjectSha);
      const run = await request(base + '/actions/runs/' + e.run.id);
      const release = await request(base + '/releases/' + e.release.id);
      const assets = await request(base + '/releases/' + e.release.id + '/assets?per_page=100');
      const snapshot = { repository, tagRef, tag, run, release, assets };
      assertSnapshot(snapshot, e);
      observed = true;
      return snapshot;
    },
    async readUploadedManifest(asset) {
      requireEvidence(observed && asset?.id === e.manifest.id && asset.name === MANIFEST, 'only the observed expected manifest may be downloaded');
      return request(base + '/releases/assets/' + e.manifest.id, { binary: true });
    },
    async readLocalManifest() {
      const result = await readLocal(root, e.manifest, true);
      return result.bytes;
    },
    async readLocalAsset(asset) { return readLocal(root, approvedAsset(asset)); },
    async verifyAttestation(asset) { return verify(root, approvedAsset(asset), [...args]); },
  };
}

async function main(argv) {
  requireEvidence(argv.length === 4 && argv[0] === '--expected' && argv[2] === '--candidate-dir', 'usage: --expected FILE --candidate-dir ABSOLUTE_DIRECTORY');
  const expectedFile = path.resolve(argv[1]);
  const loaded = await readRegularFile(expectedFile, MAX_MANIFEST, true);
  const bytes = loaded.bytes;
  const expected = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  requireEvidence(bytes.equals(Buffer.from(JSON.stringify(expected, null, 2) + '\n')), 'expected candidate JSON must use canonical encoding');
  const result = await verifyReleaseProvenance(expected, createGithubReleaseReader(expected, argv[3]));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith('[release-provenance] ')
      ? error.message : '[release-provenance] verification unavailable';
    console.error(message);
    process.exitCode = 1;
  }
}
