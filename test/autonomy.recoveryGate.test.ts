import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import {
  durableActionLifecycleRunId,
  type DurableActionLifecycleRecovery,
} from '../src/actionLifecycleJournal.ts';
import type {
  DurableActionLifecycleRecoveryQueryResult,
} from '../src/actionLifecycleRecovery.ts';
import type { DurableWalCapability } from '../src/journal.ts';
import { evaluateAutonomyRecoveryGate } from '../src/autonomy/recoveryGate.ts';
import { runPilotLoop, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';
import { PilotStore, GoalStateMachine, runAutonomousLoop, type AutonomyDeps } from '../src/autonomy/index.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { recordSnapshotEvidence } from '../src/autonomy/evidenceGraphAdapters.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
const CAPABILITY: DurableWalCapability = {
  level: 'file-fsync', singleWriter: true, platform: 'win32', directoryFsync: 'unsupported',
  lock: 'acquired', adopted: true, walTip: 'a'.repeat(64), walSeq: 2, boot: 1, incompleteHistory: false,
};

function recovery(overrides: Partial<DurableActionLifecycleRecovery> = {}): DurableActionLifecycleRecovery {
  return {
    lifecycleId: `ALC-${'a'.repeat(32)}`,
    runId: '1111111111111111',
    classification: 'interrupted-post-boundary',
    recommendedAction: 're-perceive-same-surface',
    actionKey: 'autonomy:click',
    dangerous: false,
    surface: 'host:0',
    firstAt: 100,
    lastAt: 200,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

function queryResult(recoveries: DurableActionLifecycleRecovery[] = [], overrides: Partial<DurableActionLifecycleRecoveryQueryResult> = {}): DurableActionLifecycleRecoveryQueryResult {
  return {
    status: recoveries.length > 0 ? 'DEGRADED' : 'SUCCESS',
    state_anchor: {
      durable: true,
      capability: CAPABILITY,
      counts: { total: recoveries.length, settled: 0, interrupted_post_boundary: recoveries.length, aborted_or_not_dispatched: 0, orphan: 0, duplicate_terminal: 0, incomplete_history: 0 },
      quarantined: 0,
      evicted: 0,
      truncated: false,
    },
    recoveries,
    integrity_issues: [],
    next_step: 'test',
    ...overrides,
  };
}

function snapshot(takenAt: number, dhash = 'a'.repeat(16)): WorldSnapshot {
  return {
    takenAt, width: 512, height: 384, dhash, elements: [], textDigest: '', popups: [],
    focusedRegion: null, sceneLabel: '', degraded: [], notes: [],
  };
}

function click(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 10, y0: 10, x1: 90, y1: 50 }, center: { x: 50, y: 30 } },
    rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  };
}

test('recovery gate config is default-off and requires durable journaling when enabled', async () => {
  assert.equal(resolve({}).autonomyRecoveryGate, false);
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  let queries = 0;
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({ autonomyEnabled: true, autonomyRecoveryGate: false, autonomyW1Exec: false, autonomyW1FrameGate: false, enableProphecy: false }),
    deps: { now: () => 0, sleep: async () => {}, recoveryQuery: () => { queries++; throw new Error('must-not-query'); } },
    spec, goalMachine: goal, store, token,
  });
  assert.equal(queries, 0);
  assert.equal(JSON.parse(out).status, 'FAILED');

  let captures = 0;
  const disabled = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({ autonomyEnabled: true, autonomyRecoveryGate: true, actionSpineLifecycleDurable: false }),
    deps: { capture: async () => { captures++; return Buffer.from([1]); }, recoveryQuery: () => { queries++; throw new Error('must-not-query'); } },
    spec, goalMachine: new GoalStateMachine(spec, () => 0), store, token: store.begin(spec, 0)!,
  });
  assert.equal(JSON.parse(disabled).status, 'FAILED');
  assert.match(JSON.parse(disabled).state_anchor.error, /requires actionSpineLifecycleDurable/);
  assert.equal(captures, 0);
  assert.equal(queries, 0);
});

test('recovery gate blocks dangerous and integrity-unknown histories before perception', async () => {
  const token = 'AUTO-12345678';
  const runId = durableActionLifecycleRunId(token);
  const dangerous = evaluateAutonomyRecoveryGate({
    token, toolName: 'autonomous_run',
    query: () => queryResult([recovery({ runId, dangerous: true, recommendedAction: 'human-review-required' })]),
  });
  assert.equal(dangerous.ok, false);
  assert.equal(!dangerous.ok && dangerous.kind, 'dangerous');

  const truncated = evaluateAutonomyRecoveryGate({
    token, toolName: 'autonomous_run',
    query: () => queryResult([], { state_anchor: { ...queryResult().state_anchor, truncated: true } }),
  });
  assert.equal(truncated.ok, false);
  assert.equal(!truncated.ok && truncated.kind, 'integrity');

  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const pilotToken = store.begin(spec, 0)!;
  const pilotRunId = durableActionLifecycleRunId(pilotToken);
  let captures = 0;
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({ autonomyEnabled: true, autonomyRecoveryGate: true, actionSpineLifecycleDurable: true }),
    deps: {
      capture: async () => { captures++; return Buffer.from([1]); },
      recoveryQuery: () => queryResult([recovery({ runId: pilotRunId, dangerous: true, recommendedAction: 'human-review-required' })]),
    },
    spec, goalMachine: new GoalStateMachine(spec, () => 0), store, token: pilotToken,
  });
  assert.equal(JSON.parse(out).status, 'ACTION_REQUIRED');
  assert.equal(captures, 0);
});

test('recovery gate rejects legacy unbound interruptions during resume', () => {
  const token = 'AUTO-12345678';
  const runId = durableActionLifecycleRunId(token);
  const decision = evaluateAutonomyRecoveryGate({
    token, toolName: 'autonomy_resume', startedAt: 1_000,
    query: (_wal, options) => options?.runId === runId
      ? queryResult()
      : queryResult([recovery({ runId: undefined, lastAt: 1_500 })]),
  });
  assert.equal(decision.ok, false);
  assert.equal(!decision.ok && decision.kind, 'legacy-unbound');
});

test('non-dangerous recovery requires fresh same-surface perception before policy or dispatch', async () => {
  const graph = new EvidenceGraph({ now: () => 0 });
  const frames = [snapshot(50), snapshot(250, 'b'.repeat(16))];
  let perceptions = 0;
  let decisions = 0;
  let dispatches = 0;
  let seenRecovery: readonly unknown[] | undefined;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 1 }, () => 0),
    perceive: async () => {
      const frame = frames[Math.min(perceptions, frames.length - 1)]!;
      perceptions++;
      recordSnapshotEvidence(graph, frame, { sessionId: '_anon', surface: 'host:0', at: frame.takenAt });
      return frame;
    },
    policy: { decide: async ctx => { decisions++; seenRecovery = ctx.recovery; return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    evidenceGraph: graph,
    recoverySurface: () => 'host:0',
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runAutonomousLoop(deps, { maxSteps: 1, initialRecovery: [recovery()] });
  assert.equal(perceptions, 2);
  assert.equal(decisions, 1);
  assert.equal(dispatches, 1);
  assert.equal(result.phase, 'aborted');
  assert.deepEqual(seenRecovery, [{
    lifecycleId: recovery().lifecycleId,
    runId: recovery().runId,
    classification: 'interrupted-post-boundary',
    recommendedAction: 're-perceive-same-surface',
    actionKey: 'autonomy:click',
    dangerous: false,
    surface: 'host:0',
    firstAt: 100,
    lastAt: 200,
  }]);
  assert.equal(JSON.stringify(seenRecovery).includes('raw-pilot-token'), false);
  const rows = graph.query({ kinds: ['recovery'] });
  assert.equal(rows.length, 1);
  assert.equal(graph.snapshot().edges.some(edge => edge.from === rows[0]!.id && edge.relation === 'follows'), true);
});

test('recovery review escalates after three stale or wrong-surface perceptions with zero dispatch', async () => {
  let perceptions = 0;
  let decisions = 0;
  let dispatches = 0;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 5 }, () => 0),
    perceive: async () => { perceptions++; return snapshot(250); },
    policy: { decide: async () => { decisions++; return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    recoverySurface: () => 'host:1',
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runAutonomousLoop(deps, { maxSteps: 5, initialRecovery: [recovery()] });
  assert.equal(perceptions, 3);
  assert.equal(decisions, 0);
  assert.equal(dispatches, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.escalateReason, 'recovery-review');
});

test('writer capability degradation blocks the unified resume snapshot', () => {
  for (const change of [{ lock: 'busy' }, { directoryFsync: 'failed' }, { incompleteHistory: true }] as const) {
    const result = evaluateAutonomyRecoveryGate({
      token: 'test', toolName: 'autonomy_resume', startedAt: 1,
      query: () => {
        const snapshot = queryResult();
        snapshot.state_anchor.capability = { ...CAPABILITY, ...change };
        return snapshot;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.kind, 'integrity');
  }
});

test('resume uses one complete view per decision and never caches between decisions', () => {
  const token = 'test';
  const runId = durableActionLifecycleRunId(token);
  let reads = 0;
  const decide = () => evaluateAutonomyRecoveryGate({
    token, toolName: 'autonomy_resume', startedAt: 100,
    query: (_, options) => {
      assert.equal(options?.runId, undefined);
      assert.equal(options?.limit, 50);
      return queryResult([recovery({ runId: 'eeeeeeeeeeeeeeee', dangerous: true }),
        recovery({ runId: undefined, lastAt: 99 }), recovery({ runId, dangerous: ++reads > 1 })]);
    },
  });
  const first = decide();
  assert.equal(first.ok && first.recoveries.length, 1);
  assert.equal(reads, 1);
  const second = decide();
  assert.equal(!second.ok && second.kind, 'dangerous');
  assert.equal(reads, 2);
});

test('unclassified interrupted action cannot silently disappear from review', () => {
  const token = 'test';
  const result = evaluateAutonomyRecoveryGate({
    token, toolName: 'autonomy_resume', startedAt: 1,
    query: () => queryResult([recovery({ runId: durableActionLifecycleRunId(token), dangerous: undefined })]),
  });
  assert.equal(!result.ok && result.reasonCode, 'recovery-risk-unknown');
});
