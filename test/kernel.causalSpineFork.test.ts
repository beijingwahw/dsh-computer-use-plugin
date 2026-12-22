import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CausalSpine, verifyCausalSpineSnapshot } from '../src/kernel/causalSpine.ts';
import { runActionLifecycle } from '../src/actionLifecycle.ts';
import {
  CausalSpineForkLedger,
  verifyCausalSpineForkLedgerSnapshot,
} from '../src/kernel/causalSpineFork.ts';
import { canonicalDigest } from '../src/contentDigest.ts';

function completeBranch(ledger: CausalSpineForkLedger, forkId: string): void {
  assert.equal(ledger.record(forkId, { stage: 'decide', status: 'accepted', reasonCode: 'candidate-decide' }).accepted, true);
  assert.equal(ledger.record(forkId, { stage: 'act', status: 'completed', reasonCode: 'candidate-act' }).accepted, true);
  assert.equal(ledger.record(forkId, { stage: 'verify', status: 'completed', reasonCode: 'candidate-verify' }).accepted, true);
  assert.equal(ledger.record(forkId, { stage: 'terminal', status: 'completed', reasonCode: 'candidate-terminal' }).accepted, true);
}

test('causal fork branches isolate a trusted prefix and adopt only a verified terminal candidate', () => {
  const base = new CausalSpine({ runId: 'fork-base', now: () => 7 });
  assert.equal(base.observe('accepted', { screen: 'private' }, 'base-observe').accepted, true);
  const ledger = new CausalSpineForkLedger();
  const fork = ledger.fork(base, 'private candidate label');
  assert.equal(fork.ok, true);
  assert.ok(fork.forkId);
  completeBranch(ledger, fork.forkId!);

  assert.equal(base.snapshot().stage, 'observe');
  assert.equal(base.snapshot().seq, 1);
  const sealed = ledger.seal(fork.forkId!);
  assert.equal(sealed.ok, true);
  assert.equal(sealed.summary?.status, 'sealed');
  assert.equal(sealed.summary?.terminalStage, 'terminal');
  assert.equal(sealed.summary?.terminalStatus, 'completed');
  assert.equal(ledger.validate().ok, true);

  const adopted = ledger.adopt(fork.forkId!, base);
  assert.equal(adopted.ok, true);
  assert.equal(adopted.proposal?.terminalStage, 'terminal');
  assert.equal(adopted.proposal?.branchSeq, 5);
  assert.ok(Object.isFrozen(adopted.proposal));
  assert.equal('spine' in adopted, false);
  assert.equal(verifyCausalSpineSnapshot(adopted.proposal).ok, false);
  assert.equal(CausalSpine.restore(JSON.parse(JSON.stringify(adopted.proposal))).ok, false);
  assert.equal(base.snapshot().seq, 1);
});

test('causal fork adoption rejects a stale parent and never mutates the live spine', () => {
  const base = new CausalSpine({ runId: 'fork-stale-base' });
  base.observe('started', undefined, 'base-observe');
  const ledger = new CausalSpineForkLedger();
  const fork = ledger.fork(base, 'candidate');
  assert.equal(fork.ok, true);
  completeBranch(ledger, fork.forkId!);
  assert.equal(ledger.seal(fork.forkId!).ok, true);

  base.decide('accepted', undefined, 'live-base-advanced');
  const adopted = ledger.adopt(fork.forkId!, base);
  assert.deepEqual(adopted, { ok: false, error: 'stale-base' });
  assert.equal(base.snapshot().stage, 'decide');
  assert.equal(ledger.record(fork.forkId!, { stage: 'terminal', status: 'completed' }).accepted, false);
});

test('causal fork ledger is bounded, deterministic and secret-safe', () => {
  const base = new CausalSpine({ runId: 'fork-determinism' });
  base.observe();
  const one = new CausalSpineForkLedger({ maxBranches: 1 });
  const first = one.fork(base, { secretLabel: 'do-not-persist' });
  assert.equal(first.ok, true);
  assert.deepEqual(one.fork(base, 'second'), { ok: false, error: 'branch-limit' });
  const two = new CausalSpineForkLedger({ maxBranches: 1 });
  const repeat = two.fork(base, { secretLabel: 'do-not-persist' });
  assert.equal(repeat.forkId, first.forkId);
  const snapshot = one.snapshot();
  assert.equal(JSON.stringify(snapshot).includes('do-not-persist'), false);
  assert.equal(verifyCausalSpineForkLedgerSnapshot(snapshot).ok, true);

  const forged = {
    ...snapshot,
    branches: [{ ...snapshot.branches[0], forged: 'field' }],
  } as any;
  forged.ledgerDigest = canonicalDigest({ ...forged, ledgerDigest: undefined });
  assert.equal(verifyCausalSpineForkLedgerSnapshot(forged).ok, false);
});

test('causal fork rejects invalid bases and explicit abandonment', () => {
  const ledger = new CausalSpineForkLedger();
  assert.deepEqual(ledger.fork({} as any), { ok: false, error: 'invalid-base-spine' });
  const base = new CausalSpine({ runId: 'fork-abandon' });
  const fork = ledger.fork(base, 'candidate');
  assert.equal(fork.ok, true);
  assert.deepEqual(ledger.abandon(fork.forkId!), {
    ok: true,
    forkId: fork.forkId,
    parentSnapshotDigest: fork.parentSnapshotDigest,
  });
  assert.deepEqual(ledger.seal(fork.forkId!), { ok: false, error: 'fork-not-open' });
  assert.deepEqual(ledger.record(fork.forkId!, { stage: 'observe', status: 'started' }), {
    accepted: false,
    reason: 'fork-not-open',
  });
});

test('an inherited terminal, partial trace or rejected event cannot seal a candidate', () => {
  const base = new CausalSpine({ runId: 'previous-action' });
  base.terminal();
  const ledger = new CausalSpineForkLedger();
  const id = ledger.fork(base).forkId!;
  assert.equal(ledger.seal(id).error, 'empty-branch');
  ledger.record(id, { stage: 'observe', status: 'accepted' });
  assert.equal(ledger.seal(id).error, 'branch-not-terminal');
  assert.equal(ledger.record(id, { stage: 'act', status: 'started' }).accepted, false);
  assert.equal(ledger.summary(id)?.status, 'abandoned');
  assert.equal(ledger.record(id, { stage: 'terminal', status: 'completed' }).accepted, false);
  assert.equal(ledger.seal(id).ok, false);
  const second = ledger.fork(base).forkId!;
  assert.equal(ledger.record(second, { stage: 'terminal', status: 'started' }).accepted, false);
  assert.equal(ledger.seal(second).ok, false);
});

test('a forecast can be contradicted by the lifecycle and never dispatches on its own', async () => {
  const base = new CausalSpine({ runId: 'observed-action' });
  base.observe();
  const ledger = new CausalSpineForkLedger();
  const id = ledger.fork(base).forkId!;
  let calls = 0;
  completeBranch(ledger, id);
  assert.ok(ledger.seal(id).ok);
  assert.ok(ledger.adopt(id, base).ok);
  assert.equal(calls, 0);
  assert.deepEqual(ledger.compare(id, base.snapshot()), { outcome: 'inconclusive', reason: 'unfinished' });
  const result = await runActionLifecycle({
    token: 'test-token', dangerous: false, actionKey: 'test', dryRun: false,
    verifyActions: true, allowUnverifiedDangerous: false, causalSpine: base,
    dispatch: async boundary => { calls++; boundary.markDispatched(); throw new Error('dispatch failed'); },
    verify: async () => ({ verified: false, available: true }),
  });
  assert.equal(calls, 1);
  assert.equal(result.causal?.status, 'failed');
  assert.equal(ledger.compare(id, result.causal!).outcome, 'diverged');
  assert.equal(ledger.adopt(id, base).error, 'stale-base');
});

test('comparison separates stage agreement from evidence agreement and requires a complete anchored suffix', () => {
  const base = new CausalSpine({ runId: 'compare', maxEvents: 2, now: () => 10 });
  base.observe();
  const ledger = new CausalSpineForkLedger();
  const id = ledger.fork(base).forkId!;
  ledger.record(id, { stage: 'decide', status: 'accepted', at: 11 });
  ledger.record(id, { stage: 'terminal', status: 'completed', evidence: 'a', at: 12 });
  ledger.seal(id);
  const other = new CausalSpine({ runId: 'compare', now: () => 20 });
  other.observe();
  other.decide('accepted');
  other.terminal('completed', 'a');
  assert.deepEqual(ledger.compare(id, other.snapshot()), { outcome: 'inconclusive', reason: 'different-prefix' });
  const same = CausalSpine.restore(base.snapshot()).spine!;
  const alternate = CausalSpine.restore(base.snapshot()).spine!;
  alternate.observe('accepted');
  alternate.terminal('completed', 'a');
  assert.deepEqual(ledger.compare(id, alternate.snapshot()), { outcome: 'diverged', firstDifference: 2 });
  same.decide('accepted');
  same.terminal('completed', 'a');
  assert.deepEqual(ledger.compare(id, same.snapshot()), { outcome: 'matched', comparedEvents: 2, evidenceMatches: true });
  base.decide('accepted');
  base.terminal('completed', 'b');
  assert.deepEqual(ledger.compare(id, base.snapshot()), { outcome: 'matched', comparedEvents: 2, evidenceMatches: false });
  base.terminal();
  assert.deepEqual(ledger.compare(id, base.snapshot()), { outcome: 'inconclusive', reason: 'truncated' });
  assert.deepEqual(ledger.compare(id, { ...base.snapshot(), seq: 0 }), { outcome: 'inconclusive', reason: 'invalid-observation' });
});

test('recomputed digests cannot admit impossible branch counts or skipped ordinals', () => {
  const ledger = new CausalSpineForkLedger();
  ledger.fork(new CausalSpine({ runId: 'counts' }));
  const { ledgerDigest, ...body } = ledger.snapshot();
  const { summaryDigest, ...row } = body.branches[0];
  for (const change of [{ eventCount: 1 }, { invariantCount: 65 }, { status: 'sealed' }, { ordinal: 2 }]) {
    const branch = { ...row, ...change };
    const invalid = { ...body, branches: [{ ...branch, summaryDigest: canonicalDigest(branch) }] };
    assert.equal(verifyCausalSpineForkLedgerSnapshot({ ...invalid, ledgerDigest: canonicalDigest(invalid) }).ok, false);
  }
});

test('paired continuations identify the first divergence or abstain when either suffix was evicted', () => {
  // Same final label can hide an omitted action, an additional observation or a recovery.
  const routes = [
    ['decide', 'act', 'verify'], ['decide', 'verify', 'learn'],
    ['recover', 'observe', 'decide'], ['observe', 'decide', 'act'],
    ['decide', 'verify'], ['decide'],
  ] as const;
  const paths = routes.flatMap(route => (['completed', 'failed'] as const).map(status => [
    ...route.map(stage => ({ stage, status: 'accepted' as const })), { stage: 'terminal' as const, status },
  ]));
  const counts = { matched: 0, diverged: 0, inconclusive: 0 };
  for (const capacity of [2, 3, 4]) {
    const base = new CausalSpine({ runId: 'paired', maxEvents: capacity, now: () => 1 });
    base.observe();
    const parent = base.snapshot();
    const ledger = new CausalSpineForkLedger();
    for (const forecast of paths) {
      const id = ledger.fork(base).forkId!;
      for (const event of forecast) assert.ok(ledger.record(id, event).accepted);
      assert.ok(ledger.seal(id).ok);
      for (const sequence of paths) {
        const live = CausalSpine.restore(parent).spine!;
        for (const event of sequence) assert.ok(live.record(event).accepted);
        const result = ledger.compare(id, live.snapshot());
        counts[result.outcome]++;
        if (Math.max(sequence.length, forecast.length) > capacity) {
          assert.deepEqual(result, { outcome: 'inconclusive', reason: 'truncated' });
        } else {
          const index = forecast.findIndex((event, i) =>
            event.stage !== sequence[i]?.stage || event.status !== sequence[i]?.status);
          assert.deepEqual(result, index < 0
            ? { outcome: 'matched', comparedEvents: sequence.length, evidenceMatches: true }
            : { outcome: 'diverged', firstDifference: parent.seq + index + 1 });
        }
      }
    }
    assert.deepEqual(base.snapshot(), parent);
  }
  assert.deepEqual(counts, { matched: 18, diverged: 146, inconclusive: 268 });
});
