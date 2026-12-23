import assert from 'node:assert/strict';
import test from 'node:test';
import { installAgent, uninstallAgent } from '../launchd-agent.mjs';

const PLIST = '/Users/me/Library/LaunchAgents/My Agents/com.cb-control.plist';
const OLD = '<plist>old wildcard</plist>';
const NEW = '<plist>new loopback</plist>';
const options = { uid: 501, label: 'com.cb-control', plistPath: PLIST, plist: NEW, port: 46987, expected: ['127.0.0.1'], timeoutMs: 1_000 };

// A fake launchd: a loaded agent listens on the address its plist names.
function fakeSystem({ previous = OLD, loaded = true, bindsFor = { [OLD]: ['*'], [NEW]: ['127.0.0.1'] }, fail = {}, lingering = [] } = {}) {
  const files = new Map(previous === null ? [] : [[PLIST, previous]]);
  const state = { loaded, running: loaded ? previous : null, lingering: [...lingering], calls: [], files };
  state.run = (cmd, args) => {
    state.calls.push([cmd, ...args]);
    const [verb] = args;
    if (verb === 'print') return { status: state.loaded ? 0 : 113, stdout: '', stderr: '' };
    if (fail[verb]) return { status: 5, stdout: '', stderr: `${verb}: Input/output error` };
    if (verb === 'bootout') { state.loaded = false; state.running = null; }
    if (verb === 'bootstrap') { state.loaded = true; state.running = files.get(args[2]); }
    return { status: 0, stdout: '', stderr: '' };
  };
  state.listeners = () => [...state.lingering, ...(state.running ? bindsFor[state.running] ?? [] : [])];
  state.readFile = (path) => files.get(path) ?? null;
  state.writeFile = (path, text) => files.set(path, text);
  state.removeFile = (path) => files.delete(path);
  state.sleep = async () => {};
  return state;
}

const verbs = (system) => system.calls.map((call) => call[1]).filter((verb) => verb !== 'print');

test('replaces a wildcard agent and confirms the loopback listener', async () => {
  const system = fakeSystem();
  await installAgent(system, options);
  assert.deepEqual(verbs(system), ['bootout', 'bootstrap']);
  assert.equal(system.files.get(PLIST), NEW);
  assert.deepEqual(system.listeners(), ['127.0.0.1']);
});

test('passes paths to launchctl as single arguments, without a shell', async () => {
  const system = fakeSystem();
  await installAgent(system, options);
  assert.deepEqual(system.calls.find((call) => call[1] === 'bootout'), ['launchctl', 'bootout', 'gui/501/com.cb-control']);
  assert.deepEqual(system.calls.find((call) => call[1] === 'bootstrap'), ['launchctl', 'bootstrap', 'gui/501', PLIST]);
});

test('a failed unload leaves the old agent and plist untouched', async () => {
  const system = fakeSystem({ fail: { bootout: true } });
  await assert.rejects(installAgent(system, options), /launchctl bootout gui\/501\/com.cb-control failed \(5\)/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.ok(!verbs(system).includes('bootstrap'));
});

test('refuses to continue while the old listener still holds the port', async () => {
  const system = fakeSystem({ lingering: ['*'] });
  await assert.rejects(installAgent(system, options), /Port 46987 is still listening on \*/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.ok(!verbs(system).includes('bootstrap'));
});

test('a new agent on the wrong address is rolled back to the previous agent', async () => {
  const system = fakeSystem({ bindsFor: { [OLD]: ['*'], [NEW]: ['*'] } });
  await assert.rejects(installAgent(system, options), /listen only on 127\.0\.0\.1 port 46987; saw \*/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.deepEqual(verbs(system), ['bootout', 'bootstrap', 'bootout', 'bootstrap']);
  assert.equal(system.running, OLD);
});

test('a failed load restores the previous agent', async () => {
  let bootstraps = 0;
  const system = fakeSystem();
  const run = system.run;
  system.run = (cmd, args) => (args[0] === 'bootstrap' && bootstraps++ === 0
    ? (system.calls.push([cmd, ...args]), { status: 5, stdout: '', stderr: 'Bootstrap failed: 5' })
    : run(cmd, args));
  await assert.rejects(installAgent(system, options), /launchctl bootstrap gui\/501 .* failed \(5\): Bootstrap failed: 5/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.equal(system.running, OLD);
});

test('a failed first install leaves no plist behind', async () => {
  const system = fakeSystem({ previous: null, loaded: false, fail: { bootstrap: true } });
  await assert.rejects(installAgent(system, options), /bootstrap/);
  assert.equal(system.files.has(PLIST), false);
});

test('an unloaded previous agent is restored but not started', async () => {
  const system = fakeSystem({ loaded: false, fail: { bootstrap: true } });
  await assert.rejects(installAgent(system, options), /bootstrap/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.equal(system.loaded, false);
});

test('reports a restored agent that never listens again', async () => {
  const system = fakeSystem({ bindsFor: { [OLD]: [], [NEW]: ['*'] } });
  await assert.rejects(installAgent(system, options), /Rollback failed: Expected com.cb-control to listen on any address port 46987; saw nothing/);
});

test('reports a failed rollback alongside the original error', async () => {
  const system = fakeSystem({ fail: { bootstrap: true } });
  await assert.rejects(installAgent(system, options), (err) => {
    assert.match(err.message, /launchctl bootstrap .* failed/);
    assert.match(err.message, /Rollback failed: launchctl bootstrap/);
    return true;
  });
});

test('uninstall keeps the plist when the agent will not unload', async () => {
  const system = fakeSystem({ fail: { bootout: true } });
  await assert.rejects(uninstallAgent(system, options), /bootout/);
  assert.equal(system.files.get(PLIST), OLD);
});

test('uninstall stops the agent, frees the port, and removes the plist', async () => {
  const system = fakeSystem();
  await uninstallAgent(system, options);
  assert.equal(system.files.has(PLIST), false);
  assert.deepEqual(system.listeners(), []);
});
