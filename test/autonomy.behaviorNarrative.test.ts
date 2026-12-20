import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { GoalStateMachine, PilotStore } from '../src/autonomy/index.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

async function run(enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({
      autonomyEnabled: true,
      autonomyBehaviorNarrative: enabled,
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      enableProphecy: false,
      enableSelfModel: false,
      enableEpistemicGate: false,
    }),
    deps: { now: () => 0, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy behavior narrative: default off preserves the historical anchor shape', async () => {
  const out = await run(false);
  assert.equal(Object.hasOwn(out.state_anchor, 'behavior_narrative'), false);
});

test('autonomy behavior narrative: opt-in returns a bounded secret-safe narrative', async () => {
  const out = await run(true);
  const narrative = out.state_anchor.behavior_narrative;
  assert.ok(narrative);
  assert.equal(narrative.version, 1);
  assert.equal(narrative.goal, 'g');
  assert.equal(narrative.steps, 0);
  assert.equal(narrative.retainedSteps, 0);
  assert.match(narrative.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(narrative), /approval_token|payload|screenshot/i);
});
