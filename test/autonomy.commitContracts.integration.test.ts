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
  CommitContractEvidenceProjector,
  CommitContractLedger,
  CommitContractRuntime,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  verifyActionEvidenceContract,
  type AutonomyDeps,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import {
  verifyCommitContractSnapshot,
  type CommitContractInput,
  type CommitContractLedgerPort,
  type CommitObservationSet,
  type CommitStateObserverPort,
} from '../src/autonomy/commitContracts.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyAction, PolicyContext } from '../src/autonomy/policyEngine.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;
const REVISION = 'a'.repeat(64);
const NEXT_REVISION = 'b'.repeat(64);
const STATE = 'c'.repeat(64);
const NEXT_STATE = 'd'.repeat(64);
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

function clickAction(): RuntimePolicyAction {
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

function sessionDigest(seed = 'SECRET-SESSION'): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex');
}

function contractFor(action: RuntimePolicyAction, seed = 'SECRET-SESSION'): CommitContractInput {
  return {
    version: 1,
    id: 'save-file',
    action: {
      kind: action.kind,
      targetDigest: action.target === undefined ? null : createHash('sha256').update(canonicalJson({
        label: action.target.label, bbox: action.target.bbox, center: action.target.center,
      }), 'utf8').digest('hex'),
      payloadDigest: action.payload === undefined ? null : createHash('sha256').update(canonicalJson(action.payload), 'utf8').digest('hex'),
      surface: SURFACE,
      sessionDigest: sessionDigest(seed),
    },
    issuedAt: 0,
    expiresAt: 1_000,
    maxUses: 1,
    maxPhysicalDispatches: 1,
    expectedPreconditionRevision: REVISION,
    maxPreconditionAgeMs: 100,
    preconditions: [{ id: 'ready', channel: 'gui', kind: 'revision-equals', expectedRevision: REVISION, required: true }],
    postconditions: [{ id: 'changed', channel: 'gui', kind: 'changed', required: true }],
    readbackChannels: ['gui'],
    maxReadbackAgeMs: 100,
    evidenceRefs: [],
  };
}

function observations(revision: string, stateDigest: string, seed = 'SECRET-SESSION'): CommitObservationSet {
  return {
    sessionDigest: sessionDigest(seed),
    surface: SURFACE,
    observations: [{
      channel: 'gui', surface: SURFACE, sessionDigest: sessionDigest(seed), revision,
      stateDigest, observedAt: 100, available: true, evidenceRefs: [],
    }],
  };
}

function observer(overrides: {
  precondition?: () => CommitObservationSet;
  readback?: () => CommitObservationSet;
} = {}): CommitStateObserverPort {
  return {
    observe: input => input.phase === 'precondition'
      ? (overrides.precondition?.() ?? observations(REVISION, STATE))
      : (overrides.readback?.() ?? observations(NEXT_REVISION, NEXT_STATE)),
  };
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
    lifecycleRunId: 'SECRET-SESSION',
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

test('commit integration: default off adds no runtime evidence, policy context, result, or anchor', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps());
  const out = await execute(clickAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out, 'commitEvidence'), false);

  let seen: PolicyContext['commitContracts'];
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async ctx => { seen = ctx.commitContracts; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'commitContracts'), false);
  assert.equal(Object.hasOwn(result, 'commitContractEvidence'), false);
  const anchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(anchor.state_anchor, 'commit_contracts'), false);
  assert.equal(Object.hasOwn(anchor.state_anchor, 'commit_contract_evidence'), false);
});

test('commit integration: opt-in requires both host ports and explicit ledger injection wins', () => {
  const registry = { resolve: () => null };
  const missingRegistry = buildAutonomyStack(config({ autonomyCommitContracts: true }), { now: () => 100, commitStateObserver: observer() });
  assert.equal(missingRegistry.commitContracts, undefined);
  const missingObserver = buildAutonomyStack(config({ autonomyCommitContracts: true }), { now: () => 100, commitContractRegistry: registry });
  assert.equal(missingObserver.commitContracts, undefined);

  const deps: RuntimeDeps = { now: () => 100, commitContractRegistry: registry, commitStateObserver: observer() };
  const stack = buildAutonomyStack(config({ autonomyCommitContracts: true }), deps);
  assert.ok(stack.commitContracts instanceof CommitContractLedger);
  assert.equal(deps.commitContracts, stack.commitContracts);

  const injected = new CommitContractLedger({ now: () => 100 });
  const explicit = buildAutonomyStack(config({ autonomyCommitContracts: false }), {
    now: () => 100, commitContracts: injected, commitContractRegistry: registry, commitStateObserver: observer(),
  });
  assert.equal(explicit.commitContracts, injected);
});

test('commit integration: evidence projection is default-off, dependency-gated, and explicit injection wins', () => {
  const registry = { resolve: () => null };
  const base = { now: () => 100, commitContractRegistry: registry, commitStateObserver: observer() };
  const off = buildAutonomyStack(config({ autonomyCommitContracts: true, autonomyEvidenceGraph: true }), { ...base });
  assert.equal(off.commitContractEvidence, undefined);
  const missingLedger = buildAutonomyStack(config({ autonomyCommitContractEvidence: true, autonomyEvidenceGraph: true }), { ...base });
  assert.equal(missingLedger.commitContractEvidence, undefined);
  const missingGraph = buildAutonomyStack(config({ autonomyCommitContracts: true, autonomyCommitContractEvidence: true }), { ...base });
  assert.equal(missingGraph.commitContractEvidence, undefined);
  const on = buildAutonomyStack(config({
    autonomyCommitContracts: true,
    autonomyCommitContractEvidence: true,
    autonomyEvidenceGraph: true,
  }), { ...base });
  assert.ok(on.commitContractEvidence instanceof CommitContractEvidenceProjector);
  const graph = new EvidenceGraph({ now: () => 100 });
  const injected = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  const explicit = buildAutonomyStack(config({ autonomyCommitContracts: true, autonomyEvidenceGraph: true }), {
    ...base, evidenceGraph: graph, commitContractEvidence: injected,
  });
  assert.equal(explicit.commitContractEvidence, injected);
});

test('commit integration: precondition rejection performs zero physical dispatch', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const action = clickAction();
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer({ precondition: () => observations(NEXT_REVISION, STATE) }),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(out.commitEvidence?.status, 'failed');
  assert.equal(out.commitEvidence?.reasonCode, 'state-revision-mismatch');
  assert.equal(clicks, 0);
});

test('commit integration: read-back failure vetoes executor progress and preserves real dispatch count', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const action = clickAction();
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer({ readback: () => { throw new Error('SECRET-OBSERVER-FAILURE'); } }),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.commitEvidence?.status, 'unverified');
  assert.equal(out.commitEvidence?.reasonCode, 'readback-unavailable');
  assert.equal(clicks, 1);
  assert.doesNotMatch(out.note ?? '', /SECRET-OBSERVER-FAILURE/);
});

for (const mode of ['verified', 'unverified', 'uncovered', 'disabled'] as const) {
  test(`commit integration: createExecute binds ${mode} commit evidence to the graph outcome`, async t => {
    let clock = 100;
    let clicks = 0;
    const now = () => clock;
    t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
    t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
      await (args[6] as (() => Promise<unknown>) | undefined)?.();
      clicks++;
      clock = 101;
    });
    const action = clickAction();
    const graph = new EvidenceGraph({ now });
    const ledger = new CommitContractLedger({ now });
    const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
      now, evidenceGraph: graph, pilotId: 'graph-session',
      ...(mode === 'disabled' ? {} : {
        commitContracts: ledger,
        commitContractRegistry: { resolve: () => mode === 'uncovered' ? null : contractFor(action) },
        commitStateObserver: observer({ readback: () => {
          const rows = observations(NEXT_REVISION, NEXT_STATE);
          rows.observations[0]!.observedAt = now();
          rows.observations[0]!.available = mode === 'verified';
          return rows;
        } }),
      }),
    }));
    const result = await execute(action);
    assert.equal(clicks, 1);
    assert.equal(result.physicalDispatches, 1);
    assert.equal(result.outcome, mode === 'unverified' ? 'error' : 'progress');
    assert.equal(result.commitEvidence?.status, mode === 'disabled' || mode === 'uncovered' ? undefined : mode);
    const contract = result.actionEvidenceContract;
    assert.ok(contract);
    assert.equal(verifyActionEvidenceContract(contract, result), true);
    assert.equal(contract.permission, mode === 'verified' ? 'allowed' : 'unknown');
    assert.equal(contract.status, mode === 'verified' ? 'verified' : 'unknown');
    assert.equal(contract.receipt.commitDigest, mode === 'verified' ? result.commitEvidence?.digest : null);
    if (mode === 'verified') {
      assert.equal(contract.actionDigest, result.commitEvidence?.actionDigest);
      assert.equal(contract.precondition.observedAt, 100);
      assert.equal(contract.postcondition.observedAt, 101);
      assert.equal(contract.postcondition.status, 'observed');
      assert.equal(contract.freshness.stale, false);
    }
    const { nodes, edges } = graph.snapshot();
    const dispatched = nodes.find(node => node.kind === 'action');
    const outcome = nodes.find(node => node.kind === 'outcome');
    assert.ok(dispatched && outcome);
    assert.equal(outcome.sessionId, 'graph-session');
    assert.equal(outcome.surface, SURFACE);
    assert.ok(edges.some(edge => edge.relation === 'causes' && edge.from === dispatched.id && edge.to === outcome.id));
    assert.deepEqual(outcome.value.actionEvidenceContract, contract);
    assert.doesNotMatch(JSON.stringify(outcome.value.actionEvidenceContract), /SECRET-/);
  });
}

test('commit integration: verified read-back never upgrades executor no_effect', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); });
  const action = clickAction();
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    dhashOf: async () => 'a'.repeat(16),
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer(),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.commitEvidence?.status, 'verified');
});

test('commit integration: replay is rejected before a second dispatch', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { await (args[6] as (() => Promise<unknown>) | undefined)?.(); clicks++; });
  const action = clickAction();
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer(),
  }));
  assert.equal((await execute(action)).commitEvidence?.status, 'verified');
  const replay = await execute(action);
  assert.equal(replay.outcome, 'error');
  assert.equal(replay.physicalDispatches, 0);
  assert.equal(replay.commitEvidence?.status, 'replayed');
  assert.equal(clicks, 1);
});

test('commit integration: registry and precondition observer failures fail closed without executor calls', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const action = clickAction();
  const registryFailure = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => { throw new Error('SECRET-REGISTRY-FAILURE'); } },
    commitStateObserver: observer(),
  }));
  const first = await registryFailure(action);
  assert.equal(first.outcome, 'error');
  assert.equal(first.physicalDispatches, 0);
  assert.doesNotMatch(first.note ?? '', /SECRET-REGISTRY-FAILURE/);

  const observerFailure = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer({ precondition: () => { throw new Error('SECRET-PRECONDITION-FAILURE'); } }),
  }));
  const second = await observerFailure(action);
  assert.equal(second.outcome, 'error');
  assert.equal(second.physicalDispatches, 0);
  assert.doesNotMatch(second.note ?? '', /SECRET-PRECONDITION-FAILURE/);
  assert.equal(clicks, 0);
});

test('commit integration: policy receives a secret-safe summary and final snapshot is verifiable', async () => {
  const ledger = new CommitContractLedger({ now: () => 100 });
  const contexts: Array<PolicyContext['commitContracts']> = [];
  let executions = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 2 }, () => 100),
    commitContracts: ledger,
    policy: { decide: async ctx => {
      contexts.push(ctx.commitContracts);
      if (contexts.length === 2) return { action: { kind: 'escalate', rationale: 'stop', expectedEffect: 'stop', utility: 0, riskTier: 'benign' }, uncertain: false, degraded: false };
      return { action: inspect(), uncertain: false, degraded: false };
    } },
    execute: async () => {
      executions++;
      const action = clickAction();
      const contract = contractFor(action);
      assert.equal(ledger.register(contract).ok, true);
      const prepared = ledger.prepare({ contractId: contract.id, action: contract.action, observations: observations(REVISION, STATE), now: 100 });
      assert.ok(prepared.commitId);
      assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 100 }).ok, true);
      const receipt = ledger.settle({
        commitId: prepared.commitId, observations: observations(NEXT_REVISION, NEXT_STATE),
        executorOutcome: 'no_effect', physicalDispatches: 1, now: 100,
      });
      assert.ok(receipt);
      return { outcome: 'no_effect', physicalDispatches: 1, commitEvidence: receipt };
    },
  }));
  assert.equal(executions, 1);
  assert.equal(contexts[1]?.verified, 1);
  assert.doesNotMatch(JSON.stringify(contexts), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SESSION|host:0/);
  assert.equal(result.trajectory[0]?.commitEvidence?.status, 'verified');
  assert.ok(result.commitContracts);
  assert.equal(verifyCommitContractSnapshot(result.commitContracts), true);
  assert.equal(result.commitContracts.summary.verified, 1);
});

test('commit integration: final Evidence Graph projection is secret-safe and failure-isolated', async () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new CommitContractLedger({ now: () => 100 });
  const projector = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 2 }, () => 100),
    evidenceGraph: graph,
    evidenceSurface: () => SURFACE,
    pilotId: 's',
    commitContracts: ledger,
    commitContractEvidence: projector,
    policy: { decide: async ctx => {
      if (ctx.commitContracts?.verified === 1) return { action: { kind: 'escalate', rationale: 'stop', expectedEffect: 'stop', utility: 0, riskTier: 'benign' }, uncertain: false, degraded: false };
      return { action: inspect(), uncertain: false, degraded: false };
    } },
    execute: async () => {
      const action = clickAction();
      const contract = contractFor(action);
      assert.equal(ledger.register(contract).ok, true);
      const prepared = ledger.prepare({ contractId: contract.id, action: contract.action, observations: observations(REVISION, STATE), now: 100 });
      assert.ok(prepared.commitId);
      ledger.markDispatched({ commitId: prepared.commitId, at: 100 });
      const receipt = ledger.settle({
        commitId: prepared.commitId, observations: observations(NEXT_REVISION, NEXT_STATE),
        executorOutcome: 'no_effect', physicalDispatches: 1, now: 100,
      });
      assert.ok(receipt);
      return { outcome: 'no_effect', physicalDispatches: 1, commitEvidence: receipt };
    },
  }));
  assert.equal(result.commitContractEvidence?.projectedContracts, 1);
  assert.equal(result.commitContractEvidence?.boundaryNodes, 1);
  assert.equal(result.commitContractEvidence?.readbackNodes, 1);
  assert.equal(graph.query({ sessionId: 's', surface: SURFACE, kinds: ['action'] }).length, 2);
  assert.equal(graph.query({ sessionId: 's', surface: SURFACE, kinds: ['outcome'] }).length, 1);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SESSION/);

  const throwing = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  throwing.project = () => { throw new Error('SECRET-PROJECTOR'); };
  const isolated = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 2 }, () => 100),
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractEvidence: throwing,
  }));
  assert.equal(isolated.phase, 'aborted');
  assert.equal(Object.hasOwn(isolated, 'commitContractEvidence'), false);
});

test('commit integration: throwing ledger sidecar never changes the autonomous outcome', async () => {
  const throwing: CommitContractLedgerPort = {
    register: () => { throw new Error('offline'); },
    prepare: () => { throw new Error('offline'); },
    markDispatched: () => { throw new Error('offline'); },
    settle: () => { throw new Error('offline'); },
    abort: () => { throw new Error('offline'); },
    recordUncovered: () => { throw new Error('offline'); },
    summary: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({ commitContracts: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 2);
  assert.equal(Object.hasOwn(result, 'commitContracts'), false);
});

function delayedCommit(phase: 'precondition' | 'readback', returnedAt: number, observedAt: number) {
  const action = clickAction();
  let clock = 100;
  const now = () => clock;
  const ledger = new CommitContractLedger({ now });
  const runtime = new CommitContractRuntime({
    ledger, now,
    registry: { resolve: () => contractFor(action) },
    observer: { observe: async input => {
      const rows = input.phase === 'precondition'
        ? observations(REVISION, STATE)
        : observations(NEXT_REVISION, NEXT_STATE);
      await Promise.resolve();
      if (input.phase === phase) {
        rows.observations[0]!.observedAt = observedAt;
        clock = returnedAt;
      }
      return rows;
    } },
    sessionDigest: sessionDigest(),
    snapshotDhash: () => null,
  });
  return { runtime, action, ledger, setClock: (at: number) => { clock = at; } };
}

test('commit runtime adapter: check age and expiry when the precondition reply arrives', async () => {
  for (const [returnedAt, observedAt, reason] of [
    [201, 100, 'precondition-stale'],
    [1_000, 999, 'contract-expired'],
    [99, 99, 'precondition-stale'],
    [Number.NaN, 100, 'precondition-stale'],
  ] as const) {
    const { runtime, action, ledger } = delayedCommit('precondition', returnedAt, observedAt);
    await assert.rejects(runtime.prepare(action, SURFACE), { reasonCode: reason });
    assert.equal(ledger.summary()?.commits, 0);
    assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
  }
  const { runtime, action, ledger } = delayedCommit('precondition', 300, 200);
  assert.equal((await runtime.prepare(action, SURFACE)).allowed, true);
  assert.equal(ledger.snapshot()?.commits[0]?.startedAt, 300);
});

test('commit runtime adapter: a clock rollback cannot revive an expired queued dispatch', async () => {
  const { runtime, action, ledger, setClock } = delayedCommit('precondition', 100, 100);
  await runtime.prepare(action, SURFACE);
  setClock(1_000);
  assert.throws(() => runtime.markDispatchAttempted(), { reasonCode: 'contract-expired' });
  setClock(101);
  await assert.rejects(runtime.prepare(action, SURFACE), { reasonCode: 'precondition-stale' });
  const result = await runtime.settle({ outcome: 'error' }, 0);
  assert.equal(result.commitEvidence?.status, 'aborted');
  assert.equal(result.commitEvidence?.settledAt, 1_000);
  assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
});

test('commit runtime adapter: slow read-back may still be fresh, rollback cannot verify a real dispatch', async () => {
  for (const [returnedAt, observedAt, reason] of [
    [300, 200, 'verified'],
    [201, 100, 'readback-stale'],
    [1_000, 999, 'contract-expired'],
    [99, 99, 'readback-unavailable'],
    [Number.NaN, 100, 'readback-unavailable'],
  ] as const) {
    const { runtime, action, ledger } = delayedCommit('readback', returnedAt, observedAt);
    await runtime.prepare(action, SURFACE);
    runtime.markDispatchAttempted();
    runtime.markDispatched();
    const result = await runtime.settle({ outcome: 'progress' }, 1);
    assert.equal(result.outcome, reason === 'verified' ? 'progress' : 'error');
    assert.equal(result.physicalDispatches, 1);
    assert.equal(result.commitEvidence?.reasonCode, reason);
    assert.equal(result.commitEvidence?.settledAt, returnedAt > 100 ? returnedAt : 100);
    assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
  }
});

test('commit integration: queued input rechecks precondition age and expiry before dispatch', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let queued = 0;
  let clicks = 0;
  let clock = 100;
  let dequeueAt = 0;
  const now = () => clock;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    queued++;
    clock = dequeueAt;
    await (args[6] as () => Promise<unknown>)();
    clicks++;
  });
  const { createExecute } = await import('../src/autonomy/index.ts');
  for (const actionSpineLifecycle of [true, false]) {
    for (const [at, reason] of [[99, 'precondition-stale'], [201, 'precondition-stale'], [1_000, 'contract-expired']] as const) {
      clock = 100;
      dequeueAt = at;
      const action = clickAction();
      const ledger = new CommitContractLedger({ now });
      const execute = createExecute(runtimeDeps({
        now, actionSpineLifecycle,
        commitContracts: ledger,
        commitContractRegistry: { resolve: () => contractFor(action) },
        commitStateObserver: observer(),
      }));
      const result = await execute(action);
      assert.equal(result.outcome, 'error');
      assert.match(result.note ?? '', new RegExp(reason));
      assert.equal(result.physicalDispatches, 0);
      assert.equal(result.commitEvidence?.status, 'aborted');
      assert.equal(result.commitEvidence?.boundaryCrossed, false);
      assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
    }
  }
  assert.equal(queued, 6);
  assert.equal(clicks, 0);
});

test('commit integration: queued input pins the original window, surface and frame only for covered actions', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let queuedChange = () => {};
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    queuedChange();
    await (args[6] as () => Promise<unknown>)();
    clicks++;
  });
  const { createExecute } = await import('../src/autonomy/index.ts');
  for (const actionSpineLifecycle of [true, false]) {
    for (const change of ['window', 'surface', 'snapshot', 'frame', 'missing', 'stable', 'uncovered', 'disabled'] as const) {
      const action = clickAction();
      const covered = change !== 'uncovered' && change !== 'disabled';
      const blocked = covered && change !== 'stable';
      const before = clicks;
      let window = 'original';
      let surface = SURFACE;
      let frame: string | null = 'a'.repeat(16);
      const lastSnapshotRef = { current: snapshot() };
      let samples = 0;
      queuedChange = () => {
        if (change === 'window') window = 'other';
        if (change === 'surface') surface = 'host:1';
        if (change === 'snapshot') lastSnapshotRef.current = { ...snapshot(), dhash: 'b'.repeat(16) };
        if (change === 'frame' || !covered) frame = 'b'.repeat(16);
        if (change === 'missing') frame = null;
      };
      const execute = createExecute(runtimeDeps({
        actionSpineLifecycle, lastSnapshotRef,
        ...(change === 'window' ? { activeTargetWindowId: () => window } : {}),
        evidenceSurface: () => surface,
        ...(change === 'snapshot' ? {} : { preDispatchFrameHash: async () => { samples++; return frame; } }),
        ...(change === 'disabled' ? {} : {
          commitContracts: new CommitContractLedger({ now: () => 100 }),
          commitContractRegistry: { resolve: () => covered ? contractFor(action) : null },
          commitStateObserver: observer(),
        }),
      }));
      const result = await execute(action);
      assert.equal(clicks - before, blocked ? 0 : 1, change);
      assert.equal(result.outcome, blocked ? 'no_effect' : 'progress', change);
      if (blocked) {
        assert.equal(result.physicalDispatches, 0);
        assert.equal(result.dispatchFreshness, 'stale');
        assert.equal(result.commitEvidence?.status, 'aborted');
        assert.equal(result.commitEvidence?.boundaryCrossed, false);
      } else {
        assert.equal(result.commitEvidence?.status, covered ? 'verified' : undefined);
        assert.equal(samples, covered ? 2 : 1);
      }
    }
  }
});

test('commit integration: grid retries respect dispatch limits and require evidence from the final click', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clock = 100;
  const now = () => clock;
  const clicks: number[] = [];
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as () => Promise<unknown>)();
    clicks.push(clock);
    clock += 10;
  });
  const { createExecute } = await import('../src/autonomy/index.ts');
  for (const actionSpineLifecycle of [true, false]) {
    for (const [maxPhysicalDispatches, observedAt, expected] of [
      [1, 110, 'dispatch-limit-exceeded'],
      [2, 105, 'readback-stale'],
      [2, 110, 'verified'],
    ] as const) {
      clock = 100;
      clicks.length = 0;
      const action = clickAction();
      const ledger = new CommitContractLedger({ now });
      // First click misses, then a neighbouring retry changes the target region.
      const samples = [0, 0, 0, 0, 10, 12].map((n, index) => {
        const dhash = '1'.repeat(n) + '0'.repeat(64 - n);
        return { dhash, regionDhash: dhash, width: 512, height: 384, frameId: index + 1 };
      });
      const execute = createExecute(runtimeDeps({
        now, actionSpineLifecycle,
        evidenceGraph: new EvidenceGraph({ now }),
        probe: { sampleFrame: async () => samples.shift() ?? null },
        commitContracts: ledger,
        commitContractRegistry: { resolve: () => ({ ...contractFor(action), maxPhysicalDispatches }) },
        commitStateObserver: observer({ readback: () => {
          const rows = observations(NEXT_REVISION, NEXT_STATE);
          rows.observations[0]!.observedAt = observedAt;
          return rows;
        } }),
      }));
      const result = await execute(action);
      assert.deepEqual(clicks, maxPhysicalDispatches === 1 ? [100] : [100, 110]);
      assert.equal(result.physicalDispatches, clicks.length);
      assert.equal(result.commitEvidence?.physicalDispatches, clicks.length);
      assert.equal(result.outcome, expected === 'verified' ? 'progress' : 'error');
      assert.equal(result.actionEvidenceContract?.status, expected === 'verified' ? 'verified' : 'unknown');
      if (expected === 'dispatch-limit-exceeded') assert.match(result.note ?? '', /dispatch-limit-exceeded/);
      else assert.equal(result.commitEvidence?.reasonCode, expected);
      assert.equal(verifyCommitContractSnapshot(ledger.snapshot()), true);
    }
  }
});

test('commit runtime adapter: rejection retry and sequential actions reset cleanly', async () => {
  const action = clickAction();
  const ledger = new CommitContractLedger({ now: () => 100 });
  let contract: CommitContractInput | null = contractFor(action);
  let precondition = () => observations(NEXT_REVISION, STATE);
  const runtime = new CommitContractRuntime({
    ledger,
    registry: { resolve: () => contract },
    observer: { observe: input => input.phase === 'precondition' ? precondition() : observations(NEXT_REVISION, NEXT_STATE) },
    sessionDigest: sessionDigest(),
    now: () => 100,
    snapshotDhash: () => 'a'.repeat(16),
  });
  await assert.rejects(() => runtime.prepare(action, SURFACE), /state-revision-mismatch/);
  precondition = () => observations(REVISION, STATE);
  assert.equal((await runtime.prepare(action, SURFACE)).allowed, true);
  runtime.markDispatchAttempted();
  runtime.markDispatched();
  assert.equal((await runtime.settle({ outcome: 'progress' }, 1)).commitEvidence?.status, 'verified');

  contract = null;
  assert.equal((await runtime.prepare(action, SURFACE)).allowed, true);
  assert.equal((await runtime.settle({ outcome: 'no_effect' }, 0)).outcome, 'no_effect');
  assert.equal(ledger.summary()?.uncovered, 1);
  runtime.reset();
});

function ledgerWith(overrides: Partial<CommitContractLedgerPort>, base = new CommitContractLedger({ now: () => 100 })): CommitContractLedgerPort {
  return {
    register: base.register.bind(base),
    prepare: base.prepare.bind(base),
    markDispatched: base.markDispatched.bind(base),
    settle: base.settle.bind(base),
    abort: base.abort.bind(base),
    recordUncovered: base.recordUncovered.bind(base),
    summary: base.summary.bind(base),
    snapshot: base.snapshot.bind(base),
    reset: base.reset.bind(base),
    ...overrides,
  };
}

function runtimeFor(ledger: CommitContractLedgerPort, contract: CommitContractInput | null = contractFor(clickAction())): CommitContractRuntime {
  return new CommitContractRuntime({
    ledger,
    registry: { resolve: () => contract },
    observer: observer(),
    sessionDigest: sessionDigest(),
    now: () => 100,
    snapshotDhash: () => 'a'.repeat(16),
  });
}

test('commit runtime adapter: missing ports and ledger faults fail closed', async () => {
  const action = clickAction();
  const missing = new CommitContractRuntime({
    ledger: new CommitContractLedger({ now: () => 100 }),
    sessionDigest: sessionDigest(),
    now: () => 100,
    snapshotDhash: () => null,
  });
  await assert.rejects(() => missing.prepare(action, SURFACE), /invalid-contract/);

  const registerThrow = runtimeFor(ledgerWith({ register: () => { throw new Error('SECRET-REGISTER'); } }));
  await assert.rejects(() => registerThrow.prepare(action, SURFACE), /invalid-contract/);
  const registerReject = runtimeFor(ledgerWith({ register: () => ({ ok: false, reason: 'invalid-contract' }) }));
  await assert.rejects(() => registerReject.prepare(action, SURFACE), /invalid-contract/);
  const prepareThrow = runtimeFor(ledgerWith({ prepare: () => { throw new Error('SECRET-PREPARE'); } }));
  await assert.rejects(() => prepareThrow.prepare(action, SURFACE), /invalid-observation/);
});

test('commit runtime adapter: boundary, abort, and settlement faults remain fail-closed', async () => {
  const action = clickAction();
  const boundaryFault = runtimeFor(ledgerWith({ markDispatched: () => { throw new Error('SECRET-BOUNDARY'); } }));
  assert.equal((await boundaryFault.prepare(action, SURFACE)).allowed, true);
  assert.doesNotThrow(() => boundaryFault.markDispatched());
  boundaryFault.reset();

  const aborted = runtimeFor(ledgerWith({}));
  assert.equal((await aborted.prepare(action, SURFACE)).allowed, true);
  const abortReceipt = await aborted.settle({ outcome: 'no_effect' }, 0);
  assert.equal(abortReceipt.commitEvidence?.status, 'aborted');
  assert.equal(abortReceipt.physicalDispatches, 0);

  const abortFault = runtimeFor(ledgerWith({ abort: () => { throw new Error('SECRET-ABORT'); } }));
  assert.equal((await abortFault.prepare(action, SURFACE)).allowed, true);
  const abortFailed = await abortFault.settle({ outcome: 'no_effect' }, 0);
  assert.equal(abortFailed.outcome, 'error');
  assert.match(abortFailed.note ?? '', /abort-failed/);
  assert.doesNotMatch(abortFailed.note ?? '', /SECRET-ABORT/);

  const settleFault = runtimeFor(ledgerWith({ settle: () => { throw new Error('SECRET-SETTLE'); } }));
  assert.equal((await settleFault.prepare(action, SURFACE)).allowed, true);
  settleFault.markDispatchAttempted();
  settleFault.markDispatched();
  const settleFailed = await settleFault.settle({ outcome: 'progress' }, 1);
  assert.equal(settleFailed.outcome, 'error');
  assert.match(settleFailed.note ?? '', /settle-failed/);
  assert.doesNotMatch(settleFailed.note ?? '', /SECRET-SETTLE/);
});

test('commit integration: Action Spine boundary records the real dispatch before read-back', async t => {
  t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
  let clicks = 0;
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    await (args[6] as (() => Promise<unknown>) | undefined)?.();
    clicks++;
  });
  const action = clickAction();
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    actionSpineLifecycle: true,
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer(),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.commitEvidence?.status, 'verified');
  assert.equal(out.commitEvidence?.boundaryCrossed, true);
  assert.equal(clicks, 1);
});

test('commit integration: input-hold acquisition is covered by the same commit boundary', async () => {
  const action: RuntimePolicyAction = {
    kind: 'hold_key',
    payload: { key: 'alt', ttl_ms: 1_000 },
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.5,
    riskTier: 'benign',
  };
  const execute = (await import('../src/autonomy/index.ts')).createExecute(runtimeDeps({
    inputHolds: inputHolds(),
    commitContracts: new CommitContractLedger({ now: () => 100 }),
    commitContractRegistry: { resolve: () => contractFor(action) },
    commitStateObserver: observer(),
  }));
  const out = await execute(action);
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.commitEvidence?.status, 'verified');
  assert.equal(out.commitEvidence?.boundaryCrossed, true);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const action = clickAction();
  const ledger = new CommitContractLedger({ now: () => 0 });
  let snapshotValue: ReturnType<CommitContractLedger['snapshot']> = null;
  const anchored: CommitContractLedgerPort = {
    register: ledger.register.bind(ledger),
    prepare: ledger.prepare.bind(ledger),
    markDispatched: ledger.markDispatched.bind(ledger),
    settle: ledger.settle.bind(ledger),
    abort: ledger.abort.bind(ledger),
    recordUncovered: ledger.recordUncovered.bind(ledger),
    summary: ledger.summary.bind(ledger),
    snapshot: () => snapshotValue,
    reset: () => { snapshotValue = ledger.snapshot(); },
  };
  const contract = contractFor(action);
  contract.issuedAt = 0;
  contract.expiresAt = 1_000;
  ledger.register(contract);
  const prepared = ledger.prepare({ contractId: contract.id, action: contract.action, observations: observations(REVISION, STATE), now: 100 });
  assert.ok(prepared.commitId);
  ledger.markDispatched({ commitId: prepared.commitId, at: 100 });
  ledger.settle({ commitId: prepared.commitId, observations: observations(NEXT_REVISION, NEXT_STATE), executorOutcome: 'no_effect', physicalDispatches: 1, now: 100 });
  snapshotValue = ledger.snapshot();
  const out = await runPilotLoop({
    toolName,
    config: config({ autonomyCommitContracts: enabled }),
    deps: {
      now: () => 0,
      sleep: async () => {},
      ...(enabled ? { commitContracts: anchored, commitContractRegistry: { resolve: () => null }, commitStateObserver: observer() } : {}),
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('commit integration: autonomous_run and autonomy_resume anchors carry a verifiable snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const value = out.state_anchor.commit_contracts;
    assert.ok(value, toolName);
    assert.equal(verifyCommitContractSnapshot(value), true);
    assert.equal(value.summary.verified, 1);
    assert.doesNotMatch(JSON.stringify(value), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SESSION|host:0/);
  }
});
