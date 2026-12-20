import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  navigationActionTimeline,
  navigationCleanupMatches,
  navigationEvidenceMatches,
  navigationObservationMatches,
  navigationServerEvidenceMatches,
  navigationVlmScopeMatches,
  type NavigationServerState,
} from '../bench/edgeNavigationEvidenceCore.mjs';

const targetWindowId = 'win32:100';
const initialTargetId = 'page-1';
const finalTargetId = 'page-2';
const twoUrl = 'http://127.0.0.1:1234/two';
const threeUrl = 'http://127.0.0.1:1234/three';
const hotkeyDispatches = [
  { at: 200, keys: ['ctrl', 't'], foreground: { windowId: targetWindowId } },
  { at: 300, keys: ['ctrl', 'l'], foreground: { windowId: targetWindowId } },
  { at: 500, keys: ['enter'], foreground: { windowId: targetWindowId } },
  { at: 600, keys: ['ctrl', 'l'], foreground: { windowId: targetWindowId } },
  { at: 800, keys: ['enter'], foreground: { windowId: targetWindowId } },
  { at: 900, keys: ['alt', 'left'], foreground: { windowId: targetWindowId } },
  { at: 1000, keys: ['alt', 'right'], foreground: { windowId: targetWindowId } },
  { at: 1100, keys: ['ctrl', 'r'], foreground: { windowId: targetWindowId } },
];
const typeDispatches = [
  { at: 400, text: twoUrl, foreground: { windowId: targetWindowId } },
  { at: 700, text: threeUrl, foreground: { windowId: targetWindowId } },
];
const serverState: NavigationServerState = {
  ready: true,
  maxHistoryLength: 2,
  requestCounts: { '/one': 1, '/two': 1, '/three': 2 },
  events: [
    { seq: 1, event: 'pageshow', path: '/one', at: 100, navigationType: 'navigate', requestCounts: { '/one': 1, '/two': 0, '/three': 0 } },
    { seq: 2, event: 'pageshow', path: '/two', at: 500, navigationType: 'navigate', requestCounts: { '/one': 1, '/two': 1, '/three': 0 } },
    { seq: 3, event: 'pageshow', path: '/three', at: 800, navigationType: 'navigate', requestCounts: { '/one': 1, '/two': 1, '/three': 1 } },
    { seq: 4, event: 'pageshow', path: '/two', at: 900, navigationType: 'back_forward', requestCounts: { '/one': 1, '/two': 1, '/three': 1 } },
    { seq: 5, event: 'pageshow', path: '/three', at: 1000, navigationType: 'back_forward', requestCounts: { '/one': 1, '/two': 1, '/three': 1 } },
    { seq: 6, event: 'pageshow', path: '/three', at: 1000, navigationType: 'reload', requestCounts: { '/one': 1, '/two': 1, '/three': 2 } },
  ],
};
const observations = [
  { activeTargetId: initialTargetId, activePath: '/one', targetCount: 1, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'visible' }] },
  { activeTargetId: finalTargetId, activePath: '/two', targetCount: 2, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'hidden' }, { targetId: finalTargetId, path: '/two', visibility: 'visible' }] },
  { activeTargetId: finalTargetId, activePath: '/three', targetCount: 2, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'hidden' }, { targetId: finalTargetId, path: '/three', visibility: 'visible' }] },
  { activeTargetId: finalTargetId, activePath: '/two', targetCount: 2, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'hidden' }, { targetId: finalTargetId, path: '/two', visibility: 'visible' }] },
  { activeTargetId: finalTargetId, activePath: '/three', targetCount: 2, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'hidden' }, { targetId: finalTargetId, path: '/three', visibility: 'visible' }] },
  { activeTargetId: finalTargetId, activePath: '/three', activeNavigationType: 'reload', targetCount: 2, pages: [{ targetId: initialTargetId, path: '/one', visibility: 'hidden' }, { targetId: finalTargetId, path: '/three', visibility: 'visible' }] },
];
const requests = [
  { at: 100, windowId: targetWindowId, image: { width: 751, height: 501 } },
  { at: 1300, windowId: targetWindowId, image: { width: 751, height: 501 } },
];
const frameSize = { width: 1600, height: 1000 };
const cleanup = { remaining: [] };

function evidence(overrides = {}) {
  return {
    hotkeyDispatches,
    typeDispatches,
    clickDispatches: [],
    scrollDispatches: [],
    targetWindowId,
    twoUrl,
    threeUrl,
    serverState,
    observations,
    initialTargetId,
    requests,
    frameSize,
    cleanup,
    ...overrides,
  };
}

test('edge navigation: exact new-tab, navigation, history and reload chain pass', () => {
  const timeline = navigationActionTimeline(evidence());
  assert.equal(timeline?.firstActionAt, 200);
  assert.equal(timeline?.lastActionAt, 1100);
  assert.equal(navigationServerEvidenceMatches(serverState), true);
  assert.equal(navigationObservationMatches(observations, initialTargetId), true);
  assert.equal(navigationVlmScopeMatches({ requests, targetWindowId, frameSize, firstActionAt: 200, lastActionAt: 1100 }), true);
  assert.equal(navigationCleanupMatches(cleanup), true);
  assert.equal(navigationEvidenceMatches(evidence()), true);
});

test('edge navigation: physical actions must be exact, ordered and target-bound', () => {
  assert.equal(navigationActionTimeline(evidence({ hotkeyDispatches: hotkeyDispatches.slice(1) })), null);
  assert.equal(navigationActionTimeline(evidence({ typeDispatches: [{ ...typeDispatches[0], text: threeUrl }, typeDispatches[1]] })), null);
  assert.equal(navigationActionTimeline(evidence({ hotkeyDispatches: hotkeyDispatches.map((item, index) => index === 6 ? { ...item, keys: ['ctrl', 'r'] } : item) })), null);
  assert.equal(navigationActionTimeline(evidence({ clickDispatches: [{}] })), null);
  assert.equal(navigationActionTimeline(evidence({ scrollDispatches: [{}] })), null);
  assert.equal(navigationActionTimeline(evidence({ hotkeyDispatches: hotkeyDispatches.map(item => ({ ...item, foreground: { windowId: 'win32:200' } })) })), null);
});

test('edge navigation: server truth requires exact pageshow sequence and real reload', () => {
  assert.equal(navigationServerEvidenceMatches({ ...serverState, events: serverState.events!.slice(0, -1) }), false);
  assert.equal(navigationServerEvidenceMatches({ ...serverState, events: serverState.events!.map((event, index) => index === 5 ? { ...event, navigationType: 'navigate' } : event) }), false);
  assert.equal(navigationServerEvidenceMatches({ ...serverState, events: serverState.events!.map((event, index) => index === 5 ? { ...event, requestCounts: { '/one': 1, '/two': 1, '/three': 1 } } : event) }), false);
  assert.equal(navigationServerEvidenceMatches({ ...serverState, maxHistoryLength: 1 }), false);
});

test('edge navigation: CDP truth requires distinct tab identity and exact visible-page sequence', () => {
  assert.equal(navigationObservationMatches(observations.slice(1), initialTargetId), false);
  assert.equal(navigationObservationMatches(observations.map((item, index) => index === 5 ? { ...item, activeTargetId: initialTargetId } : item), initialTargetId), false);
  assert.equal(navigationObservationMatches(observations.map((item, index) => index === 3 ? { ...item, activePath: '/one' } : item), initialTargetId), false);
  assert.equal(navigationObservationMatches(observations.map((item, index) => index === 5 ? { ...item, activeNavigationType: 'navigate' } : item), initialTargetId), false);
  assert.equal(navigationObservationMatches([
    observations[0],
    observations[1],
    { ...observations[1], activePath: '/two' },
    ...observations.slice(2),
  ], initialTargetId), true);
});

test('edge navigation: VLM scope excludes full frame and requires both sides of the action chain', () => {
  assert.equal(navigationVlmScopeMatches({ requests: [...requests, { at: 300, windowId: 'win32:200', image: { width: 751, height: 501 } }], targetWindowId, frameSize, firstActionAt: 200, lastActionAt: 1100 }), false);
  assert.equal(navigationVlmScopeMatches({ requests: [{ at: 100, windowId: targetWindowId, image: { width: 1600, height: 1000 } }], targetWindowId, frameSize, firstActionAt: 200, lastActionAt: 1100 }), false);
  assert.equal(navigationVlmScopeMatches({ requests: [requests[1]], targetWindowId, frameSize, firstActionAt: 200, lastActionAt: 1100 }), false);
});

test('edge navigation: cleanup and malformed inputs fail closed', () => {
  assert.equal(navigationCleanupMatches({ remaining: [{}] }), false);
  assert.equal(navigationEvidenceMatches({}), false);
  assert.equal(navigationEvidenceMatches(null), null);
  assert.equal(navigationActionTimeline(null), null);
  assert.equal(navigationServerEvidenceMatches(null), false);
  assert.equal(navigationObservationMatches(null, initialTargetId), false);
  assert.equal(navigationVlmScopeMatches(null), false);
});
