#!/usr/bin/env node
// Install cb-control as a macOS launchd user agent (boots at login, respawns).
//
//   node scripts/install-launchd.mjs                # install + load
//   node scripts/install-launchd.mjs --uninstall    # unload + remove

import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HOST, buildPlist } from './launchd-plist.mjs';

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

const HOST = process.env.CB_CONTROL_HOST || DEFAULT_HOST;
const PORT = process.env.CB_CONTROL_PORT ?? '46987';

const uninstall = process.argv.includes('--uninstall');

function which(bin) {
  try { return execSync(`command -v ${bin}`, { encoding: 'utf8' }).trim(); }
  catch { return null; }
}

function load() {
  try { execSync(`launchctl load -w ${PLIST}`, { stdio: 'inherit' }); } catch {}
}
function unload() {
  try { execSync(`launchctl unload -w ${PLIST}`, { stdio: 'inherit' }); } catch {}
}

if (uninstall) {
  if (!existsSync(PLIST)) { console.log('Nothing to uninstall.'); process.exit(0); }
  unload();
  unlinkSync(PLIST);
  console.log('Uninstalled ' + PLIST);
  process.exit(0);
}

const node = process.env.CB_CONTROL_NODE ?? which('node');
if (!node) {
  console.error('Could not find `node` on PATH. Install Node 20+ first.');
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

// If a prior copy is loaded, unload it so the new plist takes effect.
if (existsSync(PLIST)) unload();

writeFileSync(PLIST, plist);
console.log('Wrote ' + PLIST);
load();
console.log('Loaded. Logs: ' + join(LOG_DIR, 'cb-control.log'));
console.log('Daemon URL: http://' + HOST + ':' + PORT);
if (HOST === DEFAULT_HOST) {
  console.log('For phone access, run: npm run setup-https');
} else {
  console.warn('Warning: ' + HOST + ' can expose the daemon to your network over plain HTTP.');
}
