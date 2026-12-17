import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_LIFELINE_EXPIRY_TIMER_DELAY_MS } from '../lifeline-evidence-expiry.ts';
import { buildSnapshot } from '../../services/survival/world-snapshot.ts';
import type { WorldSnapshot } from '../../services/survival/survival-types.ts';

const NOW = Date.parse('2026-08-25T16:00:00.000Z');

interface ReadinessApi {
  projectEmergencyReadiness?: (...args: unknown[]) => {
    cards: Array<{ id: string; status: string; capturedAtMs: number | null; expiresAtMs: number | null }>;
    pack: null | { artifacts: Array<{ kind: string; capturedAtMs: number | null }> };
    deadlinesMs: number[];
  };
  renderEmergencyReadiness?: (view: unknown) => string;
  EmergencyReadinessDeadlineScheduler?: new (options: {
    now: () => number;
    setTimer: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
    onDeadline: () => void;
  }) => { track: (deadlines: readonly number[]) => void; destroy: () => void };
}

const api = await import('../emergency-readiness-view.ts').catch(() => ({} as ReadinessApi)) as ReadinessApi;

function requireFunction<K extends keyof ReadinessApi>(name: K): NonNullable<ReadinessApi[K]> {
  const value = api[name];
  assert.equal(typeof value, 'function', `${String(name)} should be exported`);
  return value as NonNullable<ReadinessApi[K]>;
}

function snapshot(capturedAtMs = NOW): WorldSnapshot {
  return buildSnapshot({
    weatherAlerts: [],
    savedPlaces: [{
      id: 'home',
      label: 'Home <script>window.pwned=true</script>',
      lat: 41.6111,
      lon: -86.7225,
      radiusKm: 25,
    }],
    weatherFetchedAtMs: capturedAtMs - 60_000,
  }, { now: capturedAtMs });
}

test('projects exactly four independent capability cards with their own timestamps', () => {
  const project = requireFunction('projectEmergencyReadiness');
  const view = project(snapshot(), {
    placeLabel: 'Home',
    receipt: {
      placeId: 'home',
      capturedAt: new Date(NOW - 5 * 60_000),
      expiresAt: new Date(NOW + 60 * 60_000),
      isExpired: false,
    },
  }, { now: NOW });

  assert.deepEqual(view.cards.map((card) => card.id), [
    'grid-down', 'offline-playbook', 'comms-fallback', 'lifelines',
  ]);
  assert.equal(view.cards.length, 4);
  assert.equal(view.cards[0]?.capturedAtMs, NOW);
  assert.equal(view.cards[1]?.capturedAtMs, NOW);
  assert.equal(view.cards[1]?.expiresAtMs, null);
  assert.equal(view.cards[2]?.capturedAtMs, NOW);
  assert.equal(view.cards[2]?.expiresAtMs, null);
  assert.equal(view.cards[3]?.capturedAtMs, NOW - 5 * 60_000);
  assert.equal(view.cards[3]?.expiresAtMs, NOW + 60 * 60_000);
});

function receiptView(expiresAt: Date | null, isExpired = false, now = NOW) {
  return requireFunction('projectEmergencyReadiness')(null, {
    placeLabel: 'Home',
    receipt: { placeId: 'home', capturedAt: new Date(NOW - 60_000), expiresAt, isExpired },
  }, { now });
}

test('Lifelines rechecks the receipt at projection time, including the exact deadline', () => {
  const render = requireFunction('renderEmergencyReadiness');
  for (const age of [0, 1]) {
    const view = receiptView(new Date(NOW - age));
    assert.equal(view.cards[3]?.status, 'expired');
    assert.match(render(view), /Verified receipt expired/);
    assert.deepEqual(view.deadlinesMs, []);
  }
  assert.equal(receiptView(new Date(NOW + 1)).cards[3]?.status, 'ready');
});

test('a prior expired verdict is retained and a missing timestamp never invents an expiry', () => {
  const render = requireFunction('renderEmergencyReadiness');
  assert.equal(receiptView(new Date(NOW + 1), true).cards[3]?.status, 'expired');
  assert.equal(receiptView(null, true).cards[3]?.status, 'expired');
  const view = receiptView(null);
  assert.equal(view.cards[3]?.status, 'ready');
  assert.deepEqual(view.deadlinesMs, []);
  assert.match(render(view), /No recorded expiry/);
});

test('degrades cards independently and always keeps all four visible without aggregate readiness', () => {
  const project = requireFunction('projectEmergencyReadiness');
  const render = requireFunction('renderEmergencyReadiness');
  const view = project(snapshot(NOW - 30 * 60 * 60_000), {
    placeLabel: 'Home <script>window.pwned=true</script>',
    receipt: null,
  }, { now: NOW });
  const html = render(view);

  assert.equal(view.cards.length, 4);
  assert.equal(view.cards[0]?.status, 'degraded');
  assert.equal(view.cards[3]?.status, 'unavailable');
  assert.equal((html.match(/data-readiness-card=/g) ?? []).length, 4);
  assert.match(html, /<section[^>]+aria-labelledby=/);
  assert.equal((html.match(/<h3/g) ?? []).length, 4);
  assert.equal((html.match(/<dl/g) ?? []).length, 4);
  assert.ok((html.match(/<time/g) ?? []).length >= 3);
  assert.equal((html.match(/No independent expiry/g) ?? []).length, 2);
  assert.match(html, /Home &lt;script&gt;window\.pwned=true&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /Emergency Pack ready|combined score|overall readiness|aggregate/i);
  assert.match(html, /aria-live="polite"/);
});

test('empty restored state still renders four truthful unavailable cards', () => {
  const project = requireFunction('projectEmergencyReadiness');
  const render = requireFunction('renderEmergencyReadiness');
  const view = project(null, null, { now: NOW });

  assert.equal(view.cards.length, 4);
  assert.ok(view.cards.every((card) => card.status === 'unavailable'));
  assert.equal((render(view).match(/data-readiness-card=/g) ?? []).length, 4);
});

test('Emergency Pack artifacts expose each receipt evidence age instead of commit time', () => {
  const project = requireFunction('projectEmergencyReadiness');
  const evidenceTimes = [NOW - 5 * 60_000, NOW - 45 * 60_000];
  const view = project(snapshot(), null, {
    now: NOW,
    emergencyPack: {
      places: [{ id: 'home', name: 'Home' }],
      selectedPlaceId: 'home',
      readiness: {
        status: 'partial',
        packId: 'pack-1',
        requiredKinds: ['lifelines', 'alerts'],
        optionalKinds: [],
        receipts: ['lifelines', 'alerts'].map((kind, index) => ({
          kind,
          capturedAt: new Date(evidenceTimes[index]!).toISOString(),
          expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
          semanticState: 'verified',
          summary: `${kind} captured`,
        })),
        missingKinds: [],
        expiredKinds: [],
      },
      contactConsent: true,
      captureState: { status: 'idle', completed: 0, total: 2, message: '' },
    },
  });

  assert.deepEqual(
    view.pack?.artifacts.map(({ kind, capturedAtMs }) => ({ kind, capturedAtMs })),
    [
      { kind: 'lifelines', capturedAtMs: evidenceTimes[0] },
      { kind: 'alerts', capturedAtMs: evidenceTimes[1] },
    ],
  );
});

test('deadline scheduler chooses the nearest expiry, bounds long waits, and ignores stale generations', () => {
  const Scheduler = requireFunction('EmergencyReadinessDeadlineScheduler');
  let now = NOW;
  let fired = 0;
  let nextHandle = 1;
  const callbacks = new Map<number, () => void>();
  const delays: number[] = [];
  const cleared: number[] = [];
  const scheduler = new Scheduler({
    now: () => now,
    setTimer: (callback, delayMs) => {
      const handle = nextHandle++;
      callbacks.set(handle, callback);
      delays.push(delayMs);
      return handle as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => {
      const id = handle as unknown as number;
      cleared.push(id);
      callbacks.delete(id);
    },
    onDeadline: () => { fired += 1; },
  });

  scheduler.track([NOW + 2 * MAX_LIFELINE_EXPIRY_TIMER_DELAY_MS, NOW + 1_000]);
  assert.equal(delays.at(-1), 1_000, 'nearest future deadline should win');
  const staleCallback = callbacks.get(1);
  assert.ok(staleCallback);

  scheduler.track([NOW + 2 * MAX_LIFELINE_EXPIRY_TIMER_DELAY_MS]);
  assert.ok(cleared.includes(1));
  assert.equal(delays.at(-1), MAX_LIFELINE_EXPIRY_TIMER_DELAY_MS, 'long waits should be chunked');
  staleCallback();
  assert.equal(fired, 0, 'replaced generation must not fire');

  now += 2 * MAX_LIFELINE_EXPIRY_TIMER_DELAY_MS;
  callbacks.get(2)?.();
  assert.equal(fired, 1);
  scheduler.destroy();
  assert.ok(cleared.length >= 1, 'destroy should clear any owned timeout');
});

function deadlineFixture(onDeadline = () => {}) {
  const Scheduler = requireFunction('EmergencyReadinessDeadlineScheduler');
  const clock = { now: NOW, nextRead: 0 };
  const timers = new Map<ReturnType<typeof setTimeout>, { callback: () => void; delay: number }>();
  const calls: number[] = [];
  let nextId = 0;
  const scheduler = new Scheduler({
    now: () => {
      const time = clock.now;
      clock.now += clock.nextRead;
      clock.nextRead = 0;
      return time;
    },
    setTimer: (callback, delay) => {
      const handle = ++nextId as unknown as ReturnType<typeof setTimeout>;
      timers.set(handle, { callback, delay });
      return handle;
    },
    clearTimer: handle => { timers.delete(handle); },
    onDeadline: () => { calls.push(clock.now); onDeadline(); },
  });
  function fire() {
    assert.equal(timers.size, 1);
    const [handle, timer] = [...timers][0]!;
    timers.delete(handle);
    timer.callback();
  }
  const delays = () => [...timers.values()].map(timer => timer.delay);
  return { scheduler, clock, calls, timers, fire, delays };
}

test('a receipt that expires between projection and tracking schedules one asynchronous repaint', () => {
  const { scheduler, clock, calls, fire, delays } = deadlineFixture();
  const expiry = new Date(NOW + 1);
  const view = receiptView(expiry);
  assert.deepEqual(view.deadlinesMs, [NOW + 1]);
  clock.now += 2;
  scheduler.track(view.deadlinesMs);
  assert.deepEqual(calls, []);
  assert.deepEqual(delays(), [0]);
  fire();
  assert.deepEqual(calls, [NOW + 2]);
  assert.deepEqual(delays(), []);
  assert.equal(receiptView(expiry, false, clock.now).cards[3]?.status, 'expired');
});

test('an early wake keeps its deadline when the clock crosses it during rearming', () => {
  const { scheduler, clock, calls, fire, delays } = deadlineFixture();
  scheduler.track([NOW + 450]);
  clock.now += 449;
  clock.nextRead = 1;
  fire();
  assert.deepEqual(calls, []);
  assert.deepEqual(delays(), [0]);
  fire();
  assert.deepEqual(calls, [NOW + 450]);
  assert.deepEqual(delays(), []);
});

test('a late wake repaints once for all due deadlines and retains the next one', () => {
  const { scheduler, clock, calls, fire, delays } = deadlineFixture();
  scheduler.track([NOW + 600, NOW + 450, NOW + 400, NOW + 450]);
  clock.now += 500;
  fire();
  assert.deepEqual(calls, [NOW + 500]);
  assert.deepEqual(delays(), [100]);
  clock.now += 100;
  fire();
  assert.deepEqual(calls, [NOW + 500, NOW + 600]);
  assert.deepEqual(delays(), []);
});

test('a failed repaint does not strand a deadline crossed while rendering', () => {
  const { scheduler, clock, calls, fire, delays } = deadlineFixture(() => {
    if (clock.now === NOW + 450) {
      clock.now++;
      throw new Error('render failed');
    }
  });
  scheduler.track([NOW + 450, NOW + 451]);
  clock.now += 450;
  assert.throws(fire, /render failed/);
  assert.deepEqual(delays(), [0]);
  fire();
  assert.deepEqual(calls, [NOW + 450, NOW + 451]);
  assert.deepEqual(delays(), []);
});

test('reentrant tracking replaces the old schedule and destroy silences a queued callback', () => {
  const { scheduler, clock, calls, timers, fire, delays } = deadlineFixture(() => scheduler.track([NOW + 800]));
  scheduler.track([NOW + 450, NOW + 500]);
  clock.now += 450;
  fire();
  assert.deepEqual(calls, [NOW + 450]);
  assert.deepEqual(delays(), [350]);
  const queued = [...timers.values()][0]!.callback;
  scheduler.destroy();
  assert.deepEqual(delays(), []);
  clock.now += 350;
  queued();
  scheduler.track([NOW + 900]);
  assert.deepEqual(calls, [NOW + 450]);
  assert.deepEqual(delays(), []);
});
