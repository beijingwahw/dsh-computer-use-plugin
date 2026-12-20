import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MOVING_WINDOW_TARGETS,
  clicksWithinWindow,
  movingWindowGeometryMatches,
  normalizedRectToFrameCrop,
  vlmImageFitsWindowEnvelope,
  windowTargetPixels,
} from '../bench/movingWindowGeometryCore.mjs';

const FRAME = { width: 1600, height: 1000 };
const SCREEN = { width: 2560, height: 1600 };

test('moving window geometry: initial and moved targets are distinct and inset', () => {
  for (const rect of Object.values(MOVING_WINDOW_TARGETS)) {
    assert.equal(rect.x > 0 && rect.y > 0, true);
    assert.equal(rect.x + rect.width < 1 && rect.y + rect.height < 1, true);
  }
  assert.equal(MOVING_WINDOW_TARGETS.initial.x !== MOVING_WINDOW_TARGETS.moved.x, true);
  assert.equal(MOVING_WINDOW_TARGETS.initial.y !== MOVING_WINDOW_TARGETS.moved.y, true);
  assert.equal(MOVING_WINDOW_TARGETS.initial.width !== MOVING_WINDOW_TARGETS.moved.width, true);
  assert.equal(MOVING_WINDOW_TARGETS.initial.height !== MOVING_WINDOW_TARGETS.moved.height, true);
});

test('moving window geometry: physical targets map to distinct VLM crop sizes', () => {
  assert.deepEqual(windowTargetPixels(MOVING_WINDOW_TARGETS.initial, SCREEN.width, SCREEN.height), {
    x: 60, y: 60, width: 1100, height: 720,
  });
  assert.deepEqual(windowTargetPixels(MOVING_WINDOW_TARGETS.moved, SCREEN.width, SCREEN.height), {
    x: 400, y: 180, width: 1280, height: 800,
  });
  assert.deepEqual(normalizedRectToFrameCrop(MOVING_WINDOW_TARGETS.initial, FRAME.width, FRAME.height), {
    x0: 37, y0: 37, x1: 725, y1: 488,
  });
  assert.deepEqual(normalizedRectToFrameCrop(MOVING_WINDOW_TARGETS.moved, FRAME.width, FRAME.height), {
    x0: 250, y0: 112, x1: 1050, y1: 613,
  });
});

test('moving window geometry: actual UIA rectangles must match both targets', () => {
  const initial = { x: 0.0234, y: 0.0376, width: 0.4297, height: 0.4499 };
  const moved = { x: 0.1641, y: 0.1124, width: 0.5001, height: 0.4999 };
  assert.equal(movingWindowGeometryMatches(initial, moved, FRAME), true);
  assert.equal(movingWindowGeometryMatches({ x: 0, y: 0, width: 1, height: 1 }, moved, FRAME), false);
  assert.equal(movingWindowGeometryMatches(initial, initial, FRAME), false);
  assert.equal(movingWindowGeometryMatches(initial, { ...moved, width: Number.NaN }, FRAME), false);
});

test('moving window geometry: post-move clicks must land in the moved window', () => {
  const movedPixels = windowTargetPixels(MOVING_WINDOW_TARGETS.moved, SCREEN.width, SCREEN.height);
  assert.equal(clicksWithinWindow([{ x: 500, y: 250 }], movedPixels), true);
  assert.equal(clicksWithinWindow([{ x: 100, y: 100 }], movedPixels), false);
  assert.equal(clicksWithinWindow([], movedPixels), false);
});

test('moving window geometry: VLM images must fit the active window ROI envelope', () => {
  const initialCrop = normalizedRectToFrameCrop(MOVING_WINDOW_TARGETS.initial, FRAME.width, FRAME.height);
  const movedCrop = normalizedRectToFrameCrop(MOVING_WINDOW_TARGETS.moved, FRAME.width, FRAME.height);
  const initialPixels = { width: initialCrop.x1 - initialCrop.x0, height: initialCrop.y1 - initialCrop.y0 };
  const movedPixels = { width: movedCrop.x1 - movedCrop.x0, height: movedCrop.y1 - movedCrop.y0 };
  assert.equal(vlmImageFitsWindowEnvelope({ width: 688, height: 451 }, initialPixels), true);
  assert.equal(vlmImageFitsWindowEnvelope({ width: 800, height: 501 }, movedPixels), true);
  assert.equal(vlmImageFitsWindowEnvelope({ width: 1600, height: 1000 }, movedPixels), true);
  assert.equal(vlmImageFitsWindowEnvelope({ width: 1603, height: 1005 }, movedPixels), false);
});
