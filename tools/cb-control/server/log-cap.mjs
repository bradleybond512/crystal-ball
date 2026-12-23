// Keeps launchd's log files private and below a fixed size.
//
// Works on the open descriptors, so there is no path to get wrong. launchd
// opens the files for append, so writes continue at the start after a truncate.

import { fchmodSync, fstatSync, ftruncateSync } from 'node:fs';

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Empty the log behind `fd` when it is over the limit. Returns true if it did. */
export function capLog(fd, maxBytes = MAX_LOG_BYTES) {
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return false;
    // The startup banner includes the bearer token.
    if (stat.mode & 0o077) fchmodSync(fd, 0o600);
    if (stat.size <= maxBytes) return false;
    ftruncateSync(fd, 0);
    return true;
  } catch {
    // Log upkeep must never stop the daemon.
    return false;
  }
}
