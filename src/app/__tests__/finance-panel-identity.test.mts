import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, beforeEach, type TestContext } from 'node:test';
import ts from 'typescript';
import '../../../tests/panels/register-hook.mjs';
import { happyWindow } from '../../../tests/panels/setup-dom.mts';
import { destroyUniquePanels } from '../panel-lifecycle.ts';
import type { Panel } from '../../components/Panel.ts';

const { MarketPanel, CommoditiesPanel, CryptoPanel } = await import('../../components/MarketPanel.ts');
const { getPanelHealthRegistry, resetDiagnosticsState } = await import('../../services/diagnostics/diagnostics-state.ts');
beforeEach(t => {
  resetDiagnosticsState();
  assert.ok('mock' in t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(window, 'setInterval', globalThis.setInterval);
});
after(() => happyWindow.close());

const categories = ['markets', 'commodities', 'crypto'];
const source = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('panel-layout.ts', source, ts.ScriptTarget.Latest, true);
const manager = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PanelLayoutManager');
assert.ok(manager && ts.isClassDeclaration(manager));
const method = (name: string) => {
  const member = manager?.members.find(m => ts.isMethodDeclaration(m) && m.name.getText(parsed) === name);
  assert.ok(member && ts.isMethodDeclaration(member) && member.body);
  return member;
};
const registrations = method('createPanels').body!.statements.filter(statement =>
  (ts.isForOfStatement(statement) && statement.expression.getText(parsed) === 'Object.keys(FEEDS)') ||
  (ts.isIfStatement(statement) && statement.expression.getText(parsed) === "SITE_VARIANT === 'finance'"));
assert.equal(registrations.length, 2);
const code = ts.transpileModule(`class Layout {
  ${method('getLocalizedPanelName').getText(parsed)}
  ${method('attachRelatedAssetHandlers').getText(parsed)}
  register() { ${registrations.map(node => node.getText(parsed)).join('\n')} }
}
return new Layout();`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

async function mount(t: TestContext, quotes: Record<string, Panel>, keys = categories) {
  // NewsPanel imports service cleanup intervals. Keep those on the test clock too.
  const { NewsPanel } = await import('../../components/NewsPanel.ts');
  const created: Panel[] = [];
  class News extends NewsPanel {
    constructor(id: string, title: string) { super(id, title); created.push(this); }
  }
  class InvestmentsPanel { destroy() {} }
  const feeds = Object.fromEntries(categories.map(key => [key, []]));
  const config = Object.fromEntries(keys.map(key => [key + '-news', { name: key }]));
  const layout = new Function('NewsPanel', 'InvestmentsPanel', 'SITE_VARIANT', 'FEEDS', 'DEFAULT_PANELS', 't', code)(
    News, InvestmentsPanel, 'finance', feeds, config, (key: string) => 'localized ' + key,
  );
  const panels = { ...quotes };
  const newsPanels: Record<string, InstanceType<typeof NewsPanel>> = {};
  layout.ctx = { panels, newsPanels };
  t.after(() => {
    destroyUniquePanels([...Object.values(panels), ...Object.values(newsPanels), ...created]);
    document.body.replaceChildren();
    for (const panel of [...Object.values(quotes), ...created]) {
      assert.equal(getPanelHealthRegistry().get(panel.getPanelId())?.mounted, false);
    }
  });
  layout.register();
  assert.ok(panels['gcc-investments'] instanceof InvestmentsPanel);
  assert.equal(created.length, keys.length);
  for (const panel of created) assert.ok(panels[panel.getPanelId()] === panel);
  for (const panel of [...Object.values(quotes), ...created]) document.body.append(panel.getElement());
  return { panels, newsPanels };
}

test('Finance routes headlines and quotes to independently named, mounted panels', async t => {
  const quotes = { markets: new MarketPanel(), commodities: new CommoditiesPanel(), crypto: new CryptoPanel() };
  const { panels, newsPanels } = await mount(t, quotes);
  const row = { name: 'Quote', display: 'Quote', symbol: 'Q', price: 123, change: 1 };
  quotes.markets.renderMarkets([row]);
  quotes.commodities.renderCommodities([row]);
  quotes.crypto.renderCrypto([row]);
  for (const key of categories) {
    newsPanels[key]!.renderNews([{ title: key + ' headline', source: 'Fixture', link: 'https://example.test/', pubDate: new Date(), isAlert: false }]);
  }
  t.mock.timers.tick(200);
  const health = getPanelHealthRegistry();
  for (const key of categories) {
    const newsId = key + '-news';
    const news = newsPanels[key]!;
    assert.ok(news === panels[newsId]);
    assert.equal(news.getPanelId(), newsId);
    assert.equal(news.getElement().querySelector('.panel-title')?.textContent, 'localized panels.' + key + 'News');
    for (const id of [key, newsId]) assert.equal(document.querySelectorAll('#' + id + 'Content').length, 1);
    assert.match(panels[key]!.getContentElement().textContent ?? '', /Quote/);
    assert.equal(news.getContentElement().querySelector('.item-title')?.textContent, key + ' headline');
    news.showError('offline');
    assert.equal(health.get(newsId)?.lastError, 'offline');
    assert.equal(health.get(key)?.mounted, true);
    assert.equal(health.get(key)?.lastError, undefined);
  }
});

test('missing quotes never redirect Finance news to a bare or unconfigured panel ID', async t => {
  const { panels, newsPanels } = await mount(t, {}, ['markets', 'crypto']);
  assert.deepEqual(Object.keys(newsPanels), ['markets', 'crypto']);
  for (const key of categories) assert.equal(panels[key], undefined);
  assert.equal(panels['commodities-news'], undefined);
});
