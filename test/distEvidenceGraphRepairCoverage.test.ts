import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { proposeEvidenceGraphRepairs, applyEvidenceGraphRepair } = require('../dist/autonomy/evidenceGraphRepair.js');

function node(id: string, at: number, sessionDigest: string) {
  return {
    id, kind: 'fact', source: 'verifier', at, expiresAt: null, status: 'active', expiredAsOf: false,
    confidence: 0.9, subjectDigest: 'a'.repeat(64), claimLength: 8, valueKeyCount: 1,
    sessionDigest, surfaceDigest: 'b'.repeat(64), frameDigest: null, scopeDigest: null, sourceRefDigest: 'c'.repeat(64),
  };
}

function audit(nodes: unknown[], diagnostics: unknown[] = []) {
  return {
    version: 1, asOf: 300, statusScope: 'snapshot-status-not-historical', secretSafe: true,
    counts: { nodes: nodes.length, edges: 0, events: 0, chains: 0, diagnostics: diagnostics.length, futureNodesOmitted: 0, futureEdgesOmitted: 0 },
    byKind: {}, byStatus: {}, byRelation: {}, nodes, edges: [], timeline: [], chains: [], diagnostics,
    digest: 'd'.repeat(64),
  };
}

test('dist evidence graph repair: public proposals are deterministic and explicit-only', () => {
  const input = audit([node('ev:1', 100, '1'.repeat(64)), node('ev:2', 200, '2'.repeat(64))], [
    { code: 'causal-cycle', severity: 'warning', refs: ['ev:1', 'ev:2'] },
  ]);
  const left = proposeEvidenceGraphRepairs({ audit: input });
  const right = proposeEvidenceGraphRepairs({ audit: input });
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.ok(left.proposals.some((item: { kind: string }) => item.kind === 'supersede'));
  assert.ok(left.proposals.some((item: { kind: string }) => item.kind === 'escalate'));
  assert.ok(left.proposals.every((item: { requiresHostApproval: boolean; autoApply: boolean }) => item.requiresHostApproval && item.autoApply === false));
});

test('dist evidence graph repair: apply verifies digest and uses cross-task safety gates', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const older = graph.addNode({ kind: 'fact', subject: 'criterion:x', claim: 'old', source: 'verifier', sessionId: 's1', surface: 'host:0', at: 100 });
  const newer = graph.addNode({ kind: 'fact', subject: 'criterion:x', claim: 'new', source: 'verifier', sessionId: 's2', surface: 'host:0', at: 200 });
  const proposal = proposeEvidenceGraphRepairs({ audit: audit([node(older.id, 100, '1'.repeat(64)), node(newer.id, 200, '2'.repeat(64))]) }).proposals[0];
  assert.ok(applyEvidenceGraphRepair(graph, proposal));
  assert.equal(graph.getNode(older.id).status, 'superseded');
  assert.equal(applyEvidenceGraphRepair(graph, { ...proposal, digest: '0'.repeat(64) }), null);
  assert.equal(proposeEvidenceGraphRepairs({ audit: null }), null);
});
