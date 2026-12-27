import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import type { StoryData } from '../../services/story-data';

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
  // Leave rendering pending: dispatching share clicks must still be harmless.
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: () => 1, configurable: true });
  browser.open = (() => { effects.push('open'); return null; }) as typeof browser.open;
  const { openStoryModal, closeStoryModal } = await import('../StoryModal');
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
  return { browser, open: () => openStoryModal(data), effects, key };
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
