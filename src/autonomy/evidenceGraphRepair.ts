// Evidence Graph repair proposals: deterministic, secret-safe, and explicit-only.
// The core never mutates a graph; hosts must review and call the apply helper.
import { canonicalDigest as digest } from '../contentDigest';
import { isUnit as unit, positiveLimit as boundedInt } from '../dialects/numbers';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import type { EvidenceEdge, EvidenceGraph } from '../evidenceGraph';
import type {
  EvidenceGraphAudit,
  EvidenceGraphAuditDiagnosticCode,
  EvidenceGraphAuditNode,
} from '../evidenceGraphAudit';

export type EvidenceGraphRepairKind = 're-observe' | 'invalidate' | 'supersede' | 'escalate';

export type EvidenceGraphRepairReasonCode =
  | 'expired-evidence'
  | 'temporal-contradiction'
  | 'unresolved-conflict'
  | 'cross-session-causal'
  | 'cross-surface-causal'
  | 'causal-cycle'
  | 'future-evidence'
  | 'incomplete-audit'
  | 'newer-cross-task-evidence';

export interface EvidenceGraphRepairProposal {
  id: string;
  kind: EvidenceGraphRepairKind;
  priority: number;
  confidence: number;
  reasonCode: EvidenceGraphRepairReasonCode;
  refs: string[];
  fromId?: string;
  toId?: string;
  expectedStatus?: 'invalidated' | 'superseded';
  sourceDiagnostic?: EvidenceGraphAuditDiagnosticCode;
  requiresHostApproval: true;
  autoApply: false;
  digest: string;
}

export interface EvidenceGraphRepairRequest {
  audit: EvidenceGraphAudit;
  maxProposals?: number;
  minPriority?: number;
}

export interface EvidenceGraphRepairResult {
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

const DEFAULT_MAX_PROPOSALS = 16;
const MAX_PROPOSALS = 64;
const MAX_GENERATED = 256;
const MAX_REFS = 16;
const MAX_GROUP = 64;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const GRAPH_ID_RE = /^(?:ev|ed):[1-9]\d*$/;
const KINDS: readonly EvidenceGraphRepairKind[] = ['re-observe', 'invalidate', 'supersede', 'escalate'];
const DIAGNOSTIC_CODES = new Set<EvidenceGraphAuditDiagnosticCode>([
  'edge-before-endpoint', 'expired-active', 'unresolved-conflict', 'cross-session-causal',
  'cross-surface-causal', 'causal-cycle', 'future-evidence-omitted', 'audit-truncated',
]);

function cleanRefs(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && GRAPH_ID_RE.test(value)))]
    .sort(compareCodePoints)
    .slice(0, MAX_REFS);
}

function validAudit(value: unknown): value is EvidenceGraphAudit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const audit = value as Partial<EvidenceGraphAudit>;
  return audit.version === 1 && typeof audit.digest === 'string' && DIGEST_RE.test(audit.digest) &&
    Array.isArray(audit.nodes) && Array.isArray(audit.edges) && Array.isArray(audit.diagnostics) &&
    audit.counts !== null && typeof audit.counts === 'object';
}

function proposalDigest(proposal: Omit<EvidenceGraphRepairProposal, 'digest'>): string {
  return digest(proposal);
}

function makeProposal(body: Omit<EvidenceGraphRepairProposal, 'id' | 'digest'>): EvidenceGraphRepairProposal {
  const id = `repair:${digest(body).slice(0, 20)}`;
  const proposal = { ...body, id };
  return { ...proposal, digest: proposalDigest(proposal) };
}

function diagnosticProposal(
  diagnostic: EvidenceGraphAudit['diagnostics'][number],
  nodeById: ReadonlyMap<string, EvidenceGraphAuditNode>,
): EvidenceGraphRepairProposal | null {
  if (!DIAGNOSTIC_CODES.has(diagnostic.code)) return null;
  const refs = cleanRefs(diagnostic.refs);
  const base = {
    priority: 0.5,
    confidence: 0.9,
    refs,
    sourceDiagnostic: diagnostic.code,
    requiresHostApproval: true as const,
    autoApply: false as const,
  };
  switch (diagnostic.code) {
    case 'expired-active':
      return makeProposal({ ...base, kind: 're-observe', priority: 0.8, reasonCode: 'expired-evidence' });
    case 'edge-before-endpoint':
      return makeProposal({ ...base, kind: 're-observe', priority: 0.9, reasonCode: 'temporal-contradiction' });
    case 'future-evidence-omitted':
      return makeProposal({ ...base, kind: 're-observe', priority: 0.6, reasonCode: 'future-evidence' });
    case 'cross-session-causal':
      return makeProposal({ ...base, kind: 'escalate', priority: 0.7, reasonCode: 'cross-session-causal' });
    case 'cross-surface-causal':
      return makeProposal({ ...base, kind: 'escalate', priority: 0.75, reasonCode: 'cross-surface-causal' });
    case 'causal-cycle':
      return makeProposal({ ...base, kind: 'escalate', priority: 0.95, reasonCode: 'causal-cycle' });
    case 'audit-truncated':
      return makeProposal({ ...base, kind: 'escalate', priority: 0.5, reasonCode: 'incomplete-audit' });
    case 'unresolved-conflict': {
      const nodes = refs.map(id => nodeById.get(id)).filter((node): node is EvidenceGraphAuditNode => node !== undefined);
      if (nodes.length < 2) return makeProposal({ ...base, kind: 'escalate', priority: 0.85, reasonCode: 'unresolved-conflict' });
      const ordered = [...nodes].sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
      const older = ordered[0]!;
      const newer = ordered[ordered.length - 1]!;
      if (older.id === newer.id || older.sessionDigest === newer.sessionDigest) {
        return makeProposal({ ...base, kind: 'escalate', priority: 0.85, reasonCode: 'unresolved-conflict' });
      }
      return makeProposal({
        ...base,
        kind: 'invalidate',
        priority: 0.85,
        reasonCode: 'unresolved-conflict',
        fromId: newer.id,
        toId: older.id,
        expectedStatus: 'invalidated',
      });
    }
    default:
      return null;
  }
}

function derivedSupersessions(audit: EvidenceGraphAudit): EvidenceGraphRepairProposal[] {
  const groups = new Map<string, EvidenceGraphAuditNode[]>();
  for (const node of audit.nodes) {
    const key = `${node.subjectDigest}\u0000${node.surfaceDigest ?? ''}`;
    const rows = groups.get(key) ?? [];
    rows.push(node);
    groups.set(key, rows);
  }
  const out: EvidenceGraphRepairProposal[] = [];
  for (const key of [...groups.keys()].sort(compareCodePoints)) {
    const rows = (groups.get(key) ?? []).sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id)).slice(0, MAX_GROUP);
    for (let index = 1; index < rows.length; index++) {
      const newer = rows[index]!;
      if (newer.status !== 'active') continue;
      for (let olderIndex = 0; olderIndex < index; olderIndex++) {
        const older = rows[olderIndex]!;
        if (older.sessionDigest === newer.sessionDigest || newer.at < older.at) continue;
        if (!['active', 'conflicted', 'stale'].includes(older.status)) continue;
        const connected = audit.edges.some(edge =>
          (edge.relation === 'supersedes' || edge.relation === 'invalidates') &&
          ((edge.from === newer.id && edge.to === older.id) || (edge.from === older.id && edge.to === newer.id)));
        if (connected) continue;
        out.push(makeProposal({
          kind: 'supersede',
          priority: 0.7,
          confidence: 0.75,
          reasonCode: 'newer-cross-task-evidence',
          refs: [older.id, newer.id].sort(compareCodePoints),
          fromId: newer.id,
          toId: older.id,
          expectedStatus: 'superseded',
          requiresHostApproval: true,
          autoApply: false,
        }));
        if (out.length >= MAX_GENERATED) return out;
      }
    }
  }
  return out;
}

function resultDigest(result: Omit<EvidenceGraphRepairResult, 'digest'>): string {
  return digest(result);
}

/** Generate explicit repair proposals without mutating the audited graph. */
export function proposeEvidenceGraphRepairs(request: EvidenceGraphRepairRequest): EvidenceGraphRepairResult | null {
  try {
    if (!request || typeof request !== 'object' || !validAudit(request.audit)) return null;
    const maxProposals = boundedInt(request.maxProposals, DEFAULT_MAX_PROPOSALS, MAX_PROPOSALS);
    const minPriority = request.minPriority === undefined ? 0 : request.minPriority;
    if (!unit(minPriority)) return null;
    const nodeById = new Map(request.audit.nodes.map(node => [node.id, node]));
    const generated: EvidenceGraphRepairProposal[] = [];
    for (const diagnostic of request.audit.diagnostics) {
      const proposal = diagnosticProposal(diagnostic, nodeById);
      if (proposal !== null) generated.push(proposal);
      if (generated.length >= MAX_GENERATED) break;
    }
    if (generated.length < MAX_GENERATED) generated.push(...derivedSupersessions(request.audit));
    const unique = new Map<string, EvidenceGraphRepairProposal>();
    for (const proposal of generated) {
      const key = `${proposal.kind}\u0000${proposal.reasonCode}\u0000${proposal.refs.join('\u0000')}`;
      if (!unique.has(key)) unique.set(key, proposal);
    }
    const selected = [...unique.values()]
      .filter(proposal => proposal.priority >= minPriority)
      .sort((a, b) => b.priority - a.priority || compareCodePoints(a.kind, b.kind) || compareCodePoints(a.id, b.id));
    const proposals = selected.slice(0, maxProposals);
    const byKind = Object.fromEntries(KINDS.map(kind => [kind, 0])) as Record<EvidenceGraphRepairKind, number>;
    for (const proposal of proposals) byKind[proposal.kind]++;
    const result: Omit<EvidenceGraphRepairResult, 'digest'> = {
      version: 1,
      proposals,
      audit: {
        generatedCount: unique.size,
        selectedCount: proposals.length,
        truncated: proposals.length < selected.length,
        byKind,
      },
    };
    return { ...result, digest: resultDigest(result) };
  } catch {
    return null;
  }
}

/** Explicit host-only application; malformed or digest-mismatched proposals are rejected. */
export function applyEvidenceGraphRepair(
  graph: EvidenceGraph,
  proposal: EvidenceGraphRepairProposal,
): EvidenceEdge | null {
  try {
    if (!graph || typeof graph.repairCrossTask !== 'function' || !proposal || typeof proposal !== 'object') return null;
    if (proposal.requiresHostApproval !== true || proposal.autoApply !== false || !DIGEST_RE.test(proposal.digest)) return null;
    const { digest: _digest, ...body } = proposal;
    if (proposalDigest(body) !== proposal.digest) return null;
    if (proposal.kind !== 'invalidate' && proposal.kind !== 'supersede') return null;
    if (typeof proposal.fromId !== 'string' || typeof proposal.toId !== 'string') return null;
    if (proposal.expectedStatus !== (proposal.kind === 'invalidate' ? 'invalidated' : 'superseded')) return null;
    return graph.repairCrossTask({
      fromId: proposal.fromId,
      toId: proposal.toId,
      relation: proposal.kind === 'invalidate' ? 'invalidates' : 'supersedes',
      reason: `explicit evidence graph repair ${proposal.id}`,
    });
  } catch {
    return null;
  }
}
