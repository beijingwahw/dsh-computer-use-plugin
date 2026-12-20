import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTEPAD_TARGETS,
  notepadWindowCrop,
  notepadTargetsFromTree,
  validateNotepadGroundTruth,
} from '../bench/notepadGroundingBenchmarkCore.mjs';

const width = 1600;
const height = 1000;
const crop = { x0: 356, y0: 356, x1: 668, y1: 638 };
const rect = (x: number, y: number, w: number, h: number) => ({
  x: x / width, y: y / height, width: w / width, height: h / height,
});
const boxes: Record<string, [number, number, number, number]> = {
  '文本编辑器': [361, 426, 662, 602],
  '文件': [365, 395, 411, 425],
  '编辑': [418, 395, 464, 425],
  '查看': [470, 395, 516, 425],
  '新建标签页': [370, 430, 579, 457],
  '新建窗口': [370, 461, 579, 489],
  '打开': [370, 524, 579, 551],
  '最近使用': [370, 554, 579, 580],
  '保存': [370, 584, 579, 612],
  '另存为': [370, 616, 579, 644],
};
const tree = {
  elements: [
    { source: 'L1-tree', role: 'window', name: 'Notepad', state: 'enabled', rect: rect(356, 356, 312, 282) },
    { source: 'L1-tree', role: 'pane', name: '容器', state: 'enabled', rect: rect(356, 356, 312, 282) },
    { source: 'L1-tree', role: 'text', name: '保存', state: 'enabled', rect: rect(380, 590, 50, 20) },
    ...NOTEPAD_TARGETS.map(target => {
      const box = boxes[target.label];
      return {
        source: 'L1-tree',
        role: target.role === 'input' ? 'document' : 'menuitem',
        name: target.label,
        state: 'enabled',
        rect: rect(box[0], box[1], box[2] - box[0], box[3] - box[1]),
      };
    }),
  ],
};

test('real Notepad benchmark: only the DocumentControl and named menu items become targets', () => {
  assert.deepEqual(notepadWindowCrop(tree, width, height), crop);
  const targets = notepadTargetsFromTree(tree, width, height, crop);
  assert.deepEqual(targets.map(target => [target.label, target.role]), NOTEPAD_TARGETS.map(target => [target.label, target.role]));
  assert.equal(targets.length, 10);
  assert.equal(validateNotepadGroundTruth(targets, 312, 282), true);
  assert.deepEqual(targets[0].bbox, { x0: 5, y0: 70, x1: 306, y1: 246 });
  assert.deepEqual(targets[9].bbox, { x0: 14, y0: 260, x1: 223, y1: 282 });
});

test('real Notepad benchmark: duplicate, missing, disabled, or container-only matches fail closed', () => {
  assert.throws(() => notepadTargetsFromTree({ elements: tree.elements.filter(element => element.name !== '保存') }, width, height, crop), /expected one UIA menu for 保存/);
  assert.throws(() => notepadTargetsFromTree({ elements: [...tree.elements, tree.elements.find(element => element.name === '打开')] }, width, height, crop), /expected one UIA menu for 打开/);
  const disabled = structuredClone(tree);
  disabled.elements = disabled.elements.map(element => element.name === '编辑' && element.role === 'menuitem' ? { ...element, state: 'disabled' } : element);
  assert.throws(() => notepadTargetsFromTree(disabled, width, height, crop), /expected one UIA menu for 编辑/);
  const containerOnly = { elements: tree.elements.filter(element => !['document', 'menuitem'].includes(element.role)) };
  assert.throws(() => notepadTargetsFromTree(containerOnly, width, height, crop), /expected one UIA input for 文本编辑器/);
});

test('real Notepad benchmark: invalid crop and out-of-crop targets are rejected', () => {
  assert.throws(() => notepadWindowCrop({ elements: [] }, width, height), /root window rectangle unavailable/);
  assert.throws(() => notepadTargetsFromTree(tree, width, height, { x0: 10, y0: 10, x1: 10, y1: 20 }), /invalid crop rectangle/);
  assert.throws(() => notepadTargetsFromTree(tree, width, height, { x0: 900, y0: 900, x1: 1000, y1: 1000 }), /target outside crop/);
});

test('real Notepad benchmark: malformed rectangles and unexpected truth fail closed', () => {
  const malformed = structuredClone(tree);
  malformed.elements = malformed.elements.map(element => element.name === '文件' && element.role === 'menuitem'
    ? { ...element, rect: { x: Number.NaN, y: 0, width: 0.1, height: 0.1 } }
    : element);
  assert.throws(() => notepadTargetsFromTree(malformed, width, height, crop), /invalid UIA rectangle for 文件/);
  assert.throws(() => validateNotepadGroundTruth([{ id: 'x', label: 'x', role: 'menu', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 1, source: 'uia' }], 312, 282), /target count mismatch/);
});
