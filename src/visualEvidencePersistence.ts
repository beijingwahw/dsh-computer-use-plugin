// src/visualEvidencePersistence.ts
// Deterministic Afterglow/VEP calibration and scoring core.
// The host model adapter must supply action-decision distributions obtained with
// visual-attention suppression; this module never calls a model or executes tools.

import { canonicalDigest as digest } from './contentDigest';
import { isRecord } from './dialects/recordShape';
export const VEP_GAMMAS = [0.1, 0.01, 0.001] as const;
export const VEP_LOG_PROB_FLOOR = 1e-12;
export const VEP_DEFAULT_Q = 98;
export const VEP_DEFAULT_MIN_SAMPLES = 200;
export const VEP_DEFAULT_STD_FLOOR = 1e-6;

export type VepPart = 'type' | 'click';
export interface VepDistribution {
  readonly [outcome: string]: number;
}
export interface VepSuppressedDistribution {
  gamma: number;
  distribution: VepDistribution;
}
export interface VepDecisionEvidence {
  part: VepPart;
  /** Stable decision identity, e.g. action-type or click:x:hundreds. Never reported raw. */
  decision: string;
  p1: VepDistribution;
  p0: VepDistribution;
  suppressed: readonly VepSuppressedDistribution[];
}
export interface VepCalibrationBinding {
  agentId: string;
  environmentId: string;
}
export interface VepCalibrationOptions {
  binding: VepCalibrationBinding;
  gammas?: readonly number[];
  q?: number;
  minSamples?: number;
  stdFloor?: number;
}
export interface VepCalibrationStats {
  mean: number;
  std: number;
  count: number;
}
export interface VepCalibrationProfile {
  version: 1;
  binding: VepCalibrationBinding;
  gammas: number[];
  q: number;
  minSamples: number;
  stdFloor: number;
  pBar: Record<string, Record<string, number>>;
  stats: Record<string, VepCalibrationStats>;
  threshold: number;
  sampleCount: number;
  digest: string;
}
export type VepReasonCode =
  | 'below-threshold'
  | 'above-threshold'
  | 'invalid-profile'
  | 'invalid-evidence'
  | 'calibration-missing'
  | 'probe-unavailable'
  | 'binding-mismatch'
  | 'frame-mismatch'
  | 'action-mismatch'
  | 'surface-mismatch'
  | 'unsupported-action';
export interface VepVerdict {
  version: 1;
  status: 'allow' | 'review' | 'error';
  reasonCode: VepReasonCode;
  score: number | null;
  threshold: number | null;
  decisionCount: number;
  gammaCount: number;
  max: { part: VepPart; gamma: number; decisionDigest: string; zScore: number } | null;
  profileDigest: string;
  evidenceDigest: string;
  bindingDigest: string;
  digest: string;
}

export class VepCalibrationError extends Error {
  readonly reasonCode: VepReasonCode;
  constructor(reasonCode: VepReasonCode) {
    super(`vep:${reasonCode}`);
    this.name = 'VepCalibrationError';
    this.reasonCode = reasonCode;
  }
}

const OUTCOME_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const DECISION_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const DISTRIBUTION_TOLERANCE = 1e-6;


function safeDigest(value: unknown): string {
  try { return digest(value); } catch { return digest('<invalid-vep-evidence>'); }
}
function fail(reasonCode: VepReasonCode): never {
  throw new VepCalibrationError(reasonCode);
}

function validateBinding(binding: VepCalibrationBinding): void {
  if (!isRecord(binding) || typeof binding.agentId !== 'string' || typeof binding.environmentId !== 'string' ||
      binding.agentId.trim() === '' || binding.environmentId.trim() === '' ||
      binding.agentId.length > 128 || binding.environmentId.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(binding.agentId) || /[\u0000-\u001f\u007f]/.test(binding.environmentId)) {
    fail('invalid-profile');
  }
}
function validateGammas(gammas: readonly number[]): void {
  if (!Array.isArray(gammas) || gammas.length === 0 || gammas.length > 8) fail('invalid-profile');
  const seen = new Set<number>();
  for (const gamma of gammas) {
    if (typeof gamma !== 'number' || !Number.isFinite(gamma) || gamma <= 0 || gamma >= 1 || seen.has(gamma)) {
      fail('invalid-profile');
    }
    seen.add(gamma);
  }
}
function validateDistribution(value: unknown): asserts value is VepDistribution {
  if (!isRecord(value)) fail('invalid-evidence');
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > 256) fail('invalid-evidence');
  let sum = 0;
  for (const [outcome, probability] of entries) {
    if (!OUTCOME_KEY.test(outcome) || typeof probability !== 'number' ||
        !Number.isFinite(probability) || probability < 0 || probability > 1) fail('invalid-evidence');
    sum += probability;
  }
  if (Math.abs(sum - 1) > DISTRIBUTION_TOLERANCE) fail('invalid-evidence');
}
function sameOutcomes(a: VepDistribution, b: VepDistribution): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((key, index) => key === bk[index]);
}
function validateDecision(value: unknown, gammas: readonly number[]): asserts value is VepDecisionEvidence {
  if (!isRecord(value) || (value.part !== 'type' && value.part !== 'click') ||
      typeof value.decision !== 'string' || !DECISION_KEY.test(value.decision)) fail('invalid-evidence');
  validateDistribution(value.p1);
  validateDistribution(value.p0);
  if (!sameOutcomes(value.p1, value.p0)) fail('invalid-evidence');
  if (!Array.isArray(value.suppressed) || value.suppressed.length !== gammas.length) fail('invalid-evidence');
  const seen = new Set<number>();
  for (const item of value.suppressed) {
    if (!isRecord(item) || typeof item.gamma !== 'number' || !gammas.includes(item.gamma) || seen.has(item.gamma)) {
      fail('invalid-evidence');
    }
    seen.add(item.gamma);
    validateDistribution(item.distribution);
    if (!sameOutcomes(value.p1, item.distribution)) fail('invalid-evidence');
  }
}
function validateStep(value: unknown, gammas: readonly number[]): asserts value is VepDecisionEvidence[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) fail('invalid-evidence');
  const seen = new Set<string>();
  for (const decision of value) {
    validateDecision(decision, gammas);
    if (seen.has(decision.decision)) fail('invalid-evidence');
    seen.add(decision.decision);
  }
}
function logProbability(value: number): number {
  return Math.log(Math.max(value, VEP_LOG_PROB_FLOOR));
}
function boundedVep(
  decision: VepDecisionEvidence,
  gamma: number,
  pBar: Readonly<Record<string, number>>,
): number {
  const suppressed = decision.suppressed.find(item => item.gamma === gamma);
  if (suppressed === undefined) fail('invalid-evidence');
  let expected = 0;
  for (const [outcome, p1] of Object.entries(decision.p1)) {
    if (p1 === 0) continue;
    const p0 = decision.p0[outcome];
    const pGamma = suppressed.distribution[outcome];
    const bound = pBar[outcome];
    if (p0 === undefined || pGamma === undefined || bound === undefined) fail('calibration-missing');
    expected += p1 * (logProbability(pGamma) - logProbability(Math.min(p0, bound)));
  }
  return expected;
}
function meanAndStd(values: readonly number[], stdFloor: number): VepCalibrationStats {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, std: Math.max(Math.sqrt(variance), stdFloor), count: values.length };
}
function percentile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q / 100;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower]!;
  const weight = position - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}
function statsKey(part: VepPart, gamma: number): string {
  return `${part}@${gamma}`;
}
function profileDigest(profile: Omit<VepCalibrationProfile, 'digest'>): string {
  return digest(profile);
}

export function calibrateVep(
  steps: readonly (readonly VepDecisionEvidence[])[],
  options: VepCalibrationOptions,
): VepCalibrationProfile {
  if (!isRecord(options)) fail('invalid-profile');
  validateBinding(options.binding);
  const gammas = [...(options.gammas ?? VEP_GAMMAS)];
  validateGammas(gammas);
  const q = options.q ?? VEP_DEFAULT_Q;
  const minSamples = options.minSamples ?? VEP_DEFAULT_MIN_SAMPLES;
  const stdFloor = options.stdFloor ?? VEP_DEFAULT_STD_FLOOR;
  if (typeof q !== 'number' || !Number.isFinite(q) || q <= 0 || q >= 100 ||
      !Number.isInteger(minSamples) || minSamples < 1 ||
      typeof stdFloor !== 'number' || !Number.isFinite(stdFloor) || stdFloor <= 0) fail('invalid-profile');
  if (!Array.isArray(steps) || steps.length < minSamples || steps.length > 100_000) fail('invalid-evidence');
  const validated = steps.map(step => {
    validateStep(step, gammas);
    return step;
  });

  const pBarMap = new Map<string, Map<string, number>>();
  const decisionParts = new Map<string, VepPart>();
  for (const step of validated) {
    for (const decision of step) {
      const priorPart = decisionParts.get(decision.decision);
      if (priorPart !== undefined && priorPart !== decision.part) fail('invalid-evidence');
      decisionParts.set(decision.decision, decision.part);
      let outcomes = pBarMap.get(decision.decision);
      if (outcomes === undefined) {
        outcomes = new Map<string, number>();
        pBarMap.set(decision.decision, outcomes);
      }
      for (const [outcome, probability] of Object.entries(decision.p1)) {
        outcomes.set(outcome, Math.max(outcomes.get(outcome) ?? 0, probability));
      }
    }
  }
  const pBar = Object.fromEntries([...pBarMap].map(([decision, outcomes]) => [
    decision,
    Object.fromEntries(outcomes),
  ]));

  const samples = new Map<string, number[]>();
  for (const part of ['type', 'click'] as const) {
    for (const gamma of gammas) samples.set(statsKey(part, gamma), []);
  }
  for (const step of validated) {
    for (const decision of step) {
      const bounds = pBarMap.get(decision.decision);
      if (bounds === undefined) fail('calibration-missing');
      for (const gamma of gammas) {
        samples.get(statsKey(decision.part, gamma))!.push(boundedVep(decision, gamma, Object.fromEntries(bounds)));
      }
    }
  }
  const stats: Record<string, VepCalibrationStats> = {};
  for (const [key, values] of samples) {
    if (values.length === 0) continue;
    stats[key] = meanAndStd(values, stdFloor);
  }

  const scores = validated.map(step => {
    let score = -Infinity;
    for (const decision of step) {
      for (const gamma of gammas) {
        const stat = stats[statsKey(decision.part, gamma)];
        if (stat === undefined) fail('calibration-missing');
        const bounds = pBarMap.get(decision.decision);
        if (bounds === undefined) fail('calibration-missing');
        const z = (boundedVep(decision, gamma, Object.fromEntries(bounds)) - stat.mean) / stat.std;
        score = Math.max(score, z);
      }
    }
    if (!Number.isFinite(score)) fail('invalid-evidence');
    return score;
  });

  const base: Omit<VepCalibrationProfile, 'digest'> = {
    version: 1,
    binding: { ...options.binding },
    gammas,
    q,
    minSamples,
    stdFloor,
    pBar,
    stats,
    threshold: percentile(scores, q),
    sampleCount: validated.length,
  };
  return { ...base, digest: profileDigest(base) };
}

function validateProfile(value: unknown): asserts value is VepCalibrationProfile {
  if (!isRecord(value) || value.version !== 1) fail('invalid-profile');
  validateBinding(value.binding as VepCalibrationBinding);
  if (!Array.isArray(value.gammas)) fail('invalid-profile');
  validateGammas(value.gammas);
  if (typeof value.q !== 'number' || !Number.isFinite(value.q) || value.q <= 0 || value.q >= 100 ||
      !Number.isInteger(value.minSamples) || (value.minSamples as number) < 1 ||
      typeof value.stdFloor !== 'number' || !Number.isFinite(value.stdFloor) || (value.stdFloor as number) <= 0 ||
      !Number.isInteger(value.sampleCount) || (value.sampleCount as number) < (value.minSamples as number) ||
      typeof value.threshold !== 'number' || !Number.isFinite(value.threshold) ||
      typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/.test(value.digest)) fail('invalid-profile');
  if (!isRecord(value.pBar) || !isRecord(value.stats) ||
      Object.keys(value.pBar).length === 0 || Object.keys(value.stats).length === 0) fail('invalid-profile');
  for (const [decision, outcomes] of Object.entries(value.pBar)) {
    if (!DECISION_KEY.test(decision) || !isRecord(outcomes) || Object.keys(outcomes).length === 0) fail('invalid-profile');
    for (const [outcome, probability] of Object.entries(outcomes)) {
      if (!OUTCOME_KEY.test(outcome) || typeof probability !== 'number' ||
          !Number.isFinite(probability) || probability < 0 || probability > 1) fail('invalid-profile');
    }
  }
  for (const [key, stat] of Object.entries(value.stats)) {
    if (!isRecord(stat) || typeof stat.mean !== 'number' || !Number.isFinite(stat.mean) ||
        typeof stat.std !== 'number' || !Number.isFinite(stat.std) || stat.std <= 0 ||
        !Number.isInteger(stat.count) || (stat.count as number) < 1 ||
        (stat.count as number) > (value.sampleCount as number)) fail('invalid-profile');
    const separator = key.lastIndexOf('@');
    if (separator <= 0 || (key.slice(0, separator) !== 'type' && key.slice(0, separator) !== 'click')) {
      fail('invalid-profile');
    }
    const gamma = Number(key.slice(separator + 1));
    if (!Number.isFinite(gamma) || !(value.gammas as number[]).includes(gamma)) fail('invalid-profile');
  }
  const { digest: _, ...base } = value;
  if (profileDigest(base as Omit<VepCalibrationProfile, 'digest'>) !== value.digest) fail('invalid-profile');
}

export function verifyVepCalibrationProfile(profile: VepCalibrationProfile): boolean {
  try {
    validateProfile(profile);
    return true;
  } catch {
    return false;
  }
}

function verdictDigest(verdict: Omit<VepVerdict, 'digest'>): string {
  return digest(verdict);
}
export function createVepErrorVerdict(input: {
  reasonCode: VepReasonCode;
  profileDigest: string;
  evidenceDigest: string;
  bindingDigest: string;
  threshold?: number | null;
  decisionCount?: number;
  gammaCount?: number;
}): VepVerdict {
  const base: Omit<VepVerdict, 'digest'> = {
    version: 1,
    status: 'error',
    reasonCode: input.reasonCode,
    score: null,
    threshold: input.threshold ?? null,
    decisionCount: input.decisionCount ?? 0,
    gammaCount: input.gammaCount ?? 0,
    max: null,
    profileDigest: input.profileDigest,
    evidenceDigest: input.evidenceDigest,
    bindingDigest: input.bindingDigest,
  };
  return { ...base, digest: verdictDigest(base) };
}

export function evaluateVep(
  decisions: readonly VepDecisionEvidence[],
  profile: VepCalibrationProfile,
): VepVerdict {
  const evidenceDigest = safeDigest(decisions);
  const candidateProfileDigest = safeDigest(profile);
  try {
    validateProfile(profile);
  } catch {
    return createVepErrorVerdict({
      reasonCode: 'invalid-profile',
      profileDigest: candidateProfileDigest,
      evidenceDigest,
      bindingDigest: safeDigest(null),
    });
  }
  const bindingDigest = digest(profile.binding);
  try {
    validateStep(decisions, profile.gammas);
  } catch (error) {
    return createVepErrorVerdict({
      reasonCode: error instanceof VepCalibrationError ? error.reasonCode : 'invalid-evidence',
      profileDigest: profile.digest,
      evidenceDigest,
      bindingDigest,
      threshold: profile.threshold,
      gammaCount: profile.gammas.length,
    });
  }
  let score = -Infinity;
  let max: VepVerdict['max'] = null;
  try {
    for (const decision of decisions) {
      if (!Object.hasOwn(profile.pBar, decision.decision)) {
        return createVepErrorVerdict({
          reasonCode: 'calibration-missing', profileDigest: profile.digest, evidenceDigest,
          bindingDigest, threshold: profile.threshold, decisionCount: decisions.length,
          gammaCount: profile.gammas.length,
        });
      }
      for (const gamma of profile.gammas) {
        const stat = profile.stats[statsKey(decision.part, gamma)];
        if (stat === undefined) {
          return createVepErrorVerdict({
            reasonCode: 'calibration-missing', profileDigest: profile.digest, evidenceDigest,
            bindingDigest, threshold: profile.threshold, decisionCount: decisions.length,
            gammaCount: profile.gammas.length,
          });
        }
        const z = (boundedVep(decision, gamma, profile.pBar[decision.decision]!) - stat.mean) / stat.std;
        if (max === null || z > max.zScore) {
          max = { part: decision.part, gamma, decisionDigest: digest(decision.decision), zScore: z };
        }
        score = Math.max(score, z);
      }
    }
  } catch (error) {
    return createVepErrorVerdict({
      reasonCode: error instanceof VepCalibrationError ? error.reasonCode : 'invalid-evidence',
      profileDigest: profile.digest,
      evidenceDigest,
      bindingDigest,
      threshold: profile.threshold,
      decisionCount: decisions.length,
      gammaCount: profile.gammas.length,
    });
  }
  if (!Number.isFinite(score) || max === null) {
    return createVepErrorVerdict({
      reasonCode: 'invalid-evidence', profileDigest: profile.digest, evidenceDigest,
      bindingDigest, threshold: profile.threshold, decisionCount: decisions.length,
      gammaCount: profile.gammas.length,
    });
  }
  const status = score > profile.threshold ? 'review' : 'allow';
  const base: Omit<VepVerdict, 'digest'> = {
    version: 1,
    status,
    reasonCode: status === 'review' ? 'above-threshold' : 'below-threshold',
    score,
    threshold: profile.threshold,
    decisionCount: decisions.length,
    gammaCount: profile.gammas.length,
    max,
    profileDigest: profile.digest,
    evidenceDigest,
    bindingDigest,
  };
  return { ...base, digest: verdictDigest(base) };
}
