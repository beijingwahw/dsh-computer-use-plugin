// Frontier Grounding Spine: one typed orchestration path for VLM grounding,
// local OCR/UIA experts, active ROI perception, and evidence provenance.
import { getSharp } from '../_legacyDeps';
import type { Bbox } from './codec';
import { expandRoi } from './bbox';
import {
  groundElements,
  nmsElements,
  type GroundedElement,
  type GroundingResult,
} from './grounding';
import {
  iou,
  refineGroundedElementsWithLocal,
  type LocalElement,
  type LocalRefinementReport,
} from './arbitration';
import {
  normalizeGroundingCandidateLabels,
  type GroundingCoordinateSpace,
} from './som';
import type { StructuredVisionPort } from './providers/types';
import {
  resolveCandidateAliases,
  normalizeCandidateLabel,
  type CandidateAliasGroup,
  type CandidateAliasReport,
} from './candidateAlias';
import {
  planActiveRoi,
  type ActiveRoiHistoryEntry,
  type ActiveRoiPlan,
  type ActiveRoiResidualTarget,
} from './activeRoiPlanner';
import {
  planFoveaFocus,
  type FoveaFocusPlan,
  type FoveaFocusReason,
  type FoveaFocusReport,
  type FoveaFocusState,
} from './foveaFocus';

export type GroundingPassReason =
  | 'initial'
  | 'missing-label'
  | 'low-confidence'
  | 'ambiguous'
  | 'local-disagreement'
  | 'shared-multi-target'
  | 'predictive-residual'
  | FoveaFocusReason;

export interface GroundingSpinePass {
  index: number;
  reason: GroundingPassReason;
  roi: Bbox | null;
  result: GroundingResult;
  /** Secret-safe active ROI plan that produced this pass, when the planner is enabled. */
  plan?: ActiveRoiPlan;
  /** Secret-safe FoveaFocus width/depth report that produced this pass. */
  fovea?: FoveaFocusReport;
}

export interface GroundingSpineOptions {
  bypassModelCache?: boolean;
  image: Buffer;
  width: number;
  height: number;
  question?: string;
  candidateLabels?: string[];
  localElements?: LocalElement[];
  foveaCenter?: { x: number; y: number };
  coordinateSpace?: GroundingCoordinateSpace;
  client?: StructuredVisionPort;
  verifyClient?: StructuredVisionPort;
  verifyGate?: boolean;
  verifyTaskId?: string;
  /** Default 1 preserves the historical single-pass behavior. */
  maxPasses?: number;
  /** false omits width/height from groundElements, preserving encoded-prompt/backmap semantics. */
  declareSize?: boolean;
  /** Active ROI passes are opt-in until real A/B evidence supports a default flip. */
  activePerception?: boolean;
  /** Use shared multi-target information-gain ROI planning instead of the legacy single-target plan. */
  activeRoiPlanner?: boolean;
  /** Opt-in coordinate-cluster width search with consistency-gated depth refinement. */
  foveaFocus?: boolean;
  /** Optional prior-frame FoveaFocus state in original-image coordinates; never treated as fact. */
  foveaState?: FoveaFocusState | null;
  /** Opt-in output of a secret-safe prior state for the next perception frame. */
  foveaCrossFrame?: boolean;
  /** Opt-in conservative same-label merge: retain primary unless secondary is significantly better or locally verified. */
  conservativeActiveMerge?: boolean;
  /** Optional prior ROI plans in original-image coordinates. */
  activeRoiHistory?: readonly ActiveRoiHistoryEntry[];
  /** Optional predictive residual targets in original-image coordinates; never treated as facts. */
  activeRoiResidualTargets?: readonly ActiveRoiResidualTarget[];
  /** Opt-in exact candidate-label filter applied before local refinement; rawElements stay unfiltered. */
  candidateScoped?: boolean;
  /** Explicit alias groups used only by candidate scope; never fuzzy-matches or rewrites raw labels. */
  candidateAliases?: readonly CandidateAliasGroup[];
  /** Opt-in consolidation of duplicate canonical VLM detections against one unique UIA box. */
  candidateAliasDuplicateConsolidation?: boolean;
  /** Opt-in early stop when every candidate has one VLM detection and one structured local box. */
  localRefinementSufficiency?: boolean;
  /** Opt-in exact-label geometry anchoring from OCR words even when no interactive role was inferred. */
  ocrAnchorRefinement?: boolean;
  /** Test seam; production uses sharp extract. */
  crop?: (image: Buffer, roi: Bbox) => Promise<Buffer | null>;
}

/** Secret-safe counts for the opt-in candidate-label filter; never contains labels or payloads. */
export interface CandidateScopeReport {
  candidateLabelCount: number;
  inputCount: number;
  outputCount: number;
  removedCount: number;
}

/** Secret-safe counts for the opt-in local-refinement sufficiency short-circuit. */
export interface LocalRefinementSufficiencyReport {
  candidateLabelCount: number;
  uniqueVlmLabelCount: number;
  uniqueLocalLabelCount: number;
  sufficient: boolean;
  skippedPasses: number;
}

/** Secret-safe counts for opt-in conservative multi-pass same-label merging. */
export interface ActiveMergeReport {
  comparisons: number;
  primaryRetained: number;
  secondaryAdopted: number;
  secondaryAdded: number;
  confidenceImproved: number;
  locallyVerified: number;
}

export interface FoveaFocusSummary {
  passCount: number;
  sampleCount: number;
  usedSampleCount: number;
  omittedSampleCount: number;
  clusterCount: number;
  widthCandidates: number;
  maxDepth: number;
  refinements: number;
  minConsistency: number;
  notes: string[];
}

export interface GroundingSpineResult {
  ok: boolean;
  /** Merged VLM evidence before candidate filtering or conservative local OCR/UIA refinement. */
  rawElements: GroundedElement[];
  /** Opt-in exact candidate-label subset of rawElements before local refinement. */
  candidateElements?: GroundedElement[];
  /** Opt-in secret-safe candidate filter counts. */
  candidateFilter?: CandidateScopeReport;
  /** Opt-in secret-safe explicit candidate-alias resolution counts. */
  candidateAlias?: CandidateAliasReport;
  /** Opt-in secret-safe local-refinement sufficiency report. */
  localSufficiency?: LocalRefinementSufficiencyReport;
  /** Opt-in secret-safe conservative multi-pass merge counts. */
  activeMerge?: ActiveMergeReport;
  /** Opt-in secret-safe FoveaFocus width/depth summary. */
  foveaFocus?: FoveaFocusSummary;
  /** Opt-in secret-safe prior state for the next frame; never contains labels or payloads. */
  foveaState?: FoveaFocusState;
  elements: GroundedElement[];
  degraded: boolean;
  error?: string;
  latencyMs: number;
  strategy: string;
  coordinateSpace?: 'original' | 'encoded';
  passes: GroundingSpinePass[];
  localRefine?: LocalRefinementReport;
  unresolvedLabels: string[];
  notes: string[];
}

const DEFAULT_MAX_PASSES = 1;
const MAX_MAX_PASSES = 3;
const LOW_CONFIDENCE = 0.6;
const ROI_EXPAND = 0.5;
const CONSERVATIVE_CONFIDENCE_DELTA = 0.15;

const foldLabel = normalizeCandidateLabel;

function validBox(box: Bbox | null | undefined): box is Bbox {
  if (!box) return false;
  return [box.x0, box.y0, box.x1, box.y1].every(value => typeof value === 'number' && Number.isFinite(value))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

function shiftElements(elements: readonly GroundedElement[], roi: Bbox): GroundedElement[] {
  return elements.map(element => ({
    ...element,
    bbox: {
      x0: element.bbox.x0 + roi.x0,
      y0: element.bbox.y0 + roi.y0,
      x1: element.bbox.x1 + roi.x0,
      y1: element.bbox.y1 + roi.y0,
    },
    center: {
      x: element.center.x + roi.x0,
      y: element.center.y + roi.y0,
    },
  }));
}

function shiftBox(box: Bbox, dx: number, dy: number): Bbox {
  return { x0: box.x0 + dx, y0: box.y0 + dy, x1: box.x1 + dx, y1: box.y1 + dy };
}

function shiftPlan(plan: ActiveRoiPlan, dx: number, dy: number): ActiveRoiPlan {
  return {
    ...plan,
    roi: shiftBox(plan.roi, dx, dy),
    targets: plan.targets.map(target => ({ ...target, bbox: shiftBox(target.bbox, dx, dy), signals: [...target.signals] })),
    notes: [...plan.notes],
  };
}

function shiftFoveaPlan(plan: FoveaFocusPlan, dx: number, dy: number): FoveaFocusPlan {
  return {
    ...plan,
    roi: shiftBox(plan.roi, dx, dy),
    center: { x: plan.center.x + dx, y: plan.center.y + dy },
    notes: [...plan.notes],
  };
}

function normalizeFoveaState(state: FoveaFocusState | null | undefined): FoveaFocusState | null {
  const plan = state?.plan;
  if (!plan || !validBox(plan.roi)
      || !Number.isFinite(plan.center?.x) || !Number.isFinite(plan.center?.y)
      || !Number.isInteger(plan.depth) || plan.depth < 1 || plan.depth > MAX_MAX_PASSES
      || !['fovea-width', 'fovea-depth', 'fovea-consistency'].includes(plan.reason)) return null;
  return {
    plan: {
      reason: plan.reason,
      roi: { ...plan.roi },
      clusterId: typeof plan.clusterId === 'string' ? plan.clusterId : '',
      center: { ...plan.center },
      densityWarp: Number.isFinite(plan.densityWarp) ? plan.densityWarp : 1,
      depth: plan.depth,
      consistency: Number.isFinite(plan.consistency) ? Math.max(0, Math.min(1, plan.consistency)) : 0,
      score: Number.isFinite(plan.score) ? plan.score : 0,
      notes: Array.isArray(plan.notes) ? plan.notes.filter(note => typeof note === 'string').slice(0, 8) : [],
    },
  };
}

function relativeFoveaState(state: FoveaFocusState | null, origin: Bbox | null): FoveaFocusState | null {
  if (!state) return null;
  return {
    plan: origin
      ? shiftFoveaPlan(state.plan, -origin.x0, -origin.y0)
      : { ...state.plan, roi: { ...state.plan.roi }, center: { ...state.plan.center }, notes: [...state.plan.notes] },
  };
}

function relativeHistory(history: readonly ActiveRoiHistoryEntry[], origin: Bbox | null): ActiveRoiHistoryEntry[] {
  if (!origin) return history.filter(entry => validBox(entry?.roi)).map(entry => ({ ...entry, roi: { ...entry.roi } }));
  return history.map(entry => {
    if (!validBox(entry?.roi)) return null;
    const roi = shiftBox(entry.roi, -origin.x0, -origin.y0);
    return validBox(roi) ? { ...entry, roi } : null;
  }).filter((entry): entry is ActiveRoiHistoryEntry => entry !== null);
}

function relativeResiduals(residuals: readonly ActiveRoiResidualTarget[] | undefined, origin: Bbox | null): ActiveRoiResidualTarget[] {
  if (!Array.isArray(residuals)) return [];
  return residuals.map(target => {
    if (!target || !validBox(target.bbox)) return null;
    const bbox = origin ? shiftBox(target.bbox, -origin.x0, -origin.y0) : { ...target.bbox };
    return validBox(bbox) ? { ...target, bbox } : null;
  }).filter((target): target is ActiveRoiResidualTarget => target !== null);
}

function mergeElements(
  primary: readonly GroundedElement[],
  secondary: readonly GroundedElement[],
  conservative: boolean,
  localElements: readonly LocalElement[],
  resolveLabel?: (label: string) => string | null,
): { elements: GroundedElement[]; report: ActiveMergeReport } {
  const merged = [...primary];
  const report: ActiveMergeReport = {
    comparisons: 0,
    primaryRetained: 0,
    secondaryAdopted: 0,
    secondaryAdded: 0,
    confidenceImproved: 0,
    locallyVerified: 0,
  };
  for (const element of secondary) {
    const label = foldLabel(element.label);
    const matches = label === ''
      ? []
      : merged.map((item, index) => ({ item, index }))
        .filter(entry => foldLabel(entry.item.label) === label);
    if (matches.length === 0) {
      merged.push(element);
      report.secondaryAdded++;
      continue;
    }
    if (!conservative) {
      for (const match of [...matches].sort((a, b) => b.index - a.index)) merged.splice(match.index, 1);
      merged.push(element);
      report.secondaryAdopted++;
      continue;
    }

    report.comparisons++;
    const primaryBest = matches.reduce((best, entry) =>
      entry.item.confidence > best.item.confidence ? entry : best,
    );
    const confidenceImproved = Number.isFinite(element.confidence)
      && Number.isFinite(primaryBest.item.confidence)
      && element.confidence >= primaryBest.item.confidence + CONSERVATIVE_CONFIDENCE_DELTA;
    const planningLabel = resolveLabel ? resolveLabel(element.label) ?? element.label : element.label;
    const localBox = uniqueLocalBox(localElements, planningLabel);
    const locallyVerified = localBox !== null && iou(element.bbox, localBox) >= 0.5;
    if (confidenceImproved || locallyVerified) {
      for (const match of [...matches].sort((a, b) => b.index - a.index)) merged.splice(match.index, 1);
      merged.push(element);
      report.secondaryAdopted++;
      if (confidenceImproved) report.confidenceImproved++;
      if (locallyVerified) report.locallyVerified++;
    } else {
      report.primaryRetained++;
    }
  }
  return {
    elements: nmsElements(merged).map((item, index) => ({ ...item, id: `e${index + 1}` })),
    report,
  };
}

function labelCoverage(elements: readonly GroundedElement[], candidateLabels: readonly string[]): {
  missing: string[];
  lowConfidence: GroundedElement[];
  ambiguous: GroundedElement[];
} {
  const counts = new Map<string, number>();
  for (const element of elements) {
    const label = foldLabel(element.label);
    if (label !== '') counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const missing = candidateLabels.filter(label => !counts.has(foldLabel(label)));
  const lowConfidence = elements.filter(element => element.confidence < LOW_CONFIDENCE);
  const ambiguous = elements.filter(element => (counts.get(foldLabel(element.label)) ?? 0) > 1);
  return { missing, lowConfidence, ambiguous };
}

function uniqueLocalBox(local: readonly LocalElement[], label: string): Bbox | null {
  const matches = local.filter(element => foldLabel(element.label) === foldLabel(label) && validBox(element.bbox));
  if (matches.length !== 1) return null;
  return matches[0]!.bbox;
}

function uniqueCandidateLabelCount(elements: readonly GroundedElement[], candidateLabels: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const element of elements) {
    const label = foldLabel(element.label);
    if (label !== '') counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return candidateLabels.filter(label => counts.get(foldLabel(label)) === 1).length;
}

function localDisagreementBox(
  elements: readonly GroundedElement[],
  candidateLabels: readonly string[],
  local: readonly LocalElement[],
): Bbox | null {
  for (const label of candidateLabels) {
    const localBox = uniqueLocalBox(local, label);
    if (!localBox) continue;
    const matches = elements.filter(element => foldLabel(element.label) === foldLabel(label));
    if (matches.length !== 1) continue;
    if (iou(matches[0]!.bbox, localBox) < 0.5) return localBox;
  }
  return null;
}

function activePassPlan(
  result: GroundingResult,
  candidateLabels: readonly string[],
  local: readonly LocalElement[],
  foveaCenter: { x: number; y: number } | undefined,
  width: number,
  height: number,
): { reason: GroundingPassReason; roi: Bbox } | null {
  const coverage = labelCoverage(result.elements, candidateLabels);
  let reason: GroundingPassReason | null = null;
  let target: Bbox | null = null;
  if (coverage.missing.length > 0) {
    reason = 'missing-label';
    for (const label of coverage.missing) {
      target = uniqueLocalBox(local, label);
      if (target) break;
    }
  } else if (coverage.ambiguous.length > 0) {
    reason = 'ambiguous';
    target = coverage.ambiguous[0]?.bbox ?? null;
  } else {
    target = localDisagreementBox(result.elements, candidateLabels, local);
    if (target) reason = 'local-disagreement';
  }
  if (!reason && coverage.lowConfidence.length > 0) {
    reason = 'low-confidence';
    const element = coverage.lowConfidence[0]!;
    target = uniqueLocalBox(local, element.label) ?? element.bbox;
  }
  if (!reason) return null;
  if (!target && foveaCenter) {
    const size = Math.min(width, height) * 0.5;
    target = {
      x0: foveaCenter.x * width - size / 2,
      y0: foveaCenter.y * height - size / 2,
      x1: foveaCenter.x * width + size / 2,
      y1: foveaCenter.y * height + size / 2,
    };
  }
  const roi = target ? expandRoi(target, ROI_EXPAND, width, height) : null;
  return roi ? { reason, roi } : null;
}

async function cropWithSharp(image: Buffer, roi: Bbox): Promise<Buffer | null> {
  try {
    const sharp = await getSharp();
    return await sharp(image)
      .extract({ left: roi.x0, top: roi.y0, width: roi.x1 - roi.x0, height: roi.y1 - roi.y0 })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

/**
 * Run the unified grounding pipeline. The default is a single VLM pass plus the
 * same conservative local refinement used by autonomy perception. Opt-in active
 * perception adds bounded ROI passes when candidate labels are missing, ambiguous,
 * or low confidence; every pass remains independently auditable.
 */
export async function runGroundingSpine(opts: GroundingSpineOptions): Promise<GroundingSpineResult> {
  const startedAt = Date.now();
  const passes: GroundingSpinePass[] = [];
  const fail = (error: string, strategy = 'grounding-spine'): GroundingSpineResult => ({
    ok: false,
    rawElements: [],
    elements: [],
    degraded: false,
    error,
    latencyMs: Date.now() - startedAt,
    strategy,
    passes,
    unresolvedLabels: [],
    notes: [],
  });
  if (!Buffer.isBuffer(opts.image) || opts.image.length === 0
      || !Number.isFinite(opts.width) || !Number.isFinite(opts.height)
      || opts.width < 1 || opts.height < 1) {
    return fail('grounding spine image or dimensions are invalid');
  }
  const requestedMax = Number.isFinite(opts.maxPasses) ? Math.floor(opts.maxPasses as number) : DEFAULT_MAX_PASSES;
  const maxPasses = Math.max(1, Math.min(MAX_MAX_PASSES, requestedMax));
  const active = opts.activePerception === true && maxPasses > 1;
  const useActiveRoiPlanner = opts.activeRoiPlanner === true && active;
  const useFoveaFocus = opts.foveaFocus === true && active;
  const roiHistory: ActiveRoiHistoryEntry[] = (Array.isArray(opts.activeRoiHistory) ? opts.activeRoiHistory : [])
    .filter(entry => validBox(entry?.roi))
    .map(entry => ({ ...entry, roi: { ...entry.roi } }));
  const candidateLabels = normalizeGroundingCandidateLabels(opts.candidateLabels);
  const localForRoi = Array.isArray(opts.localElements) ? opts.localElements : [];
  const structuredLocal = localForRoi.filter(element =>
    (typeof element.role === 'string' && element.role !== '')
    || (opts.ocrAnchorRefinement === true && element.source === 'ocr'));
  const candidateScopeEnabled = opts.candidateScoped === true && candidateLabels.length > 0;
  const aliasResolution = candidateScopeEnabled && Array.isArray(opts.candidateAliases) && opts.candidateAliases.length > 0
    ? resolveCandidateAliases(candidateLabels, opts.candidateAliases)
    : null;
  const aliasApplied = aliasResolution?.report.applied === true;
  const planningCandidateLabels = aliasApplied
    ? candidateLabels.map(label => aliasResolution!.resolve(label) ?? label)
    : candidateLabels;
  const planningLocalForRoi = aliasApplied
    ? localForRoi.map(element => ({ ...element, label: aliasResolution!.resolve(element.label) ?? element.label }))
    : localForRoi;
  const planningLocal = aliasApplied
    ? structuredLocal.map(element => ({ ...element, label: aliasResolution!.resolve(element.label) ?? element.label }))
    : structuredLocal;
  const planningElements = (elements: readonly GroundedElement[]): GroundedElement[] => aliasApplied
    ? elements.map(element => ({ ...element, label: aliasResolution!.resolve(element.label) ?? element.label }))
    : [...elements];
  const originalLabelForPlanningKey = (key: string): string =>
    candidateLabels.find(label => (aliasResolution?.resolve(label) ?? foldLabel(label)) === key) ?? key;
  const unresolvedFor = (elements: readonly GroundedElement[]): string[] =>
    labelCoverage(planningElements(elements), planningCandidateLabels).missing.map(originalLabelForPlanningKey);
  const localSufficiencyEnabled = opts.localRefinementSufficiency === true && candidateLabels.length > 0;
  const crop = opts.crop ?? cropWithSharp;
  let currentImage = opts.image;
  let currentWidth = Math.floor(opts.width);
  let currentHeight = Math.floor(opts.height);
  let currentRoi: Bbox | null = null;
  let currentReason: GroundingPassReason = 'initial';
  let currentPlan: ActiveRoiPlan | null = null;
  const priorFoveaState = normalizeFoveaState(opts.foveaState);
  let currentFoveaState: FoveaFocusState | null = priorFoveaState;
  let currentFoveaReport: FoveaFocusReport | undefined;
  let executedFoveaState: FoveaFocusState | null = null;
  const foveaReports: FoveaFocusReport[] = [];
  let merged: GroundedElement[] = [];
  let firstPassElements: GroundedElement[] = [];
  let lastCoordinateSpace: 'original' | 'encoded' | undefined;
  let localSufficiency: LocalRefinementSufficiencyReport | undefined;
  let activeMerge: ActiveMergeReport | undefined = opts.conservativeActiveMerge === true
    ? { comparisons: 0, primaryRetained: 0, secondaryAdopted: 0, secondaryAdded: 0, confidenceImproved: 0, locallyVerified: 0 }
    : undefined;

  for (let index = 1; index <= maxPasses; index++) {
    const result = await groundElements(currentImage, {
      bypassModelCache: opts.bypassModelCache,
      ...(opts.client ? { client: opts.client } : {}),
      ...(index === 1 && opts.verifyClient ? { verifyClient: opts.verifyClient } : {}),
      ...(index === 1 && opts.verifyGate !== undefined ? { verifyGate: opts.verifyGate } : {}),
      ...(index === 1 && opts.verifyTaskId ? { verifyTaskId: opts.verifyTaskId } : {}),
      ...(opts.declareSize !== false ? { width: currentWidth, height: currentHeight } : {}),
      ...(opts.question ? { question: opts.question } : {}),
      ...(candidateLabels.length > 0 ? { candidateLabels } : {}),
      ...(index === 1 && opts.foveaCenter ? { foveaCenter: opts.foveaCenter } : {}),
      ...(opts.coordinateSpace ? { coordinateSpace: opts.coordinateSpace } : {}),
      verifyGate: index === 1 ? opts.verifyGate : false,
    });
    passes.push({ index, reason: currentReason, roi: currentRoi, result, ...(currentPlan ? { plan: currentPlan } : {}), ...(currentFoveaReport ? { fovea: currentFoveaReport } : {}) });
    if (currentFoveaReport) {
      foveaReports.push(currentFoveaReport);
      if (currentFoveaState) executedFoveaState = currentFoveaState;
    }
    if (!result.ok) {
      if (index === 1) return fail(result.error ?? 'initial grounding failed', result.strategy);
      break; // optional active pass is a gain, never a reason to discard the primary result
    }
    lastCoordinateSpace = result.coordinateSpace;
    const shifted = currentRoi ? shiftElements(result.elements, currentRoi) : result.elements;
    if (index === 1) {
      merged = [...shifted];
      firstPassElements = [...shifted];
    } else {
      const merge = mergeElements(
        merged,
        shifted,
        opts.conservativeActiveMerge === true,
        planningLocalForRoi,
        aliasResolution?.resolve,
      );
      merged = merge.elements;
      if (activeMerge) {
        activeMerge.comparisons += merge.report.comparisons;
        activeMerge.primaryRetained += merge.report.primaryRetained;
        activeMerge.secondaryAdopted += merge.report.secondaryAdopted;
        activeMerge.secondaryAdded += merge.report.secondaryAdded;
        activeMerge.confidenceImproved += merge.report.confidenceImproved;
        activeMerge.locallyVerified += merge.report.locallyVerified;
      }
    }
    if (localSufficiencyEnabled) {
      const uniqueVlmLabelCount = uniqueCandidateLabelCount(planningElements(merged), planningCandidateLabels);
      const uniqueLocalLabelCount = planningCandidateLabels.filter(label => uniqueLocalBox(planningLocal, label) !== null).length;
      const sufficient = uniqueVlmLabelCount === candidateLabels.length && uniqueLocalLabelCount === candidateLabels.length;
      const skippedPasses = sufficient && active && index < maxPasses ? maxPasses - index : 0;
      localSufficiency = {
        candidateLabelCount: candidateLabels.length,
        uniqueVlmLabelCount,
        uniqueLocalLabelCount,
        sufficient,
        skippedPasses,
      };
      if (skippedPasses > 0) break;
    }
    if (!active || index >= maxPasses) break;
    const localForCurrent = currentRoi
      ? planningLocalForRoi.map(element => ({
        ...element,
        bbox: {
          x0: element.bbox.x0 - currentRoi!.x0,
          y0: element.bbox.y0 - currentRoi!.y0,
          x1: element.bbox.x1 - currentRoi!.x0,
          y1: element.bbox.y1 - currentRoi!.y0,
        },
      })).filter(element => validBox(element.bbox))
      : planningLocalForRoi;
    let nextPlan: { reason: GroundingPassReason; roi: Bbox } | null = null;
    let nextActivePlan: ActiveRoiPlan | null = null;
    let nextFoveaState: FoveaFocusState | null = null;
    let nextFoveaReport: FoveaFocusReport | undefined;
    const legacyNextPlan = activePassPlan(
      { ...result, elements: planningElements(result.elements) },
      planningCandidateLabels,
      localForCurrent,
      currentRoi ? undefined : opts.foveaCenter,
      currentWidth,
      currentHeight,
    );
    if (useFoveaFocus && legacyNextPlan) {
      try {
        const selected = planFoveaFocus({
          width: currentWidth,
          height: currentHeight,
          candidateLabels: planningCandidateLabels,
          elements: planningElements(result.elements),
          localElements: localForCurrent,
          history: relativeHistory(roiHistory, currentRoi),
          previous: relativeFoveaState(currentFoveaState, currentRoi),
          maxDepth: maxPasses,
          maxWidthCandidates: Math.min(4, Math.max(1, maxPasses - index)),
        });
        if (selected) {
          nextPlan = { reason: selected.plan.reason, roi: selected.plan.roi };
          nextFoveaReport = selected.report;
          nextFoveaState = {
            plan: currentRoi
              ? shiftFoveaPlan(selected.plan, currentRoi.x0, currentRoi.y0)
              : selected.plan,
          };
        }
      } catch { /* FoveaFocus is opt-in; fall back to the existing active planners. */ }
    }
    if (!nextPlan && useActiveRoiPlanner) {
      try {
        const planned = planActiveRoi({
          width: currentWidth,
          height: currentHeight,
          candidateLabels: planningCandidateLabels,
          elements: planningElements(result.elements),
          localElements: localForCurrent,
          foveaCenter: currentRoi ? undefined : opts.foveaCenter,
          history: relativeHistory(roiHistory, currentRoi),
          residualTargets: relativeResiduals(opts.activeRoiResidualTargets, currentRoi),
        });
        if (planned) {
          nextActivePlan = currentRoi ? shiftPlan(planned, currentRoi.x0, currentRoi.y0) : planned;
          nextPlan = { reason: planned.reason, roi: planned.roi };
        }
      } catch { /* planner is opt-in; fall back to the legacy active plan */ }
    }
    if (!nextPlan) nextPlan = legacyNextPlan;
    if (!nextPlan) break;
    const nextImage = await crop(currentImage, nextPlan.roi);
    if (!nextImage) break;
    const previousRoi = currentRoi as Bbox | null;
    currentImage = nextImage;
    currentWidth = nextPlan.roi.x1 - nextPlan.roi.x0;
    currentHeight = nextPlan.roi.y1 - nextPlan.roi.y0;
    currentRoi = previousRoi ? shiftBox(nextPlan.roi, previousRoi.x0, previousRoi.y0) : nextPlan.roi;
    currentReason = nextPlan.reason;
    currentPlan = nextActivePlan;
    currentFoveaState = nextFoveaState;
    currentFoveaReport = nextFoveaReport;
    if (nextActivePlan) {
      roiHistory.push({
        roi: { ...nextActivePlan.roi },
        reason: nextActivePlan.reason,
        unresolvedLabels: unresolvedFor(result.elements),
      });
    } else if (nextFoveaState) {
      roiHistory.push({
        roi: { ...nextFoveaState.plan.roi },
        reason: nextFoveaState.plan.reason,
        unresolvedLabels: unresolvedFor(result.elements),
      });
    }
  }

  const exactCandidateKeys = new Set(candidateLabels.map(foldLabel));
  const candidateElements = candidateScopeEnabled
    ? aliasResolution
      ? aliasResolution.report.applied
        ? merged.filter(element => aliasResolution.matches(element.label))
        : merged
      : merged.filter(element => exactCandidateKeys.has(foldLabel(element.label)))
    : merged;
  const candidateFilter = candidateScopeEnabled ? {
    candidateLabelCount: candidateLabels.length,
    inputCount: merged.length,
    outputCount: candidateElements.length,
    removedCount: merged.length - candidateElements.length,
  } : undefined;
  const refinement = refineGroundedElementsWithLocal(
    candidateElements,
    structuredLocal,
    aliasResolution?.report.applied ? {
      resolveLabel: aliasResolution.resolve,
      consolidateDuplicateCanonical: opts.candidateAliasDuplicateConsolidation === true,
    } : undefined,
  );
  const unresolvedLabels = unresolvedFor(refinement.elements);
  const notes: string[] = [];
  if (candidateScopeEnabled) {
    notes.push('grounding-candidate-scope:1');
    notes.push(`grounding-candidate-scope-removed:${candidateFilter!.removedCount}`);
  }
  if (aliasResolution) {
    notes.push('grounding-candidate-alias:1');
    if (!aliasResolution.report.applied) notes.push('grounding-candidate-alias-noop:1');
    if (aliasResolution.report.ambiguousCandidateCount > 0) {
      notes.push(`grounding-candidate-alias-ambiguous:${aliasResolution.report.ambiguousCandidateCount}`);
    }
  }
  if (refinement.report.duplicateGroups !== undefined) {
    notes.push(`grounding-candidate-alias-consolidate:${refinement.report.duplicateGroups}/${refinement.report.consolidatedGroups ?? 0}/${refinement.report.consolidatedElements ?? 0}/${refinement.report.ambiguousDuplicateGroups ?? 0}`);
  }
  if (opts.ocrAnchorRefinement === true) notes.push('grounding-ocr-anchor-refinement:1');
  if (localSufficiency?.sufficient) notes.push('grounding-local-sufficiency:1');
  if ((localSufficiency?.skippedPasses ?? 0) > 0) notes.push(`grounding-local-sufficiency-skip:${localSufficiency!.skippedPasses}`);
  if (activeMerge) {
    notes.push('grounding-conservative-active-merge:1');
    notes.push(`grounding-conservative-active-merge-counts:${activeMerge.comparisons}/${activeMerge.primaryRetained}/${activeMerge.secondaryAdopted}/${activeMerge.secondaryAdded}/${activeMerge.confidenceImproved}/${activeMerge.locallyVerified}`);
  }
  if (passes.length > 1) notes.push(`grounding-active-perception:${passes.length - 1}`);
  if (useActiveRoiPlanner && passes.some(pass => pass.plan !== undefined)) notes.push('grounding-active-roi-planner:1');
  const sharedRoiPasses = passes.filter(pass => pass.plan !== undefined && pass.plan.targets.length > 1).length;
  if (sharedRoiPasses > 0) notes.push(`grounding-active-roi-shared:${sharedRoiPasses}`);
  const predictiveRoiPasses = passes.filter(pass =>
    pass.plan?.targets.some(target => target.signals.includes('predictive-residual')),
  ).length;
  if (predictiveRoiPasses > 0) notes.push(`grounding-active-roi-predictive-residual:${predictiveRoiPasses}`);
  const foveaFocus: FoveaFocusSummary | undefined = useFoveaFocus
    ? {
        passCount: foveaReports.length,
        sampleCount: foveaReports.reduce((max, report) => Math.max(max, report.sampleCount), 0),
        usedSampleCount: foveaReports.reduce((max, report) => Math.max(max, report.usedSampleCount), 0),
        omittedSampleCount: foveaReports.reduce((max, report) => Math.max(max, report.omittedSampleCount), 0),
        clusterCount: foveaReports.reduce((max, report) => Math.max(max, report.clusterCount), 0),
        widthCandidates: foveaReports.reduce((max, report) => Math.max(max, report.widthCandidates), 0),
        maxDepth: foveaReports.reduce((max, report) => Math.max(max, report.depth), 0),
        refinements: foveaReports.filter(report => report.depth > 1).length,
        minConsistency: foveaReports.length > 0
          ? Math.min(...foveaReports.map(report => report.consistency))
          : 1,
        notes: foveaReports.length > 0 ? ['width-search', 'depth-refinement'] : ['no-active-signal'],
      }
    : undefined;
  if (foveaFocus) {
    notes.push('grounding-fovea-focus:1');
    notes.push(`grounding-fovea-width:${foveaFocus.widthCandidates}`);
    notes.push(`grounding-fovea-depth:${foveaFocus.refinements}`);
    if (foveaFocus.passCount === 0) notes.push('grounding-fovea-focus-idle:1');
  }
  let crossFrameState: FoveaFocusState | null = null;
  if (useFoveaFocus && opts.foveaCrossFrame === true) {
    notes.push('grounding-fovea-cross-frame:1');
    if (priorFoveaState) notes.push('grounding-fovea-prior:1');
    crossFrameState = executedFoveaState;
    if (!crossFrameState && firstPassElements.length > 0) {
      try {
        const selected = planFoveaFocus({
          width: Math.floor(opts.width),
          height: Math.floor(opts.height),
          candidateLabels: planningCandidateLabels,
          elements: planningElements(firstPassElements),
          localElements: planningLocal,
          maxDepth: maxPasses,
          maxWidthCandidates: Math.min(4, Math.max(1, maxPasses - 1)),
        });
        if (selected) crossFrameState = { plan: selected.plan };
      } catch { /* cross-frame state is opt-in and fail-soft. */ }
    }
    if (crossFrameState) notes.push(`grounding-fovea-state-depth:${crossFrameState.plan.depth}`);
  }
  if (unresolvedLabels.length > 0) notes.push(`grounding-unresolved-labels:${unresolvedLabels.length}`);
  return {
    ok: true,
    rawElements: merged,
    ...(candidateScopeEnabled ? { candidateElements, candidateFilter } : {}),
    ...(aliasResolution ? { candidateAlias: aliasResolution.report } : {}),
    ...(localSufficiency ? { localSufficiency } : {}),
    ...(activeMerge ? { activeMerge } : {}),
    ...(foveaFocus ? { foveaFocus } : {}),
    ...(crossFrameState ? { foveaState: crossFrameState } : {}),
    elements: refinement.elements,
    degraded: false,
    latencyMs: Date.now() - startedAt,
    strategy: passes.map(pass => pass.result.strategy).join('+'),
    ...(lastCoordinateSpace ? { coordinateSpace: lastCoordinateSpace } : {}),
    passes,
    ...(refinement.report.refined > 0 || structuredLocal.length > 0 ? { localRefine: refinement.report } : {}),
    unresolvedLabels,
    notes,
  };
}
