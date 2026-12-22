import assert from 'node:assert/strict';
import test from 'node:test';
import { createSettingsTools, settingsSchemas } from '../tools/settings.mjs';

const SENTINEL = 'sk-SENTINEL-0123456789abcdef'; // secret-scan: allow (test fixture)

test('settings_set requires a non-empty value; unset requires a key', () => {
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY' }).success, false);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY', value: '' }).success, false);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'GROQ_API_KEY', value: 'x' }).success, true);
  assert.equal(settingsSchemas.settings_unset.safeParse({}).success, false);
  assert.equal(settingsSchemas.settings_get.safeParse({}).success, true);
});

test('settings_set caps the value at 4096 UTF-8 bytes, not characters', () => {
  const ok = 'a'.repeat(4096);
  const tooMany = 'é'.repeat(2049);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'K', value: ok }).success, true);
  assert.equal(settingsSchemas.settings_set.safeParse({ key: 'K', value: tooMany }).success, false);
});

test('outcomes pass through, pending says do not retry, values never echo', async () => {
  const sent = [];
  const tools = createSettingsTools(async (r) => { sent.push(r); return { ok: false, code: 'pending' }; });
  const out = await tools.settings_set({ key: 'GROQ_API_KEY', value: SENTINEL });
  assert.match(JSON.stringify(out), /"code":"pending"/);
  assert.match(JSON.stringify(out), /not retry/i);
  assert.ok(!JSON.stringify(out).includes(SENTINEL));
  assert.deepEqual(sent[0], { op: 'set', key: 'GROQ_API_KEY', value: SENTINEL });
});

test('a response that echoes the value is not forwarded', async () => {
  const tools = createSettingsTools(async (r) => ({ ok: true, code: 'saved', value: r.value, token: SENTINEL }));
  const out = await tools.settings_set({ key: 'GROQ_API_KEY', value: SENTINEL });
  assert.ok(!JSON.stringify(out).includes(SENTINEL));
});

test('settings_get lists masked values with provenance', async () => {
  const tools = createSettingsTools(async () => ({ ok: true, code: 'ok', source: 'vault', revision: 3, pendingWrites: 0, settings: [{ key: 'OLLAMA_MODEL', value: 'gemma4:12b' }] }));
  const text = JSON.stringify(await tools.settings_get({}));
  assert.match(text, /gemma4:12b/);
  assert.match(text, /"source":"vault"/);
});

test('settings_get with a key sends get; unset sends unset', async () => {
  const sent = [];
  const tools = createSettingsTools(async (r) => { sent.push(r); return { ok: true, code: 'ok', source: 'vault', revision: 1, pendingWrites: 0, settings: [] }; });
  await tools.settings_get({ key: 'OLLAMA_MODEL' });
  await tools.settings_unset({ key: 'OLLAMA_MODEL' });
  assert.deepEqual(sent, [{ op: 'get', key: 'OLLAMA_MODEL' }, { op: 'unset', key: 'OLLAMA_MODEL' }]);
});
