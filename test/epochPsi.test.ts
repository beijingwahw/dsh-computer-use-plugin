// test/epochPsi.test.ts
// Ψ 纪元（神经纪元）执法册：Ψ-1 脊髓反射下沉 / Ψ-2 起搏器 / Ψ-3 自主神经册 / E7 小脑计时。
// 纪元主题：Ω 铸齐了器官，Ψ 给身体接上神经系统 —— 反射弧下沉到脊髓（settle
// 轮询 1 往返）、心脏装起搏器（transport 死亡自愈）、复位反射交给自主神经
// （手写清单退役）、小脑学会动作节律（潜伏期 EWMA）。本文件逐件执法。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ══════════════════════ Ψ-1 脊髓反射下沉 ══════════════════════

test('Ψ-1: 端点在册 —— Python 路由 + 能力位 + 能力版本 0.6.0', () => {
  const routes = read('python_service/dsh_physical/routes.py');
  assert.ok(routes.includes('@router.post("/wait_stable")'), '路由在册');
  assert.ok(routes.includes('class WaitStableRequest'), '请求模型在册');
  // Φ 纪元（Φ-3）修法：能力版本 0.6.0 → 0.7.0（/v1/action 入伍——动作-证据原子化）
  // 0.9.0：增量采样/深树/L3；0.10.0：跨动作输入保持租约。
  assert.ok(routes.includes('"0.10.0"'), '能力版本 0.10.0（0.6=wait_stable；0.7=action；0.8=Σ；0.9=感知；0.10=输入保持）');
  const auth = read('python_service/dsh_physical/auth.py');
  assert.ok(auth.includes('"/v1/wait_stable": "screenshot"'), '能力位 = screenshot（同感知族，不扩位图）');
  const screen = read('python_service/dsh_physical/screen.py');
  assert.ok(screen.includes('async def wait_stable'), '脊髓自旋方法在册');
  assert.ok(/逐位同构/.test(screen), '与旧 Node 端循环的逐位同构律在册（零回归契约）');
});

test('Ψ-1: 版本门 —— spinalReflexAvailable 的闸门语义（数值段比较 Ω-6 同律）', async () => {
  const { svcVersionAtLeast } = await import('../src/physicalBackend.ts');
  assert.ok(svcVersionAtLeast('0.6.0', '0.6.0'), '等版通过');
  assert.ok(!svcVersionAtLeast('0.5.9', '0.6.0'), '旧版拒绝（诚实回退客户端轮询）');
  assert.ok(svcVersionAtLeast('0.10.0', '0.6.0'), '字典序缺陷不复燃');
  assert.ok(!svcVersionAtLeast(null, '0.6.0'), '版本缺席拒绝');
});

test('Ψ-1: TS 接线 —— adapter 门面 + backend 版本门 + actionVerifier 消费与回退', async () => {
  const adapter = read('src/physicalExecution/adapter.ts');
  assert.ok(adapter.includes("this.call('/wait_stable'"), 'adapter 方法打到端点');
  const backend = read('src/physicalBackend.ts');
  assert.ok(backend.includes('export async function waitStable'), 'backend 门面导出');
  assert.ok(backend.includes('export function spinalReflexAvailable'), '版本门导出');
  const av = read('src/actionVerifier.ts');
  assert.ok(av.includes('backend.spinalReflexAvailable()'), 'settle 环先问脊髓是否在场');
  assert.ok(av.includes('backend.waitStable('), '在场则一次往返完成稳定等待 + 证据帧');
  assert.ok(/catch \{ spinal = null; \}/.test(av), '端点缺席诚实回退客户端循环（零回归律）');
  assert.ok(av.includes('noiseCalibrator.record(spinal.stableDistance'), 'E5 噪声底样本流经脊髓回传不断供');
});

test('Ψ-1: 脊髓行为（python 真执行）—— 静态世界判稳 + 动画世界超时诚实', async () => {
  const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
  const py = resolvePythonBin();
  const dir = mkdtempSync(join(tmpdir(), 'psi1-spinal-'));
  const probe = join(dir, 'spinal.py');
  // 两个子类覆写 _capture_image：环境无关的确定性帧源（不依赖 pyautogui/真屏）。
  //   Constant：恒定横向渐变 ⇒ 相邻帧距离恒 0 ⇒ 首查即稳
  //   Alternating：横/纵渐变交替 ⇒ dHash 距离 64 ⇒ 永不稳 ⇒ 超时诚实
  writeFileSync(probe, [
    'import sys, json, asyncio',
    `sys.path.insert(0, ${JSON.stringify(join(ROOT, 'python_service'))})`,
    'import numpy as np',
    'from PIL import Image',
    'from dsh_physical.config import ScreenshotConfig',
    'from dsh_physical.screen import ScreenCapture',
    '',
    'def ramp(flip):',
    '    row = np.linspace(0, 255, 64, dtype=np.uint8)',
    '    if flip:',
    '        row = row[::-1]',
    '    return Image.fromarray(np.tile(row, (64, 1)))',
    '',
    'class Constant(ScreenCapture):',
    '    def _capture_image(self, region):',
    '        return ramp(False)',
    '',
    'class Alternating(ScreenCapture):',
    '    def __init__(self):',
    '        super().__init__(ScreenshotConfig())',
    '        self.i = 0',
    '    def _capture_image(self, region):',
    '        self.i += 1',
    '        return ramp(self.i % 2 == 0)',
    '',
    'async def main():',
    '    ok = Constant(ScreenshotConfig())',
    // Hosted Windows runners can spend several hundred milliseconds handing
    // the first synthetic capture to the worker pool while coverage is active.
    // Keep a generous full-poll reference while retaining the adaptive probe
    // contract and its observable sub-interval.
    '    r1 = await ok.wait_stable(poll_ms=2000, max_wait_ms=2400, tolerance=1,',
    '                              keep_frame=True, want_region_hash={"x":0.5,"y":0.5,"r":0.2})',
    '    anim = Alternating()',
    '    r2 = await anim.wait_stable(poll_ms=40, max_wait_ms=200, tolerance=1)',
    '    print(json.dumps({"stable": r1["stable"], "dist": r1["stable_distance"],',
    '          "polls": r1["polls"], "elapsed": r1["elapsed_ms"], "frame_id": r1["frame_id"],',
    '          "hashes": bool(r1["dhash"] and r1["phash"] and r1["region_dhash"]),',
    '          "anim_stable": r2["stable"], "anim_polls": r2["polls"], "anim_elapsed": r2["elapsed_ms"]}))',
    'asyncio.run(main())',
  ].join('\n'));
  try {
    const { stdout } = await exec(py, [probe], { timeout: 60_000 });
    const r = JSON.parse(stdout.trim());
    // 静态世界：首查即稳，证据帧三指纹 + 帧环齐备
    assert.equal(r.stable, true, '静态世界判稳');
    assert.equal(r.dist, 0, '稳定距离 = 0');
    assert.ok(r.polls >= 1, '至少一次轮询（首查后仍需取得第二帧）');
    assert.ok(r.elapsed >= 3 && r.elapsed < 2000, '自适应首探测应短于完整 poll 间隔');
    assert.ok(r.frame_id !== null && r.frame_id >= 1, 'keep_frame ⇒ 帧环 id 在场');
    assert.equal(r.hashes, true, '稳定帧同帧携带 dhash/phash/region_dhash（终帧即证据帧）');
    // 动画世界：永不稳 ⇒ 超时诚实（不伪造收敛）
    assert.equal(r.anim_stable, false, '动画世界永不稳 —— 诚实不收敛');
    assert.ok(r.anim_polls >= 2, '超时前多轮轮询');
    assert.ok(r.anim_elapsed >= 150, '耗时逼近 max_wait（200ms 预算被诚实耗尽）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ══════════════════════ Ψ-2 起搏器 ══════════════════════

type Wire<T> = { ok: true; value: T } | { ok: false; error: { kind: string; detail: string; delivery?: 'not_sent' } };

function fakeDeps(probeAlive: boolean, reviveOk: boolean) {
  const calls = { probe: 0, revive: 0 };
  return {
    calls,
    deps: {
      probe: async () => { calls.probe += 1; return probeAlive; },
      revive: async () => { calls.revive += 1; return reviveOk; },
    },
  };
}

test('Ψ-2: 判决矩阵 —— transport 死亡复活重试；业务失败/超时/活体直通', async () => {
  const { pacemaker, resetPacemaker, isTransportDeath } = await import('../src/pacemaker.ts');
  resetPacemaker();
  assert.ok(isTransportDeath('transport_error', 'not_sent'), '只有连接前明确未送达才可重试');
  assert.ok(!isTransportDeath('transport_error'), '广义 transport_error 不证明动作未执行');
  assert.ok(!isTransportDeath('client_timeout'), 'timeout 歧义（动作可能已发生）不入死亡族');
  assert.ok(!isTransportDeath('invalid_args'), '业务失败不入死亡族');

  // ① transport 死亡 → 探活 → 复活 → 单次重试成功
  let n = 0;
  const { calls, deps } = fakeDeps(false, true);
  pacemaker.wire(deps);
  const r1 = await pacemaker.execute(async (): Promise<Wire<number>> => {
    n += 1;
    return n === 1
      ? { ok: false, error: { kind: 'transport_error', detail: 'ECONNREFUSED', delivery: 'not_sent' } }
      : { ok: true, value: 42 };
  });
  assert.deepEqual(r1, { ok: true, value: 42 }, '复活后重试成功');
  assert.equal(n, 2, '指令恰好重放一次（单次律）');
  assert.equal(calls.probe, 1, '探活一次');
  assert.equal(calls.revive, 1, '复活一次');
  assert.equal(pacemaker.stats().revives, 1, '复活计数入账');

  // ② 业务失败：不探活、不复活、直通
  resetPacemaker();
  const d2 = fakeDeps(false, true);
  pacemaker.wire(d2.deps);
  const r2 = await pacemaker.execute(async (): Promise<Wire<number>> =>
    ({ ok: false, error: { kind: 'invalid_args', detail: 'bad' } }));
  assert.equal(r2.ok, false, '业务失败如实上抛');
  assert.equal(d2.calls.probe, 0, '不动尸体（不探活）');
  assert.equal(d2.calls.revive, 0, '不复活');

  // ③ timeout：永不自动重试（双击代价由人类支付）
  resetPacemaker();
  const d3 = fakeDeps(false, true);
  pacemaker.wire(d3.deps);
  let calls3 = 0;
  const r3 = await pacemaker.execute(async (): Promise<Wire<number>> => {
    calls3 += 1;
    return { ok: false, error: { kind: 'client_timeout', detail: 'late' } };
  });
  assert.equal(r3.ok, false, 'timeout 失败如实上抛');
  assert.equal(calls3, 1, '歧义失败零重试');
  assert.equal(d3.calls.revive, 0, '不复活');

  // ④ 探活存活：传输层瞬态 —— 不动尸体
  resetPacemaker();
  const d4 = fakeDeps(true, true);
  pacemaker.wire(d4.deps);
  const r4 = await pacemaker.execute(async (): Promise<Wire<number>> =>
    ({ ok: false, error: { kind: 'transport_error', detail: 'reset' } }));
  assert.equal(r4.ok, false, '瞬态失败如实上抛');
  assert.equal(d4.calls.revive, 0, '活体不除颤');

  // ⑤ 复活失败：临床死亡如实上报
  resetPacemaker();
  const d5 = fakeDeps(false, false);
  pacemaker.wire(d5.deps);
  const r5 = await pacemaker.execute(async (): Promise<Wire<number>> =>
    ({ ok: false, error: { kind: 'transport_error', detail: 'connection refused', delivery: 'not_sent' } }));
  assert.equal(r5.ok, false, '复活失败不伪造成功');
  assert.equal(pacemaker.stats().lastVerdict, 'revive-failed', '判决留痕');

  // ⑥ 抗风暴：冷却窗内的第二次死亡不再除颤
  resetPacemaker();
  const d6 = fakeDeps(false, true);
  pacemaker.wire(d6.deps);
  let n6 = 0;
  const call6 = async (): Promise<Wire<number>> => {
    n6 += 1;
    return { ok: false, error: { kind: 'transport_error', detail: 'connection refused', delivery: 'not_sent' } };
  };
  await pacemaker.execute(call6); // 第一次：复活（重试仍失败）
  assert.equal(pacemaker.stats().lastVerdict, 'revived-retry-failed(transport_error)', '重试失败如实留痕');
  const before = pacemaker.stats().revives;
  await pacemaker.execute(call6); // 第二次（冷却窗内）：直通
  assert.equal(pacemaker.stats().revives, before, '冷却窗内不重复除颤');
  assert.equal(pacemaker.stats().lastVerdict, 'cooldown', '冷却判决留痕');
  assert.ok(n6 >= 3 && n6 <= 4, `重试次数受单次律约束（实得 ${n6}）`);
});

test('Ψ-2: 接线执法 —— live() 通道贯穿全部门面 + 探活/复活通道在册', () => {
  const backend = read('src/physicalBackend.ts');
  assert.ok(backend.includes('pacemaker.execute(attempt, { replaySafe: !input })'), '门面调用经起搏器');
  assert.ok(backend.includes('async function live<'), 'live 通道在册');
  assert.ok(backend.includes("probe: async () => {"), '探活通道在册');
  assert.ok(backend.includes('revive: async () => {'), '复活通道在册');
  // 直连门面不再绕过起搏器（旧式 unwrap(await a.xxx) 全面退役）
  assert.ok(!/const a = await adapter\(\);/.test(backend), '旧直连形态退役');
});

test('Ψ-2: 半集成 —— 物理写入在服务重启后不自动重放', async () => {
  const backend = await import('../src/physicalBackend.ts');
  backend._reset_forTests();
  const anyBackend = backend as any;
  let clicks = 0;
  const fakeAdapter = {
    async clickMouse(): Promise<Wire<{ pixel: { x: number; y: number } }>> {
      clicks += 1;
      return clicks === 1
        ? { ok: false, error: { kind: 'transport_error', detail: 'ECONNREFUSED :8421', delivery: 'not_sent' } }
        : { ok: true, value: { pixel: { x: 640, y: 480 } } };
    },
  };
  const { calls, deps } = fakeDeps(false, true);
  backend._installBodyForTests(fakeAdapter as any, 'http://127.0.0.1:65530/v1', deps);
  // clickMouse 门面：第一次 transport 死亡 → 探活（伪死）→ 复活，旧写入不再重放
  await assert.rejects(() => backend.clickMouse(0.5, 0.5, 'left', true), /observation required/);
  assert.equal(clicks, 1, '旧物理写入没有自动重放');
  assert.equal(calls.probe, 1, '探活一次');
  assert.equal(calls.revive, 1, '复活一次');
  assert.equal(backend.pacemakerStats().revives, 1, '节律审计面入账');
  // 活体瞬态：探活存活 ⇒ 失败如实上抛（门面 throw）
  backend._reset_forTests();
  let clicks2 = 0;
  const fakeAdapter2 = {
    async typeText(): Promise<Wire<{ typed_chars: number }>> {
      clicks2 += 1;
      return { ok: false, error: { kind: 'transport_error', detail: 'ECONNRESET' } };
    },
  };
  const d2 = fakeDeps(true, true);
  backend._installBodyForTests(fakeAdapter2 as any, 'http://127.0.0.1:65530/v1', d2.deps);
  await assert.rejects(() => backend.typeText('hi'), /transport_error/, '活体瞬态失败如实上抛');
  assert.equal(clicks2, 1, '活体不重试');
  backend._reset_forTests();
});

test('Ψ-2: 只读观察在服务重启后仍可重试一次', async () => {
  const backend = await import('../src/physicalBackend.ts');
  backend._reset_forTests();
  const anyBackend = backend as any;
  let reads = 0;
  const fakeAdapter = {
    async getCursor(): Promise<Wire<{ x: number; y: number }>> {
      reads += 1;
      return reads === 1
        ? { ok: false, error: { kind: 'transport_error', detail: 'ECONNREFUSED', delivery: 'not_sent' } }
        : { ok: true, value: { x: 1, y: 2 } };
    },
  };
  const { deps } = fakeDeps(false, true);
  backend._installBodyForTests(fakeAdapter as any, 'http://127.0.0.1:65530/v1', deps);
  const result = await backend.getCursor();
  assert.deepEqual(result, { x: 1, y: 2 });
  assert.equal(reads, 2, 'read-only observation may retry once');
  backend._reset_forTests();
});

// ══════════════════════ Ψ-3 自主神经册 ══════════════════════

const FULL_ROSTER = [
  'swarm', 'telemetry', 'context-manager', 'ui-memory', 'probe-memory', 'journal',
  'popup-sense', 'diff-persistence', 'noise-calibrator', 'skill-library',
  'failure-memory', 'sub-agent-coordinator', 'quantum-sense',
  'focus-tracker', 'oscillation-tracker', 'motor-timing',
];

test('Ψ-3: 点名册 —— 全部器官在出生地自注册；次序与旧手写清单对齐', async () => {
  // 引入即注册（模块加载副作用 = 自主神经反射的挂载点）
  await import('../src/swarm.ts');
  await import('../src/telemetry.ts');
  await import('../src/contextManager.ts');
  await import('../src/uiMemory.ts');
  await import('../src/probeMemory.ts');
  await import('../src/journal.ts');
  await import('../src/guards/index.ts');
  await import('../src/visualDiff.ts');
  await import('../src/noiseCalibrator.ts');
  await import('../src/skillLibrary.ts');
  await import('../src/failureMemory.ts');
  await import('../src/subAgent.ts');
  await import('../src/quantumSense.ts');
  await import('../src/focusTracker.ts');
  await import('../src/oscillationTracker.ts');
  await import('../src/motorTiming.ts');
  const { autonomicRoster } = await import('../src/autonomic.ts');
  const roster = autonomicRoster();
  for (const id of FULL_ROSTER) {
    assert.ok(roster.includes(id), `点名册含 ${id}`);
  }
  const idx = FULL_ROSTER.map(id => roster.indexOf(id));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b), '复位次序 = order 稳定序（与旧手写清单同律）');
});

test('Ψ-3: 反射行为 —— 复位执行 + 单器官失败隔离 + 同 id 替换', async () => {
  const { registerAutonomic, runAutonomicReset } = await import('../src/autonomic.ts');
  // 不清空真身点名册（前律注册的器官照常复位）；伪器官用本律专属 id
  const state = { a: 0, b: 0 };
  registerAutonomic({ id: 'psi-organ-a', reset: () => { state.a += 1; } });
  registerAutonomic({ id: 'psi-organ-b', order: -1, reset: () => { state.b += 1; } });
  registerAutonomic({ id: 'psi-organ-a', reset: () => { state.a += 10; } }); // 同 id 替换（不累积）
  registerAutonomic({ id: 'psi-organ-throw', order: 5, reset: () => { throw new Error('kaboom'); } });
  const report = runAutonomicReset();
  assert.ok(report.reset.includes('psi-organ-b'), 'order=-1 的器官复位');
  assert.ok(report.reset.includes('psi-organ-a'), '替换后的器官复位');
  assert.ok(report.reset.indexOf('psi-organ-b') < report.reset.indexOf('psi-organ-a'), '复位次序 = order 稳定序');
  assert.equal(state.a, 10, '替换后的反射生效（旧反射不执行）');
  assert.equal(state.b, 1, 'order=-1 先于无序号器官');
  assert.equal(report.failed.length, 1, '单器官失败如实上报');
  assert.equal(report.failed[0].id, 'psi-organ-throw', '失败器官点名');
  // 治愈后同 id 替换 ⇒ 全链恢复零失败（替换律的另一面）
  registerAutonomic({ id: 'psi-organ-throw', reset: () => { /* healed */ } });
  const again = runAutonomicReset();
  assert.equal(again.failed.length, 0, '治愈器官替换后全链零失败');
});

test('Ψ-3: 卸载链收口 —— 自主神经册统一点名（审计清单并存）；漏册债（focusTracker/oscillationTracker）清偿', () => {
  // 融合裁定（Ψ-3 × 本地卸载架构）：远程线以「删除手写清单」达成收口；本地线
  // 文档化地保留 runUnloadAction 显式审计清单与自主神经册**并存**（src/index.ts
  // 殿后注释：远程/基线器官走审计清单，本地新器官走注册表，重叠器官复位幂等、
  // 双清无害）。核心律不变 —— 统一点名在册 + 全部器官（含 telemetry/quantum/
  // swarm）在出生地自注册 + save 先于一切 reset + 两笔漏册债清偿。故将远程
  // 「手写清单退役」的 incidental 钉改钉为「器官入册 + 审计清单并存」的本地律。
  const idx = read('src/index.ts');
  assert.ok(idx.includes('runAutonomicReset()'), '卸载序经自主神经册统一点名');
  assert.ok(idx.includes('runUnloadAction('), '显式审计清单并存（本地卸载架构：基线器官走清单）');
  // 三器官在出生地自注册入册（收口的真身 —— 统一点名覆盖它们，非孤儿）
  assert.ok(read('src/telemetry.ts').includes("registerAutonomic({ id: 'telemetry'"), 'telemetry 入自主神经册');
  assert.ok(read('src/quantumSense.ts').includes("registerAutonomic({ id: 'quantum-sense'"), 'quantum 入自主神经册');
  assert.ok(read('src/swarm.ts').includes("registerAutonomic({ id: 'swarm'"), 'swarm 入自主神经册');
  assert.ok(idx.includes('skillLibrary.save();'), '持久化义务仍在脑端生命周期序（save 先于一切 reset）');
  const focus = read('src/focusTracker.ts');
  assert.ok(focus.includes("registerAutonomic({ id: 'focus-tracker'"), '敏感焦点复位入册（旧清单漏册债）');
  const osc = read('src/oscillationTracker.ts');
  assert.ok(osc.includes("registerAutonomic({ id: 'oscillation-tracker'"), '振荡观测环复位入册（旧清单漏册债）');
});

test('Ψ-3: 真身点名不炸 —— 引入全部器官模块后全链复位零异常', async () => {
  // （上一测试文件内模块已引入；此处执行真身复位 —— 单器官 throw 不打断全链）
  const { runAutonomicReset } = await import('../src/autonomic.ts');
  const report = runAutonomicReset();
  assert.equal(report.failed.length, 0, `真身器官全部复位成功（实得失败：${JSON.stringify(report.failed)}）`);
  assert.ok(report.reset.length >= FULL_ROSTER.length, `点名数 ≥ ${FULL_ROSTER.length}`);
});

// ══════════════════════ E7 小脑计时 ══════════════════════

test('E7: 节律律 —— 冷启动字面量 / EWMA 首查 / 钳幅 / 工具族隔离 / 坏样本', async () => {
  const { motorTiming, resetMotorTiming } = await import('../src/motorTiming.ts');
  resetMotorTiming();
  assert.equal(motorTiming.suggestPollMs('click'), 150, '冷启动 = 旧字面量 150ms（启动期零回归）');
  assert.equal(motorTiming.suggestPollMs(), 150, '无工具键冷启动同律');
  // 慢环境：click 判稳 5×400ms ⇒ 首查 round(400×0.6)=240
  for (let i = 0; i < 5; i++) motorTiming.observe('click', 400);
  assert.equal(motorTiming.suggestPollMs('click'), 240, '首查于 p60 时刻之前');
  // 工具族隔离：scroll 学到 600ms（×0.6=360，不撞上钳 400）后，click 的节律不被带偏
  for (let i = 0; i < 5; i++) motorTiming.observe('scroll', 600);
  assert.equal(motorTiming.suggestPollMs('click'), 240, '他族观测不污染本族节律');
  assert.equal(motorTiming.suggestPollMs('scroll'), 360, '本族节律主导');
  // 钳幅：极慢环境封顶 400；极快环境保底 50
  resetMotorTiming();
  for (let i = 0; i < 5; i++) motorTiming.observe('drag', 2000);
  assert.equal(motorTiming.suggestPollMs('drag'), 400, '上钳 400ms');
  resetMotorTiming();
  for (let i = 0; i < 5; i++) motorTiming.observe('drag', 10);
  assert.equal(motorTiming.suggestPollMs('drag'), 50, '下钳 50ms');
  // 坏样本不毒化 + reset 归零
  resetMotorTiming();
  motorTiming.observe('click', NaN);
  motorTiming.observe('click', -5);
  assert.equal(motorTiming.suggestPollMs('click'), 150, '坏样本不入账（仍冷启动）');
  assert.equal(motorTiming.stats().global.n, 0, '样本计数为零');
  resetMotorTiming();
  assert.deepEqual(motorTiming.stats(), { global: { ewma: 0, n: 0 }, tools: {} }, 'reset 归零');
});

test('E7: 接线执法 —— settle 环消费节律；三动作工具携带族键', () => {
  const av = read('src/actionVerifier.ts');
  assert.ok(av.includes('motorTiming.suggestPollMs(opts.tool)'), '首查间隔由小脑节律供给');
  assert.ok(av.includes('motorTiming.observe(opts.tool,'), '判稳耗时回喂节律（含脊髓与回退双路径）');
  assert.ok(read('src/tools/clickMouse.ts').includes("tool: 'click'"), 'click 携带族键');
  assert.ok(read('src/tools/typeText.ts').includes("tool: 'type'"), 'type 携带族键');
  assert.ok(read('src/tools/dragMouse.ts').includes("tool: 'drag'"), 'drag 携带族键');
});

// ══════════════════════ 器官册扩编 ══════════════════════

test('Ψ: 器官册扩编 44 → 48（Φ 纪元后账面 51）—— 四件新器官入册且自检健康', async () => {
  const { ORGAN_CENSUS, organCensus } = await import('../src/organCensus.ts');
  await import('../src/autonomic.ts'); // autonomic-registry 的 selfCheck 消费点名册
  assert.equal(ORGAN_CENSUS.length, 60, '56 件（Ψ 四件 + Φ 三件 + ΑΚΜΗ 三件 + ΠΑΛΙΓΓΕΝΕΣΙΑ hier-selfmodel+dream-engine 扩编）');
  const ids = ORGAN_CENSUS.map(o => o.id);
  for (const id of ['spinal-reflex', 'pacemaker', 'autonomic-registry', 'motor-timing']) {
    assert.ok(ids.includes(id), `新器官 ${id} 入册`);
  }
  const snap = organCensus();
  assert.equal(snap.total, 60, 'census 总数（ΠΑΛΙΓΓΕΝΕΣΙΑ 纪元扩编后）');
  assert.ok(!snap.degraded.includes('autonomic-registry'), '自主神经册自检健康（点名册非空且无重复）');
});
