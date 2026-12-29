// R3-SEC-005 source gates: a release sidecar runs only the bundled Node whose
// SHA-256 build.rs pinned, verified before every spawn; debug builds keep the
// developer fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const main = read('src-tauri/src/main.rs');

function fnBody(signature) {
  const start = main.indexOf(signature);
  assert.ok(start >= 0, `${signature} not found`);
  return main.slice(start, main.indexOf('\n}\n', start));
}

test('a release selection considers only the bundled candidates', () => {
  const select = fnBody('fn select_node_binary(');
  assert.match(select, /if release \{\s*return bundled\.iter\(\)\.find\(\|candidate\| candidate\.is_file\(\)\)\.cloned\(\);\s*\}/);
  const resolve = fnBody('fn resolve_node_binary(');
  assert.match(resolve, /let \(path_dirs, common\): \(Vec<PathBuf>, Vec<PathBuf>\) = if release \{\s*\(Vec::new\(\), Vec::new\(\)\)/);
  assert.match(resolve, /#\[cfg\(debug_assertions\)\]\s*if let Ok\(value\) = env::var\("LOCAL_API_NODE_BIN"\)/, 'the override stays debug-only');
});

test('a release build verifies the pin before returning the binary', () => {
  const resolve = fnBody('fn resolve_node_binary(');
  assert.match(resolve, /let node = chosen\.ok_or_else\(\|\| NODE_MISSING_MESSAGE\.to_string\(\)\)\?;\s*verify_node_pin\(&node, BUNDLED_NODE_SHA256\)\?;\s*Ok\(node\)/);
  assert.match(main, /const BUNDLED_NODE_SHA256: &str = env!\("CRYSTALBALL_BUNDLED_NODE_SHA256"\);/);
  const verify = fnBody('fn verify_node_pin(');
  assert.match(verify, /if expected_hex\.is_empty\(\) \{\s*return Err\(NODE_UNPINNED_MESSAGE\.to_string\(\)\);/, 'no pin fails closed');
});

test('start_local_api resolves and verifies Node before any secret reaches the child', () => {
  const start = fnBody('fn start_local_api(');
  const resolve = start.indexOf('let node_binary = match resolve_node_binary(app) {');
  assert.ok(resolve > 0);
  for (const later of [
    'generate_local_token()',
    'opts.open(&token_file)?',
    'file.write_all(local_api_token.as_bytes())?',
    '.env("LOCAL_API_TOKEN", &local_api_token)',
    'transport_launch(&secrets_cache.revisions)',
    '.spawn()',
  ]) {
    const at = start.indexOf(later);
    assert.ok(at > resolve, `${later} comes after the Node check`);
  }
  assert.match(start.slice(resolve), /Err\(error\) => \{\s*if let Ok\(mut slot\) = state\.start_error\.lock\(\) \{\s*\*slot = Some\(error\.clone\(\)\);\s*\}\s*return Err\(error\);/);
  assert.match(fnBody('fn local_api_status('), /start_error: state\.start_error\.lock\(\)\.ok\(\)\.and_then\(\|slot\| slot\.clone\(\)\),/);
});

test('build.rs pins the exact bundled file, for release profiles only', () => {
  const build = read('src-tauri/build.rs');
  assert.match(build, /let node_dir = manifest_dir\.join\("sidecar"\)\.join\("node"\);/);
  assert.match(build, /if std::env::var\("PROFILE"\)\.as_deref\(\) != Ok\("release"\) \{\s*return String::new\(\);/);
  assert.match(build, /cargo:rustc-env=CRYSTALBALL_BUNDLED_NODE_SHA256=\{\}/);
  const cargo = read('src-tauri/Cargo.toml');
  const runtime = cargo.match(/\[dependencies\][\s\S]*?\nsha2 = "([^"]+)"/)?.[1];
  const buildDep = cargo.match(/\[build-dependencies\][\s\S]*?\nsha2 = "([^"]+)"/)?.[1];
  assert.ok(runtime && buildDep && runtime === buildDep, 'the build dependency reuses the runtime sha2 version');
});

test('packaging still bundles the downloaded Node where build.rs reads it', () => {
  const download = read('scripts/download-node.sh');
  assert.match(download, /DEST_DIR="\$\{ROOT_DIR\}\/src-tauri\/sidecar\/node"/);
  assert.match(read('src-tauri/tauri.conf.json'), /"sidecar\/node"/);
});


// Synthetic archives contain inert fixture text, never executable code. The
// fake download returns these bytes and an independently computed SHA-256;
// the shell script must actually verify the bytes before extraction.
const fixtureZip = 'UEsDBBQAAAAAAAAAIQDoCbVSGAAAABgAAAAeAAAAbm9kZS12MjIuMTQuMC13aW4teDY0L25vZGUuZXhlZml4dHVyZSBOb2RlIGV4ZWN1dGFibGUKUEsDBBQAAAAAAAAAIQBUDw2NEAAAABAAAAAdAAAAbm9kZS12MjIuMTQuMC13aW4teDY0L0xJQ0VOU0VmaXh0dXJlIGxpY2Vuc2UKUEsBAhQDFAAAAAAAAAAhAOgJtVIYAAAAGAAAAB4AAAAAAAAAAAAAAIABAAAAAG5vZGUtdjIyLjE0LjAtd2luLXg2NC9ub2RlLmV4ZVBLAQIUAxQAAAAAAAAAIQBUDw2NEAAAABAAAAAdAAAAAAAAAAAAAACAAVQAAABub2RlLXYyMi4xNC4wLXdpbi14NjQvTElDRU5TRVBLBQYAAAAAAgACAJcAAACfAAAAAAA=';
const fixtureTar = 'H4sIAAAAAAAC/+3TMQrCMBSA4cyeohdomyahHkAcBOniCdoaIVAitI3k+EYnKbhJQfp/ywsvQ4bw+/vV5g+lisoUMh+cDzGPtSk750uf7sQPyKQ25j2T5ZRSf5xf+0pLsxeZFCsI09yO6XmxTTcX5zDarEl/ndlo+zC33WB3Apvgv/R/Ph2OzeUoVulfLftXRmv6X7P/wfXWT3QPAAAAAAAAAAAAAADwb54q4ZPtACgAAA==';

function runDownloadFixture(t, {
  runnerOS = 'Windows', target = 'x86_64-pc-windows-msvc',
  tools = ['cygpath', 'pwsh.exe'], fault = '', uname = 'MINGW64_NT-10.0', exclude = 'OTHER_NAME',
} = {}) {
  // Tests execute the real Bash script with a hermetic PATH and no network.
  // The extractor is a contract-checking stub (not a real Windows process).
  const fixture = mkdtempSync(path.join(tmpdir(), "node bundle [literal] $' "));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const bin = path.join(fixture, 'bin');
  const scripts = path.join(fixture, 'scripts');
  const destination = path.join(fixture, 'src-tauri', 'sidecar', 'node');
  const tempRoot = path.join(fixture, "archive [path] $' ");
  for (const dir of [bin, scripts, destination, tempRoot]) mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(root, 'scripts', 'download-node.sh'), path.join(scripts, 'download-node.sh'));
  const outputName = target === 'x86_64-pc-windows-msvc' ? 'node.exe' : 'node';
  const archive = outputName === 'node.exe' ? fixtureZip : fixtureTar;
  writeFileSync(path.join(destination, outputName), 'previous Node\n');
  writeFileSync(path.join(destination, 'LICENSE'), 'previous license\n');
  const lookup = (name) => {
    const r = spawnSync('bash', ['-c', 'command -v "$1"', '--', name], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  for (const utility of ['dirname', 'rm', 'awk', 'mkdir', 'mv', 'cp', 'chmod']) {
    const executable = lookup(utility);
    assert.ok(executable, utility);
    symlinkSync(executable, path.join(bin, utility));
  }
  const shaUtility = lookup('sha256sum') ? 'sha256sum' : 'shasum';
  assert.ok(lookup(shaUtility));
  symlinkSync(lookup(shaUtility), path.join(bin, shaUtility));
  const driver = path.join(fixture, 'driver.cjs');
  const log = path.join(fixture, 'calls.jsonl');
  writeFileSync(log, '');
  writeFileSync(driver, String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tool = path.basename(process.argv[2]);
const args = process.argv.slice(3);
const env = process.env;
const bytes = Buffer.from(env.CB_FIXTURE_ARCHIVE, 'base64');
const zip = env.CB_FIXTURE_TARGET === 'x86_64-pc-windows-msvc';
const dist = zip ? 'node-v22.14.0-win-x64' : 'node-v22.14.0-linux-x64';
const archiveName = dist + (zip ? '.zip' : '.tar.gz');
const native = (value) => 'C:' + value.replaceAll('/', '\\');
const fromNative = (value) => value.slice(2).replaceAll('\\', '/');
if (tool === 'mktemp') {
  assert.deepEqual(args, ['-d']);
  console.log(fs.mkdtempSync(path.join(env.TMPDIR, 'temp-')));
  process.exit(0);
}
fs.appendFileSync(env.CB_FIXTURE_LOG, JSON.stringify({ tool, args }) + '\n');
if (tool === 'curl') {
  assert.deepEqual([args[0], args[2], args.length], ['-fsSL', '-o', 4]);
  if (args[1].endsWith('/' + archiveName)) fs.writeFileSync(args[3], bytes);
  else {
    assert.ok(args[1].endsWith('/SHASUMS256.txt'));
    const checksum = env.CB_FIXTURE_FAULT === 'checksum' ? '0'.repeat(64) : crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(args[3], checksum + '  ' + archiveName + '\n');
  }
} else if (tool === 'uname') {
  assert.deepEqual(args, ['-s']);
  console.log(env.CB_FIXTURE_UNAME);
} else if (tool === 'cygpath') {
  assert.equal(args[0], '-aw');
  assert.equal(args.length, 2);
  assert.ok(path.isAbsolute(args[1]));
  assert.ok(fs.existsSync(args[1]));
  if (env.CB_FIXTURE_FAULT === 'conversion') process.exit(8);
  console.log(native(args[1]));
} else {
  let source, extract;
  if (tool === 'pwsh.exe' || tool === 'powershell.exe') {
    assert.ok(zip);
    assert.deepEqual(args, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Expand-Archive -LiteralPath $env:CB_NODE_ZIP_SOURCE -DestinationPath $env:CB_NODE_ZIP_DEST']);
    const excludes = env.MSYS2_ENV_CONV_EXCL;
    if (env.CB_FIXTURE_EXCLUDE === '*') assert.equal(excludes, '*');
    else {
      for (const key of [env.CB_FIXTURE_EXCLUDE, 'CB_NODE_ZIP_SOURCE', 'CB_NODE_ZIP_DEST'].filter(Boolean)) assert.ok(excludes.split(';').includes(key));
    }
    source = fromNative(env.CB_NODE_ZIP_SOURCE);
    extract = fromNative(env.CB_NODE_ZIP_DEST);
    assert.equal(env.CB_NODE_ZIP_SOURCE, native(source));
    assert.equal(env.CB_NODE_ZIP_DEST, native(extract));
    assert.ok(source.includes("archive [path] $' "), source);
  } else if (tool === 'unzip') {
    assert.ok(zip);
    assert.deepEqual([args[0], args[2], args.length], ['-q', '-d', 4]);
    source = args[1]; extract = args[3];
  } else {
    assert.equal(tool, 'tar');
    if (zip && env.CB_FIXTURE_HOST_WINDOWS === 'yes') {
      console.error('GNU tar cannot extract ZIP');
      process.exit(2);
    }
    assert.deepEqual([args[0], args[2], args.length], [zip ? '-xf' : '-xzf', '-C', 4]);
    source = args[1]; extract = args[3];
  }
  assert.equal(path.basename(source), archiveName);
  assert.equal(path.basename(extract), 'extract');
  assert.equal(path.dirname(source), path.dirname(extract));
  assert.deepEqual(fs.readFileSync(source), bytes);
  const extracted = path.join(extract, dist);
  const executable = path.join(extracted, zip ? 'node.exe' : 'bin/node');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  if (env.CB_FIXTURE_FAULT !== 'missing-node') fs.writeFileSync(executable, 'fixture Node executable\n');
  fs.writeFileSync(path.join(extracted, 'LICENSE'), 'fixture license\n');
  // Failure after extracting both files must still abort before publication.
  if (env.CB_FIXTURE_FAULT === 'extractor') process.exit(9);
}
`);
  for (const tool of ['mktemp', 'curl', 'uname', 'tar', ...tools]) {
    const file = path.join(bin, tool);
    writeFileSync(file, '#!/bin/bash\nexec "$CB_FIXTURE_NODE" "$CB_FIXTURE_DRIVER" "$0" "$@"\n', { mode: 0o700 });
    chmodSync(file, 0o700);
  }
  const env = {
    PATH: bin, TMPDIR: tempRoot, NODE_VERSION: '22.14.0',
    ...(runnerOS === null ? {} : { RUNNER_OS: runnerOS }),
    MSYS2_ENV_CONV_EXCL: exclude,
    CB_FIXTURE_NODE: process.execPath, CB_FIXTURE_DRIVER: driver, CB_FIXTURE_LOG: log,
    CB_FIXTURE_ARCHIVE: archive, CB_FIXTURE_TARGET: target, CB_FIXTURE_FAULT: fault,
    CB_FIXTURE_UNAME: uname, CB_FIXTURE_EXCLUDE: exclude,
    CB_FIXTURE_HOST_WINDOWS: runnerOS === 'Windows' || (runnerOS === null && uname.startsWith('MINGW')) ? 'yes' : 'no',
  };
  const result = spawnSync(lookup('bash'), [path.join(scripts, 'download-node.sh'), '--target', target], {
    cwd: fixture, env, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.error, undefined);
  assert.deepEqual(readdirSync(tempRoot), [], 'temporary download/extraction is cleaned');
  assert.equal(existsSync(path.join(destination, outputName + '.tmp')), false);
  return {
    result, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse),
    outputName, destination, output: readFileSync(path.join(destination, outputName), 'utf8'),
    license: readFileSync(path.join(destination, 'LICENSE'), 'utf8'),
  };
}

function assertFixtureSuccess(fixture) {
  assert.equal(fixture.result.status, 0, fixture.result.stderr);
  assert.equal(fixture.output, 'fixture Node executable\n');
  assert.equal(fixture.license, 'fixture license\n');
  if (fixture.outputName === 'node') assert.ok(statSync(path.join(fixture.destination, 'node')).mode & 0o100);
}

function assertFixtureFailure(fixture, expected) {
  assert.notEqual(fixture.result.status, 0);
  if (expected) assert.match(fixture.result.stderr, expected);
  assert.equal(fixture.output, 'previous Node\n');
  assert.equal(fixture.license, 'previous license\n');
}

test('Windows ZIP without unzip uses native literal PowerShell paths and preserves the bundled bytes', t => {
  const f = runDownloadFixture(t, { tools: ['cygpath', 'pwsh.exe', 'powershell.exe'] });
  assertFixtureSuccess(f);
  assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl', 'cygpath', 'cygpath', 'pwsh.exe']);
});

test('Windows ZIP also works without prior MSYS environment exclusions', t => {
  const f = runDownloadFixture(t, { exclude: '' });
  assertFixtureSuccess(f);
  assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl', 'cygpath', 'cygpath', 'pwsh.exe']);
});

test('Windows ZIP accepts the built-in Windows PowerShell alternative and honors an existing global exclusion', t => {
  const f = runDownloadFixture(t, { runnerOS: null, tools: ['cygpath', 'powershell.exe'], exclude: '*' });
  assertFixtureSuccess(f);
  assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl', 'uname', 'cygpath', 'cygpath', 'powershell.exe']);
});

test('Windows ZIP fails before extraction if the downloaded checksum does not match', t => {
  const f = runDownloadFixture(t, { fault: 'checksum' });
  assertFixtureFailure(f, /Checksum mismatch/);
  assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl']);
});

test('Windows ZIP fails closed if PowerShell or native path conversion is unavailable', t => {
  for (const tools of [['cygpath'], ['pwsh.exe']]) {
    const f = runDownloadFixture(t, { tools });
    assertFixtureFailure(f, /PowerShell|cygpath/);
    assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl']);
  }
});

test('Windows ZIP path conversion failure stops before extraction', t => {
  const f = runDownloadFixture(t, { fault: 'conversion' });
  assertFixtureFailure(f);
  assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl', 'cygpath']);
});

test('Windows ZIP extractor errors and absent executable never replace existing output', t => {
  for (const fault of ['extractor', 'missing-node']) {
    const f = runDownloadFixture(t, { fault });
    assertFixtureFailure(f);
    assert.deepEqual(f.calls.map(({ tool }) => tool), ['curl', 'curl', 'cygpath', 'cygpath', 'pwsh.exe']);
  }
});

test('Windows ZIP still prefers unzip; non-Windows ZIP and tar.gz paths remain unchanged', t => {
  const unzip = runDownloadFixture(t, { tools: ['unzip', 'cygpath', 'pwsh.exe'] });
  assertFixtureSuccess(unzip);
  assert.deepEqual(unzip.calls.map(({ tool }) => tool), ['curl', 'curl', 'unzip']);
  const zip = runDownloadFixture(t, { runnerOS: 'Linux', tools: [] });
  assertFixtureSuccess(zip);
  assert.deepEqual(zip.calls.map(({ tool }) => tool), ['curl', 'curl', 'tar']);
  const tar = runDownloadFixture(t, { runnerOS: 'Linux', target: 'x86_64-unknown-linux-gnu', tools: [] });
  assertFixtureSuccess(tar);
  assert.deepEqual(tar.calls.map(({ tool }) => tool), ['curl', 'curl', 'tar']);
});
