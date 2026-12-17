import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';
import type { AmtrakAlert, AmtrakSnapshot } from '../../services/amtrak-alerts.ts';

const { AmtrakAlertsPanel } = await import('../AmtrakAlertsPanel.ts');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
const checkedAt = Date.parse('2026-12-16T11:30:00Z');
const acquiredAt = checkedAt - 600_000;
const lastCompleteAt = acquiredAt - 600_000;
const alert: AmtrakAlert = {
  id: 'acela', title: 'Acela cancelled', description: 'Service suspended', corridor: 'Northeast Corridor',
  alertType: 'cancellation', trainName: 'Acela', trainNumber: null, severity: 'critical',
  pubDate: new Date('2026-12-16T08:00:00Z'), url: 'https://example.org/acela',
};
const full: AmtrakSnapshot = {
  coverage: 'complete', checkedAt, lastCompleteAt: checkedAt, current: [alert], history: [],
  feeds: { atom: 'populated', rss: 'empty' },
};
const partial: AmtrakSnapshot = {
  coverage: 'incomplete', checkedAt, lastCompleteAt, feeds: { atom: 'denied', rss: 'populated' },
  current: [{ ...alert, id: 'regional', title: 'Regional cancelled', url: 'https://example.org/regional' }],
  history: [{ alert, acquiredAt }],
};

function mount(t: TestContext) {
  const panel = new AmtrakAlertsPanel();
  const root = panel.getElement();
  const content = panel.getContentElement();
  document.body.append(root);
  getPanelHealthRegistry().setVisible('amtrak-alerts', true);
  t.after(() => { panel.destroy(); root.remove(); });
  const summary = root.querySelector<HTMLButtonElement>('.panel-ai-btn')!;
  const count = root.querySelector('.panel-count')!;
  const status = () => content.querySelector('[role="status"]')?.textContent ?? '';
  const update = async (snapshot: AmtrakSnapshot) => {
    panel.updateSnapshot(snapshot);
    await rendered();
  };
  return { panel, root, content, summary, count, status, update };
}

const rendered = () => new Promise(resolve => setTimeout(resolve, 200));
const health = () => getPanelHealthRegistry().get('amtrak-alerts');
const lastDataUpdate = () => health()?.lastDataUpdateAt;

test('Amtrak separates current alerts from dated history and exposes incomplete coverage accessibly', async t => {
  const style = document.createElement('style');
  const css = readFileSync(new URL('../../styles/main.css', import.meta.url), 'utf8');
  style.textContent = css.match(/\.panel-ai-btn(?:\[hidden\])?\s*\{[^}]*\}/g)?.join('\n') ?? '';
  document.head.append(style);
  t.after(() => style.remove());
  const { root, content, summary, count, status, update } = mount(t);
  await update(full);
  assert.match(status(), /coverage complete/i);
  assert.equal(summary.hidden, false);
  assert.equal(window.getComputedStyle(summary).display, 'inline-flex');
  assert.equal(summary.disabled, false);
  assert.match(content.textContent, /Acela cancelled/);
  const completeUpdate = lastDataUpdate();
  assert.ok(completeUpdate);
  await update(partial);
  assert.equal(lastDataUpdate(), completeUpdate);
  assert.match(status(), /coverage incomplete/i);
  assert.match(status(), /atom denied/i);
  assert.match(status(), /rss alerts received/i);
  assert.match(status(), /checked/i);
  assert.match(status(), /last complete check/i);
  for (const time of [checkedAt, lastCompleteAt]) {
    assert.ok(content.querySelector(`[role="status"] time[datetime="${new Date(time).toISOString()}"]`));
  }
  assert.match(content.textContent, /Regional cancelled.*History.*Acela cancelled/is);
  const history = content.querySelector('section')!;
  assert.equal(history.querySelector('h3')?.textContent, 'History');
  assert.match(history.textContent, /Retrieved/i);
  assert.ok(history.querySelector(`time[datetime="${new Date(acquiredAt).toISOString()}"]`));
  assert.equal(count.textContent, '1');
  assert.equal(summary.hidden, true);
  assert.equal(window.getComputedStyle(summary).display, 'none');
  assert.equal(summary.disabled, true);
  assert.equal(root.querySelector('.panel-heartbeat'), null);
});

test('Amtrak restores the summary control after recovery within a single render window', async t => {
  const { panel, status, summary, update } = mount(t);
  await update(full);
  const initialUpdate = lastDataUpdate();
  assert.ok(initialUpdate);
  const empty: AmtrakSnapshot = { ...full, current: [], feeds: { atom: 'empty', rss: 'empty' } };
  for (const intervening of [partial, empty]) {
    panel.updateSnapshot(intervening);
    assert.equal(summary.disabled, true);
    panel.updateSnapshot(full);
    await rendered();
    assert.match(status(), /coverage complete/i);
    assert.equal(lastDataUpdate(), initialUpdate);
    assert.equal(summary.disabled, false, JSON.stringify(intervening.feeds));
    assert.equal(summary.hidden, false);
  }
});

test('Amtrak keeps keyboard focus on a retained link or the status when it disappears', async t => {
  const { content, update } = mount(t);
  await update(partial);
  const currentLink = content.querySelector('a')!;
  currentLink.focus();
  assert.equal(document.activeElement, currentLink);
  await update({ ...partial, checkedAt: checkedAt + 600_000 });
  assert.equal(document.activeElement?.getAttribute('href'), partial.current[0]!.url);
  assert.ok(content.contains(document.activeElement));
  await update(full);
  assert.equal(document.activeElement, content.querySelector('[role="status"]'));
});

test('Amtrak renders feed copy as text and omits unsafe links from history', async t => {
  const { content, update } = mount(t);
  const unsafe = { ...alert, title: '<b>Cancelled</b>', description: '<i>Notice</i>', url: 'javascript:void(0)' };
  await update({ ...partial, history: [{ alert: unsafe, acquiredAt }], lastCompleteAt: null });
  assert.match(content.textContent, /last complete check unknown/i);
  const history = content.querySelector('section')!;
  assert.ok(history.textContent.includes(unsafe.title));
  assert.ok(history.textContent.includes(unsafe.description));
  assert.equal(history.querySelector('a, b, i'), null);
});

test('Amtrak never calls partial or unavailable coverage empty and clears history on complete recovery', async t => {
  const { content, count, status, summary, update } = mount(t);
  await update({ ...partial, current: [], feeds: { atom: 'empty', rss: 'malformed' } });
  assert.match(status(), /coverage incomplete/i);
  assert.match(status(), /rss malformed/i);
  assert.doesNotMatch(content.textContent, /no items|both feeds returned no alerts|no recent alerts|all clear/i);
  assert.equal(health()?.lastError, undefined);
  const unavailable: AmtrakSnapshot = { ...partial, coverage: 'unavailable', current: [], feeds: { atom: 'denied', rss: 'unavailable' } };
  await update(unavailable);
  assert.equal(health()?.status, 'failing');
  await update(unavailable);
  assert.equal(health()?.status, 'failing');
  assert.match(status(), /coverage unavailable/i);
  assert.match(content.textContent, /history.*acela cancelled/is);
  assert.doesNotMatch(content.textContent, /no items|both feeds returned no alerts|no recent alerts|all clear/i);
  assert.equal(count.textContent, '0');
  assert.equal(summary.disabled, true);
  await update({ ...full, current: [], feeds: { atom: 'empty', rss: 'empty' } });
  assert.equal(health()?.status, 'healthy');
  assert.equal(health()?.lastError, undefined);
  assert.match(status(), /coverage complete/i);
  assert.match(content.textContent, /both feeds returned no alerts/i);
  assert.doesNotMatch(content.textContent, /history|Acela cancelled|unavailable/i);
  assert.equal(count.textContent, '0');
  assert.equal(summary.disabled, true);
  await update({ ...full, current: [], feeds: { atom: 'filtered', rss: 'empty' } });
  assert.match(content.textContent, /no recent alerts matched/i);
  assert.doesNotMatch(content.textContent, /both feeds returned no alerts/i);
});

test('Amtrak loader forwards snapshots, clears current alerts on exception and recovers', async t => {
  const { panel, content, count, summary, status } = mount(t);
  const source = readFileSync(new URL('../../app/data-loader.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('data-loader.ts', source, ts.ScriptTarget.Latest, true);
  const owner = file.statements.filter(ts.isClassDeclaration).find(c => c.name?.text === 'DataLoaderManager');
  const method = owner?.members.filter(ts.isMethodDeclaration).find(m => m.name.getText(file) === 'loadAmtrakAlerts');
  assert.ok(method);
  const { outputText } = ts.transpileModule(`class Loader { ${method.getText(file)} }\nnew Loader();`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  let next: AmtrakSnapshot | null = partial;
  const loader = runInNewContext(outputText, {
    fetchAmtrakSnapshot: async () => {
      if (!next) throw new Error('simulated failure');
      return next;
    },
  });
  loader.ctx = { panels: { 'amtrak-alerts': panel } };
  const updates = t.mock.method(panel, 'updateSnapshot');
  await loader.loadAmtrakAlerts();
  assert.equal(updates.mock.calls[0]?.arguments[0], partial);
  await rendered();
  assert.match(status(), /coverage incomplete/i);
  const previousUpdate = lastDataUpdate();
  next = null;
  await loader.loadAmtrakAlerts();
  assert.equal(updates.mock.calls[1]?.arguments[0], null);
  await rendered();
  assert.match(status(), /coverage unavailable/i);
  assert.equal(lastDataUpdate(), previousUpdate);
  assert.equal(health()?.status, 'failing');
  assert.doesNotMatch(content.textContent, /regional cancelled|both feeds returned no alerts|no items/i);
  assert.equal(count.textContent, '0');
  assert.equal(summary.disabled, true);
  next = full;
  await loader.loadAmtrakAlerts();
  await rendered();
  assert.match(status(), /coverage complete/i);
  assert.ok((lastDataUpdate() ?? 0) > (previousUpdate ?? 0));
  assert.equal(health()?.status, 'healthy');
  assert.match(content.textContent, /Acela cancelled/);
  assert.equal(count.textContent, '1');
  assert.equal(summary.disabled, false);
});

test('Amtrak ignores a late summary failure after coverage becomes incomplete', async t => {
  const { root, summary, update } = mount(t);
  await update(full);
  const pending = Promise.withResolvers<Response>();
  const requests = t.mock.method(globalThis, 'fetch', async () => pending.promise);
  summary.click();
  assert.equal(requests.mock.callCount(), 1);
  assert.ok(root.querySelector('.panel-ai-overlay'));
  await update(partial);
  assert.equal(summary.disabled, true);
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
  pending.resolve(Response.json({ skipped: false }, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(summary.disabled, true);
  assert.equal(summary.hidden, true);
  summary.click();
  summary.dispatchEvent(new Event('click'));
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
});

test('Amtrak ignores the previous summary request when a new one owns the overlay', async t => {
  const { root, summary, update } = mount(t);
  await update(full);
  const old = Promise.withResolvers<Response>();
  const current = Promise.withResolvers<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => ++calls === 1 ? old.promise : current.promise);
  summary.click();
  await update(partial);
  await update(full);
  summary.click();
  assert.equal(calls, 2);
  const active = root.querySelector('.panel-ai-overlay');
  assert.ok(active);
  old.resolve(Response.json({ skipped: false }, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(summary.disabled, true);
  assert.ok(summary.classList.contains('panel-ai-btn--active'));
  assert.ok(root.querySelector('.panel-ai-overlay') === active);
  current.resolve(Response.json({ skipped: false }, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(summary.disabled, false);
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
});

test('Amtrak leaves the live status node intact for repeated unavailable coverage', async t => {
  const { content, update } = mount(t);
  const unavailable: AmtrakSnapshot = { ...partial, coverage: 'unavailable', current: [], feeds: { atom: 'denied', rss: 'malformed' } };
  await update(unavailable);
  const status = content.querySelector('[role="status"]');
  assert.ok(status);
  await update(unavailable);
  assert.ok(content.querySelector('[role="status"]') === status);
  assert.equal(health()?.status, 'failing');
});

test('Amtrak clears a transient outage when the same partial snapshot returns before rendering', async t => {
  const { panel, update, status } = mount(t);
  await update(partial);
  const previousUpdate = lastDataUpdate();
  panel.updateSnapshot(null);
  assert.equal(health()?.status, 'failing');
  await update(partial);
  assert.match(status(), /coverage incomplete/i);
  assert.equal(health()?.lastError, undefined);
  assert.equal(lastDataUpdate(), previousUpdate);
});

test('Amtrak discards a pending summary when a different complete check replaces the alerts', async t => {
  const { panel, root, content, summary, update } = mount(t);
  await update(full);
  const pending = Promise.withResolvers<Response>();
  const requests = t.mock.method(globalThis, 'fetch', () => pending.promise);
  summary.click();
  assert.equal(requests.mock.callCount(), 1);
  const active = root.querySelector('.panel-ai-overlay');
  assert.ok(active);
  await update(full);
  assert.ok(root.querySelector('.panel-ai-overlay') === active);
  assert.equal(summary.disabled, true);
  const later = checkedAt + 600_000;
  panel.updateSnapshot({ ...full, checkedAt: later, lastCompleteAt: later, current: partial.current });
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
  assert.equal(summary.disabled, true);
  await rendered();
  assert.match(content.textContent, /Regional cancelled/);
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
  assert.equal(summary.disabled, false);
  pending.resolve(Response.json({ skipped: false }, { status: 503 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('.panel-ai-overlay'), null);
  assert.equal(summary.disabled, false);
});
