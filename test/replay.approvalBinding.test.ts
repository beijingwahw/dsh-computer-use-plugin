import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { approval, resetApproval, setConfirmCodeChannel, setEscrowSettlementHook, type ConfirmCodeDelivery } from '../src/approval.ts';
import { journal } from '../src/journal.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { gatedReplayOne, settleReplayApproval, type ReplayStep } from '../src/replayGate.ts';
import type { ReplayTargetHint } from '../src/replayCore.ts';
import { replayOneTraced, replayOneLifecycle, createReplayActionsTool } from '../src/tools/replayActions.ts';

const config = {
  enableApprovalGate: true,
  dangerPatterns: 'send,发送,delete,删除',
  riskPatterns: 'password,密码,token,secret',
  allowUnverifiedDangerous: true,
};

const target = { tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:1', target_description: '发送按钮' };
const step: ReplayStep = { tool: 'click_mouse', args: { ...target } };

function isolate(t: TestContext) {
  resetApproval();
  journal.reset();
  setConfirmCodeChannel(null);
  t.mock.method(system, 'getInputHolds', async () => []);
  t.after(() => {
    resetApproval();
    journal.reset();
    setConfirmCodeChannel(null);
  });
}

function grantedTarget(t: TestContext, boundTarget: ReplayTargetHint = target, maxAttempts = 3) {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
  const minted = approval.mintBoundToken('bound replay action', { target: boundTarget, maxAttempts });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return minted.pa.token;
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

test('gated replay accepts the exact bound target and reserves before injected dispatch', async t => {
  isolate(t);
  const token = grantedTarget(t);
  let executions = 0;
  const out = await gatedReplayOne(step, config, {
    approvalToken: token,
    exec: async () => { executions++; return 'clicked'; },
  });
  assert.equal(out.executed, true);
  assert.equal(out.ok, true);
  assert.equal(executions, 1);
  assert.equal(approval.status(token).attempts, 1, 'dispatch must be pre-reserved');
});

test('gated replay rejects another bound target without dispatch or burning the token', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const before = approval.status(token);
  let executions = 0;
  const out = await gatedReplayOne({
    tool: 'click_mouse', args: { ...target, x: 0.7 },
  }, config, {
    approvalToken: token,
    exec: async () => { executions++; return 'clicked'; },
  });
  assert.equal(out.executed, false);
  assert.match(out.line, /replay-gate:danger-token/);
  assert.equal(executions, 0);
  assert.deepEqual(approval.status(token), before);
  assert.equal(approval.status(token).attempts, 0);
});

test('gated replay allows only one concurrent physical attempt for the same token', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const entered = deferred();
  const release = deferred();
  let executions = 0;
  const first = gatedReplayOne(step, config, {
    approvalToken: token,
    exec: async () => {
      executions++;
      entered.release();
      await release.promise;
      return 'clicked';
    },
  });
  await entered.promise;
  const second = await gatedReplayOne(step, config, {
    approvalToken: token,
    exec: async () => { executions++; return 'clicked'; },
  });
  release.release();
  const firstOut = await first;
  assert.equal(firstOut.executed, true);
  assert.equal(second.executed, false);
  assert.match(second.line, /replay-gate:danger-token/);
  assert.equal(executions, 1);
  settleReplayApproval(token, { dangerDispatched: true, worldVerified: false });
});

test('gated replay blocks the maxAttempts+1 dispatch before execution', async t => {
  isolate(t);
  const token = grantedTarget(t, target, 1);
  let executions = 0;
  const exec = async () => { executions++; return 'clicked'; };
  const first = await gatedReplayOne(step, config, { approvalToken: token, exec });
  assert.equal(first.executed, true);
  settleReplayApproval(token, { dangerDispatched: true, worldVerified: false });
  const second = await gatedReplayOne(step, config, { approvalToken: token, exec });
  assert.equal(second.executed, false);
  assert.equal(executions, 1);
  assert.equal(approval.status(token).present, false, 'exhausted retry budget burns the token before dispatch');
});

test('gated replay default executor receives the outer bound approval token', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const calls: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const out = await gatedReplayOne(step, config, { approvalToken: token });
  assert.equal(out.executed, true);
  assert.equal(out.ok, true, out.line);
  assert.deepEqual(calls, [[0.5, 0.5, 'left', 'host:1']]);
  assert.equal(out.reservedApprovalToken, token);
  assert.deepEqual(out.reservedTargetHint, target);
  assert.equal(approval.status(token).attempts, 1, 'default executor must not double-reserve');
});

test('gated replay binds expected_text through the canonical click target shape', async t => {
  isolate(t);
  const bound = { tool: 'click_mouse', x: 0.25, y: 0.75, target_description: '发送' };
  const token = grantedTarget(t, bound);
  const out = await gatedReplayOne({
    tool: 'click_mouse', args: { tool: 'click_mouse', x: 0.25, y: 0.75, expected_text: '发送' },
  }, config, {
    approvalToken: token,
    exec: async () => 'clicked',
  });
  assert.equal(out.executed, true);
  assert.deepEqual(out.reservedTargetHint, {
    tool: 'click_mouse', x: 0.25, y: 0.75, target_description: '发送',
  });
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, out.reservedTargetHint), 'consumed');
});

test('gated replay binds drag targets without inventing coordinate fields', async t => {
  isolate(t);
  const bound = { tool: 'drag_mouse', surface: 'host:2', target_description: '删除到回收站' };
  const token = grantedTarget(t, bound);
  const out = await gatedReplayOne({
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, ...bound },
  }, config, {
    approvalToken: token,
    exec: async () => 'dragged',
  });
  assert.equal(out.executed, true);
  assert.deepEqual(out.reservedTargetHint, bound);
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, out.reservedTargetHint), 'consumed');
});

test('direct replay binds a double-click token to the exact click count', async t => {
  isolate(t);
  const bound = { ...target, clickCount: 2 as const };
  const token = grantedTarget(t, bound);
  const calls: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { calls.push(args); });

  const single = await replayOneTraced({
    tool: 'click_mouse',
    args: { ...target, click_count: 1, approval_token: token },
  }, config);
  assert.match(single.line, /^FAILED:.*token-not-granted-or-expired/);
  assert.deepEqual(calls, []);
  assert.equal(approval.status(token).attempts, 0);

  const double = await replayOneTraced({
    tool: 'click_mouse',
    args: { ...target, click_count: 2, approval_token: token },
  }, config);
  assert.equal(double.line, 'clicked');
  assert.deepEqual(calls, [[0.5, 0.5, 'left', 'host:1', 2]]);
  assert.deepEqual(double.reservedTargetHint, bound);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, double.reservedTargetHint), 'consumed');
});

test('direct replay binds dangerous drag approval to the exact surface', async t => {
  isolate(t);
  const bound = { tool: 'drag_mouse', surface: 'host:2', target_description: '删除到回收站' };
  const wrongToken = grantedTarget(t, { ...bound, surface: 'host:1' });
  const calls: unknown[][] = [];
  t.mock.method(system, 'dragMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const denied = await replayOneTraced({
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, ...bound, approval_token: wrongToken },
  }, config);
  assert.match(denied.line, /^FAILED:.*token-not-granted-or-expired/);
  assert.equal(calls.length, 0);
  assert.equal(approval.status(wrongToken).attempts, 0);

  const token = grantedTarget(t, bound);
  const allowed = await replayOneTraced({
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, ...bound, approval_token: token },
  }, config);
  assert.equal(allowed.line, 'dragged');
  assert.deepEqual(calls, [[{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }, 'host:2']]);
  assert.equal(allowed.reservedApprovalToken, token);
  assert.deepEqual(allowed.reservedTargetHint, bound);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, allowed.reservedTargetHint), 'consumed');
  assert.equal(approval.status(token).present, false);
});

test('gated replay default executor redeems a surface-bound dangerous drag once', async t => {
  isolate(t);
  const bound = { tool: 'drag_mouse', surface: 'host:2', target_description: '删除到回收站' };
  const token = grantedTarget(t, bound);
  const calls: unknown[][] = [];
  t.mock.method(system, 'dragMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const out = await gatedReplayOne({
    tool: 'drag_mouse',
    args: { startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, ...bound },
  }, config, { approvalToken: token });
  assert.equal(out.ok, true, out.line);
  assert.deepEqual(calls, [[{ x: 0.2, y: 0.3 }, { x: 0.8, y: 0.9 }, 'host:2']]);
  assert.equal(out.reservedApprovalToken, token);
  assert.deepEqual(out.reservedTargetHint, bound);
  assert.equal(approval.status(token).attempts, 1, 'outer and inner layers must not double-reserve');
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, out.reservedTargetHint), 'consumed');
});

test('replay settlement releases in-flight state and escrow when bound-token redemption fails', t => {
  isolate(t);
  const token = grantedTarget(t);
  const settlements: Array<{ token: string; verdict: string; reason?: string }> = [];
  setEscrowSettlementHook((settledToken, verdict, reason) => {
    settlements.push({ token: settledToken, verdict, reason });
  });
  assert.equal(approval.beginAttempt(token, { target }), true);
  const settlement = settleReplayApproval(
    token,
    { dangerDispatched: true, worldVerified: true },
    { ...target, x: 0.8 },
  );
  assert.equal(settlement, 'redemption-failed');
  assert.equal(approval.validate(token, target), true, 'failed settlement keeps the valid binding intact');
  assert.deepEqual(settlements, [{ token, verdict: 'attempt-failed', reason: 'approval-redemption-failed' }]);
  assert.equal(approval.beginAttempt(token, { target }), true, 'failed redemption released the in-flight reservation');
  settleReplayApproval(token, { dangerDispatched: true, worldVerified: false }, target);
});

const hotkeyTarget = {
  tool: 'press_hotkey', surface: 'host:1', keys: ['enter'], target_description: '删除订单确认对话框',
};
const hotkeyStep: ReplayStep = {
  tool: 'press_hotkey',
  args: { keys: ['enter'], context_description: hotkeyTarget.target_description, surface: hotkeyTarget.surface },
};

test('direct replay pre-reserves dangerous hotkeys and blocks concurrent double dispatch', async t => {
  isolate(t);
  const token = grantedTarget(t, hotkeyTarget, 1);
  const entered = deferred();
  const release = deferred();
  let dispatches = 0;
  t.mock.method(system, 'pressHotkey', async () => {
    dispatches++;
    if (dispatches === 1) {
      entered.release();
      await release.promise;
    }
  });
  const firstPromise = replayOneTraced({ ...hotkeyStep, args: { ...hotkeyStep.args, approval_token: token } }, config);
  await entered.promise;
  const second = await replayOneTraced({ ...hotkeyStep, args: { ...hotkeyStep.args, approval_token: token } }, config);
  release.release();
  const first = await firstPromise;
  assert.equal(dispatches, 1, 'maxAttempts=1 consent permits one in-flight physical hotkey');
  assert.match(second.line, /attempt-in-flight-or-budget-exhausted/);
  assert.equal(second.reservedApprovalToken, undefined);
  assert.equal(first.reservedApprovalToken, token);
  assert.deepEqual(first.reservedTargetHint, hotkeyTarget);
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, first.reservedTargetHint), 'consumed');
  assert.equal(approval.status(token).present, false);
});

test('gated replay reserves, injects and settles a surface-bound dangerous hotkey once', async t => {
  isolate(t);
  const token = grantedTarget(t, hotkeyTarget);
  const calls: unknown[][] = [];
  t.mock.method(system, 'pressHotkey', async (...args: unknown[]) => { calls.push(args); });
  const out = await gatedReplayOne(hotkeyStep, config, { approvalToken: token });
  assert.equal(out.ok, true, out.line);
  assert.deepEqual(calls, [[['enter'], 'host:1', calls[0]?.[2]]], 'the recorded surface must reach physical dispatch');
  assert.equal(typeof calls[0]?.[2], 'function', 'the final effective-key guard must reach dispatch');
  assert.equal(out.reservedApprovalToken, token);
  assert.deepEqual(out.reservedTargetHint, hotkeyTarget);
  assert.equal(approval.status(token).attempts, 1, 'outer and inner layers must not double-reserve');
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: true }, out.reservedTargetHint), 'consumed');
  assert.equal(approval.status(token).present, false);
});

test('gated replay outer reservation cannot bypass the explicit verification escape hatch', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const calls: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const strictConfig = { ...config, verifyActions: false, allowUnverifiedDangerous: false };
  const out = await gatedReplayOne(step, strictConfig, { approvalToken: token });
  assert.equal(out.ok, false);
  assert.match(out.line, /effect-verification-required/);
  assert.deepEqual(calls, []);
  assert.equal(approval.status(token).attempts, 1, 'outer reservation remains accounted');
  settleReplayApproval(token, { dangerDispatched: true, worldVerified: false }, out.reservedTargetHint);
  assert.equal(approval.status(token).present, true);
});

test('dangerous hotkey binding rejects a different key chord with the same description and surface', async t => {
  isolate(t);
  const enterTarget = { ...hotkeyTarget, keys: ['enter'] };
  const token = grantedTarget(t, enterTarget);
  const calls: unknown[][] = [];
  t.mock.method(system, 'pressHotkey', async (...args: unknown[]) => { calls.push(args); });
  const out = await replayOneTraced({
    tool: 'press_hotkey',
    args: { ...hotkeyStep.args, keys: ['ctrl', 'w'], approval_token: token },
  }, config);
  assert.match(out.line, /^FAILED:.*token-not-granted-or-expired/);
  assert.deepEqual(calls, []);
  assert.equal(approval.status(token).attempts, 0);
  assert.equal(approval.status(token).present, true);
});

test('gated hotkeys preserve recovery and negation exemptions while blocking dangerous contexts', async t => {
  isolate(t);
  const cases: Array<{ args: Record<string, unknown>; executed: boolean }> = [
    { args: { keys: ['enter'], context_description: '删除订单确认对话框' }, executed: false },
    { args: { keys: ['ctrl', 'z'], context_description: '撤销刚才的删除' }, executed: true },
    { args: { keys: ['enter'], context_description: '常规保存，不涉及删除' }, executed: true },
  ];
  for (const [index, item] of cases.entries()) {
    let executions = 0;
    const out = await gatedReplayOne({ tool: 'press_hotkey', args: item.args }, config, {
      exec: async () => { executions++; return 'hotkey pressed'; },
    });
    assert.equal(out.executed, item.executed, `${index}: ${out.line}`);
    assert.equal(executions, item.executed ? 1 : 0);
    if (!item.executed) assert.match(out.line, /replay-gate:danger-token/);
  }
});

test('failed dangerous hotkey dispatch releases its reservation for a valid retry', async t => {
  isolate(t);
  const token = grantedTarget(t, hotkeyTarget);
  t.mock.method(system, 'pressHotkey', async () => { throw new Error('transport lost'); });
  const out = await replayOneTraced({ ...hotkeyStep, args: { ...hotkeyStep.args, approval_token: token } }, config);
  assert.match(out.line, /^FAILED:/);
  assert.equal(out.reservedApprovalToken, token);
  assert.equal(approval.status(token).attempts, 1, 'the attempted dispatch is counted once');
  assert.equal(settleReplayApproval(token, { dangerDispatched: true, worldVerified: false }, out.reservedTargetHint), 'attempt-registered');
  assert.equal(approval.validate(token, hotkeyTarget), true, 'failed dispatch does not burn consent');
  assert.equal(approval.beginAttempt(token, { target: hotkeyTarget }), true, 'in-flight reservation was released');
  settleReplayApproval(token, { dangerDispatched: true, worldVerified: false }, hotkeyTarget);
});

test('replay lifecycle reserves once and consumes only after explicit verified finalization', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const calls: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const { result, lifecycle, dangerous } = await replayOneLifecycle({
    ...step, args: { ...step.args, approval_token: token },
  }, { ...config, verifyActions: true, actionSpineLifecycle: true });
  assert.equal(dangerous, true);
  assert.equal(result.line, 'clicked');
  assert.equal(calls.length, 1);
  assert.equal(lifecycle?.boundaryCrossed, true);
  assert.equal(lifecycle?.trace.some(event => event.kind === 'settle'), false);
  assert.equal(approval.status(token).attempts, 1);
  const final = lifecycle!.finalize({ worldVerified: true, available: true });
  assert.equal(final.settlement, 'consumed');
  assert.equal(approval.status(token).present, false);
  assert.equal(final.trace.filter(event => event.kind === 'settle').length, 2);
  assert.equal(final.trace.filter(event => event.kind === 'finish').length, 1);
});

test('replay lifecycle audit writes exactly one marker after explicit finalization', async t => {
  isolate(t);
  const token = grantedTarget(t);
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { void args; });
  const { lifecycle } = await replayOneLifecycle({
    ...step, args: { ...step.args, approval_token: token },
  }, { ...config, verifyActions: true, actionSpineLifecycle: true, actionSpineLifecycleAudit: true });
  assert.equal(lifecycle?.boundaryCrossed, true);
  assert.equal(journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE').length, 0);
  const final = lifecycle!.finalize({ worldVerified: true, available: true, reason: 'replay-step-verified' });
  assert.equal(final.settlement, 'consumed');
  lifecycle!.finalize({ worldVerified: false, available: true, reason: 'duplicate-finalize' });
  const rows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.actionKey, 'replay:click_mouse');
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(rows[0]?.args.settlement, 'consumed');
  assert.equal(JSON.stringify(rows).includes(token), false);
  assert.equal(journal.verify().ok, true);
});

test('replay lifecycle aborts a pre-boundary validation failure without burning an attempt', async t => {
  isolate(t);
  const token = grantedTarget(t);
  const calls: unknown[][] = [];
  t.mock.method(system, 'clickMouseSurface', async (...args: unknown[]) => { calls.push(args); });
  const { result, lifecycle } = await replayOneLifecycle({
    tool: 'click_mouse', args: { ...target, click_count: 3, approval_token: token },
  }, { ...config, verifyActions: true, actionSpineLifecycle: true });
  assert.match(result.line, /^FAILED:/);
  assert.equal(calls.length, 0);
  assert.equal(lifecycle?.boundaryCrossed, false);
  const final = lifecycle!.finalize({ worldVerified: null, available: false, reason: 'validation-failed' });
  assert.equal(final.settlement, 'aborted-pre-dispatch');
  assert.equal(approval.status(token).attempts, 0);
});

test('replay lifecycle registers post-boundary dispatch uncertainty for retry', async t => {
  isolate(t);
  const token = grantedTarget(t);
  t.mock.method(system, 'clickMouseSurface', async () => { throw new Error('transport lost'); });
  const { result, lifecycle } = await replayOneLifecycle({
    ...step, args: { ...step.args, approval_token: token },
  }, { ...config, verifyActions: true, actionSpineLifecycle: true });
  assert.match(result.line, /^FAILED: transport lost$/);
  assert.equal(lifecycle?.boundaryCrossed, true);
  const final = lifecycle!.finalize({ worldVerified: false, available: true, reason: 'dispatch-failed' });
  assert.equal(final.settlement, 'attempt-registered');
  assert.equal(approval.status(token).attempts, 1);
  assert.equal(approval.beginAttempt(token, { target }), true, 'failed dispatch releases the in-flight reservation');
  approval.attemptFailed(token, 'test cleanup');
});

const replayConfig = {
  ...config,
  enableJournal: true,
  replayMaxSteps: 100,
  verifyActions: true,
  dryRun: false,
} as unknown as Config;

function installSurfaceFrames(t: TestContext, changed: { primary: boolean; secondary: boolean }) {
  const captures: Array<string | undefined> = [];
  let dispatched = false;
  backend._setAdapterForTests({
    takeScreenshot: async (args?: { surface?: string }) => {
      captures.push(args?.surface);
      const changedSurface = args?.surface === 'host:1' ? changed.secondary : changed.primary;
      return {
        ok: true,
        value: {
          width: 1920, height: 1080, transport: 'base64',
          dhash: dispatched && changedSurface ? 'ffffffffffffffff' : '0000000000000000',
        },
      };
    },
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  return { captures, markDispatched: () => { dispatched = true; } };
}

for (const scenario of [
  { name: 'secondary changes while primary stays still', primary: false, secondary: true, consumed: true },
  { name: 'primary changes while secondary stays still', primary: true, secondary: false, consumed: false },
] as const) {
  test(`macro hotkey evidence follows its execution surface: ${scenario.name}`, async t => {
    isolate(t);
    const token = grantedTarget(t, { ...hotkeyTarget, keys: ['ctrl', 'x'] });
    const frames = installSurfaceFrames(t, scenario);
    const dispatches: unknown[][] = [];
    t.mock.method(system, 'pressHotkey', async (...args: unknown[]) => {
      dispatches.push(args);
      frames.markDispatched();
    });
    await journal.append({
      ts: 1, tool: hotkeyStep.tool,
      args: { ...hotkeyStep.args, keys: ['ctrl', 'x'] }, status: 'SUCCESS',
    });
    const out = JSON.parse(await createReplayActionsTool(replayConfig).execute({
      confirm: true, approval_token: token,
    }));
    assert.deepEqual(frames.captures, ['host:1', 'host:1']);
    assert.deepEqual(dispatches.map(args => args.slice(0, 2)), [[['ctrl', 'x'], 'host:1']]);
    assert.equal(typeof dispatches[0]?.[2], 'function', 'macro hotkeys retain the final effective-key guard');
    assert.equal(out.status, scenario.consumed ? 'SUCCESS' : 'PARTIAL_FAILURE');
    assert.equal(approval.status(token).present, !scenario.consumed);
    if (!scenario.consumed) assert.match(out.execution_log, /NO screen change/);
  });
}

test('macro scroll dispatches and verifies the recorded surface', async t => {
  isolate(t);
  const frames = installSurfaceFrames(t, { primary: false, secondary: true });
  const dispatches: unknown[][] = [];
  t.mock.method(system, 'scroll', async (...args: unknown[]) => {
    dispatches.push(args);
    frames.markDispatched();
  });
  await journal.append({
    ts: 1, tool: 'scroll_page',
    args: { direction: 'down', amount: 3, surface: 'host:1' }, status: 'SUCCESS',
  });
  const out = JSON.parse(await createReplayActionsTool(replayConfig).execute({ confirm: true }));
  assert.equal(out.status, 'SUCCESS', out.execution_log);
  assert.deepEqual(dispatches, [['down', 3, 'host:1']]);
  assert.deepEqual(frames.captures, ['host:1', 'host:1']);
});

test('direct text replay dispatches to the recorded surface', async t => {
  isolate(t);
  const dispatches: unknown[][] = [];
  t.mock.method(system, 'typeText', async (...args: unknown[]) => { dispatches.push(args); });
  const out = await replayOneTraced({
    tool: 'type_text', args: { text: 'surface input', surface: 'host:1' },
  }, config);
  assert.equal(out.line, 'typed');
  assert.deepEqual(dispatches, [['surface input', false, 'host:1']]);
});
