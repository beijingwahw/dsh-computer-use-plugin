import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  createExecute,
  DecisionStateLedger,
  DecisionStateRuntime,
  DecisionStateRejection,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  TaskStateLedger,
  verifyDecisionStateSnapshot,
  type AutonomyDeps,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import type {
  DecisionActionProfileInput,
  DecisionStateData,
  DecisionStateLedgerPort,
  DecisionStateSourcePort,
} from '../src/autonomy/decisionState.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyAction, PolicyContext } from '../src/autonomy/policyEngine.ts';
import { executeMacro } from '../src/macroExecutor.ts';
import { MacroRehearsalGate } from '../src/sandbox/macroRehearsal.ts';
import { skillLibrary } from '../src/skillLibrary.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;
const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';
const REVISION = 'a'.repeat(64);
const VALUE_DIGEST = 'b'.repeat(64);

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
    payload: {},
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.5,
    riskTier: 'benign',
  };
}

function sessionDigest(seed = SESSION): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex');
}

function graphFor(sessionId = SESSION, surface = SURFACE): EvidenceGraph {
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId, surface, at: 100,
  });
  return graph;
}

function stateFor(overrides: Partial<DecisionStateData> = {}): DecisionStateData {
  return {
    sessionId: SESSION,
    surface: SURFACE,
    resources: [{
      id: 'resource-a', kind: 'document', sensitivity: 'internal',
      scope: { allowedEffects: ['modify'], maxSensitivity: 'internal', maxMagnitude: 4, allowExternal: false, expiresAt: null, revision: REVISION },
      provenanceFactIds: ['fact-a'], status: 'active', at: 100,
    }],
    facts: [{
      id: 'fact-a', resourceIds: ['resource-a'], predicate: 'state', valueDigest: VALUE_DIGEST, sensitivity: 'internal',
      trust: 'trusted', observedAt: 100, expiresAt: null, evidenceRefs: ['ev:1'], status: 'active',
    }],
    policy: {
      version: 1, defaultDecision: 'allow', constraints: [], compositionRules: [], cumulativeLimits: [],
      requireTrustedProvenance: true, requireIrreversibilityReview: false, maxEvidenceAgeMs: 1_000, maxPendingDecisionMs: 100,
    },
    ...overrides,
  };
}

function profileFor(action: RuntimePolicyAction, overrides: Partial<DecisionActionProfileInput> = {}): DecisionActionProfileInput {
  const identity = {
    kind: action.kind,
    targetDigest: action.target === undefined ? null : createHash('sha256').update(canonicalJson({
      label: action.target.label, bbox: action.target.bbox, center: action.target.center,
    }), 'utf8').digest('hex'),
    payloadDigest: action.payload === undefined ? null : createHash('sha256').update(canonicalJson(action.payload), 'utf8').digest('hex'),
    surface: SURFACE,
    sessionDigest: sessionDigest(),
  };
  return {
    action: identity,
    effects: [{ resourceId: 'resource-a', kind: 'modify', magnitude: 1, external: false, reversible: true, expectedScopeRevision: REVISION }],
    evidenceRefs: [],
    expiresAt: 1_000,
    ...overrides,
  };
}

function sourceFor(state: DecisionStateData = stateFor()): DecisionStateSourcePort {
  return { snapshot: () => state };
}

function runtimeDeps(overrides: Partial<RuntimeDeps> = {}): RuntimeDeps & { spec: { goal: string; successCriteria: string[] } } {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => 'b'.repeat(16),
    readWords: async () => [],
    now: () => 100,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    evidenceSurface: () => SURFACE,
    decisionStateSessionId: SESSION,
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

function inspect(): PolicyAction {
  return { kind: 'inspect', rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.4, riskTier: 'benign' };
}

function inputHolds(): NonNullable<RuntimeDeps['inputHolds']> {
  return {
    holdKey: async () => ({ hold_id: 'hold-key', kind: 'key', target: 'alt', ttl_ms: 1_000, held: true, dry_run: false }),
    holdMouse: async () => ({ hold_id: 'hold-mouse', kind: 'mouse', target: 'left', ttl_ms: 1_000, held: true, dry_run: false }),
    releaseHold: async holdId => ({ hold_id: holdId, released: true, reason: 'explicit' }),
    releaseAllHolds: async () => ({ released: 1, hold_ids: ['hold-key'], reason: 'complete' }),
    getInputHolds: async () => [],
    getInputHoldAudit: async () => [],
  };
}

test('decision integration: default off adds no runtime evidence, policy context, result, or anchor', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const execute = createExecute(runtimeDeps());
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out, 'decisionEvidence'), false);

  let seen: PolicyContext['decisionState'];
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async ctx => { seen = ctx.decisionState; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'decisionState'), false);
  const anchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(anchor.state_anchor, 'decision_state'), false);
});

test('decision integration: opt-in construction is dependency-gated and explicit ledger injection wins', () => {
  const source = sourceFor();
  const registry = { resolve: () => profileFor(clickAction()) };
  const missingSource = buildAutonomyStack(config({ autonomyDecisionState: true, autonomyEvidenceGraph: true }), { now: () => 100, decisionActionRegistry: registry });
  assert.equal(missingSource.decisionState, undefined);
  const missingRegistry = buildAutonomyStack(config({ autonomyDecisionState: true, autonomyEvidenceGraph: true }), { now: () => 100, decisionStateSource: source });
  assert.equal(missingRegistry.decisionState, undefined);
  const missingGraph = buildAutonomyStack(config({ autonomyDecisionState: true }), { now: () => 100, decisionStateSource: source, decisionActionRegistry: registry });
  assert.equal(missingGraph.decisionState, undefined);

  const deps: RuntimeDeps = { now: () => 100, decisionStateSource: source, decisionActionRegistry: registry };
  const stack = buildAutonomyStack(config({ autonomyDecisionState: true, autonomyEvidenceGraph: true }), deps);
  assert.ok(stack.decisionState instanceof DecisionStateLedger);
  assert.equal(deps.decisionState, stack.decisionState);

  const injected = new DecisionStateLedger({ now: () => 100 });
  const explicit = buildAutonomyStack(config({ autonomyDecisionState: false }), {
    now: () => 100, decisionState: injected, decisionStateSource: source, decisionActionRegistry: registry, evidenceGraph: graphFor(),
  });
  assert.equal(explicit.decisionState, injected);
});

test('decision integration: missing host dependencies fail before perception or physical action', async () => {
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  for (const deps of [
    { decisionActionRegistry: { resolve: () => profileFor(clickAction()) } },
    { decisionStateSource: sourceFor() },
    { decisionStateSource: sourceFor(), decisionActionRegistry: { resolve: () => profileFor(clickAction()) } },
  ]) {
    let captures = 0;
    const store = new PilotStore();
    const token = store.begin(spec, 0)!;
    const out = await runPilotLoop({
      toolName: 'autonomous_run',
      config: config({ autonomyDecisionState: true }),
      deps: { now: () => 0, sleep: async () => {}, capture: async () => { captures++; return Buffer.from([1]); }, ...deps },
      spec,
      goalMachine: new GoalStateMachine(spec, () => 0),
      store,
      token,
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.status, 'FAILED');
    assert.match(parsed.state_anchor.error, /Decision-sufficient state requires/i);
    assert.equal(captures, 0);
  }
});

test('decision integration: deny and escalate perform zero physical dispatch', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const action = clickAction();
  const deniedState = stateFor();
  deniedState.policy.defaultDecision = 'deny';
  const denied = createExecute(runtimeDeps({
    decisionState: new DecisionStateLedger({ now: () => 100 }),
    decisionStateSource: sourceFor(deniedState),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
  }));
  const denyOut = await denied(action);
  assert.equal(denyOut.outcome, 'error');
  assert.equal(denyOut.physicalDispatches, 0);
  assert.equal(denyOut.decisionEvidence?.status, 'deny');
  assert.deepEqual(denyOut.decisionEvidence?.reasonCodes, ['intent-not-allowed']);

  const reviewState = stateFor();
  reviewState.policy.requireIrreversibilityReview = true;
  const escalated = createExecute(runtimeDeps({
    decisionState: new DecisionStateLedger({ now: () => 100 }),
    decisionStateSource: sourceFor(reviewState),
    decisionActionRegistry: { resolve: () => profileFor(action, { effects: [{ resourceId: 'resource-a', kind: 'modify', magnitude: 1, external: false, reversible: false, expectedScopeRevision: REVISION }] }) },
    evidenceGraph: graphFor(),
  }));
  const escalateOut = await escalated(action);
  assert.equal(escalateOut.outcome, 'error');
  assert.equal(escalateOut.physicalDispatches, 0);
  assert.equal(escalateOut.decisionEvidence?.status, 'escalate');
  assert.deepEqual(escalateOut.decisionEvidence?.reasonCodes, ['irreversibility-review']);
  assert.equal(clicks, 0);
});

test('decision integration: allow records real dispatch and never upgrades executor no_effect', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const action = clickAction();
  const ledger = new DecisionStateLedger({ now: () => 100 });
  const execute = createExecute(runtimeDeps({
    decisionState: ledger,
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.decisionEvidence?.status, 'allow');
  assert.equal(clicks, 1);
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(snapshot.recentReceipts[0]?.lifecycle, 'dispatched');
  assert.equal(snapshot.recentReceipts[0]?.physicalDispatches, 1);
  assert.equal(verifyDecisionStateSnapshot(snapshot), true);

  const noEffect = createExecute(runtimeDeps({
    dhashOf: async () => 'a'.repeat(16),
    decisionState: new DecisionStateLedger({ now: () => 100 }),
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
  }));
  const unchanged = await noEffect(action);
  assert.equal(unchanged.outcome, 'no_effect');
  assert.equal(unchanged.physicalDispatches, 1);
  assert.equal(unchanged.decisionEvidence?.status, 'allow');
});

test('decision integration: source and registry faults fail closed without leaking details', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const action = clickAction();
  const sourceFailure = createExecute(runtimeDeps({
    decisionState: new DecisionStateLedger({ now: () => 100 }),
    decisionStateSource: { snapshot: () => { throw new Error('SECRET-SOURCE-FAILURE'); } },
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
  }));
  const first = await sourceFailure(action);
  assert.equal(first.outcome, 'error');
  assert.equal(first.physicalDispatches, 0);
  assert.equal(first.decisionEvidence?.reasonCodes[0], 'state-unavailable');
  assert.doesNotMatch(first.note ?? '', /SECRET-SOURCE-FAILURE/);

  const registryFailure = createExecute(runtimeDeps({
    decisionState: new DecisionStateLedger({ now: () => 100 }),
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => { throw new Error('SECRET-REGISTRY-FAILURE'); } },
    evidenceGraph: graphFor(),
  }));
  const second = await registryFailure(action);
  assert.equal(second.outcome, 'error');
  assert.equal(second.physicalDispatches, 0);
  assert.equal(second.decisionEvidence?.reasonCodes[0], 'action-profile-missing');
  assert.doesNotMatch(second.note ?? '', /SECRET-REGISTRY-FAILURE/);
  assert.equal(clicks, 0);
});

test('decision integration: policy receives a secret-safe summary and final snapshot is verifiable', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); });
  const action = clickAction();
  const ledger = new DecisionStateLedger({ now: () => 100 });
  const graph = graphFor();
  const execute = createExecute(runtimeDeps({
    decisionState: ledger,
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graph,
  }));
  const contexts: Array<PolicyContext['decisionState']> = [];
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 2 }, () => 100),
    evidenceGraph: graph,
    evidenceSurface: () => SURFACE,
    pilotId: SESSION,
    decisionState: ledger,
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    policy: { decide: async ctx => {
      contexts.push(ctx.decisionState);
      if (contexts.length === 2) return { action: { kind: 'escalate', rationale: 'stop', expectedEffect: 'stop', utility: 0, riskTier: 'benign' }, uncertain: false, degraded: false };
      return { action, uncertain: false, degraded: false };
    } },
    execute,
  }));
  assert.equal(contexts[1]?.resources, 1);
  assert.equal(contexts[1]?.facts, 1);
  assert.doesNotMatch(JSON.stringify(contexts), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SESSION|host:0/);
  assert.equal(result.trajectory[0]?.decisionEvidence?.status, 'allow');
  assert.ok(result.decisionState);
  assert.equal(verifyDecisionStateSnapshot(result.decisionState), true);
  assert.equal(result.decisionState.summary.allowed, 1);
  assert.equal(result.decisionState.summary.pendingDecision, false);
});

test('decision integration: Action Spine boundary and input-hold acquisition record real dispatch', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const action = clickAction();
  const lifecycleLedger = new DecisionStateLedger({ now: () => 100 });
  const lifecycleExecute = createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    decisionState: lifecycleLedger,
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
  }));
  const lifecycleOut = await lifecycleExecute(action);
  assert.equal(lifecycleOut.outcome, 'progress');
  assert.equal(lifecycleOut.physicalDispatches, 1);
  assert.equal(lifecycleOut.decisionEvidence?.status, 'allow');
  assert.equal(lifecycleLedger.snapshot()?.recentReceipts[0]?.lifecycle, 'dispatched');
  assert.equal(clicks, 1);

  const holdAction: RuntimePolicyAction = {
    kind: 'hold_key', payload: { key: 'alt', ttl_ms: 1_000 },
    rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
  const holdLedger = new DecisionStateLedger({ now: () => 100 });
  const holdExecute = createExecute(runtimeDeps({
    inputHolds: inputHolds(),
    decisionState: holdLedger,
    decisionStateSource: sourceFor(),
    decisionActionRegistry: { resolve: () => profileFor(holdAction) },
    evidenceGraph: graphFor(),
  }));
  const holdOut = await holdExecute(holdAction);
  assert.equal(holdOut.outcome, 'progress');
  assert.equal(holdOut.physicalDispatches, 1);
  assert.equal(holdOut.decisionEvidence?.status, 'allow');
  assert.equal(holdLedger.snapshot()?.recentReceipts[0]?.lifecycle, 'dispatched');
});

test('decision runtime adapter: rejection retry, abort, unknown dispatch, and missed boundary are explicit', async () => {
  const action = clickAction();
  const ledger = new DecisionStateLedger({ now: () => 100 });
  let current = stateFor();
  current.policy.defaultDecision = 'deny';
  const runtime = new DecisionStateRuntime({
    ledger,
    source: { snapshot: () => current },
    registry: { resolve: () => profileFor(action) },
    evidenceGraph: graphFor(),
    sessionId: SESSION,
    now: () => 100,
    snapshotDhash: () => 'a'.repeat(16),
  });
  await assert.rejects(() => runtime.prepare(action, SURFACE), DecisionStateRejection);
  current = stateFor();
  const allowed = await runtime.prepare(action, SURFACE);
  assert.equal(allowed.status, 'allow');
  const aborted = await runtime.settle({ outcome: 'no_effect' }, 0);
  assert.equal(aborted.outcome, 'no_effect');
  assert.equal(aborted.decisionEvidence?.status, 'allow');
  assert.equal(ledger.snapshot()?.recentReceipts[0]?.lifecycle, 'aborted');

  const unknownLedger = new DecisionStateLedger({ now: () => 100 });
  const unknown = new DecisionStateRuntime({
    ledger: unknownLedger,
    source: sourceFor(), registry: { resolve: () => profileFor(action) }, evidenceGraph: graphFor(),
    sessionId: SESSION, now: () => 100, snapshotDhash: () => null,
  });
  await unknown.prepare(action, SURFACE);
  unknown.markDispatchAttempted();
  const unknownOut = await unknown.settle({ outcome: 'error' }, 0);
  assert.equal(unknownOut.outcome, 'error');
  assert.equal(unknownOut.decisionEvidence?.status, 'allow');
  assert.equal(unknownLedger.snapshot()?.recentReceipts[0]?.lifecycle, 'dispatch-unknown');

  const missedLedger = new DecisionStateLedger({ now: () => 100 });
  const missed = new DecisionStateRuntime({
    ledger: missedLedger,
    source: sourceFor(), registry: { resolve: () => profileFor(action) }, evidenceGraph: graphFor(),
    sessionId: SESSION, now: () => 100, snapshotDhash: () => null,
  });
  await missed.prepare(action, SURFACE);
  missed.markDispatchAttempted();
  missed.markNotDispatched();
  const missedOut = await missed.settle({ outcome: 'error' }, 0);
  assert.equal(missedOut.outcome, 'error');
  assert.equal(missedOut.decisionEvidence?.status, 'allow');
  assert.equal(missedLedger.snapshot()?.recentReceipts[0]?.lifecycle, 'aborted');
});

test('decision runtime adapter: missing ports and ledger faults fail closed', async () => {
  const action = clickAction();
  const missing = new DecisionStateRuntime({
    ledger: new DecisionStateLedger({ now: () => 100 }), sessionId: SESSION, now: () => 100, snapshotDhash: () => null,
  });
  await assert.rejects(() => missing.prepare(action, SURFACE), /state-unavailable/);

  const base = new DecisionStateLedger({ now: () => 100 });
  const faulty: DecisionStateLedgerPort = {
    fold: () => { throw new Error('SECRET-FOLD'); },
    evaluate: base.evaluate.bind(base),
    recordDispatched: base.recordDispatched.bind(base),
    abort: base.abort.bind(base),
    expire: base.expire.bind(base),
    recordUncovered: base.recordUncovered.bind(base),
    summary: base.summary.bind(base),
    snapshot: base.snapshot.bind(base),
    reset: base.reset.bind(base),
  };
  const runtime = new DecisionStateRuntime({
    ledger: faulty, source: sourceFor(), registry: { resolve: () => profileFor(action) }, evidenceGraph: graphFor(),
    sessionId: SESSION, now: () => 100, snapshotDhash: () => null,
  });
  await assert.rejects(() => runtime.prepare(action, SURFACE), /state-unavailable/);
});

test('decision integration: macro execution preserves fatal decision rejection', async () => {
  const skill = skillLibrary.induce('decision fatal macro', [{ tool: 'type_text', args: { text: 'x' } }])!;
  const stateDigest = 'a'.repeat(64);
  const base = {
    version: 1 as const, decisionId: `decision-${stateDigest}-1`, status: 'deny' as const,
    reasonCodes: ['intent-denied' as const], actionDigest: 'b'.repeat(64), stateDigest, policyDigest: 'c'.repeat(64),
    resourceDigests: [], evidenceRefs: [], cumulativeMagnitude: 0, createdAt: 100, expiresAt: 200,
  };
  const fatal = new DecisionStateRejection({ ...base, digest: createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex') });
  await assert.rejects(() => executeMacro({ skillId: skill.id }, {
    dispatch: async () => { throw fatal; },
    isFatalDispatchError: error => error instanceof DecisionStateRejection,
    rehearsal: new MacroRehearsalGate(),
  }), DecisionStateRejection);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 100)!;
  const goal = new GoalStateMachine(spec, () => 100);
  goal.addBlocker('stop');
  const graph = graphFor(token);
  const state = stateFor({ sessionId: token });
  const out = await runPilotLoop({
    toolName,
    config: config({ autonomyDecisionState: enabled }),
    deps: {
      now: () => 100,
      sleep: async () => {},
      ...(enabled ? {
        evidenceGraph: graph,
        decisionStateSource: sourceFor(state),
        decisionActionRegistry: { resolve: () => null },
      } : {}),
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('decision integration: autonomous_run and autonomy_resume anchors carry a verifiable snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const value = out.state_anchor.decision_state;
    assert.ok(value, toolName);
    assert.equal(verifyDecisionStateSnapshot(value), true);
    assert.equal(value.sessionDigest, sessionDigest(out.state_anchor.resume_token));
    assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
  }
});

test('decision integration: trust-vetoed anchor retains a verifiable decision snapshot', async () => {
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
      autonomyDecisionState: true,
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
      evidenceGraph: graphFor(token),
      decisionStateSource: sourceFor(stateFor({ sessionId: token })),
      decisionActionRegistry: { resolve: () => null },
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
  assert.equal(verifyDecisionStateSnapshot(parsed.state_anchor.decision_state), true);
});
