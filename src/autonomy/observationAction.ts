// Frontier observation-action ledger: bounded, deterministic, secret-safe causality.
// It records observation cost and frame novelty without judging task success.
import { canonicalDigest as snapshotDigest } from '../contentDigest';
import { positiveLimit as boundedInt } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import type { PolicyAction, StepOutcome } from './policyEngine';

const OBSERVATION_ACTION_KINDS = ['scroll', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window'] as const;
export type ObservationActionKind = (typeof OBSERVATION_ACTION_KINDS)[number];
export type ObservationEvidenceGain = 'new-frame' | 'changed-frame' | 'unchanged' | 'unknown';
export type ObservationEvidenceDomain = 'full-screen' | 'roi';
export type WindowHandoff = 'verified' | 'mismatch' | 'unavailable' | null;

/** Secret-safe evidence sidecar; raw window ids, titles and payloads never enter this object. */
export interface ObservationActionEvidence {
  domain: ObservationEvidenceDomain;
  observationDigest?: string | null;
  beforeWindowDigest?: string | null;
  afterWindowDigest?: string | null;
  handoff?: WindowHandoff;
}

export interface ObservationActionInput {
  action: Pick<PolicyAction, 'kind' | 'target' | 'payload'>;
  outcome: StepOutcome;
  snapshotDhash: string | null;
  at: number;
  physicalDispatches?: number | null;
  observationEvidence?: ObservationActionEvidence;
}

export interface ObservationActionRecord {
  seq: number;
  kind: ObservationActionKind;
  actionDigest: string;
  outcome: StepOutcome;
  evidenceGain: ObservationEvidenceGain;
  beforeDigest: string | null;
  afterDigest: string | null;
  costMs: number;
  physicalDispatches: number | null;
  at: number;
  observationEvidence?: ObservationActionEvidence;
}

export interface ObservationActionSummary {
  version: 2;
  secretSafe: true;
  total: number;
  retained: number;
  evicted: number;
  byKind: Record<ObservationActionKind, number>;
  byEvidenceGain: Record<ObservationEvidenceGain, number>;
  totalCostMs: number;
  totalPhysicalDispatches: number;
  unknownPhysicalDispatches: number;
}

export interface ObservationActionSnapshot extends ObservationActionSummary {
  records: ObservationActionRecord[];
  baseline: { at: number | null; dhash: string | null };
  frames: string[];
  observationBaseline: string | null;
  observations: string[];
  digest: string;
}

export interface ObservationActionImportResult {
  ok: boolean;
  reason?: 'invalid-snapshot';
}

export interface ObservationActionPort {
  record(input: ObservationActionInput): boolean;
  snapshot(): ObservationActionSnapshot;
  importSnapshot(snapshot: unknown): ObservationActionImportResult;
  reset(): void;
}

export interface ObservationActionLedgerOptions {
  maxRecords?: number;
  maxFrames?: number;
}

const DEFAULT_MAX_RECORDS = 256;
const DEFAULT_MAX_FRAMES = 512;
const MAX_RECORDS = 4096;
const MAX_FRAMES = 8192;
const OUTCOMES = new Set<StepOutcome>(['progress', 'no_effect', 'regress', 'error']);
const EVIDENCE_GAINS: readonly ObservationEvidenceGain[] = ['new-frame', 'changed-frame', 'unchanged', 'unknown'];

function cleanDhash(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : text.slice(0, 128);
}

function cleanAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function cleanDispatches(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return value === null ? null : undefined;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cleanEvidenceDigest(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^[0-9a-f]{1,128}$/i.test(text) ? text.toLowerCase() : null;
}

function cleanWindowDigest(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(text) ? text : null;
}

function sanitizeObservationEvidence(value: unknown, kind: ObservationActionKind): ObservationActionEvidence | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return null;
  const expectedDomain: ObservationEvidenceDomain | null = kind === 'zoom_inspect'
    ? 'roi'
    : kind === 'switch_window' ? 'full-screen' : null;
  if (expectedDomain === null || value.domain !== expectedDomain) return null;
  const out: ObservationActionEvidence = { domain: expectedDomain };
  if (value.observationDigest !== undefined) {
    const digest = cleanEvidenceDigest(value.observationDigest);
    if (digest === null) return null;
    out.observationDigest = digest;
  }
  if (value.beforeWindowDigest !== undefined) {
    const digest = cleanWindowDigest(value.beforeWindowDigest);
    if (digest === null) return null;
    out.beforeWindowDigest = digest;
  }
  if (value.afterWindowDigest !== undefined) {
    const digest = cleanWindowDigest(value.afterWindowDigest);
    if (digest === null) return null;
    out.afterWindowDigest = digest;
  }
  if (value.handoff !== undefined) {
    if (value.handoff !== null && value.handoff !== 'verified' && value.handoff !== 'mismatch' && value.handoff !== 'unavailable') return null;
    if (expectedDomain === 'roi' && value.handoff !== null) return null;
    out.handoff = value.handoff;
  }
  return out;
}

function actionDigest(kind: ObservationActionKind, target: unknown, payload?: unknown): string {
  const label = isRecord(target) && typeof target.label === 'string'
    ? target.label.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 256)
    : '';
  if (kind === 'zoom_inspect' && isRecord(payload)) {
    const x = typeof payload.x === 'number' && Number.isFinite(payload.x) ? payload.x : null;
    const y = typeof payload.y === 'number' && Number.isFinite(payload.y) ? payload.y : null;
    const halfSize = typeof payload.half_size === 'number' && Number.isFinite(payload.half_size) ? payload.half_size : 0.15;
    const autoDescend = typeof payload.auto_descend === 'boolean' ? payload.auto_descend : true;
    const surface = typeof payload.surface === 'string' ? payload.surface.trim().slice(0, 256) : '';
    return createHash('sha256').update(JSON.stringify({ kind, targetLabel: label, zoom: { x, y, halfSize, autoDescend, surface } }), 'utf8').digest('hex');
  }
  if (kind === 'switch_window' && isRecord(payload) && typeof payload.windowId === 'string') {
    const windowIdDigest = createHash('sha256').update(payload.windowId.trim(), 'utf8').digest('hex');
    return createHash('sha256').update(JSON.stringify({ kind, targetLabel: label, windowIdDigest }), 'utf8').digest('hex');
  }
  return createHash('sha256').update(JSON.stringify({ kind, targetLabel: label }), 'utf8').digest('hex');
}

function emptyKindCounts(): Record<ObservationActionKind, number> {
  return { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 };
}

function emptyGainCounts(): Record<ObservationEvidenceGain, number> {
  return { 'new-frame': 0, 'changed-frame': 0, unchanged: 0, unknown: 0 };
}

function copyRecord(record: ObservationActionRecord): ObservationActionRecord {
  return {
    ...record,
    ...(record.observationEvidence ? { observationEvidence: { ...record.observationEvidence } } : {}),
  };
}

function safeCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function validStoredRecord(value: unknown, version: 1 | 2): value is ObservationActionRecord {
  if (!isRecord(value) || !safeCount(value.seq) || value.seq < 1) return false;
  const allowedKinds: readonly ObservationActionKind[] = version === 1
    ? ['scroll', 'inspect', 'ask_vlm']
    : OBSERVATION_ACTION_KINDS;
  if (!allowedKinds.includes(value.kind as ObservationActionKind)) return false;
  if (!OUTCOMES.has(value.outcome as StepOutcome) || !EVIDENCE_GAINS.includes(value.evidenceGain as ObservationEvidenceGain)) return false;
  if (typeof value.actionDigest !== 'string' || !/^[0-9a-f]{64}$/.test(value.actionDigest)) return false;
  if (value.beforeDigest !== null && (typeof value.beforeDigest !== 'string' || value.beforeDigest.length < 1 || value.beforeDigest.length > 128)) return false;
  if (value.afterDigest !== null && (typeof value.afterDigest !== 'string' || value.afterDigest.length < 1 || value.afterDigest.length > 128)) return false;
  if (typeof value.costMs !== 'number' || !Number.isFinite(value.costMs) || value.costMs < 0) return false;
  if (value.physicalDispatches !== null && !safeCount(value.physicalDispatches)) return false;
  if (typeof value.at !== 'number' || !Number.isFinite(value.at) || value.at < 0) return false;
  if (value.observationEvidence !== undefined) {
    if (version === 1) return false;
    const evidence = sanitizeObservationEvidence(value.observationEvidence, value.kind as ObservationActionKind);
    if (evidence === null) return false;
  }
  return true;
}

function storedKindCounts(value: unknown, version: 1 | 2): Record<ObservationActionKind, number> | null {
  const kinds: readonly ObservationActionKind[] = version === 1
    ? ['scroll', 'inspect', 'ask_vlm']
    : OBSERVATION_ACTION_KINDS;
  if (!isRecord(value) || Object.keys(value).length !== kinds.length) return null;
  const out = emptyKindCounts();
  for (const kind of kinds) {
    if (!safeCount(value[kind])) return null;
    out[kind] = value[kind] as number;
  }
  return out;
}

function storedGainCounts(value: unknown): Record<ObservationEvidenceGain, number> | null {
  if (!isRecord(value) || Object.keys(value).length !== EVIDENCE_GAINS.length) return null;
  const out = emptyGainCounts();
  for (const gain of EVIDENCE_GAINS) {
    if (!safeCount(value[gain])) return null;
    out[gain] = value[gain] as number;
  }
  return out;
}

function isObservationActionKind(kind: unknown): kind is ObservationActionKind {
  return typeof kind === 'string' && (OBSERVATION_ACTION_KINDS as readonly string[]).includes(kind);
}

export class ObservationActionLedger implements ObservationActionPort {
  private readonly maxRecords: number;
  private readonly maxFrames: number;
  private records: ObservationActionRecord[] = [];
  private frames: string[] = [];
  private frameSet = new Set<string>();
  private observations: string[] = [];
  private observationSet = new Set<string>();
  private previousAt: number | null = null;
  private previousDhash: string | null = null;
  private previousObservationDhash: string | null = null;
  private total = 0;
  private evicted = 0;
  private byKind = emptyKindCounts();
  private byEvidenceGain = emptyGainCounts();
  private totalCostMs = 0;
  private totalPhysicalDispatches = 0;
  private unknownPhysicalDispatches = 0;

  constructor(options: ObservationActionLedgerOptions = {}) {
    this.maxRecords = boundedInt(options.maxRecords, DEFAULT_MAX_RECORDS, MAX_RECORDS);
    this.maxFrames = boundedInt(options.maxFrames, DEFAULT_MAX_FRAMES, MAX_FRAMES);
  }

  record(input: ObservationActionInput): boolean {
    try {
      if (!isRecord(input) || !isRecord(input.action) || !OUTCOMES.has(input.outcome)) return false;
      const at = cleanAt(input.at);
      if (at === null) return false;
      const afterDigest = cleanDhash(input.snapshotDhash);
      const beforeDigest = this.previousDhash;
      const costMs = this.previousAt === null ? 0 : Math.max(0, at - this.previousAt);
      this.previousAt = at;
      this.previousDhash = afterDigest;
      if (!isObservationActionKind(input.action.kind)) return false;

      const kind = input.action.kind;
      const evidence = sanitizeObservationEvidence(input.observationEvidence, kind);
      let evidenceGain: ObservationEvidenceGain;
      if (kind === 'zoom_inspect') {
        const beforeObservation = this.previousObservationDhash;
        const afterObservation = evidence?.observationDigest ?? null;
        if (afterObservation === null) evidenceGain = 'unknown';
        else if (beforeObservation === afterObservation) evidenceGain = 'unchanged';
        else if (this.observationSet.has(afterObservation)) evidenceGain = 'changed-frame';
        else evidenceGain = 'new-frame';
        this.previousObservationDhash = afterObservation;
        if (afterObservation !== null && !this.observationSet.has(afterObservation)) {
          this.observationSet.add(afterObservation);
          this.observations.push(afterObservation);
          if (this.observations.length > this.maxFrames) {
            const dropped = this.observations.shift()!;
            this.observationSet.delete(dropped);
          }
        }
      } else {
        if (beforeDigest === null || afterDigest === null) evidenceGain = 'unknown';
        else if (beforeDigest === afterDigest) evidenceGain = 'unchanged';
        else if (this.frameSet.has(afterDigest)) evidenceGain = 'changed-frame';
        else evidenceGain = 'new-frame';
        if (afterDigest !== null && !this.frameSet.has(afterDigest)) {
          this.frameSet.add(afterDigest);
          this.frames.push(afterDigest);
          if (this.frames.length > this.maxFrames) {
            const dropped = this.frames.shift()!;
            this.frameSet.delete(dropped);
          }
        }
      }

      const physicalDispatches = cleanDispatches(input.physicalDispatches) ?? null;
      const record: ObservationActionRecord = {
        seq: this.total + 1,
        kind,
        actionDigest: actionDigest(kind, input.action.target, input.action.payload),
        outcome: input.outcome,
        evidenceGain,
        beforeDigest,
        afterDigest,
        costMs,
        physicalDispatches,
        at,
        ...(evidence ? { observationEvidence: evidence } : {}),
      };
      this.total++;
      this.byKind[record.kind]++;
      this.byEvidenceGain[evidenceGain]++;
      this.totalCostMs += costMs;
      if (physicalDispatches === null) this.unknownPhysicalDispatches++;
      else this.totalPhysicalDispatches += physicalDispatches;
      this.records.push(record);
      if (this.records.length > this.maxRecords) {
        this.records.shift();
        this.evicted++;
      }
      return true;
    } catch {
      return false;
    }
  }

  snapshot(): ObservationActionSnapshot {
    const summary: ObservationActionSummary = {
      version: 2,
      secretSafe: true,
      total: this.total,
      retained: this.records.length,
      evicted: this.evicted,
      byKind: { ...this.byKind },
      byEvidenceGain: { ...this.byEvidenceGain },
      totalCostMs: this.totalCostMs,
      totalPhysicalDispatches: this.totalPhysicalDispatches,
      unknownPhysicalDispatches: this.unknownPhysicalDispatches,
    };
    const base: Omit<ObservationActionSnapshot, 'digest'> = {
      ...summary,
      records: this.records.map(copyRecord),
      baseline: { at: this.previousAt, dhash: this.previousDhash },
      frames: [...this.frames],
      observationBaseline: this.previousObservationDhash,
      observations: [...this.observations],
    };
    return { ...base, digest: snapshotDigest(base) };
  }

  importSnapshot(snapshot: unknown): ObservationActionImportResult {
    try {
      if (!isRecord(snapshot) || (snapshot.version !== 1 && snapshot.version !== 2) || snapshot.secretSafe !== true) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      const version = snapshot.version;
      const total = snapshot.total;
      const retained = snapshot.retained;
      const evicted = snapshot.evicted;
      if (!safeCount(total) || !safeCount(retained) || !safeCount(evicted) || total !== retained + evicted) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      if (!Array.isArray(snapshot.records) || snapshot.records.length !== retained || retained > this.maxRecords) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      const records: ObservationActionRecord[] = [];
      const firstSeq = total - retained + 1;
      for (let index = 0; index < snapshot.records.length; index++) {
        const row = snapshot.records[index];
        if (!validStoredRecord(row, version) || row.seq !== firstSeq + index) return { ok: false, reason: 'invalid-snapshot' };
        records.push(copyRecord(row));
      }
      const byKind = storedKindCounts(snapshot.byKind, version);
      const byEvidenceGain = storedGainCounts(snapshot.byEvidenceGain);
      if (!byKind || !byEvidenceGain) return { ok: false, reason: 'invalid-snapshot' };
      if (OBSERVATION_ACTION_KINDS.reduce((sum, kind) => sum + byKind[kind], 0) !== total ||
          EVIDENCE_GAINS.reduce((sum, gain) => sum + byEvidenceGain[gain], 0) !== total) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      const totalCostMs = snapshot.totalCostMs;
      const totalPhysicalDispatches = snapshot.totalPhysicalDispatches;
      const unknownPhysicalDispatches = snapshot.unknownPhysicalDispatches;
      if (typeof totalCostMs !== 'number' || !Number.isFinite(totalCostMs) || totalCostMs < 0 ||
          !safeCount(totalPhysicalDispatches) || !safeCount(unknownPhysicalDispatches)) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      let retainedCost = 0;
      let retainedDispatches = 0;
      let retainedUnknown = 0;
      for (const row of records) {
        retainedCost += row.costMs;
        if (row.physicalDispatches === null) retainedUnknown++;
        else retainedDispatches += row.physicalDispatches;
      }
      if (retainedCost > totalCostMs || retainedDispatches > totalPhysicalDispatches || retainedUnknown > unknownPhysicalDispatches) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      const baseline = snapshot.baseline;
      if (!isRecord(baseline)) return { ok: false, reason: 'invalid-snapshot' };
      const baselineAt = baseline.at === null ? null : cleanAt(baseline.at);
      const baselineDhash = baseline.dhash === null ? null : cleanDhash(baseline.dhash);
      if ((baseline.at !== null && baselineAt === null) || (baseline.dhash !== null && baselineDhash === null) ||
          (baselineAt === null && baselineDhash !== null)) {
        return { ok: false, reason: 'invalid-snapshot' };
      }
      const lastRecordAt = records.length > 0 ? records[records.length - 1]!.at : 0;
      if (baselineAt !== null && baselineAt < lastRecordAt) return { ok: false, reason: 'invalid-snapshot' };
      if (!Array.isArray(snapshot.frames) || snapshot.frames.length > this.maxFrames) return { ok: false, reason: 'invalid-snapshot' };
      const frames: string[] = [];
      const frameSet = new Set<string>();
      for (const value of snapshot.frames) {
        if (typeof value !== 'string' || value.length < 1 || value.length > 128 || frameSet.has(value)) {
          return { ok: false, reason: 'invalid-snapshot' };
        }
        frames.push(value);
        frameSet.add(value);
      }
      let observationBaseline: string | null = null;
      let observations: string[] = [];
      if (version === 2) {
        observationBaseline = snapshot.observationBaseline === null ? null : cleanEvidenceDigest(snapshot.observationBaseline);
        if ((snapshot.observationBaseline !== null && observationBaseline === null) ||
            !Array.isArray(snapshot.observations) || snapshot.observations.length > this.maxFrames) {
          return { ok: false, reason: 'invalid-snapshot' };
        }
        const observationSet = new Set<string>();
        for (const value of snapshot.observations) {
          const digest = cleanEvidenceDigest(value);
          if (digest === null || observationSet.has(digest)) return { ok: false, reason: 'invalid-snapshot' };
          observations.push(digest);
          observationSet.add(digest);
        }
        if ((observationBaseline === null) !== (observations.length === 0) ||
            (observationBaseline !== null && observations[observations.length - 1] !== observationBaseline)) {
          return { ok: false, reason: 'invalid-snapshot' };
        }
      }
      const digestBase: Record<string, unknown> = {
        version,
        secretSafe: true,
        total,
        retained,
        evicted,
        byKind: snapshot.byKind,
        byEvidenceGain: snapshot.byEvidenceGain,
        totalCostMs,
        totalPhysicalDispatches,
        unknownPhysicalDispatches,
        records,
        baseline: { at: baselineAt, dhash: baselineDhash },
        frames,
        ...(version === 2 ? { observationBaseline, observations } : {}),
      };
      if (snapshot.digest !== snapshotDigest(digestBase)) return { ok: false, reason: 'invalid-snapshot' };

      this.records = records;
      this.frames = frames;
      this.frameSet = frameSet;
      this.observations = observations;
      this.observationSet = new Set(observations);
      this.previousAt = baselineAt;
      this.previousDhash = baselineDhash;
      this.previousObservationDhash = observationBaseline;
      this.total = total;
      this.evicted = evicted;
      this.byKind = byKind;
      this.byEvidenceGain = byEvidenceGain;
      this.totalCostMs = totalCostMs;
      this.totalPhysicalDispatches = totalPhysicalDispatches;
      this.unknownPhysicalDispatches = unknownPhysicalDispatches;
      return { ok: true };
    } catch {
      return { ok: false, reason: 'invalid-snapshot' };
    }
  }

  reset(): void {
    this.records = [];
    this.frames = [];
    this.frameSet.clear();
    this.observations = [];
    this.observationSet.clear();
    this.previousAt = null;
    this.previousDhash = null;
    this.previousObservationDhash = null;
    this.total = 0;
    this.evicted = 0;
    this.byKind = emptyKindCounts();
    this.byEvidenceGain = emptyGainCounts();
    this.totalCostMs = 0;
    this.totalPhysicalDispatches = 0;
    this.unknownPhysicalDispatches = 0;
  }
}
