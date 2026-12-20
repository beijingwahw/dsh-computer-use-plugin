// Frontier Predictive Planner: deterministic, bounded, receding-horizon beam search.
// The planner only reorders policy-produced candidates. It never invents actions,
// touches the physical world, or replaces constitution/approval/final-state gates.
import { boundedInteger as boundedInt } from '../dialects/numbers';
import type { EvidenceGraph } from '../evidenceGraph';
import type { GoalSpec } from './goalState';
import type { PolicyAction, StepOutcome } from './policyEngine';
import { extractGoalKeywords } from './policyEngineUtil';
import type { WorldSnapshot } from './worldSnapshot';
import { actionSignature, rankTopK, type RankedCounterfactual, type ScoringContext } from './counterfactual';
import { clamp01, normalizeText, quantizedScreenTypeOf, transitionActionKeyOf } from './counterfactualUtil';
import { criterionEvidenceSubject } from './evidenceGraphAdapters';
import type { PredictiveCalibrationFeedback } from './predictiveOutcome';

export interface PredictiveWorldModelDistribution {
  typeId: string;
  prob: number;
}

export interface PredictiveWorldModelPrediction {
  top: { typeId: string; prob: number } | null;
  distribution?: readonly PredictiveWorldModelDistribution[];
  evidence?: number;
  entropyBits?: number;
  successProb?: number;
}

/** Structural read-only port; the existing {top} world-model face is compatible. */
export interface PredictiveWorldModelPort {
  predict: (fromType: string, actionKey: string) => PredictiveWorldModelPrediction | null;
}

export interface PredictivePlannerHistoryItem {
  action: PolicyAction;
  outcome: StepOutcome;
}

export interface PredictivePlannerOptions {
  maxDepth?: number;
  beamWidth?: number;
  maxNodes?: number;
  maxModelReads?: number;
  maxDurationMs?: number;
  maxCandidates?: number;
  discount?: number;
  modelWeight?: number;
  evidenceWeight?: number;
  conflictWeight?: number;
}

export interface PredictivePlannerRequest {
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  candidates: readonly PolicyAction[];
  history?: readonly PredictivePlannerHistoryItem[];
  budgetRemaining?: { steps?: number; ms?: number };
  sessionId?: string;
  surface?: string | null;
  worldModel?: PredictiveWorldModelPort | null;
  evidenceGraph?: EvidenceGraph | null;
  calibration?: PredictiveCalibrationFeedback | null;
  preferredActionKeys?: readonly string[];
  options?: PredictivePlannerOptions;
  now?: () => number;
}

export interface PredictiveCandidate {
  rank: number;
  action: PolicyAction;
  signature: string;
  baseUtility: number;
  modelAdjustment: number;
  evidenceAdjustment: number;
  conflictPenalty: number;
  score: number;
  reason: string;
}

export interface PredictivePathStep {
  action: PolicyAction;
  signature: string;
  fromType: string;
  toType: string;
  probability: number;
  utility: number;
  modelEvidence: number;
  conflicts: number;
  /** True only when a world-model prediction backed this transition. */
  modelBacked?: boolean;
  baseUtility: number;
  modelAdjustment: number;
  evidenceAdjustment: number;
  conflictPenalty: number;
  reason: string;
}

export interface PredictivePlannerBudget {
  depth: number;
  nodes: number;
  modelReads: number;
  durationMs: number;
  exhausted: boolean;
}

export interface PredictivePlannerResult {
  chosen: PolicyAction;
  chosenSignature: string;
  ranked: PredictiveCandidate[];
  path: PredictivePathStep[];
  score: number;
  reason: string;
  budget: PredictivePlannerBudget;
  calibration?: PredictiveCalibrationFeedback;
}

export interface PredictivePlannerPort {
  plan: (request: PredictivePlannerRequest) => PredictivePlannerResult | null;
}

const DEFAULT_OPTIONS = {
  maxDepth: 3,
  beamWidth: 4,
  maxNodes: 32,
  maxModelReads: 64,
  maxDurationMs: 25,
  maxCandidates: 8,
  discount: 0.85,
  modelWeight: 0.35,
  evidenceWeight: 0.25,
  conflictWeight: 0.6,
} as const;

const VALID_RISK_TIERS = new Set(['benign', 'sensitive', 'destructive']);
const NEUTRAL_WORLD_MODEL = { predict: () => ({ top: null }) };

function boundedWeight(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp01(value) : fallback;
}

interface ResolvedOptions {
  maxDepth: number;
  beamWidth: number;
  maxNodes: number;
  maxModelReads: number;
  maxDurationMs: number;
  maxCandidates: number;
  discount: number;
  modelWeight: number;
  evidenceWeight: number;
  conflictWeight: number;
}

function resolveOptions(input: PredictivePlannerOptions | undefined): ResolvedOptions {
  return {
    maxDepth: boundedInt(input?.maxDepth, DEFAULT_OPTIONS.maxDepth, 1, 5),
    beamWidth: boundedInt(input?.beamWidth, DEFAULT_OPTIONS.beamWidth, 1, 8),
    maxNodes: boundedInt(input?.maxNodes, DEFAULT_OPTIONS.maxNodes, 1, 128),
    maxModelReads: boundedInt(input?.maxModelReads, DEFAULT_OPTIONS.maxModelReads, 0, 256),
    maxDurationMs: boundedInt(input?.maxDurationMs, DEFAULT_OPTIONS.maxDurationMs, 1, 100),
    maxCandidates: boundedInt(input?.maxCandidates, DEFAULT_OPTIONS.maxCandidates, 1, 16),
    discount: boundedWeight(input?.discount, DEFAULT_OPTIONS.discount),
    modelWeight: boundedWeight(input?.modelWeight, DEFAULT_OPTIONS.modelWeight),
    evidenceWeight: boundedWeight(input?.evidenceWeight, DEFAULT_OPTIONS.evidenceWeight),
    conflictWeight: boundedWeight(input?.conflictWeight, DEFAULT_OPTIONS.conflictWeight),
  };
}

function validAction(value: unknown): value is PolicyAction {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Partial<PolicyAction>;
  const kind = (action as { kind?: unknown }).kind;
  return typeof kind === 'string' && kind.length > 0 &&
    VALID_RISK_TIERS.has(String(action.riskTier));
}

function normalizeCandidates(candidates: readonly PolicyAction[], current: PolicyAction): PolicyAction[] {
  const out: PolicyAction[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!validAction(candidate)) continue;
    const signature = actionSignature(candidate);
    if (signature === '' || seen.has(signature)) continue;
    seen.add(signature);
    out.push(candidate);
  }
  if (validAction(current)) {
    const signature = actionSignature(current);
    if (signature !== '' && !seen.has(signature)) out.push(current);
  }
  return out;
}

function baseContext(request: PredictivePlannerRequest): ScoringContext {
  const history = Array.isArray(request.history) ? request.history : [];
  return {
    goalKeywords: extractGoalKeywords(request.spec),
    snapshot: request.snapshot,
    triedActionKeys: history.map(item => actionSignature(item.action)),
    noEffectActionKeys: history.filter(item => item.outcome === 'no_effect').map(item => actionSignature(item.action)),
    worldModel: NEUTRAL_WORLD_MODEL,
    ...(request.preferredActionKeys ? { preferredActionKeys: [...request.preferredActionKeys] } : {}),
    ...(request.sessionId ? { pilotId: request.sessionId } : {}),
  };
}

function baseRanking(request: PredictivePlannerRequest, candidates: PolicyAction[]): RankedCounterfactual[] {
  return rankTopK(candidates, baseContext(request), candidates.length) ?? [];
}

interface EvidenceSignal {
  support: number;
  failure: number;
  recovery: number;
  conflicts: number;
  globalConflicts: number;
  finalFailure: boolean;
}

interface EvidenceSummary {
  supportSubjects: Set<string>;
  conflictSubjects: Set<string>;
  failedActions: Map<string, number>;
  recoveryActions: Set<string>;
  globalConflicts: number;
  finalFailure: boolean;
}

function recoveryActionFamily(actionKey: unknown): string | null {
  if (typeof actionKey !== 'string') return null;
  if (actionKey.startsWith('autonomy:type-focus-click')) return 'click';
  if (actionKey.startsWith('autonomy:click')) return 'click';
  if (actionKey.startsWith('autonomy:type')) return 'type';
  if (actionKey.startsWith('autonomy:scroll')) return 'scroll';
  if (actionKey.startsWith('autonomy:hotkey')) return 'hotkey';
  if (actionKey.startsWith('autonomy:drag')) return 'drag';
  return null;
}

function collectEvidence(request: PredictivePlannerRequest): EvidenceSummary {
  const summary: EvidenceSummary = {
    supportSubjects: new Set(),
    conflictSubjects: new Set(),
    failedActions: new Map(),
    recoveryActions: new Set(),
    globalConflicts: 0,
    finalFailure: false,
  };
  const graph = request.evidenceGraph;
  if (!graph) return summary;
  try {
    const sessionId = request.sessionId ?? '_anon';
    const surface = request.surface ?? null;
    const facts = graph.query({ sessionId, surface, kinds: ['fact'], statuses: ['active'], limit: 128 });
    for (const fact of facts) summary.supportSubjects.add(fact.subject);
    const conflicts = graph.conflicts({ sessionId, surface, limit: 32 });
    summary.globalConflicts = conflicts.length;
    for (const conflict of conflicts) {
      summary.conflictSubjects.add(conflict.from.subject);
      summary.conflictSubjects.add(conflict.to.subject);
    }
    const actions = graph.query({ sessionId, surface, kinds: ['action'], statuses: ['active'], limit: 128 });
    const actionSignatures = new Map<string, string>();
    for (const action of actions) actionSignatures.set(action.id, normalizeText(action.claim));
    const outcomes = graph.query({ sessionId, surface, kinds: ['outcome'], statuses: ['active'], limit: 128 });
    for (const outcome of outcomes) {
      if (outcome.claim !== 'no_effect' && outcome.claim !== 'error' && outcome.claim !== 'regress') continue;
      const signature = actionSignatures.get(outcome.sourceRef);
      if (signature) summary.failedActions.set(signature, (summary.failedActions.get(signature) ?? 0) + 1);
    }
    const finals = graph.query({ sessionId, surface, kinds: ['final-state'], statuses: ['active'], limit: 16 });
    summary.finalFailure = finals.some(node => node.claim === 'fail');
    const recoveries = graph.query({ sessionId, surface, kinds: ['recovery'], statuses: ['active'], limit: 32 });
    for (const node of recoveries) {
      const family = recoveryActionFamily(node.value.actionKey);
      if (family !== null) summary.recoveryActions.add(family);
    }
  } catch {
    return summary; // evidence is a sidecar; failures are neutral
  }
  return summary;
}

function evidenceSignal(
  action: PolicyAction,
  signature: string,
  surface: string | null,
  summary: EvidenceSummary,
): EvidenceSignal {
  const criterion = typeof action.payload?.criterion === 'string' ? action.payload.criterion : '';
  const subject = criterion !== '' ? criterionEvidenceSubject(surface, criterion) : '';
  const support = subject !== '' && summary.supportSubjects.has(subject) ? 1 : 0;
  const failures = summary.failedActions.get(signature) ?? 0;
  const recovery = summary.recoveryActions.has(action.kind) ? 1 : 0;
  return {
    support,
    failure: Math.min(1, failures * 0.25),
    recovery,
    conflicts: subject !== '' && summary.conflictSubjects.has(subject) ? 1 : 0,
    globalConflicts: summary.globalConflicts,
    finalFailure: summary.finalFailure,
  };
}

interface NormalizedPrediction {
  distribution: PredictiveWorldModelDistribution[];
  evidence: number;
  entropyBits: number;
}

function normalizePrediction(prediction: PredictiveWorldModelPrediction | null): NormalizedPrediction | null {
  if (!prediction || typeof prediction !== 'object') return null;
  const raw = Array.isArray(prediction.distribution) && prediction.distribution.length > 0
    ? prediction.distribution
    : prediction.top
      ? [prediction.top]
      : [];
  const distribution = raw
    .filter(item => item && typeof item.typeId === 'string' && item.typeId !== '' && typeof item.prob === 'number' && Number.isFinite(item.prob))
    .map(item => ({ typeId: item.typeId, prob: clamp01(item.prob) }))
    .sort((a, b) => b.prob - a.prob || a.typeId.localeCompare(b.typeId))
    .slice(0, 4);
  const total = distribution.reduce((sum, item) => sum + item.prob, 0);
  if (total <= 0) return null;
  const scale = total > 1 ? 1 / total : 1;
  return {
    distribution: distribution.map(item => ({ typeId: item.typeId, prob: item.prob * scale })),
    evidence: typeof prediction.evidence === 'number' && Number.isFinite(prediction.evidence)
      ? Math.max(0, prediction.evidence)
      : 0,
    entropyBits: typeof prediction.entropyBits === 'number' && Number.isFinite(prediction.entropyBits)
      ? Math.max(0, prediction.entropyBits)
      : 0,
  };
}

interface SearchNode {
  typeId: string;
  path: PredictivePathStep[];
  probability: number;
  utility: number;
  evidence: number;
  conflicts: number;
}

function safeClock(clock: (() => number) | undefined): () => number {
  if (typeof clock === 'function') {
    return () => {
      try {
        const value = clock();
        return Number.isFinite(value) ? value : 0;
      } catch {
        return 0;
      }
    };
  }
  return () => Date.now();
}

function normalizeCalibrationFeedback(value: PredictiveCalibrationFeedback | null | undefined): PredictiveCalibrationFeedback | null {
  try {
    if (!value || typeof value !== 'object' || value.version !== 1 || value.secretSafe !== true || value.applied !== true) return null;
    if (!Number.isSafeInteger(value.observed) || value.observed < 4) return null;
    if (typeof value.reliability !== 'number' || !Number.isFinite(value.reliability) || value.reliability < 0 || value.reliability > 1) return null;
    if (typeof value.matchRate !== 'number' || !Number.isFinite(value.matchRate) || value.matchRate < 0 || value.matchRate > 1 ||
        typeof value.meanBrierScore !== 'number' || !Number.isFinite(value.meanBrierScore) || value.meanBrierScore < 0 || value.meanBrierScore > 1) return null;
    if (value.reason !== 'calibrated' && value.reason !== 'mixed' && value.reason !== 'degraded') return null;
    return {
      version: 1,
      secretSafe: true,
      observed: value.observed,
      matchRate: value.matchRate,
      meanBrierScore: value.meanBrierScore,
      reliability: value.reliability,
      applied: true,
      reason: value.reason,
    };
  } catch {
    return null;
  }
}

function compareNodes(a: SearchNode, b: SearchNode): number {
  return b.utility - a.utility ||
    b.probability - a.probability ||
    b.evidence - a.evidence ||
    a.conflicts - b.conflicts ||
    b.path.length - a.path.length ||
    a.path.map(step => step.signature).join('>').localeCompare(b.path.map(step => step.signature).join('>'));
}

function fallbackResult(
  candidates: PolicyAction[],
  ranking: RankedCounterfactual[],
  reason: string,
  exhausted: boolean,
): PredictivePlannerResult {
  const ranked: PredictiveCandidate[] = ranking.map((entry, index) => ({
    rank: index + 1,
    action: entry.option.action,
    signature: actionSignature(entry.option.action),
    baseUtility: entry.utility,
    modelAdjustment: 0,
    evidenceAdjustment: 0,
    conflictPenalty: 0,
    score: entry.utility,
    reason: 'fallback',
  }));
  const chosen = ranked[0]?.action ?? candidates[0]!;
  return {
    chosen,
    chosenSignature: actionSignature(chosen),
    ranked,
    path: [],
    score: ranked[0]?.score ?? 0,
    reason,
    budget: { depth: 0, nodes: 0, modelReads: 0, durationMs: 0, exhausted },
  };
}

/**
 * Plan over a closed candidate set. The returned action is only the first step;
 * callers must replan after every real observation and keep all existing safety gates.
 */
export function planPredictively(request: PredictivePlannerRequest): PredictivePlannerResult | null {
  try {
    if (!request || !Array.isArray(request.candidates)) return null;
    const candidates = normalizeCandidates(request.candidates, request.candidates[0] as PolicyAction)
      .slice(0, resolveOptions(request.options).maxCandidates);
    if (candidates.length === 0) return null;

    const options = resolveOptions(request.options);
    const calibration = normalizeCalibrationFeedback(request.calibration);
    const modelReliability = calibration?.reliability ?? 1;
    const clock = safeClock(request.now);
    const startedAt = clock();
    const ranking = baseRanking(request, candidates);
    if (ranking.length === 0) return null;
    if (candidates.length === 1) {
      return fallbackResult(candidates, ranking, 'single candidate: no search required', false);
    }

    const steps = request.budgetRemaining?.steps;
    const ms = request.budgetRemaining?.ms;
    if ((typeof steps === 'number' && Number.isFinite(steps) && steps < 1) ||
        (typeof ms === 'number' && Number.isFinite(ms) && ms < 1)) {
      return fallbackResult(candidates, ranking, 'remaining task budget cannot afford planning', true);
    }

    const evidence = collectEvidence(request);
    const surface = request.surface ?? null;
    const dhash = typeof request.snapshot?.dhash === 'string' ? request.snapshot.dhash : '';
    const rootType = dhash !== '' ? quantizedScreenTypeOf(dhash) : 'unknown';
    const root: SearchNode = {
      typeId: rootType,
      path: [],
      probability: 1,
      utility: 0,
      evidence: 1,
      conflicts: 0,
    };
    let beam: SearchNode[] = [root];
    const leaves: SearchNode[] = [root];
    let nodes = 1;
    let modelReads = 0;
    let exhausted = false;
    let depthReached = 0;

    const expired = (): boolean => clock() - startedAt >= options.maxDurationMs;
    const readModel = (fromType: string, actionKey: string): NormalizedPrediction | null => {
      if (!request.worldModel || fromType === 'unknown') return null;
      if (modelReads >= options.maxModelReads) {
        exhausted = true;
        return null;
      }
      modelReads++;
      try {
        return normalizePrediction(request.worldModel.predict(fromType, actionKey));
      } catch {
        return null;
      }
    };

    for (let depth = 1; depth <= options.maxDepth; depth += 1) {
      if (expired()) { exhausted = true; break; }
      const next: SearchNode[] = [];
      for (const node of beam) {
        if (nodes >= options.maxNodes || expired()) { exhausted = true; break; }
        for (const entry of ranking) {
          if (nodes >= options.maxNodes || expired()) { exhausted = true; break; }
          const signature = actionSignature(entry.option.action);
          const actionKey = transitionActionKeyOf(entry.option.action, request.snapshot.width, request.snapshot.height);
          const prediction = readModel(node.typeId, actionKey);
          const destinations = prediction?.distribution ?? [{ typeId: node.typeId, prob: 1 }];
          const signal = evidenceSignal(entry.option.action, signature, surface, evidence);
          const evidenceAdjustment = options.evidenceWeight * (
            clamp01(
              signal.support - signal.failure * 0.5 - (signal.finalFailure ? 0.4 : 0) -
                Math.min(0.2, signal.globalConflicts * 0.02),
            ) - signal.recovery * 0.5
          );
          const conflictPenalty = options.conflictWeight * Math.min(
            0.5,
            signal.conflicts * 0.25 + Math.min(0.2, signal.globalConflicts * 0.02),
          );
          for (const destination of destinations) {
            if (nodes >= options.maxNodes || expired()) { exhausted = true; break; }
            const probability = clamp01(destination.prob);
            const modelAdjustment = prediction ? options.modelWeight * modelReliability * (probability - 0.5) : 0;
            const stepUtility = entry.utility + modelAdjustment + evidenceAdjustment - conflictPenalty;
            const child: SearchNode = {
              typeId: destination.typeId,
              path: [...node.path, {
                action: entry.option.action,
                signature,
                fromType: node.typeId,
                toType: destination.typeId,
                probability,
                utility: stepUtility,
                modelEvidence: prediction?.evidence ?? node.evidence,
                conflicts: node.conflicts + signal.conflicts,
                modelBacked: prediction !== null,
                baseUtility: entry.utility,
                modelAdjustment,
                evidenceAdjustment,
                conflictPenalty,
                reason: prediction
                  ? `world-model transition to ${destination.typeId} at p=${probability.toFixed(3)}`
                  : 'no world-model evidence; neutral transition prior',
              }],
              probability: node.probability * probability,
              utility: node.utility + Math.pow(options.discount, depth - 1) * stepUtility,
              evidence: prediction ? Math.min(node.evidence, prediction.evidence) : node.evidence,
              conflicts: node.conflicts + signal.conflicts,
            };
            nodes += 1;
            leaves.push(child);
            next.push(child);
          }
        }
      }
      if (next.length === 0) break;
      beam = next.sort(compareNodes).slice(0, options.beamWidth);
      depthReached = depth;
      if (exhausted) break;
    }

    const searched = leaves.filter(node => node.path.length > 0).sort(compareNodes);
    let best = searched[0] ?? root;
    const preferred = new Set((request.preferredActionKeys ?? []).filter(key => typeof key === 'string' && key !== ''));
    if (preferred.size > 0) {
      const preferredBest = searched.find(node => preferred.has(node.path[0]!.signature));
      if (preferredBest) best = preferredBest;
    }

    const bestBySignature = new Map<string, SearchNode>();
    for (const leaf of searched) {
      const signature = leaf.path[0]!.signature;
      const current = bestBySignature.get(signature);
      if (!current || compareNodes(leaf, current) < 0) bestBySignature.set(signature, leaf);
    }
    const ranked: PredictiveCandidate[] = ranking.map((entry, index) => {
      const signature = actionSignature(entry.option.action);
      const leaf = bestBySignature.get(signature);
      const first = leaf?.path[0];
      return {
        rank: index + 1,
        action: entry.option.action,
        signature,
        baseUtility: entry.utility,
        modelAdjustment: first?.modelAdjustment ?? 0,
        evidenceAdjustment: first?.evidenceAdjustment ?? 0,
        conflictPenalty: first?.conflictPenalty ?? 0,
        score: leaf?.utility ?? entry.utility,
        reason: first?.reason ?? 'no expanded path',
      };
    }).sort((a, b) => b.score - a.score || a.rank - b.rank || a.signature.localeCompare(b.signature))
      .map((entry, index) => ({ ...entry, rank: index + 1 }));

    const chosen = best.path[0]?.action ?? ranking[0]!.option.action;
    return {
      chosen,
      chosenSignature: actionSignature(chosen),
      ranked,
      path: best.path,
      score: best.utility,
      reason: best.path[0]?.reason ?? 'no predictive path; fallback to counterfactual ranking',
      ...(calibration ? { calibration } : {}),
      budget: {
        depth: depthReached,
        nodes,
        modelReads,
        durationMs: Math.max(0, clock() - startedAt),
        exhausted,
      },
    };
  } catch {
    return null;
  }
}

