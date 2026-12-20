import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { ContinuationCarrierLedger } = require('../dist/autonomy/continuationCarriers.js');
const {
  ContinuationCompactionGate,
  auditContinuationCompaction,
  verifyContinuationCompactionSnapshot,
} = require('../dist/autonomy/continuationCompaction.js');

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
  return { taskState, evidenceGraph: new EvidenceGraph({ now: () => 100 }) };
}

test('dist continuation compaction: baseline and unchanged fold are verifiable and secret-safe', () => {
  const { taskState, evidenceGraph } = fixture();
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const task = taskState.snapshot();
  const graph = evidenceGraph.snapshot();
  const first = carriers.fold({ taskState: task, evidenceGraph: graph, asOf: 100 });
  assert.ok(first);
  const gate = new ContinuationCompactionGate();
  const baseline = gate.audit({ before: null, after: first, taskState: task, evidenceGraph: graph, asOf: 100 });
  assert.equal(baseline.verdict, 'pass');
  assert.equal(baseline.baseline, true);
  assert.equal(verifyContinuationCompactionSnapshot(baseline), true);
  const second = carriers.fold({ taskState: task, evidenceGraph: graph, asOf: 110 });
  assert.ok(second);
  const unchanged = gate.audit({ before: first, after: second, taskState: task, evidenceGraph: graph, asOf: 110 });
  assert.equal(unchanged.verdict, 'pass');
  assert.equal(verifyContinuationCompactionSnapshot(unchanged), true);
  assert.doesNotMatch(JSON.stringify(unchanged), /SECRET-GOAL|SECRET-CRITERION|SECRET-SESSION|host:0/);
  baseline.summary.checks = 999;
  assert.notEqual(gate.snapshot().summary.checks, 999);
});

test('dist continuation compaction: invalid input and tampered snapshots fail closed', () => {
  const invalid = auditContinuationCompaction({});
  assert.equal(invalid.verdict, 'fail');
  assert.equal(invalid.diagnostics[0].code, 'invalid-input');
  assert.equal(verifyContinuationCompactionSnapshot(invalid), true);
  const tampered = structuredClone(invalid);
  tampered.digest = '0'.repeat(64);
  assert.equal(verifyContinuationCompactionSnapshot(tampered), false);
  assert.equal(auditContinuationCompaction({ before: null, after: {}, taskState: {}, evidenceGraph: {} }).verdict, 'fail');
});
