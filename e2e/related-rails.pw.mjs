import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';

const entry = `
  import { mountRelatedRails } from './src/components/RelatedRails.ts';
  import { JustInRail } from './src/components/JustInRail.ts';
  import { NotificationStack } from './src/components/NotificationStack.ts';
  window.mountDesktop = () => {
    new NotificationStack().mount();
    new JustInRail().mount(document.body);
    document.querySelector('.cb-summary-strip').onclick = e => window.actions.push(e.target.textContent);
  };
  window.filterEvents = []; window.actions = [];
  document.addEventListener('cb:entity-filter', e => window.filterEvents.push(e.detail));
  window.mountRails = () => { window.disposeRails = mountRelatedRails(document.body); };
  window.mountRails();
`;
const stubs = {
  'unified-alerts': `
    const rows = [['us1','USA','Energy'],['us2','USA','Weather'],['jp','Japan','Internet']]
      .map(([id,title,panel],i)=>({id,title,panel,body:'',timestamp:Date.now()-i*1000,acknowledged:false}));
    window.reads=0; window.subscriptions=0;
    const listeners = new Set();
    export const unifiedAlertStore = {
      getAll(){window.reads++; return rows},
      subscribe(fn){listeners.add(fn); window.subscriptions++; return ()=>{listeners.delete(fn); window.subscriptions--}},
    };
    window.publish = () => {
      rows.push({id:'fresh', title:'USA China Russia Ukraine Turkey Philippines Indonesia Japan',
        source:'gdacs', severity:'medium', panel:'Updates', body:'', timestamp:Date.now(), acknowledged:false});
      for(const fn of listeners) fn();
    };
  `,
  'anomaly-baselines': 'export const getAnomalies=()=>[];',
  'alert-routing': 'export const panelForAlert=a=>a.panel;',
  'alert-reactions': 'export const pulseAlertOnMap=()=>{}; export const jumpToPanel=p=>window.actions.push(["jump",p]); export const flashPanel=p=>window.actions.push(["flash",p]);',
};
let script;
test.beforeAll(async () => {
  const result = await build({
    stdin:{contents:entry,loader:'ts',resolveDir:process.cwd()},bundle:true,format:'iife',write:false,
    plugins:[{name:'offline-alerts',setup(b){
      b.onResolve({filter:/(?:^@\/services\/|^\.\/)(?:unified-alerts|anomaly-baselines|alert-routing|alert-reactions)$/},
        ({path})=>({path:path.split('/').at(-1),namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:stubs[path],loader:'js'}));
    }}],
  });
  script=result.outputFiles[0].text;
});
const mainCss = readFileSync(resolve('src/styles/main.css'),'utf8');
test.beforeEach(async ({page})=>{
  await page.route('**/*',r=>r.abort());
  const css=mainCss.replace(/^@import[^;]+;/gm,'');
  await page.setContent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="style-src 'nonce-rails'; style-src-attr 'none'">
    <style nonce="rails">${css}\n:root{--below-banners:40px}</style><button id="outside">Outside</button>`);
  await page.evaluate(()=>{ window.violations=[]; document.addEventListener('securitypolicyviolation',e=>window.violations.push(e.effectiveDirective)); });
  await page.addScriptTag({content:script});
});
const gap = page=>page.evaluate(()=>document.querySelector('#relatedStrip').getBoundingClientRect().top-document.querySelector('#entityHeatRail').getBoundingClientRect().bottom);
const heights = page=>page.locator('#entityHeatRail,#relatedStrip').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));
for(const width of [1280,390]){
  test(`both rails remain clickable at ${width}px across resize and triage`,async({page})=>{
    await page.setViewportSize({width,height:720});
    const related=page.locator('#relatedStrip'),usa=page.locator('[data-entity="USA"]'),japan=page.locator('[data-entity="Japan"]');
    await expect(related).toBeHidden();
    await usa.click(); await expect(related).toBeVisible();
    await expect.poll(()=>gap(page)).toBeGreaterThanOrEqual(4);
    await page.setViewportSize({width:width===390?1280:390,height:720});
    await expect.poll(()=>gap(page)).toBeGreaterThanOrEqual(4);
    await page.evaluate(()=>document.body.classList.add('has-triage-bar'));
    await expect.poll(()=>heights(page)).toEqual([0,0]);
    await page.evaluate(()=>document.body.classList.remove('has-triage-bar'));
    await expect(usa).toBeVisible();await expect(related).toBeVisible();
    await expect.poll(()=>gap(page)).toBeGreaterThanOrEqual(4);
    await japan.click(); await related.getByRole('button',{name:'Internet (1)',exact:true}).click();
    expect(await page.evaluate(()=>window.filterEvents)).toEqual([{entity:'USA',alertIds:['us1','us2']},{entity:'Japan',alertIds:['jp']}]);
    expect(await page.evaluate(()=>window.actions)).toEqual([['jump','Internet'],['flash','Internet']]);
    await expect(related).toBeHidden();
    expect(await related.evaluate(n=>n.getBoundingClientRect().height)).toBe(0);
    expect(await page.evaluate(()=>window.violations)).toEqual([]);
  });
}
test('disposal unregisters event consumers and subscriptions on every mount',async({page})=>{
  for(let i=0;i<3;i++){
    await page.locator('[data-entity="USA"]').click();
    await page.evaluate(()=>window.disposeRails());
    await expect(page.locator('#entityHeatRail,#relatedStrip')).toHaveCount(0);
    const state=await page.evaluate(()=>{
      const before=window.reads;
      for(const [type,detail] of [['cb:entity-filter',{entity:'Japan',alertIds:['jp']}],['cb:show-related',{alertId:'us1',title:'USA'}]]){
        document.dispatchEvent(new CustomEvent(type,{detail}));
      }
      return [window.reads-before,window.subscriptions];
    });
    expect(state).toEqual([0,0]);
    await page.evaluate(()=>window.mountRails());
    await expect(page.locator('#entityHeatRail,#relatedStrip')).toHaveCount(2);
  }
});

for (const dir of ['ltr', 'rtl']) test(`desktop warning shelf, summary and live rails remain reachable together (${dir})`, async ({ page }) => {
  await page.clock.install();
  const css = mainCss.replace(/^@import '\.\/(.+?)';/gm, (_, file) => readFileSync(resolve('src/styles', file), 'utf8'));
  await page.evaluate(({styles, dir}) => {
    document.documentElement.dir = dir;
    document.querySelector('style').textContent = styles + `
      #cb-notification-stack button { min-height:48px; flex-shrink:0; pointer-events:auto }
      .panels-grid { min-height:1600px }`;
    document.body.className = 'is-desktop-macos';
    // Mirror the sticky strip without its inline color styles under the strict nonce policy.
    document.querySelector('#outside').outerHTML = `<div class="mac-shell">
      <aside class="mac-sidebar"></aside><main class="mac-content">
        <div class="mac-content-toolbar"></div>
        <div class="mac-content-body"><div class="main-content">
          <div class="cb-summary-strip"><div class="cb-summary-strip-segs">
            <button class="cb-summary-strip-seg">Status</button>
            <button class="cb-summary-strip-seg">Alerts</button>
            <button class="cb-summary-strip-seg">Freshness</button>
          </div></div><div class="panels-grid"></div>
        </div></div>
      </main></div>`;
    window.mountDesktop();
  }, {styles:css, dir});
  const heat = page.locator('#entityHeatRail');
  const related = page.locator('#relatedStrip');
  const just = page.locator('.just-in-row');
  const press = async locator => {
    await locator.scrollIntoViewIfNeeded();
    const hit = await locator.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    expect(hit, String(locator)).toBe(true);
    await locator.click();
  };
  const setLayout = async (width, height, collapsed, enabled, count) => {
    await page.setViewportSize({width, height});
    await page.evaluate(({collapsed, enabled, count}) => {
      document.body.classList.toggle('sidebar-collapsed', collapsed);
      document.querySelector('.cb-summary-strip').hidden = !enabled;
      document.querySelector('#cb-notification-stack').replaceChildren(...Array.from({length: count}, (_, i) => {
        const button = document.createElement('button');
        button.textContent = 'Warning ' + i;
        return button;
      }));
      document.querySelector('.main-content').scrollTop = 700;
    }, {collapsed, enabled, count});
    await expect.poll(() => page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const shelf = rect('#cb-notification-stack'), summary = rect('.cb-summary-strip');
      const published = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--notification-stack-h'));
      const moving = [...document.querySelectorAll('.mac-sidebar, .just-in-row')]
        .some(el => el.getAnimations().some(animation => animation.playState === 'running'));
      return !moving && shelf.height > 0 && Math.abs(shelf.height - published) < 1 &&
        (!summary.height || summary.top >= shelf.bottom - 1) &&
        Math.abs(rect('#entityHeatRail').top - (summary.height ? summary.bottom : shelf.bottom) - 8) < 1;
    })).toBe(true);
  };

  await setLayout(1200, 720, false, true, 1);
  await expect(just).toHaveCount(0);
  const entrance = await page.evaluate(() => {
    window.publish();
    const row = document.querySelector('.just-in-row');
    const animation = row.getAnimations().find(a => a.animationName === 'just-in-slide');
    if (!animation) return 0;
    animation.currentTime = 0;
    const start = row.getBoundingClientRect().left;
    animation.finish();
    return start - row.getBoundingClientRect().left;
  });
  expect(dir === 'rtl' ? -entrance : entrance).toBeGreaterThanOrEqual(0);
  await expect(just).toBeVisible();
  await press(heat.locator('[data-entity="USA"]'));
  for (const [collapsed, enabled, count] of [[false, true, 20], [true, false, 1]]) {
    await setLayout(900, 520, collapsed, enabled, count);
    await expect(related).toBeVisible();
    await expect.poll(() => gap(page)).toBeGreaterThanOrEqual(4);
    const row = await just.boundingBox();
    const content = await page.locator('.mac-content').boundingBox();
    expect(row.x).toBeGreaterThanOrEqual(content.x);
    expect(row.x + row.width).toBeLessThanOrEqual(content.x + content.width);
    const summary = page.locator('.cb-summary-strip');
    await expect(summary).toBeVisible({ visible:enabled });
    const top = await page.locator(enabled ? '.cb-summary-strip' : '#cb-notification-stack').boundingBox();
    expect(row.y).toBeGreaterThanOrEqual(top.y + top.height);
    for (const rail of [heat, related]) {
      const box = await rail.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(content.x);
      expect(box.x + box.width).toBeLessThanOrEqual(content.x + content.width);
      expect(box.x + box.width <= row.x || row.x + row.width <= box.x).toBe(true);
    }
    if (enabled) {
      for (const label of ['Status', 'Alerts', 'Freshness']) await press(page.getByText(label, {exact:true}));
      expect(await page.evaluate(() => window.actions)).toEqual(['Status', 'Alerts', 'Freshness']);
    }
    await press(just);
    expect(await page.evaluate(() => window.actions.slice(-2))).toEqual([['jump','Updates'], ['flash','Updates']]);
    await press(heat.locator('[data-entity="Indonesia"]'));
    expect(await heat.evaluate(el => Math.abs(el.scrollLeft))).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.filterEvents.at(-1).entity)).toBe('Indonesia');
    await press(related.getByRole('button', { name:'Close related signals' }));
    await expect(related).toBeHidden();
    await press(heat.locator('[data-entity="USA"]'));
  }
  await press(related.getByRole('button', {name:'Updates (1)'}));
  await expect(related).toBeHidden();
  const narrow = await heat.boundingBox();
  await page.clock.fastForward(35_000);
  await expect(just).toHaveCount(0);
  expect((await heat.boundingBox()).width).toBeGreaterThan(narrow.width);
  await setLayout(1200, 720, false, true, 20);
  await press(heat.locator('[data-entity="Japan"]'));
  await press(related.getByRole('button', { name:'Internet (1)' }));
  expect(await page.evaluate(() => window.actions.slice(-2))).toEqual([['jump','Internet'], ['flash','Internet']]);
  expect(await page.evaluate(() => window.violations)).toEqual([]);
});

for (const kind of ['heat', 'related']) {
  for (const dir of ['ltr', 'rtl']) {
    test(`focused rail control remains reachable (${kind} ${dir})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.evaluate(direction => {
        document.documentElement.dir = direction;
        document.querySelector('style').textContent += 'html{overflow-y:auto!important}body{height:1800px!important;overflow:visible!important}';
        window.publish();
      }, dir);
      const heat = page.locator('#entityHeatRail');
      const related = page.locator('#relatedStrip');
      if (kind === 'heat') {
        await heat.locator('[data-entity="Philippines"]').focus();
      } else {
        await heat.locator('[data-entity="USA"]').focus();
        await page.keyboard.press('Enter');
        await related.getByRole('button', { name: 'Weather (1)' }).focus();
      }
      await page.keyboard.press('Tab');
      const target = kind === 'heat' ? heat.locator('[data-entity="Indonesia"]')
        : related.getByRole('button', { name: 'Updates (1)' });
      await expect(target).toBeFocused();
      const original = await target.evaluateHandle(el => {
        window.scrollTo(0, 240);
        return el;
      });
      const measure = () => original.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rail = el.parentElement.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return {
          focused: document.activeElement === el,
          full: r.left >= rail.left && r.right <= rail.right && r.top >= rail.top && r.bottom <= rail.bottom,
          hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
          scrollY: window.scrollY,
        };
      });
      const before = { focused: true, full: true, hit: true, scrollY: 240 };
      expect(await measure()).toEqual(before);
      await page.setViewportSize({ width: 320, height: 480 });
      expect(await measure(), `focused ${kind} control after shrink (${dir})`).toEqual(before);
      expect(await (kind === 'heat' ? related : heat).evaluate(el => el.scrollLeft)).toBe(0);
      await page.keyboard.press('Enter');
      if (kind === 'heat') {
        expect(await page.evaluate(() => window.filterEvents)).toEqual([{ entity: 'Indonesia', alertIds: ['fresh'] }]);
        await expect(related).toBeVisible();
      } else {
        expect(await page.evaluate(() => window.actions)).toEqual([['jump', 'Updates'], ['flash', 'Updates']]);
        await expect(related).toBeHidden();
      }
      expect(await page.evaluate(() => window.violations)).toEqual([]);
    });
  }
}
