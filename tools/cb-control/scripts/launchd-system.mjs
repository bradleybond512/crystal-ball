// The real side effects behind launchd-agent.mjs, on macOS.

import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export const system = {
  run: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }),
  listeners(port) {
    const out = spawnSync('lsof', ['-nP', '-a', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' }).stdout ?? '';
    const addresses = out.split('\n').filter((line) => line.startsWith('n'))
      .map((line) => line.slice(1, line.lastIndexOf(':')).replace(/^\[(.*)\]$/, '$1'));
    return [...new Set(addresses)];
  },
  readFile: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
  writeFile: (path, text) => writeFileSync(path, text),
  removeFile: (path) => { if (existsSync(path)) unlinkSync(path); },
  sleep,
};

// lsof prints a wildcard bind as '*'.
export async function expectedAddresses(host) {
  if (host === '0.0.0.0' || host === '::') return ['*'];
  if (isIP(host)) return [host];
  return (await lookup(host, { all: true })).map((entry) => entry.address);
}
