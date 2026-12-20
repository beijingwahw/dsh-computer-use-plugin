import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit } = require('../dist/evidenceGraphAudit.js');

function fixture() {
  const graph = new EvidenceGraph({ now: () => 100 });
  const before = graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sourceRef: 'SECRET-REF', sessionId: 'SECRET-SESSION', surface: 'host:0', at: 1, expiresAt: 5,
  });
  const action = graph.addNode({
    kind: 'action', subject: 'action:save', claim: 'click', source: 'model',
    sessionId: 'SECRET-SESSION', surface: 'host:0', at: 2,
  });
  const outcome = graph.addNode({
    kind: 'outcome', subject: 'outcome:save', claim: 'progress', source: 'system',
    sessionId: 'SECRET-SESSION', surface: 'host:0', at: 3,
  });
  graph.addEdge({ from: action.id, to: before.id, relation: 'used', at: 2, reason: 'SECRET-REASON' });
  graph.addEdge({ from: action.id, to: outcome.id, relation: 'causes', at: 3 });
  graph.addNode({ kind: 'fact', subject: 'future', claim: 'future', source: 'verifier', sessionId: 's', at: 10 });
  return graph;
}

test('dist evidence graph audit: public API is deterministic, as-of, and secret-safe', () => {
  const graph = fixture();
  const left = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 5 });
  const right = auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 5 });
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.equal(left.counts.nodes, 3);
  assert.equal(left.counts.edges, 2);
  assert.equal(left.counts.futureNodesOmitted, 1);
  assert.equal(left.statusScope, 'snapshot-status-not-historical');
  assert.ok(left.diagnostics.some((item: { code: string }) => item.code === 'expired-active'));
  assert.ok(left.chains.some((chain: { rootId: string; direction: string }) => chain.rootId === 'ev:2' && chain.direction === 'forward'));
  assert.doesNotMatch(JSON.stringify(left), /SECRET-SUBJECT|SECRET-CLAIM|SECRET-VALUE|SECRET-REF|SECRET-SESSION|SECRET-REASON/);
  const summary = summarizeEvidenceGraphAudit(left);
  assert.equal(summary.digest, left.digest);
  assert.equal(Object.hasOwn(summary, 'nodes'), false);
});

test('dist evidence graph audit: invalid snapshots and bounds fail closed', () => {
  assert.equal(auditEvidenceGraphSnapshot(null), null);
  assert.equal(auditEvidenceGraphSnapshot({ nodes: [{ id: 'bad' }], edges: [] }), null);
  const audit = auditEvidenceGraphSnapshot(fixture().snapshot(), { asOf: 5, maxNodes: 1, maxEdges: 1, maxEvents: 1, maxChains: 1 });
  assert.ok(audit);
  assert.equal(audit.nodes.length, 1);
  assert.equal(audit.edges.length, 1);
  assert.equal(audit.timeline.length, 1);
  assert.equal(audit.chains.length, 1);
  assert.ok(audit.diagnostics.some((item: { code: string }) => item.code === 'audit-truncated'));
});
