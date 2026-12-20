// Per-fold lookup and causal evidence resolution. No state survives into the next observation.
import { compareText } from '../dialects/textOrder';
import { compareEvidenceTime, type EvidenceEdge, type EvidenceKind, type EvidenceNode, type EvidenceRelation } from '../evidenceGraph';
import { projectEvidenceRef } from './evidenceGraphProjection';
import type { TaskStateSnapshot } from './taskState';
import type {
  WorkflowStageDefinition, WorkflowStageEvidenceRef, WorkflowStageFoldInput, WorkflowStageTransition,
  WorkflowEvidenceStatus,
} from './workflowStageGraph';

function surfaceKey(surface: string | null): string {
  return surface !== null && surface.trim() !== '' ? surface.trim() : 'main';
}

interface EvidenceIndex {
  nodes: Map<string, EvidenceNode>;
  subjects: Map<string, EvidenceNode>;
  related: Map<string, EvidenceEdge[]>;
  projections: Map<string, WorkflowStageEvidenceRef>;
  criteria: Map<number, TaskStateSnapshot['criteria'][number]>;
  checkpoints: Map<string, TaskStateSnapshot['checkpoints'][number]>;
}

function evidenceKey(sessionId: string, surface: string | null, subject: string): string {
  return JSON.stringify([sessionId, surface, subject]);
}

export function buildEvidenceIndex(graph: WorkflowStageFoldInput['evidenceGraph'], task: TaskStateSnapshot): EvidenceIndex {
  const nodes = new Map<string, EvidenceNode>();
  const subjects = new Map<string, EvidenceNode>();
  const related = new Map<string, EvidenceEdge[]>();
  for (const node of graph.nodes) {
    nodes.set(node.id, node);
    if (!node.subject.startsWith('task-criterion:') && !node.subject.startsWith('task-checkpoint:')) continue;
    const key = evidenceKey(node.sessionId, node.surface, node.subject);
    const prior = subjects.get(key);
    if (!prior || compareEvidenceTime(node, prior) > 0) subjects.set(key, node);
  }
  const link = (id: string, edge: EvidenceEdge) => {
    const edges = related.get(id);
    if (edges) edges.push(edge);
    else related.set(id, [edge]);
  };
  for (const edge of graph.edges) {
    if (edge.relation === 'supports' || edge.relation === 'contradicts') link(edge.from, edge);
    else if (edge.relation !== 'invalidates' && edge.relation !== 'supersedes') continue;
    link(edge.to, edge);
  }
  return { nodes, subjects, related, projections: new Map(),
    criteria: new Map(task.criteria.map(row => [row.index, row])),
    checkpoints: new Map(task.checkpoints.map(row => [row.id, row])),
  };
}

function latestSubjectNode(index: EvidenceIndex, sessionId: string, surface: string | null, subject: string): EvidenceNode | null {
  return index.subjects.get(evidenceKey(sessionId, surface, subject)) ?? null;
}

function compareEvidenceRefs(a: WorkflowStageEvidenceRef, b: WorkflowStageEvidenceRef): number {
  return compareText(a.nodeId, b.nodeId) || compareText(a.relation ?? '', b.relation ?? '') || a.at - b.at;
}

function deriveEvidenceStatus(refs: WorkflowStageEvidenceRef[], omitted: number, missing: number): WorkflowEvidenceStatus {
  if (refs.length === 0) return 'missing';
  if (refs.some(ref => ref.status === 'invalidated')) return 'invalidated';
  if (refs.some(ref => ref.status === 'conflicted')) return 'conflicted';
  if (refs.some(ref => ref.status === 'superseded')) return 'superseded';
  if (refs.some(ref => ref.expiredAsOf)) return 'expired';
  if (refs.some(ref => ref.status === 'stale')) return 'stale';
  if (omitted > 0 || missing > 0) return 'partial';
  return 'bound';
}

export interface StageEvidenceContext {
  stage: WorkflowStageDefinition;
  task: TaskStateSnapshot;
  evidenceIndex: EvidenceIndex;
  asOf: number;
  maxEvidenceRefs: number;
  transition: WorkflowStageTransition | null;
}

export function resolveStageEvidence(
  context: StageEvidenceContext,
): { refs: WorkflowStageEvidenceRef[]; omitted: number; status: WorkflowEvidenceStatus; missingKinds: EvidenceKind[] } {
  const { stage, task, evidenceIndex, asOf, maxEvidenceRefs } = context;
  const sessionId = task.sessionId.trim().slice(0, 128) || '_anon';
  const surface = typeof task.surface === 'string' && task.surface.trim() !== '' ? task.surface.trim().slice(0, 256) : null;
  const unique = new Map<string, WorkflowStageEvidenceRef>();
  const directIds = new Set<string>();
  let missing = 0;
  let invalidated = false;
  let conflicted = false;
  let superseded = false;
  const addNode = (node: EvidenceNode | null, relation: EvidenceRelation | null): void => {
    if (!node) { missing++; return; }
    if (node.sessionId !== sessionId || node.surface !== surface) { missing++; return; }
    if (!relation) directIds.add(node.id);
    const key = node.id + '\u0000' + (relation ?? '');
    if (unique.has(key)) return;
    // Shared proof nodes are hashed once per fold, never reused across time.
    let ref = evidenceIndex.projections.get(node.id);
    if (!ref) {
      ref = projectEvidenceRef(node, null, asOf);
      evidenceIndex.projections.set(node.id, ref);
    }
    unique.set(key, { ...ref, relation });
  };
  for (const nodeId of stage.evidenceNodeIds) addNode(evidenceIndex.nodes.get(nodeId) ?? null, null);
  for (const nodeId of context.transition?.evidenceRefs ?? []) addNode(evidenceIndex.nodes.get(nodeId) ?? null, null);
  for (const criterionIndex of new Set([...stage.entryCriteria, ...stage.exitCriteria])) {
    const criterion = evidenceIndex.criteria.get(criterionIndex);
    if (!criterion) { missing++; continue; }
    for (const rawRef of criterion.evidenceRefs) {
      if (typeof rawRef !== 'string') { missing++; continue; }
      addNode(evidenceIndex.nodes.get(rawRef) ?? null, null);
    }
    const criterionNode = latestSubjectNode(evidenceIndex, sessionId, surface,
      `task-criterion:${sessionId}:${surfaceKey(surface)}:${criterionIndex}`);
    if (criterionNode) addNode(criterionNode, null);
  }
  for (const checkpointId of stage.requiredCheckpointIds) {
    addNode(latestSubjectNode(evidenceIndex, sessionId, surface,
      `task-checkpoint:${sessionId}:${surfaceKey(surface)}:${checkpointId}`), null);
  }
  for (const nodeId of directIds) {
    for (const edge of evidenceIndex.related.get(nodeId) ?? []) {
      const incoming = edge.to === nodeId;
      const otherId = incoming ? edge.from : edge.to;
      const other = evidenceIndex.nodes.get(otherId);
      if (!other || other.sessionId !== sessionId || other.surface !== surface) continue;
      addNode(other, edge.relation);
      if (edge.relation === 'invalidates' && incoming) invalidated = true;
      if (edge.relation === 'supersedes' && incoming) superseded = true;
      if (edge.relation === 'contradicts' && !edge.resolved) conflicted = true;
    }
  }
  const sorted = [...unique.values()].sort(compareEvidenceRefs);
  const retained = sorted.slice(0, maxEvidenceRefs);
  const omitted = Math.max(0, sorted.length - retained.length);
  let status = deriveEvidenceStatus(retained, omitted, missing);
  if (invalidated) status = 'invalidated';
  else if (conflicted) status = 'conflicted';
  else if (superseded) status = 'superseded';
  else if (task.updatedAt > asOf || (context.transition?.at ?? 0) > asOf ||
      retained.some(ref => ref.at > asOf)) status = 'stale';
  const missingKinds = stage.requiredEvidenceKinds.filter(kind => !retained.some(ref => ref.kind === kind));
  if (missingKinds.length > 0 && status === 'bound') status = 'partial';
  return { refs: retained, omitted, status, missingKinds };
}
