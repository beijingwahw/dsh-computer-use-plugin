import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { GoalStateMachine, PilotStore, TaskStateLedger } from '../src/autonomy/index.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import type { FinalStateObservation } from '../src/autonomy/runtime.deps.ts';
import sharp from 'sharp';

const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'white' } }).png().toBuffer();

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Record<string, unknown> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 1,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyEvidenceGraphAudit: true,
    autonomyTrajectoryTrustGate: true,
    ...overrides,
  });
}

async function run(overrides: {
  cfg?: ConfigType;
  ledger?: TaskStateLedger;
  finalState?: FinalStateObservation;
} = {}): Promise<Record<string, any>> {
  const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const store = new PilotStore();
  const token = store.begin(spec, 1_000)!;
  const goal = new GoalStateMachine(spec, () => 1_000);
  goal.recordAll('met');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: overrides.cfg ?? config(),
    deps: {
      now: () => 1_000,
      sleep: async () => {},
      capture: async () => png,
      readWords: async () => [{ label: 'text:saved', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, confidence: 0.99 }],
      groundVlm: async () => [],
      ...(overrides.ledger ? { taskState: overrides.ledger } : {}),
      finalStateObserver: async () => overrides.finalState ?? { status: 'pass' },
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy trajectory trust gate: default off preserves the historical anchor shape', async () => {
  const out = await run({ cfg: config({ autonomyTrajectoryTrustGate: false }) });
  assert.equal(Object.hasOwn(out.state_anchor, 'trajectory_trust'), false);
});

test('autonomy trajectory trust gate: consistent independent sources allow achieved', async () => {
  const out = await run();
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.equal(out.state_anchor.trajectory_trust.ok, true);
  assert.equal(out.state_anchor.trajectory_trust.finalPhase, 'achieved');
  assert.equal(out.state_anchor.trajectory_trust.sources.finalStateStatus, 'pass');
  assert.match(out.state_anchor.trajectory_trust.digest, /^[0-9a-f]{64}$/);
});

test('autonomy trajectory trust gate: cross-source contradiction vetoes achieved to failed', async () => {
  class ContradictoryLedger extends TaskStateLedger {
    override recordFinalState(observation: FinalStateObservation): void {
      super.recordFinalState({ ...observation, status: 'fail' });
    }
  }
  const out = await run({ ledger: new ContradictoryLedger({ now: () => 1_000 }) });
  assert.equal(out.status, 'FAILED');
  assert.equal(out.state_anchor.trajectory_trust.ok, false);
  assert.equal(out.state_anchor.trajectory_trust.finalPhase, 'failed');
  assert.ok(out.state_anchor.trajectory_trust.violations.some((item: { code: string }) => item.code === 'task-state-final-mismatch'));
  assert.match(String(out.state_anchor.error), /Trajectory trust gate failed/);
  assert.equal(out.state_anchor.resume_token, undefined);
});

test('autonomy trajectory trust gate: missing dependencies fail before dispatch', async () => {
  const out = await run({ cfg: config({ autonomyEvidenceGraphAudit: false }) });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /autonomyEvidenceGraphAudit/);
  assert.match(String(out.next_step), /no action was executed/);
});
