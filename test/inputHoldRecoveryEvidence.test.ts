import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  recordInputHoldRecoveryEvidence,
  recordSnapshotEvidence,
} from '../src/autonomy/evidenceGraphAdapters.ts';
import type { InputHoldRecovery } from '../src/inputHoldLifecycle.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function recovery(overrides: Partial<InputHoldRecovery> = {}): InputHoldRecovery {
  return {
    holdLifecycleId: `IHL-${'a'.repeat(32)}`,
    classification: 'expiry-unverified',
    recommendedAction: 'inspect-input-holds',
    kind: 'key',
    targetDigest: '0123456789abcdef',
    holdRef: '0011223344556677',
    ttlMs: 1_000,
    expiresAt: 2_000,
    reasonCode: 'ttl-expired',
    surface: 'host:0',
    firstAt: 1_000,
    lastAt: 2_000,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

function snapshot(takenAt: number): WorldSnapshot {
  return {
    takenAt,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
    notes: [],
  };
}

test('input-hold recovery evidence: fresh same-surface physical review creates a linked closed node', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const stale = recordSnapshotEvidence(graph, snapshot(1_500), { sessionId: 's1', surface: 'host:0', at: 1_500 })!;
  assert.equal(recordInputHoldRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: stale.id,
  }), null);

  const fresh = recordSnapshotEvidence(graph, snapshot(2_500), { sessionId: 's1', surface: 'host:0', at: 2_500 })!;
  const row = recordInputHoldRecoveryEvidence(graph, {
    ...recovery(),
    rawHoldId: 'raw-hold-id',
    target: 'TOP-SECRET-KEY',
    note: 'secret exception text',
  } as InputHoldRecovery, {
    sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
  })!;
  assert.ok(row);
  assert.equal(row.kind, 'input-hold-recovery');
  assert.equal(row.subject, `input-hold-recovery:IHL-${'a'.repeat(32)}:host:0`);
  assert.equal(row.claim, 'expiry-unverified');
  assert.equal(row.value.physicalReview, 'empty-active-holds');
  assert.equal(row.value.targetDigest, '0123456789abcdef');
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === row.id && edge.to === fresh.id && edge.relation === 'follows'), true);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /raw-hold-id|TOP-SECRET-KEY|secret exception text/);
});

test('input-hold recovery evidence: released, malformed, stale, and cross-surface facts fail closed', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const fresh = recordSnapshotEvidence(graph, snapshot(2_500), { sessionId: 's1', surface: 'host:0', at: 2_500 })!;
  const foreign = recordSnapshotEvidence(graph, snapshot(2_500), { sessionId: 's2', surface: 'host:0', at: 2_500 })!;
  const wrongSurface = recordSnapshotEvidence(graph, snapshot(2_500), { sessionId: 's1', surface: 'host:1', at: 2_500 })!;
  const invalid = [
    recovery({ classification: 'released', recommendedAction: 'none' }),
    recovery({ holdLifecycleId: 'bad' }),
    recovery({ targetDigest: 'bad' }),
    recovery({ holdRef: 'bad' }),
    recovery({ reasonCode: 'RAW SECRET VALUE' }),
    recovery({ surface: 'android:device-1' as never }),
    recovery({ lastAt: 1_000, firstAt: 2_000 }),
  ];
  for (const item of invalid) {
    assert.equal(recordInputHoldRecoveryEvidence(graph, item, {
      sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
    }), null);
  }
  assert.equal(recordInputHoldRecoveryEvidence(graph, recovery(), {
    sessionId: 's2', surface: 'host:0', observationNodeId: fresh.id,
  }), null);
  assert.equal(recordInputHoldRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: foreign.id,
  }), null);
  assert.equal(recordInputHoldRecoveryEvidence(graph, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: wrongSurface.id,
  }), null);
  const throwing = { addNode: () => { throw new Error('graph offline'); } } as unknown as EvidenceGraph;
  assert.equal(recordInputHoldRecoveryEvidence(throwing, recovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
  }), null);
});
