import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { PhysicalActionRouterImpl } = require('../dist/physicalExecution/router.js');
const { CapabilityCache } = require('../dist/physicalExecution/capabilityCache.js');
const { runGroundingSpine } = require('../dist/vlm/groundingSpine.js');

function ok(value: any) { return { ok: true, value }; }

function tabTree(active: number) {
  return {
    elements: ['Inbox', 'Archive'].map((name, index) => ({
      source: 'L1-tree', role: 'tabitem', name, selected: index === active,
      rect: { x: 0.1 + index * 0.1, y: 0.1, width: 0.09, height: 0.05 },
    })),
    funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
  };
}

function routerAdapter() {
  const calls: Record<string, any> = {};
  const record = (method: string, args: any) => { calls[method] = args; };
  const adapter: Record<string, any> = {
    clickMouse: async (args: any) => { record('clickMouse', args); return ok({ pixel: { x: args.x, y: args.y }, screen: { width: 1, height: 1 } }); },
    typeText: async (args: any) => { record('typeText', args); return ok({ typed_chars: args.text.length }); },
    scrollPage: async (args: any) => { record('scrollPage', args); return ok({}); },
    pressHotkey: async (args: any) => { record('pressHotkey', args); return ok({ pressed: args.keys }); },
    dragMouse: async (args: any) => { record('dragMouse', args); return ok({}); },
    holdKey: async (args: any) => { record('holdKey', args); return ok({ hold_id: 'h1', kind: 'key', target: args.key, ttl_ms: args.ttlMs, held: true }); },
    holdMouse: async (args: any) => { record('holdMouse', args); return ok({ hold_id: 'h2', kind: 'mouse', target: args.button, ttl_ms: args.ttlMs, held: true }); },
    releaseHold: async (args: any) => { record('releaseHold', args); return ok({ hold_id: args.holdId, released: true }); },
    releaseAllHolds: async (args: any) => { record('releaseAllHolds', args); return ok({ released: 1, hold_ids: ['h1'], reason: args.reason }); },
    getInputHolds: async (args: any) => { record('getInputHolds', args); return ok([]); },
    getInputHoldAudit: async (args: any) => { record('getInputHoldAudit', args); return ok([]); },
    switchWindow: async (args: any) => { record('switchWindow', args); return ok({ method: 'native', matched: args.keyword, keyword: args.keyword }); },
    switchWindowById: async (args: any) => { record('switchWindowById', args); return ok({ method: 'native', matched: 'Target', window_id: args.windowId }); },
    getUiTree: async (args: any) => { record('getUiTree', args); return ok(tabTree(adapter.tabIndex++ % 2)); },
    tabIndex: 0,
  };
  return { adapter, calls };
}

test('dist router coverage: valid actions route once with normalized args and signals', async () => {
  const { adapter, calls } = routerAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const cases: Array<[string, any, string]> = [
    ['click_mouse', { x: 0.25, y: 0.75, button: 'right', click_count: 2, expected_window_id: 'win32:1' }, 'clickMouse'],
    ['type_text', { text: 'abc', clear_first: true, expected_window_id: 'win32:1' }, 'typeText'],
    ['scroll_page', { direction: 'left', amount: 4 }, 'scrollPage'],
    ['press_hotkey', { keys: ['ctrl', 's'], expected_window_id: 'win32:1' }, 'pressHotkey'],
    ['drag_mouse', { start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 }, modifiers: ['ctrl'] }, 'dragMouse'],
    ['hold_key', { key: 'ctrl', ttl_ms: 1000 }, 'holdKey'],
    ['hold_mouse', { button: 'right', ttl_ms: 1000 }, 'holdMouse'],
    ['release_hold', { hold_id: 'h1' }, 'releaseHold'],
    ['release_all_holds', { reason: 'test' }, 'releaseAllHolds'],
    ['input_holds', {}, 'getInputHolds'],
    ['input_hold_audit', {}, 'getInputHoldAudit'],
    ['dismiss_popup', {}, 'pressHotkey'],
  ];
  for (const [kind, args, method] of cases) {
    const result = await router.dispatch({ kind, args }, 1, signal);
    assert.equal(result.failure, undefined, kind);
    assert.equal(result.rehearsed, false, kind);
    assert.ok(calls[method], `${kind} -> ${method}`);
  }
  assert.equal(calls.clickMouse.expectedWindowId, 'win32:1');
  assert.equal(calls.clickMouse.clickCount, 2);
  assert.equal(calls.typeText.clearFirst, true);
  assert.equal(calls.scrollPage.direction, 'left');
  assert.equal(calls.pressHotkey.signal, signal);
  assert.equal(calls.dragMouse.modifiers[0], 'ctrl');
  assert.equal((await router.dispatch({ kind: 'noop', args: {} }, 2)).effectDetected, null);
});

test('dist router coverage: malformed actions fail before delivery and preserve error taxonomy', async () => {
  const { adapter, calls } = routerAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const malformed: Array<[string, any, string]> = [
    ['click_mouse', { x: 2, y: 0.5 }, 'invalid-args'],
    ['click_mouse', { x: 0.5, y: 0.5, button: 'side' }, 'invalid-args'],
    ['click_mouse', { x: 0.5, y: 0.5, coordinate_space: 'screenshot' }, 'invalid-args'],
    ['type_text', { text: 42 }, 'invalid-args'],
    ['type_text', { text: 'x', clear_first: true, clearFirst: false }, 'invalid-args'],
    ['scroll_page', { direction: 'diagonal' }, 'invalid-args'],
    ['scroll_page', { amount: 0 }, 'invalid-args'],
    ['press_hotkey', { keys: [] }, 'invalid-args'],
    ['drag_mouse', { start: { x: -1, y: 0 }, end: { x: 1, y: 1 } }, 'invalid-args'],
    ['hold_key', { key: '' }, 'invalid-args'],
    ['hold_mouse', { button: 'side' }, 'invalid-args'],
    ['release_hold', { hold_id: '' }, 'invalid-args'],
    ['release_all_holds', { reason: '' }, 'invalid-args'],
    ['input_holds', { extra: true }, 'invalid-args'],
    ['switch_tab', { direction: 'sideways' }, 'invalid-args'],
    ['switch_window', { windowId: 'not-canonical' }, 'invalid-args'],
  ];
  for (const [kind, args, expected] of malformed) {
    const result = await router.dispatch({ kind, args }, 1);
    assert.equal(result.failure?.kind, expected, kind);
    assert.equal(result.effectDetected, false, kind);
  }
  assert.deepEqual(calls, {});
  const failing = {
    ...adapter,
    clickMouse: async () => ({ ok: false, error: { kind: 'transport_error', detail: 'down' } }),
  };
  const failed = await new PhysicalActionRouterImpl(failing).dispatch({ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }, 1);
  assert.equal(failed.failure?.kind, 'transport-error');
  assert.match(failed.failure?.detail ?? '', /\[transport_error\]/);
});

test('dist router coverage: window and tab switching preserve identity and capability semantics', async () => {
  const { adapter, calls } = routerAdapter();
  const capability = new CapabilityCache();
  capability.updateSwitchWindowMethod('native');
  const router = new PhysicalActionRouterImpl(adapter, capability);
  assert.equal(router.capability, capability);
  const exact = await router.dispatch({ kind: 'switch_window', args: { windowId: 'win32:1' } }, 1);
  assert.equal(exact.failure, undefined);
  assert.equal(calls.switchWindowById.windowId, 'win32:1');
  const titled = await router.dispatch({ kind: 'switch_window', args: { titleKeyword: 'Target' } }, 2);
  assert.equal(titled.failure, undefined);
  assert.equal(calls.switchWindow.keyword, 'Target');
  const cycled = await router.dispatch({ kind: 'switch_window', args: {} }, 3);
  assert.equal(cycled.failure, undefined);
  assert.deepEqual(calls.pressHotkey.keys, ['alt', 'tab']);
  const tab = await router.dispatch({ kind: 'switch_tab', args: { direction: 'next' } }, 4);
  assert.equal(tab.failure, undefined);
  assert.equal(tab.effectDetected, true);
  assert.deepEqual(calls.pressHotkey.keys, ['ctrl', 'tab']);
  const unavailable = new PhysicalActionRouterImpl(adapter, new CapabilityCache());
  unavailable.capability.updateSwitchWindowMethod('unavailable');
  const blocked = await unavailable.dispatch({ kind: 'switch_window', args: { titleKeyword: 'Target' } }, 5);
  assert.equal(blocked.failure?.kind, 'window-unavailable');
});

function element(label: string, bbox: any, confidence = 0.9) {
  return { id: 'v1', label, role: 'button', bbox, center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 }, confidence, source: 'vlm' };
}

function scriptedClient(replies: Array<{ ok: boolean; value?: any; error?: string }>) {
  let index = 0;
  const requests: any[] = [];
  return {
    requests,
    client: {
      configured: true,
      chatJson: async (req: any) => {
        requests.push(req);
        const reply = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: reply.ok, value: reply.value, error: reply.error, raw: JSON.stringify(reply.value ?? {}) };
      },
    },
  };
}

const targetBox = { x0: 300, y0: 150, x1: 380, y1: 200 };
const localTarget = { label: 'Target', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' };

test('dist grounding spine coverage: default, active ROI, disagreement, and failure paths remain bounded', async () => {
  const image = await sharp({ create: { width: 400, height: 240, channels: 3, background: '#303030' } }).png().toBuffer();
  const single = scriptedClient([{ ok: true, value: { elements: [element('Target', { x0: 305, y0: 155, x1: 375, y1: 195 })] } }]);
  const direct = await runGroundingSpine({ image, width: 400, height: 240, client: single.client, verifyGate: false, candidateLabels: ['Target'], localElements: [localTarget] });
  assert.equal(direct.ok, true);
  assert.equal(direct.passes.length, 1);
  assert.deepEqual(direct.elements[0].bbox, targetBox);

  const active = scriptedClient([
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [element('Target', { x0: 10, y0: 10, x1: 70, y1: 40 })] } },
  ]);
  const crops: any[] = [];
  const perceived = await runGroundingSpine({
    image, width: 400, height: 240, client: active.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], activePerception: true, maxPasses: 2,
    crop: async (_image: Buffer, roi: any) => { crops.push(roi); return image; },
  });
  assert.equal(perceived.passes.length, 2);
  assert.equal(perceived.passes[1].reason, 'missing-label');
  assert.deepEqual(perceived.elements[0].bbox, targetBox);
  assert.equal(crops.length, 1);

  const disagreement = scriptedClient([
    { ok: true, value: { elements: [element('Target', { x0: 0, y0: 0, x1: 20, y1: 20 })] } },
    { ok: true, value: { elements: [element('Target', { x0: 20, y0: 20, x1: 80, y1: 50 })] } },
  ]);
  const refined = await runGroundingSpine({
    image, width: 400, height: 240, client: disagreement.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], activePerception: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(refined.passes[1].reason, 'local-disagreement');
  assert.deepEqual(refined.elements[0].bbox, targetBox);

  const optional = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.4)] } },
    { ok: false, error: 'optional pass failed' },
  ]);
  const preserved = await runGroundingSpine({
    image, width: 400, height: 240, client: optional.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], activePerception: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(preserved.ok, true);
  assert.equal(preserved.passes[1].result.ok, false);
  assert.deepEqual(preserved.elements[0].bbox, targetBox);

  const failedClient = scriptedClient([{ ok: false, error: 'model down' }]);
  const failed = await runGroundingSpine({ image, width: 400, height: 240, client: failedClient.client, verifyGate: false });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'model down');
  const before = failedClient.requests.length;
  const invalid = await runGroundingSpine({ image: Buffer.alloc(0), width: 0, height: 0, client: failedClient.client });
  assert.equal(invalid.ok, false);
  assert.equal(failedClient.requests.length, before);
});
