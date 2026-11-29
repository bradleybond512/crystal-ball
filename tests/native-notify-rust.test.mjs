import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

for (const contract of ['notification_script', 'notify_policy']) {
  test(`native ${contract} pure Rust contract`, t => {
    const temporary = mkdtempSync(join(tmpdir(), 'crystalball-native-notify-'));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const output = join(temporary, process.platform === 'win32' ? 'contract.exe' : 'contract');
    const source = fileURLToPath(new URL(`../src-tauri/tests/${contract}_contract.rs`, import.meta.url));
    const compile = spawnSync('rustc', ['--edition=2021', '--test', source, '-o', output], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    const compileOutput = `${compile.stdout ?? ''}${compile.stderr ?? ''}`;
    assert.equal(compile.error, undefined, compile.error?.message || compileOutput);
    assert.equal(compile.signal, null, compileOutput);
    assert.equal(compile.status, 0, compileOutput);
    const result = spawnSync(output, [], { encoding: 'utf8', timeout: 30_000 });
    const testOutput = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, result.error?.message || testOutput);
    assert.equal(result.signal, null, testOutput);
    assert.equal(result.status, 0, testOutput);
    assert.match(result.stdout, /test result: ok\. 7 passed; 0 failed; 0 ignored;/);
    t.diagnostic(result.stdout.trim());
  });
}
