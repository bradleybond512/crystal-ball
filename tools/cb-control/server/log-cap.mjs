// Keeps launchd's log files private and below a fixed size.
//
// Acts only on a dedicated log: the path the installer told launchd to open
// (passed in the environment) must be a regular file of this user's, not a
// symlink or a hard link, and the same file that is open on the descriptor.
// A terminal, a shell redirect or a log linked to another file is left alone.
// launchd opens the files for append, so writes continue at the start after a
// truncate.

import { fchmodSync, fstatSync, ftruncateSync, lstatSync } from 'node:fs';

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Empty the log behind `fd` when it is over the limit. Returns true if it did. */
export function capLog(fd, path, maxBytes = MAX_LOG_BYTES, uid = process.getuid()) {
  try {
    if (!path) return false;
    const named = lstatSync(path);
    if (!named.isFile() || named.nlink !== 1 || named.uid !== uid) return false;
    const open = fstatSync(fd);
    if (open.dev !== named.dev || open.ino !== named.ino) return false;
    if (open.mode & 0o077) fchmodSync(fd, 0o600);
    if (open.size <= maxBytes) return false;
    ftruncateSync(fd, 0);
    return true;
  } catch {
    // Log upkeep must never stop the daemon.
    return false;
  }
}
