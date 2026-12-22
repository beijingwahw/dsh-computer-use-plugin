// Run-local identity only. Serialized history cannot acknowledge a newly emitted action.
import { randomUUID } from 'node:crypto';
import { canonicalDigest } from '../contentDigest';
import { verifyActionEvidenceContract } from './actionEvidenceContract';
import type { PolicyAction } from './policyEngine';
import type { RuntimePolicyAction, ExecOutcome } from './runtime.types';
import type { StageContract } from './stageContract';
import type { WorkflowStageSnapshot } from './workflowStageGraph';
import type { EvidenceGraph } from '../evidenceGraph';
import { verifyCausalSpineSnapshot } from '../kernel/causalSpine';

interface RecoveryDispatch {
  stage: number;
  stageId: string;
  binding: StageContract;
  checkEvidence?: (now: number) => boolean;
  proof?: string;
  settled?: { at: number; outcome: 'progress' | 'no_effect' };
  /** A bound action is single-use. Once its contract is disproved, a stale
   * callback or retry queue can never settle the same object later. */
  invalidated?: RecoveryInvalidationReason;
}

/** Process identity is deliberately never restored. A serialized recovery
 * action from an earlier process therefore cannot regain physical authority. */
const recoveryProcessEpoch = randomUUID();

function invalidForeignBinding(action: RuntimePolicyAction): RecoveryDispatch | undefined {
  const marker = action.recoveryBinding;
  if (marker === undefined) return undefined;
  // Any marker-shaped action without the live WeakMap entry is stale. Keep a
  // minimal secret-safe binding so the normal invalidation path can report a
  // structured fail-closed result without trusting serialized proof state.
  const validShape = marker !== null && typeof marker === 'object' &&
    marker.version === 1 && Number.isSafeInteger(marker.stage) && marker.stage >= 0 &&
    typeof marker.processEpoch === 'string' && marker.processEpoch.length > 0 &&
    typeof marker.stageIdDigest === 'string' && /^[0-9a-f]{64}$/.test(marker.stageIdDigest) &&
    typeof marker.planDigest === 'string' && /^[0-9a-f]{64}$/.test(marker.planDigest) &&
    typeof marker.workflowDigest === 'string' && /^[0-9a-f]{64}$/.test(marker.workflowDigest) &&
    Number.isSafeInteger(marker.taskRevision) && marker.taskRevision >= 0 &&
    Number.isSafeInteger(marker.foldedAt) && marker.foldedAt >= 0 &&
    (marker.surfaceDigest === null || (typeof marker.surfaceDigest === 'string' && /^[0-9a-f]{64}$/.test(marker.surfaceDigest)));
  const binding: StageContract = {
    version: 1,
    planDigest: validShape ? marker.planDigest : '0'.repeat(64),
    workflowDigest: validShape ? marker.workflowDigest : '0'.repeat(64),
    taskRevision: validShape ? marker.taskRevision : 0,
    foldedAt: validShape ? marker.foldedAt : 0,
    surfaceDigest: validShape ? marker.surfaceDigest : null,
    planDrift: true,
    terminalReady: false,
    stages: [],
  };
  return {
    stage: validShape ? marker.stage : 0,
    stageId: validShape ? marker.stageIdDigest : 'invalid',
    binding,
    invalidated: 'binding-unavailable',
  };
}

export type RecoveryInvalidationReason =
  | 'already-settled'
  | 'binding-unavailable'
  | 'binding-drift'
  | 'stage-unrecoverable'
  | 'proof-revoked'
  | 'proof-expired'
  | 'proof-mismatch';

const live = new WeakMap<RuntimePolicyAction, RecoveryDispatch>();

export function bindRecoveryAction(action: PolicyAction, stage: number, stageId: string, binding: StageContract) {
  // Detach geometry from the mutable perception cache before freezing it.
  if (action.target) {
    action.target = Object.freeze({
      label: action.target.label, bbox: Object.freeze({ ...action.target.bbox }),
      center: Object.freeze({ ...action.target.center }),
    });
  }
  const keys = action.payload?.keys;
  if (Array.isArray(keys)) Object.freeze(keys);
  if (action.payload) Object.freeze(action.payload);
  action.recoveryBinding = Object.freeze({
    version: 1 as const,
    processEpoch: recoveryProcessEpoch,
    stage,
    stageIdDigest: canonicalDigest(stageId),
    planDigest: binding.planDigest,
    workflowDigest: binding.workflowDigest,
    taskRevision: binding.taskRevision,
    foldedAt: binding.foldedAt,
    surfaceDigest: binding.surfaceDigest,
  });
  live.set(Object.freeze(action), { stage, stageId, binding });
}

export const recoveryDispatch = (action: RuntimePolicyAction) => {
  const current = live.get(action);
  if (current) return current;
  // A serialized or cloned recovery action retains only this marker. It never
  // regains the live proof and is materialized as an invalidated dispatch so
  // callers stop before policy, authorization, or physical execution.
  const foreign = invalidForeignBinding(action);
  if (foreign) {
    live.set(action, foreign);
    return foreign;
  }
  return undefined;
};

export function stageCanRecover(contract: StageContract, index: number): boolean {
  const row = contract.stages[index];
  return !contract.planDrift && !!row && row.dependenciesVerified && row.entryMet && row.checkpointsMet &&
    row.evidenceStatus === 'bound' && !row.exitMet && (row.status === 'stale' || row.status === 'ready' || row.status === 'active');
}

export function recoveryStillBound(action: PolicyAction, graph: EvidenceGraph | undefined,
  folded?: { stageContract: StageContract; workflowStages: WorkflowStageSnapshot }): boolean {
  const current = live.get(action);
  if (!current) return true;
  if (current.invalidated || current.settled || !folded || !graph) {
    if (!current.invalidated) current.invalidated = current.settled ? 'already-settled' : 'binding-unavailable';
    return false;
  }
  const next = folded.stageContract;
  const { binding, stage } = current;
  if (next.surfaceDigest !== binding.surfaceDigest ||
      next.planDigest !== binding.planDigest || next.taskRevision !== binding.taskRevision) {
    current.invalidated = 'binding-drift';
    return false;
  }
  if (next.foldedAt < binding.foldedAt || !stageCanRecover(next, stage)) {
    current.invalidated = 'stage-unrecoverable';
    return false;
  }
  // Pin the causal path only. A full graph snapshot in the input queue would
  // make dispatch depend on the number of unrelated frames in the session.
  const indices = new Set([stage]);
  const proofs = new Map<string, { digest: string; revision: number | null }>();
  for (const index of indices) {
    const row = folded.workflowStages.stages[index]!;
    for (const dependency of row.dependsOn) indices.add(dependency);
    for (const ref of row.evidenceRefs) {
      proofs.set(ref.nodeId, { digest: ref.nodeDigest, revision: graph.proofRevision(ref.nodeId) });
    }
  }
  current.checkEvidence = now => {
    if (current.invalidated || current.settled) return false;
    if (!Number.isFinite(now) || now < next.foldedAt) {
      current.invalidated = 'proof-expired';
      return false;
    }
    for (const [id, { digest, revision }] of proofs) {
      const node = graph.getNode(id);
      if (!node || graph.proofRevision(id) !== revision ||
          node.status !== 'active' || (node.expiresAt !== null && node.expiresAt <= now) ||
          canonicalDigest(node) !== digest) {
        current.invalidated = node?.expiresAt !== null && node?.expiresAt !== undefined && node.expiresAt <= now
          ? 'proof-expired' : node && node.status !== 'active' ? 'proof-revoked'
            : node ? 'proof-mismatch' : 'proof-revoked';
        return false;
      }
    }
    return true;
  };
  return true;
}

/** False means stop before callbacks, criterion credit or another dispatch. */
export function settleRecoveryAction(action: PolicyAction, result: ExecOutcome, at: number): boolean {
  const current = live.get(action);
  if (!current) return true;
  const causal = result.causalEvidence;
  const causalInvalid = causal !== undefined && (
    !verifyCausalSpineSnapshot(causal).ok || causal.stage !== 'terminal' ||
    (result.outcome === 'progress' && causal.status !== 'completed') ||
    (result.outcome === 'no_effect' && causal.status === 'completed')
  );
  current.checkEvidence = undefined;
  if (current.invalidated || current.settled || !Number.isSafeInteger(at) || at < current.binding.foldedAt ||
      result.dispatchFreshness || result.speculativeCommit || result.browserFormCommit ||
      (result.decisionEvidence && result.decisionEvidence.status !== 'allow') || causalInvalid) {
    if (!current.invalidated && !current.settled) current.invalidated = 'proof-mismatch';
    return false;
  }
  const { outcome, actionEvidenceContract: proof, commitEvidence: commit } = result;
  if (outcome === 'no_effect' && result.physicalDispatches === 0 && !commit) {
    current.settled = { at, outcome };
    return true;
  }
  if (outcome !== 'progress' || !commit || !verifyActionEvidenceContract(proof, result) ||
      proof.status !== 'verified' || proof.target.kind !== action.kind || current.proof !== proof.digest ||
      proof.stageId !== canonicalDigest(current.stageId) ||
      proof.target.surfaceDigest !== current.binding.surfaceDigest ||
      commit.startedAt < current.binding.foldedAt || proof.receipt.observedAt > at) {
    current.invalidated = 'proof-mismatch';
    return false;
  }
  current.settled = { at, outcome };
  return true;
}
