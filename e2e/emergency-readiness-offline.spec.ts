import { realpathSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

interface SeededReadinessState {
  snapshotKey: string;
  snapshotRaw: string;
  snapshotCapturedAt: string;
  gridExpiresAt: string;
  artifactKey: string;
  artifactRaw: string;
  manifestKey: string;
  manifestRaw: string;
  lifelinesCapturedAt: string;
  lifelinesExpiresAt: string;
  placeLabel: string;
}

test.use({ serviceWorkers: 'block' });

const fsModules = '/@fs' + realpathSync('node_modules') + '/';

function allowOfflineAsset(origin: string, method: string, url: URL): boolean {
  if (url.origin !== origin || !['GET', 'HEAD'].includes(method)) return false;
  const { pathname } = url;
  return pathname === '/' || pathname === '/tests/runtime-harness.html' || pathname === '/src-tauri/sidecar/nws-alert-row.mjs'
    || /^\/(?:src|@vite|@id|node_modules|assets|data|fonts|icons|images)\//.test(pathname)
    || pathname.startsWith('/.vite-startup-local/deps/')
    || pathname.startsWith(fsModules)
    || /^\/(?:vite\.svg|favicon(?:\.ico|\.svg)|manifest\.webmanifest|version\.json|apple-touch-icon\.png)$/.test(pathname);
}

async function blockOfflineRequests(page: Page, baseURL: string) {
  const { origin, protocol, hostname } = new URL(baseURL);
  if (!['http:', 'https:'].includes(protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('Loopback baseURL required');
  }
  const blocked = { requests: 0, sockets: 0 };
  const context = page.context();
  await context.routeWebSocket(/.*/, async ws => {
    blocked.sockets++;
    await ws.close();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    if (allowOfflineAsset(origin, request.method(), new URL(request.url()))) {
      await route.continue();
      return;
    }
    blocked.requests++;
    await route.abort('internetdisconnected');
  });
  return blocked;
}

test('offline routing only allows static reads from the fixture origin', () => {
  const origin = 'http://127.0.0.1:4173';
  const allowed = (method: string, path: string) => allowOfflineAsset(origin, method, new URL(path, origin));
  for (const path of ['/', '/tests/runtime-harness.html', '/src/main.ts?v=1', '/@vite/client', fsModules + 'fixture/index.js']) {
    expect(allowed('GET', path), path).toBe(true);
  }
  expect(allowed('HEAD', '/assets/icon.svg')).toBe(true);
  expect(allowed('POST', '/src/main.ts')).toBe(false);
  for (const path of ['/api/earthquake/fixture', '/api/news/v1/items', '/api/rss-proxy?fixture=true', '/ws/aisstream',
    '/tests/other.html', 'http://127.0.0.1:4174/src/main.ts', 'https://example.invalid/src/main.ts']) {
    expect(allowed('GET', path), path).toBe(false);
  }
});

async function seedReadinessState(page: Page): Promise<SeededReadinessState> {
  return page.evaluate(async () => {
    const worldSnapshotPath = '/src/services/survival/world-snapshot.ts';
    const snapshotStorePath = '/src/services/survival/snapshot-store.ts';
    const gridDownPath = '/src/services/survival/grid-down-certify.ts';
    const localLogisticsPath = '/src/services/local-logistics.ts';
    const offlineCachePath = '/src/services/offline-alert-cache.ts';
    const lifelineRuntimePath = '/src/services/lifelines/lifeline-runtime.ts';
    const logisticsTypesPath = '/src/services/local-logistics-types.ts';
    const [
      { buildSnapshot },
      { saveSnapshot },
      { DEFAULT_BLIND_AFTER_MS },
      {
        buildLocalLogisticsFingerprint,
        getLocalLogisticsOfflineCacheServiceId,
      },
      { writeOfflineCacheEntry },
      { createLifelineRuntime },
      { LOCAL_LOGISTICS_CATEGORIES },
    ] = await Promise.all([
      import(/* @vite-ignore */ worldSnapshotPath),
      import(/* @vite-ignore */ snapshotStorePath),
      import(/* @vite-ignore */ gridDownPath),
      import(/* @vite-ignore */ localLogisticsPath),
      import(/* @vite-ignore */ offlineCachePath),
      import(/* @vite-ignore */ lifelineRuntimePath),
      import(/* @vite-ignore */ logisticsTypesPath),
    ]);

    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('cb:onboarding-complete', 'true');
    localStorage.setItem('wm-analytics-consent', 'false');
    localStorage.setItem('wm-analytics-consent-prompt-seen', 'true');
    localStorage.setItem('mobile-warning-dismissed', 'true');
    localStorage.removeItem('crystalball-classic-view');

    Object.defineProperty(window, '__TAURI__', {
      value: {
        core: { invoke: async () => null },
        event: { listen: async () => () => undefined },
      },
      configurable: true,
    });

    const now = Date.now();
    const snapshotCapturedAtMs = now - 2 * 60_000;
    const weatherFetchedAtMs = snapshotCapturedAtMs - 60_000;
    const lat = 41.6111;
    const lon = -86.7225;
    const placeId = 'ux003-home';
    const placeLabel = 'Home <script>window.__ux003Pwned=true</script>';
    const savedPlace = {
      id: placeId,
      name: placeLabel,
      lat,
      lon,
      radiusKm: 50,
      tags: ['home'],
      priority: 10,
      notes: 'Offline E2E primary place',
      offlinePinned: true,
      primary: true,
      source: 'manual',
      sortIndex: 1,
      createdAt: snapshotCapturedAtMs - 60_000,
      updatedAt: snapshotCapturedAtMs,
    };
    localStorage.setItem('wm_saved_places_v1', JSON.stringify([savedPlace]));

    const radius = 0.2;
    const snapshot = buildSnapshot({
      weatherAlerts: [{
        id: 'ux003-tornado-warning',
        event: 'Tornado Warning',
        polygon: {
          rings: [[
            [lon - radius, lat - radius],
            [lon + radius, lat - radius],
            [lon + radius, lat + radius],
            [lon - radius, lat + radius],
            [lon - radius, lat - radius],
          ]],
        },
        sent: new Date(snapshotCapturedAtMs - 60_000).toISOString(),
        expires: new Date(now + 2 * 60 * 60_000).toISOString(),
      }],
      savedPlaces: [{ id: placeId, label: placeLabel, lat, lon, radiusKm: 25 }],
      weatherFetchedAtMs,
    }, { now: snapshotCapturedAtMs });
    await saveSnapshot(snapshot);

    const lifelinesCapturedAtMs = now - 90_000;
    const fingerprint = buildLocalLogisticsFingerprint(
      { lat, lon },
      25,
      [...LOCAL_LOGISTICS_CATEGORIES],
    );
    const lifelinesSnapshot = {
      schemaVersion: 2,
      queryFingerprint: fingerprint,
      placeId,
      placeName: placeLabel,
      effectiveRadiusKm: 25,
      countyFips: '18091',
      categories: [...LOCAL_LOGISTICS_CATEGORIES],
      sites: [{
        id: 'fema:shelter:ux003',
        kind: 'shelter',
        name: 'Offline Readiness Shelter',
        lat: 41.62,
        lon: -86.72,
        sourceRefs: [{ provider: 'fema', recordId: 'ux003' }],
        capabilities: {},
      }],
      observations: [{
        id: 'fema:shelter:ux003:open',
        siteId: 'fema:shelter:ux003',
        provider: 'fema',
        verification: 'official',
        operational: 'open',
        inventory: 'unknown',
        power: 'unknown',
        access: 'unknown',
        observedAt: new Date(lifelinesCapturedAtMs),
        retrievedAt: new Date(lifelinesCapturedAtMs),
        expiresAt: new Date(lifelinesCapturedAtMs + 30 * 60_000),
        confidence: 'high',
        sourceUrl: 'https://gis.fema.gov/example',
      }],
      nodes: [],
      areaConditions: [{
        id: 'ornl-odin:18091:ux003',
        type: 'power_outage',
        coverage: 'reported',
        countyFips: '18091',
        county: 'LaPorte',
        state: 'Indiana',
        customersOut: 12,
        observedAt: new Date(lifelinesCapturedAtMs),
        retrievedAt: new Date(lifelinesCapturedAtMs),
        expiresAt: new Date(lifelinesCapturedAtMs + 30 * 60_000),
        source: 'ornl-odin',
      }],
      providers: [
        { id: 'osm', state: 'empty', acceptedRows: 0, droppedRows: 0, observedAt: new Date(lifelinesCapturedAtMs), retrievedAt: new Date(lifelinesCapturedAtMs) },
        { id: 'fema-open-shelters', state: 'ok', acceptedRows: 1, droppedRows: 0, observedAt: new Date(lifelinesCapturedAtMs), retrievedAt: new Date(lifelinesCapturedAtMs) },
        { id: 'fema-recovery-centers', state: 'empty', acceptedRows: 0, droppedRows: 0, observedAt: new Date(lifelinesCapturedAtMs), retrievedAt: new Date(lifelinesCapturedAtMs) },
        { id: 'ornl-odin', state: 'ok', acceptedRows: 1, droppedRows: 0, observedAt: new Date(lifelinesCapturedAtMs), retrievedAt: new Date(lifelinesCapturedAtMs) },
      ],
      fetchedAt: new Date(lifelinesCapturedAtMs),
      isStale: false,
      isExpired: false,
      staleAgeMs: 0,
      source: 'network',
    };
    const artifactServiceId = getLocalLogisticsOfflineCacheServiceId(placeId, fingerprint);
    if (!writeOfflineCacheEntry(
      artifactServiceId,
      JSON.parse(JSON.stringify(lifelinesSnapshot)),
    )) {
      throw new Error('exact Lifelines artifact did not persist');
    }
    const runtime = createLifelineRuntime(localStorage, () => now);
    const update = runtime.processSnapshot(lifelinesSnapshot);
    if (update?.pack.status !== 'ready') {
      throw new Error(`exact Lifelines manifest was not ready: ${update?.pack.status ?? 'missing'}`);
    }

    const snapshotKey = 'cb:survival-snapshot/v1';
    const artifactKey = `wm_offline_${artifactServiceId}`;
    const manifestKey = `wm_lifeline_pack_manifest_v1:${placeId}`;
    const snapshotRaw = localStorage.getItem(snapshotKey);
    const artifactRaw = localStorage.getItem(artifactKey);
    const manifestRaw = localStorage.getItem(manifestKey);
    if (!snapshotRaw || !artifactRaw || !manifestRaw) {
      throw new Error('one or more offline readiness artifacts are absent');
    }

    return {
      snapshotKey,
      snapshotRaw,
      snapshotCapturedAt: new Date(snapshotCapturedAtMs).toISOString(),
      gridExpiresAt: new Date(weatherFetchedAtMs + DEFAULT_BLIND_AFTER_MS).toISOString(),
      artifactKey,
      artifactRaw,
      manifestKey,
      manifestRaw,
      lifelinesCapturedAt: new Date(lifelinesCapturedAtMs).toISOString(),
      lifelinesExpiresAt: new Date(lifelinesCapturedAtMs + 24 * 60 * 60_000).toISOString(),
      placeLabel,
    };
  });
}

test('Emergency Readiness restores exact local evidence after an external-network-blocked reload', async ({ page, baseURL }, testInfo) => {
  test.slow();
  if (!baseURL) throw new Error('Loopback baseURL required');
  const blocked = await blockOfflineRequests(page, baseURL);

  try {
    await page.goto('/tests/runtime-harness.html');
    const seeded = await seedReadinessState(page);

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const homeShell = page.locator('.home-shell');
    await expect(homeShell).toBeVisible({ timeout: 30_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(homeShell).toBeVisible({ timeout: 30_000 });

    const persisted = await page.evaluate((keys) => ({
      snapshotRaw: localStorage.getItem(keys.snapshotKey),
      artifactRaw: localStorage.getItem(keys.artifactKey),
      manifestRaw: localStorage.getItem(keys.manifestKey),
    }), seeded);
    expect(persisted).toEqual({
      snapshotRaw: seeded.snapshotRaw,
      artifactRaw: seeded.artifactRaw,
      manifestRaw: seeded.manifestRaw,
    });

    // Settle the real startup brief before exercising offline Library evidence.
    // On-demand opening cancels its idle schedule; Close aborts and invalidates its
    // generation so late completion cannot take ownership during this check.
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:show-digest')));
    const digest = page.getByRole('dialog', { name: 'Crystal Ball — Since you last looked' });
    await expect(digest).toBeVisible();
    await digest.getByRole('button', { name: 'Close since-you-last-looked brief' }).click();
    await expect(digest).toBeHidden();

    await homeShell.locator('.home-shell-library').click();
    const library = page.locator('.library-overlay');
    await expect(library).toBeVisible();
    await library.locator('.library-search').fill('Emergency Readiness');
    const libraryCard = library.locator('[data-panel-key="emergency-readiness"]');
    await expect(libraryCard).toBeVisible();
    await expect(libraryCard).toHaveText(/Emergency Readiness/);
    await libraryCard.click();

    const panel = page.locator('.hs-focus-body .panel[data-panel="emergency-readiness"]');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    const cards = panel.locator('[data-readiness-card]');
    await expect(cards).toHaveCount(4);
    expect(await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-readiness-card'))))
      .toEqual(['grid-down', 'offline-playbook', 'comms-fallback', 'lifelines']);

    for (const cardId of ['grid-down', 'offline-playbook', 'comms-fallback', 'lifelines']) {
      const card = panel.locator(`[data-readiness-card="${cardId}"]`);
      await expect(card.locator('dt')).toHaveText(['Status', 'Captured', 'Expiry']);
      await expect(card.locator('dd')).toHaveCount(3);
    }

    const grid = panel.locator('[data-readiness-card="grid-down"]');
    await expect(grid).toContainText('Grid-down certification');
    await expect(grid.locator(`time[datetime="${seeded.snapshotCapturedAt}"]`)).toHaveCount(1);
    await expect(grid.locator(`time[datetime="${seeded.gridExpiresAt}"]`)).toHaveCount(1);

    const playbook = panel.locator('[data-readiness-card="offline-playbook"]');
    await expect(playbook).toContainText('Offline playbook');
    await expect(playbook).toContainText(/staged/i);
    await expect(playbook.locator(`time[datetime="${seeded.snapshotCapturedAt}"]`)).toHaveCount(1);
    await expect(playbook).toContainText('No independent expiry');

    const comms = panel.locator('[data-readiness-card="comms-fallback"]');
    await expect(comms).toContainText('Comms fallback');
    await expect(comms.locator(`time[datetime="${seeded.snapshotCapturedAt}"]`)).toHaveCount(1);
    await expect(comms).toContainText('No independent expiry');

    const lifelines = panel.locator('[data-readiness-card="lifelines"]');
    await expect(lifelines).toContainText('Lifelines snapshot');
    await expect(lifelines).toContainText('Verified exact-place receipt');
    await expect(lifelines).toContainText(`${seeded.placeLabel} Lifelines snapshot receipt.`);
    await expect(lifelines.locator(`time[datetime="${seeded.lifelinesCapturedAt}"]`)).toHaveCount(1);
    await expect(lifelines.locator(`time[datetime="${seeded.lifelinesExpiresAt}"]`)).toHaveCount(1);

    await expect(panel).not.toContainText(/Emergency Pack ready|combined readiness|combined score|overall readiness|aggregate readiness/i);
    await expect(panel.locator('script')).toHaveCount(0);
    expect(await page.evaluate(() => (
      window as typeof window & { __ux003Pwned?: boolean }
    ).__ux003Pwned)).toBeUndefined();
  } finally {
    const report = `Blocked ${blocked.requests} requests and ${blocked.sockets} WebSockets`;
    console.log(`[UX-003 offline] ${report}`);
    await testInfo.attach('blocked-external-requests.txt', {
      body: Buffer.from(`${report}\n`),
      contentType: 'text/plain',
    });
  }
});

type SearchEnter = { value: string; rendered: string[]; trusted: boolean };
type LibraryEvent = { type: string; panelKey: string };
declare global {
  interface Window {
    __libraryKeyboardReceipt: { enters: SearchEnter[]; events: LibraryEvent[] };
  }
}

async function openFromHome(page: Page, baseURL: string): Promise<void> {
  await blockOfflineRequests(page, baseURL);
  await page.addInitScript(() => {
    localStorage.setItem('cb:onboarding-complete', 'true');
    localStorage.setItem('wm-analytics-consent', 'false');
    localStorage.setItem('wm-analytics-consent-prompt-seen', 'true');
    localStorage.setItem('wm_saved_places_v1', JSON.stringify([{
      id: 'fixture-keyboard', name: 'Synthetic keyboard place', lat: 38.7, lon: -92.5,
      radiusKm: 15, tags: ['home'], priority: 10, notes: 'Synthetic', offlinePinned: true,
      primary: true, source: 'manual', sortIndex: 1, createdAt: 1700000000000, updatedAt: 1700000000000,
    }]));
    const receipt = window.__libraryKeyboardReceipt = { enters: [], events: [] } as Window['__libraryKeyboardReceipt'];
    window.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)
        || !event.target.matches('.library-search')) return;
      receipt.enters.push({
        value: event.target.value, trusted: event.isTrusted,
        rendered: Array.from(document.querySelectorAll<HTMLElement>('.library-content [data-panel-key]'),
          element => element.dataset.panelKey ?? ''),
      });
    }, true);
    for (const type of ['cb:open-panel', 'cb:navigate-panel']) {
      document.addEventListener(type, event => {
        receipt.events.push({ type, panelKey: (event as CustomEvent<{ panelKey: string }>).detail.panelKey });
      });
    }
  });
  await page.clock.install();
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const libraryButton = page.locator('.home-shell-library');
  await expect(libraryButton).toBeVisible();
  // Cancel the independently scheduled startup brief before driving real keyboard events.
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:show-digest')));
  const digest = page.getByRole('dialog', { name: 'Crystal Ball — Since you last looked' });
  await digest.getByRole('button', { name: 'Close since-you-last-looked brief' }).click();
  await expect(digest).toBeHidden();
  await libraryButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.library-search')).toBeFocused();
}

const readReceipt = (page: Page) => page.evaluate(() => window.__libraryKeyboardReceipt);

// Freeze debounce timers across Playwright calls, while keeping the actual browser key trusted.
async function enterBeforeRender(page: Page, query: string): Promise<void> {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  try {
    await page.locator('.library-search').fill(query);
    await page.keyboard.press('Enter');
  } finally {
    await page.clock.resume();
  }
}

test.describe('Library keyboard', () => {
  test.skip((process.env.VITE_VARIANT || process.env.SITE_VARIANT || 'full') !== 'full',
    'The real Home Shell flow uses the full variant');

  test('Library panel header keeps Classic and Close reachable after compact resize', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await page.setViewportSize({ width: 1280, height: 720 });
    await openFromHome(page, baseURL);
    await enterBeforeRender(page, 'Tactical Comms');
    const frame = page.locator('.hs-focus--open');
    const header = frame.locator('.hs-focus-header');
    await expect(header.locator('.hs-focus-title')).toContainText('Tactical Comms');
    const checkHeader = async () => {
      await expect(header).toBeVisible();
      await expect(header).toBeInViewport({ ratio: 1 });
      for (const action of ['classic', 'close']) {
        const button = header.locator(`[data-action="${action}"]`);
        await expect(button).toBeEnabled();
        await expect.poll(() => button.evaluate(node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }), { message: `Pointer must reach ${action} at its center` }).toBe(true);
      }
      await expect.poll(() => frame.evaluate(node => {
        const homeHeader = node.closest('.home-shell')?.querySelector<HTMLElement>('.home-shell-header');
        const height = homeHeader?.offsetHeight ?? 0;
        const style = getComputedStyle(node);
        return height > 0
          && style.getPropertyValue('--hs-topbar-h').trim() === `${height}px`
          && Math.abs(parseFloat(style.top) - Math.max(innerHeight * 0.04, height)) < 0.5;
      }), { message: 'The frame uses the measured Home header height for its inset' }).toBe(true);
    };
    await checkHeader();
    await page.setViewportSize({ width: 800, height: 480 });
    await page.locator('body').evaluate(body => body.classList.add('is-desktop-macos'));
    const homeHeader = page.locator('.home-shell-header');
    const before = await homeHeader.evaluate(node => node.offsetHeight);
    await homeHeader.evaluate((node, height) => { node.style.minHeight = `${height + 24}px`; }, before);
    await expect.poll(() => homeHeader.evaluate(node => node.offsetHeight)).toBeGreaterThanOrEqual(before + 24);
    await checkHeader();
    await page.setViewportSize({ width: 800, height: 300 });
    await checkHeader();
    await header.locator('[data-action="close"]').click();
    await expect(frame).toHaveCount(0);
  });

  for (const dir of ['ltr', 'rtl']) test(`Library panel controls remain reachable during Just In arrivals (${dir})`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await openFromHome(page, baseURL);
    await enterBeforeRender(page, 'Tactical Comms');
    const frame = page.locator('.hs-focus--open');
    await expect(frame).toBeFocused();
    await page.evaluate(direction => {
      document.documentElement.dir = direction;
      document.body.classList.add('is-desktop-macos');
    }, dir);
    await page.setViewportSize({ width: 640, height: 360 });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const close = frame.locator('[data-action="close"]');
    const info = frame.locator('.hs-focus-body [data-panel="comms-plan"] .panel-info-btn');
    const rows = page.locator('.just-in-rail > .just-in-row');
    for (const count of [0, 1, 2, 3]) {
      if (count) await page.evaluate(async index => {
        const path = '/src/services/unified-alerts.ts';
        const { unifiedAlertStore } = await import(/* @vite-ignore */ path);
        unifiedAlertStore.ingest([{
          id: `fixture-just-in-${index}`, source: 'hazard', severity: 'medium', timestamp: Date.now(),
          title: `Synthetic recent hazard for Home layout ${index}`, body: 'Fixture only',
          relevanceScore: 0, acknowledged: false, pinned: false,
        }], { live: false });
      }, count);
      await expect(rows).toHaveCount(count, { timeout: 5000 });
      if (count) {
        const { gap, rowHeight } = await frame.evaluate(async host => {
          const alerts = [...document.querySelectorAll('.just-in-rail > .just-in-row')];
          await Promise.all(alerts.flatMap(row => row.getAnimations().map(animation => animation.finished)));
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          const boxes = alerts.map(row => row.getBoundingClientRect());
          return {
            gap: Math.min(...boxes.map(box => box.top)) - host.getBoundingClientRect().bottom,
            rowHeight: Math.max(...boxes.map(box => box.height)),
          };
        });
        expect(gap, `Home panel must end above Just In alerts (${dir}, ${count} rows)`).toBeGreaterThanOrEqual(0);
        // In a compact window, unnecessary reservation reduces space for the hosted panel.
        // Keep the panel within one visible alert row of the stack, not a hardcoded CSS value.
        expect(gap, `Home panel must not waste an entire alert row of space (${dir}, ${count} rows)`).toBeLessThan(rowHeight);
      }
      await expect.poll(() => frame.evaluate(host => {
        const controls = [
          host.querySelector('[data-action="classic"]')!,
          host.querySelector('[data-action="close"]')!,
          host.querySelector('.hs-focus-body .panel-info-btn')!,
          ...document.querySelectorAll('.just-in-row'),
        ];
        return controls.filter(node => {
          const box = node.getBoundingClientRect();
          return box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight ||
            !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        }).map(node => node.getAttribute('data-action') || node.className);
      }), { message: `Just In must leave Home controls reachable (${dir}, ${count} rows)`, timeout: 2500 }).toEqual([]);
      await expect(close).toBeFocused();
    }
    await info.click();
    await expect(info).toHaveAttribute('aria-expanded', 'true');
    await close.click();
    await expect(frame).toHaveCount(0);
    await expect(page.locator('.home-shell-library')).toBeFocused();
    await expect(rows).toHaveCount(3);
    expect((await readReceipt(page)).events).toEqual([{ type: 'cb:open-panel', panelKey: 'comms-plan' }]);
  });

  test('Enter opens the sole current Library match before its rendered results catch up', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await openFromHome(page, baseURL);
    await enterBeforeRender(page, 'Tactical Comms');
    const { enters } = await readReceipt(page);
    expect(enters).toHaveLength(1);
    expect(enters[0]).toMatchObject({ value: 'Tactical Comms', trusted: true });
    expect(enters[0]?.rendered).not.toEqual(['comms-plan']);

    const safe = page.locator('.hs-focus--open .hs-focus-body [data-panel="comms-plan"] [data-comms-status="safe"]');
    await expect(safe).toBeVisible({ timeout: 2500 });
    await expect(safe).toBeEnabled();
    await expect(page.locator('.library-overlay')).toBeHidden();
    expect((await readReceipt(page)).events).toEqual([{ type: 'cb:open-panel', panelKey: 'comms-plan' }]);
    const host = page.locator('.hs-focus');
    await expect(host).toBeFocused();
    await expect(host).toHaveAccessibleName(/Tactical Comms/i);
    await page.keyboard.press('Tab');
    await expect(host.locator('.hs-focus-actions [data-action="classic"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.hs-focus--open')).toHaveCount(0);
    await expect(page.locator('.home-shell-library')).toBeFocused();
    await expect(host).toHaveJSProperty('inert', true);

    await page.keyboard.press('Enter');
    await expect(page.locator('.library-search')).toBeFocused();
    await enterBeforeRender(page, 'Tactical Comms');
    await expect(host).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(host.locator('.hs-focus-actions [data-action="close"]')).toBeFocused();
    await page.keyboard.down('Enter');
    await expect(page.locator('.home-shell-library')).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(page.locator('.library-overlay')).toBeHidden();
    await expect(page.locator('.home-shell-library')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.library-search')).toBeFocused();
  });

  test('Tab follows Library controls and wraps in both directions', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await openFromHome(page, baseURL);
    const search = page.locator('.library-search');
    await page.keyboard.press('Tab');
    await expect(page.locator('.library-close')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
    const last = page.locator('.library-overlay button').last();
    await page.keyboard.press('Shift+Tab');
    await expect(last).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const firstDomain = page.locator('.library-nav button').first();
    await expect(firstDomain).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(firstDomain).toBeFocused();
    expect((await readReceipt(page)).events).toEqual([]);
  });

  test('briefing dossier returns keyboard focus to the refreshed situation row', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await openFromHome(page, baseURL);
    await page.keyboard.press('Escape');
    await expect(page.locator('.library-overlay')).toBeHidden();
    await page.evaluate(async () => {
      const path = '/src/services/insights/insights-state.ts';
      const insights = await import(/* @vite-ignore */ path);
      insights.setActiveSituation({
        id: 'focus-storm', title: 'Synthetic storm', category: 'severe_weather',
        severityScore: 90, confidence: 'high',
      });
    });
    await page.clock.runFor(10_100);
    const launcher = page.locator('.hs-band-link[data-situation-id="focus-storm"]');
    const drawer = page.locator('.hs-dossier');
    await expect(launcher).toBeVisible();
    const initial = await launcher.elementHandle();
    if (!initial) throw new Error('Expected a briefing row before opening the dossier');
    await launcher.focus();
    await page.keyboard.press('Enter');
    await expect(drawer).toBeFocused();
    await expect(drawer).toHaveAccessibleName(/Synthetic storm/i);
    await page.keyboard.press('Tab');
    await expect(drawer.locator('[data-action="share"]')).toBeFocused();
    await page.clock.runFor(10_100);
    expect(await initial.evaluate(button => button.isConnected)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveJSProperty('inert', true);
    await expect(launcher).toBeFocused();
    await expect(page.locator('body')).toHaveClass(/home-shell-active/);
  });

  test('Enter does not open stale, blank, composing, or globally ambiguous Library results', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await openFromHome(page, baseURL);
    const search = page.locator('.library-search');
    const cards = page.locator('.library-content [data-panel-key]');

    await page.keyboard.press('Enter');
    await expect(search).toBeFocused();

    await search.fill('Tactical Comms');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute('data-panel-key', 'comms-plan');
    const compositionConsumed = await search.evaluate(input => !input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, isComposing: true,
    })));
    expect(compositionConsumed).toBe(false);
    await page.keyboard.press('Shift+Enter');

    await enterBeforeRender(page, 'Tactical Comms ZZZ');
    expect((await readReceipt(page)).enters.at(-1)).toEqual({
      value: 'Tactical Comms ZZZ', rendered: ['comms-plan'], trusted: true,
    });
    await expect(page.locator('.lib-empty')).toContainText('Tactical Comms ZZZ');

    await search.fill('comms');
    await expect(page.locator('[data-domain="system-health"] .lib-count')).toHaveText('1');
    await expect(page.locator('[data-domain="personal-safety"] .lib-count')).toHaveText('1');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute('data-panel-key', 'comms-plan');
    await page.keyboard.press('Enter');
    await expect(search).toBeFocused();
    expect((await readReceipt(page)).events).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.locator('.library-overlay')).toBeHidden();
  });
});

test.describe('Home dossier', () => {
  test.skip((process.env.VITE_VARIANT || process.env.SITE_VARIANT || 'full') !== 'full',
    'The real Home Shell flow uses the full variant');

  test('Dossier header and Ask remain reachable after compact resize', async ({ page, baseURL }) => {
    if (!baseURL) throw new Error('Loopback baseURL required');
    await page.setViewportSize({ width: 1280, height: 720 });
    await openFromHome(page, baseURL);
    await page.keyboard.press('Escape');
    await expect(page.locator('.library-overlay')).toBeHidden();
    await page.evaluate(async () => {
      const path = '/src/services/insights/insights-state.ts';
      const mod = await import(/* @vite-ignore */ path);
      const id = 'e2e-sit';
      const title = 'E2E synthetic storm';
      mod.setRecentEvents([{
        eventId: id, description: title, domain: 'weather', severity: 90, at: Date.now(),
        location: { latitude: 41.6, longitude: -86.7 },
      }]);
      mod.setActiveSituation({ id, title, category: 'severe_weather', severityScore: 90, confidence: 'high' });
      document.dispatchEvent(new CustomEvent('cb:open-dossier', { detail: { situationId: id } }));
    });
    const drawer = page.locator('.hs-dossier');
    await expect(drawer).toHaveClass(/hs-dossier--open/);
    await expect(drawer.locator('.hs-dossier-badge')).toHaveText('ACT SOON · HIGH CONF');
    const button = (action: string) => drawer.locator(`.hs-dossier-actions button[data-action="${action}"]`);
    const reachable = async (control: ReturnType<typeof button>) => {
      await expect(control).toBeInViewport({ ratio: 1 });
      await expect.poll(() => control.evaluate(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), { message: `Pointer must reach ${control} at its center` }).toBe(true);
    };
    const header = async () => {
      await reachable(button('share'));
      await reachable(button('close'));
    };
    await header();
    await page.setViewportSize({ width: 640, height: 360 });
    await header();
    await page.setViewportSize({ width: 320, height: 240 });
    await header();
    const rail = drawer.locator('.hs-dossier-rail');
    const main = drawer.locator('.hs-dossier-main');
    await expect(rail).toBeVisible();
    await expect(main).toBeVisible();
    const railBox = await rail.boundingBox();
    const mainBox = await main.boundingBox();
    expect(railBox && mainBox && (railBox.y + railBox.height <= mainBox.y
      || mainBox.y + mainBox.height <= railBox.y)).toBe(true);
    const ask = drawer.locator('.hs-dossier-ask input');
    await ask.scrollIntoViewIfNeeded();
    await reachable(ask);
    await expect.poll(() => drawer.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(drawer).not.toHaveClass(/hs-dossier--open/);
    await page.evaluate(() => document.dispatchEvent(
      new CustomEvent('cb:open-dossier', { detail: { situationId: 'e2e-sit' } }),
    ));
    await expect(drawer).toHaveClass(/hs-dossier--open/);
    expect(await drawer.evaluate(node => node.scrollTop)).toBe(0);
    await header();
    await ask.scrollIntoViewIfNeeded();
    await reachable(ask);
    await button('close').scrollIntoViewIfNeeded();
    await header();
    await button('close').click();
    await expect(drawer).not.toHaveClass(/hs-dossier--open/);
    await expect(page.locator('.home-shell')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/home-shell-active/);
  });
});

test.describe('Home reverse keyboard navigation', () => {
  test.skip((process.env.VITE_VARIANT || process.env.SITE_VARIANT || 'full') !== 'full');

  async function checkReverseNavigation(page: Page) {
    const covered = '#app > .header, .mac-sidebar, .mac-content-toolbar, #mapPinBtn, .cb-summary-strip';
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Shift+Tab');
      const leaked = await page.evaluate(selector => {
        const el = document.activeElement;
        return el && (el.matches('.main-content') || el.closest(selector)) ? el.id || el.className : null;
      }, covered);
      expect(leaked, `Shift+Tab ${i + 1} reached a covered Classic control`).toBeNull();
    }
  }

  async function checkClassicControls(page: Page, controls: string[], status: string, seeded = false) {
    const command = page.locator('.home-shell-cmdk');
    await command.focus();
    await expect(command).toBeFocused();
    await expect(page.locator(status)).toBeVisible();
    await checkReverseNavigation(page);
    await command.focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('.home-shell-library')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.home-shell')).toBeHidden();
    await expect(page.locator('.main-content')).toHaveCSS('overflow-y', 'auto');
    for (const selector of controls) {
      await page.locator(selector).focus();
      await expect(page.locator(selector)).toBeFocused();
    }
    const playback = page.locator('.playback-toggle');
    await playback.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.playback-time')).toBeVisible();
    if (seeded) {
      await expect(page.locator('.mac-content-toolbar .playback-dot')).toBeVisible();
      await expect(page.locator('.playback-slider')).toBeEnabled();
    }
    // Check the first frame too. Classic controls can transition visibility for 200ms.
    expect(await page.evaluate(selectors => {
      document.dispatchEvent(new CustomEvent('cb:toggle-home-shell'));
      document.querySelector<HTMLElement>('.home-shell-cmdk')!.focus();
      return selectors.filter(selector => {
        const control = document.querySelector<HTMLElement>(selector)!;
        control.focus();
        return document.activeElement === control;
      });
    }, [...controls, '.playback-toggle', '.playback-slider'])).toEqual([]);
    await expect(page.locator('.playback-time')).toBeVisible();
    await expect(command).toBeFocused();
    await expect(page.locator(status)).toBeVisible();
  }

  for (const dir of ['ltr', 'rtl']) test(`Home toolbar keeps focused actions visible across resize (${dir})`, async ({ page, baseURL }) => {
    await blockOfflineRequests(page, baseURL!);
    await page.setViewportSize({ width: 1200, height: 720 });
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    await page.addStyleTag({ url: '/src/styles/home-shell.css' });
    await page.evaluate(async direction => {
      document.documentElement.dir = direction;
      document.body.classList.add('is-desktop-macos');
      const path = '/src/components/HomeShellOverlay.ts';
      const { HomeShellOverlay } = await import(/* @vite-ignore */ path);
      const shell = new HomeShellOverlay({
        getPanel: () => undefined, ensurePanel: async () => null,
        contextualSnapshotSource: { get: () => null, hydrate: async () => {}, subscribe: () => () => {} },
      });
      shell.mount(document.body);
      shell.show();
      document.querySelector<HTMLElement>('.home-shell-deck')!.style.minHeight = '1600px';
      document.querySelector<HTMLElement>('.home-shell-cmdk')!.focus();
      document.querySelector('.home-shell-scroll')!.scrollTop = 100;
    }, dir);
    const bar = page.locator('.home-shell-topbar');
    const check = async (action: string, stage: string) => {
      await expect(bar.locator(`[data-action="${action}"]`)).toBeFocused();
      const state = await bar.evaluate(async node => {
        const active = document.activeElement!;
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const box = active.getBoundingClientRect();
        const header = node.parentElement!;
        const deck = document.querySelector('.home-shell-scroll')!;
        return {
          focused: document.activeElement === active,
          full: box.left >= 80 && box.right <= innerWidth && box.top >= 0 && box.bottom <= header.getBoundingClientRect().bottom,
          hit: active.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
          measured: parseFloat(getComputedStyle(node).getPropertyValue('--hs-topbar-h')) === header.offsetHeight,
          x: deck.scrollLeft, y: deck.scrollTop,
        };
      });
      expect(state, `Home toolbar ${action} remains reachable after ${stage} (${dir})`)
        .toEqual({ focused: true, full: true, hit: true, measured: true, x: 0, y: 100 });
    };
    for (const action of ['library', 'diagnostics', 'exit']) {
      await page.keyboard.press('Tab');
      await check(action, 'Tab');
    }
    for (let cycle = 0; cycle < 3; cycle++) {
      await page.setViewportSize({ width: 320, height: 720 });
      await check('exit', 'shrink');
      for (const action of ['diagnostics', 'library', 'cmdk']) {
        await page.keyboard.press('Shift+Tab');
        await check(action, 'Shift+Tab');
      }
      for (const action of ['library', 'diagnostics', 'exit']) {
        await page.keyboard.press('Tab');
        await check(action, 'Tab');
      }
      await page.setViewportSize({ width: 1200, height: 720 });
      await check('exit', 'expansion');
    }
  });

  test('web header, summary and map pin yield to Home and recover in Classic', async ({ page, baseURL }) => {
    await openFromHome(page, baseURL!);
    await page.keyboard.press('Escape');
    await expect(page.locator('.library-overlay')).toBeHidden();
    await page.locator('.home-shell-cmdk').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('.home-shell-map .map-feature-list-entry')).toBeFocused();
    const live = page.locator('.cb-summary-strip').getByRole('status');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await expect(live).toHaveAttribute('aria-atomic', 'true');
    await checkClassicControls(page, [
      '#searchBtn', '#regionSelect', '#downloadBtn', '#copyLinkBtn', '#mapPinBtn',
      '.cb-summary-strip-seg[data-seg="alerts"]', '.cb-summary-strip-chevron',
    ], '#app > .header .status-indicator');
    await expect(live).toHaveClass(/critical-ui-announcer/);
  });

  test('desktop sidebar and toolbar yield to Home and recover in Classic', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 320 });
    await blockOfflineRequests(page, baseURL!);
    await page.route(new URL('/__desktop-home', baseURL!).href, route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head>
        <link rel="stylesheet" href="/src/styles/base-layer.css">
        <link rel="stylesheet" href="/src/styles/home-shell.css">
      </head><body class="is-desktop-macos"><div id="app"></div></body></html>`,
    }));
    await page.goto('/__desktop-home');
    await page.evaluate(async () => {
      const [{ buildDesktopLayout }, { DEFAULT_PANELS }, { HomeShellOverlay }, { PlaybackControl }] = await Promise.all([
        import('/src/app/layout/html.ts'), import('/src/config/panels.ts'),
        import('/src/components/HomeShellOverlay.ts'), import('/src/components/PlaybackControl.ts'),
      ]);
      const { initI18n } = await import('/src/services/i18n.ts');
      await initI18n();
      const { saveSnapshot } = await import('/src/services/storage.ts');
      await saveSnapshot({ timestamp: Date.now() - 60000, events: [], predictions: [], marketPrices: {}, hotspotLevels: {} });
      Object.assign(window, { __APP_VERSION__: 'offline' });
      document.querySelector('#app')!.innerHTML = buildDesktopLayout({
        isDesktopApp: true, panelSettings: DEFAULT_PANELS, updateState: null,
      } as Parameters<typeof buildDesktopLayout>[0]);
      document.querySelector('.mac-content-toolbar')!.prepend(new PlaybackControl().getElement());
      const shell = new HomeShellOverlay({
        getPanel: () => undefined, ensurePanel: async () => null,
        contextualSnapshotSource: { get: () => null, hydrate: async () => {}, subscribe: () => () => {} },
      });
      shell.mount(document.body);
      document.addEventListener('cb:toggle-home-shell', () => shell.toggle());
      shell.show();
    });
    for (const selector of ['.main-content', '.mac-sidebar-nav']) {
      expect(await page.locator(selector).evaluate(el => el.scrollHeight > el.clientHeight), selector).toBe(true);
    }
    await checkClassicControls(page, [
      '.mac-sidebar .mac-sidebar-panel-item[data-panel-key="insights"]', '#lowPowerBtn', '#regionSelect', '#sidebarCollapseBtn', '#mapPinBtn',
    ], '.mac-content-toolbar .mac-toolbar-status', true);
    const panel = page.locator('.mac-content-toolbar .playback-panel');
    expect(await panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await checkReverseNavigation(page);
    await expect(panel.locator('.playback-time')).toBeVisible();
    await page.locator('.home-shell-cmdk').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.home-shell')).toBeHidden();
    await expect(panel).toHaveCSS('overflow-y', 'auto');
    await panel.locator('.playback-slider').focus();
    await expect(panel.locator('.playback-slider')).toBeFocused();
  });
});

async function sanctionsFixture(page: Page, baseURL: string, deferLists = false) {
  await blockOfflineRequests(page, baseURL);
  await page.goto('/tests/runtime-harness.html');
  const fixture = await page.evaluateHandle(async deferLists => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    await load('/src/styles/base-layer.css');
    const { SanctionsPanel } = await load('/src/components/SanctionsPanel.ts');
    document.body.innerHTML = '<div class="panels-grid"></div><button id="download">Download</button>';
    document.getElementById('download')!.focus();
    const requests: string[] = [];
    const pending: Array<(response?: Response) => void> = [];
    let searchSignal: AbortSignal | null = null;
    window.fetch = async (url, init) => {
      const { pathname, search } = new URL(String(url), location.href);
      requests.push(pathname + search);
      if (!deferLists && pathname === '/api/sanctions/vessels') return Response.json({ vessels: [] });
      searchSignal = init?.signal ?? null;
      return new Promise<Response>(resolve => pending.push((response = Response.json({ hits: [] })) => resolve(response)));
    };
    const panel = new SanctionsPanel();
    document.querySelector('.panels-grid')!.append(panel.getElement());
    // Resolve only once the real panel has queued the replacement, before its render timer fires.
    const enqueue = panel.setContent.bind(panel);
    return {
      requests,
      panel,
      signal: () => searchSignal,
      finishLate: () => pending.shift()!(),
      respond: (response: Response, index = 0) => pending.splice(index, 1)[0]!(response),
      release: () => new Promise<void>(resolve => {
        panel.setContent = (...args: unknown[]) => {
          panel.setContent = enqueue;
          enqueue(...args);
          resolve();
        };
        pending.shift()!();
      }),
    };
  }, deferLists);
  const input = page.getByRole('searchbox');
  const download = page.getByRole('button', { name: 'Download', exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const selection = () => input.evaluate((el: HTMLInputElement) =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection]);
  const requests = () => fixture.evaluate(f => f.requests);
  const release = () => fixture.evaluate(f => f.release());
  const respond = (name: string, index = 0) => fixture.evaluate((f, { name, index }) => {
    const hit = { entry: { type: 'entity', name, countries: [], programs: [] }, score: 1 };
    f.respond(Response.json({ hits: [hit] }), index);
  }, { name, index });
  await expect(input).toBeVisible();
  await expect.soft(download).toBeFocused({ timeout: 1000 });
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T10:00:10Z'));
  return { input, download, tab, selection, requests, release, fixture, respond };
}

test('Sanctions refresh keeps the current focus, selection and pending search draft', async ({ page, baseURL }) => {
  const { input, download, tab, selection, requests, release } = await sanctionsFixture(page, baseURL!);
  const expected: string[] = [];
  const queueResult = async (query: string) => {
    await input.fill(query);
    await page.clock.runFor(200);
    expected.push('/api/sanctions/search?q=' + query + '&limit=50');
    expect(await requests()).toEqual(expected);
    await release();
  };
  const renderResult = async (query: string) => {
    await page.clock.runFor(199);
    await expect(page.locator('.panel-empty')).toContainText(`No matches for "${query}".`);
  };

  for (const name of ['Search', 'Aircraft']) {
    await queueResult(name);
    await tab(name).focus();
    await renderResult(name);
    await expect.soft(tab(name)).toBeFocused({ timeout: 1000 });
    await expect(tab(name)).toHaveAttribute('aria-selected', String(name === 'Search'));
  }
  await queueResult('Selection');
  await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 5, 'backward'));
  await renderResult('Selection');
  await expect(input).toBeFocused();
  expect.soft(await selection()).toEqual([1, 5, 'backward']);

  await queueResult('Draft');
  await page.keyboard.insertText('2');
  await download.focus();
  await expect(page.locator('.panel-empty[role=status]')).toHaveText('Searching the SDN list…');
  await page.clock.runFor(199);
  await expect(page.locator('.panel-empty[role=status]')).toHaveText('Searching the SDN list…');
  await expect.soft(download).toBeFocused({ timeout: 1000 });
  expect.soft(await input.inputValue()).toBe('Draft2');
  expect(await requests()).toEqual(expected);
  await page.clock.runFor(1);
  expected.push('/api/sanctions/search?q=Draft2&limit=50');
  expect(await requests()).toEqual(expected);
  await release();
  await renderResult('Draft2');
  await expect.soft(download).toBeFocused({ timeout: 1000 });

  await tab('Vessels').press('Enter');
  await page.clock.runFor(200);
  await expect(input).toHaveCount(0);
  await expect(tab('Vessels')).toBeFocused();
  await tab('Search').press('Enter');
  await page.clock.runFor(400);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Draft2');
  expect((await selection()).slice(0, 2)).toEqual([6, 6]);

  const search = tab('Search');
  for (const mode of ['pointer', 'move to Download', 'synthetic', 'external focus']) {
    await tab('Vessels').press('Enter');
    await page.clock.runFor(200);
    await expect(input).toHaveCount(0);
    await expect(search).toHaveAttribute('aria-selected', 'false');
    if (mode === 'external focus') await download.focus();
    else await tab('Vessels').blur();
    // Simulate a webview that dispatches a trusted click without focusing the button.
    await search.evaluate((button: HTMLButtonElement) => {
      button.scrollIntoView({ block: 'center', behavior: 'instant' });
      button.addEventListener('mousedown', event => event.preventDefault(), { once: true });
      button.addEventListener('click', event => {
        button.dataset.click = [event.isTrusted, document.activeElement?.tagName].join('/');
      }, { once: true, capture: true });
    });
    if (mode === 'synthetic') {
      await search.evaluate((button: HTMLButtonElement) => button.click());
    } else {
      const box = (await search.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    expect(await search.getAttribute('data-click')).toBe(
      mode === 'synthetic' ? 'false/BODY' : mode === 'external focus' ? 'true/BUTTON' : 'true/BODY',
    );
    if (mode === 'move to Download') await download.focus();
    await page.clock.runFor(200);
    await expect(input).toHaveValue('Draft2');
    if (mode === 'pointer') {
      await expect.soft(input).toBeFocused({ timeout: 1000 });
      expect.soft((await selection()).slice(0, 2)).toEqual([6, 6]);
    } else if (mode === 'synthetic') {
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    } else {
      await expect(download).toBeFocused({ timeout: 1000 });
    }
  }
  expect(await requests()).toEqual([...expected, '/api/sanctions/vessels']);
});

for (const flush of [false, true]) {
  for (const action of ['undo', 'cancel', 'replace']) {
    test(`Sanctions refresh preserves ${action} with results ${flush ? 'rendered' : 'pending'}`, async ({ page, baseURL, browserName }) => {
      test.skip(action !== 'undo' && browserName !== 'chromium', 'Composition injection requires Chromium CDP');
      const { input, requests, release } = await sanctionsFixture(page, baseURL!);
      const events = await input.evaluateHandle((field: HTMLInputElement) => {
        const trusted: string[] = [];
        field.addEventListener('compositionstart', event => {
          if (event.isTrusted) trusted.push('compositionstart');
        });
        field.addEventListener('input', event => {
          if (event.isTrusted && event instanceof InputEvent) trusted.push(event.isComposing ? 'composing' : event.inputType);
        });
        let ended = false;
        field.addEventListener('compositionend', () => { ended = true; });
        return { field, trusted, ended: () => ended };
      });
      const query = 'Draft';
      const requested = action === 'undo' ? query : 'Draftか';
      const expected = ['/api/sanctions/search?q=' + encodeURIComponent(requested) + '&limit=50'];
      await input.focus();
      await page.keyboard.insertText(query);
      expect(await events.evaluate(e => e.trusted)).toContain('insertText');

      const client = action === 'undo' ? null : await page.context().newCDPSession(page);
      const compose = (text: string) => client!.send('Input.imeSetComposition', {
        text, selectionStart: text.length, selectionEnd: text.length,
      });
      if (client) {
        await compose('か');
        expect(await input.inputValue()).toBe('Draftか');
        expect(await events.evaluate(e => e.trusted)).toEqual(expect.arrayContaining(['compositionstart', 'composing']));
      }
      await page.clock.runFor(199);
      expect(await requests()).toEqual([]);
      await expect(page.locator('.panel-empty[role=status]')).toHaveText('Searching the SDN list…');
      await page.clock.runFor(1);
      expect(await requests()).toEqual(expected);
      if (flush) await release();
      await page.clock.runFor(199);
      expect(await requests()).toEqual(expected);
      expect(await page.locator('.panel-empty').textContent()).toContain(
        flush ? `No matches for "${requested}".` : 'Searching the SDN list…',
      );
      expect(await events.evaluate(e => e.field.isConnected && !e.ended())).toBe(true);
      expect(await input.inputValue()).toBe(requested);
      await expect(input).toBeFocused();

      const final = action === 'undo' ? '' : action === 'cancel' ? query : 'Draft仮';
      if (client) {
        await compose(action === 'cancel' ? '' : '仮');
        expect.soft(await input.inputValue()).toBe(final);
        if (action === 'replace') await client.send('Input.insertText', { text: '仮' });
        await client.detach();
      } else {
        await page.keyboard.press('ControlOrMeta+z');
        expect.soft(await events.evaluate(e => e.trusted)).toContain('historyUndo');
      }
      expect.soft(await input.inputValue()).toBe(final);
      expect.soft(await events.evaluate(e => e.field.isConnected && document.activeElement === e.field)).toBe(true);
      await page.clock.runFor(199);
      expect(await requests()).toEqual(expected);
      await page.clock.runFor(1);
      if (final) expected.push('/api/sanctions/search?q=' + encodeURIComponent(final) + '&limit=50');
      expect(await requests()).toEqual(expected);
    });
  }
}

test('Sanctions teardown cancels the debounce and ignores input from a detached field', async ({ page, baseURL }) => {
  const { input, requests, fixture } = await sanctionsFixture(page, baseURL!);
  await input.fill('Draft');
  await page.clock.runFor(199);
  expect(await requests()).toEqual([]);
  const field = await input.evaluateHandle((el: HTMLInputElement) => el);
  await fixture.evaluate(({ panel }) => {
    panel.destroy();
    panel.getElement().remove();
  });
  await page.clock.runFor(1);
  expect(await requests()).toEqual([]);
  await field.evaluate((el: HTMLInputElement) => {
    if (el.isConnected) throw new Error('Expected a detached field');
    el.value = 'Detached';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.clock.runFor(201);
  expect(await requests()).toEqual([]);
});

test('Sanctions teardown aborts an active search and ignores a late success', async ({ page, baseURL }) => {
  const { input, requests, fixture } = await sanctionsFixture(page, baseURL!);
  await input.fill('Draft');
  await page.clock.runFor(200);
  const expected = ['/api/sanctions/search?q=Draft&limit=50'];
  expect(await requests()).toEqual(expected);
  expect(await fixture.evaluate(f => f.signal()?.aborted)).toBe(false);
  const late = await fixture.evaluateHandle(f => {
    f.panel.destroy();
    const aborted = f.signal()?.aborted;
    f.panel.destroy();
    const state = { aborted, updates: 0 };
    f.panel.setContent = () => { state.updates++; };
    f.finishLate();
    return state;
  });
  await page.clock.runFor(400);
  expect(await late.jsonValue()).toEqual({ aborted: true, updates: 0 });
  expect(await requests()).toEqual(expected);
});

test('Sanctions search retires visible hits immediately and distinguishes failure from no matches', async ({ page, baseURL }) => {
  const { input, fixture, requests, release, respond } = await sanctionsFixture(page, baseURL!);
  const status = page.locator('.panel-empty[role=status]');
  await fixture.evaluate(f => {
    let updates = 0;
    const markFresh = f.panel.markFresh.bind(f.panel);
    f.panel.markFresh = () => {
      updates++;
      markFresh();
    };
    f.panel.freshCount = () => updates;
  });
  const updates = () => fixture.evaluate(f => f.panel.freshCount());
  await input.fill('Alpha');
  await page.clock.runFor(200);
  await respond('Alpha result');
  await page.clock.runFor(151);
  await expect(page.locator('tbody strong')).toHaveText('Alpha result');
  expect(await updates()).toBe(1);
  await input.fill('Bravo');
  await expect(page.locator('tbody')).toHaveCount(0);
  await expect(status).toHaveText('Searching the SDN list…');
  await page.clock.runFor(400);
  await expect(status).toHaveText('Searching the SDN list…');
  expect(await updates()).toBe(1);
  await fixture.evaluate(f => f.respond(new Response(null, { status: 503 })));
  await page.clock.runFor(151);
  await expect(status).toHaveText('Search unavailable. Please try again.');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Bravo');
  expect(await updates()).toBe(1);
  await input.fill('Charlie');
  await page.clock.runFor(200);
  await fixture.evaluate(f => f.respond(Response.json({ hits: null })));
  await page.clock.runFor(151);
  await expect(status).toHaveText('Search unavailable. Please try again.');
  await input.fill('Delta');
  await page.clock.runFor(200);
  await release();
  await page.clock.runFor(151);
  await expect(page.locator('.panel-empty')).toContainText('No matches for "Delta".');
  expect(await updates()).toBe(2);
  await input.clear();
  await expect(page.locator('.panel-empty')).toContainText('Enter at least one character');
  await page.clock.runFor(400);
  expect(await requests()).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta'].map(q => '/api/sanctions/search?q=' + q + '&limit=50'));
});

test('Sanctions search ignores queued results and late responses even after returning to the same query', async ({ page, baseURL }) => {
  const { input, fixture, requests, respond, release } = await sanctionsFixture(page, baseURL!);
  await input.fill('Queued');
  await page.clock.runFor(200);
  await release();
  await input.fill('Alpha');
  await page.clock.runFor(199);
  await expect(page.locator('.panel-empty[role=status]')).toHaveText('Searching the SDN list…');
  await page.clock.runFor(1);
  await input.fill('Bravo');
  expect(await fixture.evaluate(f => f.signal()?.aborted)).toBe(true);
  await page.clock.runFor(200);
  await input.fill('Alpha');
  await page.clock.runFor(200);
  expect(await requests()).toEqual(['Queued', 'Alpha', 'Bravo', 'Alpha'].map(q => '/api/sanctions/search?q=' + q + '&limit=50'));
  await respond('Current Alpha', 2);
  await page.clock.runFor(151);
  const result = page.locator('tbody strong');
  await expect(result).toHaveText('Current Alpha');
  await respond('Older Alpha');
  await page.clock.runFor(151);
  await expect(result).toHaveText('Current Alpha');
  await fixture.evaluate(f => f.respond(new Response(null, { status: 503 })));
  await page.clock.runFor(151);
  await expect(result).toHaveText('Current Alpha');
});

test('Sanctions search finishing while Vessels is active waits for Search to show the result', async ({ page, baseURL }) => {
  const { input, tab, requests, respond } = await sanctionsFixture(page, baseURL!);
  await input.fill('Alpha');
  await page.clock.runFor(200);
  await tab('Vessels').press('Enter');
  await page.clock.runFor(200);
  await expect(input).toHaveCount(0);
  await respond('Alpha result');
  await page.clock.runFor(200);
  await expect(tab('Vessels')).toBeFocused();
  await expect(page.locator('.panel-empty')).toContainText('No vessel entries returned.');
  await tab('Search').press('Enter');
  await page.clock.runFor(200);
  await expect(input).toHaveValue('Alpha');
  await expect(input).toBeFocused();
  await expect(page.locator('tbody strong')).toHaveText('Alpha result');
  expect(await requests()).toEqual(['/api/sanctions/search?q=Alpha&limit=50', '/api/sanctions/vessels']);
});


for (const kind of ['vessels', 'aircraft'] as const) {
  const label = kind === 'vessels' ? 'Vessels' : 'Aircraft';
  const expected = ['/api/sanctions/' + kind];

  async function pendingList(page: Page, baseURL: string) {
    const { fixture, tab, requests, input } = await sanctionsFixture(page, baseURL, true);
    await tab(label).press('Enter');
    await page.clock.runFor(200);
    await expect(tab(label)).toHaveAttribute('aria-selected', 'true');
    expect(await requests()).toEqual(expected);
    const list = await fixture.evaluateHandle(({ panel, respond }, kind) => {
      const response = Response.json({
        [kind]: [{ name: 'Fixture ' + kind, programs: [], countries: [] }],
        meta: { entryCount: 37 },
      });
      let finish!: () => void;
      const ready = new Promise<void>(resolve => { finish = resolve; });
      const decode = response.json.bind(response);
      let decodes = 0;
      response.json = async () => {
        decodes++;
        await ready;
        return decode();
      };
      let renders = 0;
      const enqueue = panel.setContent.bind(panel);
      panel.setContent = (...args: unknown[]) => {
        renders++;
        return enqueue(...args);
      };
      return {
        headers: () => respond(response),
        finish,
        state: () => ({
          decodes, renders, rows: panel[kind], meta: panel.meta,
          count: panel.getElement().querySelector('.panel-count').textContent,
        }),
      };
    }, kind);
    return { fixture, tab, requests, input, list };
  }

  for (const stage of ['headers', 'decode']) {
    test(`Sanctions list ${kind} ignores late ${stage}`, async ({ page, baseURL }) => {
      const { fixture, list, requests } = await pendingList(page, baseURL!);
      if (stage === 'decode') await list.evaluate(f => f.headers());
      const decodes = stage === 'decode' ? 1 : 0;
      expect(await list.evaluate(f => f.state().decodes)).toBe(decodes);
      await fixture.evaluate(({ panel }) => {
        panel.destroy();
        panel.getElement().remove();
      });
      if (stage === 'headers') await list.evaluate(f => f.headers());
      await list.evaluate(f => f.finish());
      await page.clock.runFor(400);
      const state = await list.evaluate(f => f.state());
      expect(state.decodes, 'late headers must skip decoding').toBe(decodes);
      expect(state.renders, 'late decode must skip rendering').toBe(0);
      expect(state).toEqual({ decodes, renders: 0, rows: [], meta: {}, count: '0' });
      expect(await requests()).toEqual(expected);
    });
  }

  for (const stale of ['detached', 'replaced']) {
    test(`Sanctions list ${kind} ignores ${stale} tab`, async ({ page, baseURL }) => {
      const { fixture, requests } = await sanctionsFixture(page, baseURL!, true);
      await fixture.evaluate(({ panel }, { kind, stale }) => {
        const button = panel.getElement().querySelector('.sanc-tab[data-tab="' + kind + '"]');
        if (stale === 'detached') {
          panel.destroy();
          panel.getElement().remove();
        } else {
          button.replaceWith(button.cloneNode(true));
        }
        if (button.isConnected) throw new Error('Expected a detached tab');
        button.click();
      }, { kind, stale });
      await page.clock.runFor(400);
      expect((await requests()).length, 'detached tab must not request a list').toBe(0);
      expect(await page.evaluate(() => localStorage.getItem('cb:sanctions-tab'))).toBeNull();
      expect(await fixture.evaluate(f => f.panel.activeTab)).toBe('search');
    });
  }

  test(`Sanctions list ${kind} survives a live tab switch`, async ({ page, baseURL }) => {
    const { tab, input, requests, list } = await pendingList(page, baseURL!);
    await list.evaluate(f => f.headers());
    await tab('Search').press('Enter');
    await page.clock.runFor(200);
    await list.evaluate(f => f.finish());
    await page.clock.runFor(200);
    await expect(input).toBeVisible();
    await expect(page.locator('tbody strong')).toHaveCount(0);
    await tab(label).press('Enter');
    await page.clock.runFor(200);
    await expect(page.locator('tbody strong')).toHaveText('Fixture ' + kind);
    await expect(page.locator('.fires-footer')).toContainText('37 entries');
    await expect(page.locator('.panel-count')).toHaveText(kind === 'vessels' ? '1' : '0');
    expect(await page.evaluate(() => localStorage.getItem('cb:sanctions-tab'))).toBe(kind);
    expect(await requests()).toEqual(expected);
  });
}

async function restoredSanctions(page: Page, baseURL: string, kind: 'vessels' | 'aircraft', mode: 'native' | 'controlled' | 'absent') {
  await blockOfflineRequests(page, baseURL);
  await page.goto('/tests/runtime-harness.html');
  const fixture = await page.evaluateHandle(async ({ kind, mode }) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    await load('/src/styles/base-layer.css');
    const { SanctionsPanel } = await load('/src/components/SanctionsPanel.ts');
    const grid = document.createElement('main');
    grid.className = 'panels-grid';
    document.body.replaceChildren(grid);
    localStorage.setItem('cb:sanctions-tab', kind);
    const requests: string[] = [];
    window.fetch = async url => {
      const { pathname, search } = new URL(String(url), location.href);
      requests.push(pathname + search);
      return Response.json({
        [kind]: [{ name: 'Restored ' + kind, countries: [], programs: [] }],
        meta: { entryCount: 41 },
      });
    };

    // Hold observer deliveries across lifecycle changes, including callbacks queued before disconnect.
    const observers = new Map<Element, Set<IntersectionObserverCallback>>();
    class ControlledObserver {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        if (!observers.has(element)) observers.set(element, new Set());
        observers.get(element)!.add(this.callback);
      }
      disconnect() {
        for (const callbacks of observers.values()) callbacks.delete(this.callback);
      }
    }
    if (mode !== 'native') Object.defineProperty(window, 'IntersectionObserver', {
      value: mode === 'controlled' ? ControlledObserver : undefined,
    });
    const panel = new SanctionsPanel();
    const root: HTMLElement = panel.getElement();
    if (mode === 'native') panel.hide();
    grid.append(root);
    const callbacks = () => Array.from(observers.get(root) ?? []);
    const queued = callbacks();
    const observe = (ratios: number[], stale = false) => {
      const bounds = root.getBoundingClientRect();
      const entries = ratios.map(ratio => ({
        target: root, isIntersecting: ratio >= 0, intersectionRatio: Math.max(0, ratio),
        time: performance.now(), boundingClientRect: bounds, rootBounds: null,
        intersectionRect: ratio > 0 ? bounds : new DOMRect(),
      }));
      for (const callback of stale ? queued : callbacks()) callback(entries, {} as IntersectionObserver);
    };
    const background = (hidden: boolean) => {
      Object.defineProperties(document, {
        visibilityState: { configurable: true, value: hidden ? 'hidden' : 'visible' },
        hidden: { configurable: true, value: hidden },
      });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    return { panel, root, grid, requests, observe, background, watching: () => callbacks().length };
  }, { kind, mode });
  return {
    fixture,
    requests: () => fixture.evaluate(f => f.requests),
    selected: page.getByRole('tab', { name: kind === 'vessels' ? 'Vessels' : 'Aircraft' }),
  };
}

for (const kind of ['vessels', 'aircraft'] as const) {
  const expected = ['/api/sanctions/' + kind];
  test(`Sanctions restore ${kind} when shown`, async ({ page, baseURL }) => {
    const { fixture, requests, selected } = await restoredSanctions(page, baseURL!, kind, 'native');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await requests()).toEqual([]);
    await expect(page.locator('.panel')).toBeHidden();
    await fixture.evaluate(f => f.panel.show());
    await expect.poll(async () => (await requests()).length, { message: 'shown list request count', timeout: 1800 }).toBe(1);
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('tbody strong')).toHaveText('Restored ' + kind);
    await expect(page.locator('.fires-footer')).toContainText('41 entries');
    await expect(page.locator('.panel-count')).toHaveText(kind === 'vessels' ? '1' : '0');
    await selected.press('Enter');
    await page.getByRole('tab', { name: 'Search' }).press('Enter');
    await expect(page.getByRole('searchbox')).toBeVisible();
    await selected.press('Enter');
    await expect(page.locator('tbody strong')).toHaveText('Restored ' + kind);
    expect(await requests()).toEqual(expected);
  });

  test(`Sanctions restore ${kind} checks latest intersection`, async ({ page, baseURL }) => {
    const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
    await fixture.evaluate(f => f.observe([0]));
    expect((await requests()).length, 'zero area request count').toBe(0);
    await fixture.evaluate(f => f.observe([1, -1]));
    expect((await requests()).length, 'latest negative request count').toBe(0);
    await fixture.evaluate(f => f.observe([-1, 1]));
    expect(await requests()).toEqual(expected);
    await fixture.evaluate(f => { f.background(true); f.background(false); f.observe([1], true); });
    expect(await fixture.evaluate(f => f.watching()), 'loaded list retained observers').toBe(1);
    expect(await requests()).toEqual(expected);
  });

  test(`Sanctions restore ${kind} waits for foreground`, async ({ page, baseURL }) => {
    const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
    await fixture.evaluate(f => { f.background(true); f.observe([1], true); });
    expect((await requests()).length, 'background request count').toBe(0);
    await fixture.evaluate(f => { f.background(false); f.observe([1], true); });
    expect((await requests()).length, 'stale foreground request count').toBe(0);
    await fixture.evaluate(f => f.observe([1]));
    expect((await requests()).length, 'foreground request count').toBe(1);
    expect(await requests()).toEqual(expected);
  });

  test(`Sanctions restore ${kind} rejects stale visibility`, async ({ page, baseURL }) => {
    const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
    await fixture.evaluate(f => { f.root.remove(); f.observe([1]); });
    expect((await requests()).length, 'detached request count').toBe(0);
    await fixture.evaluate(f => { f.grid.append(f.root); f.panel.hide(); f.observe([1]); });
    expect((await requests()).length, 'hidden request count').toBe(0);
    await fixture.evaluate(f => { f.panel.show(); f.grid.style.visibility = 'hidden'; f.observe([1]); });
    expect((await requests()).length, 'concealed request count').toBe(0);
    await fixture.evaluate(f => { f.grid.style.visibility = ''; f.observe([1]); });
    expect(await requests()).toEqual(expected);
  });

  test(`Sanctions restore ${kind} rejects hidden or detached lists without the visibility API`, async ({ page, baseURL }) => {
    const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
    await fixture.evaluate(f => {
      Object.defineProperty(f.root, 'checkVisibility', { value: undefined });
      f.root.remove();
      f.observe([1]);
    });
    expect((await requests()).length, 'detached list without visibility API').toBe(0);
    await fixture.evaluate(f => { f.grid.append(f.root); f.grid.hidden = true; f.observe([1]); });
    expect((await requests()).length, 'hidden ancestor without visibility API').toBe(0);
    await fixture.evaluate(f => { f.grid.hidden = false; f.observe([1]); });
    expect(await requests()).toEqual(expected);
  });

  test(`Sanctions restore ${kind} releases the observer while backgrounded`, async ({ page, baseURL }) => {
    const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
    const watchers = await fixture.evaluate(f => f.watching());
    await fixture.evaluate(f => f.background(true));
    expect(await fixture.evaluate(f => f.watching()), 'background observers').toBe(watchers - 1);
    expect(await requests()).toEqual([]);
    await fixture.evaluate(f => f.background(false));
    expect(await fixture.evaluate(f => f.watching()), 'foreground observers').toBe(watchers);
    await fixture.evaluate(f => f.observe([1]));
    expect(await requests()).toEqual(expected);
  });

  for (const stop of ['switch', 'destroy']) {
    test(`Sanctions restore ${kind} cancels on ${stop}`, async ({ page, baseURL }) => {
      const { fixture, requests } = await restoredSanctions(page, baseURL!, kind, 'controlled');
      if (stop === 'switch') await page.getByRole('tab', { name: 'Search' }).press('Enter');
      else await fixture.evaluate(f => f.panel.destroy());
      await fixture.evaluate(f => { f.background(true); f.background(false); f.observe([1], true); });
      expect(await fixture.evaluate(f => f.watching()), stop + ' retained observers').toBe(stop === 'switch' ? 1 : 0);
      expect(await requests()).toEqual([]);
    });
  }

  test(`Sanctions restore ${kind} permits explicit activation without observer`, async ({ page, baseURL }) => {
    const { selected, requests } = await restoredSanctions(page, baseURL!, kind, 'absent');
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    expect(await requests()).toEqual([]);
    await selected.press('Enter');
    expect((await requests()).length, 'same-tab request count').toBe(1);
    await expect(page.locator('tbody strong')).toHaveText('Restored ' + kind);
    await selected.press('Enter');
    expect(await requests()).toEqual(expected);
  });
}

async function pendingSanctionsSearch(page: Page, baseURL: string) {
  const controls = await sanctionsFixture(page, baseURL);
  const deadlines = await page.evaluateHandle(() => {
    const browser: Window = window;
    const timers = new Set<number>();
    const schedule = browser.setTimeout.bind(window);
    const cancel = browser.clearTimeout.bind(window);
    browser.setTimeout = (handler, delay, ...args) => {
      const id = schedule(handler, delay, ...args);
      if (delay === 15_000) timers.add(id);
      return id;
    };
    browser.clearTimeout = id => {
      if (id !== undefined) timers.delete(id);
      cancel(id);
    };
    return () => timers.size;
  });
  await controls.input.fill('Alpha');
  await page.clock.runFor(200);
  expect(await controls.requests()).toEqual(['/api/sanctions/search?q=Alpha&limit=50']);
  const signal = await controls.fixture.evaluateHandle(f => f.signal()!);
  return { ...controls, signal, deadlines };
}

for (const stage of ['fetch', 'body']) {
  test(`Sanctions deadline expires during ${stage}`, async ({ page, baseURL }) => {
    const { fixture, input, signal, requests } = await pendingSanctionsSearch(page, baseURL!);
    const late = await fixture.evaluateHandle(f => {
      let finish!: () => void;
      const ready = new Promise<void>(resolve => { finish = resolve; });
      const response = Response.json({ hits: [], meta: { total: 777 } });
      const decode = response.json.bind(response);
      let reads = 0;
      response.json = async () => {
        reads++;
        await ready;
        return decode();
      };
      return { headers: () => f.respond(response), reads: () => reads, finish };
    });
    await page.clock.fastForward(14_900);
    if (stage === 'body') await late.evaluate(f => f.headers());
    const reads = stage === 'body' ? 1 : 0;
    expect(await late.evaluate(f => f.reads())).toBe(reads);
    await page.clock.runFor(99);
    const status = page.locator('.panel-empty[role=status]');
    expect(await status.textContent()).toBe('Searching the SDN list…');
    expect(await signal.evaluate(s => s.aborted)).toBe(false);
    await page.clock.runFor(1);
    expect(await signal.evaluate(s => s.aborted), 'deadline abort').toBe(true);
    await page.clock.runFor(200);
    expect(await status.textContent() === 'Search unavailable. Please try again.', 'deadline unavailable').toBe(true);
    if (stage === 'fetch') await late.evaluate(f => f.headers());
    await late.evaluate(f => f.finish());
    await page.clock.runFor(200);
    expect(await late.evaluate(f => f.reads()), 'stale response reads').toBe(reads);
    expect(await status.textContent(), 'late completion ignored').toBe('Search unavailable. Please try again.');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Alpha');
    expect(await requests()).toHaveLength(1);
  });
}

for (const action of ['success', 'failure', 'replace', 'destroy']) {
  test(`Sanctions deadline clears after ${action}`, async ({ page, baseURL }) => {
    const { fixture, input, signal, deadlines, respond } = await pendingSanctionsSearch(page, baseURL!);
    expect(await deadlines.evaluate(count => count()), 'deadline registered').toBe(1);
    if (action === 'success') await respond('Alpha result');
    if (action === 'failure') await fixture.evaluate(f => f.respond(new Response(null, { status: 503 })));
    if (action === 'replace') await input.fill('Bravo');
    if (action === 'destroy') await fixture.evaluate(f => f.panel.destroy());
    expect(await deadlines.evaluate(count => count()), 'deadline released').toBe(0);
    expect(await signal.evaluate(s => s.aborted)).toBe(action === 'replace' || action === 'destroy');
    if (action === 'replace') {
      await page.clock.runFor(200);
      await respond('Alpha result');
      expect(await deadlines.evaluate(count => count()), 'replacement deadline retained').toBe(1);
      await respond('Bravo result');
      await page.clock.runFor(200);
      await expect(page.locator('tbody strong')).toHaveText('Bravo result');
    }
  });
}

test('Sanctions deadline defers errors on Vessels', async ({ page, baseURL }) => {
  const { tab, input, signal, fixture } = await pendingSanctionsSearch(page, baseURL!);
  await tab('Vessels').press('Enter');
  await page.clock.runFor(200);
  const renders = await fixture.evaluateHandle(({ panel }) => {
    const setContent = panel.setContent.bind(panel);
    let count = 0;
    panel.setContent = (...args: unknown[]) => {
      count++;
      return setContent(...args);
    };
    return () => count;
  });
  await page.clock.fastForward(14_800);
  expect(await renders.evaluate(count => count()), 'inactive renders').toBe(0);
  expect(await signal.evaluate(s => s.aborted), 'deadline abort').toBe(true);
  await page.clock.runFor(200);
  await expect(tab('Vessels')).toBeFocused();
  await expect(page.locator('.panel-empty')).toContainText('No vessel entries returned.');
  await tab('Search').press('Enter');
  await page.clock.runFor(200);
  await expect(input).toHaveValue('Alpha');
  expect(await page.locator('.panel-empty[role=status]').textContent()).toBe('Search unavailable. Please try again.');
});

test('Sanctions deadline preserves replacement during abort', async ({ page, baseURL }) => {
  const { input, signal, requests, respond, fixture } = await pendingSanctionsSearch(page, baseURL!);
  const revoked = await fixture.evaluateHandle(({ panel, signal }) => {
    let released = false;
    signal()!.addEventListener('abort', () => {
      released = panel.searchAbort === null;
      const field = document.querySelector<HTMLInputElement>('.sanc-search-input')!;
      field.value = 'Bravo';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }, { once: true });
    return () => released;
  });
  await page.clock.fastForward(15_000);
  expect(await signal.evaluate(s => s.aborted), 'deadline abort').toBe(true);
  expect(await revoked.evaluate(read => read()), 'deadline revoked').toBe(true);
  await page.clock.runFor(199);
  expect(await page.locator('.panel-empty[role=status]').textContent(), 'replacement stays pending').toBe('Searching the SDN list…');
  await page.clock.runFor(1);
  expect(await requests()).toHaveLength(2);
  await respond('Bravo result', 1);
  await respond('Alpha result');
  await page.clock.runFor(200);
  await expect(input).toHaveValue('Bravo');
  await expect(page.locator('tbody strong')).toHaveText('Bravo result');
});

async function unavailableSanctionsSearch(page: Page, baseURL: string, timeout = false) {
  const controls = await sanctionsFixture(page, baseURL);
  const { input, requests, fixture } = controls;
  const retry = page.getByRole('button', { name: 'Retry search', exact: true });
  const query = ' A & B ';
  const path = '/api/sanctions/search?q=' + encodeURIComponent(query) + '&limit=50';
  const globalRetries = await page.evaluateHandle(() => {
    let count = 0;
    document.addEventListener('cb:panel-retry', () => count++);
    return () => count;
  });
  expect(await retry.count()).toBe(0);
  await input.fill(query);
  await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 4, 'backward'));
  await page.clock.runFor(200);
  expect(await requests()).toEqual([path]);
  expect(await retry.count()).toBe(0);
  if (timeout) await page.clock.fastForward(15_000);
  else await fixture.evaluate(f => f.respond(new Response(null, { status: 503 })));
  await page.clock.runFor(200);
  expect(await retry.count(), 'retry offered').toBe(1);
  expect(await retry.evaluate(el => el.matches('button[type=button]') && !el.closest('[role=status]'))).toBe(true);
  return { ...controls, retry, path, query, globalRetries };
}

for (const method of ['Enter', 'Space', 'pointer']) {
  test(`Sanctions retry via ${method}`, async ({ page, baseURL }) => {
    const { input, retry, path, query, respond, requests, selection, globalRetries } = await unavailableSanctionsSearch(page, baseURL!);
    await page.clock.fastForward(30_000);
    expect(await requests()).toEqual([path]);
    await expect(input).toBeFocused();
    await input.press('Tab');
    await expect(retry).toBeFocused();
    if (method === 'pointer') await retry.click();
    else await page.keyboard.press(method);
    expect(await retry.count(), 'retry consumed').toBe(0);
    expect(await input.evaluate(el => document.activeElement === el), 'retry returns focus').toBe(true);
    expect(await selection()).toEqual([1, 4, 'backward']);
    await expect(input).toHaveValue(query);
    await page.clock.runFor(199);
    expect(await requests()).toEqual([path]);
    await page.clock.runFor(1);
    expect((await requests())[1] === path, 'retry exact query').toBe(true);
    await respond('Retried hit');
    await page.clock.runFor(200);
    expect(await page.locator('tbody strong').allTextContents()).toEqual(['Retried hit']);
    expect(await retry.count()).toBe(0);
    expect(await requests()).toEqual([path, path]);
    expect(await globalRetries.evaluate(read => read())).toBe(0);
  });
}

test('Sanctions retry gets a new deadline after timeout', async ({ page, baseURL }) => {
  const { fixture, input, retry, requests, path, respond, release } = await unavailableSanctionsSearch(page, baseURL!, true);
  await input.press('Enter');
  await page.clock.runFor(200);
  expect(await requests()).toEqual([path]);
  await retry.press('Enter');
  await page.clock.runFor(200);
  expect(await requests()).toEqual([path, path]);
  await respond('Expired hit');
  await page.clock.fastForward(14_999);
  expect(await fixture.evaluate(f => f.signal()!.aborted)).toBe(false);
  expect(await retry.count()).toBe(0);
  await page.clock.runFor(1);
  expect(await fixture.evaluate(f => f.signal()!.aborted)).toBe(true);
  await page.clock.runFor(200);
  expect(await retry.count()).toBe(1);
  await retry.press('Space');
  await page.clock.runFor(200);
  await fixture.evaluate(f => f.finishLate());
  await release();
  await page.clock.runFor(200);
  expect(await retry.count()).toBe(0);
  expect(await page.locator('.panel-empty').textContent()).toContain('No matches');
  expect(await requests()).toEqual([path, path, path]);
});

for (const key of ['Enter', 'Space']) {
  test(`Sanctions retry suppresses held ${key}`, async ({ page, baseURL }) => {
    const { retry, requests } = await unavailableSanctionsSearch(page, baseURL!);
    const suppressed = await retry.evaluate((el, key) => !el.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, repeat: true, key: key === 'Space' ? ' ' : key,
    })), key);
    expect(suppressed, 'repeat suppressed').toBe(true);
    await page.clock.runFor(200);
    expect(await requests()).toHaveLength(1);
  });
}

test('Sanctions retry leaves unrelated focus alone', async ({ page, baseURL }) => {
  const { retry, download, requests, path } = await unavailableSanctionsSearch(page, baseURL!);
  await download.focus();
  await retry.evaluate((el: HTMLButtonElement) => el.click());
  expect(await download.evaluate(el => document.activeElement === el), 'external focus retained').toBe(true);
  await page.clock.runFor(200);
  expect(await requests()).toEqual([path, path]);
});

for (const reason of ['canceled', 'inactive', 'stale', 'destroyed', 'detached', 'changed draft']) {
  test(`Sanctions retry ignores ${reason}`, async ({ page, baseURL }) => {
    const { input, retry, fixture, tab, requests } = await unavailableSanctionsSearch(page, baseURL!);
    const button = (await retry.elementHandle())!;
    if (reason === 'inactive') await tab('Vessels').press('Enter');
    if (reason === 'stale') {
      await input.fill('New query');
      await page.clock.runFor(200);
      await fixture.evaluate(f => f.respond(new Response(null, { status: 502 })));
      await page.clock.runFor(200);
      await retry.evaluate((el, obsolete) => el.after(obsolete), button);
    }
    if (reason === 'destroyed') {
      await fixture.evaluate(f => f.panel.destroy());
      const canceled = await button.evaluate(el => !el.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, repeat: true, key: 'Enter',
      })));
      expect(canceled, 'destroyed button released').toBe(false);
    }
    if (reason === 'detached') await fixture.evaluate(f => f.panel.getElement().remove());
    if (reason === 'changed draft') await input.evaluate((el: HTMLInputElement) => { el.value = 'Uncommitted'; });
    if (reason === 'canceled') await button.evaluate(el => el.addEventListener('click', event => event.preventDefault()));
    const before = (await requests()).length;
    await button.evaluate((el: HTMLButtonElement) => el.click());
    await page.clock.runFor(200);
    expect((await requests()).length, 'retry requests').toBe(before);
    if (reason === 'changed draft') await expect(input).toHaveValue('Uncommitted');
  });
}

test('Sanctions retry leaves body focus alone', async ({ page, baseURL }) => {
  const { input, retry, requests, path } = await unavailableSanctionsSearch(page, baseURL!);
  await input.blur();
  await retry.evaluate((el: HTMLButtonElement) => el.click());
  expect(await page.evaluate(() => document.activeElement === document.body), 'external focus retained').toBe(true);
  await page.clock.runFor(200);
  expect(await requests()).toEqual([path, path]);
});

async function sanctionsOutcome(page: Page, baseURL: string) {
  const controls = await sanctionsFixture(page, baseURL);
  const region = page.locator('.sanc-search-outcome');
  expect(await region.count(), 'live region').toBe(1);
  const node = (await region.elementHandle())!;
  expect(await node.getAttribute('aria-live') === 'polite', 'polite region').toBe(true);
  expect(await node.getAttribute('aria-atomic') === 'true', 'atomic region').toBe(true);
  const changes = await node.evaluateHandle(el => {
    const messages: string[] = [];
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData' && record.target.textContent) messages.push(record.target.textContent);
        for (const added of record.addedNodes) if (added.textContent) messages.push(added.textContent);
      }
    }).observe(el, { childList: true, characterData: true, subtree: true });
    return messages;
  });
  const text = () => node.textContent();
  const messages = () => changes.evaluate(items => items.slice());
  const search = async (query: string) => {
    await controls.input.fill(query);
    await page.clock.runFor(200);
  };
  expect(await text() === '', 'initial outcome').toBe(true);
  return { ...controls, node, text, messages, search };
}

for (const [count, announcement] of [
  [0, 'No SDN matches.'], [1, 'Showing 1 SDN match.'], [3, 'Showing 3 SDN matches.'],
] as const) {
  test(`Sanctions outcome announces ${count} matches`, async ({ page, baseURL }) => {
    const { fixture, node, text, messages, search, input, selection, tab } = await sanctionsOutcome(page, baseURL!);
    await search('Private query');
    await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(1, 4, 'backward'));
    await fixture.evaluate((f, count) => {
      const hits = Array.from({ length: count }, (_, i) => ({
        entry: { type: 'entity', name: 'Private name ' + i, countries: [], programs: [] }, score: 1,
      }));
      f.respond(Response.json({ hits, meta: { entryCount: 91234 } }));
    }, count);
    await page.clock.runFor(149);
    expect(await text() === '', 'before render').toBe(true);
    await page.clock.runFor(2);
    expect(await text() === announcement, 'after render').toBe(true);
    expect(await page.locator('tbody strong').count()).toBe(count);
    if (!count) await expect(page.locator('.panel-empty')).toContainText('Private query');
    expect(await node.evaluate(el => el.isConnected && !el.closest('[hidden],[inert],[aria-hidden=true]'))).toBe(true);
    await expect(input).toBeFocused();
    expect(await selection()).toEqual([1, 4, 'backward']);
    await tab('Search').press('Enter');
    await page.clock.runFor(200);
    expect(await messages()).toEqual([announcement]);
  });
}

test('Sanctions outcome repeats equal counts after an edit', async ({ page, baseURL }) => {
  const { search, input, respond, messages, text } = await sanctionsOutcome(page, baseURL!);
  await search('First');
  await respond('Old');
  await page.clock.runFor(200);
  await input.fill('Second');
  expect(await text() === '', 'edit clears outcome').toBe(true);
  await page.clock.runFor(200);
  await respond('New');
  await page.clock.runFor(200);
  expect(await messages()).toEqual(['Showing 1 SDN match.', 'Showing 1 SDN match.']);
  await input.clear();
  expect(await text()).toBe('');
});

test('Sanctions outcome waits for Search', async ({ page, baseURL }) => {
  const { search, respond, messages, text, tab, fixture } = await sanctionsOutcome(page, baseURL!);
  await search('First');
  await respond('Old');
  await page.clock.runFor(200);
  await tab('Vessels').press('Enter');
  expect(await text() === '', 'tab clears outcome').toBe(true);
  await page.clock.runFor(200);
  expect(await text() === '', 'inactive outcome').toBe(true);
  await tab('Search').press('Enter');
  await page.clock.runFor(200);
  expect(await text()).toBe('Showing 1 SDN match.');
  await search('Second');
  await tab('Vessels').press('Enter');
  await page.clock.runFor(200);
  await fixture.evaluate(f => f.finishLate());
  await page.clock.runFor(200);
  expect(await text() === '', 'inactive outcome').toBe(true);
  await tab('Search').press('Enter');
  await page.clock.runFor(200);
  expect(await messages()).toEqual(['Showing 1 SDN match.', 'Showing 1 SDN match.', 'No SDN matches.']);
});

test('Sanctions outcome drops stale work', async ({ page, baseURL }) => {
  const { search, release, respond, fixture, messages, download } = await sanctionsOutcome(page, baseURL!);
  await search('Queued');
  await release();
  await search('Stale');
  await search('Current');
  await fixture.evaluate(f => f.respond(new Response(null, { status: 503 }), 1));
  await page.clock.runFor(200);
  await page.getByRole('button', { name: 'Retry search' }).press('Enter');
  await page.clock.runFor(200);
  await download.focus();
  await respond('Obsolete');
  await page.clock.runFor(200);
  expect(await messages()).toEqual([]);
  await respond('Current');
  await page.clock.runFor(200);
  expect(await messages()).toEqual(['Showing 1 SDN match.']);
  await expect(download).toBeFocused();
});

test('Sanctions outcome ignores teardown', async ({ page, baseURL }) => {
  const { search, fixture, release, messages } = await sanctionsOutcome(page, baseURL!);
  await search('Queued');
  await release();
  await fixture.evaluate(f => f.panel.destroy());
  await page.clock.runFor(200);
  expect(await messages()).toEqual([]);
});

test('Sanctions outcome ignores duplicate presentation', async ({ page, baseURL }) => {
  const { search, fixture, respond, messages } = await sanctionsOutcome(page, baseURL!);
  await search('Private query');
  await respond('Private name');
  await page.clock.runFor(200);
  const row = await page.locator('tbody strong').elementHandle();
  await fixture.evaluate(({ panel }) => {
    panel.invalidateContentCache();
    panel.render();
  });
  await page.clock.runFor(200);
  expect(await row!.evaluate(el => el.isConnected)).toBe(false);
  expect((await messages()).length, 'announcements').toBe(1);
});
