import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDistProbe } from './lib/distProbe.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  SEMANTIC_UPDATE_ARBITRATION_LIMITS,
  arbitrateSemanticUpdateBatch,
  digestSemanticUpdate,
} = require('../dist/autonomy/semanticUpdateArbitration.js');

const update = (overrides: Record<string, unknown> = {}) => ({
  id: 'u1',
  source: 'teamchat',
  receivedAt: 1_000,
  goal: 'submit',
  text: 'owner changed',
  amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }],
  ...overrides,
});

test('dist semantic update arbitration: published core is deterministic, bounded and secret-safe', () => {
  assert.equal(SEMANTIC_UPDATE_ARBITRATION_LIMITS.maxBatch, 256);
  const first = update();
  const plan = arbitrateSemanticUpdateBatch({
    goal: 'submit',
    successCriteria: ['owner:Alice', 'saved:no'],
    updates: [first, update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] })],
  });
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.summary.reasonCodes, ['conflicting-base']);
  assert.deepEqual(plan.apply, []);
  assert.equal(plan.summary.resultCriteriaDigest, null);
  assert.equal(digestSemanticUpdate(first as never), digestSemanticUpdate({ ...first } as never));
  assert.doesNotMatch(JSON.stringify(plan.summary), /owner:Alice|owner:Bob|owner:Carol|teamchat/);
});

test('dist semantic update arbitration: published autonomy loop blocks conflict before dispatch', () => {
  const goalUrl = new URL('../dist/autonomy/goalState.js', import.meta.url).href;
  const loopUrl = new URL('../dist/autonomy/autoPilot.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { GoalStateMachine } = await import(${JSON.stringify(goalUrl)});
    const { runAutonomousLoop } = await import(${JSON.stringify(loopUrl)});
    const update = (overrides = {}) => ({
      id: 'u1', source: 'teamchat', receivedAt: 1_000, goal: 'submit', text: 'owner changed',
      amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }], ...overrides,
    });
    const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:no'], maxSteps: 2 }, () => 1_000);
    let executions = 0;
    let acknowledgements = 0;
    const result = await runAutonomousLoop({
      goal,
      perceive: async () => ({ takenAt: 1_000, width: 100, height: 100, dhash: 'a'.repeat(64), elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] }),
      policy: { decide: async () => ({ action: {
        kind: 'click',
        target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
        rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
      }, uncertain: false, degraded: false }) },
      execute: async () => { executions++; return { outcome: 'progress' }; },
      sleep: async () => {},
      now: () => 1_000,
      semanticUpdates: {
        drain: async () => [update(), update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] })],
        acknowledge: async () => { acknowledgements++; },
      },
      semanticUpdateArbitration: true,
    });
    assert.equal(result.phase, 'blocked');
    assert.equal(executions, 0);
    assert.equal(acknowledgements, 0);
    assert.equal(result.semanticUpdateArbitration?.status, 'block');
    assert.deepEqual(goal.spec.successCriteria, ['owner:Alice', 'saved:no']);
  `);
});
