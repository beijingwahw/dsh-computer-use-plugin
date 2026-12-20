import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Config, type Config as ConfigType } from '../src/config.ts';
import type { InputHoldRecovery, InputHoldRecoveryClass } from '../src/inputHoldLifecycle.ts';
import type { DurableInputHoldRecoveryQueryResult } from '../src/inputHoldRecovery.ts';
import type { DurableActionLifecycleRecoveryQueryResult } from '../src/actionLifecycleRecovery.ts';
import type { DurableWalCapability } from '../src/journal.ts';
import { runPilotLoop, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';
import {
  PilotStore,
  GoalStateMachine,
  runAutonomousLoop,
  buildAutonomyStack,
  type AutonomyDeps,
} from '../src/autonomy/index.ts';
import type { RuntimeInputHolds } from '../src/autonomy/runtime.types.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { recordSnapshotEvidence } from '../src/autonomy/evidenceGraphAdapters.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
const CAPABILITY: DurableWalCapability = {
  level: 'file-fsync', singleWriter: true, platform: 'win32', directoryFsync: 'unsupported',
  lock: 'acquired', adopted: true, walTip: 'a'.repeat(64), walSeq: 2, boot: 1, incompleteHistory: false,
};

function actionQuery(): DurableActionLifecycleRecoveryQueryResult {
  return {
    status: 'SUCCESS',
    state_anchor: {
      durable: true,
      capability: CAPABILITY,
      counts: { total: 0, settled: 0, interrupted_post_boundary: 0, aborted_or_not_dispatched: 0, orphan: 0, duplicate_terminal: 0, incomplete_history: 0 },
      quarantined: 0,
      evicted: 0,
      truncated: false,
    },
    recoveries: [],
    integrity_issues: [],
    next_step: 'clean',
  };
}

function hold(classification: InputHoldRecoveryClass, overrides: Partial<InputHoldRecovery> = {}): InputHoldRecovery {
  return {
    holdLifecycleId: `IHL-${'a'.repeat(32)}`,
    classification,
    recommendedAction: classification === 'released' ? 'none' : 'inspect-input-holds',
    kind: 'key',
    targetDigest: '0123456789abcdef',
    holdRef: '0011223344556677',
    ttlMs: 1_000,
    expiresAt: 2_000,
    surface: 'host:0',
    firstAt: 1_000,
    lastAt: 1_100,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

function holdQuery(holds: InputHoldRecovery[], overrides: Partial<DurableInputHoldRecoveryQueryResult> = {}): DurableInputHoldRecoveryQueryResult {
  return {
    status: holds.some(item => item.classification !== 'released') ? 'DEGRADED' : 'SUCCESS',
    state_anchor: {
      durable: true,
      capability: { ...CAPABILITY },
      counts: {
        total: holds.length,
        acquire_unknown: holds.filter(item => item.classification === 'acquire-unknown').length,
        held: holds.filter(item => item.classification === 'held').length,
        expiry_unverified: holds.filter(item => item.classification === 'expiry-unverified').length,
        release_unknown: holds.filter(item => item.classification === 'release-unknown').length,
        release_failed: holds.filter(item => item.classification === 'release-failed').length,
        released: holds.filter(item => item.classification === 'released').length,
        orphan: holds.filter(item => item.classification === 'orphan').length,
        duplicate: holds.filter(item => item.classification === 'duplicate').length,
        incomplete: holds.filter(item => item.classification === 'incomplete').length,
      },
      quarantined: 0,
      evicted: 0,
      truncated: false,
    },
    holds,
    integrity_issues: [],
    next_step: 'test',
    ...overrides,
  };
}

function snapshot(takenAt: number): WorldSnapshot {
  return {
    takenAt, width: 512, height: 384, dhash: 'a'.repeat(16), elements: [], textDigest: '', popups: [],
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

function inputHolds(getInputHolds: () => Promise<any[]>): RuntimeInputHolds {
  return {
    holdKey: async () => { throw new Error('must-not-acquire'); },
    holdMouse: async () => { throw new Error('must-not-acquire'); },
    releaseHold: async () => { throw new Error('must-not-release'); },
    releaseAllHolds: async () => { throw new Error('must-not-release'); },
    getInputHolds,
    getInputHoldAudit: async () => { throw new Error('must-not-read-audit'); },
  };
}

function config(overrides: Record<string, unknown> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyRecoveryGate: true,
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    ...overrides,
  });
}

async function runPilot(cfg: ConfigType, deps: AutonomousRunDeps) {
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  return runPilotLoop({
    toolName: 'autonomous_run',
    config: cfg,
    deps,
    spec,
    goalMachine: new GoalStateMachine(spec, () => 0),
    store,
    token,
  });
}

test('input-hold recovery gate is default-off and adds no query or output', async () => {
  let queries = 0;
  let captures = 0;
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({ autonomyRecoveryGate: false }),
    deps: {
      now: () => 0,
      sleep: async () => {},
      capture: async () => { captures++; return Buffer.from([1]); },
      inputHoldRecoveryQuery: () => { queries++; throw new Error('must-not-query'); },
    },
    spec,
    goalMachine: goal,
    store,
    token: store.begin(spec, 0)!,
  });
  assert.equal(queries, 0);
  assert.equal(captures, 0);
  assert.equal(JSON.parse(out).input_holds, undefined);
});

test('input-hold recovery gate validates Action Lifecycle prerequisite before perception', async () => {
  let holdQueries = 0;
  let captures = 0;
  const out = await runPilot(config({ actionSpineLifecycle: false }), {
    capture: async () => { captures++; return Buffer.from([1]); },
    recoveryQuery: actionQuery,
    inputHoldRecoveryQuery: () => { holdQueries++; return holdQuery([]); },
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.status, 'FAILED');
  assert.match(parsed.state_anchor.error, /requires actionSpineLifecycle/);
  assert.equal(holdQueries, 0);
  assert.equal(captures, 0);
});

test('held input lease blocks autonomous run before perception', async () => {
  let captures = 0;
  const out = await runPilot(config(), {
    capture: async () => { captures++; return Buffer.from([1]); },
    recoveryQuery: actionQuery,
    inputHoldRecoveryQuery: () => holdQuery([hold('held')]),
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.status, 'ACTION_REQUIRED');
  assert.equal(parsed.state_anchor.recovery.reason_code, 'input-hold-still-held');
  assert.equal(captures, 0);
});

test('integrity-unknown input-hold history blocks autonomous run before perception', async () => {
  let captures = 0;
  const out = await runPilot(config(), {
    capture: async () => { captures++; return Buffer.from([1]); },
    recoveryQuery: actionQuery,
    inputHoldRecoveryQuery: () => holdQuery([], { status: 'FAILED', error: 'wal-missing' }),
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.status, 'FAILED');
  assert.match(parsed.state_anchor.error, /missing, damaged, or bounded incompletely/);
  assert.equal(captures, 0);
});

test('expiry-unverified lease requires fresh empty active holds before policy or dispatch', async () => {
  let perceptions = 0;
  let reads = 0;
  let decisions = 0;
  let dispatches = 0;
  const graph = new EvidenceGraph({ now: () => 0 });
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 1 }, () => 0),
    perceive: async () => {
      perceptions++;
      const current = snapshot(250);
      recordSnapshotEvidence(graph, current, { sessionId: 'pilot-a', surface: 'host:0', at: 250 });
      return current;
    },
    policy: { decide: async () => { decisions++; return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    inputHolds: inputHolds(async () => { reads++; return []; }),
    recoverySurface: () => 'host:0',
    evidenceGraph: graph,
    evidenceSurface: () => 'host:0',
    pilotId: 'pilot-a',
    frameHash: async () => 'a'.repeat(16),
    perceptionGate: { enabled: true },
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runAutonomousLoop(deps, {
    maxSteps: 1,
    initialInputHoldRecovery: [hold('expiry-unverified', { firstAt: 100, lastAt: 200 })],
  });
  assert.equal(perceptions, 1);
  assert.equal(reads, 1);
  assert.equal(decisions, 1);
  assert.equal(dispatches, 1);
  assert.equal(result.phase, 'aborted');
  const rows = graph.query({ sessionId: 'pilot-a', surface: 'host:0', kinds: ['input-hold-recovery'] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.value.physicalReview, 'empty-active-holds');
  assert.equal(graph.snapshot().edges.some(edge => edge.from === rows[0]!.id && edge.relation === 'follows'), true);
});

test('active physical lease blocks dispatch and escalates after three fresh observations', async () => {
  let perceptions = 0;
  let reads = 0;
  let decisions = 0;
  let dispatches = 0;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 5 }, () => 0),
    perceive: async () => { perceptions++; return snapshot(250 + perceptions); },
    policy: { decide: async () => { decisions++; return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    inputHolds: inputHolds(async () => {
      reads++;
      return [{ hold_id: 'raw-hold-id', kind: 'key', target: 'ctrl', ttl_ms: 1_000, remaining_ms: 100 }];
    }),
    recoverySurface: () => 'host:0',
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runAutonomousLoop(deps, {
    maxSteps: 5,
    initialInputHoldRecovery: [hold('expiry-unverified', { lastAt: 200 })],
  });
  assert.equal(perceptions, 3);
  assert.equal(reads, 3);
  assert.equal(decisions, 0);
  assert.equal(dispatches, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.escalateReason, 'recovery-review');
  assert.equal(JSON.stringify(result).includes('raw-hold-id'), false);
});

test('explicit Android surface makes host input-hold recovery non-applicable', async () => {
  let reads = 0;
  let dispatches = 0;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 1 }, () => 0),
    perceive: async () => snapshot(250),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    inputHolds: inputHolds(async () => { reads++; throw new Error('must-not-read'); }),
    recoverySurface: () => 'android:device-1',
    now: () => 0,
    sleep: async () => {},
  };
  await runAutonomousLoop(deps, {
    maxSteps: 1,
    initialInputHoldRecovery: [hold('expiry-unverified', { lastAt: 200 })],
  });
  assert.equal(reads, 0);
  assert.equal(dispatches, 1);
});

test('input-hold recovery evidence graph failures remain fail-soft', async () => {
  let decisions = 0;
  let dispatches = 0;
  const throwing = {
    latest: () => { throw new Error('graph offline'); },
    addNode: () => { throw new Error('graph offline'); },
  } as unknown as EvidenceGraph;
  const deps: AutonomyDeps = {
    goal: new GoalStateMachine({ goal: 'g', successCriteria: ['never'], maxSteps: 1 }, () => 0),
    perceive: async () => snapshot(250),
    policy: { decide: async () => { decisions++; return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => { dispatches++; return { outcome: 'no_effect' }; },
    inputHolds: inputHolds(async () => []),
    recoverySurface: () => 'host:0',
    evidenceGraph: throwing,
    evidenceSurface: () => 'host:0',
    pilotId: 'pilot-a',
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runAutonomousLoop(deps, {
    maxSteps: 1,
    initialInputHoldRecovery: [hold('expiry-unverified', { firstAt: 100, lastAt: 200 })],
  });
  assert.equal(decisions, 1);
  assert.equal(dispatches, 1);
  assert.equal(result.phase, 'aborted');
});

test('autonomy stack injects input-hold observation only when both recovery flags are enabled', () => {
  const off = buildAutonomyStack(config({ autonomyRecoveryGate: false }), {});
  assert.equal(off.inputHolds, undefined);
  const port = inputHolds(async () => []);
  const on = buildAutonomyStack(config(), { inputHolds: port });
  assert.equal(on.inputHolds, port);
  const source = readFileSync(new URL('../src/tools/autonomousRun.ts', import.meta.url), 'utf8');
  assert.match(source, /initialInputHoldRecovery,/);
});
