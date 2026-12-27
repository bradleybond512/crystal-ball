import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

export async function runParserProbe(label: string, code: string): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let ready = false;
  let passed = false;
  let timeout: string | undefined;
  const stop = (reason: string) => { timeout = reason; child.kill('SIGKILL'); };
  let timer = setTimeout(stop, 15_000, `${label} startup exceeded 15s`);
  child.on('message', message => {
    if (message === 'ready' && !ready) {
      ready = true;
      clearTimeout(timer);
      timer = setTimeout(stop, 2_000, `${label} processing exceeded 2s after ready`);
      child.send('go');
    }
    if (ready && message === 'passed') passed = true;
  });
  try {
    const [status, signal] = await once(child, 'close');
    assert.equal(timeout, undefined);
    assert.equal(status, 0, signal ?? `${label} probe failed`);
    assert.ok(ready);
    assert.ok(passed);
  } finally {
    clearTimeout(timer);
  }
}
