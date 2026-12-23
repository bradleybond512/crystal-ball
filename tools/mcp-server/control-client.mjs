import { readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const APP_ID = 'com.bradleybond.crystalball';

// Mirrors Tauri 2 app_data_dir()/app_log_dir() (tauri path/desktop.rs, dirs crate).
export function resolveControlPaths({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  if (platform === 'darwin') {
    return {
      socketPath: join(home, 'Library', 'Application Support', APP_ID, 'control', 'control.sock'),
      logsDir: join(home, 'Library', 'Logs', APP_ID),
    };
  }
  if (platform === 'linux') {
    const xdg = env.XDG_DATA_HOME;
    const dataHome = xdg && isAbsolute(xdg) ? xdg : join(home, '.local', 'share');
    return { socketPath: join(dataHome, APP_ID, 'control', 'control.sock'), logsDir: join(dataHome, APP_ID, 'logs') };
  }
  return null;
}

const CLIENT_TIMEOUT_MS = 25_000;
export const MAX_VALUE_BYTES = 4096;
const MAX_RESPONSE = 256 * 1024;

const isWrite = (op) => op === 'set' || op === 'unset';
const local = (code, message) => ({ ok: false, code, message });

function readToken(logsDir) {
  try {
    return readFileSync(join(logsDir, 'sidecar.token'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/**
 * Sends exactly one request and never retries. Every message this module
 * produces is fixed text; the request value is never echoed.
 */
export function controlRequest(request, options = {}) {
  const {
    timeoutMs = CLIENT_TIMEOUT_MS,
    platform = process.platform,
  } = options;
  const defaults = resolveControlPaths({ platform, home: options.home, env: options.env });
  if (!defaults) return Promise.resolve(local('unsupported', 'Settings control is not supported on this platform.'));
  const { socketPath = defaults.socketPath, logsDir = defaults.logsDir } = options;
  const token = readToken(logsDir);
  if (!token) return Promise.resolve(local('not_running', "Crystal Ball isn't running."));
  const unknown = isWrite(request.op)
    ? local('pending', 'No confirmation received. The save may still finish.')
    : local('failed', 'No response from Crystal Ball.');

  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    let buf = '';
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => done(connected ? unknown : local('failed', 'Could not connect to Crystal Ball.')), timeoutMs);
    function done(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    }
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      connected = true;
      socket.write(JSON.stringify({ token, ...request }) + '\n');
    });
    socket.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_RESPONSE) return done(local('failed', 'Response too large.'));
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        done(JSON.parse(buf.slice(0, nl)));
      } catch {
        done(unknown);
      }
    });
    socket.on('end', () => done(unknown));
    socket.on('error', (err) => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') return done(local('not_running', "Crystal Ball isn't running."));
      done(connected ? unknown : local('failed', 'Could not connect to Crystal Ball.'));
    });
  });
}
