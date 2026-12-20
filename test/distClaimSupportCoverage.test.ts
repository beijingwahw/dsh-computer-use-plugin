import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { TaskStateEvidenceProjector } = require('../dist/autonomy/taskStateEvidence.js');
const {
  ClaimSupportGate,
  evaluateClaimSupport,
  verifyClaimSupportSnapshot,
} = require('../dist/autonomy/claimSupport.js');

const SESSION = 'dist-claim-session';
const SURFACE = 'host:0';
const SPEC = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'] };

function fixture(checkpoint: boolean) {
  let now = 100;
  const taskState = new TaskStateLedger({ now: () => now });
  taskState.begin({ spec: SPEC, sessionId: SESSION, surface: SURFACE, at: 100 });
  taskState.sync({
    spec: SPEC,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'SECRET-CRITERION', status: 'met' }],
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
    sessionId: SESSION, surface: SURFACE, at: 100,
  });
  if (checkpoint) {
    now = 200;
    taskState.recordFinalState({
      status: 'pass',
      checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
    });
  }
  const evidenceGraph = new EvidenceGraph({ now: () => 200 });
  const projector = new TaskStateEvidenceProjector(evidenceGraph, { now: () => 200 });
  projector.project(taskState.snapshot(), { at: 200 });
  return { taskState, evidenceGraph };
}

function input(taskState: any, evidenceGraph: any) {
  return { taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), spec: SPEC, asOf: 200 };
}

test('dist claim support: valid checkpoint support is verifiable and secret-safe', () => {
  const { taskState, evidenceGraph } = fixture(true);
  const gate = new ClaimSupportGate();
  const value = gate.evaluate(input(taskState, evidenceGraph));
  assert.equal(value.verdict, 'pass');
  assert.equal(value.summary.supported, 1);
  assert.equal(verifyClaimSupportSnapshot(value), true);
  assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-SESSION|SECRET-EVIDENCE|host:0/);
  value.summary.supportRefs = 999;
  assert.notEqual(gate.snapshot().summary.supportRefs, 999);
});

test('dist claim support: missing support and tampered snapshots fail closed', () => {
  const { taskState, evidenceGraph } = fixture(false);
  const value = evaluateClaimSupport(input(taskState, evidenceGraph));
  assert.equal(value.verdict, 'fail');
  assert.ok(value.diagnostics.some((row: any) => row.code === 'support-missing'));
  assert.equal(verifyClaimSupportSnapshot(value), true);
  const tampered = structuredClone(value);
  tampered.digest = '0'.repeat(64);
  assert.equal(verifyClaimSupportSnapshot(tampered), false);
  assert.equal(evaluateClaimSupport({}).verdict, 'fail');
});
