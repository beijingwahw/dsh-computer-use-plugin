import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildBehaviorNarrative } = require('../dist/autonomy/behaviorNarrative.js');
const { diagnoseHarnessRuns, proposeHarnessEvolution, evaluateHarnessEvolution } = require('../dist/autonomy/harnessEvolution.js');

function step(index: number, outcome: string, dhash: string) {
  return {
    stepIndex: index,
    action: {
      kind: 'click', target: { label: 'TARGET', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
      rationale: 'fixture', expectedEffect: 'changed', utility: 0.7, riskTier: 'benign',
    },
    outcome, snapshotDhash: dhash, at: 100 + index, physicalDispatches: 1,
  };
}

function run(taskId: string, runId: string, success: boolean, harnessId = 'baseline') {
  const trajectory = success
    ? [step(0, 'progress', 'a'.repeat(64)), step(1, 'progress', 'b'.repeat(64))]
    : [step(0, 'progress', 'a'.repeat(64)), step(1, 'no_effect', 'a'.repeat(64)), step(2, 'no_effect', 'a'.repeat(64))];
  const result = {
    phase: success ? 'achieved' : 'failed', steps: trajectory.length, durationMs: trajectory.length * 10,
    trajectory, summary: 'fixture', escalated: false,
  };
  const narrative = buildBehaviorNarrative(result, { goal: 'fixture', finalState: { status: success ? 'pass' : 'fail' } });
  assert.ok(narrative);
  return {
    taskId, runId, harnessId, success, narrative,
    cost: { steps: narrative.steps, requests: success ? 2 : 4, tokens: success ? 100 : 300, durationMs: success ? 100 : 400 },
  };
}

test('dist harness evolution: diagnosis and proposal are deterministic and proposal-only', () => {
  const runs = [
    run('task-a', 'r1', false), run('task-a', 'r2', false),
    run('task-a', 'r3', true), run('task-a', 'r4', true),
  ];
  const patterns = diagnoseHarnessRuns(runs);
  assert.ok(patterns.some((pattern: { code: string }) => pattern.code === 'ineffective-action-loop'));
  const left = proposeHarnessEvolution({ runs, seed: 'dist-seed' });
  const right = proposeHarnessEvolution({ runs: [...runs].reverse(), seed: 'dist-seed' });
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.ok(left.changes.length > 0);
  assert.match(left.digest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(left), /TARGET/);
});

test('dist harness evolution: held-out evaluation passes and same-task replay stays inconclusive', () => {
  const baselineRuns = [
    run('task-a', 'r1', false), run('task-a', 'r2', false),
    run('task-b', 'r1', false), run('task-b', 'r2', false),
  ];
  const candidateRuns = [
    run('task-a', 'r1', true, 'candidate'), run('task-a', 'r2', true, 'candidate'),
    run('task-b', 'r1', true, 'candidate'), run('task-b', 'r2', true, 'candidate'),
  ];
  const proposal = proposeHarnessEvolution({ runs: baselineRuns, seed: 'dist-seed' });
  assert.ok(proposal);
  const heldOut = evaluateHarnessEvolution({ baselineRuns, candidateRuns, proposal, validationTaskIds: ['task-b'] });
  assert.ok(heldOut);
  assert.equal(heldOut.verdict, 'pass');
  assert.equal(heldOut.gates.predictionsPass, true);
  const replayRuns = baselineRuns.map(item => run(item.taskId, item.runId, true, 'candidate'));
  const replay = evaluateHarnessEvolution({ baselineRuns, candidateRuns: replayRuns, proposal });
  assert.ok(replay);
  assert.equal(replay.verdict, 'inconclusive');
  assert.equal(replay.heldOut, false);
});

test('dist harness evolution: malformed evidence and tampered proposals fail closed', () => {
  const runs = [run('task-a', 'r1', false), run('task-a', 'r2', false)];
  const wrong = run('task-a', 'r3', true);
  wrong.narrative.finalState.status = 'fail';
  assert.equal(diagnoseHarnessRuns([...runs, wrong]), null);
  const proposal = proposeHarnessEvolution({ runs, seed: 'dist-seed' });
  assert.ok(proposal);
  const tampered = structuredClone(proposal);
  tampered.audit.runCount = 99;
  assert.equal(evaluateHarnessEvolution({
    baselineRuns: runs,
    candidateRuns: runs.map(item => run(item.taskId, item.runId, true, 'candidate')),
    proposal: tampered,
  }), null);
});
