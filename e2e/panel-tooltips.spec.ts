import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

async function mount(page: Page, locale: string, origin: string) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (/^\/(src|node_modules|@vite|@id|@fs)\//.test(url.pathname)) return route.continue();
    if (url.pathname !== '/tests/panel-help.html') return route.abort();
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="panels-grid" id="panelsGrid" style="width:288px;grid-auto-rows:200px"></div><div class="home-shell" hidden></div>',
    });
  });
  await page.goto('/tests/panel-help.html');
  await page.evaluate(async lang => {
    for (const style of ['base-layer', 'happy-theme', 'gods-eye-4d', 'modes', 'window-chrome', 'home-shell', 'library', 'map-feature-list']) {
      await import(`/src/styles/${style}.css`);
    }
    localStorage.setItem('i18nextLng', lang);
    const i18n = '/src/services/i18n.ts';
    await (await import(i18n)).initI18n();
    const load = async (name: string) => (await import(`/src/components/${name}.ts`))[name];
    const panels = new Map<string, { getElement(): HTMLElement }>();
    for (const name of ['AirQualityPanel', 'SatelliteFiresPanel', 'PopulationExposurePanel']) {
      const Panel = await load(name);
      const panel = new Panel();
      const root = panel.getElement();
      root.classList.add('span-1');
      document.getElementById('panelsGrid')!.append(root);
      panels.set(root.dataset.panel, panel);
    }
    const PanelFocusHost = await load('PanelFocusHost');
    const host = new PanelFocusHost({ ensurePanel: async (id: string) => panels.get(id), onOpenClassic() {} });
    const home = document.querySelector<HTMLElement>('.home-shell')!;
    host.mount(home);
    Object.assign(window, { async showPanel(id: string, focused: boolean) {
      host.close();
      for (const [key, panel] of panels) panel.getElement().style.display = key === id ? '' : 'none';
      document.body.classList.toggle('home-shell-active', focused);
      home.hidden = !focused;
      if (focused) await host.open(id);
    } });
  }, locale);
}

for (const locale of ['en', 'ar']) {
  test(`Fires and Air Quality help fits the dashboard and Home in ${locale}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 400 });
    await mount(page, locale, new URL(baseURL!).origin);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    for (const focused of [false, true]) {
      const host = focused ? '.hs-focus-body' : '.panels-grid';
      for (const id of ['population-exposure', 'satellite-fires', 'air-quality']) {
        await page.evaluate(async args => {
          const fixture = window as unknown as { showPanel(id: string, focused: boolean): Promise<void> };
          await fixture.showPanel(args.id, args.focused);
        }, { id, focused });
        const root = page.locator(`${host} > [data-panel="${id}"]`);
        const info = root.locator('.panel-info-btn');
        const tip = root.locator('.panel-info-tooltip');
        if (id === 'population-exposure') {
          await expect(root.locator('.panel-info-wrapper')).toHaveCSS('position', 'relative');
          continue;
        }
        for (const theme of ['light', 'dark']) {
          await page.evaluate(mode => {
            document.documentElement.dataset.theme = mode;
            document.body.classList.toggle('is-desktop-macos', mode === 'dark');
          }, theme);
          await info.focus();
          await page.keyboard.press('Enter');
          await expect(tip).toHaveCSS('opacity', '1');
          const result = await tip.evaluate(el => {
            const panel = el.closest('.panel')!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(el);
            const lines = [...range.getClientRects()];
            const readable = lines.every(line => line.left >= panel.left && line.right <= panel.right
              && line.top >= panel.top && line.bottom <= panel.bottom
              && [line.left + 1, line.right - 1].every(x => el.contains(document.elementFromPoint(x, line.top + line.height / 2))));
            const luminance = (rgb: string) => rgb.match(/[\d.]+/g)!.slice(0, 3).reduce((sum, channel, i) => {
              const n = Number(channel) / 255;
              return sum + [0.2126, 0.7152, 0.0722][i]! * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
            }, 0);
            const css = getComputedStyle(el);
            if (!css.backgroundColor.startsWith('rgb(') || !css.color.startsWith('rgb(')) throw new Error('Expected opaque help colors');
            const bg = luminance(css.backgroundColor);
            const fg = luminance(css.color);
            return { lines: lines.length, readable, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
          });
          expect(result.lines).toBeGreaterThan(0);
          expect(result.readable, `${id} in ${host} / ${theme}`).toBe(true);
          expect(result.contrast).toBeGreaterThanOrEqual(4.5);
          await page.keyboard.press('Space');
          await expect(tip).toBeHidden();
          await expect(info).toBeFocused();
        }
        await info.click();
        await tip.hover();
        await expect(tip).toBeVisible();
        await root.locator('.panel-title').click();
        await expect(tip).toBeHidden();
      }
    }
  });
}
