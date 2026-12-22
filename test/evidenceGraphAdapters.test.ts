import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  criterionEvidenceSubject,
  recordActionEvidence,
  recordFactEvidence,
  recordFinalStateEvidence,
  recordPredictivePlanEvidence,
  recordRecoveryEvidence,
  recordSnapshotEvidence,
  snapshotEvidenceSubject,
} from '../src/autonomy/evidenceGraphAdapters.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { VerifiedFact } from '../src/verifiedFacts.ts';
import type { DurableActionLifecycleRecovery } from '../src/actionLifecycleJournal.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';

function snapshot(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [{
      label: 'Save',
      role: 'button',
      bbox: { x0: 100, y0: 100, x1: 180, y1: 140 },
      center: { x: 140, y: 120 },
      confidence: 0.9,
      source: 'vlm',
      interactive: true,
    }],
    textDigest: 'Save document',
    popups: [],
    focusedRegion: null,
    sceneLabel: 'editor',
    degraded: [],
    notes: [],
    ...overrides,
  };
}

test('evidence adapters: snapshots supersede frames and retain element provenance', () => {
  const graph = new EvidenceGraph({ now: () => 2_000 });
  const first = recordSnapshotEvidence(graph, snapshot(), { sessionId: 's1', surface: 'win32:1', at: 1_000 })!;
  const second = recordSnapshotEvidence(graph, snapshot({
    takenAt: 2_000,
    dhash: 'b'.repeat(64),
    elements: [{
      label: 'Save', role: 'button', bbox: { x0: 110, y0: 100, x1: 190, y1: 140 },
      center: { x: 150, y: 120 }, confidence: 0.95, source: 'fusion', interactive: true,
    }],
  }), { sessionId: 's1', surface: 'win32:1', at: 2_000 })!;

  assert.equal(graph.getNode(first.id)?.status, 'superseded');
  assert.equal(graph.getNode(second.id)?.status, 'active');
  assert.equal(graph.conflicts({ sessionId: 's1', surface: 'win32:1' }).length, 0, 'ordinary frame replacement is supersession, not contradiction');
  const elements = graph.query({ sessionId: 's1', surface: 'win32:1', kinds: ['element'] });
  assert.equal(elements.length, 2);
  assert.equal(elements[0]?.status, 'superseded');
  assert.equal(elements[1]?.status, 'active');
  assert.equal(elements[1]?.source, 'vlm');
  assert.equal(graph.snapshot().edges.some(edge => edge.relation === 'observed-in' && edge.to === second.id), true);
});

test('evidence adapters: actions retain causal structure but never typed text or tokens', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const before = recordSnapshotEvidence(graph, snapshot(), { sessionId: 's1', surface: 'win32:1', at: 1_000 })!;
  const result = recordActionEvidence(graph, {
    kind: 'type',
    target: { label: 'Password', bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, center: { x: 5, y: 5 } },
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN' },
    rationale: 'enter the credential',
    expectedEffect: 'field contains the credential',
    utility: 0.8,
    riskTier: 'sensitive',
  }, { outcome: 'progress', physicalDispatches: 1 }, {
    sessionId: 's1', surface: 'win32:1', beforeNodeId: before.id, at: 2_000,
  })!;

  const serialized = JSON.stringify(graph.snapshot());
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
  assert.equal(result.action.value.textLength, 16);
  assert.deepEqual(result.action.value.payloadKeys, ['approval_token', 'text']);
  const edges = graph.snapshot().edges;
  assert.equal(edges.some(edge => edge.from === result.action.id && edge.to === result.outcome.id && edge.relation === 'causes'), true);
  assert.equal(edges.some(edge => edge.from === result.action.id && edge.to === before.id && edge.relation === 'used'), true);
});

test('evidence adapters: action outcomes carry only a verified causal spine summary', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const spine = new CausalSpine({ runId: 'private-correlation' });
  spine.observe('accepted', { token: 'raw-secret' }, 'frame-ready');
  spine.decide('accepted', { payload: 'raw-payload' }, 'policy-bound');
  spine.act('completed', { windowTitle: 'private-window' }, 'dispatch');
  spine.verify('completed', { response: 'private-response' }, 'verified');
  spine.terminal('completed', { raw: 'private-terminal' }, 'complete');

  const result = recordActionEvidence(graph, {
    kind: 'click', rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  }, { outcome: 'progress', causalEvidence: spine.snapshot() }, { sessionId: 's1', surface: 'win32:1', at: 2_000 })!;

  const causal = result.outcome.value.causal as Record<string, unknown>;
  assert.equal(causal.stage, 'terminal');
  assert.equal(causal.status, 'completed');
  assert.equal(causal.eventCount, 5);
  assert.equal(typeof causal.snapshotDigest, 'string');
  assert.doesNotMatch(JSON.stringify(result.outcome.value), /raw-secret|raw-payload|private-window|private-response|private-terminal/);
});

test('evidence adapters: a later observation follows the most recent action', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const before = recordSnapshotEvidence(graph, snapshot(), { sessionId: 's1', surface: 'win32:1', at: 1_000 })!;
  const action = recordActionEvidence(graph, {
    kind: 'click', rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  }, { outcome: 'progress' }, { sessionId: 's1', surface: 'win32:1', beforeNodeId: before.id, at: 2_000 })!;
  const after = recordSnapshotEvidence(graph, snapshot({ takenAt: 3_000, dhash: 'c'.repeat(64) }), {
    sessionId: 's1', surface: 'win32:1', at: 3_000,
  })!;
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === action.action.id && edge.to === after.id && edge.relation === 'follows'), true);
});

test('evidence adapters: long histories follow the latest eligible action without copying the graph', () => {
  const graph = new EvidenceGraph({ now: () => 4_000 });
  const scope = { sessionId: 's1', surface: 'win32:1' };
  const add = (at: number, surface = scope.surface) => recordActionEvidence(graph, {
    kind: 'click', rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  }, { outcome: 'progress' }, { ...scope, surface, at })!.action;
  for (let i = 0; i < 72; i++) add(1_000 + i);
  const expected = add(2_000);
  add(3_001);
  add(2_500, 'win32:2');
  add(1_800);
  const snapshotOfGraph = graph.snapshot.bind(graph);
  let copies = 0;
  graph.snapshot = () => { copies++; return snapshotOfGraph(); };
  const after = recordSnapshotEvidence(graph, snapshot({ takenAt: 3_000 }), scope)!;
  const links = snapshotOfGraph().edges.filter(edge => edge.to === after.id && edge.relation === 'follows');
  assert.deepEqual(links.map(edge => edge.from), [expected.id]);
  assert.equal(copies, 0);
});

test('evidence adapters: verified facts and final-state checkpoints support or contradict criteria', () => {
  const graph = new EvidenceGraph({ now: () => 4_000 });
  const fact: VerifiedFact = {
    id: 1,
    sessionId: 's1',
    criterion: 'text:saved',
    kind: 'expected_text',
    fingerprint: 'a'.repeat(64),
    surface: 'win32:1',
    evidenceRef: 'click_mouse·L3-semantic',
    point: { x: 0.5, y: 0.5 },
    at: 1_000,
  };
  const factNode = recordFactEvidence(graph, fact, { sessionId: 's1', surface: 'win32:1' })!;
  assert.equal(factNode.subject, criterionEvidenceSubject('win32:1', 'text:saved'));
  assert.equal(factNode.source, 'ocr');

  const pass = recordFinalStateEvidence(graph, {
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
  }, { sessionId: 's1', surface: 'win32:1', specRevision: 'r1', criteria: ['text:saved'], at: 2_000 })!;
  assert.equal(graph.snapshot().edges.some(edge => edge.from === pass.id && edge.to === factNode.id && edge.relation === 'supports'), true);

  const fail = recordFinalStateEvidence(graph, {
    status: 'fail',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' }],
  }, { sessionId: 's1', surface: 'win32:1', specRevision: 'r1', criteria: ['text:saved'], at: 3_000 })!;
  assert.equal(graph.snapshot().edges.some(edge => edge.from === fail.id && edge.to === factNode.id && edge.relation === 'contradicts'), true);
  assert.equal(graph.conflicts({ sessionId: 's1' }).length, 2, 'final-state reversal and checkpoint contradiction remain visible');
  assert.equal(graph.conflicts({ sessionId: 's1' }).some(conflict =>
    conflict.edge.from === fail.id && conflict.edge.to === pass.id), true,
  'opposite final-state claims remain visibly conflicted');
});

test('evidence adapters: predictive plans retain causal provenance without free-form secrets', () => {
  const graph = new EvidenceGraph({ now: () => 5_000 });
  const before = recordSnapshotEvidence(graph, snapshot(), { sessionId: 's1', surface: 'win32:1', at: 1_000 })!;
  const prediction = recordPredictivePlanEvidence(graph, {
    chosenSignature: 'click:save',
    ranked: [{ signature: 'click:save', score: 0.9, reason: 'TOP-SECRET-REASON' }],
    path: [{
      signature: 'click:save', fromType: 'editor', toType: 'saved', probability: 0.8,
      utility: 0.9, modelEvidence: 4, conflicts: 0,
    }],
    score: 0.9,
    reason: 'TOP-SECRET-PLAN-REASON',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 3, exhausted: false },
    calibration: {
      version: 1, secretSafe: true, observed: 8, matchRate: 0.75, meanBrierScore: 0.2,
      reliability: 0.8, applied: true, reason: 'mixed',
    },
  }, { sessionId: 's1', surface: 'win32:1', beforeNodeId: before.id, at: 2_000 })!;
  assert.equal(prediction.kind, 'prediction');
  assert.equal(prediction.source, 'model');
  assert.deepEqual(prediction.value.calibration, {
    version: 1, secretSafe: true, observed: 8, matchRate: 0.75, meanBrierScore: 0.2,
    reliability: 0.8, applied: true, reason: 'mixed',
  });
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /TOP-SECRET/);
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === prediction.id && edge.to === before.id && edge.relation === 'derived-from'), true);
});

function recovery(overrides: Partial<DurableActionLifecycleRecovery> = {}): DurableActionLifecycleRecovery {
  return {
    lifecycleId: `ALC-${'a'.repeat(32)}`,
    runId: '0123456789abcdef',
    classification: 'interrupted-post-boundary',
    recommendedAction: 're-perceive-same-surface',
    actionKey: 'autonomy:click',
    dangerous: false,
    planId: 'ESC-test',
    windowId: 'window-1',
    tokenId: 'deadbeef',
    traceDigest: 'c'.repeat(64),
    firstAt: 1_000,
    lastAt: 2_000,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

test('evidence adapters: recovery projection is closed, secret-safe, and links only fresh same-surface observations', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const stale = recordSnapshotEvidence(graph, snapshot({ takenAt: 1_500, dhash: 'd'.repeat(64) }), {
    sessionId: 's1', surface: 'host:0', at: 1_500,
  })!;
  const row = recordRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: stale.id,
  })!;
  assert.equal(row.kind, 'recovery');
  assert.equal(row.subject, 'recovery:0123456789abcdef:host:0');
  assert.equal(row.claim, 'interrupted-post-boundary');
  assert.equal(row.value.runId, '0123456789abcdef');
  assert.equal(row.value.tokenId, 'deadbeef');
  assert.equal(graph.snapshot().edges.some(edge => edge.from === row.id && edge.to === stale.id), false);

  const fresh = recordSnapshotEvidence(graph, snapshot({ takenAt: 2_500, dhash: 'e'.repeat(64) }), {
    sessionId: 's1', surface: 'host:0', at: 2_500,
  })!;
  const linked = recordRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
  })!;
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === linked.id && edge.to === fresh.id && edge.relation === 'follows'), true);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /raw-pilot-token|TOP-SECRET|secret\.example/);
});

test('evidence adapters: recovery projection rejects settled, malformed, and cross-surface evidence fail-soft', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  assert.equal(recordRecoveryEvidence(graph, recovery({ classification: 'settled', recommendedAction: 'none' })), null);
  assert.equal(recordRecoveryEvidence(graph, recovery({ runId: 'raw-pilot-token' })), null);
  assert.equal(recordRecoveryEvidence(graph, recovery({ lifecycleId: 'bad' })), null);
  const foreign = recordSnapshotEvidence(graph, snapshot({ takenAt: 2_500, dhash: 'f'.repeat(64) }), {
    sessionId: 's1', surface: 'host:1', at: 2_500,
  })!;
  const row = recordRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: foreign.id,
  })!;
  assert.equal(graph.snapshot().edges.some(edge => edge.from === row.id && edge.to === foreign.id), false);
  const throwing = { addNode: () => { throw new Error('graph offline'); } } as unknown as EvidenceGraph;
  assert.equal(recordRecoveryEvidence(throwing, recovery()), null);
});

test('evidence adapters: malformed input and graph failures are fail-soft', () => {
  const graph = new EvidenceGraph();
  assert.equal(recordSnapshotEvidence(graph, null as never, { sessionId: 's1' }), null);
  assert.equal(recordActionEvidence(graph, null as never, null as never, { sessionId: 's1' }), null);
  const throwing = {
    addNode: () => { throw new Error('graph offline'); },
  } as unknown as EvidenceGraph;
  assert.equal(recordSnapshotEvidence(throwing, snapshot(), { sessionId: 's1' }), null);
  assert.equal(snapshotEvidenceSubject('s1', null), 'snapshot:s1:main');
});
