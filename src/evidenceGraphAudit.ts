// Evidence Graph timeline and causal audit: read-only, bounded, secret-safe.
// Snapshot status is not historical status; this module never invents transitions.
import { canonicalDigest as digest } from './contentDigest';
import { positiveLimit as boundedInt } from './dialects/numbers';
import { compareText as compareCodePoints } from './dialects/textOrder';
import {
  EvidenceGraph,
  type EvidenceEdge,
  type EvidenceKind,
  type EvidenceNode,
  type EvidenceRelation,
  type EvidenceSource,
  type EvidenceStatus,
} from './evidenceGraph';

export interface EvidenceGraphAuditOptions {
  asOf?: number;
  maxNodes?: number;
  maxEdges?: number;
  maxEvents?: number;
  maxChains?: number;
  maxChainDepth?: number;
}

export interface EvidenceGraphAuditNode {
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

export interface EvidenceGraphAuditEdge {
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

export interface EvidenceGraphAuditEvent {
  at: number;
  type: 'node-observed' | 'edge-recorded' | 'node-expired';
  ref: string;
  kind?: EvidenceKind;
  relation?: EvidenceRelation;
}

export interface EvidenceGraphAuditChain {
  rootId: string;
  direction: 'back' | 'forward';
  nodes: EvidenceGraphAuditNode[];
  edges: EvidenceGraphAuditEdge[];
}

export type EvidenceGraphAuditDiagnosticCode =
  | 'edge-before-endpoint'
  | 'expired-active'
  | 'unresolved-conflict'
  | 'cross-session-causal'
  | 'cross-surface-causal'
  | 'causal-cycle'
  | 'future-evidence-omitted'
  | 'audit-truncated';

export interface EvidenceGraphAuditDiagnostic {
  code: EvidenceGraphAuditDiagnosticCode;
  severity: 'info' | 'warning' | 'critical';
  refs: string[];
}

export interface EvidenceGraphAudit {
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

export interface EvidenceGraphAuditSummary {
  version: 1;
  asOf: number;
  statusScope: 'snapshot-status-not-historical';
  secretSafe: true;
  counts: EvidenceGraphAudit['counts'];
  byKind: EvidenceGraphAudit['byKind'];
  byStatus: EvidenceGraphAudit['byStatus'];
  byRelation: EvidenceGraphAudit['byRelation'];
  diagnostics: EvidenceGraphAuditDiagnostic[];
  recentEvents: EvidenceGraphAuditEvent[];
  chains: EvidenceGraphAuditChain[];
  digest: string;
}

const DEFAULT_MAX_NODES = 256;
const DEFAULT_MAX_EDGES = 512;
const DEFAULT_MAX_EVENTS = 512;
const DEFAULT_MAX_CHAINS = 16;
const DEFAULT_MAX_CHAIN_DEPTH = 8;
const MAX_NODES = 1_024;
const MAX_EDGES = 2_048;
const MAX_EVENTS = 2_048;
const MAX_CHAINS = 64;
const MAX_CHAIN_DEPTH = 32;
const MAX_DIAGNOSTICS = 256;
const CAUSAL_BACK = new Set<EvidenceRelation>(['derived-from', 'used', 'causes']);
const CAUSAL_FORWARD = new Set<EvidenceRelation>(['causes', 'follows']);
const ROOT_KINDS = new Set<EvidenceKind>(['action', 'outcome', 'prediction-outcome', 'final-state']);

function textDigest(value: string): string {
  return digest(value);
}

function nullableDigest(value: string | null): string | null {
  return value === null ? null : textDigest(value);
}

function projectNode(node: EvidenceNode, asOf: number): EvidenceGraphAuditNode {
  return {
    id: node.id,
    kind: node.kind,
    source: node.source,
    at: node.at,
    expiresAt: node.expiresAt,
    status: node.status,
    expiredAsOf: node.expiresAt !== null && node.expiresAt <= asOf,
    confidence: node.confidence,
    subjectDigest: textDigest(node.subject),
    claimLength: node.claim.length,
    valueKeyCount: Object.keys(node.value).length,
    sessionDigest: textDigest(node.sessionId),
    surfaceDigest: nullableDigest(node.surface),
    frameDigest: nullableDigest(node.frameId),
    scopeDigest: nullableDigest(node.scope),
    sourceRefDigest: textDigest(node.sourceRef),
  };
}

function projectEdge(edge: EvidenceEdge): EvidenceGraphAuditEdge {
  return {
    id: edge.id,
    from: edge.from,
    to: edge.to,
    relation: edge.relation,
    at: edge.at,
    confidence: edge.confidence,
    resolved: edge.resolved,
    reasonLength: edge.reason.length,
    reasonDigest: textDigest(edge.reason),
  };
}

function increment<T extends string>(counts: Partial<Record<T, number>>, key: T): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function diagnostic(
  code: EvidenceGraphAuditDiagnosticCode,
  severity: EvidenceGraphAuditDiagnostic['severity'],
  refs: readonly string[],
): EvidenceGraphAuditDiagnostic {
  return { code, severity, refs: [...new Set(refs)].sort(compareCodePoints) };
}

function compareDiagnostics(a: EvidenceGraphAuditDiagnostic, b: EvidenceGraphAuditDiagnostic): number {
  return compareCodePoints(a.code, b.code) ||
    compareCodePoints(a.severity, b.severity) ||
    compareCodePoints(a.refs.join('\u0000'), b.refs.join('\u0000'));
}

function eventOrder(event: EvidenceGraphAuditEvent): number {
  return event.type === 'node-observed' ? 0 : event.type === 'edge-recorded' ? 1 : 2;
}

function compareEvents(a: EvidenceGraphAuditEvent, b: EvidenceGraphAuditEvent): number {
  return a.at - b.at || eventOrder(a) - eventOrder(b) || compareCodePoints(a.ref, b.ref);
}

function buildTimeline(
  nodes: readonly EvidenceNode[],
  edges: readonly EvidenceEdge[],
  asOf: number,
): EvidenceGraphAuditEvent[] {
  const events: EvidenceGraphAuditEvent[] = [];
  for (const node of nodes) {
    events.push({ at: node.at, type: 'node-observed', ref: node.id, kind: node.kind });
    if (node.expiresAt !== null && node.expiresAt <= asOf) {
      events.push({ at: node.expiresAt, type: 'node-expired', ref: node.id, kind: node.kind });
    }
  }
  for (const edge of edges) {
    events.push({ at: edge.at, type: 'edge-recorded', ref: edge.id, relation: edge.relation });
  }
  return events.sort(compareEvents);
}

function buildChains(
  roots: readonly EvidenceNode[],
  nodeById: ReadonlyMap<string, EvidenceNode>,
  edges: readonly EvidenceEdge[],
  maxChains: number,
  maxDepth: number,
  asOf: number,
  diagnostics: EvidenceGraphAuditDiagnostic[],
): EvidenceGraphAuditChain[] {
  const chains: EvidenceGraphAuditChain[] = [];
  const sortedEdges = [...edges].sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
  for (const root of [...roots].sort((a, b) => compareCodePoints(a.id, b.id))) {
    for (const direction of ['back', 'forward'] as const) {
      if (chains.length >= maxChains) return chains;
      const seen = new Set<string>([root.id]);
      const parents = new Map<string, string | null>([[root.id, null]]);
      const queue: string[] = [root.id];
      const chainNodes: EvidenceNode[] = [root];
      const chainEdges: EvidenceEdge[] = [];
      let cursor = 0;
      while (cursor < queue.length && chainNodes.length < maxDepth) {
        const current = queue[cursor++]!;
        for (const edge of sortedEdges) {
          let next: string | null = null;
          if (direction === 'back') {
            if ((edge.relation === 'derived-from' || edge.relation === 'causes') && edge.to === current) next = edge.from;
            else if (edge.relation === 'used' && edge.from === current) next = edge.to;
          } else if (edge.from === current && CAUSAL_FORWARD.has(edge.relation)) {
            next = edge.to;
          }
          if (next === null || !nodeById.has(next)) continue;
          if (seen.has(next)) {
            let ancestor: string | null = current;
            let cycle = false;
            while (ancestor !== null) {
              if (ancestor === next) { cycle = true; break; }
              ancestor = parents.get(ancestor) ?? null;
            }
            if (cycle) diagnostics.push(diagnostic('causal-cycle', 'warning', [current, next, edge.id]));
            continue;
          }
          seen.add(next);
          parents.set(next, current);
          chainNodes.push(nodeById.get(next)!);
          chainEdges.push(edge);
          queue.push(next);
          if (chainNodes.length >= maxDepth) break;
        }
      }
      chains.push({
        rootId: root.id,
        direction,
        nodes: chainNodes.map(node => projectNode(node, asOf)),
        edges: chainEdges.map(projectEdge),
      });
    }
  }
  return chains;
}

/** Audit a complete graph snapshot without mutating it or exposing raw evidence text. */
export function auditEvidenceGraphSnapshot(
  snapshot: unknown,
  options: EvidenceGraphAuditOptions = {},
): EvidenceGraphAudit | null {
  try {
    const graph = new EvidenceGraph();
    const imported = graph.importSnapshot(snapshot);
    if (!imported.ok) return null;
    const data = graph.snapshot();
    const maxNodes = boundedInt(options.maxNodes, DEFAULT_MAX_NODES, MAX_NODES);
    const maxEdges = boundedInt(options.maxEdges, DEFAULT_MAX_EDGES, MAX_EDGES);
    const maxEvents = boundedInt(options.maxEvents, DEFAULT_MAX_EVENTS, MAX_EVENTS);
    const maxChains = boundedInt(options.maxChains, DEFAULT_MAX_CHAINS, MAX_CHAINS);
    const maxDepth = boundedInt(options.maxChainDepth, DEFAULT_MAX_CHAIN_DEPTH, MAX_CHAIN_DEPTH);
    const maxTimestamp = data.nodes.reduce((max, node) => Math.max(max, node.at), 0);
    const edgeTimestamp = data.edges.reduce((max, edge) => Math.max(max, edge.at), 0);
    const asOf = typeof options.asOf === 'number' && Number.isFinite(options.asOf)
      ? options.asOf
      : Math.max(maxTimestamp, edgeTimestamp);

    const visibleNodes = data.nodes.filter(node => node.at <= asOf).sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
    const allNodeById = new Map(data.nodes.map(node => [node.id, node]));
    const visibleNodeById = new Map(visibleNodes.map(node => [node.id, node]));
    const visibleEdges = data.edges.filter(edge => edge.at <= asOf && visibleNodeById.has(edge.from) && visibleNodeById.has(edge.to))
      .sort((a, b) => a.at - b.at || compareCodePoints(a.id, b.id));
    const futureNodesOmitted = data.nodes.length - visibleNodes.length;
    const futureEdgesOmitted = data.edges.length - visibleEdges.length;
    const diagnostics: EvidenceGraphAuditDiagnostic[] = [];

    for (const node of visibleNodes) {
      if (node.expiresAt !== null && node.expiresAt <= asOf && (node.status === 'active' || node.status === 'conflicted')) {
        diagnostics.push(diagnostic('expired-active', 'warning', [node.id]));
      }
    }
    for (const edge of visibleEdges) {
      const from = visibleNodeById.get(edge.from)!;
      const to = visibleNodeById.get(edge.to)!;
      if (edge.relation === 'contradicts' && !edge.resolved) diagnostics.push(diagnostic('unresolved-conflict', 'warning', [edge.id, from.id, to.id]));
      if (CAUSAL_BACK.has(edge.relation) || CAUSAL_FORWARD.has(edge.relation)) {
        if (from.sessionId !== to.sessionId) diagnostics.push(diagnostic('cross-session-causal', 'warning', [edge.id, from.id, to.id]));
        if (from.surface !== to.surface) diagnostics.push(diagnostic('cross-surface-causal', 'warning', [edge.id, from.id, to.id]));
      }
    }
    for (const edge of data.edges) {
      if (edge.at > asOf) continue;
      const from = allNodeById.get(edge.from);
      const to = allNodeById.get(edge.to);
      if ((from !== undefined && from.at > edge.at) || (to !== undefined && to.at > edge.at)) {
        diagnostics.push(diagnostic('edge-before-endpoint', 'critical', [edge.id, edge.from, edge.to]));
      }
    }
    if (futureNodesOmitted > 0 || futureEdgesOmitted > 0) {
      diagnostics.push(diagnostic('future-evidence-omitted', 'info', []));
    }

    const roots = visibleNodes.filter(node => ROOT_KINDS.has(node.kind));
    const chains = buildChains(roots, visibleNodeById, visibleEdges, maxChains, maxDepth, asOf, diagnostics);
    const timeline = buildTimeline(visibleNodes, visibleEdges, asOf);
    const nodes = visibleNodes.map(node => projectNode(node, asOf));
    const edges = visibleEdges.map(projectEdge);
    const byKind: Partial<Record<EvidenceKind, number>> = {};
    const byStatus: Partial<Record<EvidenceStatus, number>> = {};
    const byRelation: Partial<Record<EvidenceRelation, number>> = {};
    for (const node of visibleNodes) { increment(byKind, node.kind); increment(byStatus, node.status); }
    for (const edge of visibleEdges) increment(byRelation, edge.relation);

    const truncated = nodes.length > maxNodes || edges.length > maxEdges || timeline.length > maxEvents ||
      roots.length * 2 > maxChains || diagnostics.length > MAX_DIAGNOSTICS;
    if (truncated) diagnostics.push(diagnostic('audit-truncated', 'info', []));
    diagnostics.sort(compareDiagnostics);
    const audit: Omit<EvidenceGraphAudit, 'digest'> = {
      version: 1,
      asOf,
      statusScope: 'snapshot-status-not-historical',
      secretSafe: true,
      counts: {
        nodes: nodes.length,
        edges: edges.length,
        events: timeline.length,
        chains: chains.length,
        diagnostics: diagnostics.length,
        futureNodesOmitted,
        futureEdgesOmitted,
      },
      byKind,
      byStatus,
      byRelation,
      nodes: nodes.slice(0, maxNodes),
      edges: edges.slice(0, maxEdges),
      timeline: timeline.slice(0, maxEvents),
      chains,
      diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    };
    return { ...audit, digest: digest(audit) };
  } catch {
    return null;
  }
}

/** Small anchor-safe projection; raw node/edge rows stay available only through the full audit API. */
export function summarizeEvidenceGraphAudit(audit: EvidenceGraphAudit): EvidenceGraphAuditSummary {
  return {
    version: 1,
    asOf: audit.asOf,
    statusScope: audit.statusScope,
    secretSafe: true,
    counts: { ...audit.counts },
    byKind: { ...audit.byKind },
    byStatus: { ...audit.byStatus },
    byRelation: { ...audit.byRelation },
    diagnostics: audit.diagnostics.map(item => ({ ...item, refs: [...item.refs] })),
    recentEvents: audit.timeline.slice(-32).map(event => ({ ...event })),
    chains: audit.chains.slice(0, 8).map(chain => ({
      rootId: chain.rootId,
      direction: chain.direction,
      nodes: chain.nodes.map(node => ({ ...node })),
      edges: chain.edges.map(edge => ({ ...edge })),
    })),
    digest: audit.digest,
  };
}

