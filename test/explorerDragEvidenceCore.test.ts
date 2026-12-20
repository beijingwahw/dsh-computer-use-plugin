import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dragCleanupMatches,
  dragEndpointsMatchElements,
  dragEvidenceMatches,
  dragFileEvidenceMatches,
  dragPathWithinWindow,
  dragVlmScopeMatches,
} from '../bench/explorerDragEvidenceCore.mjs';

const expected = {
  bytes: 20,
  sha256: 'ad223b8c77175dd07be914f908a9603cb61694e350293c9fed0d2b23ace4749b',
  text: 'EXPLORER DRAG PROOF\n',
};
const initialTruth = {
  source: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
  destination: { exists: false, size: 0, sha256: '', text: '' },
};
const finalTruth = {
  source: { exists: false, size: 0, sha256: '', text: '' },
  destination: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
};
const screenSize = { width: 2560, height: 1600 };
const windowPixels = { x: 205, y: 128, width: 1331, height: 1088 };
const sourceRect = { x: 0.2109375, y: 0.291875, width: 0.395703125, height: 0.023125 };
const destinationRect = { x: 0.2109375, y: 0.265, width: 0.395703125, height: 0.023125 };
const drags = [{
  start: { x: 800, y: 500 },
  end: { x: 800, y: 450 },
  foreground: { windowId: 'win32:123' },
}];
const images = [{ width: 1331, height: 1088 }, { width: 400, height: 200 }];
const frameSize = { width: 1600, height: 1000 };
const cleanup = {
  targetWindowId: 'win32:123',
  residualWindows: [],
  method: 'post-message-wm-close',
  killedExplorer: false,
};

function evidence(overrides = {}) {
  return {
    initialTruth,
    finalTruth,
    expected,
    actions: ['drag:proof'],
    drags,
    windowPixels,
    vlmWindowPixels: { width: 832, height: 680 },
    sourceRect,
    destinationRect,
    screenSize,
    images,
    frameSize,
    cleanup,
    ...overrides,
  };
}

test('explorer drag: exact file truth, physical path, VLM scope and cleanup pass', () => {
  assert.equal(dragFileEvidenceMatches(initialTruth, finalTruth, expected), true);
  assert.equal(dragPathWithinWindow(drags, windowPixels), true);
  assert.equal(dragEndpointsMatchElements(drags, sourceRect, destinationRect, screenSize), true);
  assert.equal(dragVlmScopeMatches(images, windowPixels, frameSize), true);
  assert.equal(dragCleanupMatches(cleanup), true);
  assert.equal(dragEvidenceMatches(evidence()), true);
});

test('explorer drag: source absence and exact destination bytes are mandatory', () => {
  assert.equal(dragFileEvidenceMatches(initialTruth, { ...finalTruth, source: initialTruth.source }, expected), false);
  assert.equal(dragFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    destination: { ...finalTruth.destination, sha256: '0'.repeat(64) },
  }, expected), false);
  assert.equal(dragFileEvidenceMatches({ ...initialTruth, destination: finalTruth.destination }, finalTruth, expected), false);
});

test('explorer drag: endpoints must hit UIA source/destination and stay inside the window', () => {
  assert.equal(dragEndpointsMatchElements([{ start: { x: 100, y: 100 }, end: drags[0].end }], sourceRect, destinationRect, screenSize), false);
  assert.equal(dragEndpointsMatchElements([{ start: drags[0].start, end: { x: 100, y: 100 } }], sourceRect, destinationRect, screenSize), false);
  assert.equal(dragPathWithinWindow([{ start: { x: 0, y: 0 }, end: drags[0].end }], windowPixels), false);
  assert.equal(dragPathWithinWindow([], windowPixels), false);
  assert.equal(dragPathWithinWindow([{ start: { x: Number.NaN, y: 500 }, end: drags[0].end }], windowPixels), false);
});

test('explorer drag: VLM images must fit the 2x window envelope and exclude the full frame', () => {
  assert.equal(dragVlmScopeMatches([], windowPixels, frameSize), false);
  assert.equal(dragVlmScopeMatches([{ width: frameSize.width, height: frameSize.height }], windowPixels, frameSize), false);
  assert.equal(dragVlmScopeMatches([{ width: windowPixels.width * 2 + 3, height: 100 }], windowPixels, frameSize), false);
});

test('explorer drag: cleanup must close only the exact probe HWND', () => {
  assert.equal(dragCleanupMatches({ ...cleanup, targetWindowId: 'window:123' }), false);
  assert.equal(dragCleanupMatches({ ...cleanup, residualWindows: [{ window_id: 'win32:123' }] }), false);
  assert.equal(dragCleanupMatches({ ...cleanup, method: 'kill-process' }), false);
  assert.equal(dragCleanupMatches({ ...cleanup, killedExplorer: true }), false);
});

test('explorer drag: missing policy drag or malformed evidence fails closed', () => {
  assert.equal(dragEvidenceMatches(evidence({ actions: ['click:proof'] })), false);
  assert.equal(dragEvidenceMatches(evidence({ drags: [] })), false);
  assert.equal(dragEvidenceMatches(evidence({ initialTruth: null })), false);
  assert.equal(dragEvidenceMatches({}), false);
});
