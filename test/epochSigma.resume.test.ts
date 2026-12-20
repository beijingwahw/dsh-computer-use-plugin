// test/epochSigma.resume.test.ts
// 纪元 Σ（Σ-3 断点续跑）：autonomous_run 铸档（PilotStore）+ autonomy_resume 复活续跑。
// 全离线注入（与 autonomy.integration.test.ts 同法）：sharp 渐变 PNG 假截屏
// 「前半世界 pngA（含开门标记）/ 后半世界 pngB（含关门标记）」—— 假世界可脚本化
// 「前半步保险丝中止（判据半成）、后半续跑达成」；system 键鼠 monkey-patch；零网络。
// 覆盖：
//   Σ-3① 小 maxSteps 中止 ⇒ 锚点含 resume_token；档案可 load（aborted + 判据半成）
//   Σ-3② autonomy_resume 续跑 ⇒ 后半达成 achieved；历史 met 只作待复核主张，
//          终局帧必须同时含开门/关门标记（跨帧并集不再授权完成）
//   Σ-3③ token 不存在 ⇒ toolErr
//   Σ-3④ 已 done 的 token ⇒ toolErr（已完成无需续）
//   Σ-3⑤ tracePath 落盘往返：begin/step/finish 后 new PilotStore(path) load/list 复原
//   Σ-3⑥ autonomyEnabled=false ⇒ 两工具均 toolErr；tools/index.ts 挂载门源码正则
//   Σ-3⑧⑨⑩ ΑΩ-R17 档案有界：超限驱逐最旧已完成（进行中永不驱逐、恰在上限
//          不抖动）、tmp+rename 快照压缩重写可再恢复、缺省 500 端到端 +
//          被驱逐 token 经 autonomy_resume 诚实拒绝（老令牌过期是设计）
//   Σ-3⑪ steer B 修订后续跑：criteriaStatus 最新文本重铸判据，旧判据/旧状态
//          不得借同下标复活；修订后新 OCR 仍可真实达成
//   Σ-3⑫ 损坏/截断判据账 fail-closed：不得静默丢要求或回退出生时旧判据
//   Σ-3⑬ 判据账即时事件：amend 后零步落盘，新 PilotStore 重放不丢修订
//   Σ-3⑭ 修订后 met/violated 均按文本回放，met 须当前帧复核；源码锁死无跨文本序号回退
//   Σ-3⑮⑯⑰ 非法 criteria 事件/坏快照/完整坏行都必须留 corruption 并拒绝续跑
//   Σ-3㉜㉝㉞㉟㉠ 语义更新与判据账原子入档、16 条解释史与 4096 ID 去重账分离；
//          满额拒新、损坏 fail-closed，续跑重投不重复应用/持久化/确认
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { observedButton } from './lib/observedButton';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../src/config.ts';
import { resetGlmClient } from '../src/vlm/index.ts';
import { createAutonomousRunTool, pilotStoreFor } from '../src/tools/autonomousRun.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';
import { PilotStore, GoalStateMachine, PolicyEngine, type RuntimeDeps } from '../src/autonomy/index.ts';
import { recordVerifiedFact, resetVerifiedFactsForTests } from '../src/verifiedFacts.ts';
import { gradientPng } from './lib/imageFixtures.ts';

// ─── 环境卫兵：GLM 全键清空 + 单例重置（PolicyEngine 咨询臂零网络） ───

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

/** 全量默认 autonomy 配置（Σ 字段齐备，可局部覆盖） */
function makeConfig(over: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 24,
    autonomyTimeBudgetSec: 300,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: true,
    autonomyForbiddenKeywords: '',
    autonomyTracePath: '',
    ...over,
  } as Config;
}

/** system 键鼠 monkey-patch（恢复器还原原样） */
type SystemPatch = Partial<Record<'clickMouse' | 'typeText' | 'scroll' | 'pressHotkey' | 'getScreenSize', unknown>>;
const patchSystem = installPatch<SystemPatch>;

/** 工具执行捷径 */
type ToolLike = { execute: (a: unknown, e: unknown) => Promise<unknown> };
async function runTool(tool: ToolLike, args: unknown): Promise<any> {
  return JSON.parse(String(await tool.execute(args, undefined)));
}

// ─── 脚本化假世界：前半 pngA（开门标牌在场）/ 后半 pngB（关门标牌在场） ───
// W9-1（D-G9 收口适配）：世界标签由「开门标记/关门标记」改为「开门标牌/关门标牌」
// —— 判据「开门标记」对「关门标记」编辑距离 1 ≤ ⌈4/6⌉，runtime 换用
// evaluateCriteria 肯定面 fuzzy 后旧夹具即误命中 met（D-G9 立法意图），「前半
// 双判据缺一 ⇒ 步保险丝中止」的夹具前提被翻转。加区分字后：本世界距 1 仍命中
//（fuzzy 立法面照常取证）、异世界距 2 > 容差严格不命中（严格例保留），且与
// 元素「开门标牌/关门标牌」的 2-gram 候选动态（判据匹配点击）完整保真。

const W = 512;
const H = 384;
const pngA = await gradientPng(W, H, false); // 横渐变 —— 前半世界
const pngB = await gradientPng(W, H, true);  // 纵渐变 —— 后半世界

// 这些用例需要可点击的控件。纯 OCR “开门标牌”不能凭共享的“门标”
// 代替“关门标记”。仅在此提供同位置的按钮角色，判据仍独立读取原文字。
const wordsA = [
  { label: '开门标牌', bbox: { x0: 100, y0: 100, x1: 200, y1: 140 }, confidence: 0.9 },
  { label: '任务界面', bbox: { x0: 300, y0: 300, x1: 420, y1: 340 }, confidence: 0.8 },
];
const wordsB = [
  { label: '关门标牌', bbox: { x0: 60, y0: 200, x1: 180, y1: 240 }, confidence: 0.95 },
  { label: '任务界面', bbox: { x0: 300, y0: 300, x1: 420, y1: 340 }, confidence: 0.8 },
];
// 判据回放的取证前提：后半世界 OCR 永不含「开门标记」（W9-1：关门标牌与开门
// 标记编辑距离 2 > ⌈4/6⌉ —— fuzzy 亦不命中）—— 续跑的 achieved 只能来自回放
assert.ok(!wordsB.some(w => w.label.includes('开门标记')), '后半世界不得含开门标记（回放取证前提）');

/** 第一半世界的物理键鼠：全 no-op（屏幕由 capture 脚本控制，物理点击不改变世界） */
function patchInertSystem(onClick?: () => void): () => void {
  return patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { onClick?.(); /* 默认剧本键鼠不落世界；显式回调仅用于制造一次真实画面变化 */ },
    scroll: async () => { /* 剧本键鼠：滚动不落世界 */ },
    typeText: async () => { throw new Error('本套用例不得键入'); },
    pressHotkey: async () => { throw new Error('本套用例不得按键'); },
  });
}

/** 跨用例血脉：Σ-3① 铸出的 token（② 续跑、④ 复跑拒绝共用） */
let tokenA = '';

// ─── Σ-3① 小 maxSteps 中止 ⇒ 锚点含 resume_token；档案可 load ───

test('Σ-3①: maxSteps=3 前半世界步保险丝中止 ⇒ FAILED 携 resume_token；档案步账/判据账落定', async () => {
  const savedEnv = snapshotEnv();
  let frame = pngA;
  const restoreSystem = patchInertSystem(() => { frame = pngB; });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => frame,
      // 首击只改变像素指纹，文字仍保持前半世界；后续同屏点击如实 no_effect。
      readWords: async () => wordsA,
      groundVlm: async () => [observedButton(wordsA[0]!)],
      now: (() => { let t = 1_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    };

    const tool = createAutonomousRunTool(makeConfig(), deps);
    // W9-1（D-G9 收口适配）：判据保持「开门标记/关门标记」不变，世界标签已改
    // 「开门标牌」—— 判据「关门标记」对「开门标牌 任务界面」编辑距离 2 >
    // ⌈4/6⌉=1，fuzzy 严格不命中（严格例保留）；判据「开门标记」对「开门标牌」
    // 距 1 ≤ 1 ⇒ fuzzy 命中 met（D-G9 立法面照常取证）。
    const out = await runTool(tool, {
      goal: '开关门流程演示',
      success_criteria: ['开门标记', '关门标记'],
      max_steps: 3,
    });

    // 终局 aborted：toolErr（B-4 工厂只透传 error 文本）—— 令牌以 resume_token: <token> 内嵌；
    // 锚点四件套语义在 error/next_step 文本中齐备
    assert.equal(out.status, 'FAILED');
    assert.ok(String(out.state_anchor.error).includes('aborted'));
    assert.ok(String(out.state_anchor.error).includes('3'), '步账随 summary 在场');
    assert.ok(String(out.state_anchor.error).includes('1/2'), '判据账随 summary 在场（前半核得 1/2）');
    assert.equal(out.state_anchor.criteria, undefined, 'FAILED 结果不携带锚点对象（工厂契约）');
    const tokenMatch = String(out.state_anchor.error).match(/resume_token: (AUTO-[0-9a-f]{8})/);
    assert.ok(tokenMatch, 'error 文本携带 resume_token（FAILED 态的可续跑令牌）');
    assert.ok(String(out.next_step).includes('autonomy_resume'), 'next_step 提示可续跑');

    // 档案可 load（缺省内存档 —— autonomyTracePath 空也工作）
    tokenA = tokenMatch![1]!;
    const rec = pilotStoreFor(makeConfig()).load(tokenA);
    assert.ok(rec, '档案在库');
    assert.equal(rec!.status, 'aborted');
    assert.equal(rec!.phase, 'aborted');
    assert.equal(rec!.steps, 3);
    assert.equal(rec!.goal.goal, '开关门流程演示');
    assert.deepEqual(rec!.goal.successCriteria, ['开门标记', '关门标记']);
    assert.equal(rec!.goal.maxSteps, 3);
    assert.equal(rec!.trajectory.length, 3, '轨迹摘要逐步入档');
    assert.ok(
      rec!.trajectory.every(s => s.kind === 'click' && s.label === '开门标牌'),
      '前半世界三步全为点击「开门标牌」（判据匹配候选的确定性选择）',
    );
    const open = rec!.criteriaStatus.find(c => c.criterion === '开门标记');
    const close = rec!.criteriaStatus.find(c => c.criterion === '关门标记');
    assert.equal(open?.status, 'met', '开门标记 已核得（对「开门标牌」fuzzy 距 1 ≤ ⌈4/6⌉）');
    assert.equal(close?.status, 'unverified', '关门标记 未核（对「开门标牌」距 2 > 容差 —— 严格例，留给续跑）');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3② autonomy_resume 续跑 ⇒ 后半同帧达成；历史 met 必须由终局帧复核 ───

test('Σ-3②: 续跑后半世界同时含开门/关门标记 ⇒ achieved —— 同帧复核 + 原档案累计', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngB, // 后半世界登场，终局帧同时保留开门/关门标记
      readWords: async buf => (buf === pngA ? wordsA : [...wordsB, wordsA[0]!]),
      groundVlm: async () => [observedButton(wordsB[0]!)],
      now: (() => { let t = 9_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    };

    const resume = createAutonomyResumeTool(makeConfig(), deps);
    const out = await runTool(resume, { token: tokenA });

    // achieved：唯一路径 = 开门标记（回放）+ 关门标记（续跑第三次抽查核得）全 met
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.phase, 'achieved');
    assert.equal(out.state_anchor.criteria.met, 2);
    assert.equal(out.state_anchor.criteria.total, 2);

    // 同帧复核：历史开门标记在首步执行后的新鲜 OCR 中再次证真，关门标记同时命中。
    const rec = pilotStoreFor(makeConfig()).load(tokenA);
    assert.ok(rec);
    assert.equal(rec!.status, 'done');
    assert.equal(rec!.phase, 'achieved');
    assert.equal(rec!.steps, 4, '断点前后同档累计：3 + 1（同帧复核后即达成）');
    assert.equal(rec!.trajectory.length, 4);
    assert.ok(
      rec!.trajectory.slice(0, 3).every(s => s.label === '开门标牌'),
      '前半轨迹原样保留（断点前步账不动）',
    );
    assert.ok(
      rec!.trajectory.slice(3).every(s => s.label === '关门标牌'),
      '后半续跑轨迹追加（判据匹配转向唯一未核的关门标记）',
    );
    assert.ok(rec!.criteriaStatus.every(c => c.status === 'met'), '历史主张与续跑证据在同一终局帧全部成立');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3⑱ resume 恢复动作史与连续步号；摘要不得吞审计元数据或动作秘密 ───

test('Σ-3⑱: autonomy_resume 同律消费显式宿主策略并覆盖内置 PolicyEngine', async (t) => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-host-policy-'));
  try {
    clearEnvKeys();
    resetGlmClient();
    const tracePath = join(dir, 'runs.jsonl');
    const cfg = makeConfig({ autonomyTracePath: tracePath, autonomyW1FrameGate: false });
    const criterion = 'never';
    const seed = new PilotStore(tracePath);
    const token = seed.begin({ goal: '宿主策略续跑', successCriteria: [criterion], maxSteps: 1 }, 1_000);
    assert.ok(token);
    assert.equal(seed.finish(token, 'aborted', '历史断点', 1_100, [{ criterion, status: 'unverified' }]), true);

    t.mock.method(PolicyEngine.prototype, 'decide', async () => {
      assert.fail('显式宿主策略在场时续跑不得调用内置 PolicyEngine');
    });
    let decisions = 0;
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => pngA,
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 2_000,
      sleep: async () => {},
      policy: {
        decide: async () => {
          decisions++;
          return {
            action: {
              kind: 'escalate',
              payload: { reason: 'host-resume-policy' },
              rationale: '续跑宿主策略升级',
              expectedEffect: '停止续跑并移交控制权',
              utility: 0,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        },
      },
    });
    const out = await runTool(resume, { token });
    assert.equal(decisions, 1);
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.match(out.state_anchor.error, /resume_token:/);
    const record = new PilotStore(tracePath).load(token);
    assert.ok(record);
    assert.equal(record.phase, 'acting');
    assert.equal(record.steps, 1);
    assert.equal(record.trajectory.length, 1);
    assert.equal(record.trajectory[0]?.kind, 'escalate');
    assert.equal(record.trajectory[0]?.rationale, '续跑宿主策略升级');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Σ-3⑱ resume 恢复动作史与连续步号；摘要不得吞审计元数据或动作秘密 ───

test('Σ-3⑱: 落盘档案 resume 保留旧动作史/去重键/审计元数据，续跑步号连续且不落动作秘密', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-resume-history-'));
  try {
    clearEnvKeys();
    resetGlmClient();
    const tracePath = join(dir, 'runs.jsonl');
    const cfg = makeConfig({ autonomyTracePath: tracePath, autonomyW1FrameGate: false });
    const criterion = '永远不会出现的完成标记';
    const secret = 'typed-secret-must-not-persist';
    const oldAction = {
      ...{
        kind: 'click',
        target: { bbox: { x0: 1, y0: 2, x1: 30, y1: 40 }, center: { x: 15, y: 21 }, label: '旧入口' },
        rationale: '打开旧入口并核对回执',
        expectedEffect: '旧入口页面出现',
        utility: 0.7,
        riskTier: 'benign' as const,
      },
      payload: { text: secret, criterion },
    };
    const oldStep = {
      stepIndex: 0,
      action: oldAction,
      outcome: 'no_effect',
      snapshotDhash: 'old-frame-dhash',
      effectiveRiskTier: 'sensitive' as const,
      at: 1_000,
    };
    const seeder = new PilotStore(tracePath);
    const token = seeder.begin({ goal: '恢复历史后续跑', successCriteria: [criterion], maxSteps: 1 }, 900);
    assert.ok(token);
    assert.equal(seeder.recordStep(token, oldStep, [{ criterion, status: 'unverified' }]), true);
    assert.equal(seeder.finish(token, 'aborted', '历史断点', 1_100, [{ criterion, status: 'unverified' }]), true);

    const tried: string[][] = [];
    let resumedCriterion: string | undefined;
    const store = pilotStoreFor(cfg);
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => pngA,
      readWords: async () => wordsA,
      groundVlm: async () => [],
      now: (() => { let t = 2_000; return () => (t += 50); })(),
      sleep: async () => {},
      policy: { decide: async ctx => {
        const criterionIdentity = ctx.history[0]?.action.payload?.criterion;
        resumedCriterion = typeof criterionIdentity === 'string' ? criterionIdentity : undefined;
        return {
          action: { kind: 'escalate', rationale: 'stop after resume', expectedEffect: 'stop', utility: 0, riskTier: 'benign' },
          uncertain: false,
          degraded: false,
        };
      } },
      branchLedger: {
        record: (_options, ctx) => { tried.push([...(ctx.triedActionKeys ?? [])]); },
        generateCard: () => null,
      },
    });
    const out = await runTool(resume, { token });
    assert.equal(out.status, 'FAILED');
    assert.match(String(out.state_anchor.error), /resume_token:/);

    assert.deepEqual(tried[0], ['click:旧入口'], '真实 resume 岔路账看到断点前的动作键');
    assert.equal(resumedCriterion, criterion, 'resume 只恢复判据身份，不恢复可执行 payload');
    for (const loaded of [store.load(token), new PilotStore(tracePath).load(token)]) {
      assert.ok(loaded);
      assert.deepEqual(loaded!.trajectory.map(s => s.stepIndex), [0, 1], '内存档与磁盘重放均连续步号');
      assert.equal(loaded!.trajectory[0]!.rationale, oldAction.rationale, '审计理由跨重放保留');
      assert.equal(loaded!.trajectory[0]!.criterion, criterion, '判据身份跨重放保留');
      assert.equal(loaded!.trajectory[0]!.effectiveRiskTier, 'sensitive', '宪法风险盖章跨重放保留');
      assert.equal(loaded!.trajectory[0]!.snapshotDhash, 'old-frame-dhash', '审计帧指纹跨重放保留');
      assert.ok(!JSON.stringify(loaded!.trajectory).includes(secret), '动作 payload/键入秘密不得入档');
    }
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Σ-3③ token 不存在 ⇒ toolErr ───

test('Σ-3③: token 不存在 ⇒ toolErr（错误信息携带 token 与落盘指引）', async () => {
  const resume = createAutonomyResumeTool(makeConfig());
  const out = await runTool(resume, { token: 'AUTO-0badc0de' });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /AUTO-0badc0de/, '错误信息携带 token');
  assert.match(String(out.next_step), /autonomyTracePath|autonomous_run/, '指引回 autonomous_run / 落盘配置');
});

// ─── Σ-3④ 已 done 的 token ⇒ toolErr ───

test('Σ-3④: 已 done 的 token ⇒ toolErr（已完成无需续跑）', async () => {
  const resume = createAutonomyResumeTool(makeConfig());
  const out = await runTool(resume, { token: tokenA });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /already done/, '明确拒绝已完成档案');
  assert.match(String(out.next_step), /autonomous_run/, '指引开新跑');
});

// ─── Σ-3⑪ steer B 修订后的档案判据文本优先于出生时旧 spec ───

test('Σ-3⑪: 修订后续跑不复活旧判据；旧 OCR 不授权，修订 OCR 可真实达成', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  try {
    clearEnvKeys();
    resetGlmClient();
    resetVerifiedFactsForTests();
    const cfg = makeConfig({ autonomyW1FrameGate: false });
    const store = pilotStoreFor(cfg);
    const legacy = 'legacy approval marker';
    const revised = `${legacy} — revised receipt visible`;
    const fingerprint = '0000000000000000';
    recordVerifiedFact({
      criterion: `text:${legacy}`,
      kind: 'expected_text',
      fingerprint,
      evidenceRef: 'pre-amendment-world-evidence',
    }, Date.now());
    const token = store.begin(
      // 两步中止避免把三次连续 no_effect 的宪法卡死状态带入 fresh 续跑；
      // 本用例考核判据修订，不考核僵局升级。
      { goal: '核验修订后的当前屏幕', successCriteria: [legacy], maxSteps: 2 },
      1_000,
    );
    store.finish(token, 'aborted', 'steer B 修订后中断', 1_100, [
      { criterion: revised, status: 'unverified' },
    ]);

    let frame = pngA;
    let words = [{ label: legacy, bbox: { x0: 100, y0: 100, x1: 400, y1: 150 }, confidence: 0.99 }];
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => frame,
      dhashOf: async () => fingerprint,
      readWords: async () => words,
      groundVlm: async () => [],
      now: (() => { let t = 2_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    });

    const stale = await runTool(resume, { token });
    assert.equal(stale.status, 'FAILED', '旧 OCR 不得让修订判据提前达成');
    const interrupted = store.load(token)!;
    assert.equal(interrupted.criteriaStatus[0]!.criterion, revised, '续跑后仍保留修订文本');
    assert.equal(interrupted.criteriaStatus[0]!.status, 'unverified', '旧 OCR 不构成修订主张的证据');

    frame = pngB;
    words = [{ label: revised, bbox: { x0: 100, y0: 100, x1: 400, y1: 150 }, confidence: 0.99 }];
    const fresh = await runTool(resume, { token });
    assert.equal(fresh.status, 'SUCCESS', '修订后的新 OCR 可经正常判据通道达成');
    assert.equal(fresh.state_anchor.criteria.met, 1);
    const completed = store.load(token)!;
    assert.equal(completed.criteriaStatus[0]!.criterion, revised);
    assert.equal(completed.criteriaStatus[0]!.status, 'met');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
    resetVerifiedFactsForTests();
  }
});

// ─── Σ-3⑫ 判据账完整性：截断不丢要求，全坏不复活旧 spec ───

test('Σ-3⑫: 截断或全坏的判据账必须 fail-closed，不得缩小目标或复活旧判据', async () => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  try {
    clearEnvKeys();
    resetGlmClient();
    const cfg = makeConfig();
    const store = pilotStoreFor(cfg);
    const shortened = store.begin(
      { goal: '两条不可丢的要求', successCriteria: ['alpha receipt', 'beta receipt'], maxSteps: 1 },
      1_000,
    );
    store.finish(shortened, 'aborted', '损坏账', 1_100, [
      { criterion: 'alpha receipt', status: 'met' },
      null,
    ] as any);
    const emptied = store.begin(
      { goal: '旧判据不得复活', successCriteria: ['legacy claim'], maxSteps: 1 },
      2_000,
    );
    store.finish(emptied, 'aborted', '全坏账', 2_100, [null] as any);

    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => pngA,
      readWords: async () => [{ label: 'legacy claim', bbox: { x0: 100, y0: 100, x1: 300, y1: 150 }, confidence: 0.99 }],
      groundVlm: async () => [],
      now: (() => { let t = 3_000; return () => (t += 50); })(),
      sleep: async () => { /* 零真睡 */ },
    });

    const shortOut = await runTool(resume, { token: shortened });
    assert.equal(shortOut.status, 'FAILED');
    assert.match(String(shortOut.state_anchor.error), /incomplete or invalid criterion ledger/);
    assert.match(String(shortOut.state_anchor.error), /expected 2.*got 1/);

    const emptyOut = await runTool(resume, { token: emptied });
    assert.equal(emptyOut.status, 'FAILED');
    assert.match(String(emptyOut.state_anchor.error), /incomplete or invalid criterion ledger/);
    assert.match(String(emptyOut.state_anchor.error), /expected 1.*got 0/);
    assert.equal(store.load(shortened)!.criteriaStatus.length, 1, '拒绝续跑不改写损坏档案');
    assert.equal(store.load(emptied)!.criteriaStatus.length, 0, '全坏账保持可见而非被旧文本覆盖');
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3⑤ tracePath 落盘往返 ───

test('Σ-3⑤: PilotStore(path) 落盘往返 —— begin/step/finish 后 new PilotStore(path) load/list 复原；追加续脉不断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-pilot-'));
  const file = join(dir, 'pilots.jsonl');

  const s1 = new PilotStore(file);
  const t1 = s1.begin(
    { goal: '落盘演示', successCriteria: ['判据甲', '判据乙'], maxSteps: 5, timeBudgetSec: 60 },
    1_000,
  );
  s1.recordStep(
    t1,
    { stepIndex: 0, action: { kind: 'click', target: { label: '按钮甲' } }, outcome: 'progress', at: 1_100 },
    [
      { criterion: '判据甲', status: 'met' },
      { criterion: '判据乙', status: 'unverified' },
    ],
  );
  const t2 = s1.begin({ goal: '未完之旅', successCriteria: ['判据丙'] }, 2_000); // 故意不 finish ⇒ running
  s1.finish(
    t1,
    'aborted',
    '步数保险丝熔断（上限 5 步）',
    1_200,
    [
      { criterion: '判据甲', status: 'met' },
      { criterion: '判据乙', status: 'unverified' },
    ],
  );

  // JSONL 行型取证：追加序即行序（begin → step → begin → finish）
  const lines = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { type: string });
  assert.deepEqual(lines.map(l => l.type), ['begin', 'step', 'begin', 'finish']);

  // 重载复原：new PilotStore(path) 构造即重放铸态
  const s2 = new PilotStore(file);
  const r1 = s2.load(t1);
  assert.ok(r1, '终局档案复原');
  assert.equal(r1!.status, 'aborted');
  assert.equal(r1!.phase, 'aborted');
  assert.equal(r1!.steps, 1);
  assert.equal(r1!.startedAt, 1_000);
  assert.equal(r1!.summary, '步数保险丝熔断（上限 5 步）');
  assert.equal(r1!.goal.maxSteps, 5);
  assert.deepEqual(
    r1!.trajectory,
    [{ stepIndex: 0, kind: 'click', label: '按钮甲', outcome: 'progress', at: 1_100 }],
  );
  assert.deepEqual(r1!.criteriaStatus, [
    { criterion: '判据甲', status: 'met' },
    { criterion: '判据乙', status: 'unverified' },
  ]);

  const r2 = s2.load(t2);
  assert.ok(r2);
  assert.equal(r2!.status, 'running', '未 finish 的档案重载后仍 running（可续跑态）');

  // list：startedAt 倒序（新者先）
  const all = s2.list();
  assert.equal(all.length, 2);
  assert.deepEqual(all.map(r => r.token), [t2, t1]);
  assert.equal(s2.load('AUTO-00000000'), null);

  // 重载档案继续追加 —— 跨进程续跑的落盘血脉不断
  s2.recordStep(
    t1,
    { stepIndex: 1, action: { kind: 'scroll' }, outcome: 'no_effect', at: 3_000 },
    [
      { criterion: '判据甲', status: 'met' },
      { criterion: '判据乙', status: 'met' },
    ],
  );
  s2.finish(t1, 'achieved', '续跑达成', 3_100);
  const s3 = new PilotStore(file);
  const r1b = s3.load(t1);
  assert.ok(r1b);
  assert.equal(r1b!.status, 'done');
  assert.equal(r1b!.phase, 'achieved');
  assert.equal(r1b!.steps, 2, '续跑步账在落盘脉络上继续累计');
  assert.ok(r1b!.criteriaStatus.every(c => c.status === 'met'));

  // 缺省构造 = 纯内存（不落盘）：token 生死随进程
  const mem = new PilotStore();
  const mt = mem.begin({ goal: '内存档', successCriteria: ['m1'] });
  assert.ok(mem.load(mt));
  assert.equal(mem.list().length, 1);
});

test('Σ-3⑱: 首条事件落盘失败 ⇒ begin 不铸造可执行假 token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-begin-fail-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  mkdirSync(file);
  const token = store.begin({ goal: '不可续跑', successCriteria: ['receipt visible'] }, 1_000);
  assert.equal(token, '', '铸档失败不得返回看似合法的 AUTO-* token');
  assert.equal(store.list().length, 0, '未落盘的首档不得留在可执行内存账');
  assert.match(String(store.lastError), /append/i);
});

test('Σ-3㉗: 步级与终局写盘失败必须返回 false 且不得伪造已落账状态', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-write-fail-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '写盘失败', successCriteria: ['receipt visible'] }, 1_000);
  unlinkSync(file);
  mkdirSync(file);
  const stepAccepted = store.recordStep(token, {
    stepIndex: 0,
    action: { kind: 'click' },
    outcome: 'progress',
    at: 1_100,
  }, [{ criterion: 'receipt visible', status: 'unverified' }]);
  assert.equal(stepAccepted, false, '步事件未落盘不得报告成功');
  assert.equal(store.load(token)!.steps, 0, '失败步不得伪装成已持久化轨迹');
  const finishAccepted = store.finish(token, 'achieved', '不可信终局', 1_200,
    [{ criterion: 'receipt visible', status: 'met' }]);
  assert.equal(finishAccepted, false, '终局未落盘不得报告成功');
  const rec = store.load(token)!;
  assert.equal(rec.status, 'running');
  assert.equal(rec.phase, 'planning');
  assert.equal(rec.criteriaStatus[0]!.status, 'unverified');
});

test('Σ-3㉘: 首步写盘失败后不得继续物理派发或发行不可续跑令牌', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-step-write-fail-'));
  const file = join(dir, 'pilots.jsonl');
  const cfg = makeConfig({ autonomyTracePath: file });
  let clicks = 0;
  let sabotaged = false;
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
    scroll: async () => {},
    typeText: async () => { throw new Error('本套用例不得键入'); },
    pressHotkey: async () => { throw new Error('本套用例不得按键'); },
  });
  try {
    const tool = createAutonomousRunTool(cfg, {
      capture: async () => {
        if (!sabotaged) {
          sabotaged = true;
          unlinkSync(file);
          mkdirSync(file);
        }
        return pngA;
      },
      readWords: async () => wordsA,
      groundVlm: async () => [observedButton(wordsA[0]!)],
      now: (() => { let t = 1_000; return () => (t += 50); })(),
      sleep: async () => {},
    });
    const out = await runTool(tool, {
      goal: '写盘失败即停',
      success_criteria: ['开门标记', '关门标记'],
      max_steps: 3,
    });
    assert.equal(out.status, 'FAILED');
    assert.match(String(out.state_anchor.error), /persist|storage|append/i);
    assert.doesNotMatch(String(out.state_anchor.error), /resume_token: AUTO-/);
    assert.equal(clicks, 1, '首个已执行动作可以发生，失败后的后续动作必须零派发');
  } finally {
    restoreSystem();
  }
});

test('Σ-3㉙: 终局写盘失败不得返回 SUCCESS 或可续跑令牌', async () => {
  const cfg = makeConfig({ autonomyTracePath: join(mkdtempSync(join(tmpdir(), 'sigma3-finish-fail-')), 'pilots.jsonl') });
  const store = pilotStoreFor(cfg);
  store.finish = (() => false) as typeof store.finish;
  const restoreSystem = patchInertSystem();
  try {
    const tool = createAutonomousRunTool(cfg, {
      capture: async () => pngA,
      readWords: async () => wordsA,
      groundVlm: async () => [],
      now: (() => { let t = 1_000; return () => (t += 50); })(),
      sleep: async () => {},
    });
    const out = await runTool(tool, {
      goal: '终局必须持久化',
      success_criteria: ['开门标记'],
      max_steps: 2,
    });
    assert.equal(out.status, 'FAILED');
    assert.match(String(out.state_anchor.error), /persist|storage|finish/i);
    assert.doesNotMatch(String(out.state_anchor.error), /resume_token: AUTO-/);
  } finally {
    restoreSystem();
  }
});

// ─── Σ-3⑬ 判据账即时事件：不借步账也能持久化 amend ───

test('Σ-3⑬: recordCriteria 零步落盘且可重放，后续步账继续保留修订文本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-criteria-'));
  const file = join(dir, 'pilots.jsonl');
  const s1 = new PilotStore(file);
  const token = s1.begin({ goal: '即时修订', successCriteria: ['old claim'] }, 1_000);
  s1.recordCriteria(token, [{ criterion: 'revised claim', status: 'unverified' }], 1_100);

  const beforeStep = s1.load(token)!;
  assert.equal(beforeStep.steps, 0, '判据事件不伪造步数');
  assert.equal(beforeStep.status, 'running', '判据事件不改终局状态');
  assert.equal(beforeStep.updatedAt, 1_100);
  assert.deepEqual(
    readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l).type),
    ['begin', 'criteria'],
  );

  const s2 = new PilotStore(file);
  assert.deepEqual(s2.load(token)!.criteriaStatus, [{ criterion: 'revised claim', status: 'unverified' }]);
  s2.recordStep(
    token,
    { stepIndex: 0, action: { kind: 'click', target: { label: 'revised claim' } }, outcome: 'progress', at: 1_200 },
    [{ criterion: 'revised claim', status: 'met' }],
  );
  const s3 = new PilotStore(file);
  assert.equal(s3.load(token)!.steps, 1);
  assert.deepEqual(s3.load(token)!.criteriaStatus, [{ criterion: 'revised claim', status: 'met' }]);
});

test('Σ-3㉜: 语义更新与判据账同事件原子落盘，历史有界去重且跨压缩保留', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-history-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '订单履约', successCriteria: ['receipt visible'] }, 1_000);
  const updates = Array.from({ length: 18 }, (_, index) => ({
    id: `mail-${index}`,
    source: 'email',
    receivedAt: 1_100 + index,
    goal: '订单履约',
    text: `外部状态更新 ${index}`,
    invalidate: [0],
  }));

  for (const [index, update] of updates.entries()) {
    assert.equal(store.recordCriteria(
      token,
      [{ criterion: 'receipt visible', status: 'unverified' }],
      1_100 + index,
      update,
    ), true);
  }

  const criteriaEvents = readFileSync(file, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line))
    .filter(line => line.type === 'criteria');
  assert.equal(criteriaEvents.length, 18);
  assert.deepEqual(criteriaEvents[0].semanticUpdate, updates[0]);
  assert.deepEqual(criteriaEvents[17].semanticUpdate, updates[17]);

  const restored = new PilotStore(file).load(token)!;
  assert.equal(restored.semanticUpdates?.length, 16);
  assert.deepEqual(restored.semanticUpdates?.map(update => update.id), updates.slice(2).map(update => update.id));
  assert.deepEqual(restored.semanticSeenIds, updates.map(update => update.id));
  assert.deepEqual(restored.criteriaStatus, [{ criterion: 'receipt visible', status: 'unverified' }]);
  assert.equal(store.recordCriteria(
    token,
    [{ criterion: 'receipt visible', status: 'unverified' }],
    1_200,
    updates[17],
  ), true);
  const deduplicated = new PilotStore(file).load(token)!;
  assert.deepEqual(deduplicated.semanticUpdates, restored.semanticUpdates);
  assert.deepEqual(deduplicated.semanticSeenIds, restored.semanticSeenIds);
  assert.equal(deduplicated.corruption, undefined, 'JSONL 重复 ID 按设计去重，不伪造损坏');

  const compactFile = join(dir, 'compacted.jsonl');
  const compacting = new PilotStore(compactFile, { maxRuns: 2 });
  const old = compacting.begin({ goal: '旧任务', successCriteria: ['old visible'] }, 2_000);
  compacting.finish(old, 'aborted', '旧任务结束', 2_100);
  const survivor = compacting.begin({ goal: '订单履约', successCriteria: ['receipt visible'] }, 2_200);
  assert.equal(compacting.recordCriteria(
    survivor,
    [{ criterion: 'receipt visible', status: 'unverified' }],
    2_300,
    updates[17],
  ), true);
  compacting.finish(survivor, 'aborted', '等待续跑', 2_400);
  compacting.begin({ goal: '当前任务', successCriteria: ['current visible'] }, 2_500);

  assert.ok(readFileSync(compactFile, 'utf8').trim().split('\n').every(line => JSON.parse(line).type === 'snapshot'));
  const compacted = new PilotStore(compactFile, { maxRuns: 2 }).load(survivor)!;
  assert.deepEqual(compacted.semanticUpdates, [updates[17]]);
  assert.deepEqual(compacted.semanticSeenIds, [updates[17].id]);
});

test('Σ-3㉝: autonomy_resume 恢复语义更新史但绝不重放修订或重复确认', async (t) => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-resume-'));
    const file = join(dir, 'pilots.jsonl');
    const update = {
      id: 'mail-cancel', source: 'email', receivedAt: 1_100, goal: '订单履约',
      text: '订单已撤销，旧完成主张失效',
      amendments: [{ index: 0, from: 'old claim', to: 'receipt visible' }],
    };
    const updates = [update, ...Array.from({ length: 17 }, (_, index) => ({
      id: `mail-follow-${index}`, source: 'email', receivedAt: 1_101 + index, goal: '订单履约',
      text: `后续外部状态 ${index}`, invalidate: [0],
    }))];
    const seed = new PilotStore(file);
    const token = seed.begin({ goal: '订单履约', successCriteria: ['old claim'], maxSteps: 1 }, 1_000);
    for (const [index, item] of updates.entries()) {
      assert.equal(seed.recordCriteria(
        token,
        [{ criterion: 'receipt visible', status: 'unverified' }],
        1_200 + index,
        item,
      ), true);
    }
    seed.finish(token, 'aborted', '外部修订后中断', 1_400);

    const contexts: string[][] = [];
    const specs: string[][] = [];
    const decide = PolicyEngine.prototype.decide;
    t.mock.method(PolicyEngine.prototype, 'decide', async function (this: PolicyEngine, ctx: Parameters<PolicyEngine['decide']>[0]) {
      contexts.push(ctx.semanticUpdates?.map(item => item.text) ?? []);
      specs.push([...ctx.spec.successCriteria]);
      return decide.call(this, ctx);
    });
    let drains = 0;
    let acknowledgements = 0;
    const cfg = makeConfig({ autonomyTracePath: file });
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => pngA,
      readWords: async () => [],
      groundVlm: async () => [],
      semanticUpdates: {
        drain: () => { drains++; return [update]; },
        acknowledge: () => { acknowledgements++; },
      },
      now: () => 2_000,
      sleep: async () => {},
    } as RuntimeDeps);

    const out = await runTool(resume, { token });
    assert.equal(out.status, 'FAILED');
    assert.deepEqual(contexts, [updates.slice(2).map(item => item.text)], JSON.stringify(out));
    assert.deepEqual(specs, [['receipt visible']]);
    assert.ok(drains > 0, '续跑仍应轮询新的外部语义更新');
    assert.equal(acknowledgements, 0, '历史窗口驱逐后的旧 ID 也不得再次应用或确认');
    const reloaded = new PilotStore(file).load(token)!;
    assert.deepEqual(reloaded.semanticUpdates, updates.slice(2));
    assert.deepEqual(reloaded.semanticSeenIds, updates.map(item => item.id));
    assert.deepEqual(reloaded.criteriaStatus, [{ criterion: 'receipt visible', status: 'unverified' }]);
    const semanticEvents = readFileSync(file, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line))
      .filter(line => line.type === 'criteria' && line.semanticUpdate !== undefined);
    assert.deepEqual(semanticEvents.map(line => line.semanticUpdate.id), updates.map(item => item.id), JSON.stringify(out));
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('Σ-3㉝-2: 持久去重账 4096 满额时拒绝新更新且 JSONL 第 4097 个唯一 ID 留损坏痕', () => {
  const store = new PilotStore();
  const token = store.begin({ goal: '订单履约', successCriteria: ['receipt visible'] }, 1_000);
  const criteria = [{ criterion: 'receipt visible', status: 'unverified' as const }];
  const update = (index: number) => ({
    id: `mail-${index}`, source: 'email', receivedAt: 1_100, goal: '订单履约',
    text: `外部状态更新 ${index}`, invalidate: [0],
  });
  for (let index = 0; index < 4_096; index++) {
    assert.equal(store.recordCriteria(token, criteria, 1_200, update(index)), true);
  }
  assert.equal(store.recordCriteria(token, criteria, 1_300, update(4_096)), false);
  const duplicateAtCapacity = store.recordCriteria(token, criteria, 1_300, update(4_095));
  assert.equal(duplicateAtCapacity, true, '已见 ID 在满额时仍按设计去重');
  const restored = store.load(token)!;
  assert.equal(restored.semanticUpdates?.length, 16);
  assert.deepEqual(restored.semanticUpdates?.map(item => item.id), Array.from({ length: 16 }, (_, i) => `mail-${4_080 + i}`));
  assert.equal(restored.semanticSeenIds?.length, 4_096);
  assert.equal(restored.semanticSeenIds?.[4_095], 'mail-4095');
  assert.equal(restored.semanticSeenIds?.includes('mail-4096'), false);

  const dir = mkdtempSync(join(tmpdir(), 'sigma3-seen-replay-limit-'));
  const file = join(dir, 'pilots.jsonl');
  const replayToken = 'AUTO-44444444';
  writeFileSync(file, [
    { type: 'begin', token: replayToken, goal: { goal: '订单履约', successCriteria: ['receipt visible'] }, startedAt: 1_000 },
    ...Array.from({ length: 4_097 }, (_, index) => ({
      type: 'criteria', token: replayToken, at: 1_200, criteriaStatus: criteria, semanticUpdate: update(index),
    })),
  ].map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8');
  const replayed = new PilotStore(file).load(replayToken)!;
  assert.equal(replayed.semanticSeenIds?.length, 4_096);
  assert.match(String(replayed.corruption), /semantic.*(limit|seen)|seen.*(limit|exceed)/i);
});

test('Σ-3㉝-3: autonomous_run 消费一次后续跑重投只确认一次且绝不重复应用', async (t) => {
  const savedEnv = snapshotEnv();
  const restoreSystem = patchInertSystem();
  try {
    clearEnvKeys();
    resetGlmClient();
    const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-e2e-'));
    const file = join(dir, 'pilots.jsonl');
    const cfg = makeConfig({ autonomyTracePath: file });
    const update = {
      id: 'mail-cancel-e2e', source: 'email', receivedAt: 1_100, goal: '订单履约',
      text: '订单已撤销，旧完成主张失效',
      amendments: [{ index: 0, from: 'old claim', to: 'receipt visible' }],
    };
    let applications = 0;
    const apply = GoalStateMachine.prototype.applyCriteriaUpdate;
    t.mock.method(GoalStateMachine.prototype, 'applyCriteriaUpdate', function (
      this: GoalStateMachine,
      amendments: Parameters<GoalStateMachine['applyCriteriaUpdate']>[0],
      invalidate: Parameters<GoalStateMachine['applyCriteriaUpdate']>[1],
    ) {
      applications++;
      return apply.call(this, amendments, invalidate);
    });
    const contexts: string[][] = [];
    const decide = PolicyEngine.prototype.decide;
    t.mock.method(PolicyEngine.prototype, 'decide', async function (this: PolicyEngine, ctx: Parameters<PolicyEngine['decide']>[0]) {
      contexts.push(ctx.semanticUpdates?.map(item => item.text) ?? []);
      return decide.call(this, ctx);
    });
    let acknowledgements = 0;
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async () => [],
      groundVlm: async () => [],
      semanticUpdates: {
        drain: () => [update],
        acknowledge: () => { acknowledgements++; },
      },
      now: () => 2_000,
      sleep: async () => {},
    };
    const first = await runTool(createAutonomousRunTool(cfg, deps), {
      goal: '订单履约', success_criteria: ['old claim'], max_steps: 1,
    });
    assert.equal(first.status, 'FAILED');
    const token = String(first.state_anchor.error).match(/resume_token: (AUTO-[0-9a-f]{8})/)?.[1];
    assert.ok(token);
    assert.equal(applications, 1);
    assert.equal(acknowledgements, 1);
    const second = await runTool(createAutonomyResumeTool(cfg, deps), { token });
    assert.equal(second.status, 'FAILED');
    assert.equal(applications, 1, '续跑重投同一 ID 不得再次应用修订');
    assert.equal(acknowledgements, 1, '续跑重投同一 ID 不得再次确认');
    assert.deepEqual(contexts.map(items => items.includes(update.text)), [true, true]);
    const restored = new PilotStore(file).load(token)!;
    assert.deepEqual(restored.criteriaStatus, [{ criterion: 'receipt visible', status: 'unverified' }]);
    assert.deepEqual(restored.semanticSeenIds, [update.id]);
    const semanticEvents = readFileSync(file, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line))
      .filter(line => line.type === 'criteria' && line.semanticUpdate !== undefined);
    assert.equal(semanticEvents.length, 1);
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('Σ-3㉞: 语义更新段损坏必须留痕并在感知与执行前拒绝续跑', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-corrupt-'));
    const file = join(dir, 'pilots.jsonl');
    const token = 'AUTO-22222222';
    const goal = { goal: '损坏更新不得续跑', successCriteria: ['receipt visible'], maxSteps: 1 };
    writeFileSync(file, [
      { type: 'begin', token, goal, startedAt: 1_000 },
      { type: 'finish', token, phase: 'aborted', summary: '中断', status: 'aborted', steps: 0, at: 1_100 },
      {
        type: 'criteria', token, at: 1_200,
        criteriaStatus: [{ criterion: 'receipt visible', status: 'unverified' }],
        semanticUpdate: { id: 'broken-update' },
      },
    ].map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8');

    const record = new PilotStore(file).load(token)!;
    assert.match(String(record.corruption), /semantic/i);
    let captures = 0;
    const resume = createAutonomyResumeTool(makeConfig({ autonomyTracePath: file }), {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 2_000,
      sleep: async () => {},
    });
    const out = await runTool(resume, { token });
    assert.equal(out.status, 'FAILED');
    assert.match(String(out.state_anchor.error), /corrupt|semantic/i);
    assert.equal(captures, 0);
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

test('Σ-3㉟: 单条语义更新的索引与 UTF-8 字节上限必须拒绝且不落伪账', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-limits-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '订单履约', successCriteria: ['receipt visible'] }, 1_000);
  const base = {
    source: 'email', receivedAt: 1_100, goal: '订单履约', text: '外部边界更新',
  };
  const atLimit = {
    ...base, id: 'at-limit',
    amendments: Array.from({ length: 64 }, (_, index) => ({ index, from: `from-${index}`, to: `to-${index}` })),
  };
  const atInvalidateLimit = {
    ...base, id: 'at-invalidate-limit', invalidate: Array.from({ length: 64 }, (_, index) => index),
  };
  const tooManyIndexes = {
    ...base, id: 'too-many-indexes',
    amendments: Array.from({ length: 65 }, (_, index) => ({ index, from: `from-${index}`, to: `to-${index}` })),
  };
  const tooManyInvalidates = {
    ...base, id: 'too-many-invalidates', invalidate: Array.from({ length: 65 }, (_, index) => index),
  };
  const atByteLimit = {
    ...base, id: 'at-byte-limit', goal: 'g'.repeat(2_000), text: 't'.repeat(4_000),
    amendments: Array.from({ length: 14 }, (_, index) => ({
      index, from: 'a'.repeat(2_000), to: 'b'.repeat(2_000),
    })),
  };
  const serialized = JSON.stringify(atByteLimit);
  const emptyAmendment = { index: 14, from: '', to: '' };
  const amendmentOverhead = Buffer.byteLength(
    `${serialized.slice(0, -1)},${JSON.stringify(emptyAmendment)}}`, 'utf8',
  ) - Buffer.byteLength(serialized, 'utf8');
  const filler = 65_536 - Buffer.byteLength(serialized, 'utf8') - amendmentOverhead;
  assert.ok(filler > 0 && filler <= 4_000, `byte-boundary filler out of range: ${filler}`);
  const fromLength = Math.floor(filler / 2);
  atByteLimit.amendments.push({
    index: 14, from: 'a'.repeat(fromLength), to: 'b'.repeat(filler - fromLength),
  });
  assert.equal(Buffer.byteLength(JSON.stringify(atByteLimit), 'utf8'), 65_536);
  const overByteLimit = {
    ...atByteLimit,
    amendments: atByteLimit.amendments.map((item, index) =>
      index === 14 ? { ...item, to: `${item.to}b` } : item),
  };
  assert.equal(Buffer.byteLength(JSON.stringify(overByteLimit), 'utf8'), 65_537);
  const criteria = [{ criterion: 'receipt visible', status: 'unverified' as const }];

  assert.equal(store.recordCriteria(token, criteria, 1_100, atLimit), true);
  assert.equal(store.recordCriteria(token, criteria, 1_150, atInvalidateLimit), true);
  assert.equal(store.recordCriteria(token, criteria, 1_175, atByteLimit), true);
  assert.equal(store.recordCriteria(token, criteria, 1_200, tooManyIndexes), false);
  assert.equal(store.recordCriteria(token, criteria, 1_250, tooManyInvalidates), false);
  assert.equal(store.recordCriteria(token, criteria, 1_300, overByteLimit), false);
  const restored = new PilotStore(file).load(token)!;
  assert.deepEqual(restored.semanticUpdates, [atLimit, atInvalidateLimit, atByteLimit]);
  assert.deepEqual(restored.semanticSeenIds, ['at-limit', 'at-invalidate-limit', 'at-byte-limit']);
  assert.deepEqual(restored.criteriaStatus, criteria);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n')
    .filter(line => JSON.parse(line).type === 'criteria').length, 3);
});

test('Σ-3㉠: 压缩快照中的重复或超限语义更新史必须损坏并在感知前拒绝续跑', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const dir = mkdtempSync(join(tmpdir(), 'sigma3-semantic-snapshot-corrupt-'));
    const update = {
      id: 'mail-cancel', source: 'email', receivedAt: 1_100, goal: '订单履约',
      text: '订单已撤销', invalidate: [0],
    };
    const cases: Array<{ name: string; semanticUpdates: unknown[]; semanticSeenIds?: string[] }> = [
      { name: 'duplicate', semanticUpdates: [update, update] },
      {
        name: 'oversized',
        semanticUpdates: Array.from({ length: 17 }, (_, index) => ({ ...update, id: `mail-${index}` })),
      },
      { name: 'duplicate-seen', semanticUpdates: [update], semanticSeenIds: [update.id, update.id] },
      {
        name: 'oversized-seen', semanticUpdates: [update],
        semanticSeenIds: Array.from({ length: 4_097 }, (_, index) => `seen-${index}`),
      },
      { name: 'missing-seen', semanticUpdates: [update], semanticSeenIds: [] },
    ];
    for (const { name, semanticUpdates, semanticSeenIds } of cases) {
      const file = join(dir, `${name}.jsonl`);
      const token = 'AUTO-33333333';
      const goal = { goal: '订单履约', successCriteria: ['receipt visible'], maxSteps: 1 };
      writeFileSync(file, JSON.stringify({
        type: 'snapshot',
        record: {
          token, goal, startedAt: 1_000, updatedAt: 1_200,
          status: 'aborted', phase: 'aborted', steps: 0, trajectory: [],
          criteriaStatus: [{ criterion: 'receipt visible', status: 'unverified' }],
          semanticUpdates,
          ...(semanticSeenIds !== undefined ? { semanticSeenIds } : {}),
        },
      }) + '\n', 'utf8');
      const record = new PilotStore(file).load(token)!;
      assert.match(String(record.corruption), /semantic/i, name);
      let captures = 0;
      const resume = createAutonomyResumeTool(makeConfig({ autonomyTracePath: file }), {
        capture: async () => { captures++; return pngA; },
        readWords: async () => [],
        groundVlm: async () => [],
        now: () => 2_000,
        sleep: async () => {},
      });
      const out = await runTool(resume, { token });
      assert.equal(out.status, 'FAILED', name);
      assert.match(String(out.state_anchor.error), /corrupt|semantic/i, name);
      assert.equal(captures, 0, name);
    }
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3⑭ 修订后判据回放：只认同文本，met 由当前帧复核，绝不按旧序号授权 ───

test('Σ-3⑭: 修订后 met/violated 按文本回放，met 经同帧复核，且无跨文本序号回退', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-replay-'));
  const cfg = makeConfig({ autonomyTracePath: join(dir, 'pilots.jsonl') });
  const store = pilotStoreFor(cfg);
  const birth = { goal: '修订证据回放', successCriteria: ['legacy approval marker'], maxSteps: 1 };
  const revised = 'current screen shows approval receipt';
  const metToken = store.begin(birth, 1_000);
  store.finish(metToken, 'aborted', '修订已达成但中断', 1_100, [{ criterion: revised, status: 'met' }]);
  const violatedToken = store.begin(birth, 2_000);
  store.finish(violatedToken, 'aborted', '修订已违反但中断', 2_100, [{ criterion: revised, status: 'violated' }]);

  let captures = 0;
  const resume = createAutonomyResumeTool(cfg, {
    capture: async () => { captures++; return pngA; },
    readWords: async () => [{ label: revised, bbox: { x0: 0, y0: 0, x1: 100, y1: 20 }, confidence: 0.99 }],
    groundVlm: async () => [],
    now: () => 3_000,
    sleep: async () => {},
  });

  const met = await runTool(resume, { token: metToken });
  assert.equal(met.status, 'SUCCESS', '修订后的 met 必须由当前 OCR 再次证真才可完成');
  assert.equal(store.load(metToken)!.phase, 'achieved');
  assert.deepEqual(store.load(metToken)!.criteriaStatus, [{ criterion: revised, status: 'met' }]);

  const violated = await runTool(resume, { token: violatedToken });
  assert.equal(violated.status, 'FAILED', '修订后的 violated 必须压过任何新执行，直接恢复失败终局');
  assert.match(String(violated.state_anchor.error), /failed/i);
  assert.equal(store.load(violatedToken)!.phase, 'failed');
  assert.deepEqual(store.load(violatedToken)!.criteriaStatus, [{ criterion: revised, status: 'violated' }]);
  assert.equal(captures, 1, '历史 met 只在派发前重新采证；零动作完成后 violated 硬终局无需额外感知');

  const src = readFileSync(new URL('../src/tools/autonomyResume.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(
    src,
    /if\s*\(\s*idx\s*<\s*0\s*&&\s*Number\.isInteger\(i\)[\s\S]{0,200}?idx\s*=\s*i\s*;/,
    '同序号但不同文本的回退通道必须不存在',
  );
});

// ─── Σ-3⑮⑯⑰ 磁盘重放完整性：坏账留痕，旧 met 不得复活 ───

test('Σ-3⑮⑯⑰: 非法 criteria 事件、坏快照与完整坏行均拒绝续跑', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-corrupt-'));
  const goal = { goal: '损坏账不得续跑', successCriteria: ['legacy claim'], maxSteps: 3 };
  const base = (token: string) => [
    { type: 'begin', token, goal, startedAt: 1_000 },
    {
      type: 'finish', token, phase: 'aborted', summary: '旧判据已 met', status: 'aborted',
      steps: 0, criteriaStatus: [{ criterion: 'legacy claim', status: 'met' }], at: 1_100,
    },
  ];
  const cases: Array<{ name: string; token: string; lines: string[] }> = [
    {
      name: '非法 criteria 事件',
      token: 'AUTO-00000001',
      lines: [
        ...base('AUTO-00000001').map(l => JSON.stringify(l)),
        JSON.stringify({ type: 'criteria', token: 'AUTO-00000001', criteriaStatus: null, at: 1_200 }),
      ],
    },
    {
      name: '快照判据账缺失',
      token: 'AUTO-00000002',
      lines: [JSON.stringify({
        type: 'snapshot',
        record: {
          token: 'AUTO-00000002', goal, startedAt: 1_000, updatedAt: 1_100,
          status: 'aborted', phase: 'aborted', steps: 0, trajectory: [],
        },
      })],
    },
    {
      name: '完整坏 JSONL 行',
      token: 'AUTO-00000003',
      lines: [...base('AUTO-00000003').map(l => JSON.stringify(l)), '{not-json'],
    },
  ];

  for (const [index, item] of cases.entries()) {
    const file = join(dir, `case-${index}.jsonl`);
    writeFileSync(file, item.lines.join('\n') + '\n', 'utf8');
    const cfg = makeConfig({ autonomyTracePath: file });
    const store = pilotStoreFor(cfg);
    const rec = store.load(item.token);
    assert.ok(rec, `${item.name}: 档案应仍可审计`);
    assert.match(String(rec!.corruption), /criteria|JSONL/i, `${item.name}: 损坏必须留痕`);

    let captures = 0;
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [{ label: 'legacy claim', bbox: { x0: 100, y0: 100, x1: 300, y1: 150 }, confidence: 0.99 }],
      groundVlm: async () => [],
      now: () => 2_000,
      sleep: async () => {},
    });
    const out = await runTool(resume, { token: item.token });
    assert.equal(out.status, 'FAILED', `${item.name}: 不得续跑`);
    assert.match(String(out.state_anchor.error), /corrupt|invalid criterion/i, `${item.name}: 明确拒绝损坏档`);
    assert.equal(captures, 0, `${item.name}: 拒绝前不得感知或执行`);
  }
});

test('Σ-3㉒: 快照与 finish 事件的 status/phase 不一致都必须 fail-closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-status-phase-'));
  const goal = { goal: '终局状态不得自相矛盾', successCriteria: ['receipt visible'], maxSteps: 3 };
  const criteriaStatus = [{ criterion: 'receipt visible', status: 'unverified' as const }];
  const cases = [
    { name: '快照 running/achieved', status: 'running', phase: 'achieved', source: 'snapshot' },
    { name: '快照 done/aborted', status: 'done', phase: 'aborted', source: 'snapshot' },
    { name: 'finish running/achieved', status: 'running', phase: 'achieved', source: 'finish' },
    { name: 'finish done/aborted', status: 'done', phase: 'aborted', source: 'finish' },
  ] as const;

  for (const [index, item] of cases.entries()) {
    const token = `AUTO-1000000${index}`;
    const record = {
      token, goal, startedAt: 1_000, updatedAt: 1_100,
      status: item.status, phase: item.phase, steps: 0, trajectory: [], criteriaStatus,
    };
    const lines = item.source === 'snapshot'
      ? [{ type: 'snapshot', record }]
      : [
          { type: 'begin', token, goal, startedAt: 1_000 },
          {
            type: 'finish', token, phase: item.phase, summary: '矛盾终局', status: item.status,
            steps: 0, criteriaStatus, at: 1_100,
          },
        ];
    const file = join(dir, `case-${index}.jsonl`);
    writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8');
    const cfg = makeConfig({ autonomyTracePath: file });
    const rec = new PilotStore(file).load(token);
    assert.ok(rec, `${item.name}: 档案应可审计`);
    assert.match(String(rec!.corruption), /status.*phase|phase.*status/i, `${item.name}: 不一致必须留痕`);

    let captures = 0;
    const resume = createAutonomyResumeTool(cfg, {
      capture: async () => { captures++; return pngA; },
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => 2_000,
      sleep: async () => {},
    });
    const out = await runTool(resume, { token });
    assert.equal(out.status, 'FAILED', `${item.name}: 矛盾档案不得续跑`);
    assert.match(String(out.state_anchor.error), /corrupt|status.*phase|phase.*status/i);
    assert.equal(captures, 0, `${item.name}: 拒绝前不得感知或执行`);
  }
});

test('Σ-3㉓: 同 token 并发 resume 只允许一个执行器进入感知与动作', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-resume-lease-'));
  const cfg = makeConfig({ autonomyTracePath: join(dir, 'pilots.jsonl') });
  const store = pilotStoreFor(cfg);
  const token = store.begin({ goal: '并发续跑互斥', successCriteria: ['开门标记'], maxSteps: 2 }, 1_000);
  store.finish(token, 'aborted', '等待续跑', 1_100);

  let captures = 0;
  let releaseFirst!: () => void;
  let markStarted!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const firstStarted = new Promise<void>(resolve => { markStarted = resolve; });
  const resume = createAutonomyResumeTool(cfg, {
    capture: async () => {
      captures++;
      if (captures === 1) {
        markStarted();
        await firstGate;
      }
      return pngA;
    },
    readWords: async () => wordsA,
    criteriaRecheck: async () => null,
    groundVlm: async () => [observedButton(wordsA[0]!)],
    now: () => 2_000,
    sleep: async () => {},
  });

  const first = resume.execute({ token });
  await firstStarted;
  const capturesBeforeSecond = captures;
  const second = await runTool(resume, { token });
  assert.equal(captures, capturesBeforeSecond, '被拒回合不得进入感知');
  releaseFirst();
  const firstOut = JSON.parse(String(await first));

  assert.equal(second.status, 'FAILED', '第二个 resume 必须被租约拒绝');
  assert.match(String(second.state_anchor.error), /busy|in progress|lease/i, '拒绝原因必须明确为在途互斥');
  assert.ok(String(firstOut.action).includes("phase 'aborted'"), JSON.stringify(firstOut));
  assert.equal(captures, 2, '持锁回合两步感知各取证一次；判据复核显式注入，不额外截屏，被拒回合不额外感知');
});

test('Σ-3㉔: resume 取锁后必须重读磁盘，他进程已完成时不得按旧快照续跑', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-resume-refresh-'));
  const file = join(dir, 'pilots.jsonl');
  const cfg = makeConfig({ autonomyTracePath: file });
  const cached = pilotStoreFor(cfg);
  const token = cached.begin({ goal: '跨进程终局竞争', successCriteria: ['开门标记'], maxSteps: 2 }, 1_000);
  cached.finish(token, 'aborted', '旧快照可续跑', 1_100);

  const otherProcess = new PilotStore(file);
  otherProcess.finish(token, 'achieved', '他进程已完成', 1_200, [{ criterion: '开门标记', status: 'met' }]);

  let captures = 0;
  const resume = createAutonomyResumeTool(cfg, {
    capture: async () => { captures++; return pngA; },
    readWords: async () => wordsA,
    groundVlm: async () => [],
    now: () => 2_000,
    sleep: async () => {},
  });
  const out = await runTool(resume, { token });
  assert.equal(out.status, 'FAILED', '最新终局档案不得续跑');
  assert.match(String(out.state_anchor.error), /already done|achieved/i, '必须按最新完成态拒绝');
  assert.equal(captures, 0, '拒绝前不得感知或执行');
});

test('Σ-3㉕: 跨 PilotStore 原子锁争用、幂等释放与陈旧锁 fail-closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-cross-store-lease-'));
  const file = join(dir, 'pilots.jsonl');
  const a = new PilotStore(file);
  const b = new PilotStore(file);
  const token = a.begin({ goal: '跨实例互斥', successCriteria: ['开门标记'] }, 1_000);
  const first = a.acquireResume(token);
  assert.equal(first.ok, true);
  assert.equal(a.acquireResume(token).ok, false, '同实例第二次取锁必须拒绝');
  const contested = b.acquireResume(token);
  assert.equal(contested.ok, false, '跨实例必须观察到同一原子锁');
  if (!contested.ok) assert.equal(contested.reason, 'busy');
  if (first.ok) {
    const digest = createHash('sha256').update(token).digest('hex');
    const activeLock = `${file}.${digest}.resume.lock`;
    unlinkSync(activeLock);
    assert.equal(first.lease.isHeld(), false, '活动锁被外部删除后租约必须失效');
    const takeover = b.acquireResume(token);
    assert.equal(takeover.ok, true, '锁丢失后另一实例只能显式接管，不得让旧租约继续有效');
    if (takeover.ok) takeover.lease.release();
  }
  if (first.ok) {
    first.lease.release();
    first.lease.release();
  }
  const afterRelease = b.acquireResume(token);
  assert.equal(afterRelease.ok, true, '正常释放后其他实例必须能取锁');
  if (afterRelease.ok) afterRelease.lease.release();
  assert.equal(readdirSync(dir).some(name => name.endsWith('.resume.lock')), false);

  const digest = createHash('sha256').update(token).digest('hex');
  const stalePath = `${file}.${digest}.resume.lock`;
  writeFileSync(stalePath, JSON.stringify({ owner: 'dead-process', pid: 999_999, createdAt: 1 }));
  const stale = new PilotStore(file).acquireResume(token);
  assert.equal(stale.ok, false, '陈旧锁不得被自动绕过');
  if (!stale.ok) {
    assert.equal(stale.reason, 'busy');
    assert.match(stale.detail, /resume lock exists/);
  }
  unlinkSync(stalePath);
});

test('Σ-3㉖: 取锁后权威存储重读失败不得回退旧缓存', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-resume-refresh-error-'));
  const file = join(dir, 'pilots.jsonl');
  const cfg = makeConfig({ autonomyTracePath: file });
  const cached = pilotStoreFor(cfg);
  const token = cached.begin({ goal: '存储失效 fail-closed', successCriteria: ['开门标记'] }, 1_000);
  cached.finish(token, 'aborted', '旧缓存可续跑', 1_100);
  unlinkSync(file);
  mkdirSync(file);

  let captures = 0;
  const resume = createAutonomyResumeTool(cfg, {
    capture: async () => { captures++; return pngA; },
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => 2_000,
    sleep: async () => {},
  });
  const out = await runTool(resume, { token });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /refresh|storage|replay/i);
  assert.equal(captures, 0, '权威态不可读时不得按缓存续跑');
});

// ─── Σ-3⑥ autonomyEnabled=false ⇒ 两工具均 toolErr；挂载门源码正则 ───

test('Σ-3⑲: 压缩重写必须并入他进程追加的完整事件，不得只认 snapshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-merge-events-'));
  const file = join(dir, 'pilots.jsonl');
  const a = new PilotStore(file, { maxRuns: 3 });
  const old: string[] = [];
  for (let i = 0; i < 3; i++) {
    const token = a.begin({ goal: `A-${i}`, successCriteria: [`criterion-${i}`] }, 100 + i * 100);
    a.finish(token, 'achieved', `done-${i}`, 150 + i * 100);
    old.push(token);
  }
  const b = new PilotStore(file, { maxRuns: 3 });
  const foreign = b.begin({ goal: 'foreign process', successCriteria: ['foreign receipt'] }, 400);
  b.finish(foreign, 'achieved', 'foreign done', 450);

  a.begin({ goal: 'trigger compaction', successCriteria: ['new receipt'] }, 500);
  assert.equal(a.dump().compactions, 1);
  const recovered = new PilotStore(file, { maxRuns: 3 });
  assert.equal(recovered.load(old[0]!), null, '最旧已完成档仍按容量政策驱逐');
  assert.ok(recovered.load(foreign), '他进程 begin/finish 事件不得在压缩中消失');
  assert.equal(recovered.load(foreign)!.phase, 'achieved');
});

test('Σ-3⑳: 固定 .tmp 被占用不得阻断压缩或误删他人临时文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-tmp-race-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file, { maxRuns: 1 });
  const first = store.begin({ goal: 'first', successCriteria: ['first receipt'] }, 100);
  store.finish(first, 'achieved', 'done', 150);
  mkdirSync(`${file}.tmp`);

  const second = store.begin({ goal: 'second', successCriteria: ['second receipt'] }, 200);
  assert.equal(store.dump().compactions, 1, '唯一临时文件应完成原子换档');
  assert.equal(store.dump().persistent, true);
  const recovered = new PilotStore(file, { maxRuns: 1 });
  assert.equal(recovered.load(first), null);
  assert.ok(recovered.load(second));
});

test('Σ-3㉑: 完整坏行不得被压缩静默清洗，换档必须失败并保留原文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-corrupt-compact-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file, { maxRuns: 1 });
  const first = store.begin({ goal: 'first', successCriteria: ['first receipt'] }, 100);
  store.finish(first, 'achieved', 'done', 150);
  appendFileSync(file, '{not-json\n', 'utf8');

  const second = store.begin({ goal: 'second', successCriteria: ['second receipt'] }, 200);
  assert.equal(store.dump().compactions, 0, '坏行在场不得完成压缩换档');
  assert.equal(store.dump().persistent, false);
  assert.match(String(store.lastError), /merge|JSONL/i);
  const recovered = new PilotStore(file, { maxRuns: 2 });
  assert.match(String(recovered.load(second)!.corruption), /JSONL/i);
  assert.ok(recovered.load(first), '失败换档不得删掉原完整事件');
});

test('Σ-3㉗: 全局写锁在场时判据追加必须 fail-closed 且不得降级为内存成功', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-write-lock-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '写锁争用', successCriteria: ['原判据'] }, 1_000);
  const lockPath = `${file}.write.lock`;
  writeFileSync(lockPath, JSON.stringify({ owner: 'other-writer', pid: 999_999, createdAt: 1 }));

  assert.equal(store.recordCriteria(token, [{ criterion: '原判据', status: 'met' }], 1_100), false);
  assert.equal(store.persistent, false);
  assert.match(String(store.lastError), /write lock|busy/i);
  const blockedReplay = new PilotStore(file);
  assert.equal(blockedReplay.persistent, false, '构造重放也不得绕过全局写锁');
  assert.equal(blockedReplay.load(token), null);
  assert.match(String(blockedReplay.lastError), /write lock|busy/i);
  unlinkSync(lockPath);
  assert.equal(new PilotStore(file).load(token)!.criteriaStatus[0]!.status, 'unverified');
});

test('Σ-3㉘: 陈旧实例压缩必须以锁内磁盘重放覆盖同 token 旧缓存', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-stale-compact-'));
  const file = join(dir, 'pilots.jsonl');
  const stale = new PilotStore(file, { maxRuns: 1 });
  const token = stale.begin({ goal: '并发判据', successCriteria: ['原判据'] }, 1_000);
  const other = new PilotStore(file, { maxRuns: 1 });
  assert.equal(other.recordCriteria(token, [{ criterion: '原判据', status: 'met' }], 1_200), true);

  (stale as unknown as { compactFile(): void }).compactFile();

  const recovered = new PilotStore(file, { maxRuns: 1 });
  assert.equal(recovered.load(token)!.criteriaStatus[0]!.status, 'met', '他实例已 fsync 的判据不得被旧快照覆盖');
  assert.equal(recovered.load(token)!.updatedAt, 1_200);
});

test('Σ-3㉙: 压缩快照必须保留判据账损坏留痕，不得洗白为可续跑', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-corrupt-snapshot-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file, { maxRuns: 1 });
  const token = store.begin({ goal: '损坏判据', successCriteria: ['原判据'] }, 1_000);
  appendFileSync(file, JSON.stringify({
    type: 'criteria', token, criteriaStatus: null, at: 1_100,
  }) + '\n');

  (store as unknown as { compactFile(): void }).compactFile();

  const recovered = new PilotStore(file, { maxRuns: 1 });
  assert.match(String(recovered.load(token)!.corruption), /criteria|invalid|truncated/i);
  assert.equal(recovered.load(token)!.criteriaStatus[0]!.status, 'unverified');
});

test('Σ-3㉚: 并档必须以锁内磁盘成员为准，删除已被他实例驱逐的陈旧缓存', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-stale-membership-'));
  const file = join(dir, 'pilots.jsonl');
  const stale = new PilotStore(file, { maxRuns: 1 });
  const old = stale.begin({ goal: '陈旧 running', successCriteria: ['旧判据'] }, 1_000);
  const other = new PilotStore(file, { maxRuns: 1 });
  assert.equal(other.finish(old, 'achieved', '已完成', 1_100), true);
  const current = other.begin({ goal: '当前 running', successCriteria: ['新判据'] }, 1_200);
  assert.ok(current);
  assert.equal(new PilotStore(file, { maxRuns: 1 }).load(old), null);

  (stale as unknown as { compactFile(): void }).compactFile();

  assert.equal(stale.load(old), null, '磁盘已驱逐的 token 不得由陈旧 running 缓存复活');
  assert.ok(stale.load(current));
  assert.equal(stale.dump().total, 1, '并档后不得保留磁盘缺席成员');
  assert.equal(new PilotStore(file, { maxRuns: 1 }).load(old), null);
});

test('Σ-3㉛: 断尾容忍后追加必须先修复半行，完整无换行事件则补分隔符', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-trailing-append-'));
  const partialFile = join(dir, 'partial.jsonl');
  const goal = { goal: '断尾恢复', successCriteria: ['判据'] };
  writeFileSync(partialFile, JSON.stringify({ type: 'begin', token: 'AUTO-old', goal, startedAt: 1_000 }) + '\n{"type":"criteria"');
  const partial = new PilotStore(partialFile);
  const added = partial.begin({ goal: '新任务', successCriteria: ['新判据'] }, 1_100);
  assert.ok(added, '修复断尾后新档必须可发行');
  const recoveredPartial = new PilotStore(partialFile);
  assert.ok(recoveredPartial.load('AUTO-old'));
  assert.ok(recoveredPartial.load(added));
  assert.equal(recoveredPartial.load(added)!.corruption, undefined, '半行不得与新 JSON 粘成完整坏行');

  const completeFile = join(dir, 'complete.jsonl');
  writeFileSync(completeFile, JSON.stringify({ type: 'begin', token: 'AUTO-complete', goal, startedAt: 1_000 }));
  const complete = new PilotStore(completeFile);
  const next = complete.begin({ goal: '下一任务', successCriteria: ['下一判据'] }, 1_100);
  assert.ok(next);
  const recoveredComplete = new PilotStore(completeFile);
  assert.ok(recoveredComplete.load('AUTO-complete'), '完整但无换行的旧事件不得被截断');
  assert.ok(recoveredComplete.load(next));
  assert.equal(recoveredComplete.load(next)!.corruption, undefined);
});

for (const mode of ['rollback', 'rollback-failure', 'marker-short-write', 'marker-create-failure'] as const) {
  test(`Σ-3㉜: 判据数据 fsync 失败必须回滚，回滚失败必须留永久损坏痕（${mode}）`, () => {
    const dir = mkdtempSync(join(tmpdir(), `sigma3-criteria-fsync-${mode}-`));
    const file = join(dir, 'pilots.jsonl');
    const originalFsync = fs.fsyncSync;
    const originalTruncate = fs.truncateSync;
    const originalWrite = fs.writeSync;
    const originalOpen = fs.openSync;
    let syncCalls = 0;
    let shortMarker = false;
    let token = '';
    const store = new PilotStore(file);
    try {
      token = store.begin({ goal: 'fsync 原子性', successCriteria: ['原判据'] }, 1_000);
      assert.ok(token);
      (fs as unknown as Record<string, unknown>).fsyncSync = (fd: number) => {
        syncCalls++;
        if (syncCalls === 3) throw new Error('criteria data fsync failed');
        return originalFsync(fd);
      };
      if (mode !== 'rollback') {
        (fs as unknown as Record<string, unknown>).truncateSync = () => {
          shortMarker = true;
          throw new Error('criteria rollback truncate failed');
        };
      }
      if (mode === 'marker-short-write') {
        (fs as unknown as Record<string, unknown>).writeSync = (...args: unknown[]) => {
          if (shortMarker) return originalWrite(args[0] as number, (args[1] as Buffer).subarray(0, 20));
          return (originalWrite as (...values: unknown[]) => number)(...args);
        };
      }
      if (mode === 'marker-create-failure') {
        (fs as unknown as Record<string, unknown>).openSync = (...args: unknown[]) => {
          if (shortMarker && String(args[0]).endsWith('.corruption')) {
            throw Object.assign(new Error('corruption marker create denied'), { code: 'EACCES' });
          }
          return (originalOpen as (...values: unknown[]) => number)(...args);
        };
      }
      syncBuiltinESMExports();
      assert.equal(store.recordCriteria(token, [{ criterion: '被拒修订', status: 'unverified' }], 1_100, {
        id: 'fsync-rejected-update', source: 'email', receivedAt: 1_050, goal: 'fsync 原子性',
        text: '不得留下幽灵去重记忆', amendments: [{ index: 0, from: '原判据', to: '被拒修订' }],
      }), false);
      assert.equal(store.persistent, false);
      assert.equal(store.load(token)!.semanticSeenIds, undefined, '失败事件不得提前写入去重账');
      assert.equal(store.load(token)!.semanticUpdates, undefined, '失败事件不得提前写入解释史');
      assert.match(String(store.lastError), /fsync/i);
    } finally {
      (fs as unknown as Record<string, unknown>).fsyncSync = originalFsync;
      (fs as unknown as Record<string, unknown>).truncateSync = originalTruncate;
      (fs as unknown as Record<string, unknown>).writeSync = originalWrite;
      (fs as unknown as Record<string, unknown>).openSync = originalOpen;
      syncBuiltinESMExports();
    }

    const recovered = new PilotStore(file);
    const rec = recovered.load(token);
    assert.ok(rec);
    if (mode === 'rollback') {
      assert.equal(rec.semanticSeenIds, undefined, '成功回滚后跨重启不得复活去重 ID');
      assert.equal(rec.semanticUpdates, undefined, '成功回滚后跨重启不得复活解释史');
    }
    if (mode === 'rollback') {
      assert.equal(rec.criteriaStatus[0]!.criterion, '原判据', '完整写入后 fsync 失败必须截回旧账');
      assert.equal(rec.corruption, undefined);
    } else {
      assert.match(
        String(rec.corruption),
        mode === 'marker-short-write' ? /rollback|fsync|append|marker|corruption/i : /rollback|fsync|append/i,
        '回滚失败必须使重放 fail-closed',
      );
      if (mode === 'marker-short-write') {
        assert.match(String(rec.corruption), /marker|corruption/i, '损坏标记短写也不得被断尾修复洗白');
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });
}

test('Σ-3㉜: 追加前 fstat 失败必须关闭已打开句柄且不得改动既有账', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-append-fstat-'));
  const file = join(dir, 'pilots.jsonl');
  const originalFstat = fs.fstatSync;
  let fstatCalls = 0;
  let appendFd = -1;
  let token = '';
  let before = Buffer.alloc(0);
  try {
    (fs as unknown as Record<string, unknown>).fstatSync = (fd: number) => {
      fstatCalls++;
      if (fstatCalls === 4) {
        appendFd = fd;
        throw new Error('append fstat failed');
      }
      return originalFstat(fd);
    };
    syncBuiltinESMExports();
    const store = new PilotStore(file);
    token = store.begin({ goal: '句柄安全', successCriteria: ['判据'] }, 1_000);
    assert.ok(token);
    before = readFileSync(file);
    assert.equal(store.recordCriteria(token, [{ criterion: '被拒修订', status: 'unverified' }], 1_100), false);
    assert.equal(store.persistent, false);
  } finally {
    (fs as unknown as Record<string, unknown>).fstatSync = originalFstat;
    syncBuiltinESMExports();
  }
  assert.ok(appendFd >= 0);
  assert.throws(() => originalFstat(appendFd), /EBADF|bad file/i, '失败路径不得泄漏追加句柄');
  assert.deepEqual(readFileSync(file), before, '尚未写入时不得把既有账截断');
  const recovered = new PilotStore(file).load(token);
  assert.ok(recovered, '既有 token 必须仍可重放');
  assert.equal(recovered.criteriaStatus[0]!.criterion, '判据');
  rmSync(dir, { recursive: true, force: true });
});

test('Σ-3㉜: 提交意图创建失败不得触碰既有判据账', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-intent-create-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '意图预写', successCriteria: ['原判据'] }, 1_000);
  assert.ok(token);
  const before = readFileSync(file);
  const originalOpen = fs.openSync;
  try {
    (fs as unknown as Record<string, unknown>).openSync = (...args: unknown[]) => {
      if (String(args[0]).endsWith('.append-intent')) {
        throw Object.assign(new Error('append intent create denied'), { code: 'EACCES' });
      }
      return (originalOpen as (...values: unknown[]) => number)(...args);
    };
    syncBuiltinESMExports();
    assert.equal(store.recordCriteria(token, [{ criterion: '被拒修订', status: 'unverified' }], 1_100), false);
    assert.equal(store.persistent, false);
  } finally {
    (fs as unknown as Record<string, unknown>).openSync = originalOpen;
    syncBuiltinESMExports();
  }
  assert.deepEqual(readFileSync(file), before, '意图未创建时不得写入判据行');
  const recovered = new PilotStore(file).load(token);
  assert.ok(recovered);
  assert.equal(recovered.criteriaStatus[0]!.criterion, '原判据');
  assert.equal(recovered.corruption, undefined);
  rmSync(dir, { recursive: true, force: true });
});

test('Σ-3㉜: 已写入但提交意图清理失败时跨重启必须 fail-closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-intent-cleanup-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '意图收口', successCriteria: ['原判据'] }, 1_000);
  assert.ok(token);
  const originalUnlink = fs.unlinkSync;
  try {
    (fs as unknown as Record<string, unknown>).unlinkSync = (path: Parameters<typeof fs.unlinkSync>[0]) => {
      if (String(path).endsWith('.append-intent')) throw new Error('append intent cleanup denied');
      return originalUnlink(path);
    };
    syncBuiltinESMExports();
    assert.equal(store.recordCriteria(token, [{ criterion: '未收口修订', status: 'unverified' }], 1_100), false);
    assert.equal(store.persistent, false);
  } finally {
    (fs as unknown as Record<string, unknown>).unlinkSync = originalUnlink;
    syncBuiltinESMExports();
  }
  const recovered = new PilotStore(file).load(token);
  assert.ok(recovered);
  assert.match(String(recovered.corruption), /append intent/i);
  rmSync(dir, { recursive: true, force: true });
});

test('Σ-3㉜: 续跑重放必须等待未提交追加完成并拒绝读取半提交判据', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-refresh-lock-'));
  const file = join(dir, 'pilots.jsonl');
  const store = new PilotStore(file);
  const token = store.begin({ goal: '重放互斥', successCriteria: ['原判据'] }, 1_000);
  assert.ok(token);
  const originalFsync = fs.fsyncSync;
  let syncCalls = 0;
  let duringCommit: PilotStore | undefined;
  let observed = false;
  try {
    (fs as unknown as Record<string, unknown>).fsyncSync = (fd: number) => {
      syncCalls++;
      if (syncCalls === 2) {
        duringCommit = new PilotStore(file);
        observed = duringCommit.refreshRecord(token);
      }
      return originalFsync(fd);
    };
    syncBuiltinESMExports();
    assert.equal(store.recordCriteria(token, [{ criterion: '已提交修订', status: 'unverified' }], 1_100), true);
  } finally {
    (fs as unknown as Record<string, unknown>).fsyncSync = originalFsync;
    syncBuiltinESMExports();
  }
  assert.ok(duringCommit);
  assert.equal(observed, false, '锁内未 fsync 的完整行也不得被续跑重放提前接受');
  assert.equal(new PilotStore(file).load(token)!.criteriaStatus[0]!.criterion, '已提交修订');
  rmSync(dir, { recursive: true, force: true });
});

test('Σ-3⑥: autonomyEnabled=false ⇒ autonomous_run 与 autonomy_resume 均 toolErr；resume 挂载门在 autonomousRun 块之后另块注册', async () => {
  const savedEnv = snapshotEnv();
  try {
    clearEnvKeys();
    resetGlmClient();
    const cfg = makeConfig({ autonomyEnabled: false });

    const run = await runTool(createAutonomousRunTool(cfg), { goal: '任何目标' });
    assert.equal(run.status, 'FAILED');
    assert.match(String(run.state_anchor.error), /disabled/);

    const resume = await runTool(createAutonomyResumeTool(cfg), { token: 'AUTO-00000000' });
    assert.equal(resume.status, 'FAILED');
    assert.match(String(resume.state_anchor.error), /disabled/);

    // 挂载门源码取证（Φ-V 同法）：两工具各自以 autonomyEnabled 条件挂载，resume 块在后
    const src = readFileSync(new URL('../src/tools/index.ts', import.meta.url), 'utf8');
    const runBlock = src.match(/if\s*\(config\.autonomyEnabled\)\s*\{\s*[^}]*createAutonomousRunTool/s);
    const resumeBlock = src.match(/if\s*\(config\.autonomyEnabled\)\s*\{\s*[^}]*createAutonomyResumeTool/s);
    assert.ok(runBlock, 'autonomous_run 挂载门保持原样');
    assert.ok(resumeBlock, 'autonomy_resume 挂载门在场');
    assert.ok(
      src.indexOf(runBlock![0]) < src.indexOf(resumeBlock![0]),
      'autonomy_resume 注册块须在既有 autonomousRun 注册块之后',
    );
  } finally {
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3⑦ 锚点字段取证：ACTION_REQUIRED 终局（审批中断）的 state_anchor 携带 resume_token ───

test('Σ-3⑦: 宪法审批中断 ⇒ ACTION_REQUIRED 锚点携带 resume_token 字段；档案留 running 态可续跑', async () => {
  const savedEnv = snapshotEnv();
  let clicks = 0;
  const restoreSystem = patchSystem({
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { clicks++; },
  });
  try {
    clearEnvKeys();
    resetGlmClient();
    const deps: RuntimeDeps = {
      capture: async () => pngA,
      readWords: async buf => (buf === pngA ? wordsA : wordsB),
      groundVlm: async () => [],
      now: () => 1_000,
      sleep: async () => { /* 零真睡 */ },
    };

    const tool = createAutonomousRunTool(makeConfig(), deps);
    const out = await runTool(tool, { goal: '发送周报给主管' }); // 「发送」⇒ sensitive ⇒ approval-required

    assert.equal(out.status, 'ACTION_REQUIRED');
    assert.equal(out.state_anchor.reason, 'approval-required');
    assert.match(String(out.state_anchor.resume_token), /^AUTO-[0-9a-f]{8}$/, '锚点 resume_token 字段在场（非 achieved 终局）');
    assert.ok(String(out.next_step).includes('autonomy_resume'), 'next_step 指引人工裁决后续跑');
    assert.equal(clicks, 0, '审批升级零执行');

    // 审批中断的档案保持 running —— 人工裁决后 autonomy_resume 正是出口
    const rec = pilotStoreFor(makeConfig()).load(String(out.state_anchor.resume_token));
    assert.ok(rec);
    assert.equal(rec!.status, 'running');
    assert.equal(rec!.steps, 0);
  } finally {
    restoreSystem();
    restoreEnv(savedEnv);
    resetGlmClient();
  }
});

// ─── Σ-3⑧ ΑΩ-R17 档案有界：超限驱逐最旧已完成 + 原子压缩重写可再恢复 ───

test('Σ-3⑧: ΑΩ-R17 超限 ⇒ 最旧已完成被驱逐且新档可查；恰在上限不抖动；快照重写后文件可再恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-bound-'));
  const file = join(dir, 'pilots.jsonl');
  const lineTypes = (p: string) =>
    readFileSync(p, 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { type: string }).type);

  const s = new PilotStore(file, { maxRuns: 4 });
  const tk: string[] = [];
  for (let i = 0; i < 4; i++) {
    const t = s.begin({ goal: `目标${i}`, successCriteria: [`判据${i}`] }, 1_000 + i * 100);
    tk.push(t);
    s.finish(t, 'achieved', `完成${i}`, 1_050 + i * 100);
  }

  // 恰在上限：不驱逐、不重写（文件仍纯追加行型 —— 无抖动）
  assert.equal(s.list().length, 4);
  assert.equal(s.dump().evicted, 0);
  assert.equal(s.dump().total, 4);
  assert.ok(
    lineTypes(file).every(t => t === 'begin' || t === 'finish'),
    '上限内纯追加，未触发压缩重写',
  );

  // 第 5 档：驱逐最旧已完成 tk[0]；新档在库可查；其余幸存
  const t5 = s.begin({ goal: '新跑', successCriteria: ['n1'] }, 9_000);
  assert.equal(s.dump().evicted, 1, '驱逐留痕（审计可见）');
  assert.equal(s.dump().total, 4, '在库数守恒于上限');
  assert.equal(s.load(tk[0]), null, '最旧已完成被驱逐 —— 老 token 失效（设计而非事故）');
  assert.ok(s.load(t5), '新档在库可查（驱逐不伤新人）');
  assert.ok(tk.slice(1).every(t => s.load(t)), '较新的已完成档幸存');

  // 压缩阈值 = max(1, ⌊4/10⌋) = 1 ⇒ 已原子重写：文件只含幸存快照行
  assert.deepEqual(lineTypes(file), ['snapshot', 'snapshot', 'snapshot', 'snapshot']);
  assert.equal(s.dump().compactions, 1);
  assert.equal(s.dump().persistent, true);

  // 重写后文件可再恢复：new PilotStore(path) 重放快照行铸态，死档不复活
  const s2 = new PilotStore(file, { maxRuns: 4 });
  assert.equal(s2.load(tk[0]), null, '盘上死行已随重写消失');
  assert.equal(s2.list().length, 4);
  assert.equal(s2.dump().evicted, 0, '压缩后的档案重放不再触发驱逐');
  const r2 = s2.load(tk[1]!);
  assert.ok(r2, '幸存终局档复原');
  assert.equal(r2!.status, 'done');
  assert.equal(r2!.phase, 'achieved');
  assert.equal(r2!.summary, '完成1');
  assert.equal(r2!.goal.successCriteria[0], '判据1');
  const r5 = s2.load(t5);
  assert.ok(r5, '进行中档随快照复原');
  assert.equal(r5!.status, 'running');

  // 恢复后续脉不断：快照行 + 追加行混合文件照常重放
  s2.recordStep(
    t5,
    { stepIndex: 0, action: { kind: 'click', target: { label: '按钮N' } }, outcome: 'progress', at: 9_100 },
    [{ criterion: 'n1', status: 'met' }],
  );
  s2.finish(t5, 'achieved', '续跑达成', 9_200);
  const s3 = new PilotStore(file, { maxRuns: 4 });
  const r5b = s3.load(t5);
  assert.ok(r5b);
  assert.equal(r5b!.status, 'done');
  assert.equal(r5b!.steps, 1, '快照后的追加步账照常累计');
  assert.equal(r5b!.trajectory[0]!.label, '按钮N');
  assert.ok(r5b!.criteriaStatus.every(c => c.status === 'met'));
});

// ─── Σ-3⑨ ΑΩ-R17 驱逐政策：进行中永不驱逐；全在进行中诚实跳过 ───

test('Σ-3⑨: ΑΩ-R17 进行中档案永不驱逐（超限诚实跳过）；完成即参与驱逐 —— 最旧者优先', () => {
  const s = new PilotStore(undefined, { maxRuns: 2 }); // 纯内存小上限
  const t1 = s.begin({ goal: '长跑一', successCriteria: ['a'] }, 100);
  const t2 = s.begin({ goal: '长跑二', successCriteria: ['b'] }, 200);
  const t3 = s.begin({ goal: '长跑三', successCriteria: ['c'] }, 300); // 超限但全在进行中
  assert.equal(s.dump().total, 3, '全在进行中 ⇒ 诚实跳过（不驱逐活跃血脉来凑数）');
  assert.equal(s.dump().evicted, 0);
  assert.ok([t1, t2, t3].every(t => s.load(t)), '三档全在（running 不驱逐）');

  // t1 完成 ⇒ 成为「最旧已完成」候选，finish 补驱
  s.finish(t1, 'failed', '终局失败', 400);
  assert.equal(s.dump().total, 2);
  assert.equal(s.dump().evicted, 1);
  assert.equal(s.load(t1), null, '完成后即遭驱逐（最旧已完成优先于较新进行中）');
  assert.ok(s.load(t2) && s.load(t3), '进行中两档幸存');
  assert.equal(s.dump().maxRuns, 2, '审计面携带上限配置');
});

// ─── Σ-3⑩ ΑΩ-R17 端到端：缺省上限 500；被驱逐 token 经 autonomy_resume 诚实拒绝 ───

test('Σ-3⑩: ΑΩ-R17 缺省上限 500 —— 第 501 档驱逐最旧；盘上死行未达阈值不重写；老令牌 resume ⇒ toolErr', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sigma3-cap500-'));
  const file = join(dir, 'pilots.jsonl');
  const cfg = makeConfig({ autonomyTracePath: file });
  const store = pilotStoreFor(cfg); // 与工具同源的缓存实例（pilotStoreFor 同路径同实例）

  let oldest = '';
  for (let i = 0; i < 501; i++) {
    const t = store.begin({ goal: `高频运行${i}`, successCriteria: ['c'] }, 1_000 + i);
    if (i === 0) oldest = t;
    store.finish(t, 'achieved', `done ${i}`, 1_100 + i);
  }
  assert.equal(store.dump().total, 500, '缺省上限 500 守恒');
  assert.equal(store.dump().evicted, 1, '恰第 501 档驱逐最旧一份');
  assert.equal(store.load(oldest), null, '最老令牌失效');
  assert.equal(store.dump().compactions, 0, '驱逐 1 < 阈值 50 ⇒ 未重写（追加为主，防抖动）');

  // 纯追加文件（1002 行）重放：盘上死行铸态后再驱逐 —— 死档不复活、计数守恒
  const re = new PilotStore(file);
  assert.equal(re.dump().total, 500, '重放守恒于上限（list 另有 50 条展示帽，计数走 dump）');
  assert.equal(re.list().length, 50, 'list 展示帽照常');
  assert.equal(re.load(oldest), null);
  assert.equal(re.dump().evicted, 1, '重放后补驱留痕');
  assert.equal(re.dump().persistent, true);

  // 老令牌过期诚实：autonomy_resume 走既有「No pilot run found」拒绝路径
  const resume = createAutonomyResumeTool(cfg);
  const out = await runTool(resume, { token: oldest });
  assert.equal(out.status, 'FAILED');
  assert.match(String(out.state_anchor.error), /No pilot run found/, '失效 token 明确拒绝而非谎报可续');
});
