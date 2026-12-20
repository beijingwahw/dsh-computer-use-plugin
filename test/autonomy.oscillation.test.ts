// test/autonomy.oscillation.test.ts
// 自主环 p-周期震荡升级（oscillationTracker 入环）：证明并钉死「progress 交织循环」盲区。
//
// 病灶（证据锚）：driveLoop 的环内停机判据只有两条 —— ① 宪法卡死律
//   consecutiveNoEffect≥3（尾部连续 no_effect）② 步保险丝 maxSteps。两者都对
//   「每步都报 progress、但世界在 A→B→A→B 间往返、判据永不达成」的循环失明：
//   progress 重置 no_effect 连击，detectStagnation 只看尾部同类 no_effect 段也被
//   交织的 progress 打断。宿主驱动路径经 actionVerifier.renderVerdict 喂
//   oscillationTracker.observe 早已能检出此循环并回「STEP BACK」告警，但自主环
//   的验证走 runtime.verdict.combineRoiVerdict —— 从不观测振荡。结果：此类 run
//   烧满步预算 aborted 而非提前升级人工。
//
// 修法：把既有 oscillationTracker 器官（周期 1..4、汉明容差、3 完整周期阈值）接入
//   driveLoop —— 仅对 progress 步的 snapshotDhash 喂观测（per-run 键），命中 p-周期
//   ⇒ escalated/escalateReason='oscillation' 提前升级。progress-only 过滤令死亡世界
//   （全 no_effect）仍归宪法卡死律管辖，B6 逐字节不变。
//
// 用例：
//   OSC-a 跑步机循环：click/scroll 均 progress、dhash A→B→A→B、判据永不达成
//          ⇒ 第 6 个 progress 步（p=2 的 3 完整周期）升级 'oscillation'，远早于 24 步保险丝
//   OSC-b 死亡世界不误伤：首击 progress 后全 no_effect、dhash 恒定 ⇒ 宪法卡死律
//          consecutiveNoEffect≥3 否决 'constitution-veto'（振荡环只收到 1 帧 progress，永不触发）
//   OSC-c  productive 向导不误伤：3 步互异 dhash 全 progress 达成 ⇒ achieved 未升级
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAutonomousLoop } from '../src/autonomy/autoPilot.ts';
import type { AutonomyDeps, StepRecord } from '../src/autonomy/autoPilot.ts';
import { oscillationTracker } from '../src/oscillationTracker.ts';

type Goal = AutonomyDeps['goal'];
type Spec = Goal['spec'];
type Act = StepRecord['action'];
type Decision = Awaited<ReturnType<AutonomyDeps['policy']['decide']>>;
type ExecResult = Awaited<ReturnType<AutonomyDeps['execute']>>;
type Snap = Awaited<ReturnType<AutonomyDeps['perceive']>>;
type StubPhase = 'planning' | 'acting' | 'verifying' | 'blocked' | 'achieved' | 'failed' | 'aborted';

/** 永不达成的目标机桩：判据恒 pending，无错误累积失败开关 */
class StubGoal {
  readonly spec: Spec;
  readonly progress: { steps: number; criteria: Array<'met' | 'violated' | 'pending'>; blockers: string[] };
  began = false;
  tickCount = 0;
  constructor(s: Spec) {
    this.spec = s;
    this.progress = { steps: 0, criteria: s.successCriteria.map(() => 'pending' as const), blockers: [] };
  }
  begin(): void { this.began = true; }
  tick(): void { this.tickCount++; this.progress.steps = this.tickCount; }
  recordCriterion(index: number, status: 'met' | 'violated'): void { this.progress.criteria[index] = status; }
  recordAll(status: 'met' | 'violated'): void { this.progress.criteria = this.progress.criteria.map(() => status); }
  addBlocker(reason: string): void { this.progress.blockers.push(reason); }
  clearBlockers(): void { this.progress.blockers = []; }
  evaluate(): { phase: StubPhase; reason: string } {
    const c = this.progress.criteria;
    if (c.length > 0 && c.every(s => s === 'met')) return { phase: 'achieved', reason: '全部成功判据已满足' };
    if (c.some(s => s === 'violated')) return { phase: 'failed', reason: '命中失败判据' };
    if (this.progress.blockers.length > 0) return { phase: 'blocked', reason: this.progress.blockers[0] };
    return { phase: this.began ? 'acting' : 'planning', reason: '进行中' };
  }
  toAnchor(): Record<string, unknown> { return { steps: this.tickCount, began: this.began }; }
}

function makeSpec(over: Partial<Spec> = {}): Spec {
  return { goal: '在循环页面里找到出口', successCriteria: ['出口横幅出现'], ...over };
}

/** 两个互异场景的 16 位 hex dhash（汉明距 16 > 容差 6 ⇒ 确属不同场景） */
const DH_A = '0000000000000000';
const DH_B = 'ffffffffffffffff';

function snapWith(dhash: string): Snap {
  return {
    takenAt: 1_000, width: 1920, height: 1080, dhash,
    elements: [], textDigest: '', popups: [], focusedRegion: null,
    sceneLabel: '循环桌面', degraded: [],
  };
}

function clickAction(label: string): Act {
  return {
    kind: 'click',
    target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label },
    rationale: `点击「${label}」`, expectedEffect: '界面切换', utility: 0.8, riskTier: 'benign',
  };
}
const SCROLL_ACTION: Act = {
  kind: 'scroll', payload: { direction: 'down' },
  rationale: '向下滚动暴露新内容', expectedEffect: '视口下移', utility: 0.5, riskTier: 'benign',
};

/** 宪法卡死律最小桩（与真宪法 ⑤ 同律）：consecutiveNoEffect≥3 ⇒ 否决 */
const STUCK_CONSTITUTION: NonNullable<AutonomyDeps['constitution']> = {
  check: (_action, ctx) => {
    if (ctx.consecutiveNoEffect >= 3) {
      return { allowed: false, riskTier: 'benign', requiresApproval: false, reason: '连续 3 步无效果，疑似卡死循环' };
    }
    return { allowed: true, riskTier: 'benign', requiresApproval: false, reason: '准予自主执行' };
  },
};

// ─── OSC-a 跑步机循环：progress 交织 p-周期 ⇒ 提前升级 ───

test('verified edits partition visual history, stale receipts and policy step counters cannot hide a loop', async () => {
  for (const scenario of ['fresh','replay','mismatch','physical','unverified']) {
    let calls = 0;
    const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
    const result = await runAutonomousLoop({
      goal: goal as unknown as Goal,
      perceive: async () => snapWith(calls % 2 ? DH_A : DH_B),
      policy: { decide: async () => ({
        action: { ...clickAction('Option'), payload: { grounding: 'browser-control', browserStep: calls } },
        uncertain: false, degraded: false,
      }) },
      browserGoal: {
        matches: () => scenario !== 'mismatch',
        proves: () => false,
        verifiedChoiceCount: i => i !== calls - 1 || scenario === 'unverified' ? 0 :
          scenario === 'replay' ? 1 : Math.min(calls, 8),
      },
      execute: async () => {
        calls++;
        return { outcome: 'progress', physicalDispatches: scenario === 'physical' ? 1 : 0 };
      },
      sleep: async () => {},
    });
    assert.equal(result.escalateReason, 'oscillation', scenario);
    // Even after eight verified edits a subsequent six-frame cycle trips.
    assert.equal(result.steps, scenario === 'fresh' ? 14 : scenario === 'replay' ? 7 : 6, scenario);
  }
});

test('OSC-a: progress 交织 A→B→A→B 循环 ⇒ 第 6 步升级 oscillation（远早于 24 步保险丝）', async () => {
  oscillationTracker.reset();
  const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
  let perceiveCalls = 0;
  let execCalls = 0;
  let clock = 0;

  const deps: AutonomyDeps = {
    // 世界在 A/B 两态间往返：每轮感知交替返回两场景指纹
    perceive: async () => snapWith(perceiveCalls++ % 2 === 0 ? DH_A : DH_B),
    policy: {
      decide: async (): Promise<Decision> => ({
        action: execCalls % 2 === 0 ? clickAction('下一页') : SCROLL_ACTION,
        uncertain: false, degraded: false,
      }),
    },
    // 每步都「有效果」（屏幕真的变了）但判据永不达成 —— 宪法卡死律对此失明
    execute: async (): Promise<ExecResult> => { execCalls++; return { outcome: 'progress' }; },
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => (clock += 100),
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.escalated, true, 'p-周期循环必须升级人工，而非烧满保险丝');
  assert.equal(res.escalateReason, 'oscillation');
  assert.equal(res.steps, 6, 'p=2 的 3 完整周期 = 6 个 progress 帧即检出');
  assert.ok(res.steps < 24, '远早于步保险丝');
  assert.equal(res.phase, 'acting', '升级终局相取 goal.evaluate()（判据未达成 ⇒ acting）');
  assert.match(res.summary, /振荡/);
  // 轨迹全是 progress（证明这不是 no_effect 卡死，而是「 productive-looking」循环）
  assert.ok(res.trajectory.every(s => s.outcome === 'progress'));
  oscillationTracker.reset();
});

// ─── OSC-b 死亡世界不误伤：全 no_effect 仍归宪法卡死律 ───

test('OSC-b: 死亡世界（首击 progress 后全 no_effect、dhash 恒定）⇒ constitution-veto 而非 oscillation', async () => {
  oscillationTracker.reset();
  const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
  let execCalls = 0;
  let clock = 0;

  const deps: AutonomyDeps = {
    perceive: async () => snapWith(DH_A), // 死亡世界：屏幕永不变
    policy: { decide: async (): Promise<Decision> => ({ action: clickAction('死链'), uncertain: false, degraded: false }) },
    execute: async (): Promise<ExecResult> => {
      // 首击补位 progress（与 B6 标定同律），其后全 no_effect
      return { outcome: execCalls++ === 0 ? 'progress' : 'no_effect' };
    },
    goal: goal as unknown as Goal,
    constitution: STUCK_CONSTITUTION,
    sleep: async () => {},
    now: () => (clock += 100),
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'constitution-veto', '死亡世界归宪法卡死律，振荡环不得抢判');
  assert.equal(res.steps, 4, '首击 progress + 3 no_effect ⇒ 第 4 步前宪法否决（B6 同口径）');
  assert.deepEqual(res.trajectory.map(s => s.outcome), ['progress', 'no_effect', 'no_effect', 'no_effect']);
  oscillationTracker.reset();
});

for (const outcome of ['error', 'regress'] as const) {
  test(`EXF-a: 连续三次 ${outcome} ⇒ 第 3 步提前升级 execution-failure`, async () => {
    const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
    let execCalls = 0;
    let policyCalls = 0;
    const res = await runAutonomousLoop({
      perceive: async () => snapWith(DH_A),
      policy: { decide: async () => { policyCalls++; return { action: clickAction('失败动作'), uncertain: false, degraded: false }; } },
      execute: async (): Promise<ExecResult> => { execCalls++; return { outcome }; },
      goal: goal as unknown as Goal,
      sleep: async () => {},
      now: () => 1_000,
    });
    assert.equal(res.steps, 3);
    assert.equal(execCalls, 3);
    assert.equal(policyCalls, 3);
    assert.equal(res.escalated, true);
    assert.equal(res.escalateReason, 'execution-failure');
    assert.match(res.summary, /连续 3 步执行失败/);
    assert.deepEqual(res.trajectory.map(s => s.outcome), [outcome, outcome, outcome]);
  });
}

test('EXF-b: execute 连续抛异常三次 ⇒ 提前升级而非烧满步保险丝', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
  let execCalls = 0;
  const res = await runAutonomousLoop({
    perceive: async () => snapWith(DH_A),
    policy: { decide: async () => ({ action: clickAction('异常动作'), uncertain: false, degraded: false }) },
    execute: async (): Promise<ExecResult> => { execCalls++; throw new Error('physical transport unavailable'); },
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1_000,
  });
  assert.equal(res.steps, 3);
  assert.equal(execCalls, 3);
  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'execution-failure');
  assert.match(res.summary, /连续 3 步执行失败/);
  assert.ok(res.trajectory.every(s => s.outcome === 'error' && s.note?.includes('physical transport unavailable')));
});

test('EXF-c: 非连续 error/regress 不误伤，恢复进展后可继续至达成', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
  const outcomes: Array<ExecResult['outcome']> = ['error', 'progress', 'regress', 'progress'];
  let execCalls = 0;
  const res = await runAutonomousLoop({
    perceive: async () => snapWith(DH_A),
    policy: { decide: async () => ({ action: clickAction('恢复动作'), uncertain: false, degraded: false }) },
    execute: async (): Promise<ExecResult> => {
      const index = execCalls++;
      const outcome = outcomes[index] ?? 'progress';
      return index === outcomes.length - 1
        ? { outcome, criteriaEvidence: [{ index: 0, status: 'met' }] }
        : { outcome };
    },
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1_000,
  });
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 4);
  assert.equal(res.escalated, false);
  assert.equal(res.escalateReason, undefined);
});

// ─── OSC-c productive 向导不误伤：短互异轨迹达成 ───

test('OSC-c: 3 步互异 dhash 全 progress 达成 ⇒ achieved 未升级（短 productive 轨迹零误报）', async () => {
  oscillationTracker.reset();
  const goal = new StubGoal(makeSpec({ maxSteps: 24 }));
  const dhashes = ['1111111111111111', '2222222222222222', '3333333333333333'];
  let perceiveCalls = 0;
  let execCalls = 0;
  let clock = 0;

  const deps: AutonomyDeps = {
    perceive: async () => snapWith(dhashes[Math.min(perceiveCalls++, 2)]),
    policy: { decide: async (): Promise<Decision> => ({ action: clickAction('下一步'), uncertain: false, degraded: false }) },
    execute: async (): Promise<ExecResult> => {
      execCalls++;
      return execCalls >= 3
        ? { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }
        : { outcome: 'progress' };
    },
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => (clock += 100),
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 3);
  assert.equal(res.escalated, false);
  assert.equal(res.escalateReason, undefined);
  oscillationTracker.reset();
});