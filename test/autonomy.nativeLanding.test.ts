import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bbox } from '../src/vlm/codec.ts';
import { nativeLanding } from '../src/autonomy/nativeLanding.ts';
import { checkboxCriterion, evaluateCriteria, nativeCriterionTarget } from '../src/autonomy/criteriaEval.ts';
import { uiaElementsFromTree, normalizeUiaPerceptionPayload } from '../src/autonomy/uiaPerception.ts';

test('checkbox state must be an explicit native readback, never self-fulfilling OCR', () => {
  assert.deepEqual(checkboxCriterion('CHECKBOX ON: "Mail"'), { name: 'Mail', checked: true });
  assert.deepEqual(checkboxCriterion('复选框 取消勾选：「通知」'), { name: '通知', checked: false });
  assert.equal(checkboxCriterion('CLICK CONTROL: "Mail"'), null);
  for (const text of ['CHECKBOX ON: "Mail"', 'CHECKBOX OFF: "Mail"', 'CHECKBOX: "Mail"',
    'CHECKBOX OFF: Mail', 'CHECKBOX ON: "Mail" or "Send"', '复选框 勾选：「通知」']) {
    assert.deepEqual(evaluateCriteria([{ text, index: 0 }], text).evidence, []);
  }
  for (const text of ['CHECKBOX: "Mail"', 'CHECKBOX ON:', 'CHECKBOX OFF: Mail', 'CHECKBOX ON: "A" or "B"']) {
    assert.equal(checkboxCriterion(text)?.name, '');
  }
});

test('reserved native criteria require one exact name and cannot become keyword searches', () => {
  for (const s of ['CLICK CONTROL:', 'click control "Search"', 'click control: "Reset" or "Save"',
    'click control: ""', 'CLICK 控件：保存', 'CLICK CONTROL: " X"', 'click control: "a\u202eb"',
    'click control: "a\nb"', 'CLICK CONTROL: "' + 'x'.repeat(41) + '"']) {
    assert.equal(nativeCriterionTarget(s), '', s);
  }
  assert.equal(nativeCriterionTarget('CLICK 控件：「搜索」'), '搜索');
  assert.equal(nativeCriterionTarget('click CONTROL: "A&B"'), 'A&B');
  assert.equal(nativeCriterionTarget('CLICK CONTROL: “Search”'), 'Search');
  for (const s of ['CLICK ICON: "Search"', 'CLICK Controller', 'CLICK "Search"', null]) {
    assert.equal(nativeCriterionTarget(s), null);
  }
});

function freeLanding(bbox: Bbox, masks: Bbox[]) {
  const control = { source: 'uia' as const, role: 'button', label: 'Target', bbox, confidence: 0.98 };
  const result = nativeLanding({
    elements: [control, ...masks.map((mask, i) => ({ ...control, bbox: mask, label: 'Other' + i }))],
    windowRect: { x0: 0, y0: 0, x1: 100, y1: 100 },
  }, control.label, 100, 100);
  return result && { x: result.x, y: result.y, radius: result.radius };
}

// Deliberately enumerate every cell and radius. No shared rounding, slab
// projection, interval sorting or binary search with the implementation.
function bruteForce(target: Bbox, masks: Bbox[]) {
  let winner = null, score = Infinity, max = 3;
  for (let y = 0; y < target.y1; y++) {
    for (let x = 0; x < target.x1; x++) {
      for (let r = 4; r < target.x1; r++) {
        if (x - r < target.x0 || y - r < target.y0 || x + r + 1 > target.x1 || y + r + 1 > target.y1) break;
        if (masks.some(b => x + r + 1 > b.x0 && x - r < b.x1 && y + r + 1 > b.y0 && y - r < b.y1)) break;
        const d = (x - (target.x0 + target.x1) / 2) ** 2 + (y - (target.y0 + target.y1) / 2) ** 2;
        if (r > max || (r === max && d < score)) {
          max = r;
          winner = { x, y, radius: r };
          score = d;
        }
      }
    }
  }
  return winner;
}

test('maximal free square and tie breaking agree with exhaustive search on 1200 layouts', () => {
  let seed = 123456;
  const next = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * limit);
  };
  for (let n = 0; n < 1200; n++) {
    const target = { x0: next(8) / 4, y0: next(8) / 4, x1: 8 + next(87) / 4, y1: 8 + next(87) / 4 };
    const masks = Array.from({ length: next(8) }, () => {
      const x0 = next(128) / 4 - 4, y0 = next(128) / 4 - 4;
      return { x0, y0, x1: x0 + (next(56) + 1) / 4, y1: y0 + (next(56) + 1) / 4 };
    });
    const oracle = bruteForce(target, masks);
    assert.deepEqual(freeLanding(target, masks), oracle, 'layout ' + n);
    assert.deepEqual(freeLanding(target, masks.reverse()), oracle, 'reversed ' + n);
  }
});

test('disabled UIA controls still mask the target and cannot donate labels or become candidates', () => {
  const raw: Parameters<typeof uiaElementsFromTree>[0] = [
    { source: 'L1-tree', role: 'button', name: 'Save', rect: { x: 0, y: 0, width: 1, height: 1 } },
    { source: 'L1-tree', role: 'button', name: 'Other', state: 'disabled', rect: { x: 0.4, y: 0, width: 0.6, height: 1 } },
  ];
  const windowRect = { x0: 0, y0: 0, x1: 50, y1: 20 };
  const tree = normalizeUiaPerceptionPayload({ windowRect,
    elements: uiaElementsFromTree(raw, 50, 20), disabledControls: uiaElementsFromTree(raw, 50, 20, true) })!;
  assert.equal(tree.elements.length, 1);
  assert.equal(nativeLanding(tree, 'Other', 50, 20), null);
  const active = nativeLanding(tree, 'Save', 50, 20)!;
  assert.deepEqual([active.x, active.y, active.radius], [10, 10, 9]);
  tree.disabledControls![0].label = 'Save';
  assert.equal(nativeLanding(tree, 'Save', 50, 20), null);
  assert.equal(freeLanding(windowRect, [windowRect]), null);
  assert.equal(freeLanding(windowRect, [{ ...windowRect, x0: 8.99 }]), null);
  assert.equal(freeLanding(windowRect, [{ ...windowRect, y1: NaN }]), null);
  assert.equal(freeLanding(windowRect, Array(97).fill({ ...windowRect, x0: 49 })), null);
});
