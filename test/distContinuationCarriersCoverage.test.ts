import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ContinuationCarrierLedger, verifyContinuationCarrierSnapshot } = require('../dist/autonomy/continuationCarriers.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { EvidenceGraph } = require('../dist/evidenceGraph.js');

function fixture() {
  const taskState = new TaskStateLedger({ now: () => 100 });
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'] };
  taskState.begin({ spec, sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100 });
  taskState.sync({
    spec,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'SECRET-CRITERION', status: 'unverified' }],
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
    sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100,
  });
  taskState.recordStep({
    action: {
      kind: 'inspect', target: { label: 'SECRET-TARGET' }, rationale: 'SECRET-RATIONALE',
      expectedEffect: 'SECRET-EFFECT', utility: 0.4, riskTier: 'benign',
    },
    outcome: 'no_effect', at: 110, physicalDispatches: 0,
  });
  return { taskState, evidenceGraph: new EvidenceGraph({ now: () => 110 }) };
}

test('dist continuation carriers: fold is deterministic, secret-safe, verifiable, and defensive', () => {
  const { taskState, evidenceGraph } = fixture();
  const input = { taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), asOf: 110 };
  const ledger = new ContinuationCarrierLedger({ now: () => 110 });
  const first = ledger.fold(input);
  assert.ok(first);
  assert.equal(verifyContinuationCarrierSnapshot(first), true);
  assert.deepEqual(new ContinuationCarrierLedger({ now: () => 110 }).fold(input), first);
  assert.equal(first.authority, 'observation-and-planning-only');
  assert.equal(first.liveTail.actions.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SESSION|host:0/);
  first.carriers[0].textDigest = '0'.repeat(64);
  assert.notEqual(ledger.snapshot().carriers[0].textDigest, '0'.repeat(64));
});

test('dist continuation carriers: malformed input preserves state and tampered snapshots fail closed', () => {
  const { taskState, evidenceGraph } = fixture();
  const ledger = new ContinuationCarrierLedger({ now: () => 110 });
  const first = ledger.fold({ taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), asOf: 110 });
  assert.ok(first);
  assert.equal(ledger.fold({
    taskState: { ...taskState.snapshot(), revision: -1 },
    evidenceGraph: evidenceGraph.snapshot(),
    asOf: 110,
  }), null);
  assert.deepEqual(ledger.snapshot(), first);
  assert.equal(verifyContinuationCarrierSnapshot({ ...first, secret: 'SECRET' }), false);
  const tampered = structuredClone(first);
  tampered.carriers[0].digest = '0'.repeat(64);
  assert.equal(verifyContinuationCarrierSnapshot(tampered), false);
  ledger.reset();
  assert.equal(ledger.snapshot(), null);
});
