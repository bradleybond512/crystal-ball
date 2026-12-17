import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';

if (process.argv[2] === 'ferc-probe') {
  globalThis.fetch = async url => String(url).startsWith('/api/rss-proxy?')
    ? new Response('<rss/>') : Response.json([]);
  const description = '<'.repeat(200_000) + ' dam';
  Object.assign(globalThis, { DOMParser: class {
    parseFromString() {
      const item = { querySelector: (key: string) => key === 'description' ? { textContent: description } : null };
      return { querySelector: () => null, querySelectorAll: () => [item] };
    }
  } });
  const { fetchDamSafetyAlerts } = await import('../dam-safety.ts');
  process.send!('ready');
  await once(process, 'message');
  const alerts = await fetchDamSafetyAlerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.source, 'FERC');
  assert.equal(alerts[0]?.description, '<'.repeat(400));
  process.send!('passed');
} else {
  test('FERC handles unmatched opening angles before filtering and clipping', async () => {
    const child = fork(new URL(import.meta.url), ['ferc-probe'], { execArgv: ['--import', 'tsx'] });
    let passed = false;
    let timeout: string | undefined;
    const stop = (reason: string) => {
      timeout = reason;
      child.kill('SIGKILL');
    };
    let timer = setTimeout(stop, 15_000, 'FERC probe startup exceeded 15s');
    child.on('message', message => {
      if (message === 'ready') {
        clearTimeout(timer);
        timer = setTimeout(stop, 2_000, 'FERC processing exceeded 2s after ready');
        child.send('go');
      }
      if (message === 'passed') passed = true;
    });
    try {
      const [code, signal] = await once(child, 'exit');
      assert.equal(timeout, undefined);
      assert.equal(code, 0, signal ?? 'FERC probe failed');
      assert.ok(passed);
    } finally {
      clearTimeout(timer);
    }
  });
}
