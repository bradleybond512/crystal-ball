import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { trackGlobeReadiness } from '../globe/globe-readiness-timing';

function event<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    addEventListener(listener: (value: T) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    raise(value: T) { for (const listener of [...listeners]) listener(value); },
    get size() { return listeners.size; },
  };
}

test('records first render and render after observed imagery queue drains once', () => {
  const postRender = event<void>();
  const tileLoadProgressEvent = event<number>();
  const records: unknown[] = [];
  let now = 100;
  let providerPath = 'ion';
  const dispose = trackGlobeReadiness(
    { postRender, globe: { tileLoadProgressEvent } },
    90,
    () => now,
    () => providerPath,
    record => { records.push(record); },
  );

  postRender.raise();
  tileLoadProgressEvent.raise(3);
  now = 135;
  postRender.raise();
  tileLoadProgressEvent.raise(0);
  providerPath = 'arcgis';
  tileLoadProgressEvent.raise(2);
  tileLoadProgressEvent.raise(0);
  now = 180;
  postRender.raise();
  now = 220;
  postRender.raise();
  tileLoadProgressEvent.raise(0);

  assert.deepEqual(records, [
    { milestone: 'first-render', elapsedMs: 10, providerPath: 'ion' },
    { milestone: 'tiles-ready', elapsedMs: 90, providerPath: 'arcgis' },
  ]);
  assert.equal(postRender.size, 0);
  assert.equal(tileLoadProgressEvent.size, 0);
  dispose();
  assert.equal(records.length, 2);
});

test('reports unavailable tile milestone when no positive queue was observed', () => {
  const postRender = event<void>();
  const tileLoadProgressEvent = event<number>();
  const records: unknown[] = [];
  const dispose = trackGlobeReadiness(
    { postRender, globe: { tileLoadProgressEvent } },
    10,
    () => 30,
    () => 'arcgis',
    record => { records.push(record); },
  );
  tileLoadProgressEvent.raise(0);
  postRender.raise();
  dispose();
  dispose();
  postRender.raise();
  assert.deepEqual(records, [
    { milestone: 'first-render', elapsedMs: 20, providerPath: 'arcgis' },
    { milestone: 'tiles-unavailable', reason: 'queue-not-observed', providerPath: 'arcgis' },
  ]);
  assert.equal(postRender.size, 0);
  assert.equal(tileLoadProgressEvent.size, 0);
});

test('does not report ready when imagery queue never drains', () => {
  const postRender = event<void>();
  const tileLoadProgressEvent = event<number>();
  const records: unknown[] = [];
  const dispose = trackGlobeReadiness(
    { postRender, globe: { tileLoadProgressEvent } },
    0,
    () => 50,
    () => 'ion',
    record => { records.push(record); },
  );
  tileLoadProgressEvent.raise(2);
  postRender.raise();
  dispose();
  assert.deepEqual(records, [
    { milestone: 'first-render', elapsedMs: 50, providerPath: 'ion' },
    { milestone: 'tiles-unavailable', reason: 'queue-not-drained', providerPath: 'ion' },
  ]);
});

test('ignores tile queue activity before an imagery provider is selected', () => {
  const postRender = event<void>();
  const tileLoadProgressEvent = event<number>();
  const records: unknown[] = [];
  let providerPath = 'pending';
  const dispose = trackGlobeReadiness(
    { postRender, globe: { tileLoadProgressEvent } },
    0,
    () => 25,
    () => providerPath,
    record => { records.push(record); },
  );
  tileLoadProgressEvent.raise(2);
  tileLoadProgressEvent.raise(0);
  postRender.raise();
  providerPath = 'ion';
  postRender.raise();
  dispose();
  assert.deepEqual(records, [
    { milestone: 'first-render', elapsedMs: 25, providerPath: 'pending' },
    { milestone: 'tiles-unavailable', reason: 'queue-not-observed', providerPath: 'ion' },
  ]);
});

test('does not treat Ion queue completion as ArcGIS fallback readiness', () => {
  const postRender = event<void>();
  const tileLoadProgressEvent = event<number>();
  const records: unknown[] = [];
  let now = 10;
  let providerPath = 'ion';
  const dispose = trackGlobeReadiness(
    { postRender, globe: { tileLoadProgressEvent } },
    0,
    () => now,
    () => providerPath,
    record => { records.push(record); },
  );
  postRender.raise();
  tileLoadProgressEvent.raise(2);
  providerPath = 'arcgis';
  tileLoadProgressEvent.raise(0);
  now = 25;
  postRender.raise();
  assert.deepEqual(records, [{ milestone: 'first-render', elapsedMs: 10, providerPath: 'ion' }]);

  tileLoadProgressEvent.raise(3);
  tileLoadProgressEvent.raise(0);
  now = 40;
  postRender.raise();
  assert.deepEqual(records, [
    { milestone: 'first-render', elapsedMs: 10, providerPath: 'ion' },
    { milestone: 'tiles-ready', elapsedMs: 40, providerPath: 'arcgis' },
  ]);
  dispose();
});

test('native globe wires entry start and releases readiness listeners on teardown', () => {
  const globe = readFileSync(new URL('../CesiumGlobe.ts', import.meta.url), 'utf8');
  const view = readFileSync(new URL('../GodsVisionView.ts', import.meta.url), 'utf8');
  assert.match(view, /entryStartedMs:\s*startMs/);
  assert.match(globe, /this\.readinessCleanup\s*=\s*trackGlobeReadiness\(/);
  assert.match(globe, /providerReady = true;\s*if \(!this\.fallbackAdded\) this\.imageryPath = 'ion'/);
  assert.match(globe, /addImageryProvider\(satImagery\);\s*this\.imageryPath = 'arcgis'/);
  assert.match(globe, /destroy\(\): void\s*\{\s*this\.readinessCleanup\?\.\(\)/);
});
