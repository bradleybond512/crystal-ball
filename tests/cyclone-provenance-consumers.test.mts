import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { compile, fixture, panelFixture, row } from './cyclone-source-outcome-matrix.test.mts';
import { computeCycloneCone } from '../src/services/forecast-engine.ts';
import { getStormPreparednessContext, updateStormPreparednessContext, resetStormPreparednessContext, getStormPreparednessSummary, getStormPreparednessForPlace } from '../src/services/storm-preparedness.ts';

function actualMethod(path: string, className: string, dependencies: Record<string, unknown>): any {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const owner = parsed.statements.filter(ts.isClassDeclaration).find(node => node.name?.text === className);
  assert.ok(owner, 'actual production class must exist');
  const methods = owner.members.filter(ts.isMethodDeclaration).filter(node => node.name.getText(parsed) === 'loadTropicalCyclones');
  assert.equal(methods.length, 1, 'execute exactly one unchanged production method');
  const exports: Record<string, any> = {};
  vm.runInNewContext(compile(`export class Harness { ${methods[0]!.getText(parsed)} }`), {
    exports, Date, console: { error() {} }, ...dependencies,
  }, { timeout: 1000 });
  return new exports.Harness();
}

function loader(api: any, panel: any, extra: Record<string, unknown> = {}): any {
  const instance = actualMethod('../src/app/data-loader.ts', 'DataLoaderManager', {
    fetchTropicalCycloneSnapshot: api.fetchTropicalCycloneSnapshot,
    getStormPreparednessContext, updateStormPreparednessContext,
    fetchBuoyAlerts: async () => [], fetchHurricaneRecon: async () => [], ...extra,
  });
  instance.ctx = { panels: { 'tropical-cyclones': panel } };
  return instance;
}

function globe(api: any): { instance: any; entities: any[] } {
  const entities: any[] = [];
  class RenderValue { constructor(..._values: unknown[]) {} }
  const instance = actualMethod('../src/components/GlobeDataManager.ts', 'GlobeDataManager', {
    require: (id: string) => { assert.equal(id, '@/services/tropical-cyclones'); return api; },
    computeCycloneCone, cycloneColor: () => 'fixture-color', cycloneScale: () => 1,
    Cartesian3: { fromDegrees: (lon: number, lat: number) => ({ lon, lat }) },
    ICON_CYCLONE: 'fixture-icon', HeightReference: { CLAMP_TO_GROUND: 0 },
    NearFarScalar: RenderValue, DistanceDisplayCondition: RenderValue,
    VerticalOrigin: { CENTER: 0, BOTTOM: 1 }, HorizontalOrigin: { CENTER: 0 },
    Color: { BLACK: 'black' }, LABEL_OFFSET: {},
  });
  instance.layers = new Map([['cyclones', { source: { entities: {
    removeAll: () => { entities.length = 0; }, add: (entity: any) => { entities.push(entity); },
  } } }]]);
  instance.cycloneTracks = new Map();
  instance.cycloneCones = new Map();
  return { instance, entities };
}

const place = { id: 'home', name: 'Fixture home', lat: 12.5, lon: -61.2, radiusKm: 40, tags: ['home'], priority: 1, notes: '', offlinePinned: false, primary: true, source: 'manual' as const, sortIndex: 1, createdAt: 1, updatedAt: 1 };

async function contextFixture(run: (f: any) => Promise<void>): Promise<void> {
  resetStormPreparednessContext();
  try { await fixture(run); } finally { resetStormPreparednessContext(); }
}

test('cyclone consumers: outage withdraws urgent advice, markers, tracks and cones while showing dated history', async () => contextFixture(async f => {
  const view = panelFixture(f.api);
  const manager = loader(f.api, view.panel);
  const map = globe(f.api);
  let storm = { ...row, intensity: '160', dateTime: new Date(Date.now() - 3_600_000).toISOString() };
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [storm] })));
  await manager.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  assert.equal(getStormPreparednessSummary().posture, 'act-now');
  assert.equal(getStormPreparednessForPlace(place)?.posture, 'shelter-now');
  assert.equal(map.entities.length, 1);
  f.advance(300_000);
  storm = { ...storm, lat: '12.7', dateTime: new Date(Date.now()).toISOString() };
  await manager.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  assert.equal(map.instance.cycloneTracks.get('nhc-AL012026').length, 2);
  assert.equal(map.instance.cycloneCones.size, 1, 'actual forecast math establishes a cone before removal');
  assert.equal(map.entities.length, 1, 'refresh replaces marker rather than accumulating duplicates');
  const original = getStormPreparednessContext().tropicalCyclones[0]!.advisoryTime.getTime();
  const success = await f.api.fetchTropicalCycloneSnapshot();
  f.advance(86_400_000);
  f.nhc(async () => new Response('', { status: 503 }));
  f.jtwc(async () => new Response('', { status: 503 }));
  await manager.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  assert.equal(getStormPreparednessContext().tropicalCyclones.length, 0);
  assert.equal(getStormPreparednessSummary().posture, 'monitor');
  assert.notEqual(getStormPreparednessForPlace(place)?.scenario, 'hurricane');
  assert.equal(map.entities.length, 0);
  assert.equal(map.instance.cycloneTracks.size, 0);
  assert.equal(map.instance.cycloneCones.size, 0);
  const failed = await f.api.fetchTropicalCycloneSnapshot();
  assert.equal(failed.retained[0].advisoryTime.getTime(), original);
  assert.equal(failed.nhcSucceededAt, success.nhcSucceededAt);
  assert.match(view.html(), /Historical NHC observations; current status unconfirmed/);
  assert.match(view.html(), /Last successful NHC retrieval 1d ago/);
  assert.match(view.html(), /1 historical observations/);
  assert.doesNotMatch(view.html(), /1 active|just now/);
  assert.equal(view.count(), 1);

  f.advance(300_000);
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [{ ...storm, name: 'Recovered' }] })));
  await manager.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  assert.equal(getStormPreparednessSummary().posture, 'act-now');
  assert.equal(map.entities.length, 1);
  assert.equal(map.instance.cycloneTracks.get('nhc-AL012026').length, 1);
  assert.match(view.html(), /Recovered/);
  assert.doesNotMatch(view.html(), /historical observations/);

  f.advance(300_000);
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [] })));
  await manager.loadTropicalCyclones();
  await map.instance.loadTropicalCyclones();
  const empty = await f.api.fetchTropicalCycloneSnapshot();
  assert.equal(empty.retained.length, 0);
  assert.equal(getStormPreparednessSummary().posture, 'monitor');
  assert.equal(map.entities.length, 0);
  assert.equal(map.instance.cycloneTracks.size, 0);
  assert.equal(map.instance.cycloneCones.size, 0);
  assert.match(view.html(), /No NHC cyclone observations.*JTWC observation coverage unavailable/);
  assert.equal(view.count(), 0);
}));

test('cyclone consumers: rejected refresh clears cyclone context and preserves other hazard fallback', async () => contextFixture(async f => {
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [{ ...row, intensity: '160' }] })));
  const view = panelFixture(f.api);
  await loader(f.api, view.panel).loadTropicalCyclones();
  const buoyAlerts: any[] = [{ id: 'benign-buoy-fixture', severity: 'low' }];
  const reconFixes: any[] = [{ id: 'recon-fixture' }];
  updateStormPreparednessContext({ buoyAlerts, reconFixes, weatherAlerts: [{
    id: 'tornado-fixture', event: 'Tornado Warning', severity: 'Extreme', headline: 'Take shelter', description: 'Take shelter', areaDesc: 'Fixture',
    onset: new Date(Date.now() - 1000), expires: new Date(Date.now() + 3_600_000),
    coordinates: [[-62, 12], [-60, 12], [-60, 13], [-62, 13], [-62, 12]], centroid: [-61.2, 12.5],
  }] });
  const reject = async () => { throw new Error('fixture unavailable'); };
  await loader({ fetchTropicalCycloneSnapshot: reject }, view.panel, { fetchBuoyAlerts: reject, fetchHurricaneRecon: reject }).loadTropicalCyclones();
  const context = getStormPreparednessContext();
  assert.equal(context.tropicalCyclones.length, 0);
  assert.equal(context.buoyAlerts, buoyAlerts);
  assert.equal(context.reconFixes, reconFixes);
  assert.equal(getStormPreparednessForPlace(place)?.scenario, 'tornado');
  assert.equal(getStormPreparednessForPlace(place)?.posture, 'shelter-now');
  assert.match(view.html(), /data unavailable or incomplete/);
}));

test('cyclone consumers: panel exception cannot preserve old actionable context', async () => contextFixture(async f => {
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [{ ...row, intensity: '160' }] })));
  await loader(f.api, panelFixture(f.api).panel).loadTropicalCyclones();
  assert.equal(getStormPreparednessSummary().posture, 'act-now');
  f.advance(300_000);
  f.nhc(async () => new Response('', { status: 503 }));
  await loader(f.api, { update() { throw new Error('render fixture'); } }).loadTropicalCyclones();
  assert.equal(getStormPreparednessContext().tropicalCyclones.length, 0);
  assert.equal(getStormPreparednessSummary().posture, 'monitor');
}));

test('cyclone consumers: retained external text stays escaped and no-layer globe does not fetch', async () => contextFixture(async f => {
  f.nhc(async () => new Response(JSON.stringify({ activeStorms: [{ ...row, name: '<img src=x onerror=alert(1)>', movement: '<script>fixture</script>' }] })));
  await f.api.fetchTropicalCycloneSnapshot();
  f.advance(86_400_000);
  f.nhc(async () => new Response('', { status: 503 }));
  const snapshot = await f.api.fetchTropicalCycloneSnapshot();
  const view = panelFixture(f.api);
  view.panel.update(snapshot);
  assert.match(view.html(), /&lt;img/);
  assert.match(view.html(), /&lt;script&gt;fixture&lt;\/script&gt;/);
  assert.doesNotMatch(view.html(), /<img|<script/);
  const map = globe({ fetchTropicalCyclones() { assert.fail('no layer must not request data'); } });
  map.instance.layers.clear();
  await map.instance.loadTropicalCyclones();
}));
