import { expect, test } from '@playwright/test';

async function skipFirstRunDialogs(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('cb:onboarding-complete', 'true');
    localStorage.setItem('wm-analytics-consent-prompt-seen', 'true');
  });
}

// Phase 2: the Home Shell is the default opening surface (full variant, desktop).
test.describe('home shell default boot', () => {
  test('browser harness only: empty client storage keeps Welcome auth groups honest and Deck reports bounded', async ({ page }) => {
    test.slow();
    // This specific fresh-profile acceptance runs without external providers.
    await page.routeWebSocket('**/*', socket => socket.close());
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api/')) {
        return route.fulfill({ status: 503, json: { error: 'Offline workspace fixture' } });
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto('/');

    const welcome = page.locator('.cb-backdrop');
    const dialog = welcome.getByRole('dialog', { name: 'Set Your Location' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(welcome.getByRole('heading', { name: 'Set Your Location' })).toBeVisible({ timeout: 30_000 });
    const useLocation = welcome.getByRole('button', { name: 'Use My Location' });
    const skipLocation = welcome.getByRole('button', { name: 'Skip for now' });
    await expect(useLocation).toBeFocused();
    await skipLocation.focus();
    await page.keyboard.press('Tab');
    await expect(useLocation).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(skipLocation).toBeFocused();
    await skipLocation.click();
    await expect(welcome.getByRole('heading', { name: 'What interests you?' })).toBeVisible();
    await welcome.getByRole('button', { name: 'Continue' }).click();
    await expect(welcome.getByRole('heading', { name: 'Connect your data sources' })).toBeVisible();

    const noAuth = welcome.locator('[data-source-access="no-auth"]');
    const optionalCredential = welcome.locator('[data-source-access="optional-credential"]');
    await expect(noAuth.getByRole('heading')).toHaveText('No configured credentials required');
    await expect(optionalCredential.getByRole('heading')).toHaveText('Optional service credentials');
    await expect(noAuth.locator('[data-source-name="NewsAPI"]')).toHaveCount(0);
    await expect(noAuth.locator('[data-source-name="OpenWeatherMap"]')).toHaveCount(0);
    await expect(optionalCredential.locator('[data-source-name="NewsAPI"]')).toContainText('credential');
    await expect(optionalCredential.locator('[data-source-name="OpenWeatherMap"]')).toContainText('credential');
    await expect(optionalCredential.locator('[data-source-name="OpenWeatherMap"]')).toContainText(/weather.*tile.*overlays/i);
    await expect(optionalCredential.locator('[data-source-name="OpenWeatherMap"]')).not.toContainText(/redundancy/i);
    await expect(welcome).toContainText('Network access and upstream availability still apply');

    // A fresh isolated Playwright context has no persisted browser vault. This
    // is browser-harness evidence only, not packaged Tauri/keychain proof.
    const vaultState = await page.evaluate(async () => {
      const { getVaultState } = await import('/src/services/web-secret-store.ts');
      return getVaultState();
    });
    expect(vaultState).toBe('missing');

    await welcome.getByRole('button', { name: 'Skip for now' }).click();
    await expect(welcome).toBeHidden();
    const shell = page.locator('.home-shell');
    await expect(shell).toBeVisible();

    const cards = shell.locator('.hs-deck-grid .hs-card');
    const starterIds = ['saved-places', 'live-news', 'markets', 'economic', 'tech', 'earthquakes', 'climate', 'space-weather', 'air-quality', 'nws-alerts', 'global-weather', 'water-quality', 'feed-health', 'pollen'];
    await expect(cards).toHaveCount(starterIds.length);
    expect(await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-panel-key')))).toEqual(starterIds);
    const stored = await page.evaluate(() => ({
      seed: localStorage.getItem('cb:workspace-seed-v1'),
      settings: JSON.parse(localStorage.getItem('crystalball-panels') ?? '{}') as Record<string, { enabled: boolean }>,
      pins: JSON.parse(localStorage.getItem('crystalball-deck-pins') ?? '[]') as string[],
    }));
    expect(stored.seed).toBe('1');
    expect(stored.pins).toEqual(starterIds);
    expect(Object.entries(stored.settings).filter(([id, setting]) => id !== 'map' && setting.enabled).map(([id]) => id).sort()).toEqual([...starterIds].sort());
    const sources = shell.locator('.hs-readiness-source');
    await expect(sources).toHaveCount(4);
    expect(await sources.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-source-id'))))
      .toEqual(['usgs', 'gdacs', 'open-meteo', 'gdelt-news']);

    // Wait for reported startup outcomes within the original 31s + 15s allowance.
    // The following 15s source check keeps this stage's total cap at 61s.
    await page.waitForFunction(() => {
      const cards = Array.from(document.querySelectorAll('.home-shell .hs-deck-grid .hs-card'));
      const sources = Array.from(document.querySelectorAll('.home-shell .hs-readiness-source'));
      const sourceIds = ['usgs', 'gdacs', 'open-meteo', 'gdelt-news'];
      return cards.length === 14
        && cards.every((node) => (
          !node.classList.contains('hs-card-readiness-loading')
            && (node.classList.contains('hs-card-readiness-useful')
              || node.classList.contains('hs-card-readiness-attention'))
        ))
        && sources.length === sourceIds.length
        && sources.every((node, index) => (
          node.getAttribute('data-source-id') === sourceIds[index]
            && ['working', 'degraded', 'unknown'].includes(node.getAttribute('data-source-state') ?? '')
        ));
    }, undefined, { timeout: 31_000 + 15_000 });
    await expect.poll(async () => sources.evaluateAll((nodes) => nodes.every((node) => {
      const state = node.getAttribute('data-source-state');
      return state === 'working' || state === 'degraded' || state === 'unknown';
    })), { timeout: 15_000 }).toBe(true);

    const statusText = await cards.locator('.hs-card-status').allTextContents();
    expect(statusText).toHaveLength(starterIds.length);
    for (const [index, status] of statusText.entries()) {
      expect(status).not.toMatch(/starting|not loaded|waiting for first panel render/i);
      const card = cards.nth(index);
      await expect(card.getByRole('button', { name: /^Open / })).toBeVisible();
      const useful = await card.evaluate((node) => node.classList.contains('hs-card-readiness-useful'));
      if (useful) {
        expect(status).toMatch(/data contributor working now.*items? in latest update/i);
      } else {
        expect(status).toMatch(/open panel|panel-reported error|panel report/i);
      }
    }

    const isExactZeroWorkingStatus = (text: string): boolean => /^working now\s*·\s*0 items\b/i.test(text);
    expect(isExactZeroWorkingStatus('Working now · 0 items in latest update')).toBe(true);
    expect(isExactZeroWorkingStatus('Working now · 10 items in latest update')).toBe(false);
    for (const source of await sources.all()) {
      const { status, text } = await source.evaluate((node) => {
        const statusElement = node.querySelector<HTMLElement>('.hs-source-status');
        if (!statusElement) throw new Error('Home Shell source row is missing .hs-source-status');
        return { status: statusElement.innerText, text: (node as HTMLElement).innerText };
      });
      expect(text).not.toMatch(/still loading|waiting for a successful fresh update/i);
      expect(text).toMatch(/working now|degraded|unknown|saved place/i);
      expect(text).not.toMatch(/provider (?:is )?(?:available|live|healthy)/i);
      if (isExactZeroWorkingStatus(status)) expect(text).toMatch(/not an all-clear signal/i);
    }

    // The catalog is still reachable, but its hidden presentation is not
    // mounted at startup. Exercise the first keyboard open and warm mouse
    // open without changing any actual saved panel selection or provider.
    const library = page.locator('.library-overlay');
    const libraryButton = shell.locator('.home-shell-library');
    await expect(library).toHaveCount(0);
    await libraryButton.focus();
    await page.keyboard.press('Enter');
    await expect(library).toBeVisible();
    const search = library.locator('.library-search');
    await expect(search).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(library.locator('.library-close')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(library.locator('button').last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    await search.fill('commodities');
    await expect(library.locator('[data-panel-key="commodities"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(library).toBeHidden();
    await expect(shell).toBeVisible();
    await libraryButton.click();
    await expect(library).toBeVisible();
    await expect(search).toBeFocused();
    await search.fill('commodities');
    await library.locator('[data-panel-key="commodities"]').click();
    await expect(library).toBeHidden();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('crystalball-panels') ?? '{}').commodities?.enabled)).toBe(false);
  });

  test('fresh audited data makes a Deck card useful while the classic grid remains unrendered', async ({ page }) => {
    await page.route('**/api/seismology/v1/list-earthquakes**', (route) => route.fulfill({
      json: {
        earthquakes: [1, 2, 3].map((id) => ({
          id: `home-readiness-${id}`, place: 'Synthetic readiness fixture', magnitude: 2,
          depthKm: 10, location: { latitude: 0, longitude: id }, occurredAt: Date.now(), sourceUrl: '',
        })),
      },
    }));
    await skipFirstRunDialogs(page);
    await page.goto('/');
    const shell = page.locator('.home-shell');
    await expect(shell).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#panelsGrid')).toHaveCSS('content-visibility', 'hidden');
    // Fixture the existing observation boundary, not a provider request or a
    // panel render. This proves UI derivation only, not live/keyless coverage.
    const before = await page.evaluate(async () => {
      const { dataFreshness } = await import('/src/services/data-freshness.ts');
      const { getPanelHealthRegistry } = await import('/src/services/diagnostics/diagnostics-state.ts');
      const report = getPanelHealthRegistry().get('earthquakes');
      dataFreshness.recordUpdate('usgs', 3);
      return { lastRenderAt: report?.lastRenderAt, enabled: report?.enabled, lastError: report?.lastError };
    });
    expect(before.lastRenderAt).toBeUndefined();
    expect(before.enabled).not.toBe(false);
    expect(before.lastError).toBeUndefined();
    const card = shell.locator('.hs-deck-grid .hs-card[data-panel-key="earthquakes"]');
    await expect(card).toHaveClass(/hs-card-readiness-useful/, { timeout: 15_000 });
    await expect(card.locator('.hs-card-status')).toHaveText(/data contributor working now.*3 items in latest update/);
    await expect(page.locator('#panelsGrid')).toHaveCSS('content-visibility', 'hidden');
    const after = await page.evaluate(async () => {
      const { getPanelHealthRegistry } = await import('/src/services/diagnostics/diagnostics-state.ts');
      const { dataFreshness } = await import('/src/services/data-freshness.ts');
      const source = dataFreshness.getSource('usgs');
      return {
        lastRenderAt: getPanelHealthRegistry().get('earthquakes')?.lastRenderAt,
        status: source?.status, count: source?.lastBatchItemCount, error: source?.lastError,
      };
    });
    expect(after).toEqual({ lastRenderAt: undefined, status: 'fresh', count: 3, error: null });
    // On-demand opening cancels the scheduled proactive brief; dismissal also
    // aborts its pending generation so it cannot take focus during this check.
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:show-digest')));
    const digest = page.getByRole('dialog', { name: 'Crystal Ball — Since you last looked' });
    await expect(digest).toBeVisible();
    await digest.getByRole('button', { name: 'Close since-you-last-looked brief' }).click();
    await expect(digest).toBeHidden();
    await expect(shell).toBeVisible();
    await page.setViewportSize({ width: 800, height: 600 });
    const open = card.getByRole('button', { name: /^Open / });
    await open.focus();
    await expect(open).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.hs-focus')).toHaveClass(/hs-focus--open/);
    await expect(page.locator('.hs-focus-body [data-panel="earthquakes"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(shell).toBeVisible();
    await expect(page.locator('#panelsGrid')).toHaveCSS('content-visibility', 'hidden');
  });

  test('boots into the shell and Escape returns to classic', async ({ page }) => {
    await skipFirstRunDialogs(page);
    await page.goto('/');
    const shell = page.locator('.home-shell');
    await expect(shell).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('body')).toHaveClass(/home-shell-active/);
    await page.keyboard.press('Escape');
    await expect(shell).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/home-shell-active/);
  });

  test('classic-view flag boots classic with no shell in DOM', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('cb:onboarding-complete', 'true');
      localStorage.setItem('crystalball-classic-view', '1');
    });
    await page.goto('/');
    await expect(page.locator('.mac-sidebar, .header').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.home-shell')).toHaveCount(0);
  });

  test('dossier opens from an injected situation and Escape closes drawer only', async ({ page }) => {
    await skipFirstRunDialogs(page);
    await page.goto('/');
    await expect(page.locator('.home-shell')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async () => {
      const mod = await import('/src/services/insights/insights-state.ts');
      mod.setRecentEvents([
        {
          eventId: 'e2e-sit',
          description: 'E2E synthetic storm',
          domain: 'weather',
          severity: 90,
          at: Date.now(),
          location: { latitude: 41.6, longitude: -86.7 },
        },
      ]);
      mod.setActiveSituation({
        id: 'e2e-sit',
        title: 'E2E synthetic storm',
        category: 'severe_weather',
        severityScore: 90,
        confidence: 'high',
      });
      document.dispatchEvent(new CustomEvent('cb:open-dossier', { detail: { situationId: 'e2e-sit' } }));
    });
    const drawer = page.locator('.hs-dossier');
    await expect(drawer).toHaveClass(/hs-dossier--open/);
    await expect(page.locator('.hs-dossier .hs-card').first()).toBeVisible();
    await expect(page.locator('.hs-dossier-badge')).toHaveText('ACT SOON · HIGH CONF');
    await page.keyboard.press('Escape');
    await expect(drawer).not.toHaveClass(/hs-dossier--open/);
    await expect(page.locator('.home-shell')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/home-shell-active/);
  });

  test('deck card opens the panel in the focus host and Escape restores it', async ({ page }) => {
    await skipFirstRunDialogs(page);
    await page.goto('/');
    await expect(page.locator('.home-shell')).toBeVisible({ timeout: 30_000 });
    // Opening on demand cancels the proactive brief; closing aborts pending
    // generation so the real dialog cannot intercept the panel interaction.
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:show-digest')));
    const digest = page.getByRole('dialog', { name: 'Crystal Ball — Since you last looked' });
    await expect(digest).toBeVisible();
    await digest.getByRole('button', { name: 'Close since-you-last-looked brief' }).click();
    await expect(digest).toBeHidden();
    // Scroll the deck into view and open the first pinned card.
    const firstCard = page.locator('.hs-deck-grid .hs-card').first();
    await firstCard.scrollIntoViewIfNeeded();
    const panelKey = await firstCard.getAttribute('data-panel-key');
    await firstCard.getByRole('button', { name: /^Open / }).click();
    const focus = page.locator('.hs-focus');
    await expect(focus).toHaveClass(/hs-focus--open/, { timeout: 10_000 });
    // The REAL panel element is inside the host.
    await expect(page.locator(`.hs-focus-body [data-panel="${panelKey}"]`)).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(focus).not.toHaveClass(/hs-focus--open/);
    // Panel returned to the classic grid.
    await expect(page.locator(`#panelsGrid [data-panel="${panelKey}"]`)).toHaveCount(1);
    await expect(page.locator('.home-shell')).toBeVisible();
  });
});

// Real app navigation, not a synthetic panel or a claim of provider accuracy.
test('Home posture Evidence opens the real Storm Posture panel and Escape restores Home', async ({ page }) => {
  await skipFirstRunDialogs(page);
  await page.goto('/');
  const shell = page.locator('.home-shell');
  await expect(shell).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('cb:show-digest')));
  const digest = page.getByRole('dialog', { name: 'Crystal Ball — Since you last looked' });
  await expect(digest).toBeVisible();
  await digest.getByRole('button', { name: 'Close since-you-last-looked brief' }).click();
  await expect(digest).toBeHidden();
  const posture = shell.locator('.hs-posture-band');
  await expect(posture).toBeVisible();
  const evidence = posture.getByRole('button', { name: 'Evidence and plan' });
  await evidence.focus();
  await expect(evidence).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(shell.locator('.hs-focus')).toHaveClass(/hs-focus--open/);
  await expect(shell.locator('.hs-focus-body [data-panel="storm-posture"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shell.locator('.hs-focus')).not.toHaveClass(/hs-focus--open/);
  await expect(shell).toBeVisible();
  await expect(page.locator('#panelsGrid [data-panel="storm-posture"]')).toHaveCount(1);
});

// Browser/production-component proof with explicit in-memory snapshot and action
// seams. This does not commit a real survival plan or verify live providers.
test('Home posture browser controls retain focus and commit only the current selected move', async ({ page }) => {
  await page.route('**/__home-posture-fixture', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><head><link rel="stylesheet" href="/src/styles/home-shell.css"></head><body></body></html>',
  }));
  await page.goto('/__home-posture-fixture');
  await page.evaluate(async () => {
    const [{ HomeShellOverlay }, { HomePostureBand }, { bandForLevel, SURVIVAL_AXES }, { buildContextualDeckView }] = await Promise.all([
      import('/src/components/HomeShellOverlay.ts'), import('/src/components/HomePostureBand.ts'),
      import('/src/services/survival/survival-types.ts'), import('/src/services/home-shell/contextual-deck-view.ts'),
    ]);
    const now = Date.UTC(2026, 9, 18, 12);
    const makeSnapshot = (physical: number, supply: number) => {
      const axes = SURVIVAL_AXES.map((axis) => {
        const level = axis === 'physical_safety' ? physical : axis === 'supply' ? supply : 0;
        return { axis, level, band: bandForLevel(level), trend: 'steady',
          confidence: { total: level, max: 100, items: [] },
          explanation: { headline: axis, lines: [], missingConfirmation: [] },
          drivers: level ? ['Synthetic modeled context'] : [],
          threats: level ? [{ sourceEventId: `${axis}-synthetic-source`, axis, severity: level,
            threatLevel: 'warning', hazardKind: 'tornado', hazardLabel: `${axis} synthetic threat`,
            timeToImpactMins: null, arrivalLabel: null, why: 'Synthetic test context', confidenceLabel: 'high' }] : [],
        };
      });
      const worst = axes.reduce((a, b) => a.level >= b.level ? a : b);
      return { version: 1, capturedAtMs: now,
        freshness: [{ domain: 'weather', fetchedAtMs: now - 60_000, ageMs: 60_000, ok: true }],
        weatherAlerts: [], savedPlaces: [], plan: { committed: [] } as import('../src/services/survival/survival-types').SurvivalPlan,
        posture: { axes, overallLevel: worst.level, overallBand: worst.band, worstAxis: worst.axis,
          headline: 'Synthetic posture', capturedAtMs: now, staleInputs: [] },
      };
    };
    let current = makeSnapshot(50, 85);
    const commits: string[] = [];
    const openings: string[] = [];
    let publish: (() => void) | undefined;
    const panel = document.createElement('section');
    document.body.append(panel);
    const shell = new HomeShellOverlay({
      getPanel: () => undefined, now: () => now,
      ensurePanel: async (id: string) => { openings.push(id); return { getElement: () => panel }; },
      contextualProjection: { kind: 'ready', build: buildContextualDeckView },
      contextualSnapshotSource: {
        get: () => current, hydrate: async () => {},
        subscribe: (listener: () => void) => { publish = listener; return () => { publish = undefined; }; },
      },
      postureBandLoader: async () => HomePostureBand,
      commitPostureMove: (move: { id: string }) => {
        commits.push(move.id);
        current.plan = { committed: [{ moveId: move.id, committedAtMs: now, status: 'planned' }] };
        publish!();
      },
    });
    shell.mount(document.body); shell.show();
    Object.assign(window, { postureBrowserFixture: {
      commits, openings, changeSelection: () => { current = makeSnapshot(85, 0); },
      expectedId: () => HomePostureBand.select(current, now).move?.id,
    } });
  });
  const posture = page.locator('.hs-posture-band');
  await expect(posture).toHaveAttribute('data-state', 'modeled');
  await expect(posture).toContainText('protection is not verified');
  await expect(posture).toContainText('Other domain source ages and coverage unknown');
  const commit = posture.getByRole('button', { name: 'Commit', exact: true });
  await expect(commit).toBeVisible();
  const oldId = await commit.getAttribute('data-storm-move');
  await commit.focus();
  await expect(commit).toBeFocused();
  await page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').changeSelection());
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').commits)).toEqual([]);
  await expect(commit).toBeFocused();
  const newId = await commit.getAttribute('data-storm-move');
  expect(newId).not.toBe(oldId);
  expect(newId).toBe(await page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').expectedId()));
  const evidence = posture.getByRole('button', { name: 'Evidence and plan' });
  const openings = () => page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').openings);
  await page.keyboard.down('Enter');
  await expect(commit).toBeHidden();
  await expect(evidence).toBeFocused();
  // A second down without keyup is a trusted repeat on the new focus target.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').commits)).toEqual([newId]);
  expect(await openings()).toEqual([]);
  await expect(evidence).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.hs-focus')).toHaveClass(/hs-focus--open/);
  expect(await openings()).toEqual(['storm-posture']);
  expect(await page.evaluate(() => Reflect.get(window, 'postureBrowserFixture').commits)).toEqual([newId]);
});

test.describe('Analyst HUD layering', () => {
  test.use({ serviceWorkers: 'block' });

  for (const view of ['Classic', 'Home']) {
    for (const dismiss of ['Close', 'Escape']) {
      test(`${view} keeps the Analyst HUD reachable until ${dismiss}`, async ({ page, context, baseURL }) => {
        const origin = new URL(baseURL!).origin;
        await context.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
          return route.abort('internetdisconnected');
        });
        await context.routeWebSocket('**/*', socket => socket.close());
        await page.route('**/__home-hud-fixture', route => route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html><head>
            <link rel="stylesheet" href="/src/styles/base-layer.css">
            <link rel="stylesheet" href="/src/styles/home-shell.css">
          </head><body class="is-desktop-macos"><button id="classic">Classic</button></body></html>`,
        }));
        await page.goto('/__home-hud-fixture');
        await page.evaluate(async showHome => {
          const [{ installShortcuts }, { AnalystHUD }, { HomeShellOverlay }] = await Promise.all([
            import('/src/services/keyboard/shortcut-bootstrap.ts'),
            import('/src/components/AnalystHUD.ts'),
            import('/src/components/HomeShellOverlay.ts'),
          ]);
          installShortcuts({ isDesktopApp: true });
          new AnalystHUD().mount(document.body);
          const shell = new HomeShellOverlay({
            getPanel: () => undefined, ensurePanel: async () => null,
            contextualSnapshotSource: { get: () => null, hydrate: async () => {}, subscribe: () => () => {} },
          });
          shell.mount(document.body);
          if (showHome) shell.show();
        }, view === 'Home');

        const home = page.locator('.home-shell');
        const invoker = page.locator(view === 'Home' ? '.home-shell-cmdk' : '#classic');
        const hud = page.getByRole('dialog', { name: 'Analyst HUD' });
        await expect(home).toBeVisible({ visible: view === 'Home' });
        await invoker.focus();
        await expect(invoker).toBeFocused();
        await page.keyboard.press('Meta+Shift+A');
        await expect(hud).toBeFocused();
        const close = hud.getByRole('button', { name: 'Close', exact: true });
        await expect(close).toBeVisible();
        expect(await close.evaluate(button => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        }), 'HUD Close must receive pointer hits').toBe(true);
        if (dismiss === 'Close') {
          await close.click();
        } else {
          await page.keyboard.press('Tab');
          await expect(hud.locator(':focus')).toHaveCount(1);
          await page.keyboard.press('Escape');
        }
        await expect(hud).toBeHidden();
        await expect(home).toBeVisible({ visible: view === 'Home' });
        await expect(invoker).toBeFocused();
      });
    }
  }
});
