// Runtime adapter for Evidence-Bound Transactional Commit Contracts.
// Default-off: the adapter is constructed only when a ledger is injected.
import type { ExecOutcome, RuntimePolicyAction } from './runtime.types';
import { buildRuntimeActionIdentity } from './runtimeActionIdentity';
import { safeCount } from '../dialects/numbers';
import {
  type CommitActionIdentity,
  type CommitContractInput,
  type CommitContractLedgerPort,
  type CommitContractRegistryPort,
  type CommitObservationSet,
  type CommitReasonCode,
  type CommitReceipt,
  type CommitStateObserverPort,
  type CommitStateObservation,
} from './commitContracts';

export interface CommitContractRuntimeOptions {
  ledger: CommitContractLedgerPort;
  registry?: CommitContractRegistryPort;
  observer?: CommitStateObserverPort;
  sessionDigest: string;
  now: () => number;
  snapshotDhash: () => string | null;
}

export interface CommitContractPrepareResult {
  allowed: boolean;
  reasonCode?: CommitReasonCode;
  receipt?: CommitReceipt;
}

interface ActiveCommit {
  commitId: string;
  contract: CommitContractInput;
  contractDigest: string;
  action: CommitActionIdentity;
  markedDispatches: number;
  dispatchAttempts: number;
  oldestPreconditionAt: number;
  lastClock: number;
  clockFault: boolean;
}

export class CommitContractRejection extends Error {
  readonly reasonCode: CommitReasonCode;
  readonly receipt?: CommitReceipt;
  constructor(reasonCode: CommitReasonCode, receipt?: CommitReceipt) {
    super(`commit-contract:${reasonCode}`);
    this.name = 'CommitContractRejection';
    this.reasonCode = reasonCode;
    if (receipt !== undefined) this.receipt = receipt;
  }
}

function unavailableObservations(contract: CommitContractInput, action: CommitActionIdentity, now: number): CommitObservationSet {
  const observations: CommitStateObservation[] = contract.readbackChannels.map(channel => ({
    channel,
    surface: action.surface,
    sessionDigest: action.sessionDigest,
    revision: '',
    stateDigest: '',
    observedAt: now,
    available: false,
    evidenceRefs: [],
  }));
  return { sessionDigest: action.sessionDigest, surface: action.surface, observations };
}

function withCommitNote(result: ExecOutcome, receipt: CommitReceipt): ExecOutcome {
  const note = `commit-contract:${receipt.status}:${receipt.reasonCode}`;
  return {
    ...result,
    outcome: receipt.status === 'verified' || result.outcome !== 'progress' ? result.outcome : 'error',
    note: result.note ? `${result.note}；${note}`.slice(0, 1_000) : note,
    commitEvidence: receipt,
  };
}

export class CommitContractRuntime {
  private readonly options: CommitContractRuntimeOptions;
  private active: ActiveCommit | null = null;
  private resolved = false;
  private dispatchAttempted = false;
  private preparing = false;
  private settling = false;

  constructor(options: CommitContractRuntimeOptions) {
    this.options = options;
  }

  get covered(): boolean {
    return this.active !== null;
  }

  private clock(): number | null {
    try {
      const at = this.options.now();
      return safeCount(at) ? at : null;
    } catch { return null; }
  }

  reset(): void {
    this.active = null;
    this.resolved = false;
    this.dispatchAttempted = false;
    this.preparing = false;
    this.settling = false;
  }

  async prepare(action: RuntimePolicyAction, surface: string | null): Promise<CommitContractPrepareResult> {
    if (this.preparing || this.settling) throw new CommitContractRejection('invalid-transition');
    if (this.active !== null) {
      this.assertDispatchFresh();
      this.assertDispatchBudget();
      return { allowed: true };
    }
    if (this.resolved) return { allowed: true };
    this.preparing = true;
    try {
      const identity = buildRuntimeActionIdentity(action, surface, this.options.sessionDigest);
      const now = this.clock();
      if (now === null) throw new CommitContractRejection('invalid-observation');
      if (this.options.registry === undefined || this.options.observer === undefined) {
        throw new CommitContractRejection('invalid-contract');
      }
      const registry = this.options.registry;
      const observer = this.options.observer;
      let contract: CommitContractInput | null;
      try {
        contract = registry.resolve({
          action: identity,
          snapshotDhash: this.options.snapshotDhash(),
          now,
        });
      } catch {
        throw new CommitContractRejection('invalid-contract');
      }
      if (contract === null) {
        try { this.options.ledger.recordUncovered(); } catch { throw new CommitContractRejection('invalid-contract'); }
        this.resolved = true;
        return { allowed: true };
      }
      let registered: ReturnType<CommitContractLedgerPort['register']>;
      try {
        // Keep the dispatch limits independent of later edits by the host.
        contract = structuredClone(contract);
        registered = this.options.ledger.register(contract);
      } catch {
        throw new CommitContractRejection('invalid-contract');
      }
      if (!registered.ok || registered.digest === undefined) {
        throw new CommitContractRejection(registered.reason ?? 'invalid-contract');
      }
      let observations: CommitObservationSet;
      try {
        observations = await observer.observe({
          contractDigest: registered.digest,
          phase: 'precondition',
          action: identity,
          snapshotDhash: this.options.snapshotDhash(),
          now,
        });
      } catch {
        throw new CommitContractRejection('invalid-observation');
      }
      const preparedAt = this.clock();
      if (preparedAt === null || preparedAt < now) throw new CommitContractRejection('precondition-stale');
      let preparation;
      try {
        preparation = this.options.ledger.prepare({
          contractId: contract.id,
          action: identity,
          observations,
          now: preparedAt,
        });
      } catch {
        throw new CommitContractRejection('invalid-observation');
      }
      if (!preparation.allowed || preparation.commitId === null) {
        throw new CommitContractRejection(preparation.reasonCode ?? 'invalid-contract', preparation.receipt);
      }
      this.active = {
        commitId: preparation.commitId,
        contract,
        contractDigest: registered.digest,
        action: identity,
        markedDispatches: 0,
        dispatchAttempts: 0,
        oldestPreconditionAt: observations.observations.reduce(
          (oldest, row) => row.available ? Math.min(oldest, row.observedAt) : oldest, preparedAt,
        ),
        lastClock: preparedAt,
        clockFault: false,
      };
      this.dispatchAttempted = false;
      return { allowed: true };
    } finally {
      this.preparing = false;
    }
  }

  /** Revalidate after any asynchronous host gate or time spent on the input queue. */
  assertDispatchFresh(): void {
    const active = this.active;
    if (!active) return;
    const now = this.clock();
    if (now === null || now < active.lastClock) active.clockFault = true;
    else active.lastClock = now;
    if (active.clockFault || now === null || now >= active.contract.expiresAt ||
        now - active.oldestPreconditionAt > active.contract.maxPreconditionAgeMs) {
      // A queue veto is known to precede physical input.
      this.dispatchAttempted = false;
      throw new CommitContractRejection(now !== null && now >= active.contract.expiresAt
        ? 'contract-expired' : 'precondition-stale');
    }
  }

  private assertDispatchBudget(): void {
    if (this.active && this.active.dispatchAttempts >= this.active.contract.maxPhysicalDispatches) {
      throw new CommitContractRejection('dispatch-limit-exceeded');
    }
  }

  markDispatchAttempted(): void {
    this.assertDispatchFresh();
    this.assertDispatchBudget();
    // An uncertain call cannot safely return its slot to a retry.
    if (this.active) this.active.dispatchAttempts++;
    this.dispatchAttempted = true;
  }

  markDispatched(): void {
    if (this.active === null) return;
    try {
      const now = this.clock();
      if (now === null || now < this.active.lastClock) this.active.clockFault = true;
      else this.active.lastClock = now;
      const result = this.options.ledger.markDispatched({
        commitId: this.active.commitId,
        at: this.active.lastClock,
      });
      if (result.ok) this.active.markedDispatches++;
      else this.active.clockFault = true;
    } catch {
      this.active.clockFault = true;
    }
  }

  async settle(result: ExecOutcome, physicalDispatches: number): Promise<ExecOutcome> {
    const active = this.active;
    if (active === null) {
      this.resolved = false;
      this.dispatchAttempted = false;
      return result;
    }
    if (this.settling) return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:invalid-transition`.trim().slice(0, 1_000) };
    this.settling = true;
    try {
      if (physicalDispatches > active.markedDispatches) this.markDispatched();
      const requestedAt = this.clock();
      if (requestedAt === null || requestedAt < active.lastClock) active.clockFault = true;
      const now = Math.max(requestedAt ?? 0, active.lastClock);
      if (active.markedDispatches === 0 && physicalDispatches === 0 && !(this.dispatchAttempted && result.outcome === 'error')) {
        try {
          const receipt = this.options.ledger.abort({ commitId: active.commitId, now });
          if (receipt !== null) return withCommitNote({ ...result, physicalDispatches: 0 }, receipt);
        } catch { /* fall through to fail-closed outcome */ }
        return { ...result, outcome: 'error', physicalDispatches: 0, note: `${result.note ?? ''}；commit-contract:abort-failed`.trim().slice(0, 1_000) };
      }
      let observations: CommitObservationSet;
      try {
        const observer = this.options.observer;
        if (observer === undefined || active.clockFault || now >= active.contract.expiresAt) {
          throw new Error('commit observer unavailable');
        }
        observations = await observer.observe({
          contractDigest: active.contractDigest,
          commitId: active.commitId,
          phase: 'readback',
          action: active.action,
          snapshotDhash: this.options.snapshotDhash(),
          physicalDispatches: physicalDispatches > 0 ? physicalDispatches : null,
          now,
        });
      } catch {
        observations = unavailableObservations(active.contract, active.action, now);
      }
      try {
        const returnedAt = this.clock();
        // Never validate a delayed reply against the request timestamp. A
        // faulty clock cannot establish age, but dispatch still happened.
        if (returnedAt === null || returnedAt < now) {
          observations = unavailableObservations(active.contract, active.action, now);
        }
        const receipt = this.options.ledger.settle({
          commitId: active.commitId,
          observations,
          executorOutcome: result.outcome,
          physicalDispatches: physicalDispatches > 0 ? physicalDispatches : null,
          now: Math.max(now, returnedAt ?? 0),
        });
        if (receipt === null) return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:settle-failed`.trim().slice(0, 1_000) };
        return withCommitNote({ ...result, ...(physicalDispatches > 0 ? { physicalDispatches } : {}) }, receipt);
      } catch {
        return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:settle-failed`.trim().slice(0, 1_000) };
      }
    } finally {
      this.active = null;
      this.resolved = false;
      this.dispatchAttempted = false;
      this.settling = false;
    }
  }
}
