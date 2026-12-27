import { test } from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { getCachedPowerGridAlerts } from '../power-grid-alerts.ts';

// getCachedPowerGridAlerts() gives the survival energy_water axis a synchronous
// read of the warm grid-alert cache. The warm path is exercised end-to-end via the
// adapter tests through the contributor; here we pin the cold, fail-safe behavior
// (its TTL logic mirrors the disease-intel / IODA / chokepoint getters).

test('getCachedPowerGridAlerts() returns [] before any fetch (cold, fail-safe)', () => {
  assert.deepEqual(getCachedPowerGridAlerts(), []);
});

test('getCachedPowerGridAlerts() returns [] for a far-future clock (stale, fail-safe)', () => {
  assert.deepEqual(getCachedPowerGridAlerts(Date.now() + 60 * 60 * 1000), []);
});

test('fetchPowerGridAlerts deletes markup before classification and bounds unmatched description tails', async () => {
  const service = new URL('../power-grid-alerts.ts', import.meta.url);
  const code = `
    import assert from 'node:assert/strict';
    import { fetchPowerGridAlerts, getCachedPowerGridAlerts } from ${JSON.stringify(service.href)};
    const pubDate = new Date().toISOString();
    const rows = [
      '  out<b>ag</b><i>e</i> ER<x>COT<> <<tail  ',
      '<cyber>weather',
      'x'.repeat(400) + 'cy<b>ber</b> Texas',
      'outage' + '<'.repeat(200000),
    ].map((description, i) => ({ title: 'Bulletin ' + i, description, pubDate }));
    let requests = 0;
    globalThis.fetch = async () => ({ ok: ++requests === 1, text: async () => '' });
    globalThis.DOMParser = class {
      parseFromString() {
        return {
          querySelector: () => null,
          querySelectorAll: () => rows.map(row => ({
            querySelector: key => key in row ? { textContent: row[key] } : null,
          })),
        };
      }
    };
    console.log('READY');
    process.stdin.once('data', async () => {
      const alerts = await fetchPowerGridAlerts();
      assert.equal(requests, 3);
      assert.equal(getCachedPowerGridAlerts(), alerts);
      assert.deepEqual(alerts.map(a => a.title), ['Bulletin 0', 'Bulletin 2', 'Bulletin 3']);
      const [first, cyber, tail] = alerts;
      assert.equal(first.description, 'outage ERCOT<> <<tail');
      assert.equal(first.alertType, 'emergency');
      assert.equal(first.severity, 'critical');
      assert.equal(first.region, 'ERCOT');
      assert.equal(cyber.description, 'x'.repeat(400));
      assert.equal(cyber.alertType, 'cyber');
      assert.equal(cyber.region, 'Texas');
      assert.equal(tail.description, 'outage' + '<'.repeat(394));
      process.stdin.pause();
    });`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code]);
  let ready = false;
  let stdout = '';
  let stderr = '';
  let error: string | undefined;
  let timer = setTimeout(() => { error = 'separate startup exceeded 15s'; child.kill('SIGKILL'); }, 15000);
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    if (!ready && stdout.includes('READY\n')) {
      ready = true;
      clearTimeout(timer);
      timer = setTimeout(() => { error = 'grid description work exceeded 2s after READY'; child.kill('SIGKILL'); }, 2000);
      child.stdin.end('go\n');
    }
  });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  }).finally(() => clearTimeout(timer));
  assert.equal(ready, true, stderr || error);
  assert.equal(error, undefined, error);
  assert.equal(status, 0, stderr);
});
