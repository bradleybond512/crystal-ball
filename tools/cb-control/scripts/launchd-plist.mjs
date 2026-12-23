// Builds the launchd property list for the cb-control user agent.

// launchd restarts a crashing daemon at most once per interval. A daemon that
// ran for longer than this restarts immediately.
export const THROTTLE_SECONDS = 60;

// Reachable only from this Mac. Tailscale HTTPS forwards to this address.
export const DEFAULT_HOST = '127.0.0.1';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const escapeXml = (value) => String(value).replace(/[&<>]/g, (char) => ENTITIES[char]);

export function buildPlist({ label, node, entry, host, port, path, root, stdoutPath, stderrPath }) {
  const text = (value) => `<string>${escapeXml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${text(label)}
  <key>ProgramArguments</key>
  <array>
    ${text(node)}
    ${text(entry)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>CB_CONTROL_HOST</key>${text(host || DEFAULT_HOST)}
    <key>CB_CONTROL_PORT</key>${text(port)}
    <key>PATH</key>${text(path)}
  </dict>
  <key>WorkingDirectory</key>${text(root)}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>${THROTTLE_SECONDS}</integer>
  <key>StandardOutPath</key>${text(stdoutPath)}
  <key>StandardErrorPath</key>${text(stderrPath)}
</dict>
</plist>
`;
}
