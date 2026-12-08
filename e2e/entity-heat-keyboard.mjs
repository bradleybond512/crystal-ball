import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const engine = process.env.ENTITY_HEAT_BROWSER ?? 'chromium';
assert.ok(engine === 'chromium' || engine === 'webkit');
const entry = `
  import { EntityHeatRail } from './src/components/EntityHeatRail.ts';
  import { set } from '@/services/unified-alerts';
  const rows = values => {
    const now = Date.now();
    // Explicit timestamp separation makes equally sized fixture groups rank
    // predictably rather than depending on when evaluation crosses a millisecond.
    return values.map(([id, title], index) =>
      ({ id, title, body: '', timestamp: now - index * 1_000, acknowledged: false }));
  };
  window.setAlertRows = (values, notify = true) => set(rows(values), notify);
  window.filterEvents = [];
  document.addEventListener('cb:entity-filter', e => window.filterEvents.push(e.detail));
  window.setAlertRows([['us-1', 'USA'], ['jp-1', 'Japan']], false);
  new EntityHeatRail().mount(document.querySelector('main'));
`;
const services = {
  'unified-alerts': `
    let rows = [], notifyChange;
    export const unifiedAlertStore = {
      getAll: () => rows,
      subscribe: fn => { notifyChange = fn; return () => { notifyChange = undefined; }; },
    };
    export const set = (next, notify) => { rows = next; if (notify) notifyChange?.(); };
  `,
  'anomaly-baselines': `
    export const getAnomalies = () =>
      [{ source: 'Fixture source', status: 'burst', current: 8, mean: 2, zScore: 3 }];
  `,
};
const mainCss = fs.readFileSync(new URL('../src/styles/main.css', import.meta.url), 'utf8');
// Load only the actual rail rules; unrelated stylesheet imports are not
// available to this intentionally network-isolated component page.
const railRuleStart = mainCss.indexOf('/* ─── Entity heat rail');
const railRuleEnd = mainCss.indexOf('/* ─── Alert timeline', railRuleStart);
assert.ok(railRuleStart >= 0 && railRuleEnd > railRuleStart);
const railCss = ':root { --below-banners: 40px; }' + mainCss.slice(railRuleStart, railRuleEnd);
let browser;
let moduleScript;
before(async () => {
  const bundle = await build({
    stdin: { contents: entry, loader: 'ts', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: 'iife',
    plugins: [{
      name: 'offline-entity-heat-fixture',
      setup(b) {
        b.onResolve({ filter: /(?:^@\/services\/|^\.\/)(?:unified-alerts|anomaly-baselines)$/ }, ({ path }) =>
          ({ path: path.split('/').at(-1), namespace: 'fixture-services' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture-services' }, ({ path }) =>
          ({ contents: services[path], loader: 'js' }));
      },
    }],
  });
  moduleScript = bundle.outputFiles[0].text;
  browser = await (engine === 'webkit' ? webkit : chromium).launch();
});
after(async () => browser?.close());

const active = page => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset.entity || '');
const filterEvents = page => page.evaluate(() => window.filterEvents);
const update = (page, rows, notify = true) =>
  page.evaluate(({ rows, notify }) => window.setAlertRows(rows, notify), { rows, notify });
const forward = page => page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
const caseWithPage = (name, run) => test(name, async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(3000);
  try {
    await page.route('**/*', route => route.abort());
    await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
    await page.setContent('<!doctype html><button id="before">Before</button><main></main><button id="after">After</button>');
    await page.addStyleTag({ content: railCss });
    await page.addScriptTag({ content: moduleScript });
    await run(page);
  } finally {
    await page.close();
  }
});

caseWithPage('native buttons participate in Tab order; Enter, Space and pointer trigger one event each', async page => {
  await page.locator('#before').focus();
  await forward(page);
  assert.equal(await active(page), 'USA', 'Tab should reach the first entity chip');
  const button = page.getByRole('button', { name: /USA/ });
  assert.equal(await button.count(), 1);
  assert.equal(await button.evaluate(node => getComputedStyle(node).outlineWidth), '2px');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.locator('[data-entity="USA"]').click();
  const expected = { entity: 'USA', alertIds: ['us-1'] };
  assert.deepEqual(await filterEvents(page), [expected, expected, expected]);
  await forward(page);
  assert.equal(await active(page), 'Japan');
  await forward(page);
  assert.equal(await active(page), 'after', 'the anomaly must stay out of the tab order');
  assert.equal(await page.locator('.ehr-anomaly').evaluate(node => node.tagName), 'SPAN');
});

caseWithPage('subscriber and timer refreshes preserve focus by entity across reordering and use current IDs', async page => {
  await page.locator('#before').focus();
  await forward(page);
  assert.equal(await active(page), 'USA');
  await update(page, [['jp-2', 'Japan'], ['jp-3', 'Japan'], ['us-2', 'USA']]);
  assert.equal(await page.locator('[data-entity]').first().getAttribute('data-entity'), 'Japan');
  assert.equal(await active(page), 'USA', 'subscriber refresh must not lose or transfer focus');
  await page.keyboard.press('Enter');
  await update(page, [['us-3', 'USA'], ['us-4', 'USA'], ['jp-4', 'Japan']], false);
  await page.clock.fastForward(30_000);
  assert.equal(await page.locator('[data-entity]').first().getAttribute('data-entity'), 'USA');
  assert.equal(await active(page), 'USA', 'timer refresh must not lose focus');
  await page.keyboard.press('Space');
  assert.deepEqual(await filterEvents(page), [
    { entity: 'USA', alertIds: ['us-2'] },
    { entity: 'USA', alertIds: ['us-3', 'us-4'] },
  ]);
});

caseWithPage('removal and a hidden rail do not relocate focus to a different or invisible entity', async page => {
  await page.locator('#before').focus();
  await forward(page);
  assert.equal(await active(page), 'USA');
  await update(page, [['jp-2', 'Japan']]);
  assert.notEqual(await active(page), 'Japan');
  assert.equal(await page.locator('[data-entity="USA"]').count(), 0);
  await page.locator('#before').focus();
  await update(page, [['jp-3', 'Japan'], ['us-2', 'USA']]);
  assert.equal(await active(page), 'before', 'background updates must not steal external focus');
  await forward(page);
  assert.equal(await active(page), 'Japan');
  await page.evaluate(() => document.body.classList.add('has-triage-bar'));
  await update(page, [['jp-4', 'Japan'], ['us-3', 'USA']]);
  assert.equal(await page.locator('#entityHeatRail').isVisible(), false);
  assert.notEqual(await active(page), 'Japan');
  assert.notEqual(await active(page), 'USA');
  assert.deepEqual(await filterEvents(page), []);
});
