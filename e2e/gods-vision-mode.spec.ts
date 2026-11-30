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
