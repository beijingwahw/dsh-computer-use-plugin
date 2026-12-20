import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph, type EvidenceNodeInput } from '../src/evidenceGraph.ts';

afterEach(() => {
  // The graph has no module singleton; this hook documents test isolation intent.
});

function node(overrides: Partial<EvidenceNodeInput> = {}): EvidenceNodeInput {
  return {
    kind: 'fact',
    subject: 'criterion:saved',
    claim: 'saved=true',
    value: { saved: true },
    confidence: 0.9,
    source: 'verifier',
    sourceRef: 'test://fact',
    sessionId: 'session-a',
    surface: 'win32:1',
    at: 1_000,
    ...overrides,
  };
}

test('evidence graph: deterministic ids, provenance, and defensive copies', () => {
  const graph = new EvidenceGraph({ now: () => 2_000 });
  const first = graph.addNode(node({ value: { nested: { ok: true } } }));
  const second = graph.addNode(node({ subject: 'criterion:other', claim: 'other=true', at: 2_000 }));
  assert.equal(first?.id, 'ev:1');
  assert.equal(second?.id, 'ev:2');
  assert.equal(first?.source, 'verifier');
  assert.equal(first?.sourceRef, 'test://fact');
  assert.equal(first?.sessionId, 'session-a');
  assert.equal(first?.surface, 'win32:1');
  assert.equal(first?.at, 1_000);

  first!.value.nested = { ok: false };
  const reread = graph.getNode(first!.id)!;
  assert.deepEqual(reread.value.nested, { ok: true });
  const snapshot = graph.snapshot();
  snapshot.nodes[0]!.value.nested = { ok: false };
  assert.deepEqual(graph.getNode(first!.id)!.value.nested, { ok: true });
});

test('evidence graph: queries isolate session and surface and honor filters', () => {
  const graph = new EvidenceGraph();
  graph.addNode(node({ subject: 'criterion:a', claim: 'a', at: 1 }));
  graph.addNode(node({ subject: 'criterion:b', claim: 'b', sessionId: 'session-b', at: 2 }));
  graph.addNode(node({ subject: 'criterion:c', claim: 'c', surface: null, at: 3 }));
  graph.addNode(node({ subject: 'criterion:d', claim: 'd', kind: 'observation', source: 'perception', at: 4 }));

  assert.deepEqual(graph.query({ sessionId: 'session-a' }).map(row => row.subject), [
    'criterion:a', 'criterion:c', 'criterion:d',
  ]);
  assert.deepEqual(graph.query({ sessionId: 'session-a', surface: null }).map(row => row.subject), ['criterion:c']);
  assert.deepEqual(graph.query({ kinds: ['observation'] }).map(row => row.subject), ['criterion:d']);
  assert.deepEqual(graph.query({ subjectPrefix: 'criterion:', since: 2, until: 3 }).map(row => row.subject), [
    'criterion:b', 'criterion:c',
  ]);
  assert.equal(graph.query({ limit: 0 }).length, 0);
});

test('evidence graph: conflicting claims remain visible until explicitly resolved', () => {
  const graph = new EvidenceGraph();
  const old = graph.addNode(node({ scope: 'fact:win32:1', claim: 'saved=true', at: 1 }))!;
  const fresh = graph.addNode(node({ scope: 'fact:win32:1', claim: 'saved=false', at: 2 }))!;
  assert.equal(graph.getNode(old.id)?.status, 'conflicted');
  assert.equal(graph.getNode(fresh.id)?.status, 'active');
  const conflicts = graph.conflicts({ sessionId: 'session-a' });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]!.edge.relation, 'contradicts');
  assert.equal(conflicts[0]!.edge.resolved, false);
  assert.equal(graph.resolveConflict(conflicts[0]!.edge.id, 'accepted', 'fresh independent observer wins'), true);
  assert.equal(graph.conflicts().length, 0);
  assert.equal(graph.getNode(fresh.id)?.status, 'active');
  assert.equal(graph.getNode(old.id)?.status, 'stale');
});

test('evidence graph: same-claim refresh supersedes without creating a conflict', () => {
  const graph = new EvidenceGraph();
  const old = graph.addNode(node({ scope: 'fact:win32:1', claim: 'saved=true', at: 1 }))!;
  const fresh = graph.addNode(node({ scope: 'fact:win32:1', claim: 'saved=true', at: 2 }))!;
  assert.equal(graph.getNode(old.id)?.status, 'superseded');
  assert.equal(graph.getNode(fresh.id)?.status, 'active');
  assert.equal(graph.conflicts().length, 0);
  assert.equal(graph.snapshot().edges.some(edge => edge.relation === 'same-as'), true);
  assert.equal(graph.latest('criterion:saved', { sessionId: 'session-a' })?.id, fresh.id);
});

test('evidence graph: different scopes do not conflict', () => {
  const graph = new EvidenceGraph();
  const left = graph.addNode(node({ scope: 'frame:left', claim: 'position=left', at: 1 }))!;
  const right = graph.addNode(node({ scope: 'frame:right', claim: 'position=right', at: 2 }))!;
  assert.equal(graph.getNode(left.id)?.status, 'active');
  assert.equal(graph.getNode(right.id)?.status, 'active');
  assert.equal(graph.conflicts().length, 0);
});

test('evidence graph: invalidation and supersession record causal edges', () => {
  const graph = new EvidenceGraph();
  const old = graph.addNode(node({ subject: 'element:save', claim: 'save@left', at: 1 }))!;
  const cause = graph.addNode(node({ kind: 'observation', subject: 'snapshot:1', claim: 'frame-2', at: 2 }))!;
  assert.equal(graph.invalidateNode(old.id, { causeNodeId: cause.id, reason: 'element moved', at: 2 }), true);
  assert.equal(graph.getNode(old.id)?.status, 'invalidated');
  assert.equal(graph.snapshot().edges.some(edge => edge.relation === 'invalidates' && edge.from === cause.id && edge.to === old.id), true);

  const subjectOld = graph.addNode(node({ subject: 'criterion:shared', claim: 'old', at: 3 }))!;
  assert.equal(graph.invalidateSubject('criterion:shared', { sessionId: 'session-a', causeNodeId: cause.id, at: 4 }), 1);
  assert.equal(graph.getNode(subjectOld.id)?.status, 'invalidated');

  const replacement = graph.addNode(node({ subject: 'element:save', claim: 'save@right', at: 5 }))!;
  const edge = graph.supersede(old.id, replacement.id, 'new frame');
  assert.equal(edge?.relation, 'supersedes');
  assert.equal(graph.getNode(old.id)?.status, 'superseded');
});

test('evidence graph: causal chains traverse action outcomes and observations', () => {
  const graph = new EvidenceGraph();
  const before = graph.addNode(node({ kind: 'observation', subject: 'snapshot:before', claim: 'frame-1', at: 1 }))!;
  const action = graph.addNode(node({ kind: 'action', subject: 'action:click-save', claim: 'click:save', at: 2 }))!;
  const outcome = graph.addNode(node({ kind: 'outcome', subject: 'outcome:click-save', claim: 'progress', at: 3 }))!;
  const after = graph.addNode(node({ kind: 'observation', subject: 'snapshot:after', claim: 'frame-2', at: 4 }))!;
  graph.addEdge({ from: action.id, to: before.id, relation: 'used', at: 2 });
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 3 });
  graph.addEdge({ from: outcome.id, to: after.id, relation: 'derived-from', at: 4 });
  graph.addEdge({ from: action.id, to: after.id, relation: 'follows', at: 4 });

  assert.deepEqual(graph.causalChain(outcome.id, 'back').map(row => row.id), [action.id, before.id]);
  assert.deepEqual(graph.causalChain(action.id, 'forward').map(row => row.id), [outcome.id, after.id]);
});

test('evidence graph: latest excludes expired and non-active evidence', () => {
  let now = 1_000;
  const graph = new EvidenceGraph({ now: () => now });
  const expired = graph.addNode(node({ claim: 'old', at: 1_000, expiresAt: 1_500 }))!;
  for (const expiresAt of [999, 1_000, NaN, Infinity]) assert.equal(graph.addNode(node({ expiresAt })), null);
  now = 1_500;
  assert.equal(graph.latest('criterion:saved'), null);
  assert.deepEqual(graph.query(), []);
  now = 2_000;
  assert.equal(graph.latest('criterion:saved', { sessionId: 'session-a' }), null);
  assert.equal(graph.query({ includeExpired: true }).some(row => row.id === expired.id), true);
  const fresh = graph.addNode(node({ claim: 'fresh', at: 2_000 }))!;
  assert.equal(graph.latest('criterion:saved', { sessionId: 'session-a' })?.id, fresh.id);
});

test('evidence graph: indexed latest preserves as-of order, ties, and snapshot rebuilds', () => {
  const graph = new EvidenceGraph({ now: () => 10_000 });
  const late = graph.addNode(node({ subject: 'criterion:indexed', claim: 'late', at: 30 }))!;
  const sameTime = graph.addNode(node({ subject: 'criterion:indexed', claim: 'same-time', at: 30 }))!;
  const early = graph.addNode(node({ subject: 'criterion:indexed', claim: 'early', at: 20 }))!;
  assert.equal(graph.latest('criterion:indexed', { sessionId: 'session-a', surface: 'win32:1' })?.id, early.id);
  assert.equal(graph.latest('criterion:indexed', { sessionId: 'session-a', surface: 'win32:1', until: 25 })?.id, early.id);
  const restored = new EvidenceGraph({ now: () => 10_000 });
  assert.deepEqual(restored.importSnapshot(graph.snapshot()), { ok: true });
  assert.equal(restored.latest('criterion:indexed', { sessionId: 'session-a', surface: 'win32:1' })?.id, early.id);
  assert.equal(restored.latest(undefined, { sessionId: 'session-a', surface: 'win32:1', kind: 'fact' })?.id, early.id);
  void late;
});

test('evidence graph: capacity eviction is bounded and removes incident edges', () => {
  const graph = new EvidenceGraph({ maxNodes: 2, maxEdges: 1 });
  const first = graph.addNode(node({ subject: 'a', claim: 'a', at: 1 }))!;
  const second = graph.addNode(node({ subject: 'b', claim: 'b', at: 2 }))!;
  graph.addEdge({ from: first.id, to: second.id, relation: 'supports', at: 2 });
  const third = graph.addNode(node({ subject: 'c', claim: 'c', at: 3 }))!;
  assert.equal(graph.getNode(first.id), null);
  assert.equal(graph.snapshot().edges.length, 0);
  assert.equal(graph.stats().evictedNodes, 1);
  assert.equal(graph.stats().nodes, 2);
  assert.ok(graph.getNode(third.id));
});

test('evidence graph: values are bounded, cycle-safe, and deterministically sanitized', () => {
  const graph = new EvidenceGraph();
  const cyclic: Record<string, unknown> = { text: 'x'.repeat(2_000), array: Array.from({ length: 100 }, (_, i) => i) };
  cyclic.self = cyclic;
  const row = graph.addNode(node({ value: cyclic }))!;
  assert.equal((row.value.text as string).length, 512);
  assert.equal((row.value.array as unknown[]).length, 32);
  assert.equal(row.value.self, '[cycle]');
  assert.deepEqual(Object.keys(row.value), Object.keys(row.value).sort());
});

test('evidence graph: malformed inputs fail closed without throwing', () => {
  const graph = new EvidenceGraph();
  assert.equal(graph.addNode(null as never), null);
  assert.equal(graph.addNode(node({ subject: '   ' })), null);
  assert.equal(graph.addNode(node({ kind: 'unknown' as never })), null);
  assert.equal(graph.addNode(node({ kind: 'recovery', source: 'system', subject: 'recovery:run:host:0' }))?.kind, 'recovery');
  assert.equal(graph.addNode(node({ kind: 'input-hold-recovery' as never, source: 'system', subject: 'input-hold-recovery:run:host:0' }))?.kind, 'input-hold-recovery');
  assert.equal(graph.addNode(node({ kind: 'task-state', source: 'memory', subject: 'task-state:run:host:0' }))?.kind, 'task-state');
  assert.equal(graph.addEdge({ from: 'ev:missing', to: 'ev:missing-2', relation: 'supports' }), null);
  assert.equal(graph.invalidateNode('ev:missing'), false);
  assert.equal(graph.resolveConflict('ed:missing', 'accepted'), false);
  assert.deepEqual(graph.causalChain('ev:missing'), []);
});

test('evidence graph: edge capacity eviction and edge lookup stay bounded', () => {
  const graph = new EvidenceGraph({ maxEdges: 1 });
  const first = graph.addNode(node({ subject: 'a', claim: 'a', at: 1 }))!;
  const second = graph.addNode(node({ subject: 'b', claim: 'b', at: 2 }))!;
  const third = graph.addNode(node({ subject: 'c', claim: 'c', at: 3 }))!;
  const oldest = graph.addEdge({ from: first.id, to: second.id, relation: 'supports', at: 2 })!;
  const newest = graph.addEdge({ from: second.id, to: third.id, relation: 'supports', at: 3 })!;
  assert.equal(graph.getEdge(oldest.id), null);
  assert.equal(graph.getEdge(newest.id)?.id, newest.id);
  assert.equal(graph.stats().evictedEdges, 1);
});

test('evidence graph: rejected and superseded conflict resolutions update both nodes', () => {
  const rejected = new EvidenceGraph();
  const rejectedFrom = rejected.addNode(node({ claim: 'new', at: 2 }))!;
  const rejectedTo = rejected.addNode(node({ claim: 'old', at: 1 }))!;
  const rejectedEdge = rejected.addEdge({ from: rejectedFrom.id, to: rejectedTo.id, relation: 'contradicts', at: 2 })!;
  assert.equal(rejected.resolveConflict(rejectedEdge.id, 'rejected', 'new claim failed'), true);
  assert.equal(rejected.getNode(rejectedFrom.id)?.status, 'invalidated');
  assert.equal(rejected.getNode(rejectedTo.id)?.status, 'active');

  const superseded = new EvidenceGraph();
  const supersededFrom = superseded.addNode(node({ claim: 'new', at: 2 }))!;
  const supersededTo = superseded.addNode(node({ claim: 'old', at: 1 }))!;
  const supersededEdge = superseded.addEdge({ from: supersededFrom.id, to: supersededTo.id, relation: 'contradicts', at: 2 })!;
  assert.equal(superseded.resolveConflict(supersededEdge.id, 'superseded'), true);
  assert.equal(superseded.getNode(supersededFrom.id)?.status, 'active');
  assert.equal(superseded.getNode(supersededTo.id)?.status, 'superseded');
});

test('evidence graph: stats and reset expose accurate bounded state', () => {
  const graph = new EvidenceGraph();
  const first = graph.addNode(node({ at: 1 }))!;
  const second = graph.addNode(node({ subject: 'criterion:other', claim: 'other', at: 2 }))!;
  graph.addEdge({ from: first.id, to: second.id, relation: 'supports', at: 2 });
  const stats = graph.stats();
  assert.equal(stats.nodes, 2);
  assert.equal(stats.edges, 1);
  assert.equal(stats.byKind.fact, 2);
  assert.equal(stats.byRelation.supports, 1);
  graph.reset();
  assert.deepEqual(graph.stats(), {
    nodes: 0, edges: 0, evictedNodes: 0, evictedEdges: 0,
    byKind: {}, byStatus: {}, byRelation: {},
  });
  assert.equal(graph.addNode(node({ at: 3 }))?.id, 'ev:1');
});
