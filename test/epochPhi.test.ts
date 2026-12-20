// test/epochPhi.test.ts
// Φ 纪元（心智纪元）执法册：Φ-1 前额叶预演 / Φ-2 边缘系统 / Φ-3 髓鞘化。
// 纪元主题：Ω 铸齐器官、Ψ 接上神经之后，身体仍只会「刺激→反应」。Φ 补上
// 心智的三个特征：落锤前预演（动力学后验）、全局情绪（唤醒增益调度）、
// 更快的神经传导（动作-证据原子一次往返）。本文件逐件执法。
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

/** 64 位指纹的测试铸造器：hex 串（perceptualHash.similarity 的输入方言） */
const H0 = '0'.repeat(16);
const H0_FLIP1 = '0'.repeat(15) + '2';           // 1 bit 翻转（sim=63/64≈0.984）
const H0_FLIP2 = '0'.repeat(13) + '8' + '0'.repeat(2); // 另一位置 1 bit 翻转（与 FLIP1 距 2bit）
const HFAR = 'f'.repeat(16);                     // 64 bit 全翻（sim=0）
const PH_A = 'a'.repeat(16);
const PH_B = '5'.repeat(16);

// ══════════════════════ Φ-1 前额叶预演 ══════════════════════

test('Φ-1: 场景类型在线聚类 —— 微扰同型/异屏分型/双指共识否决/单指降级', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const a = actionDynamics.classify(H0, PH_A);
  assert.ok(a, '首帧铸型');
  assert.equal(actionDynamics.classify(H0_FLIP1, PH_A), a, '微扰同型（≥0.90 同型认定）');
  assert.equal(actionDynamics.currentType(), a, '当前场景随判归更新');
  const b = actionDynamics.classify(HFAR, PH_B);
  assert.notEqual(b, a, '异屏分型');
  // 双指共识否决：dhash 说同型（H0 微扰）但 phash 异议 ⇒ 铸新类型
  const c = actionDynamics.classify(H0_FLIP1, PH_B);
  assert.notEqual(c, a, '第二指否决假同型（S-6 同律）');
  // 单指降级：无 phash ⇒ 第一指独判（FLIP2 只贴近 scene-1 家族）
  assert.equal(actionDynamics.classify(H0_FLIP2), a, '单指降级仍同型');
  // 诚实边界：看不见（无 dhash）⇒ null，且不更新当前场景
  assert.equal(actionDynamics.classify(null), null, '无指纹不铸幽灵类型');
  assert.equal(actionDynamics.stats().types, 3, '三类型在册');
});

test('Φ-1: 动作键方言单源 —— 与 D-7 worldModel.transitionActionKey 逐位一致', async () => {
  const { actionKeyOf } = await import('../src/actionDynamics.ts');
  const { transitionActionKey } = await import('../src/knowledge/worldModel.ts');
  const click = { kind: 'click_mouse' as const, args: { x: 0.55, y: 0.35 } };
  assert.equal(actionKeyOf(click), transitionActionKey(click as never), '反射环与知识管线同一门方言');
  assert.equal(actionKeyOf(click), 'click_mouse@21', '4×4 量化区域键（qx=2, qy=1）');
  assert.equal(actionKeyOf({ kind: 'press_hotkey' }), 'press_hotkey', '无坐标动作用 kind 本身');
});

test('Φ-1: 预演数学 —— Jeffreys 后验点估计闭式 + 区间单调律 + 谨慎门槛', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const t = actionDynamics.classify(H0, PH_A)!;
  assert.equal(actionDynamics.foresee(t, 'click_mouse@11'), null, '无证据 ⇒ 诚实的无知');
  actionDynamics.observe(t, 'click_mouse@11', t, true);
  actionDynamics.observe(t, 'click_mouse@11', t, true);
  assert.equal(actionDynamics.foresee(t, 'click_mouse@11'), null, '证据 <3 不开口（噪声不是知识）');
  actionDynamics.observe(t, 'click_mouse@11', t, true); // n=3, s=3
  const good = actionDynamics.foresee(t, 'click_mouse@11')!;
  assert.equal(good.evidence, 3);
  assert.equal(good.successProb, 0.875, 'Jeffreys 点估计 (s+½)/(n+1) = 3.5/4（闭式）');
  assert.ok(good.successUpper95 > 0.5, '全胜历史 ⇒ 上界过半');
  assert.equal(good.caution, false, '好历史不谨慎');
  // 坏历史：5 败 0 成
  actionDynamics.reset();
  const t2 = actionDynamics.classify(H0, PH_A)!;
  for (let i = 0; i < 5; i++) actionDynamics.observe(t2, 'click@22', t2, false);
  const bad = actionDynamics.foresee(t2, 'click@22')!;
  assert.equal(bad.successProb, 0.083, '(0+0.5)/(5+1)（闭式）');
  assert.ok(bad.successUpper95 < 0.35, '5 败 0 成 ⇒ 95% 上界压到谨慎线以下');
  assert.equal(bad.caution, true, '历史强烈说「别」');
  // 单调律：更多失败 ⇒ 上界更低
  for (let i = 0; i < 5; i++) actionDynamics.observe(t2, 'click@22', t2, false);
  const worse = actionDynamics.foresee(t2, 'click@22')!;
  assert.ok(worse.successUpper95 < bad.successUpper95, '失败证据单调压低上界');
  // 开关执法
  actionDynamics.setEnabled(false);
  assert.equal(actionDynamics.foresee(t2, 'click@22'), null, '关闭 ⇒ 恒 null');
  actionDynamics.setEnabled(true);
});

test('Φ-1: 对账意外 —— 熟悉转移低比特 / 未见目的地 novel 高比特 / 原地 null', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  const t = actionDynamics.classify(H0, PH_A)!;
  const u = actionDynamics.classify(HFAR, PH_B)!;
  actionDynamics.observe(t, 'nav', u, true);
  const familiar = actionDynamics.surprise(t, 'nav', u)!;
  assert.ok(familiar.bits < 1.6, '每次都去的 destination 意外低（≈1 bit）');
  assert.equal(familiar.novel, false);
  const v = actionDynamics.classify('7'.repeat(16))!;
  const novel = actionDynamics.surprise(t, 'nav', v)!;
  assert.ok(novel.bits > familiar.bits, '未见目的地意外更高');
  assert.equal(novel.novel, true, 'novel 标注如实');
  assert.equal(actionDynamics.surprise(t, 'nav', t), null, '原地踏步无转移语义');
  assert.equal(actionDynamics.surprise(t, 'unknown', u), null, '无历史 ⇒ 无意外基线');
});

test('Φ-1: 类型容量有界 —— 25 个异屏 ⇒ 类型数 ≤ 24（在线聚类的内存义务）', async () => {
  const { actionDynamics } = await import('../src/actionDynamics.ts');
  actionDynamics.reset();
  for (let i = 0; i < 25; i++) {
    // 每屏至少 32 bit 差（两两互远）：i 的低 12 bit 摊进 hex
    actionDynamics.classify((i * 0x1111).toString(16).padStart(16, '3'));
  }
  assert.ok(actionDynamics.stats().types <= 24, '容量执法：注册表有界');
});

test('Φ-1: 接线法 —— clickMouse 的预演/对账/反技能/锚点披露（源码执法）', () => {
  const tool = read('src/tools/clickMouse.ts');
  assert.ok(tool.includes('actionDynamics.foresee('), '落锤前预演');
  assert.ok(tool.includes('actionDynamics.classify(before.screen, before.phash, surface ?? null)'), '旧通路用 before 帧按实际 surface 新鲜分类');
  assert.ok(tool.includes('actionDynamics.currentType(null)'), '髓鞘主屏通路用主屏缓存当前场景');
  assert.ok(tool.includes('actionDynamics.observe('), '落锤后转移登记');
  assert.ok(tool.includes('actionDynamics.surprise('), '转移意外比特');
  assert.ok(tool.includes('failureMemory.record('), '预测背叛 ⇒ 反技能注入（match_skill 负对照区）');
  assert.ok(tool.includes('transition_surprise_bits'), '锚点披露意外比特');
  assert.ok(tool.includes('prior: foresight ? {'), '锚点披露预演先验');
  assert.ok(tool.includes('HISTORY CAUTION'), '谨慎阶梯（历史强烈暗示失败）');
});

test('Φ-1: 自主神经入册 —— 卸载时动力学记忆归零', async () => {
  const { autonomicRoster } = await import('../src/autonomic.ts');
  const roster = autonomicRoster();
  assert.ok(roster.includes('action-dynamics'), '前额叶入册（出生地注册律）');
});

// ══════════════════════ Φ-2 边缘系统 ══════════════════════

test('Φ-2: 零回归律 —— 无刺激 ⇒ 唤醒 0 且一切乘子恒 1（逐位等于 Ψ 纪元）', async () => {
  const { limbic } = await import('../src/arousal.ts');
  limbic.reset();
  assert.equal(limbic.levelNow(), 0);
  assert.equal(limbic.settleMultiplier(), 1, 'settle 乘子恒 1');
  assert.equal(limbic.regionRadiusMultiplier(), 1, '视野乘子恒 1');
  assert.equal(limbic.pinBonus(), 0, '钉扎加成 0');
});

test('Φ-2: 噪声或融合 —— 多源非线性叠加的闭式数值', async () => {
  const { limbic } = await import('../src/arousal.ts');
  limbic.reset();
  const t0 = 1_000_000;
  limbic.stimulate('transport-death', t0);
  assert.equal(limbic.levelNow(t0), 0.5, '单源 0.5（即刻抬升）');
  limbic.stimulate('no-effect', t0);
  assert.equal(limbic.levelNow(t0), 0.65, '噪声或：1−(0.5×0.7)=0.65（闭式）');
  assert.equal(limbic.pinBonus(t0), 1, '唤醒 ≥0.6 ⇒ 钉扎加成 +1（受惊多钉一张）');
});

test('Φ-2: 非对称衰减 —— 惊吓一瞬、平复 τ=90s（证据即刻，安全感要重挣）', async () => {
  const { limbic } = await import('../src/arousal.ts');
  limbic.reset();
  const t0 = 1_000_000;
  limbic.stimulate('transport-death', t0); // 0.5
  const later = limbic.levelNow(t0 + 90_000);
  assert.ok(Math.abs(later - 0.5 / Math.E) < 0.002, '一个 τ 后衰减到 0.5/e（闭式）');
  assert.ok(later < 0.2 && later > 0.15, '数值落在 0.184 邻域');
  assert.equal(limbic.pinBonus(t0 + 90_000), 0, '平复到阈值下 ⇒ 钉扎加成收回');
  const much = limbic.levelNow(t0 + 90_000 * 15);
  assert.equal(much, 0, '数值地板：彻底平静（乘子恢复恒 1）');
});

test('Φ-2: 心境自报表 —— 唤醒度 + 最近两条成因；总开关 = 字面归零', async () => {
  const { limbic } = await import('../src/arousal.ts');
  limbic.reset();
  const t0 = 1_000_000;
  limbic.stimulate('oscillation', t0);
  limbic.stimulate('intent-betrayed', t0 + 5);
  limbic.stimulate('popup-active', t0 + 10);
  const mood = limbic.mood(t0 + 10);
  assert.equal(mood.causes.length, 2, '只报最近两条（Token 纪律）');
  assert.equal(mood.causes[0].cause, 'popup-active', '最近成因在前');
  assert.ok(mood.arousal > 0, '多源叠加非零');
  limbic.setEnabled(false);
  assert.equal(limbic.levelNow(t0 + 10), 0, '关闭 ⇒ 恒 0（字面零回归）');
  limbic.setEnabled(true);
  limbic.reset();
});

test('Φ-2: 增益调度接线 —— settle 乘子进验证栈 / 视野乘子进 click / 钉扎进上下文 / 五处喂醒', () => {
  const av = read('src/actionVerifier.ts');
  assert.ok(av.includes('limbic.settleMultiplier()'), 'settleAndVerify/actWithEvidence 的 settle 乘子');
  const click = read('src/tools/clickMouse.ts');
  assert.ok(click.includes('limbic.regionRadiusMultiplier()'), '区域验证视野乘子（受惊看宽）');
  assert.ok(click.includes('limbic.stimulate('), 'click 的世界回击喂醒');
  const ctx = read('src/contextManager.ts');
  assert.ok(ctx.includes('limbic.pinBonus()'), '钉扎名额加成（受惊多钉）');
  const breaker = read('src/guards/circuitBreakerGuard.ts');
  assert.ok(breaker.includes("limbic.stimulate('guard-blocked')"), '熔断拦截喂醒');
  const popup = read('src/guards/popupGuard.ts');
  assert.ok(popup.includes("limbic.stimulate('popup-active')"), '弹窗拦截喂醒');
  const pace = read('src/pacemaker.ts');
  assert.ok(pace.includes("limbic.stimulate('transport-death')"), '躯体复活喂醒（最深的恐惧）');
  const entry = read('src/index.ts');
  assert.ok(entry.includes('limbic.setEnabled(config.enableLimbicSystem)'), 'config 总开关接线');
});

test('Φ-2: 自主神经入册 —— 情绪不跨插件重载存活', async () => {
  const { autonomicRoster } = await import('../src/autonomic.ts');
  assert.ok(autonomicRoster().includes('limbic-arousal'), '边缘系统入册（出生地注册律）');
});

// ══════════════════════ Φ-3 运动通路髓鞘化 ══════════════════════

test('Φ-3: 端点在册 —— Python 路由 + 独立能力位 + 能力版本 0.7.0 + 因果纯度律', () => {
  const routes = read('python_service/dsh_physical/routes.py');
  assert.ok(routes.includes('@router.post("/action")'), '路由在册');
  assert.ok(routes.includes('class AtomicActionRequest'), '请求模型在册');
  // 0.9.0：增量采样/L1 深树/L3 泛化；0.10.0：跨动作输入保持租约。
  assert.ok(routes.includes('"0.10.0"'), '能力版本 0.10.0（action 0.7.0 / Σ 0.8.0 / 感知 0.9.0 / 输入保持 0.10.0）');
  const auth = read('python_service/dsh_physical/auth.py');
  assert.ok(auth.includes('"/v1/action": "action"'), '独立能力位（一位一义）');
  assert.ok(auth.includes('"action"'), 'ALL_CAPS 同步扩位（两端同发版）');
  const atomic = read('python_service/dsh_physical/atomic.py');
  assert.ok(atomic.includes('async with io_lock():'), '前帧→动作→判稳→证据帧在同一把 io_lock 内（因果纯度）');
  assert.ok(atomic.includes('wait_stable('), '判稳复用 Ψ-1 脊髓例程（语义单一真理源）');
  const input = read('python_service/dsh_physical/input.py');
  assert.ok(input.includes('async def click_core'), '锁内核心提取（公共门面行为零变化）');
  assert.ok(input.includes('def io_lock()'), '锁的公共取用面');
});

test('Φ-3: TS 接线 —— 能力位/adapter/backend 门面/验证栈消费/回退律/供血律', async () => {
  const contracts = read('src/physicalExecution/contracts.ts');
  assert.ok(contracts.includes("| 'action'"), 'TS 能力位同步');
  assert.ok(contracts.includes('interface AtomicActionResult'), '响应 DTO 在册');
  const adapter = read('src/physicalExecution/adapter.ts');
  assert.ok(adapter.includes("this.call('/action'"), 'adapter 方法打到端点');
  const backend = read('src/physicalBackend.ts');
  assert.ok(backend.includes('export function myelinAvailable'), '版本门导出（≥0.7.0）');
  assert.ok(backend.includes('export async function atomicAction'), '门面经 Ψ-2 live 通道（起搏器贯穿）');
  const av = read('src/actionVerifier.ts');
  assert.ok(av.includes('export async function actWithEvidence'), '髓鞘通道导出');
  assert.ok(av.includes('backend.myelinAvailable()'), '先问髓鞘是否在场');
  assert.ok(av.includes('noiseCalibrator.record(ev.after.stableDistance'), 'E5 噪声底样本流经髓鞘回传不断供');
  assert.ok(av.includes('motorTiming.observe(opts.tool, ev.after.elapsedMs)'), 'E7 节律样本同律回喂');
  const click = read('src/tools/clickMouse.ts');
  assert.ok(click.includes("await actWithEvidence('click_mouse'"), 'click 走髓鞘优先');
  assert.match(click, /if \(!atomic\) \{\s*if \(screenshotMap && !contextManager\.screenshotCoordinates\(screenshot_id, sessionId\)\) \{\s*throw new Error\('[^']+'\);\s*\}/,
    '髓鞘缺席 ⇒ 回退派发前重新校验截图引用');
  assert.ok(click.includes('if (clickCount === 2) await system.clickMouseSurface(x, y, button, surface, 2, modifiers, dispatchGuard);'), 'surface 双击保留次数并贯穿最终审批复核');
  assert.ok(click.includes('else await system.clickMouseSurface(x, y, button, surface, 1, modifiers, dispatchGuard);'), 'surface 单击不扩大调用形状并贯穿最终审批复核');
  assert.ok(click.includes('if (clickCount === 2) await system.clickMouse(px, py, button, 2, modifiers, size, dispatchGuard);'), '主屏双击保留次数并贯穿实时几何与最终审批复核');
  assert.ok(click.includes('else await system.clickMouse(px, py, button, 1, modifiers, size, dispatchGuard);'), '主屏单击保留旧语义并贯穿实时几何与最终审批复核');
  const scroll = read('src/tools/scrollPage.ts');
  assert.ok(scroll.includes("await actWithEvidence('scroll_page'"), 'scroll 闭环三采集并为一次往返');
});

// Child-local module mocks keep both input paths offline and leave suite singletons untouched.
async function atomicEvidenceProbe(
  mode: 'unsupported' | 'verifier' | 'tool',
  verb: string,
  kind = 'client_timeout',
  timing: {
    settleMs?: number;
    settleFactor?: number;
    settleMultiplier?: number;
    observeWait?: boolean;
    clearFirst?: boolean;
  } = {},
) {
  const { stdout } = await exec(process.execPath, [
    '--experimental-test-module-mocks', '--import', './test/register.mjs', '--input-type=module', '-e', `
      import { mock } from 'node:test';
      const [mode, verb, kind, settleMs, settleFactor, settleMultiplier, observeWait, clearFirst] = process.argv.slice(1);
      const fault = Object.assign(new Error('atomic evidence: ' + kind), { kind });
      const calls = {
        atomic: 0, ordinary: 0, captures: 0, renders: 0,
        ...(observeWait === '1' ? { waits: [], verbs: [], params: [], ordinaryArgs: [] } : {}),
      };
      const wide = verb === 'type_text' || verb === 'drag_mouse';
      const frame = { dhash: '7777777777777777', regionDhash: 'aaaaaaaaaaaaaaaa', phash: null, frameId: null };
      mock.module('./src/physicalBackend.ts', { namedExports: {
        myelinAvailable: () => mode !== 'unsupported' || wide,
        wideMyelinAvailable: () => mode !== 'unsupported' || !wide,
        atomicAction: async ({ verb, params, maxWaitMs }) => {
          calls.atomic++;
          if (observeWait === '1') {
            calls.waits.push(maxWaitMs);
            calls.verbs.push(verb);
            calls.params.push(params);
          }
          const wireMaxWaitMs = Math.round(maxWaitMs ?? 1200);
          if (wireMaxWaitMs < 10 || wireMaxWaitMs > 10_000) {
            throw Object.assign(new Error('max_wait_ms outside atomic protocol'), { kind: 'invalid_args', delivery: 'not_sent' });
          }
          if (kind === 'client_timeout' || kind === 'transport_error') throw fault;
          return { before: frame, after: { ...frame, stable: true, stableDistance: 0, elapsedMs: 1 }, receipt: {} };
        },
        captureProcessed: async () => { calls.captures++; return { ...frame, buffer: Buffer.alloc(0) }; },
      } });
      const { registerProductionKernels } = await import('./src/kernel/index.ts');
      const { kernelRegistry } = await import('./src/kernel/registry.ts');
      const { limbic } = await import('./src/arousal.ts');
      registerProductionKernels();
      if (settleFactor !== 'default') kernelRegistry.set('verify.settleFactor', Number(settleFactor));
      mock.method(limbic, 'settleMultiplier', () => Number(settleMultiplier));
      mock.module('./src/system.ts', { namedExports: { system: {
        uiaValueVerificationAvailable: () => true,
        typeText: async (...args) => {
          calls.ordinary++;
          if (observeWait === '1') calls.ordinaryArgs.push(args);
        },
        getMousePosition: async () => ({ x: 50, y: 50 }),
        getScreenSize: async () => ({ width: 100, height: 100 }),
      } } });
      if (kind === 'render_error') {
        const { oscillationTracker } = await import('./src/oscillationTracker.ts');
        mock.method(oscillationTracker, 'observe', () => {
          if (++calls.renders === 1) throw fault;
          return null;
        });
      }
      let result;
      if (mode === 'tool') {
        const { createTypeTextTool } = await import('./src/tools/typeText.ts');
        const tool = createTypeTextTool({
          maxTextLength: 1000, focusMaxAgeMs: 60000,
          enableRiskGate: false, riskPatterns: '', enableOcr: false,
          dryRun: false, verifyActions: true, adaptiveSettle: false,
          actionSettleMs: Number(settleMs), noopSimilarityThreshold: 0.97, regionVerifyRadius: 0.15,
          enableActionDynamics: false, enableReversibilityLanes: false, typeFocusGuard: false,
        });
        const out = JSON.parse(await tool.execute({ text: 'offline probe', clearFirst: clearFirst === '1' }));
        result = { status: out.status, error: out.error ?? null };
      } else {
        const { actWithEvidence } = await import('./src/actionVerifier.ts');
        try {
          const value = await actWithEvidence(verb, {}, null, {
            adaptive: false, settleMs: Number(settleMs), threshold: 0.97, regionRadius: 0,
          });
          result = { returnedNull: value === null, rejected: false };
        } catch (error) {
          result = { rejected: true, sameError: error === fault, kind: error.kind };
        }
      }
      console.log(JSON.stringify({ ...calls, ...result }));
    `, mode, verb, kind,
      String(timing.settleMs ?? 1200),
      timing.settleFactor === undefined ? 'default' : String(timing.settleFactor),
      String(timing.settleMultiplier ?? 1),
      timing.observeWait ? '1' : '0',
      timing.clearFirst ? '1' : '0',
  ], { cwd: ROOT, timeout: 30_000, env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' } });
  return JSON.parse(stdout.trim());
}

// D-G181: normalized pointer coordinates are only valid for the fresh geometry read by the tool.
async function pointerGeometryProbe(mode: 'verifier' | 'click' | 'drag', reject = false) {
  const { stdout } = await exec(process.execPath, [
    '--experimental-test-module-mocks', '--import', './test/register.mjs', '--input-type=module', '-e', `
      import { mock } from 'node:test';
      const [mode, reject] = process.argv.slice(1);
      const geometry = {
        width: 1920, height: 1080,
        displayKey: '[["Primary",0,0,1920,1080,true],["Side",1920,-120,1280,1024,false]]',
      };
      const calls = { atomic: 0, ordinary: 0, geometries: [], ordinaryArgs: [] };
      const fault = Object.assign(new Error('screen geometry changed'), { kind: 'invalid_state', delivery: 'not_sent' });
      const frame = { dhash: '7777777777777777', regionDhash: 'aaaaaaaaaaaaaaaa', phash: null, frameId: null };
      mock.module('./src/physicalBackend.ts', { namedExports: {
        myelinAvailable: () => true,
        wideMyelinAvailable: () => true,
        healthSnapshot: () => null,
        atomicAction: async ({ expectedGeometry }) => {
          calls.atomic++;
          calls.geometries.push(expectedGeometry ?? null);
          if (reject === '1') throw fault;
          return { before: frame, after: { ...frame, stable: true, stableDistance: 0, elapsedMs: 1 }, receipt: {} };
        },
        captureProcessed: async () => ({ ...frame, buffer: Buffer.alloc(0) }),
      } });
      const { registerProductionKernels } = await import('./src/kernel/index.ts');
      registerProductionKernels();
      mock.module('./src/system.ts', { namedExports: { system: {
        getScreenSize: async () => geometry,
        getMousePosition: async () => ({ x: 50, y: 50 }),
        clickMouse: async (...args) => { calls.ordinary++; calls.ordinaryArgs.push(args); },
        dragMouse: async (...args) => { calls.ordinary++; calls.ordinaryArgs.push(args); },
      } } });
      const config = {
        enableApprovalGate: false, enableRiskGate: false, riskPatterns: '',
        enableNotarizationLock: false, verifyActions: true, dryRun: false,
        adaptiveSettle: false, actionSettleMs: 100, noopSimilarityThreshold: 0.97,
        regionVerifyRadius: 0.15, intentVerify: false, enableOcr: false,
        enableInteractivityProbe: false, enableActionDynamics: false,
        enableReversibilityLanes: false, physicsRules: '',
      };
      let output;
      if (mode === 'verifier') {
        const { actWithEvidence } = await import('./src/actionVerifier.ts');
        try {
          const value = await actWithEvidence('click_mouse', { x: 0.25, y: 0.5 }, { x: 0.25, y: 0.5 }, {
            adaptive: false, settleMs: 100, threshold: 0.97, regionRadius: 0.15,
          }, null, null, geometry);
          output = { returnedNull: value === null };
        } catch (error) {
          output = { rejected: true, sameError: error === fault, kind: error.kind, delivery: error.delivery };
        }
      } else if (mode === 'click') {
        const { createClickMouseTool } = await import('./src/tools/clickMouse.ts');
        const tool = createClickMouseTool(config);
        const result = JSON.parse(await tool.execute({ x: 0.25, y: 0.5, target_description: 'test button' }));
        output = { status: result.status, error: result.state_anchor?.error ?? null };
      } else {
        const { createDragMouseTool } = await import('./src/tools/dragMouse.ts');
        const tool = createDragMouseTool(config);
        output = { output: await tool.execute({ startX: 0.25, startY: 0.5, endX: 0.75, endY: 0.6 }) };
      }
      console.log(JSON.stringify({ ...calls, ...output }));
    `, mode, reject ? '1' : '0',
  ], { cwd: ROOT, timeout: 30_000, env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' } });
  return JSON.parse(stdout.trim());
}

async function atomicHotkeyHoldProbe(mode: 'tool' | 'verifier', lateHold: boolean, validParams: boolean) {
  const { stdout } = await exec(process.execPath, [
    '--experimental-test-module-mocks', '--import', './test/register.mjs', '--input-type=module', '-e', `
      import { mock } from 'node:test';
      const [mode, lateHold, validParams] = process.argv.slice(1);
      const calls = { reads: 0, atomic: [], guards: [] };
      const frame = { dhash: '7777777777777777', regionDhash: 'aaaaaaaaaaaaaaaa', phash: null, frameId: null };
      mock.module('./src/physicalBackend.ts', { namedExports: {
        myelinAvailable: () => true,
        wideMyelinAvailable: () => true,
        atomicAction: async (args) => {
          calls.atomic.push(args);
          return { before: frame, after: { ...frame, stable: true, stableDistance: 0, elapsedMs: 1 }, receipt: {} };
        },
        captureProcessed: async () => ({ ...frame, buffer: Buffer.alloc(0) }),
      } });
      const { registerProductionKernels } = await import('./src/kernel/index.ts');
      registerProductionKernels();
      mock.module('./src/system.ts', { namedExports: { system: {
        effectiveHotkeyKeys: async () => {
          calls.reads++;
          return lateHold === '1' && calls.reads > 1
            ? ['shift', 'right', 'ctrl'] : ['shift', 'right'];
        },
        getMousePosition: async () => ({ x: 50, y: 50 }),
        getScreenSize: async () => ({ width: 100, height: 100 }),
        pressHotkey: async () => { throw new Error('atomic path must not fall back after dispatch'); },
      }, isHotkeyBlacklistError: () => false } });
      if (mode === 'tool') {
        const { createPressHotkeyTool } = await import('./src/tools/pressHotkey.ts');
        const { focusTracker } = await import('./src/focusTracker.ts');
        focusTracker.set(50, 50, true);
        const tool = createPressHotkeyTool({
          enableApprovalGate: false, enableRiskGate: true, riskPatterns: '', dangerPatterns: '',
          hotkeyBlacklist: 'alt+f4', focusMaxAgeMs: 60000,
          verifyActions: true, allowUnverifiedDangerous: false, dryRun: false,
          adaptiveSettle: false, actionSettleMs: 100, noopSimilarityThreshold: 0.97,
          regionVerifyRadius: 0.15, intentVerify: false, enableOcr: false,
          enableInteractivityProbe: false, enableActionDynamics: false,
          enableReversibilityLanes: false, physicsRules: '',
        });
        const result = JSON.parse(await tool.execute({ keys: ['shift', 'right'] }));
        console.log(JSON.stringify({ ...calls, status: result.status, reason: result.state_anchor?.reason ?? null, error: result.error ?? result.state_anchor?.error ?? null }));
      } else {
        const { actWithEvidence } = await import('./src/actionVerifier.ts');
        const params = validParams === '1' ? { keys: ['shift', 'right'] } : {};
        const value = await actWithEvidence('press_hotkey', params, null, {
          adaptive: false, settleMs: 100, threshold: 0.97, regionRadius: 0,
        }, null, null, undefined, async keys => { calls.guards.push(keys); });
        console.log(JSON.stringify({ ...calls, returnedNull: value === null }));
      }
    `, mode, lateHold ? '1' : '0', validParams ? '1' : '0',
  ], { cwd: ROOT, timeout: 30_000, env: { ...process.env, DSH_FORCE_LEGACY_SYSTEM: '1' } });
  return JSON.parse(stdout.trim());
}

test('OSWorld atomic hotkey rejects a late Ctrl hold before the atomic backend call', async () => {
  const result = await atomicHotkeyHoldProbe('tool', true, true);
  assert.equal(result.status, 'ACTION_REQUIRED', JSON.stringify(result));
  assert.equal(result.reason, 'hotkey-holds-changed');
  assert.equal(result.atomic.length, 0);
  assert.equal(result.reads, 2);
});

test('OSWorld atomic hotkey binds stable effective keys and enters the atomic backend', async () => {
  const result = await atomicHotkeyHoldProbe('tool', false, true);
  assert.notEqual(result.status, 'ACTION_REQUIRED', JSON.stringify(result));
  assert.equal(result.error, null, JSON.stringify(result));
  assert.equal(result.atomic.length, 1);
  assert.deepEqual(result.atomic[0].expectedEffectiveKeys, ['shift', 'right']);
  assert.deepEqual(result.atomic[0].params, { keys: ['shift', 'right'] });
  assert.equal(result.reads, 2);
});

test('OSWorld atomic verifier binds the approved effective keys and preserves malformed-param validation', async () => {
  const valid = await atomicHotkeyHoldProbe('verifier', false, true);
  assert.deepEqual(valid.atomic[0].expectedEffectiveKeys, ['shift', 'right']);
  assert.deepEqual(valid.guards, [['shift', 'right']]);
  const malformed = await atomicHotkeyHoldProbe('verifier', false, false);
  assert.equal(malformed.reads, 0);
  assert.equal(Object.hasOwn(malformed.atomic[0], 'expectedEffectiveKeys'), false);
  assert.deepEqual(malformed.guards, []);
});

const D_G181_GEOMETRY = {
  width: 1920, height: 1080,
  displayKey: '[["Primary",0,0,1920,1080,true],["Side",1920,-120,1280,1024,false]]',
};

test('D-G181: actWithEvidence forwards the complete expected geometry to the atomic backend', async () => {
  const result = await pointerGeometryProbe('verifier');
  assert.deepEqual(result.geometries, [D_G181_GEOMETRY]);
  assert.equal(result.atomic, 1);
  assert.equal(result.ordinary, 0);
  assert.equal(result.returnedNull, false);
});

for (const mode of ['click', 'drag'] as const) {
  test(`D-G181: production ${mode} forwards its fresh display inventory fingerprint`, async () => {
    const result = await pointerGeometryProbe(mode);
    assert.deepEqual(result.geometries, [D_G181_GEOMETRY]);
    assert.equal(result.atomic, 1);
    assert.equal(result.ordinary, 0);
  });

  test(`D-G181: ${mode} atomic geometry rejection never falls through to ordinary physical dispatch`, async () => {
    const result = await pointerGeometryProbe(mode, true);
    assert.deepEqual(result.geometries, [D_G181_GEOMETRY]);
    assert.equal(result.atomic, 1);
    assert.equal(result.ordinary, 0);
    assert.deepEqual(result.ordinaryArgs, []);
    assert.match(JSON.stringify(result.output ?? result.error), /screen geometry changed/);
  });
}

test('D-G181: adapter serializes expected_geometry and preserves omission for old callers', async () => {
  const { createServer } = await import('node:http');
  const { createPhysicalExecution } = await import('../src/physicalExecution/compose.ts');
  const payloads: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/health') {
      res.end(JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.9.0',
        execution_features: { expected_geometry: true, atomic_deadline: true },
      } }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      payloads.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.end(JSON.stringify({ status: 'success', data: {} }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const adapter = createPhysicalExecution({
    baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 3000,
    keyPath: 'unused-auth-disabled', enableAuth: false,
  });
  try {
    assert.equal((await adapter.atomicAction({
      verb: 'click_mouse', params: { x: 0.25, y: 0.5 }, expectedGeometry: D_G181_GEOMETRY,
    })).ok, true);
    assert.equal((await adapter.atomicAction({ verb: 'click_mouse', params: {} })).ok, true);
    assert.deepEqual(payloads[0].expected_geometry, D_G181_GEOMETRY);
    assert.equal(Object.hasOwn(payloads[1], 'expected_geometry'), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

for (const verb of ['click_mouse', 'scroll_page', 'press_hotkey', 'type_text', 'drag_mouse']) {
  test(`Φ-3.R1: ${verb} unsupported before dispatch returns null without atomic input`, async () => {
    const result = await atomicEvidenceProbe('unsupported', verb);
    assert.deepEqual(result, { atomic: 0, ordinary: 0, captures: 0, renders: 0, returnedNull: true, rejected: false });
  });

  for (const kind of ['client_timeout', 'transport_error']) {
    test(`Φ-3.R2: ${verb} propagates uncertain dispatch ${kind}`, async () => {
      const result = await atomicEvidenceProbe('verifier', verb, kind, { observeWait: true });
      assert.deepEqual(result, {
        atomic: 1, ordinary: 0, captures: 0, renders: 0,
        waits: [4800], verbs: [verb], params: [{}], ordinaryArgs: [], rejected: true, sameError: true, kind,
      });
    });
  }
}

for (const verb of ['click_mouse', 'scroll_page', 'press_hotkey', 'type_text', 'drag_mouse']) {
  test(`Φ-3.R3: ${verb} post-response rendering failure propagates instead of authorizing fallback`, async () => {
    const result = await atomicEvidenceProbe('verifier', verb, 'render_error');
    assert.deepEqual(result, {
      atomic: 1, ordinary: 0, captures: 0, renders: 1, rejected: true, sameError: true, kind: 'render_error',
    });
  });
}

for (const kind of ['client_timeout', 'transport_error', 'render_error']) {
  test(`Φ-3.R4: actual typeText dispatches once and reports FAILED after ${kind}`, async () => {
    const result = await atomicEvidenceProbe('tool', 'type_text', kind);
    assert.deepEqual(result, {
      atomic: 1, ordinary: 0, captures: 0, renders: kind === 'render_error' ? 1 : 0,
      status: 'FAILED', error: 'atomic evidence: ' + kind,
    });
  });
}

for (const verb of ['click_mouse', 'scroll_page', 'press_hotkey', 'type_text', 'drag_mouse']) {
  test(`Φ-3.R5: ${verb} out-of-protocol settle budget returns null before atomic dispatch`, async t => {
    for (const [label, timing] of [
      ['zero', { settleMs: 0 }],
      ['adjacent below minimum', { settleMs: 2.25 }],
      ['registry default above maximum', { settleMs: 3000 }],
      ['adjacent above maximum', { settleMs: 2500.25 }],
      ['arousal above maximum', { settleMs: 2000, settleMultiplier: 1.5 }],
      ['maximum config/factor/arousal', { settleMs: 60_000, settleFactor: 10, settleMultiplier: 1.5 }],
    ] as const) {
      await t.test(label, async () => {
        const result = await atomicEvidenceProbe('verifier', verb, 'success', timing);
        assert.deepEqual(result, { atomic: 0, ordinary: 0, captures: 0, renders: 0, returnedNull: true, rejected: false });
      });
    }
  });
}

test('Φ-3.R6: atomic settle budget uses wire rounding and accepts both protocol boundaries', async t => {
  for (const [label, timing, expectedWait] of [
    ['round up to minimum', { settleMs: 2.4, observeWait: true }, 10],
    ['exact maximum', { settleMs: 2500, observeWait: true }, 10_000],
    ['round down to maximum', { settleMs: 2500.1, observeWait: true }, 10_000],
    ['factor reaches maximum', { settleMs: 1000, settleFactor: 10, observeWait: true }, 10_000],
    ['arousal reaches maximum', { settleMs: 2000, settleMultiplier: 1.25, observeWait: true }, 10_000],
    ['registry default reaches maximum', { settleMs: 2500, observeWait: true }, 10_000],
    ['round only after all factors', { settleMs: 2499.9, settleMultiplier: 1.00006, observeWait: true }, 10_000],
  ] as const) {
    await t.test(label, async () => {
      const result = await atomicEvidenceProbe('verifier', 'click_mouse', 'success', timing);
      assert.deepEqual(result, {
        atomic: 1, ordinary: 0, captures: 0, renders: 0,
        waits: [expectedWait], verbs: ['click_mouse'], params: [{}], ordinaryArgs: [], returnedNull: false, rejected: false,
      });
    });
  }
});

test('Φ-3.R7: actual typeText falls back exactly once when zero settle budget is outside atomic protocol', async t => {
  for (const clearFirst of [false, true]) {
    await t.test(`clearFirst=${clearFirst}`, async () => {
      const result = await atomicEvidenceProbe('tool', 'type_text', 'success', {
        settleMs: 0, observeWait: true, clearFirst,
      });
      assert.deepEqual(result, {
        atomic: 0, ordinary: 1, captures: 2, renders: 0,
        waits: [], verbs: [], params: [],
        ordinaryArgs: [['offline probe', clearFirst, null, null, null, true]],
        status: 'SUCCESS', error: null,
      });
    });
  }
});

test('Φ-3: adaptive timing wire preserves integer Python contracts without widening bounds', async t => {
  const { createServer } = await import('node:http');
  const { createPhysicalExecution } = await import('../src/physicalExecution/compose.ts');
  const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
  const payloads: Array<{ path: string; body: Record<string, unknown>; valid: boolean }> = [];
  let expectValid = true;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/health') {
      res.end(JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.9.0', execution_features: { atomic_deadline: true },
      } }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      payloads.push({ path: req.url!, body: JSON.parse(Buffer.concat(chunks).toString('utf8')), valid: expectValid });
      res.end(JSON.stringify({ status: 'success', data: {} }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const adapter = createPhysicalExecution({
    baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 3000,
    keyPath: 'unused-auth-disabled', enableAuth: false,
  });
  const verbs = ['click_mouse', 'scroll_page', 'press_hotkey', 'type_text', 'drag_mouse'] as const;
  try {
    for (const operation of [...verbs, 'wait_stable'] as const) {
      const send = (timing: { pollMs?: number; maxWaitMs?: number }) => operation === 'wait_stable'
        ? adapter.waitStable(timing)
        : adapter.atomicAction({ verb: operation, params: {}, ...timing });
      for (const timing of [{}, { pollMs: 150, maxWaitMs: 1200 },
        { pollMs: 149.6, maxWaitMs: 1831.2 }, { pollMs: 150.4, maxWaitMs: 1739.2 },
        { pollMs: 150.8, maxWaitMs: 1831.8 }]) {
        await t.test(`${operation}: ${JSON.stringify(timing)}`, async () => {
          const count = payloads.length;
          const result = await send(timing);
          assert.equal(result.ok, true);
          assert.equal(payloads.length, count + 1, 'exactly one request per operation');
          const { path, body } = payloads.at(-1)!;
          assert.equal(path, operation === 'wait_stable' ? '/v1/wait_stable' : '/v1/action');
          assert.equal(body.poll_ms, Math.round(timing.pollMs ?? 150));
          assert.equal(body.max_wait_ms, Math.round(timing.maxWaitMs ?? 1200));
          assert.equal(body.tolerance, 1);
          assert.equal(body.keep_frame, operation !== 'wait_stable');
          if (operation !== 'wait_stable') {
            assert.equal(body.verb, operation);
            assert.deepEqual(body.params, {});
            assert.equal(body.timeout_ms, 3000, 'atomic server deadline mirrors the client HTTP budget');
          }
        });
      }
      if (operation === 'click_mouse' || operation === 'wait_stable') {
        const minPoll = operation === 'wait_stable' ? 20 : 10;
        const minWait = operation === 'wait_stable' ? 50 : 10;
        const maxWait = operation === 'wait_stable' ? 20000 : 10000;
        await send({ pollMs: minPoll, maxWaitMs: minWait });
        await send({ pollMs: 2000, maxWaitMs: maxWait });
        expectValid = false;
        for (const timing of [
          { pollMs: minPoll - 1, maxWaitMs: minWait }, { pollMs: 2001, maxWaitMs: maxWait },
          ...[minWait - 1, maxWait + 1, NaN, Infinity, -Infinity].map(maxWaitMs => ({ pollMs: 150, maxWaitMs })),
        ]) await send(timing);
        expectValid = true;
      }
    }
    const { stdout } = await exec(resolvePythonBin(), ['-c', [
      'import json, sys',
      'from pydantic import ValidationError',
      'from dsh_physical.routes import AtomicActionRequest, WaitStableRequest',
      'cases = json.loads(sys.argv[1])',
      'for case in cases:',
      '    model = WaitStableRequest if case["path"].endswith("wait_stable") else AtomicActionRequest',
      '    try:',
      '        model.model_validate(case["body"])',
      '        valid = True',
      '    except ValidationError:',
      '        valid = False',
      '    assert valid == case["valid"], case',
      'print(json.dumps({"validated": len(cases)}))',
    ].join('\n'), JSON.stringify(payloads)], { cwd: join(ROOT, 'python_service'), timeout: 30_000 });
    assert.equal(JSON.parse(stdout.trim()).validated, 48);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Φ-3: 版本门 —— myelinAvailable 的闸门语义（数值段比较 Ω-6 同律）', async () => {
  const { svcVersionAtLeast } = await import('../src/physicalBackend.ts');
  assert.ok(svcVersionAtLeast('0.7.0', '0.7.0'), '等版通过');
  assert.ok(!svcVersionAtLeast('0.6.9', '0.7.0'), '旧版拒绝（诚实回退三段旧路）');
  assert.ok(svcVersionAtLeast('0.10.0', '0.7.0'), '字典序缺陷不复燃');
  assert.ok(!svcVersionAtLeast(null, '0.7.0'), '版本缺席拒绝');
});

test('Φ-3: 髓鞘行为（python 真执行）—— 动作改变世界 ⇒ 双帧三指纹齐变 + 判稳 + 因果配对', async () => {
  const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
  const py = resolvePythonBin();
  const dir = mkdtempSync(join(tmpdir(), 'phi3-myelin-'));
  const probe = join(dir, 'myelin.py');
  // 合成躯体：FlipWorld（click 翻转渐变方向 —— dhash/phash 都变）+ FakeInput
  // （click_core 翻世界）。与 Ψ-1 测试同款环境无关确定性帧源。
  writeFileSync(probe, [
    'import sys, json, asyncio',
    `sys.path.insert(0, ${JSON.stringify(join(ROOT, 'python_service'))})`,
    'import numpy as np',
    'from PIL import Image',
    'from dsh_physical.config import ScreenshotConfig',
    'from dsh_physical.screen import ScreenCapture',
    'from dsh_physical.input import InputController',
    'from dsh_physical.atomic import run_atomic_action',
    'from dsh_physical.errors import PhysicalError',
    '',
    'def ramp(flip):',
    '    row = np.linspace(0, 255, 64, dtype=np.uint8)',
    '    if flip:',
    '        row = row[::-1]',
    '    return Image.fromarray(np.tile(row, (64, 1)))',
    '',
    'class FlipWorld(ScreenCapture):',
    '    def __init__(self):',
    '        super().__init__(ScreenshotConfig())',
    '        self.flipped = False',
    '    # 融合注：签名镜像远程 Σ-5/ΝΩ-51 捕获超集（display/dxgi_meta 形参）——',
    '    # 合成世界只消费 region 语义，两新参缺席默认即旧行为。',
    '    def _capture_image(self, region, display=None, dxgi_meta=None):',
    '        return ramp(self.flipped)',
    '',
    'class FakeInput(InputController):',
    '    def __init__(self, world):',
    '        super().__init__(ScreenshotConfig())',
    '        self.world = world',
    '    async def get_screen_size(self):',
    '        return (64, 64)',
    '    async def click_core(self, x, y, button="left", click_count=1, dry_run=None):',
    '        for _ in range(click_count):',
    '            self.world.flipped = not self.world.flipped',
    '        return {"pixel": {"x": x * 64, "y": y * 64}, "screen": {"width": 64, "height": 64}}',
    '',
    'async def main():',
    '    world = FlipWorld()',
    '    ctrl = FakeInput(world)',
    '    r = await run_atomic_action(world, ctrl, "click_mouse", {"x": 0.5, "y": 0.5},',
    '                                poll_ms=20, max_wait_ms=800, tolerance=1,',
    '                                want_region_hash={"x": 0.5, "y": 0.5, "r": 0.2}, keep_frame=True)',
    '    rejects = []',
    '    for verb, params in [("move_mouse", {"x": 0.5, "y": 0.5}), ("click_mouse", {"x": 2, "y": 0}),',
    '                         ("press_hotkey", {"keys": []})]:',
    '        try:',
    '            await run_atomic_action(world, ctrl, verb, params)',
    '            rejects.append("NOT-REJECTED")',
    '        except PhysicalError as e:',
    '            rejects.append(e.kind)',
    '    print(json.dumps({',
    '        "receipt_ok": r["receipt"]["pixel"]["x"] == 32,',
    '        "dhash_changed": r["before"]["dhash"] != r["after"]["dhash"],',
    '        "phash_changed": r["before"]["phash"] != r["after"]["phash"],',
    '        "region_changed": r["before"]["region_dhash"] != r["after"]["region_dhash"],',
    '        "before_full": all(r["before"][k] for k in ("dhash", "phash", "region_dhash", "frame_id")),',
    '        "stable": r["after"]["stable"], "stable_distance": r["after"]["stable_distance"],',
    '        "frames_distinct": r["before"]["frame_id"] != r["after"]["frame_id"],',
    '        "polls": r["after"]["polls"], "rejects": rejects,',
    '    }))',
    'asyncio.run(main())',
  ].join('\n'));
  try {
    const { stdout } = await exec(py, [probe], { timeout: 60_000 });
    const r = JSON.parse(stdout.trim());
    assert.equal(r.receipt_ok, true, '动词回执与常规端点逐字段一致');
    assert.equal(r.dhash_changed, true, '世界翻转 ⇒ before ≠ after（dHash）');
    assert.equal(r.phash_changed, true, '频谱第二指同判');
    assert.equal(r.region_changed, true, '区域指纹同判');
    assert.equal(r.before_full, true, 'before 帧三指纹 + 帧环 id 齐备（与动作同锁配对）');
    assert.equal(r.stable, true, '翻转后世界判稳');
    assert.equal(r.stable_distance, 0, '稳定距离 = 0');
    assert.equal(r.frames_distinct, true, '双帧各自入环（frameDiff 定位可用）');
    assert.ok(r.polls >= 1, '至少一次轮询（Ψ-1 逐位同构律延续）');
    assert.deepEqual(r.rejects, ['invalid_args', 'invalid_args', 'invalid_args'],
      '动词白名单 + 参数域外拒绝（move_mouse 不可原子化 / 坐标越界 / 空键表；'
      + 'Σ-1 后 type_text 已可原子化，本法条的「白名单外动词」案例换成 move_mouse）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Φ: 器官册扩编 48 → 51 —— 三件新器官入册且自检健康', async () => {
  const { ORGAN_CENSUS, organCensus } = await import('../src/organCensus.ts');
  await import('../src/autonomic.ts');
  assert.equal(ORGAN_CENSUS.length, 60, '56 件（ΑΚΜΗ +3 + ΠΑΛΙΓΓΕΝΕΣΙΑ hier-selfmodel+dream-engine 扩编）');
  const ids = ORGAN_CENSUS.map(o => o.id);
  for (const id of ['prefrontal-dynamics', 'limbic-arousal', 'myelin-action']) {
    assert.ok(ids.includes(id), `新器官 ${id} 入册`);
  }
  const snap = organCensus();
  assert.equal(snap.total, 60, 'census 总数（ΠΑΛΙΓΓΕΝΕΣΙΑ 纪元扩编后）');
  assert.ok(!snap.degraded.includes('prefrontal-dynamics'), '前额叶自检健康');
  assert.ok(!snap.degraded.includes('limbic-arousal'), '边缘系统自检健康');
});

test('Φ-0: Beta 数学单源化 —— 熔断臂与前额叶共用 betaMath（数值逐位一致）', async () => {
  const { regularizedBeta, betaPosteriorBound } = await import('../src/betaMath.ts');
  const guard = await import('../src/guards/circuitBreakerGuard.ts');
  assert.equal(guard.regularizedBeta(0.5, 2, 3), regularizedBeta(0.5, 2, 3), '守卫 re-export 同源');
  // betaPosteriorBound 的自检：CDF(分位点) ≈ mass（Beta(½,½) = 反正弦分布闭式）
  const q = betaPosteriorBound(3, 0, 0.95, true, 0.5, 0.5);
  assert.ok(Math.abs(regularizedBeta(q, 3.5, 0.5) - 0.95) < 1e-6, '上界分位点反解闭合（二分收敛）');
  // 冷启动对称：无证据 ⇒ 成败对称，95% 上界应很高、下界应很低
  assert.ok(betaPosteriorBound(0, 0, 0.95, true, 0.5, 0.5) > 0.9, '无证据上界宽容');
  assert.ok(betaPosteriorBound(0, 0, 0.95, false, 0.5, 0.5) < 0.1, '无证据下界谦卑');
});
