import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import type { StoryData } from '../../services/story-data';

const rendererModule = 'data:text/javascript,' + encodeURIComponent(`
  export const renderer = { run() { throw Error('Unexpected render'); } };
  export const renderStoryToCanvas = data => renderer.run(data);
`);
const { renderer } = await import(rendererModule);

async function storyFixture(t: TestContext) {
  const browser = new Window({ url: 'http://localhost:3000/' });
  const globals = ['window', 'document', 'navigator', 'requestAnimationFrame'] as const;
  const saved = globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const effects: string[] = [];
  Object.defineProperty(globalThis, 'window', { value: browser, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: browser.document, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: {
    share: async () => { effects.push('share'); },
    canShare: () => true,
    clipboard: { write: async () => { effects.push('image'); }, writeText: async () => { effects.push('link'); } },
  }, configurable: true });
  const frames: FrameRequestCallback[] = [];
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (callback: FrameRequestCallback) => frames.push(callback), configurable: true,
  });
  browser.open = (() => { effects.push('open'); return null; }) as typeof browser.open;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@/services/story-renderer' && context.parentURL?.endsWith('/StoryModal.ts')) {
        return { url: rendererModule, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  const { openStoryModal, closeStoryModal } = await import('../StoryModal').finally(() => hook.deregister());
  const data: StoryData = {
    countryCode: 'US', countryName: 'United States', cii: null, news: [], theater: null,
    markets: [], convergence: null,
    threats: { critical: 0, high: 0, medium: 0, categories: [] },
    signals: { protests: 0, militaryFlights: 0, militaryVessels: 0, outages: 0, gpsJammingHexes: 0 },
  };
  t.after(async () => {
    closeStoryModal();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await browser.happyDOM.abort();
  });
  function key(name: string, options: { shiftKey?: boolean; repeat?: boolean } = {}) {
    const event = new browser.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options });
    browser.document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const frame = () => frames.splice(0).forEach(callback => callback(0));
  return { browser, open: (story = data) => openStoryModal(story), effects, key, frame, data };
}

test('disabled story actions cannot open, share or copy, and local PNG save stays enabled', async t => {
  const { browser, open, effects } = await storyFixture(t);
  open();
  for (const selector of ['.story-whatsapp', '.story-twitter', '.story-linkedin', '.story-copy']) {
    const button = browser.document.querySelector(selector) as HTMLButtonElement;
    assert.equal(button.disabled, true, selector);
    button.dispatchEvent(new browser.Event('click'));
  }
  await Promise.resolve();
  assert.deepEqual(effects, []);
  assert.equal((browser.document.querySelector('.story-save') as HTMLButtonElement).disabled, false);
});

test('Story focuses Close and wraps Tab across enabled visible actions', async t => {
  const { open, key } = await storyFixture(t);
  open();
  const dialog = document.querySelector<HTMLElement>('.story-modal-overlay')!;
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.ok(dialog.getAttribute('aria-label'));
  const close = dialog.querySelector('.story-close-x')!;
  const save = dialog.querySelector('.story-save')!;
  const bar = dialog.querySelector<HTMLElement>('.story-share-bar')!;
  assert.ok(document.activeElement === close);
  assert.equal(bar.style.display, 'none');
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === close);
  assert.equal(key('Tab', { shiftKey: true }), true);
  assert.ok(document.activeElement === close);

  bar.style.display = 'flex';
  for (const shiftKey of [false, true]) {
    assert.equal(key('Tab', { shiftKey }), true);
    assert.ok(document.activeElement === save);
    assert.equal(key('Tab', { shiftKey }), true);
    assert.ok(document.activeElement === close);
  }
});

test('Story consumes held Escape and returns to its opener on a fresh press', async t => {
  const { open, key } = await storyFixture(t);
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  open();
  let leaked = 0;
  const onKey = () => leaked++;
  const owner = document;
  owner.addEventListener('keydown', onKey, true);
  t.after(() => owner.removeEventListener('keydown', onKey, true));
  assert.equal(key('Escape', { repeat: true }), true);
  assert.ok(document.querySelector('.story-modal-overlay'));
  assert.equal(key('Escape'), true);
  assert.equal(document.querySelector('.story-modal-overlay'), null);
  assert.ok(document.activeElement === opener);
  assert.equal(leaked, 0);
  assert.equal(key('Escape'), false);
  assert.equal(leaked, 1);
});

test('Story yields to the palette and falls back to Library search for a hidden opener', async t => {
  const { open, key } = await storyFixture(t);
  document.body.innerHTML = `
    <div class="library-overlay"><input class="library-search" type="search"></div>
    <div class="country-brief-overlay active"><button>Story</button></div>
    <div class="cmdk-v2-overlay" hidden><input></div>`;
  const country = document.querySelector<HTMLElement>('.country-brief-overlay')!;
  const palette = document.querySelector<HTMLElement>('.cmdk-v2-overlay')!;
  country.querySelector('button')!.focus();
  country.classList.remove('active');
  open();
  palette.hidden = false;
  const field = palette.querySelector('input')!;
  field.focus();
  assert.equal(key('Tab'), false);
  assert.equal(key('Escape'), false);
  assert.ok(document.activeElement === field);
  assert.ok(document.querySelector('.story-modal-overlay'));
  palette.hidden = true;
  assert.equal(key('Tab'), true);
  assert.ok(document.activeElement === document.querySelector('.story-close-x'));
  assert.equal(key('Escape'), true);
  assert.ok(document.activeElement === document.querySelector('.library-search'));
});

test('Story ignores held Enter on Close and permits fresh Enter and Space', async t => {
  const { open, key } = await storyFixture(t);
  const preview = document.createElement('button');
  document.body.append(preview);
  preview.focus();
  assert.equal(key('Enter'), false);
  open();
  const close = document.querySelector<HTMLButtonElement>('.story-close-x')!;
  assert.ok(document.activeElement === close);
  assert.equal(key('Enter', { repeat: true }), true);
  assert.ok(close.isConnected && document.activeElement === close);
  assert.equal(key('Enter'), false);
  assert.equal(key(' '), false);
  close.click();
  assert.ok(document.activeElement === preview);
});

async function deferredStory(t: TestContext) {
  const fixture = await storyFixture(t);
  const renders: Array<{ data: StoryData; resolve: (canvas: { toDataURL: () => string }) => void; reject: (error: Error) => void }> = [];
  t.mock.method(renderer, 'run', (data: StoryData) => new Promise((resolve, reject) => {
    renders.push({ data, resolve, reject });
  }));
  const encoded: number[] = [];
  const image = (index: number) => 'data:image/png;base64,' + btoa('synthetic-' + index);
  const finish = async (index: number, outcome: 'success' | 'rejection' = 'success') => {
    const render = renders[index]!;
    if (outcome === 'rejection') render.reject(new Error('Synthetic render failure'));
    else render.resolve({ toDataURL: () => { encoded.push(index); return image(index); } });
    await new Promise(resolve => setImmediate(resolve));
  };
  const current = () => document.querySelector<HTMLElement>('.story-modal-overlay')!;
  const ready = (index: number) => {
    const img = current().querySelector<HTMLImageElement>('.story-image')!;
    assert.equal(img.src, image(index));
    assert.equal(img.alt, renders[index]!.data.countryName + ' Intelligence Story');
    assert.equal(current().querySelector<HTMLElement>('.story-share-bar')!.style.display, 'flex');
  };
  return { ...fixture, renders, encoded, finish, current, ready };
}

test('Story skips obsolete frames before starting a render', async t => {
  const { open, frame, renders, data, finish, ready } = await deferredStory(t);
  open();
  const next = { ...data, countryCode: 'XB', countryName: 'Beta' };
  open(next);
  frame();
  assert.deepEqual(renders.map(render => render.data), [next]);
  await finish(0);
  ready(0);
});

for (const phase of ['pending', 'ready']) {
  for (const outcome of ['success', 'rejection'] as const) {
    test(`Story ignores late ${outcome} while an identical replacement is ${phase}`, async t => {
      const { open, frame, renders, encoded, finish, current, ready } = await deferredStory(t);
      open();
      frame();
      open();
      frame();
      assert.equal(renders.length, 2);
      assert.ok(renders[0]!.data === renders[1]!.data);
      if (phase === 'ready') {
        await finish(1);
        ready(1);
      }
      const replacement = current();
      const close = replacement.querySelector('.story-close-x');
      const before = replacement.innerHTML;
      await finish(0, outcome);
      assert.ok(current() === replacement && document.activeElement === close);
      assert.equal(replacement.innerHTML, before);
      assert.ok(!encoded.includes(0));
      if (phase === 'pending') await finish(1);
      ready(1);
    });
  }
}

test('Story does not encode a late canvas after closing', async t => {
  const { open, frame, current, finish, encoded } = await deferredStory(t);
  open();
  frame();
  current().querySelector<HTMLButtonElement>('.story-close-x')!.click();
  await finish(0);
  assert.equal(current(), null);
  assert.deepEqual(encoded, []);
});

for (const action of ['Close', 'Save']) {
  test(`detached Story ${action} cannot act on a replacement`, async t => {
    const { browser, open, frame, current, finish, ready, effects } = await deferredStory(t);
    const download = t.mock.method(browser.HTMLAnchorElement.prototype, 'click', () => {});
    open();
    frame();
    await finish(0);
    const old = current().querySelector<HTMLButtonElement>(action === 'Close' ? '.story-close-x' : '.story-save')!;
    open();
    frame();
    await finish(1);
    const replacement = current();
    assert.ok(!old.isConnected);
    old.click();
    assert.equal(download.mock.callCount(), 0);
    assert.deepEqual(effects, []);
    assert.ok(current() === replacement && document.activeElement === replacement.querySelector('.story-close-x'));
    ready(1);
  });
}

test('Story displays a current render failure with actions hidden', async t => {
  const { open, frame, current, finish } = await deferredStory(t);
  open();
  frame();
  await finish(0, 'rejection');
  assert.ok(current().querySelector('.story-error')?.textContent);
  assert.equal(current().querySelector<HTMLElement>('.story-share-bar')!.style.display, 'none');
  assert.ok(document.activeElement === current().querySelector('.story-close-x'));
});
