import { expect, test, type Locator } from '@playwright/test';

for (const language of ['en', 'ru', 'ar']) test(`desktop toolbar reports playback until Live or Close (${language})`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
  });
  await page.goto('/tests/runtime-harness.html');
  await page.addStyleTag({ url: '/src/styles/main.css' });
  await page.addStyleTag({ url: '/src/styles/window-chrome.css' });
  const labels = await page.evaluate(async locale => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    localStorage.setItem('i18nextLng', locale);
    const { initI18n, t } = await load('/src/services/i18n.ts');
    await initI18n();
    const { getMode, setMode } = await load('/src/services/mode-manager.ts');
    const { buildDesktopLayout } = await load('/src/app/layout/html.ts');
    const { EventHandlerManager } = await load('/src/app/event-handlers.ts');
    const { saveSnapshot } = await load('/src/services/storage.ts');
    setMode(locale === 'en' ? null : 'ghost');
    document.body.className = 'is-desktop-macos';
    document.body.dataset.appMode = getMode() ?? '';
    document.body.innerHTML = `<div id="app">${buildDesktopLayout({ isDesktopApp: true, panelSettings: {}, updateState: null })}</div>`;
    const handlers = new EventHandlerManager({
      container: document.querySelector('#app'), panels: {}, newsPanels: {},
    }, { loadAllData: async () => {} });
    handlers.startHeaderClock();
    handlers.setupPlaybackControl();
    await saveSnapshot({ timestamp: Date.now() - 60000, events: [], predictions: [], marketPrices: {}, hotspotLevels: {} });
    return { live: t('header.live'), historical: t('components.playback.historicalPlayback') };
  }, language);

  await expect(page.locator('html')).toHaveAttribute('lang', language);
  const status = page.locator('.mac-toolbar-status');
  const check = async (historical: boolean) => {
    const expected = historical ? labels.historical : labels.live;
    await expect(status).toBeVisible();
    await expect(status).toHaveRole('status');
    expect((await status.innerText()).trim()).toBe(expected);
    const accessible = await status.ariaSnapshot();
    expect(accessible).toContain(expected);
    expect(accessible).not.toContain(historical ? labels.live : labels.historical);
    await expect(page.locator('.mac-content-toolbar #headerClock')).toHaveText(/UTC$/);
    await expect(page.locator('body')).toHaveAttribute('data-app-mode', language === 'en' ? '' : 'ghost');
  };
  const toggle = page.locator('.playback-toggle');
  const dot = page.locator('.playback-dot');
  await check(false);
  await toggle.click();
  await dot.press('Enter');
  await check(true);
  await toggle.click();
  await expect(page.locator('.playback-panel')).toBeHidden();
  await check(true);
  await toggle.click();
  await expect(dot).toBeVisible();
  await page.locator('.playback-live').press('Enter');
  await check(false);
  await dot.press('Enter');
  await check(true);
  await page.locator('.playback-close').press('Enter');
  await check(false);
});

test('fixed alert chrome stays clear of web header controls', async ({ page }) => {
  await page.goto('/tests/runtime-harness.html');
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `/src/styles/main.css?alert-chrome=${Date.now()}`;
      link.addEventListener('load', () => resolve(), { once: true });
      link.addEventListener('error', () => reject(new Error('main.css failed to load')), { once: true });
      document.head.append(link);
    });

    document.body.innerHTML = `
      <div class="eew-status-bar eew-bar-red">
        <div class="eew-bar-main"><span class="eew-bar-subtitle">Safety review</span></div>
      </div>
      <div class="just-in-rail">
        <div class="just-in-row"><span class="just-in-src">correlation</span><span class="just-in-title">Breaking signal</span></div>
      </div>
      <div id="app">
        <header class="header"><span>Crystal Ball</span><button id="primaryControl">Primary control</button></header>
      </div>
    `;
    document.documentElement.style.setProperty('--web-header-h', '64px');
  });

  const geometry = await page.evaluate(() => {
    const box = (selector: string) => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
    };
    const control = document.querySelector('#primaryControl')!;
    const controlRect = control.getBoundingClientRect();
    const hit = document.elementFromPoint(
      controlRect.left + controlRect.width / 2,
      controlRect.top + controlRect.height / 2,
    );
    return {
      app: box('#app'),
      eew: box('.eew-status-bar'),
      header: box('.header'),
      headerHeight: document.querySelector('.header')!.getBoundingClientRect().height,
      justIn: box('.just-in-rail'),
      controlReceivesPointer: hit === control || control.contains(hit),
    };
  });

  expect(geometry.app.top).toBeGreaterThanOrEqual(geometry.eew.bottom);
  expect(geometry.headerHeight).toBe(64);
  expect(geometry.justIn.top).toBeGreaterThanOrEqual(geometry.header.bottom);
  expect(geometry.controlReceivesPointer).toBe(true);
});

test.describe('Just In keyboard', () => {
  test.use({ serviceWorkers: 'block' });

  async function publish(index: number) {
    const path = '/src/services/unified-alerts.ts';
    const { unifiedAlertStore } = await import(/* @vite-ignore */ path);
    unifiedAlertStore.ingest([{
      id: `key-${index}`, source: 'hazard', severity: 'medium', timestamp: Date.now(),
      title: `Synthetic hazard ${index}`, body: 'Offline fixture', location: { lat: index, lon: 0 },
      relevanceScore: 0, acknowledged: false, pinned: false,
    }], { live: false });
  }

  test.beforeEach(async ({ page, baseURL }) => {
    await page.clock.install();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    await page.evaluate(async () => {
      const path = '/src/components/JustInRail.ts';
      const { JustInRail } = await import(/* @vite-ignore */ path);
      document.body.className = 'home-shell-active';
      document.body.innerHTML = '<button id="after">After</button>';
      new JustInRail().mount(document.body);
      document.body.insertAdjacentHTML('afterbegin', '<button id="before">Before</button>');
      document.body.dataset.routes = '';
      document.body.dataset.enter = '';
      document.addEventListener('cb:open-panel', event => { document.body.dataset.routes += (event as CustomEvent).detail.panelKey; });
      document.addEventListener('cb:focus-map', event => { document.body.dataset.routes += (event as CustomEvent).detail.lat; });
      document.addEventListener('keydown', event => {
        if (event.key === 'Enter') document.body.dataset.enter += 'Enter';
      });
    });
    for (const index of [1, 2, 3]) await page.evaluate(publish, index);
    const rows = page.locator('.just-in-row');
    await expect(rows).toHaveCount(3);
    expect(await rows.first().evaluate(row => row.tagName), 'Just In rows must be native buttons').toBe('BUTTON');
    await rows.evaluateAll(nodes => Promise.all(nodes.flatMap(row => row.getAnimations().map(a => a.finished))));
    await page.locator('#before').focus();
  });

  test('routes native activation once', async ({ page }) => {
    const rows = page.locator('.just-in-row');
    const routes = () => page.locator('body').getAttribute('data-routes');
    for (const index of [3, 2, 1]) {
      await page.keyboard.press('Tab');
      await expect(page.locator(`[data-alert-id="key-${index}"]`)).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(page.locator('#after')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(rows.last()).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await routes(), 'Held Enter routes once').toBe('situation-awareness1');
    expect(await page.locator('body').getAttribute('data-enter'), 'Enter must not reach the document HUD handler').toBe('');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Space');
    await rows.first().click();
    expect(await routes()).toBe('situation-awareness1situation-awareness2situation-awareness3');
  });

  test('retains focus and name while fading', async ({ page }) => {
    await page.keyboard.press('Tab');
    const row = page.locator('.just-in-row').first();
    await expect(row, 'Age must not change the alert name').toHaveAccessibleName(/^hazard Synthetic hazard 3$/i, { timeout: 1500 });
    await page.clock.fastForward(26_000);
    await expect(row).toHaveClass(/fading/);
    await expect(row).toBeFocused();
    await expect(row, 'Age must not change the alert name').toHaveAccessibleName(/^hazard Synthetic hazard 3$/i, { timeout: 1500 });
    await row.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
    expect(await row.evaluate(node => getComputedStyle(node).opacity), 'Fading focus remains opaque').toBe('1');
    expect(await row.evaluate(node => getComputedStyle(node).outlineStyle)).not.toBe('none');
  });

  test('yields to covering overlays', async ({ page }) => {
    for (const overlay of ['country-brief-overlay active', 'corr-overlay']) {
      await page.keyboard.press('Tab');
      const row = page.locator('.just-in-row').first();
      await expect(row).toBeFocused();
      await page.evaluate(className => {
        const cover = document.createElement('div');
        cover.id = 'cover';
        cover.className = className;
        document.body.append(cover);
      }, overlay);
      expect(await row.evaluate(node => getComputedStyle(node).visibility), 'Covered alerts leave Tab order').toBe('hidden');
      await row.evaluate(node => (node as HTMLButtonElement).click());
      expect(await page.locator('body').getAttribute('data-routes'), 'Covered alerts must not activate').toBe('');
      await page.locator('#before').focus();
      await page.keyboard.press('Tab');
      await expect(page.locator('#after')).toBeFocused();
      await page.locator('#cover').evaluate(node => node.remove());
      await page.locator('#before').focus();
    }
    await page.keyboard.press('Tab');
    await expect(page.locator('.just-in-row').first()).toBeFocused();
  });

  test('rejects expired and evicted activations', async ({ page }) => {
    const rows = page.locator('.just-in-row');
    await page.locator('#after').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(rows.last()).toBeFocused();
    const evicted = await rows.last().evaluateHandle(node => node as HTMLButtonElement);
    await page.keyboard.down('Space');
    await page.evaluate(publish, 4);
    await expect(page.locator('[data-alert-id="key-4"]')).toBeVisible();
    await expect(page.locator('[data-alert-id="key-1"]')).toHaveCount(0);
    await page.keyboard.up('Space');
    await evicted.evaluate(node => node.click());
    expect(await page.locator('body').getAttribute('data-routes'), 'Evicted alerts must not activate').toBe('');
    await page.locator('#before').focus();
    await page.keyboard.press('Tab');
    await expect(rows.first()).toBeFocused();
    const expired = await rows.first().evaluateHandle(node => node as HTMLButtonElement);
    await page.keyboard.down('Space');
    await page.clock.fastForward(36_000);
    await expect(rows).toHaveCount(0);
    await page.keyboard.up('Space');
    await expired.evaluate(node => node.click());
    expect(await page.locator('body').getAttribute('data-routes'), 'Expired alerts must not activate').toBe('');
  });
});

test('macOS Just In rail stays below the dynamic alert stack', async ({ page }) => {
  await page.goto('/tests/runtime-harness.html');
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `/src/styles/main.css?alert-chrome=${Date.now()}`;
      link.addEventListener('load', () => resolve(), { once: true });
      link.addEventListener('error', () => reject(new Error('main.css failed to load')), { once: true });
      document.head.append(link);
    });

    document.body.classList.add('is-desktop-macos');
    document.body.innerHTML = `
      <div class="eew-status-bar eew-bar-red">
        <div class="eew-bar-main"><span class="eew-bar-subtitle">Safety review</span></div>
      </div>
      <div class="just-in-rail">
        <div class="just-in-row"><span class="just-in-src">correlation</span><span class="just-in-title">Breaking signal</span></div>
      </div>
    `;
  });

  const geometry = await page.evaluate(() => {
    const eew = document.querySelector('.eew-status-bar')!.getBoundingClientRect();
    const justIn = document.querySelector('.just-in-rail')!.getBoundingClientRect();
    return { eewBottom: eew.bottom, justInTop: justIn.top };
  });

  expect(geometry.justInTop).toBeGreaterThanOrEqual(geometry.eewBottom);
});

for (const surface of ['desktop', 'web']) {
  for (const dir of ['ltr', 'rtl']) test(`Just In alerts retain both gutters across resize (${surface} ${dir})`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 960, height: 480 });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    await page.addStyleTag({ url: '/src/styles/home-shell.css' });
    await page.evaluate(async ({ surface, dir }) => {
      const path = '/src/components/JustInRail.ts';
      const { JustInRail } = await import(/* @vite-ignore */ path);
      document.documentElement.dir = dir;
      document.body.classList.toggle('is-desktop-macos', surface === 'desktop');
      document.body.innerHTML = '<div data-panel="situation-awareness"></div>';
      document.addEventListener('cb:open-panel', event => {
        document.body.dataset.opened = (event as CustomEvent).detail.panelKey;
      });
      new JustInRail().mount(document.body);
    }, { surface, dir });
    const rows = page.locator('.just-in-rail > .just-in-row');
    await expect(rows).toHaveCount(0);
    for (const count of [1, 2, 3]) {
      await page.evaluate(async index => {
        const path = '/src/services/unified-alerts.ts';
        const { unifiedAlertStore } = await import(/* @vite-ignore */ path);
        unifiedAlertStore.ingest([{
          id: `fixture-width-${index}`, source: 'hazard', severity: 'medium', timestamp: Date.now(),
          title: `Synthetic hazard with a deliberately long title that requires truncation ${index}`,
          body: 'Offline fixture', relevanceScore: 0, acknowledged: false, pinned: false,
        }], { live: false });
      }, count);
      await expect(rows).toHaveCount(count);
      await rows.evaluateAll(nodes => Promise.all(nodes.flatMap(node => node.getAnimations().map(a => a.finished))));
      for (const width of [960, 320, 960]) {
        await page.setViewportSize({ width, height: 480 });
        for (const home of [false, true]) {
          await page.evaluate(active => document.body.classList.toggle('home-shell-active', active), home);
          const boxes = await rows.evaluateAll(nodes => nodes.map(node => {
            const box = node.getBoundingClientRect();
            const fields = ['src', 'title', 'ago'].every(name => {
              const field = node.querySelector(`.just-in-${name}`)!;
              const rect = field.getBoundingClientRect();
              return field.textContent && rect.width > 0 && rect.height > 0 &&
                rect.left >= box.left && rect.right <= box.right && rect.top >= box.top && rect.bottom <= box.bottom;
            });
            return {
              gutter: Math.min(box.left, innerWidth - box.right),
              width: box.width, fields, vertical: box.top >= 0 && box.bottom <= innerHeight,
              hit: node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
            };
          }));
          expect(boxes).toHaveLength(count);
          for (const box of boxes) {
            expect(box.gutter, `Just In gutter at ${width}px (${surface} ${dir})`).toBeGreaterThanOrEqual(12);
            expect(box).toMatchObject({ width: Math.min(360, width - 24), fields: true, vertical: true, hit: true });
          }
          if (count === 3 && width === 320) {
            await rows.first().click();
            if (home) await expect(page.locator('body')).toHaveAttribute('data-opened', 'situation-awareness');
            else await expect(page.locator('[data-panel="situation-awareness"]')).toHaveClass(/panel-alert-flash/);
          }
        }
      }
    }
  });
}

test('measured warning shelf leaves the Just In rail clear of the desktop summary control', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 520 });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1(?::|\/))/, (route) => route.abort());
  await page.goto('/tests/runtime-harness.html');
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/src/styles/main.css';
      link.addEventListener('load', () => resolve(), { once: true });
      link.addEventListener('error', () => reject(new Error('main.css failed to load')), { once: true });
      document.head.append(link);
    });
    const layoutPath = '/src/app/layout/html.ts';
    const stackPath = '/src/components/NotificationStack.ts';
    const summaryPath = '/src/components/SummaryStrip.ts';
    const { buildDesktopLayout } = await import(/* @vite-ignore */ layoutPath);
    const { NotificationStack } = await import(/* @vite-ignore */ stackPath);
    const { SummaryStrip } = await import(/* @vite-ignore */ summaryPath);
    document.body.className = 'is-desktop-macos';
    document.body.innerHTML = `<div id="app">${buildDesktopLayout({
      isDesktopApp: true,
      panelSettings: { weather: { name: 'Weather QA', enabled: true } },
      updateState: null,
    })}</div><div class="just-in-rail"><button class="just-in-row" type="button">Just In</button></div>`;
    const main = document.querySelector<HTMLElement>('.main-content')!;
    const strip = new SummaryStrip({
      subscribeStatus: () => () => {},
      onStatusClick: () => {
        const action = document.querySelector<HTMLElement>('#summary-action')!;
        action.dataset.hits = String(Number(action.dataset.hits ?? 0) + 1);
      },
      onAlertsClick: () => {},
      onFreshnessClick: () => {},
      onRegimeClick: () => {},
    });
    const summary: HTMLElement = strip.getElement();
    summary.querySelector<HTMLElement>('[data-seg="status"]')!.id = 'summary-action';
    main.insertBefore(summary, document.querySelector('#panelsGrid'));
    document.querySelector<HTMLElement>('#panelsGrid')!.style.minHeight = '1600px';
    document.querySelector('.just-in-row')!.addEventListener('click', (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.dataset.hits = String(Number(button.dataset.hits ?? 0) + 1);
    });
    new NotificationStack().mount();
  });

  const seed = async (count: number) => {
    await page.evaluate((rows) => {
      const shelf = document.querySelector<HTMLElement>('#cb-notification-stack')!;
      shelf.replaceChildren(...Array.from({ length: rows }, (_, index) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.textContent = `Warning ${index}`;
        row.style.cssText = 'min-height:48px;flex-shrink:0;pointer-events:auto';
        return row;
      }));
      document.querySelector<HTMLElement>('.main-content')!.scrollTop = 700;
    }, count);
    await page.waitForFunction(() => {
      const shelf = document.querySelector<HTMLElement>('#cb-notification-stack')!;
      const published = Number.parseFloat(getComputedStyle(document.documentElement)
        .getPropertyValue('--notification-stack-h'));
      return Math.abs(shelf.getBoundingClientRect().height - published) < 1;
    });
  };

  for (const collapsed of [false, true]) {
    await page.evaluate((value) => document.body.classList.toggle('sidebar-collapsed', value), collapsed);
    for (const count of [20, 1]) {
      await seed(count);
      const geometry = await page.evaluate(() => {
        const shelf = document.querySelector('#cb-notification-stack')!.getBoundingClientRect();
        const rail = document.querySelector('.just-in-rail')!.getBoundingClientRect();
        const summary = document.querySelector('.cb-summary-strip')!.getBoundingClientRect();
        const action = document.querySelector<HTMLElement>('#summary-action')!;
        const button = action.getBoundingClientRect();
        const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
        return {
          shelfBottom: shelf.bottom,
          shelfHeight: shelf.height,
          railTop: rail.top,
          summaryTop: summary.top,
          summaryBottom: summary.bottom,
          actionHit: hit === action || action.contains(hit),
        };
      });
      console.log('UX034_GEOMETRY', { collapsed, count, ...geometry });
      expect(geometry.shelfHeight, `warning count ${count}`).toBeGreaterThan(0);
      expect(geometry.summaryTop, `sidebar collapsed=${collapsed}, count=${count}`).toBeGreaterThanOrEqual(geometry.shelfBottom - 1);
      expect(geometry.railTop, `sidebar collapsed=${collapsed}, count=${count}`).toBeGreaterThanOrEqual(geometry.summaryBottom - 1);
      expect(geometry.actionHit, `sidebar collapsed=${collapsed}, count=${count}`).toBe(true);
      await page.locator('#summary-action').click();
      await page.locator('.just-in-row').click();
    }
  }
  await expect(page.locator('#summary-action')).toHaveAttribute('data-hits', '4');
  await expect(page.locator('.just-in-row')).toHaveAttribute('data-hits', '4');

  await seed(20);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:summary-strip-toggled', { detail: { enabled: false } })));
  await expect(page.locator('.cb-summary-strip')).toHaveAttribute('hidden', '');
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const hidden = await page.evaluate(() => ({
    shelfBottom: document.querySelector('#cb-notification-stack')!.getBoundingClientRect().bottom,
    railTop: document.querySelector('.just-in-rail')!.getBoundingClientRect().top,
    summaryHeight: document.querySelector('.cb-summary-strip')!.getBoundingClientRect().height,
  }));
  console.log('UX034_HIDDEN_SUMMARY', hidden);
  expect(hidden.summaryHeight).toBe(0);
  expect(Math.abs(hidden.railTop - hidden.shelfBottom - 8)).toBeLessThanOrEqual(1);
  await page.locator('.just-in-row').click();
  await expect(page.locator('.just-in-row')).toHaveAttribute('data-hits', '5');

  await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:summary-strip-toggled', { detail: { enabled: true } })));
  await expect(page.locator('.cb-summary-strip')).not.toHaveAttribute('hidden', '');
  await expect(page.locator('.cb-summary-strip')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const rail = document.querySelector('.just-in-rail')!.getBoundingClientRect();
    const summary = document.querySelector('.cb-summary-strip')!.getBoundingClientRect();
    return rail.top - summary.bottom;
  })).toBeGreaterThanOrEqual(0);
});

test('macOS alert chrome uses neutral material and amber stale-data hierarchy', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/tests/runtime-harness.html');
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `/src/styles/main.css?alert-chrome=${Date.now()}`;
      link.addEventListener('load', () => resolve(), { once: true });
      link.addEventListener('error', () => reject(new Error('main.css failed to load')), { once: true });
      document.head.append(link);
    });

    document.body.classList.add('is-desktop-macos');
    document.body.innerHTML = `
      <div class="eew-status-bar eew-bar-red">
        <button class="eew-bar-main" type="button" aria-expanded="false">
          <span class="eew-bar-label">Severe weather</span>
          <span class="eew-bar-subtitle">A saved place is affected</span>
        </button>
        <div class="eew-bar-drag-region" aria-hidden="true"></div>
        <div class="eew-bar-expanded"><span class="eew-bar-context">Severe weather affects a saved place</span></div>
      </div>
      <div class="alert-shelf" id="cb-notification-stack">
        <div class="cb-offline-staleness-banner" data-status="stale">
          <span class="cb-osb-icon" aria-hidden="true">!</span>
          <span class="cb-osb-text">
            <span class="cb-osb-label">Viewing cached data.</span>
            <span class="cb-osb-subtext">Last updated 30m ago</span>
          </span>
          <span class="cb-osb-actions">
            <button class="cb-osb-reset" type="button" aria-label="Clear cache and reload">↻</button>
            <button class="cb-osb-dismiss" type="button" aria-label="Dismiss staleness notice">×</button>
          </span>
        </div>
      </div>
    `;
  });

  const appearance = await page.evaluate(async () => {
    const status = document.querySelector<HTMLElement>('.eew-status-bar')!;
    const statusLabel = document.querySelector<HTMLElement>('.eew-bar-label')!;
    const dragRegion = document.querySelector<HTMLElement>('.eew-bar-drag-region')!;
    const expanded = document.querySelector<HTMLElement>('.eew-bar-expanded')!;
    const context = document.querySelector<HTMLElement>('.eew-bar-context')!;
    const banner = document.querySelector<HTMLElement>('.cb-offline-staleness-banner')!;
    const label = document.querySelector<HTMLElement>('.cb-osb-label')!;
    const subtext = document.querySelector<HTMLElement>('.cb-osb-subtext')!;
    const actions = [...document.querySelectorAll<HTMLElement>('.cb-osb-actions button')];
    const statusStyle = getComputedStyle(status);
    const dragRect = dragRegion.getBoundingClientRect();
    const parseRgb = (value: string): [number, number, number] => {
      const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
      return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0];
    };
    const luminance = (rgb: [number, number, number]): number => {
      const channels = rgb.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
    };
    const contrast = (foreground: [number, number, number], background: [number, number, number]): number => {
      const first = luminance(foreground);
      const second = luminance(background);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };
    const blend = (
      foreground: [number, number, number],
      background: [number, number, number],
      alpha: number,
    ): [number, number, number] => foreground.map(
      (channel, index) => channel * alpha + background[index]! * (1 - alpha),
    ) as [number, number, number];

    banner.style.transition = 'none';
    expanded.style.transition = 'none';
    label.style.transition = 'none';
    subtext.style.transition = 'none';
    statusLabel.style.transition = 'none';
    banner.dataset.status = 'offline';
    const offlineStyle = getComputedStyle(banner);
    const offlineBackground = parseRgb(offlineStyle.backgroundColor);
    const offlineColor = parseRgb(offlineStyle.color);
    const subtextStyle = getComputedStyle(subtext);
    const subtextColor = parseRgb(subtextStyle.color);
    const subtextOpacity = Number.parseFloat(subtextStyle.opacity);

    const darkAppearance = {
      statusBackground: statusStyle.backgroundColor,
      statusBackgroundImage: statusStyle.backgroundImage,
      statusBorderBottom: statusStyle.borderBottomWidth,
      statusRadius: Number.parseFloat(statusStyle.borderTopLeftRadius),
      statusLabelColor: getComputedStyle(statusLabel).color,
      dragWidth: dragRect.width,
      bannerColor: offlineStyle.color,
      labelColor: getComputedStyle(label).color,
      subtextColor: subtextStyle.color,
      actionSizes: actions.map((action) => {
        const rect = action.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      }),
      offlineContrast: contrast(offlineColor, offlineBackground),
      offlineSubtextContrast: contrast(
        blend(subtextColor, offlineBackground, subtextOpacity),
        offlineBackground,
      ),
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    };

    status.style.transition = 'none';
    document.body.dataset.theme = 'light';
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const lightStatusStyle = getComputedStyle(status);
    const lightExpandedStyle = getComputedStyle(expanded);
    const lightStatusBackground = parseRgb(lightStatusStyle.backgroundColor);
    const lightExpandedBackground = parseRgb(lightExpandedStyle.backgroundColor);
    const statusContrastFor = (className: string): number => {
      status.className = `eew-status-bar ${className}`;
      return contrast(parseRgb(getComputedStyle(statusLabel).color), lightStatusBackground);
    };
    const lightContrasts = {
      blueTitlebar: statusContrastFor('eew-bar-blue'),
      amberTitlebar: statusContrastFor('eew-bar-yellow'),
      redTitlebar: statusContrastFor('eew-bar-red'),
      expandedContext: contrast(parseRgb(getComputedStyle(context).color), lightExpandedBackground),
      staleBanner: 0,
      staleSubtext: 0,
      offlineBanner: 0,
      offlineSubtext: 0,
    };
    banner.dataset.status = 'stale';
    const lightStaleStyle = getComputedStyle(banner);
    const lightStaleSubtextStyle = getComputedStyle(subtext);
    const lightBannerBackground = parseRgb(lightStaleStyle.backgroundColor);
    lightContrasts.staleBanner = contrast(parseRgb(lightStaleStyle.color), lightBannerBackground);
    lightContrasts.staleSubtext = contrast(
      blend(
        parseRgb(lightStaleSubtextStyle.color),
        lightBannerBackground,
        Number.parseFloat(lightStaleSubtextStyle.opacity),
      ),
      lightBannerBackground,
    );
    banner.dataset.status = 'offline';
    const lightOfflineStyle = getComputedStyle(banner);
    const lightOfflineSubtextStyle = getComputedStyle(subtext);
    lightContrasts.offlineBanner = contrast(parseRgb(lightOfflineStyle.color), lightBannerBackground);
    lightContrasts.offlineSubtext = contrast(
      blend(
        parseRgb(lightOfflineSubtextStyle.color),
        lightBannerBackground,
        Number.parseFloat(lightOfflineSubtextStyle.opacity),
      ),
      lightBannerBackground,
    );
    status.className = 'eew-status-bar eew-bar-red';
    banner.dataset.status = 'stale';
    return {
      ...darkAppearance,
      lightStatusBackground: lightStatusStyle.backgroundColor,
      lightExpandedBackground: lightExpandedStyle.backgroundColor,
      lightContrasts,
    };
  });

  expect(appearance.statusBackground).not.toBe('rgba(220, 38, 38, 0.92)');
  expect(appearance.statusBackgroundImage).not.toBe('none');
  expect(appearance.statusBorderBottom).toBe('0px');
  expect(appearance.statusRadius).toBeGreaterThanOrEqual(6);
  expect(appearance.statusLabelColor).not.toBe('rgb(255, 255, 255)');
  expect(appearance.dragWidth).toBeGreaterThanOrEqual(64);
  expect(appearance.bannerColor).not.toBe('rgb(255, 255, 255)');
  expect(appearance.labelColor).not.toBe('rgb(255, 255, 255)');
  expect(appearance.subtextColor).not.toBe('rgb(255, 255, 255)');
  for (const size of appearance.actionSizes) {
    expect(size.width).toBeGreaterThanOrEqual(28);
    expect(size.height).toBeGreaterThanOrEqual(28);
  }
  expect(appearance.offlineContrast).toBeGreaterThanOrEqual(4.5);
  expect(appearance.offlineSubtextContrast).toBeGreaterThanOrEqual(4.5);
  expect(appearance.lightStatusBackground).toContain('242');
  expect(appearance.lightExpandedBackground).toBe('rgb(255, 255, 255)');
  for (const [surface, ratio] of Object.entries(appearance.lightContrasts)) {
    expect(ratio, `${surface} contrast`).toBeGreaterThanOrEqual(4.5);
  }
  expect(appearance.documentWidth).toBeLessThanOrEqual(appearance.viewportWidth);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.cb-offline-staleness-banner')).toHaveCSS('animation-name', 'none');

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileGeometry = await page.evaluate(() => {
    const shelf = document.querySelector<HTMLElement>('#cb-notification-stack')!.getBoundingClientRect();
    const banner = document.querySelector<HTMLElement>('.cb-offline-staleness-banner')!.getBoundingClientRect();
    return {
      shelfLeft: shelf.left,
      bannerLeft: banner.left,
      bannerRight: banner.right,
      viewportWidth: window.innerWidth,
    };
  });
  expect(mobileGeometry.shelfLeft).toBe(0);
  expect(mobileGeometry.bannerLeft).toBeLessThanOrEqual(8.5);
  expect(mobileGeometry.bannerRight).toBeLessThanOrEqual(mobileGeometry.viewportWidth);
});

for (const dir of ['ltr', 'rtl']) test(`desktop playback stays clickable above the map and below warnings (${dir})`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
  });
  await page.goto('/tests/runtime-harness.html');
  await page.addStyleTag({ url: '/src/styles/main.css' });
  await page.addStyleTag({ url: '/src/styles/window-chrome.css' });
  await page.evaluate(async direction => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { buildDesktopLayout } = await load('/src/app/layout/html.ts');
    const { PlaybackControl } = await load('/src/components/PlaybackControl.ts');
    const { NotificationStack } = await load('/src/components/NotificationStack.ts');
    const { SummaryStrip } = await load('/src/components/SummaryStrip.ts');
    const { DeckGLMap } = await load('/src/components/DeckGLMap.ts');
    const { saveSnapshot } = await load('/src/services/storage.ts');
    document.documentElement.dir = direction;
    document.body.className = 'is-desktop-macos';
    document.body.innerHTML = `
      <div class="eew-status-bar eew-bar-red">
        <button class="eew-bar-main" type="button"><span class="eew-bar-label">Synthetic alert</span></button>
        <div class="eew-bar-drag-region"></div>
      </div>
      <div id="app">${buildDesktopLayout({ isDesktopApp: true, panelSettings: {}, updateState: null })}</div>`;
    document.querySelector('.mac-content-toolbar')!.prepend(new PlaybackControl().getElement());
    DeckGLMap.prototype.createControls.call({ container: document.querySelector('#mapContainer'), state: { view: 'global' } });
    const grid = document.querySelector<HTMLElement>('#panelsGrid')!;
    grid.style.minHeight = '1600px';
    grid.before(new SummaryStrip({
      subscribeStatus: () => () => {}, onStatusClick() {}, onAlertsClick() {}, onFreshnessClick() {}, onRegimeClick() {},
    }).getElement());
    new NotificationStack().mount();
    for (const index of [0, 1]) {
      await saveSnapshot({
        timestamp: Date.now() - (2 - index) * 60000, events: [], marketPrices: {}, predictions: [], hotspotLevels: {},
        watchlistSummary: {
          criticalCount: 0, highCount: 0,
          watchedCountries: Array.from({ length: 18 }, (_, i) => ({
            code: String(i), name: `Fixture ${i}`, scenario: index ? 'new-scenario' : 'previous-scenario', severity: 'low', score: 1,
          })),
        },
      });
    }
  }, dir);

  const panel = page.locator('.playback-panel');
  const toggle = page.locator('.playback-toggle');
  const live = page.locator('.playback-live');
  for (const collapsed of [false, true]) {
    await page.evaluate(async value => {
      document.body.classList.toggle('sidebar-collapsed', value);
      document.querySelector('.main-content')!.scrollTop = 0;
      document.querySelector('#cb-notification-stack')!.replaceChildren();
      await new Promise(resolve => requestAnimationFrame(resolve));
      await Promise.all(document.querySelector('.mac-sidebar')!.getAnimations().map(a => a.finished));
    }, collapsed);
    expect(await toggle.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.top >= document.querySelector('.eew-status-bar')!.getBoundingClientRect().bottom &&
        node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })).toBe(true);
    await toggle.click();
    await expect(panel.locator('.playback-dot')).toHaveCount(2);
    const blocked = await panel.locator('button, input').evaluateAll(nodes => nodes.filter(node => {
      const box = node.getBoundingClientRect();
      return !node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }).map(node => node.className));
    expect(blocked).toEqual([]);
    if (dir === 'rtl') {
      expect(await panel.evaluate(node => {
        const rect = document.querySelector('.deckgl-controls .zoom-in')!.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      })).toBe(true);
    }
    await panel.locator('.playback-dot').last().click();
    await expect(panel.locator('.playback-time')).toHaveClass(/historical/);
    await page.evaluate(() => {
      const warning = document.createElement('button');
      warning.style.cssText = 'min-height:96px;pointer-events:auto';
      warning.textContent = 'Synthetic warning';
      document.querySelector('#cb-notification-stack')!.append(warning);
      document.querySelector('.main-content')!.scrollTop = 700;
    });
    await expect.poll(() => panel.evaluate(node => {
      const box = node.getBoundingClientRect();
      const content = document.querySelector('.mac-content')!.getBoundingClientRect();
      const shelf = document.querySelector('#cb-notification-stack')!.getBoundingClientRect();
      const summary = document.querySelector('.cb-summary-strip')!.getBoundingClientRect();
      return box.left >= content.left && box.right <= content.right && box.bottom <= innerHeight &&
        shelf.top >= document.querySelector('.mac-content-toolbar')!.getBoundingClientRect().bottom &&
        summary.height > 0 && summary.top >= shelf.bottom - 1 &&
        box.top >= summary.bottom && node.scrollHeight > node.clientHeight;
    })).toBe(true);
    await page.locator('.eew-bar-main').click();
    await page.getByRole('button', { name: 'Synthetic warning' }).click();
    const status = page.locator('.cb-summary-strip [data-seg="status"]');
    await status.click();
    const panelBounds = () => panel.evaluate(node => {
      const { top, height } = node.getBoundingClientRect();
      return { top, height };
    });
    const available = await panelBounds();
    for (const rail of ['related', 'just-in']) {
      await page.evaluate(kind => {
        if (kind === 'related') {
          document.body.insertAdjacentHTML('beforeend', `
            <div class="entity-heat-rail"><button class="ehr-chip">Synthetic heat</button></div>
            <div class="related-strip"><button class="rs-chip">Synthetic related</button></div>`);
          const heat = document.querySelector('.entity-heat-rail')!.getBoundingClientRect();
          document.querySelector<HTMLElement>('.related-strip')!.style.setProperty('--related-entity-clearance', `${heat.height + 8}px`);
        } else {
          const row = '<div class="just-in-row"><span class="just-in-title">Synthetic alert</span></div>';
          document.body.insertAdjacentHTML('beforeend', `<div class="just-in-rail">${row.repeat(3)}</div>`);
        }
      }, rail);
      const rails = page.locator('body > :is(.entity-heat-rail, .related-strip, .just-in-rail)');
      await expect(rails).toHaveCount(rail === 'related' ? 2 : 1);
      const bounds = await panelBounds();
      expect(bounds.height).toBeLessThan(available.height);
      expect(await rails.evaluateAll((nodes, top) => {
        const shelf = document.querySelector('#cb-notification-stack')!.getBoundingClientRect();
        return nodes.every(node => {
          const box = node.getBoundingClientRect();
          return box.height > 0 && box.top >= shelf.bottom && box.bottom <= top;
        });
      }, bounds.top)).toBe(true);
      await status.click();
      for (const action of await rails.locator('.ehr-chip, .rs-chip, .just-in-row').all()) await action.click();
      await rails.evaluateAll(nodes => nodes.forEach(node => node.remove()));
      await expect.poll(panelBounds).toEqual(available);
    }
    await panel.locator('.playback-close').scrollIntoViewIfNeeded();
    await panel.hover();
    await page.mouse.wheel(0, 2000);
    await expect(live).toBeInViewport({ ratio: 1 });
    await live.click();
    await expect(panel.locator('.playback-time')).not.toHaveClass(/historical/);
    const close = panel.locator('.playback-close');
    await close.scrollIntoViewIfNeeded();
    expect(await close.evaluate(node => {
      const overlay = document.createElement('div');
      overlay.className = 'status-overlay';
      document.body.append(overlay);
      const box = node.getBoundingClientRect();
      const hit = () => document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const statusOnTop = overlay.contains(hit());
      overlay.hidden = true;
      const playbackRestored = node.contains(hit());
      overlay.remove();
      return { statusOnTop, playbackRestored };
    })).toEqual({ statusOnTop: true, playbackRestored: true });
    await panel.locator('.playback-close').click();
    await expect(panel).toBeHidden();
  }
});

test.describe('Story layout', () => {
  test.use({ serviceWorkers: 'block' });

  async function reachable(button: Locator) {
    await expect(button).toBeEnabled();
    const bounds = await button.evaluate(el => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
      const x = left + width / 2;
      const y = top + height / 2;
      return {
        x, y,
        full: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight,
        hit: el.contains(document.elementFromPoint(x, y)),
      };
    });
    expect(bounds).toMatchObject({ full: true, hit: true });
    return bounds;
  }

  for (const [width, height, locale] of [[1280, 720, 'en'], [800, 480, 'en'], [320, 256, 'en'], [320, 256, 'el']] as const) {
    test(`Story controls remain reachable at ${width}×${height} (${locale})`, async ({ page, baseURL }) => {
      const { origin, hostname } = new URL(baseURL!);
      expect(['127.0.0.1', 'localhost', '[::1]']).toContain(hostname);
      await page.setViewportSize({ width, height });
      await page.routeWebSocket(/.*/, socket => socket.close());
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || url.pathname.startsWith('/api/') || route.request().method() !== 'GET') {
          return route.abort();
        }
        if (url.pathname === '/src/services/story-renderer.ts') {
          return route.fulfill({ contentType: 'text/javascript', body: `
            export function renderStoryToCanvas({ countryName }) {
              if (countryName === 'Loading') return new Promise(() => {});
              if (countryName === 'Error') return Promise.reject(new Error('Fixture error'));
              const canvas = document.createElement('canvas');
              canvas.width = 1080;
              canvas.height = 1920;
              return Promise.resolve(canvas);
            }
          ` });
        }
        return route.continue();
      });
      if (locale !== 'en') await page.addInitScript(language => localStorage.setItem('i18nextLng', language), locale);
      await page.goto('/tests/runtime-harness.html');
      const open = await page.evaluateHandle(async () => {
        const load = (path: string) => import(/* @vite-ignore */ path);
        await load('/src/styles/main.css');
        await (await load('/src/services/i18n.ts')).initI18n();
        const { openStoryModal } = await load('/src/components/StoryModal.ts');
        return (countryName: string) => openStoryModal({ countryName });
      });
      const close = page.locator('.story-close-x');
      for (const state of ['Loading', 'Error']) {
        await open.evaluate((show, name) => show(name), state);
        await expect(page.locator('.story-' + state.toLowerCase())).toBeVisible();
        await reachable(close);
        await expect(close).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(close).toHaveCount(0);
      }
      await open.evaluate(show => show('Ready'));
      await page.locator('.story-image').evaluate((img: HTMLImageElement) => img.decode());
      const center = await reachable(close);
      const image = page.locator('.story-image');
      const bottomVisible = await image.evaluate(img => {
        const content = img.parentElement!;
        content.scrollTop = content.scrollHeight;
        const frame = content.getBoundingClientRect();
        const rect = img.getBoundingClientRect();
        return frame.height > 0 && rect.bottom <= frame.bottom + 1 && frame.bottom <= innerHeight;
      });
      expect(bottomVisible).toBe(true);
      const save = page.locator('.story-save');
      await reachable(save);
      await expect(close).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(save).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(close).toBeFocused();
      // A compact default-language footer should fit all five actions without
      // horizontal clipping; longer actual localized labels may scroll, but
      // the scroll container itself and the final action must remain reachable.
      const footer = page.locator('.story-share-bar');
      const footerGeometry = () => footer.evaluate(bar => {
        const bounds = bar.getBoundingClientRect();
        const actions = [...bar.querySelectorAll('.story-share-btn')];
        const inside = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.left >= bounds.left && rect.right <= bounds.right &&
            rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        };
        return {
          bounded: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
          fullyVisible: actions.every(inside), lastVisible: inside(actions.at(-1)!), count: actions.length,
          scrolls: bar.scrollWidth > bar.clientWidth, scrolled: bar.scrollLeft > 0,
        };
      });
      const initialFooter = await footerGeometry();
      expect(initialFooter).toMatchObject({ bounded: true, count: 5 });
      if (locale === 'en') {
        expect(initialFooter).toMatchObject({ fullyVisible: true, scrolls: false });
      } else {
        await expect(save).toHaveText('Αποθήκευση');
        await expect(footer.locator('.story-copy')).toHaveText('Σύνδεσμος');
        expect(initialFooter.scrolls).toBe(true);
        await footer.evaluate(bar => { bar.scrollLeft = bar.scrollWidth; });
        expect(await footerGeometry()).toMatchObject({ bounded: true, lastVisible: true, scrolled: true });
        await footer.evaluate(bar => { bar.scrollLeft = 0; });
        await reachable(save);
      }
      await page.mouse.click(center.x, center.y);
      await expect(close).toHaveCount(0);
    });
  }
});


for (const segment of ['freshness', 'regime']) {
  for (const dir of ['ltr', 'rtl']) test(`focused summary segment remains reachable (${segment} ${dir})`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 780 });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== baseURL || url.pathname.startsWith('/api/')) return route.abort();
      if (url.pathname === '/src/services/cognition/regime-monitor.ts') {
        return route.fulfill({
          contentType: 'application/javascript',
          body: "export const REGIME_SHIFT_EVENT = 'synthetic'; export const getActiveRegimeShifts = () => ({ synthetic: {} });",
        });
      }
      return route.continue();
    });
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    await page.evaluate(async direction => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { buildDesktopLayout } = await load('/src/app/layout/html.ts');
      const { SummaryStrip } = await load('/src/components/SummaryStrip.ts');
      const { dataFreshness } = await load('/src/services/data-freshness.ts');
      dataFreshness.getAllSources = () => [61, 81, 432].map(minutes => ({
        enabled: true, lastUpdate: new Date(Date.now() - minutes * 60000),
      }));
      document.documentElement.dir = direction;
      document.body.className = 'is-desktop-macos';
      document.body.innerHTML = `<div id="app">${buildDesktopLayout({ isDesktopApp: true, panelSettings: {}, updateState: null })}</div>`;
      const grid = document.querySelector<HTMLElement>('#panelsGrid')!;
      grid.style.minHeight = '1800px';
      document.body.dataset.actions = '';
      const record = (action: string) => { document.body.dataset.actions += action; };
      grid.before(new SummaryStrip({
        subscribeStatus: (notify: (status: { label: string; color: string }) => void) => {
          notify({ label: 'SAFETY REVIEW', color: 'red' });
          return () => {};
        },
        onStatusClick: () => record('status'),
        onAlertsClick: () => record('alerts'),
        onFreshnessClick: () => record('freshness'),
        onRegimeClick: () => record('regime'),
      }).getElement());
      document.querySelector<HTMLElement>('.main-content')!.scrollTop = 700;
    }, dir);
    await page.locator('.cb-summary-strip [data-seg="status"]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    if (segment === 'regime') await page.keyboard.press('Tab');
    const target = page.locator(`.cb-summary-strip [data-seg="${segment === 'freshness' ? 'fresh' : 'regime'}"]`);
    await expect(target).toBeFocused();
    const original = await target.evaluateHandle(node => node);
    const measure = () => original.evaluate(node => {
      const box = node.getBoundingClientRect();
      const rail = node.parentElement!.getBoundingClientRect();
      return {
        focused: node === document.activeElement,
        visible: box.left >= Math.max(0, rail.left) - 0.5 && box.right <= Math.min(innerWidth, rail.right) + 0.5 &&
          box.top >= Math.max(0, rail.top) - 0.5 && box.bottom <= Math.min(innerHeight, rail.bottom) + 0.5,
        hit: node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
        scroll: document.querySelector('.main-content')!.scrollTop,
        actions: document.body.dataset.actions,
      };
    });
    const expected = { focused: true, visible: true, hit: true, scroll: 700, actions: '' };
    expect(await measure()).toEqual(expected);
    await page.setViewportSize({ width: 600, height: 520 });
    await expect.poll(measure, { message: `visible summary segment after shrink (${segment} ${dir})` }).toEqual(expected);
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-actions', segment);
  });
}

test.describe('Alert Timeline dropdown', () => {
  test.use({ serviceWorkers: 'block' });

  for (const desktop of [false, true]) for (const dir of ['ltr', 'rtl']) {
    test(`keeps a full bucket reachable after resize (${desktop ? 'desktop' : 'web'} ${dir})`, async ({ page, baseURL }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
      });
      await page.routeWebSocket('**/*', socket => socket.close());
      await page.goto('/tests/runtime-harness.html');
      await page.addStyleTag({ url: '/src/styles/main.css' });
      await page.evaluate(async ({ desktop, dir }) => {
        const load = (path: string) => import(/* @vite-ignore */ path);
        const { unifiedAlertStore } = await load('/src/services/unified-alerts.ts');
        const { AlertTimeline } = await load('/src/components/AlertTimeline.ts');
        document.documentElement.dir = dir;
        document.body.className = desktop ? 'is-desktop-macos' : '';
        document.body.replaceChildren();
        const now = Date.now();
        unifiedAlertStore.ingest(Array.from({ length: 20 }, (_, i) => ({
          id: `timeline-${i}`, source: 'hazard', severity: 'high', timestamp: now - 60000 - i * 1000,
          title: i === 1 ? 'X'.repeat(90) : `Synthetic event ${i}`, body: 'Offline fixture',
          location: { lat: i, lon: 0 }, relevanceScore: 0, acknowledged: false, pinned: false,
          explanation: i === 0 ? {
            why: 'Synthetic reason', confidence: 'high', relatedEvents: [], sources: ['Offline'],
          } : undefined,
        })), { live: false });
        document.addEventListener('cb:focus-map', event => {
          document.body.dataset.latitude = String((event as CustomEvent).detail.lat);
        });
        new AlertTimeline().mount(document.body);
      }, { desktop, dir });

      await page.locator('.at-bar.at-sev-3').click();
      const popup = page.locator('.at-dropdown');
      const rows = popup.locator('.at-row');
      await expect(rows).toHaveCount(20);
      const checkPlacement = async () => {
        const bounds = await popup.evaluate(node => {
          const box = node.getBoundingClientRect();
          const strip = document.querySelector('.alert-timeline')!.getBoundingClientRect();
          return {
            above: box.bottom <= strip.top,
            aligned: Math.abs(box.right - strip.right) <= 1,
            inside: box.left >= 8 && box.right <= innerWidth - 8 && box.top >= 8,
            scrollable: node.clientHeight > 0 && node.scrollHeight > node.clientHeight,
            fits: node.scrollWidth <= node.clientWidth,
          };
        });
        expect(bounds.above, 'popup above timeline').toBe(true);
        expect(bounds.aligned, 'popup follows timeline edge').toBe(true);
        expect(bounds.inside, 'popup inside viewport').toBe(true);
        expect(bounds.scrollable, 'full bucket scrolls').toBe(true);
        expect(bounds.fits, 'long alert wraps').toBe(true);
      };
      await checkPlacement();
      await page.setViewportSize({ width: 320, height: 240 });
      await checkPlacement();
      await rows.first().click();
      await expect(rows.first().locator('.at-row-explain')).toBeVisible();
      await checkPlacement();
      await popup.hover();
      await page.mouse.wheel(0, 2000);
      await expect(rows.last()).toBeInViewport({ ratio: 1 });
      await rows.last().click();
      await expect(page.locator('body')).toHaveAttribute('data-latitude', '19');
      await expect(popup).toHaveCount(0);
    });
  }
});

test.describe('Alert Timeline keyboard', () => {
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page, baseURL }) => {
    await page.clock.install();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    await page.evaluate(async () => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { unifiedAlertStore } = await load('/src/services/unified-alerts.ts');
      const { AlertTimeline } = await load('/src/components/AlertTimeline.ts');
      document.body.innerHTML = '<button id="before">Before</button>';
      document.body.dataset.routes = '';
      document.body.dataset.keys = '';
      document.addEventListener('cb:focus-map', e => { document.body.dataset.routes += (e as CustomEvent).detail.lat; });
      document.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === 'Escape') document.body.dataset.keys += e.key;
      });
      const now = Date.now();
      unifiedAlertStore.ingest(['Details', 'Navigate'].map((title, index) => ({
        id: 'timeline-' + index, source: 'hazard', severity: 'high', timestamp: now - 60000 - index,
        title, body: 'Offline fixture', location: { lat: index, lon: 0 },
        relevanceScore: 0, acknowledged: false, pinned: false,
        explanation: index ? undefined : {
          why: 'Synthetic reason', confidence: 'high', relatedEvents: [], sources: ['Offline'],
        },
      })), { live: false });
      new AlertTimeline().mount(document.body);
      document.body.insertAdjacentHTML('beforeend', '<button id="after">After</button>');
    });
    await page.locator('#before').focus();
    await page.keyboard.press('Tab');
  });

  test('opens one bucket and toggles details once per press', async ({ page }) => {
    const bucket = page.locator('.at-sev-3');
    expect(await bucket.evaluate(node => node.tagName), 'native populated bucket').toBe('BUTTON');
    expect(await bucket.evaluate(node => node === document.activeElement), 'quiet buckets skipped').toBe(true);
    await expect(bucket).toHaveAccessibleName(/5m ago: 2 alerts/);
    expect(await bucket.evaluate(node => getComputedStyle(node).outlineStyle), 'bucket focus ring').not.toBe('none');
    await expect(bucket).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    const details = page.locator('.at-row').first();
    expect(await details.evaluate(node => node.tagName), 'native explanation row').toBe('BUTTON');
    expect(await details.evaluate(node => node === document.activeElement), 'keyboard opens on first row').toBe(true);
    expect(await details.getAttribute('aria-expanded'), 'held Enter leaves details collapsed').toBe('false');
    expect(await bucket.getAttribute('aria-expanded'), 'bucket announces expansion').toBe('true');
    await expect(details).toHaveAccessibleName(/hazard.*Details/i);
    expect(await details.evaluate(node => getComputedStyle(node).outlineStyle), 'row focus ring').not.toBe('none');
    await page.keyboard.press('Space');
    expect(await details.getAttribute('aria-expanded'), 'expanded details announced').toBe('true');
    await expect(details.locator('.at-row-explain')).toBeVisible();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(details.locator('.at-row-explain')).toBeHidden();
    expect(await details.getAttribute('aria-expanded'), 'held Enter toggles once').toBe('false');
    expect(await page.locator('body').getAttribute('data-keys'), 'timeline Enter stays local').toBe('');
    expect(await page.locator('body').getAttribute('data-routes')).toBe('');
  });

  for (const key of ['Enter', 'Space']) test(`routes one alert with ${key}`, async ({ page }) => {
    await page.keyboard.press('Space');
    expect(await page.locator('.at-row').count(), 'Space opens the bucket').toBe(2);
    await page.keyboard.press('Tab');
    const route = page.locator('.at-row').last();
    expect(await route.evaluate(node => node.tagName), 'native route row').toBe('BUTTON');
    await expect(route).toBeFocused();
    await expect(route).toHaveAccessibleName(/hazard.*Navigate/i);
    await page.keyboard.press(key);
    expect(await page.locator('body').getAttribute('data-routes'), 'single route').toBe('1');
    expect(await page.locator('body').getAttribute('data-keys'), 'route Enter stays local').toBe('');
    expect(await page.locator('.at-dropdown').count()).toBe(0);
    expect(await page.locator('.at-sev-3').getAttribute('aria-expanded'), 'route resets bucket').toBe('false');
  });

  async function monitorRoute(page: import('@playwright/test').Page) {
    return page.locator('.at-sev-3').evaluateHandle((el: HTMLButtonElement) => {
      const attempts: boolean[] = [];
      const focus = el.focus.bind(el);
      el.focus = options => {
        attempts.push(options?.preventScroll === true);
        focus(options);
      };
      return attempts;
    });
  }

  for (const key of ['Enter', 'Space']) test(`returns to refreshed bucket with ${key}`, async ({ page }) => {
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    const original = await page.locator('.at-sev-3').evaluateHandle(node => node);
    await page.clock.fastForward(300_000);
    expect(await original.evaluate(node => node.isConnected)).toBe(false);
    await expect(page.locator('.at-row').last()).toBeFocused();
    const attempts = await monitorRoute(page);
    await page.keyboard.press(key);
    expect(await page.locator('body').getAttribute('data-routes')).toBe('1');
    expect(await page.locator('.at-dropdown').count()).toBe(0);
    const bucket = page.locator('.at-sev-3');
    expect(await bucket.evaluate(node => node === document.activeElement), 'route focus').toBe(true);
    expect(await attempts.evaluate(values => values.length === 1 && values[0]), 'route scroll prevented').toBe(true);
    expect(await bucket.getAttribute('aria-expanded')).toBe('false');
    await page.keyboard.press('Tab');
    await expect(page.locator('#after')).toBeFocused();
  });

  test('routes without a location', async ({ page }) => {
    await page.evaluate(async () => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { unifiedAlertStore } = await load('/src/services/unified-alerts.ts');
      unifiedAlertStore.ingest([{
        id: 'no-location', source: 'hazard', severity: 'critical', timestamp: Date.now() - 600_000,
        title: 'Panel only', body: 'Offline fixture', relevanceScore: 0, acknowledged: false, pinned: false,
      }], { live: false });
      document.getElementById('after')!.dataset.panel = 'situation-awareness';
    });
    const launcher = page.locator('.at-sev-4');
    await launcher.press('Space');
    await expect(page.locator('.at-row')).toHaveAccessibleName(/Panel only/);
    await page.keyboard.press('Enter');
    expect(await page.locator('#after').evaluate(el => el.classList.contains('panel-alert-flash'))).toBe(true);
    expect(await page.locator('body').getAttribute('data-routes')).toBe('');
    expect(await launcher.evaluate(node => node === document.activeElement), 'route focus').toBe(true);
  });

  for (const mode of ['pointer', 'unfocused', 'destination', 'covered', 'detached', 'replacement']) {
    test(`respects ${mode}`, async ({ page }) => {
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      const row = page.locator('.at-row').last();
      await expect(row).toBeFocused();
      const attempts = await monitorRoute(page);
      await page.evaluate(mode => {
        document.addEventListener('cb:alert-pulses', () => {
          const bucket = document.querySelector<HTMLButtonElement>('.at-sev-3')!;
          if (mode === 'destination') document.getElementById('after')!.focus();
          if (mode === 'covered') bucket.setAttribute('aria-hidden', 'true');
          if (mode === 'detached') bucket.remove();
          if (mode === 'replacement') bucket.click();
        }, { once: true });
      }, mode);
      if (mode === 'pointer') await row.click();
      else if (mode === 'unfocused') await row.evaluate((button: HTMLButtonElement) => {
        button.blur();
        button.click();
      });
      else await page.keyboard.press('Space');
      expect(await page.locator('body').getAttribute('data-routes')).toBe('1');
      expect(await attempts.evaluate(values => values.length), 'launcher focus attempts').toBe(0);
      expect(await page.locator('.at-dropdown').count()).toBe(mode === 'replacement' ? 1 : 0);
      if (mode === 'destination') await expect(page.locator('#after')).toBeFocused();
    });
  }

  test('preserves focus through refresh and scopes Escape', async ({ page }) => {
    const bucket = page.locator('.at-sev-3');
    await page.clock.fastForward(300_000);
    expect(await bucket.evaluate(node => node === document.activeElement), 'focus follows aging bucket').toBe(true);
    await expect(bucket).toHaveAccessibleName(/10m ago: 2 alerts/);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.clock.fastForward(300_000);
    await expect(bucket).toHaveAccessibleName(/15m ago: 2 alerts/);
    expect(await bucket.getAttribute('aria-expanded'), 'refreshed launcher stays expanded').toBe('true');
    await expect(page.locator('.at-row').last()).toBeFocused();
    expect(await page.locator('body').getAttribute('data-keys'), 'launcher Enter stays local').toBe('');
    const rejected = await page.locator('.at-row').last().evaluate(row => {
      const retained = [];
      for (const init of [{}, { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
        if (Object.keys(init).length === 0) event.preventDefault();
        row.dispatchEvent(event);
        retained.push(row.isConnected && row === document.activeElement);
      }
      document.body.dataset.keys = '';
      return retained;
    });
    expect(rejected.filter(Boolean).length, 'ignored Escape preserves popup').toBe(4);
    await page.keyboard.press('Escape');
    expect(await page.locator('.at-dropdown').count(), 'Escape closes dropdown').toBe(0);
    expect(await bucket.evaluate(node => node === document.activeElement), 'Escape restores refreshed launcher').toBe(true);
    expect(await bucket.getAttribute('aria-expanded'), 'Escape resets bucket').toBe('false');
    expect(await page.locator('body').getAttribute('data-keys'), 'timeline Escape stays local').toBe('');
    await page.keyboard.press('Tab');
    await expect(page.locator('#after')).toBeFocused();
    await page.keyboard.press('Escape');
    expect(await page.locator('body').getAttribute('data-keys'), 'external Escape remains available').toBe('Escape');
  });

  for (const cover of ['home-shell-active', 'country-brief-overlay active', 'corr-overlay']) {
    test(`yields to ${cover}`, async ({ page }) => {
      await page.keyboard.press('Enter');
      expect(await page.locator('.at-row').count(), 'keyboard row count').toBe(2);
      await page.evaluate(name => {
        if (name === 'home-shell-active') document.body.classList.add(name);
        else {
          const overlay = document.createElement('div');
          overlay.className = name;
          document.body.append(overlay);
        }
      }, cover);
      await page.locator('#before').focus();
      await page.keyboard.press('Tab');
      expect(await page.locator('#after').evaluate(node => node === document.activeElement), 'covered bucket skipped').toBe(true);
      expect(await page.locator('.at-row').last().isVisible(), 'covered rows hidden').toBe(false);
      await page.locator('.at-row').last().evaluate(node => (node as HTMLButtonElement).click());
      expect(await page.locator('body').getAttribute('data-routes'), 'covered row cannot route').toBe('');
      const original = await page.locator('.at-dropdown').evaluateHandle(node => node);
      await page.locator('.at-sev-3').evaluate(node => (node as HTMLButtonElement).click());
      expect(await original.evaluate(node => node.isConnected), 'covered bucket cannot reopen').toBe(true);
    });
  }
});

test.describe('Correlation details', () => {
  test.use({ serviceWorkers: 'block' });

  async function openDetails(page: import('@playwright/test').Page, baseURL: string, empty = false) {
    await page.clock.install();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === baseURL && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.goto('/tests/runtime-harness.html');
    await page.addStyleTag({ url: '/src/styles/main.css' });
    const probe = await page.evaluateHandle(async empty => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { unifiedAlertStore } = await load('/src/services/unified-alerts.ts');
      const { TriageBar } = await load('/src/components/TriageBar.ts');
      document.body.innerHTML = '<main></main><button id="after" data-panel="situation-awareness">After</button>';
      const common = { body: 'Offline', timestamp: Date.now(), acknowledged: false, pinned: false, relevanceScore: 79 };
      unifiedAlertStore.ingest([
        { ...common, id: 'pair', source: 'correlation', severity: 'critical', title: 'Synthetic pair',
          correlationMembers: empty ? ['expired'] : ['origin', 'second'], correlationPair: ['hazard', 'fire'] },
        { ...common, id: 'origin', source: 'hazard', severity: 'medium', title: 'Origin', location: { lat: 0, lon: 0 }, acknowledged: true },
        { ...common, id: 'second', source: 'fire', severity: 'medium', title: 'Second', acknowledged: true },
      ], { live: false });
      const routes: unknown[] = [];
      document.addEventListener('cb:focus-map', event => routes.push((event as CustomEvent).detail));
      const bar = new TriageBar();
      bar.mount(document.querySelector('main'));
      const keys = new Map<EventListenerOrEventListenerObject, Set<string>>();
      const capture = (options?: boolean | EventListenerOptions) => typeof options === 'boolean' ? options : !!options?.capture;
      for (const target of [document, window] as EventTarget[]) {
        const identity = (options?: boolean | EventListenerOptions) => (target === window ? 'window' : 'document') + capture(options);
        const add = target.addEventListener.bind(target);
        const remove = target.removeEventListener.bind(target);
        target.addEventListener = (type, fn, options) => {
          if (type === 'keydown' && fn) {
            const registrations = keys.get(fn) ?? new Set<string>();
            registrations.add(identity(options));
            keys.set(fn, registrations);
          }
          add(type, fn, options);
        };
        target.removeEventListener = (type, fn, options) => {
          if (type === 'keydown' && fn) {
            keys.get(fn)?.delete(identity(options));
            if (!keys.get(fn)?.size) keys.delete(fn);
          }
          remove(type, fn, options);
        };
      }
      return {
        routes, keys, destroy: () => bar.destroy(),
        acknowledged: () => unifiedAlertStore.getAll().filter((a: {id: string; acknowledged: boolean}) => a.id === 'pair' && a.acknowledged).length,
      };
    }, empty);
    const title = page.locator('[data-alert-id="pair"] .triage-title');
    await title.click({ timeout: 2500 });
    const close = page.locator('.corr-close');
    const rows = page.locator('.corr-row');
    const overlay = page.locator('.corr-overlay');
    expect(await overlay.count(), 'dialog opened').toBe(1);
    return { probe, title, close, rows, overlay };
  }

  test('Tab Enter never acknowledges the covered alert', async ({ page, baseURL }) => {
    const { probe } = await openDetails(page, baseURL!);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    expect(await probe.evaluate(f => f.acknowledged()), 'covered acknowledgments').toBe(0);
    expect(await probe.evaluate(f => f.routes)).toEqual([{ lat: 0, lon: 0, zoom: 5 }]);
  });

  test('names the dialog and focuses Close', async ({ page, baseURL }) => {
    const { close, rows } = await openDetails(page, baseURL!);
    expect(await close.evaluate(el => el === document.activeElement), 'Close focus').toBe(true);
    const dialog = page.getByRole('dialog', { name: 'Synthetic pair' });
    expect(await dialog.count(), 'named dialog').toBe(1);
    expect(await dialog.getAttribute('aria-modal'), 'modal semantics').toBe('true');
    await expect(close).toHaveAccessibleName(/Close/i);
    expect(await rows.first().evaluate(el => el.matches('button[type=button]')), 'native member').toBe(true);
    await expect(rows.first()).toHaveAccessibleName(/hazard.*Origin/i);
  });

  for (const empty of [false, true]) test(empty ? 'wraps Tab without members' : 'wraps Tab', async ({ page, baseURL }) => {
    const { rows, close } = await openDetails(page, baseURL!, empty);
    expect(await rows.count()).toBe(empty ? 0 : 2);
    await page.keyboard.press('Shift+Tab');
    expect(await (empty ? close : rows.last()).evaluate(el => el === document.activeElement),
      empty ? 'empty wrap' : 'reverse wrap').toBe(true);
    if (!empty) expect(await rows.last().evaluate(el => getComputedStyle(el).outlineOffset), 'member ring').toBe('-2px');
    await page.keyboard.press('Tab');
    expect(await close.evaluate(el => el === document.activeElement), 'forward wrap').toBe(true);
  });

  for (const via of ['Escape', 'Close', 'scrim', 'route', 'replace', 'destroy']) {
    test(`releases listener on ${via}`, async ({ page, baseURL }) => {
      const { probe, overlay, title, close, rows } = await openDetails(page, baseURL!);
      const old = await probe.evaluateHandle(f => [...f.keys.keys()]);
      expect(await old.evaluate(keys => keys.length), 'listener registered').toBe(1);
      const stale = await rows.first().evaluateHandle(el => el as HTMLButtonElement);
      if (via === 'Escape') await page.keyboard.press('Escape');
      if (via === 'Close') await close.click();
      if (via === 'scrim') await overlay.click({ position: { x: 8, y: 8 } });
      if (via === 'route') await rows.last().click();
      if (via === 'destroy') await probe.evaluate(f => f.destroy());
      if (via === 'replace') {
        const previous = await overlay.evaluateHandle(el => el as HTMLElement);
        await title.evaluate(el => (el as HTMLElement).click());
        expect(await overlay.count(), 'one replacement').toBe(1);
        expect(await probe.evaluate((f, keys) => keys.some(key => f.keys.has(key)), old), 'old listener retained').toBe(false);
        await previous.evaluate(el => {
          document.body.append(el);
          el.querySelector<HTMLButtonElement>('.corr-row')!.click();
          el.querySelector<HTMLButtonElement>('.corr-close')!.click();
          el.click();
          el.remove();
        });
        expect(await probe.evaluate(f => f.routes.length), 'obsolete replacement routes').toBe(0);
        expect(await overlay.count(), 'replacement retained').toBe(1);
        await page.keyboard.press('Escape');
      }
      expect(await probe.evaluate(f => f.keys.size), 'key listeners').toBe(0);
      expect(await overlay.count(), 'dialogs remaining').toBe(0);
      await stale.evaluate(el => el.click());
      expect(await probe.evaluate(f => f.routes.length), 'obsolete routes').toBe(0);
    });
  }

  test('retains destination focus', async ({ page, baseURL }) => {
    const { rows, probe } = await openDetails(page, baseURL!);
    await page.evaluate(() => document.addEventListener('cb:focus-map', () => document.getElementById('after')!.focus()));
    await rows.first().press('Space');
    expect(await probe.evaluate(f => f.routes.length), 'single route').toBe(1);
    expect(await page.locator('#after').evaluate(el => el === document.activeElement), 'destination focus').toBe(true);
  });

  test('refresh returns to current facet', async ({ page, baseURL }) => {
    const { close } = await openDetails(page, baseURL!);
    const facet = page.locator('.triage-bar-facet-select');
    const old = await facet.evaluateHandle(el => el);
    await page.clock.fastForward(30_000);
    expect(await old.evaluate(el => el.isConnected)).toBe(false);
    expect(await close.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await facet.evaluate(el => el === document.activeElement), 'facet focus').toBe(true);
  });

  test('protects a covered dismiss button', async ({ page, baseURL }) => {
    const { probe, close } = await openDetails(page, baseURL!);
    const dismiss = page.locator('[data-alert-id="pair"] .triage-dismiss-btn');
    await dismiss.focus();
    expect(await dismiss.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    expect(await probe.evaluate(f => f.acknowledged()), 'covered Enter').toBe(0);
    await page.keyboard.press('Tab');
    expect(await close.evaluate(el => el === document.activeElement), 'outside recovery').toBe(true);
  });

  test('returns to Country when active', async ({ page, baseURL }) => {
    await openDetails(page, baseURL!);
    await page.evaluate(() => {
      const brief = document.createElement('div');
      brief.className = 'country-brief-overlay active';
      brief.innerHTML = '<button class="cb-close">Close Country</button>';
      document.body.prepend(brief);
    });
    await page.keyboard.press('Escape');
    expect(await page.locator('.cb-close').evaluate(el => el === document.activeElement), 'country focus').toBe(true);
  });

  test('rejects detached member', async ({ page, baseURL }) => {
    const { probe, rows, overlay } = await openDetails(page, baseURL!);
    await rows.first().evaluate((row: HTMLButtonElement) => { document.body.append(row); row.click(); });
    expect(await probe.evaluate(f => f.routes.length), 'detached routes').toBe(0);
    expect(await overlay.count()).toBe(1);
  });

  for (const key of ['Enter', 'Escape']) test(`ignores repeated ${key}`, async ({ page, baseURL }) => {
    const { overlay, rows, probe } = await openDetails(page, baseURL!);
    const canceled = await rows.first().evaluate((row: HTMLButtonElement, key) => {
      row.focus();
      return !row.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }));
    }, key);
    expect(await overlay.count(), 'held dialog').toBe(1);
    expect(canceled, 'held key blocked').toBe(true);
    expect(await probe.evaluate(f => f.routes.length)).toBe(0);
  });

  test('yields to palette', async ({ page, baseURL }) => {
    const { overlay, probe, rows } = await openDetails(page, baseURL!);
    const tab = await page.evaluate(() => {
      const palette = document.createElement('div');
      palette.className = 'cmdk-v2-overlay';
      document.body.append(palette);
      return document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
      }));
    });
    await page.keyboard.press('Escape');
    expect(await overlay.count(), 'covered dialog').toBe(1);
    expect(tab, 'palette owns Tab').toBe(true);
    await rows.first().evaluate((el: HTMLButtonElement) => el.click());
    expect(await probe.evaluate(f => f.routes.length), 'covered routes').toBe(0);
    await page.locator('.cmdk-v2-overlay').evaluate(el => { (el as HTMLElement).hidden = true; });
    await page.keyboard.press('Escape');
    expect(await overlay.count()).toBe(0);
  });
});
