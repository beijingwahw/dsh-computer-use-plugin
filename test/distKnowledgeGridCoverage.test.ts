import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { dispatchElementsToGrid, faultPatches } = require('../dist/knowledge/gridDispatch.js');

function element(name: string, x: number, y: number, width = 0.1, height = 0.1) {
  return {
    role: 'button', name, state: 'enabled', selected: false, score: 0.9,
    rect: { x, y, width, height },
  };
}

test('dist knowledge grid coverage: fault patches cover every region with explicit provenance', () => {
  const patches = faultPatches({ cols: 2, rows: 2 }, 'tree unavailable');
  assert.equal(patches.length, 4);
  assert.deepEqual(patches.map((patch: any) => patch.region.id), ['g0x0', 'g0x1', 'g1x0', 'g1x1']);
  for (const patch of patches) {
    assert.deepEqual(patch.elements, []);
    assert.equal(patch.funnelDepth, 'empty');
    assert.deepEqual(patch.fault, { source: 'L1', detail: 'tree unavailable' });
    assert.equal(Number.isFinite(patch.capturedAt), true);
  }
});

test('dist knowledge grid coverage: dispatch uses half-open cells and clamps outer edges', () => {
  const patches = dispatchElementsToGrid([
    element('center', 0.45, 0.45),
    element('right-edge', 0.95, 0.95),
    element('left-edge', -0.2, -0.2),
    element('same-cell', 0.5, 0.5),
  ], { cols: 2, rows: 2 }, 'L2', 'L2-ocr');
  assert.equal(patches.length, 4);
  const byId = new Map<string, any>(patches.map((patch: any) => [patch.region.id, patch]));
  assert.deepEqual(byId.get('g1x1').elements.map((item: any) => item.name), ['center', 'right-edge', 'same-cell']);
  assert.deepEqual(byId.get('g0x0').elements.map((item: any) => item.name), ['left-edge']);
  assert.equal(byId.get('g1x1').funnelDepth, 'L2');
  assert.equal(byId.get('g0x1').funnelDepth, 'empty');
  assert.equal(byId.get('g1x1').elements[0].source, 'L2-ocr');
  assert.equal(Number.isFinite(byId.get('g1x1').capturedAt), true);
});
