// test/autonomy.autoPilot.test.ts
// 纪元 Φ（Φ-4 闭环驱动器）：核心闭环全离线确定性测试 —— 零真钟、零真睡、零网络。
// 兄弟器官（Φ-1 goalState / Φ-2 worldSnapshot / Φ-3 policyEngine / Φ-8 autonomyConstitution）
// 并行撰写中尚未落地 —— 本文件只从 autoPilot 取运行时入口与类型，其余全部以
// 字面量 + 手写桩履约（StubGoal 只实现闭环消费面，字段全公开便于断言）。覆盖：
//   Φ-4-a 顺利达成：execute 报 criteriaEvidence 双 met ⇒ 目标机 achieved；上下文逐字段
//          取证（history 累积 / budgetRemaining 递减 / goal 引用透传 / snapshot 透传）
//   Φ-4-b 宪法否决终局：allowed=false ⇒ escalated + 'constitution-veto'，零步零执行零通知
//   Φ-4-c 审批终局：requiresApproval=true ⇒ escalated + 'approval-required'，宪法上下文取证
//   Φ-4-d 策略升级终局：action.kind='escalate' ⇒ escalated，升级步入轨迹，execute 不触发
//          （顺带取证缺省宪法全放行 —— 本用例不注入 constitution）
//   Φ-4-e 步数保险丝：opts.maxSteps 覆盖 spec.maxSteps ⇒ 到顶强制 aborted
//   Φ-4-f 感知风暴：perceive 连抛 ⇒ 合成 declare 动作的 error 步收敛不炸环，逐步 tick 入账
//   Φ-4-g 错误累积失败：execute 连报 error ⇒ 目标机 tick 达阈判 failed；onStep 抛异常亦不炸环
//   Φ-4-h onStep 计数：通知条数 = 步数、stepIndex 连续、且与轨迹同物（引用相等）
//   Φ-4-i wait 沉降：走注入 sleep（缺省 300ms；opts.settleMs 覆盖），no_effect 步入轨迹，
//          宪法上下文 consecutiveNoEffect 随 wait 步递增
//   Φ-4-j 保险丝零步角：maxSteps=0 ⇒ 立即 aborted，感知零调用
//   Φ-4-k 预置阻塞零执行（纪元 Δ）：环顶终局相位预判 —— blocked-at-begin 零感知
//          零判断零执行（旧律首次相位判定在 execute 之后会漏发一个真动作）；
//          clearBlockers 康复路径不受误伤
//   Φ-4-l 宪法判决分层盖章（纪元 Δ）：executed 步入轨迹带 effectiveRiskTier
//          （垃圾判决值视为缺席）；申报分层保持原样
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAutonomousLoop, activeSteerSession } from '../src/autonomy/autoPilot.ts';
import { AutonomousCausalRun } from '../src/autonomy/causalRun.ts';
import { ObservationActionBudget } from '../src/autonomy/observationBudget.ts';
import { PolicyEngine } from '../src/autonomy/policyEngine.ts';
import { CausalSpine } from '../src/kernel/causalSpine.ts';
import { auditTrajectory } from '../src/autonomy/selfAudit.ts';
import '../src/tools/steerTools.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { AutonomyDeps, StepRecord } from '../src/autonomy/autoPilot.ts';

// ─── 类型工坊：兄弟类型缺席，全部经 AutonomyDeps 索引取型 ───

type Goal = AutonomyDeps['goal'];
type Spec = Goal['spec'];
type Act = StepRecord['action'];
type Ctx = Parameters<AutonomyDeps['policy']['decide']>[0];
type Decision = Awaited<ReturnType<AutonomyDeps['policy']['decide']>>;
type ExecResult = Awaited<ReturnType<AutonomyDeps['execute']>>;
type Snap = Awaited<ReturnType<AutonomyDeps['perceive']>>;
type Constitution = NonNullable<AutonomyDeps['constitution']>;
type StubPhase = 'planning' | 'acting' | 'verifying' | 'blocked' | 'achieved' | 'failed' | 'aborted';

// ─── 假件工坊 ───

/** 固定世界快照（dhash 恒 '9f3a' —— 断言步记录取证的锚点） */
const SNAP: Snap = {
  takenAt: 1_000, width: 1920, height: 1080, dhash: '9f3a',
  elements: [], textDigest: '', popups: [], focusedRegion: null,
  sceneLabel: '测试桌面', degraded: [],
};

/** 目标规格铸造器（缺省两判据，可局部覆盖） */
function makeSpec(over: Partial<Spec> = {}): Spec {
  return { goal: '打开系统设置', successCriteria: ['设置窗口可见', '焦点落在设置页'], ...over };
}

/** 手写目标机桩（Φ-1 兄弟契约的面具）：判据台账 + tick 达阈失败 + 相位裁决 */
class StubGoal {
  readonly spec: Spec;
  readonly progress: { steps: number; criteria: Array<'met' | 'violated' | 'pending'>; blockers: string[] };
  began = false;
  tickCount = 0;
  /** tick 次数达到该阈值 ⇒ evaluate 判 failed（错误累积失败路径的开关） */
  failAfterNTicks: number | null = null;

  constructor(s: Spec) {
    this.spec = s;
    this.progress = {
      steps: 0,
      criteria: s.successCriteria.map(() => 'pending' as const),
      blockers: [],
    };
  }
  begin(): void { this.began = true; }
  tick(): void { this.tickCount++; this.progress.steps = this.tickCount; }
  recordCriterion(index: number, status: 'met' | 'violated'): void {
    this.progress.criteria[index] = status;
  }
  recordAll(status: 'met' | 'violated'): void {
    this.progress.criteria = this.progress.criteria.map(() => status);
  }
  addBlocker(reason: string): void { this.progress.blockers.push(reason); }
  clearBlockers(): void { this.progress.blockers = []; }
  evaluate(): { phase: StubPhase; reason: string } {
    const c = this.progress.criteria;
    if (c.length > 0 && c.every(s => s === 'met')) return { phase: 'achieved', reason: '全部成功判据已满足' };
    if (c.some(s => s === 'violated')) return { phase: 'failed', reason: '命中失败判据' };
    if (this.failAfterNTicks !== null && this.tickCount >= this.failAfterNTicks) {
      return { phase: 'failed', reason: '连续错误累积失败' };
    }
    if (this.progress.blockers.length > 0) return { phase: 'blocked', reason: this.progress.blockers[0] };
    return { phase: this.began ? 'acting' : 'planning', reason: '进行中' };
  }
  toAnchor(): Record<string, unknown> { return { steps: this.tickCount, began: this.began }; }
}

/** 点击动作字面量 */
function clickAction(label: string): Act {
  return {
    kind: 'click',
    target: { bbox: { x0: 10, y0: 20, x1: 60, y1: 50 }, center: { x: 35, y: 35 }, label },
    rationale: `点击「${label}」`,
    expectedEffect: '目标界面出现',
    utility: 0.8,
    riskTier: 'benign',
  };
}

/** 观察动作字面量（永不改变世界 —— 保险丝用例的 filler） */
const INSPECT_ACTION: Act = {
  kind: 'inspect',
  rationale: '观察当前界面收集线索',
  expectedEffect: '获得更多上下文',
  utility: 0.3,
  riskTier: 'benign',
};

/** 沉降动作字面量（wait 专用） */
const WAIT_ACTION: Act = {
  kind: 'wait',
  payload: { note: '等列表加载' },
  rationale: '等待界面沉降',
  expectedEffect: '界面进入稳定态',
  utility: 0.2,
  riskTier: 'benign',
};

/** 升级动作字面量（策略主动移交） */
const ESCALATE_ACTION: Act = {
  kind: 'escalate',
  rationale: '目标元素在屏幕上不存在',
  expectedEffect: '移交上级决策',
  utility: 0.1,
  riskTier: 'benign',
};

test('live pilot seals alternative outcomes before dispatch and hands off only observed feedback', async () => {
  const causalRun = new AutonomousCausalRun('private-run');
  const contexts: Ctx[] = [];
  let dispatches = 0;
  const result = await runAutonomousLoop({
    causalRun,
    perceive: async () => SNAP,
    policy: { decide: async ctx => {
      contexts.push(ctx);
      return { action: ctx.history.length === 2 ? ESCALATE_ACTION : clickAction('private-label'), uncertain: false, degraded: false };
    } },
    execute: async () => {
      dispatches++;
      assert.equal(causalRun.feedback(), undefined);
      const runtime = new CausalSpine({ runId: 'private-run' });
      runtime.terminal(dispatches === 1 ? 'unknown' : 'completed');
      return { outcome: dispatches === 1 ? 'no_effect' : 'progress', physicalDispatches: 1, causalEvidence: runtime.snapshot() };
    },
    goal: new StubGoal(makeSpec({ maxSteps: 4 })) as unknown as Goal,
  }, { maxSteps: 4 });
  assert.equal(dispatches, 2);
  assert.equal(result.escalateReason, 'policy-escalate');
  assert.equal(contexts[0].causalFeedback, undefined);
  assert.equal(contexts[1].causalFeedback?.firstDifference, 4);
  assert.deepEqual(contexts.map(ctx => ctx.causalFeedback?.observed), [undefined, 'unchanged', 'effect']);
  assert.equal(result.causalRun?.comparisons, 8);
  assert.equal(result.causalRun?.divergences, 1);
  assert.doesNotMatch(JSON.stringify(result.causalRun), /private-label|private-run/);
});

test('built-in policy inspects a repeated click miss only with matching execution evidence', async () => {
  for (const mode of ['verified', 'missing', 'different-action'] as const) {
    const run = new AutonomousCausalRun('stuck');
    const policy = new PolicyEngine({ useVlmWhenUncertain: false });
    const actions: string[] = [];
    const result = await runAutonomousLoop({
      causalRun: run, perceive: async () => SNAP,
      policy: { decide: async ctx => {
        if (ctx.history.length < 2) return { action: clickAction('target'), uncertain: false, degraded: false };
        return policy.decide(ctx);
      } },
      execute: async action => {
        actions.push(action.kind);
        const trace = new CausalSpine({ runId: 'stuck' });
        trace.terminal('unknown');
        if (mode === 'different-action' && actions.length === 2) action.target = clickAction('other').target;
        return { outcome: 'no_effect', physicalDispatches: 1,
          ...(mode === 'missing' ? {} : { causalEvidence: trace.snapshot() }) };
      },
      goal: new GoalStateMachine(makeSpec({ maxSteps: 3 })),
    }, { maxSteps: 3 });
    assert.deepEqual(actions, ['click', 'click', mode === 'verified' ? 'inspect' : 'scroll'], mode);
    assert.equal(result.causalRun?.comparisons, 12);
  }
});

function causalFixture() {
  const actions: Act[] = ['local-A', 'local-B', 'local-C'].map((label, index) => ({
    ...clickAction(label),
    target: { label, center: { x: 40 + index * 90, y: 40 },
      bbox: { x0: 20 + index * 90, x1: 60 + index * 90, y0: 20, y1: 60 } },
    payload: { criterion: 'page-ready', matchScore: [0.63, 0.92, 0.4][index]! },
  }));
  const frame: Snap = { ...SNAP, elements: actions.map((a, i) => ({ ...a.target!, role: 'button',
    interactive: true, source: 'local', confidence: [0.9, 0.52, 0.5][i]! })) };
  const decision = { action: actions[0]!, candidates: actions, degraded: false, uncertain: false };
  const goal = new GoalStateMachine(makeSpec({ successCriteria: ['page-ready'], maxSteps: 6 }));
  const ctx: Ctx = { spec: goal.spec, goal: goal.progress, history: [], snapshot: frame,
    budgetRemaining: { steps: 3, ms: 2000 } };
  return { actions, frame, decision, ctx, goal };
}

function causalReceipt(outcome: 'progress' | 'no_effect' | 'error', count = 1): ExecResult {
  const trace = new CausalSpine({ runId: 'choose' });
  trace.terminal(outcome === 'progress' ? 'completed' : outcome === 'error' ? 'failed' : 'unknown');
  return { outcome, physicalDispatches: count, causalEvidence: trace.snapshot() };
}

test('causal horizon changes the leading action and seals distinct contingent paths under a bounded budget', () => {
  const { ctx, decision } = causalFixture();
  for (const steps of [1, 2, 3, 40]) {
    const run = new AutonomousCausalRun('choose');
    const plan = run.choose({ ...ctx, budgetRemaining: { steps, ms: 900 } }, decision, 'surface', 'r1');
    assert.equal(plan.action.target?.label, steps === 1 ? 'local-A' : 'local-B');
    run.prepare(plan.action, SNAP.dhash)!(causalReceipt('progress'));
    const report = run.report()!;
    const choice = report.choices!;
    assert.equal(choice.paths, 3);
    assert.equal(choice.last.paths[0]!.steps[0], choice.last.selected);
    for (const path of choice.last.paths) {
      assert.equal(path.steps.length, Math.min(steps, 3));
      assert.equal(new Set(path.steps).size, path.steps.length);
    }
    assert.doesNotMatch(JSON.stringify(report), /local-[ABC]|page-ready|surface/);
    choice.last.paths.length = 0;
    assert.equal(run.report()!.choices!.last.paths.length, 3);
  }
});

test('a single grounded candidate preserves the ordinary policy contract', () => {
  const { ctx, actions, decision } = causalFixture();
  const run = new AutonomousCausalRun('single-candidate');
  const single = {
    ...decision,
    action: actions[0]!,
    candidates: [actions[0]!],
  };
  const plan = run.choose({ ...ctx, snapshot: { ...ctx.snapshot, elements: [ctx.snapshot.elements[0]!] } },
    single, 'surface', 'r1');
  assert.equal(plan.action, actions[0]);
  assert.equal(run.report(), undefined);
});

test('causal choice supports grouped scroll alternatives and rejects unsafe hotkeys', () => {
  const { ctx } = causalFixture();
  const down = {
    kind: 'scroll' as const,
    payload: { direction: 'down', amount: 5, criterion: 'SCROLL down 5', causalGroup: 'viewport' },
    rationale: '向下查找', expectedEffect: '视口下移', utility: 0.4, riskTier: 'benign' as const,
  };
  const up = {
    kind: 'scroll' as const,
    payload: { direction: 'up', amount: 5, criterion: 'SCROLL up 5', causalGroup: 'viewport' },
    rationale: '向上回看', expectedEffect: '视口上移', utility: 0.95, riskTier: 'benign' as const,
  };
  const scrollCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: ['SCROLL down 5', 'SCROLL up 5'] } };
  const scrollRun = new AutonomousCausalRun('scroll-choice');
  const scrollPlan = scrollRun.choose(scrollCtx, {
    action: down, candidates: [down, up], uncertain: false, degraded: false,
  }, 'surface', 'r1');
  assert.equal(scrollPlan.action, up);

  const unsafe = {
    kind: 'hotkey' as const,
    payload: { keys: ['ctrl', 's'], criterion: 'HOTKEY ctrl+s' },
    rationale: '保存', expectedEffect: '写入文件', utility: 0.9, riskTier: 'benign' as const,
  };
  const unsafeCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: ['HOTKEY ctrl+s'] } };
  const unsafeRun = new AutonomousCausalRun('unsafe-hotkey');
  assert.equal(unsafeRun.choose(unsafeCtx, {
    action: unsafe, candidates: [unsafe], uncertain: false, degraded: false,
  }, 'surface', 'r1').action, unsafe);
});

test('causal choice grounds type, drag, and native window alternatives before branching', () => {
  const { ctx } = causalFixture();
  const input = { label: 'Name', role: 'input', interactive: true, source: 'local' as const, confidence: 0.93,
    bbox: { x0: 100, y0: 100, x1: 300, y1: 140 }, center: { x: 200, y: 120 } };
  const typeA = {
    kind: 'type' as const, target: { label: input.label, bbox: input.bbox, center: input.center },
    payload: { text: 'alpha', criterion: 'TYPE "alpha"', causalGroup: 'name-field' },
    rationale: '输入 alpha', expectedEffect: '字段出现 alpha', utility: 0.4, riskTier: 'benign' as const,
  };
  const typeB = { ...typeA, payload: { ...typeA.payload, text: 'beta', criterion: 'TYPE "beta"' }, utility: 0.95 };
  const typeCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: ['TYPE "alpha"', 'TYPE "beta"'] },
    snapshot: { ...ctx.snapshot, elements: [input] } };
  const typePlan = new AutonomousCausalRun('causal-type').choose(typeCtx, {
    action: typeA, candidates: [typeA, typeB], uncertain: false, degraded: false,
  }, 'surface', 'r1');
  assert.equal(typePlan.action, typeB);

  const source = { label: 'Card A', role: 'button', interactive: true, source: 'local' as const, confidence: 0.91,
    bbox: { x0: 420, y0: 100, x1: 520, y1: 180 }, center: { x: 470, y: 140 } };
  const destination = { label: 'Lane B', role: 'button', interactive: true, source: 'local' as const, confidence: 0.88,
    bbox: { x0: 700, y0: 100, x1: 820, y1: 200 }, center: { x: 760, y: 150 } };
  const destinationAlt = { label: 'Lane C', role: 'button', interactive: true, source: 'local' as const, confidence: 0.96,
    bbox: { x0: 900, y0: 100, x1: 1020, y1: 200 }, center: { x: 960, y: 150 } };
  const dragA = {
    kind: 'drag' as const, target: { label: source.label, bbox: source.bbox, center: source.center },
    payload: { end: destination.center, toLabel: destination.label, criterion: '拖拽 "Card A" 到 "Lane B"', causalGroup: 'card-move' },
    rationale: '拖动卡片', expectedEffect: '卡片移动', utility: 0.5, riskTier: 'benign' as const,
  };
  const dragB = { ...dragA, payload: { ...dragA.payload, end: destinationAlt.center, toLabel: destinationAlt.label }, utility: 0.9 };
  const dragCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: [dragA.payload.criterion] },
    snapshot: { ...ctx.snapshot, elements: [source, destination, destinationAlt] } };
  const dragPlan = new AutonomousCausalRun('causal-drag').choose(dragCtx, {
    action: dragA, candidates: [dragA, dragB], uncertain: false, degraded: false,
  }, 'surface', 'r1');
  assert.equal(dragPlan.action, dragB);

  const switchA = {
    kind: 'switch_window' as const,
    payload: { windowId: 'x11:42', criterion: 'SWITCH_WINDOW x11:42', causalGroup: 'front-window' },
    rationale: '切换窗口', expectedEffect: '目标窗口前台', utility: 0.45, riskTier: 'sensitive' as const,
  };
  const switchB = { ...switchA, payload: { ...switchA.payload, windowId: 'x11:43', criterion: 'SWITCH_WINDOW x11:43' }, utility: 0.92 };
  const switchCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: ['SWITCH_WINDOW x11:42', 'SWITCH_WINDOW x11:43'] } };
  const switchPlan = new AutonomousCausalRun('causal-window').choose(switchCtx, {
    action: switchA, candidates: [switchA, switchB], uncertain: false, degraded: false,
  }, 'surface', 'r1');
  assert.equal(switchPlan.action, switchB);

  const unsafeDrag = { ...dragA, riskTier: 'sensitive' as const };
  assert.equal(new AutonomousCausalRun('causal-drag-risk').choose(dragCtx, {
    action: unsafeDrag, candidates: [unsafeDrag], uncertain: false, degraded: false,
  }, 'surface', 'r1').action, unsafeDrag);
});

test('causal choice supports grounded browser focus and hover alternatives while excluding unsafe or stale gestures', () => {
  const { ctx } = causalFixture();
  const input = { label: 'Search', role: 'textbox', interactive: true, source: 'local' as const, confidence: 0.94,
    bbox: { x0: 100, y0: 100, x1: 360, y1: 145 }, center: { x: 230, y: 122 } };
  const menu = { label: 'File menu', role: 'button', interactive: true, source: 'local' as const, confidence: 0.88,
    bbox: { x0: 420, y0: 60, x1: 520, y1: 100 }, center: { x: 470, y: 80 } };
  const focusA = {
    kind: 'focus' as const, target: { label: input.label, bbox: input.bbox, center: input.center },
    payload: { criterion: 'FOCUS WEB TEXTBOX: "Search"', grounding: 'browser-control', evidence: 'textbox', browserStep: 0,
      causalGroup: 'browser-entry' },
    rationale: '聚焦搜索框', expectedEffect: '搜索框获得焦点', utility: 0.45, riskTier: 'benign' as const,
  };
  const focusB = { ...focusA, payload: { ...focusA.payload, browserStep: 1 }, utility: 0.91 };
  const focusCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: [focusA.payload.criterion] },
    snapshot: { ...ctx.snapshot, elements: [input] } };
  const focusPlan = new AutonomousCausalRun('causal-focus').choose(focusCtx, {
    action: focusA, candidates: [focusA, focusB], uncertain: false, degraded: false,
  }, 'browser', 'r1');
  assert.equal(focusPlan.action, focusB);

  const hoverA = {
    kind: 'hover' as const, target: { label: menu.label, bbox: menu.bbox, center: menu.center },
    payload: { criterion: 'CLICK WEB MENU ITEM: "File"', grounding: 'browser-control', evidence: 'menu', browserStep: 0,
      causalGroup: 'browser-menu' },
    rationale: '悬停菜单', expectedEffect: '菜单层展开', utility: 0.5, riskTier: 'benign' as const,
  };
  const hoverB = { ...hoverA, payload: { ...hoverA.payload, browserStep: 1 }, utility: 0.93 };
  const hoverCtx = { ...ctx, spec: { ...ctx.spec, successCriteria: [hoverA.payload.criterion] },
    snapshot: { ...ctx.snapshot, elements: [menu] } };
  const hoverPlan = new AutonomousCausalRun('causal-hover').choose(hoverCtx, {
    action: hoverA, candidates: [hoverA, hoverB], uncertain: false, degraded: false,
  }, 'browser', 'r1');
  assert.equal(hoverPlan.action, hoverB);

  const unsafe = { ...hoverA, riskTier: 'sensitive' as const };
  assert.equal(new AutonomousCausalRun('causal-hover-risk').choose(hoverCtx, {
    action: unsafe, candidates: [unsafe], uncertain: false, degraded: false,
  }, 'browser', 'r1').action, unsafe);
  const ungrounded = { ...focusA, target: { ...focusA.target, center: { x: 230, y: 300 } } };
  assert.equal(new AutonomousCausalRun('causal-focus-drift').choose(focusCtx, {
    action: ungrounded, candidates: [ungrounded], uncertain: false, degraded: false,
  }, 'browser', 'r1').action, ungrounded);
});

test('the real loop replans on a fresh observation, avoids the failed target and credits only observed recovery', async () => {
  const { frame, decision, goal } = causalFixture();
  const actions: string[] = [];
  let observations = 0;
  const result = await runAutonomousLoop({
    goal, causalRun: new AutonomousCausalRun('choose'),
    perceive: async () => ({ ...frame, takenAt: ++observations }),
    policy: { decide: async () => actions.length < 2 ? decision :
      { action: ESCALATE_ACTION, degraded: false, uncertain: false } },
    execute: async a => { actions.push(a.target!.label); return causalReceipt(actions.length === 1 ? 'no_effect' : 'progress'); },
  }, { maxSteps: 5 });
  assert.deepEqual(actions, ['local-B', 'local-A']);
  assert.ok(observations >= 3);
  assert.equal(result.causalRun?.choices?.paths, 5);
  assert.equal(result.causalRun?.choices?.alternates, 1);
  assert.equal(result.causalRun?.choices?.maxDepth, 3);
  assert.equal(result.causalRun?.choices?.matchedContinuations, 1);
  assert.equal(result.causalRun?.choices?.recoveredProgress, 1);
  assert.equal(result.causalRun?.attempts, 2);
});

test('a missing continuation is discarded rather than dispatched from a stored plan', () => {
  const { ctx, actions, decision } = causalFixture();
  const run = new AutonomousCausalRun('choose');
  const first = run.choose(ctx, decision, 'window', 'r1');
  run.prepare(first.action, SNAP.dhash)!(causalReceipt('no_effect'));
  const next = run.choose({ ...ctx, snapshot: { ...ctx.snapshot, elements: ctx.snapshot.elements.slice(1) } },
    { ...decision, action: actions[1]!, candidates: actions.slice(1) }, 'window', 'r1');
  assert.equal(next.action, actions[2]);
  run.prepare(next.action, SNAP.dhash)!(causalReceipt('progress'));
  assert.equal(run.report()!.choices!.replannedContinuations, 1);
  assert.equal(run.report()!.choices!.recoveredProgress, 1);
});

test('unknown delivery cannot become a retry after pixel drift or bypass an exhausted observation budget', () => {
  const { ctx, decision } = causalFixture();
  const run = new AutonomousCausalRun('choose');
  const first = run.choose(ctx, decision, 'window', 'r1');
  run.prepare(first.action, SNAP.dhash)!({ outcome: 'error' });
  const changed = { ...ctx, snapshot: { ...ctx.snapshot, dhash: 'abc1' } };
  const review = run.choose(changed, decision, 'window', 'r1');
  assert.equal(review.action.kind, 'inspect');
  const snapshot = new ObservationActionBudget().snapshot();
  const stopped = run.choose({ ...changed, observationBudget: { ...snapshot, remainingActions: 0 } },
    decision, 'window', 'r1');
  assert.equal(stopped.action.kind, 'escalate');
  assert.equal(run.report()!.choices!.recoveredProgress, 0);
  assert.equal(run.report()!.choices!.stops, 1);
});

test('candidate selection still goes through constitution before any dispatch', async () => {
  const { frame, decision, goal } = causalFixture();
  let executed = 0;
  const result = await runAutonomousLoop({ goal, causalRun: new AutonomousCausalRun('choose'),
    perceive: async () => frame, policy: { decide: async () => decision },
    execute: async () => { executed++; return causalReceipt('progress'); },
    constitution: { check: () => ({ allowed: false, riskTier: 'destructive', requiresApproval: false, reason: 'veto' }) },
  }, { maxSteps: 3 });
  assert.equal(result.escalateReason, 'constitution-veto');
  assert.equal(executed, 0);
  assert.equal(result.causalRun, undefined);
});

test('execution errors trigger at most one read-only review, then stop without click replay', async () => {
  const { frame, decision, goal } = causalFixture();
  const calls: string[] = [];
  const result = await runAutonomousLoop({ goal, causalRun: new AutonomousCausalRun('choose'),
    perceive: async () => ({ ...frame }), policy: { decide: async () => decision },
    execute: async a => { calls.push(a.kind); return a.kind === 'inspect'
      ? causalReceipt('no_effect', 0) : causalReceipt('error'); },
  }, { maxSteps: 6 });
  assert.deepEqual(calls, ['click', 'inspect']);
  assert.equal(result.escalateReason, 'policy-escalate');
  assert.equal(result.causalRun?.choices?.reviews, 1);
  assert.equal(result.causalRun?.choices?.stops, 1);
  assert.equal(result.causalRun?.choices?.recoveredProgress, 0);
});

test('a proposal cannot cross a changed frame, acquire a protected candidate, or credit a stale result', () => {
  const { actions, ctx, decision } = causalFixture();
  const run = new AutonomousCausalRun('choose');
  const blocked = [ { ...actions[1]!, riskTier: 'destructive' as const },
    { ...actions[1]!, payload: { ...actions[1]!.payload, value: 'unbound' } },
    { ...actions[1]!, payload: { criterion: 'foreign', matchScore: 1 } },
    { ...actions[1]!, target: { ...actions[1]!.target!, label: 'wrong' } } ];
  const plan = run.choose(ctx, { ...decision, candidates: blocked }, 'surface', 'r1');
  assert.equal(plan.action, actions[0]);
  run.prepare(plan.action, 'foreign')!(causalReceipt('no_effect'));
  assert.equal(run.report()!.choices, undefined);
  const selected = run.choose(ctx, decision, 'surface', 'r1');
  run.prepare(selected.action, SNAP.dhash)!({ ...causalReceipt('no_effect', 0), dispatchFreshness: 'stale' });
  assert.equal(run.choose(ctx, decision, 'surface', 'r1').action, selected.action);
  assert.equal(run.report()!.choices!.alternates, 0);
  assert.equal(run.report()!.choices!.recoveredProgress, 0);
});

test('causal monitor is bounded, single-settlement and never promotes a stale or foreign trace', () => {
  const run = new AutonomousCausalRun('bound');
  const foreign = new CausalSpine({ runId: 'foreign' });
  foreign.terminal('completed');
  for (let i = 0; i < 8; i++) {
    const settle = run.prepare(clickAction('sensitive'), 'frame');
    assert.ok(settle);
    settle({ outcome: 'error', physicalDispatches: 0 });
    settle({ outcome: 'progress', physicalDispatches: 1 });
    assert.equal(run.feedback()?.observed, 'withheld');
  }
  const report = run.report()!;
  assert.equal(report.comparisons, 32);
  assert.deepEqual(report.recent.map(r => r.attempt), [5, 6, 7, 8]);
  report.recent.length = 0;
  assert.equal(run.report()!.recent.length, 4);
  run.prepare(clickAction('foreign'), null)!({ outcome: 'progress', physicalDispatches: 1, causalEvidence: foreign.snapshot() });
  assert.equal(run.feedback(), undefined);
  assert.equal(run.report()?.recent.at(-1)?.observed, 'interrupted');
  run.prepare(clickAction('stale'), null)!({ outcome: 'no_effect', dispatchFreshness: 'stale', physicalDispatches: 0 });
  assert.equal(run.feedback(), undefined);
  assert.equal(run.report()?.recent.at(-1)?.observed, 'stale');
  run.interrupt('before-perceive');
  assert.equal(run.report()?.interruptions, 1);
  assert.equal(run.report()?.attempts, 10);
});

test('before-perception failures invalidate feedback without repeating a dispatch', async () => {
  let observations = 0, executions = 0;
  const run = new AutonomousCausalRun('handoff');
  const contexts: Ctx[] = [];
  const result = await runAutonomousLoop({
    causalRun: run, perceive: async () => SNAP,
    beforePerceive: async () => { if (++observations === 2) throw new Error('handoff failed'); },
    policy: { decide: async ctx => {
      contexts.push(ctx);
      return { action: ctx.history.length ? ESCALATE_ACTION : clickAction('first'), uncertain: false, degraded: false };
    } },
    execute: async () => { executions++; return { outcome: 'no_effect', physicalDispatches: 1 }; },
    goal: new StubGoal(makeSpec({ maxSteps: 4 })) as unknown as Goal,
  }, { maxSteps: 4 });
  assert.deepEqual(result.trajectory.map(row => row.action.kind), ['click', 'declare', 'escalate']);
  assert.equal(executions, 1);
  assert.equal(contexts[1].causalFeedback, undefined);
  assert.equal(result.causalRun?.interruptions, 1);
  assert.equal(result.causalRun?.attempts, 1);
  assert.equal(result.causalRun?.recent.length, 1);
});

// ─── Σ-3 续跑历史：累计轨迹与本轮预算分离 ───

test('Σ-3 续跑历史: 首 decision 携带旧动作/结局，步号连续且本轮预算重新起算', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 1 }));
  const prior: StepRecord = {
    stepIndex: 0,
    action: clickAction('旧入口'),
    outcome: 'no_effect',
    snapshotDhash: 'old-frame',
    at: 10,
    effectiveRiskTier: 'sensitive',
  };
  const contexts: Ctx[] = [];
  const tried: string[][] = [];
  let branchStepIndex: number | undefined;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async ctx => {
      contexts.push(ctx);
      return { action: clickAction('新入口'), uncertain: false, degraded: false };
    } },
    execute: async () => ({ outcome: 'progress' }),
    goal: goal as unknown as Goal,
    branchLedger: {
      record: (_options, ctx, meta) => {
        tried.push([...(ctx.triedActionKeys ?? [])]);
        branchStepIndex = meta?.stepIndex;
      },
      generateCard: () => null,
    },
    sleep: async () => {},
    now: () => 20,
  }, { maxSteps: 1, initialTrajectory: [prior] });

  assert.equal(res.phase, 'aborted');
  assert.equal(res.steps, 1, 'result.steps 只计本轮 continuation');
  assert.equal(contexts.length, 1);
  assert.deepEqual(contexts[0].history, [{ action: prior.action, outcome: 'no_effect' }]);
  assert.equal(contexts[0].budgetRemaining?.steps, 1, '旧轨迹不得侵占续跑预算');
  assert.deepEqual(tried[0], ['click:旧入口'], '岔路账保留断点前的去重记忆');
  assert.equal(branchStepIndex, 1, '岔路账步号沿累计轨迹连续');
  assert.deepEqual(res.trajectory.map(s => s.stepIndex), [0, 1], '累计轨迹步号连续');
  assert.equal(res.trajectory[0].effectiveRiskTier, 'sensitive');
  assert.equal(res.trajectory[0].snapshotDhash, 'old-frame');
});

test('Σ-3 累计审计: 终局回看包含断点前轨迹，不把续跑片段误判为健康', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 1 }));
  const prior: StepRecord[] = [0, 1, 2].map(stepIndex => ({
    stepIndex,
    action: clickAction('失效入口'),
    outcome: 'no_effect',
    snapshotDhash: `old-${stepIndex}`,
    at: stepIndex,
  }));
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress' }),
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 10,
  }, { maxSteps: 1, initialTrajectory: prior });

  assert.equal(res.trajectory.length, 4);
  const audit = auditTrajectory(res.trajectory);
  assert.equal(audit.verdict, 'oscillating');
  assert.ok(audit.findings.some(f => f.code === 'OSC-1'), '断点前三次重复动作必须进入终局审计');
});

test('D-G155: 精确 CLICK 动作证据跨 OCR 复核保持 met', async () => {
  const clickCriterion = 'CLICK "查找"';
  const saveCriterion = 'HOTKEY Ctrl+S';
  const goal = new GoalStateMachine({
    goal: '聚焦查找框并保存', successCriteria: [clickCriterion, saveCriterion], maxSteps: 3,
  }, () => 1);
  const actions: Act[] = [
    { ...clickAction('查找'), payload: { criterion: clickCriterion } },
    {
      kind: 'hotkey', payload: { keys: ['ctrl', 's'], criterion: saveCriterion },
      rationale: '保存', expectedEffect: '文件保存', utility: 0.8, riskTier: 'benign',
    },
  ];
  const results: ExecResult[] = [
    { outcome: 'progress', physicalDispatches: 1, criteriaEvidence: [{ index: 0, status: 'met' }] },
    { outcome: 'progress', physicalDispatches: 1, criteriaEvidence: [{ index: 1, status: 'met' }] },
  ];
  let executeCalls = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: actions[executeCalls], uncertain: false, degraded: false }) },
    execute: async () => results[executeCalls++],
    criteriaRecheck: async () => null,
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(res.phase, 'achieved');
  assert.deepEqual(goal.progress.criteriaStatus.map(row => row.status), ['met', 'met']);
});

test('D-G161: 精确 SCROLL 动作证据跨 OCR 复核保持 met，OCR 不能单独证真', async () => {
  const scrollCriterion = 'SCROLL down 5';
  const applyCriterion = 'CLICK "BOTTOM APPLY"';
  const goal = new GoalStateMachine({
    goal: '滚动到底部并提交', successCriteria: [scrollCriterion, applyCriterion], maxSteps: 4,
  }, () => 1);
  const actions: Act[] = [
    { kind: 'scroll', payload: { direction: 'down', amount: 5, criterion: scrollCriterion }, rationale: '滚动', expectedEffect: '底部出现', utility: 0.8, riskTier: 'benign' },
    { ...clickAction('BOTTOM APPLY'), payload: { criterion: applyCriterion } },
  ];
  const results: ExecResult[] = [
    { outcome: 'progress', physicalDispatches: 1, criteriaEvidence: [{ index: 0, status: 'met' }] },
    { outcome: 'progress', physicalDispatches: 1, criteriaEvidence: [{ index: 1, status: 'met' }] },
  ];
  let executeCalls = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: actions[executeCalls], uncertain: false, degraded: false }) },
    execute: async () => results[executeCalls++],
    criteriaRecheck: async () => 'SCROLL down 5 BOTTOM APPLY',
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(res.phase, 'achieved');
  assert.deepEqual(goal.progress.criteriaStatus.map(row => row.status), ['met', 'met']);

  const ocrOnlyGoal = new GoalStateMachine({
    goal: '仅凭 OCR 不得结算滚动', successCriteria: [scrollCriterion], maxSteps: 2,
  }, () => 1);
  const ocrOnly = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: actions[0], uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', physicalDispatches: 1 }),
    criteriaRecheck: async () => 'SCROLL down 5',
    goal: ocrOnlyGoal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(ocrOnly.phase, 'aborted');
  assert.notEqual(ocrOnlyGoal.progress.criteriaStatus[0]?.status, 'met');
});

// ─── Φ-4-a 顺利达成 ───

test('Φ-4-a: 顺利达成 —— criteriaEvidence 双 met ⇒ achieved；上下文逐字段取证', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 10 }));
  const decisions: Decision[] = [
    { action: clickAction('设置'), uncertain: false, degraded: false },
    { action: clickAction('搜索框'), uncertain: false, degraded: false, note: '第二步注解' },
  ];
  const execResults: ExecResult[] = [
    { outcome: 'progress' },
    { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }, { index: 1, status: 'met' }] },
  ];
  const decideCtxs: Ctx[] = [];
  const onStepRecords: StepRecord[] = [];
  let execCalls = 0;
  let clock = 0;

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        decideCtxs.push(ctx);
        return decisions[decideCtxs.length - 1];
      },
    },
    execute: async () => { return execResults[execCalls++]; },
    goal: goal as unknown as Goal,
    onStep: rec => { onStepRecords.push(rec); },
    sleep: async () => { throw new Error('本用例不得睡眠'); },
    now: () => (clock += 100),
  };

  const res = await runAutonomousLoop(deps);

  // 终局：achieved、两步、未升级
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 2);
  assert.equal(res.escalated, false);
  assert.equal(res.escalateReason, undefined);
  assert.equal(goal.began, true, '开环必须 begin');
  assert.deepEqual(goal.progress.criteria, ['met', 'met'], '判据证据逐条回填目标机');
  assert.ok(res.durationMs > 0, '注入时钟推算时长');

  // 上下文取证：history 累积 / budgetRemaining 递减 / spec·goal·snapshot 透传
  assert.equal(decideCtxs.length, 2);
  assert.equal(decideCtxs[0].history.length, 0);
  assert.equal(decideCtxs[1].history.length, 1);
  assert.equal(decideCtxs[1].history[0].action.kind, 'click');
  assert.equal(decideCtxs[1].history[0].outcome, 'progress');
  assert.equal(decideCtxs[0].budgetRemaining?.steps, 10);
  assert.equal(decideCtxs[1].budgetRemaining?.steps, 9);
  assert.equal(decideCtxs[0].spec.goal, '打开系统设置');
  assert.equal(decideCtxs[0].snapshot.dhash, '9f3a');
  assert.equal(decideCtxs[0].goal, goal.progress, 'goal.progress 必须引用透传');

  // 轨迹与 onStep
  assert.equal(onStepRecords.length, 2);
  assert.deepEqual(onStepRecords, res.trajectory);
  assert.equal(res.trajectory[0].stepIndex, 0);
  assert.equal(res.trajectory[1].stepIndex, 1);
  assert.equal(res.trajectory[0].outcome, 'progress');
  assert.equal(res.trajectory[0].snapshotDhash, '9f3a');
  assert.equal(res.trajectory[1].note, '第二步注解');
  assert.match(res.summary, /achieved/);
  assert.match(res.summary, /2\/2/);
});

// ─── Φ-4-b 宪法否决终局 ───

test('Φ-4-b: 宪法否决终局 —— allowed=false ⇒ escalated，零步零执行零通知', async () => {
  const goal = new StubGoal(makeSpec());
  let execCalls = 0;
  let onStepCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => ({ action: clickAction('清空回收站'), uncertain: false, degraded: false }),
    },
    execute: async () => { execCalls++; return { outcome: 'progress' }; },
    goal: goal as unknown as Goal,
    constitution: {
      check: () => ({
        allowed: false, riskTier: 'destructive', requiresApproval: false,
        reason: '删除类操作禁止自主执行',
      }),
    },
    onStep: () => { onStepCalls++; },
    sleep: async () => {},
    now: () => 42,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'constitution-veto');
  assert.equal(res.phase, 'acting', '否决终局相取 goal.evaluate()（未执行 ⇒ acting）');
  assert.equal(res.steps, 0, '被否决动作不入轨迹');
  assert.deepEqual(res.trajectory, []);
  assert.equal(execCalls, 0);
  assert.equal(onStepCalls, 0);
  assert.equal(goal.tickCount, 0, '被否决不算一步世界推进');
  assert.equal(res.durationMs, 0);
  assert.match(res.summary, /宪法否决/);
  assert.match(res.summary, /删除类操作禁止自主执行/);
});

// ─── Φ-4-c 审批终局 ───

test('Φ-4-c: 审批终局 —— requiresApproval=true ⇒ approval-required，宪法上下文取证', async () => {
  const goal = new StubGoal(makeSpec());
  let execCalls = 0;
  const checks: Array<{ goalText?: string; consecutiveNoEffect: number; stepsTaken: number }> = [];

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => ({
        action: {
          kind: 'hotkey', payload: { keys: 'Ctrl+S' },
          rationale: '保存文档', expectedEffect: '文件落盘', utility: 0.6, riskTier: 'sensitive',
        },
        uncertain: false, degraded: false,
      }),
    },
    execute: async () => { execCalls++; return { outcome: 'progress' }; },
    goal: goal as unknown as Goal,
    constitution: {
      check: (a, ctx) => {
        checks.push({ goalText: ctx.goalText, consecutiveNoEffect: ctx.consecutiveNoEffect, stepsTaken: ctx.stepsTaken });
        return { allowed: true, riskTier: a.riskTier, requiresApproval: true, reason: '写盘动作需人工放行' };
      },
    },
    sleep: async () => {},
    now: () => 7,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'approval-required');
  assert.equal(res.phase, 'acting');
  assert.equal(res.steps, 0);
  assert.equal(execCalls, 0, '审批未落地前不得执行');
  assert.equal(checks.length, 1);
  assert.equal(checks[0].goalText, '打开系统设置');
  assert.equal(checks[0].stepsTaken, 0);
  assert.equal(checks[0].consecutiveNoEffect, 0);
  assert.match(res.summary, /审批/);
  assert.match(res.summary, /写盘动作需人工放行/);
});

// ─── Φ-4-d 策略升级终局 ───

test('Φ-4-d: 策略升级终局 —— escalate 动作 ⇒ escalated，升级步入轨迹，零执行（缺省宪法全放行）', async () => {
  const goal = new StubGoal(makeSpec());
  let execCalls = 0;
  const onStepRecords: StepRecord[] = [];

  // 不注入 constitution —— 缺省全放行铸造器必须放行 escalate 动作
  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => ({ action: ESCALATE_ACTION, uncertain: true, degraded: false, note: '找不到目标' }),
    },
    execute: async () => { execCalls++; return { outcome: 'progress' }; },
    goal: goal as unknown as Goal,
    onStep: rec => { onStepRecords.push(rec); },
    sleep: async () => {},
    now: () => 5,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'policy-escalate');
  assert.equal(res.phase, 'acting');
  assert.equal(res.steps, 1, '升级动作本身入轨迹一步');
  assert.equal(execCalls, 0, '升级动作不执行');
  assert.equal(onStepRecords.length, 1);
  assert.equal(res.trajectory[0].action.kind, 'escalate');
  assert.equal(res.trajectory[0].outcome, 'no_effect');
  assert.match(res.summary, /目标元素在屏幕上不存在/);
});

// ─── Φ-4-e 步数保险丝 ───

test('Φ-4-e: 步数保险丝 —— opts.maxSteps 覆盖 spec.maxSteps ⇒ 到顶强制 aborted', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 99 })); // 判据永远 pending ⇒ 目标机永不终局
  let decideCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => { decideCalls++; return { action: INSPECT_ACTION, uncertain: false, degraded: false }; },
    },
    execute: async () => ({ outcome: 'progress' }),
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  };

  const res = await runAutonomousLoop(deps, { maxSteps: 3 });

  assert.equal(res.phase, 'aborted');
  assert.equal(res.steps, 3);
  assert.equal(res.escalated, false);
  assert.equal(decideCalls, 3, '恰好感知-判断-执行三轮，第四轮在保险丝处熔断');
  assert.equal(res.trajectory.length, 3);
  assert.equal(goal.tickCount, 3);
  assert.match(res.summary, /aborted/);
  assert.match(res.summary, /保险丝/);
});

// ─── Φ-4-f 感知风暴 ───

test('Φ-4-f: 感知风暴 —— perceive 连抛 ⇒ 合成 declare 的 error 步收敛不炸环', async () => {
  const goal = new StubGoal(makeSpec());
  let perceiveCalls = 0;
  let decideCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => { perceiveCalls++; throw new Error(`截屏通道崩溃 #${perceiveCalls}`); },
    policy: {
      decide: async () => { decideCalls++; return { action: clickAction('任意'), uncertain: false, degraded: false }; },
    },
    execute: async () => ({ outcome: 'progress' }),
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 3,
  };

  const res = await runAutonomousLoop(deps, { maxSteps: 2 });

  assert.equal(res.phase, 'aborted', '两步 error 后由保险丝收场');
  assert.equal(res.steps, 2);
  assert.equal(perceiveCalls, 2);
  assert.equal(decideCalls, 0, '感知失败不得触达策略');
  assert.equal(res.trajectory.length, 2);
  for (const rec of res.trajectory) {
    assert.equal(rec.outcome, 'error');
    assert.equal(rec.action.kind, 'declare', '前置阶段异常必须合成 declare 动作');
    assert.equal(rec.snapshotDhash, null);
    assert.match(String(rec.note), /截屏通道崩溃/);
  }
  assert.equal(goal.tickCount, 2, 'error 步同样推进目标机 tick');
});

// ─── D-G182：运行中精确窗口恢复（感知前宿主端口） ───

test('D-G182①: beforePerceive 每轮先于感知执行，并强制完整感知而非免看门控复用', async () => {
  const goal = new StubGoal(makeSpec({ successCriteria: ['完成'], maxSteps: 2 }));
  const events: string[] = [];
  let perceiveCalls = 0;
  const deps = {
    beforePerceive: async () => { events.push('ensure'); },
    perceive: async () => { perceiveCalls++; events.push('perceive'); return SNAP; },
    policy: { decide: async () => { events.push('decide'); return { action: INSPECT_ACTION, uncertain: false, degraded: false }; } },
    execute: async () => { events.push('execute'); return { outcome: 'no_effect' as const }; },
    goal: goal as unknown as Goal,
    frameHash: async () => SNAP.dhash,
    perceptionGate: { enabled: true },
    sleep: async () => {},
    now: () => 1,
  } as AutonomyDeps & { beforePerceive?: () => Promise<void> };

  const res = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(res.phase, 'aborted');
  assert.equal(perceiveCalls, 2, '恢复端口在场时每轮都必须新鲜感知');
  assert.deepEqual(events, [
    'ensure', 'perceive', 'decide', 'execute',
    'ensure', 'perceive', 'decide', 'execute',
  ]);
});

test('D-G182②: beforePerceive 失败 ⇒ 零感知/零策略/零执行，合成 declare error 有界收敛', async () => {
  const goal = new StubGoal(makeSpec({ maxSteps: 2 }));
  let perceiveCalls = 0;
  let decideCalls = 0;
  let executeCalls = 0;
  const deps = {
    beforePerceive: async () => { throw new Error('target window unavailable'); },
    perceive: async () => { perceiveCalls++; return SNAP; },
    policy: { decide: async () => { decideCalls++; return { action: clickAction('任意'), uncertain: false, degraded: false }; } },
    execute: async () => { executeCalls++; return { outcome: 'progress' as const }; },
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  } as AutonomyDeps & { beforePerceive?: () => Promise<void> };

  const res = await runAutonomousLoop(deps, { maxSteps: 2 });
  assert.equal(res.phase, 'aborted');
  assert.equal(res.steps, 2);
  assert.equal(perceiveCalls, 0);
  assert.equal(decideCalls, 0);
  assert.equal(executeCalls, 0);
  assert.ok(res.trajectory.every(step => step.action.kind === 'declare' && step.outcome === 'error'));
  assert.ok(res.trajectory.every(step => /target window unavailable/.test(String(step.note))));
  assert.equal(goal.tickCount, 2);
});

// ─── Φ-4-g 错误累积失败 ───

test('Φ-4-g: 错误累积失败 —— execute 连报 error，目标机达阈判 failed；onStep 抛异常不炸环', async () => {
  const goal = new StubGoal(makeSpec());
  goal.failAfterNTicks = 2;
  let execCalls = 0;
  let onStepCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => ({ action: clickAction('不稳定按钮'), uncertain: false, degraded: false }),
    },
    execute: async () => { execCalls++; return { outcome: 'error' }; },
    goal: goal as unknown as Goal,
    onStep: () => { onStepCalls++; throw new Error('观察者自身崩溃'); },
    sleep: async () => {},
    now: () => 11,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.phase, 'failed');
  assert.equal(res.steps, 2);
  assert.equal(execCalls, 2);
  assert.equal(onStepCalls, 2, '观察者每步都被通知且其异常被吞');
  assert.deepEqual(res.trajectory.map(r => r.outcome), ['error', 'error']);
  assert.equal(res.escalated, false);
  assert.match(res.summary, /failed/);
  assert.match(res.summary, /连续错误累积失败/);
});

// ─── Φ-4-h onStep 计数 ───

test('Φ-4-h: onStep 计数 —— 条数 = 步数、stepIndex 连续、与轨迹同物（引用相等）', async () => {
  const goal = new StubGoal(makeSpec({ successCriteria: ['完成标志可见'] }));
  const onStepRecords: StepRecord[] = [];
  const outcomes: ExecResult[] = [
    { outcome: 'progress' },
    { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] },
  ];
  let decideCalls = 0;
  let execCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async () => {
        decideCalls++;
        return {
          action: decideCalls === 1 ? INSPECT_ACTION : clickAction('完成'),
          uncertain: false, degraded: false,
        };
      },
    },
    execute: async () => { return outcomes[execCalls++]; },
    goal: goal as unknown as Goal,
    onStep: rec => { onStepRecords.push(rec); },
    sleep: async () => {},
    now: () => 2,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 2);
  assert.equal(onStepRecords.length, res.steps);
  assert.deepEqual(onStepRecords.map(r => r.stepIndex), [0, 1]);
  assert.equal(onStepRecords[0], res.trajectory[0], '通知的必须是轨迹里的同一个对象');
  assert.equal(onStepRecords[1], res.trajectory[1]);
  assert.equal(res.trajectory[1].action.kind, 'click');
});

// ─── Φ-4-i wait 沉降 ───

test('Φ-4-i: wait 沉降 —— 走注入 sleep（缺省 300 / settleMs 覆盖），no_effect 步入轨迹', async () => {
  /** wait 用例的依赖铸造器：第一步 wait，第二步点击并报判据 met */
  const makeWaitDeps = (collect: {
    sleepArgs: number[];
    checks: Array<{ goalText?: string; consecutiveNoEffect: number; stepsTaken: number }>;
  }): AutonomyDeps => {
    const goal = new StubGoal(makeSpec({ goal: '等待列表加载', successCriteria: ['列表加载完成'] }));
    let decideCalls = 0;
    const deps: AutonomyDeps = {
      perceive: async () => SNAP,
      policy: {
        decide: async () => {
          decideCalls++;
          return {
            action: decideCalls === 1 ? WAIT_ACTION : clickAction('列表第一项'),
            uncertain: false, degraded: false,
          };
        },
      },
      execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }),
      goal: goal as unknown as Goal,
      constitution: {
        check: (a, ctx) => {
          collect.checks.push({
            goalText: ctx.goalText,
            consecutiveNoEffect: ctx.consecutiveNoEffect,
            stepsTaken: ctx.stepsTaken,
          });
          return { allowed: true, riskTier: a.riskTier, requiresApproval: false, reason: '测试放行' };
        },
      },
      sleep: async (ms: number) => { collect.sleepArgs.push(ms); },
      now: () => 1,
    };
    return deps;
  };

  // 第一轮：缺省沉降 300ms
  const collect1 = { sleepArgs: [] as number[], checks: [] as Array<{ goalText?: string; consecutiveNoEffect: number; stepsTaken: number }> };
  const res1 = await runAutonomousLoop(makeWaitDeps(collect1));

  assert.equal(res1.phase, 'achieved');
  assert.equal(res1.steps, 2, 'wait 步 + 点击步');
  assert.deepEqual(collect1.sleepArgs, [300], 'wait 走注入 sleep，缺省 300ms，零真睡');
  assert.equal(res1.trajectory[0].action.kind, 'wait');
  assert.equal(res1.trajectory[0].outcome, 'no_effect');
  assert.equal(res1.trajectory[1].action.kind, 'click');
  // 宪法上下文：wait 步之后 consecutiveNoEffect 递增为 1
  assert.equal(collect1.checks.length, 2);
  assert.equal(collect1.checks[0].consecutiveNoEffect, 0);
  assert.equal(collect1.checks[1].consecutiveNoEffect, 1, 'wait 的 no_effect 步必须计入连败计数');
  assert.equal(collect1.checks[1].stepsTaken, 1);
  assert.equal(collect1.checks[1].goalText, '等待列表加载');

  // 第二轮：opts.settleMs=77 覆盖缺省
  const collect2 = { sleepArgs: [] as number[], checks: [] as Array<{ goalText?: string; consecutiveNoEffect: number; stepsTaken: number }> };
  const res2 = await runAutonomousLoop(makeWaitDeps(collect2), { settleMs: 77 });

  assert.deepEqual(collect2.sleepArgs, [77]);
  assert.equal(res2.phase, 'achieved');
  assert.equal(res2.steps, 2);
});

// ─── Φ-4-j 保险丝零步角 ───

test('Φ-4-j: 保险丝零步角 —— maxSteps=0 ⇒ 立即 aborted，感知零调用', async () => {
  const goal = new StubGoal(makeSpec());
  let perceiveCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => { perceiveCalls++; return SNAP; },
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress' }),
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 0,
  };

  const res = await runAutonomousLoop(deps, { maxSteps: 0 });

  assert.equal(res.phase, 'aborted');
  assert.equal(res.steps, 0);
  assert.equal(perceiveCalls, 0);
  assert.deepEqual(res.trajectory, []);
  assert.equal(goal.began, true, '开环 begin 先于保险丝');
  assert.match(res.summary, /aborted/);
});

// ─── Φ-4-k 预置阻塞零执行（纪元 Δ：环顶终局相位预判） ───

test('Φ-4-k: 预置 blocker 的目标机 —— 环顶相位预判拦截，零感知零判断零执行（旧律会漏发一个真动作）', async () => {
  const goal = new StubGoal(makeSpec());
  goal.progress.blockers.push('目标机预置阻塞：等待人工放行');
  let perceiveCalls = 0;
  let decideCalls = 0;
  let execCalls = 0;
  let onStepCalls = 0;

  const deps: AutonomyDeps = {
    perceive: async () => { perceiveCalls++; return SNAP; },
    policy: {
      decide: async () => { decideCalls++; return { action: clickAction('任意目标'), uncertain: false, degraded: false }; },
    },
    execute: async () => { execCalls++; return { outcome: 'progress' }; },
    goal: goal as unknown as Goal,
    onStep: () => { onStepCalls++; },
    sleep: async () => {},
    now: () => 1,
  };

  const res = await runAutonomousLoop(deps);

  assert.equal(res.phase, 'blocked', '终局相取目标机 evaluate');
  assert.equal(res.steps, 0, '零步入轨迹');
  assert.deepEqual(res.trajectory, []);
  assert.equal(perceiveCalls, 0, '环顶先判相位：感知不被触碰');
  assert.equal(decideCalls, 0, '策略不被咨询');
  assert.equal(execCalls, 0, '世界动作零执行 —— blocked-at-begin 不再漏发一个真实动作');
  assert.equal(onStepCalls, 0);
  assert.equal(goal.tickCount, 0);
  assert.equal(res.escalated, false, '阻塞是终局不是升级');
  assert.equal(res.escalateReason, undefined);
  assert.match(res.summary, /blocked/);
  assert.match(res.summary, /目标机预置阻塞/);
});

test('Φ-4-k: 反例 —— clearBlockers 后同一目标机照常执行（预判只拦终局相，不误伤康复路径）', async () => {
  const goal = new StubGoal(makeSpec({ successCriteria: ['完成标志可见'] }));
  goal.progress.blockers.push('临时阻塞');
  goal.clearBlockers();

  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }),
    goal: goal as unknown as Goal,
    sleep: async () => {},
    now: () => 1,
  };

  const res = await runAutonomousLoop(deps);
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 1, '无阻塞时环顶预判放行，正常走一轮执行');
});

test('外部语义更新: TeamChat 修订在决策前消费，旧动作零执行且正文进入新上下文', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 3,
  }, () => 1);
  const queue = [{
    id: 'chat-17', source: 'teamchat', receivedAt: 1, goal: '按当前限额付款',
    text: '硬件预算上限改为50，供应商仍为现有供应商',
    amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }],
  }];
  const seen: string[] = [];
  const contexts: string[] = [];
  const executed: string[] = [];
  const deps = {
    perceive: async () => SNAP,
    policy: { decide: async ctx => {
      const criterion = ctx.spec.successCriteria[0];
      seen.push(criterion);
      contexts.push(ctx.semanticUpdates?.map(u => u.text).join('|') ?? '');
      return { action: clickAction(criterion === '提交金额50' ? '提交50' : '提交80'), uncertain: false, degraded: false };
    } },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: () => queue.splice(0) },
  } as AutonomyDeps;

  const res = await runAutonomousLoop(deps);
  assert.deepEqual(seen, ['提交金额50']);
  assert.deepEqual(executed, ['提交50']);
  assert.match(contexts[0], /硬件预算上限改为50/);
  assert.equal(goal.spec.successCriteria[0], '提交金额50');
  assert.equal(res.phase, 'achieved');
});

test('外部语义更新: 生产 steer 会话不暴露自铸授权通道', async () => {
  const goal = new GoalStateMachine({
    goal: '付款', successCriteria: ['金额80'], maxSteps: 1,
  }, () => 1);
  let executions = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => {
      return { action: clickAction('提交80'), uncertain: false, degraded: false };
    } },
    execute: async () => {
      executions++;
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal, sleep: async () => {}, now: () => 1,
  });
  const session = activeSteerSession();
  assert.notEqual(session, null);
  assert.equal('submitSemanticUpdate' in session!, false);
  assert.equal('drainSemanticUpdates' in session!, false);
  assert.equal(executions, 1);
  assert.equal(res.phase, 'achieved');
});

test('外部语义更新: 决策后派发前到达 ⇒ 废弃旧决策并重规划', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 3,
  }, () => 1);
  const queue: unknown[] = [];
  const seen: string[] = [];
  const executed: string[] = [];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async ctx => {
      const criterion = ctx.spec.successCriteria[0];
      seen.push(criterion);
      if (seen.length === 1) queue.push({
        id: 'mail-3', source: 'email', receivedAt: 2, goal: '按当前限额付款',
        text: '审批邮件将限额改为50', amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }],
      });
      return { action: clickAction(criterion === '提交金额50' ? '提交50' : '提交80'), uncertain: false, degraded: false };
    } },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: () => queue.splice(0) },
  });

  assert.deepEqual(seen, ['提交金额80', '提交金额50']);
  assert.deepEqual(executed, ['提交50']);
  assert.equal(res.phase, 'achieved');
});

test('外部语义更新: 跨目标和非法修订不污染判据', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 1,
  }, () => 1);
  goal.recordCriterion(0, 'met');
  const queue: unknown[] = [null,
    { id: 'x', source: 'email', receivedAt: 1, goal: '另一个任务', text: '改为50', amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }] },
    { id: 'y', source: 'email', receivedAt: 1, goal: '按当前限额付款', text: '改为50', amendments: [{ index: 9, from: '提交金额80', to: '提交金额50' }] },
    { id: 'z', source: 'email', receivedAt: 1, goal: '按当前限额付款', text: '改为50', amendments: [{ index: 0, from: '陈旧判据', to: '提交金额50' }] },
    { id: 'space-goal', source: 'email', receivedAt: 1, goal: ' 按当前限额付款 ', text: '改为50', amendments: [{ index: 0, from: '提交金额80', to: '提交金额50' }] },
    { id: 'space-from', source: 'email', receivedAt: 1, goal: '按当前限额付款', text: '改为50', amendments: [{ index: 0, from: ' 提交金额80 ', to: '提交金额50' }] },
  ];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('提交80'), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress' }),
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: () => queue.splice(0) },
  });

  assert.equal(goal.spec.successCriteria[0], '提交金额80');
  assert.equal(goal.progress.criteriaStatus[0].status, 'met');
  assert.equal(res.phase, 'achieved');
});

test('外部语义更新: 执行中到达的失效通知不得借用旧动作证据', async () => {
  const goal = new GoalStateMachine({
    goal: '采购', successCriteria: ['已提交'], maxSteps: 2,
  }, () => 1);
  const queue: unknown[] = [];
  let decisions = 0;
  let executions = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => {
      decisions++;
      return { action: clickAction('提交'), uncertain: false, degraded: false };
    } },
    execute: async () => {
      executions++;
      queue.push({ id: 'mail-4', source: 'email', receivedAt: 2, goal: '采购', text: '订单取消', invalidate: [0] });
      return executions === 1
        ? { outcome: 'progress' as const, criteriaEvidence: [{ index: 0, status: 'met' as const }] }
        : { outcome: 'progress' as const };
    },
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: () => queue.splice(0) },
  });

  assert.equal(decisions, 2);
  assert.equal(executions, 2);
  assert.equal(goal.progress.criteriaStatus[0].status, 'unverified');
  assert.notEqual(res.phase, 'achieved');
});

test('外部语义更新: 批量修订任一原文陈旧 ⇒ 整批拒绝且旧目标可继续执行', async () => {
  const goal = new GoalStateMachine({
    goal: '付款', successCriteria: ['金额80', '供应商甲'], maxSteps: 1,
  }, () => 1);
  goal.recordAll('met');
  let executions = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('提交'), uncertain: false, degraded: false }) },
    execute: async () => { executions++; return { outcome: 'progress' }; },
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: () => [{
      id: 'atomic', source: 'email', receivedAt: 1, goal: '付款', text: '改限额和供应商',
      amendments: [
        { index: 0, from: '金额80', to: '金额50' },
        { index: 1, from: '陈旧供应商', to: '供应商乙' },
      ],
    }] },
  });
  assert.deepEqual(goal.spec.successCriteria, ['金额80', '供应商甲']);
  assert.equal(goal.specRevision, 0);
  assert.equal(executions, 0, '原目标已达成，无需执行');
  assert.equal(res.phase, 'achieved');
});

test('外部语义更新: drain 故障必须 fail-closed，禁止按未知旧目标继续派发', async () => {
  const goal = new GoalStateMachine({
    goal: '付款', successCriteria: ['已提交'], maxSteps: 1,
  }, () => 1);
  let decisions = 0;
  let executions = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => { decisions++; return { action: clickAction('提交'), uncertain: false, degraded: false }; } },
    execute: async () => { executions++; return { outcome: 'progress' }; },
    goal, sleep: async () => {}, now: () => 1,
    semanticUpdates: { drain: (): never => { throw new Error('channel unavailable'); } },
  });
  assert.equal(decisions, 0);
  assert.equal(executions, 0);
  assert.equal(res.phase, 'blocked');
  assert.match(res.summary, /语义更新通道不可判/);
});

test('动态环境: 决策后执行前修订判据 ⇒ 旧动作零执行并基于新判据重决策', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 3,
  }, () => 1);
  const seen: string[] = [];
  const executed: string[] = [];
  let amended = false;
  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        const criterion = ctx.spec.successCriteria[0];
        seen.push(criterion);
        if (!amended) {
          amended = true;
          assert.equal(goal.amendCriterion(0, '提交金额50'), true);
        }
        return {
          action: clickAction(criterion === '提交金额50' ? '提交50' : '提交80'),
          uncertain: false, degraded: false,
        };
      },
    },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  };

  const res = await runAutonomousLoop(deps);
  assert.deepEqual(seen, ['提交金额80', '提交金额50']);
  assert.deepEqual(executed, ['提交50']);
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 1);
});

test('动态环境: 执行期间修订判据 ⇒ 旧动作证据不得标记新判据', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 1,
  }, () => 1);
  const executed: string[] = [];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('提交80'), uncertain: false, degraded: false }) },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      assert.equal(goal.amendCriterion(0, '提交金额50'), true);
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.deepEqual(executed, ['提交80']);
  assert.equal(res.steps, 1, '已发生的物理动作仍必须入轨迹并消耗步数');
  assert.equal(res.trajectory.length, 1);
  assert.equal(goal.progress.criteriaStatus[0]?.criterion, '提交金额50');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified', '旧判据证据不得跨修订授权新主张');
  assert.equal(res.phase, 'aborted', '步数耗尽只能中止，不能假称新判据已达成');
});

test('动态环境: 否定判据重采期间修订 ⇒ 旧语料证据不得标记新判据', async () => {
  const goal = new GoalStateMachine({
    goal: '安全清理', successCriteria: ['mustNotAppear:误删系统文件'], maxSteps: 1,
  }, () => 1);
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('清理'), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' }),
    negativeRecheck: async () => {
      assert.equal(goal.amendCriterion(0, 'mustNotAppear:泄露凭据'), true);
      return '误删系统文件 已发生';
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(res.steps, 1);
  assert.equal(goal.progress.criteriaStatus[0]?.criterion, 'mustNotAppear:泄露凭据');
  assert.equal(goal.progress.criteriaStatus[0]?.status, 'unverified', '旧禁词语料不得证伪修订后的新判据');
  assert.equal(res.phase, 'aborted');
});

test('D-G135: 云脑建议进入下一轮决策且只消费一次', async () => {
  const goal = new GoalStateMachine({
    goal: '完成文档归档', successCriteria: ['归档完成'], maxSteps: 4,
  }, () => 1);
  const contexts: Ctx[] = [];
  const executed: string[] = [];
  let asks = 0;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        contexts.push(ctx);
        if (contexts.length === 1) {
          return {
            action: {
              kind: 'ask_vlm', rationale: '请求视觉建议', expectedEffect: '进入下一决策循环',
              utility: 0.3, riskTier: 'benign',
            },
            uncertain: true, degraded: false,
          };
        }
        if (contexts.length === 2) {
          assert.equal(ctx.vlmAdvice, '点击「保存」按钮');
          return { action: clickAction('保存'), uncertain: true, degraded: false };
        }
        return { action: ESCALATE_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async action => {
      executed.push(`${action.kind}:${action.target?.label ?? ''}`);
      asks++;
      return asks === 1
        ? { outcome: 'progress', advice: '点击「保存」按钮' }
        : { outcome: 'no_effect' };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.deepEqual(executed, ['ask_vlm:', 'click:保存']);
  assert.equal(contexts[0]?.vlmAdvice, undefined);
  assert.equal(contexts[1]?.vlmAdvice, '点击「保存」按钮');
  assert.equal(contexts[2]?.vlmAdvice, undefined, '建议消费后不得在后续决策中重复出现');
  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'policy-escalate');
});

test('D-G135: 语义修订后旧云脑建议不得进入新目标决策', async () => {
  const goal = new GoalStateMachine({
    goal: '安全归档', successCriteria: ['mustNotAppear:错误提示'], maxSteps: 3,
  }, () => 1);
  const contexts: Ctx[] = [];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        contexts.push(ctx);
        if (contexts.length === 1) {
          return {
            action: {
              kind: 'ask_vlm', rationale: '请求视觉建议', expectedEffect: '进入下一决策循环',
              utility: 0.3, riskTier: 'benign',
            },
            uncertain: true, degraded: false,
          };
        }
        return { action: ESCALATE_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async () => ({ outcome: 'progress', advice: '点击保存' }),
    negativeRecheck: async () => {
      assert.equal(goal.amendCriterion(0, 'mustNotAppear:泄露凭据'), true);
      return '错误提示 已发生';
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(contexts.length, 2);
  assert.equal(contexts[0]?.vlmAdvice, undefined);
  assert.equal(contexts[1]?.vlmAdvice, undefined, '旧画面建议不得跨语义修订污染新目标');
  assert.equal(contexts[1]?.spec.successCriteria[0], 'mustNotAppear:泄露凭据');
  assert.equal(res.escalated, true);
  assert.equal(res.escalateReason, 'policy-escalate');
});

test('D-G135: 派发前异步取帧期间修订判据 ⇒ 旧建议动作零执行', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 4,
  }, () => 1);
  const contexts: Ctx[] = [];
  const executed: string[] = [];
  let amended = false;
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        contexts.push(ctx);
        if (contexts.length === 1) {
          return {
            action: {
              kind: 'ask_vlm', rationale: '请求视觉建议', expectedEffect: '进入下一决策循环',
              utility: 0.3, riskTier: 'benign',
            },
            uncertain: true, degraded: false,
          };
        }
        if (contexts.length === 2) return { action: clickAction('保存'), uncertain: true, degraded: false };
        return { action: ESCALATE_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async action => {
      executed.push(`${action.kind}:${action.target?.label ?? ''}`);
      return { outcome: 'no_effect' };
    },
    preDispatchFrameHash: async () => {
      assert.equal(amended, false, '每个旧动作只在派发前取帧一次');
      amended = true;
      assert.equal(goal.amendCriterion(0, '提交金额50'), true);
      return SNAP.dhash;
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.deepEqual(executed, ['ask_vlm:'], '取帧 await 期间发生语义修订，旧点击不得派发');
  assert.equal(amended, true);
  assert.equal(contexts[2]?.spec.successCriteria[0], '提交金额50');
  assert.equal(res.escalated, true);
});

test('D-G135: 下一轮感知失败作废旧建议，恢复感知后不得复用', async () => {
  const goal = new GoalStateMachine({
    goal: '安全归档', successCriteria: ['归档完成'], maxSteps: 4,
  }, () => 1);
  const contexts: Ctx[] = [];
  let perceptions = 0;
  const res = await runAutonomousLoop({
    perceive: async () => {
      perceptions++;
      if (perceptions === 2) throw new Error('temporary capture failure');
      return SNAP;
    },
    policy: {
      decide: async ctx => {
        contexts.push(ctx);
        if (contexts.length === 1) {
          return {
            action: {
              kind: 'ask_vlm', rationale: '请求视觉建议', expectedEffect: '进入下一决策循环',
              utility: 0.3, riskTier: 'benign',
            },
            uncertain: true, degraded: false,
          };
        }
        return { action: ESCALATE_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async () => ({ outcome: 'progress', advice: '点击保存' }),
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1]?.vlmAdvice, undefined, '感知失败后世界未知，旧画面建议必须作废');
  assert.equal(res.escalated, true);
});

test('D-G135: 执行错误即使携带 advice 也不得回流', async () => {
  const goal = new GoalStateMachine({
    goal: '安全归档', successCriteria: ['归档完成'], maxSteps: 4,
  }, () => 1);
  const contexts: Ctx[] = [];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: {
      decide: async ctx => {
        contexts.push(ctx);
        if (contexts.length === 1) {
          return {
            action: {
              kind: 'ask_vlm', rationale: '请求视觉建议', expectedEffect: '进入下一决策循环',
              utility: 0.3, riskTier: 'benign',
            },
            uncertain: true, degraded: false,
          };
        }
        return { action: ESCALATE_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async () => ({ outcome: 'error', advice: '点击保存' }),
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1]?.vlmAdvice, undefined, '失败执行不产生可信建议');
  assert.equal(res.escalated, true);
});

test('动态环境: 无语义修订 ⇒ 决策照旧执行（零回归对照）', async () => {
  const goal = new GoalStateMachine({
    goal: '按当前限额付款', successCriteria: ['提交金额80'], maxSteps: 2,
  }, () => 1);
  const executed: string[] = [];
  const res = await runAutonomousLoop({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('提交80'), uncertain: false, degraded: false }) },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  });
  assert.deepEqual(executed, ['提交80']);
  assert.equal(res.phase, 'achieved');
});

function withPreDispatchFrameHash(
  deps: AutonomyDeps,
  preDispatchFrameHash: () => Promise<string | null>,
): AutonomyDeps {
  return { ...deps, preDispatchFrameHash } as AutonomyDeps;
}

function visualSnapshot(label: string, dhash: string, takenAt: number): Snap {
  return {
    ...SNAP,
    takenAt,
    dhash,
    textDigest: label,
    elements: [{
      label,
      role: 'button',
      bbox: { x0: 10, y0: 20, x1: 60, y1: 50 },
      center: { x: 35, y: 35 },
      confidence: 0.9,
      source: 'local',
      interactive: true,
    }],
  };
}

test('动态视觉: 决策期间同坐标目标替换 ⇒ 旧点击零派发并基于新快照重规划', async () => {
  const goal = new GoalStateMachine({
    goal: '点击当前确认按钮', successCriteria: ['已检查新界面'], maxSteps: 4,
  }, () => 1);
  const frames = [
    visualSnapshot('目标A', 'aaaaaaaaaaaaaaaa', 1_000),
    visualSnapshot('目标B', 'bbbbbbbbbbbbbbbb', 2_000),
  ];
  const seen: string[] = [];
  const executed: string[] = [];
  let perceiveCalls = 0;
  const res = await runAutonomousLoop(withPreDispatchFrameHash({
    perceive: async () => frames[Math.min(perceiveCalls++, frames.length - 1)],
    policy: {
      decide: async ctx => {
        seen.push(ctx.snapshot.textDigest);
        return seen.length === 1
          ? { action: clickAction('目标A'), uncertain: false, degraded: false }
          : { action: INSPECT_ACTION, uncertain: false, degraded: false };
      },
    },
    execute: async action => {
      executed.push(action.kind === 'click' ? action.target?.label ?? '' : action.kind);
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  }, async () => 'bbbbbbbbbbbbbbbb'));

  assert.deepEqual(seen, ['目标A', '目标B']);
  assert.deepEqual(executed, ['inspect']);
  assert.equal(perceiveCalls, 2);
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 1);
});

test('动态视觉: 派发前指纹未变 ⇒ 原决策正常执行', async () => {
  const goal = new GoalStateMachine({
    goal: '点击确认', successCriteria: ['已确认'], maxSteps: 2,
  }, () => 1);
  const executed: string[] = [];
  const res = await runAutonomousLoop(withPreDispatchFrameHash({
    perceive: async () => visualSnapshot('确认', 'aaaaaaaaaaaaaaaa', 1_000),
    policy: { decide: async () => ({ action: clickAction('确认'), uncertain: false, degraded: false }) },
    execute: async action => {
      executed.push(action.target?.label ?? '');
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  }, async () => 'aaaaaaaaaaaaaaaa'));

  assert.deepEqual(executed, ['确认']);
  assert.equal(res.phase, 'achieved');
  assert.equal(res.steps, 1);
});

test('动态视觉: 内层守卫已声明 ⇒ 跳过外层重复取证并按失效回报有界重规划', async () => {
  const goal = new GoalStateMachine({
    goal: '点击确认', successCriteria: ['已确认'], maxSteps: 2,
  }, () => 1);
  let executeCalls = 0;
  let outerFreshnessCalls = 0;
  const execute = Object.assign(async () => {
    executeCalls++;
    return { outcome: 'no_effect' as const, dispatchFreshness: 'stale' as const, note: '内层画面已变化' };
  }, { dispatchFreshnessBoundary: true });
  const res = await runAutonomousLoop(withPreDispatchFrameHash({
    perceive: async () => visualSnapshot('确认', 'aaaaaaaaaaaaaaaa', 1_000),
    policy: { decide: async () => ({ action: clickAction('确认'), uncertain: false, degraded: false }) },
    execute,
    goal,
    sleep: async () => {},
    now: () => 1,
  }, async () => {
    outerFreshnessCalls++;
    return 'aaaaaaaaaaaaaaaa';
  }));

  assert.equal(outerFreshnessCalls, 0, '真实边界守卫在场时不得重复截屏');
  assert.equal(executeCalls, 6, '连续三次失效记 error，两步预算后有界终止');
  assert.equal(res.phase, 'aborted');
  assert.equal(res.steps, 2);
  assert.ok(res.trajectory.every(step => step.outcome === 'error'));
});

test('动态视觉: 派发前指纹不可判 ⇒ 不盲发且持续失效按步预算有界收敛', async () => {
  const goal = new GoalStateMachine({
    goal: '点击确认', successCriteria: ['已确认'], maxSteps: 2,
  }, () => 1);
  let executeCalls = 0;
  let freshnessCalls = 0;
  const res = await runAutonomousLoop(withPreDispatchFrameHash({
    perceive: async () => visualSnapshot('确认', 'aaaaaaaaaaaaaaaa', 1_000),
    policy: { decide: async () => ({ action: clickAction('确认'), uncertain: false, degraded: false }) },
    execute: async () => {
      executeCalls++;
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
    },
    goal,
    sleep: async () => {},
    now: () => 1,
  }, async () => {
    freshnessCalls++;
    return null;
  }));

  assert.equal(executeCalls, 0);
  assert.ok(freshnessCalls >= 2);
  assert.ok(res.steps >= 2);
  assert.equal(res.phase, 'aborted');
  assert.ok(res.trajectory.every(step => step.outcome === 'error'));
});

test('动态视觉: 派发前取证挂起按上限收敛且零执行', { timeout: 500 }, async () => {
  const goal = new GoalStateMachine({
    goal: '点击确认', successCriteria: ['已确认'], maxSteps: 2,
  }, () => 1);
  let executeCalls = 0;
  const res = await runAutonomousLoop({
    ...withPreDispatchFrameHash({
      perceive: async () => visualSnapshot('确认', 'aaaaaaaaaaaaaaaa', 1_000),
      policy: { decide: async () => ({ action: clickAction('确认'), uncertain: false, degraded: false }) },
      execute: async () => {
        executeCalls++;
        return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] };
      },
      goal,
      sleep: async () => {},
      now: () => 1,
    }, async () => new Promise<string | null>(() => {})),
    preDispatchTimeoutMs: 5,
  });

  assert.equal(executeCalls, 0);
  assert.equal(res.phase, 'aborted');
  assert.ok(res.trajectory.every(step => step.outcome === 'error'));
});

test('动态视觉: 非物理动作不消耗派发前新鲜度证据', async () => {
  const goal = new GoalStateMachine({
    goal: '等待界面', successCriteria: ['已等待'], maxSteps: 1,
  }, () => 1);
  let freshnessCalls = 0;
  const res = await runAutonomousLoop(withPreDispatchFrameHash({
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: WAIT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' }),
    goal,
    sleep: async () => {},
    now: () => 1,
  }, async () => {
    freshnessCalls++;
    throw new Error('非物理动作不得读取新鲜度端口');
  }));

  assert.equal(freshnessCalls, 0);
  assert.equal(res.steps, 1);
  assert.equal(res.trajectory[0]?.action.kind, 'wait');
});

// ─── Φ-4-l 宪法判决分层盖章（纪元 Δ：effectiveRiskTier 回写轨迹） ───

test('Φ-4-l: executed 步入轨迹时盖 effectiveRiskTier 章（宪法判决分层）；Stub 判垃圾分层 ⇒ 视为缺席', async () => {
  const goal = new StubGoal(makeSpec({ successCriteria: ['完成标志可见'] }));

  // 宪法判 destructive 但放行不审批（Stub 自定法律）：动作申报却是 benign —— 盖章值必须以判决为准
  const deps: AutonomyDeps = {
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: clickAction('看起来无害的按钮'), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }] }),
    goal: goal as unknown as Goal,
    constitution: {
      check: a => ({
        allowed: true, riskTier: 'destructive', requiresApproval: false,
        reason: `测试盖章：申报 ${String(a.riskTier)} 判决 destructive`,
      }),
    },
    sleep: async () => {},
    now: () => 1,
  };

  const res = await runAutonomousLoop(deps);
  assert.equal(res.steps, 1);
  assert.equal(res.trajectory[0].action.riskTier, 'benign', '动作申报分层保持原样');
  assert.equal(res.trajectory[0].effectiveRiskTier, 'destructive', '轨迹步带上宪法判决分层');

  // 垃圾判决分层（非三值）⇒ 不盖章（undefined），审计回退 action.riskTier
  const junk = new StubGoal(makeSpec({ successCriteria: ['完成标志可见'] }));
  const junkDeps: AutonomyDeps = {
    ...deps,
    goal: junk as unknown as Goal,
    constitution: {
      check: () => ({
        allowed: true, riskTier: '超高' as never, requiresApproval: false, reason: '垃圾判决',
      }),
    },
  };
  const junkRes = await runAutonomousLoop(junkDeps);
  assert.equal(junkRes.steps, 1);
  assert.equal(junkRes.trajectory[0].effectiveRiskTier, undefined, '非三值判决分层视为缺席');
});

// ─── OSWorld 跨动作保持：运行生命周期清理 ───

test('OSWorld autonomy releases run leases after successful completion', async () => {
  const cleanups: string[] = [];
  const goal = new StubGoal(makeSpec({ successCriteria: ['完成'] }));
  const deps = {
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress' as const, criteriaEvidence: [{ index: 0, status: 'met' as const }] }),
    goal: goal as unknown as Goal,
    releaseInputHolds: async (reason: string) => { cleanups.push(reason); },
    sleep: async () => {},
    now: () => 1,
  };
  const result = await runAutonomousLoop(deps);
  assert.equal(result.phase, 'achieved');
  assert.deepEqual(cleanups, ['autonomy-run-end']);
});

test('OSWorld autonomy releases run leases after zero-step abort', async () => {
  const cleanups: string[] = [];
  const deps = {
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' as const }),
    goal: new StubGoal(makeSpec()) as unknown as Goal,
    releaseInputHolds: async (reason: string) => { cleanups.push(reason); },
    sleep: async () => {},
    now: () => 1,
  };
  const result = await runAutonomousLoop(deps, { maxSteps: 0 });
  assert.equal(result.phase, 'aborted');
  assert.deepEqual(cleanups, ['autonomy-run-end']);
});

test('OSWorld autonomy releases run leases after an unexpected exception and swallows cleanup failure', async () => {
  const cleanups: string[] = [];
  const deps = {
    perceive: async () => SNAP,
    policy: { decide: async () => ({ action: INSPECT_ACTION, uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' as const }),
    goal: new StubGoal(makeSpec()) as unknown as Goal,
    releaseInputHolds: async (reason: string) => { cleanups.push(reason); throw new Error('cleanup failed'); },
    sleep: async () => {},
    now: () => { throw new Error('clock failed'); },
  };
  const result = await runAutonomousLoop(deps);
  assert.equal(result.phase, 'failed');
  assert.match(result.summary, /clock failed/);
  assert.deepEqual(cleanups, ['autonomy-run-end']);
});
