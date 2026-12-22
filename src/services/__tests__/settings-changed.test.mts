// A setting changed outside this window (CLI, MCP, another window) reloads
// every trusted window's secret status without ever reading a secret value.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const SUPPORTED = ['GROQ_API_KEY', 'OLLAMA_MODEL'];

function compile(relative: string): string {
  const source = readFileSync(new URL(relative, import.meta.url), 'utf8');
  return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
    .outputText.replaceAll('import.meta', '({ env: {} })');
}

function evaluate(code: string, params: string[], args: unknown[]): void {
  vm.compileFunction(code, params)(...args);
}

function window(vault: Map<string, string>) {
  const invokes: string[] = [];
  const invoke = async (command: string): Promise<unknown> => {
    invokes.push(command);
    switch (command) {
      case 'secrets_ready': return true;
      case 'get_secret_status': return SUPPORTED.map((key) => ({ key, present: vault.has(key) }));
      case 'get_renderer_config': return {};
      default: throw new Error(`unexpected native command ${command}`);
    }
  };
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    window: { addEventListener: () => {} },
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) },
  });
  const handlers = new Map<string, (payload: unknown) => void>();
  const tauri = {
    invokeTauri: invoke, hasTauriInvokeBridge: () => true, tryInvokeTauri: invoke,
    listenTauri: async (event: string, cb: (payload: unknown) => void) => { handlers.set(event, cb); return () => {}; },
  };
  const keychain: Record<string, unknown> = {};
  evaluate(compile('../keychain.ts'), ['require', 'exports'], [(id: string) => {
    if (id === '@/services/tauri-bridge') return tauri;
    throw new Error(`keychain imports ${id}`);
  }, keychain]);
  const evidence: Record<string, any> = {};
  evaluate(compile('../credential-evidence.ts'), ['exports'], [evidence]);
  const api: Record<string, any> = {};
  evaluate(compile('../runtime-config.ts'), ['require', 'exports'], [(id: string) => {
    if (id === './credential-probe') { const mod = {}; evaluate(compile('../credential-probe.ts'), ['exports'], [mod]); return mod; }
    if (id === './credential-evidence') return evidence;
    if (id === './runtime') return { isDesktopRuntime: () => true, resolveConfirmedLocalApiBase: async () => 'http://127.0.0.1:46123' };
    if (id === './tauri-bridge') return tauri;
    if (id === './keychain') return keychain;
    if (id === '../utils/safe-storage') return { safeSetItem: (k: string, v: string) => storage.set(k, v) };
    if (id === './web-secret-store') return { isVaultUnlocked: () => false, listSecrets: () => ({}), setSecret: async () => {}, onVaultChange: () => () => {}, isSupported: () => false };
    throw new Error(`runtime-config imports ${id}`);
  }, api]);
  return { api, evidence, handlers, invokes, fire: (keys: string[]) => handlers.get('settings-changed')?.({ keys }) };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test('settings-changed reloads every trusted window', async () => {
  const vault = new Map<string, string>();
  const main = window(vault);
  const settings = window(vault);
  await main.api.loadDesktopSecretsWhenReady();
  await settings.api.loadDesktopSecretsWhenReady();
  assert.ok(main.handlers.has('settings-changed'));
  assert.ok(settings.handlers.has('settings-changed'));
  assert.equal(main.api.isSecretSet('GROQ_API_KEY'), false);

  vault.set('GROQ_API_KEY', 'external');
  const heard: string[][] = [];
  main.api.subscribeSettingsChanged((keys: string[]) => heard.push(keys));
  main.fire(['GROQ_API_KEY']);
  settings.fire(['GROQ_API_KEY']);
  await settle();

  assert.equal(main.api.isSecretSet('GROQ_API_KEY'), true);
  assert.equal(settings.api.isSecretSet('GROQ_API_KEY'), true);
  assert.deepEqual(heard, [['GROQ_API_KEY']]);
});

test('an external change drops stale verification for that key only', async () => {
  const vault = new Map([['GROQ_API_KEY', 'old'], ['OLLAMA_MODEL', 'gemma4:12b']]);
  const w = window(vault);
  await w.api.loadDesktopSecretsWhenReady();
  const verify = (key: string) => w.evidence.completeStoredCredentialCheck(
    w.evidence.beginStoredCredentialCheck(key), { outcome: 'verified', reason: 'provider-accepted' });
  assert.equal(verify('GROQ_API_KEY'), true);
  assert.equal(verify('OLLAMA_MODEL'), true);
  assert.equal(w.evidence.getCredentialEvidenceDisplay('GROQ_API_KEY', true).state, 'verified');
  w.fire(['GROQ_API_KEY']);
  await settle();
  assert.notEqual(w.evidence.getCredentialEvidenceDisplay('GROQ_API_KEY', true).state, 'verified');
  assert.equal(w.evidence.getCredentialEvidenceDisplay('OLLAMA_MODEL', true).state, 'verified');
});

test('unknown keys in the event are ignored', async () => {
  const w = window(new Map());
  await w.api.loadDesktopSecretsWhenReady();
  const before = w.invokes.length;
  w.fire(['NOT_A_KEY']);
  await settle();
  assert.equal(w.invokes.length, before, 'no reload for an unknown key');
});

test('unsaved drafts survive an external change', () => {
  const api: Record<string, any> = {};
  evaluate(compile('../settings-manager.ts'), ['require', 'exports'], [(id: string) => {
    if (id === './runtime-config') return {};
    if (id === './settings-constants') return { PLAINTEXT_KEYS: new Set(), MASKED_SENTINEL: '••••' };
    throw new Error(id);
  }, api]);
  const drafts = new api.SettingsManager();
  drafts.setPending('GROQ_API_KEY', 'my-draft');
  assert.equal(drafts.hasPending('GROQ_API_KEY'), true);
  assert.equal(drafts.getPending('GROQ_API_KEY'), 'my-draft');
});
