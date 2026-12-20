// Frontier FoveaFocus planner: deterministic coordinate-cluster width search and
// consistency-gated depth refinement. It never calls a model or executes actions.
import type { Bbox } from './codec';
import {
  bboxArea, clampRoiBox, expandRoi, expandRoiBox, iouBbox, maxRoiCoverage, unionBox, validRoiBox,
} from './bbox';
import { compareText as compareCodePoints } from '../dialects/textOrder';
import { clampUnit as clamp01 } from '../dialects/numbers';
import { foldLabel } from './elementFields';
import type { GroundedElement } from './grounding';
import type { LocalElement } from './arbitration';
import type { ActiveRoiHistoryEntry } from './activeRoiPlanner';

export type FoveaFocusReason = 'fovea-width' | 'fovea-depth' | 'fovea-consistency';

export interface FoveaFocusPlan {
  reason: FoveaFocusReason;
  roi: Bbox;
  clusterId: string;
  center: { x: number; y: number };
  densityWarp: number;
  depth: number;
  consistency: number;
  score: number;
  notes: string[];
}

export interface FoveaFocusReport {
  sampleCount: number;
  usedSampleCount: number;
  omittedSampleCount: number;
  clusterCount: number;
  omittedClusterCount: number;
  widthCandidates: number;
  selectedClusterId: string;
  depth: number;
  maxDepth: number;
  consistency: number;
  densityWarp: number;
  roiAreaRatio: number;
  notes: string[];
}

export interface FoveaFocusState {
  plan: FoveaFocusPlan;
}

export interface FoveaFocusInput {
  width: number;
  height: number;
  elements?: readonly GroundedElement[];
  candidateLabels?: readonly string[];
  localElements?: readonly LocalElement[];
  history?: readonly ActiveRoiHistoryEntry[];
  previous?: FoveaFocusState | null;
  maxWidthCandidates?: number;
  maxDepth?: number;
  minRoiSize?: number;
  maxRoiAreaRatio?: number;
  clusterRadius?: number;
  contextExpand?: number;
}

export interface FoveaFocusSelection {
  plan: FoveaFocusPlan;
  report: FoveaFocusReport;
}

interface Sample {
  labelKey: string;
  confidence: number;
  candidateHit: boolean;
  bbox: Bbox;
  center: { x: number; y: number };
}

interface Cluster {
  samples: Sample[];
  bbox: Bbox;
  center: { x: number; y: number };
  meanConfidence: number;
  candidateHits: number;
  densityWarp: number;
  localVerified: boolean;
}

interface RankedCluster {
  cluster: Cluster;
  clusterId: string;
  roi: Bbox;
  areaRatio: number;
  novelty: number;
  depth: number;
  consistency: number;
  reason: FoveaFocusReason;
  score: number;
}

const MAX_SAMPLES = 64;
const MAX_CLUSTERS = 8;
const DEFAULT_WIDTH_CANDIDATES = 4;
const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_MIN_ROI_SIZE = 48;
const DEFAULT_MAX_ROI_AREA_RATIO = 0.16;
const DEFAULT_CLUSTER_RADIUS_RATIO = 0.055;
const DEFAULT_CONTEXT_EXPAND = 0.65;
const CONSISTENCY_STOP = 0.92;
const REQUEST_COST = 0.04;

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function historyCoverage(box: Bbox, history: readonly ActiveRoiHistoryEntry[]): number {
  const covered = maxRoiCoverage(box, history);
  return clamp01(covered);
}

function uniqueLocalBoxes(local: readonly LocalElement[]): Map<string, Bbox> {
  const grouped = new Map<string, Bbox[]>();
  for (const element of local) {
    const label = foldLabel(element?.label);
    if (label === '' || !validRoiBox(element?.bbox)) continue;
    const list = grouped.get(label) ?? [];
    list.push({ ...element.bbox });
    grouped.set(label, list);
  }
  const out = new Map<string, Bbox>();
  for (const [label, boxes] of grouped) if (boxes.length === 1) out.set(label, boxes[0]!);
  return out;
}

function applyLocalVerification(
  clusters: readonly Cluster[],
  localBoxes: ReadonlyMap<string, Bbox>,
): number {
  let verified = 0;
  for (const cluster of clusters) {
    const candidateLabels = [...new Set(cluster.samples
      .filter(sample => sample.candidateHit)
      .map(sample => sample.labelKey))].sort(compareCodePoints);
    if (candidateLabels.length !== 1) continue;
    const localBox = localBoxes.get(candidateLabels[0]!);
    if (!localBox || iouBbox(cluster.bbox, localBox) >= 0.5) continue;
    cluster.bbox = { ...localBox };
    cluster.center = {
      x: (localBox.x0 + localBox.x1) / 2,
      y: (localBox.y0 + localBox.y1) / 2,
    };
    cluster.localVerified = true;
    verified++;
  }
  return verified;
}

function collectSamples(
  elements: readonly GroundedElement[],
  candidateKeys: ReadonlySet<string>,
  width: number,
  height: number,
): { samples: Sample[]; omitted: number } {
  const samples: Sample[] = [];
  for (const element of elements) {
    const bbox = clampRoiBox(element?.bbox, width, height);
    if (!bbox) continue;
    const rawCenter = element?.center;
    const center = rawCenter && Number.isFinite(rawCenter.x) && Number.isFinite(rawCenter.y)
      ? { x: Math.max(0, Math.min(width - 1, rawCenter.x)), y: Math.max(0, Math.min(height - 1, rawCenter.y)) }
      : { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 };
    const labelKey = foldLabel(element?.label);
    samples.push({
      labelKey,
      confidence: typeof element?.confidence === 'number' && Number.isFinite(element.confidence)
        ? clamp01(element.confidence)
        : 0.5,
      candidateHit: candidateKeys.size > 0 && candidateKeys.has(labelKey),
      bbox,
      center,
    });
  }
  samples.sort((a, b) => a.center.x - b.center.x || a.center.y - b.center.y
    || compareCodePoints(a.labelKey, b.labelKey)
    || b.confidence - a.confidence
    || a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0 || a.bbox.x1 - b.bbox.x1 || a.bbox.y1 - b.bbox.y1);
  const used = samples.slice(0, MAX_SAMPLES);
  return { samples: used, omitted: Math.max(0, samples.length - used.length) };
}

function clusterSamples(samples: readonly Sample[], radius: number): Cluster[] {
  if (samples.length === 0) return [];
  const parent = samples.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let cursor = index;
    while (parent[cursor] !== cursor) {
      const next = parent[cursor]!;
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };
  for (let i = 0; i < samples.length; i++) {
    for (let j = i + 1; j < samples.length; j++) {
      if (distance(samples[i]!.center, samples[j]!.center) <= radius) union(i, j);
    }
  }
  const groups = new Map<number, Sample[]>();
  for (let index = 0; index < samples.length; index++) {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(samples[index]!);
    groups.set(root, group);
  }
  const clusters: Cluster[] = [];
  for (const group of groups.values()) {
    const bbox = unionBox(group.map(sample => sample.bbox));
    if (!bbox) continue;
    const center = {
      x: group.reduce((sum, sample) => sum + sample.center.x, 0) / group.length,
      y: group.reduce((sum, sample) => sum + sample.center.y, 0) / group.length,
    };
    const meanConfidence = group.reduce((sum, sample) => sum + sample.confidence, 0) / group.length;
    clusters.push({
      samples: group,
      bbox,
      center,
      meanConfidence,
      candidateHits: group.filter(sample => sample.candidateHit).length,
      densityWarp: Math.min(1.8, 1 + Math.log2(group.length + 1) * 0.18),
      localVerified: false,
    });
  }
  return clusters.sort((a, b) => a.center.x - b.center.x || a.center.y - b.center.y
    || b.samples.length - a.samples.length
    || a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0 || a.bbox.x1 - b.bbox.x1 || a.bbox.y1 - b.bbox.y1);
}

function makeFoveaRoi(
  cluster: Cluster,
  width: number,
  height: number,
  minRoiSize: number,
  maxAreaRatio: number,
  contextExpand: number,
): { roi: Bbox; areaRatio: number } | null {
  const shortEdge = Math.min(width, height);
  const clusterWidth = cluster.bbox.x1 - cluster.bbox.x0;
  const clusterHeight = cluster.bbox.y1 - cluster.bbox.y0;
  if (cluster.localVerified) {
    const integerBox = clampRoiBox(cluster.bbox, width, height);
    const activeRoi = integerBox ? expandRoiBox(integerBox, 0.5, width, height, 32) : null;
    if (activeRoi) {
      const activeAreaRatio = bboxArea(activeRoi) / (width * height);
      const activeSpanRatio = Math.max((activeRoi.x1 - activeRoi.x0) / width, (activeRoi.y1 - activeRoi.y0) / height);
      if (activeAreaRatio <= 0.25 && activeSpanRatio <= 0.75) return { roi: activeRoi, areaRatio: activeAreaRatio };
    }
    const roi = expandRoi(cluster.bbox, 0.5, width, height);
    if (!roi) return null;
    const areaRatio = bboxArea(roi) / (width * height);
    if (areaRatio > maxAreaRatio + 1e-9) return null;
    return { roi, areaRatio };
  }
  let halfW = Math.max(minRoiSize / 2, clusterWidth * (1 + contextExpand) / 2, shortEdge * 0.055 * cluster.densityWarp);
  let halfH = Math.max(minRoiSize / 2, clusterHeight * (1 + contextExpand) / 2, shortEdge * 0.055 * cluster.densityWarp);
  const maxArea = width * height * maxAreaRatio;
  let proposedArea = halfW * halfH * 4;
  if (proposedArea > maxArea && proposedArea > 0) {
    const scale = Math.sqrt(maxArea / proposedArea);
    halfW *= scale;
    halfH *= scale;
  }
  let roi = clampRoiBox({
    x0: cluster.center.x - halfW,
    y0: cluster.center.y - halfH,
    x1: cluster.center.x + halfW,
    y1: cluster.center.y + halfH,
  }, width, height);
  if (!roi) return null;
  for (let attempt = 0; attempt < 3 && bboxArea(roi) > maxArea; attempt++) {
    const scale = Math.sqrt(maxArea / bboxArea(roi)) * 0.999;
    halfW *= scale;
    halfH *= scale;
    roi = clampRoiBox({
      x0: cluster.center.x - halfW,
      y0: cluster.center.y - halfH,
      x1: cluster.center.x + halfW,
      y1: cluster.center.y + halfH,
    }, width, height);
    if (!roi) return null;
  }
  const areaRatio = bboxArea(roi) / (width * height);
  if (areaRatio > maxAreaRatio + 1e-9) return null;
  return { roi, areaRatio };
}

/** Pure, deterministic FoveaFocus width/depth planner. Malformed input fails soft to null. */
export function planFoveaFocus(input: FoveaFocusInput): FoveaFocusSelection | null {
  try {
    if (!input || !Number.isFinite(input.width) || !Number.isFinite(input.height)
        || input.width < 1 || input.height < 1) return null;
    const width = Math.floor(input.width);
    const height = Math.floor(input.height);
    const shortEdge = Math.min(width, height);
    const maxWidthCandidates = Math.floor(boundedNumber(input.maxWidthCandidates, DEFAULT_WIDTH_CANDIDATES, 1, MAX_CLUSTERS));
    const maxDepth = Math.floor(boundedNumber(input.maxDepth, DEFAULT_MAX_DEPTH, 1, DEFAULT_MAX_DEPTH));
    const minRoiSize = Math.floor(boundedNumber(input.minRoiSize, DEFAULT_MIN_ROI_SIZE, 8, 256));
    const maxAreaRatio = boundedNumber(input.maxRoiAreaRatio, DEFAULT_MAX_ROI_AREA_RATIO, 0.04, 0.4);
    const contextExpand = boundedNumber(input.contextExpand, DEFAULT_CONTEXT_EXPAND, 0, 1.5);
    const radiusRatio = boundedNumber(input.clusterRadius, DEFAULT_CLUSTER_RADIUS_RATIO, 0.02, 0.2);
    const radius = Math.max(4, shortEdge * radiusRatio);
    const candidateKeys = new Set(
      (Array.isArray(input.candidateLabels) ? input.candidateLabels : [])
        .map(foldLabel)
        .filter(label => label !== ''),
    );
    const elements = Array.isArray(input.elements) ? input.elements : [];
    const { samples, omitted: omittedSampleCount } = collectSamples(elements, candidateKeys, width, height);
    if (samples.length === 0) return null;
    const clustered = clusterSamples(samples, radius);
    if (clustered.length === 0) return null;
    const clusters = clustered.slice(0, MAX_CLUSTERS);
    const omittedClusterCount = Math.max(0, clustered.length - clusters.length);
    const localBoxes = uniqueLocalBoxes(Array.isArray(input.localElements) ? input.localElements : []);
    applyLocalVerification(clusters, localBoxes);
    const history = (Array.isArray(input.history) ? input.history : []).filter(entry => validRoiBox(entry?.roi));
    if (input.previous != null) {
      const prior = input.previous.plan;
      if (!prior || !validRoiBox(prior.roi)
          || !Number.isFinite(prior.center?.x) || !Number.isFinite(prior.center?.y)
          || !Number.isFinite(prior.depth) || prior.depth < 1) return null;
    }
    const previous = input.previous?.plan ?? null;
    const ranked: RankedCluster[] = [];
    for (let index = 0; index < clusters.length; index++) {
      const cluster = clusters[index]!;
      const made = makeFoveaRoi(cluster, width, height, minRoiSize, maxAreaRatio, contextExpand);
      if (!made) continue;
      const previousDistance = previous ? distance(previous.center, cluster.center) : Number.POSITIVE_INFINITY;
      const sameCluster = previous !== null && previousDistance <= radius * 1.6;
      const consistency = previous ? clamp01(1 - previousDistance / (shortEdge * 0.25)) : 0;
      const depth = sameCluster ? previous!.depth + 1 : 1;
      if (depth > maxDepth) continue;
      const resolvedCluster = candidateKeys.size === 0 || cluster.candidateHits > 0;
      if (sameCluster && consistency >= CONSISTENCY_STOP && resolvedCluster) continue;
      const reason: FoveaFocusReason = !sameCluster
        ? 'fovea-width'
        : consistency >= 0.65 ? 'fovea-consistency' : 'fovea-depth';
      const novelty = clamp01(1 - historyCoverage(cluster.bbox, history) * 0.75);
      const candidateRatio = candidateKeys.size === 0 ? 0.5 : cluster.candidateHits / cluster.samples.length;
      const densityTerm = clamp01(Math.log2(cluster.samples.length + 1) / 3);
      const evidence = 0.2 + candidateRatio * 0.45 + cluster.meanConfidence * 0.2 + densityTerm * 0.15;
      const depthBonus = sameCluster ? consistency * 0.05 : 0;
      const verificationBoost = cluster.localVerified ? 0.05 : 0;
      const score = (evidence + depthBonus + verificationBoost) * novelty / (made.areaRatio + REQUEST_COST);
      ranked.push({
        cluster,
        clusterId: `c${index + 1}`,
        roi: made.roi,
        areaRatio: made.areaRatio,
        novelty,
        depth,
        consistency,
        reason,
        score,
      });
    }
    ranked.sort((a, b) => b.score - a.score || a.areaRatio - b.areaRatio
      || compareCodePoints(a.clusterId, b.clusterId)
      || a.roi.x0 - b.roi.x0 || a.roi.y0 - b.roi.y0 || a.roi.x1 - b.roi.x1 || a.roi.y1 - b.roi.y1);
    const candidates = ranked.slice(0, maxWidthCandidates);
    const selected = candidates[0];
    if (!selected) return null;
    const notes = ['coordinate-clusters', 'density-warp', selected.reason];
    if (selected.cluster.localVerified) notes.push('local-disagreement-verified');
    if (omittedSampleCount > 0) notes.push(`samples-capped:${omittedSampleCount}`);
    if (omittedClusterCount > 0) notes.push(`clusters-capped:${omittedClusterCount}`);
    const round6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;
    const plan: FoveaFocusPlan = {
      reason: selected.reason,
      roi: { ...selected.roi },
      clusterId: selected.clusterId,
      center: {
        x: round6(selected.cluster.center.x),
        y: round6(selected.cluster.center.y),
      },
      densityWarp: round6(selected.cluster.densityWarp),
      depth: selected.depth,
      consistency: round6(selected.consistency),
      score: round6(selected.score),
      notes: [...notes],
    };
    const report: FoveaFocusReport = {
      sampleCount: samples.length + omittedSampleCount,
      usedSampleCount: samples.length,
      omittedSampleCount,
      clusterCount: clustered.length,
      omittedClusterCount,
      widthCandidates: candidates.length,
      selectedClusterId: selected.clusterId,
      depth: selected.depth,
      maxDepth,
      consistency: round6(selected.consistency),
      densityWarp: round6(selected.cluster.densityWarp),
      roiAreaRatio: round6(selected.areaRatio),
      notes: [...notes],
    };
    return { plan, report };
  } catch {
    return null;
  }
}
