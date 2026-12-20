import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  proposeEvidenceGraphRepairs,
  applyEvidenceGraphRepair,
  type EvidenceGraphRepairProposal,
} from '../src/autonomy/evidenceGraphRepair.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import type { EvidenceGraphAudit, EvidenceGraphAuditDiagnosticCode, EvidenceGraphAuditNode } from '../src/evidenceGraphAudit.ts';

function auditNode(overrides: Partial<EvidenceGraphAuditNode> = {}): EvidenceGraphAuditNode {
  return {
    id: 'ev:1', kind: 'fact', source: 'verifier', at: 100, expiresAt: null,
    status: 'active', expiredAsOf: false, confidence: 0.9,
    subjectDigest: 'a'.repeat(64), claimLength: 8, valueKeyCount: 1,
    sessionDigest: 'b'.repeat(64), surfaceDigest: 'c'.repeat(64), frameDigest: null,
    scopeDigest: null, sourceRefDigest: 'd'.repeat(64), ...overrides,
  };
}

function audit(overrides: Partial<EvidenceGraphAudit> = {}): EvidenceGraphAudit {
  return {
    version: 1, asOf: 200, statusScope: 'snapshot-status-not-historical', secretSafe: true,
    counts: { nodes: 0, edges: 0, events: 0, chains: 0, diagnostics: 0, futureNodesOmitted: 0, futureEdgesOmitted: 0 },
    byKind: {}, byStatus: {}, byRelation: {}, nodes: [], edges: [], timeline: [], chains: [], diagnostics: [],
    digest: 'e'.repeat(64), ...overrides,
  };
}

function diagnostic(code: EvidenceGraphAuditDiagnosticCode, refs: string[] = []) {
  return { code, severity: code === 'future-evidence-omitted' || code === 'audit-truncated' ? 'info' as const : 'warning' as const, refs };
}

test('evidence graph repair: diagnostic mapping is deterministic and secret-safe', () => {
  const codes: EvidenceGraphAuditDiagnosticCode[] = [
    'expired-active', 'edge-before-endpoint', 'future-evidence-omitted',
    'cross-session-causal', 'cross-surface-causal', 'causal-cycle', 'audit-truncated',
  ];
  const input = audit({ diagnostics: codes.map(code => diagnostic(code, ['ev:1', 'ed:1'])) });
  const left = proposeEvidenceGraphRepairs({ audit: input });
  const right = proposeEvidenceGraphRepairs({ audit: input });
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.equal(left.proposals.length, codes.length);
  assert.ok(left.proposals.some(item => item.kind === 're-observe' && item.reasonCode === 'expired-evidence'));
  assert.ok(left.proposals.some(item => item.kind === 're-observe' && item.reasonCode === 'temporal-contradiction'));
  assert.ok(left.proposals.some(item => item.kind === 'escalate' && item.reasonCode === 'causal-cycle'));
  assert.ok(left.proposals.every(item => item.requiresHostApproval === true && item.autoApply === false));
  assert.match(left.digest, /^[0-9a-f]{64}$/);
});

test('evidence graph repair: unresolved conflicts invalidate the older cross-session node', () => {
  const older = auditNode({ id: 'ev:1', at: 100, sessionDigest: '1'.repeat(64) });
  const newer = auditNode({ id: 'ev:2', at: 200, sessionDigest: '2'.repeat(64) });
  const input = audit({
    nodes: [older, newer],
    edges: [{ id: 'ed:1', from: newer.id, to: older.id, relation: 'contradicts', at: 200, confidence: null, resolved: false, reasonLength: 0, reasonDigest: 'f'.repeat(64) }],
    diagnostics: [diagnostic('unresolved-conflict', ['ed:1', older.id, newer.id])],
  });
  const proposal = proposeEvidenceGraphRepairs({ audit: input })!.proposals[0]!;
  assert.equal(proposal.kind, 'invalidate');
  assert.equal(proposal.fromId, newer.id);
  assert.equal(proposal.toId, older.id);
  assert.equal(proposal.expectedStatus, 'invalidated');
});

test('evidence graph repair: newer cross-task evidence proposes explicit supersession', () => {
  const older = auditNode({ id: 'ev:1', at: 100, sessionDigest: '1'.repeat(64) });
  const newer = auditNode({ id: 'ev:2', at: 200, sessionDigest: '2'.repeat(64) });
  const proposal = proposeEvidenceGraphRepairs({ audit: audit({ nodes: [older, newer] }) })!.proposals[0]!;
  assert.equal(proposal.kind, 'supersede');
  assert.equal(proposal.reasonCode, 'newer-cross-task-evidence');
  assert.equal(proposal.fromId, newer.id);
  assert.equal(proposal.toId, older.id);
  assert.equal(proposal.expectedStatus, 'superseded');
});

test('evidence graph repair: existing causal repairs suppress duplicate supersession', () => {
  const older = auditNode({ id: 'ev:1', at: 100, sessionDigest: '1'.repeat(64) });
  const newer = auditNode({ id: 'ev:2', at: 200, sessionDigest: '2'.repeat(64) });
  const input = audit({
    nodes: [older, newer],
    edges: [{ id: 'ed:1', from: newer.id, to: older.id, relation: 'supersedes', at: 200, confidence: null, resolved: true, reasonLength: 0, reasonDigest: 'f'.repeat(64) }],
  });
  assert.equal(proposeEvidenceGraphRepairs({ audit: input })!.proposals.length, 0);
});

test('evidence graph repair: bounds, priority filtering, and malformed audits fail closed', () => {
  const input = audit({ diagnostics: Array.from({ length: 20 }, () => diagnostic('causal-cycle', ['ev:1'])) });
  const bounded = proposeEvidenceGraphRepairs({ audit: input, maxProposals: 2 })!;
  assert.equal(bounded.proposals.length, 1);
  assert.equal(bounded.audit.truncated, false);
  const filtered = proposeEvidenceGraphRepairs({ audit: input, minPriority: 0.99 })!;
  assert.equal(filtered.proposals.length, 0);
  assert.equal(proposeEvidenceGraphRepairs({ audit: null as never }), null);
  assert.equal(proposeEvidenceGraphRepairs({ audit: { ...input, digest: 'bad' } }), null);
  assert.equal(proposeEvidenceGraphRepairs({ audit: input, minPriority: 2 }), null);
});

test('evidence graph repair: explicit apply verifies digest and preserves graph safety gates', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const older = graph.addNode({ kind: 'fact', subject: 'criterion:x', claim: 'old', source: 'verifier', sessionId: 's1', surface: 'host:0', at: 100 })!;
  const newer = graph.addNode({ kind: 'fact', subject: 'criterion:x', claim: 'new', source: 'verifier', sessionId: 's2', surface: 'host:0', at: 200 })!;
  const auditValue = audit({
    nodes: [
      auditNode({ id: older.id, at: 100, sessionDigest: '1'.repeat(64) }),
      auditNode({ id: newer.id, at: 200, sessionDigest: '2'.repeat(64) }),
    ],
  });
  const proposal = proposeEvidenceGraphRepairs({ audit: auditValue })!.proposals[0]!;
  const edge = applyEvidenceGraphRepair(graph, proposal);
  assert.ok(edge);
  assert.equal(edge.relation, 'supersedes');
  assert.equal(graph.getNode(older.id)?.status, 'superseded');
  assert.equal(applyEvidenceGraphRepair(graph, { ...proposal, digest: '0'.repeat(64) }), null);
  assert.equal(applyEvidenceGraphRepair(graph, { ...proposal, kind: 're-observe' }), null);
});
