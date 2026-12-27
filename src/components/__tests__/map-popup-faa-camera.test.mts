import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import '../../../tests/panels/register-hook.mjs';

const happyWindow = new Window({ url: 'http://127.0.0.1/' });
const globals = globalThis as unknown as Record<string, unknown>;
Object.assign(globals, {
  window: happyWindow,
  document: happyWindow.document,
  HTMLElement: happyWindow.HTMLElement,
  Element: happyWindow.Element,
  Node: happyWindow.Node,
  Event: happyWindow.Event,
  KeyboardEvent: happyWindow.KeyboardEvent,
  CustomEvent: happyWindow.CustomEvent,
  localStorage: happyWindow.localStorage,
  sessionStorage: happyWindow.sessionStorage,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});
Object.defineProperty(globalThis, 'navigator', { value: happyWindow.navigator, configurable: true });
Object.defineProperty(globalThis, 'location', { value: happyWindow.location, configurable: true });
globals.getComputedStyle = happyWindow.getComputedStyle.bind(happyWindow);
globals.matchMedia = happyWindow.matchMedia.bind(happyWindow);

const { MapPopup } = await import('../MapPopup.ts');

const CAMERA = {
  id: 'faa-11526',
  name: 'Yampa Valley Regional - Camera 4',
  lat: 40.4812,
  lon: -107.2177,
  state: 'CO',
  category: 'remote',
  imageUrl: '/api/faa-camera-image?cameraId=11526',
  isOnline: true,
  lastUpdated: '2026-08-09T00:00:00.000Z',
  alertProximityMi: null,
  alertLabel: null,
  relevanceScore: 30,
  aiConditions: null,
};

function mountPopup(): InstanceType<typeof MapPopup> {
  document.body.replaceChildren();
  const container = document.createElement('div');
  document.body.append(container);
  return new MapPopup(container);
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test('FAA map popup resolves the API pointer before loading the camera image', async () => {
  const originalFetch = globalThis.fetch;
  const resolvedUrl = 'https://images.wcams-static.faa.gov/11526/current.jpg';
  const requests: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ imageUrl: resolvedUrl, frames: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const popup = mountPopup();
    popup.show({ type: 'faaCamera', data: CAMERA, x: 100, y: 100 });

    const image = document.querySelector<HTMLImageElement>('[data-faa-camera-image]');
    assert.ok(image, 'camera popup should mount an image element');
    assert.equal(image.getAttribute('src'), null, 'the JSON resolver pointer must never become img.src');
    assert.equal(image.loading, 'eager', 'a hidden popup image must not be deferred by lazy loading');

    await settle();

    assert.equal(requests.length, 1);
    assert.match(requests[0] ?? '', /\/api\/faa-camera-image\?cameraId=11526$/);
    assert.equal(image.src, resolvedUrl);
    assert.equal(image.hidden, true, 'loading state should remain until image bytes arrive');

    image.dispatchEvent(new Event('load'));

    assert.equal(image.hidden, false);
    assert.equal(document.querySelector('[data-faa-camera-status]'), null);
    popup.hide();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('FAA map popup exposes dedicated viewer structure for constrained layout', () => {
  const popup = mountPopup();
  popup.show({
    type: 'faaCamera',
    data: { ...CAMERA, imageUrl: 'https://images.wcams-static.faa.gov/11526/current.jpg' },
    x: 100,
    y: 100,
  });

  assert.ok(document.querySelector('.map-popup.map-popup-faa-camera'));
  assert.ok(document.querySelector('.popup-header.faa-camera-popup-header'));
  assert.ok(document.querySelector('.popup-body.faa-camera-popup-body'));
  assert.ok(document.querySelector('.faa-camera-frame'));
  assert.ok(document.querySelector('.faa-camera-frame-image'));
  const body = document.querySelector<HTMLElement>('.faa-camera-popup-body');
  assert.equal(body?.getAttribute('tabindex'), '0');
  assert.equal(body?.getAttribute('role'), 'region');
  assert.equal(body?.getAttribute('aria-label'), CAMERA.name);
  const close = document.querySelector<HTMLButtonElement>('.faa-camera-popup-header .popup-close');
  assert.equal(close?.type, 'button');
  assert.equal(close?.getAttribute('aria-label'), 'common.close');
  assert.equal(document.querySelector('time.faa-camera-updated')?.getAttribute('datetime'), CAMERA.lastUpdated);
  popup.hide();
});

test('FAA map popup replaces a failed image load with an unavailable state', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    imageUrl: 'https://images.wcams-static.faa.gov/missing.jpg',
  }), { status: 200 })) as typeof fetch;

  try {
    const popup = mountPopup();
    popup.show({ type: 'faaCamera', data: CAMERA, x: 100, y: 100 });
    await settle();

    const image = document.querySelector<HTMLImageElement>('[data-faa-camera-image]');
    const status = document.querySelector<HTMLElement>('[data-faa-camera-status]');
    assert.ok(image);
    assert.ok(status);
    image.dispatchEvent(new Event('error'));

    assert.equal(document.querySelector('[data-faa-camera-image]'), null);
    assert.equal(status.isConnected, true);
    assert.equal(status.textContent, 'common.noDataAvailable');
    popup.hide();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('closing an FAA map popup aborts an in-flight frame resolve', async () => {
  const originalFetch = globalThis.fetch;
  let requestSignal: AbortSignal | undefined;
  globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
    requestSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true });
    });
  }) as typeof fetch;

  try {
    const popup = mountPopup();
    popup.show({ type: 'faaCamera', data: CAMERA, x: 100, y: 100 });
    await settle();

    assert.ok(requestSignal, 'camera popup should begin resolving its frame');
    popup.hide();

    assert.equal(requestSignal.aborted, true);
    assert.equal(document.querySelector('.map-popup'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


function withoutNetwork(operation: () => void): void {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    operation();
    assert.equal(requests, 0, 'focus-only viewer tests must never request a camera frame');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('the explicit feature viewer is elevated, receives keyboard focus and restores its connected invoker', () => withoutNetwork(() => {
  const popup = mountPopup();
  const entry = document.createElement('button');
  entry.className = 'map-feature-list-entry';
  document.body.append(entry);
  entry.focus();
  popup.show({ type: 'faaCamera', data: { ...CAMERA, imageUrl: '' }, x: 100, y: 100, fromFeatureList: true });

  const viewer = document.querySelector('.map-popup.map-popup-from-features');
  const close = viewer?.querySelector<HTMLButtonElement>('.popup-close');
  assert.ok(viewer, 'only the explicit feature route carries the elevated popup class');
  assert.ok(close);
  assert.ok(document.activeElement === close, 'keyboard focus enters the viewer');
  close.click();
  assert.equal(document.querySelector('.map-popup'), null);
  assert.ok(document.activeElement === entry, 'closing returns to the connected feature entry');
}));

test('the default popup keeps its original focus and layer behavior', () => withoutNetwork(() => {
  const popup = mountPopup();
  const entry = document.createElement('button');
  document.body.append(entry);
  entry.focus();
  popup.show({ type: 'faaCamera', data: { ...CAMERA, imageUrl: '' }, x: 100, y: 100 });
  assert.equal(document.querySelector('.map-popup-from-features'), null);
  assert.ok(document.activeElement === entry, 'ordinary popups do not take focus');
  const close = document.querySelector<HTMLButtonElement>('.popup-close');
  assert.ok(close);
  close.focus();
  popup.hide();
  assert.ok(document.activeElement === document.body, 'ordinary popup close has no new focus restoration');
}));

test('feature viewer close does not take focus back from another control or restore a disconnected invoker', () => withoutNetwork(() => {
  const popup = mountPopup();
  const entry = document.createElement('button');
  const other = document.createElement('input');
  document.body.append(entry, other);
  entry.focus();
  popup.show({ type: 'faaCamera', data: { ...CAMERA, imageUrl: '' }, x: 100, y: 100, fromFeatureList: true });
  other.focus();
  popup.hide();
  assert.ok(document.activeElement === other, 'focus moved outside the viewer remains untouched');

  entry.focus();
  popup.show({ type: 'faaCamera', data: { ...CAMERA, imageUrl: '' }, x: 100, y: 100, fromFeatureList: true });
  entry.remove();
  popup.hide();
  assert.ok(document.activeElement === document.body, 'a disconnected entry is never focused');
}));

for (const reason of ['consumed', 'repeated'] as const) {
  test(`map details stay open on a ${reason} Escape until a fresh press`, async t => {
    const popup = mountPopup();
    t.after(() => popup.hide());
    const entry = document.createElement('button');
    entry.className = 'map-feature-list-entry';
    document.body.append(entry);
    entry.focus();
    let closes = 0;
    popup.setOnClose(() => { closes++; });
    withoutNetwork(() => popup.show({
      type: 'faaCamera', data: { ...CAMERA, imageUrl: '' }, x: 100, y: 100, fromFeatureList: true,
    }));
    await settle();
    const close = document.querySelector<HTMLButtonElement>('.map-popup-from-features .popup-close');
    assert.ok(close && document.activeElement === close);

    const escape = (repeat: boolean) => new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true, repeat,
    });
    if (reason === 'consumed') close.addEventListener('keydown', event => event.preventDefault(), { once: true });
    const ignored = escape(reason === 'repeated');
    close.dispatchEvent(ignored);
    assert.equal(ignored.defaultPrevented, reason === 'consumed');
    assert.equal(closes, 0);
    assert.ok(close.isConnected && document.activeElement === close);

    const fresh = escape(false);
    close.dispatchEvent(fresh);
    assert.equal(fresh.defaultPrevented, false);
    assert.equal(closes, 1);
    assert.equal(document.querySelector('.map-popup'), null);
    assert.ok(document.activeElement === entry);
  });
}
