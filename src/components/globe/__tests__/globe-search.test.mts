import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { Cartesian3 } from 'cesium';
import { Window, type HTMLButtonElement, type HTMLInputElement } from 'happy-dom';
import { GlobeSearch } from '../../gods-vision/GlobeSearch.ts';

const dom = new Window();
Object.assign(globalThis, { window: dom, document: dom.document });
after(() => dom.happyDOM.abort());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function request(url: string) {
  const response = deferred<Response>();
  const body = deferred<unknown>();
  let reading = false;
  return {
    query: new URL(url).searchParams.get('q'), response, body,
    get reading() { return reading; },
    headers() {
      response.resolve({ ok: true, json() { reading = true; return body.promise; } } as Response);
    },
    respond(label: string) {
      body.resolve([{ lat: '0', lon: '1', display_name: label }]);
    },
  };
}

function mount(t: TestContext) {
  const requests: ReturnType<typeof request>[] = [];
  const flights: unknown[] = [];
  const tasks = new Map<number, { callback: () => void; at: number }>();
  let now = 0;
  let next = 0;
  t.mock.method(dom, 'setTimeout', (callback: () => void, delay: number) => {
    tasks.set(++next, { callback, at: now + delay });
    return next;
  });
  const cancel = (id: number) => tasks.delete(id);
  t.mock.method(globalThis, 'clearTimeout', cancel);
  t.mock.method(dom, 'clearTimeout', cancel);
  t.mock.method(globalThis, 'fetch', (url: string) => {
    const pending = request(url);
    requests.push(pending);
    return pending.response.promise;
  });
  const camera = { flyTo: (action: unknown) => flights.push(action) };
  const search = new GlobeSearch({ camera } as never, document.body);
  search.mount();
  t.after(() => search.destroy());
  return {
    search, requests, tasks, flights,
    input: () => dom.document.querySelector<HTMLInputElement>('.ge-search-input')!,
    result: () => dom.document.querySelector<HTMLButtonElement>('.ge-search-result-item')!,
    type(value: string) {
      const input = this.input();
      input.value = value;
      input.dispatchEvent(new dom.Event('input', { bubbles: true }));
    },
    escape() {
      const event = new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      this.input().dispatchEvent(event);
      return event;
    },
    advance(ms: number) {
      now += ms;
      for (const [id, task] of tasks) {
        if (task.at > now) continue;
        tasks.delete(id);
        task.callback();
      }
    },
    async render(label: string) {
      this.type('synthetic');
      this.advance(400);
      const current = requests[requests.length - 1]!;
      current.headers();
      current.respond(label);
      await settle();
      assert.equal(this.result()?.textContent, label);
    },
  };
}

test('live search debounces edits and flies to the selected result', async t => {
  const h = mount(t);
  h.type('first');
  h.advance(200);
  h.type(' synthetic ');
  h.advance(399);
  assert.equal(h.requests.length, 0);
  h.advance(1);
  assert.deepEqual(h.requests.map(call => call.query), ['synthetic']);
  h.requests[0]!.headers();
  h.requests[0]!.respond('Current');
  await settle();
  h.result().click();
  assert.deepEqual(h.flights, [{ destination: Cartesian3.fromDegrees(1, 0, 300_000), duration: 2 }]);
  assert.equal(h.input().value, '');
  assert.ok(h.result() === null);
});

test('globe location search has a persistent accessible name while typing', t => {
  const h = mount(t);
  h.type('synthetic');
  assert.equal(h.input().getAttribute('aria-label'), 'Search location');
});

test('keyboard selection returns to the cleared location field without scrolling', async t => {
  const h = mount(t);
  await h.render('Current');
  const input = h.input();
  const focus = t.mock.method(input, 'focus');
  const result = h.result();
  result.focus();
  result.dispatchEvent(new dom.MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.ok(dom.document.activeElement === input);
  assert.deepEqual(focus.mock.calls.map(call => call.arguments), [[{ preventScroll: true }]]);
  assert.equal(input.value, '');
  assert.ok(h.result() === null);
  assert.equal(h.flights.length, 1);
  assert.equal(h.tasks.size, 0);
});

test('pointer, unfocused and retired location results never redirect focus', async t => {
  const h = mount(t);
  const outside = dom.document.createElement('button');
  dom.document.body.append(outside);
  t.after(() => outside.remove());
  const focus = t.mock.method(h.input(), 'focus');
  await h.render('Pointer');
  const pointer = h.result();
  pointer.focus();
  pointer.dispatchEvent(new dom.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(h.flights.length, 1);
  assert.equal(focus.mock.callCount(), 0);
  await h.render('Current');
  outside.focus();
  pointer.click();
  assert.ok(dom.document.activeElement === outside);
  assert.equal(h.result().textContent, 'Current');
  assert.equal(h.flights.length, 1);
  h.result().click();
  assert.ok(dom.document.activeElement === outside);
  assert.equal(h.flights.length, 2);
  assert.equal(focus.mock.callCount(), 0);
});

test('Escape bubbles and cancels the current debounce even after a retired callback runs', t => {
  const h = mount(t);
  let escapes = 0;
  const observe = () => escapes++;
  dom.document.addEventListener('keydown', observe);
  t.after(() => dom.document.removeEventListener('keydown', observe));
  h.type('first');
  const retired = [...h.tasks.values()][0]!;
  h.type('second');
  h.advance(399);
  retired.callback();
  assert.equal(h.requests.length, 0);
  assert.equal(h.escape().defaultPrevented, false);
  assert.equal(escapes, 1);
  assert.equal(h.input().value, '');
  assert.equal(h.tasks.size, 0);
  h.advance(1);
  assert.equal(h.requests.length, 0);
});

test('an edit retires visible suggestions immediately and the next result remains selectable after blur', async t => {
  const h = mount(t);
  h.input().focus();
  await h.render('Old');
  const oldButton = h.result();
  h.type('next');
  assert.ok(h.result() === null);
  oldButton.click();
  assert.deepEqual(h.flights, []);
  assert.equal(h.input().value, 'next');
  const queued = [...h.tasks.values()][0]!;
  h.advance(400);
  const current = h.requests[1]!;
  current.headers();
  current.respond('Current');
  await settle();
  h.input().blur();
  const button = h.result();
  assert.equal(button.textContent, 'Current');
  button.click();
  button.click();
  assert.equal(h.flights.length, 1);
  assert.equal(h.input().value, '');
  assert.ok(h.result() === null);
  queued.callback();
  assert.equal(h.requests.length, 2, 'selection retires the query');
});

for (const stage of ['fetch', 'body'] as const) {
  for (const change of ['Escape', 'short text', 'new debounce', 'same text again', 'late failure']) {
    test(`${change} prevents an obsolete ${stage} from changing the current suggestions`, async t => {
      const h = mount(t);
      h.type('synthetic');
      h.advance(400);
      const old = h.requests[0]!;
      if (stage === 'body') {
        old.headers();
        await settle();
        assert.equal(old.reading, true);
      }
      if (change === 'Escape') h.escape();
      else if (change === 'short text') h.type(' x ');
      else h.type('replacement');

      const repeated = change === 'same text again' || change === 'late failure';
      if (repeated) await h.render('Current');
      else h.advance(399);
      if (change === 'late failure') {
        const pending = stage === 'fetch' ? old.response : old.body;
        pending.reject(new Error('Obsolete request'));
      } else {
        if (stage === 'fetch') old.headers();
        old.respond('Stale');
      }
      await settle();
      assert.equal(old.reading, stage === 'body');
      assert.equal(h.result()?.textContent, repeated ? 'Current' : undefined);
      h.advance(1);
      assert.equal(h.requests.length, repeated || change === 'new debounce' ? 2 : 1);
      assert.deepEqual(h.flights, []);
    });
  }
}

test('destroy at 399ms cancels the debounce and a retained callback cannot search after remount', t => {
  const h = mount(t);
  h.type('synthetic');
  h.advance(399);
  const queued = [...h.tasks.values()][0]!;
  assert.equal(h.requests.length, 0);
  h.search.destroy();
  h.search.destroy();
  assert.equal(h.tasks.size, 0);
  assert.equal(h.input(), null);
  h.search.mount();
  queued.callback();
  assert.equal(h.requests.length, 0);
});

test('retired input, Escape and result clicks cannot affect a new search', async t => {
  const h = mount(t);
  await h.render('Old');
  const oldInput = h.input();
  const oldButton = h.result();
  h.search.destroy();
  h.search.mount();
  await h.render('Current');
  oldInput.dispatchEvent(new dom.Event('input', { bubbles: true }));
  assert.equal(h.tasks.size, 0);
  oldInput.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  oldButton.click();
  assert.deepEqual(h.flights, []);
  assert.equal(h.input().value, 'synthetic');
  assert.equal(h.result()?.textContent, 'Current');
  h.input().dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.ok(h.result() === null);
  assert.equal(h.input().value, '');
});

for (const stage of ['fetch', 'body'] as const) {
  for (const outcome of ['success', 'failure']) {
    test(`retired ${stage} ${outcome} leaves same-query remount results intact`, async t => {
      const h = mount(t);
      h.type('synthetic');
      h.advance(400);
      const old = h.requests[0]!;
      if (stage === 'body') {
        old.headers();
        await settle();
        assert.equal(old.reading, true);
      }
      h.search.destroy();
      h.search.mount();
      await h.render('Current');
      assert.equal(h.requests.length, 2);
      if (outcome === 'success') {
        if (stage === 'fetch') old.headers();
        old.respond('Stale');
      } else {
        const pending = stage === 'fetch' ? old.response : old.body;
        pending.reject(new Error('Synthetic failure'));
      }
      await settle();
      if (stage === 'fetch') assert.equal(old.reading, false);
      assert.equal(h.result()?.textContent, 'Current');
      assert.deepEqual(h.flights, []);
    });
  }
}
