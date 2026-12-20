import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EDGE_TARGETS,
  edgeWindowCrop,
  edgeTargetsFromTree,
  validateEdgeGroundTruth,
} from '../bench/edgeGroundingBenchmarkCore.mjs';

const width = 1600;
const height = 1000;
const crop = { x0: 6, y0: 6, x1: 757, y1: 507 };
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h });
const tree = {
  elements: [
    { source: 'L1-tree', role: 'window', name: 'Edge Autonomy Form', state: 'enabled', rect: rect(0.00390625, 0.00625, 0.46875, 0.5) },
    { source: 'L1-tree', role: 'document', name: 'Edge Autonomy Form', state: 'enabled', rect: rect(0.00703125, 0.00625, 0.4625, 0.495) },
    { source: 'L1-tree', role: 'text', name: 'REPORT NAME', state: 'enabled', rect: rect(0.02, 0.10, 0.04, 0.02) },
    { source: 'L1-tree', role: 'edit', name: 'REPORT NAME', state: 'enabled', rect: rect(0.06875, 0.095625, 0.2125, 0.03125) },
    { source: 'L1-tree', role: 'text', name: 'OWNER', state: 'enabled', rect: rect(0.02, 0.14, 0.03, 0.02) },
    { source: 'L1-tree', role: 'edit', name: 'OWNER', state: 'enabled', rect: rect(0.04765625, 0.1375, 0.2125, 0.03125) },
    { source: 'L1-tree', role: 'edit', name: 'NOTE', state: 'enabled', rect: rect(0.03984375, 0.179375, 0.21171875, 0.045625) },
    { source: 'L1-tree', role: 'button', name: 'APPLY REPORT', state: 'enabled', rect: rect(0.02265625, 0.24625, 0.069140625, 0.03375) },
  ],
};

test('real Edge benchmark: only named UIA edit/button controls become targets', () => {
  assert.deepEqual(edgeWindowCrop(tree, width, height), crop);
  const targets = edgeTargetsFromTree(tree, width, height, crop);
  assert.deepEqual(targets.map(target => [target.label, target.role]), EDGE_TARGETS.map(target => [target.label, target.role]));
  assert.equal(targets.length, 4);
  assert.equal(validateEdgeGroundTruth(targets, crop.x1 - crop.x0, crop.y1 - crop.y0), true);
  assert.deepEqual(targets[0].bbox, { x0: 104, y0: 89, x1: 444, y1: 121 });
});

test('real Edge benchmark: duplicate, missing, disabled, or container matches fail closed', () => {
  assert.throws(() => edgeTargetsFromTree({ elements: tree.elements.filter(element => element.name !== 'OWNER') }, width, height, crop), /expected one UIA input for OWNER/);
  assert.throws(() => edgeTargetsFromTree({ elements: [...tree.elements, { ...tree.elements[3] }] }, width, height, crop), /expected one UIA input for REPORT NAME/);
  const disabled = structuredClone(tree);
  disabled.elements = disabled.elements.map(element => element.name === 'NOTE' && element.role === 'edit' ? { ...element, state: 'disabled' } : element);
  assert.throws(() => edgeTargetsFromTree(disabled, width, height, crop), /expected one UIA input for NOTE/);
  const containerOnly = { elements: tree.elements.filter(element => !['edit', 'button'].includes(element.role)) };
  assert.throws(() => edgeTargetsFromTree(containerOnly, width, height, crop), /expected one UIA input for REPORT NAME/);
});

test('real Edge benchmark: invalid crop and out-of-crop targets are rejected', () => {
  assert.throws(() => edgeWindowCrop({ elements: [] }, width, height), /root window rectangle unavailable/);
  assert.throws(() => edgeTargetsFromTree(tree, width, height, { x0: 10, y0: 10, x1: 10, y1: 20 }), /invalid crop rectangle/);
  assert.throws(() => edgeTargetsFromTree(tree, width, height, { x0: 900, y0: 900, x1: 1000, y1: 1000 }), /target outside crop/);
});
