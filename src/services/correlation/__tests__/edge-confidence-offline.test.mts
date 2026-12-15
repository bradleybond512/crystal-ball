import assert from 'node:assert/strict';
import { test } from 'node:test';
import { _resetTunedParamsForTests, getTunedParam } from '../../algorithms/tunable-params-store';
import * as kernel from '../edge-confidence';
import type { EdgeConfidenceInput } from '../edge-confidence';

const positive: EdgeConfidenceInput = {
  gapMs: 420_000, timeWindowMs: 3_600_000, distanceKm: 250, sharedEntityCount: 1,
};
const negative: EdgeConfidenceInput = {
  gapMs: 180_000, timeWindowMs: 3_600_000, distanceKm: 375, sharedEntityCount: 0,
};
const threshold = 0.5;

function offline(input: EdgeConfidenceInput, decayKm: number) {
  assert.equal(typeof kernel.evaluateEdgeConfidenceOffline, 'function', 'offline evaluator is available');
  return kernel.evaluateEdgeConfidenceOffline(input, decayKm);
}

test('spatial fixture rejects the short decay that misses the positive pair', () => {
  const scores = [offline(positive, 300).value, offline(negative, 300).value];
  assert.deepEqual(scores, [0.4891, 0.4665]);
  assert.ok(scores[0]! < threshold, 'misses the positive');
  assert.ok(scores[1]! < threshold, 'does not admit the negative');
});

test('spatial fixture rejects the long decay that admits the negative pair', () => {
  const scores = [offline(positive, 600).value, offline(negative, 600).value];
  assert.deepEqual(scores, [0.6724, 0.5207]);
  assert.ok(scores[0]! >= threshold, 'retains the positive');
  assert.ok(scores[1]! >= threshold, 'admits the negative');
});

test('spatial fixture permits both adjacent candidates and the baseline', () => {
  for (const [decayKm, expected] of [[350, 0.5144], [400, 0.5574], [450, 0.5933]] as const) {
    const scores = [offline(positive, decayKm).value, offline(negative, decayKm).value];
    assert.deepEqual(scores, [expected, 0.4665]);
    assert.ok(scores[0]! >= threshold && scores[1]! < threshold);
  }
});

test('offline candidate rejects invalid or out-of-slice decay', () => {
  for (const decay of [299, 601, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => offline(positive, decay), RangeError);
  }
});

test('offline baseline produces byte-identical output for normal, clamped and malformed factors', () => {
  const clamped = {
    ...positive, distanceKm: 5000, sharedEntityCount: 2, baseConfidence: 0.3,
    reliability: -1, regimeFactor: 4,
  };
  const malformed = {
    gapMs: Number.POSITIVE_INFINITY, timeWindowMs: Number.NaN, distanceKm: Number.NaN,
    sharedEntityCount: Number.NaN, reliability: Number.POSITIVE_INFINITY,
    regimeFactor: Number.NEGATIVE_INFINITY, baseConfidence: Number.NaN,
  };
  for (const [input, expected] of [
    [positive, 0.5574], [negative, 0.4665], [clamped, 0.2], [malformed, 1],
  ] as const) {
    const live = kernel.computeEdgeConfidence(input);
    assert.equal(live.value, expected);
    assert.equal(JSON.stringify(offline(input, 400)), JSON.stringify(live));
  }
});

test('a stored non-default candidate and an offline evaluation cannot affect the live entry point', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const baseline = JSON.stringify(kernel.computeEdgeConfidence(negative));
  let storageReads = 0;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem(key: string) {
          assert.equal(key, 'crystalball-tunable-params-v1');
          storageReads++;
          return JSON.stringify({ 'edge-confidence:spatialDecayKm': 600 });
        },
      },
    });
    _resetTunedParamsForTests();
    assert.equal(getTunedParam('edge-confidence', 'spatialDecayKm', 400), 600);
    assert.equal(storageReads, 1, 'non-default candidate really exists in fixture storage');
    _resetTunedParamsForTests();
    assert.equal(offline(negative, 600).value, 0.5207);
    assert.equal(JSON.stringify(kernel.computeEdgeConfidence(negative)), baseline);
    assert.equal(storageReads, 1, 'neither scoring entry point reads tunable storage');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    _resetTunedParamsForTests();
  }
});
