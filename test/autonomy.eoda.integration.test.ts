import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  createExecute,
  EodaPendingActionLedger,
  EodaRuntime,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  TaskStateLedger,
  verifyEodaSnapshot,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { EodaAssessmentPort, EodaAssessmentRequest, EodaChangeSourcePort } from '../src/autonomy/eodaRuntime.ts';
import type { EodaReconcileAssessment } from '../src/autonomy/eodaLedger.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyAction, PolicyContext } from '../src/autonomy/policyEngine.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;
const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';

function config(overrides: Partial<Config> = {}): Config {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 2,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    enableEpistemicGate: false,
    ...overrides,
  });
}

function snapshot(): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 100 });
}

function clickAction(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'SECRET-TARGET', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
}

function inspect(): PolicyAction {
  return { kind: 'inspect', rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.4, riskTier: 'benign' };
}

function sessionDigest(seed: string): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex');
}

function graphFor(sessionId = SESSION, surface: string | null = SURFACE): EvidenceGraph {
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId, surface, at: 100,
  });
  return graph;
}

function assessorFor(operation: 'valid' | 'invalid' | 'unknown' = 'valid'): EodaAssessmentPort {
  return {
    assess(input: EodaAssessmentRequest): EodaReconcileAssessment {
      return {
        assessedAt: input.now,
        basedOnObservationIds: input.observationIds,
        operation,
        ...(operation === 'invalid' ? { operationReasonCode: 'operation-invalid' } : {}),
        arguments: input.proposal.arguments.map(argument => argument.status === 'unbound'
          ? { nameDigest: argument.nameDigest, status: 'unbound' }
          : {
              nameDigest: argument.nameDigest,
              status: 'fresh',
              resolvedValueDigest: argument.valueDigest,
              sourceObservationId: argument.sourceObservationId,
            }),
        evidenceRefs: input.proposal.evidenceNodeIds,
      };
    },
  };
}

function runtimeFor(overrides: Partial<RuntimeDeps> = {}): RuntimeDeps & { spec: { goal: string; successCriteria: string[] } } {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => 'b'.repeat(16),
    readWords: async () => [],
    now: () => 100,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    evidenceSurface: () => SURFACE,
    eodaSessionId: SESSION,
    spec: { goal: 'SECRET-GOAL', successCriteria: [] },
    ...overrides,
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 2 }, () => 100),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: inspect(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 0 }),
    sleep: async () => {},
    now: () => 100,
    ...overrides,
  };
}

function eodaFixture(assessor = assessorFor(), changeSource?: EodaChangeSourcePort) {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, now: () => 100 });
  const runtime = new EodaRuntime({
    ledger, assessor, evidenceGraph: graph, sessionId: SESSION, surface: SURFACE, now: () => 100,
    ...(changeSource !== undefined ? { changeSource } : {}),
  });
  return { graph, ledger, runtime };
}

test('EODA integration: default off adds no runtime evidence, policy context, result, or anchor', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const execute = createExecute(runtimeFor());
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out, 'eodaEvidence'), false);

  let seen: PolicyContext['eoda'];
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async ctx => { seen = ctx.eoda; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'eoda'), false);
  const anchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(anchor.state_anchor, 'eoda_ledger'), false);
});

test('EODA integration: opt-in construction is dependency-gated and explicit injection wins', () => {
  const missingAssessor = buildAutonomyStack(config({ autonomyEodaLedger: true, autonomyEvidenceGraph: true }), { now: () => 100 });
  assert.equal(missingAssessor.eodaRuntime, undefined);
  const missingGraph = buildAutonomyStack(config({ autonomyEodaLedger: true }), { now: () => 100, eodaAssessor: assessorFor() });
  assert.equal(missingGraph.eodaRuntime, undefined);

  const deps: RuntimeDeps = { now: () => 100, eodaAssessor: assessorFor(), evidenceSurface: () => SURFACE };
  const stack = buildAutonomyStack(config({ autonomyEodaLedger: true, autonomyEvidenceGraph: true }), deps);
  assert.ok(stack.eodaLedger instanceof EodaPendingActionLedger);
  assert.ok(stack.eodaRuntime instanceof EodaRuntime);
  assert.equal(deps.eodaLedger, stack.eodaLedger);
  assert.equal(deps.eodaRuntime, stack.eodaRuntime);

  const injected = eodaFixture().runtime;
  const explicit = buildAutonomyStack(config({ autonomyEodaLedger: false }), {
    now: () => 100, eodaRuntime: injected, evidenceGraph: graphFor(), eodaAssessor: assessorFor(),
  });
  assert.equal(explicit.eodaRuntime, injected);
});

test('EODA integration: missing host dependencies fail before perception or physical action', async () => {
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  for (const deps of [
    {},
    { eodaAssessor: assessorFor() },
    { evidenceGraph: graphFor() },
  ]) {
    let captures = 0;
    const store = new PilotStore();
    const token = store.begin(spec, 0)!;
    const out = await runPilotLoop({
      toolName: 'autonomous_run',
      config: config({ autonomyEodaLedger: true }),
      deps: { now: () => 0, sleep: async () => {}, capture: async () => { captures++; return Buffer.from([1]); }, ...deps },
      spec,
      goalMachine: new GoalStateMachine(spec, () => 0),
      store,
      token,
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.status, 'FAILED');
    assert.match(parsed.state_anchor.error, /EODA requires/i);
    assert.equal(captures, 0);
  }
});

test('EODA integration: autoPilot records O/proposal/D/A and exposes a secret-safe policy summary', async () => {
  const { ledger, runtime } = eodaFixture();
  let seen: PolicyContext['eoda'];
  let calls = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 }, () => 100),
    evidenceGraph: graphFor(),
    eodaRuntime: runtime,
    eodaSessionId: SESSION,
    evidenceSurface: () => SURFACE,
    policy: { decide: async ctx => { seen = ctx.eoda; return { action: clickAction(), uncertain: false, degraded: false }; } },
    execute: async () => { calls++; return { outcome: 'progress', physicalDispatches: 1 }; },
  }));
  assert.equal(calls, 1);
  assert.equal(seen?.byKind.O, 1);
  const value = result.eoda;
  assert.ok(value);
  assert.equal(value.events.map(event => event.kind).join(','), 'O,D,A');
  assert.equal(value.pending?.phase, 'receipted');
  assert.equal(verifyEodaSnapshot(value), true);
  assert.equal(verifyEodaSnapshot(ledger.snapshot()), true);
  assert.doesNotMatch(JSON.stringify(value), /SECRET-SESSION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
});

test('EODA integration: redecide and assessor faults perform zero physical dispatch', async () => {
  for (const mode of ['redecide', 'fault'] as const) {
    const { runtime } = eodaFixture(mode === 'fault' ? { assess: () => { throw new Error('SECRET-FAULT'); } } : assessorFor('invalid'));
    let calls = 0;
    const result = await runAutonomousLoop(loopDeps({
      evidenceGraph: graphFor(),
      eodaRuntime: runtime,
      eodaSessionId: SESSION,
      evidenceSurface: () => SURFACE,
      policy: { decide: async () => ({ action: clickAction(), uncertain: false, degraded: false }) },
      execute: async () => { calls++; return { outcome: 'progress', physicalDispatches: 1 }; },
    }));
    assert.equal(calls, 0, mode);
    assert.equal(result.trajectory[0]?.outcome, 'error');
    assert.equal(result.trajectory[0]?.physicalDispatches, 0);
    assert.equal(result.eoda?.pending?.phase, 'aborted');
    if (mode === 'redecide') assert.equal(result.eoda?.lastRecommendation?.recommendation, 'redecide');
  }
});

test('EODA integration: change-source fault blocks dispatch without crashing the loop', async () => {
  const { runtime } = eodaFixture(assessorFor(), { list: () => { throw new Error('SECRET-FAULT'); } });
  let calls = 0;
  const result = await runAutonomousLoop(loopDeps({
    evidenceGraph: graphFor(), eodaRuntime: runtime, eodaSessionId: SESSION, evidenceSurface: () => SURFACE,
    policy: { decide: async () => ({ action: clickAction(), uncertain: false, degraded: false }) },
    execute: async () => { calls++; return { outcome: 'progress', physicalDispatches: 1 }; },
  }));
  assert.equal(calls, 0);
  assert.match(result.trajectory[0]?.note ?? '', /eoda:proposal-unavailable/);
  assert.equal(result.eoda?.pending, null);
  assert.equal(result.eoda?.stats.proposals, 0);
});

test('EODA integration: createExecute commits at the physical boundary and records A', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const { ledger, runtime } = eodaFixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  const execute = createExecute(runtimeFor({ eodaRuntime: runtime, evidenceGraph: graphFor() }));
  const out = await execute(clickAction());
  assert.equal(clicks, 1);
  assert.equal(out.physicalDispatches, 1);
  const value = ledger.snapshot();
  assert.equal(value.events.map(event => event.kind).join(','), 'O,D,A');
  assert.equal(value.pending?.phase, 'receipted');
  assert.equal(verifyEodaSnapshot(value), true);
});

test('EODA integration: Action Spine and input-hold boundaries record real D/A receipts', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const lifecycle = eodaFixture();
  assert.ok(lifecycle.runtime.recordObservation(snapshot()));
  assert.ok(lifecycle.runtime.propose(clickAction()));
  assert.equal((await lifecycle.runtime.reconcile())?.recommendation, 'keep');
  const lifecycleExecute = createExecute(runtimeFor({
    actionSpineLifecycle: true, eodaRuntime: lifecycle.runtime, evidenceGraph: graphFor(),
  }));
  const lifecycleOut = await lifecycleExecute(clickAction());
  assert.equal(lifecycleOut.outcome, 'progress');
  assert.equal(lifecycleOut.physicalDispatches, 1);
  assert.equal(clicks, 1);
  assert.equal(lifecycle.ledger.snapshot().events.map(event => event.kind).join(','), 'O,D,A');

  const holdAction: PolicyAction = {
    kind: 'hold_key', payload: { key: 'alt', ttl_ms: 1_000 },
    rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
  const held = eodaFixture();
  assert.ok(held.runtime.recordObservation(snapshot()));
  assert.ok(held.runtime.propose(holdAction));
  assert.equal((await held.runtime.reconcile())?.recommendation, 'keep');
  const holdExecute = createExecute(runtimeFor({
    eodaRuntime: held.runtime,
    evidenceGraph: graphFor(),
    inputHolds: {
      holdKey: async () => ({ hold_id: 'hold-key', kind: 'key', target: 'alt', ttl_ms: 1_000, held: true, dry_run: false }),
      holdMouse: async () => ({ hold_id: 'hold-mouse', kind: 'mouse', target: 'left', ttl_ms: 1_000, held: true, dry_run: false }),
      releaseHold: async holdId => ({ hold_id: holdId, released: true, reason: 'explicit' }),
      releaseAllHolds: async () => ({ released: 1, hold_ids: ['hold-key'], reason: 'complete' }),
      getInputHolds: async () => [],
      getInputHoldAudit: async () => [],
    },
  }));
  const holdOut = await holdExecute(holdAction);
  assert.equal(holdOut.outcome, 'progress');
  const holdSnapshot = held.ledger.snapshot();
  assert.equal(holdSnapshot.events.map(event => event.kind).join(','), 'O,D,A');
  assert.equal(holdSnapshot.events.find(event => event.kind === 'A')?.physicalDispatches, 1);
});

test('EODA integration: dispatch exception after attempt records unknown A without fabricated digest', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  t.mock.method(system, 'clickMouse', async () => { throw new Error('SECRET-DISPATCH-FAULT'); });
  const { ledger, runtime } = eodaFixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  const execute = createExecute(runtimeFor({ eodaRuntime: runtime, evidenceGraph: graphFor() }));
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'error');
  const value = ledger.snapshot();
  assert.equal(value.pending?.phase, 'unknown');
  assert.equal(value.events.find(event => event.kind === 'A')?.receiptStatus, 'unknown');
  assert.equal(value.events.find(event => event.kind === 'A')?.receiptDigest, null);
  assert.equal(verifyEodaSnapshot(value), true);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 100)!;
  const goal = new GoalStateMachine(spec, () => 100);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName,
    config: config({ autonomyEodaLedger: enabled }),
    deps: {
      now: () => 100,
      sleep: async () => {},
      ...(enabled ? { evidenceGraph: graphFor(token, null), eodaAssessor: assessorFor() } : {}),
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('EODA integration: autonomous_run and autonomy_resume anchors carry a verifiable snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const value = out.state_anchor.eoda_ledger;
    assert.ok(value, toolName);
    assert.equal(verifyEodaSnapshot(value), true);
    assert.equal(value.sessionDigest, sessionDigest(out.state_anchor.resume_token));
    assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
  }
});

test('EODA integration: trust-vetoed anchor retains a verifiable EODA snapshot', async () => {
  class ContradictoryTaskState extends TaskStateLedger {
    override recordFinalState(observation: Parameters<TaskStateLedger['recordFinalState']>[0]): void {
      super.recordFinalState({ ...observation, status: 'fail' });
    }
  }
  const store = new PilotStore();
  const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const token = store.begin(spec, 100)!;
  const goal = new GoalStateMachine(spec, () => 100);
  goal.recordAll('met');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({
      autonomyEodaLedger: true,
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphAudit: true,
      autonomyTrajectoryTrustGate: true,
    }),
    deps: {
      now: () => 100,
      sleep: async () => {},
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 8, height: 8 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [{ label: 'text:saved', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, confidence: 0.99 }],
      groundVlm: async () => [],
      taskState: new ContradictoryTaskState({ now: () => 100 }),
      finalStateObserver: async () => ({ status: 'pass' }),
      evidenceGraph: graphFor(token, null),
      eodaAssessor: assessorFor(),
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
  assert.equal(verifyEodaSnapshot(parsed.state_anchor.eoda_ledger), true);
});
