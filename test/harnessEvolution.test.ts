import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBehaviorNarrative,
  type BehaviorNarrative,
} from '../src/autonomy/behaviorNarrative.ts';
import {
  diagnoseHarnessRuns,
  evaluateHarnessEvolution,
  proposeHarnessEvolution,
  type HarnessRunEvidence,
} from '../src/autonomy/harnessEvolution.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(kind: PolicyAction['kind'] = 'click', label = 'SECRET-TARGET'): PolicyAction {
  return {
    kind,
    ...(kind === 'click' || kind === 'type' || kind === 'drag' ? {
      target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    } : {}),
    rationale: 'SECRET-RATIONALE', expectedEffect: 'changed', utility: 0.7, riskTier: 'benign',
    payload: { text: 'SECRET-PAYLOAD', approval_token: 'SECRET-TOKEN' },
  };
}

function step(index: number, outcome: StepRecord['outcome'], dhash: string, dispatches = 1): StepRecord {
  return {
    stepIndex: index, action: action(), outcome, snapshotDhash: dhash,
    at: 100 + index, physicalDispatches: dispatches, note: 'SECRET-NOTE',
  };
}

function narrative(steps: StepRecord[], success: boolean): BehaviorNarrative {
  const result: PilotResult = {
    phase: success ? 'achieved' : 'failed', steps: steps.length, durationMs: steps.length * 10,
    trajectory: steps, summary: 'SECRET-SUMMARY', escalated: false,
  };
  const value = buildBehaviorNarrative(result, {
    goal: 'SECRET-GOAL', finalState: { status: success ? 'pass' : 'fail' } as any,
  });
  assert.ok(value);
  return value;
}

function run(
  taskId: string,
  runId: string,
  success: boolean,
  harnessId = 'baseline-harness',
  overrides: Partial<HarnessRunEvidence> = {},
): HarnessRunEvidence {
  const steps = success
    ? [step(0, 'progress', 'a'.repeat(64)), step(1, 'progress', 'b'.repeat(64))]
    : [step(0, 'progress', 'a'.repeat(64)), step(1, 'no_effect', 'a'.repeat(64)), step(2, 'no_effect', 'a'.repeat(64))];
  const value = narrative(steps, success);
  return {
    taskId, runId, harnessId, success, narrative: value,
    cost: { steps: value.steps, requests: success ? 2 : 4, tokens: success ? 100 : 300, durationMs: success ? 100 : 400 },
    ...overrides,
  };
}

function mixedRuns(taskId = 'task-a'): HarnessRunEvidence[] {
  return [
    run(taskId, 'r1', false), run(taskId, 'r2', false),
    run(taskId, 'r3', true), run(taskId, 'r4', true),
  ];
}

function proposalFor(runs: HarnessRunEvidence[], seed = 'harness-seed') {
  const proposal = proposeHarnessEvolution({ runs, seed, maxChanges: 16 });
  assert.ok(proposal);
  return proposal;
}

test('harness evolution: repeated-run diagnosis is deterministic and secret-safe', () => {
  const runs = mixedRuns();
  const left = diagnoseHarnessRuns(runs);
  const right = diagnoseHarnessRuns([...runs].reverse());
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.ok(left.some(pattern => pattern.code === 'ineffective-action-loop'));
  assert.ok(left.some(pattern => pattern.code === 'final-state-failure'));
  assert.ok(left.some(pattern => pattern.code === 'excess-cost'));
  assert.ok(left.every(pattern => pattern.failedRuns >= 1));
  assert.doesNotMatch(JSON.stringify(left), /SECRET-TARGET|SECRET-PAYLOAD|SECRET-TOKEN|SECRET-GOAL|SECRET-SUMMARY|SECRET-NOTE/);
});

test('harness evolution: proposal maps patterns to closed bounded changes without applying them', () => {
  const proposal = proposalFor(mixedRuns());
  assert.equal(proposal.version, 1);
  assert.ok(proposal.patterns.length > 0);
  assert.ok(proposal.changes.length > 0);
  assert.ok(proposal.changes.every(change => change.sourcePatternIds.length === 1));
  assert.ok(proposal.changes.some(change => change.operation === 'bound-recovery-retry'));
  assert.ok(proposal.changes.some(change => change.operation === 'block-success-on-final-failure'));
  assert.match(proposal.digest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(proposal), /SECRET-TARGET|SECRET-PAYLOAD|SECRET-TOKEN|SECRET-GOAL|SECRET-SUMMARY|SECRET-NOTE/);
  assert.deepEqual(proposal, proposalFor(mixedRuns()));
});

test('harness evolution: held-out evaluation requires predictions, gains and no cost regression', () => {
  const baselineRuns = [
    run('task-a', 'r1', false), run('task-a', 'r2', false),
    run('task-b', 'r1', false), run('task-b', 'r2', false),
  ];
  const candidateRuns = [
    run('task-a', 'r1', true, 'candidate-harness'), run('task-a', 'r2', true, 'candidate-harness'),
    run('task-b', 'r1', true, 'candidate-harness'), run('task-b', 'r2', true, 'candidate-harness'),
  ];
  const proposal = proposalFor(baselineRuns);
  const evaluation = evaluateHarnessEvolution({
    baselineRuns, candidateRuns, proposal, validationTaskIds: ['task-b'], minValidationGain: 0.01,
  });
  assert.ok(evaluation);
  assert.equal(evaluation.heldOut, true);
  assert.equal(evaluation.verdict, 'pass');
  assert.equal(evaluation.gates.identityMatches, true);
  assert.equal(evaluation.gates.predictionsPass, true);
  assert.equal(evaluation.gates.validationGain, true);
  assert.ok(evaluation.predictionChecks.every(check => check.passed));
  assert.match(evaluation.digest, /^[a-f0-9]{64}$/);
});

test('harness evolution: same-task replay can check predictions but remains inconclusive', () => {
  const baselineRuns = mixedRuns();
  const candidateRuns = baselineRuns.map(item => run(item.taskId, item.runId, true, 'candidate-harness'));
  const proposal = proposalFor(baselineRuns);
  const evaluation = evaluateHarnessEvolution({ baselineRuns, candidateRuns, proposal });
  assert.ok(evaluation);
  assert.equal(evaluation.heldOut, false);
  assert.equal(evaluation.verdict, 'inconclusive');
  assert.equal(evaluation.gates.predictionsPass, true);
  assert.ok(evaluation.reasonCodes.includes('same-task-replay-not-held-out'));
});

test('harness evolution: malformed evidence and tampered proposals fail closed', () => {
  const valid = mixedRuns();
  const wrongSuccess = run('task-a', 'r5', true);
  wrongSuccess.narrative = narrative([step(0, 'no_effect', 'a'.repeat(64))], false);
  assert.equal(diagnoseHarnessRuns([...valid, wrongSuccess]), null);
  assert.equal(diagnoseHarnessRuns([valid[0]!, valid[0]!]), null);
  assert.equal(diagnoseHarnessRuns([run('task-a', 'r1', false, 'h1'), run('task-a', 'r2', false, 'h2')]), null);
  const wrongCost = run('task-a', 'r1', false);
  wrongCost.cost.steps++;
  assert.equal(diagnoseHarnessRuns([wrongCost, run('task-a', 'r2', false)]), null);
  const tamperedNarrative = structuredClone(valid[0]!);
  tamperedNarrative.narrative.goal = 'tampered';
  assert.equal(diagnoseHarnessRuns([tamperedNarrative, valid[1]!, valid[2]!, valid[3]!]), null);
  const proposal = proposalFor(valid);
  const tampered = structuredClone(proposal);
  tampered.changes[0]!.parameters.maxRetries = 99;
  assert.equal(evaluateHarnessEvolution({
    baselineRuns: valid,
    candidateRuns: valid.map(item => run(item.taskId, item.runId, true, 'candidate-harness')),
    proposal: tampered,
  }), null);
  assert.equal(evaluateHarnessEvolution({
    baselineRuns: valid,
    candidateRuns: valid.map(item => run(item.taskId, item.runId, true, 'candidate-harness')),
    proposal,
    validationTaskIds: ['task-a'],
  }), null);
});

test('harness evolution: all-success evidence yields no failure proposal and bounds are explicit', () => {
  const successful = [run('task-a', 'r1', true), run('task-a', 'r2', true)];
  assert.deepEqual(diagnoseHarnessRuns(successful), []);
  const proposal = proposeHarnessEvolution({ runs: successful, seed: 's' });
  assert.ok(proposal);
  assert.equal(proposal.patterns.length, 0);
  assert.equal(proposal.changes.length, 0);
  assert.ok(proposal.audit.reasonCodes.includes('no-patterns'));
  const bounded = proposeHarnessEvolution({ runs: mixedRuns(), seed: 's', maxChanges: 1 });
  assert.ok(bounded);
  assert.equal(bounded.changes.length, 1);
  assert.equal(bounded.audit.truncated, true);
  assert.equal(proposeHarnessEvolution({ runs: mixedRuns(), seed: '   ' }), null);
  assert.equal(proposeHarnessEvolution({ runs: mixedRuns(), seed: 's', minPatternConfidence: 2 }), null);
});
