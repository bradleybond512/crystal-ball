// Builds the launchd property list for the cb-control user agent.

import { resolveHost } from '../server/listen-address.mjs';

// launchd restarts a crashing daemon at most once per interval. A daemon that
// ran for longer than this restarts immediately.
export const THROTTLE_SECONDS = 60;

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
    <key>CB_CONTROL_HOST</key>${text(resolveHost(host))}
    <key>CB_CONTROL_PORT</key>${text(port)}
    <key>PATH</key>${text(path)}
    <key>CB_CONTROL_STDOUT_LOG</key>${text(stdoutPath)}
    <key>CB_CONTROL_STDERR_LOG</key>${text(stderrPath)}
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
