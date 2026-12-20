import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  ObservationActionEvidenceProjector,
  ObservationActionLedger,
  PilotStore,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ObservationActionEvidenceProjectorPort } from '../src/autonomy/observationActionEvidence.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Partial<ConfigType> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 3,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    ...overrides,
  });
}

function snapshot(dhash: string, takenAt: number): WorldSnapshot {
  return {
    takenAt,
    width: 1_920,
    height: 1_080,
    dhash,
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function observation(kind: 'scroll' | 'inspect' | 'ask_vlm'): PolicyAction {
  return { kind, rationale: 'observe', expectedEffect: 'new evidence', utility: 0.4, riskTier: 'benign' };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => 1_000),
    perceive: async () => snapshot('a', 1_000),
    policy: { decide: async () => ({ action: observation('scroll'), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

function addFrame(graph: EvidenceGraph, frameId: string, at: number): void {
  graph.addNode({
    kind: 'observation',
    subject: 'snapshot:s:host:0',
    claim: `dhash:${frameId}`,
    value: { dhash: frameId },
    source: 'perception',
    sessionId: 's',
    surface: 'host:0',
    frameId,
    scope: `frame:${frameId}`,
    at,
  });
}

test('autonomy observation action evidence: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyEvidenceGraph: true,
    autonomyObservationActionEvidence: false,
  }), offDeps);
  assert.equal(off.observationActionEvidence, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyEvidenceGraph: true,
    autonomyObservationActionEvidence: true,
  }), onDeps);
  assert.ok(on.observationActionEvidence instanceof ObservationActionEvidenceProjector);
  assert.equal(onDeps.observationActionEvidence, on.observationActionEvidence);

  const noLedger = buildAutonomyStack(config({
    autonomyObservationActionLedger: false,
    autonomyEvidenceGraph: true,
    autonomyObservationActionEvidence: true,
  }), { now: () => 0, sleep: async () => {} });
  assert.equal(noLedger.observationActionEvidence, undefined);

  const graph = new EvidenceGraph({ now: () => 0 });
  const ledger = new ObservationActionLedger();
  const injected = new ObservationActionEvidenceProjector(graph, { now: () => 0 });
  const explicitDeps: RuntimeDeps = {
    now: () => 0,
    sleep: async () => {},
    evidenceGraph: graph,
    observationActions: ledger,
    observationActionEvidence: injected,
  };
  const explicit = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyEvidenceGraph: true,
    autonomyObservationActionEvidence: true,
  }), explicitDeps);
  assert.equal(explicit.observationActionEvidence, injected);
});

test('autonomy observation action evidence: end-of-run projection links ledger records to graph nodes', async () => {
  const graph = new EvidenceGraph({ now: () => 1_000 });
  addFrame(graph, 'a', 1);
  addFrame(graph, 'b', 10);
  addFrame(graph, 'c', 20);
  const ledger = new ObservationActionLedger();
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 1_000 });
  const actions = ['scroll', 'inspect', 'ask_vlm'] as const;
  let perceived = 0;
  let decided = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => 1_000),
    evidenceGraph: graph,
    evidenceSurface: () => 'host:0',
    pilotId: 's',
    observationActions: ledger,
    observationActionEvidence: projector,
    perceive: async () => snapshot(['a', 'b', 'c'][Math.min(perceived++, 2)], 1_000),
    policy: { decide: async () => ({ action: observation(actions[Math.min(decided++, 2)]), uncertain: false, degraded: false }) },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.observationActionEvidence?.projectedRecords, 3);
  assert.equal(result.observationActionEvidence?.actionNodes, 3);
  assert.equal(result.observationActionEvidence?.outcomeNodes, 3);
  assert.equal(graph.query({ sessionId: 's', surface: 'host:0', kinds: ['action'] }).length, 3);
  assert.equal(graph.query({ sessionId: 's', surface: 'host:0', kinds: ['outcome'] }).length, 3);
});

test('autonomy observation action evidence: absent or throwing projector never changes the run', async () => {
  const absent = await runAutonomousLoop(loopDeps());
  assert.equal(absent.observationActionEvidence, undefined);

  const throwing: ObservationActionEvidenceProjectorPort = {
    reset: () => { throw new Error('offline'); },
    project: () => { throw new Error('offline'); },
    summary: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({
    observationActions: new ObservationActionLedger(),
    observationActionEvidence: throwing,
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 3);
  assert.equal(result.observationActionEvidence, undefined);
});

async function runAnchor(enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({
      autonomyObservationActionLedger: enabled,
      autonomyEvidenceGraph: enabled,
      autonomyObservationActionEvidence: enabled,
      autonomyMaxSteps: 1,
    }),
    deps: { now: () => 0, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy observation action evidence: autonomous_run anchor is default-off and opt-in', async () => {
  const off = await runAnchor(false);
  assert.equal(Object.hasOwn(off.state_anchor, 'observation_action_evidence'), false);
  const on = await runAnchor(true);
  const summary = on.state_anchor.observation_action_evidence;
  assert.ok(summary);
  assert.equal(summary.projectedRecords, 0);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);
});
