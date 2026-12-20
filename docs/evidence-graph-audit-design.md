# Evidence Graph Timeline and Causal Audit Design

## Goal

Add a read-only, bounded, secret-safe audit over an `EvidenceGraph` snapshot. The audit answers “what evidence existed by time T, what causal chains are visible, and which integrity anomalies need review” without pretending that a final snapshot contains complete historical status transitions.

This targets the long-horizon correctness and trajectory-trustworthiness failure modes highlighted by OSWorld 2.0, OS-Omni, and BenchJack. It is an observation sidecar, never a completion oracle.

## Public API

```ts
interface EvidenceGraphAuditOptions {
  asOf?: number;
  maxNodes?: number;
  maxEdges?: number;
  maxEvents?: number;
  maxChains?: number;
  maxChainDepth?: number;
}

interface EvidenceGraphAuditNode {
  id: string;
  kind: EvidenceKind;
  source: EvidenceSource;
  at: number;
  expiresAt: number | null;
  status: EvidenceStatus;
  expiredAsOf: boolean;
  confidence: number | null;
  subjectDigest: string;
  claimLength: number;
  valueKeyCount: number;
  sessionDigest: string;
  surfaceDigest: string | null;
  frameDigest: string | null;
  scopeDigest: string | null;
  sourceRefDigest: string;
}

interface EvidenceGraphAuditEdge {
  id: string;
  from: string;
  to: string;
  relation: EvidenceRelation;
  at: number;
  confidence: number | null;
  resolved: boolean;
  reasonLength: number;
  reasonDigest: string;
}

interface EvidenceGraphAuditEvent {
  at: number;
  type: 'node-observed' | 'edge-recorded' | 'node-expired';
  ref: string;
  kind?: EvidenceKind;
  relation?: EvidenceRelation;
}

interface EvidenceGraphAuditChain {
  rootId: string;
  direction: 'back' | 'forward';
  nodes: EvidenceGraphAuditNode[];
  edges: EvidenceGraphAuditEdge[];
}

interface EvidenceGraphAuditDiagnostic {
  code:
    | 'edge-before-endpoint'
    | 'expired-active'
    | 'unresolved-conflict'
    | 'cross-session-causal'
    | 'cross-surface-causal'
    | 'causal-cycle'
    | 'future-evidence-omitted'
    | 'audit-truncated';
  severity: 'info' | 'warning' | 'critical';
  refs: string[];
}

interface EvidenceGraphAudit {
  version: 1;
  asOf: number;
  statusScope: 'snapshot-status-not-historical';
  secretSafe: true;
  counts: {
    nodes: number;
    edges: number;
    events: number;
    chains: number;
    diagnostics: number;
    futureNodesOmitted: number;
    futureEdgesOmitted: number;
  };
  byKind: Partial<Record<EvidenceKind, number>>;
  byStatus: Partial<Record<EvidenceStatus, number>>;
  byRelation: Partial<Record<EvidenceRelation, number>>;
  nodes: EvidenceGraphAuditNode[];
  edges: EvidenceGraphAuditEdge[];
  timeline: EvidenceGraphAuditEvent[];
  chains: EvidenceGraphAuditChain[];
  diagnostics: EvidenceGraphAuditDiagnostic[];
  digest: string;
}
```

`auditEvidenceGraphSnapshot(snapshot, options)` validates the complete snapshot through `EvidenceGraph.importSnapshot`, then builds the audit. Invalid snapshots return `null`; they are never partially audited.

`summarizeEvidenceGraphAudit(audit)` produces a smaller anchor-safe summary with counts, diagnostics, the latest 32 timeline events, and at most 8 chains.

## As-of semantics

- A node is visible when `node.at <= asOf`.
- An edge is visible when `edge.at <= asOf` and both endpoints are visible.
- `expiredAsOf` is computed from `expiresAt <= asOf`.
- Node `status` is the **snapshot status**, not a reconstructed historical status. The output declares `statusScope: 'snapshot-status-not-historical'`.
- Future nodes/edges are omitted and counted; the audit never invents past status transitions.

## Secret safety

Raw `subject`, `claim`, `value`, `sourceRef`, `sessionId`, `surface`, `frameId`, `scope`, and edge `reason` never enter the audit. They are represented by SHA-256 digests, lengths, or key counts. Only closed enums, IDs, timestamps, confidence, and relation metadata are exposed.

## Causal chains

Chains start from bounded `action`, `outcome`, and `final-state` roots and traverse the same causal relations as `EvidenceGraph.causalChain`:

- backward: `derived-from`, `used`, `causes`;
- forward: `causes`, `follows`.

Traversal is cycle-safe, depth-bounded, and uses only visible as-of nodes/edges.

## Diagnostics

- `edge-before-endpoint`: causal edge timestamp predates an endpoint.
- `expired-active`: visible node is expired but snapshot status remains active/conflicted.
- `unresolved-conflict`: visible unresolved `contradicts` edge.
- `cross-session-causal` / `cross-surface-causal`: causal relation crosses identity boundaries.
- `causal-cycle`: repeated node encountered during bounded traversal.
- `future-evidence-omitted`: evidence exists after `asOf`.
- `audit-truncated`: output bounds omitted rows, events, chains, or diagnostics.

Diagnostics are deterministic, bounded, and sorted by code, severity, then referenced IDs.

## Autonomy integration

New default-off config `autonomyEvidenceGraphAudit=false`. When enabled with `autonomyEvidenceGraph=true`, `buildAutonomyStack` passes the flag through `RuntimeDeps`; `autoPilot` adds a secret-safe `evidenceGraphAudit` summary to `PilotResult`, and `autonomous_run` exposes it as `evidence_graph_audit`.

The audit runs only at run end. Exceptions are swallowed and never change perception, action, approval, freshness, surface, lifecycle, verification, or completion verdicts.

## Evidence boundary

Focused tests cover as-of filtering, secret-safe projection, causal traversal, diagnostics, bounds, invalid snapshots, default-off behavior, and published-dist imports. The audit does not prove snapshot provenance, complete historical status, or task success; SHA-256 digests detect corruption only and are not authentication.
