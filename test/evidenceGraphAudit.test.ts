import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph, type EvidenceNodeInput } from '../src/evidenceGraph.ts';
import {
  auditEvidenceGraphSnapshot,
  summarizeEvidenceGraphAudit,
} from '../src/evidenceGraphAudit.ts';

function node(overrides: Partial<EvidenceNodeInput> = {}): EvidenceNodeInput {
  return {
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    confidence: 0.9, source: 'perception', sourceRef: 'SECRET-REF', sessionId: 'SECRET-SESSION',
    surface: 'SECRET-SURFACE', frameId: 'SECRET-FRAME', scope: 'SECRET-SCOPE', at: 1,
    ...overrides,
  };
}

function fixture(): EvidenceGraph {
  const graph = new EvidenceGraph({ now: () => 100 });
  const before = graph.addNode(node({ kind: 'observation', subject: 'snapshot:before', at: 1, expiresAt: 5 }))!;
  const action = graph.addNode(node({ kind: 'action', subject: 'action:save', claim: 'click', source: 'model', at: 2 }))!;
  const outcome = graph.addNode(node({ kind: 'outcome', subject: 'outcome:save', claim: 'progress', source: 'system', at: 3 }))!;
  graph.addNode(node({ kind: 'final-state', subject: 'final:save', claim: 'pass', source: 'final-state', at: 4 }));
  graph.addNode(node({ kind: 'fact', subject: 'future:fact', claim: 'future', source: 'verifier', at: 10 }));
  graph.addEdge({ from: action.id, to: before.id, relation: 'used', at: 2, reason: 'SECRET-REASON' });
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 3 });
  return graph;
}

test('evidence graph audit: as-of timeline and causal chains are deterministic and secret-safe', () => {
  const graph = fixture();
  const left = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 5 })!;
  const right = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 5 })!;
  assert.deepEqual(left, right);
  assert.equal(left.version, 1);
  assert.equal(left.asOf, 5);
  assert.equal(left.statusScope, 'snapshot-status-not-historical');
  assert.equal(left.secretSafe, true);
  assert.equal(left.counts.nodes, 4);
  assert.equal(left.counts.edges, 2);
  assert.equal(left.counts.futureNodesOmitted, 1);
  assert.equal(left.nodes[0]?.expiredAsOf, true);
  assert.ok(left.diagnostics.some(item => item.code === 'expired-active'));
  assert.ok(left.diagnostics.some(item => item.code === 'future-evidence-omitted'));
  assert.ok(left.chains.some(chain => chain.rootId === 'ev:2' && chain.direction === 'forward' && chain.nodes.some(row => row.id === 'ev:3')));
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  const serialized = JSON.stringify(left);
  assert.doesNotMatch(serialized, /SECRET-SUBJECT|SECRET-CLAIM|SECRET-VALUE|SECRET-REF|SECRET-SESSION|SECRET-SURFACE|SECRET-FRAME|SECRET-SCOPE|SECRET-REASON/);
});

test('evidence graph audit: earlier as-of excludes future nodes and incident edges', () => {
  const audit = auditEvidenceGraphSnapshot(fixture().snapshot(), { asOf: 2 })!;
  assert.deepEqual(audit.nodes.map(row => row.id), ['ev:1', 'ev:2']);
  assert.deepEqual(audit.edges.map(row => row.id), ['ed:1']);
  assert.equal(audit.counts.futureNodesOmitted, 3);
  assert.equal(audit.counts.futureEdgesOmitted, 1);
  assert.equal(audit.timeline.some(event => event.ref === 'ev:3'), false);
});

test('evidence graph audit: integrity diagnostics cover time, conflict, and identity anomalies', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const action = graph.addNode(node({ kind: 'action', subject: 'action:a', at: 2, sessionId: 's1', surface: 'host:0' }))!;
  const outcome = graph.addNode(node({ kind: 'outcome', subject: 'outcome:a', at: 3, sessionId: 's2', surface: 'host:1' }))!;
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 1 });
  const left = graph.addNode(node({ kind: 'fact', subject: 'criterion:x', claim: 'yes', scope: 'fact:x', at: 4 }))!;
  const right = graph.addNode(node({ kind: 'fact', subject: 'criterion:x', claim: 'no', scope: 'fact:x', at: 5 }))!;
  assert.ok(left && right);
  const audit = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 5 })!;
  const codes = new Set(audit.diagnostics.map(item => item.code));
  assert.ok(codes.has('edge-before-endpoint'));
  assert.ok(codes.has('cross-session-causal'));
  assert.ok(codes.has('cross-surface-causal'));
  assert.ok(codes.has('unresolved-conflict'));
});

test('evidence graph audit: cycles are reported without infinite traversal', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const action = graph.addNode(node({ kind: 'action', subject: 'action:cycle', at: 1 }))!;
  const outcome = graph.addNode(node({ kind: 'outcome', subject: 'outcome:cycle', at: 2 }))!;
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 2 });
  graph.addEdge({ from: outcome.id, to: action.id, relation: 'causes', at: 3 });
  const audit = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 3, maxChainDepth: 8 })!;
  assert.ok(audit.diagnostics.some(item => item.code === 'causal-cycle'));
  assert.ok(audit.chains.every(chain => chain.nodes.length <= 8));
});

test('evidence graph audit: invalid snapshots and output bounds fail closed', () => {
  assert.equal(auditEvidenceGraphSnapshot(null), null);
  assert.equal(auditEvidenceGraphSnapshot({ nodes: [{ id: 'bad' }], edges: [] }), null);
  const audit = auditEvidenceGraphSnapshot(fixture().snapshot(), {
    asOf: 4, maxNodes: 1, maxEdges: 1, maxEvents: 1, maxChains: 1, maxChainDepth: 1,
  })!;
  assert.equal(audit.nodes.length, 1);
  assert.equal(audit.edges.length, 1);
  assert.equal(audit.timeline.length, 1);
  assert.equal(audit.chains.length, 1);
  assert.ok(audit.diagnostics.some(item => item.code === 'audit-truncated'));
});

test('evidence graph audit: summary is anchor-bounded and preserves the audit digest', () => {
  const audit = auditEvidenceGraphSnapshot(fixture().snapshot(), { asOf: 4 })!;
  const summary = summarizeEvidenceGraphAudit(audit);
  assert.equal(summary.digest, audit.digest);
  assert.equal(summary.secretSafe, true);
  assert.ok(summary.recentEvents.length <= 32);
  assert.ok(summary.chains.length <= 8);
  assert.equal(Object.hasOwn(summary, 'nodes'), false);
  assert.equal(Object.hasOwn(summary, 'edges'), false);
});
