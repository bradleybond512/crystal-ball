import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import type { LocationFix } from '../../services/location.ts';
import { RUNTIME_FEATURES } from '../../services/runtime-config.ts';

function installDom(): Window {
  const happyWindow = new Window({ url: 'https://crystalball.app/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = happyWindow;
  globals.document = happyWindow.document;
  globals.localStorage = happyWindow.localStorage;
  globals.HTMLElement = happyWindow.HTMLElement;
  globals.HTMLButtonElement = happyWindow.HTMLButtonElement;
  globals.Element = happyWindow.Element;
  globals.Event = happyWindow.Event;
  globals.CustomEvent = happyWindow.CustomEvent;
  globals.KeyboardEvent = happyWindow.KeyboardEvent;
  globals.getComputedStyle = happyWindow.getComputedStyle.bind(happyWindow);
  globals.requestAnimationFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0);
  globals.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  return happyWindow;
}

for (const choice of ['Open Settings', 'reentry', 'Escape', 'Skip for now', 'detached']) {
  test(`Welcome honors only its first valid Settings choice (${choice})`, async t => {
    installDom();
    const { WelcomeFlow } = await import('../WelcomeFlow.ts');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => { document.body.replaceChildren(); });
    document.body.classList.add('animations-paused');
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const actions: unknown[] = [];
    const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent === text)!;
    document.addEventListener('wm:open-settings', event => {
      actions.push(['open', (event as CustomEvent).detail, document.activeElement === opener]);
    });
    const flow = new WelcomeFlow({ onComplete: () => {
      actions.push('complete');
      if (choice === 'reentry') button('Open Settings').dispatchEvent(new Event('click', { bubbles: true }));
    } });
    flow.show();
    button('Skip for now').click();
    button('Continue').click();
    const settings = button('Open Settings');
    if (choice === 'detached') {
      settings.remove();
      settings.click();
      assert.deepEqual(actions, []);
      assert.equal(WelcomeFlow.shouldShow(), true);
      return;
    }
    settings.focus();
    if (choice === 'Escape') {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } else if (choice === 'Skip for now') button(choice).click();
    else settings.click();
    const expected = choice === 'Open Settings' || choice === 'reentry'
      ? ['complete', ['open', null, true]] : ['complete'];
    assert.deepEqual(actions, expected);
    assert.equal(WelcomeFlow.shouldShow(), false);
    settings.click();
    assert.deepEqual(actions, expected);
    t.mock.timers.tick(500);
    assert.equal(settings.isConnected, false);
    settings.click();
    assert.deepEqual(actions, expected);
  });
}

for (const end of ['animationend', 'timer']) {
  test(`Welcome protects returning focus only during close until ${end}`, async t => {
    installDom();
    const { WelcomeFlow } = await import('../WelcomeFlow.ts');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => { document.body.replaceChildren(); });
    document.body.classList.add('animations-paused');
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    new WelcomeFlow().show();
    const modal = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const backdrop = modal.parentElement!;
    for (const label of ['Skip for now', 'Continue']) {
      [...modal.querySelectorAll('button')].find(button => button.textContent === label)!.click();
    }
    assert.equal(modal.querySelector('h2')?.textContent, 'Connect your data sources');
    function pointerCanceled() {
      const event = new Event('pointerdown', { bubbles: true, cancelable: true });
      backdrop.dispatchEvent(event);
      return event.defaultPrevented;
    }
    assert.equal(modal.inert, false);
    assert.equal(pointerCanceled(), false);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.activeElement === opener, true);
    assert.equal(modal.inert, true);
    assert.equal(pointerCanceled(), true);
    if (end === 'animationend') backdrop.dispatchEvent(new Event('animationend'));
    else t.mock.timers.tick(500);
    assert.equal(backdrop.isConnected, false);
    assert.equal(pointerCanceled(), false);
    assert.equal(document.activeElement === opener, true);
  });
}

test('source-connect step separates auth wiring and derives optional unlocks from runtime metadata', async () => {
  const happyWindow = installDom();
  const { WelcomeFlow, WELCOME_SOURCE_GROUPS } = await import('../WelcomeFlow.ts');
  const flow = new WelcomeFlow();
  const testFlow = flow as unknown as { backdrop: HTMLElement; step: number; renderStep(): void };
  happyWindow.document.body.append(testFlow.backdrop);
  testFlow.step = 2;
  testFlow.renderStep();

  const groups = [...happyWindow.document.querySelectorAll<HTMLElement>('[data-source-access]')];
  assert.deepEqual(groups.map((group) => group.dataset.sourceAccess), ['no-auth', 'optional-credential']);
  assert.match(groups[0]!.textContent, /No configured credentials required/);
  assert.match(groups[1]!.textContent, /Optional service credentials/);
  assert.match(happyWindow.document.body.textContent, /Network access and upstream availability still apply/i);
  assert.doesNotMatch(happyWindow.document.body.textContent, /work right away|no key needed/i);

  const rowText = [...happyWindow.document.querySelectorAll<HTMLElement>('[data-source-name]')]
    .map((row) => row.textContent ?? '');
  const newsApi = rowText.find((text) => text.includes('NewsAPI')) ?? '';
  const openWeather = rowText.find((text) => text.includes('OpenWeatherMap')) ?? '';
  const newsFeature = RUNTIME_FEATURES.find((feature) => feature.id === 'newsApiHeadlines')!;
  const owmFeature = RUNTIME_FEATURES.find((feature) => feature.id === 'owmWeatherTiles')!;
  const optionalSources = WELCOME_SOURCE_GROUPS.find((group) => group.access === 'optional-credential')!.sources;
  assert.equal(optionalSources.find((source) => source.name === 'NewsAPI')!.unlocks, newsFeature.description);
  assert.equal(optionalSources.find((source) => source.name === 'OpenWeatherMap')!.unlocks, owmFeature.description);
  assert.match(newsApi, /credential.*global headline search/i);
  assert.match(openWeather, /credential.*weather.*tile.*overlays/i);
  assert.doesNotMatch(openWeather, /redundancy/i);
  assert.doesNotMatch(newsApi, /no key|works/i);
  assert.doesNotMatch(openWeather, /no key|works/i);

  happyWindow.document.body.replaceChildren();
});

async function interestsStep(t: import('node:test').TestContext, onSubmit?: () => void) {
  const browser = installDom();
  browser.happyDOM.settings.disableErrorCapturing = true;
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(window, 'matchMedia', () => ({ matches: false }));
  t.after(() => { document.body.replaceChildren(); });
  document.body.classList.add('animations-paused');
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const submissions: string[][] = [];
  const flow = new WelcomeFlow({ onInterestsSet: values => { submissions.push(values); onSubmit?.(); } });
  flow.show();
  const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent === text)!;
  button('Skip for now').click();
  button('Weather').click();
  button('Space').click();
  const submit = button('Continue');
  submit.focus();
  return { flow, opener, submissions, submit, button };
}

function escapeWelcome() {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

test('double Continue during animation submits the selection once and keeps the source step usable', async t => {
  const { submit, submissions, opener } = await interestsStep(t);
  document.body.classList.remove('animations-paused');
  submit.click();
  assert.equal(document.querySelector('h2')?.textContent, 'What interests you?');
  submit.click();
  t.mock.timers.tick(400);
  submit.click();
  assert.deepEqual(submissions, [['Geopolitical', 'Space']]);
  assert.equal(document.querySelector('h2')?.textContent, 'Connect your data sources');
  assert.equal(document.querySelectorAll('[role="dialog"] button').length, 2);
  assert.equal(document.activeElement?.textContent, 'Skip for now');
  escapeWelcome();
  assert.equal(document.activeElement === opener, true);
});

test('a synchronous Continue callback cannot submit again before the step advances', async t => {
  let reentered = false;
  const { submit, submissions } = await interestsStep(t, () => {
    if (reentered) return;
    reentered = true;
    submit.dispatchEvent(new Event('click', { bubbles: true }));
  });
  submit.click();
  assert.deepEqual(submissions, [['Geopolitical', 'Space']]);
  assert.equal(document.querySelector('h2')?.textContent, 'Connect your data sources');
});

test('Continue ignores an unsubmitted button after replacement or Escape', async t => {
  const { flow, submit, submissions, button } = await interestsStep(t);
  flow.show();
  assert.equal(submit.isConnected, false);
  submit.click();
  assert.deepEqual(submissions, []);
  const current = button('Continue');
  current.focus();
  escapeWelcome();
  current.click();
  assert.deepEqual(submissions, []);
});

test('Escape during the Continue callback keeps focus on the opener', async t => {
  const { submit, opener, submissions } = await interestsStep(t, escapeWelcome);
  submit.click();
  assert.deepEqual(submissions, [['Geopolitical', 'Space']]);
  assert.equal(document.activeElement === opener, true);
  assert.equal(document.querySelector('h2')?.textContent, 'What interests you?');
});

test('a failed Continue callback propagates the error and allows a fresh retry', async t => {
  let fail = true;
  const { submit, submissions } = await interestsStep(t, () => {
    if (fail) throw new Error('Synthetic submission failure');
  });
  assert.throws(() => submit.click(), /Synthetic submission failure/);
  assert.equal(document.activeElement === submit, true);
  fail = false;
  submit.click();
  assert.deepEqual(submissions, [['Geopolitical', 'Space'], ['Geopolitical', 'Space']]);
  assert.equal(document.querySelector('h2')?.textContent, 'Connect your data sources');
});

test('first-run backdrop blocks the full app stack while its native controls remain reachable', async () => {
  const happyWindow = installDom();
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  let underlyingClicks = 0;
  const underlying = happyWindow.document.createElement('button');
  underlying.textContent = 'Underlying Home Shell control';
  underlying.addEventListener('click', () => { underlyingClicks += 1; });

  const flow = new WelcomeFlow();
  const testFlow = flow as unknown as { backdrop: HTMLElement; renderStep(): void };
  happyWindow.document.body.append(underlying, testFlow.backdrop);
  testFlow.renderStep();

  assert.equal(testFlow.backdrop.style.position, 'fixed');
  assert.equal(testFlow.backdrop.style.inset, '0');
  assert.ok(Number(testFlow.backdrop.style.zIndex) > 10_005, 'onboarding must stack above the Home Shell and command palette');
  assert.equal(testFlow.backdrop.style.pointerEvents, 'auto');

  const skip = [...testFlow.backdrop.querySelectorAll('button')]
    .find((candidate) => candidate.textContent === 'Skip for now');
  assert.ok(skip instanceof happyWindow.HTMLButtonElement);
  assert.equal(skip.disabled, false);
  happyWindow.document.body.classList.add('animations-paused');
  skip.click();
  assert.match(testFlow.backdrop.textContent, /What interests you\?/);
  assert.equal(underlyingClicks, 0);

  happyWindow.document.body.replaceChildren();
});

for (const action of ['Skip for now', 'Continue']) {
  for (const signal of ['transitionend', 'fallback']) {
    for (const cancel of [true, false]) {
      test(`${action} via ${signal} ${cancel ? 'cannot reclaim focus after Escape' : 'advances once'}`, async t => {
        installDom();
        const { WelcomeFlow } = await import('../WelcomeFlow.ts');
        t.mock.timers.enable({ apis: ['setTimeout'] });
        t.mock.method(window, 'matchMedia', () => ({ matches: false }));
        t.after(() => { document.body.replaceChildren(); });
        const opener = document.createElement('button');
        document.body.append(opener);
        opener.focus();
        let completions = 0;
        let interests = 0;
        const flow = new WelcomeFlow({
          onComplete: () => { completions++; },
          onInterestsSet: () => { interests++; },
        });
        document.body.classList.add('animations-paused');
        flow.show();
        const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent === text)!;
        if (action === 'Continue') button('Skip for now').click();
        document.body.classList.remove('animations-paused');
        const control = button(action);
        const step = control.parentElement!;
        const heading = () => step.querySelector('h2')?.textContent;
        const initial = action === 'Continue' ? 'What interests you?' : 'Set Your Location';
        const next = action === 'Continue' ? 'Connect your data sources' : 'What interests you?';
        control.focus();
        control.click();
        assert.equal(heading(), initial);
        if (cancel) {
          document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          assert.equal(document.activeElement === opener, true);
        }
        if (signal === 'transitionend') {
          step.dispatchEvent(new Event('transitionend'));
          assert.equal(heading(), cancel ? initial : next);
        }
        t.mock.timers.tick(400);
        assert.equal(heading(), cancel ? initial : next);
        assert.equal(document.activeElement === (cancel ? opener : step.querySelector('button')), true);
        assert.equal(interests, Number(action === 'Continue'));
        assert.equal(completions, Number(cancel));
        t.mock.timers.tick(100);
        assert.equal(step.isConnected, !cancel);
        if (cancel) assert.equal(document.activeElement === opener, true);
      });
    }
  }
}

test('Open Settings completes once and opens API-key settings', async () => {
  const happyWindow = installDom();
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  let completions = 0;
  let settingsOpens = 0;
  happyWindow.document.addEventListener('wm:open-settings', () => { settingsOpens += 1; });
  const flow = new WelcomeFlow({ onComplete: () => { completions += 1; } });
  const testFlow = flow as unknown as { backdrop: HTMLElement; step: number; renderStep(): void };
  happyWindow.document.body.append(testFlow.backdrop);
  testFlow.step = 2;
  testFlow.renderStep();
  const settings = [...happyWindow.document.querySelectorAll('button')]
    .find((candidate) => candidate.textContent === 'Open Settings');
  settings?.click();

  assert.equal(completions, 1);
  assert.equal(settingsOpens, 1);
});

for (const reduced of [true, false]) {
  for (const step of ['Interests', 'Sources']) {
    test(`held Enter cannot activate ${step} buttons with ${reduced ? 'reduced' : 'normal'} motion`, async t => {
      installDom();
      const { WelcomeFlow } = await import('../WelcomeFlow.ts');
      t.mock.timers.enable({ apis: ['setTimeout'] });
      t.mock.method(window, 'matchMedia', () => ({ matches: reduced }));
      t.after(() => { document.body.replaceChildren(); });
      const interests: string[][] = [];
      let completions = 0;
      let settingsOpens = 0;
      document.addEventListener('wm:open-settings', () => { settingsOpens++; });
      const flow = new WelcomeFlow({
        onInterestsSet: values => interests.push(values),
        onComplete: () => { completions++; },
      });
      function keydown(key: string, repeat = false) {
        const button = document.activeElement;
        assert.ok(button instanceof HTMLButtonElement);
        const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
        button.dispatchEvent(event);
        // Happy DOM does not synthesize the native Enter click.
        if (key === 'Enter' && !event.defaultPrevented) button.click();
        return event.defaultPrevented;
      }
      flow.show();
      const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent === text)!;
      button('Skip for now').click();
      t.mock.timers.tick(400);
      if (step === 'Interests') {
        assert.equal(document.activeElement?.textContent, 'Geopolitical');
        assert.equal(keydown('Enter', true), true);
        assert.equal(keydown(' ', true), false);
        button('Continue').focus();
        assert.equal(keydown('Enter', true), true);
        assert.deepEqual(interests, []);
      }
      button('Continue').focus();
      assert.equal(keydown('Enter'), false);
      assert.deepEqual(interests, [['Geopolitical', 'Weather']]);
      t.mock.timers.tick(400);
      assert.equal(document.activeElement?.textContent, 'Skip for now');
      if (step === 'Sources') {
        assert.equal(keydown('Enter', true), true);
        assert.equal(keydown(' ', true), false);
        button('Open Settings').focus();
        assert.equal(keydown('Enter', true), true);
        assert.equal(completions, 0);
        assert.equal(settingsOpens, 0);
        assert.equal(WelcomeFlow.shouldShow(), true);
        assert.equal(keydown('Tab'), true);
        assert.equal(document.activeElement?.textContent, 'Skip for now');
        assert.equal(keydown('Enter'), false);
      } else {
        assert.equal(keydown('Escape'), true);
      }
      assert.equal(completions, 1);
      assert.equal(WelcomeFlow.shouldShow(), false);
    });
  }
}

test('first-run onboarding behaves as a keyboard modal and restores focus on Escape', async () => {
  const happyWindow = installDom();
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  let completions = 0;
  const trigger = happyWindow.document.createElement('button');
  trigger.textContent = 'Launch onboarding';
  happyWindow.document.body.append(trigger);
  trigger.focus();

  const flow = new WelcomeFlow({ onComplete: () => { completions += 1; } });
  flow.show();
  const testFlow = flow as unknown as { backdrop: HTMLElement; modal: HTMLElement };
  const buttons = [...testFlow.modal.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
  const first = buttons[0]!;
  const last = buttons[buttons.length - 1]!;

  assert.equal(testFlow.modal.getAttribute('role'), 'dialog');
  assert.equal(testFlow.modal.getAttribute('aria-modal'), 'true');
  const titleId = testFlow.modal.getAttribute('aria-labelledby');
  assert.ok(titleId);
  assert.equal(testFlow.modal.querySelector(`#${titleId}`)?.textContent, 'Set Your Location');
  assert.equal(happyWindow.document.activeElement, first);

  last.focus();
  last.dispatchEvent(new happyWindow.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  assert.equal(happyWindow.document.activeElement, first);
  first.dispatchEvent(new happyWindow.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  assert.equal(happyWindow.document.activeElement, last);

  last.dispatchEvent(new happyWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(completions, 1);
  assert.equal(happyWindow.localStorage.getItem('cb:onboarding-complete'), 'true');
  assert.equal(happyWindow.document.activeElement, trigger);
  happyWindow.document.body.replaceChildren();
});

test('Escape cancels onboarding effects from an outstanding location lookup', async () => {
  const happyWindow = installDom();
  const { locationService } = await import('../../services/location.ts');
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  const originalGetLocation = locationService.getLocation.bind(locationService);
  let resolveLocation!: (value: LocationFix) => void;
  const pendingLocation = new Promise<LocationFix>((resolve) => {
    resolveLocation = resolve;
  });
  const requests: unknown[] = [];
  locationService.getLocation = (options) => { requests.push(options); return pendingLocation; };
  const trigger = document.createElement('button');
  document.body.append(trigger);
  trigger.focus();
  function press(key: string, shiftKey = false) {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  let locations = 0;
  let completions = 0;

  try {
    const flow = new WelcomeFlow({
      onLocationSet: () => { locations += 1; },
      onComplete: () => { completions += 1; },
    });
    flow.show();
    const useLocation = [...document.querySelectorAll('button')]
      .find((button) => button.textContent === 'Use My Location');
    assert.ok(useLocation);
    useLocation.click();
    assert.equal(useLocation.disabled, false);
    assert.equal(useLocation.getAttribute('aria-disabled'), 'true');
    assert.equal(useLocation.textContent, 'Locating...');
    assert.equal(document.activeElement === useLocation, true);
    useLocation.click();
    press('Enter');
    press(' ');
    assert.deepEqual(requests, [{ timeoutMs: 8000 }]);
    press('Tab', true);
    assert.equal(document.activeElement?.textContent, 'Skip for now');
    press('Tab');
    assert.equal(document.activeElement === useLocation, true);
    press('Escape');
    assert.equal(document.activeElement === trigger, true);
    resolveLocation({ lat: 41.8, lon: -87.6, accuracy: 20, timestamp: Date.now(), source: 'browser' });
    await pendingLocation;
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(completions, 1);
    assert.equal(locations, 0);
  } finally {
    locationService.getLocation = originalGetLocation;
    happyWindow.document.body.replaceChildren();
  }
});

test('location denial restores retry without stealing Skip focus, then success advances once', async t => {
  installDom();
  document.body.classList.add('animations-paused');
  t.after(() => { document.body.replaceChildren(); });
  const { locationService, LocationRequestError } = await import('../../services/location.ts');
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  let deny!: (error: Error) => void;
  const pending = new Promise<LocationFix>((_, reject) => { deny = reject; });
  const fix: LocationFix = { lat: 0, lon: 38, accuracy: 10, timestamp: Date.now(), source: 'browser' };
  let requests = 0;
  t.mock.method(locationService, 'getLocation', () => ++requests === 1 ? pending : Promise.resolve(fix));
  const locations: number[][] = [];
  const flow = new WelcomeFlow({ onLocationSet: (lat, lon) => locations.push([lat, lon]) });
  flow.show();
  const [useLocation, skip] = document.querySelectorAll('button');
  assert.ok(useLocation && skip);
  useLocation.click();
  skip.focus();
  deny(new LocationRequestError('denied'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(document.activeElement === skip, true);
  assert.equal(useLocation.textContent, 'Use My Location');
  assert.notEqual(useLocation.getAttribute('aria-disabled'), 'true');
  assert.equal(useLocation.disabled, false);
  assert.deepEqual(locations, []);
  useLocation.focus();
  for (const key of ['Enter', ' ']) {
    for (const repeat of [true, false]) {
      const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      assert.equal(event.defaultPrevented, repeat, `only fresh ${key} presses may retry`);
    }
  }
  useLocation.click();
  useLocation.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests, 2);
  assert.deepEqual(locations, [[0, 38]]);
  assert.equal(document.querySelector('h2')?.textContent, 'What interests you?');
});


test('only a curated new Full workspace shows the optional customization notice', async () => {
  const happyWindow = installDom();
  const { WelcomeFlow } = await import('../WelcomeFlow.ts');
  for (const curatedWorkspace of ['persisted', 'ephemeral', undefined] as const) {
    const flow = new WelcomeFlow({ curatedWorkspace });
    const fixture = flow as unknown as { backdrop: HTMLElement; step: number; renderStep(): void };
    happyWindow.document.body.append(fixture.backdrop);
    fixture.step = 2;
    fixture.renderStep();
    assert.equal(fixture.backdrop.textContent.includes('Daily overview'), curatedWorkspace !== undefined);
    assert.equal(fixture.backdrop.textContent.includes('could not be saved'), curatedWorkspace === 'ephemeral');
    assert.ok([...fixture.backdrop.querySelectorAll('button')].some(button => button.textContent === 'Skip for now'));
    fixture.backdrop.remove();
  }
});
