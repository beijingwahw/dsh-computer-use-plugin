import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { Config } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  ClaimSupportGate,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  TaskStateLedger,
  TaskStateEvidenceProjector,
  evaluateClaimSupport,
  verifyClaimSupportSnapshot,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ClaimSupportGatePort } from '../src/autonomy/claimSupport.ts';
import type { FinalStateObservation } from '../src/autonomy/runtime.deps.ts';
import { inspectionConfig as config, inspectionLoopDeps as loopDeps } from './lib/autonomyLoop.ts';

const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'white' } }).png().toBuffer();

function failGate(): ClaimSupportGatePort {
  const value = evaluateClaimSupport({});
  assert.equal(verifyClaimSupportSnapshot(value), true);
  return {
    evaluate: () => structuredClone(value),
    snapshot: () => structuredClone(value),
    reset: () => {},
  };
}

async function runTool(options: {
  toolName?: 'autonomous_run' | 'autonomy_resume';
  cfg?: Config;
  finalState?: FinalStateObservation;
  ledger?: TaskStateLedger;
  blocker?: boolean;
} = {}): Promise<Record<string, any>> {
  const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const store = new PilotStore();
  const token = store.begin(spec, 1_000)!;
  const goal = new GoalStateMachine(spec, () => 1_000);
  if (options.blocker === true) goal.addBlocker('stop');
  else goal.recordAll('met');
  const out = await runPilotLoop({
    toolName: options.toolName ?? 'autonomous_run',
    config: options.cfg ?? config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyTaskStateEvidence: true,
      autonomyClaimSupportGate: true,
    }),
    deps: {
      now: () => 1_000,
      sleep: async () => {},
      capture: async () => png,
      imageSize: async () => ({ width: 8, height: 8 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [{ label: 'text:saved', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, confidence: 0.99 }],
      groundVlm: async () => [],
      ...(options.ledger ? { taskState: options.ledger } : {}),
      finalStateObserver: async () => options.finalState ?? {
        status: 'pass',
        checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
      },
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('claim support integration: default off adds no stack port, result, or anchor', async () => {
  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const stack = buildAutonomyStack(config({ autonomyClaimSupportGate: false }), deps);
  assert.equal(stack.claimSupportGate, undefined);
  assert.equal(deps.claimSupportGate, undefined);

  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    taskStateEvidence: new TaskStateEvidenceProjector(new EvidenceGraph({ now: () => 1_000 }), { now: () => 1_000 }),
  }));
  assert.equal(Object.hasOwn(result, 'claimSupport'), false);
  const anchor = await runTool({
    cfg: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyTaskStateEvidence: true,
      autonomyClaimSupportGate: false,
    }),
  });
  assert.equal(Object.hasOwn(anchor.state_anchor, 'claim_support'), false);
});

test('claim support integration: construction is dependency-gated and explicit injection wins', () => {
  const missingTask = buildAutonomyStack(config({
    autonomyEvidenceGraph: true, autonomyTaskStateEvidence: true, autonomyClaimSupportGate: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingTask.claimSupportGate, undefined);

  const missingGraph = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyTaskStateEvidence: true, autonomyClaimSupportGate: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingGraph.claimSupportGate, undefined);

  const missingProjector = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyClaimSupportGate: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingProjector.claimSupportGate, undefined);

  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyTaskStateEvidence: true,
    autonomyClaimSupportGate: true,
  }), deps);
  assert.ok(on.claimSupportGate instanceof ClaimSupportGate);
  assert.equal(deps.claimSupportGate, on.claimSupportGate);

  const injected = new ClaimSupportGate();
  const explicit = buildAutonomyStack(config({ autonomyClaimSupportGate: false }), {
    now: () => 1_000, sleep: async () => {}, claimSupportGate: injected,
  });
  assert.equal(explicit.claimSupportGate, injected);
});

test('claim support integration: missing dependencies fail before perception or physical action', async () => {
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  for (const overrides of [
    {},
    { autonomyTaskStateLedger: true, autonomyEvidenceGraph: true },
    { autonomyTaskStateLedger: true, autonomyTaskStateEvidence: true },
    { autonomyEvidenceGraph: true, autonomyTaskStateEvidence: true },
  ]) {
    let captures = 0;
    const store = new PilotStore();
    const token = store.begin(spec, 0)!;
    const out = await runPilotLoop({
      toolName: 'autonomous_run',
      config: config({ autonomyClaimSupportGate: true, ...overrides }),
      deps: { now: () => 0, sleep: async () => {}, capture: async () => { captures++; return png; } },
      spec,
      goalMachine: new GoalStateMachine(spec, () => 0),
      store,
      token,
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.status, 'FAILED');
    assert.match(parsed.state_anchor.error, /Claim support integrity requires/i);
    assert.equal(captures, 0);
  }
});

test('claim support integration: valid checkpoint support allows achieved', async () => {
  const out = await runTool();
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.phase, 'achieved');
  assert.equal(out.state_anchor.claim_support.verdict, 'pass');
  assert.equal(out.state_anchor.claim_support.summary.supported, 1);
  assert.equal(verifyClaimSupportSnapshot(out.state_anchor.claim_support), true);
  assert.doesNotMatch(JSON.stringify(out.state_anchor.claim_support), /SECRET-GOAL|SECRET-CRITERION|SECRET-EVIDENCE|host:0/);
});

test('claim support integration: missing support vetoes achieved to failed', async () => {
  const out = await runTool({ finalState: { status: 'pass' } });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /终局 failed/);
  assert.equal(out.state_anchor.claim_support.verdict, 'fail');
  assert.ok(out.state_anchor.claim_support.diagnostics.some((row: { code: string }) => row.code === 'support-missing'));
  assert.equal(verifyClaimSupportSnapshot(out.state_anchor.claim_support), true);
});

test('claim support integration: throwing gate fails closed before publishing achieved', async () => {
  const throwing: ClaimSupportGatePort = {
    evaluate: () => { throw new Error('SECRET-FAULT'); },
    snapshot: () => { throw new Error('SECRET-FAULT'); },
    reset: () => { throw new Error('SECRET-FAULT'); },
  };
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const taskState = new TaskStateLedger({ now: () => 1_000 });
  const goal = new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 }, () => 1_000);
  goal.recordAll('met');
  const result = await runAutonomousLoop(loopDeps({
    goal,
    taskState,
    evidenceGraph: graph,
    taskStateEvidence: new TaskStateEvidenceProjector(graph, { now: () => 1_000 }),
    claimSupportGate: throwing,
    finalStateObserver: async () => ({
      status: 'pass',
      checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
    }),
  }));
  assert.equal(result.phase, 'failed');
  assert.equal(result.claimSupport?.verdict, 'fail');
  assert.equal(result.claimSupport?.diagnostics[0]?.code, 'invalid-input');
  assert.equal(verifyClaimSupportSnapshot(result.claimSupport), true);
});

test('claim support integration: autonomous_run and autonomy_resume anchors carry a verifiable snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runTool({ toolName, blocker: true });
    const value = out.state_anchor.claim_support;
    assert.ok(value, toolName);
    assert.equal(verifyClaimSupportSnapshot(value), true);
    assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-EVIDENCE|host:0/);
  }
});

test('claim support integration: trust-vetoed anchor retains a verifiable snapshot', async () => {
  class ContradictoryTaskState extends TaskStateLedger {
    override recordFinalState(observation: FinalStateObservation): void {
      super.recordFinalState({ ...observation, status: 'fail' });
    }
  }
  const out = await runTool({
    ledger: new ContradictoryTaskState({ now: () => 1_000 }),
    cfg: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyTaskStateEvidence: true,
      autonomyEvidenceGraphAudit: true,
      autonomyClaimSupportGate: true,
      autonomyTrajectoryTrustGate: true,
    }),
  });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /Trajectory trust gate failed/);
  assert.equal(out.state_anchor.resume_token, undefined);
  assert.equal(verifyClaimSupportSnapshot(out.state_anchor.claim_support), true);
});
