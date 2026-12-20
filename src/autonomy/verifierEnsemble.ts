// Frontier Verifier Ensemble: deterministic process quorum + independent final-state arbitration.
// Model-generated reports are audit-only. A trusted failure vetoes a final-state pass.
import type { FinalStateObservation } from './runtime.deps';
import { validateFinalStateObservation } from './finalStateObserver';

export type VerifierKind = 'pixel' | 'ocr' | 'uia' | 'dom' | 'file' | 'system' | 'model' | 'custom';
export type VerifierScope = 'process' | 'criterion' | 'final-state';
export type VerifierStatus = 'pass' | 'fail' | 'unavailable' | 'error';

export interface VerifierReportInput {
  kind: VerifierKind;
  scope: VerifierScope;
  criterionIndex?: number;
  status: VerifierStatus;
  confidence?: number | null;
  trusted: boolean;
  independent: boolean;
  sourceRef: string;
  at?: number;
  surface?: string | null;
  summary?: string;
}

export interface VerifierReport {
  kind: VerifierKind;
  scope: VerifierScope;
  criterionIndex: number | null;
  status: VerifierStatus;
  confidence: number | null;
  trusted: boolean;
  independent: boolean;
  sourceRef: string;
  at: number;
  surface: string | null;
  summaryLength: number | null;
}

export interface ProcessVerdict {
  scope: VerifierScope;
  criterionIndex: number | null;
  status: 'pass' | 'fail' | 'unavailable';
  passKinds: VerifierKind[];
  failSources: string[];
  reason: string;
}

export interface VerifierEnsembleSnapshot {
  reports: VerifierReport[];
  processVerdicts: ProcessVerdict[];
  finalObservation: FinalStateObservation | null;
  stats: {
    reports: number;
    evictedReports: number;
    finalizations: number;
  };
}

export interface VerifierEnsemblePort {
  record(report: VerifierReportInput): void;
  finalize(observation: FinalStateObservation, surface?: string | null): FinalStateObservation;
  snapshot(): VerifierEnsembleSnapshot;
  reset(): void;
}

export const VERIFIER_ENSEMBLE_MAX_REPORTS = 256;
const VERIFIER_ENSEMBLE_MAX_FINAL_STATE_SIGNATURES = 256;
export const VERIFIER_ENSEMBLE_DEFAULT_QUORUM = 2;

const KINDS = new Set<VerifierKind>(['pixel', 'ocr', 'uia', 'dom', 'file', 'system', 'model', 'custom']);
const SCOPES = new Set<VerifierScope>(['process', 'criterion', 'final-state']);
const STATUSES = new Set<VerifierStatus>(['pass', 'fail', 'unavailable', 'error']);

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeSurface(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 256) : null;
}

const FINAL_STATE_FILE_KINDS = new Set([
  'fileExists', 'fileAbsent', 'dirExists', 'dirAbsent', 'fileContains', 'officeTextContains',
]);
const FINAL_STATE_SYSTEM_KINDS = new Set([
  'envVar', 'processRunning', 'processAbsent', 'windowExists', 'windowAbsent', 'windowCount',
  'registryKey', 'registryValue', 'inputHoldsEmpty',
]);

function finalStateVerifierKind(kind: unknown): VerifierKind | null {
  if (typeof kind !== 'string') return null;
  if (FINAL_STATE_FILE_KINDS.has(kind)) return 'file';
  if (FINAL_STATE_SYSTEM_KINDS.has(kind)) return 'system';
  return null;
}

function finalStateSignature(observation: FinalStateObservation, surface: string | null): string {
  return JSON.stringify([
    surface,
    observation.status,
    typeof observation.evidence === 'string' ? observation.evidence.length : 0,
    Array.isArray(observation.checkpoints)
      ? observation.checkpoints.map(check => [
          check.index,
          clip(check.kind, 128),
          check.status,
          check.evidence.length,
        ])
      : [],
    observation.partialScore ?? null,
  ]);
}

function clampConfidence(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null;
}

function copyReport(report: VerifierReport): VerifierReport {
  return { ...report };
}

function copyObservation(observation: FinalStateObservation | null): FinalStateObservation | null {
  if (!observation) return null;
  return {
    ...observation,
    ...(Array.isArray(observation.checkpoints)
      ? { checkpoints: observation.checkpoints.map(check => ({ ...check })) }
      : {}),
    ...(observation.partialScore ? { partialScore: { ...observation.partialScore } } : {}),
  };
}

function sanitizeReport(input: VerifierReportInput, now: number): VerifierReport | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (!KINDS.has(input.kind) || !SCOPES.has(input.scope) || !STATUSES.has(input.status)) return null;
  const criterionIndex = typeof input.criterionIndex === 'number' &&
    Number.isInteger(input.criterionIndex) && input.criterionIndex >= 0
    ? input.criterionIndex
    : null;
  const trusted = input.trusted === true && input.kind !== 'model';
  return {
    kind: input.kind,
    scope: input.scope,
    criterionIndex,
    status: input.status,
    confidence: clampConfidence(input.confidence),
    trusted,
    independent: trusted && input.independent === true,
    sourceRef: clip(input.sourceRef, 256),
    at: Number.isFinite(input.at) ? (input.at as number) : now,
    surface: normalizeSurface(input.surface),
    summaryLength: typeof input.summary === 'string' ? input.summary.length : null,
  };
}

export class VerifierEnsembleMachine implements VerifierEnsemblePort {
  private readonly minQuorum: number;
  private readonly now: () => number;
  private reports: VerifierReport[] = [];
  private evictedReports = 0;
  private finalObservation: FinalStateObservation | null = null;
  private finalizations = 0;
  private readonly finalStateSignatures: string[] = [];
  private readonly finalStateSignatureSet = new Set<string>();

  constructor(options: { minQuorum?: number; now?: () => number } = {}) {
    this.minQuorum = typeof options.minQuorum === 'number' && Number.isFinite(options.minQuorum)
      ? Math.max(1, Math.min(4, Math.floor(options.minQuorum)))
      : VERIFIER_ENSEMBLE_DEFAULT_QUORUM;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
  }

  record(input: VerifierReportInput): void {
    try {
      const report = sanitizeReport(input, this.now());
      if (!report) return;
      this.reports.push(report);
      while (this.reports.length > VERIFIER_ENSEMBLE_MAX_REPORTS) {
        this.reports.shift();
        this.evictedReports++;
      }
    } catch {
      // Verification reports are audit input; malformed reports never block execution.
    }
  }

  processVerdicts(surface?: string | null): ProcessVerdict[] {
    const boundSurface = surface === undefined || surface === null ? null : normalizeSurface(surface);
    const buckets = new Map<string, VerifierReport[]>();
    for (const report of this.reports) {
      if (boundSurface !== null && report.surface !== boundSurface) continue;
      const key = `${report.scope}:${report.criterionIndex ?? 'all'}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push(report);
      buckets.set(key, bucket);
    }
    const out: ProcessVerdict[] = [];
    for (const bucket of buckets.values()) {
      const first = bucket[0]!;
      const trusted = bucket.filter(report => report.trusted);
      const failures = trusted.filter(report => report.status === 'fail');
      const passKinds = [...new Set(trusted
        .filter(report => report.independent && report.status === 'pass')
        .map(report => report.kind))];
      const status = failures.length > 0 ? 'fail' : passKinds.length >= this.minQuorum ? 'pass' : 'unavailable';
      out.push({
        scope: first.scope,
        criterionIndex: first.criterionIndex,
        status,
        passKinds,
        failSources: failures.map(report => report.sourceRef).filter(source => source !== ''),
        reason: failures.length > 0
          ? `trusted failure from ${failures.map(report => report.sourceRef).join(', ')}`
          : status === 'pass'
            ? `quorum met by ${passKinds.join(', ')}`
            : `quorum not met: ${passKinds.length}/${this.minQuorum} independent trusted kinds`,
      });
    }
    return out;
  }

  private projectFinalStateCheckpoints(observation: FinalStateObservation, surface: string | null): void {
    const signature = finalStateSignature(observation, surface);
    if (this.finalStateSignatureSet.has(signature)) return;
    this.finalStateSignatureSet.add(signature);
    this.finalStateSignatures.push(signature);
    while (this.finalStateSignatures.length > VERIFIER_ENSEMBLE_MAX_FINAL_STATE_SIGNATURES) {
      const evicted = this.finalStateSignatures.shift()!;
      this.finalStateSignatureSet.delete(evicted);
    }
    for (const check of observation.checkpoints ?? []) {
      const kind = finalStateVerifierKind(check.kind);
      if (kind === null) continue;
      this.record({
        kind,
        scope: 'final-state',
        status: check.status,
        trusted: true,
        independent: true,
        sourceRef: `final-state:${check.index}:${clip(check.kind, 128)}`,
        surface,
        summary: check.evidence,
      });
    }
  }

  finalize(observation: FinalStateObservation, surface?: string | null): FinalStateObservation {
    try {
      const validated = validateFinalStateObservation(observation);
      if (!validated) return { status: 'error', evidence: 'malformed final-state observation' };
      const boundSurface = surface === undefined || surface === null ? null : normalizeSurface(surface);
      this.projectFinalStateCheckpoints(validated, boundSurface);
      if (validated.status !== 'pass') {
        this.finalObservation = copyObservation(validated);
        this.finalizations++;
        return copyObservation(validated)!;
      }
      const failures = this.processVerdicts(boundSurface).filter(verdict => verdict.status === 'fail');
      if (failures.length > 0) {
        const conflicted: FinalStateObservation = {
          status: 'fail',
          evidence: `verifier ensemble conflict: ${failures.map(verdict => verdict.reason).join('; ').slice(0, 512)}`,
        };
        this.finalObservation = copyObservation(conflicted);
        this.finalizations++;
        return conflicted;
      }
      this.finalObservation = copyObservation(validated);
      this.finalizations++;
      return copyObservation(validated)!;
    } catch {
      const errored: FinalStateObservation = { status: 'error', evidence: 'verifier ensemble failed' };
      this.finalObservation = copyObservation(errored);
      this.finalizations++;
      return errored;
    }
  }

  snapshot(): VerifierEnsembleSnapshot {
    return {
      reports: this.reports.map(copyReport),
      processVerdicts: this.processVerdicts().map(verdict => ({
        ...verdict,
        passKinds: [...verdict.passKinds],
        failSources: [...verdict.failSources],
      })),
      finalObservation: copyObservation(this.finalObservation),
      stats: {
        reports: this.reports.length,
        evictedReports: this.evictedReports,
        finalizations: this.finalizations,
      },
    };
  }

  reset(): void {
    this.reports = [];
    this.evictedReports = 0;
    this.finalObservation = null;
    this.finalizations = 0;
    this.finalStateSignatures.length = 0;
    this.finalStateSignatureSet.clear();
  }
}
