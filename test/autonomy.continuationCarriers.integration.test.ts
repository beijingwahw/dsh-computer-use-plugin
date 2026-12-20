import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  ContinuationCarrierLedger,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import {
  verifyContinuationCarrierSnapshot,
  type ContinuationCarrierLedgerPort,
} from '../src/autonomy/continuationCarriers.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { inspectionConfig as config, inspectionLoopDeps as loopDeps, inspect } from './lib/autonomyLoop.ts';

test('continuation integration: default off adds no stack port, policy context, result, or anchor', async () => {
  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const stack = buildAutonomyStack(config({ autonomyContinuationCarriers: false }), deps);
  assert.equal(stack.continuationCarriers, undefined);
  assert.equal(deps.continuationCarriers, undefined);

  let seen: PolicyContext['continuation'];
  const result = await runAutonomousLoop(loopDeps({
    taskState: new (await import('../src/autonomy/taskState.ts')).TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    policy: { decide: async ctx => { seen = ctx.continuation; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'continuationCarriers'), false);

  const offAnchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(offAnchor.state_anchor, 'continuation_carriers'), false);
});

test('continuation integration: opt-in requires both dependencies and explicit injection wins', () => {
  const missingGraph = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: false, autonomyContinuationCarriers: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingGraph.continuationCarriers, undefined);

  const missingTask = buildAutonomyStack(config({
    autonomyTaskStateLedger: false, autonomyEvidenceGraph: true, autonomyContinuationCarriers: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingTask.continuationCarriers, undefined);

  const onDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyContinuationCarriers: true,
  }), onDeps);
  assert.ok(on.continuationCarriers instanceof ContinuationCarrierLedger);
  assert.equal(onDeps.continuationCarriers, on.continuationCarriers);

  const injected = new ContinuationCarrierLedger({ now: () => 1_000 });
  const explicit = buildAutonomyStack(config({ autonomyContinuationCarriers: false }), {
    now: () => 1_000, sleep: async () => {}, continuationCarriers: injected,
  });
  assert.equal(explicit.continuationCarriers, injected);
});

test('continuation integration: custom policy receives a secret-safe summary and final snapshot is verifiable', async () => {
  const contexts: Array<PolicyContext['continuation']> = [];
  let physicalDispatches = 0;
  const result = await runAutonomousLoop(loopDeps({
    taskState: new (await import('../src/autonomy/taskState.ts')).TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    evidenceGraphAudit: true,
    continuationCarriers: new ContinuationCarrierLedger({ now: () => 1_000 }),
    policy: { decide: async ctx => { contexts.push(ctx.continuation); return { action: inspect(), uncertain: false, degraded: false }; } },
    execute: async () => { physicalDispatches++; return { outcome: 'no_effect', physicalDispatches: 0 }; },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(physicalDispatches, 1);
  assert.ok(contexts.length > 0);
  assert.ok(contexts.every(context => context !== undefined));
  assert.equal(contexts[0]?.taskRevision, 2);
  assert.deepEqual(contexts[0]?.unmetCriteria, [0]);
  assert.doesNotMatch(JSON.stringify(contexts), /SECRET-GOAL|SECRET-CRITERION|SECRET-RATIONALE|SECRET-EFFECT/);
  assert.ok(result.continuationCarriers);
  assert.equal(verifyContinuationCarrierSnapshot(result.continuationCarriers), true);
  assert.match(result.continuationCarriers.executionContext.behaviorNarrativeDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(result.continuationCarriers.liveTail.actions.length, 1);
  assert.doesNotMatch(JSON.stringify(result.continuationCarriers), /SECRET-GOAL|SECRET-CRITERION|SECRET-RATIONALE|SECRET-EFFECT/);
});

test('continuation integration: throwing sidecar never changes the autonomous outcome', async () => {
  const throwing: ContinuationCarrierLedgerPort = {
    fold: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({
    taskState: new (await import('../src/autonomy/taskState.ts')).TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    continuationCarriers: throwing,
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(Object.hasOwn(result, 'continuationCarriers'), false);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName,
    config: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphAudit: true,
      autonomyContinuationCarriers: enabled,
      autonomyBehaviorNarrative: true,
    }),
    deps: { now: () => 0, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('continuation integration: autonomous_run and autonomy_resume anchors carry the final narrative-bound snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const snapshot = out.state_anchor.continuation_carriers;
    assert.ok(snapshot, toolName);
    assert.equal(verifyContinuationCarrierSnapshot(snapshot), true);
    assert.equal(snapshot.executionContext.behaviorNarrativeDigest, out.state_anchor.behavior_narrative.digest);
    assert.match(snapshot.evidence.auditDigest, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-GOAL|SECRET-CRITERION|approval_token|payload|screenshot/i);
  }
});
