// Read-only, point-in-time policy view. Only the stage ledger traverses evidence.
// A new observation requires a new fold. Digests bind data, they do not grant authority.
import { isDeepStrictEqual } from 'node:util';
import { canonicalDigest as digest } from '../contentDigest';
import { compareText } from '../dialects/textOrder';
import {
  validateWorkflowStagePlan, verifyWorkflowStageSnapshot,
  type WorkflowStageFoldInput, type WorkflowStageLedgerPort, type WorkflowStageSnapshot,
  type WorkflowStageDefinition, type WorkflowStageSnapshotStage,
} from './workflowStageGraph';

export type StageContractInput = Pick<WorkflowStageFoldInput, 'plan' | 'taskState'> & {
  workflow: WorkflowStageSnapshot;
};

export type StageContractStage = Readonly<Pick<WorkflowStageSnapshotStage,
  'index' | 'idDigest' | 'status' | 'evidenceStatus'> & {
  dependenciesVerified: boolean;
  entryMet: boolean;
  exitMet: boolean;
  checkpointsMet: boolean;
}>;

export interface StageContract {
  readonly version: 1;
  readonly planDigest: string;
  readonly workflowDigest: string;
  readonly taskRevision: number;
  readonly foldedAt: number;
  readonly surfaceDigest: string | null;
  readonly planDrift: boolean;
  readonly terminalReady: boolean;
  readonly stages: readonly StageContractStage[];
}

// A self-consistent workflow digest alone does not bind a row to the plan's requirements.
function matchesStage(row: WorkflowStageSnapshotStage, stage: WorkflowStageDefinition, indexes: Map<string, number>) {
  const ascending = (a: number, b: number) => a - b;
  return row.idDigest === digest(stage.id) && row.kind === stage.kind && row.required === stage.required &&
    row.titleLength === stage.title.length && row.titleDigest === digest(stage.title) &&
    isDeepStrictEqual(row.dependsOn, stage.dependsOn.map(id => indexes.get(id)!).sort(ascending)) &&
    isDeepStrictEqual(row.entryCriteria, [...stage.entryCriteria].sort(ascending)) &&
    isDeepStrictEqual(row.exitCriteria, [...stage.exitCriteria].sort(ascending)) &&
    isDeepStrictEqual(row.requiredCheckpointDigests, stage.requiredCheckpointIds.map(digest)) &&
    isDeepStrictEqual(row.requiredEvidenceKinds, [...stage.requiredEvidenceKinds].sort(compareText)) &&
    (row.evidenceStatus !== 'bound' || stage.evidenceNodeIds.every(id =>
      row.evidenceRefs.some(ref => ref.nodeId === id && ref.relation === null)));
}

export function projectStageContract(input: StageContractInput): StageContract | null {
  try {
    const { plan, taskState: task, workflow } = input;
    if (!validateWorkflowStagePlan(plan) || !verifyWorkflowStageSnapshot(workflow) ||
        workflow.planDigest !== digest(plan) || workflow.stages.length !== plan.stages.length ||
        workflow.sessionDigest !== digest(task.sessionId) || workflow.goalDigest !== digest(task.goal) ||
        workflow.goalLength !== task.goal.length || workflow.summary.phase !== task.phase ||
        workflow.summary.stepIndex !== task.stepIndex ||
        workflow.surfaceDigest !== (task.surface === null ? null : digest(task.surface)) ||
        workflow.taskRevision !== task.revision || !Number.isFinite(task.updatedAt) ||
        task.updatedAt > workflow.foldedAt) return null;
    const met = new Set(task.criteria.filter(row => row.status === 'met').map(row => row.index));
    const passed = new Set(task.checkpoints.filter(row => row.status === 'pass').map(row => row.id));
    const stages: StageContractStage[] = [];
    const terminal = new Set(plan.terminalStageIds);
    const indexes = new Map(plan.stages.map((stage, index) => [stage.id, index]));
    let terminalReady = !workflow.summary.planDrift;
    for (const row of workflow.stages) {
      const stage = plan.stages[row.index]!;
      if (!matchesStage(row, stage, indexes)) return null;
      const dependenciesVerified = row.dependsOn.every(i => workflow.stages[i]?.status === 'verified');
      const entryMet = stage.entryCriteria.every(index => met.has(index));
      const exitMet = stage.exitCriteria.every(index => met.has(index));
      const checkpointsMet = stage.requiredCheckpointIds.every(id => passed.has(id));
      if (row.status === 'verified' && !(entryMet && exitMet && checkpointsMet && dependenciesVerified)) return null;
      if ((stage.required || terminal.has(stage.id)) && row.status !== 'verified') terminalReady = false;
      stages.push(Object.freeze({
        index: row.index, idDigest: row.idDigest, status: row.status, evidenceStatus: row.evidenceStatus,
        dependenciesVerified, entryMet, exitMet, checkpointsMet,
      }));
    }
    if (terminalReady !== workflow.summary.terminalReady) return null;
    return Object.freeze({
      version: 1, planDigest: workflow.planDigest, workflowDigest: workflow.digest,
      taskRevision: workflow.taskRevision, foldedAt: workflow.foldedAt, surfaceDigest: workflow.surfaceDigest,
      planDrift: workflow.summary.planDrift, terminalReady, stages: Object.freeze(stages),
    });
  } catch { return null; }
}

export function verifyStageContract(value: unknown, input: StageContractInput): value is StageContract {
  try {
    const expected = projectStageContract(input);
    return expected !== null && isDeepStrictEqual(value, expected);
  } catch { return false; }
}

export function foldWorkflowStages(ledger: WorkflowStageLedgerPort, input: WorkflowStageFoldInput, liveSurface: string | null) {
  if (input.taskState.surface !== (liveSurface?.trim().slice(0, 256) || null)) return undefined;
  const workflowStages = ledger.fold(input);
  if (!workflowStages || (input.asOf !== undefined && workflowStages.foldedAt !== input.asOf)) return undefined;
  const stageContract = projectStageContract({ ...input, workflow: workflowStages });
  return stageContract ? { workflowStages, stageContract } : undefined;
}
