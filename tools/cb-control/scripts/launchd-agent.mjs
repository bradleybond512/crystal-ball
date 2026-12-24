// Replaces or removes the cb-control launchd agent. Success is reported only
// once launchd shows the new job running and that job's own process is the
// only listener on the address and port its plist names. Everything is checked
// before the first change; any failure after it restores the previous agent
// and verifies it on the address and port from its own plist.
//
// `system` supplies the side effects (see launchd-system.mjs), so tests can
// drive every failure path:
//   run(cmd, args) -> spawnSync result (no shell)
//   job(service) -> { loaded, pid }        throws unless launchd gave an answer
//   listeners(port) -> [{ pid, address }]  throws unless lsof gave an answer
//   alive(pid) -> boolean
//   expectedAddresses(host) -> normalized addresses the host binds to
//   readFile(path) -> string | null, writeFile(path, text), removeFile(path)
//   sleep(ms) -> Promise

import { resolveHost, resolvePort } from '../server/listen-address.mjs';

const POLL_MS = 250;
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };

function plistValue(plist, key) {
  const match = plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return match?.[1].replace(/&(amp|lt|gt);/g, (entity) => ENTITIES[entity]);
}

async function listenTarget(system, plist) {
  const host = resolveHost(plistValue(plist, 'CB_CONTROL_HOST'));
  const port = resolvePort(plistValue(plist, 'CB_CONTROL_PORT'));
  if (port === 0) throw new Error('The launchd agent needs a fixed CB_CONTROL_PORT, not 0');
  return { host, port, expected: await system.expectedAddresses(host) };
}

const describe = (listeners) => listeners.map(({ address, pid }) => `${address} (pid ${pid})`).join(', ') || 'nothing';

export async function installAgent(system, { uid, label, plistPath, plist, timeoutMs = 15_000 }) {
  const agent = controls(system, { uid, label, plistPath, timeoutMs });
  const target = await listenTarget(system, plist);
  const previousPlist = system.readFile(plistPath);
  const previous = previousPlist === null ? null : await listenTarget(system, previousPlist);
  const original = system.job(agent.service);
  if (original.loaded && previousPlist === null) {
    throw new Error(`${agent.service} is loaded but ${plistPath} does not exist, so it could not be restored. Unload it first; nothing was changed`);
  }
  const blocking = system.listeners(target.port).filter((listener) => listener.pid !== original.pid);
  if (blocking.length) {
    throw new Error(`Port ${target.port} is already in use by ${describe(blocking)}; nothing was changed`);
  }

  let wrote = false;
  try {
    if (original.loaded) await agent.stop(original);
    wrote = true;
    system.writeFile(plistPath, plist);
    agent.start();
    await agent.verify(target);
  } catch (err) {
    const problems = [err.message];
    try {
      const now = system.job(agent.service);
      const untouched = !wrote && now.loaded && now.pid === original.pid;
      if (!untouched) {
        // Put the persisted plist back as soon as launchd has unloaded the job,
        // even if its process lingers, so login cannot relaunch the rejected one.
        if (now.loaded) await agent.unload(now);
        if (previousPlist === null) system.removeFile(plistPath);
        else system.writeFile(plistPath, previousPlist);
        if (now.loaded) await agent.awaitExit(now);
        if (original.loaded) {
          agent.start();
          await agent.verify(previous);
        }
      }
    } catch (rollbackErr) {
      problems.push('Rollback failed: ' + rollbackErr.message);
    }
    throw new Error(problems.join('\n'));
  }
}

export async function uninstallAgent(system, { uid, label, plistPath, timeoutMs = 15_000 }) {
  const agent = controls(system, { uid, label, plistPath, timeoutMs });
  const job = system.job(agent.service);
  if (job.loaded) await agent.stop(job);
  system.removeFile(plistPath);
}

function controls(system, { uid, label, plistPath, timeoutMs }) {
  const domain = `gui/${uid}`;
  const service = `${domain}/${label}`;
  // Processes this run stopped. launchd must not start a second daemon while
  // any of them is still alive.
  const stopped = new Set();

  const launchctl = (...args) => {
    const result = system.run('launchctl', args);
    if (result.status !== 0) {
      throw new Error(`launchctl ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || result.error?.message || '').trim()}`);
    }
  };

  async function until(done, explain) {
    for (let waited = 0; ; waited += POLL_MS) {
      if (done()) return;
      if (waited >= timeoutMs) throw new Error(explain());
      await system.sleep(POLL_MS);
    }
  }

  return {
    service,
    start() {
      const running = [...stopped].filter((pid) => system.alive(pid));
      if (running.length) throw new Error(`Not starting ${label} while stopped process ${running.join(', ')} is still running`);
      launchctl('bootstrap', domain, plistPath);
    },
    async unload(job) {
      if (job.pid) stopped.add(job.pid);
      launchctl('bootout', service);
      await until(() => !system.job(service).loaded, () => `${service} is still loaded after bootout`);
    },
    async awaitExit(job) {
      if (job.pid) await until(() => !system.alive(job.pid), () => `${label} process ${job.pid} is still running after bootout`);
    },
    async stop(job) {
      await this.unload(job);
      await this.awaitExit(job);
    },
    async verify({ port, expected }) {
      let seen = 'nothing yet';
      await until(() => {
        const job = system.job(service);
        const listeners = system.listeners(port);
        seen = `job pid ${job.pid ?? 'none'}, listeners ${describe(listeners)}`;
        return listeners.length > 0
          && listeners.every((listener) => listener.pid === job.pid && expected.includes(listener.address));
      }, () => `Expected ${label}'s own process to be the only listener on ${expected.join(', ')} port ${port}; saw ${seen}`);
    },
  };
}
