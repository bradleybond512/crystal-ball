// launchd entry point. Imports only Node built-ins before the daemon, so the
// logs stay bounded even when the daemon fails to load and launchd retries.

import { capLog } from './log-cap.mjs';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

function capLogs() {
  for (const fd of [1, 2]) {
    if (capLog(fd)) console.error('[cb-control] log reached its size limit and was cleared');
  }
}

capLogs();
setInterval(capLogs, CHECK_INTERVAL_MS).unref();
await import('./index.mjs');
