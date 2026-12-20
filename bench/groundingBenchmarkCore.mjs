// Deterministic ground truth and metrics for the real VLM grounding A/B probe.
// Pure module: no network, no clock, no filesystem, no model calls.

export const FIXTURE_WIDTH = 1280;
export const FIXTURE_HEIGHT = 720;
export const HIT_IOU_MIN = 0.5;
export const HIGH_CONFIDENCE_MIN = 0.8;
export const GRID_PROMPT_INSTRUCTION =
  '图中蓝色网格线标有像素坐标。请优先根据蓝色坐标标签估算每个元素的 bbox，并继续输出输入图像的绝对像素坐标。';

export function appendGridPrompt(prompt) {
  const base = String(prompt ?? '');
  return base.includes(GRID_PROMPT_INSTRUCTION)
    ? base
    : `${base}${GRID_PROMPT_INSTRUCTION}`;
}

export const FIXTURE_ELEMENTS = Object.freeze([
  { id: 'save', label: 'Save Report', role: 'button', bbox: { x0: 80, y0: 80, x1: 260, y1: 136 } },
  { id: 'cancel', label: 'Cancel', role: 'button', bbox: { x0: 280, y0: 80, x1: 420, y1: 136 } },
  { id: 'report-name', label: 'Report Name', role: 'input', bbox: { x0: 80, y0: 180, x1: 520, y1: 236 } },
  { id: 'owner', label: 'Owner', role: 'input', bbox: { x0: 80, y0: 270, x1: 360, y1: 326 } },
  { id: 'options', label: 'Options', role: 'select', bbox: { x0: 80, y0: 360, x1: 360, y1: 416 } },
  { id: 'help', label: 'Help', role: 'link', bbox: { x0: 80, y0: 460, x1: 180, y1: 500 } },
  { id: 'settings', label: 'Settings', role: 'icon', bbox: { x0: 1120, y0: 80, x1: 1160, y1: 120 } },
  { id: 'alpha', label: 'Alpha', role: 'button', bbox: { x0: 80, y0: 540, x1: 180, y1: 580 } },
  { id: 'beta', label: 'Beta', role: 'button', bbox: { x0: 190, y0: 540, x1: 290, y1: 580 } },
  { id: 'gamma', label: 'Gamma', role: 'button', bbox: { x0: 300, y0: 540, x1: 400, y1: 580 } },
  { id: 'delta', label: 'Delta', role: 'button', bbox: { x0: 410, y0: 540, x1: 510, y1: 580 } },
  { id: 'delete', label: 'Delete', role: 'button', bbox: { x0: 980, y0: 560, x1: 1140, y1: 616 } },
  { id: 'submit', label: 'Submit', role: 'button', bbox: { x0: 640, y0: 300, x1: 800, y1: 356 } },
]);

export function fixtureGroundTruth() {
  return FIXTURE_ELEMENTS.map(el => ({ ...el, bbox: { ...el.bbox } }));
}

export function normalizeLabel(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function bboxIoU(a, b) {
  if (!a || !b) return 0;
  const iw = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const ih = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

export function bboxCenter(bbox) {
  return { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 };
}

export function centerInside(center, bbox) {
  return Boolean(center && bbox)
    && center.x >= bbox.x0 && center.x <= bbox.x1
    && center.y >= bbox.y0 && center.y <= bbox.y1;
}

function validBox(bbox) {
  return Boolean(bbox)
    && ['x0', 'y0', 'x1', 'y1'].every(k => Number.isFinite(bbox[k]))
    && bbox.x1 > bbox.x0 && bbox.y1 > bbox.y0;
}

/** One-to-one label-aware greedy matching. Highest IoU wins; ties use nearer centers. */
export function matchPredictions(groundTruth, predictions) {
  const gt = Array.isArray(groundTruth) ? groundTruth : [];
  const preds = Array.isArray(predictions) ? predictions : [];
  const pairs = [];
  for (let gi = 0; gi < gt.length; gi++) {
    for (let pi = 0; pi < preds.length; pi++) {
      const g = gt[gi];
      const p = preds[pi];
      if (!validBox(g?.bbox) || !validBox(p?.bbox)) continue;
      if (normalizeLabel(g.label) !== normalizeLabel(p.label)) continue;
      const iou = bboxIoU(g.bbox, p.bbox);
      const gc = bboxCenter(g.bbox);
      const pc = bboxCenter(p.bbox);
      const distance = Math.hypot(gc.x - pc.x, gc.y - pc.y);
      pairs.push({ gi, pi, iou, distance });
    }
  }
  pairs.sort((a, b) => b.iou - a.iou || a.distance - b.distance || a.gi - b.gi || a.pi - b.pi);
  const usedGt = new Set();
  const usedPred = new Set();
  const matches = [];
  for (const pair of pairs) {
    if (usedGt.has(pair.gi) || usedPred.has(pair.pi)) continue;
    usedGt.add(pair.gi);
    usedPred.add(pair.pi);
    matches.push(pair);
  }
  matches.sort((a, b) => a.gi - b.gi);
  return {
    matches,
    unmatchedGroundTruth: gt.map((_, i) => i).filter(i => !usedGt.has(i)),
    unmatchedPredictions: preds.map((_, i) => i).filter(i => !usedPred.has(i)),
  };
}

export function dedupePredictions(predictions, opts = {}) {
  const preds = Array.isArray(predictions) ? predictions : [];
  const iouThreshold = Number.isFinite(opts.iouThreshold) ? opts.iouThreshold : 0.25;
  const centerDistance = Number.isFinite(opts.centerDistancePx) ? opts.centerDistancePx : 24;
  const ranked = preds.map((prediction, index) => {
    const box = prediction?.bbox;
    const area = validBox(box) ? (box.x1 - box.x0) * (box.y1 - box.y0) : 0;
    const confidence = Number.isFinite(prediction?.confidence) ? prediction.confidence : 0;
    return { prediction, index, area, confidence };
  }).sort((a, b) => b.confidence - a.confidence || b.area - a.area || a.index - b.index);
  const kept = [];
  for (const candidate of ranked) {
    const label = normalizeLabel(candidate.prediction?.label);
    if (label === '' || !validBox(candidate.prediction?.bbox)) {
      kept.push(candidate);
      continue;
    }
    const center = bboxCenter(candidate.prediction.bbox);
    const duplicate = kept.some(existing => {
      if (normalizeLabel(existing.prediction?.label) !== label || !validBox(existing.prediction?.bbox)) return false;
      const existingCenter = bboxCenter(existing.prediction.bbox);
      return bboxIoU(candidate.prediction.bbox, existing.prediction.bbox) >= iouThreshold
        || Math.hypot(center.x - existingCenter.x, center.y - existingCenter.y) <= centerDistance;
    });
    if (!duplicate) kept.push(candidate);
  }
  return kept.sort((a, b) => a.index - b.index).map(entry => entry.prediction);
}

function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Score one grounding result against independently rendered ground truth. */
export function scorePredictions(groundTruth, predictions) {
  const gt = Array.isArray(groundTruth) ? groundTruth : [];
  const preds = Array.isArray(predictions) ? predictions : [];
  const matching = matchPredictions(gt, preds);
  const byGt = new Map(matching.matches.map(m => [m.gi, m]));
  const hits = [];
  const matchedIous = [];
  const matchedCenterErrors = [];
  const hitCenterErrors = [];
  const misses = [];
  for (let gi = 0; gi < gt.length; gi++) {
    const match = byGt.get(gi);
    const g = gt[gi];
    if (!match) {
      misses.push({ id: g.id, label: g.label, reason: 'unmatched' });
      continue;
    }
    const p = preds[match.pi];
    matchedIous.push(match.iou);
    const gc = bboxCenter(g.bbox);
    const pc = bboxCenter(p.bbox);
    const centerError = Math.hypot(gc.x - pc.x, gc.y - pc.y);
    matchedCenterErrors.push(centerError);
    const hit = match.iou >= HIT_IOU_MIN && centerInside(pc, g.bbox);
    if (hit) {
      hits.push(g.id);
      hitCenterErrors.push(centerError);
    } else {
      misses.push({
        id: g.id,
        label: g.label,
        reason: centerInside(pc, g.bbox) ? 'low-iou' : 'center-outside',
        iou: match.iou,
        centerErrorPx: centerError,
      });
    }
  }
  const falsePositives = matching.unmatchedPredictions.map(pi => {
    const p = preds[pi];
    return {
      index: pi,
      label: p?.label ?? null,
      role: p?.role ?? null,
      confidence: Number.isFinite(p?.confidence) ? p.confidence : null,
      bbox: p?.bbox ?? null,
    };
  });
  const highConfidencePredictions = preds.filter(p => Number.isFinite(p?.confidence) && p.confidence >= HIGH_CONFIDENCE_MIN);
  const highConfidenceFalsePositives = falsePositives.filter(p => Number.isFinite(p.confidence) && p.confidence >= HIGH_CONFIDENCE_MIN);
  return {
    groundTruthCount: gt.length,
    predictionCount: preds.length,
    hitCount: hits.length,
    hitRate: gt.length > 0 ? hits.length / gt.length : 0,
    labelMatchRate: gt.length > 0 ? matching.matches.length / gt.length : 0,
    meanMatchedIou: mean(matchedIous),
    meanMatchedCenterErrorPx: mean(matchedCenterErrors),
    meanHitCenterErrorPx: mean(hitCenterErrors),
    falsePositiveCount: falsePositives.length,
    falsePositiveRate: preds.length > 0 ? falsePositives.length / preds.length : 0,
    highConfidencePredictionCount: highConfidencePredictions.length,
    highConfidenceFalsePositiveCount: highConfidenceFalsePositives.length,
    highConfidenceFalsePositiveRate: highConfidencePredictions.length > 0
      ? highConfidenceFalsePositives.length / highConfidencePredictions.length
      : 0,
    hits,
    misses,
    falsePositives,
  };
}

const NUMERIC_SUMMARY_KEYS = [
  'groundTruthCount',
  'predictionCount',
  'hitCount',
  'hitRate',
  'labelMatchRate',
  'meanMatchedIou',
  'meanMatchedCenterErrorPx',
  'meanHitCenterErrorPx',
  'falsePositiveCount',
  'falsePositiveRate',
  'highConfidencePredictionCount',
  'highConfidenceFalsePositiveCount',
  'highConfidenceFalsePositiveRate',
];

export function summarizeScores(scores) {
  const rows = Array.isArray(scores) ? scores : [];
  const out = { runs: rows.length };
  for (const key of NUMERIC_SUMMARY_KEYS) {
    const values = rows.map(row => row?.[key]).filter(value => Number.isFinite(value));
    out[key] = values.length > 0 ? mean(values) : null;
  }
  out.missLabels = [...new Set(rows.flatMap(row => row?.misses?.map(m => m.label) ?? []))].sort();
  out.falsePositiveLabels = [...new Set(rows.flatMap(row => row?.falsePositives?.map(p => p.label) ?? []))].sort();
  return out;
}

export function compareArmSummaries(baseline, candidate) {
  const delta = {};
  for (const key of NUMERIC_SUMMARY_KEYS) {
    const a = baseline?.[key];
    const b = candidate?.[key];
    delta[key] = Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
  }
  return {
    baseline,
    candidate,
    delta,
    quality: {
      hitRateNonDecreasing: Number.isFinite(baseline?.hitRate) && Number.isFinite(candidate?.hitRate)
        ? candidate.hitRate >= baseline.hitRate
        : null,
      falsePositiveRateNonIncreasing: Number.isFinite(baseline?.falsePositiveRate) && Number.isFinite(candidate?.falsePositiveRate)
        ? candidate.falsePositiveRate <= baseline.falsePositiveRate
        : null,
      highConfidenceFalsePositiveRateNonIncreasing: Number.isFinite(baseline?.highConfidenceFalsePositiveRate)
        && Number.isFinite(candidate?.highConfidenceFalsePositiveRate)
        ? candidate.highConfidenceFalsePositiveRate <= baseline.highConfidenceFalsePositiveRate
        : null,
    },
  };
}

function xmlEscape(value) {
  return String(value).replace(/[<>&"']/g, ch => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
  })[ch]);
}

/** Render the exact fixture geometry as SVG; the probe rasterizes it with sharp. */
export function fixtureSvg() {
  const rects = FIXTURE_ELEMENTS.map(el => {
    const { x0, y0, x1, y1 } = el.bbox;
    const width = x1 - x0;
    const height = y1 - y0;
    const fill = el.role === 'input' || el.role === 'select' ? '#ffffff' : '#dbeafe';
    const stroke = el.role === 'button' ? '#1d4ed8' : '#64748b';
    const center = bboxCenter(el.bbox);
    const small = width < 60 || height < 50;
    return `<rect x="${x0}" y="${y0}" width="${width}" height="${height}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`
      + `<text x="${center.x}" y="${center.y + 5}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${small ? 12 : 18}" fill="#0f172a">${xmlEscape(el.label)}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${FIXTURE_WIDTH}" height="${FIXTURE_HEIGHT}" viewBox="0 0 ${FIXTURE_WIDTH} ${FIXTURE_HEIGHT}">`
    + '<rect width="100%" height="100%" fill="#f8fafc"/>'
    + '<text x="80" y="48" font-family="Arial, sans-serif" font-size="24" font-weight="700" fill="#0f172a">Grounding Benchmark</text>'
    + rects
    + '</svg>';
}
