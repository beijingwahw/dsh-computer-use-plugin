// Runtime adapter for Evidence-Bound Decision-Sufficient State.
// Default-off: constructed per world-changing action only when a ledger is injected.
import type { ExecOutcome, RuntimePolicyAction } from './runtime.types';
import { buildRuntimeActionIdentity, digestOf, textDigestOf } from './runtimeActionIdentity';
import type { EvidenceGraph } from '../evidenceGraph';
import type { EvidenceGraphSnapshotData } from './evidenceGraphProjection';
import {
  type DecisionActionProfileInput,
  type DecisionActionRegistryPort,
  type DecisionReasonCode,
  type DecisionStateData,
  type DecisionStateLedgerPort,
  type DecisionStateSourcePort,
  type DecisionVerdict,
} from './decisionState';

export interface DecisionStateRuntimeOptions {
  ledger: DecisionStateLedgerPort;
  source?: DecisionStateSourcePort;
  registry?: DecisionActionRegistryPort;
  evidenceGraph?: EvidenceGraph;
  sessionId: string;
  now: () => number;
  snapshotDhash: () => string | null;
}

export class DecisionStateRejection extends Error {
  readonly verdict: DecisionVerdict;
  constructor(verdict: DecisionVerdict) {
    super(`decision-state:${verdict.status}:${verdict.reasonCodes.join(',')}`);
    this.name = 'DecisionStateRejection';
    this.verdict = verdict;
  }
}

const WORLD_ACTION_KINDS = new Set([
  'click', 'type', 'scroll', 'hotkey', 'drag', 'hold_key', 'hold_mouse',
  'release_hold', 'release_all_holds', 'switch_window', 'macro', 'recall_skill', 'mcp_invoke', 'cli_invoke',
]);

export function isDecisionStateWorldAction(action: RuntimePolicyAction): boolean {
  return WORLD_ACTION_KINDS.has(String(action?.kind));
}

function withDecisionNote(result: ExecOutcome, verdict: DecisionVerdict, lifecycle?: string): ExecOutcome {
  const suffix = lifecycle === undefined ? verdict.status : `${verdict.status}:${lifecycle}`;
  const note = `decision-state:${suffix}:${verdict.reasonCodes.join(',')}`;
  return {
    ...result,
    ...(lifecycle !== undefined && lifecycle !== 'dispatched' && result.outcome === 'progress'
      ? { outcome: 'error' as const }
      : {}),
    note: result.note ? `${result.note}；${note}`.slice(0, 1_000) : note,
    decisionEvidence: verdict,
  };
}

export class DecisionStateRuntime {
  private readonly options: DecisionStateRuntimeOptions;
  private active: DecisionVerdict | null = null;
  private dispatchAttempted = false;
  private boundaryMarked = false;
  private boundaryMissed = false;
  private preparing = false;
  private settling = false;

  constructor(options: DecisionStateRuntimeOptions) {
    this.options = options;
  }

  reset(): void {
    this.active = null;
    this.dispatchAttempted = false;
    this.boundaryMarked = false;
    this.boundaryMissed = false;
    this.preparing = false;
    this.settling = false;
  }

  async prepare(action: RuntimePolicyAction, surface: string | null): Promise<DecisionVerdict> {
    if (this.active !== null) return this.active;
    if (this.preparing || this.settling) throw new DecisionStateRejection(this.unavailableVerdict('invalid-candidate'));
    this.preparing = true;
    try {
      const now = this.options.now();
      const sessionDigest = textDigestOf(this.options.sessionId);
      const identity = buildRuntimeActionIdentity(action, surface, sessionDigest);
      if (this.options.source === undefined || this.options.evidenceGraph === undefined) {
        throw new DecisionStateRejection(this.unavailableVerdict('state-unavailable'));
      }
      let state: DecisionStateData;
      try {
        state = await this.options.source.snapshot({ sessionId: this.options.sessionId, surface, now });
      } catch {
        throw new DecisionStateRejection(this.unavailableVerdict('state-unavailable'));
      }
      let graph: EvidenceGraphSnapshotData;
      try {
        graph = this.options.evidenceGraph.snapshot();
      } catch {
        throw new DecisionStateRejection(this.unavailableVerdict('state-unavailable'));
      }
      let folded: ReturnType<DecisionStateLedgerPort['fold']>;
      try {
        folded = this.options.ledger.fold({ state, evidenceGraph: graph, asOf: now });
      } catch {
        throw new DecisionStateRejection(this.unavailableVerdict('state-unavailable'));
      }
      if (folded === null) throw new DecisionStateRejection(this.unavailableVerdict('state-unavailable'));
      if (this.options.registry === undefined) throw new DecisionStateRejection(this.unavailableVerdict('action-profile-missing'));
      let profile: DecisionActionProfileInput | null;
      try {
        profile = await this.options.registry.resolve({
          action: identity,
          snapshotDhash: this.options.snapshotDhash(),
          now,
        });
      } catch {
        throw new DecisionStateRejection(this.unavailableVerdict('action-profile-missing'));
      }
      if (profile === null) throw new DecisionStateRejection(this.unavailableVerdict('action-profile-missing'));
      let verdict: DecisionVerdict;
      try {
        verdict = this.options.ledger.evaluate({ action: identity, profile, now });
      } catch {
        throw new DecisionStateRejection(this.unavailableVerdict('invalid-action-profile'));
      }
      if (verdict.status !== 'allow') throw new DecisionStateRejection(verdict);
      this.active = verdict;
      this.dispatchAttempted = false;
      this.boundaryMarked = false;
      this.boundaryMissed = false;
      return verdict;
    } finally {
      this.preparing = false;
    }
  }

  markDispatchAttempted(): void {
    this.dispatchAttempted = true;
  }

  markDispatched(): void {
    if (this.active !== null) this.boundaryMarked = true;
  }

  markNotDispatched(): void {
    if (this.active !== null) this.boundaryMissed = true;
  }

  async settle(result: ExecOutcome, physicalDispatches: number): Promise<ExecOutcome> {
    const verdict = this.active;
    if (verdict === null) return result;
    if (this.settling) return { ...result, outcome: 'error', note: `${result.note ?? ''}；decision-state:invalid-transition`.trim().slice(0, 1_000), decisionEvidence: verdict };
    this.settling = true;
    try {
      const now = this.options.now();
      let lifecycle: string;
      if (this.boundaryMarked || physicalDispatches > 0) {
        const receipt = this.options.ledger.recordDispatched({
          decisionId: verdict.decisionId,
          physicalDispatches: physicalDispatches > 0 ? physicalDispatches : null,
          at: now,
        });
        if (receipt === null) throw new Error('decision receipt transition failed');
        lifecycle = receipt.lifecycle;
      } else if (this.dispatchAttempted && result.outcome === 'error' && !this.boundaryMissed) {
        const receipt = this.options.ledger.recordDispatched({ decisionId: verdict.decisionId, physicalDispatches: null, at: now });
        if (receipt === null) throw new Error('decision receipt transition failed');
        lifecycle = receipt.lifecycle;
      } else {
        const receipt = this.options.ledger.abort({ decisionId: verdict.decisionId, at: now });
        if (receipt === null) throw new Error('decision abort transition failed');
        lifecycle = receipt.lifecycle;
      }
      return withDecisionNote({ ...result, ...(physicalDispatches > 0 ? { physicalDispatches } : {}) }, verdict, lifecycle);
    } catch {
      return { ...result, outcome: 'error', note: `${result.note ?? ''}；decision-state:settle-failed`.trim().slice(0, 1_000), decisionEvidence: verdict };
    } finally {
      this.active = null;
      this.dispatchAttempted = false;
      this.boundaryMarked = false;
      this.boundaryMissed = false;
      this.settling = false;
    }
  }

  private unavailableVerdict(reasonCode: DecisionReasonCode): DecisionVerdict {
    const stateDigest = digestOf({ state: 'unavailable' });
    const policyDigest = digestOf({ policy: 'unavailable' });
    const base = {
      version: 1 as const,
      decisionId: `decision-${stateDigest}-1`,
      status: 'deny' as const,
      reasonCodes: [reasonCode],
      actionDigest: digestOf({ action: 'invalid' }),
      stateDigest,
      policyDigest,
      resourceDigests: [],
      evidenceRefs: [],
      cumulativeMagnitude: 0,
      createdAt: this.options.now(),
      expiresAt: this.options.now(),
    };
    return { ...base, digest: digestOf(base) };
  }
}
