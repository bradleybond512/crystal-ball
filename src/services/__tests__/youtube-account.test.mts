import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test, { type TestContext } from 'node:test';
import { initYouTubeAccountListeners } from '../youtube-account.ts';

function fixture(t: TestContext) {
  // Dispatch synchronously so storage errors are observable by the test.
  const events = new EventEmitter();
  const document = { addEventListener: events.on.bind(events), removeEventListener: events.off.bind(events) };
  const log: string[] = [];
  let blocked = false;
  const storage = {
    setItem(key: string, value: string) {
      log.push(`${key}=${value}`);
      if (blocked) throw new Error('Storage unavailable');
    },
  };
  for (const [key, value] of Object.entries({ document, localStorage: storage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return {
    notify: () => { log.push('notify'); },
    emit(direction: 'in' | 'out', denyStorage = false) {
      blocked = denyStorage;
      const dispatch = () => events.emit(`wm:youtube-signed-${direction}`, new Event(`wm:youtube-signed-${direction}`));
      if (blocked) assert.throws(dispatch, /Storage unavailable/);
      else dispatch();
      return log.splice(0);
    },
  };
}

test('YouTube account events write once before notifying independently owned subscriptions', t => {
  const { notify, emit } = fixture(t);
  const first = initYouTubeAccountListeners(notify);
  const second = initYouTubeAccountListeners(notify);
  assert.deepEqual(emit('in'), ['wm-youtube-connected=true', 'notify', 'notify']);
  first();
  first();
  assert.deepEqual(emit('out'), ['wm-youtube-connected=false', 'notify']);
  second();
  assert.deepEqual(emit('in'), ['wm-youtube-connected=true']);
  assert.deepEqual(emit('out'), ['wm-youtube-connected=false']);
});

test('YouTube account events skip notifications after a failed write and recover on the next event', t => {
  const { notify, emit } = fixture(t);
  const unsubscribe = initYouTubeAccountListeners(notify);
  assert.deepEqual(emit('in', true), ['wm-youtube-connected=true']);
  assert.deepEqual(emit('in'), ['wm-youtube-connected=true', 'notify']);
  assert.deepEqual(emit('out', true), ['wm-youtube-connected=false']);
  assert.deepEqual(emit('out'), ['wm-youtube-connected=false', 'notify']);
  unsubscribe();
});
