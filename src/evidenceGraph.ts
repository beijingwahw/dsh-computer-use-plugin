// Frontier Evidence Graph: bounded, deterministic, cross-frame evidence memory.
// The graph is an observation surface only: writers and query failures must never
// change perception, action, approval, or task-completion behavior.
export type EvidenceKind =
  | 'observation'
  | 'element'
  | 'text'
  | 'action'
  | 'outcome'
  | 'fact'
  | 'prediction'
  | 'prediction-outcome'
  | 'final-state'
  | 'recovery'
  | 'input-hold-recovery'
  | 'task-state';

export type EvidenceStatus =
  | 'active'
  | 'stale'
  | 'invalidated'
  | 'superseded'
  | 'conflicted';

export type EvidenceRelation =
  | 'supports'
  | 'contradicts'
  | 'refines'
  | 'derived-from'
  | 'used'
  | 'causes'
  | 'follows'
  | 'invalidates'
  | 'supersedes'
  | 'same-as'
  | 'observed-in';

export type EvidenceSource =
  | 'vlm'
  | 'ocr'
  | 'uia'
  | 'local'
  | 'pixel'
  | 'audio'
  | 'remote'
  | 'memory'
  | 'model'
  | 'system'
  | 'user'
  | 'final-state'
  | 'perception'
  | 'verifier';

export interface EvidenceNode {
  id: string;
  kind: EvidenceKind;
  subject: string;
  claim: string;
  value: Record<string, unknown>;
  confidence: number | null;
  source: EvidenceSource;
  sourceRef: string;
  sessionId: string;
  surface: string | null;
  frameId: string | null;
  scope: string | null;
  at: number;
  expiresAt: number | null;
  status: EvidenceStatus;
}

export interface EvidenceEdge {
  id: string;
  from: string;
  to: string;
  relation: EvidenceRelation;
  at: number;
  confidence: number | null;
  reason: string;
  resolved: boolean;
}

export interface EvidenceNodeInput {
  kind: EvidenceKind;
  subject: string;
  claim?: string;
  value?: Record<string, unknown>;
  confidence?: number | null;
  source: EvidenceSource;
  sourceRef?: string;
  sessionId?: string;
  surface?: string | null;
  frameId?: string | null;
  scope?: string | null;
  at?: number;
  expiresAt?: number | null;
  status?: EvidenceStatus;
}

/** Compare ev:<integer> identifiers only after comparing event time. */
export function compareEvidenceTime(a: EvidenceNode, b: EvidenceNode): number {
  return a.at - b.at || Number(a.id.slice(3)) - Number(b.id.slice(3));
}

export interface EvidenceEdgeInput {
  from: string;
  to: string;
  relation: EvidenceRelation;
  at?: number;
  confidence?: number | null;
  reason?: string;
  resolved?: boolean;
}

export interface EvidenceQuery {
  sessionId?: string;
  surface?: string | null;
  kinds?: readonly EvidenceKind[];
  sources?: readonly EvidenceSource[];
  statuses?: readonly EvidenceStatus[];
  subject?: string;
  subjectPrefix?: string;
  since?: number;
  until?: number;
  limit?: number;
  includeExpired?: boolean;
}

export interface EvidenceConflict {
  edge: EvidenceEdge;
  from: EvidenceNode;
  to: EvidenceNode;
}

export interface EvidenceGraphStats {
  nodes: number;
  edges: number;
  evictedNodes: number;
  evictedEdges: number;
  byKind: Partial<Record<EvidenceKind, number>>;
  byStatus: Partial<Record<EvidenceStatus, number>>;
  byRelation: Partial<Record<EvidenceRelation, number>>;
}

const KINDS = new Set<EvidenceKind>([
  'observation', 'element', 'text', 'action', 'outcome', 'fact', 'prediction', 'prediction-outcome', 'final-state', 'recovery', 'input-hold-recovery', 'task-state',
]);
const STATUSES = new Set<EvidenceStatus>([
  'active', 'stale', 'invalidated', 'superseded', 'conflicted',
]);
const RELATIONS = new Set<EvidenceRelation>([
  'supports', 'contradicts', 'refines', 'derived-from', 'used', 'causes', 'follows',
  'invalidates', 'supersedes', 'same-as', 'observed-in',
]);
const SOURCES = new Set<EvidenceSource>([
  'vlm', 'ocr', 'uia', 'local', 'pixel', 'audio', 'remote', 'memory', 'model',
  'system', 'user', 'final-state', 'perception', 'verifier',
]);

const DEFAULT_MAX_NODES = 4096;
const DEFAULT_MAX_EDGES = 8192;
const DEFAULT_QUERY_LIMIT = 256;
const MAX_QUERY_LIMIT = 1024;
const MAX_VALUE_DEPTH = 8;
const MAX_VALUE_KEYS = 32;
const MAX_VALUE_ARRAY = 32;
const MAX_TEXT = 512;

function clipText(value: unknown, fallback = '', max = MAX_TEXT): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function clampConfidence(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function sanitizeValue(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.slice(0, MAX_TEXT);
  if (typeof value === 'bigint') return '[bigint]';
  if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= MAX_VALUE_DEPTH || typeof value !== 'object') return '[depth-limit]';
  if (seen.has(value)) return '[cycle]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_VALUE_ARRAY).map(item => sanitizeValue(item, depth + 1, seen));
    }
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort().slice(0, MAX_VALUE_KEYS)) {
      const cleaned = sanitizeValue(record[key], depth + 1, seen);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function copyNode(node: EvidenceNode): EvidenceNode {
  return { ...node, value: sanitizeValue(node.value) as Record<string, unknown> };
}

function copyEdge(edge: EvidenceEdge): EvidenceEdge {
  return { ...edge };
}

function validPersistedNode(raw: unknown): raw is EvidenceNode {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const node = raw as Record<string, unknown>;
  if (typeof node.id !== 'string' || !/^ev:[1-9]\d*$/.test(node.id)) return false;
  if (!KINDS.has(node.kind as EvidenceKind) || !SOURCES.has(node.source as EvidenceSource) || !STATUSES.has(node.status as EvidenceStatus)) return false;
  if (typeof node.subject !== 'string' || node.subject.trim() === '' || node.subject.length > 256) return false;
  if (typeof node.claim !== 'string' || node.claim.length > 512) return false;
  if (node.value === null || typeof node.value !== 'object' || Array.isArray(node.value)) return false;
  if (node.confidence !== null && (typeof node.confidence !== 'number' || !Number.isFinite(node.confidence) || node.confidence < 0 || node.confidence > 1)) return false;
  if (typeof node.sessionId !== 'string' || node.sessionId.trim() === '' || node.sessionId.length > 128) return false;
  if (node.surface !== null && (typeof node.surface !== 'string' || node.surface.trim() === '' || node.surface.length > 256)) return false;
  if (node.frameId !== null && (typeof node.frameId !== 'string' || node.frameId.trim() === '' || node.frameId.length > 128)) return false;
  if (node.scope !== null && (typeof node.scope !== 'string' || node.scope.trim() === '' || node.scope.length > 256)) return false;
  if (typeof node.at !== 'number' || !Number.isFinite(node.at)) return false;
  if (node.expiresAt !== null && (typeof node.expiresAt !== 'number' || !Number.isFinite(node.expiresAt) || node.expiresAt <= node.at)) return false;
  return true;
}

function validPersistedEdge(raw: unknown): raw is EvidenceEdge {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const edge = raw as Record<string, unknown>;
  if (typeof edge.id !== 'string' || !/^ed:[1-9]\d*$/.test(edge.id)) return false;
  if (typeof edge.from !== 'string' || typeof edge.to !== 'string' || edge.from === edge.to) return false;
  if (!RELATIONS.has(edge.relation as EvidenceRelation)) return false;
  if (typeof edge.at !== 'number' || !Number.isFinite(edge.at)) return false;
  if (edge.confidence !== null && (typeof edge.confidence !== 'number' || !Number.isFinite(edge.confidence) || edge.confidence < 0 || edge.confidence > 1)) return false;
  if (typeof edge.reason !== 'string' || edge.reason.length > 512 || typeof edge.resolved !== 'boolean') return false;
  return true;
}

export class EvidenceGraph {
  private readonly maxNodes: number;
  private readonly maxEdges: number;
  private readonly now: () => number;
  private readonly nodes = new Map<string, EvidenceNode>();
  private readonly edges = new Map<string, EvidenceEdge>();
  // Insertion-ordered identity buckets keep latest() local to the relevant
  // subject or session/surface/kind. Node status and expiry remain checked at
  // read time, so invalidation never needs index mutation.
  private readonly subjectBuckets = new Map<string, string[]>();
  private readonly kindBuckets = new Map<string, string[]>();
  private nextNodeId = 1;
  private nextEdgeId = 1;
  private evictedNodes = 0;
  private evictedEdges = 0;
  // A new invalidation can change an existing proof without mutating either node.
  private proofClock = 0;
  private readonly proofChanges = new WeakMap<EvidenceNode, number>();

  proofRevision(id: string): number | null {
    const node = this.nodes.get(id);
    return node ? this.proofChanges.get(node) ?? 0 : null;
  }

  private touchProof(id: string): void {
    const node = this.nodes.get(id);
    if (node) this.proofChanges.set(node, ++this.proofClock);
  }

  private subjectBucketKey(node: Pick<EvidenceNode, 'subject' | 'sessionId' | 'surface'>): string {
    return JSON.stringify([node.sessionId, node.surface, node.subject]);
  }

  private kindBucketKey(node: Pick<EvidenceNode, 'kind' | 'sessionId' | 'surface'>): string {
    return JSON.stringify([node.sessionId, node.surface, node.kind]);
  }

  private indexNode(node: EvidenceNode): void {
    const subjectKey = this.subjectBucketKey(node);
    const subjectRows = this.subjectBuckets.get(subjectKey);
    if (subjectRows) subjectRows.push(node.id);
    else this.subjectBuckets.set(subjectKey, [node.id]);
    const kindKey = this.kindBucketKey(node);
    const kindRows = this.kindBuckets.get(kindKey);
    if (kindRows) kindRows.push(node.id);
    else this.kindBuckets.set(kindKey, [node.id]);
  }

  private unindexNode(node: EvidenceNode): void {
    // Deletion is lazy. Removing from a large insertion bucket with filter()
    // would make every node-cap eviction scan the whole graph. latest() already
    // ignores tombstoned IDs through this.nodes.get(). Compact only when a
    // bucket has grown beyond a bounded multiple of the live-node cap.
    for (const [buckets, key] of [
      [this.subjectBuckets, this.subjectBucketKey(node)] as const,
      [this.kindBuckets, this.kindBucketKey(node)] as const,
    ]) {
      const rows = buckets.get(key);
      if (!rows) continue;
      // A unique-subject bucket is common in long runs. Remove its only
      // tombstone immediately so evictions cannot leak one map entry per node.
      if (rows.length === 1) {
        buckets.delete(key);
        continue;
      }
      if (rows.length <= this.maxNodes * 2) continue;
      const compacted = rows.filter(id => this.nodes.has(id));
      if (compacted.length > 0) buckets.set(key, compacted);
      else buckets.delete(key);
    }
  }

  private rebuildIndexes(): void {
    this.subjectBuckets.clear();
    this.kindBuckets.clear();
    for (const node of this.nodes.values()) this.indexNode(node);
  }

  constructor(options: { maxNodes?: number; maxEdges?: number; now?: () => number } = {}) {
    this.maxNodes = Number.isFinite(options.maxNodes)
      ? Math.max(1, Math.floor(options.maxNodes as number))
      : DEFAULT_MAX_NODES;
    this.maxEdges = Number.isFinite(options.maxEdges)
      ? Math.max(1, Math.floor(options.maxEdges as number))
      : DEFAULT_MAX_EDGES;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
  }

  addNode(input: EvidenceNodeInput): EvidenceNode | null {
    if (!input || !KINDS.has(input.kind) || !SOURCES.has(input.source)) return null;
    const subject = clipText(input.subject, '', 256);
    if (subject === '') return null;
    const at = Number.isFinite(input.at) ? (input.at as number) : this.now();
    const expiresAt = input.expiresAt ?? null;
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= at)) return null;
    const node: EvidenceNode = {
      id: `ev:${this.nextNodeId++}`,
      kind: input.kind,
      subject,
      claim: clipText(input.claim, subject),
      value: (sanitizeValue(input.value ?? {}) ?? {}) as Record<string, unknown>,
      confidence: clampConfidence(input.confidence),
      source: input.source,
      sourceRef: clipText(input.sourceRef),
      sessionId: clipText(input.sessionId, '_anon', 128),
      surface: typeof input.surface === 'string' && input.surface.trim() !== '' ? input.surface.trim().slice(0, 256) : null,
      frameId: typeof input.frameId === 'string' && input.frameId.trim() !== '' ? input.frameId.trim().slice(0, 128) : null,
      scope: typeof input.scope === 'string' && input.scope.trim() !== '' ? input.scope.trim().slice(0, 256) : null,
      at,
      expiresAt,
      status: input.status && STATUSES.has(input.status) ? input.status : 'active',
    };
    this.nodes.set(node.id, node);
    this.indexNode(node);
    this.proofChanges.set(node, ++this.proofClock);
    this.detectConflict(node);
    this.enforceNodeCap();
    return copyNode(node);
  }

  addEdge(input: EvidenceEdgeInput): EvidenceEdge | null {
    if (!input || !RELATIONS.has(input.relation)) return null;
    if (!this.nodes.has(input.from) || !this.nodes.has(input.to) || input.from === input.to) return null;
    const edge: EvidenceEdge = {
      id: `ed:${this.nextEdgeId++}`,
      from: input.from,
      to: input.to,
      relation: input.relation,
      at: Number.isFinite(input.at) ? (input.at as number) : this.now(),
      confidence: clampConfidence(input.confidence),
      reason: clipText(input.reason),
      resolved: input.resolved === true,
    };
    this.edges.set(edge.id, edge);
    if (edge.relation === 'invalidates' || edge.relation === 'supersedes') this.touchProof(edge.to);
    if (edge.relation === 'contradicts' || edge.relation === 'supports') {
      this.touchProof(edge.to);
      this.touchProof(edge.from);
    }
    this.enforceEdgeCap();
    return copyEdge(edge);
  }

  private detectConflict(node: EvidenceNode): void {
    if (node.scope === null || node.status !== 'active') return;
    let previous: EvidenceNode | null = null;
    const bucket = this.subjectBuckets.get(this.subjectBucketKey(node));
    const candidates = bucket === undefined ? [...this.nodes.keys()] : [...bucket].reverse();
    for (const id of candidates) {
      const candidate = this.nodes.get(id);
      if (!candidate) continue;
      if (candidate.id === node.id) continue;
      if (candidate.kind !== node.kind || candidate.subject !== node.subject || candidate.scope !== node.scope) continue;
      if (candidate.sessionId !== node.sessionId || candidate.surface !== node.surface) continue;
      if (candidate.status !== 'active' && candidate.status !== 'conflicted') continue;
      if (this.isExpired(candidate, node.at)) continue;
      previous = candidate;
      if (bucket !== undefined) break;
    }
    if (previous === null) return;
    if (previous.claim === node.claim) {
      previous.status = 'superseded';
      this.addEdge({ from: node.id, to: previous.id, relation: 'same-as', at: node.at, reason: 'same claim refreshed' });
      return;
    }
    previous.status = 'conflicted';
    this.addEdge({
      from: node.id,
      to: previous.id,
      relation: 'contradicts',
      at: node.at,
      reason: 'same subject and scope received a different claim',
    });
  }

  private isExpired(node: EvidenceNode, now = this.now()): boolean {
    return node.expiresAt !== null && now >= node.expiresAt;
  }

  private enforceNodeCap(): void {
    while (this.nodes.size > this.maxNodes) {
      const oldest = this.nodes.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const node = this.nodes.get(oldest);
      if (node) this.unindexNode(node);
      this.nodes.delete(oldest);
      this.evictedNodes++;
      for (const [id, edge] of this.edges) {
        if (edge.from === oldest || edge.to === oldest) this.edges.delete(id);
      }
    }
  }

  private enforceEdgeCap(): void {
    while (this.edges.size > this.maxEdges) {
      const oldest = this.edges.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.edges.delete(oldest);
      this.evictedEdges++;
    }
  }

  getNode(id: string): EvidenceNode | null {
    const node = this.nodes.get(id);
    return node ? copyNode(node) : null;
  }

  getEdge(id: string): EvidenceEdge | null {
    const edge = this.edges.get(id);
    return edge ? copyEdge(edge) : null;
  }

  query(filter: EvidenceQuery = {}): EvidenceNode[] {
    const limit = Number.isFinite(filter.limit)
      ? Math.max(0, Math.min(MAX_QUERY_LIMIT, Math.floor(filter.limit as number)))
      : DEFAULT_QUERY_LIMIT;
    if (limit === 0) return [];
    const now = this.now();
    const out: EvidenceNode[] = [];
    for (const node of this.nodes.values()) {
      if (filter.sessionId !== undefined && node.sessionId !== filter.sessionId) continue;
      if (Object.prototype.hasOwnProperty.call(filter, 'surface') && node.surface !== (filter.surface ?? null)) continue;
      if (filter.kinds && !filter.kinds.includes(node.kind)) continue;
      if (filter.sources && !filter.sources.includes(node.source)) continue;
      if (filter.statuses && !filter.statuses.includes(node.status)) continue;
      if (filter.subject !== undefined && node.subject !== filter.subject) continue;
      if (filter.subjectPrefix !== undefined && !node.subject.startsWith(filter.subjectPrefix)) continue;
      if (Number.isFinite(filter.since) && node.at < (filter.since as number)) continue;
      if (Number.isFinite(filter.until) && node.at > (filter.until as number)) continue;
      if (filter.includeExpired !== true && this.isExpired(node, now)) continue;
      out.push(copyNode(node));
      if (out.length >= limit) break;
    }
    return out;
  }

  latest(
    subject: string | undefined,
    options: { sessionId?: string; surface?: string | null; kind?: EvidenceKind; now?: number; until?: number } = {},
  ): EvidenceNode | null {
    const now = Number.isFinite(options.now) ? (options.now as number) : this.now();
    const until = options.until;
    if (until !== undefined && !Number.isFinite(until)) return null;
    const exactScope = options.sessionId !== undefined &&
      Object.prototype.hasOwnProperty.call(options, 'surface');
    const bucket = exactScope && subject !== undefined
      ? this.subjectBuckets.get(JSON.stringify([options.sessionId, options.surface ?? null, subject]))
      : exactScope && options.kind !== undefined
        ? this.kindBuckets.get(JSON.stringify([options.sessionId, options.surface ?? null, options.kind]))
        : undefined;
    const candidates = bucket === undefined
      ? [...this.nodes.keys()]
      : [...bucket].reverse();
    let latest: EvidenceNode | null = null;
    for (const id of candidates) {
      const node = this.nodes.get(id);
      if (!node) continue;
      if ((subject !== undefined && node.subject !== subject) || node.status !== 'active') continue;
      if (options.sessionId !== undefined && node.sessionId !== options.sessionId) continue;
      if (Object.prototype.hasOwnProperty.call(options, 'surface') && node.surface !== (options.surface ?? null)) continue;
      if (options.kind !== undefined && node.kind !== options.kind) continue;
      if (this.isExpired(node, now)) continue;
      // Unbounded callers retain insertion order. For as-of reads, delayed
      // reports must not displace a newer event or a same-time higher ID.
      if (until !== undefined && (node.at > until || (latest && compareEvidenceTime(node, latest) < 0))) continue;
      if (bucket !== undefined && until === undefined && latest !== null) break;
      latest = node;
    }
    return latest && copyNode(latest);
  }

  conflicts(
    filter: { sessionId?: string; surface?: string | null; limit?: number } = {},
  ): EvidenceConflict[] {
    const limit = Number.isFinite(filter.limit)
      ? Math.max(0, Math.min(MAX_QUERY_LIMIT, Math.floor(filter.limit as number)))
      : DEFAULT_QUERY_LIMIT;
    const out: EvidenceConflict[] = [];
    for (const edge of this.edges.values()) {
      if (edge.relation !== 'contradicts' || edge.resolved) continue;
      const from = this.nodes.get(edge.from);
      const to = this.nodes.get(edge.to);
      if (!from || !to) continue;
      if (filter.sessionId !== undefined && from.sessionId !== filter.sessionId) continue;
      if (Object.prototype.hasOwnProperty.call(filter, 'surface') && from.surface !== (filter.surface ?? null)) continue;
      out.push({ edge: copyEdge(edge), from: copyNode(from), to: copyNode(to) });
      if (out.length >= limit) break;
    }
    return out;
  }

  invalidateNode(
    id: string,
    options: { causeNodeId?: string; reason?: string; at?: number } = {},
  ): boolean {
    const node = this.nodes.get(id);
    if (!node) return false;
    node.status = 'invalidated';
    if (options.causeNodeId && this.nodes.has(options.causeNodeId)) {
      this.addEdge({
        from: options.causeNodeId,
        to: id,
        relation: 'invalidates',
        at: options.at,
        reason: options.reason ?? 'evidence invalidated by newer observation',
      });
    }
    return true;
  }

  invalidateSubject(
    subject: string,
    options: { sessionId?: string; surface?: string | null; causeNodeId?: string; reason?: string; at?: number } = {},
  ): number {
    let count = 0;
    for (const node of this.nodes.values()) {
      if (node.subject !== subject || node.status !== 'active') continue;
      if (options.sessionId !== undefined && node.sessionId !== options.sessionId) continue;
      if (Object.prototype.hasOwnProperty.call(options, 'surface') && node.surface !== (options.surface ?? null)) continue;
      node.status = 'invalidated';
      count++;
      if (options.causeNodeId && this.nodes.has(options.causeNodeId)) {
        this.addEdge({
          from: options.causeNodeId,
          to: node.id,
          relation: 'invalidates',
          at: options.at,
          reason: options.reason ?? 'subject invalidated by newer evidence',
        });
      }
    }
    return count;
  }

  supersede(oldId: string, newId: string, reason?: string): EvidenceEdge | null {
    const oldNode = this.nodes.get(oldId);
    if (!oldNode || !this.nodes.has(newId) || oldId === newId) return null;
    oldNode.status = 'superseded';
    for (const edge of this.edges.values()) {
      if (edge.from === newId && edge.to === oldId && edge.relation === 'supersedes') return copyEdge(edge);
    }
    return this.addEdge({ from: newId, to: oldId, relation: 'supersedes', reason: reason ?? 'newer evidence supersedes old claim' });
  }

  resolveConflict(
    edgeId: string,
    resolution: 'accepted' | 'rejected' | 'superseded',
    reason?: string,
  ): boolean {
    const edge = this.edges.get(edgeId);
    if (!edge || edge.relation !== 'contradicts' || edge.resolved) return false;
    const from = this.nodes.get(edge.from);
    const to = this.nodes.get(edge.to);
    if (!from || !to) return false;
    edge.resolved = true;
    edge.reason = clipText(`${edge.reason}${edge.reason ? ' | ' : ''}${resolution}${reason ? `: ${reason}` : ''}`);
    if (resolution === 'accepted') {
      from.status = 'active';
      to.status = 'stale';
    } else if (resolution === 'rejected') {
      from.status = 'invalidated';
      to.status = 'active';
    } else {
      from.status = 'active';
      to.status = 'superseded';
    }
    return true;
  }

  causalChain(
    nodeId: string,
    direction: 'back' | 'forward' = 'back',
    maxNodes = 32,
  ): EvidenceNode[] {
    if (!this.nodes.has(nodeId)) return [];
    const cap = Number.isFinite(maxNodes) ? Math.max(1, Math.min(64, Math.floor(maxNodes))) : 32;
    const allowed: ReadonlySet<EvidenceRelation> = direction === 'back'
      ? new Set<EvidenceRelation>(['derived-from', 'used', 'causes'])
      : new Set<EvidenceRelation>(['causes', 'follows']);
    const seen = new Set<string>([nodeId]);
    const queue: string[] = [nodeId];
    const out: EvidenceNode[] = [];
    while (queue.length > 0 && out.length < cap) {
      const current = queue.shift()!;
      for (const edge of this.edges.values()) {
        let next: string | null = null;
        if (direction === 'back') {
          if ((edge.relation === 'derived-from' || edge.relation === 'causes') && edge.to === current) next = edge.from;
          else if (edge.relation === 'used' && edge.from === current) next = edge.to;
        } else {
          if ((edge.relation === 'causes' || edge.relation === 'follows') && edge.from === current) next = edge.to;
          else if (edge.relation === 'used' && edge.to === current) next = edge.from;
        }
        if (next === null || !allowed.has(edge.relation) || seen.has(next)) continue;
        const node = this.nodes.get(next);
        if (!node) continue;
        seen.add(next);
        out.push(copyNode(node));
        queue.push(next);
        if (out.length >= cap) break;
      }
    }
    return out;
  }

  snapshot(): { nodes: EvidenceNode[]; edges: EvidenceEdge[]; stats: EvidenceGraphStats } {
    return {
      nodes: [...this.nodes.values()].map(copyNode),
      edges: [...this.edges.values()].map(copyEdge),
      stats: this.stats(),
    };
  }

  stats(): EvidenceGraphStats {
    const byKind: Partial<Record<EvidenceKind, number>> = {};
    const byStatus: Partial<Record<EvidenceStatus, number>> = {};
    const byRelation: Partial<Record<EvidenceRelation, number>> = {};
    for (const node of this.nodes.values()) byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
    for (const node of this.nodes.values()) byStatus[node.status] = (byStatus[node.status] ?? 0) + 1;
    for (const edge of this.edges.values()) byRelation[edge.relation] = (byRelation[edge.relation] ?? 0) + 1;
    return {
      nodes: this.nodes.size,
      edges: this.edges.size,
      evictedNodes: this.evictedNodes,
      evictedEdges: this.evictedEdges,
      byKind,
      byStatus,
      byRelation,
    };
  }

  /** Atomically replace the graph with a validated snapshot; never partially hydrates. */
  importSnapshot(snapshot: unknown, options: { now?: () => number } = {}): { ok: boolean; reason?: string } {
    try {
      if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { ok: false, reason: 'invalid-snapshot' };
      const raw = snapshot as { nodes?: unknown; edges?: unknown };
      if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return { ok: false, reason: 'invalid-snapshot' };
      if (raw.nodes.length > this.maxNodes || raw.edges.length > this.maxEdges) return { ok: false, reason: 'capacity-exceeded' };
      const nodes = new Map<string, EvidenceNode>();
      const edges = new Map<string, EvidenceEdge>();
      let nextNodeId = 1;
      let nextEdgeId = 1;
      for (const item of raw.nodes) {
        if (!validPersistedNode(item) || nodes.has(item.id)) return { ok: false, reason: 'invalid-node' };
        const node = copyNode(item);
        nodes.set(node.id, node);
        nextNodeId = Math.max(nextNodeId, Number(node.id.slice(3)) + 1);
      }
      for (const item of raw.edges) {
        if (!validPersistedEdge(item) || edges.has(item.id) || !nodes.has(item.from) || !nodes.has(item.to)) return { ok: false, reason: 'invalid-edge' };
        const edge = copyEdge(item);
        edges.set(edge.id, edge);
        nextEdgeId = Math.max(nextEdgeId, Number(edge.id.slice(3)) + 1);
      }
      this.nodes.clear();
      this.edges.clear();
      for (const [id, node] of nodes) this.nodes.set(id, node);
      for (const [id, edge] of edges) this.edges.set(id, edge);
      this.rebuildIndexes();
      // Snapshot replacement changes the causal graph even when node bytes are unchanged.
      // Give every hydrated node a fresh generation so queued proofs cannot survive a
      // replacement that adds a relation outside the node's own digest.
      for (const node of this.nodes.values()) this.proofChanges.set(node, ++this.proofClock);
      this.nextNodeId = nextNodeId;
      this.nextEdgeId = nextEdgeId;
      this.evictedNodes = 0;
      this.evictedEdges = 0;
      if (typeof options.now === 'function') {
        for (const node of this.nodes.values()) {
          if (node.expiresAt !== null && node.expiresAt <= options.now()) node.status = 'stale';
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: 'invalid-snapshot' };
    }
  }

  /** Explicit cross-task repair; never infers relationships from text similarity. */
  repairCrossTask(input: {
    fromId: string;
    toId: string;
    relation: 'invalidates' | 'supersedes';
    reason?: string;
    at?: number;
  }): EvidenceEdge | null {
    try {
      if (!input || (input.relation !== 'invalidates' && input.relation !== 'supersedes')) return null;
      const from = this.nodes.get(input.fromId);
      const to = this.nodes.get(input.toId);
      if (!from || !to || from.id === to.id || from.sessionId === to.sessionId) return null;
      if (from.subject !== to.subject || from.surface !== to.surface) return null;
      if (from.at < to.at || !['active', 'conflicted', 'stale'].includes(to.status)) return null;
      to.status = input.relation === 'invalidates' ? 'invalidated' : 'superseded';
      return this.addEdge({
        from: from.id,
        to: to.id,
        relation: input.relation,
        at: input.at,
        reason: input.reason ?? 'explicit cross-task evidence repair',
      });
    } catch {
      return null;
    }
  }

  reset(): void {
    this.nodes.clear();
    this.edges.clear();
    this.subjectBuckets.clear();
    this.kindBuckets.clear();
    this.nextNodeId = 1;
    this.nextEdgeId = 1;
    this.evictedNodes = 0;
    this.evictedEdges = 0;
    this.proofClock++;
  }
}
