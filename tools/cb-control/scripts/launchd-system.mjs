// The real side effects behind launchd-agent.mjs, on macOS, plus the parsers
// for the tools' output. Anything other than a confirmed answer throws.

import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

// launchctl print exits 113 when the service is not loaded.
const NOT_LOADED = 113;

export function parseJob({ status, stdout, stderr, error }) {
  if (error) throw new Error(`launchctl print could not run: ${error.message}`);
  if (status === NOT_LOADED) return { loaded: false, pid: null };
  if (status !== 0) throw new Error(`launchctl print failed (${status}): ${(stderr || stdout || '').trim()}`);
  const pid = stdout.match(/^\tpid = (\d+)$/m);
  return { loaded: true, pid: pid ? Number(pid[1]) : null };
}

// Compares addresses the way the kernel does: IPv6 spellings collapse to one
// form, and lsof's '*' stands for a wildcard bind.
export function normalizeAddress(address) {
  let bare = address.replace(/^\[(.*)\]$/, '$1');
  if (isIP(bare) === 6) bare = new URL(`http://[${bare}]`).hostname.slice(1, -1);
  return bare === '0.0.0.0' || bare === '::' ? '*' : bare;
}

// lsof -Fpn prints a 'p<pid>' line, then 'f<fd>' and 'n<address>:<port>' lines
// for each listening socket. It exits 1 with no output when nothing matches.
export function parseListeners({ status, stdout, stderr, error }) {
  if (error) throw new Error(`lsof could not run: ${error.message}`);
  if (status === 1 && !stdout.trim() && !stderr.trim()) return [];
  if (status !== 0) throw new Error(`lsof failed (${status}): ${(stderr || stdout || '').trim()}`);
  const listeners = [];
  let pid = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (line.startsWith('n')) listeners.push({ pid, address: normalizeAddress(line.slice(1, line.lastIndexOf(':'))) });
  }
  if (listeners.some((listener) => !Number.isInteger(listener.pid))) throw new Error(`lsof output had a socket without a pid: ${stdout}`);
  return listeners;
}

export async function expectedAddresses(host) {
  if (isIP(host) || host === '*') return [normalizeAddress(host)];
  return (await lookup(host, { all: true })).map((entry) => normalizeAddress(entry.address));
}

export const system = {
  run: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }),
  job: (service) => parseJob(spawnSync('launchctl', ['print', service], { encoding: 'utf8' })),
  listeners: (port) => parseListeners(spawnSync('lsof', ['-nP', '-a', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpn'], { encoding: 'utf8' })),
  alive(pid) {
    try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
  },
  expectedAddresses,
  readFile: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
  writeFile: (path, text) => writeFileSync(path, text),
  removeFile: (path) => { if (existsSync(path)) unlinkSync(path); },
  sleep,
};
