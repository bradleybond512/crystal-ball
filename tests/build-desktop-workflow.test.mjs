import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..');
const workflow = readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'build-desktop.yml'),
  'utf8',
);

test('desktop build retains the five target tuples on supported hosted runner labels', () => {
  const build = parse(workflow).jobs['build-tauri'];
  assert.equal(build['runs-on'], '${{ matrix.platform }}');
  assert.equal(build.name, 'Build (${{ matrix.label }})');
  assert.equal(build['timeout-minutes'], '${{ matrix.timeout }}');
  assert.equal(build.strategy['fail-fast'], false);
  assert.deepEqual(build.strategy.matrix.include, [
    {
      platform: 'macos-15', args: '--target aarch64-apple-darwin',
      node_target: 'aarch64-apple-darwin', label: 'macOS-ARM64', timeout: 180,
    },
    {
      platform: 'macos-latest', args: '--target x86_64-apple-darwin',
      node_target: 'x86_64-apple-darwin', label: 'macOS-x64', timeout: 180,
    },
    {
      platform: 'windows-latest', args: '',
      node_target: 'x86_64-pc-windows-msvc', label: 'Windows-x64', timeout: 120,
    },
    {
      platform: 'ubuntu-24.04', args: '',
      node_target: 'x86_64-unknown-linux-gnu', label: 'Linux-x64', timeout: 120,
    },
    {
      platform: 'ubuntu-24.04-arm', args: '--target aarch64-unknown-linux-gnu',
      node_target: 'aarch64-unknown-linux-gnu', label: 'Linux-ARM64', timeout: 120,
    },
  ]);
});

test('desktop build jobs use one resolved commit for checkout and release metadata', () => {
  assert.match(workflow, /RELEASE_REF: \$\{\{ github\.ref_name \}\}/);
  assert.match(workflow, /RELEASE_TAG_INPUT: \$\{\{ inputs\.release_tag \|\| '' \}\}/);
  assert.match(workflow, /--release-tag-input "\$RELEASE_TAG_INPUT"/);
  assert.doesNotMatch(workflow, /ref: \$\{\{ needs\.release-context\.outputs\.tag \|\| github\.ref \}\}/);
  assert.equal((workflow.match(/ref: \$\{\{ needs\.release-context\.outputs\.commit_sha \}\}/g) || []).length, 2);
  assert.equal((workflow.match(/name: Verify source checkout/g) || []).length, 2);
  assert.match(workflow, /RELEASE_COMMIT_SHA: \$\{\{ needs\.release-context\.outputs\.commit_sha \}\}/);
});

test('publisher independently rejects a source SHA differing from its OIDC workflow SHA before attestation', () => {
  const publisher = workflow.slice(workflow.indexOf('  publish-release:'));
  const guard = publisher.indexOf('name: Verify attested source matches workflow event');
  const attest = publisher.indexOf('name: Attest build provenance for release artifacts');
  assert.ok(guard > 0 && attest > guard);
  const step = publisher.slice(guard, attest);
  assert.match(step, /SOURCE_SHA: \$\{\{ needs\.release-context\.outputs\.commit_sha \}\}/);
  assert.match(step, /WORKFLOW_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(step, /test "\$SOURCE_SHA" = "\$WORKFLOW_SHA"/);
  assert.match(step, /exit 1/);
});

test('desktop build workflow is tag-driven and publishes only after artifact verification', () => {
  // Workflow dispatch has two modes (build / publish-recovery) but the default
 // and most common use is build-only — verify a variant input exists with
 // a description that scopes the build path.
 assert.match(
 workflow,
 /workflow_dispatch:[\s\S]*Variant to build/,
 'workflow dispatch should expose a variant input scoped to the build path',
  );
  assert.match(
 workflow,
 /Resolve release context[\s\S]*node scripts\/release-context\.mjs/,
 'desktop build workflow should derive variant, tag, and publish mode from a shared release-context script',
  );
  assert.match(
 workflow,
 /Build Tauri app[\s\S]*read -r -a tauri_args <<< "\$\{TAURI_BUILD_ARGS\}"[\s\S]*npm exec tauri build -- "\$\{tauri_args\[@\]\}"/,
 'desktop build workflow should build artifacts directly before publishing them with shell-safe argument handling',
  );
  assert.doesNotMatch(
 workflow,
 /tauri-apps\/tauri-action/,
 'desktop build workflow should not publish releases from tauri-action before manifest checks finish',
  );
  assert.match(
 workflow,
 /Collect release manifest[\s\S]*node scripts\/release-manifest\.mjs[\s\S]*--mode collect/,
 'desktop build workflow should produce per-platform release manifests with checksums',
  );
  assert.match(
 workflow,
 /Create or update GitHub release[\s\S]*gh release create/,
 'desktop build workflow should publish releases in a dedicated post-build job',
  );
  assert.match(
 workflow,
 /Upload release assets and manifest[\s\S]*gh release upload/,
 'desktop build workflow should upload a consolidated manifest alongside release assets',
  );
  assert.match(
 workflow,
 /Verify uploaded release payload[\s\S]*gh release download[\s\S]*node scripts\/release-manifest\.mjs[\s\S]*--mode verify/,
 'desktop build workflow should re-download and verify the exact uploaded payload before sign-off',
  );
  assert.match(
 workflow,
 /variant:[\s\S]*- finance/,
 'desktop build workflow should support the finance variant in manual build mode',
  );
});

test('variant builds pass an allowlisted native config and measure macOS identity before collection', () => {
  assert.match(workflow, /tauri_config: \$\{\{ steps\.context\.outputs\.tauriConfig \}\}/);
  assert.match(workflow, /--config-only --variant "\$WM_BUILD_VARIANT" --version "\$RELEASE_VERSION"/);
  assert.match(workflow, /npm exec tauri build -- "\$\{tauri_args\[@\]\}" --config "\$TAURI_CONFIG_PATH"/);
  assert.match(workflow, /npm exec tauri build -- --config "\$TAURI_CONFIG_PATH"/);
  const gate = workflow.indexOf('name: Verify measured macOS app and DMG identities');
  const signing = workflow.indexOf('name: Verify signed macOS bundle');
  const collect = workflow.indexOf('name: Collect release manifest');
  assert.ok(gate > 0 && signing > gate && collect > signing);
  const section = workflow.slice(gate, signing);
  assert.match(section, /if: contains\(matrix\.platform, 'macos'\)\n/);
  assert.doesNotMatch(section, /apple-signing/);
  assert.match(section, /src-tauri\/target\/\$NODE_TARGET\/release\/bundle/);
  assert.match(section, /--tag "\$RELEASE_TAG".*--built-after.*--include-dmg/);
});


test('release assets remain draft until separately authorized artifact acceptance', () => {
  assert.match(workflow, /gh release create[^\n]*--draft/);
  assert.doesNotMatch(workflow, /gh release edit[^\n]*--draft(?:=| )false/);
  const create = workflow.indexOf('name: Create or update GitHub release');
  const upload = workflow.indexOf('name: Upload release assets and manifest');
  const verify = workflow.indexOf('name: Verify uploaded release payload');
  assert.ok(create > 0 && upload > create && verify > upload);
  for (const name of ['Create or update GitHub release', 'Upload release assets and manifest', 'Generate and update release notes']) {
    const start = workflow.indexOf(`name: ${name}`);
    const end = workflow.indexOf('\n      - name:', start);
    const section = workflow.slice(start, end === -1 ? undefined : end);
    assert.match(section, /--json isDraft --jq \.isDraft/);
    assert.match(section, /Refusing to mutate a public release/);
  }
});
