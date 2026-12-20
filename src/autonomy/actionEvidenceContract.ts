// Observational only. A changed frame or a dispatch receipt alone cannot prove progress.
import { canonicalDigest, textDigest } from '../contentDigest';
import { safeCount } from '../dialects/numbers';
import { isPlainRecord, validDigest } from '../dialects/recordShape';
import { verifyCommitReceipt, type CommitReceipt } from './commitContracts';
import { buildRuntimeActionIdentity } from './runtimeActionIdentity';
import type { ExecOutcome, RuntimePolicyAction } from './runtime.types';

export type ActionEvidenceClaimStatus = 'observed' | 'missing' | 'contradicted' | 'unknown';
export type ActionEvidencePermission = 'allowed' | 'denied' | 'unknown';
export type ActionEvidenceStatus = 'verified' | 'failed' | 'unknown';

export interface ActionEvidenceClaim {
  readonly status: ActionEvidenceClaimStatus;
  readonly evidenceDigest: string | null;
  readonly observedAt: number | null;
}

export interface ActionEvidenceTarget {
  readonly kind: RuntimePolicyAction['kind'];
  readonly targetDigest: string | null;
  readonly surfaceDigest: string | null;
}

export interface ActionEvidenceReceipt {
  readonly accepted: boolean | null;
  readonly physicalDispatches: number | null;
  readonly outcome: ExecOutcome['outcome'];
  readonly observedAt: number;
  /** Only a validated, action-bound commit with distinct read-back revisions. */
  readonly commitDigest: string | null;
  readonly dispatchStale: boolean;
  readonly writeUnknown: boolean;
}

export interface ActionEvidenceFreshness {
  readonly beforeEvidenceDigest: string | null;
  readonly afterEvidenceDigest: string | null;
  readonly beforeAt: number | null;
  readonly afterAt: number | null;
  readonly stale: boolean;
}

export interface ActionEvidenceContract {
  readonly version: 1;
  readonly actionId: string;
  readonly stageId: string | null;
  readonly actionDigest: string;
  readonly precondition: ActionEvidenceClaim;
  readonly permission: ActionEvidencePermission;
  readonly target: ActionEvidenceTarget;
  readonly receipt: ActionEvidenceReceipt;
  readonly postcondition: ActionEvidenceClaim;
  readonly freshness: ActionEvidenceFreshness;
  readonly status: ActionEvidenceStatus;
  readonly digest: string;
}

export interface ActionEvidenceContractContext {
  sessionId?: string;
  /** Exact session used by CommitContractRuntime, which may be scoped to a lifecycle run. */
  sessionDigest?: string;
  surface?: string | null;
  stageId?: string | null;
  permission?: ActionEvidencePermission;
  beforeEvidenceId?: string;
  afterEvidenceId?: string;
  beforeAt?: number;
  afterAt?: number;
  at?: number;
}

const KINDS = new Set<RuntimePolicyAction['kind']>([
  'click', 'type', 'drag', 'hotkey', 'scroll', 'hover', 'focus', 'macro', 'inspect', 'zoom_inspect',
  'ask_vlm', 'switch_window', 'recall_skill', 'mcp_invoke', 'cli_invoke', 'wait', 'escalate', 'declare',
  'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit',
]);
const OUTCOMES = new Set<ExecOutcome['outcome']>(['progress', 'no_effect', 'regress', 'error']);
const PERMISSIONS = new Set<ActionEvidencePermission>(['allowed', 'denied', 'unknown']);
const digestOrNull = (v: unknown) => typeof v === 'string' && v.trim() !== '' ? canonicalDigest(v.trim()) : null;
const countOrNull = (v: unknown) => safeCount(v) ? v : null;

function uncertainWrite(result: ExecOutcome): boolean {
  return result.speculativeCommit !== undefined || result.browserFormCommit !== undefined ||
    [result.mcpEvidence, result.cliEvidence].some(item => item !== undefined &&
      (!item?.dispatched || item.transportStatus !== 'returned' || item.status !== 'verified'));
}

function readback(result: ExecOutcome, actionDigest: string, at: number): CommitReceipt | null {
  const commit = result.commitEvidence;
  if (!verifyCommitReceipt(commit) || commit.status !== 'verified' || commit.actionDigest !== actionDigest ||
      commit.physicalDispatches !== result.physicalDispatches || commit.startedAt >= commit.settledAt ||
      commit.settledAt > at || !commit.preconditionRevision) return null;
  const revision = commit.readbackRevisions[0]?.revision;
  if (!revision || revision === commit.preconditionRevision ||
      !commit.readbackRevisions.every(row => row.revision === revision)) return null;
  return commit;
}

type EvidenceWindow = Omit<ActionEvidenceFreshness, 'stale'>;
function commitWindow(commit: CommitReceipt): EvidenceWindow {
  return {
    beforeEvidenceDigest: digestOrNull(commit.preconditionRevision),
    afterEvidenceDigest: digestOrNull(commit.readbackRevisions[0].revision),
    beforeAt: commit.startedAt,
    afterAt: commit.settledAt,
  };
}
function sameWindow(a: EvidenceWindow, b: EvidenceWindow): boolean {
  return a.beforeEvidenceDigest === b.beforeEvidenceDigest && a.afterEvidenceDigest === b.afterEvidenceDigest &&
    a.beforeAt === b.beforeAt && a.afterAt === b.afterAt;
}

type Inputs = Pick<ActionEvidenceContract, 'stageId' | 'actionDigest' | 'permission' | 'target'> & {
  receipt: Omit<ActionEvidenceReceipt, 'accepted'>;
  freshness: EvidenceWindow;
};

// A single derivation for construction and validation, including cross-field consistency.
function assemble(input: Inputs): ActionEvidenceContract {
  const { stageId, actionDigest, permission, target } = input;
  const { beforeEvidenceDigest, afterEvidenceDigest, beforeAt, afterAt } = input.freshness;
  const { physicalDispatches, outcome, observedAt, dispatchStale, writeUnknown, commitDigest } = input.receipt;
  const stale = dispatchStale || beforeAt === null || afterAt === null || afterAt <= beforeAt || afterAt > observedAt;
  const accepted = physicalDispatches === null || writeUnknown ? null : physicalDispatches > 0;
  const verified = outcome === 'progress' && permission === 'allowed' && accepted && !stale &&
    commitDigest !== null && beforeEvidenceDigest !== null && afterEvidenceDigest !== null &&
    beforeEvidenceDigest !== afterEvidenceDigest;
  const receipt = Object.freeze({ ...input.receipt, accepted });
  const freshness = Object.freeze({ ...input.freshness, stale });
  const precondition = Object.freeze<ActionEvidenceClaim>({
    status: beforeEvidenceDigest !== null && beforeAt !== null && beforeAt <= observedAt ? 'observed' : 'unknown',
    evidenceDigest: beforeEvidenceDigest, observedAt: beforeAt,
  });
  const postcondition = Object.freeze<ActionEvidenceClaim>({
    status: verified ? 'observed' : outcome === 'regress' ? 'contradicted' : outcome === 'no_effect' ? 'missing' : 'unknown',
    evidenceDigest: afterEvidenceDigest, observedAt: afterAt,
  });
  const actionId = canonicalDigest({ actionDigest, stageId, target, permission, receipt, freshness });
  const base: Omit<ActionEvidenceContract, 'digest'> = {
    version: 1, actionId, actionDigest, stageId, target: Object.freeze(target), permission,
    precondition, postcondition, receipt, freshness,
    status: verified ? 'verified' : outcome === 'regress' ? 'failed' : 'unknown',
  };
  return Object.freeze({ ...base, digest: canonicalDigest(base) });
}

export function buildActionEvidenceContract(
  action: RuntimePolicyAction, result: ExecOutcome, context: ActionEvidenceContractContext = {},
): ActionEvidenceContract {
  if (!KINDS.has(action.kind) || !OUTCOMES.has(result.outcome)) throw new TypeError('Invalid action evidence');
  const session = validDigest(context.sessionDigest) ? context.sessionDigest : textDigest(context.sessionId ?? '_anon');
  const identity = buildRuntimeActionIdentity(action, context.surface ?? null, session);
  const actionDigest = canonicalDigest(identity);
  const observedAt = context.at === undefined ? Date.now() : countOrNull(context.at) ?? 0;
  const commit = validDigest(context.sessionDigest) && result.commitEvidence
    ? readback(result, actionDigest, observedAt) : null;
  const window = commit && commitWindow(commit);
  // Supplying even a partial observation prevents accidentally mixing frames with commit revisions.
  const freshness = window && !['beforeAt', 'afterAt', 'beforeEvidenceId', 'afterEvidenceId'].some(key => Object.hasOwn(context, key))
    ? window : {
      beforeAt: countOrNull(context.beforeAt), afterAt: countOrNull(context.afterAt),
      beforeEvidenceDigest: digestOrNull(context.beforeEvidenceId), afterEvidenceDigest: digestOrNull(context.afterEvidenceId),
    };
  return assemble({
    actionDigest, stageId: digestOrNull(context.stageId),
    target: { kind: action.kind, targetDigest: identity.targetDigest, surfaceDigest: digestOrNull(identity.surface) },
    permission: result.decisionEvidence && result.decisionEvidence.status !== 'allow' ? 'denied'
      : context.permission && PERMISSIONS.has(context.permission) ? context.permission : 'unknown',
    freshness,
    receipt: {
      physicalDispatches: countOrNull(result.physicalDispatches), observedAt, outcome: result.outcome,
      dispatchStale: result.dispatchFreshness !== undefined, writeUnknown: uncertainWrite(result),
      commitDigest: commit && window && sameWindow(window, freshness) ? commit.digest : null,
    },
  });
}

function shape(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value) || Reflect.ownKeys(value).length !== keys.length) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
  });
}

const nullableDigest = (v: unknown) => v === null || validDigest(v);
const nullableCount = (v: unknown) => v === null || safeCount(v);
const validClaim = (v: unknown) => shape(v, ['status', 'evidenceDigest', 'observedAt']) &&
  typeof v.status === 'string' && nullableDigest(v.evidenceDigest) && nullableCount(v.observedAt);

/** Structural integrity only. With a live result, also recheck the source receipt. */
export function verifyActionEvidenceContract(value: unknown, result?: ExecOutcome): value is ActionEvidenceContract {
  try {
    if (!shape(value, ['version', 'actionId', 'actionDigest', 'stageId', 'permission', 'target', 'precondition',
      'postcondition', 'receipt', 'freshness', 'status', 'digest']) || value.version !== 1 ||
        !validDigest(value.digest) || !validDigest(value.actionId) || !validDigest(value.actionDigest) ||
        !nullableDigest(value.stageId) || !PERMISSIONS.has(value.permission as ActionEvidencePermission) ||
        !validClaim(value.precondition) || !validClaim(value.postcondition)) return false;
    const t = value.target, r = value.receipt, f = value.freshness;
    if (!shape(t, ['kind', 'targetDigest', 'surfaceDigest']) || !KINDS.has(t.kind as RuntimePolicyAction['kind']) ||
        !nullableDigest(t.surfaceDigest) || !nullableDigest(t.targetDigest) ||
        !shape(r, ['outcome', 'accepted', 'physicalDispatches', 'observedAt', 'dispatchStale', 'writeUnknown', 'commitDigest']) ||
        !OUTCOMES.has(r.outcome as ExecOutcome['outcome']) || !safeCount(r.observedAt) || !nullableCount(r.physicalDispatches) ||
        typeof r.dispatchStale !== 'boolean' || typeof r.writeUnknown !== 'boolean' || !nullableDigest(r.commitDigest) ||
        !shape(f, ['beforeAt', 'afterAt', 'beforeEvidenceDigest', 'afterEvidenceDigest', 'stale']) ||
        !nullableDigest(f.beforeEvidenceDigest) || !nullableDigest(f.afterEvidenceDigest) ||
        !nullableCount(f.beforeAt) || !nullableCount(f.afterAt)) return false;
    const { actionDigest, stageId, permission, target, receipt, freshness } = value as unknown as ActionEvidenceContract;
    const { beforeEvidenceDigest, afterEvidenceDigest, beforeAt, afterAt } = freshness;
    const { physicalDispatches, observedAt, outcome, dispatchStale, writeUnknown, commitDigest } = receipt;
    if (commitDigest !== null && (!physicalDispatches || !beforeEvidenceDigest || !afterEvidenceDigest ||
        beforeEvidenceDigest === afterEvidenceDigest || beforeAt === null || afterAt === null ||
        beforeAt >= afterAt || afterAt > observedAt)) return false;
    if (result) {
      if (result.outcome !== outcome || countOrNull(result.physicalDispatches) !== physicalDispatches ||
          dispatchStale !== (result.dispatchFreshness !== undefined) || writeUnknown !== uncertainWrite(result) ||
          (result.decisionEvidence && result.decisionEvidence.status !== 'allow' && permission !== 'denied')) return false;
      if (commitDigest !== null) {
        const commit = readback(result, actionDigest, observedAt);
        if (!commit || commit.digest !== commitDigest || !sameWindow(freshness, commitWindow(commit))) return false;
      }
    }
    const expected = assemble({
      actionDigest, stageId, permission, target: { ...target },
      freshness: { beforeAt, afterAt, beforeEvidenceDigest, afterEvidenceDigest },
      receipt: { physicalDispatches, observedAt, outcome, dispatchStale, writeUnknown, commitDigest },
    });
    return expected.digest === value.digest && expected.actionId === value.actionId && expected.status === value.status &&
      expected.freshness.stale === f.stale && expected.receipt.accepted === r.accepted &&
      sameClaim(expected.precondition, value.precondition as ActionEvidenceClaim) &&
      sameClaim(expected.postcondition, value.postcondition as ActionEvidenceClaim);
  } catch { return false; }
}

function sameClaim(a: ActionEvidenceClaim, b: ActionEvidenceClaim): boolean {
  return a.status === b.status && a.observedAt === b.observedAt && a.evidenceDigest === b.evidenceDigest;
}

