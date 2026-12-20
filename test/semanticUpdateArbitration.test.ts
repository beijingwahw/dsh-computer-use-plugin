import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  SEMANTIC_UPDATE_ARBITRATION_LIMITS,
  arbitrateSemanticUpdateBatch,
  digestSemanticUpdate,
  type SemanticUpdateArbitrationInput,
} from '../src/autonomy/semanticUpdateArbitration.ts';
import type { TaskSemanticUpdate } from '../src/autonomy/semanticUpdates.ts';

const GOAL = 'submit';
const CRITERIA = ['owner:Alice', 'amount:80', 'saved:no'] as const;

function update(overrides: Partial<TaskSemanticUpdate> = {}): TaskSemanticUpdate {
  return {
    id: 'u1',
    source: 'teamchat',
    receivedAt: 1_000,
    goal: GOAL,
    text: 'owner changed',
    amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }],
    ...overrides,
  };
}

function input(updates: readonly unknown[], overrides: Partial<SemanticUpdateArbitrationInput> = {}): SemanticUpdateArbitrationInput {
  return { goal: GOAL, successCriteria: CRITERIA, updates, ...overrides };
}

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

test('semantic update arbitration: ordered dependency chain and multi-constraint invalidation pass deterministically', () => {
  const first = update();
  const second = update({
    id: 'u2',
    text: 'owner changed again',
    amendments: [{ index: 0, from: 'owner:Bob', to: 'owner:Carol' }],
    invalidate: [1, 2],
  });
  const plan = arbitrateSemanticUpdateBatch(input([first, second]));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.apply.map(item => item.id), ['u1', 'u2']);
  assert.deepEqual(plan.acknowledge, []);
  assert.equal(plan.summary.status, 'pass');
  assert.deepEqual(plan.summary.reasonCodes, []);
  assert.equal(plan.summary.counts.received, 2);
  assert.equal(plan.summary.counts.accepted, 2);
  assert.equal(plan.summary.counts.amendments, 2);
  assert.equal(plan.summary.counts.invalidations, 2);
  assert.equal(plan.summary.resultCriteriaDigest, sha256(JSON.stringify(['owner:Carol', 'amount:80', 'saved:no'])));
  assert.deepEqual(arbitrateSemanticUpdateBatch(input([first, second])), plan);
});

test('semantic update arbitration: same-base conflict blocks the whole batch without apply or acknowledge', () => {
  const plan = arbitrateSemanticUpdateBatch(input([
    update(),
    update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] }),
  ]));
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.apply, []);
  assert.deepEqual(plan.acknowledge, []);
  assert.deepEqual(plan.summary.reasonCodes, ['conflicting-base']);
  assert.equal(plan.summary.counts.accepted, 0);
  assert.equal(plan.summary.counts.acknowledged, 0);
  assert.equal(plan.summary.resultCriteriaDigest, null);
  assert.deepEqual(plan.summary.conflicts, [{
    code: 'conflicting-base',
    index: 0,
    updateDigest: digestSemanticUpdate(update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] })),
  }]);
});

test('semantic update arbitration: duplicate id is idempotent only when the full canonical update matches', () => {
  const first = update();
  const exact = arbitrateSemanticUpdateBatch(input([first, { ...first }]));
  assert.equal(exact.ok, true);
  assert.deepEqual(exact.apply, [first]);
  assert.equal(exact.summary.counts.duplicateUpdates, 1);
  const changed = arbitrateSemanticUpdateBatch(input([
    first,
    update({ text: 'different body', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] }),
  ]));
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.summary.reasonCodes, ['duplicate-id-conflict']);
  assert.deepEqual(changed.apply, []);
});

test('semantic update arbitration: seen ids require digest identity and exact redelivery is acknowledged', () => {
  const first = update();
  const exact = arbitrateSemanticUpdateBatch(input([first], {
    seenIds: new Set(['u1']),
    seenUpdates: [first],
  }));
  assert.equal(exact.ok, true);
  assert.deepEqual(exact.apply, []);
  assert.deepEqual(exact.acknowledge, [first]);
  assert.equal(exact.summary.counts.seenUpdates, 1);
  const changed = arbitrateSemanticUpdateBatch(input([update({ text: 'changed after receipt' })], {
    seenIds: new Set(['u1']),
    seenUpdates: [first],
  }));
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.summary.reasonCodes, ['seen-id-conflict']);
  const unverified = arbitrateSemanticUpdateBatch(input([first], { seenIds: new Set(['u1']) }));
  assert.equal(unverified.ok, false);
  assert.deepEqual(unverified.summary.reasonCodes, ['seen-id-unverified']);
});

test('semantic update arbitration: wrong-goal updates are acknowledged without changing criteria', () => {
  const foreign = update({ id: 'foreign', goal: 'other task' });
  const plan = arbitrateSemanticUpdateBatch(input([foreign]));
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.apply, []);
  assert.deepEqual(plan.acknowledge, [foreign]);
  assert.equal(plan.summary.counts.goalMismatchedUpdates, 1);
  assert.equal(plan.summary.resultCriteriaDigest, sha256(JSON.stringify(CRITERIA)));
});

test('semantic update arbitration: malformed updates and invalid indexes fail closed', () => {
  const malformed = arbitrateSemanticUpdateBatch(input([{ id: 'broken' }]));
  assert.equal(malformed.ok, false);
  assert.deepEqual(malformed.summary.reasonCodes, ['invalid-update']);
  assert.deepEqual(malformed.apply, []);
  assert.deepEqual(malformed.acknowledge, []);
  const invalidIndex = arbitrateSemanticUpdateBatch(input([
    update({ amendments: [{ index: 99, from: 'owner:Alice', to: 'owner:Bob' }] }),
  ]));
  assert.equal(invalidIndex.ok, false);
  assert.deepEqual(invalidIndex.summary.reasonCodes, ['invalid-index']);
});

test('semantic update arbitration: out-of-order dependency is distinguished from a stale base', () => {
  const dependent = update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Bob', to: 'owner:Carol' }] });
  const base = update();
  const plan = arbitrateSemanticUpdateBatch(input([dependent, base]));
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.summary.reasonCodes, ['dependency-order']);
  const stale = arbitrateSemanticUpdateBatch(input([
    update({ amendments: [{ index: 0, from: 'owner:Dave', to: 'owner:Carol' }] }),
  ]));
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.summary.reasonCodes, ['stale-base']);
});

test('semantic update arbitration: hard bounds reject oversized batches, criteria and operation sets', () => {
  const batch = arbitrateSemanticUpdateBatch(input(Array.from({ length: SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxBatch + 1 }, (_, index) =>
    update({ id: `u-${index}` }))));
  assert.equal(batch.ok, false);
  assert.ok(batch.summary.reasonCodes.includes('batch-limit-exceeded'));
  const criteria = arbitrateSemanticUpdateBatch(input([], {
    successCriteria: Array.from({ length: SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxCriteria + 1 }, (_, index) => `c:${index}`),
  }));
  assert.equal(criteria.ok, false);
  assert.ok(criteria.summary.reasonCodes.includes('criteria-limit-exceeded'));
  const operations = arbitrateSemanticUpdateBatch(input([
    update({
      amendments: Array.from({ length: SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxAmendmentsPerUpdate + 1 }, (_, index) => ({
        index, from: CRITERIA[index] ?? `c:${index}`, to: `n:${index}`,
      })),
    }),
  ]));
  assert.equal(operations.ok, false);
  assert.ok(operations.summary.reasonCodes.includes('amendment-limit-exceeded'));
});

test('semantic update arbitration: reports are secret-safe and digest-bound', () => {
  const secret = 'SECRET-TEXT-NOT-FOR-REPORT';
  const plan = arbitrateSemanticUpdateBatch(input([update({ text: secret, source: 'private-source' })]));
  const encoded = JSON.stringify(plan.summary);
  assert.equal(encoded.includes(secret), false);
  assert.equal(encoded.includes('private-source'), false);
  assert.equal(encoded.includes(GOAL), false);
  assert.equal(encoded.includes('owner:Alice'), false);
  assert.match(plan.summary.batchDigest, /^[a-f0-9]{64}$/);
  assert.match(plan.summary.criteriaDigest, /^[a-f0-9]{64}$/);
  assert.match(plan.summary.resultCriteriaDigest!, /^[a-f0-9]{64}$/);
});
