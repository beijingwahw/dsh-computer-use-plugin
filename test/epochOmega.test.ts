// test/epochOmega.test.ts
// Ω 纪元（智人纪元）执法：全链路八件 —— 清账五债 + 器官六件。
// 纪元主题：深读全链路（研究报告）之后，对每一层做一次「草履虫 → 智人」的
// 进化手术；本文件逐件执法。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const exec = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// ── 测试骨架（epochY6 同款）：fakeCtx + rc.6 形状驱动 ──

interface RegisteredHandler {
  event: string;
  handler: (exec: any, result: any, next: () => Promise<any>) => Promise<any>;
}

function fakeCtx() {
  const handlers: RegisteredHandler[] = [];
  return {
    handlers,
    on(event: string, handler: any) { handlers.push({ event, handler }); return () => {}; },
  } as any;
}

function execShape(name: string, args: unknown, sessionId: string): any {
  return { name, arguments: args, agent: { id: sessionId }, token: {}, rootCallId: 'c1' };
}

const FAILED_RESULT = { isError: false, value: '{\n  "status": "FAILED",\n  "state_anchor": {}\n}' };
const OK_RESULT = { isError: false, value: '{\n  "status": "SUCCESS",\n  "state_anchor": {}\n}' };

async function drivePre(ctx: any, e: any): Promise<any> {
  const h = ctx.handlers.find((r: RegisteredHandler) => r.event === 'tools/pre-execute')!;
  return h.handler(e, async () => ({ kind: 'accept' }));
}

async function drivePost(ctx: any, e: any, result: any): Promise<any> {
  const h = ctx.handlers.find((r: RegisteredHandler) => r.event === 'tools/post-execute')!;
  return h.handler(e, result, async () => result);
}

// ─── Ω-0 清账：审计词表单源化 ───

test('Ω-0: auditGuard 词表单源 —— "pin" 命中风险标注（旧内联 CSV 缺 pin，与闸门漂移）', async () => {
  const { registerAuditGuard } = await import('../src/guards/auditGuard.ts');
  const { DEFAULT_RISK_PATTERNS } = await import('../src/riskGate.ts');
  assert.ok(DEFAULT_RISK_PATTERNS.includes('pin'), '前提：官方词表含 pin');
  const src = readFileSync(new URL('../src/guards/auditGuard.ts', import.meta.url), 'utf8');
  assert.ok(!/matchesRiskPatterns\(text, '/.test(src), '内联 CSV 已根除（单源 law）');

  const ctx = fakeCtx();
  registerAuditGuard(ctx);
  const captured: string[] = [];
  const origWarn = console.warn;
  console.warn = (...a: any[]) => {
    captured.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  };
  try {
    const h = ctx.handlers.find((r: RegisteredHandler) => r.event === 'tools/pre-execute')!;
    const out = await h.handler(execShape('type_text', { text: 'my pin code' }, 's1'), async () => ({ kind: 'accept' }));
    assert.equal(out.kind, 'accept', '审计恒放行');
    assert.ok(captured.some(line => line.includes('[risk: credential-like')), 'pin 触发风险标注（与闸门同源）');
    assert.ok(captured.some(line => line.includes('[REDACTED]')), 'text 已脱敏');
  } finally {
    console.warn = origWarn;
  }
});

test('Ω-0: python __main__ 补 main() —— console script 不再 import 即炸', () => {
  const src = readFileSync(join(ROOT, 'python_service', 'dsh_physical', '__main__.py'), 'utf8');
  assert.ok(/def main\(\)/.test(src), 'main() 落点在册');
  const pyproject = readFileSync(join(ROOT, 'python_service', 'pyproject.toml'), 'utf8');
  assert.ok(pyproject.includes('uiautomation'), 'Windows L1 依赖已声明（hit_test 的躯体）');
});

// ─── Ω-1 感知层·macOS 环境塑形（DarwinAdapter）───

test('Ω-1: DarwinAdapter —— 能力申报 + AppleScript 转义 + 几何快照 + set_contrast 诚实缺席', async () => {
  const { DarwinAdapter } = await import('../src/environmentShaper.ts');
  const calls: Array<[string, string[]]> = [];
  const deps = {
    probe: (cmd: string) => cmd === 'osascript',
    exec: async (cmd: string, args: string[]) => {
      calls.push([cmd, args]);
      return { stdout: 'Safari||Wiki — Notes' };
    },
  };
  const adapter = new DarwinAdapter(deps);

  // 能力：四窗口动作在册，set_contrast 诚实缺席（无官方 AppleScript 面）
  const caps = await adapter.capabilities();
  assert.equal(adapter.platform, 'darwin');
  assert.ok(caps.has('raise_window') && caps.has('maximize_window') && caps.has('move_window') && caps.has('set_zoom'));
  assert.ok(!caps.has('set_contrast'), 'set_contrast 诚实缺席');

  // raise：matchedTitle 取窗口名（focus_handoff 取证源），注入面闭合（引号转义）
  const recipe = await adapter.apply({ kind: 'raise_window', titleHint: 'Say "hi"\\' });
  assert.equal(recipe.matchedTitle, 'Wiki — Notes');
  assert.equal(calls[0][0], 'osascript');
  assert.ok(calls[0][1][1].includes('if name of w contains "Say \\"hi\\"\\\\" then'), '反斜杠先于引号转义（window.py 同律）');

  // set_contrast 防御分支：抵达即诚实拒绝
  await assert.rejects(() => adapter.apply({ kind: 'set_contrast' }), /not supported on darwin/);
});

test('Ω-1: DarwinAdapter.getWindowGeometry —— "x,y,w,h" 解析 + 未命中 null', async () => {
  const { DarwinAdapter } = await import('../src/environmentShaper.ts');
  let stdout = '10,20,300,400';
  const adapter = new DarwinAdapter({
    probe: () => true,
    exec: async () => ({ stdout }),
  });
  assert.deepEqual(await adapter.getWindowGeometry('any'), { x: 10, y: 20, width: 300, height: 400, maximized: false });
  stdout = '';
  assert.equal(await adapter.getWindowGeometry('any'), null, '空输出（未命中窗口）⇒ null');
});

// ─── Ω-2 感知层·动作锚定变化定位 ───

test('Ω-2: localizeChange —— 面积降序 top-3 + 中心 + 距动作点距离（因果语义）', async () => {
  const { localizeChange } = await import('../src/actionVerifier.ts');
  const regions = [
    { x: 0.0, y: 0.0, width: 0.10, height: 0.10 }, // 0.01
    { x: 0.5, y: 0.5, width: 0.30, height: 0.30 }, // 0.09 —— 最大
    { x: 0.8, y: 0.8, width: 0.15, height: 0.15 }, // 0.0225
    { x: 0.9, y: 0.9, width: 0.05, height: 0.05 }, // 挤出 top-3
    { x: 0.2, y: 0.2, width: 0.20, height: 0.20 }, // 0.04
  ];
  const out = localizeChange(regions, { x: 0.5, y: 0.5 });
  assert.equal(out.length, 3, 'top-3 预算');
  assert.deepEqual(out[0].rect, { x: 0.5, y: 0.5, width: 0.3, height: 0.3 }, '面积降序');
  assert.deepEqual(out[0].center, { x: 0.65, y: 0.65 });
  assert.equal(out[0].distance, Math.round(Math.hypot(0.15, 0.15) * 1000) / 1000, '距动作点欧氏距离');
  assert.ok(out.every(r => typeof r.distance === 'number'), '有焦点 ⇒ 距离恒在');
  const noFocus = localizeChange(regions, null);
  assert.ok(noFocus.every(r => r.distance === null), '无焦点 ⇒ 距离诚实 null');
});

test('Ω-2: settleAndVerify 接线 —— frameDiff 旁路 + 前帧恒入环（源码执法点）', () => {
  const av = readFileSync(new URL('../src/actionVerifier.ts', import.meta.url), 'utf8');
  assert.ok(av.includes('backend.frameDiff({ frameA: before.frameId'), '差分定位接线在场');
  assert.ok(av.includes('keepFrame: true'), '前帧恒入环（定位不再仅限 expected_effect）');
  // 锚点浮出：三动作工具的 effect 都携带 where + oscillation
  for (const f of ['clickMouse.ts', 'typeText.ts', 'dragMouse.ts']) {
    const src = readFileSync(new URL(`../src/tools/${f}`, import.meta.url), 'utf8');
    assert.ok(src.includes('where: effect.changedRegions'), `${f}: where 字段浮出`);
    assert.ok(src.includes('oscillation: effect.oscillation'), `${f}: 振荡死数据激活`);
  }
  const click = readFileSync(new URL('../src/tools/clickMouse.ts', import.meta.url), 'utf8');
  assert.ok(click.includes('OSCILLATION DETECTED'), '振荡告警进入 next_step 阶梯');
});

// ─── Ω-3 决策层·递进冷却熔断 ───

test('Ω-3: nextCooldownRounds —— 1→2→4→8 封顶（纯函数）', async () => {
  const { nextCooldownRounds } = await import('../src/guards/circuitBreakerGuard.ts');
  assert.equal(nextCooldownRounds(1), 1);
  assert.equal(nextCooldownRounds(2), 2);
  assert.equal(nextCooldownRounds(3), 4);
  assert.equal(nextCooldownRounds(4), 8);
  assert.equal(nextCooldownRounds(9), 8, '封顶 8');
  assert.equal(nextCooldownRounds(0), 1, '防御：0 视作首次');
});

test('Ω-3: 递进冷却行为 —— 熔断后追加冷静轮；成功归零阶梯', async () => {
  // 融合注（Ω-3 × ΝΩ-7）：本地原测试钉的是「拦截轮」协议（熔断后 deny/COOLDOWN
  // → accept）；远程 ΝΩ-7 半开探针制以「探针位 accept → 拦截位 deny/cooldown」
  // 交替承接同一立法意图（强制冷静 + 还给机会 + 蛮干代价递进），且有 ΝΩ-7/
  // ΠΑΝ-76 多组测试钉死探针协议 —— 取探针制为体，Ω-3 阶梯放大探针预算
  // （probeBudget = 6 × nextCooldownRounds(k)，trip 时刻快照）为用。本测试按融合
  // 协议重写：首熔预算 6 → 6 败探针耗尽兜底解除 → 立即再熔 trip #2 预算 12 →
  // 4 胜探针 S⁻ 提前解除（成功归零阶梯）→ 再熔回到 trip #1 无后缀。
  const { registerCircuitBreakerGuard } = await import('../src/guards/circuitBreakerGuard.ts');
  const { RecoveryEfficacy } = await import('../src/recoveryEfficacy.ts');
  const { journal } = await import('../src/journal.ts');
  journal.reset();
  const ctx = fakeCtx();
  registerCircuitBreakerGuard(ctx, 3, new RecoveryEfficacy());

  const call = () => execShape('click_mouse', { x: 0.4, y: 0.4 }, 'omega');
  const fail = async () => {
    const pre = await drivePre(ctx, call());
    assert.equal(pre.kind, 'accept', '探针位/常态放行');
    await drivePost(ctx, call(), FAILED_RESULT);
  };
  const ok = async () => {
    const pre = await drivePre(ctx, call());
    assert.equal(pre.kind, 'accept', '探针位放行');
    await drivePost(ctx, call(), OK_RESULT);
  };
  const cooldownDeny = async () => {
    const pre = await drivePre(ctx, call());
    assert.equal(pre.kind, 'deny');
    assert.match(String(pre.reason), /Circuit Breaker cooldown/);
  };

  // 3 连败（阈值 3）→ 第 1 次熔断（tripStreak=1 ⇒ 探针预算 6×1=6，无递进后缀）
  for (let i = 0; i < 3; i++) await fail();
  const trip = await drivePre(ctx, call());
  assert.equal(trip.kind, 'deny');
  assert.match(String(trip.reason), /Circuit Breaker triggered/);
  assert.ok(!String(trip.reason).includes('trip #'), '首熔无递进后缀');

  // 冷静期半开探针制：探针位与拦截位交替。6 个失败探针耗尽预算 ⇒ 兜底解除
  //（还给机会，非永久锁死）；解除后 CUSUM 上行臂越线 ⇒ 立即再熔 trip #2，
  // 探针预算快照放大至 6×2=12（蛮干代价递进 —— Ω-3 立法意图的融合兑现）
  for (let i = 0; i < 6; i++) {
    if (i > 0) await cooldownDeny();
    await fail();
  }
  const trip2 = await drivePre(ctx, call());
  assert.equal(trip2.kind, 'deny', '预算耗尽解除后蛮干立即再熔');
  assert.match(String(trip2.reason), /trip #2: probe budget extended to 12/);

  // 4 个成功探针 ⇒ S⁻ ≤ -2 提前解除（真康复快解除）；任一成功归零阶梯
  for (let i = 0; i < 4; i++) {
    if (i > 0) await cooldownDeny();
    await ok();
  }
  // 已解除：再 3 败触发的是 trip #1（成功已归零 —— 无 trip # 字样）
  for (let i = 0; i < 3; i++) await fail();
  const trip3 = await drivePre(ctx, call());
  assert.equal(trip3.kind, 'deny');
  assert.match(String(trip3.reason), /Circuit Breaker triggered/);
  assert.ok(!String(trip3.reason).includes('trip #'), '成功已归零冷却阶梯');
  journal.reset();
});

// ─── Ω-4 传输层·幂等读单次重试 ───

test('Ω-4: microFetch —— transport_error 重试一次；timeout/业务失败永不重试', async () => {
  const { microFetch } = await import('../src/physicalExecution/httpClient.ts');
  const realFetch = (globalThis as any).fetch;
  const okBody = { status: 'success', data: { v: 1 }, latency_ms: 1 };
  const fakeResp = () => ({
    ok: true, status: 200, statusText: 'OK',
    json: async () => okBody, text: async () => JSON.stringify(okBody),
  });
  try {
    // 瞬断 → 重试成功（两次调用）
    let n = 0;
    (globalThis as any).fetch = async () => {
      n++;
      if (n === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      return fakeResp();
    };
    const r1 = await microFetch({ baseUrl: 'http://127.0.0.1:9/v1', defaultTimeoutMs: 500 }, '/cursor', { method: 'GET', retries: 1 });
    assert.equal(n, 2, 'transport_error 重试一次');
    assert.ok(r1.ok && r1.response.status === 'success');

    // 超时（client_timeout）→ 不重试
    let m = 0;
    (globalThis as any).fetch = async () => {
      m++;
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    };
    const r2 = await microFetch({ baseUrl: 'http://127.0.0.1:9/v1', defaultTimeoutMs: 500 }, '/cursor', { method: 'GET', retries: 1 });
    assert.equal(m, 1, '超时永不重试');
    assert.ok(!r2.ok && r2.error.kind === 'client_timeout');

    // 非 200（transport_error 同族 —— 服务恒 200 契约下 5xx = 代理/中间层瞬态）：
    // 幂等读同样重试一次（安全：纯读无副作用）
    let k = 0;
    (globalThis as any).fetch = async () => {
      k++;
      return { ok: false, status: 500, statusText: 'ISE', text: async () => 'boom' };
    };
    const r3 = await microFetch({ baseUrl: 'http://127.0.0.1:9/v1', defaultTimeoutMs: 500 }, '/cursor', { method: 'GET', retries: 1 });
    assert.equal(k, 2, 'HTTP 5xx（transport 同族）幂等读重试一次');
    assert.ok(!r3.ok);
  } finally {
    (globalThis as any).fetch = realFetch;
  }
});

// ─── Ω-5 感知层·批量 UIA 点查询 ───

test('Ω-5: 批量端点在册（Python 路由 + 能力位 + TS 接线 + 回退律）', () => {
  const routes = readFileSync(join(ROOT, 'python_service', 'dsh_physical', 'routes.py'), 'utf8');
  assert.ok(routes.includes('"/hit_test_batch"'), '路由在册');
  // Ψ 纪元（Ψ-1）修法：能力版本随端点面扩编升至 0.6.0（/v1/wait_stable 入伍）；
  // Φ 纪元（Φ-3）再修：0.7.0（/v1/action 入伍）。收养闸门语义不变 ——
  // Σ 纪元（Σ-1/Σ-2）再修：0.8.0（type/drag 入伍 + 双区域通道）。
  // 0.9.0：增量采样/L1 深树/L3 泛化；0.10.0：跨动作输入保持租约。
  assert.ok(routes.includes('"0.10.0"'), '能力版本 0.10.0（输入保持租约）');
  const auth = readFileSync(join(ROOT, 'python_service', 'dsh_physical', 'auth.py'), 'utf8');
  assert.ok(auth.includes('"/v1/hit_test_batch": "ui_tree"'), '能力位 = ui_tree（同感知族）');
  const probe = readFileSync(new URL('../src/interactivityProbe.ts', import.meta.url), 'utf8');
  assert.ok(probe.includes('backend.hitTestBatch'), '探针第一遍批量接线');
  assert.ok(/回退逐点/.test(probe), '版本偏斜回退律在册');
  const backend = readFileSync(new URL('../src/physicalBackend.ts', import.meta.url), 'utf8');
  assert.ok(backend.includes('export async function hitTestBatch'), 'backend 门面导出');
});

test('Ω-5: hit_test_batch 行为 —— 逐点回执 + 单点失败不弃批（python 真执行）', async () => {
  // 与 screenshotHandle 测试同前提：测试环境有 python（resolvePythonBin 同律）
  const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
  const py = resolvePythonBin();
  const code = [
    'import sys, json',
    `sys.path.insert(0, ${JSON.stringify(join(ROOT, 'python_service'))})`,
    'from dsh_physical.hit_test import hit_test_batch',
    'print(json.dumps(hit_test_batch([(10, 20), (30, 40), (-1, 0)])))',
  ].join('; ');
  const { stdout } = await exec(py, ['-c', code], { timeout: 30_000 });
  const results = JSON.parse(stdout.trim());
  assert.equal(results.length, 3, '批量长度守恒');
  for (const [i, r] of results.entries()) {
    assert.ok(typeof r.available === 'boolean' || typeof r.classification === 'string', `点 ${i} 有判决`);
    assert.ok(r.pixel, `点 ${i} 像素回执随行`);
  }
  // uiautomation 缺席环境（CI/无显示）⇒ 逐点 unavailable 而非抛错 —— 单点失败不弃批
  if (results.every((r: any) => r.classification === 'unavailable')) {
    assert.ok(results.every((r: any) => typeof r.reason === 'string'), '缺席原因如实');
  }
});

// ─── Ω-6 传输层·版本数值比较 ───

test('Ω-6: svcVersionAtLeast —— 字典序缺陷根除（0.10.0 > 0.5.0）', async () => {
  const { svcVersionAtLeast } = await import('../src/physicalBackend.ts');
  assert.ok(svcVersionAtLeast('0.10.0', '0.5.0'), '字典序曾误判为过旧');
  assert.ok(!svcVersionAtLeast('0.4.0', '0.5.0'), '真旧版拒绝收养');
  assert.ok(svcVersionAtLeast('0.5.0', '0.5.0'), '等版通过');
  assert.ok(svcVersionAtLeast('1.0.0', '0.5.0'), '跨大版通过');
  assert.ok(!svcVersionAtLeast(null, '0.5.0'), '缺席版本拒绝');
  assert.ok(!svcVersionAtLeast(undefined, '0.5.0'), 'undefined 拒绝');
});
