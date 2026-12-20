import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { buildBehaviorNarrative } = require('../dist/autonomy/behaviorNarrative.js');
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit } = require('../dist/evidenceGraphAudit.js');
const { evaluateTrajectoryTrust } = require('../dist/autonomy/trajectoryTrust.js');

const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
const action = {
  kind: 'click', target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
  rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
};

function fixture() {
  const result: any = {
    phase: 'achieved', steps: 1, durationMs: 10,
    trajectory: [{ stepIndex: 0, action, outcome: 'progress', snapshotDhash: 'b'.repeat(64), at: 101, physicalDispatches: 1, note: 'TOP-SECRET' }],
    summary: 'ok', escalated: false,
  };
  const ledger = new TaskStateLedger({ now: () => 100 });
  ledger.begin({ spec, sessionId: 's1', surface: 'host:0', at: 100 });
  ledger.recordStep({ action, outcome: 'progress', at: 101, physicalDispatches: 1 });
  ledger.recordFinalState({ status: 'pass', checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'SECRET' }] });
  const state = ledger.snapshot();
  state.phase = 'achieved';
  state.criteria[0].status = 'met';
  result.taskState = state;
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({ kind: 'action', subject: 'action:save', claim: 'click', source: 'model', sessionId: 's1', surface: 'host:0', at: 101 });
  result.evidenceGraphAudit = summarizeEvidenceGraphAudit(auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 101 }));
  const finalState = { status: 'pass', evidence: 'SECRET' };
  const behaviorNarrative = buildBehaviorNarrative(result, { goal: spec.goal, finalState });
  return { result, spec, finalState, behaviorNarrative };
}

test('dist trajectory trust gate: public API passes consistent sources and hides secrets', () => {
  const input = fixture();
  const report = evaluateTrajectoryTrust(input);
  assert.equal(report.ok, true);
  assert.equal(report.finalPhase, 'achieved');
  assert.match(report.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(report), /TOP-SECRET|APR-SECRET|SECRET/);
});

test('dist trajectory trust gate: contradictions veto achieved and malformed getters fail closed', () => {
  const input = fixture();
  input.result.taskState.finalStatus = 'fail';
  const veto = evaluateTrajectoryTrust(input);
  assert.equal(veto.ok, false);
  assert.equal(veto.finalPhase, 'failed');
  assert.ok(veto.violations.some((item: { code: string }) => item.code === 'task-state-final-mismatch'));
  Object.defineProperty(input.result, 'taskState', { get() { throw new Error('bad getter'); } });
  const error = evaluateTrajectoryTrust(input);
  assert.equal(error.ok, false);
  assert.deepEqual(error.violations.map((item: { code: string }) => item.code), ['trust-gate-error']);
});
