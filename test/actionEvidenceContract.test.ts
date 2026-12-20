import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalDigest, textDigest } from '../src/contentDigest.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { recordActionEvidence } from '../src/autonomy/evidenceGraphAdapters.ts';
import { CommitContractLedger, type CommitReceipt } from '../src/autonomy/commitContracts.ts';
import { CommitContractRuntime } from '../src/autonomy/commitContractRuntime.ts';
import type { ExecOutcome, RuntimePolicyAction } from '../src/autonomy/runtime.types.ts';
import {
  buildActionEvidenceContract as build, verifyActionEvidenceContract as verify,
  type ActionEvidenceContractContext,
} from '../src/autonomy/actionEvidenceContract.ts';

const action: RuntimePolicyAction = {
  kind: 'click', target: { label: 'SECRET-TARGET',
    bbox: { x0: 10, y0: 10, x1: 30, y1: 30 }, center: { x: 20, y: 20 } },
  payload: { text: 'SECRET-PAYLOAD' }, rationale: 'review', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
};
const before = 'a'.repeat(64);
const after = 'b'.repeat(64);
const sessionDigest = textDigest('SECRET-SESSION');
const surface = 'SECRET-SURFACE';
const context = { sessionDigest, surface, at: 105, permission: 'allowed', stageId: 'SECRET-STAGE' } as const;
const observations = { beforeEvidenceId: before, afterEvidenceId: after, beforeAt: 100, afterAt: 104 };

async function execute(input: RuntimePolicyAction = action): Promise<ExecOutcome & { commitEvidence: CommitReceipt }> {
  let clock = 100;
  const runtime = new CommitContractRuntime({
    ledger: new CommitContractLedger({ now: () => clock }), sessionDigest, now: () => clock, snapshotDhash: () => null,
    registry: { resolve: ({ action }) => ({
      version: 1, id: 'secret-contract', action, issuedAt: 90, expiresAt: 200,
      maxUses: 1, maxPhysicalDispatches: 1, expectedPreconditionRevision: before, maxPreconditionAgeMs: 20,
      preconditions: [{ id: 'ready', channel: 'uia', kind: 'revision-equals', expectedRevision: before, required: true }],
      postconditions: [{ id: 'changed', channel: 'uia', kind: 'changed', required: true }],
      readbackChannels: ['uia'], maxReadbackAgeMs: 20, evidenceRefs: [],
    }) },
    observer: { observe: ({ phase }) => ({
      surface, sessionDigest, observations: [{ channel: 'uia', surface, sessionDigest, available: true,
        revision: phase === 'precondition' ? before : after, observedAt: clock, stateDigest: 'c'.repeat(64), evidenceRefs: [] }],
    }) },
  });
  await runtime.prepare(input, surface);
  clock = 102;
  runtime.markDispatchAttempted();
  runtime.markDispatched();
  clock = 104;
  const result = await runtime.settle({ outcome: 'progress' }, 1);
  assert.ok(result.commitEvidence);
  assert.equal(result.commitEvidence.status, 'verified');
  return { ...result, commitEvidence: result.commitEvidence };
}

function rehash<T extends { digest: string }>(value: T): T {
  const { digest: _, ...data } = value;
  return { ...value, digest: canonicalDigest(data) };
}

test('evidence binds real commit receipts to click, type, drag and hotkey including session and surface', async () => {
  for (const kind of ['click', 'type', 'drag', 'hotkey'] as const) {
    const input: RuntimePolicyAction = { ...action, kind };
    const result = await execute(input);
    const contract = build(input, result, context);
    assert.equal(contract.status, 'verified');
    assert.equal(contract.receipt.commitDigest, result.commitEvidence.digest);
    assert.equal(contract.receipt.accepted, true);
    assert.equal(contract.freshness.stale, false);
    assert.deepEqual(contract, build(input, result, { ...context, ...observations }));
    assert.equal(verify(contract, result), true);
    assert.equal(verify(JSON.parse(JSON.stringify(contract))), true);
    assert.ok(Object.isFrozen(contract));
    for (const item of Object.values(contract)) if (item && typeof item === 'object') assert.ok(Object.isFrozen(item));
    assert.doesNotMatch(JSON.stringify(contract), /secret/i);
    assert.equal(build({ ...input, payload: {} }, result, context).status, 'unknown');
    assert.equal(build({ ...input, target: undefined }, result, context).status, 'unknown');
    assert.equal(verify(contract, { ...result, commitEvidence: undefined }), false);
  }
});

test('pixel change or a mismatched, missing, stale or unapproved write cannot verify', async () => {
  const result = await execute();
  const frames = { ...context, beforeEvidenceId: 'old', afterEvidenceId: 'new', beforeAt: 100, afterAt: 104 };
  assert.equal(build(action, { outcome: 'progress', physicalDispatches: 1 }, frames).status, 'unknown');
  const overrides: Partial<ActionEvidenceContractContext>[] = [
    { surface: 'other' }, { sessionDigest: undefined }, { sessionDigest: textDigest('other') },
    { permission: undefined }, { permission: 'denied' }, { at: 102 }, { at: -1 },
    { beforeEvidenceId: before }, { ...observations, beforeAt: undefined }, { ...observations, afterAt: undefined },
    { ...observations, beforeAt: 99 }, { ...observations, afterAt: 103 }, { ...observations, afterAt: 106 },
    { ...observations, beforeAt: 104 }, { ...observations, beforeAt: 105 }, { ...observations, beforeEvidenceId: after },
    { ...observations, afterEvidenceId: before }, frames,
  ];
  for (const override of overrides) {
    const actual = build(action, result, { ...context, ...override });
    assert.equal(actual.status, 'unknown', JSON.stringify(override));
    assert.equal(actual.postcondition.status, 'unknown');
    assert.equal(verify(actual, result), true);
  }
  const badDispatches: Partial<ExecOutcome>[] = [
    { physicalDispatches: 0 }, { physicalDispatches: undefined }, { physicalDispatches: 2 }, { physicalDispatches: NaN },
    { speculativeCommit: 'unknown' }, { browserFormCommit: 'unknown' }, { dispatchFreshness: 'stale' },
    { outcome: 'no_effect' }, { outcome: 'error' }, { decisionEvidence: { status: 'deny' } as ExecOutcome['decisionEvidence'] },
    { mcpEvidence: { transportStatus: 'unknown' } as ExecOutcome['mcpEvidence'] },
    { cliEvidence: { transportStatus: 'unknown' } as ExecOutcome['cliEvidence'] },
  ];
  for (const fields of badDispatches) {
    const bad = { ...result, ...fields };
    const actual = build(action, bad, context);
    assert.equal(actual.status, 'unknown', JSON.stringify(fields));
    assert.equal(verify(actual, bad), true);
    assert.equal(verify(build(action, result, context), bad), false);
  }
  assert.equal(build(action, { ...result, outcome: 'regress' }, context).status, 'failed');
});

test('a rehashed commit with missing or contradictory readback stays unverified', async () => {
  const result = await execute();
  const changes: Partial<CommitReceipt>[] = [
    { readbackRevisions: [] }, { readbackRevisions: [{ channel: 'uia', revision: before }] },
    { readbackRevisions: [{ channel: 'uia', revision: after }, { channel: 'gui', revision: before }] },
    { preconditionRevision: null }, { startedAt: 104 }, { settledAt: 106 }, { boundaryCrossed: false },
    { status: 'unverified', reasonCode: 'dispatch-unknown' }, { actionDigest: before },
  ];
  for (const changeset of changes) {
    const commitEvidence = rehash({ ...result.commitEvidence, ...changeset });
    const actual = build(action, { ...result, commitEvidence }, context);
    assert.equal(actual.status, 'unknown', JSON.stringify(changeset));
    assert.equal(actual.receipt.commitDigest, null);
  }
  const tampered = { ...result.commitEvidence, digest: before };
  assert.equal(build(action, { ...result, commitEvidence: tampered }, context).status, 'unknown');
});

test('closed schema and derived fields reject rehashed verdicts and nested data in graph projection', async () => {
  const result = await execute();
  const c = build(action, result, context);
  const graph = new EvidenceGraph();
  const project = (data: unknown) => recordActionEvidence(graph, action, {
    ...result, actionEvidenceContract: data as typeof c,
    verification: { extra: 'SECRET-RAW', degraded: ['roi', 'SECRET-RAW'] } as unknown as ExecOutcome['verification'],
  })?.outcome.value.actionEvidenceContract;
  assert.deepEqual(project(c), c);
  const bad = [
    { status: 'failed' }, { permission: 'denied' }, { actionId: before }, { actionDigest: before },
    { precondition: { ...c.precondition, status: 'unknown' } },
    { postcondition: { ...c.postcondition, observedAt: 100 } },
    { freshness: { ...c.freshness, stale: true } }, { receipt: { ...c.receipt, accepted: false } },
    { receipt: { ...c.receipt, physicalDispatches: 0 } }, { receipt: { ...c.receipt, commitDigest: null } },
    { target: { ...c.target, kind: 'SECRET-RAW' } },
    { extra: 'SECRET-RAW' },
    ...[c.target, c.receipt, c.precondition, c.postcondition, c.freshness].map((v, i) =>
      ({ [['target', 'receipt', 'precondition', 'postcondition', 'freshness'][i]]: { ...v, extra: 'SECRET-RAW' } })),
  ];
  for (const changeset of bad) {
    const forged = rehash({ ...c, ...changeset });
    assert.equal(verify(forged), false, JSON.stringify(changeset));
    assert.equal(project(forged), null);
  }
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /SECRET-RAW|SECRET-PAYLOAD|secret-contract/i);
  assert.equal(verify({ ...c, get target() { throw Error('boom'); } }), false);
  assert.equal(verify(null), false);
});
