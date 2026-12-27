import { expect as baseExpect, test, type Page, type TestInfo } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 5000 });

async function mount(page: Page) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' && !url.pathname.startsWith('/api/')) return route.continue();
    return route.fulfill({ contentType: 'application/json', body: '[]' });
  });
  await page.route('**/tests/settings-keyboard-fixture.html', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html><head><title>Settings keyboard</title></head><body><button id="outside">Outside</button></body></html>',
  }));
  await page.goto('/tests/settings-keyboard-fixture.html');
  await page.evaluate(async () => {
    // Match main.ts: the base stylesheet is layered and shell/theme CSS is not.
    await import('/src/styles/base-layer.css');
    await import('/src/styles/happy-theme.css');
    await import('/src/styles/gods-eye-4d.css');
    await import('/src/styles/modes.css');
    await import('/src/styles/window-chrome.css');
    await import('/src/styles/home-shell.css');
    await import('/src/styles/library.css');
    const { initI18n } = await import('/src/services/i18n.ts');
    await initI18n();
    const { UnifiedSettings } = await import('/src/components/UnifiedSettings.ts');
    const { SavedPlaceModal } = await import('/src/components/SavedPlaceModal.ts');
    const { getSavedPlace } = await import('/src/services/saved-places.ts');
    const { CommandPalettePanel } = await import('/src/components/CommandPalettePanel.ts');
    const { createCommandRegistry } = await import('/src/services/command-palette/command-registry.ts');
    const { paletteCaptureNet } = await import('/src/services/keyboard/shortcut-bootstrap.ts');
    const registry = createCommandRegistry();
    Object.assign(window, { paletteRegistry: registry });
    registry.register({ id: 'keyboard-fixture', title: 'Keyboard fixture command', category: 'action', keywords: [], action: () => {} });
    const palette = new CommandPalettePanel({
      registry,
      readSearchTitles: (scope: 'alerts' | 'situations') => Array.from({ length: 10 }, (_, index) =>
        `${scope === 'alerts' ? 'River' : 'التنبيه'} ${index + 1}`),
    });
    palette.mount(document.body);
    window.addEventListener('keydown', paletteCaptureNet, true);
    document.addEventListener('cb:toggle-cmdk', () => palette.toggle());
    const state = window as unknown as { settings: InstanceType<typeof UnifiedSettings>; escaped: number; underlyingHomeEscapes: number };
    state.underlyingHomeEscapes = 0;
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) state.underlyingHomeEscapes++;
    });
    state.escaped = 0;
    document.addEventListener('keydown', event => { if (event.key === 'Escape') state.escaped++; }, true);
    const place = new SavedPlaceModal({ onPickLocationMode: () => {} });
    state.settings = new UnifiedSettings({
      getPanelSettings: () => ({}), togglePanel: () => {}, setPanelsEnabled: () => {},
      getDisabledSources: () => new Set(), toggleSource: () => {}, setSourcesEnabled: () => {},
      getAllSourceNames: () => Array.from({ length: 90 }, (_, index) => `Fixture source ${index + 1}`),
      statusPanel: {
        getFeeds: () => new Map(Array.from({ length: 90 }, (_, index) => [String(index), { name: `Fixture feed ${index + 1}`, status: 'live', itemCount: index, lastUpdate: null }])),
        getApis: () => new Map(), formatTime: () => 'Fixture time',
      } as never, getLocalizedPanelName: (_key: string, fallback: string) => fallback,
      isDesktopApp: false, openCreatePlace: () => place.openCreate(),
      openEditPlace: (id: string) => { const selected = getSavedPlace(id); if (selected) place.openEdit(selected); },
    });
    document.body.append(state.settings.getButton());
  });
}

test.beforeEach(async ({ page }) => mount(page));

for (const locale of ['en', 'ar']) test(`Settings switches name and show keyboard focus (${locale})`, async ({ page }) => {
  const rows = await page.evaluate(async lang => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const labels = (await load(`/src/locales/${lang}.json`)).default.components.insights;
    if (lang === 'ar') await load('/src/styles/macos-native.css');
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.body.classList.toggle('is-desktop-macos', lang === 'ar');
    const { settings } = window as unknown as { settings: {
      toggleRowHtml(id: string, label: string, description: string, checked: boolean): string;
    } };
    // Exercise the production markup without dispatching changes to real preference handlers.
    const rows = [
      { id: 'fixture-cloud', label: labels.aiFlowCloudLabel, description: labels.aiFlowCloudDesc, checked: false },
      { id: 'fixture-browser', label: labels.aiFlowBrowserLabel, description: labels.aiFlowBrowserDesc, checked: true },
    ];
    document.body.innerHTML = `<div id="unifiedSettingsModal" class="modal-overlay active">
      <div class="modal unified-settings-modal"><div class="unified-settings-tab-panel active">
      <button id="before">Before</button>
      ${rows.map(row => settings.toggleRowHtml(row.id, row.label, row.description, row.checked)).join('')}
      </div></div></div>`;
    // Only the top of the second switch is visible before Tab scrolls it into view.
    const scroller = document.querySelector<HTMLElement>('.unified-settings-tab-panel.active')!;
    const second = scroller.querySelector('#fixture-browser + .ai-flow-slider')!;
    scroller.style.height = `${second.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 13}px`;
    return rows;
  }, locale);
  await page.locator('#before').focus();
  for (const row of rows) {
    const input = page.locator(`#${row.id}`);
    const slider = page.locator(`#${row.id} + .ai-flow-slider`);
    await expect(input).toHaveRole('checkbox');
    await expect(input).toHaveAccessibleName(row.label);
    await expect(input).toHaveAccessibleDescription(row.description);
    await expect(input).toBeChecked({ checked: row.checked });
    await expect(slider).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Tab');
    await expect(input).toBeFocused();
    await expect(slider).toBeVisible();
    await expect(slider).toHaveCSS('outline-style', 'solid');
    expect(await slider.evaluate(el => parseFloat(getComputedStyle(el).outlineWidth))).toBeGreaterThanOrEqual(2);
    expect(await slider.evaluate(el => {
      const css = getComputedStyle(el);
      const ring = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
      const box = el.getBoundingClientRect();
      const view = el.closest('.unified-settings-tab-panel')!.getBoundingClientRect();
      return box.top - ring >= view.top && box.bottom + ring <= view.bottom
        && box.left - ring >= view.left && box.right + ring <= view.right;
    }), `${row.id} focus ring fits inside the scrollable panel`).toBe(true);
    await page.keyboard.press('Space');
    await expect(input).toBeChecked({ checked: !row.checked });
    await expect(input).toBeFocused();
  }
  await page.locator('#fixture-browser + .ai-flow-slider').click();
  await expect(page.locator('#fixture-browser')).toBeChecked();
});

test('Settings owns browser Tab traversal at wide and narrow sizes', async ({ page }) => {
  for (const size of [{ width: 1280, height: 720 }, { width: 640, height: 480 }]) {
    await page.setViewportSize(size);
    await page.locator('#unifiedSettingsBtn').click();
    const modal = page.locator('#unifiedSettingsModal');
    const close = modal.getByRole('button', { name: 'Close', exact: true });
    await expect(modal).toHaveAttribute('aria-modal', 'true');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(close).not.toBeFocused();
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('#unifiedSettingsModal')))).toBe(true);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await modal.locator('[data-tab="places"]').click();
    await modal.locator('[data-places-action="add"]').focus();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(modal.locator('[data-places-action="add"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#unifiedSettingsBtn')).toBeFocused();
  }
  expect(await page.evaluate(() => (window as unknown as { escaped: number }).escaped)).toBe(0);
});

for (const direction of ['Tab', 'Shift+Tab']) {
  test(`Settled palette keeps focus with no matches on ${direction}`, async ({ page }) => {
    await page.keyboard.press('Meta+k');
    const input = page.locator('.cmdk-v2-input');
    await input.fill('no-fixture-command-matches-this');
    await expect(page.locator('.cmdk-v2-empty')).toHaveText('No commands match.');
    await page.keyboard.press(direction);
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(input).toBeHidden();
  });
}

test('Settled palette wraps past the last row and preserves interior traversal', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 320 });
  await page.evaluate(() => {
    const { paletteRegistry } = window as unknown as {
      paletteRegistry: import('../src/services/command-palette/command-registry').CommandRegistry;
    };
    for (let i = 0; i < 7; i++) {
      paletteRegistry.register({
        id: `boundary-${i}`, title: `Boundary command ${i}`, category: 'panel', keywords: [], action: () => {},
      });
    }
  });
  await page.keyboard.press('Meta+k');
  const input = page.locator('.cmdk-v2-input');
  const rows = page.locator('.cmdk-v2-row');
  await expect(input).toBeFocused();
  await expect(rows).toHaveCount(8);
  await page.keyboard.press('Tab');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(input).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(rows.last()).toBeFocused();
  await expect(rows.last()).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
});

for (const activation of ['Enter', 'click']) {
  test(`Back preserves the next command focus after ${activation}`, async ({ page }) => {
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'alerts' } })));
    const input = page.locator('.cmdk-v2-input');
    const back = page.getByRole('button', { name: 'Back to commands' });
    const command = page.locator('.cmdk-v2-row');
    await expect(input).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await page.clock.install({ time: new Date('2026-02-02T12:00:00Z') });
    await page.clock.pauseAt(new Date('2026-02-02T12:00:01Z'));
    if (activation === 'Enter') await page.keyboard.press('Enter');
    else await back.click();
    await expect(input).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(command).toBeFocused();
    await page.clock.runFor(100);
    await expect(command).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
  });
}

for (const width of [320, 480]) {
  test(`Compact scoped search keeps the final match reachable at ${width}px with larger text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 256 });
    await page.addStyleTag({ content: '.cmdk-v2-panel, .cmdk-v2-input { font-size: 18px; }' });
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'alerts' } })));
    const input = page.locator('.cmdk-v2-input');
    const back = page.getByRole('button', { name: 'Back to commands' });
    const list = page.locator('.cmdk-v2-list');
    const matches = list.getByRole('listitem');
    await expect(input).toBeFocused();
    await input.fill('River');
    await expect(matches).toHaveCount(8);
    await expect(page.locator('.cmdk-v2-status')).toHaveText('8 of 10 matches shown. Refine your search.');
    for (const selector of ['.cmdk-v2-back', '.cmdk-v2-input', '.cmdk-v2-status', '.cmdk-v2-list']) {
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
      await expectHit(page, selector);
    }
    const fitsOneMatch = await matches.first().evaluate(match =>
      match.parentElement!.clientHeight >= match.getBoundingClientRect().height);
    expect(fitsOneMatch).toBe(true);
    const readable = (index: number) => matches.nth(index).evaluate(match => {
      const range = document.createRange();
      range.selectNodeContents(match);
      const text = range.getBoundingClientRect();
      const frame = match.parentElement!.getBoundingClientRect();
      return text.height > 0 && text.top >= frame.top - 1 && text.bottom <= frame.bottom + 1;
    });
    expect(await readable(0)).toBe(true);
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(list).toBeFocused();
    await page.keyboard.press('End');
    await expect(matches.last()).toHaveText('River 8');
    await expect.poll(() => readable(7)).toBe(true);
    await expect(list).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(back).toBeFocused();
    await page.keyboard.down('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await expect(page.locator('.cmdk-v2-row')).toContainText('Keyboard fixture command');
    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
  });
}

test('Scoped counts keep English word order in an RTL palette', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
    document.dispatchEvent(new CustomEvent('cb:palette-search-scope', { detail: { scope: 'situations' } }));
  });
  const input = page.locator('.cmdk-v2-input');
  const status = page.locator('.cmdk-v2-status');
  await input.fill('التنبيه');
  await expect(status).toHaveText('8 of 10 matches shown. Refine your search.');
  const positions = await status.evaluate(el => {
    const left = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, start);
      range.setEnd(el.firstChild!, end);
      return range.getBoundingClientRect().left;
    };
    return [left(0, 1), left(2, 4), left(5, 7)] as const;
  });
  expect(positions[0]).toBeLessThan(positions[1]);
  expect(positions[1]).toBeLessThan(positions[2]);
  await expect(input).toHaveCSS('direction', 'rtl');
  await expect(page.locator('.cmdk-v2-match').first()).toHaveCSS('direction', 'rtl');
  await input.fill('التنبيه 10');
  await expect(status).toHaveText('1 match shown.');
  await expect(status).toHaveCSS('direction', 'ltr');
  await expect(input).toBeFocused();
});

test('CSS-hidden, inert and disabled controls cannot become wrap targets', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  await page.evaluate(() => {
    document.querySelector('#unifiedSettingsModal')!.innerHTML = '<button style="display:none">Display hidden</button><button id="first">First</button><button disabled>Disabled</button><div inert><button>Inert</button></div><button tabindex="-1">Skipped</button><button id="last">Last</button><button style="visibility:hidden">Invisible</button>';
  });
  await page.locator('#last').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#first')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#last')).toBeFocused();
  await page.locator('#first').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#last')).toBeFocused();
  await page.locator('#outside').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#first')).toBeFocused();
});

test('Places handoff has one active dialog and Escape leaves the underlying Home handler untouched', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  await page.locator('[data-tab="places"]').click();
  await page.locator('[data-places-action="add"]').click();
  await expect(page.locator('#unifiedSettingsModal')).not.toHaveClass(/active/);
  await expect(page.locator('#savedPlaceModal')).toHaveClass(/active/);
  await expect(page.locator('.modal-overlay.active')).toHaveCount(1);
  await page.locator('[data-action="pick-map"]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#savedPlaceModal')).toHaveClass(/active/);
  await expect(page.locator('.spm-pick-banner')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-overlay.active')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { escaped: number }).escaped)).toBe(0);
  await page.locator('#unifiedSettingsBtn').click();
  await expect(page.locator('[data-tab="places"]')).toHaveClass(/active/);
});

test('dynamic replacement restores focus while unrelated updates leave it alone', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  await page.evaluate(() => document.querySelector('.unified-settings-close')!.remove());
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('#unifiedSettingsModal')))).toBe(true);
  await page.evaluate(() => document.activeElement!.setAttribute('data-previous-focus', 'true'));
  await page.locator('#outside').focus();
  await page.evaluate(() => document.querySelector('[data-previous-focus]')!.remove());
  await expect(page.locator('#outside')).toBeFocused();
});


test('Edit handoff focuses the real saved-place editor', async ({ page }) => {
  await page.evaluate(async () => {
    const { addSavedPlace } = await import('/src/services/saved-places.ts');
    addSavedPlace({ name: 'Keyboard edit fixture', lat: 0, lon: 0 });
  });
  await page.locator('#unifiedSettingsBtn').click();
  await page.locator('[data-tab="places"]').click();
  await page.locator('[data-places-action="edit"]').click();
  await expect(page.locator('#unifiedSettingsModal')).not.toHaveClass(/active/);
  await expect(page.locator('#savedPlaceModal [data-field="name"]')).toBeFocused();
  await expect(page.locator('#savedPlaceModal [data-field="name"]')).toHaveValue('Keyboard edit fixture');
  await expect(page.locator('.modal-overlay.active')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as unknown as { escaped: number }).escaped)).toBe(0);
});


test('unusable controls at either boundary are excluded from keyboard wrapping', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  for (const skipped of [
    '<div hidden><button>Hidden descendant</button></div>',
    '<div inert><button>Inert descendant</button></div>',
    '<button disabled>Disabled</button>',
    '<fieldset disabled><button>Disabled descendant</button></fieldset>',
    '<button tabindex="-1">Programmatic only</button>',
  ]) {
    await page.evaluate(markup => {
      document.querySelector('#unifiedSettingsModal')!.innerHTML = `${markup}<button id="first">First</button><button id="last">Last</button>${markup}`;
    }, skipped);
    await page.locator('#last').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#first')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#last')).toBeFocused();
  }
});


async function openPaletteWithImmediateEscape(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const target = document.activeElement!;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    target.dispatchEvent(escape);
    return {
      prevented: escape.defaultPrevented,
      settingsOpen: document.querySelector('#unifiedSettingsModal')!.classList.contains('active'),
      placeOpen: document.querySelector('#savedPlaceModal')!.classList.contains('active'),
      picking: Boolean(document.querySelector('.spm-pick-banner')),
      paletteOpen: Boolean(document.querySelector('.cmdk-v2-overlay:not([hidden])')),
      underlyingHomeEscapes: (window as unknown as { underlyingHomeEscapes: number }).underlyingHomeEscapes,
    };
  });
}

test('real command palette owns keyboard above Settings and returns Tab ownership after hiding', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  const immediate = await openPaletteWithImmediateEscape(page);
  expect(immediate).toMatchObject({ prevented: true, settingsOpen: true, paletteOpen: true, underlyingHomeEscapes: 0 });
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.cmdk-v2-row')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cmdk-v2-overlay')).toBeHidden();
  await expect(page.locator('#unifiedSettingsModal')).toHaveClass(/active/);
  expect(await page.evaluate(() => (window as unknown as { underlyingHomeEscapes: number }).underlyingHomeEscapes)).toBe(0);
  await page.keyboard.press('Tab');
  await expect(page.locator('.unified-settings-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#unifiedSettingsModal')).not.toHaveClass(/active/);
});

test('Escape from a focused command row closes only the palette above Settings', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  await page.keyboard.press('Meta+k');
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.cmdk-v2-row')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cmdk-v2-overlay')).toBeHidden();
  await expect(page.locator('#unifiedSettingsModal')).toHaveClass(/active/);
  expect(await page.evaluate(() => (window as unknown as { underlyingHomeEscapes: number }).underlyingHomeEscapes)).toBe(0);
  await page.keyboard.press('Tab');
  await expect(page.locator('.unified-settings-close')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#unifiedSettingsBtn')).toBeFocused();
});

test('real command palette preserves saved-place draft and map picking', async ({ page }) => {
  await page.locator('#unifiedSettingsBtn').click();
  await page.locator('[data-tab="places"]').click();
  await page.locator('[data-places-action="add"]').click();
  await page.locator('#savedPlaceModal [data-field="name"]').fill('Unsaved palette draft');
  await page.locator('[data-action="pick-map"]').click();
  await page.locator('[data-action="pick-cancel"]').focus();
  const immediate = await openPaletteWithImmediateEscape(page);
  expect(immediate).toMatchObject({ prevented: true, placeOpen: true, picking: true, paletteOpen: true, underlyingHomeEscapes: 0 });
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cmdk-v2-overlay')).toBeHidden();
  await expect(page.locator('#savedPlaceModal')).toHaveClass(/active/);
  await expect(page.locator('.spm-pick-banner')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { underlyingHomeEscapes: number }).underlyingHomeEscapes)).toBe(0);
  await page.locator('[data-action="pick-cancel"]').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.spm-pick-banner')).toHaveCount(0);
  await expect(page.locator('#savedPlaceModal [data-field="name"]')).toHaveValue('Unsaved palette draft');
  await expect(page.locator('#savedPlaceModal')).toHaveClass(/active/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#savedPlaceModal')).not.toHaveClass(/active/);
});


// Real alert renderers, deterministic boundary data, and production shell styles.
// These surfaces are deliberately absent from the keyboard-only cases above.
async function mountLayeredSurfaces(page: Page, home = false) {
  await page.evaluate(async (showHome) => {
    await import('/src/styles/macos-native.css');
    await import('/src/styles/home-shell.css');
    const { NotificationStack } = await import('/src/components/NotificationStack.ts');
    const { TriageBar } = await import('/src/components/TriageBar.ts');
    const { AttentionNavigator } = await import('/src/components/AttentionNavigator.ts');
    const { mountImessagePausedNotice } = await import('/src/components/ImessagePausedNotice.ts');
    const { unifiedAlertStore, _setNotifyThrottleForTest } = await import('/src/services/unified-alerts.ts');
    const effects = { review: 0, keepOff: 0, shelfClicks: 0, backgroundClicks: 0 };
    const stack = new NotificationStack();
    stack.mount();
    stack.element.addEventListener('click', () => effects.shelfClicks++);
    new TriageBar().mount(stack.element);
    const navigator = new AttentionNavigator({ onReview: () => { effects.review++; } });
    navigator.mount(stack.element);
    const updateAttention = (count: number) => navigator.update({
      panels: [{ panelId: 'fixture-weather', activeCount: count, maxSeverity: 'critical', maxScore: 99,
        newestEvidenceAt: Date.now(), evidence: [], unreviewedEvidence: [], unreviewedCount: count, promoted: true }],
      severityCounts: { critical: count }, promotedPanelIds: ['fixture-weather'],
    });
    updateAttention(1);
    mountImessagePausedNotice(stack.element, {
      pauseState: () => ({ paused: true, hint: 'fixture recipient', reason: 'recipient_changed' } as never),
      pauseRetained: () => true,
      review: () => { effects.review++; },
      keepOff: async () => { effects.keepOff++; return { ok: true } as never; },
    });
    _setNotifyThrottleForTest(0);
    const alert = { id: 'settings-layer-fixture', source: 'nws', severity: 'critical', title: 'Fixture warning',
      body: 'Sanitized modal layering fixture', timestamp: Date.now(), relevanceScore: 99, acknowledged: false, pinned: false };
    unifiedAlertStore.ingest([alert]);
    document.body.classList.add('is-desktop-macos');
    const style = document.createElement('style');
    style.textContent = `
      html:root { overflow: auto; }
      body.is-desktop-macos { overflow: auto; height: auto; min-height: 2400px; }
      .fixture-main { position: fixed; inset: 40% 0 0; padding-top: 0; }
      #outside, #unifiedSettingsBtn { position: fixed; bottom: 8px; }
      #outside { left: 8px; }
      #unifiedSettingsBtn { right: 8px; }
      .fixture-tall { flex-shrink: 0; height: 2400px; background: linear-gradient(#161d27, #304353); }
      .fixture-home-content { height: 2400px; pointer-events: auto; }
    `;
    document.head.append(style);
    const main = document.createElement('main');
    main.className = 'main-content fixture-main';
    main.innerHTML = '<div class="fixture-tall">Classic fixture background</div>';
    main.addEventListener('click', () => effects.backgroundClicks++);
    document.body.append(main);
    const shell = document.createElement('section');
    shell.className = 'home-shell';
    shell.hidden = !showHome;
    shell.innerHTML = '<div class="home-shell-scroll"><div class="fixture-home-content">Home fixture background</div></div>';
    shell.addEventListener('click', () => effects.backgroundClicks++);
    document.body.append(shell);
    Object.assign(window, {
      fixtureEffects: effects,
      fixtureRefresh: () => {
        unifiedAlertStore.ingest([{ ...alert, title: 'Fixture warning updated', timestamp: Date.now() + 1 }]);
        updateAttention(2);
      },
      fixtureAlerts: () => unifiedAlertStore.getAll().map(({ id, acknowledged, pinned }) => ({ id, acknowledged, pinned })),
    });
    main.scrollTop = 123;
    shell.querySelector('.home-shell-scroll')!.scrollTop = 147;
    window.scrollTo(0, 91);
  }, home);
  await expect(page.locator('.triage-bar')).toBeVisible();
  await expect(page.locator('.attention-navigator')).toBeVisible();
  await expect(page.locator('.cb-imessage-paused')).toBeVisible();
}

async function openSettings(page: Page, tab = 'general') {
  await page.evaluate((selected) => {
    (window as unknown as { settings: { open: (tab: string) => void } }).settings.open(selected);
  }, tab);
  await expect(page.locator('.unified-settings-close')).toBeFocused();
}

async function captureFixture(page: Page, info: TestInfo, name: string) {
  const directory = process.env.SETTINGS_MODAL_EVIDENCE_DIR;
  const path = directory ? `${directory}/${process.env.SETTINGS_MODAL_PHASE ?? 'candidate'}-${name}.png` : info.outputPath(`${name}.png`);
  await page.screenshot({ path });
}

async function expectHit(page: Page, selector: string) {
  expect(await page.locator(selector).evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  }), `${selector} owns its pointer target`).toBe(true);
}

async function openClassicSearch(page: Page) {
  await page.evaluate(async () => {
    const { SearchModal } = await import('/src/components/SearchModal.ts');
    const recent = Array.from({ length: 8 }, (_, i) => i === 7 ? 'Qxzv' : `Previous ${i}`);
    localStorage.setItem('crystalball_recent_searches', JSON.stringify(recent));
    const search = new SearchModal(document.body);
    for (const [type, count] of [['news', 6], ['market', 3], ['country', 4]] as const) {
      search.registerSource(type, Array.from({ length: count }, (_, i) => ({
        id: `${type}-${i}`, title: `Qxzv ${type} ${i}`, subtitle: 'Qxzv sample', data: {},
      })));
    }
    search.setOnSelect(({ id }) => { document.body.dataset.selected = id; });
    search.open();
  });
  const input = page.locator('.search-input');
  const selected = page.locator('.search-result-item.selected');
  const list = page.locator('.search-results');
  const assertReachable = async () => {
    await expect(input).toBeFocused();
    for (const selector of ['.search-input', '.search-result-item.selected', '.search-footer']) {
      await expectHit(page, selector);
      await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => [document.scrollingElement!, document.querySelector('.search-overlay')!,
      document.querySelector('.search-modal')!].map(el => el.scrollTop))).toEqual([0, 0, 0]);
  };
  return { input, selected, list, assertReachable };
}

for (const [width, height] of [[600, 360], [800, 480], [1200, 720]] as const) {
  for (const kind of ['recents', 'results']) {
    test(`Classic Search keeps selected ${kind} and footer visible at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const { input, selected, list, assertReachable } = await openClassicSearch(page);
      if (kind === 'recents') {
        await page.keyboard.press('ArrowUp');
        await expect(selected).toHaveAttribute('data-recent', 'Qxzv');
        await assertReachable();
        await page.keyboard.press('Enter');
        await expect(input).toHaveValue('Qxzv');
        await expect(list.locator('.search-result-item')).toHaveCount(13);
        await expect(selected).toContainText('Qxzv news 0');
        await assertReachable();
        await page.keyboard.press('ArrowUp');
        await expect(selected).toContainText('Qxzv country 3');
        await input.fill('Qxzv sample');
        await expect(list.locator('.search-result-item')).toHaveCount(13);
        await expect(selected).toContainText('Qxzv news 0');
        await assertReachable();
        await page.keyboard.press('ArrowUp');
        await expect(selected).toContainText('Qxzv country 3');
        await input.clear();
        await expect(selected).toHaveAttribute('data-recent', 'Previous 0');
        await assertReachable();
        return;
      }
      await input.fill('Qxzv');
      await expect(list.locator('.search-result-item')).toHaveCount(13);
      await page.keyboard.press('ArrowUp');
      await expect(selected).toContainText('Qxzv country 3');
      await assertReachable();
      const bottom = await list.evaluate(el => el.scrollTop);
      expect(bottom).toBeGreaterThan(0);
      await page.keyboard.press('ArrowDown');
      await expect(selected).toContainText('Qxzv news 0');
      await assertReachable();
      expect(await list.evaluate(el => el.scrollTop)).toBeLessThan(bottom);
      await page.keyboard.press('ArrowUp');
      await assertReachable();
      await page.keyboard.press('Enter');
      await expect(page.locator('.search-overlay')).toHaveCount(0);
      await expect(page.locator('body')).toHaveAttribute('data-selected', 'country-3');
    });
  }
}

test('Classic Search keeps the selected last result visible as the window shrinks', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  const { input, selected, assertReachable } = await openClassicSearch(page);
  await input.fill('Qxzv');
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText('Qxzv country 3');
  await assertReachable();
  for (const size of [{ width: 900, height: 540 }, { width: 600, height: 360 }]) {
    await page.setViewportSize(size);
    await expect(selected).toBeInViewport({ ratio: 1 });
    await expect(selected).toContainText('Qxzv country 3');
    await assertReachable();
  }
  await page.keyboard.press('Enter');
  await expect(page.locator('.search-overlay')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-selected', 'country-3');
});

test('Classic Search focus stays on the input when no rows need scrolling', async ({ page }) => {
  const { input, list } = await openClassicSearch(page);
  await input.fill('Qxzv country 3');
  await expect(list.locator('.search-result-item')).toHaveCount(1);
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(input).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-selected', 'country-3');
});

for (const direction of ['Tab', 'Shift+Tab']) {
  test(`Classic Search focus returns to a visible selection after scrolling with ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 360 });
    const { input, selected, list, assertReachable } = await openClassicSearch(page);
    await input.fill('Qxzv');
    await page.keyboard.press(direction);
    await expect(list).toBeFocused();
    await page.keyboard.press('End');
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(1);
    await expect(selected).not.toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(list).toBeFocused();
    await page.keyboard.press(direction);
    await assertReachable();
    await expect(selected).toContainText('Qxzv news 0');
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-selected', 'news-0');
  });
}

test('Classic Search focus keeps selection visible when Tab interrupts End', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 360 });
  const { input, list, assertReachable } = await openClassicSearch(page);
  await input.fill('Qxzv');
  await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Tab');
  // Allow the browser's pending native End animation to finish before checking visibility.
  await list.evaluate(async el => {
    let top = el.scrollTop;
    let stableSince = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      if (top !== el.scrollTop) {
        top = el.scrollTop;
        stableSince = performance.now();
      }
    } while (performance.now() - stableSince < 350);
  });
  await assertReachable();
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-selected', 'news-0');
});

test('Classic Search focus resumes scrolling after dismissing Help', async ({ page }) => {
  const { input, list } = await openClassicSearch(page);
  await input.fill('Qxzv');
  await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  await page.evaluate(async () => {
    const { HelpOverlay } = await import('/src/components/HelpOverlay.ts');
    const { installShortcuts } = await import('/src/services/keyboard/shortcut-bootstrap.ts');
    const help = new HelpOverlay(installShortcuts().registry);
    help.mount(document.body);
    document.addEventListener('cb:toggle-help', () => help.toggle());
  });
  await page.keyboard.press('Control+Slash');
  await expect(page.locator('.help-close')).toBeFocused();
  await expectHit(page, '.help-close');
  await page.keyboard.press('Tab');
  await expect(page.locator('.help-body')).toBeFocused();
  await page.keyboard.down('Escape');
  await expect(list).toBeFocused();
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(list).toBeFocused();
  await expect(input).toHaveValue('Qxzv');
  await page.keyboard.press('PageDown');
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.search-overlay')).toHaveCount(0);
});

test('Classic Search focus resumes on the results after dismissing Settings', async ({ page }) => {
  const { input, list } = await openClassicSearch(page);
  await input.fill('Qxzv');
  await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  await openSettings(page);
  await page.keyboard.press('Escape');
  await expect(list).toBeFocused();
  await expect(input).toHaveValue('Qxzv');
  await page.keyboard.press('Escape');
  await expect(page.locator('.search-overlay')).toHaveCount(0);
});

async function scrollSnapshot(page: Page) {
  return page.evaluate(() => ({
    root: document.scrollingElement!.scrollTop,
    main: document.querySelector('.main-content')!.scrollTop,
    home: document.querySelector('.home-shell-scroll')!.scrollTop,
    shelf: document.querySelector('.alert-shelf')!.scrollTop,
  }));
}

for (const home of [false, true]) {
  test(`Settings owns pointer targets above the populated ${home ? 'Home' : 'classic'} surface`, async ({ page }, info) => {
    await mountLayeredSurfaces(page, home);
    for (const size of [{ width: 2048, height: 1111 }, { width: 640, height: 360 }, { width: 320, height: 240 }]) {
      await page.setViewportSize(size);
      await openSettings(page);
      await captureFixture(page, info, `${home ? 'home' : 'classic'}-${size.width}x${size.height}`);
      for (const selector of ['.modal-title', '.unified-settings-close', '[data-tab="general"]']) await expectHit(page, selector);
      const frame = await page.locator('.unified-settings-modal').boundingBox();
      expect(frame!.y).toBeGreaterThanOrEqual(8);
      expect(frame!.y + frame!.height).toBeLessThanOrEqual(size.height - 8);
      await page.mouse.click(2, 2);
      await expect(page.locator('#unifiedSettingsModal')).not.toHaveClass(/active/);
    }
    expect(await page.evaluate(() => (window as unknown as { fixtureEffects: unknown }).fixtureEffects))
      .toEqual({ review: 0, keepOff: 0, shelfClicks: 0, backgroundClicks: 0 });
  });
}

test('Setup Wizard controls receive focus and clicks above Settings', async ({ page }) => {
  await mountLayeredSurfaces(page);
  await openSettings(page, 'api-keys');
  const opener = page.locator('#unifiedSettingsModal [data-tab="api-keys"]');
  const wizard = page.getByRole('dialog', { name: 'Credential setup' });
  const finish = wizard.getByRole('button', { name: 'Finish for now' });
  const next = wizard.getByRole('button', { name: 'Continue →' });
  for (const size of [{ width: 1200, height: 720 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(size);
    await opener.focus();
    await page.evaluate(async () => {
      const { SetupWizard } = await import('/src/components/SetupWizard.ts');
      // Start at the checkpoint so no credential field or clipboard watcher is needed.
      new SetupWizard(document.body, { isSet: () => true, onClose: () => {} }).open();
    });
    await expect(finish).toBeFocused();
    await expectHit(page, '.setup-wizard-footer button:first-child');
    await page.keyboard.press('Shift+Tab');
    await expect(next).toBeFocused();
    await expectHit(page, '.setup-wizard-footer .primary');
    await page.keyboard.press('Tab');
    await expect(finish).toBeFocused();
    await finish.click();
    await expect(wizard).toHaveCount(0);
    await expect(page.locator('#unifiedSettingsModal')).toHaveClass(/active/);
    await expect(opener).toBeFocused();
    await expectHit(page, '.unified-settings-close');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#unifiedSettingsModal')).not.toHaveClass(/active/);
  expect(await page.evaluate(() => (window as unknown as { fixtureEffects: unknown }).fixtureEffects))
    .toEqual({ review: 0, keepOff: 0, shelfClicks: 0, backgroundClicks: 0 });
});

test('Settings has one content scroller and keeps header, tabs and last controls reachable', async ({ page }, info) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await mountLayeredSurfaces(page);
  for (const tab of ['general', 'sources', 'status', 'api-keys', 'thresholds', 'help', 'debug']) {
    await openSettings(page, tab);
    const panel = page.locator('.unified-settings-tab-panel.active');
    const closeBefore = await page.locator('.unified-settings-close').boundingBox();
    const tabsBefore = await page.locator('.unified-settings-tabs').boundingBox();
    await captureFixture(page, info, `scroll-${tab}`);
    const owners = await page.locator('.unified-settings-modal').evaluate(modal => [modal, ...modal.querySelectorAll<HTMLElement>('*')]
      .filter(element => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
      .map(element => element.className));
    expect(owners, `${tab} has only the active panel scrollbar`).toEqual([`unified-settings-tab-panel active`]);
    await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
    expect(await panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await page.locator('.unified-settings-close').boundingBox()).toEqual(closeBefore);
    expect(await page.locator('.unified-settings-tabs').boundingBox()).toEqual(tabsBefore);
    // Unset credential cards deliberately retain a hidden Clear action. It is
    // not a scroll target; do not hide CSS/ancestor visibility regressions here.
    if (tab === 'api-keys') {
      await expect(panel.locator('.key-card-clear').last()).toBeHidden();
      await expect(panel.locator('.key-card-clear').last()).toHaveAttribute('hidden', '');
    }
    let last = panel.locator('button:not([hidden]), input:not([hidden]), select:not([hidden]), a:not([hidden]), .status-row:not([hidden]), .us-debug-empty:not([hidden])').last();
    // Styled switch inputs intentionally have no visual box; their exact label owns it.
    if (await last.evaluate(element => element.matches('.ai-flow-switch > input'))) {
      last = last.locator('..');
    }
    await expect(last).toBeVisible();
    const lastBounds = await last.boundingBox();
    expect(lastBounds).not.toBeNull();
    const panelBounds = await panel.boundingBox();
    expect(lastBounds!.y + lastBounds!.height).toBeLessThanOrEqual(panelBounds!.y + panelBounds!.height + 1);
    await expectHit(page, '.unified-settings-close');
    await page.keyboard.press('Escape');
  }
});

for (const home of [false, true]) {
  test(`Settings contains wheel input and releases original ${home ? 'Home' : 'classic'} scroll positions and styles on every exit`, async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await mountLayeredSurfaces(page, home);
  const original = await scrollSnapshot(page);
  expect(original.root).toBeGreaterThan(0);
  expect(original.main).toBeGreaterThan(0);
  if (home) expect(original.home).toBeGreaterThan(0);
  const originalOverflow = await page.locator('html, body, .main-content, .home-shell-scroll').evaluateAll(elements => elements.map(element => getComputedStyle(element).overflowY));
  expect(originalOverflow, 'closed Settings leaves background scroll containers unlocked').toEqual(['auto', 'auto', 'auto', 'auto']);
  const inlineStyles = await page.locator('html, body, .main-content, .home-shell-scroll').evaluateAll(elements => elements.map(element => element.getAttribute('style')));
  for (const exit of ['close', 'escape', 'backdrop', 'destroy']) {
    await openSettings(page);
    expect(await page.locator('html, body, .main-content, .home-shell-scroll').evaluateAll(elements => elements.map(element => getComputedStyle(element).overflowY)))
      .toEqual(['hidden', 'hidden', 'hidden', 'hidden']);
    const panel = page.locator('.unified-settings-tab-panel.active');
    await panel.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await panel.hover();
    await page.mouse.wheel(0, 900);
    await page.mouse.move(2, 2);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(150);
    expect(await scrollSnapshot(page)).toEqual(original);
    if (exit === 'close') await page.locator('.unified-settings-close').click();
    else if (exit === 'escape') await page.keyboard.press('Escape');
    else if (exit === 'backdrop') await page.mouse.click(2, 2);
    else await page.evaluate(() => (window as unknown as { settings: { destroy: () => void } }).settings.destroy());
    expect(await scrollSnapshot(page)).toEqual(original);
    expect(await page.locator('html, body, .main-content, .home-shell-scroll').evaluateAll(elements => elements.map(element => getComputedStyle(element).overflowY))).toEqual(originalOverflow);
    expect(await page.locator('html, body, .main-content, .home-shell-scroll').evaluateAll(elements => elements.map(element => element.getAttribute('style')))).toEqual(inlineStyles);
  }
  });
}

test('real Places Edit and foreground palette retain ownership while alert subscribers keep rendering', async ({ page }, info) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await mountLayeredSurfaces(page);
  await page.evaluate(async () => {
    const { addSavedPlace } = await import('/src/services/saved-places.ts');
    addSavedPlace({ name: 'Sanitized fixture place', lat: 0, lon: 0 });
  });
  const before = await scrollSnapshot(page);
  await openSettings(page, 'places');
  await page.evaluate(() => (window as unknown as { fixtureRefresh: () => void }).fixtureRefresh());
  await expect(page.locator('.triage-bar')).toContainText('Fixture warning updated');
  await expect(page.locator('.attention-navigator-summary')).toContainText('2');
  expect(await page.evaluate(() => (window as unknown as { fixtureAlerts: () => unknown }).fixtureAlerts()))
    .toEqual([{ id: 'settings-layer-fixture', acknowledged: false, pinned: false }]);
  const palette = await openPaletteWithImmediateEscape(page);
  expect(palette).toMatchObject({ prevented: true, settingsOpen: true, paletteOpen: true, underlyingHomeEscapes: 0 });
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await expectHit(page, '.cmdk-v2-input');
  await page.keyboard.press('Tab');
  await expect(page.locator('.cmdk-v2-row')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.cmdk-v2-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cmdk-v2-overlay')).toBeHidden();
  await page.locator('[data-places-action="edit"]').click();
  await expect(page.locator('#savedPlaceModal [data-field="name"]')).toBeFocused();
  await captureFixture(page, info, 'places-edit');
  await expectHit(page, '#savedPlaceModal [data-field="name"]');
  await expect(page.locator('.modal-overlay.active')).toHaveCount(1);
  expect(await scrollSnapshot(page)).toEqual(before);
  await expect(page.locator('.main-content')).toHaveCSS('overflow-y', 'auto');
  await page.evaluate(() => (window as unknown as { fixtureRefresh: () => void }).fixtureRefresh());
  await expect(page.locator('.triage-bar')).toContainText('Fixture warning updated');
  await expect(page.locator('.attention-navigator-summary')).toContainText('2');
  expect(await page.evaluate(() => (window as unknown as { fixtureAlerts: () => unknown }).fixtureAlerts()))
    .toEqual([{ id: 'settings-layer-fixture', acknowledged: false, pinned: false }]);
  await page.locator('[data-action="pick-map"]').click();
  await expect(page.locator('.spm-pick-banner')).toBeVisible();
  await expect(page.locator('.main-content')).toHaveCSS('overflow-y', 'auto');
  await page.keyboard.press('Escape');
  await expect(page.locator('#savedPlaceModal [data-field="name"]')).toHaveValue('Sanitized fixture place');
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-overlay.active')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { fixtureEffects: unknown }).fixtureEffects))
    .toEqual({ review: 0, keepOff: 0, shelfClicks: 0, backgroundClicks: 0 });
});

for (const home of [false, true]) {
  for (const size of [{ width: 2048, height: 1111 }, { width: 640, height: 360 }]) {
    test(`Alert Replay stays hidden until opened on ${home ? 'Home' : 'classic'} at ${size.width}px`, async ({ page }, info) => {
      await page.setViewportSize(size);
      await mountLayeredSurfaces(page, home);
      await page.evaluate(async () => {
        const { AlertReplayScrubber } = await import('/src/components/AlertReplayScrubber.ts');
        const events = { offsets: [] as number[], exits: 0 };
        Object.assign(window, { replayEvents: events });
        document.addEventListener('cb:replay-snapshot', event => {
          events.offsets.push((event as CustomEvent<{ offsetMs: number }>).detail.offsetMs);
        });
        document.addEventListener('cb:replay-exit', () => events.exits++);
        const before = document.createElement('button');
        before.id = 'before-replay';
        before.textContent = 'Before replay';
        document.body.append(before);
        new AlertReplayScrubber().mount(document.body);
        const after = document.createElement('button');
        after.id = 'after-replay';
        after.textContent = 'After replay';
        document.body.append(after);
      });
      const scrubber = page.locator('.replay-scrubber');
      const slider = scrubber.getByRole('slider', { name: 'Replay time', includeHidden: true });
      const events = () => page.evaluate(() => (window as unknown as {
        replayEvents: { offsets: number[]; exits: number };
      }).replayEvents);
      const expectClosed = async () => {
        await expect(scrubber).toHaveAttribute('hidden', '');
        await expect(scrubber).toHaveCSS('display', 'none');
        expect(await scrubber.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return {
            width: rect.width, height: rect.height,
            ownsPointer: element.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 16)),
          };
        })).toEqual({ width: 0, height: 0, ownsPointer: false });
        await slider.focus();
        await expect(slider).not.toBeFocused();
        await page.locator('#before-replay').focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('#after-replay')).toBeFocused();
      };
      await expectClosed();
      expect(await events()).toEqual({ offsets: [], exits: 0 });
      await captureFixture(page, info, `replay-closed-${home ? 'home' : 'classic'}-${size.width}`);
      await page.keyboard.press('Meta+k');
      await expect(page.locator('.cmdk-v2-input')).toBeFocused();
      await expectHit(page, '.cmdk-v2-input');
      await page.keyboard.press('Escape');
      await expect(page.locator('.cmdk-v2-overlay')).toBeHidden();
      await expectClosed();
      expect(await events()).toEqual({ offsets: [], exits: 0 });

      if (home) {
        await page.locator('.home-shell').evaluate(element => { (element as HTMLElement).hidden = true; });
        await expect(page.locator('.home-shell')).toBeHidden();
      }
      await page.evaluate(() => document.dispatchEvent(new Event('cb:toggle-replay')));
      await expect(scrubber).not.toHaveAttribute('hidden');
      await expect(scrubber).toHaveCSS('display', 'flex');
      await expect(scrubber).toBeVisible();
      await expectHit(page, '.replay-slider');
      await expectHit(page, '.replay-close');
      expect(await events()).toEqual({ offsets: [0], exits: 0 });
      await slider.focus();
      await page.keyboard.press('ArrowRight');
      await expect(slider).toHaveValue('300000');
      await expect(scrubber.locator('.replay-label')).toHaveText('5m ago');
      expect(await events()).toEqual({ offsets: [0, 300000], exits: 0 });
      await page.keyboard.press('Tab');
      await expect(scrubber.getByRole('button', { name: 'Close alert replay' })).toBeFocused();
      await captureFixture(page, info, `replay-open-${home ? 'home' : 'classic'}-${size.width}`);
      await scrubber.getByRole('button', { name: 'Close alert replay' }).click();
      await expectClosed();
      expect(await events()).toEqual({ offsets: [0, 300000], exits: 1 });
      await page.evaluate(() => document.dispatchEvent(new Event('cb:toggle-replay')));
      await expect(scrubber).toBeVisible();
      await expect(scrubber.locator('.replay-label')).toHaveText('NOW');
      expect(await events()).toEqual({ offsets: [0, 300000, 0], exits: 1 });
      await page.evaluate(() => document.dispatchEvent(new Event('cb:toggle-replay')));
      await expectClosed();
      expect(await events()).toEqual({ offsets: [0, 300000, 0], exits: 2 });
    });
  }
}

async function mountGroupedCommands(page: Page) {
  await mountLayeredSurfaces(page, true);
  await page.evaluate(() => {
    const { paletteRegistry: registry } = window as unknown as {
      paletteRegistry: import('../src/services/command-palette/command-registry').CommandRegistry;
    };
    registry.clear();
    for (const category of ['navigation', 'panel', 'action', 'search'] as const) {
      for (const index of [1, 2]) {
        const id = `${category}-${index}`;
        registry.register({
          id, category, title: `Command ${id}`, subtitle: 'Keyboard navigation fixture', keywords: [],
          action: () => { document.body.dataset.executed = id; },
        });
      }
    }
  });
}

for (const mode of ['selection', 'Tab focus']) {
  test(`Command palette reveals the Enter target after shrinking (${mode})`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 720 });
    await mountGroupedCommands(page);
    const before = await scrollSnapshot(page);
    expect(before.home).toBeGreaterThan(0);
    await page.keyboard.press('Meta+k');
    const input = page.locator('.cmdk-v2-input');
    const rows = page.locator('.cmdk-v2-row');
    await expect(input).toBeFocused();
    await expect(rows).toHaveCount(8);
    const tabbed = mode === 'Tab focus';
    for (let i = 0; i < (tabbed ? 8 : 7); i++) await page.keyboard.press(tabbed ? 'Tab' : 'ArrowDown');
    const target = rows.last();
    await expect(target).toHaveAttribute('data-command-id', 'search-2');
    const original = await target.evaluateHandle(row => ({ row, focus: document.activeElement }));
    const measure = () => original.evaluate(({ row, focus }) => {
      const list = row.parentElement!.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return {
        sameFocus: document.activeElement === focus,
        full: r.top >= list.top - 0.5 && r.bottom <= list.bottom + 0.5,
        hit: row.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      };
    });
    const active = tabbed ? rows.first() : target;
    const focused = tabbed ? target : input;
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await expect(focused).toBeFocused();
    const visible = { sameFocus: true, full: true, hit: true };
    expect(await measure()).toEqual(visible);
    await page.setViewportSize({ width: 600, height: 360 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await measure(), `visible Enter target after shrinking (${mode})`).toEqual(visible);
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await expect(focused).toBeFocused();
    expect(await scrollSnapshot(page)).toEqual(before);
    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-executed', 'search-2');
  });
}

for (const size of [{ width: 1200, height: 720 }, { width: 600, height: 360 }]) {
  test(`Command palette arrow navigation reveals grouped results at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await mountGroupedCommands(page);
    const before = await scrollSnapshot(page);
    expect(before.home).toBeGreaterThan(0);
    const input = page.locator('.cmdk-v2-input');
    const list = page.locator('.cmdk-v2-list');
    const rows = list.locator('.cmdk-v2-row');
    const checkSelection = async (index: number) => {
      await expect(input).toBeFocused();
      const selected = rows.nth(index);
      await expect(selected).toHaveAttribute('aria-selected', 'true');
      const bounds = await selected.evaluate(row => {
        const frame = row.parentElement!.getBoundingClientRect();
        const box = row.getBoundingClientRect();
        return { top: box.top - frame.top, bottom: frame.bottom - box.bottom };
      });
      expect(bounds.top).toBeGreaterThanOrEqual(-0.5);
      expect(bounds.bottom).toBeGreaterThanOrEqual(-0.5);
      await expectHit(page, '.cmdk-v2-row.is-active');
      expect(await scrollSnapshot(page)).toEqual(before);
    };
    const down = async () => {
      for (let index = 1; index < 8; index++) {
        await page.keyboard.press('ArrowDown');
        await checkSelection(index);
      }
      expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    };
    await page.keyboard.press('Meta+k');
    await expect(rows).toHaveCount(8);
    await expect(list.locator('.cmdk-v2-section')).toHaveCount(4);
    await checkSelection(0);
    await down();
    for (let index = 6; index >= 0; index--) {
      await page.keyboard.press('ArrowUp');
      await checkSelection(index);
    }
    await down();
    await input.fill('Command');
    await checkSelection(0);
    expect(await list.evaluate(el => el.scrollTop)).toBe(0);
    await down();
    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-executed', 'search-2');
    await expect(input).not.toBeFocused();
    await page.keyboard.press('Meta+k');
    await expect(input).toHaveValue('');
    await checkSelection(0);
    expect(await list.evaluate(el => el.scrollTop)).toBe(0);
  });
}

for (const size of [{ width: 2048, height: 1111 }, { width: 640, height: 360 }]) {
  test(`Command palette honors nonce CSP at ${size.width}px`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await page.addInitScript(() => {
      const violations: string[] = [];
      Object.assign(window, { paletteStyleViolations: violations });
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective.startsWith('style-src')) violations.push(event.blockedURI);
      });
    });
    await page.route('**/tests/command-palette-csp-fixture.html', route => route.fulfill({
      headers: {
        'content-type': 'text/html',
        'content-security-policy': "style-src 'self' 'unsafe-inline' 'nonce-palette-fixture'",
      },
      body: `<!doctype html><html><head><title>Palette style policy</title>
        ${['base-layer', 'happy-theme', 'gods-eye-4d', 'modes', 'window-chrome', 'home-shell', 'library', 'macos-native']
          .map(name => `<link rel="stylesheet" href="/src/styles/${name}.css">`).join('')}
        <style nonce="palette-fixture">#nonce-style-check { color: rgb(11, 22, 33); }</style>
        </head><body class="is-desktop-macos"><div id="app"><span id="nonce-style-check">Static stylesheet fixture</span></div></body></html>`,
    }));
    await page.goto('/tests/command-palette-csp-fixture.html');
    await expect(page.locator('#nonce-style-check')).toHaveCSS('color', 'rgb(11, 22, 33)');
    await page.evaluate(async () => {
      const { CommandPalettePanel } = await import('/src/components/CommandPalettePanel.ts');
      const { createCommandRegistry } = await import('/src/services/command-palette/command-registry.ts');
      const { paletteCaptureNet } = await import('/src/services/keyboard/shortcut-bootstrap.ts');
      const registry = createCommandRegistry();
      registry.register({ id: 'csp-fixture', title: 'Policy fixture command', category: 'action', keywords: [], action: () => {} });
      const palette = new CommandPalettePanel({ registry });
      palette.mount(document.body);
      window.addEventListener('keydown', paletteCaptureNet, true);
      document.addEventListener('cb:toggle-cmdk', () => palette.toggle());
    });
    const overlay = page.locator('.cmdk-v2-overlay');
    const input = page.locator('.cmdk-v2-input');
    await expect(overlay).toBeHidden();
    await page.keyboard.press('Meta+k');
    await expect(input).toBeFocused();
    await expect(overlay).toHaveCSS('position', 'fixed');
    await expect(overlay).toHaveCSS('z-index', '10005');
    expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, ...size });
    await expectHit(page, '.cmdk-v2-input');
    await page.keyboard.press('Tab');
    await expect(page.locator('.cmdk-v2-row')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
    await input.fill('no-fixture-command-matches-this');
    await expect(page.locator('.cmdk-v2-empty')).toHaveText('No commands match.');
    await expectHit(page, '.cmdk-v2-input');
    await captureFixture(page, info, `palette-nonce-${size.width}`);
    await page.setViewportSize({ width: size.width - 40, height: size.height - 20 });
    expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, width: size.width - 40, height: size.height - 20 });
    await expectHit(page, '.cmdk-v2-input');
    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { paletteStyleViolations: string[] }).paletteStyleViolations)).toEqual([]);
  });
}

for (const size of [{ width: 320, height: 256 }, { width: 1200, height: 720 }]) {
  test(`Command palette labels stay inside the text column at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.evaluate(() => {
      const { paletteRegistry: registry } = window as unknown as {
        paletteRegistry: import('../src/services/command-palette/command-registry').CommandRegistry;
      };
      registry.clear();
      registry.register({
        id: 'long-label', category: 'panel', icon: 'G', keywords: [],
        title: 'Open GDELT Monitor for international event coverage and regional analysis',
        subtitle: 'continuouscoverageidentifierwithoutanywordbreaks123456789',
        action: () => { document.body.dataset.executed = 'long-label'; },
      });
    });
    await page.keyboard.press('Meta+k');
    const row = page.locator('[data-command-id="long-label"]');
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(row.locator('.cmdk-v2-badge')).toHaveText('PANEL');
    for (const enlarged of [false, true]) {
      if (enlarged) {
        await page.addStyleTag({ content: '.cmdk-v2-row, .cmdk-v2-subtitle, .cmdk-v2-badge { font-size: 18px; }' });
      }
      const geometry = await row.evaluate(button => {
        const body = button.querySelector('.cmdk-v2-body')!.getBoundingClientRect();
        const badge = button.querySelector('.cmdk-v2-badge')!.getBoundingClientRect();
        const lines = (selector: string) => {
          const range = document.createRange();
          range.selectNodeContents(button.querySelector(selector)!);
          return [...range.getClientRects()].map(rect => ({
            left: rect.left - body.left, right: body.right - rect.right, gap: badge.left - rect.right,
          }));
        };
        return {
          title: lines('.cmdk-v2-title'), subtitle: lines('.cmdk-v2-subtitle'),
          badgeRoom: button.getBoundingClientRect().right - badge.right,
        };
      });
      expect(geometry.badgeRoom).toBeGreaterThanOrEqual(0);
      for (const lines of [geometry.title, geometry.subtitle]) {
        expect(lines.length).toBeGreaterThan(1);
        for (const line of lines) {
          expect(line.left).toBeGreaterThanOrEqual(-1);
          expect(line.right).toBeGreaterThanOrEqual(-1);
          expect(line.gap).toBeGreaterThan(0);
        }
      }
    }
    await expect(page.locator('.cmdk-v2-input')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-executed', 'long-label');
  });
}

async function checkPlaybackText(page: Page, selector: string) {
  const result = await page.locator(selector).evaluate(node => {
    const panel = node.closest('.panel')!;
    const right = panel.querySelector('.panel-col-resize-handle')!.getBoundingClientRect().left;
    const bottom = panel.querySelector('.panel-resize-handle')!.getBoundingClientRect().top;
    const content = node.closest('.panel-content');
    const top = (content ?? panel).getBoundingClientRect().top;
    const text = node.firstChild!;
    const range = document.createRange();
    const lines = new Set<number>();
    const clipped: string[] = [];
    for (let i = 0; i < text.textContent!.length; i++) {
      const char = text.textContent![i]!;
      if (!char.trim()) continue;
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const rect = range.getBoundingClientRect();
      lines.add(rect.top);
      if (rect.right > right || rect.top < top || rect.bottom > bottom
        || !node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) {
        clipped.push(char);
      }
    }
    return { lines: lines.size, clipped };
  });
  expect(result.clipped, `${selector} text clears both resize handles and stays visible`).toEqual([]);
  expect(result.lines).toBeGreaterThanOrEqual(selector === '.item-title' ? 2 : 1);
}

for (const variant of ['ru', 'ar', 'pl', 'pl wrapped']) test(`compact news keeps playback context and keyboard access (${variant})`, async ({ page, baseURL }) => {
  const locale = variant === 'pl wrapped' ? 'pl' : variant;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL && !/^\/(api|rss|ws)\//.test(url.pathname) ? route.continue() : route.abort();
  });
  await page.goto('/tests/runtime-harness.html');
  const message = await page.evaluate(async language => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    await load('/src/styles/base-layer.css');
    localStorage.setItem('i18nextLng', language);
    const { initI18n, t } = await load('/src/services/i18n.ts');
    await initI18n();
    const { NewsPanel } = await load('/src/components/NewsPanel.ts');
    document.body.className = 'is-desktop-macos';
    document.body.innerHTML = '<div class="panels-grid" style="width:296px;grid-auto-rows:200px"></div>';
    const news = language === 'pl'
      ? new NewsPanel('regionalStartups', t('panels.regionalStartups'))
      : new NewsPanel('world', 'News');
    if (language === 'pl') news.setDataBadge('live');
    const card = news.getElement();
    card.classList.add('span-1', 'col-span-1');
    document.querySelector('.panels-grid')!.append(card);
    const title = language === 'ar' ? 'اجتماع طارئ مساء اليوم لمناقشة آثار السيول في المنطقة'
      : language === 'ru' ? 'Власти города обсудят последствия ливней в регионе' : 'Fixture headline';
    news.renderFlat([{ title, source: 'Fixture', link: 'https://example.invalid/', pubDate: new Date() }]);
    news.showSummary('Fixture summary. '.repeat(40));
    news.setNarrative('Extended synthetic news narrative. '.repeat(8));
    return t('components.newsPanel.playbackNotice');
  }, locale);
  await expect(page.locator('html')).toHaveCSS('direction', locale === 'ar' ? 'rtl' : 'ltr');
  if (locale === 'pl') {
    await expect(page.locator('.panel-title')).toHaveText('Globalne wiadomości o startupach');
    await expect(page.locator('.panel-data-badge.live')).toBeVisible();
  }
  if (variant === 'pl wrapped') {
    await page.locator('.panel-title').evaluate(node => { node.style.maxWidth = '180px'; });
  }
  const notice = page.locator('.news-playback-notice');
  await expect(notice).toBeHidden();
  await page.evaluate(() => document.body.classList.add('playback-mode'));
  await expect(notice).toHaveText(message);
  if (variant === 'pl wrapped') {
    expect(await page.locator('.panel-title').evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
    }), 'Polish heading wraps to two lines').toBe(2);
  }
  await expectHit(page, '.news-playback-notice');
  await checkPlaybackText(page, '.news-playback-notice');
  await expect(page.locator('.panel')).toHaveCSS('width', '280px');
  await expect(page.locator('.panel')).toHaveCSS('height', '200px');
  expect(await page.locator('.panel-content').evaluate(node => {
    const rect = node.getBoundingClientRect();
    return Math.min(rect.bottom, node.closest('.panel')!.getBoundingClientRect().bottom) - rect.top;
  })).toBeGreaterThanOrEqual(44);
  const narrative = page.locator('.panel-narrative');
  await expect(narrative).toBeVisible();
  expect(await narrative.evaluate(node => {
    const handle = node.closest('.panel')!.querySelector('.panel-col-resize-handle')!;
    return node.getBoundingClientRect().right <= handle.getBoundingClientRect().left;
  }), 'narrative clears the right resize handle').toBe(true);
  await expectHit(page, '.panel-summary-close');
  await page.locator('.panel-summary-close').press('PageDown');
  await expect.poll(() => page.locator('.panel-summary').evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Tab');
  await expect(page.locator('.item-title')).toBeFocused();
  await expectHit(page, '.item-title');
  expect(await page.locator('.item-title').evaluate(node => {
    const handle = node.closest('.panel')!.querySelector('.panel-resize-handle')!;
    return node.getBoundingClientRect().bottom <= handle.getBoundingClientRect().top;
  }), 'focused headline clears the resize handle').toBe(true);
  if (locale !== 'pl') await checkPlaybackText(page, '.item-title');
  await page.evaluate(() => document.body.classList.remove('playback-mode'));
  await expect(notice).toBeHidden();
});
