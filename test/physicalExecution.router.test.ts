// test/physicalExecution.router.test.ts
// ΝΩ-27 定向单测：PhysicalActionRouterImpl 的两项加固 ——
//   1. 错误分类细分：17 种 PhysicalErrorKind → ExecutionFailureKind 同构映射
//      矩阵（旧实现 14 压 2 —— unauthorized/element_not_found/internal_error
//      不可区分，上层重试策略失去判据）；detail 保留 [snake_case] 结构化前缀。
//   2. 定向切窗不得变成无关窗口轮换，即使已证明未派发。
//
// 测试形态：内存 fake adapter（零网络/零 Python）—— 经 dispatch 公共面驱动
// （mapErrorKind/toFailureResult 私有，经公开行为断言）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PhysicalActionRouterImpl } from '../src/physicalExecution/router.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import { CapabilityCache } from '../src/physicalExecution/capabilityCache.ts';
import { validateActionChainInput } from '../src/sandbox/actionSchema.ts';
import { replayTargetHintOf } from '../src/replayCore.ts';
import { computeTargetDigest } from '../src/approval.security.ts';
import { sanitizeActionShape } from '../src/approval.shapes.ts';
import { actionKeyOf } from '../src/actionDynamics.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import { createClickElementTool } from '../src/tools/clickElement.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import type {
  ClickResult, CursorKindInfo, DragResult, HealthInfo, HitTestResult, HotkeyResult,
  ActiveWindowResult, MoveResult, PhysicalError, PhysicalExecutionAdapter, PhysicalExecutionConfig,
  ScreenshotHandleLike, ScreenshotResult, ScrollResult, SwitchWindowResult,
  TypeResult, UiTreeResult,
} from '../src/physicalExecution/contracts.ts';
import type { Result } from '../src/orchestration/contracts.ts';
import type { SandboxAction } from '../src/sandbox/types.ts';

/** 可编程 fake adapter —— 只实装路由会用到的面，其余按契约返回成功占位 */
class FakeAdapter implements PhysicalExecutionAdapter {
  failClick: PhysicalError | null = null;
  failSwitchWindow: PhysicalError | null = null;
  failHotkey: PhysicalError | null = null;
  failHealth: PhysicalError | null = null;
  healthThrows = false;
  healthCalls = 0;
  hotkeyCalls: { keys: string[]; surface?: string; expectedWindowId?: string; signal?: AbortSignal }[] = [];
  clickCalls: Array<Record<string, unknown>> = [];
  dragCalls: Array<Record<string, unknown>> = [];
  switchWindowCalls = 0;
  tabTrees: UiTreeResult[] = [];
  treeCalls = 0;
  treeArgs: Array<Record<string, unknown>> = [];
  failUiTree = false;
  private tabCaptureIndex = 0;

  configure(_config: PhysicalExecutionConfig): void { /* noop */ }
  async init(): Promise<Result<void, PhysicalError>> { return { ok: true, value: undefined }; }
  async health(): Promise<Result<HealthInfo, PhysicalError>> {
    this.healthCalls += 1;
    if (this.healthThrows) throw new Error('health contract breach');
    if (this.failHealth) return { ok: false, error: this.failHealth };
    return { ok: true, value: {} as HealthInfo };
  }
  async clickMouse(args: { x: number; y: number; surface?: string; modifiers?: string[] }): Promise<Result<ClickResult, PhysicalError>> {
    this.clickCalls.push(args as unknown as Record<string, unknown>);
    if (this.failClick) return { ok: false, error: this.failClick };
    return { ok: true, value: { pixel: { x: args.x, y: args.y }, screen: { width: 1, height: 1 } } };
  }
  async typeText(args: { text: string; surface?: string }): Promise<Result<TypeResult, PhysicalError>> { return ok(); }
  async scrollPage(): Promise<Result<ScrollResult, PhysicalError>> { return ok(); }
  async pressHotkey(args: { keys: string[]; surface?: string; expectedWindowId?: string; signal?: AbortSignal }): Promise<Result<HotkeyResult, PhysicalError>> {
    this.hotkeyCalls.push({
      keys: args.keys,
      ...(args.surface !== undefined ? { surface: args.surface } : {}),
      ...(args.expectedWindowId !== undefined ? { expectedWindowId: args.expectedWindowId } : {}),
      signal: args.signal,
    });
    if (this.failHotkey) return { ok: false, error: this.failHotkey };
    return { ok: true, value: { pressed: args.keys } };
  }
  async holdKey(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> { return ok(); }
  async holdMouse(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> { return ok(); }
  async releaseHold(): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseHoldResult, PhysicalError>> { return ok(); }
  async releaseAllHolds(): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseAllHoldsResult, PhysicalError>> { return ok(); }
  async getInputHolds(): Promise<Result<import('../src/physicalExecution/contracts.ts').ActiveInputHold[], PhysicalError>> { return ok(); }
  async getInputHoldAudit(): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldAuditEntry[], PhysicalError>> { return ok(); }
  async dragMouse(args: { start: { x: number; y: number }; end: { x: number; y: number }; surface?: string; modifiers?: string[] }): Promise<Result<DragResult, PhysicalError>> {
    this.dragCalls.push(args as unknown as Record<string, unknown>);
    return ok();
  }
  async moveMouse(): Promise<Result<MoveResult, PhysicalError>> { return ok(); }
  async takeScreenshot(): Promise<Result<ScreenshotResult, PhysicalError>> { return ok(); }
  async takeScreenshotHandle(): Promise<Result<ScreenshotHandleLike, PhysicalError>> { return ok(); }
  async ocrImage(): Promise<Result<never, PhysicalError>> { throw new Error('unexpected image OCR'); }
  async getUiTree(args?: { surface?: string }): Promise<Result<UiTreeResult, PhysicalError>> {
    this.treeCalls += 1;
    this.treeArgs.push(args ?? {});
    if (this.failUiTree) return { ok: false, error: { kind: 'internal_error', detail: 'tree unavailable' } };
    if (this.tabTrees.length > 0) return { ok: true, value: this.tabTrees.shift()! };
    const active = this.tabCaptureIndex++ % 2;
    return { ok: true, value: tabTree(active) };
  }
  async switchWindow(args: { keyword: string }): Promise<Result<SwitchWindowResult, PhysicalError>> {
    this.switchWindowCalls += 1;
    if (this.failSwitchWindow) return { ok: false, error: this.failSwitchWindow };
    return { ok: true, value: { method: 'native', matched: null, keyword: args.keyword } };
  }
  // R2-3（焦点保卫）：前台探测假实现 —— router 测试不消费，仅满足接口面
  async getActiveWindow(): Promise<Result<ActiveWindowResult, PhysicalError>> { return ok(); }
  async getCursor(): Promise<Result<{ x: number; y: number }, PhysicalError>> { return ok(); }
  async getCursorKind(): Promise<Result<CursorKindInfo, PhysicalError>> { return ok(); }
  async hitTest(): Promise<Result<HitTestResult, PhysicalError>> { return ok(); }
  // 融合注：本地线接口扩编（Ψ-1 waitStable / 感-4 waitChange / Φ-3·Σ atomicAction /
  // Ω-5 hitTestBatch）—— 本 fake 只测路由失败分支，四件按占位契约补齐。
  async waitStable(): Promise<Result<never, PhysicalError>> { return ok(); }
  async waitChange(): Promise<Result<never, PhysicalError>> { return ok(); }
  async atomicAction(): Promise<Result<never, PhysicalError>> { return ok(); }
  async hitTestBatch(): Promise<Result<never, PhysicalError>> { return ok(); }
  async focusRect(): Promise<Result<never, PhysicalError>> { return ok(); } // R31 占位（fake 只测路由失败分支）
  async getDisplays(): Promise<Result<{ displays: [] }, PhysicalError>> { return ok(); }
  async frameStats(): Promise<Result<never, PhysicalError>> { return ok(); }
  async frameRowmeans(): Promise<Result<never, PhysicalError>> { return ok(); }
  async frameDiff(): Promise<Result<never, PhysicalError>> { return ok(); }
  async releaseShm(): Promise<Result<{ released: boolean }, PhysicalError>> { return ok(); }
  reset(): void { /* noop */ }
}

/** 成功占位（value 为 never 形态 —— 可赋给任意 data 形状；fake 契约：只测失败分支） */
function ok<T>(): Result<T, PhysicalError> {
  return { ok: true, value: undefined as unknown as T };
}

const click = (x = 0.5, y = 0.5): SandboxAction => ({ kind: 'click_mouse', args: { x, y } });

// #505：稳定窗口身份与 pointer/hotkey 路由同律。这里只调用生产 dispatch，
// FakeAdapter 记录真实调用对象；不复制 router 的校验/透传逻辑。
const WINDOW_ID_ACTIONS: ReadonlyArray<{ kind: string; args: Record<string, unknown> }> = [
  { kind: 'click_mouse', args: { x: 0.25, y: 0.75 } },
  { kind: 'drag_mouse', args: { start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 } } },
  { kind: 'press_hotkey', args: { keys: ['ctrl', 's'] } },
];

function physicalCalls(adapter: FakeAdapter): Array<Record<string, unknown>> {
  return [...adapter.clickCalls, ...adapter.dragCalls, ...adapter.hotkeyCalls];
}

for (const action of WINDOW_ID_ACTIONS) {
  test(`#505 router rejects non-string expected_window_id for ${action.kind} before delivery`, async () => {
    const adapter = new FakeAdapter();
    const router = new PhysicalActionRouterImpl(adapter);
    for (const expected_window_id of [null, 42, true, {}, [], ['win32:100']]) {
      const result = await router.dispatch({
        kind: action.kind, args: { ...action.args, expected_window_id },
      } as SandboxAction, 1);
      assert.equal(result.failure?.kind, 'invalid-args', JSON.stringify(expected_window_id));
      assert.equal((result.failure as { delivery?: string } | undefined)?.delivery, 'not_sent');
      assert.equal(result.effectDetected, false);
    }
    assert.equal(physicalCalls(adapter).length, 0, 'malformed identity must never reach an adapter');
  });

  test(`#505 router forwards expected_window_id for ${action.kind}`, async () => {
    const adapter = new FakeAdapter();
    const router = new PhysicalActionRouterImpl(adapter);
    const signal = new AbortController().signal;
    const result = await router.dispatch({
      kind: action.kind, args: { ...action.args, expected_window_id: 'win32:100' },
    } as SandboxAction, 7, signal);
    assert.equal(result.failure, undefined);
    assert.equal(physicalCalls(adapter).length, 1);
    assert.equal(physicalCalls(adapter)[0]?.expectedWindowId, 'win32:100');
  });

  test(`#505 router preserves the exact omitted-identity call object for ${action.kind}`, async (t) => {
    const adapter = new FakeAdapter();
    const router = new PhysicalActionRouterImpl(adapter);
    const signal = new AbortController().signal;
    // hotkeyCalls 是既有 fake 的简化记录（会省略 undefined 字段）；精确形状
    // 必须直接截获生产 dispatch 传给 adapter 的原始参数。
    const hotkey = action.kind === 'press_hotkey'
      ? t.mock.method(adapter, 'pressHotkey', async () => ok<HotkeyResult>())
      : undefined;
    const result = await router.dispatch({ kind: action.kind, args: action.args } as SandboxAction, 8, signal);
    assert.equal(result.failure, undefined);
    const call = hotkey
      ? hotkey.mock.calls[0]?.arguments[0] as unknown as Record<string, unknown>
      : physicalCalls(adapter)[0];
    assert.equal(call === undefined, false);
    assert.equal(Object.hasOwn(call!, 'expectedWindowId'), false);
    assert.deepEqual(call, {
      ...action.args,
      ...(action.kind === 'click_mouse' ? { button: undefined, dryRun: undefined, surface: undefined } : {}),
      ...(action.kind === 'drag_mouse' ? { dryRun: undefined, surface: undefined } : {}),
      ...(action.kind === 'press_hotkey' ? { dryRun: undefined, surface: undefined } : {}),
      signal,
    });
  });
}

function tabTree(active: number, selected: Array<boolean | null> = [active === 0, active === 1]): UiTreeResult {
  return {
    elements: ['Inbox', 'Archive'].map((name, index) => ({
      source: 'L1-tree' as const,
      role: 'tabitem',
      name,
      selected: selected[index],
      rect: { x: 0.1 + index * 0.1, y: 0.1, width: 0.09, height: 0.05 },
    })),
    funnel_depth: 'L1',
    fault: null,
    captured_at: Date.now(),
    l3_invoked: false,
  };
}

// ─── ΝΩ-27：错误 kind 透传矩阵（17 种 → 细分映射表断言）───

/** 17 种 PhysicalErrorKind → ExecutionFailureKind 期望矩阵（ snake→kebab 同构；
 *  双超时归 'timeout' —— D-7 超时预算语义同一性） */
const KIND_MATRIX: ReadonlyArray<[PhysicalError['kind'], NonNullable<import('../src/orchestration/contracts.ts').ExecutionResult['failure']>['kind']]> = [
  ['invalid_args', 'invalid-args'],
  ['invalid_state', 'invalid-state'],
  ['out_of_bounds', 'out-of-bounds'],
  ['unknown_button', 'unknown-button'],
  ['unknown_key', 'unknown-key'],
  ['element_not_found', 'element-not-found'],
  ['screen_capture_failed', 'screen-capture-failed'],
  ['ocr_unavailable', 'ocr-unavailable'],
  ['vlm_unavailable', 'vlm-unavailable'],
  ['action_timeout', 'timeout'],
  ['client_timeout', 'timeout'],
  ['window_unavailable', 'window-unavailable'],
  ['unauthorized', 'unauthorized'],
  ['internal_error', 'internal-error'],
  ['device_unreachable', 'device-unreachable'],
  ['busy', 'busy'],
  ['transport_error', 'transport-error'],
];

test('ΝΩ-27 mapErrorKind 矩阵: 17 种 PhysicalErrorKind → 细分 ExecutionFailureKind（detail 保留 [snake] 前缀）', async () => {
  assert.equal(KIND_MATRIX.length, 17, 'PhysicalErrorKind 全集（17 种）');
  for (const [physicalKind, expectedFailureKind] of KIND_MATRIX) {
    const adapter = new FakeAdapter();
    adapter.failClick = { kind: physicalKind, detail: `boom-${physicalKind}` };
    const router = new PhysicalActionRouterImpl(adapter);
    const result = await router.dispatch(click(), 1);
    assert.ok(result.failure, `${physicalKind} 必须落失败臂`);
    assert.equal(result.failure!.kind, expectedFailureKind,
      `${physicalKind} → ${expectedFailureKind}（细分透传，不再压成 host-error）`);
    assert.ok(result.failure!.detail.startsWith(`[${physicalKind}]`),
      `${physicalKind} 的 detail 保留结构化 kind 前缀（实际 ${result.failure!.detail.slice(0, 40)}）`);
    assert.ok(result.failure!.detail.includes(`boom-${physicalKind}`), 'detail 透传原始终端详情');
    assert.equal(result.effectDetected, false, '失败臂效果证据 = false');
  }
});

test('D-G190: 设备与池状态错误经 router 保真，不再压成 host-error', async () => {
  const cases: Array<[PhysicalError['kind'], string]> = [
    ['invalid_state', 'invalid-state'],
    ['device_unreachable', 'device-unreachable'],
    ['busy', 'busy'],
  ];
  for (const [physicalKind, expectedFailureKind] of cases) {
    const adapter = new FakeAdapter();
    adapter.failClick = { kind: physicalKind, detail: `boom-${physicalKind}` };
    const result = await new PhysicalActionRouterImpl(adapter).dispatch(click(), 1);
    assert.ok(result.failure, `${physicalKind} 必须落失败臂`);
    assert.equal(result.failure.kind, expectedFailureKind);
    assert.equal(result.failure.detail, `[${physicalKind}] boom-${physicalKind}`);
    assert.equal(result.effectDetected, false);
  }
});

test('ΝΩ-27 路由域内拒绝也走细分: click_mouse 缺坐标 → invalid-args（gate 先于物理执行）', async () => {
  const router = new PhysicalActionRouterImpl(new FakeAdapter());
  const result = await router.dispatch({ kind: 'click_mouse', args: {} }, 1);
  assert.ok(result.failure);
  assert.equal(result.failure!.kind, 'invalid-args', '域外拒绝 = invalid_args 细分（旧为 host-error）');
});

test('D-7 click args: malformed coordinates, buttons, and dry-run flags never become physical clicks', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'clickMouse');
  const router = new PhysicalActionRouterImpl(adapter);
  const cases: Array<[string, Record<string, unknown>]> = [];
  for (const value of ['0.5', '', ' ', null, true, {}, [], NaN, Infinity, -0.01, 1.01]) {
    cases.push([`x=${String(value)}`, { x: value, y: 0.5 }]);
    cases.push([`y=${String(value)}`, { x: 0.5, y: value }]);
  }
  for (const button of ['shift', '', null, 0, false, {}, []]) {
    cases.push([`button=${JSON.stringify(button)}`, { x: 0.5, y: 0.5, button }]);
  }
  for (const dry_run of ['true', 1, null, {}, []]) {
    cases.push([`dry_run=${JSON.stringify(dry_run)}`, { x: 0.5, y: 0.5, dry_run }]);
  }
  for (const [label, args] of cases) {
    const result = await router.dispatch({ kind: 'click_mouse', args }, 1);
    assert.equal(result.failure?.kind, 'invalid-args', label);
    assert.equal(result.effectDetected, false, label);
  }
  assert.equal(dispatch.mock.callCount(), 0, '非法参数必须零 adapter 调用');
});

test('D-7 drag args: malformed or out-of-domain points never become a drag to the screen corner', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'dragMouse');
  const router = new PhysicalActionRouterImpl(adapter);
  const cases: Array<[string, Record<string, unknown>]> = [];
  for (const value of ['0.1', '', null, true, NaN, Infinity, -0.01, 1.01]) {
    cases.push([`nested start.x=${String(value)}`, {
      start: { x: value, y: 0.2 }, end: { x: 0.8, y: 0.9 },
    }]);
    cases.push([`flat end.y=${String(value)}`, {
      startX: 0.1, startY: 0.2, endX: 0.8, endY: value,
    }]);
  }
  for (const start of [null, 'start', 1, [], {}]) {
    cases.push([`start=${JSON.stringify(start)}`, {
      start, startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9,
    }]);
  }
  for (const dry_run of ['true', 1, null]) {
    cases.push([`dry_run=${JSON.stringify(dry_run)}`, {
      startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9, dry_run,
    }]);
  }
  for (const [label, args] of cases) {
    const result = await router.dispatch({ kind: 'drag_mouse', args }, 1);
    assert.equal(result.failure?.kind, 'invalid-args', label);
    assert.equal(result.effectDetected, false, label);
  }
  assert.equal(dispatch.mock.callCount(), 0, '非法参数必须零 adapter 调用');
});

test('D-7 pointer args: valid normalized boundaries and explicit options remain byte-compatible', async (t) => {
  const adapter = new FakeAdapter();
  const click = t.mock.method(adapter, 'clickMouse', async () => ok<ClickResult>());
  const drag = t.mock.method(adapter, 'dragMouse', async () => ok<DragResult>());
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  assert.equal((await router.dispatch({ kind: 'click_mouse', args: {
    x: 0, y: 1, button: 'right', dry_run: true, surface: 'host:0',
  } }, 1, signal)).failure, undefined);
  assert.equal((await router.dispatch({ kind: 'drag_mouse', args: {
    start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, dry_run: false, surface: 'host:0',
  } }, 2, signal)).failure, undefined);
  assert.deepEqual(click.mock.calls[0].arguments, [{
    x: 0, y: 1, button: 'right', dryRun: true, surface: 'host:0', signal,
  }]);
  assert.deepEqual(drag.mock.calls[0].arguments, [{
    start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, dryRun: false, surface: 'host:0', signal,
  }]);
});

test('D-7 type_text args: malformed clear flags and dry-run flags never reach an adapter', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'typeText');
  const router = new PhysicalActionRouterImpl(adapter);
  const cases: Array<[string, Record<string, unknown>]> = [];
  for (const field of ['clear_first', 'clearFirst']) {
    for (const value of ['true', 1, null, {}, []]) {
      cases.push([`${field}=${JSON.stringify(value)}`, { text: 'hello', [field]: value }]);
    }
  }
  cases.push(['conflicting clear aliases', { text: 'hello', clear_first: true, clearFirst: false }]);
  for (const dry_run of ['true', 1, null, {}, []]) {
    cases.push([`dry_run=${JSON.stringify(dry_run)}`, { text: 'hello', dry_run }]);
  }
  for (const [label, args] of cases) {
    const result = await router.dispatch({ kind: 'type_text', args }, 1);
    assert.equal(result.failure?.kind, 'invalid-args', label);
    assert.equal(result.effectDetected, false, label);
  }
  assert.equal(dispatch.mock.callCount(), 0, '非法参数必须零 adapter 调用');
});

test('D-7 scroll_page args: malformed direction, amount, and dry-run flags never reach an adapter', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'scrollPage');
  const router = new PhysicalActionRouterImpl(adapter);
  const cases: Array<[string, Record<string, unknown>]> = [];
  for (const direction of ['sideways', 'DOWN', '', ' ', null, 1, true, {}, []]) {
    cases.push([`direction=${JSON.stringify(direction)}`, { direction, amount: 3 }]);
  }
  for (const amount of ['3', null, true, {}, [], NaN, Infinity, -Infinity, -1, 0]) {
    cases.push([`amount=${String(amount)}`, { direction: 'down', amount }]);
  }
  for (const dry_run of ['true', 1, null, {}, []]) {
    cases.push([`dry_run=${JSON.stringify(dry_run)}`, { direction: 'down', amount: 3, dry_run }]);
  }
  for (const [label, args] of cases) {
    const result = await router.dispatch({ kind: 'scroll_page', args }, 1);
    assert.equal(result.failure?.kind, 'invalid-args', label);
    assert.equal(result.effectDetected, false, label);
  }
  assert.equal(dispatch.mock.callCount(), 0, '非法参数必须零 adapter 调用');
});

test('D-7 press_hotkey args: malformed key arrays and dry-run flags never reach an adapter', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'pressHotkey');
  const router = new PhysicalActionRouterImpl(adapter);
  const cases: Array<[string, Record<string, unknown>]> = [];
  for (const keys of [undefined, null, 'ctrl', 1, true, {}, []]) {
    cases.push([`keys=${JSON.stringify(keys)}`, { keys }]);
  }
  for (const keys of [['ctrl', 5], ['ctrl', null], ['ctrl', ''], ['ctrl', '   '], [false]]) {
    cases.push([`keys=${JSON.stringify(keys)}`, { keys }]);
  }
  for (const dry_run of ['true', 1, null, {}, []]) {
    cases.push([`dry_run=${JSON.stringify(dry_run)}`, { keys: ['ctrl', 'x'], dry_run }]);
  }
  for (const [label, args] of cases) {
    const result = await router.dispatch({ kind: 'press_hotkey', args }, 1);
    assert.equal(result.failure?.kind, 'invalid-args', label);
    assert.equal(result.effectDetected, false, label);
  }
  assert.equal(dispatch.mock.callCount(), 0, '非法参数必须零 adapter 调用');
});

test('D-7 non-pointer args: valid aliases, defaults, surfaces, and signals remain byte-compatible', async (t) => {
  const adapter = new FakeAdapter();
  const type = t.mock.method(adapter, 'typeText', async () => ok<TypeResult>());
  const scroll = t.mock.method(adapter, 'scrollPage', async () => ok<ScrollResult>());
  const hotkey = t.mock.method(adapter, 'pressHotkey', async () => ok<HotkeyResult>());
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const results = await Promise.all([
    router.dispatch({ kind: 'type_text', args: { text: 'hello', clear_first: true, surface: 'host:1' } }, 1, signal),
    router.dispatch({ kind: 'type_text', args: { text: 'world', clearFirst: false, dry_run: true } }, 2, signal),
    router.dispatch({ kind: 'type_text', args: { text: 'same', clear_first: true, clearFirst: true } }, 3, signal),
    router.dispatch({ kind: 'scroll_page', args: {} }, 4, signal),
    router.dispatch({ kind: 'scroll_page', args: { direction: 'left', amount: 4, dry_run: true, surface: 'host:2' } }, 5, signal),
    router.dispatch({ kind: 'press_hotkey', args: { keys: ['ctrl', 'x'], dry_run: false, surface: 'host:3' } }, 6, signal),
  ]);
  assert.deepEqual(results.map(result => result.failure), Array(6).fill(undefined));
  assert.deepEqual(type.mock.calls.map(call => call.arguments), [
    [{ text: 'hello', clearFirst: true, dryRun: undefined, surface: 'host:1', signal }],
    [{ text: 'world', clearFirst: false, dryRun: true, surface: undefined, signal }],
    [{ text: 'same', clearFirst: true, dryRun: undefined, surface: undefined, signal }],
  ]);
  assert.deepEqual(scroll.mock.calls.map(call => call.arguments), [
    [{ direction: 'down', amount: 3, dryRun: undefined, surface: undefined, signal }],
    [{ direction: 'left', amount: 4, dryRun: true, surface: 'host:2', signal }],
  ]);
  assert.deepEqual(hotkey.mock.calls.map(call => call.arguments), [
    [{ keys: ['ctrl', 'x'], dryRun: false, surface: 'host:3', signal }],
  ]);
});

test('D-8 pointer modifiers: aliases normalize and survive click/drag routing', async () => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const clickResult = await router.dispatch({ kind: 'click_mouse', args: {
    x: 0.5, y: 0.5, modifiers: ['Shift', 'control', 'shift'],
  } }, 1);
  const dragResult = await router.dispatch({ kind: 'drag_mouse', args: {
    startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9, modifiers: ['command', 'option'],
  } }, 2);
  assert.equal(clickResult.failure, undefined);
  assert.equal(dragResult.failure, undefined);
  assert.deepEqual(adapter.clickCalls[0].modifiers, ['ctrl', 'shift']);
  assert.deepEqual(adapter.dragCalls[0].modifiers, ['alt', 'cmd']);
});

test('D-8 audit: explicit empty modifiers preserve omitted router and HTTP shapes', async t => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  await router.dispatch({ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }, 1);
  await router.dispatch({ kind: 'click_mouse', args: { x: 0.5, y: 0.5, modifiers: [] } }, 2);
  await router.dispatch({ kind: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9 } }, 3);
  await router.dispatch({ kind: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9, modifiers: [] } }, 4);
  assert.equal(Object.hasOwn(adapter.clickCalls[1], 'modifiers'), false);
  assert.equal(Object.hasOwn(adapter.dragCalls[1], 'modifiers'), false);

  const http = new PhysicalExecutionAdapterImpl();
  http.configure({ baseUrl: 'http://127.0.0.1:9/v1', timeoutMs: 1000, enableAuth: false, keyPath: 'unused-in-disabled-auth-mode' });
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: unknown) => {
    if (String(_url).endsWith('/health')) {
      return new Response(JSON.stringify({
        status: 'success', latency_ms: 0,
        data: { dispatch_fencing: false, dispatch_fence_epoch: null },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    bodies.push(JSON.parse((options as RequestInit).body as string));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const click = { x: 0.2, y: 0.3, button: 'left' as const, dryRun: true };
  const drag = { start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 }, dryRun: true };
  await http.clickMouse(click);
  await http.clickMouse({ ...click, modifiers: [] });
  await http.dragMouse(drag);
  await http.dragMouse({ ...drag, modifiers: [] });
  assert.deepEqual(bodies[0], bodies[1]);
  assert.deepEqual(bodies[2], bodies[3]);
  assert.equal(Object.hasOwn(bodies[1], 'modifiers'), false);
  assert.equal(Object.hasOwn(bodies[3], 'modifiers'), false);
});

test('D-8 pointer modifiers: malformed values never reach an adapter', async () => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const invalid: unknown[] = ['shift', null, {}, 1, true, ['shift', 1], ['shift', null], ['unknown'], ['ctrl', 'alt', 'shift', 'cmd', 'ctrl']];
  for (const modifiers of invalid) {
    const clickResult = await router.dispatch({ kind: 'click_mouse', args: { x: 0.5, y: 0.5, modifiers } }, 1);
    const dragResult = await router.dispatch({ kind: 'drag_mouse', args: {
      startX: 0.1, startY: 0.2, endX: 0.8, endY: 0.9, modifiers,
    } }, 2);
    assert.equal(clickResult.failure?.kind, 'invalid-args', `click modifiers=${JSON.stringify(modifiers)}`);
    assert.equal(dragResult.failure?.kind, 'invalid-args', `drag modifiers=${JSON.stringify(modifiers)}`);
  }
  assert.equal(adapter.clickCalls.length, 0);
  assert.equal(adapter.dragCalls.length, 0);
});

test('D-8 public tool schemas leave modifier aliases to the runtime normalizer', async () => {
  const config = { enableApprovalGate: false } as never;
  const cases = [
    { tool: createClickMouseTool(config), args: { x: 0.5, y: 0.5, target_description: '测试元素', modifiers: ['UNKNOWN'] } },
    { tool: createClickElementTool(config), args: { id: 1, target_description: '测试元素', modifiers: ['UNKNOWN'] } },
    { tool: createDragMouseTool(config), args: {
      startX: 0.2, startY: 0.3, endX: 0.8, endY: 0.9, modifiers: ['UNKNOWN'],
    } },
  ];
  for (const { tool, args } of cases) {
    const properties = (tool.parameters as unknown as { properties: Record<string, { type: string; items?: { type: string; enum?: string[] }; maxItems?: number }> }).properties;
    const schema = properties.modifiers;
    assert.equal(schema.type, 'array');
    assert.equal(schema.items?.type, 'string');
    assert.equal(schema.items?.enum, undefined);
    assert.equal(schema.maxItems, undefined);
    const result = await tool.execute(args, {} as never);
    assert.match(JSON.stringify(result), /unknown pointer modifier/i);
  }
});

test('D-8 pointer modifiers: approval, replay, and dynamics identities cannot collapse modified clicks', () => {
  const plain = sanitizeActionShape({ tool: 'click_mouse', x: 0.5, y: 0.5 });
  const modified = sanitizeActionShape({ tool: 'click_mouse', x: 0.5, y: 0.5, modifiers: ['command', 'shift'] });
  assert.deepEqual(modified.modifiers, ['shift', 'cmd']);
  assert.notEqual(computeTargetDigest(plain), computeTargetDigest(modified));
  assert.deepEqual(replayTargetHintOf('click_mouse', { x: 0.5, y: 0.5, modifiers: ['control', 'shift'] }).modifiers, ['ctrl', 'shift']);
  assert.deepEqual(replayTargetHintOf('click_element', {
    target_description: '删除全部', modifiers: ['control'],
  }).modifiers, ['ctrl']);
  assert.notEqual(
    actionKeyOf({ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }),
    actionKeyOf({ kind: 'click_mouse', args: { x: 0.5, y: 0.5, modifiers: ['ctrl'] } }),
  );
  assert.equal(validateActionChainInput([{ kind: 'click_mouse', args: {
    x: 0.5, y: 0.5, modifiers: ['not-a-modifier'],
  } }]).ok, false);
});

test('sandbox validation and physical routing reject ephemeral screenshot coordinates', async (t) => {
  const adapter = new FakeAdapter();
  const dispatch = t.mock.method(adapter, 'clickMouse');
  const router = new PhysicalActionRouterImpl(adapter);
  for (const extra of [
    { coordinate_space: 'screenshot', screenshot_id: 42 },
    { coordinate_space: 'screenshot' },
    { screenshot_id: 42 },
    { coordinate_space: 'full_screen', screenshot_id: 42 },
    { coordinate_space: 'unknown' },
  ]) {
    const action = { kind: 'click_mouse', args: { x: 0.5, y: 0.5, ...extra } } as SandboxAction;
    assert.equal(validateActionChainInput([action]).ok, false);
    const out = await router.dispatch(action, 1);
    assert.equal(out.failure?.kind, 'invalid-args');
    assert.match(out.failure!.detail, /fresh live click_mouse/);
  }
  assert.equal(dispatch.mock.callCount(), 0);
  const action = { kind: 'click_mouse', args: { x: 0.5, y: 0.5, coordinate_space: 'full_screen' } } as SandboxAction;
  assert.equal(validateActionChainInput([action]).ok, true);
  assert.equal((await router.dispatch(action, 2)).failure, undefined);
  assert.equal(dispatch.mock.callCount(), 1);
});

test('double-click: 单击审批不得兑换为双击', () => {
  const single = replayTargetHintOf('click_mouse', { x: 0.25, y: 0.75, click_count: 1 });
  const double = replayTargetHintOf('click_mouse', { x: 0.25, y: 0.75, click_count: 2 });
  assert.equal(single.clickCount, 1);
  assert.equal(double.clickCount, 2);
  assert.notEqual(computeTargetDigest(single), computeTargetDigest(double));
});

test('double-click: router 与 sandbox 保真 click_count，非法值零派发', async t => {
  const adapter = new FakeAdapter();
  const click = t.mock.method(adapter, 'clickMouse');
  const router = new PhysicalActionRouterImpl(adapter);
  const action = { kind: 'click_mouse', args: { x: 0.25, y: 0.75, click_count: 2 } } as SandboxAction;
  assert.equal(validateActionChainInput([action]).ok, true);
  assert.equal((await router.dispatch(action, 90)).failure, undefined);
  assert.equal(click.mock.callCount(), 1);
  assert.equal((click.mock.calls[0].arguments[0] as any).clickCount, 2);
  for (const click_count of [0, 3, -1, 1.5, '2', null, true]) {
    assert.equal(validateActionChainInput([{ ...action, args: { ...action.args, click_count } }]).ok, false);
    assert.equal((await router.dispatch({ ...action, args: { ...action.args, click_count } }, 91)).failure?.kind, 'invalid-args');
  }
  assert.equal(click.mock.callCount(), 1);
});

test('ΝΩ-27 noop 短路与成功路径不受细分影响（零回归守护）', async () => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const noop = await router.dispatch({ kind: 'noop', args: {} }, 1);
  assert.equal(noop.failure, undefined, 'noop 直接成功');
  const ok = await router.dispatch(click(), 2);
  assert.equal(ok.failure, undefined, '正常点击成功（fake adapter ok 臂）');
  assert.equal(ok.effectDetected, null, '物理执行不做效果验证');
});

test('physical routing preserves explicit scroll and hotkey surfaces', async (t) => {
  const adapter = new FakeAdapter();
  const scroll = t.mock.method(adapter, 'scrollPage', async () => ok<ScrollResult>());
  const hotkey = t.mock.method(adapter, 'pressHotkey', async () => ok<HotkeyResult>());
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const scrollResult = await router.dispatch({
    kind: 'scroll_page', args: { direction: 'down', amount: 4, surface: 'host:1' },
  }, 1, signal);
  const hotkeyResult = await router.dispatch({
    kind: 'press_hotkey', args: { keys: ['ctrl', 'x'], surface: 'host:2' },
  }, 2, signal);
  assert.equal(scrollResult.failure, undefined);
  assert.equal(hotkeyResult.failure, undefined);
  assert.deepEqual(scroll.mock.calls[0].arguments, [{
    direction: 'down', amount: 4, dryRun: undefined, surface: 'host:1', signal,
  }]);
  assert.deepEqual(hotkey.mock.calls[0].arguments, [{
    keys: ['ctrl', 'x'], dryRun: undefined, surface: 'host:2', signal,
  }]);
  for (const [kind, args] of [
    ['scroll_page', { direction: 'down', amount: 1, surface: ' ' }],
    ['press_hotkey', { keys: ['enter'], surface: 1 }],
  ] as const) {
    const rejected = await router.dispatch({ kind, args } as SandboxAction, 3, signal);
    assert.equal(rejected.failure?.kind, 'invalid-args');
    assert.match(rejected.failure!.detail, /surface must be a non-empty identity/);
  }
  assert.equal(scroll.mock.callCount(), 1);
  assert.equal(hotkey.mock.callCount(), 1);
});

test('physical routing preserves click, type, and drag surfaces and rejects invalid identities before dispatch', async (t) => {
  const adapter = new FakeAdapter();
  const click = t.mock.method(adapter, 'clickMouse', async () => ok<ClickResult>());
  const type = t.mock.method(adapter, 'typeText', async () => ok<TypeResult>());
  const drag = t.mock.method(adapter, 'dragMouse', async () => ok<DragResult>());
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const results = await Promise.all([
    router.dispatch({ kind: 'click_mouse', args: { x: 0.25, y: 0.75, surface: 'host:1' } }, 1, signal),
    router.dispatch({ kind: 'type_text', args: { text: 'hello', surface: 'host:2' } }, 2, signal),
    router.dispatch({ kind: 'drag_mouse', args: {
      start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 }, surface: 'host:3',
    } }, 3, signal),
  ]);
  assert.deepEqual(results.map(r => r.failure), [undefined, undefined, undefined]);
  assert.deepEqual(click.mock.calls[0].arguments, [{
    x: 0.25, y: 0.75, button: undefined, dryRun: undefined, surface: 'host:1', signal,
  }]);
  assert.deepEqual(type.mock.calls[0].arguments, [{
    text: 'hello', clearFirst: undefined, dryRun: undefined, surface: 'host:2', signal,
  }]);
  assert.deepEqual(drag.mock.calls[0].arguments, [{
    start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 },
    dryRun: undefined, surface: 'host:3', signal,
  }]);
  for (const surface of ['', ' ', null, 1, {}]) {
    for (const action of [
      { kind: 'click_mouse', args: { x: 0.5, y: 0.5, surface } },
      { kind: 'type_text', args: { text: 'hello', surface } },
      { kind: 'drag_mouse', args: { start: { x: 0.1, y: 0.1 }, end: { x: 0.2, y: 0.2 }, surface } },
    ]) {
      const rejected = await router.dispatch(action as SandboxAction, 4, signal);
      assert.equal(rejected.failure?.kind, 'invalid-args', JSON.stringify({ kind: action.kind, surface }));
      assert.match(rejected.failure!.detail, /surface must be a non-empty identity/);
    }
  }
  assert.equal(click.mock.callCount(), 1);
  assert.equal(type.mock.callCount(), 1);
  assert.equal(drag.mock.callCount(), 1);
});

test('physical switch_tab binds before and after identity to the explicit secondary surface', async () => {
  const adapter = new FakeAdapter();
  adapter.tabTrees.push(tabTree(0), tabTree(1));
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const out = await router.dispatch({ kind: 'switch_tab', args: { direction: 'next', surface: 'host:1' } }, 1, signal);
  assert.equal(out.failure, undefined);
  assert.equal(out.effectDetected, true);
  assert.deepEqual(adapter.treeArgs, [
    { source: 'tree', funnelCeiling: 'L1', surface: 'host:1', signal },
    { source: 'tree', funnelCeiling: 'L1', surface: 'host:1', signal },
  ]);
  assert.deepEqual(adapter.hotkeyCalls, [{ keys: ['ctrl', 'tab'], surface: 'host:1', signal }]);
});

test('physical switch_tab Android target never borrows primary tab identity', async () => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const out = await router.dispatch({ kind: 'switch_tab', args: { direction: 'next', surface: 'android:R58M' } }, 1);
  assert.equal(out.effectDetected, null);
  assert.equal(out.failure?.kind, 'effect-unverified');
  assert.match(out.failure!.detail, /TAB_IDENTITY_UNAVAILABLE/);
  assert.equal(adapter.treeCalls, 0);
  assert.deepEqual(adapter.hotkeyCalls, [{ keys: ['ctrl', 'tab'], surface: 'android:R58M', signal: undefined }]);
});

test('physical switch_tab keeps explicit primary identity evidence and rejects malformed surfaces', async () => {
  const adapter = new FakeAdapter();
  adapter.tabTrees.push(tabTree(0), tabTree(1));
  const router = new PhysicalActionRouterImpl(adapter);
  const primary = await router.dispatch({ kind: 'switch_tab', args: { direction: 'previous', surface: 'host:0' } }, 1);
  assert.equal(primary.failure, undefined);
  assert.equal(primary.effectDetected, true);
  assert.equal(adapter.treeCalls, 2);
  assert.deepEqual(adapter.hotkeyCalls[0], {
    keys: ['ctrl', 'shift', 'tab'], surface: 'host:0', signal: undefined,
  });
  for (const surface of ['', ' ', null, 1, 'host:x', 'android:']) {
    const out = await router.dispatch({ kind: 'switch_tab', args: { direction: 'next', surface } } as SandboxAction, 2);
    assert.equal(out.failure?.kind, 'invalid-args');
    assert.match(out.failure!.detail, /invalid surface/i);
  }
  assert.equal(adapter.treeCalls, 2);
  assert.equal(adapter.hotkeyCalls.length, 1);
});

test('sandbox switch_tab schema accepts a valid explicit surface and rejects malformed identities', () => {
  assert.equal(validateActionChainInput([
    { kind: 'switch_tab', args: { direction: 'next', surface: 'host:1' } },
  ]).ok, true);
  for (const surface of ['', ' ', null, 1, 'host:x', 'android:']) {
    const out = validateActionChainInput([
      { kind: 'switch_tab', args: { direction: 'next', surface } },
    ]);
    assert.equal(out.ok, false, JSON.stringify(surface));
    if (!out.ok) assert.match(out.reason, /surface/i);
  }
});

for (const route of ['native', 'unknown'] as const) {
  for (const [kind, failureKind] of KIND_MATRIX) {
    for (const delivery of [undefined, 'not_sent'] as const) {
      test(`named window: ${route}/${kind}/${delivery ?? 'unknown delivery'} never cycles`, async () => {
        const adapter = new FakeAdapter();
        adapter.failSwitchWindow = { kind, detail: 'original failure', ...(delivery ? { delivery } : {}) };
        const capability = new CapabilityCache();
        if (route !== 'unknown') capability.updateSwitchWindowMethod(route);
        const result = await new PhysicalActionRouterImpl(adapter, capability)
          .dispatch({ kind: 'switch_window', args: { keyword: 'Target' } }, 1);
        assert.equal(result.failure?.kind, failureKind);
        assert.match(result.failure!.detail, /original failure/);
        assert.equal(adapter.switchWindowCalls, 1);
        assert.equal(adapter.hotkeyCalls.length, 0);
        assert.equal(adapter.healthCalls, 0);
        assert.equal(capability.switchWindowRoute(), route);
      });
    }
  }

  test(`named window: ${route} hotkey directive is failure, never a second action`, async (t) => {
    const adapter = new FakeAdapter();
    const native = t.mock.method(adapter, 'switchWindow', async () => ({ ok: true as const,
      value: { method: 'hotkey_only' as const, matched: null, keyword: 'Target' } }));
    const capability = new CapabilityCache();
    if (route !== 'unknown') capability.updateSwitchWindowMethod(route);
    const router = new PhysicalActionRouterImpl(adapter, capability);
    const signal = new AbortController().signal;
    const action: SandboxAction = { kind: 'switch_window', args: { keyword: 'Target' } };
    for (let seq = 1; seq <= 2; seq++) {
      const result = await router.dispatch(action, seq, signal);
      assert.equal(result.failure?.kind, 'window-unavailable');
      assert.equal(adapter.hotkeyCalls.length, 0);
      assert.equal(adapter.healthCalls, 0);
      assert.equal(capability.switchWindowRoute(), 'hotkey_only');
    }
    assert.equal(native.mock.callCount(), 1);
  });

  test(`named window: ${route} native success preserves target and signal`, async (t) => {
    const adapter = new FakeAdapter();
    const signal = new AbortController().signal;
    const native = t.mock.method(adapter, 'switchWindow', async () => ({ ok: true as const,
      value: { method: 'native' as const, matched: 'Target', keyword: 'Target' } }));
    const capability = new CapabilityCache();
    if (route !== 'unknown') capability.updateSwitchWindowMethod(route);
    const result = await new PhysicalActionRouterImpl(adapter, capability)
      .dispatch({ kind: 'switch_window', args: { keyword: 'Target' } }, 1, signal);
    assert.equal(result.failure, undefined);
    assert.deepEqual(native.mock.calls[0].arguments, [{ keyword: 'Target', signal }]);
    assert.equal(adapter.hotkeyCalls.length, 0);
    assert.equal(capability.switchWindowRoute(), 'native');
  });
}

for (const route of ['hotkey_only', 'unavailable'] as const) {
  test(`named window: cached ${route} blocks before any dispatch`, async () => {
    const adapter = new FakeAdapter();
    const capability = new CapabilityCache();
    capability.updateSwitchWindowMethod(route);
    const result = await new PhysicalActionRouterImpl(adapter, capability)
      .dispatch({ kind: 'switch_window', args: { keyword: 'Target' } }, 1);
    assert.equal(result.failure?.kind, 'window-unavailable');
    assert.equal(adapter.switchWindowCalls, 0);
    assert.equal(adapter.hotkeyCalls.length, 0);
    assert.equal(adapter.healthCalls, 0);
  });
}

test('named window: malformed keywords are not implicit cycling requests', async () => {
  for (const keyword of [null, 0, false, [], {}, ' \t\n']) {
    const adapter = new FakeAdapter();
    const result = await new PhysicalActionRouterImpl(adapter)
      .dispatch({ kind: 'switch_window', args: { keyword } }, 1);
    assert.equal(result.failure?.kind, 'invalid-args');
    assert.equal(adapter.switchWindowCalls, 0);
    assert.equal(adapter.hotkeyCalls.length, 0);
  }
});

for (const route of ['native', 'unknown', 'hotkey_only', 'unavailable'] as const) {
  test(`named window: schema titleKeyword survives routing with ${route} capability`, async (t) => {
    const action: SandboxAction = { kind: 'switch_window', args: { titleKeyword: 'Target' } };
    const checked = validateActionChainInput([action]);
    assert.equal(checked.ok, true);
    const adapter = new FakeAdapter();
    const native = t.mock.method(adapter, 'switchWindow', async () => ({ ok: true as const,
      value: { method: 'native' as const, matched: 'Target', keyword: 'Target' } }));
    const capability = new CapabilityCache();
    if (route !== 'unknown') capability.updateSwitchWindowMethod(route);
    const signal = new AbortController().signal;
    const result = await new PhysicalActionRouterImpl(adapter, capability).dispatch(checked.actions[0], 1, signal);
    const canSwitch = route === 'native' || route === 'unknown';
    assert.equal(result.failure?.kind, canSwitch ? undefined : 'window-unavailable');
    assert.equal(native.mock.callCount(), canSwitch ? 1 : 0);
    if (canSwitch) assert.deepEqual(native.mock.calls[0].arguments, [{ keyword: 'Target', signal }]);
    assert.equal(adapter.hotkeyCalls.length, 0);
  });
}

test('named window: conflicting or malformed target fields fail schema and routing', async () => {
  for (const args of [
    { titleKeyword: 'Target', keyword: 'Other' },
    { titleKeyword: 'Target', keyword: '' },
    { titleKeyword: '', keyword: 'Target' },
    { titleKeyword: '' },
    { titleKeyword: '   ' },
    { titleKeyword: null, keyword: 'Target' },
    { titleKeyword: 'Target', keyword: null },
    { titleKeyword: 0 },
  ]) {
    const action: SandboxAction = { kind: 'switch_window', args };
    assert.equal(validateActionChainInput([action]).ok, false, JSON.stringify(args));
    const adapter = new FakeAdapter();
    const result = await new PhysicalActionRouterImpl(adapter).dispatch(action, 1);
    assert.equal(result.failure?.kind, 'invalid-args', JSON.stringify(args));
    assert.equal(adapter.hotkeyCalls.length, 0);
    assert.equal(adapter.switchWindowCalls, 0);
  }
});

test('named window: equal target fields resolve to one directed request', async (t) => {
  const adapter = new FakeAdapter();
  const native = t.mock.method(adapter, 'switchWindow');
  const action: SandboxAction = { kind: 'switch_window', args: { titleKeyword: 'Target', keyword: 'Target' } };
  assert.equal(validateActionChainInput([action]).ok, true);
  const result = await new PhysicalActionRouterImpl(adapter).dispatch(action, 1);
  assert.equal(result.failure, undefined);
  assert.deepEqual(native.mock.calls[0].arguments, [{ keyword: 'Target', signal: undefined }]);
  assert.equal(adapter.hotkeyCalls.length, 0);
});

test('window cycle: omitted or empty keyword preserves explicit cycle and signal', async () => {
  for (const route of ['native', 'hotkey_only', 'unknown'] as const) {
    for (const args of [{}, { keyword: '' }]) {
      const adapter = new FakeAdapter();
      const capability = new CapabilityCache();
      if (route !== 'unknown') capability.updateSwitchWindowMethod(route);
      const signal = new AbortController().signal;
      const result = await new PhysicalActionRouterImpl(adapter, capability)
        .dispatch({ kind: 'switch_window', args }, 1, signal);
      assert.equal(result.failure, undefined);
      assert.equal(adapter.switchWindowCalls, 0);
      assert.equal(adapter.healthCalls, 0);
      assert.deepEqual(adapter.hotkeyCalls, [{ keys: [process.platform === 'darwin' ? 'cmd' : 'alt', 'tab'], signal }]);
    }
  }
});

test('window cycle: unavailable capability blocks empty keyword too', async () => {
  const adapter = new FakeAdapter();
  const capability = new CapabilityCache();
  capability.updateSwitchWindowMethod('unavailable');
  const result = await new PhysicalActionRouterImpl(adapter, capability)
    .dispatch({ kind: 'switch_window', args: {} }, 1);
  assert.equal(result.failure?.kind, 'window-unavailable');
  assert.equal(adapter.hotkeyCalls.length, 0);
});

test('window cycle: hotkey errors are not reported as success or retried', async () => {
  const adapter = new FakeAdapter();
  adapter.failHotkey = { kind: 'client_timeout', detail: 'cycle delivery unknown' };
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_window', args: {} }, 1);
  assert.equal(result.failure?.kind, 'timeout');
  assert.equal(adapter.hotkeyCalls.length, 1);
  assert.equal(adapter.switchWindowCalls, 0);
});

test('D-G105-A: switch_tab direction survives schema and routing with the exact chord and signal', async () => {
  const adapter = new FakeAdapter();
  const router = new PhysicalActionRouterImpl(adapter);
  const signal = new AbortController().signal;
  const cases = [
    ['next', ['ctrl', 'tab']],
    ['previous', ['ctrl', 'shift', 'tab']],
  ] as const;
  for (const [direction, keys] of cases) {
    const checked = validateActionChainInput([{ kind: 'switch_tab', args: { direction } }]);
    assert.equal(checked.ok, true);
    const result = await router.dispatch(checked.actions[0], 1, signal);
    assert.equal(result.failure, undefined);
    assert.deepEqual(adapter.hotkeyCalls.at(-1), { keys: [...keys], signal });
  }
  assert.deepEqual(adapter.hotkeyCalls.map(c => c.keys), cases.map(c => [...c[1]]));
});

test('D-G105-B: omitted switch_tab direction preserves the explicit next-tab default', async () => {
  for (const args of [{}, { direction: undefined }]) {
    const adapter = new FakeAdapter();
    const result = await new PhysicalActionRouterImpl(adapter)
      .dispatch({ kind: 'switch_tab', args }, 1);
    assert.equal(result.failure, undefined);
    assert.deepEqual(adapter.hotkeyCalls, [{ keys: ['ctrl', 'tab'], signal: undefined }]);
  }
});

test('D-G105-C: malformed switch_tab direction is invalid-args with zero physical dispatch', async () => {
  for (const direction of ['sideways', 'NEXT', '', null, 0, false, [], {}]) {
    const action = { kind: 'switch_tab', args: { direction } } as SandboxAction;
    assert.equal(validateActionChainInput([action]).ok, false, JSON.stringify(direction));
    const adapter = new FakeAdapter();
    const result = await new PhysicalActionRouterImpl(adapter).dispatch(action, 1);
    assert.equal(result.failure?.kind, 'invalid-args', JSON.stringify(direction));
    assert.match(result.failure!.detail, /switch_tab.*direction/i);
    assert.equal(adapter.hotkeyCalls.length, 0, JSON.stringify(direction));
  }
});

test('D-G105-D: previous-tab delivery failure is propagated once without fallback cycling', async () => {
  const adapter = new FakeAdapter();
  adapter.failHotkey = { kind: 'client_timeout', detail: 'previous-tab delivery unknown' };
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_tab', args: { direction: 'previous' } }, 1);
  assert.equal(result.failure?.kind, 'timeout');
  assert.match(result.failure!.detail, /previous-tab delivery unknown/);
  assert.deepEqual(adapter.hotkeyCalls, [{ keys: ['ctrl', 'shift', 'tab'], signal: undefined }]);
});

test('D-G106: router requires active-tab identity evidence after a delivered switch', async () => {
  const adapter = new FakeAdapter();
  adapter.tabTrees = [tabTree(0), tabTree(1)];
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_tab', args: { direction: 'next' } }, 7);
  assert.equal(result.seq, 7);
  assert.equal(result.failure, undefined);
  assert.equal(result.effectDetected, true);
  assert.equal(adapter.hotkeyCalls.length, 1);
});

test('D-G106: unchanged active tab is effect-conflict and is never silently successful', async () => {
  const adapter = new FakeAdapter();
  adapter.tabTrees = [tabTree(0), tabTree(0)];
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_tab', args: { direction: 'next' } }, 1);
  assert.equal(result.effectDetected, false);
  assert.equal(result.failure?.kind, 'effect-conflict');
  assert.match(result.failure!.detail, /TAB_IDENTITY_UNCHANGED/);
  assert.equal(adapter.hotkeyCalls.length, 1);
});

test('D-G106: unavailable identity evidence is effect-unverified, not delivery success', async () => {
  const adapter = new FakeAdapter();
  adapter.failUiTree = true;
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_tab', args: { direction: 'next' } }, 1);
  assert.equal(result.effectDetected, null);
  assert.equal(result.failure?.kind, 'effect-unverified');
  assert.match(result.failure!.detail, /TAB_IDENTITY_UNAVAILABLE/);
  assert.equal(adapter.hotkeyCalls.length, 1);
});

test('D-G106: ambiguous selected state cannot authorize dependent execution', async () => {
  const adapter = new FakeAdapter();
  adapter.tabTrees = [tabTree(0, [true, true]), tabTree(1, [false, true])];
  const result = await new PhysicalActionRouterImpl(adapter)
    .dispatch({ kind: 'switch_tab', args: { direction: 'next' } }, 1);
  assert.equal(result.effectDetected, null);
  assert.equal(result.failure?.kind, 'effect-unverified');
  assert.match(result.failure!.detail, /TAB_IDENTITY_AMBIGUOUS/);
  assert.equal(adapter.hotkeyCalls.length, 1);
});
