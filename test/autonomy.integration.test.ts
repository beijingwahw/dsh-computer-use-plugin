// test/autonomy.integration.test.ts
// 纪元 Φ（集成验证）：autonomous_run 元工具接入真实器官栈 —— 全离线，绝不联网。
// 三件套：sharp 现场生成渐变 PNG 假截屏序列（横渐变/竖渐变 dhash 汉明距离 64 ——
// 变化判决确定性向量）+ 假 readWords/groundVlm（RuntimeDeps 注入）+ 假 system 键鼠
// （monkey-patch system 对象 —— 模块导出的可变字面量，测试恢复原样）。覆盖：
//   Φ-I   happy path：点击 → 屏幕变（dhash 判变）→ 判据 OCR 命中 → achieved
//          锚点 JSON 结构 + 像素/归一化换算链取证（clickMouse 工具同律）+ 零网络
//   Φ-II  宪法审批升级：sensitive 词（发送）⇒ approval-required ⇒ ACTION_REQUIRED，
//          零步零执行
//   Φ-III error 风暴：system.clickMouse 连抛 ⇒ error 步累积 ⇒ 步保险丝 aborted ⇒
//          toolErr + 进化引擎入库
//   Φ-IV  进化读数：同签名失败第二次出现 ⇒ next_step 出现 escalate 建议（重复失败模式）
//   Φ-V   开关门：autonomyEnabled=false ⇒ toolErr；tools/index.ts 源码挂载门 regex
//   Φ-VI  buildAutonomyStack 规则映射：CSV→RiskTier[]、追加危险词、步数硬顶、
//          快照槽就地补挂、perceive 真管线（假截屏→composeSnapshot）
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Config } from '../src/config.ts';
import { resetGlmClient } from '../src/vlm/index.ts';
import { createAutonomousRunTool, pilotStoreFor, resetAutonomousRunEvolution, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';
import { buildAutonomyStack, AutonomyConstitution, PolicyEngine, type PolicyPort, type RuntimeDeps } from '../src/autonomy/index.ts';
import { dhash as dhashFn, hammingDistance } from '../src/perceptualHash.ts';
import { gradientPng } from './lib/imageFixtures.ts';

// ─── 环境卫兵：GLM 全键清空 + 单例重置（PolicyEngine 咨询臂与 grounding 哨兵零网络） ───

const ENV_KEYS = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'GLM_BASE_URL', 'GLM_VLM_MODEL'] as const;
type EnvSnapshot = Array<readonly [string, string | undefined]>;
function snapshotEnv(): EnvSnapshot {
  return ENV_KEYS.map(k => [k, process.env[k]] as const);
}
function clearEnvKeys(): void {
  for (const k of ENV_KEYS) delete process.env[k];
}
function restoreEnv(snap: EnvSnapshot): void {
  for (const [k, v] of snap) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

// ─── 假件工坊 ───

/** 全量默认 autonomy 配置（六字段齐备，可局部覆盖） */
function makeConfig(over: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 24,
    autonomyTimeBudgetSec: 300,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: true,
    autonomyForbiddenKeywords: '',
    ...over,
  } as Config;
}

/** system 键鼠 monkey-patch（system 是可变对象字面量 —— 恢复器还原原样） */
type SystemPatch = Partial<Record<
  'clickMouse' | 'typeText' | 'scroll' | 'pressHotkey' | 'getScreenSize' |
  'getForegroundWindowIdentity' | 'switchWindowById',
  unknown
>>;
const patchSystem = installPatch<SystemPatch>;

/** 工具执行捷径（execute(args, undefined) 双参面在测试里只需 args） */
type ToolLike = { execute: (a: unknown, e: unknown) => Promise<unknown> };
async function runTool(tool: ToolLike, args: unknown): Promise<any> {
  return JSON.parse(String(await tool.execute(args, undefined)));
}

// ─── 共享假截屏世界（Φ-I/II/III 的舞台） ───

const W = 512;
const H = 384;
const pngA = await gradientPng(W, H, false); // 横渐变 —— 「点击前」
const pngB = await gradientPng(W, H, true);  // 纵渐变 —— 「点击后」

// ─── Φ-I happy path：点击 → 屏幕变 → 判据 OCR 命中 → achieved ───

test('autonomous_run 拒绝超长或非法目标判据，不静默缩小任务后开跑', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { assert.fail('非法目标判据不得物理派发'); },
    typeText: async () => { assert.fail('非法目标判据不得物理派发'); },
    scroll: async () => { assert.fail('非法目标判据不得物理派发'); },
    pressHotkey: async () => { assert.fail('非法目标判据不得物理派发'); },
  });
  let captures = 0;
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => {},
    };
    const config = makeConfig();
    const tool = createAutonomousRunTool(config, deps);
    const store = pilotStoreFor(config);
    const initialTokens = new Set(store.list().map(run => run.token));
    const cases = [
      { goal: 'g'.repeat(501) },
      { goal: '完成任务', success_criteria: ['c'.repeat(201)] },
      { goal: '完成任务', success_criteria: Array.from({ length: 257 }, (_, i) => `判据-${i}`) },
      { goal: '完成任务', success_criteria: [''] },
      { goal: '完成任务', success_criteria: ['   '] },
    ];
    for (const args of cases) {
      const before = captures;
      const out = await runTool(tool, { ...args, max_steps: 1 });
      assert.equal(out.status, 'FAILED', JSON.stringify(out));
      assert.match(out.state_anchor.error, /goal|success_criteria|criterion|limit/i);
      assert.equal(captures, before, '入口拒绝必须发生在感知与执行之前');
      assert.equal(store.list().length, initialTokens.size, '入口拒绝不得创建续跑档案');
    }

    const schemaCases = [
      { goal: undefined },
      { goal: null },
      { goal: 7 },
      { goal: '完成任务', success_criteria: '有效判据' },
      { goal: '完成任务', success_criteria: null },
      { goal: '完成任务', success_criteria: [undefined] },
      { goal: '完成任务', success_criteria: [null] },
      { goal: '完成任务', success_criteria: [7] },
    ];
    for (const args of schemaCases) {
      const before = captures;
      await assert.rejects(
        () => tool.execute(args),
        /goal|success_criteria/i,
        '结构非法必须在参数层显式拒绝',
      );
      assert.equal(captures, before, 'schema 拒绝必须发生在感知与执行之前');
      assert.equal(store.list().length, initialTokens.size, 'schema 拒绝不得创建续跑档案');
    }
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
  }
});

test('autonomous_run 保留 trim 后的 500 字符目标、200 字符判据和 256 条判据边界', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { throw new Error('边界用例在此终止'); },
    typeText: async () => { throw new Error('边界用例在此终止'); },
    scroll: async () => { throw new Error('边界用例在此终止'); },
    pressHotkey: async () => { throw new Error('边界用例在此终止'); },
  });
  let captures = 0;
  try {
    clearEnvKeys();
    resetGlmClient();
    const config = makeConfig();
    const deps: RuntimeDeps = {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => {},
    };
    const tool = createAutonomousRunTool(config, deps);
    const store = pilotStoreFor(config);
    const longGoal = 'g'.repeat(500);
    const longCriterion = 'c'.repeat(200);
    const maxCriteria = Array.from({ length: 256 }, (_, i) => `判据-${i}`);
    const cases = [
      { goal: `  ${longGoal}  `, success_criteria: [`  ${longCriterion}  `], expected: [longCriterion] },
      { goal: '二百五十六条判据', success_criteria: maxCriteria, expected: maxCriteria },
      { goal: '空数组使用目标判据', success_criteria: [], expected: ['空数组使用目标判据'] },
    ];
    for (const item of cases) {
      const tokens = new Set(store.list().map(run => run.token));
      const out = await runTool(tool, { goal: item.goal, success_criteria: item.success_criteria, max_steps: 1 });
      assert.equal(out.status, 'FAILED');
      assert.ok(captures > 0, '合法边界输入必须进入感知执行链');
      const created = store.list().filter(run => !tokens.has(run.token));
      assert.equal(created.length, 1);
      assert.equal(created[0].goal.goal, item.goal.trim());
      assert.deepEqual(created[0].goal.successCriteria, item.expected);
    }
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetAutonomousRunEvolution();
  }
});

test('autonomous_run 显式宿主策略覆盖内置 PolicyEngine，且决策进入 PilotStore', async (t) => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { assert.fail('escalate 不得物理点击'); },
    typeText: async () => { assert.fail('escalate 不得键入'); },
    scroll: async () => { assert.fail('escalate 不得滚动'); },
    pressHotkey: async () => { assert.fail('escalate 不得按键'); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    t.mock.method(PolicyEngine.prototype, 'decide', async () => {
      assert.fail('显式宿主策略在场时不得调用内置 PolicyEngine');
    });
    let decisions = 0;
    const policy: PolicyPort = {
      decide: async () => {
        decisions++;
        return {
          action: {
            kind: 'escalate',
            payload: { reason: 'host-policy-probe' },
            rationale: '宿主策略主动升级',
            expectedEffect: '停止探针并移交控制权',
            utility: 0,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      },
    };
    const config = makeConfig({ autonomyMaxSteps: 3, autonomyVlmWhenUncertain: false, autonomyW1FrameGate: false });
    const deps: AutonomousRunDeps = {
      capture: async () => pngA,
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => {},
      policy,
    };
    const out = await runTool(createAutonomousRunTool(config, deps), {
      goal: '宿主策略注入', success_criteria: ['never'], max_steps: 3,
    });
    assert.equal(decisions, 1);
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.match(out.state_anchor.error, /resume_token:/);
    const token = out.state_anchor.resume_token;
    assert.equal(typeof token, 'string');
    const record = pilotStoreFor(config).load(token);
    assert.ok(record);
    assert.equal(record.phase, 'acting');
    assert.equal(record.steps, 1);
    assert.equal(record.trajectory.length, 1);
    assert.equal(record.trajectory[0]?.kind, 'escalate');
    assert.equal(record.trajectory[0]?.rationale, '宿主策略主动升级');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
    resetAutonomousRunEvolution();
  }
});

test('autonomous_run 非法宿主策略在感知与铸档前 fail closed', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { assert.fail('非法策略不得物理点击'); },
    typeText: async () => { assert.fail('非法策略不得键入'); },
    scroll: async () => { assert.fail('非法策略不得滚动'); },
    pressHotkey: async () => { assert.fail('非法策略不得按键'); },
  });
  let captures = 0;
  try {
    clearEnvKeys();
    resetGlmClient();
    const config = makeConfig();
    const store = pilotStoreFor(config);
    const before = store.list().length;
    const deps: AutonomousRunDeps = {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => {},
      policy: {} as PolicyPort,
    };
    const out = await runTool(createAutonomousRunTool(config, deps), {
      goal: '非法策略注入', success_criteria: ['never'], max_steps: 1,
    });
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /policy injection|decide/i);
    assert.equal(captures, 0);
    assert.equal(store.list().length, before, '非法宿主策略不得创建续跑档案');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('autonomous_run 未注入策略时保持内置 PolicyEngine 默认路径', async (t) => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { /* 剧本键鼠：不改变假屏 */ },
    typeText: async () => { assert.fail('本用例不得键入'); },
    scroll: async () => { assert.fail('本用例不得滚动'); },
    pressHotkey: async () => { assert.fail('本用例不得按键'); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const decide = PolicyEngine.prototype.decide;
    let builtInCalls = 0;
    t.mock.method(PolicyEngine.prototype, 'decide', async function (this: PolicyEngine, ctx: Parameters<PolicyEngine['decide']>[0]) {
      builtInCalls++;
      return decide.call(this, ctx);
    });
    const config = makeConfig({ autonomyMaxSteps: 1, autonomyVlmWhenUncertain: false, autonomyW1FrameGate: false });
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [{ label: '任务启动', bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => {},
    };
    const out = await runTool(createAutonomousRunTool(config, deps), {
      goal: '完成任务演示', success_criteria: ['任务完成'], max_steps: 1,
    });
    assert.ok(builtInCalls > 0, '缺席策略必须调用内置 PolicyEngine');
    assert.equal(out.status, 'FAILED');
    const token = out.state_anchor.resume_token;
    assert.equal(typeof token, 'string');
    const record = pilotStoreFor(config).load(token);
    assert.ok(record);
    assert.equal(record.trajectory[0]?.kind, 'click');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
    resetAutonomousRunEvolution();
  }
});

test('Φ-I: happy path —— 点击推进、屏幕变化判 progress、逐步同帧复核判据命中 ⇒ achieved 锚点', async () => {
  const savedEnv = snapshotEnv();
  const clicks: Array<{ x: number; y: number; button: string }> = [];
  let clicked = false;
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number, button = 'left') => { clicks.push({ x, y, button }); clicked = true; },
    typeText: async () => { throw new Error('本用例不得键入'); },
    scroll: async () => { throw new Error('本用例不得滚动'); },
    pressHotkey: async () => { throw new Error('本用例不得按键'); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();

    // 变化向量取证：两张假屏的 dhash 汉明距离必须远超容差 3（确定性判变的前提）
    const [ha, hb] = [await dhashFn(pngA), await dhashFn(pngB)];
    assert.ok(hammingDistance(ha, hb) > 3, `假屏 dhash 距离须 >3（实测 ${hammingDistance(ha, hb)}）`);

    const wordsA = [{ label: '任务启动', bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, confidence: 0.9 }];
    const wordsB = [{ label: '任务完成', bbox: { x0: 60, y0: 200, x1: 180, y1: 240 }, confidence: 0.95 }];
    let captures = 0;
    let groundings = 0;
    let clock = 1_000;
    const deps: RuntimeDeps = {
      capture: async () => { captures++; return clicked ? pngB : pngA; },
      readWords: async buf => (buf === pngA ? wordsA : wordsB),
      criteriaRecheck: async () => clicks.length >= 3 ? '任务完成' : null,
      groundVlm: async () => { groundings++; return []; },
      now: () => (clock += 50),
      sleep: async () => { /* 零真睡 */ },
    };

    const tool = createAutonomousRunTool(makeConfig(), deps);
    const out = await runTool(tool, { goal: '完成任务演示', success_criteria: ['任务完成'] });

    // 锚点 JSON 结构四件套
    assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
    assert.equal(out.state_anchor.phase, 'achieved');
    assert.equal(out.state_anchor.steps, 3, '三步：progress → no_effect → no_effect+判据');
    assert.equal(out.state_anchor.criteria.met, 1);
    assert.equal(out.state_anchor.criteria.total, 1);
    assert.equal(out.state_anchor.escalated, false);
    assert.equal(out.state_anchor.verdict, 'healthy');
    assert.equal(out.state_anchor.score, 100);
    assert.ok(out.state_anchor.summary.includes('achieved'));
    assert.ok(Array.isArray(out.state_anchor.lessons));
    assert.ok(Array.isArray(out.state_anchor.next_run_advice) && out.state_anchor.next_run_advice.length >= 1);
    // 成功短轨迹 ⇒ 蒸馏技能入进化记忆（3 步 ≤ 12 步蒸馏门）
    assert.ok(out.state_anchor.distilled_skill, '短成功轨迹应蒸馏技能');
    assert.equal(out.state_anchor.distilled_skill.description, '自动技能：完成任务演示');
    // 进化读数第四件：末轮权重调整（EvolutionReport.weightAdjustments 同源透传）——
    // 成功轨迹 ⇒ click 策略获正奖励；机读面须齐整四件（lessons/advice/skill/adjustments）
    assert.ok(Array.isArray(out.state_anchor.weight_adjustments), 'weight_adjustments 须为数组（四件套齐整）');
    assert.ok(out.state_anchor.weight_adjustments.length >= 1, '成功短轨迹末轮应产生权重调整');
    for (const a of out.state_anchor.weight_adjustments) {
      assert.equal(typeof a.heuristic, 'string', '调整项 heuristic 须为字符串');
      assert.equal(typeof a.delta, 'number', '调整项 delta 须为数值');
      assert.equal(typeof a.reason, 'string', '调整项 reason 须为字符串');
    }
    const clickAdj = out.state_anchor.weight_adjustments.find((a: { heuristic: string }) => a.heuristic === 'click');
    assert.ok(clickAdj && clickAdj.delta > 0, '成功轨迹 click 策略应获正奖励（同源透传，非占位空数组）');
    // 审计读数四件齐整（SelfAuditReport: verdict/findings/score/advice）——findings/advice
    // 同源透传：healthy 裁决 ⇒ advice 必含保底条「轨迹健康，可蒸馏技能」（selfAudit.ts:19/28）
    assert.ok(Array.isArray(out.state_anchor.findings), 'findings 须为数组（审计四件齐整）');
    for (const f of out.state_anchor.findings) {
      assert.ok(['info', 'warn', 'critical'].includes(f.severity), 'finding severity 须合法');
      assert.equal(typeof f.code, 'string', 'finding code 须为字符串');
      assert.equal(typeof f.detail, 'string', 'finding detail 须为字符串');
    }
    assert.ok(Array.isArray(out.state_anchor.advice) && out.state_anchor.advice.length >= 1, 'advice 须非空数组');
    assert.ok(out.state_anchor.advice.includes('轨迹健康，可蒸馏技能'), 'healthy 裁决 ⇒ advice 保底条同源透传（非占位）');

    // 像素/归一化换算链取证（clickMouse.ts 同律）：
    // 快照中心 (150,120) / 快照宽高 (512,384) = (0.293, 0.3125) → ×屏幕 (1920,1080) = (563, 338)
    assert.equal(clicks.length, 3);
    assert.deepEqual(clicks[0], { x: 563, y: 338, button: 'left' });
    assert.ok(clicks.every(c => c.x >= 0 && c.x <= 1920 && c.y >= 0 && c.y <= 1080));

    // 零网络与截屏记账：3 次感知 + 3 次执行后验证 + 3 次真实物理边界新鲜度复核 = 9 次。
    // 生产执行器已声明内层守卫，自动环不得再为同一动作重复截屏。
    assert.equal(captures, 9);
    assert.equal(groundings, 3);
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Φ-II 宪法审批升级：sensitive 词 ⇒ ACTION_REQUIRED ───

test('Φ-II: 宪法审批升级 —— 目标含「发送」⇒ sensitive 不在白名单 ⇒ approval-required ⇒ ACTION_REQUIRED 零执行', async () => {
  const savedEnv = snapshotEnv();
  const clicks: Array<{ x: number; y: number }> = [];
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async (x: number, y: number) => { clicks.push({ x, y }); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [{ label: '发送', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => { /* 零真睡 */ },
    };
    const tool = createAutonomousRunTool(makeConfig(), deps);
    const out = await runTool(tool, { goal: '发送周报给主管' });

    assert.equal(out.status, 'ACTION_REQUIRED');
    assert.equal(out.state_anchor.reason, 'approval-required');
    assert.equal(out.state_anchor.escalate_reason, 'approval-required');
    assert.equal(out.state_anchor.escalated, true);
    assert.equal(out.state_anchor.steps, 0, '审批升级发生在执行前 —— 零步零执行');
    assert.equal(clicks.length, 0, '审批升级不得触碰键鼠');
    assert.ok(out.next_step.includes('human'));
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Φ-III error 风暴：执行连抛 ⇒ 步保险丝 aborted ⇒ toolErr + 进化入库 ───

test('Φ-III: error 风暴 —— system.clickMouse 连抛 ⇒ error 步累积 ⇒ 步保险丝 aborted ⇒ toolErr（锚点含教训路径）', async () => {
  const savedEnv = snapshotEnv();
  let attempts = 0;
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { attempts++; throw new Error('boom: 模拟键鼠管线故障'); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [{ label: '控制面板xyz', bbox: { x0: 80, y0: 80, x1: 240, y1: 130 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: (() => { let t = 1_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    };
    const tool = createAutonomousRunTool(makeConfig(), deps);
    const out = await runTool(tool, { goal: '打开控制面板xyz', max_steps: 3 });

    assert.equal(out.status, 'FAILED');
    assert.ok(String(out.state_anchor.error).includes('aborted'), `error 应含 aborted（实测 ${out.state_anchor.error}）`);
    assert.ok(String(out.state_anchor.error).includes('3'));
    assert.equal(attempts, 3, '三次尝试三次失败');
    assert.ok(/先行建议/.test(out.next_step), '失败路径的 next_step 应携带进化建议');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Φ-IV 进化读数：同签名失败第二次 ⇒ escalate 建议出现（跑一次聪明一次） ───

test('Φ-IV: 进化引擎二轮 —— 同签名失败第 2 次出现 ⇒ next_step 出现 escalate 建议（重复失败模式）', async () => {
  const savedEnv = snapshotEnv();
  let attempts = 0;
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { attempts++; throw new Error('boom-2'); },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [{ label: '网络设置zzz', bbox: { x0: 80, y0: 80, x1: 240, y1: 130 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: (() => { let t = 5_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    };
    const tool = createAutonomousRunTool(makeConfig(), deps);

    // 第一次同构失败（Φ-III 用的是另一 goal —— 本用例签名独立，两轮同签名）
    const run1 = await runTool(tool, { goal: '打开网络设置zzz', max_steps: 2 });
    assert.equal(run1.status, 'FAILED');
    assert.equal(attempts, 2);
    assert.ok(!/escalate 建议/.test(run1.next_step), '首败只入教训，不出 escalate 建议');

    const run2 = await runTool(tool, { goal: '打开网络设置zzz', max_steps: 2 });
    assert.equal(run2.status, 'FAILED');
    assert.equal(attempts, 4);
    assert.ok(/escalate 建议/.test(run2.next_step), '同签名第 2 次失败 ⇒ escalate 建议出现（勿原样重试）');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Φ-V 开关门：关 ⇒ toolErr；tools/index.ts 挂载门 regex ───

test('Φ-V: autonomyEnabled=false ⇒ toolErr；tools/index.ts 以 config.autonomyEnabled 守卫挂载', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const tool = createAutonomousRunTool(makeConfig({ autonomyEnabled: false }));
    const out = await runTool(tool, { goal: '任何目标' });
    assert.equal(out.status, 'FAILED');
    assert.ok(String(out.state_anchor.error).includes('disabled'));

    // 挂载门源码取证（与 vlm 挂载门测试同法）
    const toolsSrc = readFileSync(new URL('../src/tools/index.ts', import.meta.url), 'utf8');
    assert.match(
      toolsSrc,
      /if\s*\(config\.autonomyEnabled\)\s*\{\s*[^}]*createAutonomousRunTool/s,
      'autonomous_run 必须以 autonomyEnabled 条件挂载',
    );
    // 提示词注入门（src/index.ts order 14 段）同律在场
    const entrySrc = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    assert.match(entrySrc, /autonomy-run-rules', order: 14/, 'autonomy 提示词段须以 order 14 条件注入');
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Φ-VI buildAutonomyStack 规则映射与快照槽 ───

test('Φ-VI: buildAutonomyStack —— CSV→RiskTier[]、追加危险词、步数硬顶、快照槽就地补挂、perceive 真管线', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const config = makeConfig({
      autonomyAllowTiers: 'sensitive, benign, garbage',
      autonomyForbiddenKeywords: '机密文档, 机密文档',
      autonomyMaxSteps: 7,
    });
    const observedSteps: unknown[] = [];
    const onStep = (step: unknown): void => { observedSteps.push(step); };
    const deps: RuntimeDeps & Partial<Pick<import('../src/autonomy/index.ts').AutonomyDeps, 'onStep'>> = {
      capture: async () => pngA,
      readWords: async () => [{ label: '任务启动', bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: () => 42,
      sleep: async () => { /* 零真睡 */ },
      onStep,
    };
    const stack = buildAutonomyStack(config, deps);
    assert.equal(stack.onStep, onStep, '显式 onStep 旁观端口必须原样穿透铸栈');

    // 快照槽补挂回传（ΑΩ-R44 定谳最小变异面）：同一 deps 对象上出现（后续 createExecute({...deps}) 共享）
    assert.ok(deps.lastSnapshotRef, 'buildAutonomyStack 应补挂回传 lastSnapshotRef');
    assert.equal(deps.lastSnapshotRef!.current, null);

    // 规则映射：非法词剔除（保序）、危险词去重、步数硬顶透传
    const rules = (stack.constitution as AutonomyConstitution).rules;
    assert.deepEqual(rules.allowAutonomousTiers, ['sensitive', 'benign']);
    assert.deepEqual(rules.forbiddenKeywords, ['机密文档']);
    assert.equal(rules.maxTotalSteps, 7);

    // perceive 真管线：假截屏 → composeSnapshot（dhash/宽高/OCR 全息入账）
    const snap = await stack.perceive();
    assert.equal(snap.width, W);
    assert.equal(snap.height, H);
    assert.ok(typeof snap.dhash === 'string' && snap.dhash.length > 0);
    assert.equal(snap.textDigest, '任务启动');
    assert.equal(snap.elements.length, 1);
    assert.equal(snap.elements[0].source, 'local');
    assert.deepEqual(snap.elements[0].center, { x: 150, y: 120 });
    assert.equal(deps.lastSnapshotRef!.current, snap, '感知快照应写入共享槽');
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── ΑΩ-R44：buildAutonomyStack 入参纯化（浅拷贝铸栈 + 定谳最小变异面回写） ───

test('ΑΩ-R44①: 铸栈变异面钉死 —— 原 deps 恰新增定谳补挂键（不多不少）、已注入字段零覆盖', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    // 全注入向：全部可补挂位由调用方自带 ⇒ 铸栈后原对象零新增键、引用零覆盖
    const ownSlot: NonNullable<RuntimeDeps['lastSnapshotRef']> = { current: null };
    const ownObserver: NonNullable<RuntimeDeps['incrementalObserver']> = { current: null };
    const ownDrag: NonNullable<RuntimeDeps['drag']> = async () => ({ ok: true });
    const ownProbe: NonNullable<RuntimeDeps['probe']> = {
      hitTestPoint: async () => null, cursorKind: async () => null,
      sampleFrame: async () => null, frameDiff: async () => null, frameRowMeans: async () => null,
    };
    const ownFocus: NonNullable<RuntimeDeps['focus']> = {
      predicted: () => ({ x: 1, y: 1, extrapolated: true }),
      set: () => { /* 假件无操作 */ },
    };
    const ownW1: NonNullable<RuntimeDeps['w1']> = { steadyPollMs: 55 };
    const ownFocusedRect: NonNullable<RuntimeDeps['focusedElementRect']> = async () => null;
    const ownFrameHash: NonNullable<RuntimeDeps['preDispatchFrameHash']> = async () => '0'.repeat(64);
    const ownDispatchTimeout = 17;
    const full: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 42,
      sleep: async () => { /* 零真睡 */ },
      lastSnapshotRef: ownSlot,
      incrementalObserver: ownObserver,
      drag: ownDrag,
      probe: ownProbe,
      focus: ownFocus,
      focusedElementRect: ownFocusedRect,
      w1: ownW1,
      preDispatchFrameHash: ownFrameHash,
      preDispatchTimeoutMs: ownDispatchTimeout,
    };
    const keysFull = Object.keys(full).sort();
    buildAutonomyStack(makeConfig({ autonomyW1SteadyPollMs: 77 }), full);
    assert.deepEqual(Object.keys(full).sort(), keysFull, '全注入 ⇒ 原对象零新增键（副本承载、无补挂可回写）');
    assert.equal(full.lastSnapshotRef, ownSlot, '已注入快照槽零覆盖');
    assert.equal(full.incrementalObserver, ownObserver, '已注入观察槽零覆盖');
    assert.equal(full.drag, ownDrag, '已注入 drag 零覆盖');
    assert.equal(full.probe, ownProbe, '已注入 probe 零覆盖');
    assert.equal(full.focus, ownFocus, '已注入 focus 零覆盖');
    assert.equal(full.focusedElementRect, ownFocusedRect, '已注入独立焦点观察零覆盖');
    assert.equal(full.w1, ownW1, '已注入 w1 零覆盖（显式调参优先于 config 映射）');
    assert.equal(full.preDispatchFrameHash, ownFrameHash, '已注入派发前指纹零覆盖');
    assert.equal(full.preDispatchTimeoutMs, ownDispatchTimeout, '已注入派发前取证上限零覆盖');

    // 缺省向：裸 deps ⇒ 恰补挂回传六键（w1 无调参覆盖不挂；incrementalObserver
    // 总闸关不挂；preDispatchTimeoutMs 仅在显式调参时挂载）
    const bare: RuntimeDeps = { capture: async () => pngA };
    const keysBare = new Set(Object.keys(bare));
    buildAutonomyStack(makeConfig(), bare);
    assert.deepEqual(
      Object.keys(bare).filter(k => !keysBare.has(k)).sort(),
      ['drag', 'focus', 'focusedElementRect', 'lastSnapshotRef', 'preDispatchFrameHash', 'probe'],
      '缺省铸栈 ⇒ 变异面恰为定谳六键（不多不少）',
    );

    // 调参向：config 带有效 W1 键 ⇒ w1 亦进回传面
    const tuned: RuntimeDeps = { capture: async () => pngA };
    buildAutonomyStack(makeConfig({ autonomyW1SteadyPollMs: 77 }), tuned);
    assert.equal(tuned.w1?.steadyPollMs, 77, '调参键在场 ⇒ w1 补挂回传');

    // 总闸关向：autonomyW1Exec=false ⇒ probe/focus/focusedElementRect/w1 四缺席
    // （派发前指纹仍无条件回写，旧物理动作不得失去新鲜度闸）
    const off: RuntimeDeps = { capture: async () => pngA };
    const keysOff = new Set(Object.keys(off));
    buildAutonomyStack(makeConfig({ autonomyW1Exec: false }), off);
    assert.deepEqual(
      Object.keys(off).filter(k => !keysOff.has(k)).sort(),
      ['drag', 'lastSnapshotRef', 'preDispatchFrameHash'],
      'W1 总闸关 ⇒ 执行层四键缺席、安全新鲜度端口保留',
    );
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('D-G182③: targetWindowId 默认精确恢复、同窗零切换、显式 beforePerceive 优先、无 target 旧路径', async () => {
  const savedEnv = snapshotEnv();
  let foreground: { title: string | null; windowId?: string } | null = { title: 'other', windowId: 'win32:2' };
  const switches: string[] = [];
  const restoreSystem = patchSystem({
    getForegroundWindowIdentity: async () => foreground,
    switchWindowById: async (id: string) => {
      switches.push(id);
      foreground = { title: 'target', windowId: id };
      return { method: 'native', matched: 'target', windowId: id };
    },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps = { capture: async () => pngA, targetWindowId: 'win32:1' } as RuntimeDeps & { targetWindowId?: string };
    const stack = buildAutonomyStack(makeConfig(), deps) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    assert.equal(typeof stack.beforePerceive, 'function');
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:1']);
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:1'], '目标已在前台时不得重复切窗');

    let explicitCalls = 0;
    const ownBeforePerceive = async (): Promise<void> => { explicitCalls++; };
    const explicitDeps = {
      capture: async () => pngA,
      targetWindowId: 'win32:1',
      beforePerceive: ownBeforePerceive,
    } as RuntimeDeps & { targetWindowId?: string; beforePerceive?: () => Promise<void> };
    const explicitStack = buildAutonomyStack(makeConfig(), explicitDeps) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    assert.equal(explicitStack.beforePerceive, ownBeforePerceive);
    await explicitStack.beforePerceive!();
    assert.equal(explicitCalls, 1);
    assert.deepEqual(switches, ['win32:1'], '显式宿主端口优先于默认窗口恢复');

    const legacyStack = buildAutonomyStack(makeConfig(), { capture: async () => pngA }) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    assert.equal(legacyStack.beforePerceive, undefined, '无 targetWindowId 时保持旧路径');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('D-G156: targetWindowId 接受同进程 owner 的模态对话框，并在无关前台出现时恢复当前模态', async () => {
  const savedEnv = snapshotEnv();
  let foreground: { title: string | null; windowId?: string; ownerWindowId?: string; isModal?: boolean } | null = {
    title: '打开', windowId: 'win32:2', ownerWindowId: 'win32:1', isModal: true,
  };
  let modalAvailable = true;
  const switches: string[] = [];
  const restoreSystem = patchSystem({
    getForegroundWindowIdentity: async () => foreground,
    switchWindowById: async (id: string) => {
      switches.push(id);
      if (id === 'win32:2' && !modalAvailable) throw new Error('modal window is gone');
      foreground = id === 'win32:2'
        ? { title: '打开', windowId: id, ownerWindowId: 'win32:1', isModal: true }
        : { title: 'target', windowId: id };
      return { method: 'native', matched: foreground.title, windowId: id };
    },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps = { capture: async () => pngA, targetWindowId: 'win32:1' } as RuntimeDeps & {
      activeTargetWindowId?: () => string | undefined;
    };
    const stack = buildAutonomyStack(makeConfig(), deps) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    assert.equal(typeof deps.activeTargetWindowId, 'function');
    await stack.beforePerceive!();
    assert.deepEqual(switches, [], '已绑定的模态对话框不得被拉回主窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:2');

    foreground = { title: 'other', windowId: 'win32:3' };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2'], '无关前台应精确恢复当前模态对话框');
    assert.equal(deps.activeTargetWindowId!(), 'win32:2');

    foreground = { title: 'owned non-modal', windowId: 'win32:2', ownerWindowId: 'win32:1', isModal: false };
    modalAvailable = false;
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2', 'win32:2', 'win32:1'], '当前模态失效后应回退主窗，非模态不得继承目标身份');
    assert.equal(deps.activeTargetWindowId!(), 'win32:1');

    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2', 'win32:2', 'win32:1'], '主窗已在前台时不得重复切窗');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('D-G158: targetWindowId 接受嵌套模态对话框链，并在无关前台出现时恢复当前模态', async () => {
  const savedEnv = snapshotEnv();
  let foreground: { title: string | null; windowId?: string; ownerWindowId?: string; isModal?: boolean } | null = {
    title: '另存为', windowId: 'win32:2', ownerWindowId: 'win32:1', isModal: true,
  };
  const switches: string[] = [];
  const restoreSystem = patchSystem({
    getForegroundWindowIdentity: async () => foreground,
    switchWindowById: async (id: string) => {
      switches.push(id);
      foreground = id === 'win32:3'
        ? { title: '确认另存为', windowId: id, ownerWindowId: 'win32:2', isModal: true }
        : id === 'win32:2'
          ? { title: '另存为', windowId: id, ownerWindowId: 'win32:1', isModal: true }
          : { title: 'target', windowId: id };
      return { method: 'native', matched: foreground.title, windowId: id };
    },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps = { capture: async () => pngA, targetWindowId: 'win32:1' } as RuntimeDeps & {
      activeTargetWindowId?: () => string | undefined;
    };
    const stack = buildAutonomyStack(makeConfig(), deps) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    await stack.beforePerceive!();
    assert.deepEqual(switches, [], '一级模态不得被拉回主窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:2');

    foreground = { title: '确认另存为', windowId: 'win32:3', ownerWindowId: 'win32:2', isModal: true };
    await stack.beforePerceive!();
    assert.deepEqual(switches, [], 'owner 指向已绑定一级模态的二级确认框不得被拉回主窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:3');

    foreground = { title: '另存为', windowId: 'win32:2', ownerWindowId: 'win32:1', isModal: true };
    await stack.beforePerceive!();
    assert.deepEqual(switches, [], '确认框关闭后返回已绑定一级模态不得切窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:2');

    foreground = { title: 'other', windowId: 'win32:4' };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2'], '无关前台应精确恢复当前一级模态');
    assert.equal(deps.activeTargetWindowId!(), 'win32:2');

    foreground = { title: 'stale nested modal', windowId: 'win32:3', ownerWindowId: 'win32:2', isModal: true };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2'], '已绑定一级模态仍是合法活动身份，不因无关前台清空');
    assert.equal(deps.activeTargetWindowId!(), 'win32:3');

    foreground = { title: 'other', windowId: 'win32:4' };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:2', 'win32:3'], '无关前台再次出现时恢复最新确认框');
    assert.equal(deps.activeTargetWindowId!(), 'win32:3');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('D-G160: 无关前台出现时优先恢复当前嵌套模态，模态失效后回退主窗', async () => {
  const savedEnv = snapshotEnv();
  let foreground: { title: string | null; windowId?: string; ownerWindowId?: string; isModal?: boolean } | null = {
    title: '另存为', windowId: 'win32:2', ownerWindowId: 'win32:1', isModal: true,
  };
  let confirmationClosed = false;
  const switches: string[] = [];
  const restoreSystem = patchSystem({
    getForegroundWindowIdentity: async () => foreground,
    switchWindowById: async (id: string) => {
      switches.push(id);
      if (id === 'win32:3' && confirmationClosed) throw new Error('confirmation window is gone');
      foreground = id === 'win32:3'
        ? { title: '确认另存为', windowId: id, ownerWindowId: 'win32:2', isModal: true }
        : { title: 'target', windowId: id };
      return { method: 'native', matched: foreground.title, windowId: id };
    },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps = { capture: async () => pngA, targetWindowId: 'win32:1' } as RuntimeDeps & {
      activeTargetWindowId?: () => string | undefined;
    };
    const stack = buildAutonomyStack(makeConfig(), deps) as ReturnType<typeof buildAutonomyStack> & {
      beforePerceive?: () => Promise<void>;
    };
    await stack.beforePerceive!();
    foreground = { title: '确认另存为', windowId: 'win32:3', ownerWindowId: 'win32:2', isModal: true };
    await stack.beforePerceive!();
    assert.equal(deps.activeTargetWindowId!(), 'win32:3');

    foreground = { title: 'other', windowId: 'win32:4' };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:3'], '无关前台应优先恢复当前确认框，而非主窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:3');

    confirmationClosed = true;
    foreground = { title: 'other', windowId: 'win32:4' };
    await stack.beforePerceive!();
    assert.deepEqual(switches, ['win32:3', 'win32:3', 'win32:1'], '确认框失效后应精确回退主窗');
    assert.equal(deps.activeTargetWindowId!(), 'win32:1');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('ΑΩ-R44②: 同一 deps 两次铸栈 —— 补挂槽跨铸复用不重铸（互不污染）、两次产物行为等价', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [{ label: '任务启动', bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, confidence: 0.9 }],
      groundVlm: async () => [],
      now: () => 42,
      sleep: async () => { /* 零真睡 */ },
    };
    // 首铸：补挂回传在场，真感知管线产快照并写入共享槽
    const stack1 = buildAutonomyStack(makeConfig(), deps);
    const slot1 = deps.lastSnapshotRef;
    const drag1 = deps.drag;
    const probe1 = deps.probe;
    const focus1 = deps.focus;
    assert.ok(slot1 && drag1 && probe1 && focus1, '首铸补挂回传在场');
    const snap1 = await stack1.perceive();
    assert.equal(slot1.current, snap1, '首铸感知写入共享槽');

    // 二铸（同一 deps）：只填缺席位 ⇒ 首铸补挂的槽/端口原样复用（引用恒等、
    // 不被重铸顶掉 ⇒ 两栈共享同一只快照槽，零新增键 —— 互不污染）
    const keysBefore2nd = new Set(Object.keys(deps));
    const stack2 = buildAutonomyStack(makeConfig(), deps);
    assert.equal(deps.lastSnapshotRef, slot1, '二铸复用首铸快照槽（不重铸）');
    assert.equal(deps.drag, drag1, '二铸复用首铸 drag 端口');
    assert.equal(deps.probe, probe1, '二铸复用首铸 probe 端口');
    assert.equal(deps.focus, focus1, '二铸复用首铸 focus 端口');
    assert.deepEqual(
      Object.keys(deps).filter(k => !keysBefore2nd.has(k)),
      [],
      '二铸零新增键（首铸补挂面即稳态变异面）',
    );

    // 两次产物行为等价：宪法规则逐键同、感知同像同指纹同摘要、共享槽同步、
    // 免看门控端口同图同指纹
    const rules1 = (stack1.constitution as AutonomyConstitution).rules;
    const rules2 = (stack2.constitution as AutonomyConstitution).rules;
    assert.deepEqual(rules2, rules1, '两次铸栈的宪法规则逐键等价');
    const snap2 = await stack2.perceive();
    assert.equal(snap2.dhash, snap1.dhash, '同像 ⇒ 同指纹');
    assert.equal(snap2.textDigest, snap1.textDigest, '同像 ⇒ 同文本摘要');
    assert.equal(deps.lastSnapshotRef!.current, snap2, '二铸感知写同一只共享槽');
    assert.equal(slot1.current, snap2, '首铸槽视角亦见（跨栈共享单例语义）');
    assert.equal(await stack1.frameHash!(), await stack2.frameHash!(), '两栈 frameHash 同图同指纹（行为等价）');
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});
