import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { Window } from 'happy-dom';

const entry = new URL('../lazy-library.ts', import.meta.url);
assert.ok(existsSync(entry), 'the catalog must have an explicit lazy-loading controller');
const { LazyLibrary } = await import('../lazy-library.ts');

function fixture(t: Parameters<Parameters<typeof test>[1]>[0]) {
  const win = new Window({ url: 'http://127.0.0.1/' });
  const document = win.document as unknown as Document;
  const launcher = document.createElement('button');
  const other = document.createElement('button');
  document.body.append(launcher, other);
  launcher.focus();
  const state = { loads: 0, mounts: 0, toggles: 0, destroys: 0, failures: 0, pending: [] as boolean[] };
  let resolve!: (factory: () => { toggle(): void; destroy(): void }) => void;
  let reject!: (error: Error) => void;
  const load = () => {
    state.loads++;
    return new Promise<() => { toggle(): void; destroy(): void }>((ok, fail) => { resolve = ok; reject = fail; });
  };
  const factory = () => {
    state.mounts++;
    return { toggle: () => { state.toggles++; }, destroy: () => { state.destroys++; } };
  };
  const library = new LazyLibrary(document, load, value => state.pending.push(value), () => state.failures++);
  t.after(() => { library.destroy(); return win.happyDOM.abort(); });
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
  return { library, document, win, launcher, other, state, finish: () => resolve(factory), fail: () => reject(new Error('fixture failure')), flush };
}

test('catalog is not loaded at startup; first explicit activation loads/mounts once and subsequent toggles stay synchronous', async t => {
  const f = fixture(t);
  assert.equal(f.state.loads, 0);
  f.library.toggle(); await f.flush();
  assert.equal(f.state.loads, 1);
  assert.deepEqual(f.state.pending, [true]);
  assert.equal(f.state.mounts, 0);
  f.finish(); await f.flush();
  assert.deepEqual(f.state.pending, [true, false]);
  assert.equal(f.state.mounts, 1);
  assert.equal(f.state.toggles, 1);
  f.library.toggle(); f.library.toggle();
  assert.equal(f.state.toggles, 3);
  assert.equal(f.state.loads, 1);
});

test('double toggle while loading cancels opening and the resolved factory is reused only on a new request', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush(); f.library.toggle();
  assert.deepEqual(f.state.pending, [true, false]);
  f.finish(); await f.flush();
  assert.equal(f.state.mounts, 0);
  f.library.toggle();
  assert.equal(f.state.mounts, 1);
  assert.equal(f.state.toggles, 1);
  assert.equal(f.state.loads, 1);
});

test('Escape during loading consumes the fresh press without opening Library later; repeated Escape does not cancel', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush();
  const repeated = new f.win.KeyboardEvent('keydown', { key:'Escape', repeat:true, bubbles:true, cancelable:true });
  f.document.dispatchEvent(repeated as unknown as Event);
  assert.equal(repeated.defaultPrevented, true);
  assert.deepEqual(f.state.pending, [true]);
  const escape = new f.win.KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true });
  f.document.dispatchEvent(escape as unknown as Event);
  assert.equal(escape.defaultPrevented, true);
  f.finish(); await f.flush();
  assert.equal(f.state.mounts, 0);
  assert.deepEqual(f.state.pending, [true, false]);
});

test('focus moved while loading suppresses a stale opening and does not consume the new owner Escape', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush(); f.other.focus();
  const escape = new f.win.KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true });
  f.document.dispatchEvent(escape as unknown as Event);
  assert.equal(escape.defaultPrevented, false);
  f.finish(); await f.flush();
  assert.equal(f.state.mounts, 0);
  assert.equal(f.document.activeElement, f.other);
});

test('load failure clears pending state, reports once and permits explicit retry; teardown invalidates late completion', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush(); f.fail(); await f.flush();
  assert.equal(f.state.failures, 1);
  assert.deepEqual(f.state.pending, [true, false]);
  f.library.toggle(); await f.flush(); assert.equal(f.state.loads, 2);
  f.library.destroy(); f.finish(); await f.flush();
  assert.equal(f.state.mounts, 0);
  assert.equal(f.state.failures, 1);
  assert.deepEqual(f.state.pending, [true, false, true, false]);
});

test('panel-layout only imports the catalog presentation on a deliberate toggle path', () => {
  const src = readFileSync(new URL('../panel-layout.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /import\s*\{\s*LibraryOverlay\s*\}\s*from/);
  assert.match(src, /new LazyLibrary\(document,[\s\S]*?import\('@\/components\/LibraryOverlay'\)/);
  assert.match(src, /cb:toggle-library/);
  assert.match(src, /libraryOverlay\?\.destroy\(\)/);
});

test('third activation during one import opens exactly once using the latest launcher', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush(); f.library.toggle(); f.other.focus(); f.library.toggle();
  f.finish(); await f.flush();
  assert.equal(f.state.loads, 1);
  assert.equal(f.state.mounts, 1);
  assert.equal(f.state.toggles, 1);
  assert.deepEqual(f.state.pending, [true, false, true, false]);
  f.library.destroy(); f.library.destroy();
  assert.equal(f.state.destroys, 1);
});

test('changed focus without Escape blocks a late mount and allows a deliberate next open', async t => {
  const f = fixture(t);
  f.library.toggle(); await f.flush(); f.other.focus(); f.finish(); await f.flush();
  assert.equal(f.state.mounts, 0);
  assert.equal(f.state.failures, 0);
  assert.equal(f.document.activeElement, f.other);
  f.library.toggle();
  assert.equal(f.state.mounts, 1);
  assert.equal(f.state.loads, 1);
});
