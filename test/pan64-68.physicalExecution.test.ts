// test/pan64-68.physicalExecution.test.ts
// ΠΑΝ 修复潮执法测试（physicalExecution 面）：
//   ΠΑΝ-64：router.dispatch 第三参 signal 透传到全部动作方法（止损链 D-5 段）；
//   ΠΑΝ-65：d7HostPort.translateFailureKind 细分保真矩阵（不再 default 整体
//     折叠 host-error —— 按可重试/不可重试/认证三类落位，词表对接点在册）；
//   ΠΑΝ-66：mmap-file 路径防线 —— 拒绝遍历 + 白名单根 + fail-closed
//    （缺省传输与 shm 模式同级的校验；约定根覆盖收养流）；
//   ΠΑΝ-67a：adapter keyPromise 拒绝后可重试（瞬态密钥故障 ≠ 适配器终身瘫痪）；
//   ΠΑΝ-67b：respawnRuling 重生裁决（有限次 + 指数退避 + 超限拒绝）；
//   ΠΑΝ-68：adapter.getUiTree 缺省 funnel_ceiling='L2'（缺省不自铸花钱权）。
// 除 ΠΑΝ-68 起本地 HTTP 假服务外全离线，零 Python。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, sep } from 'node:path';
import { PhysicalActionRouterImpl } from '../src/physicalExecution/router.ts';
import { CapabilityCache } from '../src/physicalExecution/capabilityCache.ts';
import {
  D7PhysicalHostPort, translateFailureKind, respawnRuling, RESPAWN_MAX_ATTEMPTS,
} from '../src/physicalExecution/d7HostPort.ts';
import { readShm, allowMmapRoot, clearMmapRoots, closeAllFds } from '../src/physicalExecution/shmReader.ts';
import { createPhysicalExecution } from '../src/physicalExecution/index.ts';
import type {
  ClickResult, CursorKindInfo, DragResult, HealthInfo, HitTestResult, HotkeyResult,
  ActiveWindowResult, MoveResult, PhysicalError, PhysicalErrorKind, PhysicalExecutionAdapter,
  PhysicalExecutionConfig, Result, ScreenshotHandleLike, ScreenshotResult,
  ScrollResult, SwitchWindowResult, TypeResult, UiTreeResult,
} from '../src/physicalExecution/contracts.ts';
import type { SandboxAction } from '../src/sandbox/types.ts';

function okVal<T>(v: T): Result<T, PhysicalError> { return { ok: true, value: v }; }
const ERR_KIND = { kind: 'internal_error' as PhysicalErrorKind, detail: 'unused' };

// ─── ΠΑΝ-64：router.dispatch 第三参 signal 透传（全部动作面）───

/** 信号记录型 fake adapter —— 只实装路由会走到的面 */
class SignalRecordingAdapter implements PhysicalExecutionAdapter {
  readonly calls: Array<{ method: string; signal: AbortSignal | undefined }> = [];
  private rec(method: string, signal?: AbortSignal): void { this.calls.push({ method, signal }); }

  configure(_c: PhysicalExecutionConfig): void { /* noop */ }
  async init(): Promise<Result<void, PhysicalError>> { return okVal(undefined); }
  async health(): Promise<Result<HealthInfo, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async clickMouse(args: { signal?: AbortSignal }): Promise<Result<ClickResult, PhysicalError>> {
    this.rec('clickMouse', args.signal);
    return okVal({ pixel: { x: 0, y: 0 }, screen: { width: 1, height: 1 } });
  }
  async typeText(args: { signal?: AbortSignal }): Promise<Result<TypeResult, PhysicalError>> {
    this.rec('typeText', args.signal);
    return okVal({ typed_chars: 0 });
  }
  async scrollPage(args: { signal?: AbortSignal }): Promise<Result<ScrollResult, PhysicalError>> {
    this.rec('scrollPage', args.signal);
    return okVal({ scrolled: 0 });
  }
  async pressHotkey(args: { signal?: AbortSignal }): Promise<Result<HotkeyResult, PhysicalError>> {
    this.rec('pressHotkey', args.signal);
    return okVal({ pressed: [] });
  }
  async holdKey(args: { signal?: AbortSignal }): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> {
    this.rec('holdKey', args.signal);
    return { ok: false, error: ERR_KIND };
  }
  async holdMouse(args: { signal?: AbortSignal }): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldResult, PhysicalError>> {
    this.rec('holdMouse', args.signal);
    return { ok: false, error: ERR_KIND };
  }
  async releaseHold(args: { signal?: AbortSignal }): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseHoldResult, PhysicalError>> {
    this.rec('releaseHold', args.signal);
    return { ok: false, error: ERR_KIND };
  }
  async releaseAllHolds(args: { signal?: AbortSignal }): Promise<Result<import('../src/physicalExecution/contracts.ts').ReleaseAllHoldsResult, PhysicalError>> {
    this.rec('releaseAllHolds', args.signal);
    return { ok: false, error: ERR_KIND };
  }
  async getInputHolds(signal?: AbortSignal): Promise<Result<import('../src/physicalExecution/contracts.ts').ActiveInputHold[], PhysicalError>> {
    this.rec('getInputHolds', signal);
    return { ok: false, error: ERR_KIND };
  }
  async getInputHoldAudit(signal?: AbortSignal): Promise<Result<import('../src/physicalExecution/contracts.ts').InputHoldAuditEntry[], PhysicalError>> {
    this.rec('getInputHoldAudit', signal);
    return { ok: false, error: ERR_KIND };
  }
  async dragMouse(args: { signal?: AbortSignal }): Promise<Result<DragResult, PhysicalError>> {
    this.rec('dragMouse', args.signal);
    return okVal({ start_pixel: { x: 0, y: 0 }, end_pixel: { x: 0, y: 0 } });
  }
  async moveMouse(args: { signal?: AbortSignal }): Promise<Result<MoveResult, PhysicalError>> {
    this.rec('moveMouse', args.signal);
    return okVal({ pixel: { x: 0, y: 0 } });
  }
  async switchWindow(args: { signal?: AbortSignal }): Promise<Result<SwitchWindowResult, PhysicalError>> {
    this.rec('switchWindow', args.signal);
    return okVal({ method: 'native', matched: null, keyword: 'k' });
  }
  async takeScreenshot(): Promise<Result<ScreenshotResult, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async takeScreenshotHandle(): Promise<Result<ScreenshotHandleLike, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async ocrImage(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async getUiTree(): Promise<Result<UiTreeResult, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  // R2-3（焦点保卫）：前台探测假实现 —— signal 测试不消费，仅满足接口面
  async getActiveWindow(): Promise<Result<ActiveWindowResult, PhysicalError>> { return okVal({ method: 'native', title: null }); }
  async getCursor(): Promise<Result<{ x: number; y: number }, PhysicalError>> { return okVal({ x: 0, y: 0 }); }
  async getCursorKind(): Promise<Result<CursorKindInfo, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async hitTest(): Promise<Result<HitTestResult, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  // 融合注：本地线接口扩编（waitStable/waitChange/atomicAction/hitTestBatch）——
  // signal 测试不消费，按本 fake 未实装面的诚实失败契约补齐。
  async waitStable(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async waitChange(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async atomicAction(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async hitTestBatch(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async focusRect(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; } // R31 占位
  async getDisplays(): Promise<Result<{ displays: Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }> }, PhysicalError>> { return okVal({ displays: [] }); }
  async frameStats(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async frameRowmeans(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async frameDiff(): Promise<Result<never, PhysicalError>> { return { ok: false, error: ERR_KIND }; }
  async releaseShm(): Promise<Result<{ released: boolean }, PhysicalError>> { return okVal({ released: true }); }
  reset(): void { /* noop */ }
}

test('ΠΑΝ-64: dispatch(action, seq, signal) —— signal 到达全部动作方法（同一实例透传）', async () => {
  const adapter = new SignalRecordingAdapter();
  let tabCapture = 0;
  adapter.getUiTree = async () => {
    const active = tabCapture++ === 0 ? 0 : 1;
    return okVal({
      elements: ['Alpha', 'Beta'].map((name, index) => ({
        source: 'L1-tree', role: 'tabitem', name, selected: index === active,
        rect: { x: index * 0.5, y: 0, width: 0.5, height: 1 },
      })),
      funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
    });
  };
  const cap = new CapabilityCache();
  cap.updateSwitchWindowMethod('native'); // 走 switch_window native 路径
  const router = new PhysicalActionRouterImpl(adapter, cap);
  const ctrl = new AbortController();
  const sig = ctrl.signal;

  const cases: Array<[string, SandboxAction, string]> = [
    ['click', { kind: 'click_mouse', args: { x: 0.1, y: 0.1 } }, 'clickMouse'],
    ['type', { kind: 'type_text', args: { text: 'hi' } }, 'typeText'],
    ['scroll', { kind: 'scroll_page', args: { direction: 'down' } }, 'scrollPage'],
    ['hotkey', { kind: 'press_hotkey', args: { keys: ['ctrl'] } }, 'pressHotkey'],
    ['drag', { kind: 'drag_mouse', args: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } } }, 'dragMouse'],
    ['switch_tab(→hotkey)', { kind: 'switch_tab', args: {} }, 'pressHotkey'],
    ['switch_window(native)', { kind: 'switch_window', args: { keyword: 'notes' } }, 'switchWindow'],
    ['switch_window(无 keyword→hotkey)', { kind: 'switch_window', args: {} }, 'pressHotkey'],
    ['dismiss_popup(→esc)', { kind: 'dismiss_popup', args: {} }, 'pressHotkey'],
  ];
  for (const [label, action, method] of cases) {
    const r = await router.dispatch(action, 1, sig);
    assert.equal(r.failure, undefined, `${label}: 动作成功`);
    const last = adapter.calls[adapter.calls.length - 1]!;
    assert.equal(last.method, method, `${label}: 路由到 ${method}`);
    assert.equal(last.signal, sig, `${label}: signal 同一实例透传到 ${method}（旧缺陷：dispatch 只收两参）`);
  }

  // signal 缺席 ⇒ 旧路径（动作方法收到 undefined）
  const before = adapter.calls.length;
  await router.dispatch({ kind: 'click_mouse', args: { x: 0.5, y: 0.5 } }, 2);
  assert.equal(adapter.calls[before]!.signal, undefined, 'signal 缺席 ⇒ 旧路径逐字节保持');

  // noop 短路：不经 adapter（零网络零延迟语义保持）
  const beforeNoop = adapter.calls.length;
  const r = await router.dispatch({ kind: 'noop', args: {} }, 3, sig);
  assert.equal(r.failure, undefined);
  assert.equal(adapter.calls.length, beforeNoop, 'noop 直返 —— adapter 不被调用');
});

// ─── ΠΑΝ-65：translateFailureKind 细分保真矩阵 ───
// ΤΕΛ-4（D-G20 清偿）：knowledge 词表已扩容（D7FailureKind = D-6
// ExecutionFailureKind ∪ {'timed-out'}）⇒ 翻译表退化为恒等直通——矩阵
// 从「三类折叠保义」改判为「逐值恒等」；未知 kind 兜底保守可重试保持。

test('ΠΑΝ-65: 错误细分恒等直通 —— 全部已知 kind 不折叠（ΤΕΛ-4/D-G20：词表扩容后的目标态）', async () => {
  const MATRIX: ReadonlyArray<[string, ReturnType<typeof translateFailureKind>]> = [
    // 基础六态恒等直通
    ['gate-rejected', 'gate-rejected'],
    ['host-error', 'host-error'],
    ['timeout', 'timeout'],
    ['timeout-aborted', 'timeout-aborted'], // ΤΕΛ-4: 不再折到 timeout——止损型超时归因独立可见
    ['timed-out', 'timed-out'],
    ['sandbox-degraded', 'sandbox-degraded'],
    ['cancelled', 'cancelled'],
    ['effect-conflict', 'effect-conflict'],
    ['effect-unverified', 'effect-unverified'],
    // 物理细分：恒等直通（不再折叠）
    ['unauthorized', 'unauthorized'],
    ['invalid-args', 'invalid-args'],
    ['invalid-state', 'invalid-state'],
    ['out-of-bounds', 'out-of-bounds'],
    ['unknown-button', 'unknown-button'],
    ['unknown-key', 'unknown-key'],
    ['element-not-found', 'element-not-found'],
    ['screen-capture-failed', 'screen-capture-failed'],
    ['ocr-unavailable', 'ocr-unavailable'],
    ['vlm-unavailable', 'vlm-unavailable'],
    ['window-unavailable', 'window-unavailable'],
    ['transport-error', 'transport-error'],
    ['internal-error', 'internal-error'],
    ['device-unreachable', 'device-unreachable'],
    ['busy', 'busy'],
    // 版本漂移的未知 kind：保守可重试
    ['brand-new-kind-from-future-python', 'host-error'],
  ];
  for (const [src, want] of MATRIX) {
    assert.equal(translateFailureKind(src), want, `'${src}' 恒等直通 '${want}'（D-G20：细分不再折叠）`);
  }
  // 类别分治执法：认证/参数类与瞬态类必须可区分（恒等直通后更严格——逐值不等）
  assert.notEqual(translateFailureKind('unauthorized'), translateFailureKind('transport-error'),
    '认证类 ≠ 传输瞬态类（上层重试策略的判据）');
  assert.notEqual(translateFailureKind('cancelled'), translateFailureKind('element-not-found'),
    '终局类 ≠ 可重试类');
  assert.notEqual(translateFailureKind('timeout'), translateFailureKind('timeout-aborted'),
    '被动超时 ≠ 主动止损超时（ΝΩ-8 归因可见性——折叠回退即红）');
  assert.notEqual(translateFailureKind('effect-conflict'), translateFailureKind('effect-unverified'),
    '明确效果冲突 ≠ 效果不可证');
  assert.notEqual(translateFailureKind('busy'), translateFailureKind('timeout'),
    '未入队背压 ≠ 已执行超时');
});

test('D-G190: D-7 翻译保真 invalid-state/device-unreachable/busy 三类状态错误', async () => {
  const cases: Array<[string, string]> = [
    ['invalid-state', 'invalid-state'],
    ['device-unreachable', 'device-unreachable'],
    ['busy', 'busy'],
  ];
  for (const [physicalKind, expectedFailureKind] of cases) {
    assert.equal(translateFailureKind(physicalKind), expectedFailureKind);
  }
});

test('D-G190: D7PhysicalHostPort.execute 将设备与池状态错误保真送达知识消费面', async (t) => {
  const cases: Array<[PhysicalErrorKind, string]> = [
    ['invalid_state', 'invalid-state'],
    ['device_unreachable', 'device-unreachable'],
    ['busy', 'busy'],
  ];
  for (const [physicalKind, expectedFailureKind] of cases) {
    const adapter = new SignalRecordingAdapter();
    adapter.clickMouse = async () => ({
      ok: false,
      error: { kind: physicalKind, detail: `boom-${physicalKind}` },
    });
    const host = new D7PhysicalHostPort({});
    t.mock.method(host as any, '_ensureInitialized', async () => new PhysicalActionRouterImpl(adapter));
    try {
      const result = await host.execute({
        kind: 'click_mouse', args: { x: 0.5, y: 0.5 }, rationale: 'test action',
      });
      assert.equal(result.status, 'failure');
      assert.equal(result.failure?.kind, expectedFailureKind);
      assert.equal(result.failure?.detail, `[${physicalKind}] boom-${physicalKind}`);
    } finally {
      await host.dispose();
    }
  }
});

// ─── ΠΑΝ-66：mmap-file 路径防线 ───

function mmapMeta(name: string, size: number): ScreenshotResult {
  return {
    transport: 'mmap-file', name, size,
    shape: [size, 1, 1], dtype: 'uint8', stride: size, format: 'RAW',
    width: size, height: 1, captured_at: Date.now(), image_base64: '',
  };
}

test('ΠΑΝ-66: 白名单根内的合法路径可读；遍历拒绝（即使 resolve 后仍在根内）；根外 fail-closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pan66-root-'));
  const outside = mkdtempSync(join(tmpdir(), 'pan66-out-'));
  try {
    allowMmapRoot(root);
    const good = join(root, 'shot.bin');
    writeFileSync(good, Buffer.alloc(16, 7));
    const buf = await readShm(mmapMeta(good, 16));
    assert.equal(buf.length, 16);
    assert.equal(buf[0], 7, '根内合法路径照常读取');

    // 遍历拒绝：原始段含 '..'（join 会归一化吃掉 '..'，须手工拼接保留原始段；
    // 即使规范化后仍落在根内 —— 服务端不该用回溯描述暂存文件）
    const traversal = [root, 'sub', '..', 'shot.bin'].join(sep);
    await assert.rejects(
      () => readShm(mmapMeta(traversal, 16)),
      (err: any) => err.kind === 'invalid_args' && /traversal/.test(err.detail),
      '显式 .. 段一律拒绝',
    );

    // fail-closed：根外路径拒绝（即使文件真实存在 —— 被攻破服务不得牵引读取任意文件）
    const evil = join(outside, 'secret.bin');
    writeFileSync(evil, Buffer.alloc(16, 9));
    await assert.rejects(
      () => readShm(mmapMeta(evil, 16)),
      (err: any) => err.kind === 'invalid_args' && /whitelisted|outside/.test(err.detail),
      '白名单根外 fail-closed',
    );

    // 清空显式注册根后仍拒绝（fail-closed 不因注册面清空而退化为全放行 —— 约定根在岗）
    clearMmapRoots();
    await assert.rejects(
      () => readShm(mmapMeta(evil, 16)),
      (err: any) => err.kind === 'invalid_args',
      '无显式根 ⇒ 仅约定根放行（收养流兼容），其余仍拒绝',
    );
  } finally {
    clearMmapRoots();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    await closeAllFds();
  }
});

test('ΠΑΝ-66: 约定根（~/.dsh/shots，Python 缺省/收养流同源）放行 —— 归因是 ENOENT 而非防线拒绝', async () => {
  clearMmapRoots();
  const conventional = join(homedir(), '.dsh', 'shots', 'pan66-probe.png');
  // 不真实创建文件：约定根内的路径过防线后在 open 处 ENOENT（element_not_found）
  // —— 证明防线放行了约定根（收养流兼容），而非一刀切拒绝。
  await assert.rejects(
    () => readShm(mmapMeta(conventional, 4)),
    (err: any) => err.kind === 'element_not_found' || err.kind === 'screen_capture_failed',
    '约定根内路径通过防线（ENOENT 是文件缺席的诚实归因，不是 invalid_args 防线拒绝）',
  );
});

// ─── ΠΑΝ-67a：adapter keyPromise 拒绝后可重试 ───

test('ΠΑΝ-67: keyPromise 拒绝后清零 —— 密钥文件迟到的瞬态故障可自愈（不再终身瘫痪）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pan67-key-'));
  try {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not-a-dir');
    const keyPath = join(blocker, 'cap.key'); // dirname 是常规文件 ⇒ mkdir ENOTDIR 持续失败
    const adapter = createPhysicalExecution({
      baseUrl: 'http://127.0.0.1:1/v1', timeoutMs: 1000, keyPath, enableAuth: true,
    });
    const r1 = await adapter.init();
    assert.equal(r1.ok, false, '首次加载失败（密钥路径被常规文件占位）');
    assert.match(r1.ok ? '' : r1.error.detail, /key load failed/);

    // 障碍移除（密钥文件迟到的等价形态）：目录位置让开 ⇒ ensureKey 可创建
    rmSync(blocker);
    const r2 = await adapter.init();
    // 旧缺陷：state.keyPromise 仍缓存 rejected promise ⇒ r2 永远失败（终身瘫痪）；
    // ΠΑΝ-67：拒绝即清零 ⇒ 重新 loadKey ⇒ 自愈。
    assert.equal(r2.ok, true, '瞬态故障自愈：清零 rejected promise 后重新加载成功');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── ΠΑΝ-67b：respawnRuling 重生裁决 ───

test('ΠΑΝ-67: respawnRuling —— 有限次（3）+ 指数退避（500→1000，封顶 4000）+ 超限拒绝', () => {
  assert.equal(RESPAWN_MAX_ATTEMPTS, 3, '重生预算单源 = 3（有限次，不是无限重启循环）');
  assert.deepEqual(respawnRuling(0), { allow: true, backoffMs: 0 }, '首次尝试零退避');
  assert.deepEqual(respawnRuling(1), { allow: true, backoffMs: 500 }, '第一次失败后退避 500ms');
  assert.deepEqual(respawnRuling(2), { allow: true, backoffMs: 1000 }, '第二次失败后退避 1000ms');
  assert.deepEqual(respawnRuling(3), { allow: false }, '第三次失败后拒绝（预算耗尽 —— 诚实降级 transport 事件）');
  assert.deepEqual(respawnRuling(4), { allow: false }, '超限后持续拒绝');
  assert.deepEqual(respawnRuling(5, 10), { allow: true, backoffMs: 4000 }, '退避封顶 4000ms（不无限翻倍）');
  assert.deepEqual(respawnRuling(-1), { allow: false }, '域外输入 fail-closed');
});

// ─── ΠΑΝ-68：getUiTree 缺省 L2 ───

test('ΠΑΝ-68: getUiTree 缺省 funnel_ceiling=L2（缺省不自铸花钱权）；显式 L3 照常透传', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try { bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { /* 空体 */ }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        status: 'success',
        data: { elements: [], funnel_depth: 'empty', fault: null, captured_at: 0, l3_invoked: false },
        latency_ms: 1,
      }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const adapter = createPhysicalExecution({
      baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 2000, keyPath: '', enableAuth: false,
    });
    // 缺省调用（漏传 ceiling 的新调用方）：授权停在 L2
    const r1 = await adapter.getUiTree();
    assert.equal(r1.ok, true);
    assert.equal(bodies[0]!.funnel_ceiling, 'L2', '缺省 ceiling = L2（旧缺陷：缺省 L3 = D-5 层自铸花钱权）');
    assert.equal(bodies[0]!.timeout_ms, 2000, 'adapter 将实际 HTTP 总预算下发给服务端');
    // 显式要 L3 才花钱（与注意力治理对齐）
    const r2 = await adapter.getUiTree({ funnelCeiling: 'L3' });
    assert.equal(r2.ok, true);
    assert.equal(bodies[1]!.funnel_ceiling, 'L3', '显式 L3 透传（消费方要花钱才花钱）');
  } finally {
    server.close();
  }
});

test('D-G106: getUiTree HTTP 链路保留 tabitem 的 true/false 选中态，未知证据保持缺席', async () => {
  const server: Server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/health') {
      res.end(JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.9.0', execution_features: { ui_tree_source: true },
      }, latency_ms: 1 }));
      return;
    }
    req.resume();
    req.on('end', () => {
      res.end(JSON.stringify({
        status: 'success',
        data: {
          elements: [
            { source: 'L1-tree', role: 'tabitem', name: 'Alpha', selected: true, rect: { x: 0, y: 0, width: 0.2, height: 0.1 } },
            { source: 'L1-tree', role: 'tabitem', name: 'Beta', selected: false, rect: { x: 0.2, y: 0, width: 0.2, height: 0.1 } },
            { source: 'L1-tree', role: 'tabitem', name: 'Gamma', rect: { x: 0.4, y: 0, width: 0.2, height: 0.1 } },
          ],
          funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
        },
        latency_ms: 1,
      }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const adapter = createPhysicalExecution({
      baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 2000, keyPath: '', enableAuth: false,
    });
    const result = await adapter.getUiTree({ source: 'tree', funnelCeiling: 'L1' });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.value.elements.map(e => e.selected), [true, false, undefined]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('D-G186: D7 host 感知翻译保留逐元素 source/state/selected/score', async () => {
  const host = new D7PhysicalHostPort({});
  try {
    const translate = (host as any)._translateTree.bind(host);
    const patches = translate({
      elements: [{
        source: 'L1-tree', role: 'tabitem', name: 'Alpha', state: 'enabled',
        selected: false, score: 0.82,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      }, {
        source: 'L3-vlm', role: 'tabitem', name: 'Beta', state: 'checked',
        selected: true, score: -0.2,
        rect: { x: 0.3, y: 0.1, width: 0.2, height: 0.1 },
      }, {
        source: 'unknown-source', role: 'tabitem', name: 'Gamma', state: 'busy',
        selected: 'false', score: Number.NaN,
        rect: { x: 0.5, y: 0.1, width: 0.2, height: 0.1 },
      }, {
        role: 'tabitem', name: 'Delta', state: null,
        selected: null, score: Number.POSITIVE_INFINITY,
        rect: { x: 0.7, y: 0.1, width: 0.2, height: 0.1 },
      }],
      funnel_depth: 'L2', fault: null, captured_at: 1, l3_invoked: false,
    }, { grid: { cols: 1, rows: 1 }, forceL3: false });
    const [alpha, beta, gamma, delta] = patches[0].elements;
    assert.equal(alpha.source, 'L1-tree', '复合元素保留主源，不得被 funnel depth 改写成 L2-ocr');
    assert.equal(alpha.state, 'enabled');
    assert.equal(alpha.selected, false);
    assert.equal(alpha.score, 0.82);
    assert.equal(beta.source, 'L3-vlm');
    assert.equal(beta.state, 'checked');
    assert.equal(beta.selected, true);
    assert.equal(beta.score, 0, '有限 score 夹域下界');
    assert.equal(gamma.source, 'L2-ocr', '非法逐元素 source 回落到 funnel depth 来源');
    assert.equal('state' in gamma, false, '未知 state 保持缺席');
    assert.equal('selected' in gamma, false, '非布尔 selected 保持缺席');
    assert.equal('score' in gamma, false, '非有限 score 保持缺席');
    assert.equal(delta.source, 'L2-ocr', '缺席逐元素 source 使用 funnel depth 来源');
    assert.equal('state' in delta, false);
    assert.equal('selected' in delta, false);
    assert.equal('score' in delta, false);
  } finally {
    await host.dispose();
  }
});

// ─── 收尾：D7PhysicalHostPort 模块面无泄漏（翻译表 + 裁决导出在册）───

test('ΠΑΝ 面: d7HostPort 导出面 —— translateFailureKind / respawnRuling / RESPAWN_MAX_ATTEMPTS 在册（执法锁）', async () => {
  const host = new D7PhysicalHostPort({});
  try {
    assert.equal(typeof translateFailureKind, 'function');
    assert.equal(typeof respawnRuling, 'function');
    assert.equal(typeof RESPAWN_MAX_ATTEMPTS, 'number');
    assert.equal(host.manager.isRunning, false, '构造不 spawn（懒启动语义保持）');
  } finally {
    await host.dispose();
  }
});
