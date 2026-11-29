import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { createLoaderWorker, parseWithWorker } from '@loaders.gl/loader-utils';
import { getWorkerURL, WorkerFarm } from '@loaders.gl/worker-utils';

const loader = { id: 'fixture', name: 'Fixture', module: 'fixture', version: '4.5.2', worker: true, workerFile: 'shared-worker.js', options: {} };
const loaderUtilsUrl = import.meta.resolve('@loaders.gl/loader-utils');
const workerUtilsUrl = import.meta.resolve('@loaders.gl/worker-utils');

function isolatedWorker(t, code) {
  const worker = new Worker(code, { eval: true });
  t.after(() => worker.terminate());
  return worker;
}

async function message(worker, payload) {
  const received = once(worker, 'message', { signal: AbortSignal.timeout(5000) });
  if (payload) worker.postMessage(payload);
  return (await received)[0];
}

async function parserWorker(t, select) {
  const worker = isolatedWorker(t, `
    const { parentPort } = require('node:worker_threads');
    (async () => {
      const { createLoaderWorker } = await import(${JSON.stringify(loaderUtilsUrl)});
      const makeLoader = id => ({ id, name: id, options: { modules: { keep: 'default-module', replace: 'default-url' } },
        parseSync(input, options, context, selected) {
          if (options.fail) throw new Error('fixture parser failure');
          return { id: selected.id, bytes: [...new Uint8Array(input)], modules: options.modules,
            core: options.core, contextMarker: context.marker };
        } });
      const fallback = makeLoader('fallback');
      const alternate = makeLoader('alternate');
      await createLoaderWorker(fallback, ${select ? "options => options.route === 'alternate' ? alternate : fallback" : 'undefined'});
      parentPort.postMessage('ready');
    })().catch(error => { throw error; });
  `);
  assert.equal(await message(worker), 'ready');
  return worker;
}

test('createLoaderWorker retains the default parser and forces nested worker use off', async t => {
  assert.equal(typeof createLoaderWorker, 'function');
  const worker = await parserWorker(t, false);
  const reply = await message(worker, { type: 'process', payload: { input: new Uint8Array([7, 9]).buffer,
    options: { core: { worker: true, marker: 'preserve' } }, context: { marker: 'context' } } });
  assert.equal(reply.type, 'done');
  assert.deepEqual(reply.payload.result, { id: 'fallback', bytes: [7, 9],
    modules: { keep: 'default-module', replace: 'default-url' }, core: { worker: false, marker: 'preserve' }, contextMarker: 'context' });
});

test('createLoaderWorker selects per request and only string module values override defaults', async t => {
  const worker = await parserWorker(t, true);
  for (const route of ['alternate', 'fallback']) {
    const reply = await message(worker, { type: 'process', payload: { input: new ArrayBuffer(0), options: {
      route, modules: { keep: { serializedRuntime: true }, replace: 'https://fixture.invalid/module.js',
        extra: 'extra-module', number: 3, boolean: true, nil: null, array: [] },
    } } });
    assert.equal(reply.type, 'done');
    assert.equal(reply.payload.result.id, route);
    assert.deepEqual(reply.payload.result.modules, { keep: 'default-module', replace: 'https://fixture.invalid/module.js', extra: 'extra-module' });
  }
});

test('worker parser failure emits an error and the next request still succeeds with missing options', async t => {
  const worker = await parserWorker(t, true);
  const failed = await message(worker, { type: 'process', payload: { input: new ArrayBuffer(0), options: { fail: true } } });
  assert.equal(failed.type, 'error');
  assert.equal(failed.payload.error, 'fixture parser failure');
  const recovered = await message(worker, { type: 'process', payload: { input: new ArrayBuffer(0) } });
  assert.equal(recovered.type, 'done');
  assert.equal(recovered.payload.result.id, 'fallback');
  assert.deepEqual(recovered.payload.result.modules, { keep: 'default-module', replace: 'default-url' });
});

test('parseWithWorker handles absent options and transports a cloned loader identity', async t => {
  const sent = [];
  t.mock.method(WorkerFarm, 'getWorkerFarm', () => ({ getWorkerPool: () => ({
    startJob: async () => ({ postMessage: (type, payload) => sent.push({ type, payload }), result: Promise.resolve({ result: 'parsed' }) }),
  }) }));
  const input = new ArrayBuffer(2);
  const configured = { modules: { decoder: 'fixture-url' }, core: { marker: true }, callback() {} };
  for (const options of [undefined, configured]) {
    const result = await parseWithWorker(loader, input, options, undefined, () => {});
    assert.equal(result, 'parsed');
    const request = sent.at(-1);
    assert.equal(request.type, 'process');
    assert.equal(request.payload.input, input);
    assert.equal(request.payload.options._workerLoaderId, loader.id);
    assert.equal(request.payload.options.callback, undefined);
    assert.deepEqual(request.payload.context, {});
  }
  assert.deepEqual(sent.at(-1).payload.options.modules, configured.modules);
  assert.notEqual(sent.at(-1).payload.options.modules, configured.modules);
  assert.ok(!Object.hasOwn(configured, '_workerLoaderId'));
});

test('worker URLs preserve Node defaults and honor browser filenames and explicit overrides', async t => {
  assert.equal(getWorkerURL(loader), 'https://unpkg.com/@loaders.gl/fixture@4.5.2/dist/fixture-worker-node.js');
  assert.equal(getWorkerURL(loader, { fixture: { workerUrl: 'local-worker.js' } }), 'local-worker.js');
  const worker = isolatedWorker(t, `
    const { parentPort } = require('node:worker_threads');
    process.browser = true;
    (async () => {
      const { getWorkerURL } = await import(${JSON.stringify(workerUtilsUrl)});
      const loader = ${JSON.stringify(loader)};
      parentPort.postMessage([
        getWorkerURL(loader),
        getWorkerURL({ ...loader, workerFile: undefined }),
        getWorkerURL(loader, { fixture: { workerUrl: 'explicit-worker.js' } }),
        getWorkerURL(loader, { core: { _workerType: 'test' } })
      ]);
    })().catch(error => { throw error; });
  `);
  assert.deepEqual(await message(worker), [
    'https://unpkg.com/@loaders.gl/fixture@4.5.2/dist/shared-worker.js',
    'https://unpkg.com/@loaders.gl/fixture@4.5.2/dist/fixture-worker.js',
    'explicit-worker.js', 'modules/fixture/dist/shared-worker.js',
  ]);
});
