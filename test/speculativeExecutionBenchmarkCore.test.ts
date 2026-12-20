import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modelSpeculativeLatency,
  summarizeSpeculativeLatency,
} from '../bench/speculativeExecutionBenchmarkCore.mjs';

test('speculative latency model exposes bounded critical-path overlap', () => {
  const row = modelSpeculativeLatency({
    prefixMs: 20,
    authorizationMs: 120,
    eodaMs: 80,
    shadowMs: 90,
    liveExecutionMs: 100,
    commitMs: 8,
    maxReadyMs: 500,
    reservationMs: 4,
    recheckMs: 6,
    liveCommitBoundary: true,
  });
  assert.equal(row.mode, 'committed');
  assert.equal(row.serialCriticalPathMs, 320);
  assert.equal(row.overlappedCriticalPathMs, 238);
  assert.equal(row.gateMs, 204);
  assert.equal(row.shadowWaitMs, 0);
  assert.equal(row.savedMs, 82);
  assert.equal(row.speedup, 320 / 238);
});

test('speculative latency model bounds a slow branch and falls back', () => {
  const row = modelSpeculativeLatency({
    authorizationMs: 120,
    eodaMs: 20,
    shadowMs: 250,
    liveExecutionMs: 100,
    commitMs: 8,
    maxReadyMs: 200,
    liveCommitBoundary: true,
  });
  assert.equal(row.mode, 'timeout-fallback');
  assert.equal(row.shadowWaitMs, 60);
  assert.equal(row.overlappedCriticalPathMs, 300);
  assert.equal(row.savedMs, -60);
});

test('an expired gate consumes the entire default budget even when a shadow result was already available', () => {
  const row = modelSpeculativeLatency({
    authorizationMs: 400, eodaMs: 100, shadowMs: 1, liveExecutionMs: 25, liveCommitBoundary: true,
  });
  assert.equal(row.mode, 'timeout-fallback');
  assert.equal(row.maxReadyMs, 500);
  assert.equal(row.shadowWaitMs, 0);
  assert.equal(row.savedMs, 0);
});

test('speculative latency model makes an unasserted boundary latency-neutral', () => {
  const row = modelSpeculativeLatency({
    prefixMs: 20,
    authorizationMs: 120,
    eodaMs: 80,
    shadowMs: 1,
    liveExecutionMs: 100,
    commitMs: 1,
    liveCommitBoundary: false,
  });
  assert.equal(row.mode, 'disabled');
  assert.equal(row.savedMs, 0);
  assert.equal(row.overlappedCriticalPathMs, row.serialCriticalPathMs);
});

test('speculative latency summary reports committed, timeout and disabled rows', () => {
  const summary = summarizeSpeculativeLatency([
    { authorizationMs: 100, eodaMs: 50, shadowMs: 40, liveExecutionMs: 80, commitMs: 5, liveCommitBoundary: true },
    { authorizationMs: 100, eodaMs: 50, shadowMs: 6000, liveExecutionMs: 80, commitMs: 5, maxReadyMs: 5000, liveCommitBoundary: true },
    { authorizationMs: 100, eodaMs: 50, shadowMs: 40, liveExecutionMs: 80, commitMs: 5, liveCommitBoundary: false },
  ]);
  assert.deepEqual(summary, {
    observations: 3,
    committed: 1,
    timeouts: 1,
    budgetMisses: 0,
    disabled: 1,
    meanSerialCriticalPathMs: 230,
    meanOverlappedCriticalPathMs: (155 + 5080 + 230) / 3,
    meanSavedMs: (75 - 4850 + 0) / 3,
    meanSpeedup: (230 / 155 + 230 / 5080 + 1) / 3,
  });
});

test('speculative latency model rejects malformed or unsafe durations', () => {
  assert.throws(() => modelSpeculativeLatency({ authorizationMs: -1 }), /authorizationMs/);
  assert.throws(() => modelSpeculativeLatency({ shadowMs: 1, maxReadyMs: 0 }), /maxReadyMs/);
  assert.throws(() => modelSpeculativeLatency({ shadowMs: Number.NaN }), /shadowMs/);
});

test('a post-gate wait cap limits fallback cost without penalizing fully overlapped work', () => {
  const base = { authorizationMs: 20, eodaMs: 10, reservationMs: 2, liveExecutionMs: 50, commitMs: 2,
    recheckMs: 3, liveCommitBoundary: true, maxReadyMs: 80 };
  for (const maxExposedWaitMs of [0, 4, 15]) {
    const slow = modelSpeculativeLatency({ ...base, shadowMs: 100, maxExposedWaitMs });
    assert.equal(slow.mode, 'budget-fallback');
    assert.equal(slow.savedMs, -(2 + 3 + maxExposedWaitMs));
    const ready = modelSpeculativeLatency({ ...base, shadowMs: 25, maxExposedWaitMs });
    assert.equal(ready.mode, 'committed');
    assert.equal(ready.savedMs, 43);
  }
});
