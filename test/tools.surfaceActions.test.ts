import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { focusTracker, recordSelectionVerification, peekSelectionVerification } from '../src/focusTracker.ts';
import { oscillationTracker } from '../src/oscillationTracker.ts';
import { createTypeTextTool } from '../src/tools/typeText.ts';
import { createScrollPageTool } from '../src/tools/scrollPage.ts';
import { createPressHotkeyTool } from '../src/tools/pressHotkey.ts';
import { approval, resetApproval, setConfirmCodeChannel, type ConfirmCodeDelivery } from '../src/approval.ts';

const SURFACE = 'android:emulator-5554';
const CFG = {
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableRiskGate: false, riskPatterns: '', enableApprovalGate: false, dangerPatterns: '',
  verifyActions: false, dryRun: false, adaptiveSettle: false, actionSettleMs: 1,
  noopSimilarityThreshold: 0.97, regionVerifyRadius: 0.15, enableOcr: false,
  enableActionDynamics: false, intentVerify: false, typeFocusGuard: false,
  physicsRules: '',
} as unknown as Config;

type Exec = (a: unknown) => Promise<string>;
const exec = (tool: unknown): Exec => (tool as unknown as { execute: Exec }).execute;
async function run(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(tool)(args));
}

const originalSystem = {
  getFocusedElementRect: system.getFocusedElementRect,
  getMousePosition: system.getMousePosition,
  getScreenSize: system.getScreenSize,
  getForegroundWindowTitle: system.getForegroundWindowTitle,
};
let hostProbes = 0;
function patchHostProbes(): void {
  const host = system as unknown as Record<string, unknown>;
  for (const key of Object.keys(originalSystem)) {
    host[key] = async () => { hostProbes++; throw new Error('host evidence must not be used for an explicit surface'); };
  }
}

interface World {
  dispatches: Array<{ kind: string; args: Record<string, unknown> }>;
  captures: Array<Record<string, unknown> | undefined>;
  atomicCalls: number;
  captureSurfaceOverride?: string | null;
  captureSurfaceOverrides?: Array<string | null>;
  captureHashes?: string[];
  onDispatch?: () => Promise<void>;
}
function world(verify = false): World {
  const w: World = { dispatches: [], captures: [], atomicCalls: 0 };
  let frame = 100;
  backend._setAdapterForTests({
    async typeText(args: Record<string, unknown>) {
      w.dispatches.push({ kind: 'type_text', args });
      return { ok: true, value: { typed: String(args.text).length } };
    },
    async scrollPage(args: Record<string, unknown>) {
      w.dispatches.push({ kind: 'scroll_page', args });
      return { ok: true, value: { direction: args.direction, amount: args.amount } };
    },
    async pressHotkey(args: Record<string, unknown>) {
      w.dispatches.push({ kind: 'press_hotkey', args });
      await w.onDispatch?.();
      return { ok: true, value: { keys: args.keys } };
    },
    async takeScreenshot(args?: Record<string, unknown>) {
      w.captures.push(args);
      const id = ++frame;
      return {
        ok: true,
        value: {
          transport: 'base64', name: '', size: 1, shape: [1, 1, 3], dtype: 'uint8',
          stride: 0, format: 'png', width: 1, height: 1, captured_at: 1,
          image_base64: 'eA==', dhash: w.captureHashes?.length
            ? w.captureHashes.shift()!
            : id.toString(16).padStart(16, '0'), phash: null,
          region_dhash: '0123456789abcdef', unchanged: true, frame_id: id,
          surface: w.captureSurfaceOverrides?.length
            ? w.captureSurfaceOverrides.shift()!
            : w.captureSurfaceOverride === undefined ? (args?.surface ?? null) : w.captureSurfaceOverride,
        },
      };
    },
    async frameRowmeans(frameId: number) {
      return { ok: true, value: { frame_id: frameId, rows: Array.from({ length: 64 }, (_, i) => i / 64) } };
    },
    async frameStats() {
      return { ok: true, value: { stats: [] } };
    },
    async action() {
      w.atomicCalls++;
      throw new Error('explicit surfaces must not enter the host atomic action channel');
    },
  } as never);
  return w;
}

const originalForceLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
beforeEach(() => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  resetApproval();
  focusTracker.clear();
  oscillationTracker.reset();
  hostProbes = 0;
  patchHostProbes();
});
afterEach(() => {
  backend._setAdapterForTests(null);
  resetApproval();
  if (originalForceLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = originalForceLegacy;
  const host = system as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(originalSystem)) host[key] = value;
});

test('explicit-surface schemas expose surface on all three keyboard/scroll tools', () => {
  for (const tool of [createTypeTextTool(CFG), createScrollPageTool(CFG), createPressHotkeyTool(CFG)]) {
    const params = (tool as unknown as { parameters: { properties: Record<string, unknown> } }).parameters;
    assert.ok(params.properties.surface, `${(tool as unknown as { name: string }).name} must expose surface`);
  }
});

test('type_text dispatches an Android surface and discloses its identity', async () => {
  const w = world();
  const out = await run(createTypeTextTool(CFG), { text: 'surface input', surface: SURFACE });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(w.dispatches[0]?.kind, 'type_text');
  assert.equal(w.dispatches[0]?.args.surface, SURFACE);
  assert.equal(out.state_anchor.surface, SURFACE);
  assert.equal(w.atomicCalls, 0);
  assert.equal(hostProbes, 0);
});

test('scroll_page dispatches an Android surface and discloses its identity', async () => {
  const w = world();
  const out = await run(createScrollPageTool(CFG), { direction: 'down', amount: 3, surface: SURFACE });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(w.dispatches[0]?.args.surface, SURFACE);
  assert.equal(out.state_anchor.surface, SURFACE);
  assert.equal(out.state_anchor.closed_loop, undefined);
  assert.equal(w.atomicCalls, 0);
});

test('press_hotkey dispatches an Android surface and discloses its identity', async () => {
  const w = world();
  const out = await run(createPressHotkeyTool(CFG), { keys: ['enter'], surface: SURFACE });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(w.dispatches[0]?.args.surface, SURFACE);
  assert.equal(out.state_anchor.surface, SURFACE);
  assert.equal(w.atomicCalls, 0);
  assert.equal(hostProbes, 0);
});

function grantedHotkeyToken(t: TestContext, surface = SURFACE): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
  const target = {
    tool: 'press_hotkey', surface, target_description: '确认删除订单对话框的默认按钮', keys: ['enter'],
  };
  const minted = approval.mintBoundToken('enter 确认删除订单', { target, maxAttempts: 3 });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error('mint failed');
  assert.equal(approval.grantDetailed(minted.pa.token, true, { confirmCode: deliveries[0].confirmCode }).ok, true);
  t.after(() => setConfirmCodeChannel(null));
  return minted.pa.token;
}

const DANGEROUS_HOTKEY_CFG = {
  ...CFG, enableApprovalGate: true, dangerPatterns: 'delete,删除', verifyActions: true,
} as Config;
const DANGEROUS_HOTKEY_ARGS = {
  keys: ['enter'], surface: SURFACE, context_description: '确认删除订单对话框的默认按钮',
};

test('dangerous hotkey requires both verification and an explicit unverified escape hatch', async t => {
  const w = world();
  const token = grantedHotkeyToken(t);
  const strict = createPressHotkeyTool({
    ...DANGEROUS_HOTKEY_CFG, verifyActions: false, allowUnverifiedDangerous: false,
  } as Config);
  const blocked = await run(strict, { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  assert.equal(blocked.status, 'ACTION_REQUIRED', JSON.stringify(blocked));
  assert.equal(blocked.state_anchor.reason, 'effect-verification-required');
  assert.equal(w.dispatches.length, 0);
  assert.equal(approval.status(token).attempts, 0);

  const escaped = await run(createPressHotkeyTool({
    ...DANGEROUS_HOTKEY_CFG, verifyActions: false, allowUnverifiedDangerous: true,
  } as Config), { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  assert.equal(escaped.status, 'SUCCESS', JSON.stringify(escaped));
  assert.equal(w.dispatches.length, 1);
  assert.equal(approval.status(token).present, false);
  assert.equal(escaped.state_anchor.approval_gate.token_settlement, 'consumed');
});

test('live dangerous surface hotkey reserves before dispatch and consumes only after verified change', async t => {
  const w = world(true);
  w.captureHashes = ['1111111111111111', '2222222222222222'];
  const token = grantedHotkeyToken(t);
  w.onDispatch = async () => {
    const status = approval.status(token);
    assert.equal(status.attempts, 1, 'physical dispatch must hold the pre-reserved attempt');
  };
  const out = await run(createPressHotkeyTool(DANGEROUS_HOTKEY_CFG), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(w.dispatches.length, 1);
  assert.equal(w.dispatches[0].args.surface, SURFACE);
  assert.equal(approval.status(token).present, false);
  assert.deepEqual(out.state_anchor.approval_gate, {
    described: true, token_settlement: 'consumed', world_verified: true,
  });
  assert.ok(w.captures.length >= 2);
  assert.ok(w.captures.every(c => c?.surface === SURFACE));
});

test('live dangerous hotkey redemption failure settles the reservation and never reports success', async t => {
  const w = world(true);
  w.captureHashes = ['1111111111111111', '2222222222222222'];
  const token = grantedHotkeyToken(t);
  t.mock.method(approval, 'consume', () => false);
  const settlement = t.mock.method(approval, 'attemptFailed');
  const out = await run(createPressHotkeyTool(DANGEROUS_HOTKEY_CFG), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.equal(w.dispatches.length, 1);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval-redemption-failed'));
  assert.match(out.state_anchor.error, /approval redemption failed/i);
  assert.match(out.next_step, /do not blindly retry/i);
  assert.match(out.next_step, /take_screenshot/i);
  assert.equal(out.state_anchor.approval_gate, undefined);
  assert.equal(out.state_anchor.verified_fact, undefined);
});

test('live dangerous hotkey with no world change releases its reservation without consuming consent', async t => {
  const w = world(true);
  w.captureHashes = Array(20).fill('aaaaaaaaaaaaaaaa');
  const token = grantedHotkeyToken(t);
  const out = await run(createPressHotkeyTool(DANGEROUS_HOTKEY_CFG), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.effect.detected, false);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  assert.deepEqual(out.state_anchor.approval_gate, {
    described: true, token_settlement: 'attempt-registered', world_verified: false,
  });
});

test('live dangerous hotkey token rejects a concurrent second physical dispatch', async t => {
  const w = world(true);
  const token = grantedHotkeyToken(t);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  w.onDispatch = async () => held;
  const tool = createPressHotkeyTool(DANGEROUS_HOTKEY_CFG);
  const first = run(tool, { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  while (w.dispatches.length === 0) await new Promise(resolve => setImmediate(resolve));
  const second = await run(tool, { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  assert.equal(second.status, 'ACTION_REQUIRED');
  assert.match(second.state_anchor.reason, /approval.*(progress|unavailable|attempt)/i);
  assert.equal(w.dispatches.length, 1);
  release();
  assert.equal((await first).status, 'SUCCESS');
  assert.equal(approval.status(token).present, false);
});

test('live dangerous hotkey dispatch exceptions release the reserved attempt for retry', async t => {
  const w = world();
  const token = grantedHotkeyToken(t);
  w.onDispatch = async () => { throw new Error('delivery failed'); };
  const tool = createPressHotkeyTool({
    ...CFG, enableApprovalGate: true, dangerPatterns: 'delete,删除', allowUnverifiedDangerous: true,
  } as Config);
  const failed = await run(tool, { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.state_anchor.error, /delivery failed/);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  w.onDispatch = undefined;
  const retry = await run(tool, { ...DANGEROUS_HOTKEY_ARGS, approval_token: token });
  assert.equal(retry.status, 'SUCCESS');
  assert.equal(w.dispatches.length, 2);
  assert.equal(approval.status(token).present, false, 'the explicit unverified escape hatch consumes consent on successful retry');
});

test('press_hotkey Action Lifecycle preserves the non-dangerous receipt and final guard', async t => {
  world();
  let guardCalls = 0;
  t.mock.method(system, 'pressHotkey', async (keys: readonly string[], _surface: unknown, guard?: (keys: readonly string[]) => unknown) => {
    guardCalls++;
    await guard?.([...keys]);
  });
  const legacy = await run(createPressHotkeyTool(CFG), { keys: ['ctrl', 's'] });
  const lifecycle = await run(createPressHotkeyTool({ ...CFG, actionSpineLifecycle: true } as Config), { keys: ['ctrl', 's'] });
  assert.deepEqual(lifecycle, legacy);
  assert.equal(guardCalls, 2, 'both paths must cross the final dispatch guard exactly once');
});

test('Action Lifecycle dangerous surface hotkey consumes only after verified change', async t => {
  const w = world(true);
  w.captureHashes = ['1111111111111111', '2222222222222222'];
  const token = grantedHotkeyToken(t);
  w.onDispatch = async () => {
    assert.equal(approval.status(token).attempts, 1, 'lifecycle must reserve before physical dispatch');
  };
  const out = await run(createPressHotkeyTool({ ...DANGEROUS_HOTKEY_CFG, actionSpineLifecycle: true } as Config), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(w.dispatches.length, 1);
  assert.equal(approval.status(token).present, false);
  assert.deepEqual(out.state_anchor.approval_gate, {
    described: true, token_settlement: 'consumed', world_verified: true,
  });
});

test('Action Lifecycle dangerous hotkey releases consent when the world does not change', async t => {
  const w = world(true);
  w.captureHashes = Array(20).fill('aaaaaaaaaaaaaaaa');
  const token = grantedHotkeyToken(t);
  const out = await run(createPressHotkeyTool({ ...DANGEROUS_HOTKEY_CFG, actionSpineLifecycle: true } as Config), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.effect.detected, false);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  assert.deepEqual(out.state_anchor.approval_gate, {
    described: true, token_settlement: 'attempt-registered', world_verified: false,
  });
});

test('Action Lifecycle dangerous hotkey redemption failure never reports success', async t => {
  const w = world(true);
  w.captureHashes = ['1111111111111111', '2222222222222222'];
  const token = grantedHotkeyToken(t);
  t.mock.method(approval, 'consume', () => false);
  const settlement = t.mock.method(approval, 'attemptFailed');
  const out = await run(createPressHotkeyTool({ ...DANGEROUS_HOTKEY_CFG, actionSpineLifecycle: true } as Config), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.equal(w.dispatches.length, 1);
  assert.ok(settlement.mock.calls.some(call => call.arguments[0] === token
    && call.arguments[1] === 'approval-redemption-failed'));
  assert.match(out.state_anchor.error, /approval redemption failed/i);
  assert.equal(out.state_anchor.approval_gate, undefined);
});

test('Action Lifecycle dangerous hotkey aborts before dispatch on wrong-surface evidence', async t => {
  const w = world();
  w.captureSurfaceOverride = 'host:0';
  const token = grantedHotkeyToken(t);
  const out = await run(createPressHotkeyTool({ ...DANGEROUS_HOTKEY_CFG, actionSpineLifecycle: true } as Config), {
    ...DANGEROUS_HOTKEY_ARGS, approval_token: token,
  });
  assert.equal(out.status, 'FAILED', JSON.stringify(out));
  assert.match(out.state_anchor?.error ?? out.error, /different surface/i);
  assert.equal(w.dispatches.length, 0);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 0, 'pre-boundary failure must not burn an attempt');
});

test('Action Lifecycle dangerous hotkey settles post-dispatch evidence failure for retry', async t => {
  const w = world();
  w.captureSurfaceOverrides = [SURFACE, 'host:0'];
  const token = grantedHotkeyToken(t);
  const tool = createPressHotkeyTool({ ...DANGEROUS_HOTKEY_CFG, actionSpineLifecycle: true } as Config);
  const args = { ...DANGEROUS_HOTKEY_ARGS, approval_token: token };
  const failed = await run(tool, args);
  assert.equal(failed.status, 'FAILED', JSON.stringify(failed));
  assert.equal(w.dispatches.length, 1);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);

  const retry = await run(tool, args);
  assert.equal(retry.status, 'SUCCESS', JSON.stringify(retry));
  assert.equal(w.dispatches.length, 2);
  assert.equal(approval.status(token).present, false);
});

test('Action Lifecycle dangerous hotkey dispatch uncertainty releases the reservation for retry', async t => {
  const w = world();
  const token = grantedHotkeyToken(t);
  w.onDispatch = async () => { throw new Error('delivery failed'); };
  const tool = createPressHotkeyTool({
    ...CFG, enableApprovalGate: true, dangerPatterns: 'delete,删除',
    allowUnverifiedDangerous: true, actionSpineLifecycle: true,
  } as Config);
  const args = { ...DANGEROUS_HOTKEY_ARGS, approval_token: token };
  const failed = await run(tool, args);
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.state_anchor.error, /delivery failed/);
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  w.onDispatch = undefined;
  const retry = await run(tool, args);
  assert.equal(retry.status, 'SUCCESS');
  assert.equal(w.dispatches.length, 2);
  assert.equal(approval.status(token).present, false);
});

test('Action Lifecycle atomic hotkey crosses one boundary and never falls back', async t => {
  focusTracker.set(0.5, 0.5, true);
  t.mock.method(system, 'effectiveHotkeyKeys', async (keys: readonly string[]) => [...keys]);
  let atomicCalls = 0;
  let legacyCalls = 0;
  backend._setAdapterForTests({
    atomicAction: async (args: { verb: string; params: Record<string, unknown> }) => {
      atomicCalls++;
      assert.equal(args.verb, 'press_hotkey');
      assert.deepEqual(args.params, { keys: ['shift', 'right'] });
      return {
        ok: true,
        value: {
          verb: 'press_hotkey',
          before: { dhash: '0000000000000000', region_dhash: 'aaaaaaaaaaaaaaaa', frame_id: 1 },
          after: {
            stable: true,
            dhash: 'ffffffffffffffff',
            region_dhash: 'bbbbbbbbbbbbbbbb',
            region_dhash2: null,
            frame_id: 2,
            stable_distance: 64,
            polls: 1,
            elapsed_ms: 1,
          },
          receipt: { delivery: 'sent' },
        },
      };
    },
  } as never, { ok: true, version: '0.10.0', screen: { width: 1920, height: 1080 } } as never);
  t.mock.method(system, 'pressHotkey', async () => { legacyCalls++; });
  const out = await run(createPressHotkeyTool({
    ...CFG, verifyActions: true, actionSettleMs: 250, actionSpineLifecycle: true,
  } as Config), { keys: ['shift', 'right'] });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(out.state_anchor.selection_check.verified, true);
  assert.equal(atomicCalls, 1);
  assert.equal(legacyCalls, 0);
});

test('malformed surfaces fail before any dispatch or capture', async () => {
  const w = world();
  const cases: Array<[unknown, Record<string, unknown>]> = [
    [createTypeTextTool(CFG), { text: 'x', surface: '' }],
    [createScrollPageTool(CFG), { direction: 'down', surface: 'host:nope' }],
    [createPressHotkeyTool(CFG), { keys: ['enter'], surface: 'android:' }],
  ];
  for (const [tool, args] of cases) {
    const out = await run(tool, args);
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /invalid surface/i);
  }
  assert.equal(w.dispatches.length, 0);
  assert.equal(w.captures.length, 0);
});

test('verified type and hotkey actions capture only the requested surface', async () => {
  const w = world(true);
  const cfg = { ...CFG, verifyActions: true } as Config;
  for (const [tool, args] of [
    [createTypeTextTool(cfg), { text: 'verified surface', surface: SURFACE }],
    [createScrollPageTool(cfg), { direction: 'down', amount: 3, surface: SURFACE }],
    [createPressHotkeyTool(cfg), { keys: ['home'], surface: SURFACE }],
  ] as Array<[unknown, Record<string, unknown>]>) {
    const out = await run(tool, args);
    assert.equal(out.status, 'SUCCESS');
  }
  assert.ok(w.captures.length >= 4);
  assert.ok(w.captures.every(c => c?.surface === SURFACE));
  assert.equal(w.atomicCalls, 0);
  assert.equal(hostProbes, 0);
});

test('verified explicit-surface actions reject wrong-surface evidence before dispatch', async () => {
  const cfg = { ...CFG, verifyActions: true } as Config;
  for (const [tool, args] of [
    [createTypeTextTool(cfg), { text: 'must not dispatch', surface: SURFACE }],
    [createScrollPageTool(cfg), { direction: 'down', amount: 3, surface: SURFACE }],
    [createPressHotkeyTool(cfg), { keys: ['enter'], surface: SURFACE }],
  ] as Array<[unknown, Record<string, unknown>]>) {
    const w = world();
    w.captureSurfaceOverride = 'host:0';
    const out = await run(tool, args);
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.match(out.state_anchor?.error ?? out.error, /different surface/i);
    assert.equal(w.dispatches.length, 0);
    assert.equal(w.captures.length, 1);
  }
  assert.equal(hostProbes, 0);
});

test('verified explicit-surface actions reject wrong-surface after evidence instead of reporting success', async () => {
  const cfg = { ...CFG, verifyActions: true } as Config;
  for (const [tool, args] of [
    [createTypeTextTool(cfg), { text: 'dispatched once', surface: SURFACE }],
    [createScrollPageTool(cfg), { direction: 'down', amount: 3, surface: SURFACE }],
    [createPressHotkeyTool(cfg), { keys: ['enter'], surface: SURFACE }],
  ] as Array<[unknown, Record<string, unknown>]>) {
    const w = world();
    w.captureSurfaceOverrides = [SURFACE, 'host:0'];
    const out = await run(tool, args);
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.match(out.state_anchor?.error ?? out.error, /different surface/i);
    assert.equal(w.dispatches.length, 1);
  }
});

test('legacy host execution refuses explicit surfaces instead of silently using the primary screen', async () => {
  process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
  await assert.rejects(system.typeText('x', false, SURFACE), /requires the D-5 physical backend/);
  await assert.rejects(system.scroll('down', 1, SURFACE), /requires the D-5 physical backend/);
  await assert.rejects(system.pressHotkey(['enter'], SURFACE), /requires the D-5 physical backend/);
});

test('explicit surfaces normalize surrounding whitespace before dispatch and evidence capture', async () => {
  const w = world(true);
  const padded = `  ${SURFACE}  `;
  for (const [tool, args] of [
    [createTypeTextTool({ ...CFG, verifyActions: true } as Config), { text: 'trimmed', surface: padded }],
    [createScrollPageTool({ ...CFG, verifyActions: true } as Config), { direction: 'down', amount: 3, surface: padded }],
    [createPressHotkeyTool({ ...CFG, verifyActions: true } as Config), { keys: ['enter'], surface: padded }],
  ] as Array<[unknown, Record<string, unknown>]>) {
    const out = await run(tool, args);
    assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
    assert.equal(out.state_anchor.surface, SURFACE);
  }
  assert.ok(w.dispatches.every(d => d.args.surface === SURFACE));
  assert.ok(w.captures.every(c => c?.surface === SURFACE));
});

test('Android selection chords never consume or overwrite host selection evidence', async () => {
  const w = world(true);
  recordSelectionVerification({ verdict: 'verified', region_similarity_pct: 80, keys: ['shift', 'end'], anchor: 'click-tracked' });
  const out = await run(createPressHotkeyTool({ ...CFG, verifyActions: true } as Config), {
    keys: ['shift', 'end'], surface: SURFACE,
  });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.selection_check, undefined);
  assert.match(out.next_step, /SELECTION UNVERIFIED/);
  assert.equal(peekSelectionVerification(60_000)?.verdict, 'verified');
  assert.equal(w.atomicCalls, 0);
  assert.equal(hostProbes, 0);
});

test('effect oscillation history stays isolated by explicit surface while same-surface detection remains live', () => {
  const legacy = '1111111111111111';
  const surfaceHash = '2222222222222222';
  assert.equal(oscillationTracker.observe(legacy), null);
  assert.equal(oscillationTracker.observe(legacy), null);
  assert.equal(oscillationTracker.observe(surfaceHash, 'android:test-device'), null);
  assert.equal(oscillationTracker.observe(surfaceHash, 'android:test-device'), null);
  assert.match(
    oscillationTracker.observe(surfaceHash, 'android:test-device') ?? '',
    /OSCILLATION DETECTED/,
  );
});

test('explicit surfaces do not borrow host sensitive-focus evidence but retain text risk checks', async () => {
  const w = world();
  focusTracker.set(0.5, 0.5, true);
  const cfg = { ...CFG, enableRiskGate: true, riskPatterns: 'secret' } as Config;
  const typed = await run(createTypeTextTool(cfg), { text: 'ordinary', surface: SURFACE });
  const pasted = await run(createPressHotkeyTool(cfg), { keys: ['ctrl', 'v'], surface: SURFACE });
  assert.equal(typed.status, 'SUCCESS');
  assert.equal(pasted.status, 'SUCCESS');
  const risky = await run(createTypeTextTool(cfg), { text: 'secret', surface: SURFACE });
  assert.equal(risky.status, 'ACTION_REQUIRED');
  const blacklisted = await run(createPressHotkeyTool(cfg), { keys: ['alt', 'f4'], surface: SURFACE });
  assert.equal(blacklisted.status, 'FAILED');
  assert.equal(w.dispatches.length, 2);
});

test('dry-run records the requested surface without entering the physical adapter', async () => {
  const w = world();
  const records: unknown[][] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { records.push(args); };
  try {
    await system.configure({ ...CFG, dryRun: true } as Config);
    await system.typeText('preview', false, SURFACE);
    await system.scroll('down', 2, SURFACE);
    await system.pressHotkey(['enter'], SURFACE);
    await system.typeText('legacy preview');
    await system.scroll('up', 1);
    await system.pressHotkey(['esc']);
  } finally {
    await system.configure(CFG);
    console.log = originalLog;
  }
  assert.equal(w.dispatches.length, 0);
  assert.equal(w.captures.length, 0);
  assert.equal(w.atomicCalls, 0);
  assert.deepEqual(records.map(r => r[0]), [
    '[dry-run] typeText', '[dry-run] scroll', '[dry-run] pressHotkey',
    '[dry-run] typeText', '[dry-run] scroll', '[dry-run] pressHotkey',
  ]);
  assert.ok(records.slice(0, 3).every(r => (r[1] as { surface?: string }).surface === SURFACE));
  for (const record of records.slice(3)) {
    assert.equal(Object.hasOwn(record[1] as object, 'surface'), false, 'legacy dry-run records must not gain a surface key');
  }
});

test('explicit-surface hotkey verification remains active when regional verification is disabled', async () => {
  const cfg = { ...CFG, verifyActions: true, regionVerifyRadius: 0 } as Config;
  const rejected = world();
  rejected.captureSurfaceOverride = 'host:0';
  const failed = await run(createPressHotkeyTool(cfg), { keys: ['enter'], surface: SURFACE });
  assert.equal(failed.status, 'FAILED', JSON.stringify(failed));
  assert.equal(rejected.dispatches.length, 0, 'wrong-surface evidence must block dispatch even without a region radius');
  assert.equal(rejected.captures.length, 1);

  const accepted = world();
  const passed = await run(createPressHotkeyTool(cfg), { keys: ['enter'], surface: SURFACE });
  assert.equal(passed.status, 'SUCCESS', JSON.stringify(passed));
  assert.notEqual(passed.state_anchor.effect, 'verification-off');
  assert.equal(accepted.captures.length, 2);
  assert.ok(accepted.captures.every(c => c?.surface === SURFACE));
});

test('scroll Action Lifecycle keeps same-surface evidence gates before and after dispatch', async () => {
  const cfg = { ...CFG, verifyActions: true, actionSpineLifecycle: true } as Config;
  const rejected = world();
  rejected.captureSurfaceOverride = 'host:0';
  const beforeFailure = await run(createScrollPageTool(cfg), { direction: 'down', amount: 3, surface: SURFACE });
  assert.equal(beforeFailure.status, 'FAILED', JSON.stringify(beforeFailure));
  assert.match(beforeFailure.state_anchor?.error ?? beforeFailure.error, /different surface/i);
  assert.equal(rejected.dispatches.length, 0);
  assert.equal(rejected.captures.length, 1);

  const dispatched = world();
  dispatched.captureSurfaceOverrides = [SURFACE, 'host:0'];
  const afterFailure = await run(createScrollPageTool(cfg), { direction: 'down', amount: 3, surface: SURFACE });
  assert.equal(afterFailure.status, 'FAILED', JSON.stringify(afterFailure));
  assert.match(afterFailure.state_anchor?.error ?? afterFailure.error, /different surface/i);
  assert.equal(dispatched.dispatches.length, 1);
  assert.equal(dispatched.dispatches[0]?.args.surface, SURFACE);
  assert.ok(dispatched.captures.every(c => c?.surface === SURFACE));
});

test('a dispatched dangerous hotkey releases its approval when post-dispatch evidence fails', async () => {
  const w = world();
  w.captureSurfaceOverrides = [SURFACE, 'host:0'];
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
  const pa = approval.request('confirm the deletion', {
    target: { tool: 'press_hotkey', target_description: 'delete confirmation', surface: SURFACE, keys: ['enter'] },
  });
  const code = deliveries.find(d => d.token === pa.token)?.confirmCode;
  assert.ok(code);
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: code }).ok, true);
  const cfg = { ...CFG, verifyActions: true, enableApprovalGate: true, dangerPatterns: 'delete' } as Config;
  const tool = createPressHotkeyTool(cfg);
  const args = {
    keys: ['enter'], context_description: 'delete confirmation', surface: SURFACE, approval_token: pa.token,
  };

  const dispatched = await run(tool, args);
  assert.equal(dispatched.status, 'FAILED', JSON.stringify(dispatched));
  assert.match(dispatched.state_anchor?.error ?? dispatched.error, /different surface/i);
  assert.equal(w.dispatches.length, 1);
  assert.equal(approval.status(pa.token).present, true, 'post-dispatch evidence failure must preserve consent for a verified retry');
  assert.equal(approval.status(pa.token).attempts, 1);

  const replay = await run(tool, args);
  assert.equal(replay.status, 'SUCCESS', JSON.stringify(replay));
  assert.equal(w.dispatches.length, 2, 'the released reservation permits a verified retry');
  assert.equal(approval.status(pa.token).present, false, 'verified retry consumes the grant exactly once');
});

test('dangerous hotkey approval binds the surface and rejects a same-action cross-surface replay', async () => {
  const w = world();
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(d => { deliveries.push({ ...d }); });
  const pa = approval.request('confirm the deletion', {
    target: { tool: 'press_hotkey', target_description: 'delete confirmation', surface: SURFACE, keys: ['enter'] },
  });
  const code = deliveries.find(d => d.token === pa.token)?.confirmCode;
  assert.ok(code, 'out-of-band confirm code must be available');
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: code }).ok, true);

  const cfg = { ...CFG, verifyActions: true, enableApprovalGate: true, dangerPatterns: 'delete' } as Config;
  const wrong = await run(createPressHotkeyTool(cfg), {
    keys: ['enter'], context_description: 'delete confirmation', surface: 'host:0', approval_token: pa.token,
  });
  assert.equal(wrong.status, 'ACTION_REQUIRED');
  assert.equal(w.dispatches.length, 0);
  assert.equal(approval.status(pa.token).present, true, 'a rejected target must not burn the grant');

  const matched = await run(createPressHotkeyTool(cfg), {
    keys: ['enter'], context_description: 'delete confirmation', surface: SURFACE, approval_token: pa.token,
  });
  assert.equal(matched.status, 'SUCCESS', JSON.stringify(matched));
  assert.equal(w.dispatches.length, 1);
  assert.equal(w.dispatches[0]?.args.surface, SURFACE);
  assert.equal(approval.status(pa.token).present, false, 'the matched action consumes the grant exactly once');
});
