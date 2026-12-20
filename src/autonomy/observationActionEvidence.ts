// Frontier observation-action evidence projection: bounded, idempotent, secret-safe.
// It writes observation nodes only and never changes autonomy behavior or completion.
import { finiteOr as finite } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import type { EvidenceGraph, EvidenceNode } from '../evidenceGraph';
import type { ObservationActionRecord, ObservationActionSnapshot } from './observationAction';

export interface ObservationActionEvidenceContext {
  sessionId?: string;
  surface?: string | null;
  at?: number;
}

export interface ObservationActionEvidenceSummary {
  version: 1;
  secretSafe: true;
  projectedRecords: number;
  actionNodes: number;
  outcomeNodes: number;
  edges: number;
  digest: string;
}

export type ObservationActionSnapshotInput = ObservationActionSnapshot | {
  version: 1 | 2;
  secretSafe: true;
  records: ObservationActionRecord[];
};

export interface ObservationActionEvidenceProjectorPort {
  reset(): void;
  project(snapshot: ObservationActionSnapshotInput, context?: ObservationActionEvidenceContext): void;
  summary(): ObservationActionEvidenceSummary;
}

interface Cursor {
  actionId: string;
  outcomeId: string;
  fingerprint: string;
}

const KINDS = new Set(['scroll', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window']);
const OUTCOMES = new Set(['progress', 'no_effect', 'regress', 'error']);
const GAINS = new Set(['new-frame', 'changed-frame', 'unchanged', 'unknown']);

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function surfaceKey(surface: string | null): string {
  return surface !== null && surface !== '' ? surface : 'main';
}

function snapshotSubject(sessionId: string, surface: string | null): string {
  return `snapshot:${sessionId}:${surfaceKey(surface)}`;
}

function validRecord(value: unknown): value is ObservationActionRecord {
  if (!isRecord(value) || !safeCount(value.seq) || value.seq < 1) return false;
  if (!KINDS.has(String(value.kind)) || !OUTCOMES.has(String(value.outcome)) || !GAINS.has(String(value.evidenceGain))) return false;
  if (typeof value.actionDigest !== 'string' || !/^[0-9a-f]{64}$/.test(value.actionDigest)) return false;
  if (value.beforeDigest !== null && (typeof value.beforeDigest !== 'string' || value.beforeDigest.length > 128)) return false;
  if (value.afterDigest !== null && (typeof value.afterDigest !== 'string' || value.afterDigest.length > 128)) return false;
  if (typeof value.costMs !== 'number' || !Number.isFinite(value.costMs) || value.costMs < 0) return false;
  if (value.physicalDispatches !== null && !safeCount(value.physicalDispatches)) return false;
  if (typeof value.at !== 'number' || !Number.isFinite(value.at) || value.at < 0) return false;
  if (value.observationEvidence !== undefined) {
    const evidence = value.observationEvidence;
    if (!isRecord(evidence)) return false;
    const expectedDomain = value.kind === 'zoom_inspect' ? 'roi' : value.kind === 'switch_window' ? 'full-screen' : null;
    if (expectedDomain === null || evidence.domain !== expectedDomain) return false;
    if (evidence.observationDigest !== undefined &&
        (typeof evidence.observationDigest !== 'string' || !/^[0-9a-f]{1,128}$/i.test(evidence.observationDigest))) return false;
    for (const key of ['beforeWindowDigest', 'afterWindowDigest'] as const) {
      const digest = evidence[key];
      if (digest !== undefined &&
          (typeof digest !== 'string' || !/^[0-9a-f]{64}$/i.test(digest))) return false;
    }
    if (evidence.handoff !== undefined && evidence.handoff !== null &&
        evidence.handoff !== 'verified' && evidence.handoff !== 'mismatch' && evidence.handoff !== 'unavailable') return false;
    if (expectedDomain === 'roi' && evidence.handoff !== undefined && evidence.handoff !== null) return false;
  }
  return true;
}

function recordFingerprint(record: ObservationActionRecord): string {
  return JSON.stringify({
    seq: record.seq,
    kind: record.kind,
    actionDigest: record.actionDigest,
    outcome: record.outcome,
    evidenceGain: record.evidenceGain,
    beforeDigest: record.beforeDigest,
    afterDigest: record.afterDigest,
    costMs: record.costMs,
    physicalDispatches: record.physicalDispatches,
    at: record.at,
    ...(record.observationEvidence ? { observationEvidence: record.observationEvidence } : {}),
  });
}

function digestSummary(summary: Omit<ObservationActionEvidenceSummary, 'digest'>): string {
  return createHash('sha256').update(JSON.stringify(summary), 'utf8').digest('hex');
}

export class ObservationActionEvidenceProjector implements ObservationActionEvidenceProjectorPort {
  private readonly graph: EvidenceGraph;
  private readonly now: () => number;
  private sessionId = '';
  private surface: string | null = null;
  private readonly cursors = new Map<number, Cursor>();
  private readonly projectedSeq = new Set<number>();
  private actionNodes = 0;
  private outcomeNodes = 0;
  private edges = 0;

  constructor(graph: EvidenceGraph, options: { now?: () => number } = {}) {
    this.graph = graph;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
  }

  reset(): void {
    this.sessionId = '';
    this.surface = null;
    this.cursors.clear();
    this.projectedSeq.clear();
    this.actionNodes = 0;
    this.outcomeNodes = 0;
    this.edges = 0;
  }

  project(snapshot: ObservationActionSnapshotInput, context: ObservationActionEvidenceContext = {}): void {
    try {
      if (!isRecord(snapshot) || (snapshot.version !== 1 && snapshot.version !== 2) || snapshot.secretSafe !== true || !Array.isArray(snapshot.records)) return;
      const sessionId = clip(context.sessionId, 128) || '_anon';
      const surface = typeof context.surface === 'string' && context.surface.trim() !== '' ? context.surface.trim().slice(0, 256) : null;
      if (sessionId !== this.sessionId || surface !== this.surface) this.reset();
      this.sessionId = sessionId;
      this.surface = surface;
      const records = snapshot.records.filter(validRecord).sort((a, b) => a.seq - b.seq);
      if (records.length === 0) return;
      const at = finite(context.at, finite(records[records.length - 1]?.at, this.now()));
      const observations = this.observationIndex(at);
      for (const record of records) this.projectRecord(record, observations, at);
    } catch {
      // Projection is a sidecar; graph/ledger failures never change autonomy behavior.
    }
  }

  summary(): ObservationActionEvidenceSummary {
    const base = {
      version: 1 as const,
      secretSafe: true as const,
      projectedRecords: this.projectedSeq.size,
      actionNodes: this.actionNodes,
      outcomeNodes: this.outcomeNodes,
      edges: this.edges,
    };
    return { ...base, digest: digestSummary(base) };
  }

  private observationIndex(at: number): Map<string, EvidenceNode> {
    const out = new Map<string, EvidenceNode>();
    try {
      const rows = this.graph.query({
        subject: snapshotSubject(this.sessionId, this.surface),
        sessionId: this.sessionId,
        surface: this.surface,
        kinds: ['observation'],
        limit: 1024,
        includeExpired: true,
      });
      for (const node of rows) {
        if (typeof node.frameId !== 'string' || node.frameId === '' || node.at > at) continue;
        const previous = out.get(node.frameId);
        if (!previous || node.at >= previous.at) out.set(node.frameId, node);
      }
    } catch {
      // Missing observation links are omitted rather than fabricated.
    }
    return out;
  }

  private projectRecord(record: ObservationActionRecord, observations: Map<string, EvidenceNode>, at: number): void {
    const fingerprint = recordFingerprint(record);
    const previous = this.cursors.get(record.seq);
    if (previous && previous.fingerprint === fingerprint && this.graph.getNode(previous.actionId) && this.graph.getNode(previous.outcomeId)) return;

    const actionSubject = `observation-action:${this.sessionId}:${surfaceKey(this.surface)}:${record.seq}`;
    const outcomeSubject = `observation-outcome:${this.sessionId}:${surfaceKey(this.surface)}:${record.seq}`;
    const action = this.graph.addNode({
      kind: 'action',
      subject: actionSubject,
      claim: `${record.kind}:${record.outcome}:${record.evidenceGain}`,
      value: {
        seq: record.seq,
        kind: record.kind,
        actionDigest: record.actionDigest,
        outcome: record.outcome,
        evidenceGain: record.evidenceGain,
        beforeDigest: record.beforeDigest,
        afterDigest: record.afterDigest,
        costMs: record.costMs,
        physicalDispatches: record.physicalDispatches,
        at: record.at,
        ...(record.observationEvidence ? { observationEvidence: record.observationEvidence } : {}),
      },
      confidence: null,
      source: 'system',
      sourceRef: 'observation-action-ledger',
      sessionId: this.sessionId,
      surface: this.surface,
      frameId: record.afterDigest,
      scope: `observation-action:${record.seq}`,
      at: record.at,
    });
    if (!action) return;
    this.actionNodes++;
    const outcome = this.graph.addNode({
      kind: 'outcome',
      subject: outcomeSubject,
      claim: `${record.outcome}:${record.evidenceGain}`,
      value: {
        seq: record.seq,
        outcome: record.outcome,
        evidenceGain: record.evidenceGain,
        costMs: record.costMs,
        physicalDispatches: record.physicalDispatches,
        at: record.at,
        ...(record.observationEvidence ? { observationEvidence: record.observationEvidence } : {}),
      },
      confidence: null,
      source: 'perception',
      sourceRef: action.id,
      sessionId: this.sessionId,
      surface: this.surface,
      frameId: record.afterDigest,
      scope: `observation-outcome:${record.seq}`,
      at: record.at,
    });
    if (!outcome) return;
    this.outcomeNodes++;
    this.projectedSeq.add(record.seq);
    this.cursors.set(record.seq, { actionId: action.id, outcomeId: outcome.id, fingerprint });

    if (previous && this.graph.getNode(previous.actionId)) this.graph.supersede(previous.actionId, action.id, 'observation action updated');
    if (previous && this.graph.getNode(previous.outcomeId)) this.graph.supersede(previous.outcomeId, outcome.id, 'observation outcome updated');
    this.addEdge(action.id, outcome.id, 'causes', at, 'observation action outcome');
    const before = record.beforeDigest !== null ? observations.get(record.beforeDigest) : undefined;
    const after = record.afterDigest !== null ? observations.get(record.afterDigest) : undefined;
    if (before) this.addEdge(action.id, before.id, 'derived-from', at, 'observation action baseline');
    if (after) this.addEdge(outcome.id, after.id, 'observed-in', at, 'observation action frame');
    const previousAction = this.cursors.get(record.seq - 1);
    if (previousAction && this.graph.getNode(previousAction.actionId)) {
      this.addEdge(action.id, previousAction.actionId, 'follows', at, 'observation action sequence');
    }
  }

  private addEdge(from: string, to: string, relation: 'causes' | 'derived-from' | 'observed-in' | 'follows', at: number, reason: string): void {
    try {
      if (this.graph.addEdge({ from, to, relation, at, reason })) this.edges++;
    } catch {
      // Edge failures do not change the projected nodes or autonomy behavior.
    }
  }
}
