// The standalone Settings window refreshes plaintext rows on settings-changed
// and keeps unsaved drafts, flagging them "Changed elsewhere".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { Window } from 'happy-dom';
import ts from 'typescript';

function load() {
  const win = new Window();
  const { document } = win;
  const source = readFileSync(new URL('../../settings-main.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const drafts = new Map<string, string>();
  const settled = new Map<string, string>();
  const manager = {
    hasPending: (key: string) => drafts.has(key),
    getPending: (key: string) => drafts.get(key),
    setPending: (key: string, value: string) => drafts.set(key, value),
    getValidationState: () => ({}),
    setValidation: () => {},
    settleOwnSubmission: (key: string) => {
      const submitted = settled.get(key);
      settled.delete(key);
      if (submitted === undefined || drafts.get(key) !== submitted || snapshot[key]?.value !== submitted) return false;
      drafts.delete(key);
      return true;
    },
  };
  const snapshot: Record<string, { value: string }> = { OLLAMA_API_URL: { value: 'http://old' }, WS_RELAY_URL: { value: 'ws://old' } };
  const ollama = { fetchOllamaModels: async (): Promise<string[]> => ['llama3', 'mistral'] };
  let listener: ((keys: string[]) => void) | undefined;
  let unsubscribed = 0;
  const modules: Record<string, unknown> = {
    '@/services/runtime-config': {
      getSecretState: () => ({ present: true, valid: true }),
      getRuntimeConfigSnapshot: () => ({ secrets: snapshot, featureToggles: {} }),
      subscribeSettingsChanged: (l: (keys: string[]) => void) => { listener = l; return () => { unsubscribed++; }; },
    },
    '@/services/credential-evidence': { getCredentialEvidenceDisplay: () => ({ state: 'verified', text: 'verified', title: '' }) },
    '@/services/settings-constants': { HUMAN_LABELS: {}, SIGNUP_URLS: {}, PLAINTEXT_KEYS: new Set(['OLLAMA_API_URL', 'WS_RELAY_URL', 'OLLAMA_MODEL']), MASKED_SENTINEL: '••••' },
    '@/utils/sanitize': { escapeHtml: (value: string) => value },
    '@/services/ollama-models': ollama,
  };
  const script = compiled.outputText.slice(0, compiled.outputText.lastIndexOf("localStorage.setItem('wm-settings-open'"))
    + '\nsettingsManager = manager; return { renderSecretInput, startSettingsChangedSync, initFeatureSectionListeners };';
  const api = vm.compileFunction(script, ['require', 'exports', 'document', 'window', 'manager', 'Option'])((id: string) => modules[id] || {}, {}, document, win, manager, function Option(text: string, value: string) { const o = document.createElement('option'); o.text = text; o.value = value; return o; });
  const area = document.createElement('section');
  area.id = 'contentArea';
  document.body.append(area);
  const render = () => { area.innerHTML = api.renderSecretInput('OLLAMA_API_URL', 'x') + api.renderSecretInput('WS_RELAY_URL', 'x'); };
  render();
  return { win, area, drafts, settled, snapshot, ollama, api, render, fire: (keys: string[]) => listener?.(keys), unsubscribed: () => unsubscribed };
}

const input = (area: Element, key: string) => area.querySelector<HTMLInputElement>(`input[data-secret="${key}"]`)!;

test('a row without a draft shows the new plaintext value and no hint', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://old');
  t.snapshot.OLLAMA_API_URL = { value: 'http://new' };
  t.fire(['OLLAMA_API_URL']);
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://new');
  assert.equal(t.area.querySelector('[data-changed-elsewhere]'), null);
  assert.equal(input(t.area, 'WS_RELAY_URL').value, 'ws://old', 'other rows are untouched');
});

test('a row with a draft keeps the draft and shows Changed elsewhere', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  t.drafts.set('OLLAMA_API_URL', 'http://my-draft');
  t.render();
  t.snapshot.OLLAMA_API_URL = { value: 'http://new' };
  t.fire(['OLLAMA_API_URL']);
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://my-draft');
  assert.match(t.area.querySelector('[data-changed-elsewhere]')?.textContent ?? '', /Changed elsewhere/);
  t.render();
  assert.ok(t.area.querySelector('[data-changed-elsewhere]'), 'the hint survives a re-render');
});

test('typed but not yet blurred text counts as a draft', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  input(t.area, 'OLLAMA_API_URL').value = 'http://typing';
  t.snapshot.OLLAMA_API_URL = { value: 'http://new' };
  t.fire(['OLLAMA_API_URL']);
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://typing');
  assert.equal(t.drafts.get('OLLAMA_API_URL'), 'http://typing');
  assert.ok(t.area.querySelector('[data-changed-elsewhere]'));
});

test('the window\'s own late save settles its draft without a hint', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  t.drafts.set('OLLAMA_API_URL', 'http://mine');
  t.settled.set('OLLAMA_API_URL', 'http://mine');
  t.render();
  t.snapshot.OLLAMA_API_URL = { value: 'http://mine' };
  t.fire(['OLLAMA_API_URL']);
  assert.equal(t.drafts.has('OLLAMA_API_URL'), false);
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://mine');
  assert.equal(t.area.querySelector('[data-changed-elsewhere]'), null);
});

test('a newer edit typed while an earlier save is pending survives that save landing', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  t.drafts.set('OLLAMA_API_URL', 'http://first');
  t.settled.set('OLLAMA_API_URL', 'http://first');
  t.render();
  input(t.area, 'OLLAMA_API_URL').value = 'http://second';
  t.snapshot.OLLAMA_API_URL = { value: 'http://first' };
  t.fire(['OLLAMA_API_URL']);
  assert.equal(input(t.area, 'OLLAMA_API_URL').value, 'http://second');
  assert.equal(t.drafts.get('OLLAMA_API_URL'), 'http://second');
  assert.ok(t.area.querySelector('[data-changed-elsewhere]'));
});

test('unsetting the Ollama model clears both the manual field and the dropdown selection', () => {
  const t = load();
  t.api.startSettingsChangedSync();
  t.snapshot.OLLAMA_MODEL = { value: 'llama3' };
  t.area.innerHTML = t.api.renderSecretInput('OLLAMA_MODEL', 'x');
  const select = t.area.querySelector<HTMLSelectElement>('select[data-model-select]')!;
  assert.equal(select.value, 'llama3');
  delete t.snapshot.OLLAMA_MODEL;
  t.fire(['OLLAMA_MODEL']);
  assert.equal(t.area.querySelector<HTMLInputElement>('input[data-model-manual]')!.value, '');
  assert.equal(select.value, '');
});

async function pickModel(t: ReturnType<typeof load>, model: string) {
  t.snapshot.OLLAMA_MODEL = { value: 'llama3' };
  t.area.innerHTML = t.api.renderSecretInput('OLLAMA_MODEL', 'x');
  t.api.initFeatureSectionListeners(t.area);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const select = t.area.querySelector<HTMLSelectElement>('select[data-model-select]')!;
  select.value = model;
  select.dispatchEvent(new t.win.Event('change'));
  assert.equal(t.drafts.get('OLLAMA_MODEL'), model);
  return select;
}

test('a dropdown pick stays the draft when another writer changes the model', async () => {
  const t = load();
  t.api.startSettingsChangedSync();
  const select = await pickModel(t, 'mistral');
  t.snapshot.OLLAMA_MODEL = { value: 'other' };
  t.fire(['OLLAMA_MODEL']);
  assert.equal(t.drafts.get('OLLAMA_MODEL'), 'mistral');
  assert.equal(select.value, 'mistral');
});

test('the window\'s own pending save of a dropdown pick settles to that pick', async () => {
  const t = load();
  t.api.startSettingsChangedSync();
  const select = await pickModel(t, 'mistral');
  t.settled.set('OLLAMA_MODEL', 'mistral');
  t.snapshot.OLLAMA_MODEL = { value: 'mistral' };
  t.fire(['OLLAMA_MODEL']);
  assert.equal(t.drafts.has('OLLAMA_MODEL'), false);
  assert.equal(select.value, 'mistral');
  assert.equal(t.area.querySelector<HTMLInputElement>('input[data-model-manual]')!.value, 'mistral');
});

test('a model list that arrives after an unset does not reselect the unset model', async () => {
  const t = load();
  t.api.startSettingsChangedSync();
  let deliver: (models: string[]) => void = () => {};
  t.ollama.fetchOllamaModels = () => new Promise<string[]>((resolve) => { deliver = resolve; });
  t.snapshot.OLLAMA_MODEL = { value: 'llama3' };
  t.area.innerHTML = t.api.renderSecretInput('OLLAMA_MODEL', 'x');
  t.api.initFeatureSectionListeners(t.area);
  delete t.snapshot.OLLAMA_MODEL;
  t.fire(['OLLAMA_MODEL']);
  deliver(['llama3', 'mistral']);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(t.area.querySelector<HTMLSelectElement>('select[data-model-select]')!.value, '');
});

// Each case changes the model while the list fetch is in flight; the list
// ['llama3', 'mistral'] then arrives, and the dropdown (what Settings OK
// stages) must show the latest choice.
const raceCases: Array<[string, (t: ReturnType<typeof load>) => void, string]> = [
  ['a committed model that is in the list', (t) => { t.snapshot.OLLAMA_MODEL = { value: 'mistral' }; t.fire(['OLLAMA_MODEL']); }, 'mistral'],
  ['a committed model missing from the list', (t) => { t.snapshot.OLLAMA_MODEL = { value: 'qwen' }; t.fire(['OLLAMA_MODEL']); }, 'qwen'],
  ['a pending model that is in the list', (t) => { t.drafts.set('OLLAMA_MODEL', 'mistral'); }, 'mistral'],
  ['a pending model missing from the list', (t) => { t.drafts.set('OLLAMA_MODEL', 'qwen'); }, 'qwen'],
  ['an unset', (t) => { delete t.snapshot.OLLAMA_MODEL; t.fire(['OLLAMA_MODEL']); }, ''],
  ['an empty committed value', (t) => { t.snapshot.OLLAMA_MODEL = { value: '' }; t.fire(['OLLAMA_MODEL']); }, ''],
  ['a dropdown pick', (t) => {
    const select = t.area.querySelector<HTMLSelectElement>('select[data-model-select]')!;
    const option = t.win.document.createElement('option');
    option.value = 'qwen';
    select.append(option);
    select.value = 'qwen';
    select.dispatchEvent(new t.win.Event('change'));
  }, 'qwen'],
  ['an unblurred manual edit captured by a settings-changed notice', (t) => {
    t.area.querySelector<HTMLInputElement>('input[data-model-manual]')!.value = 'qwen';
    t.snapshot.OLLAMA_MODEL = { value: 'mistral' };
    t.fire(['OLLAMA_MODEL']);
  }, 'qwen'],
];

for (const [name, change, expected] of raceCases) {
  test(`a model list that arrives after ${name} keeps the latest choice`, async () => {
    const t = load();
    t.api.startSettingsChangedSync();
    let deliver: (models: string[]) => void = () => {};
    t.ollama.fetchOllamaModels = () => new Promise<string[]>((resolve) => { deliver = resolve; });
    t.snapshot.OLLAMA_MODEL = { value: 'llama3' };
    t.area.innerHTML = t.api.renderSecretInput('OLLAMA_MODEL', 'x');
    t.api.initFeatureSectionListeners(t.area);
    change(t);
    deliver(['llama3', 'mistral']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(t.area.querySelector<HTMLSelectElement>('select[data-model-select]')!.value, expected);
  });
}

test('the returned function unsubscribes', () => {
  const t = load();
  const stop = t.api.startSettingsChangedSync();
  stop();
  assert.equal(t.unsubscribed(), 1);
});
