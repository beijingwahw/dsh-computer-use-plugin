import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scrollActionTimeline,
  scrollCleanupMatches,
  scrollEvidenceMatches,
  scrollVlmScopeMatches,
  scrollWorldEvidenceMatches,
} from '../bench/edgeScrollEvidenceCore.mjs';

const targetWindowId = 'win32:100';
const windowRect = { x: 0.00390625, y: 0.00625, width: 0.46875, height: 0.5 };
const scrollDispatches = [{ at: 200, direction: 'down', amount: 1000, foreground: { windowId: targetWindowId } }];
const clickDispatches = [{ at: 400, normalized: { x: 0.06, y: 0.4575 }, foreground: { windowId: targetWindowId } }];
const worldState = {
  ready: true,
  initialButtonVisible: false,
  scrollY: 523,
  maxScrollY: 523,
  scrollCount: 1,
  buttonVisible: true,
  applied: true,
  done: true,
  applyCount: 1,
  applyScrollY: 523,
  applyButtonVisible: true,
  events: ['ready', 'scroll', 'apply'],
};
const requests = [
  { at: 100, windowId: targetWindowId, image: { width: 751, height: 501 } },
  { at: 500, windowId: targetWindowId, image: { width: 751, height: 501 } },
];
const frameSize = { width: 1600, height: 1000 };
const cleanup = { remaining: [] };

function evidence(overrides = {}) {
  return {
    scrollDispatches,
    clickDispatches,
    typeDispatches: [],
    hotkeyDispatches: [],
    targetWindowId,
    windowRect,
    worldState,
    requests,
    frameSize,
    cleanup,
    ...overrides,
  };
}

test('edge scroll: valid physical scroll→click, HTTP truth, VLM scope and cleanup pass', () => {
  assert.deepEqual(scrollActionTimeline(evidence()), { scrollAt: 200, clickAt: 400, direction: 'down', amount: 1000 });
  assert.equal(scrollWorldEvidenceMatches(worldState), true);
  assert.equal(scrollVlmScopeMatches({ requests, targetWindowId, frameSize, scrollAt: 200 }), true);
  assert.equal(scrollCleanupMatches(cleanup), true);
  assert.equal(scrollEvidenceMatches(evidence()), true);
});

test('edge scroll: physical actions must be exact, ordered and bound to the target window', () => {
  assert.equal(scrollActionTimeline(evidence({ scrollDispatches: [] })), null);
  assert.equal(scrollActionTimeline(evidence({ scrollDispatches: [{ ...scrollDispatches[0], amount: 5 }] })), null);
  assert.equal(scrollActionTimeline(evidence({ clickDispatches: [{ ...clickDispatches[0], at: 100 }] })), null);
  assert.equal(scrollActionTimeline(evidence({ clickDispatches: [{ ...clickDispatches[0], foreground: { windowId: 'win32:200' } }] })), null);
  assert.equal(scrollActionTimeline(evidence({ clickDispatches: [{ ...clickDispatches[0], normalized: { x: 0.9, y: 0.9 } }] })), null);
  assert.equal(scrollActionTimeline(evidence({ typeDispatches: [{}] })), null);
  assert.equal(scrollActionTimeline(evidence({ hotkeyDispatches: [{}] })), null);
});

test('edge scroll: HTTP truth requires hidden→scrolled→visible→applied event order', () => {
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, initialButtonVisible: true }), false);
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, scrollCount: 0 }), false);
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, maxScrollY: 0 }), false);
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, applyCount: 2 }), false);
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, events: ['ready', 'apply', 'scroll'] }), false);
  assert.equal(scrollWorldEvidenceMatches({ ...worldState, applyButtonVisible: false }), false);
});

test('edge scroll: VLM must only see the exact window and observe both sides of the scroll', () => {
  assert.equal(scrollVlmScopeMatches({ requests: [...requests, { at: 300, windowId: 'win32:200', image: { width: 751, height: 501 } }], targetWindowId, frameSize, scrollAt: 200 }), false);
  assert.equal(scrollVlmScopeMatches({ requests: [{ at: 100, windowId: targetWindowId, image: { width: 1600, height: 1000 } }], targetWindowId, frameSize, scrollAt: 200 }), false);
  assert.equal(scrollVlmScopeMatches({ requests: [requests[1]], targetWindowId, frameSize, scrollAt: 200 }), false);
  assert.equal(scrollVlmScopeMatches({ requests, targetWindowId, frameSize, scrollAt: 600 }), false);
});

test('edge scroll: cleanup and malformed inputs fail closed', () => {
  assert.equal(scrollCleanupMatches({ remaining: [{}] }), false);
  assert.equal(scrollCleanupMatches(null), false);
  assert.equal(scrollEvidenceMatches({}), false);
  assert.equal(scrollEvidenceMatches(null), false);
  assert.equal(scrollActionTimeline(null), null);
  assert.equal(scrollVlmScopeMatches(null), false);
  assert.equal(scrollWorldEvidenceMatches(null), false);
});
