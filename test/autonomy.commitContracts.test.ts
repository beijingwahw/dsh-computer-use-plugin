import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import {
  CommitContractLedger,
  verifyCommitContractSnapshot,
  type CommitActionIdentity,
  type CommitContractInput,
  type CommitContractSnapshot,
  type CommitObservationSet,
  type CommitStateObservation,
} from '../src/autonomy/commitContracts.ts';

const SESSION = 'a'.repeat(64);
const SURFACE = 'host:0';
const REVISION = 'b'.repeat(64);
const STATE_DIGEST = 'c'.repeat(64);
const NEXT_REVISION = 'd'.repeat(64);
const NEXT_STATE_DIGEST = 'e'.repeat(64);
const TARGET_DIGEST = 'f'.repeat(64);

function action(overrides: Partial<CommitActionIdentity> = {}): CommitActionIdentity {
  return {
    kind: 'click',
    targetDigest: TARGET_DIGEST,
    payloadDigest: null,
    surface: SURFACE,
    sessionDigest: SESSION,
    ...overrides,
  };
}

function contract(overrides: Partial<CommitContractInput> = {}): CommitContractInput {
  return {
    version: 1,
    id: 'save-file',
    action: action(),
    issuedAt: 100,
    expiresAt: 1_000,
    maxUses: 1,
    maxPhysicalDispatches: 1,
    expectedPreconditionRevision: REVISION,
    maxPreconditionAgeMs: 100,
    preconditions: [{ id: 'ready', channel: 'file', kind: 'revision-equals', expectedRevision: REVISION, required: true }],
    postconditions: [{ id: 'saved', channel: 'file', kind: 'changed', required: true }],
    readbackChannels: ['file'],
    maxReadbackAgeMs: 100,
    evidenceRefs: [],
    ...overrides,
  };
}

function observation(overrides: Partial<CommitStateObservation> = {}): CommitStateObservation {
  return {
    channel: 'file',
    surface: SURFACE,
    sessionDigest: SESSION,
    revision: REVISION,
    stateDigest: STATE_DIGEST,
    observedAt: 100,
    available: true,
    evidenceRefs: [],
    ...overrides,
  };
}

function observations(rows: CommitStateObservation[] = [observation()]): CommitObservationSet {
  return { sessionDigest: SESSION, surface: SURFACE, observations: rows };
}

function prepare(ledger: CommitContractLedger, input = observations(), now = 100) {
  return ledger.prepare({ contractId: 'save-file', action: action(), observations: input, now });
}

function verifiedLedger(): { ledger: CommitContractLedger; commitId: string } {
  const ledger = new CommitContractLedger({ now: () => 100 });
  assert.equal(ledger.register(contract()).ok, true);
  const prepared = prepare(ledger);
  assert.equal(prepared.allowed, true);
  assert.ok(prepared.commitId);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 110 }).ok, true);
  const receipt = ledger.settle({
    commitId: prepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, stateDigest: NEXT_STATE_DIGEST, observedAt: 120 })]),
    executorOutcome: 'progress',
    physicalDispatches: 1,
    now: 120,
  });
  assert.equal(receipt?.status, 'verified');
  return { ledger, commitId: prepared.commitId };
}

function reseal(snapshot: CommitContractSnapshot): CommitContractSnapshot {
  const { digest: _digest, ...base } = snapshot;
  return { ...snapshot, digest: createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex') };
}

test('commit contracts: registration validates, computes digest, and is idempotent', () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  const first = ledger.register(contract());
  assert.equal(first.ok, true);
  assert.match(first.digest ?? '', /^[0-9a-f]{64}$/);
  assert.deepEqual(ledger.register(contract()), first);
  assert.equal(ledger.register(contract({ expiresAt: 1_001 })).reason, 'duplicate-contract');
  assert.equal(ledger.register({ ...contract({ id: 'bad' }), secret: 'SECRET' } as CommitContractInput).reason, 'invalid-contract');
  assert.equal(ledger.register(contract({
    id: 'bad-condition',
    preconditions: [{ id: 'exists', channel: 'file', kind: 'exists', required: true }],
  })).ok, true);
});

test('commit contracts: deterministic, secret-safe, verifiable, and defensive snapshots', () => {
  const first = verifiedLedger();
  const second = verifiedLedger();
  const snapshot = first.ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(verifyCommitContractSnapshot(snapshot), true);
  assert.deepEqual(snapshot, second.ledger.snapshot());
  assert.equal(snapshot.authority, 'observation-and-planning-only');
  assert.equal(snapshot.summary.verified, 1);
  assert.equal(snapshot.commits[0]?.boundaryCrossed, true);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET|host:0/);
  snapshot.contracts[0]!.digest = '0'.repeat(64);
  assert.notEqual(first.ledger.snapshot()?.contracts[0]?.digest, '0'.repeat(64));
});

test('commit contracts: precondition revision, freshness, missing channel, and binding failures deny dispatch', () => {
  const cases: Array<{ input: CommitObservationSet; now?: number; reason: string }> = [
    { input: observations([observation({ revision: NEXT_REVISION })]), reason: 'state-revision-mismatch' },
    { input: observations([observation({ observedAt: 0 })]), now: 200, reason: 'precondition-stale' },
    { input: observations([observation({ channel: 'gui' })]), reason: 'precondition-missing' },
    { input: observations([observation({ available: false, revision: '', stateDigest: '' })]), reason: 'precondition-missing' },
    { input: { ...observations(), sessionDigest: '0'.repeat(64), observations: [observation({ sessionDigest: '0'.repeat(64) })] }, reason: 'session-mismatch' },
    { input: { ...observations(), surface: 'host:1', observations: [observation({ surface: 'host:1' })] }, reason: 'surface-mismatch' },
  ];
  for (const item of cases) {
    const ledger = new CommitContractLedger({ now: () => 100 });
    ledger.register(contract());
    const prepared = prepare(ledger, item.input, item.now ?? 100);
    assert.equal(prepared.allowed, false);
    assert.equal(prepared.reasonCode, item.reason);
    assert.equal(prepared.commitId, null);
    assert.equal(ledger.snapshot()?.commits.length, 0);
  }
});

test('commit contracts: action, surface, session, expiry, and replay are fail-closed', () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  ledger.register(contract());
  assert.equal(ledger.prepare({ contractId: 'save-file', action: action({ kind: 'type' }), observations: observations(), now: 100 }).reasonCode, 'action-mismatch');
  assert.equal(ledger.prepare({ contractId: 'save-file', action: action({ surface: 'host:1' }), observations: observations(), now: 100 }).reasonCode, 'surface-mismatch');
  assert.equal(ledger.prepare({ contractId: 'save-file', action: action({ sessionDigest: '0'.repeat(64) }), observations: observations(), now: 100 }).reasonCode, 'session-mismatch');
  const expiring = new CommitContractLedger({ now: () => 100 });
  expiring.register(contract());
  assert.equal(prepare(expiring, observations(), 1_000).reasonCode, 'contract-expired');
  assert.equal(prepare(expiring, observations(), 900).reasonCode, 'contract-expired');
  const allowed = prepare(ledger);
  assert.equal(allowed.allowed, true);
  const replay = prepare(ledger);
  assert.equal(replay.allowed, false);
  assert.equal(replay.reasonCode, 'contract-replay');
  assert.equal(replay.receipt?.status, 'replayed');
});

test('commit contracts: independent read-back verifies changed state and preserves dispatch facts', () => {
  const { ledger, commitId } = verifiedLedger();
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  const receipt = snapshot.receipts[0]!;
  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.reasonCode, 'verified');
  assert.equal(receipt.physicalDispatches, 1);
  assert.equal(receipt.boundaryCrossed, true);
  assert.equal(receipt.preconditionRevision, REVISION);
  assert.deepEqual(receipt.readbackRevisions, [{ channel: 'file', revision: NEXT_REVISION }]);
  assert.equal(snapshot.commits.find(row => row.commitId === commitId)?.status, 'verified');
  assert.equal(ledger.settle({
    commitId,
    observations: observations([observation({ revision: NEXT_REVISION, stateDigest: NEXT_STATE_DIGEST, observedAt: 121 })]),
    executorOutcome: 'progress',
    physicalDispatches: 1,
    now: 121,
  })?.digest, receipt.digest);
});

test('commit contracts: unavailable, stale, missing, disagreeing, and unchanged read-back never verify', () => {
  const cases: Array<{ rows: CommitStateObservation[]; reason: string; status: string }> = [
    { rows: [observation({ available: false, revision: '', stateDigest: '' })], reason: 'readback-unavailable', status: 'unverified' },
    { rows: [observation({ revision: NEXT_REVISION, observedAt: 0 })], reason: 'readback-stale', status: 'unverified' },
    { rows: [observation({ channel: 'gui', revision: NEXT_REVISION })], reason: 'readback-channel-missing', status: 'failed' },
    { rows: [observation({ revision: REVISION, stateDigest: STATE_DIGEST, observedAt: 120 })], reason: 'postcondition-revision-unchanged', status: 'failed' },
  ];
  for (const item of cases) {
    const ledger = new CommitContractLedger({ now: () => 100 });
    ledger.register(contract());
    const prepared = prepare(ledger);
    assert.ok(prepared.commitId);
    ledger.markDispatched({ commitId: prepared.commitId, at: 110 });
    const receipt = ledger.settle({
      commitId: prepared.commitId,
      observations: observations(item.rows),
      executorOutcome: 'progress',
      physicalDispatches: 1,
      now: 120,
    });
    assert.equal(receipt?.status, item.status);
    assert.equal(receipt?.reasonCode, item.reason);
  }

  const multi = new CommitContractLedger({ now: () => 100 });
  multi.register(contract({
    preconditions: [
      { id: 'file-ready', channel: 'file', kind: 'revision-equals', expectedRevision: REVISION, required: true },
      { id: 'uia-ready', channel: 'uia', kind: 'revision-equals', expectedRevision: REVISION, required: true },
    ],
    postconditions: [
      { id: 'file-saved', channel: 'file', kind: 'changed', required: true },
      { id: 'uia-saved', channel: 'uia', kind: 'changed', required: true },
    ],
    readbackChannels: ['file', 'uia'],
  }));
  const prepared = multi.prepare({
    contractId: 'save-file', action: action(), now: 100,
    observations: observations([observation(), observation({ channel: 'uia' })]),
  });
  assert.ok(prepared.commitId);
  multi.markDispatched({ commitId: prepared.commitId, at: 110 });
  const disagree = multi.settle({
    commitId: prepared.commitId,
    observations: observations([
      observation({ revision: NEXT_REVISION, stateDigest: NEXT_STATE_DIGEST, observedAt: 120 }),
      observation({ channel: 'uia', revision: REVISION, stateDigest: STATE_DIGEST, observedAt: 120 }),
    ]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 120,
  });
  assert.equal(disagree?.reasonCode, 'channel-disagreement');
});

test('commit contracts: only a read-back inside the actual dispatch and expiry window is eligible', () => {
  const early = new CommitContractLedger();
  early.register(contract());
  assert.equal(prepare(early, observations([observation({ observedAt: 99 })]), 99).reasonCode, 'invalid-contract');
  assert.equal(prepare(early).allowed, true);
  for (const [boundary, observedAt, now, expected] of [
    [110, 109, 120, 'readback-stale'],
    [110, 110, 120, 'verified'],
    [110, 121, 120, 'readback-stale'],
    [99, 110, 120, 'readback-stale'],
    [110, 99, 99, 'readback-stale'],
    [110, 999, 999, 'verified'],
    [110, 999, 1_000, 'contract-expired'],
    [1_000, 999, 999, 'contract-expired'],
  ] as const) {
    const ledger = new CommitContractLedger();
    ledger.register(contract());
    const { commitId } = prepare(ledger);
    assert.ok(commitId);
    ledger.markDispatched({ commitId, at: boundary });
    const receipt = ledger.settle({
      commitId, observations: observations([observation({ revision: NEXT_REVISION, observedAt })]),
      executorOutcome: 'progress', physicalDispatches: 1, now,
    });
    assert.equal(receipt?.reasonCode, expected);
    assert.equal(receipt?.status, expected === 'verified' ? 'verified' : 'unverified');
    assert.equal(receipt?.boundaryCrossed, true);
    assert.equal(receipt?.physicalDispatches, 1);
    assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
  }
});

test('commit contracts: repeat boundaries advance the read-back floor and clock rollback cannot lower it', () => {
  for (const [secondAt, observedAt, reason] of [
    [115, 114, 'readback-stale'], [115, 115, 'verified'], [109, 115, 'readback-stale'],
  ] as const) {
    const ledger = new CommitContractLedger();
    ledger.register(contract({ maxPhysicalDispatches: 2 }));
    const { commitId } = prepare(ledger);
    assert.ok(commitId);
    assert.ok(ledger.markDispatched({ commitId, at: 110 }).ok);
    assert.ok(ledger.markDispatched({ commitId, at: secondAt }).ok);
    const receipt = ledger.settle({
      commitId, observations: observations([observation({ revision: NEXT_REVISION, observedAt })]),
      executorOutcome: 'progress', physicalDispatches: 2, now: 120,
    });
    assert.equal(receipt?.reasonCode, reason);
    assert.equal(ledger.snapshot()?.stats.boundaries, 1);
    assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
  }
});

test('commit contracts: dispatch limits, unknown dispatch, abort, and missing boundary are explicit', () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  ledger.register(contract());
  const prepared = prepare(ledger);
  assert.ok(prepared.commitId);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 110 }).ok, true);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 111 }).ok, true);
  assert.equal(ledger.settle({
    commitId: prepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: 2, now: 120,
  })?.reasonCode, 'dispatch-limit-exceeded');

  const unknown = new CommitContractLedger({ now: () => 100 });
  unknown.register(contract());
  const unknownPrepared = prepare(unknown);
  assert.ok(unknownPrepared.commitId);
  unknown.markDispatched({ commitId: unknownPrepared.commitId, at: 110 });
  assert.equal(unknown.settle({
    commitId: unknownPrepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: null, now: 120,
  })?.reasonCode, 'dispatch-unknown');

  const zero = new CommitContractLedger({ now: () => 100 });
  zero.register(contract());
  const zeroPrepared = prepare(zero);
  assert.ok(zeroPrepared.commitId);
  zero.markDispatched({ commitId: zeroPrepared.commitId, at: 110 });
  assert.equal(zero.settle({
    commitId: zeroPrepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: 0, now: 120,
  })?.reasonCode, 'dispatch-unknown');

  const aborted = new CommitContractLedger({ now: () => 100 });
  aborted.register(contract());
  const abortPrepared = prepare(aborted);
  assert.ok(abortPrepared.commitId);
  const abortReceipt = aborted.abort({ commitId: abortPrepared.commitId, now: 110 });
  assert.equal(abortReceipt?.status, 'aborted');
  assert.equal(abortReceipt?.physicalDispatches, 0);
  assert.equal(abortReceipt?.boundaryCrossed, false);

  const noBoundary = new CommitContractLedger({ now: () => 100 });
  noBoundary.register(contract());
  const noBoundaryPrepared = prepare(noBoundary);
  assert.ok(noBoundaryPrepared.commitId);
  assert.equal(noBoundary.settle({
    commitId: noBoundaryPrepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: 0, now: 120,
  })?.reasonCode, 'dispatch-unknown');
});

test('commit contracts: multiple uses create distinct commits and uncovered actions are counted', () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  ledger.register(contract({ maxUses: 2 }));
  const first = prepare(ledger);
  const second = prepare(ledger);
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.notEqual(first.commitId, second.commitId);
  assert.equal(prepare(ledger).reasonCode, 'contract-replay');
  ledger.recordUncovered();
  ledger.recordUncovered();
  assert.equal(ledger.summary()?.uncovered, 2);
  assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
});

test('commit contracts: capacity eviction and diagnostic omission are bounded and counted', () => {
  const ledger = new CommitContractLedger({ now: () => 100, limits: { maxContracts: 1, maxCommits: 1, maxDiagnostics: 1 } });
  ledger.register(contract());
  ledger.register(contract({ id: 'other' }));
  assert.equal(ledger.snapshot()?.stats.evictedContracts, 1);
  const prepared = prepare(ledger);
  assert.equal(prepared.allowed, false);
  assert.equal(prepared.reasonCode, 'contract-not-found');
  const second = new CommitContractLedger({ now: () => 100, limits: { maxDiagnostics: 1 } });
  second.register(contract());
  prepare(second, observations([observation({ revision: NEXT_REVISION })]));
  prepare(second, observations([observation({ observedAt: 0 })]), 200);
  const snapshot = second.snapshot();
  assert.ok(snapshot);
  assert.equal(snapshot.diagnostics.length, 1);
  assert.ok(snapshot.stats.omittedDiagnostics >= 1);
  assert.equal(verifyCommitContractSnapshot(snapshot), true);

  const commits = new CommitContractLedger({ now: () => 100, limits: { maxCommits: 1 } });
  commits.register(contract({ maxUses: 2 }));
  const firstCommit = prepare(commits);
  assert.ok(firstCommit.commitId);
  assert.equal(commits.abort({ commitId: firstCommit.commitId, now: 110 })?.status, 'aborted');
  const secondCommit = prepare(commits, observations([observation({ observedAt: 120 })]), 120);
  assert.equal(secondCommit.allowed, true);
  assert.equal(commits.snapshot()?.commits.length, 1);
  assert.equal(commits.snapshot()?.stats.evictedCommits, 1);
  assert.equal(verifyCommitContractSnapshot(commits.snapshot()), true);
});

test('commit contracts: receipt retention never leaves a commit pointing at an evicted receipt', () => {
  const ledger = new CommitContractLedger({ now: () => 100, limits: { maxCommits: 1 } });
  ledger.register(contract());
  const prepared = prepare(ledger);
  assert.ok(prepared.commitId);
  ledger.markDispatched({ commitId: prepared.commitId, at: 110 });
  assert.equal(ledger.settle({
    commitId: prepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, stateDigest: NEXT_STATE_DIGEST, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 120,
  })?.status, 'verified');
  for (let index = 0; index < 4; index++) assert.equal(prepare(ledger, observations(), 130 + index).reasonCode, 'contract-replay');
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.ok(snapshot.receipts.length <= 1);
  assert.equal(verifyCommitContractSnapshot(snapshot), true);
});

test('commit contracts: malformed input preserves state and reset clears the ledger', () => {
  const { ledger } = verifiedLedger();
  const before = ledger.snapshot();
  assert.equal(ledger.register({ ...contract({ id: 'bad' }), extra: true } as CommitContractInput).ok, false);
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(ledger.prepare({ contractId: 'save-file', action: action(), observations: observations(), now: Number.NaN }).allowed, false);
  assert.deepEqual(ledger.snapshot(), before);
  assert.equal(ledger.settle({
    commitId: 'commit-' + '0'.repeat(64) + '-1', observations: observations(), executorOutcome: 'progress', physicalDispatches: -1, now: 120,
  }), null);
  assert.deepEqual(ledger.snapshot(), before);
  ledger.reset();
  assert.equal(ledger.snapshot(), null);
});

test('commit contracts: verifier rejects extra fields, summary tampering, receipt tampering, and broken links', () => {
  const { ledger } = verifiedLedger();
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(verifyCommitContractSnapshot({ ...snapshot, secret: 'SECRET' }), false);
  const summaryTampered = structuredClone(snapshot);
  summaryTampered.summary.verified = 2;
  assert.equal(verifyCommitContractSnapshot(reseal(summaryTampered)), false);
  const receiptTampered = structuredClone(snapshot);
  receiptTampered.receipts[0]!.digest = '0'.repeat(64);
  assert.equal(verifyCommitContractSnapshot(receiptTampered), false);
  const linkTampered = structuredClone(snapshot);
  linkTampered.commits[0]!.receiptDigest = '0'.repeat(64);
  assert.equal(verifyCommitContractSnapshot(reseal(linkTampered)), false);
  const clockTampered = structuredClone(snapshot);
  clockTampered.commits[0]!.settledAt = 121;
  assert.equal(verifyCommitContractSnapshot(reseal(clockTampered)), false);
  const expired = structuredClone(snapshot);
  expired.contracts[0]!.expiresAt = 120;
  assert.equal(verifyCommitContractSnapshot(reseal(expired)), false);
  const reasonTampered = structuredClone(snapshot);
  reasonTampered.receipts[0]!.reasonCode = 'postcondition-failed';
  const { digest: _receiptDigest, ...receiptBase } = reasonTampered.receipts[0]!;
  reasonTampered.receipts[0]!.digest = createHash('sha256').update(canonicalJson(receiptBase), 'utf8').digest('hex');
  assert.equal(verifyCommitContractSnapshot(reseal(reasonTampered)), false);
});

test('commit contracts: optional conditions and malformed observations preserve deterministic diagnostics', () => {
  const ledger = new CommitContractLedger({ now: () => 100, limits: { maxContracts: 2 } });
  assert.equal(ledger.register(contract({
    preconditions: [
      { id: 'ready', channel: 'file', kind: 'revision-equals', expectedRevision: REVISION, required: true },
      { id: 'optional', channel: 'uia', kind: 'exists', required: false },
    ],
    postconditions: [
      { id: 'saved', channel: 'file', kind: 'changed', required: true },
      { id: 'optional-post', channel: 'uia', kind: 'exists', required: false },
    ],
  })).ok, true);
  const prepared = prepare(ledger);
  assert.ok(prepared.commitId);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 110 }).ok, true);
  assert.equal(ledger.settle({
    commitId: prepared.commitId,
    observations: observations([observation({ revision: NEXT_REVISION, stateDigest: NEXT_STATE_DIGEST, observedAt: 120 })]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 120,
  })?.status, 'verified');

  const invalid = new CommitContractLedger({ now: () => 100 });
  invalid.register(contract());
  const invalidPrepared = prepare(invalid);
  assert.ok(invalidPrepared.commitId);
  invalid.markDispatched({ commitId: invalidPrepared.commitId, at: 110 });
  const invalidSet = {
    ...observations([observation({ revision: NEXT_REVISION, observedAt: 120 })]),
    observations: [observation({ revision: NEXT_REVISION, observedAt: 120 }), observation({ channel: 'file', observedAt: 120 })],
  };
  assert.equal(invalid.settle({
    commitId: invalidPrepared.commitId, observations: invalidSet,
    executorOutcome: 'progress', physicalDispatches: 1, now: 120,
  })?.reasonCode, 'invalid-observation');
  assert.equal(verifyCommitContractSnapshot(invalid.snapshot()), true);

  const mismatch = new CommitContractLedger({ now: () => 100 });
  mismatch.register(contract());
  const mismatchPrepared = prepare(mismatch);
  assert.ok(mismatchPrepared.commitId);
  mismatch.markDispatched({ commitId: mismatchPrepared.commitId, at: 110 });
  assert.equal(mismatch.settle({
    commitId: mismatchPrepared.commitId,
    observations: { ...observations(), sessionDigest: '0'.repeat(64), observations: [observation({ sessionDigest: '0'.repeat(64) })] },
    executorOutcome: 'progress', physicalDispatches: 1, now: 120,
  })?.reasonCode, 'session-mismatch');
  assert.equal(verifyCommitContractSnapshot(mismatch.snapshot()), true);
});

test('commit contracts: capacity and invalid transition diagnostics are bounded and explicit', () => {
  const full = new CommitContractLedger({ now: () => 100, limits: { maxCommits: 1 } });
  full.register(contract({ maxUses: 2 }));
  const active = prepare(full);
  assert.ok(active.commitId);
  assert.equal(prepare(full).reasonCode, 'capacity-exceeded');
  assert.equal(full.markDispatched({ commitId: 'commit-' + '0'.repeat(64) + '-1', at: 100 }).reasonCode, 'commit-not-active');
  assert.equal(full.markDispatched({ commitId: active.commitId, at: 100 }).ok, true);
  assert.equal(full.markDispatched({ commitId: active.commitId, at: 101 }).ok, true);
  assert.equal(full.abort({ commitId: active.commitId, now: 102 }), null);
  assert.equal(full.settle({
    commitId: active.commitId, observations: observations([observation({ revision: NEXT_REVISION, observedAt: 103 })]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 103,
  })?.status, 'verified');
  assert.equal(full.settle({
    commitId: active.commitId, observations: observations([observation({ revision: NEXT_REVISION, observedAt: 104 })]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 104,
  })?.status, 'verified');
  assert.equal(full.abort({ commitId: 'commit-' + '0'.repeat(64) + '-1', now: 105 }), null);
  assert.equal(verifyCommitContractSnapshot(full.snapshot()), true);
});

test('commit contracts: malformed accessors and unknown transitions fail closed without leaking errors', () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  assert.equal(ledger.register(contract()).ok, true);
  const throwing = <T extends object>(value: T, key: keyof T): T => {
    Object.defineProperty(value, key, { get: () => { throw new Error('SECRET-GETTER'); }, configurable: true });
    return value;
  };
  assert.equal(ledger.register(throwing(contract({ id: 'getter-contract' }), 'version')).reason, 'invalid-contract');
  assert.equal(ledger.prepare(throwing({ contractId: 'save-file', action: action(), observations: observations(), now: 100 }, 'contractId')).reasonCode, 'invalid-observation');
  assert.equal(ledger.markDispatched(throwing({ commitId: 'commit-' + '0'.repeat(64) + '-1', at: 100 }, 'commitId')).ok, false);
  assert.equal(ledger.settle(throwing({
    commitId: 'commit-' + '0'.repeat(64) + '-1', observations: observations(), executorOutcome: 'progress', physicalDispatches: 1, now: 100,
  }, 'commitId')), null);
  assert.equal(ledger.abort(throwing({ commitId: 'commit-' + '0'.repeat(64) + '-1', now: 100 }, 'commitId')), null);
  const snapshot = verifiedLedger().ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(verifyCommitContractSnapshot(throwing(snapshot, 'version')), false);
});

test('commit contracts: invalid observations, failed conditions, unknown commits, and expiry stay explicit', () => {
  const invalid = new CommitContractLedger({ now: () => 100 });
  invalid.register(contract());
  assert.equal(prepare(invalid, observations([observation({ available: false, revision: 'invalid', stateDigest: '' })])).reasonCode, 'invalid-observation');

  const condition = new CommitContractLedger({ now: () => 100 });
  condition.register(contract({
    preconditions: [{ id: 'digest', channel: 'file', kind: 'digest-equals', expectedDigest: NEXT_STATE_DIGEST, required: true }],
  }));
  assert.equal(prepare(condition).reasonCode, 'precondition-failed');
  assert.equal(condition.markDispatched({ commitId: 'bad', at: 100 }).reasonCode, 'invalid-transition');
  const unknown = 'commit-' + '0'.repeat(64) + '-1';
  assert.equal(condition.settle({ commitId: unknown, observations: observations(), executorOutcome: 'progress', physicalDispatches: 1, now: 100 }), null);
  assert.equal(condition.abort({ commitId: unknown, now: 100 }), null);

  const expired = new CommitContractLedger({ now: () => 100 });
  expired.register(contract());
  assert.equal(prepare(expired, observations(), 1_000).reasonCode, 'contract-expired');
  assert.equal(verifyCommitContractSnapshot(expired.snapshot()), true);
});
