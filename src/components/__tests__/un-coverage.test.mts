import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import '../../../tests/panels/register-hook.mjs';
import '../../../tests/panels/setup-dom.mts';
import type { UnScItem, UnScSnapshot } from '../../services/un-security-council.ts';

const { UnSecurityCouncilPanel } = await import('../UnSecurityCouncilPanel.ts');
const { getPanelHealthRegistry } = await import('../../services/diagnostics/diagnostics-state.ts');
const start = Date.parse('2026-12-16T12:00:00Z');
const minute = 60_000;
const item: UnScItem = {
  id: '1', title: 'Council briefing on Sudan', description: 'UN Security Council briefing',
  itemType: 'briefing', region: 'Sudan', severity: 'medium',
  pubDate: new Date(start - 120 * minute), url: 'https://example.org/briefing',
};

function complete(at = start): UnScSnapshot {
  return {
    coverage: 'complete', checkedAt: at, lastCompleteAt: at, partialAt: null, current: [item], history: [],
    feeds: { news: 'empty', press: 'filtered', council: 'populated' },
    acquiredAt: { news: at, press: at, council: at },
  };
}

const partial: UnScSnapshot = {
  coverage: 'incomplete', checkedAt: start, lastCompleteAt: start - 40 * minute, partialAt: null,
  current: [item],
  history: [{
    item: { ...item, id: '2', title: 'Earlier meeting', url: 'https://example.org/meeting' },
    acquiredAt: start - 20 * minute,
  }],
  feeds: { news: 'denied', press: 'malformed', council: 'populated' },
  acquiredAt: { news: start - 20 * minute, press: start - 40 * minute, council: start },
};

function mount(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const original = globalThis.IntersectionObserver;
  let visible!: (value: boolean) => void;
  Object.assign(globalThis, { IntersectionObserver: class {
    constructor(callback: IntersectionObserverCallback) {
      visible = isIntersecting => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect() {}
  } });
  t.after(() => { globalThis.IntersectionObserver = original; });
  const panel = new UnSecurityCouncilPanel();
  const root = panel.getElement();
  document.body.append(root);
  visible(true);
  const destroy = () => { panel.destroy(); root.remove(); };
  t.after(() => { if (root.isConnected) destroy(); });
  const content = panel.getContentElement();
  const status = () => content.querySelector('[role="status"]')?.textContent ?? '';
  const count = root.querySelector('.panel-count')!;
  const summary = root.querySelector<HTMLButtonElement>('.panel-ai-btn')!;
  const render = () => t.mock.timers.tick(200);
  const update = (snapshot: UnScSnapshot | null) => { panel.updateSnapshot(snapshot); render(); };
  const advanceTo = (at: number) => t.mock.timers.tick(at - Date.now());
  return { panel, content, root, status, count, summary, update, advanceTo, render, visible, destroy };
}

const health = () => getPanelHealthRegistry().get('un-security-council');

test('UN distinguishes partial feed outcomes and separates dated history from current counts', t => {
  const { root, content, update, status, count, summary } = mount(t);
  update(partial);
  assert.match(status(), /coverage incomplete/i);
  assert.match(status(), /news denied · last success/i);
  assert.match(status(), /press malformed · last success/i);
  assert.match(status(), /council items received.*fresh/i);
  assert.match(status(), /last complete check/i);
  assert.ok(content.querySelector(`[role="status"] time[datetime="${new Date(partial.lastCompleteAt!).toISOString()}"]`));
  assert.match(content.textContent, /Council briefing on Sudan.*History.*Earlier meeting/is);
  const history = content.querySelector('section')!;
  assert.match(history.textContent, /Retrieved/i);
  assert.ok(history.querySelector(`time[datetime="${new Date(partial.history[0]!.acquiredAt).toISOString()}"]`));
  assert.equal(count.textContent, '1');
  assert.equal(summary.hidden, true);
  assert.equal(root.querySelector('.panel-heartbeat'), null);
  update({ ...partial, current: [], feeds: { ...partial.feeds, council: 'empty' } });
  assert.equal(count.textContent, '0');
  assert.doesNotMatch(content.textContent, /no items available|all three feeds returned no items|no matching items/i);
});

test('UN unavailable coverage preserves history until complete empty or filtered recovery', t => {
  const { content, update, status, count, summary } = mount(t);
  update({
    ...partial, coverage: 'unavailable', current: [],
    feeds: { ...partial.feeds, council: 'unavailable' }, acquiredAt: { ...partial.acquiredAt, council: null },
  });
  assert.match(status(), /coverage unavailable/i);
  assert.match(content.textContent, /History.*Earlier meeting/is);
  assert.doesNotMatch(content.textContent, /no items available|all three feeds returned no items|no matching items/i);
  assert.equal(count.textContent, '0');
  assert.equal(health()?.status, 'failing');
  const empty: UnScSnapshot = { ...complete(), current: [], feeds: { news: 'empty', press: 'empty', council: 'empty' } };
  update(empty);
  assert.match(status(), /coverage complete/i);
  assert.match(content.textContent, /all three feeds returned no items/i);
  assert.doesNotMatch(content.textContent, /earlier meeting|history/i);
  assert.equal(summary.disabled, true);
  assert.equal(health()?.lastError, undefined);
  update({ ...empty, feeds: { ...empty.feeds, press: 'filtered' } });
  assert.match(content.textContent, /no matching items/i);
  assert.doesNotMatch(content.textContent, /all three feeds returned no items/i);
});

test('UN ages each feed independently at fifteen minutes without renewing freshness on a cache hit', t => {
  const { update, status, summary, advanceTo, render, content } = mount(t);
  const snapshot = complete();
  snapshot.acquiredAt.news = start - minute;
  update(snapshot);
  const first = health()?.lastDataUpdateAt;
  assert.ok(first);
  assert.equal(summary.disabled, false);
  assert.doesNotMatch(status(), /stale/i);
  advanceTo(start + 10 * minute);
  update(snapshot);
  advanceTo(start + 14 * minute - 1);
  assert.equal(summary.disabled, false);
  advanceTo(start + 14 * minute);
  render();
  assert.match(status(), /news empty · stale/i);
  assert.match(status(), /press no matching items · fresh/i);
  assert.match(status(), /council items received · fresh/i);
  assert.equal(summary.disabled, true);
  advanceTo(start + 15 * minute);
  render();
  assert.match(status(), /council items received · stale/i);
  assert.match(content.textContent, /Council briefing on Sudan/);
  assert.equal(health()?.lastDataUpdateAt, first);
  advanceTo(start + 20 * minute);
  update(complete(Date.now()));
  assert.doesNotMatch(status(), /stale/i);
  assert.equal(summary.disabled, false);
  assert.ok((health()?.lastDataUpdateAt ?? 0) > first);
});

test('UN dates valid items from a malformed feed without crediting a successful acquisition', t => {
  const { update, status, content, count, summary, advanceTo, render } = mount(t);
  const before = health()?.lastDataUpdateAt;
  const partialAt = start - 500;
  update({
    ...partial, partialAt, lastCompleteAt: null, history: [],
    feeds: { news: 'denied', press: 'malformed', council: 'unavailable' },
    acquiredAt: { news: null, press: null, council: null },
  });
  assert.match(status(), /coverage incomplete/i);
  assert.match(status(), /press malformed/i);
  assert.doesNotMatch(status(), /last success/i);
  assert.match(status(), /partial items · fresh · retrieved/i);
  assert.ok(content.querySelector(`[role="status"] time[datetime="${new Date(partialAt).toISOString()}"]`));
  assert.equal(count.textContent, '1');
  assert.equal(summary.disabled, true);
  advanceTo(partialAt + 15 * minute - 1);
  assert.match(status(), /partial items · fresh/i);
  advanceTo(partialAt + 15 * minute);
  render();
  assert.match(status(), /partial items · stale/i);
  assert.match(content.textContent, /Council briefing on Sudan/);
  assert.equal(health()?.lastDataUpdateAt, before);
});

test('UN re-arms an early expiry timer for the last millisecond of freshness', t => {
  const { update, summary, status, advanceTo, render } = mount(t);
  update(complete());
  const deadline = start + 15 * minute;
  advanceTo(deadline - 1);
  const wallClock = t.mock.method(Date, 'now', () => deadline - 1);
  t.mock.timers.tick(1);
  assert.equal(summary.disabled, false);
  wallClock.mock.restore();
  t.mock.timers.tick(1);
  assert.equal(summary.disabled, true);
  render();
  assert.match(status(), /council items received · stale/i);
});

test('UN ages hidden coverage on resume without making a new request', t => {
  const { update, status, summary, advanceTo, render, visible } = mount(t);
  const requests = t.mock.method(globalThis, 'fetch');
  update(complete());
  visible(false);
  advanceTo(start + 21 * minute);
  render();
  assert.doesNotMatch(status(), /stale/i);
  visible(true);
  render();
  assert.match(status(), /council .*stale/i);
  assert.equal(summary.disabled, true);
  assert.equal(requests.mock.callCount(), 0);
});

test('UN cancels superseded expiry timers and destroys the current timer', t => {
  const { update, advanceTo, status, destroy } = mount(t);
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  const expiries = () => scheduled.mock.calls.filter(call => call.arguments[1] === 15 * minute);
  update(complete());
  assert.equal(expiries().length, 1);
  advanceTo(start + 5 * minute);
  update(complete(Date.now()));
  assert.equal(expiries().length, 2);
  assert.ok(cleared.mock.calls.some(call => call.arguments[0] === expiries()[0]!.result));
  advanceTo(start + 16 * minute);
  assert.doesNotMatch(status(), /stale/i);
  destroy();
  assert.ok(cleared.mock.calls.some(call => call.arguments[0] === expiries()[1]!.result));
});

test('UN rechecks expiry on foregrounding before suspended timers can fire', t => {
  const { update, status, summary, render } = mount(t);
  const previous = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const visibility = (value: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  t.after(() => {
    if (previous) Object.defineProperty(document, 'visibilityState', previous);
    else Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  update(complete());
  assert.equal(summary.disabled, false);
  visibility('hidden');
  t.mock.timers.setTime(start + 21 * minute);
  visibility('visible');
  assert.equal(summary.disabled, true);
  render();
  assert.match(status(), /council items received · stale/i);
});

test('UN preserves keyboard focus on a current link and moves to the status when it disappears', t => {
  const { content, update } = mount(t);
  update(complete());
  const link = content.querySelector('a')!;
  link.focus();
  assert.equal(document.activeElement, link);
  const unsafe = { ...item, title: '<b>Earlier</b>', url: 'javascript:void(0)' };
  update({ ...partial, history: [{ item: unsafe, acquiredAt: start - 20 * minute }] });
  assert.equal(document.activeElement?.getAttribute('href'), item.url);
  assert.ok(content.contains(document.activeElement));
  assert.equal(content.querySelector('section a, section b'), null);
  assert.ok(content.querySelector('section')?.textContent.includes(unsafe.title));
  update(null);
  assert.equal(document.activeElement, content.querySelector('[role="status"]'));
});

test('UN loader withdraws current items on rejection and recovers on a subsequent complete check', async t => {
  const { panel, count, status, summary, render } = mount(t);
  const source = readFileSync(new URL('../../app/data-loader.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('data-loader.ts', source, ts.ScriptTarget.Latest, true);
  const owner = file.statements.filter(ts.isClassDeclaration).find(c => c.name?.text === 'DataLoaderManager');
  const method = owner?.members.filter(ts.isMethodDeclaration).find(m => m.name.getText(file) === 'loadUnSecurityCouncil');
  assert.ok(method);
  const { outputText } = ts.transpileModule(`class Loader { ${method.getText(file)} }\nnew Loader();`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  let next: UnScSnapshot | null = partial;
  const loader = runInNewContext(outputText, {
    fetchUnSecurityCouncilSnapshot: async () => {
      if (!next) throw new Error('simulated failure');
      return next;
    },
  });
  loader.ctx = { panels: { 'un-security-council': panel } };
  const updates = t.mock.method(panel, 'updateSnapshot');
  await loader.loadUnSecurityCouncil();
  render();
  assert.equal(updates.mock.calls[0]?.arguments[0], partial);
  assert.equal(count.textContent, '1');
  next = null;
  await loader.loadUnSecurityCouncil();
  render();
  assert.equal(updates.mock.calls[1]?.arguments[0], null);
  assert.match(status(), /coverage unavailable/i);
  assert.equal(count.textContent, '0');
  assert.equal(summary.disabled, true);
  next = complete(Date.now());
  await loader.loadUnSecurityCouncil();
  render();
  assert.match(status(), /coverage complete/i);
  assert.equal(count.textContent, '1');
  assert.equal(summary.disabled, false);
});
