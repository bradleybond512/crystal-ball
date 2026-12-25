// Where the daemon listens. Shared by the server and the launchd installer.
// Node listens on every interface when given an empty host, so an empty or
// blank CB_CONTROL_HOST must fall back to loopback, never pass through.

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 46987;

export function resolveHost(value) {
  return value?.trim() || DEFAULT_HOST;
}

export function resolvePort(value) {
  const text = value?.trim();
  if (!text) return DEFAULT_PORT;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid CB_CONTROL_PORT: ${value}`);
  return port;
}
