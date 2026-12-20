// 跨路径归一化坐标边缘律：helper / replay / sandbox host executor。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizedToPixel } from '../src/pointerCoordinates.ts';
import * as systemNs from '../src/system.ts';
import { replayOneTraced } from '../src/tools/replayActions.ts';
import { physicalBackendHostExecutor } from '../src/sandbox/apply.ts';

const SIZE = { width: 1920, height: 1080 };

test('normalizedToPixel clamps 1.0 to the last physical row/column and preserves mid-domain rounding', () => {
  assert.deepEqual(normalizedToPixel(1, 1, SIZE), { x: 1919, y: 1079 });
  assert.deepEqual(normalizedToPixel(0, 0, SIZE), { x: 0, y: 0 });
  assert.deepEqual(normalizedToPixel(0.25, 0.5, SIZE), { x: 480, y: 540 });
  assert.deepEqual(normalizedToPixel(0.9998, 0.9998, { width: 2560, height: 1600 }), { x: 2559, y: 1599 });
});

test('replay click/drag/move clamp edge coordinates before system dispatch', async t => {
  const calls: Array<{ tool: string; args: unknown[] }> = [];
  t.mock.method(systemNs.system, 'getScreenSize', async () => SIZE as never);
  t.mock.method(systemNs.system, 'clickMouse', async (...args: unknown[]) => { calls.push({ tool: 'click', args }); });
  t.mock.method(systemNs.system, 'dragMouse', async (...args: unknown[]) => { calls.push({ tool: 'drag', args }); });
  t.mock.method(systemNs.system, 'moveMouse', async (...args: unknown[]) => { calls.push({ tool: 'move', args }); });
  const cfg = { enableApprovalGate: false, dangerPatterns: '', riskPatterns: '', verifyActions: false } as never;

  await replayOneTraced({ tool: 'click_mouse', args: { x: 1, y: 1, target_description: 'edge' } }, cfg);
  await replayOneTraced({ tool: 'drag_mouse', args: { startX: 1, startY: 1, endX: 0, endY: 0, target_description: 'edge' } }, cfg);
  await replayOneTraced({ tool: 'move_mouse', args: { x: 1, y: 1 } }, cfg);

  assert.deepEqual(calls[0]?.args.slice(0, 2), [1919, 1079]);
  assert.deepEqual(calls[1]?.args.slice(0, 2), [{ x: 1919, y: 1079 }, { x: 0, y: 0 }]);
  assert.deepEqual(calls[2]?.args.slice(0, 2), [1919, 1079]);
});

test('sandbox host executor clamps click/move/drag edge coordinates before system dispatch', async t => {
  const calls: Array<{ tool: string; args: unknown[] }> = [];
  t.mock.method(systemNs.system, 'scroll', async () => {});
  t.mock.method(systemNs.system, 'getScreenSize', async () => SIZE as never);
  t.mock.method(systemNs.system, 'clickMouse', async (...args: unknown[]) => { calls.push({ tool: 'click', args }); });
  t.mock.method(systemNs.system, 'dragMouse', async (...args: unknown[]) => { calls.push({ tool: 'drag', args }); });
  t.mock.method(systemNs.system, 'moveMouse', async (...args: unknown[]) => { calls.push({ tool: 'move', args }); });
  const executor = physicalBackendHostExecutor(systemNs, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => null,
  });

  const click = await executor.executeAction({ kind: 'click_mouse', args: { x: 1, y: 1 } });
  const move = await executor.executeAction({ kind: 'move_mouse', args: { x: 1, y: 1 } });
  const drag = await executor.executeAction({ kind: 'drag_mouse', args: { startX: 1, startY: 1, endX: 0, endY: 0 } });

  assert.equal(click.ok, true, click.note);
  assert.equal(move.ok, true, move.note);
  assert.equal(drag.ok, true, drag.note);
  assert.deepEqual(calls[0]?.args.slice(0, 2), [1919, 1079]);
  assert.deepEqual(calls[1]?.args.slice(0, 2), [1919, 1079]);
  assert.deepEqual(calls[2]?.args.slice(0, 2), [{ x: 1919, y: 1079 }, { x: 0, y: 0 }]);
});
