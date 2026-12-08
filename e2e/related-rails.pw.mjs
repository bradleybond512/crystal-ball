import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';

const entry = `
  import { mountRelatedRails } from './src/components/RelatedRails.ts';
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
    export const unifiedAlertStore = {getAll(){window.reads++; return rows}, subscribe(){window.subscriptions++; return ()=>window.subscriptions--;}};
  `,
  'anomaly-baselines': 'export const getAnomalies=()=>[];',
  'alert-routing': 'export const panelForAlert=a=>a.panel;',
  'alert-reactions': 'export const jumpToPanel=p=>window.actions.push(["jump",p]); export const flashPanel=p=>window.actions.push(["flash",p]);',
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
test.beforeEach(async ({page})=>{
  await page.route('**/*',r=>r.abort());
  const css=readFileSync(resolve('src/styles/main.css'),'utf8').replace(/^@import[^;]+;/gm,'');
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
