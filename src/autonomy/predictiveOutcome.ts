// Frontier predictive outcome reconciliation: bounded, deterministic calibration.
// Predictions remain forecasts; this ledger never creates facts or completion evidence.
import { textDigest as digest } from '../contentDigest';
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical';
import { quantizedScreenTypeOf } from './counterfactualUtil';
import type { PredictivePlannerResult } from './predictivePlanner';

export type PredictiveOutcomeStatus =
  | 'pending'
  | 'matched'
  | 'mismatched'
  | 'not-dispatched'
  | 'unobserved'
  | 'invalid-observation';

export interface PredictiveOutcomeRecord {
  id: string;
  predictionNodeId: string | null;
  observationNodeId: string | null;
  actionDigest: string;
  sourceTypeDigest: string;
  expectedTypeDigest: string;
  actualTypeDigest: string | null;
  sessionDigest: string;
  surfaceDigest: string | null;
  probability: number;
  modelEvidence: number;
  conflicts: number;
  physicalDispatches: number;
  status: PredictiveOutcomeStatus;
  brierScore: number | null;
  armedAt: number;
  settledAt: number | null;
  latencyMs: number | null;
}

export interface PredictiveOutcomeArmInput {
  actionSignature: string;
  sourceType: string;
  expectedType: string;
  probability: number;
  modelEvidence?: number;
  conflicts?: number;
  physicalDispatches?: number | null;
  predictionNodeId?: string | null;
  sessionId?: string;
  surface?: string | null;
  at?: number;
}

export interface PredictiveOutcomeSettleInput {
  actualDhash?: string | null;
  observationNodeId?: string | null;
  at?: number;
}

export interface PredictiveOutcomeBin {
  from: number;
  to: number;
  count: number;
  meanProbability: number | null;
  observedRate: number | null;
}

export interface PredictiveOutcomeSummary {
  version: 1;
  secretSafe: true;
  totalRecords: number;
  pending: number;
  evictedRecords: number;
  byStatus: Record<PredictiveOutcomeStatus, number>;
  observed: number;
  matchRate: number | null;
  meanBrierScore: number | null;
  bins: PredictiveOutcomeBin[];
  recent: PredictiveOutcomeRecord[];
  digest: string;
}

export interface PredictiveOutcomeSnapshot {
  version: 1;
  records: PredictiveOutcomeRecord[];
  pending: PredictiveOutcomeRecord | null;
  evictedRecords: number;
}

export type PredictiveCalibrationFeedbackReason =
  | 'insufficient-observations'
  | 'calibrated'
  | 'mixed'
  | 'degraded';

export interface PredictiveCalibrationFeedback {
  version: 1;
  secretSafe: true;
  observed: number;
  matchRate: number | null;
  meanBrierScore: number | null;
  reliability: number;
  applied: boolean;
  reason: PredictiveCalibrationFeedbackReason;
}

export interface PredictiveOutcomePort {
  reset(): void;
  arm(input: PredictiveOutcomeArmInput): PredictiveOutcomeRecord | null;
  settle(input: PredictiveOutcomeSettleInput): PredictiveOutcomeRecord | null;
  finish(at?: number): PredictiveOutcomeRecord | null;
  snapshot(): PredictiveOutcomeSnapshot;
  summary(): PredictiveOutcomeSummary;
}

const PREDICTIVE_OUTCOME_MAX_RECORDS = 256;
const PREDICTIVE_OUTCOME_RECENT_LIMIT = 16;
const STATUSES: readonly PredictiveOutcomeStatus[] = [
  'pending', 'matched', 'mismatched', 'not-dispatched', 'unobserved', 'invalid-observation',
];
const BIN_EDGES = [0, 0.2, 0.4, 0.6, 0.8, 1] as const;

interface PendingOutcome {
  id: string;
  predictionNodeId: string | null;
  actionDigest: string;
  sourceTypeDigest: string;
  expectedType: string;
  expectedTypeDigest: string;
  sessionDigest: string;
  surfaceDigest: string | null;
  probability: number;
  modelEvidence: number;
  conflicts: number;
  physicalDispatches: number;
  armedAt: number;
}

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function finiteAt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function clamp01(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function boundedNumber(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;
}

function boundedInt(value: unknown, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;
}

function nullableDigest(value: string | null): string | null {
  return value === null ? null : digest(value);
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function copyRecord(record: PredictiveOutcomeRecord): PredictiveOutcomeRecord {
  return { ...record };
}

/** Derive a conservative, secret-safe reliability signal from observed outcomes. */
export function derivePredictiveCalibrationFeedback(
  summary: PredictiveOutcomeSummary | null | undefined,
): PredictiveCalibrationFeedback {
  const neutral: PredictiveCalibrationFeedback = {
    version: 1,
    secretSafe: true,
    observed: 0,
    matchRate: null,
    meanBrierScore: null,
    reliability: 1,
    applied: false,
    reason: 'insufficient-observations',
  };
  try {
    if (!isRecord(summary) || summary.version !== 1 || summary.secretSafe !== true) return neutral;
    const observed = summary.observed;
    if (!Number.isSafeInteger(observed) || observed < 4) return { ...neutral, observed: Math.max(0, Number.isSafeInteger(observed) ? observed : 0) };
    const matchRate = summary.matchRate;
    const meanBrierScore = summary.meanBrierScore;
    if (typeof matchRate !== 'number' || !Number.isFinite(matchRate) || matchRate < 0 || matchRate > 1 ||
        typeof meanBrierScore !== 'number' || !Number.isFinite(meanBrierScore) || meanBrierScore < 0 || meanBrierScore > 1) {
      return { ...neutral, observed };
    }
    const rawReliability = clamp01(matchRate * (1 - meanBrierScore));
    const confidence = observed / (observed + 4);
    const reliability = round6(clamp01(1 - confidence * (1 - rawReliability)));
    const reason: PredictiveCalibrationFeedbackReason = rawReliability >= 0.75
      ? 'calibrated'
      : rawReliability >= 0.4
        ? 'mixed'
        : 'degraded';
    return {
      version: 1,
      secretSafe: true,
      observed,
      matchRate: round6(matchRate),
      meanBrierScore: round6(meanBrierScore),
      reliability,
      applied: true,
      reason,
    };
  } catch {
    return neutral;
  }
}

function publicPending(record: PendingOutcome): PredictiveOutcomeRecord {
  return {
    id: record.id,
    predictionNodeId: record.predictionNodeId,
    observationNodeId: null,
    actionDigest: record.actionDigest,
    sourceTypeDigest: record.sourceTypeDigest,
    expectedTypeDigest: record.expectedTypeDigest,
    actualTypeDigest: null,
    sessionDigest: record.sessionDigest,
    surfaceDigest: record.surfaceDigest,
    probability: record.probability,
    modelEvidence: record.modelEvidence,
    conflicts: record.conflicts,
    physicalDispatches: record.physicalDispatches,
    status: 'pending',
    brierScore: null,
    armedAt: record.armedAt,
    settledAt: null,
    latencyMs: null,
  };
}

function validNodeId(value: unknown): value is string {
  return typeof value === 'string' && /^ev:[1-9]\d*$/.test(value);
}

function cleanType(value: unknown): string {
  return quantizedScreenTypeOf(clip(value, 128));
}

export interface PredictiveOutcomeProjectionContext {
  sessionId?: string;
  surface?: string | null;
  predictionNodeId?: string | null;
  at?: number;
}

/** Project only the first model-backed step of the chosen planner path. */
export function projectPredictiveOutcomeArm(
  plan: PredictivePlannerResult | null | undefined,
  snapshot: { dhash?: string | null } | null | undefined,
  context: PredictiveOutcomeProjectionContext = {},
): PredictiveOutcomeArmInput | null {
  try {
    if (!plan || !snapshot || !Array.isArray(plan.path) || plan.path.length === 0) return null;
    const step = plan.path[0];
    if (!step || step.modelBacked !== true || step.action !== plan.chosen) return null;
    const sourceType = cleanType(snapshot.dhash);
    const expectedType = cleanType(step.toType);
    const actionSignature = clip(plan.chosenSignature, 512) || clip(step.signature, 512);
    if (sourceType === '' || expectedType === '' || actionSignature === '') return null;
    if (typeof step.probability !== 'number' || !Number.isFinite(step.probability)) return null;
    return {
      actionSignature,
      sourceType,
      expectedType,
      probability: clamp01(step.probability),
      modelEvidence: boundedNumber(step.modelEvidence, 1_000_000),
      conflicts: boundedInt(step.conflicts, 64),
      predictionNodeId: validNodeId(context.predictionNodeId) ? context.predictionNodeId : null,
      sessionId: clip(context.sessionId, 128) || '_anon',
      surface: clip(context.surface, 256) || null,
      at: finiteAt(context.at, 0),
    };
  } catch {
    return null;
  }
}

export class PredictiveOutcomeLedger implements PredictiveOutcomePort {
  private readonly maxRecords: number;
  private readonly now: () => number;
  private records: PredictiveOutcomeRecord[] = [];
  private pending: PendingOutcome | null = null;
  private nextId = 1;
  private evictedRecords = 0;

  constructor(options: { maxRecords?: number; now?: () => number } = {}) {
    this.maxRecords = typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords)
      ? Math.min(PREDICTIVE_OUTCOME_MAX_RECORDS, Math.max(1, Math.floor(options.maxRecords)))
      : PREDICTIVE_OUTCOME_MAX_RECORDS;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
  }

  reset(): void {
    this.records = [];
    this.pending = null;
    this.nextId = 1;
    this.evictedRecords = 0;
  }

  arm(input: PredictiveOutcomeArmInput): PredictiveOutcomeRecord | null {
    try {
      if (!isRecord(input)) return null;
      const actionSignature = clip(input.actionSignature, 512);
      const sourceType = cleanType(input.sourceType);
      const expectedType = cleanType(input.expectedType);
      if (actionSignature === '' || sourceType === '' || expectedType === '') return null;
      if (typeof input.probability !== 'number' || !Number.isFinite(input.probability)) return null;
      const at = finiteAt(input.at, this.now());
      if (this.pending !== null) this.closePending('unobserved', at, null, null);
      const physicalDispatches = boundedInt(input.physicalDispatches, 1_000_000);
      const base = {
        id: `po:${this.nextId++}`,
        predictionNodeId: validNodeId(input.predictionNodeId) ? input.predictionNodeId : null,
        actionDigest: digest(actionSignature),
        sourceTypeDigest: digest(sourceType),
        expectedTypeDigest: digest(expectedType),
        sessionDigest: digest(clip(input.sessionId, 128) || '_anon'),
        surfaceDigest: nullableDigest(clip(input.surface, 256) || null),
        probability: clamp01(input.probability),
        modelEvidence: boundedNumber(input.modelEvidence, 1_000_000),
        conflicts: boundedInt(input.conflicts, 64),
        physicalDispatches,
        armedAt: at,
      };
      if (physicalDispatches <= 0) {
        return this.push({
          ...base,
          observationNodeId: null,
          actualTypeDigest: null,
          status: 'not-dispatched',
          brierScore: null,
          settledAt: at,
          latencyMs: 0,
        });
      }
      this.pending = { ...base, expectedType };
      return copyRecord(publicPending(this.pending));
    } catch {
      return null;
    }
  }

  settle(input: PredictiveOutcomeSettleInput): PredictiveOutcomeRecord | null {
    try {
      if (!isRecord(input) || this.pending === null) return null;
      const at = finiteAt(input.at, this.now());
      const actualType = cleanType(input.actualDhash);
      if (actualType === '') return this.closePending('invalid-observation', at, null, null);
      const matched = actualType === this.pending.expectedType;
      return this.closePending(
        matched ? 'matched' : 'mismatched',
        at,
        actualType,
        validNodeId(input.observationNodeId) ? input.observationNodeId : null,
      );
    } catch {
      return null;
    }
  }

  finish(at?: number): PredictiveOutcomeRecord | null {
    try {
      if (this.pending === null) return null;
      return this.closePending('unobserved', finiteAt(at, this.now()), null, null);
    } catch {
      return null;
    }
  }

  snapshot(): PredictiveOutcomeSnapshot {
    return {
      version: 1,
      records: this.records.map(copyRecord),
      pending: this.pending === null ? null : copyRecord(publicPending(this.pending)),
      evictedRecords: this.evictedRecords,
    };
  }

  summary(): PredictiveOutcomeSummary {
    const all = this.pending === null
      ? [...this.records]
      : [...this.records, publicPending(this.pending)];
    const byStatus = Object.fromEntries(STATUSES.map(status => [status, 0])) as Record<PredictiveOutcomeStatus, number>;
    for (const record of all) byStatus[record.status]++;
    const observed = all.filter(record => record.status === 'matched' || record.status === 'mismatched');
    const matched = observed.filter(record => record.status === 'matched');
    const brierValues = observed.map(record => record.brierScore).filter((value): value is number => value !== null);
    const bins: PredictiveOutcomeBin[] = [];
    for (let index = 0; index < BIN_EDGES.length - 1; index++) {
      const from = BIN_EDGES[index] as number;
      const to = BIN_EDGES[index + 1] as number;
      const rows = observed.filter(record => {
        const bin = Math.min(BIN_EDGES.length - 2, Math.floor(record.probability * (BIN_EDGES.length - 1)));
        return bin === index;
      });
      const hits = rows.filter(record => record.status === 'matched').length;
      bins.push({
        from,
        to,
        count: rows.length,
        meanProbability: rows.length === 0 ? null : round6(rows.reduce((sum, row) => sum + row.probability, 0) / rows.length),
        observedRate: rows.length === 0 ? null : round6(hits / rows.length),
      });
    }
    const summary: Omit<PredictiveOutcomeSummary, 'digest'> = {
      version: 1,
      secretSafe: true,
      totalRecords: all.length,
      pending: this.pending === null ? 0 : 1,
      evictedRecords: this.evictedRecords,
      byStatus,
      observed: observed.length,
      matchRate: observed.length === 0 ? null : round6(matched.length / observed.length),
      meanBrierScore: brierValues.length === 0
        ? null
        : round6(brierValues.reduce((sum, value) => sum + value, 0) / brierValues.length),
      bins,
      recent: all.slice(-PREDICTIVE_OUTCOME_RECENT_LIMIT).map(copyRecord),
    };
    return {
      ...summary,
      digest: createHash('sha256').update(canonicalJson(summary), 'utf8').digest('hex'),
    };
  }

  private closePending(
    status: Exclude<PredictiveOutcomeStatus, 'pending'>,
    at: number,
    actualType: string | null,
    observationNodeId: string | null,
  ): PredictiveOutcomeRecord | null {
    if (this.pending === null) return null;
    const pending = this.pending;
    this.pending = null;
    const matched = status === 'matched';
    const brierScore = status === 'matched' || status === 'mismatched'
      ? round6((pending.probability - (matched ? 1 : 0)) ** 2)
      : null;
    return this.push({
      id: pending.id,
      predictionNodeId: pending.predictionNodeId,
      observationNodeId,
      actionDigest: pending.actionDigest,
      sourceTypeDigest: pending.sourceTypeDigest,
      expectedTypeDigest: pending.expectedTypeDigest,
      actualTypeDigest: nullableDigest(actualType),
      sessionDigest: pending.sessionDigest,
      surfaceDigest: pending.surfaceDigest,
      probability: pending.probability,
      modelEvidence: pending.modelEvidence,
      conflicts: pending.conflicts,
      physicalDispatches: pending.physicalDispatches,
      status,
      brierScore,
      armedAt: pending.armedAt,
      settledAt: at,
      latencyMs: Math.max(0, at - pending.armedAt),
    });
  }

  private push(record: PredictiveOutcomeRecord): PredictiveOutcomeRecord {
    this.records.push(record);
    while (this.records.length > this.maxRecords) {
      this.records.shift();
      this.evictedRecords++;
    }
    return copyRecord(record);
  }
}
