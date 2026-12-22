import { z } from 'zod';
import { MAX_VALUE_BYTES, controlRequest } from '../control-client.mjs';
import { makeResponse } from './stateful.mjs';

const key = z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/);

export const settingsSchemas = {
  settings_get: z.object({ key: key.optional() }),
  settings_set: z.object({
    key,
    value: z.string().min(1).refine((v) => Buffer.byteLength(v) <= MAX_VALUE_BYTES, `Value is longer than ${MAX_VALUE_BYTES} bytes.`),
  }),
  settings_unset: z.object({ key }),
};

const SOURCES = ['Crystal Ball settings vault (masked)'];

function summarize(op, response, k) {
  if (response.code === 'pending') return `Save of ${k} not yet confirmed. Do not retry; check with settings_get later.`;
  if (response.ok && op === 'set') return `Saved ${k}. Running services pick it up shortly.`;
  if (response.ok && op === 'unset') return `Removed ${k}.`;
  if (response.ok) return `${response.settings.length} setting(s) from ${response.source}.`;
  return `Request rejected: ${response.code}.`;
}

// Copies named fields only, so a request value can never reach the result.
function shape(op, response, k) {
  const data = { code: response.code, ok: response.ok };
  if (response.settings) {
    Object.assign(data, { settings: response.settings, source: response.source, revision: response.revision, pendingWrites: response.pendingWrites });
  }
  if (response.sidecarSync) data.sidecarSync = response.sidecarSync;
  const warnings = [];
  if (response.settings && (!['vault', 'absent'].includes(response.source) || response.pendingWrites > 0)) {
    warnings.push('Values may not be current (source or pending writes).');
  }
  return makeResponse(summarize(op, response, k), data, SOURCES, warnings);
}

export function createSettingsTools(request = controlRequest) {
  return {
    settings_get: async ({ key: k }) => shape('get', await request(k ? { op: 'get', key: k } : { op: 'list' }), k),
    settings_set: async ({ key: k, value }) => shape('set', await request({ op: 'set', key: k, value }), k),
    settings_unset: async ({ key: k }) => shape('unset', await request({ op: 'unset', key: k }), k),
  };
}
