import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from '@playwright/test';
import { build } from 'esbuild';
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
  window.rail = new EntityHeatRail();
  window.rail.mount(document.querySelector('main'));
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
let moduleScript;
test.beforeAll(async () => {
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
});

const active = page => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset.entity || '');
const filterEvents = page => page.evaluate(() => window.filterEvents);
const update = (page, rows, notify = true) =>
  page.evaluate(({ rows, notify }) => window.setAlertRows(rows, notify), { rows, notify });
const forward = (page, browserName) => page.keyboard.press(
  browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab',
);

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => route.abort());
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.setContent('<!doctype html><button id="before">Before</button><main></main><button id="after">After</button>');
  await page.addStyleTag({ content: railCss });
  await page.addScriptTag({ content: moduleScript });
});

test('native buttons participate in Tab order; Enter, Space and pointer trigger one event each', async ({ page, browserName }) => {
  await page.locator('#before').focus();
  await forward(page, browserName);
  assert.equal(await active(page), 'USA', 'Tab should reach the first entity chip');
  const button = page.getByRole('button', { name: /USA/ });
  assert.equal(await button.count(), 1);
  assert.equal(await button.evaluate(node => getComputedStyle(node).outlineWidth), '2px');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.locator('[data-entity="USA"]').click();
  const expected = { entity: 'USA', alertIds: ['us-1'] };
  assert.deepEqual(await filterEvents(page), [expected, expected, expected]);
  await forward(page, browserName);
  assert.equal(await active(page), 'Japan');
  await forward(page, browserName);
  assert.equal(await active(page), 'after', 'the anomaly must stay out of the tab order');
  assert.equal(await page.locator('.ehr-anomaly').evaluate(node => node.tagName), 'SPAN');
});

test('subscriber and timer refreshes preserve focus by entity across reordering and use current IDs', async ({ page, browserName }) => {
  await page.locator('#before').focus();
  await forward(page, browserName);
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

test('removal and a hidden rail do not relocate focus to a different or invisible entity', async ({ page, browserName }) => {
  await page.locator('#before').focus();
  await forward(page, browserName);
  assert.equal(await active(page), 'USA');
  await update(page, [['jp-2', 'Japan']]);
  assert.notEqual(await active(page), 'Japan');
  assert.equal(await page.locator('[data-entity="USA"]').count(), 0);
  await page.locator('#before').focus();
  await update(page, [['jp-3', 'Japan'], ['us-2', 'USA']]);
  assert.equal(await active(page), 'before', 'background updates must not steal external focus');
  await forward(page, browserName);
  assert.equal(await active(page), 'Japan');
  await page.evaluate(() => document.body.classList.add('has-triage-bar'));
  await update(page, [['jp-4', 'Japan'], ['us-3', 'USA']]);
  assert.equal(await page.locator('#entityHeatRail').isVisible(), false);
  assert.notEqual(await active(page), 'Japan');
  assert.notEqual(await active(page), 'USA');
  assert.deepEqual(await filterEvents(page), []);
});

for (const via of ['subscriber', 'timer']) {
  test(`held Space survives a ${via} reorder and filters once with current alert IDs`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    const usa = page.locator('[data-entity="USA"]');
    await usa.focus();
    await page.evaluate(() => {
      window.pressed = document.activeElement;
      window.clicks = [];
      window.pressed.addEventListener('click', event => window.clicks.push(event.isTrusted));
    });
    const others = ['Japan', 'China', 'Russia', 'Ukraine', 'France', 'Germany', 'Brazil'];
    const rest = others.map(name => [name, name]);
    const expected = [];
    for (const [rows, ids, rank] of [
      [[...rest, ['us-2', 'USA']], ['us-2'], 7],
      [[['us-3', 'USA'], ['us-4', 'USA'], ...rest], ['us-3', 'us-4'], 0],
    ]) {
      await page.keyboard.down('Space');
      await update(page, rows, via === 'subscriber');
      if (via === 'timer') await page.clock.fastForward(30_000);
      assert.deepEqual(await filterEvents(page), expected, 'no activation before release');
      await page.keyboard.up('Space');
      expected.push({ entity: 'USA', alertIds: ids });
      assert.deepEqual(await filterEvents(page), expected);
      assert.equal(await page.locator('[data-entity]').nth(rank).getAttribute('data-entity'), 'USA');
      assert.equal(await usa.locator('.ehr-count').textContent(), String(ids.length));
      assert.equal(await usa.getAttribute('title'), `${ids.length} mentions across ${ids.length} alerts (last 6h)`);
      assert.equal(await usa.evaluate(button => {
        const rail = button.parentElement;
        const bounds = rail.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return button === window.pressed && button === document.activeElement && rail.scrollWidth > rail.clientWidth
          && box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
      }), true, 'the pressed button remains focused and in view on the overflowing rail');
    }
    assert.deepEqual(await page.evaluate(() => window.clicks), [true, true]);
  });
}

for (const state of ['removed', 'hidden']) {
  test(`a ${state} entity cannot fire on Space release or accept a stale click`, async ({ page }) => {
    const usa = page.locator('[data-entity="USA"]');
    await usa.focus();
    await page.evaluate(() => { window.pressed = document.activeElement; });
    await page.keyboard.down('Space');
    if (state === 'removed') {
      await update(page, [['jp-2', 'Japan']]);
      assert.equal(await usa.count(), 0);
      await update(page, [['us-new', 'USA']]);
    } else {
      await page.evaluate(() => document.body.classList.add('has-triage-bar'));
      await update(page, [['us-new', 'USA']]);
      assert.equal(await usa.isVisible(), false);
      await usa.evaluate(button => button.click());
    }
    await page.keyboard.up('Space');
    assert.deepEqual(await filterEvents(page), []);
    await page.evaluate(() => window.pressed.click());
    assert.deepEqual(await filterEvents(page), []);
    await page.evaluate(() => document.body.classList.remove('has-triage-bar'));
    await usa.focus();
    await page.keyboard.press('Space');
    assert.deepEqual(await filterEvents(page), [{ entity: 'USA', alertIds: ['us-new'] }]);
  });
}

for (const via of ['subscriber', 'timer']) {
  test(`held Enter stays local across ${via} reorder`, async ({ page }) => {
    const usa = page.locator('[data-entity="USA"]');
    await usa.focus();
    const keys = await page.evaluateHandle(() => {
      const observed = { presses: [], clicks: [], bubbled: 0 };
      document.activeElement.addEventListener('keydown', event => {
        observed.presses.push([event.isTrusted, event.repeat]);
      });
      document.activeElement.addEventListener('click', event => observed.clicks.push(event.isTrusted));
      document.addEventListener('keydown', event => {
        if (event.key === 'Enter') observed.bubbled++;
      });
      return observed;
    });
    await page.keyboard.down('Enter');
    assert.deepEqual(await filterEvents(page), [{ entity: 'USA', alertIds: ['us-1'] }]);
    await update(page, [['jp-2', 'Japan'], ['jp-3', 'Japan'], ['us-2', 'USA']], via === 'subscriber');
    if (via === 'timer') await page.clock.fastForward(30_000);
    assert.equal(await page.locator('[data-entity]').first().getAttribute('data-entity'), 'Japan');
    assert.equal(await active(page), 'USA');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal((await filterEvents(page)).length, 1, 'held filter count');
    await page.keyboard.press('Enter');
    const observed = await keys.jsonValue();
    assert.equal(observed.bubbled, 0, 'Enter bubbling');
    assert.deepEqual(observed.presses, [[true, false], [true, true], [true, false]]);
    assert.deepEqual(observed.clicks, [true, true]);
    assert.deepEqual(await filterEvents(page), [
      { entity: 'USA', alertIds: ['us-1'] },
      { entity: 'USA', alertIds: ['us-2'] },
    ]);
  });
}

for (const reason of ['canceled', 'composing', '229', 'Space', 'anomaly', 'nested', 'unrelated', 'destroyed']) {
  test(`Entity Heat yields ${reason}`, async ({ page }) => {
    const result = await page.evaluate(reason => {
      const rail = window.rail.getElement();
      let target = rail.querySelector('[data-entity="USA"]');
      if (reason === 'anomaly') target = rail.querySelector('.ehr-anomaly');
      if (reason === 'nested') {
        const wrapper = document.createElement('div');
        rail.append(wrapper);
        wrapper.append(target);
      }
      if (reason === 'unrelated') {
        target = document.createElement('button');
        rail.append(target);
      }
      if (reason === 'destroyed') {
        window.rail.destroy();
        document.querySelector('main').append(rail);
      }
      const event = new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, key: reason === 'Space' ? ' ' : 'Enter', repeat: true,
        isComposing: reason === 'composing', keyCode: reason === '229' ? 229 : 0,
      });
      if (reason === 'canceled') event.preventDefault();
      let bubbled = false;
      document.addEventListener('keydown', e => { if (e === event) bubbled = true; }, { once: true });
      target.dispatchEvent(event);
      return { bubbled, canceled: event.defaultPrevented };
    }, reason);
    assert.equal(result.bubbled, true, 'event bubbles');
    assert.equal(result.canceled, reason === 'canceled');
    assert.deepEqual(await filterEvents(page), []);
  });
}
