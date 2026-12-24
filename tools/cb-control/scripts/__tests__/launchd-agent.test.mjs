import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveHost } from '../../server/listen-address.mjs';
import { installAgent, uninstallAgent } from '../launchd-agent.mjs';
import { buildPlist } from '../launchd-plist.mjs';
import { normalizeAddress } from '../launchd-system.mjs';

const PLIST = '/Users/me/Library/LaunchAgents/My Agents/com.cb-control.plist';
const plistFor = (host, port = '46987') => buildPlist({
  label: 'com.cb-control', node: '/bin/node', entry: '/app/launch.mjs', host, port,
  path: '/bin', root: '/app', stdoutPath: '/out', stderrPath: '/err',
});
const OLD = plistFor('0.0.0.0');
const NEW = plistFor('');
const options = { uid: 501, label: 'com.cb-control', plistPath: PLIST, plist: NEW, timeoutMs: 1_000 };

const valueOf = (plist, key) => plist.match(new RegExp(`<key>${key}</key><string>([^<]*)</string>`))[1];
const bindsOf = (plist) => [{ port: Number(valueOf(plist, 'CB_CONTROL_PORT')), address: normalizeAddress(resolveHost(valueOf(plist, 'CB_CONTROL_HOST'))) }];

// A fake launchd. Each bootstrap starts a new process that listens where its
// plist says, or where `binds` overrides; `others` are unrelated processes.
function fakeSystem({ previous = OLD, loaded = true, binds = new Map(), fail = {}, others = [], onBootstrap } = {}) {
  const files = new Map(previous === null ? [] : [[PLIST, previous]]);
  const processes = new Map();
  let nextPid = 100;
  const spawn = (plist) => {
    const pid = nextPid++;
    processes.set(pid, binds.has(plist) ? binds.get(plist) : bindsOf(plist));
    return pid;
  };
  const system = {
    files, others: [...others], calls: [],
    current: loaded ? { loaded: true, pid: spawn(previous) } : { loaded: false, pid: null },
    run(cmd, args) {
      system.calls.push([cmd, ...args]);
      const [verb] = args;
      if (fail[verb]?.()) return { status: 5, stdout: '', stderr: `${verb}: Input/output error` };
      if (verb === 'bootout') {
        const linger = typeof fail.linger === 'function' ? fail.linger() : fail.linger;
        if (!linger) processes.delete(system.current.pid);
        system.current = { loaded: false, pid: null };
      }
      if (verb === 'bootstrap') {
        system.current = { loaded: true, pid: spawn(files.get(args[2])) };
        onBootstrap?.(system);
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    job(service) {
      if (fail.print) throw new Error('launchctl print failed (112): Bad request');
      assert.equal(service, 'gui/501/com.cb-control');
      return system.current;
    },
    listeners(port) {
      if (fail.lsof) throw new Error('lsof could not run: spawnSync lsof ENOENT');
      const owned = [...processes].flatMap(([pid, socks]) => socks.map((sock) => ({ pid, ...sock })));
      return [...system.others, ...owned].filter((sock) => sock.port === port).map(({ pid, address }) => ({ pid, address }));
    },
    alive: (pid) => processes.has(pid),
    expectedAddresses: async (host) => [normalizeAddress(host)],
    readFile: (path) => files.get(path) ?? null,
    writeFile: (path, text) => files.set(path, text),
    removeFile: (path) => files.delete(path),
    sleep: async () => {},
  };
  return system;
}

const verbs = (system) => system.calls.map((call) => call[1]);
const own = (system, address) => [{ pid: system.current.pid, address }];

test('replaces a wildcard agent and confirms its own process listens on loopback', async () => {
  const system = fakeSystem();
  await installAgent(system, options);
  assert.deepEqual(verbs(system), ['bootout', 'bootstrap']);
  assert.equal(system.files.get(PLIST), NEW);
  assert.deepEqual(system.listeners(46987), own(system, '127.0.0.1'));
});

test('passes paths to launchctl as single arguments, without a shell', async () => {
  const system = fakeSystem();
  await installAgent(system, options);
  assert.deepEqual(system.calls, [['launchctl', 'bootout', 'gui/501/com.cb-control'], ['launchctl', 'bootstrap', 'gui/501', PLIST]]);
});

test('a failed unload leaves the old agent running and its plist untouched', async () => {
  const system = fakeSystem({ fail: { bootout: () => true } });
  const before = system.current;
  await assert.rejects(installAgent(system, options), /launchctl bootout gui\/501\/com.cb-control failed \(5\)/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.equal(system.current, before);
  assert.deepEqual(verbs(system), ['bootout']);
});

test('an occupied destination port is refused before the old agent is touched', async () => {
  const system = fakeSystem({ others: [{ pid: 7, port: 47000, address: '127.0.0.1' }] });
  const before = system.current;
  await assert.rejects(installAgent(system, { ...options, plist: plistFor('', '47000') }),
    /Port 47000 is already in use by 127\.0\.0\.1 \(pid 7\); nothing was changed/);
  assert.deepEqual(verbs(system), []);
  assert.equal(system.current, before);
  assert.equal(system.files.get(PLIST), OLD);
});

test('another process sharing the old agent port is refused before any change', async () => {
  const system = fakeSystem({ others: [{ pid: 7, port: 46987, address: '127.0.0.1' }] });
  await assert.rejects(installAgent(system, options), /in use by 127\.0\.0\.1 \(pid 7\)/);
  assert.deepEqual(verbs(system), []);
});

test('an unrelated loopback listener is not mistaken for the new daemon', async () => {
  const system = fakeSystem({
    binds: new Map([[NEW, []]]),
    onBootstrap: (s) => { if (s.files.get(PLIST) === NEW) s.others.push({ pid: 7, port: 46987, address: '127.0.0.1' }); },
  });
  await assert.rejects(installAgent(system, options),
    /own process to be the only listener on 127\.0\.0\.1 port 46987; saw job pid \d+, listeners 127\.0\.0\.1 \(pid 7\)/);
});

test('an extra listener beside the new daemon fails the install', async () => {
  const system = fakeSystem({ binds: new Map([[NEW, [{ port: 46987, address: '127.0.0.1' }, { port: 46987, address: '*' }]]]) });
  await assert.rejects(installAgent(system, options), /listeners 127\.0\.0\.1 \(pid \d+\), \* \(pid \d+\)/);
  assert.equal(system.files.get(PLIST), OLD);
});

test('a new agent on the wrong address is rolled back to the previous agent', async () => {
  const system = fakeSystem({ binds: new Map([[NEW, [{ port: 46987, address: '*' }]]]) });
  await assert.rejects(installAgent(system, options), (err) => {
    assert.match(err.message, /only listener on 127\.0\.0\.1 port 46987/);
    assert.doesNotMatch(err.message, /Rollback failed/);
    return true;
  });
  assert.equal(system.files.get(PLIST), OLD);
  assert.deepEqual(verbs(system), ['bootout', 'bootstrap', 'bootout', 'bootstrap']);
  assert.deepEqual(system.listeners(46987), own(system, '*'));
});

test('rollback verifies the previous agent on its own port and address', async () => {
  const previous = plistFor('0.0.0.0', '44000');
  const system = fakeSystem({ previous, binds: new Map([[NEW, []]]) });
  await assert.rejects(installAgent(system, options), (err) => {
    assert.doesNotMatch(err.message, /Rollback failed/);
    return true;
  });
  assert.equal(system.files.get(PLIST), previous);
  assert.deepEqual(system.listeners(44000), own(system, '*'));
});

test('a failed load after unloading restores and restarts the previous agent', async () => {
  let bootstraps = 0;
  const system = fakeSystem({ fail: { bootstrap: () => bootstraps++ === 0 } });
  await assert.rejects(installAgent(system, options), /launchctl bootstrap gui\/501 .* failed \(5\)/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.deepEqual(system.listeners(46987), own(system, '*'));
});

test('an old process that outlives bootout is never joined by a second daemon', async () => {
  const system = fakeSystem({ fail: { linger: true } });
  const oldPid = system.current.pid;
  await assert.rejects(installAgent(system, options), (err) => {
    assert.match(err.message, new RegExp(`com.cb-control process ${oldPid} is still running after bootout`));
    assert.match(err.message, new RegExp(`Rollback failed: Not starting com.cb-control while stopped process ${oldPid} is still running`));
    return true;
  });
  assert.deepEqual(verbs(system), ['bootout']);
  assert.equal(system.files.get(PLIST), OLD);
  assert.deepEqual(system.listeners(46987), [{ pid: oldPid, address: '*' }]);
});

test('a new process that outlives its rollback bootout still gets the previous plist back, and no second daemon', async () => {
  let bootouts = 0;
  const system = fakeSystem({
    binds: new Map([[NEW, [{ port: 46987, address: '*' }]]]),
    fail: { linger: () => ++bootouts === 2 },
  });
  await assert.rejects(installAgent(system, options), /Rollback failed: com.cb-control process \d+ is still running after bootout/);
  assert.deepEqual(verbs(system), ['bootout', 'bootstrap', 'bootout']);
  assert.equal(system.files.get(PLIST), OLD);
  assert.equal(system.listeners(46987).length, 1);
});

test('a failed first install whose process lingers still removes its plist', async () => {
  const system = fakeSystem({
    previous: null, loaded: false, fail: { linger: true },
    binds: new Map([[NEW, [{ port: 46987, address: '*' }]]]),
  });
  await assert.rejects(installAgent(system, options), /Rollback failed: com.cb-control process \d+ is still running after bootout/);
  assert.deepEqual(verbs(system), ['bootstrap', 'bootout']);
  assert.equal(system.files.has(PLIST), false);
});

test('a failed first install leaves no plist behind', async () => {
  const system = fakeSystem({ previous: null, loaded: false, fail: { bootstrap: () => true } });
  await assert.rejects(installAgent(system, options), /bootstrap/);
  assert.equal(system.files.has(PLIST), false);
});

test('an unloaded previous agent is restored but not started', async () => {
  const system = fakeSystem({ loaded: false, fail: { bootstrap: () => true } });
  await assert.rejects(installAgent(system, options), /bootstrap/);
  assert.equal(system.files.get(PLIST), OLD);
  assert.equal(system.current.loaded, false);
});

test('a loaded agent with no plist on disk is refused, since it could not be restored', async () => {
  const system = fakeSystem({ previous: null, loaded: false });
  system.current = { loaded: true, pid: 99 };
  await assert.rejects(installAgent(system, options), /does not exist, so it could not be restored/);
  assert.deepEqual(verbs(system), []);
});

test('reports a failed rollback alongside the original error', async () => {
  const system = fakeSystem({ fail: { bootstrap: () => true } });
  await assert.rejects(installAgent(system, options), (err) => {
    assert.match(err.message, /launchctl bootstrap .* failed/);
    assert.match(err.message, /Rollback failed: launchctl bootstrap/);
    return true;
  });
});

test('reports a restored agent that never listens again', async () => {
  const system = fakeSystem({ binds: new Map([[OLD, []], [NEW, [{ port: 46987, address: '*' }]]]) });
  await assert.rejects(installAgent(system, options),
    /Rollback failed: Expected com.cb-control's own process to be the only listener on \* port 46987; saw job pid \d+, listeners nothing/);
});

test('a launchctl print failure stops before anything changes', async () => {
  const system = fakeSystem({ fail: { print: true } });
  await assert.rejects(installAgent(system, options), /launchctl print failed \(112\)/);
  assert.deepEqual(verbs(system), []);
  assert.equal(system.files.get(PLIST), OLD);
});

test('an lsof failure stops before anything changes', async () => {
  const system = fakeSystem({ fail: { lsof: true } });
  await assert.rejects(installAgent(system, options), /lsof could not run/);
  assert.deepEqual(verbs(system), []);
  assert.equal(system.files.get(PLIST), OLD);
});

test('refuses an ephemeral port before anything changes', async () => {
  const system = fakeSystem();
  await assert.rejects(installAgent(system, { ...options, plist: plistFor('', '0') }), /needs a fixed CB_CONTROL_PORT/);
  assert.deepEqual(verbs(system), []);
});

test('accepts an IPv6 listener spelled differently from the chosen host', async () => {
  const plist = plistFor('0:0:0:0:0:0:0:1');
  const system = fakeSystem({ binds: new Map([[plist, [{ port: 46987, address: '::1' }]]]) });
  await installAgent(system, { ...options, plist });
});

test('uninstall keeps the plist when the agent will not unload', async () => {
  const system = fakeSystem({ fail: { bootout: () => true } });
  await assert.rejects(uninstallAgent(system, options), /bootout/);
  assert.equal(system.files.get(PLIST), OLD);
});

test('uninstall stops the agent, waits for its process, and removes the plist', async () => {
  const system = fakeSystem();
  await uninstallAgent(system, options);
  assert.equal(system.files.has(PLIST), false);
  assert.deepEqual(system.listeners(46987), []);
});
