import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  ContinuationCarrierLedger,
  ContinuationCompactionGate,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  TaskStateLedger,
  auditContinuationCompaction,
  verifyContinuationCompactionSnapshot,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ContinuationCompactionGatePort } from '../src/autonomy/continuationCompaction.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { inspectionConfig as config, inspectionLoopDeps as loopDeps, inspect } from './lib/autonomyLoop.ts';

function failGate(): ContinuationCompactionGatePort {
  const value = auditContinuationCompaction({});
  assert.equal(verifyContinuationCompactionSnapshot(value), true);
  return {
    audit: () => structuredClone(value),
    snapshot: () => structuredClone(value),
    reset: () => {},
  };
}

test('continuation compaction integration: default off adds no stack port, policy context, result, or anchor', async () => {
  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const stack = buildAutonomyStack(config({ autonomyContinuationCompaction: false }), deps);
  assert.equal(stack.continuationCompaction, undefined);
  assert.equal(deps.continuationCompaction, undefined);

  let seen: PolicyContext['continuationCompaction'];
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    continuationCarriers: new ContinuationCarrierLedger({ now: () => 1_000 }),
    policy: { decide: async ctx => { seen = ctx.continuationCompaction; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'continuationCompaction'), false);
  const offAnchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(offAnchor.state_anchor, 'continuation_compaction'), false);
});

test('continuation compaction integration: opt-in construction is dependency-gated and explicit injection wins', () => {
  const missingCarriers = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyContinuationCompaction: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingCarriers.continuationCompaction, undefined);

  const missingTask = buildAutonomyStack(config({
    autonomyEvidenceGraph: true, autonomyContinuationCarriers: true, autonomyContinuationCompaction: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingTask.continuationCompaction, undefined);

  const missingGraph = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyContinuationCarriers: true, autonomyContinuationCompaction: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingGraph.continuationCompaction, undefined);

  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyContinuationCarriers: true,
    autonomyContinuationCompaction: true,
  }), deps);
  assert.ok(on.continuationCompaction instanceof ContinuationCompactionGate);
  assert.equal(deps.continuationCompaction, on.continuationCompaction);

  const injected = new ContinuationCompactionGate();
  const explicit = buildAutonomyStack(config({ autonomyContinuationCompaction: false }), {
    now: () => 1_000, sleep: async () => {}, continuationCompaction: injected,
  });
  assert.equal(explicit.continuationCompaction, injected);
});

test('continuation compaction integration: missing dependencies fail before perception or physical action', async () => {
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  for (const overrides of [
    {},
    { autonomyContinuationCarriers: true, autonomyTaskStateLedger: true },
    { autonomyContinuationCarriers: true, autonomyEvidenceGraph: true },
  ]) {
    let captures = 0;
    const store = new PilotStore();
    const token = store.begin(spec, 0)!;
    const out = await runPilotLoop({
      toolName: 'autonomous_run',
      config: config({ autonomyContinuationCompaction: true, ...overrides }),
      deps: { now: () => 0, sleep: async () => {}, capture: async () => { captures++; return Buffer.from([1]); } },
      spec,
      goalMachine: new GoalStateMachine(spec, () => 0),
      store,
      token,
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.status, 'FAILED');
    assert.match(parsed.state_anchor.error, /continuation compaction integrity requires/i);
    assert.equal(captures, 0);
  }
});

test('continuation compaction integration: custom policy receives a secret-safe summary and final snapshot is verifiable', async () => {
  const contexts: Array<PolicyContext['continuationCompaction']> = [];
  let physicalDispatches = 0;
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    continuationCarriers: new ContinuationCarrierLedger({ now: () => 1_000 }),
    continuationCompaction: new ContinuationCompactionGate(),
    policy: { decide: async ctx => { contexts.push(ctx.continuationCompaction); return { action: inspect(), uncertain: false, degraded: false }; } },
    execute: async () => { physicalDispatches++; return { outcome: 'no_effect', physicalDispatches: 0 }; },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(physicalDispatches, 1);
  assert.ok(contexts.length > 0);
  assert.ok(contexts.every(context => context !== undefined));
  assert.equal(contexts[0]?.critical, 0);
  assert.ok(result.continuationCompaction);
  assert.equal(verifyContinuationCompactionSnapshot(result.continuationCompaction), true);
  assert.doesNotMatch(JSON.stringify(result.continuationCompaction), /SECRET-GOAL|SECRET-CRITERION|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
});

test('continuation compaction integration: critical audit failure blocks policy and physical dispatch', async () => {
  let policyCalls = 0;
  let executeCalls = 0;
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    continuationCarriers: new ContinuationCarrierLedger({ now: () => 1_000 }),
    continuationCompaction: failGate(),
    policy: { decide: async () => { policyCalls++; return { action: inspect(), uncertain: false, degraded: false }; } },
    execute: async () => { executeCalls++; return { outcome: 'no_effect', physicalDispatches: 0 }; },
  }));
  assert.equal(policyCalls, 0);
  assert.equal(executeCalls, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.escalateReason, 'continuation-compaction');
  assert.equal(result.steps, 1);
  assert.equal(result.trajectory[0]?.outcome, 'error');
  assert.equal(result.trajectory[0]?.physicalDispatches, 0);
  assert.ok(result.continuationCompaction);
  assert.equal(verifyContinuationCompactionSnapshot(result.continuationCompaction), true);
});

test('continuation compaction integration: throwing gate fails closed before policy', async () => {
  let policyCalls = 0;
  const throwing: ContinuationCompactionGatePort = {
    audit: () => { throw new Error('SECRET-FAULT'); },
    snapshot: () => { throw new Error('SECRET-FAULT'); },
    reset: () => { throw new Error('SECRET-FAULT'); },
  };
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    continuationCarriers: new ContinuationCarrierLedger({ now: () => 1_000 }),
    continuationCompaction: throwing,
    policy: { decide: async () => { policyCalls++; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(policyCalls, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.escalateReason, 'continuation-compaction');
  assert.equal(result.steps, 1);
  assert.equal(result.trajectory[0]?.physicalDispatches, 0);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 1_000)!;
  const goal = new GoalStateMachine(spec, () => 1_000);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName,
    config: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyContinuationCarriers: true,
      autonomyContinuationCompaction: enabled,
    }),
    deps: { now: () => 1_000, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('continuation compaction integration: autonomous_run and autonomy_resume anchors carry a verifiable snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const value = out.state_anchor.continuation_compaction;
    assert.ok(value, toolName);
    assert.equal(verifyContinuationCompactionSnapshot(value), true);
    assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
  }
});

test('continuation compaction integration: trust-vetoed anchor retains a verifiable snapshot', async () => {
  class ContradictoryTaskState extends TaskStateLedger {
    override recordFinalState(observation: Parameters<TaskStateLedger['recordFinalState']>[0]): void {
      super.recordFinalState({ ...observation, status: 'fail' });
    }
  }
  const store = new PilotStore();
  const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const token = store.begin(spec, 1_000)!;
  const goal = new GoalStateMachine(spec, () => 1_000);
  goal.recordAll('met');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphAudit: true,
      autonomyContinuationCarriers: true,
      autonomyContinuationCompaction: true,
      autonomyTrajectoryTrustGate: true,
    }),
    deps: {
      now: () => 1_000,
      sleep: async () => {},
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 8, height: 8 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [{ label: 'text:saved', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, confidence: 0.99 }],
      groundVlm: async () => [],
      taskState: new ContradictoryTaskState({ now: () => 1_000 }),
      finalStateObserver: async () => ({ status: 'pass' }),
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.status, 'FAILED');
  assert.match(String(parsed.state_anchor.error), /Trajectory trust gate failed/);
  assert.equal(parsed.state_anchor.resume_token, undefined);
  assert.equal(verifyContinuationCompactionSnapshot(parsed.state_anchor.continuation_compaction), true);
});
