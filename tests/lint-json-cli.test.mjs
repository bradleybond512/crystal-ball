import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..');
const sourceScript = path.join(repoRoot, 'scripts', 'lint-json.mjs');

function withIsolatedRepo(files, callback) {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'crystal-ball-lint-json-'));
  try {
    const scriptsDir = path.join(tempRoot, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    const copiedScript = path.join(scriptsDir, 'lint-json.mjs');
    copyFileSync(sourceScript, copiedScript);

    execFileSync('git', ['init', '-q'], { cwd: tempRoot });
    for (const [relativePath, content] of Object.entries(files)) {
      const target = path.join(tempRoot, relativePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }
    if (Object.keys(files).length > 0) {
      execFileSync('git', ['add', '.'], { cwd: tempRoot });
    }

    const result = spawnSync(process.execPath, [copiedScript], {
      cwd: tempRoot,
      encoding: 'utf8',
    });
    callback(result);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

test('lint-json exits 0 when all tracked JSON files are valid', () => {
  withIsolatedRepo(
    {
      'valid.json': '{\n  "ok": true,\n  "count": 3\n}\n',
      'nested/config.json': '[1, 2, 3]\n',
    },
    (result) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Parsed 2 tracked JSON file\(s\)/);
      assert.equal(result.stderr, '');
    }
  );
});

test('lint-json exits nonzero and reports filename and parse diagnostic for invalid JSON', () => {
  const broken = '{\n  "ok": true,\n  "bad": [1, 2,]\n}\n';
  let exposesPosition = false;
  try {
    JSON.parse(broken);
  } catch (error) {
    exposesPosition = /position\s+\d+/i.test(String(error?.message ?? error));
  }

  withIsolatedRepo(
    {
      'good.json': '{"ok": true}\n',
      'nested/broken.json': broken,
    },
    (result) => {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Invalid JSON detected/);
      assert.match(result.stderr, /nested[\\/]broken\.json/);
      assert.match(result.stderr, /JSON|position|Unexpected|Expected/i);
      if (exposesPosition) {
        assert.match(result.stderr, /nested[\\/]broken\.json:\d+:\d+/);
      }
    }
  );
});

test('lint-json reports when no tracked JSON files exist', () => {
  withIsolatedRepo({}, (result) => {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No tracked JSON files found/);
  });
});
