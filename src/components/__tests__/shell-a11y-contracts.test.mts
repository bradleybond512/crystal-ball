import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';

const layoutSource = readFileSync(
  new URL('../../app/layout/html.ts', import.meta.url),
  'utf8',
);
const replaySource = readFileSync(
  new URL('../AlertReplayScrubber.ts', import.meta.url),
  'utf8',
);
const summarySource = readFileSync(
  new URL('../SummaryStrip.ts', import.meta.url),
  'utf8',
);
const liveNewsSource = readFileSync(
  new URL('../LiveNewsPanel.ts', import.meta.url),
  'utf8',
);
const cssSource = readFileSync(
  new URL('../../styles/main.css', import.meta.url),
  'utf8',
);
const tokenSource = readFileSync(
  new URL('../../styles/tokens.css', import.meta.url),
  'utf8',
);

test('shared shell controls have stable accessible names', () => {
  const regionSelects = layoutSource.match(/<select id="regionSelect"[^>]+aria-label="Region"/g) ?? [];
  assert.equal(regionSelects.length, 2);
  assert.match(replaySource, /this\.slider\.setAttribute\('aria-label', 'Replay time'\)/);
  assert.match(replaySource, /close\.setAttribute\('aria-label', 'Close alert replay'\)/);
  assert.match(summarySource, /data-seg="alerts"[^>]+aria-description=/);
  assert.match(summarySource, /data-seg="fresh"[^>]+aria-description=/);
  assert.doesNotMatch(summarySource, /data-seg="alerts"[^>]+aria-label=/);
  assert.doesNotMatch(summarySource, /data-seg="fresh"[^>]+aria-label=/);
});

test('compact ACTIVE badge uses a WCAG-AA foreground color', () => {
  assert.match(cssSource, /\.cbs-badge-active\s*\{[^}]*color:\s*#ff8f8f/s);
  assert.match(cssSource, /\.cbs-removed\s*\{[^}]*opacity:\s*0\.6/s);
  assert.match(cssSource, /\.cbs-scenario-removed\s*\{[^}]*opacity:\s*0\.6/s);
});

test('live news exposes its scroll container and active channel accessibly', () => {
  assert.match(liveNewsSource, /this\.content\.tabIndex = 0/);
  assert.match(
    cssSource,
    /\.live-channel-btn\.active\s*\{[^}]*background:\s*var\(--severity-critical\);[^}]*border-color:\s*var\(--severity-critical\)/s,
  );

  const color = /--severity-critical:\s*(#[\da-f]{6})/i.exec(tokenSource)?.[1];
  assert.ok(color);
  const channels = color.slice(1).match(/[\da-f]{2}/gi)!.map(channel => Number.parseInt(channel, 16) / 255);
  const luminance = channels
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  assert.ok(1.05 / (luminance + 0.05) >= 4.5);
});

test('analytics consent dialog takes focus and traps Tab within its choices', async () => {
  const happyWindow = new Window({ url: 'https://crystalball.app/' });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = happyWindow;
  globals.document = happyWindow.document;
  globals.localStorage = happyWindow.localStorage;
  globals.HTMLElement = happyWindow.HTMLElement;
  globals.HTMLButtonElement = happyWindow.HTMLButtonElement;
  globals.Event = happyWindow.Event;
  globals.CustomEvent = happyWindow.CustomEvent;
  globals.KeyboardEvent = happyWindow.KeyboardEvent;

  const { mountAnalyticsConsentBanner } = await import('../AnalyticsConsentBanner.ts');
  mountAnalyticsConsentBanner();

  const dialog = happyWindow.document.getElementById('analytics-consent-banner');
  const buttons = [...dialog!.querySelectorAll('button')];
  assert.equal(dialog?.getAttribute('aria-modal'), 'true');
  const message = dialog!.querySelector('#analytics-consent-banner-message')!;
  assert.equal(dialog?.getAttribute('aria-labelledby'), message.id);
  assert.equal(message.textContent, 'Share optional usage analytics? Configured analytics services may receive limited usage events. PostHog uses a random installation ID. Off unless you opt in.');
  assert.doesNotMatch(message.textContent ?? '', /anonymous|aggregate counts only|no personal data|no key names/i);
  assert.deepEqual(buttons.map(button => button.textContent), ['No thanks', 'Allow']);
  assert.equal(happyWindow.localStorage.getItem('wm-analytics-consent'), null);
  assert.equal(happyWindow.document.activeElement, buttons[0]);

  buttons[1]!.focus();
  dialog!.dispatchEvent(new happyWindow.KeyboardEvent('keydown', {
    key: 'Tab',
    bubbles: true,
  }));
  assert.equal(happyWindow.document.activeElement, buttons[0]);
});
