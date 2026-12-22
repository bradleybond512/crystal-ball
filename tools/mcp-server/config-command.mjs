import { MAX_VALUE_BYTES as MAX_VALUE, controlRequest } from './control-client.mjs';

// Mirrors CLI_READABLE_KEYS in src-tauri/src/control_socket.rs.
export const CLI_READABLE_KEYS = new Set([
  'OLLAMA_API_URL', 'OLLAMA_MODEL', 'CLAUDE_MODEL', 'WS_RELAY_URL',
  'VITE_WS_RELAY_URL', 'VITE_OPENSKY_RELAY_URL', 'S2U_TAK_URL', 'S2U_TLS_INSECURE_OPT_IN',
]);
const USAGE = 'Usage: crystalball config list|get KEY|set KEY [VALUE]|unset KEY [--json]';

export function exitCodeFor(response) {
  switch (response.code) {
    case 'saved':
    case 'ok':
      return 0;
    case 'not_running':
    case 'unsupported':
    case 'unavailable':
      return 2;
    case 'unauthorized':
      return 3;
    case 'pending':
      return 4;
    default:
      return 1;
  }
}

function messageFor(response, key) {
  switch (response.code) {
    case 'not_running':
      return "Crystal Ball isn't running.";
    case 'unavailable':
      return 'Crystal Ball is starting up and is not ready yet. Try again shortly.';
    case 'unsupported':
      return 'Settings control is not supported on this platform.';
    case 'unauthorized':
      return 'Token mismatch — restart Crystal Ball.';
    case 'loading':
      return 'Settings are still loading from the Keychain. Try again shortly.';
    case 'saves_gated':
    case 'refused':
      return 'Saves are paused. Open Settings and click Reload from Keychain.';
    case 'pending':
      return `Save not yet confirmed. Don't retry. Check with \`crystalball config get ${key}\`.`;
    case 'busy':
      return 'Crystal Ball is busy; the save did not start. Try again.';
    case 'unknown_key':
      return `Unknown setting ${key}. Run \`crystalball config list\`.`;
    case 'invalid_value':
      return 'Value rejected (empty, too long, or contains control characters).';
    default:
      return `Request failed (${response.code}).`;
  }
}

async function obtainValue(key, positional, io) {
  if (positional !== undefined) {
    if (positional.trim() === '') return { error: 'Empty value. Use `crystalball config unset KEY` to delete a setting.' };
    if (Buffer.byteLength(positional) > MAX_VALUE) return { error: 'Value is longer than 4096 bytes.' };
    if (!CLI_READABLE_KEYS.has(key)) {
      io.stderr('Warning: values given on the command line can appear in shell history and process listings. Omit VALUE to be prompted.\n');
    }
    return { value: positional };
  }
  if (io.stdinIsTTY) {
    const answer = await io.prompt(`Value for ${key} (hidden): `);
    if (answer.cancelled) return { exit: 130 };
    if (answer.aborted) {
      io.stderr('Input ended before a value was entered; nothing changed.\n');
      return { exit: 1 };
    }
    if (!answer.value) return { error: 'No value entered; nothing changed.' };
    if (Buffer.byteLength(answer.value) > MAX_VALUE) return { error: 'Value is longer than 4096 bytes.' };
    return { value: answer.value };
  }
  const raw = await io.readStdin(MAX_VALUE + 2);
  const value = raw.endsWith('\r\n') ? raw.slice(0, -2) : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  if (Buffer.byteLength(value) > MAX_VALUE) return { error: 'Value is longer than 4096 bytes.' };
  if (value.trim() === '') return { error: 'Empty input on stdin; nothing changed. Use `crystalball config unset KEY` to delete.' };
  return { value };
}

function printRead(response, json, io) {
  if (json) {
    io.stdout(JSON.stringify(response, null, 2) + '\n');
    return;
  }
  if (!['vault', 'absent'].includes(response.source) || response.pendingWrites > 0) {
    io.stderr(`Warning: settings source is ${response.source} with ${response.pendingWrites} pending write(s); values may not be current.\n`);
  }
  const width = Math.max(0, ...response.settings.map((s) => s.key.length));
  for (const s of response.settings) io.stdout(`${s.key.padEnd(width)}  ${s.value}\n`);
}

export async function runConfig(argv, io) {
  const json = argv.includes('--json');
  const [sub, key, positional, ...extra] = argv.filter((a) => a !== '--json');
  const known = ['list', 'get', 'set', 'unset'].includes(sub);
  const badArity = sub === 'list' ? key !== undefined
    : !key || extra.length > 0 || (sub !== 'set' && positional !== undefined);
  if (!known || badArity) {
    io.stderr(USAGE + '\n');
    return 64;
  }
  let request = sub === 'list' ? { op: 'list' } : { op: sub, key };
  if (sub === 'set') {
    const got = await obtainValue(key, positional, io);
    if (got.exit !== undefined) return got.exit;
    if (got.error) {
      io.stderr(got.error + '\n');
      return 1;
    }
    request = { op: 'set', key, value: got.value };
  }
  const response = await io.request(request);
  const exit = exitCodeFor(response);
  if (exit !== 0) {
    if (json) io.stdout(JSON.stringify({ ok: false, code: response.code }) + '\n');
    io.stderr(messageFor(response, key) + '\n');
    return exit;
  }
  if (sub === 'list' || sub === 'get') printRead(response, json, io);
  else if (json) io.stdout(JSON.stringify({ ok: true, code: response.code, sidecarSync: response.sidecarSync }) + '\n');
  else io.stdout(`${sub === 'set' ? 'Saved' : 'Removed'} ${key}.\n`);
  return 0;
}

export function hiddenPrompt(label, env = {}) {
  const { stdin = process.stdin, stderr = process.stderr, proc = process } = env;
  return new Promise((resolve) => {
    let value = '';
    let finished = false;
    function finish(result) {
      if (finished) return;
      finished = true;
      try { stdin.setRawMode(false); } catch { /* terminal already closed */ }
      stdin.pause();
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('error', onEnd);
      proc.off('SIGTERM', onSignal);
      stderr.write('\n');
      resolve(result);
    }
    function onSignal() { finish({ cancelled: true }); }
    function onEnd() { finish({ aborted: true }); }
    function onData(chunk) {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\u0003') return finish({ cancelled: true });
        if (ch === '\u0004') return finish({ aborted: true });
        if (ch === '\r' || ch === '\n') return finish({ value });
        if (ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    }
    stderr.write(label);
    proc.once('SIGTERM', onSignal);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onEnd);
  });
}

async function readAllStdin(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > limit) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function nodeConfigIo() {
  return {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    readStdin: readAllStdin,
    prompt: hiddenPrompt,
    request: (r) => controlRequest(r),
  };
}
