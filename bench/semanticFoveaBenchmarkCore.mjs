// Pure metrics and fixture plan for the PG-5 real VLM semantic-fovea A/B.
// No network, clock, filesystem, credentials, or model calls live here.
import {
  bboxCenter,
  bboxIoU,
  centerInside,
  matchPredictions,
} from './groundingBenchmarkCore.mjs';

export const HIT_IOU_MIN = 0.5;

export const SEMANTIC_FOVEA_CASES = Object.freeze([
  {
    id: 'edge-report-name',
    family: 'edge',
    sourceRun: 6,
    image: 'bench/evidence/edge-grounding-real-screen/run-6-crop.png',
    groundTruth: 'bench/evidence/edge-grounding-real-screen/run-6-ground-truth.json',
    targetId: 'report-name',
    question: 'Find the REPORT NAME input field and return its bounding box.',
  },
  {
    id: 'edge-apply-report',
    family: 'edge',
    sourceRun: 7,
    image: 'bench/evidence/edge-grounding-real-screen/run-7-crop.png',
    groundTruth: 'bench/evidence/edge-grounding-real-screen/run-7-ground-truth.json',
    targetId: 'apply-report',
    question: 'Find the APPLY REPORT button and return its bounding box.',
  },
  {
    id: 'notepad-file',
    family: 'notepad',
    sourceRun: 1,
    image: 'bench/evidence/notepad-grounding-real-screen/run-1.png',
    groundTruth: 'bench/evidence/notepad-grounding-real-screen/run-1-ground-truth.json',
    targetId: '文件',
    question: 'Find the visible File menu item labeled 文件 and return its bounding box.',
  },
  {
    id: 'notepad-save-as',
    family: 'notepad',
    sourceRun: 2,
    image: 'bench/evidence/notepad-grounding-real-screen/run-2.png',
    groundTruth: 'bench/evidence/notepad-grounding-real-screen/run-2-ground-truth.json',
    targetId: '另存为',
    question: 'Find the visible menu item labeled 另存为 and return its bounding box.',
  },
]);

function finiteBox(bbox) {
  return Boolean(bbox)
    && ['x0', 'y0', 'x1', 'y1'].every(key => Number.isFinite(bbox[key]))
    && bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0;
}

export function benchmarkTargetCenter(target, width, height) {
  if (!finiteBox(target?.bbox) || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('semantic-fovea benchmark target or image dimensions are invalid');
  }
  const center = bboxCenter(target.bbox);
  if (center.x < 0 || center.y < 0 || center.x > width || center.y > height) {
    throw new Error('semantic-fovea benchmark target lies outside the source image');
  }
  return { x: center.x / width, y: center.y / height };
}

export function benchmarkEnvelopeAt(center) {
  if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) {
    throw new Error('semantic-fovea benchmark envelope center is invalid');
  }
  const x = Math.max(0, Math.min(1, center.x));
  const y = Math.max(0, Math.min(1, center.y));
  const qx = Math.min(3, Math.floor(x * 4));
  const qy = Math.min(3, Math.floor(y * 4));
  return [{ x: (qx + 0.5) / 4, y: (qy + 0.5) / 4, weight: 1 }];
}

export function scoreBenchmarkTarget(target, predictions) {
  if (!finiteBox(target?.bbox)) throw new Error('semantic-fovea benchmark ground truth is invalid');
  const preds = Array.isArray(predictions) ? predictions : [];
  const matching = matchPredictions([target], preds);
  const match = matching.matches[0];
  if (!match) {
    return {
      labelMatched: false,
      hit: false,
      targetIou: 0,
      centerErrorPx: null,
      predictionCount: preds.length,
      matchedPredictionIndex: null,
    };
  }
  const prediction = preds[match.pi];
  const targetCenter = bboxCenter(target.bbox);
  const predictionCenter = bboxCenter(prediction.bbox);
  const centerErrorPx = Math.hypot(targetCenter.x - predictionCenter.x, targetCenter.y - predictionCenter.y);
  return {
    labelMatched: true,
    hit: match.iou >= HIT_IOU_MIN && centerInside(predictionCenter, target.bbox),
    targetIou: match.iou,
    centerErrorPx,
    predictionCount: preds.length,
    matchedPredictionIndex: match.pi,
  };
}

function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function summarizeBenchmarkScores(rows) {
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row && typeof row === 'object');
  const hits = valid.filter(row => row.hit === true).length;
  const hitErrors = valid.map(row => row.centerErrorPx).filter(value => Number.isFinite(value));
  return {
    observations: valid.length,
    hits,
    hitRate: valid.length > 0 ? hits / valid.length : null,
    meanTargetIou: mean(valid.map(row => row.targetIou).filter(Number.isFinite)),
    meanLabelMatchRate: mean(valid.map(row => row.labelMatched === true ? 1 : 0)),
    meanCenterErrorPx: mean(hitErrors),
    requestFailures: valid.filter(row => row.ok === false).length,
  };
}

export function compareBenchmarkArmSummaries(baseline, candidate) {
  const delta = {};
  for (const key of ['hitRate', 'meanTargetIou', 'meanLabelMatchRate', 'meanCenterErrorPx', 'requestFailures']) {
    const a = baseline?.[key];
    const b = candidate?.[key];
    delta[key] = Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
  }
  const improved = Number.isFinite(delta.hitRate) && Number.isFinite(delta.meanTargetIou)
    && delta.hitRate > 0 && delta.meanTargetIou >= 0;
  const degraded = Number.isFinite(delta.hitRate) && Number.isFinite(delta.meanTargetIou)
    && (delta.hitRate < 0 || delta.meanTargetIou < 0);
  return {
    baseline,
    candidate,
    delta,
    quality: {
      verdict: degraded ? 'degraded' : improved ? 'improved' : 'tie',
      hitRateImproved: Number.isFinite(delta.hitRate) ? delta.hitRate > 0 : null,
      targetIouNonDecreasing: Number.isFinite(delta.meanTargetIou) ? delta.meanTargetIou >= 0 : null,
      centerErrorNonIncreasing: Number.isFinite(delta.meanCenterErrorPx) ? delta.meanCenterErrorPx <= 0 : null,
    },
  };
}

export function benchmarkPairBudgetMatches(geometric, semantic) {
  return Boolean(geometric && semantic)
    && geometric.width === semantic.width
    && geometric.height === semantic.height
    && geometric.tokens === semantic.tokens;
}

export function validateSemanticFoveaCasePlan(cases = SEMANTIC_FOVEA_CASES) {
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('semantic-fovea case plan is empty');
  const ids = new Set();
  for (const item of cases) {
    if (!item || typeof item.id !== 'string' || item.id.trim() === '' || ids.has(item.id)) {
      throw new Error('semantic-fovea case ids must be nonempty and unique');
    }
    ids.add(item.id);
    if (!['edge', 'notepad'].includes(item.family)) throw new Error(`unsupported case family: ${item.family}`);
    if (typeof item.image !== 'string' || item.image === '' || typeof item.groundTruth !== 'string' || item.groundTruth === '') {
      throw new Error(`case ${item.id} has no source image or ground truth`);
    }
    if (typeof item.targetId !== 'string' || item.targetId === '' || typeof item.question !== 'string' || item.question === '') {
      throw new Error(`case ${item.id} has no target or question`);
    }
  }
  return true;
}
