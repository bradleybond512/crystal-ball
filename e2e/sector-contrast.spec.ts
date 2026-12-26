import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('sector names and changes stay readable in Classic and Home', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (/^\/(src|node_modules|@vite|@id|@fs)\//.test(url.pathname)) return route.continue();
    if (url.pathname !== '/tests/sector-contrast.html') return route.abort();
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div class="panels-grid" id="panelsGrid"></div><div class="home-shell" hidden></div>',
    });
  });
  await page.goto('/tests/sector-contrast.html');
  await page.evaluate(async () => {
    for (const style of ['base-layer', 'happy-theme', 'home-shell']) await import(`/src/styles/${style}.css`);
    const panelPath = '/src/components/MarketPanel.ts';
    const { HeatmapPanel } = await import(panelPath);
    const panel = new HeatmapPanel();
    document.getElementById('panelsGrid')!.append(panel.getElement());
    panel.renderHeatmap([0, 0.5, 1, 2, -0.5, -1, -2].map((change, i) => ({ name: `Sector ${i}`, change })));
  });
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });

  for (const home of [false, true]) {
    if (home) await page.evaluate(async () => {
      const hostPath = '/src/components/PanelFocusHost.ts';
      const { PanelFocusHost } = await import(hostPath);
      const home = document.querySelector<HTMLElement>('.home-shell')!;
      const panel = document.querySelector<HTMLElement>('[data-panel="heatmap"]')!;
      const host = new PanelFocusHost({ ensurePanel: async () => ({ getElement: () => panel }), onOpenClassic() {} });
      host.mount(home);
      document.body.classList.add('home-shell-active');
      home.hidden = false;
      await host.open('heatmap');
    });
    const host = home ? '.hs-focus-body' : '.panels-grid';
    const cells = page.locator(`${host} .heatmap-cell`);
    await expect(cells).toHaveCount(7);
    for (const variant of ['full', 'happy']) {
      await page.evaluate(value => { document.documentElement.dataset.variant = value; }, variant);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        const results = await cells.evaluateAll(items => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          const luminance = (color: string) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = 'transparent';
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
            if (alpha !== 255) throw new Error(`Expected an opaque sector color, got ${color}`);
            const linear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            return 0.2126 * linear(r! / 255) + 0.7152 * linear(g! / 255) + 0.0722 * linear(b! / 255);
          };
          return items.flatMap(cell => {
            const bg = luminance(getComputedStyle(cell).backgroundColor);
            return ['.sector-name', '.sector-change'].map(selector => {
              const text = cell.querySelector(selector)!;
              if (!text.textContent || !text.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
                throw new Error(`Invisible ${selector}`);
              }
              const fg = luminance(getComputedStyle(text).color);
              return { label: cell.className + selector, ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
            });
          });
        });
        for (const { label, ratio } of results) {
          expect.soft(ratio, `${variant === 'happy' ? 'happy ' : ''}${theme} ${host} ${label}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  }
});
