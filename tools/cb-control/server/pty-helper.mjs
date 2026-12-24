// node-pty ships its macOS spawn-helper without the execute bit, so every PTY
// spawn fails with posix_spawnp until something sets it. Dependency install
// scripts are disabled in this repo, so set it here, for that one file only.

import { closeSync, constants, fchmodSync, fstatSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const EXECUTABLE = 0o755;

function installedPackageDir() {
  return dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
}

/**
 * Make the prebuilt spawn-helper executable. Never throws: a daemon that can
 * still serve tmux sessions is better than one that refuses to start.
 * @returns {{status: 'skipped' | 'ready' | 'repaired' | 'failed', error?: Error}}
 */
export function ensurePtyHelper({ packageDir, platform = process.platform, arch = process.arch } = {}) {
  if (platform !== 'darwin') return { status: 'skipped' };
  let fd;
  try {
    const helper = join(packageDir ?? installedPackageDir(), 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
    // O_NOFOLLOW plus fchmod: never change the mode of a symlink's target.
    // O_NONBLOCK: a FIFO at this path must not hang startup before fstat
    // rejects it.
    fd = openSync(helper, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${helper} is not a regular file`);
    if (stat.mode & constants.S_IXUSR) return { status: 'ready' };
    fchmodSync(fd, EXECUTABLE);
    return { status: 'repaired' };
  } catch (error) {
    // No prebuilt helper: node-pty was compiled locally, which sets the bit.
    if (error.code === 'ENOENT') return { status: 'skipped' };
    return { status: 'failed', error };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
