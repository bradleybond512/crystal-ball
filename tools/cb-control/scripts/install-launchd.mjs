#!/usr/bin/env node
// Install cb-control as a macOS launchd user agent (boots at login, respawns).
//
//   node scripts/install-launchd.mjs                # install + load
//   node scripts/install-launchd.mjs --uninstall    # unload + remove

import { execSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeRuntimeProblem } from './node-runtime.mjs';
import { DEFAULT_HOST, resolveHost, resolvePort } from '../server/listen-address.mjs';
import { installAgent, uninstallAgent } from './launchd-agent.mjs';
import { buildPlist } from './launchd-plist.mjs';
import { system } from './launchd-system.mjs';

if (platform() !== 'darwin') {
  console.error('launchd installer is macOS-only. On Linux, use systemd --user.');
  process.exit(1);
}

const LABEL = 'com.cb-control';
const AGENTS_DIR = join(homedir(), 'Library', 'LaunchAgents');
const PLIST = join(AGENTS_DIR, `${LABEL}.plist`);
const LOG_DIR = join(homedir(), 'Library', 'Logs');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ENTRY = join(ROOT, 'server', 'launch.mjs');

const HOST = resolveHost(process.env.CB_CONTROL_HOST);
const PORT = resolvePort(process.env.CB_CONTROL_PORT);
const UID = process.getuid();

const uninstall = process.argv.includes('--uninstall');

function which(bin) {
  try { return execSync(`command -v ${bin}`, { encoding: 'utf8' }).trim(); }
  catch { return null; }
}

try {
  if (uninstall) {
    if (!existsSync(PLIST)) { console.log('Nothing to uninstall.'); process.exit(0); }
    await uninstallAgent(system, { uid: UID, label: LABEL, plistPath: PLIST });
    console.log('Uninstalled ' + PLIST);
    process.exit(0);
  }

  const node = process.env.CB_CONTROL_NODE ?? which('node');
  if (!node) {
    console.error('Could not find `node` on PATH. Install Node 22+ first.');
    process.exit(1);
  }

  const runtimeProblem = nodeRuntimeProblem(node);
  if (runtimeProblem) {
    console.error(runtimeProblem + '. Nothing was changed.');
    process.exit(1);
  }

  mkdirSync(AGENTS_DIR, { recursive: true });
  mkdirSync(LOG_DIR, { recursive: true });

  const plist = buildPlist({
    label: LABEL, node, entry: ENTRY, host: HOST, port: PORT, root: ROOT,
    path: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    stdoutPath: join(LOG_DIR, 'cb-control.log'),
    stderrPath: join(LOG_DIR, 'cb-control.err.log'),
  });

  await installAgent(system, { uid: UID, label: LABEL, plistPath: PLIST, plist });
} catch (err) {
  console.error('cb-control launchd ' + (uninstall ? 'uninstall' : 'install') + ' failed:\n' + err.message);
  process.exit(1);
}

console.log('Installed ' + PLIST + ' and confirmed it is listening.');
console.log('Logs: ' + join(LOG_DIR, 'cb-control.log'));
console.log('Daemon URL: http://' + HOST + ':' + PORT);
if (HOST === DEFAULT_HOST) {
  console.log('For phone access, run: npm run setup-https');
} else {
  console.warn('Warning: ' + HOST + ' can expose the daemon to your network over plain HTTP.');
}
