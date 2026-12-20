import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runBehaviorBestOfN } = require('../dist/autonomy/behaviorBestOfN.js');

function result(index = 0) {
  return {
    phase: index % 2 ? 'aborted' : 'achieved', steps: 1, durationMs: 10,
    trajectory: [{
      stepIndex: 0,
      action: {
        kind: 'click', target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
        rationale: 'fixture', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
        payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
      },
      outcome: index % 2 ? 'no_effect' : 'progress', snapshotDhash: index % 2 ? 'a'.repeat(64) : 'b'.repeat(64),
      at: 100, physicalDispatches: 1, note: 'TOP-SECRET',
    }],
    summary: 'SECRET-SUMMARY', escalated: false,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    goal: 'SECRET-GOAL', successCriteria: ['text:saved'], rollouts: 3,
    runner: { run: async () => ({ result: result(), finalState: { status: 'pass', evidence: 'SECRET-EVIDENCE' } }) },
    judge: {
      judge: () => ({
        version: 1, winnerId: 'rollout-1', confidence: 0.8,
        scores: [{ id: 'rollout-1', score: 0.9 }, { id: 'rollout-2', score: 0.5 }, { id: 'rollout-3', score: 0.4 }],
        reasonCodes: ['better-final-state'],
      }),
    },
    ...overrides,
  };
}

test('dist behavior best-of-n: serial default and secret-safe relative preference', async () => {
  const out = await runBehaviorBestOfN(request());
  assert.ok(out);
  assert.equal(out.isolation, 'serial-live');
  assert.equal(out.completedCount, 3);
  assert.equal(out.judgment.winnerId, 'rollout-1');
  assert.equal(out.successDeclared, false);
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET|APR-SECRET|SECRET-GOAL|SECRET-SUMMARY|SECRET-EVIDENCE/);
});

test('dist behavior best-of-n: isolation gate and failures fail closed', async () => {
  let calls = 0;
  const runner = { run: async () => { calls++; return { result: result() }; } };
  assert.equal(await runBehaviorBestOfN(request({ runner, concurrency: 2 })), null);
  assert.equal(calls, 0);
  const timeout = await runBehaviorBestOfN(request({ rollouts: 2, timeoutMs: 5, runner: { run: () => new Promise(() => {}) } }));
  assert.ok(timeout);
  assert.deepEqual(timeout.failures.map((item: { code: string }) => item.code), ['timeout', 'timeout']);
  assert.equal(timeout.judgment, null);
});
