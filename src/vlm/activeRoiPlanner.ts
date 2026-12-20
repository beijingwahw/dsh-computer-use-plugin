// Frontier Active ROI Planner: deterministic, bounded selection of the next
// high-information grounding crop. It never calls a model or executes actions.
import type { Bbox } from './codec';
import {
  bboxArea, clampRoiBox, expandRoiBox, intersectionArea, iouBbox, maxRoiCoverage, unionBox, validRoiBox,
} from './bbox';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import { clampUnit as clamp01 } from '../dialects/numbers';
import { foldLabel } from './elementFields';
import type { GroundedElement } from './grounding';
import type { LocalElement } from './arbitration';

export type ActiveRoiSignal =
  | 'missing-label'
  | 'ambiguous'
  | 'low-confidence'
  | 'local-disagreement'
  | 'predictive-residual'
  | 'fovea-prior';

export type ActiveRoiReason =
  | 'missing-label'
  | 'ambiguous'
  | 'low-confidence'
  | 'local-disagreement'
  | 'shared-multi-target'
  | 'predictive-residual';

export interface ActiveRoiTarget {
  label: string;
  bbox: Bbox;
  weight: number;
  signals: ActiveRoiSignal[];
}

export interface ActiveRoiPlan {
  reason: ActiveRoiReason;
  roi: Bbox;
  targets: ActiveRoiTarget[];
  score: number;
  informationGain: number;
  cost: number;
  notes: string[];
}

export interface ActiveRoiHistoryEntry {
  roi: Bbox;
  reason?: string;
  unresolvedLabels?: readonly string[];
}

export interface ActiveRoiResidualTarget {
  label: string;
  bbox: Bbox;
  weight?: number;
}

export interface ActiveRoiPlannerInput {
  width: number;
  height: number;
  candidateLabels?: readonly string[];
  elements?: readonly GroundedElement[];
  localElements?: readonly LocalElement[];
  foveaCenter?: { x: number; y: number };
  history?: readonly ActiveRoiHistoryEntry[];
  residualTargets?: readonly ActiveRoiResidualTarget[];
  maxTargets?: number;
  maxRoiAreaRatio?: number;
  maxRoiSpanRatio?: number;
  minRoiSize?: number;
  expand?: number;
}

interface MutableTarget extends ActiveRoiTarget {
  key: string;
}

interface RoiCandidate {
  targets: MutableTarget[];
  roi: Bbox;
  informationGain: number;
  cost: number;
  score: number;
  areaRatio: number;
  notes: string[];
}

const DEFAULT_MAX_TARGETS = 8;
const MAX_CANDIDATES = 64;
const DEFAULT_MAX_ROI_AREA_RATIO = 0.25;
const DEFAULT_MAX_ROI_SPAN_RATIO = 0.75;
const DEFAULT_MIN_ROI_SIZE = 32;
const DEFAULT_EXPAND = 0.5;
const LOW_CONFIDENCE = 0.6;
const HIGH_CONFIDENCE = 0.8;
const LOCAL_DISAGREEMENT_IOU = 0.5;
const RESIDUAL_CORROBORATION_OVERLAP = 0.25;
const REQUEST_COST = 0.05;

function overlapCoefficient(a: Bbox, b: Bbox): number {
  const intersection = intersectionArea(a, b);
  const denominator = Math.min(bboxArea(a), bboxArea(b));
  return denominator > 0 ? intersection / denominator : 0;
}

function targetKey(label: string, box: Bbox): string {
  return `${foldLabel(label)}\u0000${box.x0},${box.y0},${box.x1},${box.y1}`;
}

function addTarget(
  targets: Map<string, MutableTarget>,
  label: unknown,
  box: Bbox | null | undefined,
  weight: unknown,
  signal: ActiveRoiSignal,
  width: number,
  height: number,
): void {
  if (!validRoiBox(box)) return;
  const clean = clampRoiBox(box, width, height);
  if (!clean) return;
  const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 128) : '';
  const cleanWeight = typeof weight === 'number' && Number.isFinite(weight) ? clamp01(weight) : 0.5;
  const key = targetKey(cleanLabel, clean);
  const existing = targets.get(key);
  if (existing) {
    existing.weight = Math.max(existing.weight, cleanWeight);
    if (!existing.signals.includes(signal)) existing.signals.push(signal);
    existing.signals.sort(compareCodePoints);
    return;
  }
  targets.set(key, { key, label: cleanLabel, bbox: clean, weight: cleanWeight, signals: [signal] });
}

function uniqueLocalBoxes(local: readonly LocalElement[]): Map<string, Bbox> {
  const grouped = new Map<string, Bbox[]>();
  for (const element of local) {
    if (!validRoiBox(element?.bbox)) continue;
    const label = foldLabel(element?.label);
    if (label === '') continue;
    const list = grouped.get(label) ?? [];
    list.push(element.bbox);
    grouped.set(label, list);
  }
  const out = new Map<string, Bbox>();
  for (const [label, boxes] of grouped) if (boxes.length === 1) out.set(label, boxes[0]!);
  return out;
}

function historyNovelty(box: Bbox, history: readonly ActiveRoiHistoryEntry[]): { novelty: number; repeated: boolean } {
  const covered = maxRoiCoverage(box, history);
  return { novelty: clamp01(1 - covered * 0.75), repeated: covered >= 0.8 };
}

function sizeBoost(box: Bbox, width: number, height: number): number {
  const ratio = bboxArea(box) / (width * height);
  if (ratio <= 0.005) return 0.15;
  if (ratio <= 0.02) return 0.08;
  return 0;
}

function collectTargets(input: ActiveRoiPlannerInput, width: number, height: number): {
  targets: MutableTarget[];
  residualNotes: string[];
} {
  const targets = new Map<string, MutableTarget>();
  const labels: Array<{ label: string; key: string }> = [];
  const seenLabels = new Set<string>();
  for (const raw of Array.isArray(input.candidateLabels) ? input.candidateLabels : []) {
    if (typeof raw !== 'string') continue;
    const label = raw.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 128);
    const key = foldLabel(label);
    if (key === '' || seenLabels.has(key)) continue;
    seenLabels.add(key);
    labels.push({ label, key });
  }
  labels.sort((a, b) => compareCodePoints(a.key, b.key));
  const boundedLabels = labels.slice(0, 32);
  const elements = (input.elements ?? []).filter(element => validRoiBox(element?.bbox));
  const local = Array.isArray(input.localElements) ? input.localElements : [];
  const localBoxes = uniqueLocalBoxes(local);
  const residualProvided = Array.isArray(input.residualTargets) && input.residualTargets.length > 0;
  const residualSuppressed = residualProvided && boundedLabels.some(({ key }) => localBoxes.has(key));
  const residualNotes = new Set<string>();
  if (residualSuppressed) residualNotes.add('predictive-residual-suppressed-by-local');
  const counts = new Map<string, number>();
  const byLabel = new Map<string, GroundedElement[]>();
  for (const element of elements) {
    const label = foldLabel(element.label);
    if (label === '') continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
    const list = byLabel.get(label) ?? [];
    list.push(element);
    byLabel.set(label, list);
  }

  let missingWithoutBox = 0;
  for (const { label, key } of boundedLabels) {
    if (counts.has(key)) continue;
    const localBox = localBoxes.get(key);
    if (localBox) addTarget(targets, label, localBox, 0.9, 'missing-label', width, height);
    else missingWithoutBox++;
  }

  for (const [label, count] of counts) {
    if (count <= 1) continue;
    const boxes = (byLabel.get(label) ?? []).map(element => element.bbox);
    const merged = unionBox(boxes);
    const localBox = localBoxes.get(label);
    const displayLabel = (byLabel.get(label) ?? [])[0]?.label ?? label;
    addTarget(targets, displayLabel, localBox ?? merged, localBox ? 0.95 : 0.85, 'ambiguous', width, height);
  }

  for (const element of elements) {
    const confidence = typeof element.confidence === 'number' && Number.isFinite(element.confidence)
      ? clamp01(element.confidence)
      : 0;
    if (confidence >= LOW_CONFIDENCE) continue;
    const label = foldLabel(element.label);
    const localBox = label === '' ? undefined : localBoxes.get(label);
    const weight = (localBox ? 0.65 : 0.55) + (LOW_CONFIDENCE - confidence) * 0.5;
    addTarget(targets, element.label, localBox ?? element.bbox, weight, 'low-confidence', width, height);
  }

  for (const { label, key } of boundedLabels) {
    const localBox = localBoxes.get(key);
    const matches = byLabel.get(key) ?? [];
    if (!localBox || matches.length !== 1) continue;
    if (iouBbox(matches[0]!.bbox, localBox) < LOCAL_DISAGREEMENT_IOU) {
      addTarget(targets, label, localBox, 0.95, 'local-disagreement', width, height);
    }
  }

  if (!residualSuppressed) {
    const candidateKeys = new Set(boundedLabels.map(({ key }) => key));
    for (const residual of input.residualTargets ?? []) {
      if (!residual || typeof residual !== 'object' || !validRoiBox(residual.bbox)) continue;
      const residualBox = clampRoiBox(residual.bbox, width, height);
      if (!residualBox) continue;
      const corroborating = elements.filter(element =>
        (candidateKeys.size === 0 || candidateKeys.has(foldLabel(element.label)))
        && overlapCoefficient(residualBox, element.bbox) >= RESIDUAL_CORROBORATION_OVERLAP,
      );
      if (corroborating.length === 0) {
        residualNotes.add('predictive-residual-uncorroborated');
        continue;
      }
      const uncertain = corroborating.some(element => {
        const confidence = typeof element.confidence === 'number' && Number.isFinite(element.confidence)
          ? clamp01(element.confidence)
          : 0;
        return confidence < HIGH_CONFIDENCE || (counts.get(foldLabel(element.label)) ?? 0) > 1;
      });
      if (!uncertain) {
        residualNotes.add('predictive-residual-already-confident');
        continue;
      }
      addTarget(targets, residual.label, residualBox, residual.weight ?? 0.75, 'predictive-residual', width, height);
    }
  }

  const center = input.foveaCenter;
  if (targets.size === 0 && missingWithoutBox > 0 && center
      && Number.isFinite(center.x) && Number.isFinite(center.y)) {
    const size = Math.min(width, height) * 0.33;
    const x = clamp01(center.x) * width;
    const y = clamp01(center.y) * height;
    addTarget(targets, '', { x0: x - size / 2, y0: y - size / 2, x1: x + size / 2, y1: y + size / 2 }, 0.55, 'fovea-prior', width, height);
  }

  const collected = [...targets.values()]
    .map(target => ({ ...target, weight: clamp01(target.weight + sizeBoost(target.bbox, width, height)) }))
    .sort((a, b) => b.weight - a.weight || compareCodePoints(a.label, b.label)
      || a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0 || a.bbox.x1 - b.bbox.x1 || a.bbox.y1 - b.bbox.y1)
    .slice(0, Math.max(1, Math.min(8, Math.floor(input.maxTargets ?? DEFAULT_MAX_TARGETS))))
    .sort((a, b) => compareCodePoints(a.label, b.label)
      || a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0 || a.bbox.x1 - b.bbox.x1 || a.bbox.y1 - b.bbox.y1);
  return { targets: collected, residualNotes: [...residualNotes].sort() };
}

function reasonFor(targets: readonly MutableTarget[]): ActiveRoiReason {
  if (targets.length > 1) return 'shared-multi-target';
  const signals = new Set(targets.flatMap(target => target.signals));
  if (signals.has('local-disagreement')) return 'local-disagreement';
  if (signals.has('ambiguous')) return 'ambiguous';
  if (signals.has('missing-label')) return 'missing-label';
  if (signals.has('low-confidence')) return 'low-confidence';
  if (signals.has('predictive-residual')) return 'predictive-residual';
  return 'missing-label';
}

function makeCandidate(
  targets: readonly MutableTarget[],
  history: readonly ActiveRoiHistoryEntry[],
  width: number,
  height: number,
  maxAreaRatio: number,
  maxSpanRatio: number,
  minSize: number,
  expand: number,
): RoiCandidate | null {
  if (targets.length === 0) return null;
  const expanded: Bbox[] = [];
  let anyRepeated = false;
  let informationGain = 0;
  for (const target of targets) {
    const novelty = historyNovelty(target.bbox, history);
    const targetRepeated = novelty.repeated;
    if (targetRepeated) anyRepeated = true;
    const box = expandRoiBox(target.bbox, targetRepeated ? expand * 2 : expand, width, height, minSize);
    if (!box) return null;
    expanded.push(box);
    informationGain += target.weight * novelty.novelty;
  }
  const roi = unionBox(expanded);
  if (!roi) return null;
  const areaRatio = bboxArea(roi) / (width * height);
  const spanRatio = Math.max((roi.x1 - roi.x0) / width, (roi.y1 - roi.y0) / height);
  if (areaRatio > maxAreaRatio || spanRatio > maxSpanRatio) return null;
  const cost = areaRatio + REQUEST_COST;
  const notes: string[] = [];
  if (targets.length > 1) notes.push('shared-roi');
  if (anyRepeated) notes.push('repeat-target-expanded');
  if (targets.some(target => target.signals.includes('predictive-residual'))) notes.push('predictive-residual');
  if (targets.some(target => bboxArea(target.bbox) / (width * height) <= 0.02)) notes.push('small-target-boost');
  return {
    targets: [...targets],
    roi,
    informationGain,
    cost,
    score: informationGain / cost,
    areaRatio,
    notes: notes.slice(0, 8),
  };
}

function candidateKey(targets: readonly MutableTarget[]): string {
  return targets.map(target => target.key).sort(compareCodePoints).join('|');
}

function buildCandidates(
  targets: readonly MutableTarget[],
  history: readonly ActiveRoiHistoryEntry[],
  width: number,
  height: number,
  maxAreaRatio: number,
  maxSpanRatio: number,
  minSize: number,
  expand: number,
): RoiCandidate[] {
  const out: RoiCandidate[] = [];
  const seen = new Set<string>();
  const add = (group: MutableTarget[]) => {
    const key = candidateKey(group);
    if (seen.has(key) || out.length >= MAX_CANDIDATES) return;
    const candidate = makeCandidate(group, history, width, height, maxAreaRatio, maxSpanRatio, minSize, expand);
    if (!candidate) return;
    seen.add(key);
    out.push(candidate);
  };
  for (const target of targets) add([target]);
  const ordered = [...targets].sort((a, b) => {
    const acx = (a.bbox.x0 + a.bbox.x1) / 2;
    const bcx = (b.bbox.x0 + b.bbox.x1) / 2;
    const acy = (a.bbox.y0 + a.bbox.y1) / 2;
    const bcy = (b.bbox.y0 + b.bbox.y1) / 2;
    return acx - bcx || acy - bcy || compareCodePoints(a.label, b.label) || compareCodePoints(a.key, b.key);
  });
  for (const seed of ordered) {
    const cluster: MutableTarget[] = [seed];
    while (cluster.length < targets.length) {
      let best: MutableTarget | null = null;
      let bestArea = Number.POSITIVE_INFINITY;
      for (const target of ordered) {
        if (cluster.includes(target)) continue;
        const union = unionBox([...cluster, target].map(item => item.bbox));
        const candidate = makeCandidate([...cluster, target], history, width, height, maxAreaRatio, maxSpanRatio, minSize, expand);
        if (!union || !candidate) continue;
        const candidateArea = bboxArea(union);
        if (candidateArea < bestArea - 1e-9
            || (Math.abs(candidateArea - bestArea) <= 1e-9 && compareCodePoints(target.key, best?.key ?? target.key) < 0)) {
          best = target;
          bestArea = candidateArea;
        }
      }
      if (!best) break;
      cluster.push(best);
      add(cluster);
    }
  }
  return out.sort((a, b) => b.score - a.score || a.areaRatio - b.areaRatio
    || compareCodePoints(candidateKey(a.targets), candidateKey(b.targets))
    || a.roi.x0 - b.roi.x0 || a.roi.y0 - b.roi.y0 || a.roi.x1 - b.roi.x1 || a.roi.y1 - b.roi.y1);
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** Pure, deterministic active-ROI planner. Malformed input fails soft to null. */
export function planActiveRoi(input: ActiveRoiPlannerInput): ActiveRoiPlan | null {
  try {
    if (!input || !Number.isFinite(input.width) || !Number.isFinite(input.height) || input.width < 1 || input.height < 1) return null;
    const width = Math.floor(input.width);
    const height = Math.floor(input.height);
    const maxTargets = Math.floor(boundedNumber(input.maxTargets, DEFAULT_MAX_TARGETS, 1, 8));
    const maxAreaRatio = boundedNumber(input.maxRoiAreaRatio, DEFAULT_MAX_ROI_AREA_RATIO, 0.05, 0.5);
    const maxSpanRatio = boundedNumber(input.maxRoiSpanRatio, DEFAULT_MAX_ROI_SPAN_RATIO, 0.2, 1);
    const minSize = Math.floor(boundedNumber(input.minRoiSize, DEFAULT_MIN_ROI_SIZE, 8, 256));
    const expand = boundedNumber(input.expand, DEFAULT_EXPAND, 0, 2);
    const history = (Array.isArray(input.history) ? input.history : []).filter(entry => validRoiBox(entry?.roi));
    const { targets, residualNotes } = collectTargets({ ...input, maxTargets }, width, height);
    if (targets.length === 0) return null;
    const best = buildCandidates(targets, history, width, height, maxAreaRatio, maxSpanRatio, minSize, expand)[0];
    if (!best) return null;
    const notes = [...best.notes];
    for (const note of residualNotes) if (!notes.includes(note)) notes.push(note);
    return {
      reason: reasonFor(best.targets),
      roi: best.roi,
      targets: best.targets.map(target => ({
        label: target.label,
        bbox: { ...target.bbox },
        weight: Math.round(target.weight * 1_000_000) / 1_000_000,
        signals: [...target.signals],
      })),
      score: Math.round(best.score * 1_000_000) / 1_000_000,
      informationGain: Math.round(best.informationGain * 1_000_000) / 1_000_000,
      cost: Math.round(best.cost * 1_000_000) / 1_000_000,
      notes: notes.slice(0, 8),
    };
  } catch {
    return null;
  }
}



