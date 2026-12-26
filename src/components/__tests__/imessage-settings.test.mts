import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const browser = new Window({ url: 'http://127.0.0.1/' });
Object.assign(globalThis, {
  __BUILD_VARIANT__: 'full', __APP_VERSION__: 'test', __BUILD_COMMIT_SHA__: 'test', __BUILD_TAG__: 'test', __BUILD_TIMESTAMP__: 'test',
  window: browser, document: browser.document, localStorage: browser.localStorage,
  location: browser.location,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
  CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; },
});
// Happy DOM has no layout; browser tests cover the actual CSS visibility filter.
browser.HTMLElement.prototype.getClientRects = function () {
  return (this.hidden || this.style.display === 'none' ? [] : [{}]) as never;
};
Object.defineProperty(globalThis, 'navigator', { value: browser.navigator, configurable: true });
// The full Settings class runs unchanged; provider/native panels are isolated because
// their import graph includes Vite worker modules unavailable to Node.
const i18n = await import('../../services/i18n.ts');
const sanitize = await import('../../utils/sanitize.ts');
const savedPlaces = await import('../../services/saved-places.ts');
const thresholds = await import('../../services/config/alert-thresholds.ts');
let state = { enabled: true, recipient: '+15551234567', ready: true, migrationAvailable: false, threshold: 'critical' };
const calls: unknown[][] = [];
let legacy: { enabled: boolean; recipient: string } | null = null;
let pause: Record<string, unknown> = { paused: false };
let refresh = async () => ({ ok: true });
let configure = async (_recipient: string, _enabled: boolean): Promise<any> => ({ ok: true });
let send = async (): Promise<any> => ({ ok: true });
let disable = async (): Promise<any> => { state.enabled = false; return { ok: true }; };
const bridge = {
  getImessageSettings: () => ({ ...state }), getLegacyImessageSuggestion: () => legacy,
  getImessagePauseState: () => pause,
  refreshImessageSettings: () => refresh(),
  configureImessage: (recipient: string, enabled: boolean) => { calls.push(['configure', recipient, enabled]); return configure(recipient, enabled); },
  disableImessage: () => { calls.push(['disable']); return disable(); },
  saveImessageThreshold: () => {},
  sendImessage: async (...args: unknown[]) => { calls.push(['send', ...args]); return send(); },
};
const dependencies: Record<string, unknown> = {
  '@/services/i18n': i18n, '@/utils/sanitize': sanitize, '@/services/saved-places': savedPlaces,
  '@/services/config/alert-thresholds': thresholds,
  '@/config/feeds': { FEEDS: {}, INTEL_SOURCES: [], SOURCE_REGION_MAP: {} },
  '@/config/panels': { PANEL_CATEGORY_MAP: {} }, '@/config/variant': { SITE_VARIANT: 'full' },
  '@/services/ai-flow-settings': { getAiFlowSettings: () => ({}), getStreamQuality: () => 'auto', STREAM_QUALITY_OPTIONS: [] },
  '@/services/cognition/cognition-settings': { isCognitionEnabled: () => true },
  '@/components/SummaryStrip': { isSummaryStripEnabled: () => true },
  '@/services/always-on': { isAlwaysOn: () => false },
  '@/services/analytics': { hasAnalyticsConsent: () => false },
  './RuntimeConfigPanel': { RuntimeConfigPanel: class { getContentElement() { return document.createElement('div'); } destroy() {} } },
  './StatusPanel': { feedDisplayName: (name: string) => name },
  '@/services/youtube-account': { isYouTubeConnected: () => false, initYouTubeAccountListeners: () => {} },
  '@/services/imessage-bridge': bridge,
  '@/services/runtime': { getApiBaseUrl: () => '' }, '@/services/tauri-bridge': {},
  '@/services/intelligence/saved-places-filter': { getSavedPlacesFilterService: () => ({ getDefaultRadius: () => 50 }) },
  '@/services/proximity-filter': { loadProximityConfig: () => ({ location: null }) },
  '@/services/geonames': {},
};
const compiled = ts.transpileModule(readFileSync(new URL('../UnifiedSettings.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports: Record<string, unknown> = {};
new Function('require', 'exports', compiled)((id: string) => {
  assert.ok(id in dependencies, `Unconfigured Settings dependency: ${id}`);
  return dependencies[id];
}, exports);
const UnifiedSettings = exports.UnifiedSettings as typeof import('../UnifiedSettings.ts').UnifiedSettings;

after(() => browser.happyDOM.abort());
let settings: InstanceType<typeof UnifiedSettings>;
function el<T extends HTMLElement = HTMLInputElement>(id: string): T { return document.getElementById(id)! as T; }
async function flush() { await new Promise(resolve => setTimeout(resolve, 0)); }
function change(id: string, value: string | boolean) {
  const input = el<HTMLInputElement>(id);
  if (typeof value === 'boolean') input.checked = value; else input.value = value;
  input.dispatchEvent(new browser.Event(typeof value === 'boolean' ? 'change' : 'input', { bubbles: true }));
}
function mount() {
  settings = new UnifiedSettings({ getPanelSettings: () => ({}), togglePanel: () => {}, setPanelsEnabled: () => {}, getDisabledSources: () => new Set(), toggleSource: () => {}, setSourcesEnabled: () => {}, getAllSourceNames: () => [], getLocalizedPanelName: (_key, fallback) => fallback, isDesktopApp: true });
  settings.open();
}
afterEach(() => {
  settings?.destroy(); document.body.replaceChildren(); calls.length = 0; legacy = null; pause = { paused: false };
  state = { enabled: true, recipient: '+15551234567', ready: true, migrationAvailable: false, threshold: 'critical' };
  refresh = async () => ({ ok: true }); configure = async () => ({ ok: true }); send = async () => ({ ok: true });
  disable = async () => { state.enabled = false; return { ok: true }; };
});
test('loading blocks Save/Test and supplies names and polite feedback', async () => {
  mount(); await flush();
  refresh = () => new Promise(() => {}); settings.open();
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  assert.equal(el<HTMLButtonElement>('us-imessage-save').disabled, true);
  assert.equal(el('us-imessage-status').getAttribute('aria-live'), 'polite');
  assert.ok(el('us-imessage-recipient').getAttribute('aria-label'));
  assert.equal(calls.length, 0);
});
test('recipient input/blur and enable are drafts; Save submits exact proposal; draft blocks Test', async () => {
  mount(); await flush();
  change('us-imessage-recipient', '+15550000000');
  el('us-imessage-recipient').dispatchEvent(new browser.Event('change', { bubbles: true }));
  assert.equal(calls.length, 0);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  el('us-imessage-save').click(); await flush();
  assert.deepEqual(calls, [['configure', '+15550000000', true]]);
});
test('Test uses saved confirmation and body only', async () => {
  mount(); await flush();
  assert.match(el('us-imessage-saved').textContent!, /15551234567/);
  el('us-imessage-test').click(); await flush();
  assert.deepEqual(calls, [['send', 'Crystal Ball test message — alert routing is wired up.']]);
});
test('disable stays available during confirmation and late completion cannot repaint enabled', async () => {
  let complete!: (result: unknown) => void;
  configure = () => new Promise(resolve => { complete = resolve; });
  mount(); await flush(); change('us-imessage-recipient', '+15550000000');
  el('us-imessage-save').click();
  assert.equal(el<HTMLInputElement>('us-imessage-enabled').disabled, false);
  change('us-imessage-enabled', false); await flush();
  assert.deepEqual(calls.at(-1), ['disable']);
  state.enabled = true; complete({ ok: true }); await flush();
  assert.equal(el<HTMLInputElement>('us-imessage-enabled').checked, false);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});
test('cancel restores actual saved configuration and safe status', async () => {
  configure = async () => ({ ok: false, code: 'canceled', reason: 'Confirmation canceled.' });
  mount(); await flush(); change('us-imessage-recipient', '+15550000000'); el('us-imessage-save').click(); await flush();
  assert.equal(el<HTMLInputElement>('us-imessage-recipient').value, '+15551234567');
  assert.match(el('us-imessage-status').textContent!, /canceled/);
});
test('closing and reopening ignores old pending completion', async () => {
  let complete!: (result: unknown) => void;
  configure = () => new Promise(resolve => { complete = resolve; });
  mount(); await flush(); change('us-imessage-recipient', '+15550000000'); el('us-imessage-save').click();
  settings.close(); state.enabled = false; settings.open(); await flush();
  complete({ ok: false, reason: 'OLD RESPONSE' }); await flush();
  assert.doesNotMatch(el('us-imessage-status').textContent!, /OLD RESPONSE/);
  assert.equal(el<HTMLInputElement>('us-imessage-enabled').checked, false);
});
test('failed hydration stays disabled but explicit reconfiguration remains possible', async () => {
  state.enabled = false; state.ready = false;
  refresh = async () => ({ ok: false, reason: 'Settings unavailable.' } as any);
  mount(); await flush();
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  assert.match(el('us-imessage-status').textContent!, /unavailable/);
  change('us-imessage-recipient', '+15550000000'); change('us-imessage-enabled', true);
  assert.equal(el<HTMLButtonElement>('us-imessage-save').disabled, false);
});
test('enable requires Save and input updates retain keyboard focus', async () => {
  state.enabled = false; mount(); await flush();
  change('us-imessage-enabled', true);
  assert.equal(calls.length, 0);
  const input = el<HTMLInputElement>('us-imessage-recipient'); input.focus();
  change('us-imessage-recipient', '+15550000000');
  assert.equal(document.activeElement, input);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  el('us-imessage-save').click(); await flush();
  assert.deepEqual(calls, [['configure', '+15550000000', true]]);
});
test('failed disable shows nondurable error and keeps Test disabled', async () => {
  disable = async () => { state.enabled = false; state.ready = false; return { ok: false, reason: 'Settings could not be saved. Previous settings may return after restart.' }; };
  mount(); await flush(); change('us-imessage-enabled', false); await flush();
  assert.equal(el<HTMLInputElement>('us-imessage-enabled').checked, false);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  assert.match(el('us-imessage-status').textContent!, /after restart/);
});
test('a changed recipient can be explicitly confirmed while sending stays disabled', async () => {
  state.enabled = false; mount(); await flush();
  change('us-imessage-recipient', '+15550000000');
  assert.equal(el<HTMLButtonElement>('us-imessage-save').disabled, false);
  el('us-imessage-save').click(); await flush();
  assert.deepEqual(calls, [['configure', '+15550000000', false]]);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});

test('one-time legacy suggestion is visibly a draft and never silently prompts or sends', async () => {
  state.enabled = false; state.recipient = ''; state.migrationAvailable = true;
  legacy = { enabled: true, recipient: '+15550000000' };
  mount(); await flush();
  assert.equal(el<HTMLInputElement>('us-imessage-recipient').value, '+15550000000');
  assert.match(el('us-imessage-status').textContent!, /Review previous/);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  assert.equal(calls.length, 0);
  el('us-imessage-save').click(); await flush();
  assert.deepEqual(calls, [['configure', '+15550000000', true]]);
});

// ── R4-BUG-001 ──────────────────────────────────────────────────────────
test('a pause with no legacy recipient explains itself with the redacted hint', async () => {
  state = { enabled: false, recipient: '', ready: true, migrationAvailable: false, threshold: 'critical' };
  pause = { paused: true, hint: '…9999', since: 1, notified: true };
  mount(); await flush();
  assert.equal(el('us-imessage-status').textContent,
    'iMessage alerts are paused (previous recipient …9999). Enter the recipient, then Save and confirm to resume.');
  assert.equal(el<HTMLInputElement>('us-imessage-recipient').value, '', 'nothing is prefilled from the hint');
  assert.equal(calls.length, 0, 'nothing is authorized automatically');
});
test('a pending legacy migration keeps the review prompt', async () => {
  legacy = { enabled: true, recipient: '+15559999999' };
  pause = { paused: true, hint: '…9999', since: 1, notified: false };
  mount(); await flush();
  assert.equal(el('us-imessage-status').textContent, 'Review previous iMessage settings, then Save and confirm.');
});
test('the paused notice deep link focuses the iMessage recipient once loaded', async () => {
  settings = new UnifiedSettings({ getPanelSettings: () => ({}), togglePanel: () => {}, setPanelsEnabled: () => {}, getDisabledSources: () => new Set(), toggleSource: () => {}, setSourcesEnabled: () => {}, getAllSourceNames: () => [], getLocalizedPanelName: (_key, fallback) => fallback, isDesktopApp: true });
  settings.open('general', 'imessage'); await flush();
  assert.ok(document.activeElement === el('us-imessage-recipient'), 'the recipient has focus');
  settings.close(); settings.open(); await flush();
  assert.ok(document.activeElement !== el('us-imessage-recipient'), 'a plain open does not jump to iMessage');
});

// UX-076: failed Save proposals are recoverable, never saved authority.
for (const initial of [true, false]) {
  for (const code of ['invalid_recipient', 'persistence_failed', 'unavailable']) {
    test(`${initial ? 'initial' : 'replacement'} Save retains exact draft after ${code}`, async () => {
      if (initial) state = { ...state, enabled: false, recipient: '' };
      const savedRecipient = state.recipient;
      configure = async () => ({ ok: false, code, reason: 'Save failed.' });
      mount(); await flush();
      const proposal = ' +1 (555) 000-0000 ';
      change('us-imessage-recipient', proposal);
      change('us-imessage-enabled', true);
      el('us-imessage-save').click(); await flush();
      assert.deepEqual(calls, [['configure', proposal, true]]);
      assert.equal(el('us-imessage-recipient').value, proposal);
      assert.equal(el('us-imessage-enabled').checked, true);
      assert.equal(el('us-imessage-recipient').disabled, false);
      assert.equal(el<HTMLButtonElement>('us-imessage-save').disabled, false);
      assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
      assert.equal(el('us-imessage-saved').textContent, initial ? 'Sending is disabled.' : `Test destination: ${savedRecipient}`);
      assert.match(el('us-imessage-status').textContent!, /Save failed.*Save was not confirmed.*retained/i);
      el('us-imessage-test').click(); await flush();
      assert.equal(calls.length, 1, 'a retained draft cannot send a Test');
    });
  }
}

test('recovery refreshes saved authority even when failure changes native readiness', async () => {
  configure = async () => {
    state = { ...state, enabled: false, ready: false, recipient: '' };
    return { ok: false, code: 'persistence_failed', reason: 'Save failed.' };
  };
  mount(); await flush();
  change('us-imessage-recipient', '+15550000000'); el('us-imessage-save').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, '+15550000000');
  assert.equal(el('us-imessage-saved').textContent, 'Sending is disabled.');
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});

test('correction and repeated explicit retry succeed and survive close/reopen', async () => {
  state = { ...state, enabled: false, recipient: '' };
  let attempts = 0;
  configure = async (recipient, enabled) => {
    attempts++;
    if (attempts < 3) return { ok: false, code: attempts === 1 ? 'invalid_recipient' : 'unavailable', reason: 'Save failed.' };
    state = { ...state, enabled, recipient, ready: true };
    return { ok: true };
  };
  mount(); await flush();
  change('us-imessage-recipient', '+1 555 000 0000'); change('us-imessage-enabled', true);
  el('us-imessage-save').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, '+1 555 000 0000');
  change('us-imessage-recipient', '+15550000000');
  el('us-imessage-save').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, '+15550000000');
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  assert.equal(attempts, 2, 'no automatic retry');
  el('us-imessage-save').click(); await flush();
  assert.equal(attempts, 3);
  assert.equal(el('us-imessage-status').textContent, 'Settings saved.');
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, false);
  settings.close(); settings.open(); await flush();
  assert.equal(el('us-imessage-recipient').value, '+15550000000');
  assert.equal(el('us-imessage-enabled').checked, true);
  assert.equal(el('us-imessage-saved').textContent, 'Test destination: +15550000000');
  assert.equal(calls.filter(call => call[0] === 'send').length, 0);
});

for (const code of ['canceled', 'stale_consent', 'disabled', 'unknown']) {
  test(`${code} Save failure reconciles rather than retaining a proposal`, async () => {
    configure = async () => ({ ok: false, code, reason: 'Not saved.' });
    mount(); await flush();
    change('us-imessage-recipient', '+15550000000'); el('us-imessage-save').click(); await flush();
    assert.equal(el('us-imessage-recipient').value, state.recipient);
    assert.equal(el('us-imessage-status').textContent, 'Not saved.');
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, false);
  });
}

for (const ok of [true, false]) {
  test(`disable ignores late Save ${ok ? 'success' : 'recoverable failure'}`, async () => {
    let complete!: (result: unknown) => void;
    configure = () => new Promise(resolve => { complete = resolve; });
    mount(); await flush();
    change('us-imessage-recipient', '+15550000000'); el('us-imessage-save').click();
    change('us-imessage-enabled', false); await flush();
    const disabledStatus = el('us-imessage-status').textContent;
    complete(ok ? { ok: true } : { ok: false, code: 'unavailable', reason: 'Late failure.' }); await flush();
    assert.equal(el('us-imessage-enabled').checked, false);
    assert.equal(el('us-imessage-recipient').value, state.recipient);
    assert.equal(el('us-imessage-status').textContent, disabledStatus);
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
  });
}

test('close/reopen discards retained draft and ignores late recovery from previous opening', async () => {
  configure = async () => ({ ok: false, code: 'invalid_recipient', reason: 'Save failed.' });
  mount(); await flush();
  change('us-imessage-recipient', '+1 555 000 0000'); el('us-imessage-save').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, '+1 555 000 0000');
  let complete!: (result: unknown) => void;
  configure = () => new Promise(resolve => { complete = resolve; });
  el('us-imessage-save').click();
  settings.close(); settings.open(); await flush();
  const loadedStatus = el('us-imessage-status').textContent;
  complete({ ok: false, code: 'persistence_failed', reason: 'Old failure.' }); await flush();
  assert.equal(el('us-imessage-recipient').value, state.recipient);
  assert.equal(el('us-imessage-status').textContent, loadedStatus);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, false);
});

test('recipient has accessible compact international phone or email guidance', async () => {
  mount(); await flush();
  const descriptions = el('us-imessage-recipient').getAttribute('aria-describedby')!.split(/\s+/);
  assert.ok(descriptions.includes('us-imessage-format'));
  assert.match(el('us-imessage-format').textContent!, /\+countrycode.*digits/i);
  assert.match(el('us-imessage-format').textContent!, /no spaces.*punctuation/i);
  assert.match(el('us-imessage-format').textContent!, /email/i);
});


test('a disabled Save proposal also retains its exact recipient after failure', async () => {
  state.enabled = false;
  configure = async () => ({ ok: false, code: 'unavailable', reason: 'Unavailable.' });
  mount(); await flush();
  change('us-imessage-recipient', 'draft@example.test'); el('us-imessage-save').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, 'draft@example.test');
  assert.equal(el('us-imessage-enabled').checked, false);
  assert.deepEqual(calls, [['configure', 'draft@example.test', false]]);
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});

test('recoverable Test failure reconciles native state without retained-draft feedback', async () => {
  send = async () => {
    state = { ...state, enabled: false, ready: false, recipient: '' };
    return { ok: false, code: 'unavailable', reason: 'Sending unavailable.' };
  };
  mount(); await flush(); el('us-imessage-test').click(); await flush();
  assert.equal(el('us-imessage-recipient').value, '');
  assert.equal(el('us-imessage-enabled').checked, false);
  assert.equal(el('us-imessage-status').textContent, 'Sending unavailable.');
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});

test('recoverable disable failure discards an unsaved recipient and reconciles native state', async () => {
  disable = async () => {
    state = { ...state, enabled: false, ready: false };
    return { ok: false, code: 'persistence_failed', reason: 'Disable not persisted.' };
  };
  mount(); await flush(); change('us-imessage-recipient', 'draft@example.test');
  change('us-imessage-enabled', false); await flush();
  assert.equal(el('us-imessage-recipient').value, state.recipient);
  assert.equal(el('us-imessage-enabled').checked, false);
  assert.equal(el('us-imessage-status').textContent, 'Disable not persisted.');
  assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
});


for (const firstCode of ['persistence_failed', 'unavailable']) {
  test(`${firstCode} then busy retains the proposal through explicit eventual success`, async () => {
    const proposal = '+15550000000';
    const previousRecipient = state.recipient;
    let attempts = 0;
    configure = async (recipient, enabled) => {
      attempts++;
      if (attempts === 1) return { ok: false, code: firstCode, reason: 'Initial save failed.' };
      if (attempts === 2) {
        // Native authority can change independently while a retry is rejected.
        state = { ...state, enabled: false, ready: false };
        return { ok: false, code: 'busy', reason: 'Try again when the operation finishes.' };
      }
      state = { ...state, recipient, enabled, ready: true };
      return { ok: true };
    };
    mount(); await flush();
    change('us-imessage-recipient', proposal); el('us-imessage-save').click(); await flush();
    assert.equal(el('us-imessage-recipient').value, proposal);
    assert.equal(el('us-imessage-saved').textContent, `Test destination: ${previousRecipient}`);
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
    el('us-imessage-save').click(); await flush();
    assert.equal(el('us-imessage-recipient').value, proposal);
    assert.equal(el('us-imessage-enabled').checked, true);
    assert.equal(el('us-imessage-saved').textContent, 'Sending is disabled.');
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, true);
    assert.match(el('us-imessage-status').textContent!, /Try again.*Save was not confirmed.*retained/);
    assert.equal(attempts, 2, 'busy does not trigger an automatic retry');
    el('us-imessage-test').click(); await flush();
    assert.equal(calls.filter(call => call[0] === 'send').length, 0);
    el('us-imessage-save').click(); await flush();
    assert.deepEqual(calls, Array.from({ length: 3 }, () => ['configure', proposal, true]));
    assert.equal(el('us-imessage-recipient').value, proposal);
    assert.equal(el('us-imessage-enabled').checked, true);
    assert.equal(el('us-imessage-saved').textContent, `Test destination: ${proposal}`);
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, false);
    assert.equal(el('us-imessage-status').textContent, 'Settings saved.');
  });
}

for (const code of ['persistence_failed', 'unavailable']) {
  test(`${code} feedback stays honest when refreshed native state already matches the proposal`, async () => {
    const proposal = '+15550000000';
    configure = async (recipient, enabled) => {
      state = { ...state, recipient, enabled, ready: true };
      return { ok: false, code, reason: 'The operation could not be confirmed.' };
    };
    mount(); await flush();
    change('us-imessage-recipient', proposal); el('us-imessage-save').click(); await flush();
    assert.equal(el('us-imessage-recipient').value, proposal);
    assert.equal(el('us-imessage-saved').textContent, `Test destination: ${proposal}`);
    assert.equal(el<HTMLButtonElement>('us-imessage-test').disabled, false, 'Test follows confirmed native authority, not the response status');
    assert.match(el('us-imessage-status').textContent!, /Save was not confirmed/);
    assert.doesNotMatch(el('us-imessage-status').textContent!, /not saved/i);
    assert.equal(calls.filter(call => call[0] === 'send').length, 0);
  });
}

test('desktop iMessage checkbox uses the visible routing title and explanation', async () => {
  mount(); await flush();
  const checkbox = el('us-imessage-enabled');
  assert.equal(checkbox.type, 'checkbox');
  const row = checkbox.closest('.imessage-row')!;
  const title = row.querySelector<HTMLElement>('.ai-flow-toggle-label')!;
  const description = row.querySelector<HTMLElement>('.ai-flow-toggle-desc')!;
  assert.equal(title.textContent, 'Route critical alerts to iMessage');
  assert.match(description.textContent!, /Save and confirm before enabling a destination\. Turning off takes effect immediately\./);
  for (const [attribute, target] of [['aria-labelledby', title], ['aria-describedby', description]] as const) {
    assert.ok(target.id, `${attribute} target needs an ID`);
    assert.equal(checkbox.getAttribute(attribute), target.id);
    assert.equal(document.querySelectorAll(`[id="${target.id}"]`).length, 1);
    assert.equal(target.closest('[hidden], [aria-hidden="true"]'), null);
  }
  assert.equal(calls.length, 0);
});
