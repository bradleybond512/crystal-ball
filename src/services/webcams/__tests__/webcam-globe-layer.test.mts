import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';

import { CustomDataSource, DataSourceCollection, Entity, JulianDate } from 'cesium';
import { Window } from 'happy-dom';
import { configureWebcamCluster, GlobeWebcamLayer } from '../webcam-globe-layer.ts';
import { resolveWebcamPick } from '../webcam-pick.ts';
import type { WebcamFeed } from '../webcam-types.ts';

test('visible Cesium cluster point carries the entities used by click routing', () => {
  const entities = [new Entity({ id: 'cam-a' }), new Entity({ id: 'cam-b' })];
  const point: { id?: unknown } & Record<string, unknown> = {};
  const cluster = { billboard: {}, label: {}, point };

  configureWebcamCluster(entities, cluster as never);

  assert.equal(point.id, entities);
  assert.equal(resolveWebcamPick(point.id, new Map())?.kind, 'cluster');
});

test('GlobeWebcamLayer wires cluster presentation and picked ids into click routing', () => {
  const source = readFileSync(new URL('../webcam-globe-layer.ts', import.meta.url), 'utf8');
  assert.match(source, /clusterEvent\.addEventListener\(configureWebcamCluster\)/);
  assert.match(source, /resolveWebcamPick\(entityId, this\.feedById\)/);
});

const feed = (name: string): WebcamFeed => ({
  id: 'fixture', name, category: 'traffic', source: 'TFL', lat: 0, lon: 0, snapshotUrl: '', refreshIntervalSec: 60, metadata: {},
});

function fixture(t: TestContext, fetchFeeds: () => Promise<WebcamFeed[]>) {
  const dom = new Window({ settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true } });
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = new Map(['window', 'document', 'CustomEvent'].map(key => [key, Object.getOwnPropertyDescriptor(scope, key)]));
  Object.assign(scope, { window: dom, document: dom.document, CustomEvent: dom.CustomEvent });
  const canvas = dom.document.createElement('canvas');
  dom.document.body.append(canvas);
  const dataSources = new DataSourceCollection();
  const selected: string[] = [];
  dom.addEventListener('webcam:select', e => selected.push((e as unknown as CustomEvent).detail.feed.name));
  const scene = { canvas, pick: t.mock.fn(() => ({ id: { id: 'fixture' } })) };
  const layer = new GlobeWebcamLayer({ scene, dataSources } as never, { fetchFeeds });
  const click = () => {
    canvas.dispatchEvent(new dom.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    canvas.dispatchEvent(new dom.MouseEvent('mouseup', { bubbles: true, button: 0 }));
  };
  t.after(async () => {
    layer.destroy();
    if (!dataSources.isDestroyed()) dataSources.destroy();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(scope, key, descriptor);
      else delete scope[key];
    }
    await dom.happyDOM.close();
  });
  return { layer, dataSources, selected, click, pick: scene.pick.mock };
}

test('immediate teardown retires a pending Cesium add, preserving other sources', async t => {
  let calls = 0;
  const { layer, dataSources } = fixture(t, async () => { calls++; return []; });
  const shared = await dataSources.add(new CustomDataSource('unrelated'));
  const mounting = layer.mount();
  layer.destroy();
  await mounting;
  assert.equal(calls, 0);
  assert.equal(dataSources.length, 1);
  assert.equal(dataSources.get(0), shared);
});

test('the viewer can destroy the collection before a pending add settles', async t => {
  const { layer, dataSources } = fixture(t, async () => assert.fail('retired mount fetched'));
  const mounting = layer.mount();
  layer.destroy();
  dataSources.destroy();
  await mounting;
});

test('destroy and remount before add completes leaves one layer and one working handler', async t => {
  let calls = 0;
  const { layer, dataSources, click, selected, pick } = fixture(t, async () => { calls++; return [feed('current')]; });
  const first = layer.mount();
  layer.destroy();
  await Promise.all([first, layer.mount()]);
  assert.equal(dataSources.length, 1);
  assert.equal(calls, 1);
  const pins = dataSources.get(0);
  assert.equal(pins.clustering.enabled, true);
  assert.equal(pins.clustering.clusterEvent.numberOfListeners, 1);
  click();
  assert.deepEqual(selected, ['current']);
  assert.equal(pick.callCount(), 1);
  layer.destroy();
  click();
  assert.equal(pick.callCount(), 1);
  assert.deepEqual(selected, ['current']);
  assert.equal(dataSources.length, 0);
});

for (const outcome of ['success', 'failure'] as const) {
  test('destroy while feed request is pending discards retired ' + outcome, async t => {
    const pending = Promise.withResolvers<WebcamFeed[]>();
    const started = Promise.withResolvers<void>();
    const { layer, dataSources } = fixture(t, () => { started.resolve(); return pending.promise; });
    const mounting = layer.mount();
    await started.promise;
    const pins = dataSources.get(0);
    layer.destroy();
    if (outcome === 'failure') pending.reject(new Error('retired'));
    else pending.resolve([feed('retired')]);
    await mounting;
    assert.equal(dataSources.length, 0);
    assert.equal(pins.entities.values.length, 0);
  });
}

for (const stale of ['empty data', 'older labels', 'failure'] as const) {
  test(`retired refresh cannot overwrite replacement pins or routing with ${stale}`, async t => {
    const pending = Promise.withResolvers<WebcamFeed[]>();
    let calls = 0;
    const { layer, dataSources, click, selected } = fixture(t, async () => {
      calls++;
      if (calls === 2) return pending.promise;
      return [feed(calls === 1 ? 'first' : 'current')];
    });
    await layer.mount();
    const refreshing = layer.refresh();
    layer.destroy();
    await layer.mount();
    const pins = dataSources.get(0);
    const current = pins.entities.getById('fixture');
    assert.match(current?.description?.getValue(JulianDate.now()), /current/);
    if (stale === 'failure') pending.reject(new Error('retired'));
    else pending.resolve(stale === 'empty data' ? [] : [feed('retired')]);
    await refreshing;
    click();
    assert.deepEqual(selected, ['current']);
    assert.equal(pins.entities.getById('fixture'), current);
    assert.equal(dataSources.length, 1);
  });
}

test('active layer preserves the original feed error', async t => {
  const failure = new Error('active');
  const { layer } = fixture(t, async () => { throw failure; });
  await assert.rejects(layer.mount(), failure);
});
