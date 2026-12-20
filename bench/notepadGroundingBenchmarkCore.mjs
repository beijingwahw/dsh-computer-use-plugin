// Pure ground-truth extraction for the real Notepad grounding benchmark.
// Only the editable DocumentControl and explicitly named visible menu items
// count as interactive truth. Window/pane/text containers never count.
export const NOTEPAD_TARGETS = Object.freeze([
  { label: '文本编辑器', role: 'input' },
  { label: '文件', role: 'menu' },
  { label: '编辑', role: 'menu' },
  { label: '查看', role: 'menu' },
  { label: '新建标签页', role: 'menu' },
  { label: '新建窗口', role: 'menu' },
  { label: '打开', role: 'menu' },
  { label: '最近使用', role: 'menu' },
  { label: '保存', role: 'menu' },
  { label: '另存为', role: 'menu' },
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

export function notepadWindowCrop(tree, width, height) {
  const elements = Array.isArray(tree?.elements) ? tree.elements : [];
  const window = elements.find(element => element?.role === 'window');
  const bbox = normalizedRectToBbox(window?.rect, width, height);
  if (!bbox) throw new Error('real Notepad benchmark: root window rectangle unavailable');
  return bbox;
}

function matchesTarget(element, expected) {
  if (!element || element.state === 'disabled' || element.name !== expected.label) return false;
  return expected.role === 'input' ? element.role === 'document' : element.role === 'menuitem';
}

export function notepadTargetsFromTree(tree, width, height, crop) {
  if (!crop || ![crop.x0, crop.y0, crop.x1, crop.y1].every(finite)
      || crop.x1 <= crop.x0 || crop.y1 <= crop.y0) {
    throw new Error('real Notepad benchmark: invalid crop rectangle');
  }
  const elements = Array.isArray(tree?.elements) ? tree.elements : [];
  const targets = [];
  for (const expected of NOTEPAD_TARGETS) {
    const matches = elements.filter(element => matchesTarget(element, expected));
    if (matches.length !== 1) {
      throw new Error(`real Notepad benchmark: expected one UIA ${expected.role} for ${expected.label}, got ${matches.length}`);
    }
    const bbox = normalizedRectToBbox(matches[0].rect, width, height);
    if (!bbox) throw new Error(`real Notepad benchmark: invalid UIA rectangle for ${expected.label}`);
    const local = {
      x0: Math.max(crop.x0, bbox.x0) - crop.x0,
      y0: Math.max(crop.y0, bbox.y0) - crop.y0,
      x1: Math.min(crop.x1, bbox.x1) - crop.x0,
      y1: Math.min(crop.y1, bbox.y1) - crop.y0,
    };
    const cx = (local.x0 + local.x1) / 2;
    const cy = (local.y0 + local.y1) / 2;
    if (local.x1 <= local.x0 || local.y1 <= local.y0
        || cx < 0 || cy < 0 || cx > crop.x1 - crop.x0 || cy > crop.y1 - crop.y0) {
      throw new Error(`real Notepad benchmark: target outside crop for ${expected.label}`);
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

export function validateNotepadGroundTruth(targets, width, height) {
  if (!Array.isArray(targets) || targets.length !== NOTEPAD_TARGETS.length) {
    throw new Error('real Notepad benchmark: ground-truth target count mismatch');
  }
  const labels = new Set();
  for (const target of targets) {
    if (!NOTEPAD_TARGETS.some(expected => expected.label === target.label && expected.role === target.role)) {
      throw new Error(`real Notepad benchmark: unexpected target ${target.label}/${target.role}`);
    }
    if (labels.has(target.label)) throw new Error(`real Notepad benchmark: duplicate target ${target.label}`);
    labels.add(target.label);
    const box = target.bbox;
    if (!box || ![box.x0, box.y0, box.x1, box.y1].every(finite)
        || box.x0 < 0 || box.y0 < 0 || box.x1 > width || box.y1 > height
        || box.x1 <= box.x0 || box.y1 <= box.y0) {
      throw new Error(`real Notepad benchmark: invalid target box for ${target.label}`);
    }
  }
  return true;
}
