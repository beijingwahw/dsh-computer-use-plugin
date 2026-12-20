import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  createExecute,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { recordFactEvidence, snapshotEvidenceSubject } from '../src/autonomy/evidenceGraphAdapters.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { VerifiedFact } from '../src/verifiedFacts.ts';

function config(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    ...overrides,
  } as Config;
}

function fakeWorld(): { deps: RuntimeDeps; setDhash: (value: string) => void } {
  let clock = 1_000;
  let dhash = 'a'.repeat(64);
  const deps: RuntimeDeps = {
    capture: async () => Buffer.from([0]),
    imageSize: async () => ({ width: 640, height: 480 }),
    dhashOf: async () => dhash,
    readWords: async () => [],
    groundVlm: async () => [],
    uiaElements: null,
    pilotId: 'pilot-a',
    targetWindowId: 'win32:42',
    now: () => (clock += 50),
    sleep: async () => {},
  };
  return { deps, setDhash: value => { dhash = value; } };
}

function snapshot(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 640,
    height: 480,
    dhash: 'a'.repeat(64),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
    ...overrides,
  };
}

test('autonomy evidence graph: default off attaches no graph and preserves perception', async () => {
  const world = fakeWorld();
  const stack = buildAutonomyStack(config({ autonomyEvidenceGraph: false }), world.deps);
  assert.equal(world.deps.evidenceGraph, undefined);
  assert.equal(stack.evidenceGraph, undefined);
  const perceived = await stack.perceive();
  assert.equal(perceived.dhash, 'a'.repeat(64));
  assert.equal(perceived.width, 640);
});

test('autonomy evidence graph: opt-in creates a shared graph and explicit injection wins', () => {
  const created = fakeWorld();
  const createdStack = buildAutonomyStack(config({ autonomyEvidenceGraph: true }), created.deps);
  assert.ok(created.deps.evidenceGraph instanceof EvidenceGraph);
  assert.equal(createdStack.evidenceGraph, created.deps.evidenceGraph);

  const injected = new EvidenceGraph({ now: () => 2_000 });
  const explicit = fakeWorld();
  explicit.deps.evidenceGraph = injected;
  const explicitStack = buildAutonomyStack(config({ autonomyEvidenceGraph: true }), explicit.deps);
  assert.equal(explicitStack.evidenceGraph, injected);
  assert.equal(explicit.deps.evidenceGraph, injected);
});

test('autonomy evidence graph: perception, action, outcome, and follow-up observation share causal edges', async () => {
  const world = fakeWorld();
  const stack = buildAutonomyStack(config({ autonomyEvidenceGraph: true }), world.deps);
  const graph = world.deps.evidenceGraph!;
  const firstSnapshot = await stack.perceive();
  const observations = graph.query({ sessionId: 'pilot-a', surface: 'win32:42', kinds: ['observation'] });
  assert.equal(firstSnapshot.dhash, 'a'.repeat(64));
  assert.equal(observations.length, 1);
  const firstObservation = observations[0]!;
  assert.equal(observations[0]?.id, graph.latest(snapshotEvidenceSubject('pilot-a', 'win32:42'), {
    sessionId: 'pilot-a', surface: 'win32:42', kind: 'observation',
  })?.id);

  const execute = createExecute({ ...world.deps, spec: { goal: 'g', successCriteria: [] } });
  const result = await execute({
    kind: 'declare', rationale: 'inspect', expectedEffect: 'none', utility: 0, riskTier: 'benign',
  });
  assert.equal(result.outcome, 'no_effect');
  const actions = graph.query({ sessionId: 'pilot-a', surface: 'win32:42', kinds: ['action'] });
  const outcomes = graph.query({ sessionId: 'pilot-a', surface: 'win32:42', kinds: ['outcome'] });
  assert.equal(actions.length, 1);
  assert.equal(outcomes.length, 1);
  const edges = graph.snapshot().edges;
  assert.equal(edges.some(edge => edge.from === actions[0]!.id && edge.to === firstObservation.id && edge.relation === 'used'), true);
  assert.equal(edges.some(edge => edge.from === actions[0]!.id && edge.to === outcomes[0]!.id && edge.relation === 'causes'), true);

  world.setDhash('b'.repeat(64));
  const secondSnapshot = await stack.perceive();
  const secondObservation = graph.query({ sessionId: 'pilot-a', surface: 'win32:42', kinds: ['observation'] }).at(-1)!;
  assert.equal(secondSnapshot.dhash, 'b'.repeat(64));
  assert.equal(graph.getNode(firstObservation.id)?.status, 'superseded');
  assert.equal(graph.conflicts({ sessionId: 'pilot-a', surface: 'win32:42' }).length, 0);
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === actions[0]!.id && edge.to === secondObservation.id && edge.relation === 'follows'), true);
});

test('autonomy evidence graph: throwing graph methods never block perception or execution', async () => {
  const throwing = {
    latest: () => { throw new Error('graph offline'); },
    addNode: () => { throw new Error('graph offline'); },
  } as unknown as EvidenceGraph;
  const world = fakeWorld();
  world.deps.evidenceGraph = throwing;
  const stack = buildAutonomyStack(config({ autonomyEvidenceGraph: true }), world.deps);
  const perceived = await stack.perceive();
  assert.equal(perceived.dhash, 'a'.repeat(64));
  const execute = createExecute({ ...world.deps, spec: { goal: 'g', successCriteria: [] } });
  const result = await execute({
    kind: 'declare', rationale: 'inspect', expectedEffect: 'none', utility: 0, riskTier: 'benign',
  });
  assert.equal(result.outcome, 'no_effect');
});

function achievedFinalStateDeps(graph: EvidenceGraph): AutonomyDeps {
  const goal = new GoalStateMachine({
    goal: 'save document', successCriteria: ['text:saved'], maxSteps: 1,
  }, () => 4_000);
  goal.recordAll('met');
  return {
    goal,
    perceive: async () => snapshot({ takenAt: 4_000 }),
    policy: { decide: async () => ({
      action: {
        kind: 'declare' as const, rationale: 'inspect', expectedEffect: 'none',
        utility: 0, riskTier: 'benign' as const,
      },
      uncertain: false,
      degraded: false,
    }) },
    execute: async () => ({ outcome: 'no_effect' as const }),
    finalStateObserver: async () => ({
      status: 'pass' as const,
      evidence: 'present',
      checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass' as const, evidence: 'present' }],
    }),
    evidenceGraph: graph,
    evidenceSurface: () => 'win32:42',
    pilotId: 'pilot-a',
    now: () => 4_000,
    sleep: async () => {},
  };
}

test('autonomy evidence graph: final-state checkpoints use the active surface and support criterion facts', async () => {
  const graph = new EvidenceGraph({ now: () => 4_000 });
  const fact: VerifiedFact = {
    id: 1,
    sessionId: 'pilot-a',
    criterion: 'text:saved',
    kind: 'expected_text',
    fingerprint: 'a'.repeat(64),
    surface: 'win32:42',
    evidenceRef: 'click_mouse·L3-semantic',
    point: { x: 0.5, y: 0.5 },
    at: 1_000,
  };
  const factNode = recordFactEvidence(graph, fact, { sessionId: 'pilot-a', surface: 'win32:42' })!;
  const result = await runAutonomousLoop(achievedFinalStateDeps(graph));
  assert.equal(result.phase, 'achieved');
  const finalStates = graph.query({ sessionId: 'pilot-a', surface: 'win32:42', kinds: ['final-state'] });
  assert.equal(finalStates.length, 1);
  assert.equal(finalStates[0]?.claim, 'pass');
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === finalStates[0]!.id && edge.to === factNode.id && edge.relation === 'supports'), true);
});

test('autonomy evidence graph: final-state write failures remain fail-soft', async () => {
  const throwing = {
    addNode: () => { throw new Error('graph offline'); },
  } as unknown as EvidenceGraph;
  const result = await runAutonomousLoop(achievedFinalStateDeps(throwing));
  assert.equal(result.phase, 'achieved');
});
