// Replaces or removes the cb-control launchd agent, and only reports success
// once launchd and the listening sockets confirm it. A failed replacement
// restores the previous agent and waits for it to listen again.
//
// `system` supplies the side effects so tests can drive every failure path:
//   run(cmd, args) -> { status, stdout, stderr }   (spawnSync shape, no shell)
//   listeners(port) -> addresses listening on the port, e.g. ['127.0.0.1'], ['*']
//   readFile(path) -> string | null, writeFile(path, text), removeFile(path)
//   sleep(ms) -> Promise

const POLL_MS = 250;

export async function installAgent(system, { uid, label, plistPath, plist, port, expected, timeoutMs = 15_000 }) {
  const agent = controls(system, { uid, label, plistPath, port, timeoutMs });
  const previous = system.readFile(plistPath);
  const wasLoaded = agent.loaded();
  await agent.stop();
  try {
    system.writeFile(plistPath, plist);
    agent.start();
    await agent.waitForListeners(expected);
  } catch (err) {
    const problems = [err.message];
    try {
      await agent.stop();
      if (previous === null) system.removeFile(plistPath);
      else system.writeFile(plistPath, previous);
      if (previous !== null && wasLoaded) {
        agent.start();
        await agent.waitForListeners(null);
      }
    } catch (rollbackErr) {
      problems.push('Rollback failed: ' + rollbackErr.message);
    }
    throw new Error(problems.join('\n'));
  }
}

export async function uninstallAgent(system, { uid, label, plistPath, port, timeoutMs = 15_000 }) {
  await controls(system, { uid, label, plistPath, port, timeoutMs }).stop();
  system.removeFile(plistPath);
}

function controls(system, { uid, label, plistPath, port, timeoutMs }) {
  const domain = `gui/${uid}`;
  const service = `${domain}/${label}`;

  const launchctl = (...args) => {
    const result = system.run('launchctl', args);
    if (result.status !== 0) {
      throw new Error(`launchctl ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`);
    }
  };
  const loaded = () => system.run('launchctl', ['print', service]).status === 0;

  async function until(done, describe) {
    for (let waited = 0; ; waited += POLL_MS) {
      if (done()) return;
      if (waited >= timeoutMs) throw new Error(describe());
      await system.sleep(POLL_MS);
    }
  }

  return {
    loaded,
    start: () => launchctl('bootstrap', domain, plistPath),
    async stop() {
      if (loaded()) launchctl('bootout', service);
      await until(() => !loaded(), () => `${service} is still loaded after bootout`);
      await until(() => system.listeners(port).length === 0,
        () => `Port ${port} is still listening on ${system.listeners(port).join(', ')} after stopping ${label}`);
    },
    async waitForListeners(expected) {
      let seen = [];
      await until(() => {
        seen = system.listeners(port);
        return seen.length > 0 && (!expected || seen.every((address) => expected.includes(address)));
      }, () => `Expected ${label} to listen ${expected ? 'only on ' + expected.join(', ') : 'on any address'} port ${port}; saw ${seen.join(', ') || 'nothing'}`);
    },
  };
}
