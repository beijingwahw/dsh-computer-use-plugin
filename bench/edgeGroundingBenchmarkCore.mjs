// Pure ground-truth extraction for the real Edge grounding benchmark.
// The benchmark never treats OCR text, window, pane, or document containers as
// control truth. Only the four explicitly named UIA edit/button controls count.
export const EDGE_TARGETS = Object.freeze([
  { label: 'REPORT NAME', role: 'input' },
  { label: 'OWNER', role: 'input' },
  { label: 'NOTE', role: 'input' },
  { label: 'APPLY REPORT', role: 'button' },
]);

const finite = value => typeof value === 'number' && Number.isFinite(value);

function normalizedRectToBbox(rect, width, height) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(finite)) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x0 = Math.max(0, Math.min(width, Math.floor(rect.x * width)));
  const y0 = Math.max(0, Math.min(height, Math.floor(rect.y * height)));
  const x1 = Math.max(0, Math.min(width, Math.ceil((rect.x + rect.width) * width)));
  const y1 = Math.max(0, Math.min(height, Math.ceil((rect.y + rect.height) * height)));
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

export function edgeWindowCrop(tree, width, height) {
  const elements = Array.isArray(tree?.elements) ? tree.elements : [];
  const window = elements.find(element => element?.role === 'window');
  const bbox = normalizedRectToBbox(window?.rect, width, height);
  if (!bbox) throw new Error('real Edge benchmark: root window rectangle unavailable');
  return bbox;
}

export function edgeTargetsFromTree(tree, width, height, crop) {
  if (!crop || ![crop.x0, crop.y0, crop.x1, crop.y1].every(finite)
    || crop.x1 <= crop.x0 || crop.y1 <= crop.y0) {
    throw new Error('real Edge benchmark: invalid crop rectangle');
  }
  const elements = Array.isArray(tree?.elements) ? tree.elements : [];
  const targets = [];
  for (const expected of EDGE_TARGETS) {
    const matches = elements.filter(element =>
      element?.state !== 'disabled'
      && typeof element.name === 'string'
      && element.name.trim() === expected.label
      && (expected.role === 'input' ? element.role === 'edit' : element.role === 'button'),
    );
    if (matches.length !== 1) {
      throw new Error(`real Edge benchmark: expected one UIA ${expected.role} for ${expected.label}, got ${matches.length}`);
    }
    const bbox = normalizedRectToBbox(matches[0].rect, width, height);
    if (!bbox) throw new Error(`real Edge benchmark: invalid UIA rectangle for ${expected.label}`);
    const local = {
      x0: Math.max(crop.x0, bbox.x0) - crop.x0,
      y0: Math.max(crop.y0, bbox.y0) - crop.y0,
      x1: Math.min(crop.x1, bbox.x1) - crop.x0,
      y1: Math.min(crop.y1, bbox.y1) - crop.y0,
    };
    if (local.x1 <= local.x0 || local.y1 <= local.y0) {
      throw new Error(`real Edge benchmark: target outside crop for ${expected.label}`);
    }
    targets.push({
      id: expected.label.toLowerCase().replace(/\s+/g, '-'),
      label: expected.label,
      role: expected.role,
      bbox: local,
      confidence: 0.98,
      source: 'uia',
    });
  }
  return targets;
}

export function validateEdgeGroundTruth(targets, width, height) {
  if (!Array.isArray(targets) || targets.length !== EDGE_TARGETS.length) {
    throw new Error('real Edge benchmark: ground-truth target count mismatch');
  }
  const labels = new Set();
  for (const target of targets) {
    if (!EDGE_TARGETS.some(expected => expected.label === target.label && expected.role === target.role)) {
      throw new Error(`real Edge benchmark: unexpected target ${target.label}/${target.role}`);
    }
    if (labels.has(target.label)) throw new Error(`real Edge benchmark: duplicate target ${target.label}`);
    labels.add(target.label);
    const box = target.bbox;
    if (!box || ![box.x0, box.y0, box.x1, box.y1].every(finite)
      || box.x0 < 0 || box.y0 < 0 || box.x1 > width || box.y1 > height
      || box.x1 <= box.x0 || box.y1 <= box.y0) {
      throw new Error(`real Edge benchmark: invalid target box for ${target.label}`);
    }
  }
  return true;
}
