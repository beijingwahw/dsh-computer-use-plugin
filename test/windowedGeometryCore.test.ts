import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOWED_TARGETS,
  imagesContainFullFrame,
  isSmallerThanFrame,
  isValidNormalizedRect,
  windowRectMatchesTarget,
  windowTargetPixels,
} from '../bench/windowedGeometryCore.mjs';

test('windowed geometry: targets are normalized, inset, and smaller than the frame', () => {
  for (const target of Object.values(WINDOWED_TARGETS)) {
    assert.equal(isValidNormalizedRect(target), true);
    assert.equal(windowRectMatchesTarget(target, target), true);
    assert.equal(isSmallerThanFrame(windowTargetPixels(target, 1600, 1000), { width: 1600, height: 1000 }), true);
  }
});

test('windowed geometry: pixel placement maps the normalized target into physical screen space', () => {
  assert.deepEqual(windowTargetPixels(WINDOWED_TARGETS.source, 2560, 1600), {
    x: 205, y: 128, width: 1331, height: 1088,
  });
  assert.throws(() => windowTargetPixels(WINDOWED_TARGETS.edge, 0, 1600), /invalid window target/);
});

test('windowed geometry: actual UIA rectangles must match the target and stay non-maximized', () => {
  assert.equal(windowRectMatchesTarget({ x: 0.081, y: 0.079, width: 0.519, height: 0.681 }, WINDOWED_TARGETS.source), true);
  assert.equal(windowRectMatchesTarget({ x: 0, y: 0, width: 1, height: 1 }, WINDOWED_TARGETS.source), false);
  assert.equal(windowRectMatchesTarget({ x: 0.3, y: 0.3, width: 0.2, height: 0.2 }, WINDOWED_TARGETS.source), false);
  assert.equal(windowRectMatchesTarget({ x: Number.NaN, y: 0.1, width: 0.5, height: 0.6 }, WINDOWED_TARGETS.source), false);
});

test('windowed geometry: full-frame images are rejected while smaller primary and ROI images pass', () => {
  const frame = { width: 1600, height: 1000 };
  assert.equal(isSmallerThanFrame({ width: 1568, height: 980 }, frame), true);
  assert.equal(isSmallerThanFrame(frame, frame), false);
  assert.equal(imagesContainFullFrame([{ width: 800, height: 600 }, frame], frame), true);
  assert.equal(imagesContainFullFrame([{ width: 800, height: 600 }], frame), false);
});
