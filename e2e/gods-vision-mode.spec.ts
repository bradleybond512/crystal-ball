import { expect, test, type Page } from '@playwright/test';

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==',
  'base64',
);

const expectActive = async (page: Page) => {
  const container = page.locator('.gods-vision-container');
  await expect(container).toHaveCount(1);
  await expect(container).toHaveClass(/gods-vision-active/, { timeout: 15000 });
  await expect(container.locator('#geExitBtn')).toBeVisible({ timeout: 15000 });
  await expect(container.locator('.cesium-widget canvas')).toHaveCount(1);
  await expect(container.locator('.cesium-widget canvas')).toBeVisible();
};

test.describe("God's Eye Mode", () => {
  test.beforeEach(async ({ page, baseURL }) => {
	const appOrigin = new URL(baseURL ?? 'http://127.0.0.1:4173').origin;
	await page.route('**/*', async (route) => {
	  const url = new URL(route.request().url());
	  if (url.origin === appOrigin && !url.pathname.startsWith('/api/')) {
		await route.continue();
		return;
	  }
	  const headers = { 'access-control-allow-origin': '*' };
	  if (route.request().resourceType() === 'image' || url.pathname.endsWith('.png')) {
		await route.fulfill({ status: 200, headers, contentType: 'image/png', body: PIXEL });
		return;
	  }
	  await route.fulfill({ status: 200, headers, contentType: 'application/json', body: '[]' });
	});

	// This spec exercises the classic UI — opt out of the default-on Home Shell.
	await page.addInitScript(() => {
	  localStorage.setItem('crystalball-classic-view', '1');
	  localStorage.setItem('cb:onboarding-complete', 'true');
	  localStorage.setItem('wm-analytics-consent', 'false');
	  localStorage.setItem('wm-analytics-consent-prompt-seen', 'true');
	});
 await page.goto('/?e2e=ui-only');
 await expect(page.locator('#godsVisionBtn')).toBeVisible();
 await expect(page.locator('#godsVisionBtn')).toBeEnabled();
 await page.waitForFunction(() => localStorage.getItem('cb-boot-trace')
   ?.split('\n').some(line => line.endsWith('\tworkspace:controls-wired')), null, { timeout: 30000 });
  });

  test.afterEach(async ({ page }, testInfo) => {
 const errors = (await page.pageErrors()).map(error => error.message);
 await testInfo.attach('page-errors', { body: JSON.stringify(errors), contentType: 'application/json' });
 expect(errors).toEqual([]);
  });

  test("God's Eye button is available", async ({ page }) => {
 const btn = page.locator('#godsVisionBtn');
 await expect(btn).toBeVisible();
  });

  test('reopens with one G after button entry and Escape', async ({ page }) => {
 await page.click('#godsVisionBtn');

 const container = page.locator('.gods-vision-container');
 await expectActive(page);

 await expect(page.locator('#geExitBtn')).toBeVisible();

 await page.keyboard.press('Escape');
 await expect(container).not.toHaveClass(/gods-vision-active/, { timeout: 2000 });
 await page.keyboard.press('g');
 await expectActive(page);
  });

  test('globe reentry collapses review rows and only moves focus from inside the list', async ({ page }) => {
    // The UI-only shell omits sidebar heat. Mount the real navigator with one offline row.
    await page.evaluate(async () => {
      const appPath = '/src/App.ts';
      const navPath = '/src/components/AttentionNavigator.ts';
      const { App } = await import(appPath);
      const { AttentionNavigator } = await import(navPath);
      const trail = new AttentionNavigator({ onReview() {} });
      trail.mount(document.querySelector('#cb-notification-stack'));
      trail.update({
        panels: [{ panelId: 'weather', maxSeverity: 'high', unreviewedCount: 1 }],
        severityCounts: { high: 1 }, promotedPanelIds: ['weather'],
      });
      const subject = {
        state: { isDestroyed: false },
        panelLayout: {
          suspendHomeForGlobe: () => false,
          restoreHomeAfterGlobe() {},
          resetGlobeReviewDetails: () => trail.resetGlobeReviewDetails(),
        },
      };
      Object.assign(window, { toggleReviewGlobe: () => App.prototype.toggleGodsVision.call(subject) });
    });
    const toggle = () => page.evaluate(() => (window as unknown as { toggleReviewGlobe: () => Promise<void> }).toggleReviewGlobe());
    const details = page.locator('[data-attention-action="details"]');
    const list = page.locator('.attention-navigator-list');
    const review = list.locator('[data-attention-action="review"]').first();
    const next = page.locator('[data-attention-action="next"]');
    await expect(review).toBeVisible();
    await next.focus();
    await toggle();
    await expectActive(page);
    await expect(next).toBeFocused();
    await details.click();
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    await expect(list).toBeVisible();
    await toggle();
    await expect(details).toBeHidden();
    await review.focus();
    await expect(review).toBeFocused();
    await toggle();
    await expectActive(page);
    await expect(details).toBeFocused({ timeout: 2000 });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await expect(list).toBeHidden();
    await expect(review).toBeAttached();
  });

  test('G opens the globe and closes the active globe', async ({ page }) => {
 await page.keyboard.press('g');

 await expectActive(page);
 await page.keyboard.press('g');
 await expect(page.locator('.gods-vision-container')).toHaveCount(0);
  });

  test('reopens with one button activation after the HUD exit', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);
 await page.click('#geExitBtn');
 await expect(page.locator('.gods-vision-active')).toHaveCount(0);
 await page.click('#godsVisionBtn');
 await expectActive(page);
  });

  test('repeated exit and reopen cycles retain one rendered globe after resize', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);
 for (const exit of ['Escape', 'HUD'] as const) {
   if (exit === 'Escape') await page.keyboard.press('Escape');
   else await page.click('#geExitBtn');
   await expect(page.locator('.gods-vision-active')).toHaveCount(0);
   await page.click('#godsVisionBtn');
   await expectActive(page);
 }
 await page.setViewportSize({ width: 960, height: 640 });
 await expectActive(page);
 await page.keyboard.press('g');
 await expect(page.locator('.gods-vision-container')).toHaveCount(0);
  });

 test('HUD displays camera information', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);

 await expect(page.locator('.ge-hud-threat-card')).toBeVisible();
 await expect(page.locator('.ge-hud-coord')).toBeVisible();
 await expect(page.locator('#geLayerBar')).toBeVisible();
  });

 test('layer toggle bar has expected layers', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);

 const layerButtons = page.locator('.ge-layer-btn');
 const count = await layerButtons.count();
 expect(count).toBeGreaterThanOrEqual(5);
  });

 test('uses the neutral theme by default', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);

 const container = page.locator('.gods-vision-container');
 await expect(container).not.toHaveClass(/ge-mode-ghost/);
 await expect(container).not.toHaveClass(/ge-mode-gods-vision/);
  });

 test('auto-follow layer button exists', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);

 const afBtn = page.locator('.ge-layer-btn[data-layer="autoFollow"]');
 await expect(afBtn).toBeVisible();
  });

 test('auto-follow card is hidden by default', async ({ page }) => {
 await page.click('#godsVisionBtn');
 await expectActive(page);

 const card = page.locator('.ge-autofollow-card');
 await expect(card).toHaveClass(/ge-hidden/);
  });
});


async function mountTimelineHud(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort();
    if (url.pathname !== '/timeline-hud-fixture.html') return route.continue();
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body class="gods-vision-lock"><div class="gods-vision-container gods-vision-active"><input id="before" style="position:absolute;width:1px"><div class="ge-timeline"></div></div><input id="after"></body>',
    });
  });
  await page.goto('/timeline-hud-fixture.html');
  return page.evaluateHandle(async () => {
    for (const sheet of ['base-layer', 'happy-theme', 'gods-eye-4d', 'modes', 'window-chrome', 'home-shell', 'library', 'map-feature-list']) {
      await import(`/src/styles/${sheet}.css`);
    }
    const components = '/src/components';
    const { GlobeTimeMachine } = await import(`${components}/GlobeTimeMachine.ts`);
    const { TimeScrubberHud } = await import(`${components}/TimeScrubberHud.ts`);
    const { GlobeTimelineSync } = await import(`${components}/gods-vision/GlobeTimelineSync.ts`);
    const controller = new GlobeTimeMachine({ clock: {} }, { applyTimeFilter() {} });
    controller.mount();
    const hud = new TimeScrubberHud(document.querySelector('.ge-timeline'), controller);
    new GlobeTimelineSync(controller, hud.element).mount();
    return controller;
  });
}

test('timeline HUD visual order matches keyboard traversal at narrow and wide sizes', async ({ page, baseURL, browserName }) => {
  await mountTimelineHud(page, baseURL!);
  const hud = page.locator('.time-scrubber-hud');
  const order = ['play', 'track', 'speed', 'latest'];
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (const [width, height] of [[320, 200], [480, 300], [481, 300], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    const geometry = await hud.evaluate(root => {
      root.scrollTop = 0;
      const bounds = [...root.querySelectorAll('button, input, select')].map(el => {
        const rect = el.getBoundingClientRect();
        return { name: el.className.split('__')[1], x: rect.left, y: rect.top + rect.height / 2 };
      });
      const style = getComputedStyle(root);
      const inner = root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return {
        visual: bounds.sort((a, b) => Math.abs(a.y - b.y) < 3 ? a.x - b.x : a.y - b.y).map(b => b.name),
        trackGap: inner - root.querySelector('input')!.getBoundingClientRect().width,
        overflow: root.scrollWidth - root.clientWidth,
      };
    });
    expect(geometry.visual, `visual order at ${width}px`).toEqual(order);
    expect(geometry.overflow).toBe(0);
    if (width <= 480) expect(geometry.trackGap).toBeLessThanOrEqual(4);
    await page.locator('#before').focus();
    for (const name of order) {
      await page.keyboard.press(tab);
      const control = hud.locator(`.time-scrubber-hud__${name}`);
      await expect(control).toBeFocused();
      await expect(control).toHaveCSS('outline-style', 'solid');
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press(tab);
    await expect(page.locator('#after')).toBeFocused();
    for (const name of [...order].reverse()) {
      await page.keyboard.press(`Shift+${tab}`);
      await expect(hud.locator(`.time-scrubber-hud__${name}`)).toBeFocused();
    }
    await hud.evaluate(root => { root.scrollTop = root.scrollHeight; });
    await expect(hud.locator('.globe-timeline-sync-badge')).toBeInViewport({ ratio: 1 });
  }
});

async function mount4DTimeline(page: Page, baseURL: string, offsetMs = 0) {
  const now = Date.UTC(2026, 11, 17, 12);
  await page.clock.install({ time: now - 60_000 });
  const controller = await mountTimelineHud(page, baseURL);
  await page.clock.pauseAt(now);
  const blocks = await page.evaluateHandle(({ time, offset }) => [
    {
      id: 'current', layerName: 'airstrikes', severity: 10, name: 'Fixture at NOW', category: 'conflicts',
      startMs: time + offset, endMs: time + offset + 3_600_000, isForecast: false,
    },
    {
      id: 'storm', layerName: 'fires', severity: 4, name: 'Fixture storm', category: 'weather',
      startMs: time - 10_800_000, endMs: time - 3_600_000, isForecast: false,
    },
  ], { time: now, offset: offsetMs });
  const manager = await page.evaluateHandle(async ({ timeMachine, rows }) => {
    const modulePath = '/src/components/gods-vision/Globe4DManager.ts';
    const { Globe4DManager } = await import(modulePath);
    const overlayContainer = document.querySelector<HTMLElement>('.ge-timeline')!;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute; inset:0; width:100%; height:100%';
    overlayContainer.before(canvas);
    timeMachine.snapToNow();
    const dataManager = { getEventBlocks: () => rows.map(row => ({ ...row })) };
    return new Globe4DManager({ overlayContainer, timeMachine, dataManager });
  }, { timeMachine: controller, rows: blocks });
  return { controller, manager, now, blocks };
}

test('Playback slider stays under a fixed drag path as time and play labels change', async ({ page, baseURL }) => {
  const { manager, controller } = await mount4DTimeline(page, baseURL!);
  const hud = page.locator('.time-scrubber-hud');
  const slider = hud.getByRole('slider');
  const play = hud.locator('.time-scrubber-hud__play');
  for (const [width, height, fourD] of [[481, 720, false], [992, 576, true], [1280, 720, true]] as const) {
    await page.setViewportSize({ width, height });
    if (fourD) await manager.evaluate(mode => mode.enable());
    for (const dir of ['ltr', 'rtl']) {
      await page.evaluate(direction => { document.documentElement.dir = direction; }, dir);
      for (const playing of [false, true]) {
        if (playing) await play.click();
        await expect(play).toHaveText(playing ? 'Pause' : 'Play');
        const before = (await slider.boundingBox())!;
        const x = before.x + before.width / 2;
        const y = before.y + before.height / 2;
        const sign = playing ? 1 : -1;
        const step = before.width * 0.08 * sign * (dir === 'ltr' ? 1 : -1);
        await page.mouse.move(x, y);
        await page.mouse.down();
        let previous = await controller.evaluate(clock => clock.getCurrentMs());
        for (let i = 1; i <= 3; i++) {
          await page.mouse.move(x + i * step, y);
          const current = await controller.evaluate(clock => clock.getCurrentMs());
          expect(sign * (current - previous), `${width}px ${dir} step ${i}`).toBeGreaterThan(0);
          previous = current;
          const held = (await slider.boundingBox())!;
          for (const axis of ['x', 'y', 'width', 'height'] as const) {
            expect(Math.abs(held[axis] - before[axis]), `${width}px ${dir} ${axis}`).toBeLessThan(1);
          }
        }
        await page.mouse.up();
        await expect(play).toHaveText('Play');
        await expect(hud.locator('.time-scrubber-hud__zone')).toHaveText('Selected time');
        await expect(slider).toHaveValue(String(previous));
        await hud.getByRole('button', { name: 'Latest' }).click();
        await expect(hud.locator('.time-scrubber-hud__zone')).toHaveText('Current records');
      }
    }
    if (fourD) await manager.evaluate(mode => mode.disable());
  }
});

test('timeline HUD preserves a held click through idle refresh and active playback', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { controller, manager, now } = await mount4DTimeline(page, baseURL!);
  await manager.evaluate(fourD => fourD.enable());
  const weather = page.locator('.ge-lane-weather .ge-event-block');
  await weather.hover();
  await page.mouse.down();
  await page.clock.runFor(251);
  await page.mouse.up();
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 10_800_000);

  const from = now - 3_600_000;
  await controller.evaluate((clock, ms) => { clock.setTime(ms); clock.play(); }, from);
  await weather.hover();
  await page.mouse.down();
  await page.clock.runFor(201);
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(from + 200);
  await page.mouse.up();
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 10_800_000);
  expect(await controller.evaluate(clock => clock.isPlaying())).toBe(false);
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD refresh keeps the held event and uses its updated tooltip and timestamp', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { controller, manager, now, blocks } = await mount4DTimeline(page, baseURL!, -7_200_000);
  await manager.evaluate(fourD => fourD.enable());
  const events = page.locator('.ge-lane-conflicts .ge-event-block');
  const held = await events.evaluateHandle(el => el);
  const tooltip = page.locator('.ge-swimlane-tooltip');
  await events.hover();
  await expect(tooltip).toContainText('Fixture at NOW');
  await page.mouse.down();
  await blocks.evaluate(rows => {
    const current = rows[0]!;
    current.name = 'Revised event';
    current.startMs += 60_000;
    rows.unshift({ ...current, layerName: 'conflicts', name: 'Other layer', startMs: current.startMs - 7_200_000, endMs: current.startMs - 3_600_000 });
  });
  await page.clock.runFor(1501);
  await expect(events).toHaveCount(2);
  expect(await events.last().evaluate((el, original) => el === original, held)).toBe(true);
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('Revised event');
  await page.mouse.up();
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 7_140_000);
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD refresh preserves a press across reordering and retires it on duplicate identity', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { controller, manager, now, blocks } = await mount4DTimeline(page, baseURL!, -7_200_000);
  await blocks.evaluate(rows => {
    const current = rows[0]!;
    rows.unshift({ ...current, id: 'sibling', name: 'Sibling', startMs: current.startMs - 7_200_000, endMs: current.startMs - 3_600_000 });
  });
  await manager.evaluate(fourD => fourD.enable());
  const events = page.locator('.ge-lane-conflicts .ge-event-block');
  const held = await events.last().evaluateHandle(el => el);
  await events.last().hover();
  await page.mouse.down();
  await blocks.evaluate(rows => { rows.unshift(...rows.splice(1, 1)); });
  await page.clock.runFor(1501);
  expect(await events.first().evaluate((el, original) => el === original, held)).toBe(true);
  await page.mouse.up();
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 7_200_000);

  await controller.evaluate((clock, ms) => clock.setTime(ms), now);
  await events.first().hover();
  await page.mouse.down();
  await blocks.evaluate(rows => { rows[1]!.id = rows[0]!.id; });
  await page.clock.runFor(1501);
  await expect(events).toHaveCount(2);
  expect(await held.evaluate(el => el.isConnected)).toBe(false);
  await page.mouse.up();
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now);
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD refresh drops held clicks and stale tooltips on replacement or removal', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { controller, manager, now, blocks } = await mount4DTimeline(page, baseURL!, -7_200_000);
  await manager.evaluate(fourD => fourD.enable());
  const event = page.locator('.ge-lane-conflicts .ge-event-block');
  const tooltip = page.locator('.ge-swimlane-tooltip');
  for (const change of ['id', 'layerName', 'remove']) {
    await page.mouse.move(1, 1);
    await event.hover();
    await expect(tooltip).toBeVisible();
    const previous = await tooltip.innerText();
    const held = await event.evaluateHandle(el => el);
    await page.mouse.down();
    await blocks.evaluate((rows, key) => {
      if (key === 'remove') rows.shift();
      else if (key === 'id') Object.assign(rows[0]!, { id: 'other', name: 'New identity' });
      else Object.assign(rows[0]!, { layerName: 'conflicts', name: 'New layer' });
    }, change);
    await page.clock.runFor(1501);
    expect(await held.evaluate(el => el.isConnected)).toBe(false);
    await expect(event).toHaveCount(change === 'remove' ? 0 : 1);
    await expect(tooltip.filter({ hasText: previous })).toBeHidden();
    await page.mouse.up();
    expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now);
    await held.evaluate(el => el.dispatchEvent(new MouseEvent('click')));
    expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now);
  }
  await expect(tooltip).toBeHidden();
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD gives each populated lane one Tab stop and navigates dense events by time', async ({ page, baseURL, browserName }) => {
  await page.setViewportSize({ width: 320, height: 200 });
  const { manager, controller, blocks, now } = await mount4DTimeline(page, baseURL!, -7_200_000);
  await blocks.evaluate(rows => {
    document.documentElement.dir = 'rtl';
    const current = rows.shift()!;
    for (let i = 0; i < 32; i++) {
      const startMs = current.startMs + i;
      rows.unshift({ ...current, id: String(i), name: `Event [${i}]`, startMs, endMs: startMs + 1000 });
    }
  });
  await manager.evaluate(fourD => fourD.enable());
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const collapse = page.locator('.ge-swimlane-controls button');
  const lane = page.locator('.ge-lane-conflicts .ge-lane-track');
  const weather = page.locator('.ge-lane-weather .ge-event-block');
  expect(await lane.getByRole('button').count()).toBe(32);
  await expect(lane.locator('button[tabindex="0"]')).toHaveCount(1);
  await collapse.focus();
  await page.keyboard.press(tab);
  await expect(lane.locator('button:focus')).toHaveCount(1);
  for (const [key, index] of [['Home', 0], ['ArrowRight', 1], ['End', 31], ['ArrowLeft', 30]] as const) {
    await page.keyboard.press(key);
    const selected = lane.getByRole('button', { name: `Event [${index}]` });
    await expect(selected).toBeFocused();
    await expect(selected).toBeInViewport({ ratio: 1 });
    expect(await selected.evaluate(el => (el as HTMLButtonElement).tabIndex)).toBe(0);
    await expect(lane).toHaveCSS('outline-style', 'solid');
    const marker = await lane.evaluate(el => {
      const style = getComputedStyle(el, '::after');
      const label = getComputedStyle(el, '::before');
      return {
        width: parseFloat(style.width), border: parseFloat(style.borderTopWidth), pointer: style.pointerEvents,
        name: label.content, labelPointer: label.pointerEvents,
      };
    });
    expect(marker.width).toBeGreaterThanOrEqual(8);
    expect(marker.border).toBeGreaterThan(0);
    expect(marker.name).toContain(`Event [${index}]`);
    expect(marker.pointer).toBe('none');
    expect(marker.labelPointer).toBe('none');
  }
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now);
  await page.keyboard.press('Enter');
  expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 7_200_000 + 30);
  await page.keyboard.press(tab);
  await expect(weather).toBeFocused();
  await page.keyboard.press(tab);
  await expect(page.locator('#after')).toBeFocused();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(weather).toBeFocused();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(lane.getByRole('button', { name: 'Event [30]' })).toBeFocused();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(collapse).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press(tab);
  await expect(page.locator('#after')).toBeFocused();
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD preserves held Space on refresh and drops it on ambiguous identity or disable', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { manager, controller, blocks, now } = await mount4DTimeline(page, baseURL!, -7_200_000);
  await blocks.evaluate(rows => {
    const current = rows[0]!;
    rows.unshift({ ...current, id: 'sibling', name: 'Sibling', startMs: current.startMs - 7_200_000, endMs: current.startMs - 3_600_000 });
  });
  await manager.evaluate(fourD => fourD.enable());
  const seeks = await controller.evaluateHandle(clock => {
    const times: number[] = [];
    clock.onTimeChange((ms: number) => times.push(ms));
    return times;
  });
  const events = page.locator('.ge-lane-conflicts .ge-event-block');
  const held = await events.last().evaluateHandle(el => el);
  await events.first().hover();
  await events.last().focus();
  expect(await events.last().evaluate(el => document.activeElement === el)).toBe(true);
  await page.keyboard.down('Space');
  await blocks.evaluate(rows => {
    const current = rows.splice(1, 1)[0]!;
    rows.unshift({ ...current, name: 'Revised event', startMs: current.startMs + 60_000 });
  });
  await page.clock.runFor(1501);
  expect(await events.first().evaluate((el, original) => el === original, held)).toBe(true);
  await expect(events.first()).toBeFocused();
  await expect(events.first()).toHaveAccessibleName(/Revised event/);
  await expect(page.locator('.ge-swimlane-tooltip')).toContainText('Sibling');
  expect(await seeks.jsonValue()).toEqual([]);
  await page.keyboard.up('Space');
  expect(await seeks.jsonValue()).toEqual([now - 7_140_000]);

  await page.keyboard.down('Space');
  await blocks.evaluate(rows => { rows[1]!.id = rows[0]!.id; });
  await page.clock.runFor(1501);
  await page.keyboard.up('Space');
  expect(await held.evaluate(el => el.isConnected)).toBe(false);
  const collapse = page.locator('.ge-swimlane-controls button');
  await expect(collapse).toBeFocused();
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await events.first().focus();
  await page.keyboard.down('Space');
  await manager.evaluate(fourD => fourD.disable());
  await page.keyboard.up('Space');
  await expect(events).toHaveCount(0);
  expect(await seeks.jsonValue()).toEqual([now - 7_140_000]);
});

test('narrow timeline HUD scrolls from playback to 4D weather by keyboard and wheel', async ({ page, baseURL, browserName }) => {
  const { manager, controller, now } = await mount4DTimeline(page, baseURL!);
  const timeline = page.locator('.ge-timeline');
  const controls = timeline.locator('button:not(.ge-event-block), input, select');
  const weather = timeline.locator('.ge-lane-weather .ge-event-block');
  const collapse = timeline.locator('.ge-swimlane-controls button');
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  for (const [width, height] of [[320, 200], [480, 300]] as const) {
    await page.setViewportSize({ width, height });
    await manager.evaluate(fourD => fourD.enable());
    await expect(controls).toHaveCount(10);
    expect(await timeline.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(40);
    expect(await timeline.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.locator('#before').focus();
    for (const control of await controls.all()) {
      await page.keyboard.press(tab);
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport({ ratio: 1 });
      expect(await control.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })).toBe(true);
    }
    await expect(collapse).toBeFocused();
    await page.keyboard.press('Space');
    await expect(weather).toBeHidden();
    await page.keyboard.press('Space');
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('End');
    await expect(weather).toBeInViewport({ ratio: 1 });
    await weather.hover();
    await expect(timeline.locator('.ge-swimlane-tooltip')).toContainText('Fixture storm');
    await weather.click();
    expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 10_800_000);
    await page.mouse.wheel(0, -600);
    await expect(controls.first()).toBeInViewport({ ratio: 1 });
    await timeline.getByRole('button', { name: 'Latest' }).click();
    await manager.evaluate(fourD => fourD.disable());
    await expect(timeline.locator('.time-scrubber-hud')).toHaveCSS('position', 'absolute');
  }
});

async function mountAutoFollowHud(page: Page, fourDActive: boolean) {
  return page.evaluateHandle(async active => {
    const components = '/src/components';
    const { GlobeHUD } = await import(`${components}/GlobeHUD.ts`);
    const { GlobeSearch } = await import(`${components}/gods-vision/GlobeSearch.ts`);
    const host = document.querySelector('.gods-vision-container')!;
    const strip = document.createElement('div');
    strip.className = 'ge-drag-strip';
    host.prepend(strip);
    new GlobeSearch({}, host).mount();
    const hud = new GlobeHUD(host);
    hud.updateState({ fourDActive: active, tickerItems: ['Offline ticker item'] });
    const calls = { exit: 0, skip: 0 };
    hud.setOnExit(() => calls.exit++);
    hud.setOnAutoFollowSkip(() => calls.skip++);
    return { calls, hud };
  }, fourDActive);
}

test('desktop heatmap stays clear of theater hints and expanded search in both directions', async ({ page, baseURL }) => {
  await mountTimelineHud(page, baseURL!);
  const toggle = await page.evaluateHandle(async () => {
    const modulePath = '/src/components/gods-vision/GlobeHeatmapToggle.ts';
    const { GlobeHeatmapToggle } = await import(modulePath);
    const heatmap = new GlobeHeatmapToggle(document.querySelector('.gods-vision-container'));
    heatmap.mount();
    return heatmap;
  });
  await mountAutoFollowHud(page, false);
  await page.locator('.ge-search-results').evaluate(results => {
    for (let i = 0; i < 4; i++) {
      const item = document.createElement('button');
      item.className = 'ge-search-result-item';
      item.textContent = 'Offline result ' + i;
      results.append(item);
    }
  });
  const heatmap = page.locator('.globe-heatmap-toggle');
  const fire = heatmap.getByRole('button', { name: 'Fire' });
  const slider = heatmap.getByRole('slider');
  for (const [width, height] of [[1080, 576], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    for (const dir of ['ltr', 'rtl']) {
      await page.evaluate(direction => {
        document.documentElement.dir = direction;
        for (const animation of document.getAnimations()) {
          if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
        }
      }, dir);
      await expect(heatmap).toBeInViewport({ ratio: 1 });
      const search = (await page.locator('.ge-search-root').boundingBox())!;
      const hints = (await page.locator('.ge-hud-hints').boundingBox())!;
      const panel = (await heatmap.boundingBox())!;
      expect(search.x + search.width).toBeLessThanOrEqual(panel.x);
      expect(panel.x + panel.width).toBeLessThanOrEqual(hints.x);
      await fire.click();
      expect(await toggle.evaluate(control => control.getState().selected)).toBe('fire');
      const range = (await slider.boundingBox())!;
      await slider.click({ position: { x: range.width / 4, y: range.height / 2 } });
      const opacity = await toggle.evaluate(control => control.getState().opacity);
      if (dir === 'ltr') expect(opacity).toBeLessThan(0.5);
      else expect(opacity).toBeGreaterThan(0.5);
      await fire.click();
      expect(await toggle.evaluate(control => control.getState().selected)).toBeNull();
    }
  }
});

test('timeline HUD keeps Exit and Skip reachable while auto-follow opens and closes', async ({ page, baseURL, browserName }) => {
  const { manager } = await mount4DTimeline(page, baseURL!);
  await manager.evaluate(fourD => fourD.enable());
  const fixture = await mountAutoFollowHud(page, true);
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const search = page.locator('.ge-search-input');
  const nav = page.locator('#geLayerBar button').last();
  const skip = page.locator('.ge-autofollow-skip');
  const exit = page.locator('#geExitBtn');
  await expect(skip).toBeHidden();
  for (const [width, height, length, dir, count] of [[320, 200, 24, 'ltr', 1], [320, 200, 60, 'rtl', 2], [1199, 719, 60, 'ltr', 3]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(direction => { document.documentElement.dir = direction; }, dir);
    await fixture.evaluate(({ hud }, n) => {
      hud.updateAutoFollowState({ name: 'Offline target'.padEnd(n, 'x') }, 1, 5);
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
      }
    }, length);
    await page.locator('.ge-layer-btn').first().focus();
    await expect(page.locator('.ge-autofollow-counter')).toHaveText('2/5');
    for (const target of [exit, skip, search, page.locator('.ge-drag-strip'), page.locator('.ge-layer-btn').first(), page.locator('.time-scrubber-hud__play')]) {
      expect(await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }), target.toString()).toBe(true);
    }
    const clock = await page.locator('.ge-hud-clock').boundingBox();
    const ticker = await page.locator('.ge-hud-ticker').boundingBox();
    const card = await page.locator('.ge-autofollow-card').boundingBox();
    expect(clock!.x + clock!.width).toBeLessThanOrEqual(ticker!.x);
    expect(ticker!.x + ticker!.width).toBeLessThanOrEqual(width);
    expect(Math.max(clock!.y + clock!.height, ticker!.y + ticker!.height)).toBeLessThanOrEqual(card!.y);
    for (const [before, button] of [[search, exit], [nav, skip]] as const) {
      await before.focus();
      await page.keyboard.press(tab);
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS('outline-style', 'solid');
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click();
    }
    expect(await fixture.evaluate(({ calls }) => calls)).toEqual({ exit: count, skip: count });
    await fixture.evaluate(({ hud }) => hud.updateAutoFollowState(null, 0, 0));
    await expect(skip).toBeHidden();
    await nav.focus();
    await page.keyboard.press(tab);
    await expect(page.locator('#after')).toBeFocused();
  }
});

test('ordinary timeline HUD leaves Auto-Follow, Skip and Exit reachable before and after activation', async ({ page, baseURL, browserName }) => {
  await mountTimelineHud(page, baseURL!);
  const fixture = await mountAutoFollowHud(page, false);
  await fixture.evaluate(({ hud }) => {
    hud.setOnLayerToggle((key: string, enabled: boolean) => {
      if (key === 'autoFollow') hud.updateAutoFollowState(enabled ? { name: 'Offline'.padEnd(60, 'x') } : null, 1, 5);
    });
  });
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
  const toggle = page.locator('[data-layer="autoFollow"]');
  const skip = page.locator('.ge-autofollow-skip');
  const exit = page.locator('#geExitBtn');
  const clickToggle = async () => {
    await toggle.evaluate(el => el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' }));
    const rect = (await toggle.boundingBox())!;
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  };
  for (const [width, height, dir, count] of [[320, 200, 'ltr', 1], [640, 300, 'rtl', 2], [1200, 720, 'ltr', 3]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(direction => { document.documentElement.dir = direction; }, dir);
    await expect(skip).toBeHidden();
    await clickToggle();
    expect(await skip.isVisible()).toBe(true);
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
      }
    });
    await page.locator('#before').focus();
    for (const name of ['play', 'track', 'speed', 'latest']) {
      await page.keyboard.press(tab);
      const control = page.locator(`.time-scrubber-hud__${name}`);
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press(tab);
    await expect(page.locator('.ge-search-input')).toBeFocused();
    await page.keyboard.press(tab);
    await expect(exit).toBeFocused();
    await exit.click();
    await page.locator('#geLayerBar button').last().focus();
    await page.keyboard.press(tab);
    await expect(skip).toBeFocused();
    await expect(skip).toHaveCSS('outline-style', 'solid');
    await skip.click();
    expect(await fixture.evaluate(({ calls }) => calls)).toEqual({ exit: count, skip: count });
    await clickToggle();
    expect(await skip.isVisible()).toBe(false);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(skip).toBeVisible();
    await page.keyboard.press('Space');
    await expect(skip).toBeHidden();
  }

  await page.setViewportSize({ width: 320, height: 568 });
  const alerts = await fixture.evaluateHandle(({ hud }) => {
    const clicked: string[] = [];
    hud.setOnAlertClick((_lat: number, _lon: number, name: string) => clicked.push(name));
    hud.updateState({
      topAlerts: Array.from({ length: 5 }, (_, i) => ({ name: `Alert ${i}`, type: 'weather', severity: 9, lat: 0, lon: 1 })),
    });
    return clicked;
  });
  await clickToggle();
  await expect(skip).toBeVisible();
  await page.locator('.ge-hud-alert-clickable').last().click();
  expect(await alerts.jsonValue()).toEqual(['Alert 4']);
});

test('4D search results stay clear of slider drags and release playback space on selection', async ({ page, baseURL }) => {
  const { manager, controller } = await mount4DTimeline(page, baseURL!);
  await manager.evaluate(fourD => fourD.enable());
  let count = 0;
  await page.route('https://nominatim.openstreetmap.org/search?**', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: Array.from({ length: count }, (_, i) => ({
      display_name: 'Offline place ' + (i + 1), lat: '0', lon: String(count - i - 1),
    })),
  }));
  const fixture = await page.evaluateHandle(async () => {
    const components = '/src/components';
    const { GlobeSearch } = await import(`${components}/gods-vision/GlobeSearch.ts`);
    const { GlobeHUD } = await import(`${components}/GlobeHUD.ts`);
    const host = document.querySelector('.gods-vision-container')!;
    const flights: number[] = [];
    const camera = { flyTo: ({ destination }: { destination: { y: number } }) => flights.push(destination.y) };
    new GlobeSearch({ camera }, host).mount();
    return { hud: new GlobeHUD(host), flights };
  });
  const timeline = page.locator('.ge-timeline');
  const track = timeline.getByRole('slider');
  const results = page.locator('.ge-search-result-item');
  for (const [width, dir, alerts, places] of [[992, 'ltr', 0, 5], [1120, 'rtl', 0, 4], [992, 'rtl', 5, 5]] as const) {
    count = places;
    await page.setViewportSize({ width, height: 576 });
    await fixture.evaluate(({ hud, flights }, options) => {
      document.documentElement.dir = options.dir;
      flights.length = 0;
      hud.updateState({
        fourDActive: true,
        topAlerts: Array.from({ length: options.alerts }, (_, i) => ({ name: 'Alert ' + i, type: 'weather', severity: 9, lat: 0, lon: 1 })),
      });
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
      }
    }, { dir, alerts });
    const before = (await timeline.boundingBox())!;
    const latest = await controller.evaluate(clock => clock.getCurrentMs());
    await page.locator('.ge-search-input').fill('Offline');
    await page.clock.runFor(401);
    await expect(results).toHaveCount(places);
    const last = (await results.last().boundingBox())!;
    const opened = (await timeline.boundingBox())!;
    const initial = (await track.boundingBox())!;
    await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
    await page.mouse.down();
    const held = (await track.boundingBox())!;
    await page.mouse.move(held.x + held.width / 2 + (dir === 'ltr' ? -50 : 50), held.y + held.height / 2, { steps: 3 });
    await page.mouse.up();
    expect(await fixture.evaluate(({ flights }) => flights)).toEqual([]);
    expect(await controller.evaluate(clock => clock.getCurrentMs())).toBeLessThan(latest);
    expect(last.y + last.height).toBeLessThanOrEqual(opened.y);
    if (alerts) expect(opened.y).toBe(before.y);
    await results.last().click();
    // Only the final synthetic place lies on the prime meridian.
    expect(await fixture.evaluate(({ flights }) => flights)).toEqual([0]);
    await expect(results).toHaveCount(0);
    await timeline.getByRole('button', { name: 'Latest' }).click();
    expect((await timeline.boundingBox())!.y).toBe(before.y);
  }
});

test('desktop timeline HUD leaves 4D weather events clickable across collapse and reopening', async ({ page, baseURL }) => {
  const { manager } = await mount4DTimeline(page, baseURL!);
  const hud = page.locator('.time-scrubber-hud');
  const slider = hud.getByRole('slider');
  const lane = page.locator('.ge-swimlane');
  const weather = lane.locator('.ge-lane-weather .ge-event-block');
  for (const [width, height] of [[1200, 720], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    const inactive = await hud.boundingBox();
    const anchor = Number(await slider.getAttribute('max'));
    await manager.evaluate(fourD => fourD.enable());
    expect(await page.locator('canvas').boundingBox()).toEqual({ x: 0, y: 0, width, height });
    await expect(lane).toBeInViewport({ ratio: 1 });
    await expect(hud).toBeInViewport({ ratio: 1 });
    expect(await hud.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      await lane.evaluate(el => el.getBoundingClientRect().top),
    );
    await weather.hover();
    await expect(page.locator('.ge-swimlane-tooltip')).toContainText('Fixture storm');
    await weather.click();
    await expect(slider).toHaveValue(String(anchor - 10_800_000));
    await lane.getByRole('button', { name: 'Collapse swimlane' }).click();
    await expect(weather).toBeHidden();
    await hud.getByRole('button', { name: 'Latest' }).click();
    await lane.getByRole('button', { name: 'Expand swimlane' }).click();
    await weather.click();
    await expect(hud.locator('.time-scrubber-hud__zone')).toHaveText('Selected time');
    await hud.getByRole('button', { name: 'Latest' }).click();
    await manager.evaluate(fourD => fourD.disable());
    await expect(lane).toHaveCount(0);
    expect(await hud.boundingBox()).toEqual(inactive);
  }
});

test('timeline HUD aligns NOW with the event and drag scale in both text directions', async ({ page, baseURL }) => {
  const { controller, manager, now } = await mount4DTimeline(page, baseURL!);
  await manager.evaluate(fourD => fourD.enable());
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 720 });
    for (const dir of ['ltr', 'rtl']) {
      await controller.evaluate(clock => clock.snapToNow());
      const geometry = await page.evaluate(direction => {
        document.documentElement.dir = direction;
        const track = document.querySelector('.ge-lane-conflicts .ge-lane-track')!;
        const event = track.querySelector('.ge-event-block')!;
        const line = document.querySelector('.ge-now-line')!;
        const empty = document.querySelector('.ge-lane-disasters .ge-lane-track')!.getBoundingClientRect();
        const header = document.querySelector('.ge-swimlane-header')!.getBoundingClientRect();
        const label = document.querySelector('.ge-now-label')!.getBoundingClientRect();
        const rect = track.getBoundingClientRect();
        const marker = line.getBoundingClientRect();
        const center = marker.left + marker.width / 2;
        const x = Math.round(center);
        const y = Math.round(rect.top + rect.height / 2);
        const dragY = Math.round(empty.top + empty.height / 2);
        return {
          x, y, center, left: rect.left, width: rect.width, start: event.getBoundingClientRect().left,
          dragY, labelY: Math.round(label.top + label.height / 2), gap: marker.top - header.bottom,
          labelClear: label.top >= header.bottom,
          hits: [
            document.elementFromPoint(x - 4, y) === track,
            document.elementFromPoint(x, dragY) === line,
            document.elementFromPoint(x + 4, y) === event,
          ],
        };
      }, dir);
      const expected = geometry.left + 0.58 * geometry.width;
      expect(Math.abs(geometry.center - expected), `marker at ${width}px ${dir}`).toBeLessThan(0.1);
      expect(Math.abs(geometry.start - expected)).toBeLessThan(0.1);
      expect(geometry.gap).toBeGreaterThanOrEqual(16);
      expect(geometry.labelClear).toBe(true);
      expect(geometry.hits).toEqual([true, true, true]);
      const { x, y } = geometry;
      await page.mouse.click(x + 4, y);
      expect(await controller.evaluate(clock => clock.isLive())).toBe(false);
      expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now);
      const destination = Math.round(geometry.left + 0.4 * geometry.width);
      const targetMs = now + ((destination - geometry.left) / geometry.width - 0.58) * 86_400_000;
      for (const dragY of [geometry.dragY, geometry.labelY]) {
        await controller.evaluate(clock => clock.snapToNow());
        await page.mouse.move(x, dragY);
        await page.mouse.down();
        await page.mouse.move(destination, dragY);
        await page.mouse.up();
        expect(await controller.evaluate(clock => clock.getCurrentMs())).toBeCloseTo(targetMs, 2);
      }
    }
  }
  await manager.evaluate(fourD => fourD.disable());
});

test('timeline HUD keeps a one-hour event centered on NOW clickable at 30d', async ({ page, baseURL }) => {
  const { controller, manager, now } = await mount4DTimeline(page, baseURL!, -1_800_000);
  await manager.evaluate(fourD => fourD.enable());
  await page.getByRole('button', { name: '30d', exact: true }).click();
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 720 });
    for (const dir of ['ltr', 'rtl']) {
      await controller.evaluate(clock => clock.snapToNow());
      const { x, y } = await page.locator('.ge-lane-conflicts .ge-event-block').evaluate((el, direction) => {
        document.documentElement.dir = direction;
        const rect = el.getBoundingClientRect();
        return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
      }, dir);
      await page.mouse.click(x, y);
      expect(await controller.evaluate(clock => clock.getCurrentMs())).toBe(now - 1_800_000);
    }
  }
  await manager.evaluate(fourD => fourD.disable());
});

for (const dpr of [1, 2, 3]) {
  test.describe(`Globe render budget at DPR ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr, viewport: { width: 320, height: 200 } });

    test('caps backing pixels and renders Earth before and after resize', async ({ page, baseURL }) => {
      const origin = new URL(baseURL ?? 'http://127.0.0.1:4173').origin;
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
          if (url.pathname === '/globe-render-fixture.html') {
            await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body style="margin:0"><div id="globe" style="position:relative;width:100vw;height:100vh"></div></body></html>' });
          } else await route.continue();
          return;
        }
        await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGPQWJDwHx9mGBkKAMOCicEHStCyAAAAAElFTkSuQmCC', 'base64') });
      });
      await page.goto('/globe-render-fixture.html');
      await page.evaluate(async () => {
        const modulePath = '/src/components/CesiumGlobe.ts';
        const { CesiumGlobe } = await import(modulePath);
        const globe = new CesiumGlobe({ container: document.querySelector('#globe'), entryStartedMs: performance.now() });
        await globe.initialize();
        const viewer = globe.cesiumViewer;
        const state = { globe, errors: [] as string[], greenEarth: false };
        Object.assign(window, { globeRenderFixture: state });
        viewer.scene.renderError.addEventListener((_scene: unknown, error: unknown) => state.errors.push(String(error)));
        viewer.scene.postRender.addEventListener(() => {
          if (state.greenEarth) return;
          const canvas = viewer.canvas;
          const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
          if (!gl) return;
          const pixel = new Uint8Array(4);
          gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          state.greenEarth = pixel[1]! > pixel[0]! + 30 && pixel[1]! > pixel[2]! + 15 && pixel[3] === 255;
        });
      });
      for (const size of [{ width: 320, height: 200 }, { width: 480, height: 300 }]) {
        await page.setViewportSize(size);
        const canvas = page.locator('#globe .cesium-widget canvas');
        await expect(canvas).toHaveAttribute('width', String(size.width * Math.min(dpr, 2)));
        await expect(canvas).toHaveAttribute('height', String(size.height * Math.min(dpr, 2)));
        await page.evaluate(() => {
          const state = (window as unknown as { globeRenderFixture: { greenEarth: boolean } }).globeRenderFixture;
          state.greenEarth = false;
        });
        await page.waitForFunction(() => (window as unknown as { globeRenderFixture: { greenEarth: boolean } }).globeRenderFixture.greenEarth, null, { timeout: 15000 });
      }
      const renderErrors = await page.evaluate(() => {
        const state = (window as unknown as { globeRenderFixture: { errors: string[]; globe: { destroy(): void } } }).globeRenderFixture;
        state.globe.destroy();
        return state.errors;
      });
      expect(renderErrors).toEqual([]);
      expect(errors).toEqual([]);
      await expect(page.locator('#globe canvas')).toHaveCount(0);
    });
  });
}
