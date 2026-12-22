import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalDigest } from '../src/contentDigest.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  bindRecoveryAction,
  recoveryDispatch,
  recoveryStillBound,
  settleRecoveryAction,
} from '../src/autonomy/workflowRecoveryDispatch.ts';
import type { StageContract } from '../src/autonomy/stageContract.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';
import { CausalSpineForkLedger } from '../src/kernel/causalSpineFork.ts';

function contract(nodeId: string, nodeDigest: string): StageContract {
  return {
    version: 1,
    planDigest: 'a'.repeat(64),
    workflowDigest: 'b'.repeat(64),
    taskRevision: 4,
    foldedAt: 100,
    surfaceDigest: canonicalDigest('host:0'),
    planDrift: false,
    terminalReady: false,
    stages: [{
      index: 0,
      idDigest: canonicalDigest('prepare'),
      status: 'active',
      evidenceStatus: 'bound',
      dependenciesVerified: true,
      entryMet: true,
      exitMet: false,
      checkpointsMet: true,
    }],
  };
}

function folded(binding: StageContract, nodeId: string, nodeDigest: string) {
  return {
    stageContract: binding,
    workflowStages: {
      stages: [{
        dependsOn: [],
        evidenceRefs: [{ nodeId, nodeDigest, relation: null }],
      }],
    },
  } as never;
}

function action() {
  return {
    kind: 'click' as const,
    target: {
      label: 'Continue',
      bbox: { x0: 10, y0: 10, x1: 40, y1: 30 },
      center: { x: 25, y: 20 },
    },
    rationale: 'recovery',
    expectedEffect: 'progress',
    utility: 0.9,
    riskTier: 'benign' as const,
  };
}

test('recovery binding latches evidence revocation and cannot revive after a later healthy fold', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'fact', subject: 'workflow-stage:proof', claim: 'ready', source: 'verifier',
    sessionId: 'session', surface: 'host:0', at: 90,
  });
  assert.ok(node);
  const binding = contract(node.id, canonicalDigest(node));
  const current = action();
  bindRecoveryAction(current, 0, 'prepare', binding);
  assert.equal(recoveryStillBound(current, graph, folded(binding, node.id, canonicalDigest(node))), true);
  graph.invalidateNode(node.id, { at: 101 });
  assert.equal(recoveryStillBound(current, graph, folded(binding, node.id, canonicalDigest(node))), true);
  assert.equal(recoveryDispatch(current)?.checkEvidence?.(101), false);
  assert.equal(recoveryDispatch(current)?.invalidated, 'proof-revoked');
  assert.equal(recoveryStillBound(current, graph, folded(binding, node.id, canonicalDigest(node))), false);
});

test('recovery binding fails closed when the evidence graph is temporarily unavailable', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'fact', subject: 'workflow-stage:proof', claim: 'ready', source: 'verifier',
    sessionId: 'session', surface: 'host:0', at: 90,
  });
  assert.ok(node);
  const binding = contract(node.id, canonicalDigest(node));
  const current = action();
  bindRecoveryAction(current, 0, 'prepare', binding);
  assert.equal(recoveryStillBound(current, undefined, folded(binding, node.id, canonicalDigest(node))), false);
  assert.equal(recoveryDispatch(current)?.invalidated, 'binding-unavailable');
  assert.equal(recoveryStillBound(current, graph, folded(binding, node.id, canonicalDigest(node))), false);
});

test('an invalidated recovery action rejects a late no-effect callback', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'fact', subject: 'workflow-stage:proof', claim: 'ready', source: 'verifier',
    sessionId: 'session', surface: 'host:0', at: 90,
  });
  assert.ok(node);
  const binding = contract(node.id, canonicalDigest(node));
  const current = action();
  bindRecoveryAction(current, 0, 'prepare', binding);
  graph.invalidateNode(node.id, { at: 101 });
  assert.equal(recoveryStillBound(current, graph, folded(binding, node.id, canonicalDigest(node))), true);
  assert.equal(recoveryDispatch(current)?.checkEvidence?.(101), false);
  assert.equal(settleRecoveryAction(current, { outcome: 'no_effect', physicalDispatches: 0 }, 102), false);
});

test('recovery settlement rejects an unverified causal spine even for a no-effect callback', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'fact', subject: 'workflow-stage:proof', claim: 'ready', source: 'verifier',
    sessionId: 'session', surface: 'host:0', at: 90,
  });
  assert.ok(node);
  const binding = contract(node.id, canonicalDigest(node));
  const current = action();
  bindRecoveryAction(current, 0, 'prepare', binding);
  const spine = new CausalSpine({ runId: 'recovery-correlation' });
  spine.observe();
  const ledger = new CausalSpineForkLedger();
  const id = ledger.fork(spine).forkId!;
  ledger.record(id, { stage: 'terminal', status: 'completed' });
  assert.ok(ledger.seal(id).ok);
  const proposal = ledger.adopt(id, spine).proposal;
  assert.ok(proposal);
  const simulated = action();
  bindRecoveryAction(simulated, 0, 'prepare', binding);
  assert.equal(settleRecoveryAction(simulated, {
    outcome: 'no_effect', physicalDispatches: 0, causalEvidence: JSON.parse(JSON.stringify(proposal)),
  }, 102), false);
  assert.equal(recoveryDispatch(simulated)?.invalidated, 'proof-mismatch');
  const contradictory = action();
  bindRecoveryAction(contradictory, 0, 'prepare', binding);
  const completed = new CausalSpine({ runId: 'real-completion' });
  completed.terminal('completed');
  assert.equal(settleRecoveryAction(contradictory, {
    outcome: 'no_effect', physicalDispatches: 0, causalEvidence: completed.snapshot(),
  }, 102), false);
  assert.equal(recoveryDispatch(contradictory)?.invalidated, 'proof-mismatch');
  const invalid = { ...spine.snapshot(), stage: 'terminal' as const };
  assert.equal(settleRecoveryAction(current, {
    outcome: 'no_effect', physicalDispatches: 0, causalEvidence: invalid,
  }, 102), false);
  assert.equal(recoveryDispatch(current)?.invalidated, 'proof-mismatch');
});

test('serialized recovery action stays invalidated after live binding is lost', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'fact', subject: 'workflow-stage:proof', claim: 'ready', source: 'verifier',
    sessionId: 'session', surface: 'host:0', at: 90,
  });
  assert.ok(node);
  const binding = contract(node.id, canonicalDigest(node));
  const current = action();
  bindRecoveryAction(current, 0, 'prepare', binding);
  const restored = JSON.parse(JSON.stringify(current)) as typeof current;
  const stale = recoveryDispatch(restored);
  assert.equal(stale?.invalidated, 'binding-unavailable');
  assert.equal(recoveryStillBound(restored, graph, folded(binding, node.id, canonicalDigest(node))), false);
  assert.equal(settleRecoveryAction(restored, { outcome: 'no_effect', physicalDispatches: 0 }, 102), false);
});
