import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import * as backend from '../src/physicalBackend.ts';
import { journal } from '../src/journal.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';
import { createReplayActionsTool, replayOneVerified } from '../src/tools/replayActions.ts';

const replayLine = (
  entry: { tool: string; args?: Record<string, any> },
  config?: Parameters<typeof replayOneVerified>[1],
): Promise<string> => replayOneVerified(entry, config).then(result => result.line);
import { gatedReplayOne } from '../src/replayGate.ts';
import { SAFETY_GATE_BLOCK } from '../src/tools/actionGate.ts';

type SurfaceDrag = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  surface: string,
) => Promise<void>;

function installPrimaryCounters(t: TestContext) {
  const calls = { size: 0, click: 0, drag: 0, clickPixels: [] as unknown[], dragPoints: [] as unknown[] };
  t.mock.method(system, 'getScreenSize', async () => {
    calls.size++;
    return { width: 1920, height: 1080 };
  });
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
    calls.click++;
    calls.clickPixels.push(args);
  });
  t.mock.method(system, 'dragMouse', async (...args: unknown[]) => {
    calls.drag++;
    calls.dragPoints.push(args);
  });
  return calls;
}

function installSurfaceDrag(t: TestContext, fn: SurfaceDrag): void {
  const owner = system as unknown as { dragMouseSurface?: SurfaceDrag };
  const previous = owner.dragMouseSurface;
  owner.dragMouseSurface = fn;
  t.after(() => {
    if (previous) owner.dragMouseSurface = previous;
    else delete owner.dragMouseSurface;
  });
}

function assertNoPrimaryDispatch(calls: ReturnType<typeof installPrimaryCounters>): void {
  assert.equal(calls.size, 0, 'surface-local replay must not read primary-screen size');
  assert.equal(calls.click, 0, 'surface-local replay must not dispatch a primary click');
  assert.equal(calls.drag, 0, 'surface-local replay must not dispatch a primary drag');
}

test('system surface pointer APIs preserve local coordinates, surface identity and cancellation signal', async t => {
  const previousLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  t.after(() => {
    if (previousLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
    else process.env.DSH_FORCE_LEGACY_SYSTEM = previousLegacy;
  });
  const calls: any[] = [];
  backend._setAdapterForTests({
    clickMouse: async (args: any) => { calls.push({ kind: 'click', ...args }); return { ok: true as const, value: undefined }; },
    dragMouse: async (args: any) => { calls.push({ kind: 'drag', ...args }); return { ok: true as const, value: undefined }; },
  } as never);
  t.after(() => backend._setAdapterForTests(null));

  await system.clickMouseSurface(0.4, 0.6, 'right', 'host:1');
  await system.dragMouseSurface({ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }, 'android:device-7');

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(({ kind, x, y, button, start, end, surface, dryRun }) =>
      kind === 'click' ? { kind, x, y, button, surface, dryRun } : { kind, start, end, surface, dryRun }),
    [
      { kind: 'click', x: 0.4, y: 0.6, button: 'right', surface: 'host:1', dryRun: false },
      { kind: 'drag', start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 }, surface: 'android:device-7', dryRun: false },
    ],
  );
  assert.ok(calls.every(c => c.signal instanceof AbortSignal), 'both physical calls carry the cancellation signal');
});

test('replay click routes surface-local coordinates only to the recorded surface', async t => {
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });

  const line = await replayLine({
    tool: 'click_mouse',
    args: { x: 0.4, y: 0.6, button: 'right', surface: 'host:1', target_description: '副屏按钮' },
  });

  assert.equal(line, 'clicked');
  assert.deepEqual(routed, [[0.4, 0.6, 'right', 'host:1']]);
  assertNoPrimaryDispatch(calls);
});

test('replay surface-local double-click preserves coordinate space and count', async t => {
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });
  const step = {
    tool: 'click_mouse',
    args: {
      x: 0.4, y: 0.6, button: 'right', surface: 'host:1',
      coordinate_space: 'surface', click_count: 2, target_description: '副屏按钮',
    },
  };

  const line = await replayLine(step);

  assert.equal(line, 'clicked');
  assert.deepEqual(routed, [[0.4, 0.6, 'right', 'host:1', 2]]);
  assertNoPrimaryDispatch(calls);
});

test('replay rejects ephemeral or incomplete click coordinate spaces before any dispatch', async t => {
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });
  const cases = [
    { x: 0.5, y: 0.5, coordinate_space: 'screenshot', screenshot_id: 'old-shot' },
    { x: 0.5, y: 0.5, coordinate_space: 'surface' },
    { x: 0.5, y: 0.5, coordinate_space: 'surface', surface: 'host:1', screenshot_id: 'old-shot' },
    { x: 0.5, y: 0.5, coordinate_space: 'pixels', surface: 'host:1' },
  ];
  for (const args of cases) {
    const line = await replayLine({ tool: 'click_mouse', args: { ...args, click_count: 2, target_description: '按钮' } });
    assert.match(line, /^FAILED:.*click_mouse replay requires full_screen/);
  }
  assert.deepEqual(routed, []);
  assertNoPrimaryDispatch(calls);
});

test('replay drag routes both surface-local endpoints only to the recorded surface', async t => {
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  installSurfaceDrag(t, async (...args) => { routed.push(args); });

  const line = await replayLine({
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, surface: 'host:1' },
  });

  assert.equal(line, 'dragged');
  assert.deepEqual(routed, [[{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }, 'host:1']]);
  assertNoPrimaryDispatch(calls);
});

test('replay without surface preserves the legacy primary-screen pixel path', async t => {
  const calls = installPrimaryCounters(t);

  const line = await replayLine({ tool: 'click_mouse', args: { x: 0.5, y: 0.25, target_description: '主屏按钮' } });

  assert.equal(line, 'clicked');
  assert.deepEqual(calls.clickPixels, [[960, 270, 'left', 1, undefined, { width: 1920, height: 1080 }]]);
  assert.equal(calls.size, 1);
  assert.equal(calls.drag, 0);
});

test('replay rejects malformed surface before any primary dispatch', async t => {
  const calls = installPrimaryCounters(t);

  const click = await replayLine({
    tool: 'click_mouse', args: { x: 0.5, y: 0.5, surface: 'host:not-an-index', target_description: '按钮' },
  });
  const drag = await replayLine({
    tool: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: 0.7, endY: 0.8, surface: 'screen:1' },
  });

  assert.match(click, /^FAILED:.*invalid surface id/);
  assert.match(drag, /^FAILED:.*invalid surface id/);
  assertNoPrimaryDispatch(calls);
});

test('replay rejects out-of-domain surface-local coordinates before dispatch', async t => {
  const calls = installPrimaryCounters(t);

  const click = await replayLine({
    tool: 'click_mouse', args: { x: 1.5, y: 0.5, surface: 'host:1', target_description: '按钮' },
  });
  const drag = await replayLine({
    tool: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: Number.NaN, endY: 0.8, surface: 'host:1' },
  });

  assert.match(click, /^FAILED:/);
  assert.match(drag, /^FAILED:/);
  assertNoPrimaryDispatch(calls);
});

test('replay_actions captures dead-step evidence from the same surface before and after dispatch', async t => {
  resetApproval();
  journal.reset();
  t.after(() => { resetApproval(); journal.reset(); });
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });
  const captures: any[] = [];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  backend._setAdapterForTests({
    takeScreenshot: async (args?: any) => {
      captures.push(args);
      return {
        ok: true as const,
        value: {
          transport: 'base64', name: '', size: png.length, shape: [1, 1, 3], dtype: 'uint8', stride: 3,
          format: 'PNG', width: 1, height: 1, captured_at: Date.now() / 1000,
          image_base64: png.toString('base64'),
          dhash: captures.length === 1 ? '0000000000000000' : 'ffffffffffffffff', phash: null,
          region_dhash: null, unchanged: false, frame_id: null, frame_count: 0,
          ...(args?.surface !== undefined ? { surface: args.surface } : {}),
        },
      };
    },
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  await journal.append({
    ts: 1, tool: 'click_mouse', status: 'SUCCESS',
    args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' },
  });
  const config = {
    enableJournal: true, replayMaxSteps: 100, verifyActions: true, dryRun: false,
    enableApprovalGate: true, dangerPatterns: 'send,发送', enableRiskGate: false,
  } as unknown as Config;

  const out = JSON.parse(await createReplayActionsTool(config).execute({ confirm: true }));

  assert.equal(out.status, 'SUCCESS');
  assert.equal(captures.length, 2);
  assert.deepEqual(captures.map(c => c.surface), ['host:1', 'host:1']);
  assert.deepEqual(routed, [[0.4, 0.6, 'left', 'host:1']]);
  assertNoPrimaryDispatch(calls);
});

test('dangerous surface replay requires approval bound to that exact surface', async t => {
  resetApproval();
  t.after(resetApproval);
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
  const target = { tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:0', target_description: '发送' };
  const wrongSurface = approval.request('发送', { target });
  assert.equal(approval.grantDetailed(wrongSurface.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  const config = { enableApprovalGate: true, dangerPatterns: 'send,发送', enableRiskGate: false, allowUnverifiedDangerous: true };

  const denied = await replayLine({
    tool: 'click_mouse',
    args: { ...target, surface: 'host:1', approval_token: wrongSurface.token },
  }, config);
  assert.match(denied, /^FAILED:.*token-not-granted-or-expired/);
  assert.equal(routed.length, 0);
  assertNoPrimaryDispatch(calls);

  const rightSurface = approval.request('发送', { target: { ...target, surface: 'host:1' } });
  assert.equal(approval.grantDetailed(rightSurface.token, true, { confirmCode: deliveries[1].confirmCode }).ok, true);
  const allowed = await replayLine({
    tool: 'click_mouse',
    args: { ...target, surface: 'host:1', approval_token: rightSurface.token },
  }, config);
  assert.equal(allowed, 'clicked');
  assert.deepEqual(routed, [[0.5, 0.5, 'left', 'host:1']]);
  assertNoPrimaryDispatch(calls);
});

for (const step of [
  { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '发送' } },
  { tool: 'drag_mouse', args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, target_description: '拖进回收站删除' } },
]) {
  test(`gated replay ${step.tool} rejects a danger token bound to another surface`, async t => {
    resetApproval();
    setConfirmCodeChannel(null);
    t.after(() => {
      resetApproval();
      setConfirmCodeChannel(null);
    });
    const deliveries: ConfirmCodeDelivery[] = [];
    setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
    const wrongSurface = approval.request('跨屏危险动作', {
      scope: { surface: 'host:0' },
    });
    assert.equal(approval.grantDetailed(wrongSurface.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
    let executions = 0;
    const config = {
      enableApprovalGate: true,
      dangerPatterns: 'send,发送,delete,删除',
      enableRiskGate: false,
    } as unknown as Config;

    const denied = await gatedReplayOne(
      { tool: step.tool, args: { ...step.args, surface: 'host:1' } },
      config,
      { approvalToken: wrongSurface.token, exec: async () => { executions++; return 'executed'; } },
    );
    assert.match(denied.line, /replay-gate:danger-token/);
    assert.match(denied.line, /authorizes surface host:0 but action targets host:1/);
    assert.equal(denied.executed, false);
    assert.equal(executions, 0);

    const rightSurface = approval.request('同屏危险动作', {
      scope: { surface: 'host:1' },
    });
    assert.equal(approval.grantDetailed(rightSurface.token, true, { confirmCode: deliveries[1].confirmCode }).ok, true);
    const allowed = await gatedReplayOne(
      { tool: step.tool, args: { ...step.args, surface: 'host:1' } },
      config,
      { approvalToken: rightSurface.token, exec: async () => { executions++; return 'executed'; } },
    );
    assert.equal(allowed.executed, true);
    assert.equal(allowed.ok, true);
    assert.equal(executions, 1);
  });
}

test('surface routing cannot bypass the dangerous-action approval gate', async t => {
  const calls = installPrimaryCounters(t);
  const routed: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { routed.push(args); });

  const line = await replayLine({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, surface: 'host:1', target_description: '发送' },
  }, { enableApprovalGate: true, dangerPatterns: 'send,发送', enableRiskGate: false });

  assert.match(line, /^FAILED:/);
  assert.ok(line.includes(SAFETY_GATE_BLOCK));
  assert.equal(routed.length, 0);
  assertNoPrimaryDispatch(calls);
});
