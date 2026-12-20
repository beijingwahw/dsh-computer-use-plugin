import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUAL_NOTEPAD_TARGETS,
  decoyExceedsTargetRoiEnvelope,
  dualWindowGeometryMatches,
  normalizedRectToFramePixels,
  rectsAreDisjoint,
  selectDualNotepadWindows,
} from '../bench/dualNotepadGeometryCore.mjs';

const FRAME = { width: 1600, height: 1000 };

test('dual Notepad geometry: targets are inset, disjoint, and the decoy is larger', () => {
  for (const rect of Object.values(DUAL_NOTEPAD_TARGETS)) {
    assert.equal(rect.x > 0 && rect.y > 0, true);
    assert.equal(rect.x + rect.width < 1 && rect.y + rect.height < 1, true);
  }
  assert.equal(rectsAreDisjoint(DUAL_NOTEPAD_TARGETS.target, DUAL_NOTEPAD_TARGETS.decoy), true);
  const target = normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.target, FRAME.width, FRAME.height);
  const decoy = normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.decoy, FRAME.width, FRAME.height);
  assert.equal(target.width < decoy.width && target.height < decoy.height, true);
});

test('dual Notepad geometry: physical placement maps into the primary screen', () => {
  assert.deepEqual(normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.target, 2560, 1600), {
    x: 102, y: 128, width: 614, height: 480,
  });
  assert.deepEqual(normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.decoy, 2560, 1600), {
    x: 1075, y: 160, width: 1280, height: 992,
  });
});

test('dual Notepad geometry: actual UIA rectangles must match both targets and stay disjoint', () => {
  const target = { x: 0.0401, y: 0.0799, width: 0.2399, height: 0.3001 };
  const decoy = { x: 0.4199, y: 0.1001, width: 0.5001, height: 0.6199 };
  assert.equal(dualWindowGeometryMatches(target, decoy, FRAME), true);
  assert.equal(dualWindowGeometryMatches({ x: 0, y: 0, width: 1, height: 1 }, decoy, FRAME), false);
  assert.equal(dualWindowGeometryMatches(target, { ...decoy, x: 0.2 }, FRAME), false);
  assert.equal(dualWindowGeometryMatches(target, { ...decoy, width: Number.NaN }, FRAME), false);
});

test('dual Notepad geometry: peer selection tolerates the decoy HWND changing after file open', () => {
  const target = { window_id: 'win32:100', process_id: 42, title: 'report.txt - Notepad' };
  const oldDecoy = { window_id: 'win32:200', process_id: 42, title: '无标题 - Notepad' };
  const newDecoy = { window_id: 'win32:300', process_id: 42, title: 'report.txt - Notepad' };
  assert.equal(selectDualNotepadWindows([target, oldDecoy], target.window_id, 'report.txt'), null);
  assert.deepEqual(selectDualNotepadWindows([target, newDecoy], target.window_id, 'report.txt'), { target, decoy: newDecoy });
  assert.equal(selectDualNotepadWindows([target, newDecoy, { window_id: 'win32:400', process_id: 42, title: 'report.txt - Notepad' }], target.window_id, 'report.txt'), null);
});

test('dual Notepad geometry: a decoy full-window request exceeds the target ROI envelope', () => {
  const target = normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.target, FRAME.width, FRAME.height);
  const decoy = normalizedRectToFramePixels(DUAL_NOTEPAD_TARGETS.decoy, FRAME.width, FRAME.height);
  assert.equal(decoyExceedsTargetRoiEnvelope(target, decoy), true);
  assert.equal(decoyExceedsTargetRoiEnvelope(target, { x: 0, y: 0, width: target.width * 2, height: target.height * 2 }), false);
  assert.equal(rectsAreDisjoint({ x: 0.1, y: 0.1, width: 0.4, height: 0.4 }, { x: 0.5, y: 0.1, width: 0.4, height: 0.4 }), true);
  assert.equal(rectsAreDisjoint({ x: 0.1, y: 0.1, width: 0.4, height: 0.4 }, { x: 0.45, y: 0.1, width: 0.4, height: 0.4 }), false);
});
