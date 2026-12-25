import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MIN_NODE_MAJOR, nodeRuntimeProblem } from '../node-runtime.mjs';

function fakeNode(t, version) {
  const dir = mkdtempSync(join(tmpdir(), 'cb-node-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const node = join(dir, 'node');
  writeFileSync(node, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return { dir, node };
}

test('the minimum comes from package.json engines', () => {
  assert.equal(MIN_NODE_MAJOR, 22);
});

test('accepts the running Node and a fake at the minimum', (t) => {
  assert.equal(nodeRuntimeProblem(process.execPath), null);
  assert.equal(nodeRuntimeProblem(fakeNode(t, '22.0.0').node), null);
});

test('rejects an older, unreadable or missing Node', (t) => {
  assert.match(nodeRuntimeProblem(fakeNode(t, '20.19.0').node), /is Node 20\.19\.0; cb-control needs Node 22\+/);
  assert.match(nodeRuntimeProblem(fakeNode(t, 'garbage').node), /needs Node 22\+/);
  assert.match(nodeRuntimeProblem('/nonexistent/node'), /Could not run \/nonexistent\/node/);
});

test('the installer refuses Node 20 from PATH before touching the agent', { skip: process.platform !== 'darwin' }, (t) => {
  const { dir } = fakeNode(t, '20.19.0');
  const home = mkdtempSync(join(tmpdir(), 'cb-node-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const installer = fileURLToPath(new URL('../install-launchd.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [installer], { encoding: 'utf8', env: { HOME: home, PATH: `${dir}:/usr/bin:/bin` } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is Node 20\.19\.0; cb-control needs Node 22\+/);
  assert.equal(existsSync(join(home, 'Library')), false);
});
