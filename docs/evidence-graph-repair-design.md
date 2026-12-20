# Evidence Graph Repair Proposal Design

## Goal

Turn `EvidenceGraphAudit` diagnostics into deterministic, secret-safe, **explicit** repair proposals. The API never mutates a graph automatically and never infers relationships from text similarity.

This targets OSWorld 2.0-style long-horizon failure modes: stale evidence, temporal contradictions, unresolved conflicts, cross-task causal contamination, and incomplete audits.

## Public API

```ts
type EvidenceGraphRepairKind =
  | 're-observe'
  | 'invalidate'
  | 'supersede'
  | 'escalate';

interface EvidenceGraphRepairProposal {
  id: string;
  kind: EvidenceGraphRepairKind;
  priority: number;
  confidence: number;
  reasonCode:
    | 'expired-evidence'
    | 'temporal-contradiction'
    | 'unresolved-conflict'
    | 'cross-session-causal'
    | 'cross-surface-causal'
    | 'causal-cycle'
    | 'future-evidence'
    | 'incomplete-audit'
    | 'newer-cross-task-evidence';
  refs: string[];
  fromId?: string;
  toId?: string;
  expectedStatus?: 'invalidated' | 'superseded';
  sourceDiagnostic?: EvidenceGraphAuditDiagnosticCode;
  requiresHostApproval: true;
  autoApply: false;
  digest: string;
}

interface EvidenceGraphRepairRequest {
  audit: EvidenceGraphAudit;
  maxProposals?: number;
  minPriority?: number;
}

interface EvidenceGraphRepairResult {
  version: 1;
  proposals: EvidenceGraphRepairProposal[];
  audit: {
    generatedCount: number;
    selectedCount: number;
    truncated: boolean;
    byKind: Record<EvidenceGraphRepairKind, number>;
  };
  digest: string;
}
```

`proposeEvidenceGraphRepairs(request)` returns a result or `null`.

`applyEvidenceGraphRepair(graph, proposal)` is an explicit host helper. It verifies the proposal digest and applies only `invalidate` / `supersede` through `EvidenceGraph.repairCrossTask`. All other kinds return `null`.

## Diagnostic mapping

| Audit diagnostic | Proposal | Priority |
| --- | --- | --- |
| `expired-active` | `re-observe` | 0.80 |
| `edge-before-endpoint` | `re-observe` | 0.90 |
| `unresolved-conflict` | `invalidate` older node | 0.85 |
| `cross-session-causal` | `escalate` | 0.70 |
| `cross-surface-causal` | `escalate` | 0.75 |
| `causal-cycle` | `escalate` | 0.95 |
| `future-evidence-omitted` | `re-observe` | 0.60 |
| `audit-truncated` | `escalate` | 0.50 |

For unresolved conflicts, the older node becomes `toId`; the newer node becomes `fromId`; expected status is `invalidated`.

## Derived supersession proposals

The core also groups visible audit nodes by `subjectDigest + surfaceDigest`. When all conditions hold, it proposes `supersede`:

- different session digests;
- newer node is `active`;
- older node is `active`, `conflicted`, or `stale`;
- newer timestamp is not earlier;
- no existing `supersedes` / `invalidates` edge already connects the pair.

This uses digest equality and explicit graph metadata only. It does not compare claim text, subjects, or natural language.

## Bounds and determinism

- Default 16 proposals, hard maximum 64.
- `minPriority` defaults to `0` and is bounded to `[0,1]`.
- Proposals are deduplicated by kind, reason code, and refs.
- IDs are deterministic SHA-256 prefixes of the canonical proposal body.
- Sorting is descending priority, ascending kind, then ID.
- The result digest covers proposals and audit counts.

## Secret safety

Proposals contain only graph IDs, closed reason codes, numeric priority/confidence, expected status enums, and digests. Raw subjects, claims, values, sessions, surfaces, paths, typed text, screenshots, and approval tokens never enter the output.

## Safety boundary

- `requiresHostApproval` is always `true`; `autoApply` is always `false`.
- The proposal API never mutates the source graph.
- The apply helper rejects malformed or digest-mismatched proposals.
- `repairCrossTask` still enforces same subject/surface, different session, causal time ordering, and target status.
- Default autonomy behavior is unchanged because no production loop calls this API automatically.
- A proposal is not an authorization, approval, execution plan, or completion oracle.

## Evidence boundary

Focused tests prove diagnostic mapping, derived supersession, bounds, determinism, secret safety, malformed-input rejection, explicit application, and published-dist imports. They do not prove that a proposed repair is semantically correct; host review and real paired A/B remain required.
