// test/dg94.p1Triad.test.ts
// D-G94（ΠΑΛΙΓΓΕΝΕΣΙΑ·PG-0 遍历）：余留 P1 三件的专属执法册 —— 先红后绿。
//
// 三件病灶同属一个缺陷族：**裁决面寄生在自由文本上**。
//   ① skillResolve：步成败（resolved）靠扫审计注记里有没有 'FAILED'/'MISSING'/
//      'cannot re-anchor' 字样 —— 按钮文案或槽名自带这些词（「Show FAILED tests」
//      「slot:MISSING_count」）即把**成功**判成失败 ⇒ 步被 SKIPPED、技能可靠度
//      被冤枉衰减。修法：成败走显式失败标志，审计文案只读不判（文案逐字节不变）。
//   ② screen.py wait_stable：见 python_service/tests/test_frame_ring.py。
//   ③ autonomyConstitution：源文件立法文本停在被翻案的中间版（「goalText 不再
//      顶格」），行为却是终版旧律（goalText 恒并入扫描面保守顶格 —— Σ-3⑦/W7-D3
//      执法定谳）。行为是法、文本是它的公布面 ⇒ 文本对齐行为；改行为须先过
//      本册（宪法级改动的独立准入审判）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { resolveStep, isV2Step } from '../src/skillResolve.ts';
import type { SkillStep } from '../src/skillLibrary.ts';
import {
  AutonomyConstitution,
  type ConstitutionContext,
} from '../src/autonomy/autonomyConstitution.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

// ─── ① skillResolve：成败判定与审计文案解耦 ───

/** 文案自带失败词族的选择器 —— 旧律下每一条都被冤判 */
const TRICKY_FIND_TEXT: readonly string[] = [
  'Show FAILED tests', // 按钮文案含 FAILED
  'Retry MISSING drivers', // 按钮文案含 MISSING
  'cannot re-anchor: help', // 文案含整句失败短语
  'Export failed jobs', // 小写变体（新律与大小写无关）
  'Resend FAILED/MISSING reports', // 双词族
];

for (const findText of TRICKY_FIND_TEXT) {
  test(`D-G94-①a: findText「${findText}」重锚成功 ⇒ resolved=true（文案不绑架裁决）`, async () => {
    const r = await resolveStep(
      { tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, selector: { findText } },
      { locate: async () => ({ x: 0.25, y: 0.75 }) },
    );
    assert.equal(r.resolved, true, `notes=${JSON.stringify(r.notes)}`);
    assert.equal(r.args.x, 0.25, '重锚坐标生效');
    assert.equal(r.args.y, 0.75);
    assert.ok(r.notes.some(n => n.startsWith('re-anchored "')), '审计注记在场（只读不判）');
  });
}

test('D-G94-①b: 槽名自带 FAILED/MISSING —— 绑定成功 ⇒ resolved=true', async () => {
  const step: SkillStep = {
    tool: 'type_text',
    args: { text: '{{slot:FAILED_count}} of {{slot:MISSING_count}}' },
  };
  assert.equal(isV2Step(step), true);
  const r = await resolveStep(step, { slots: { FAILED_count: '3', MISSING_count: '7' } });
  assert.equal(r.resolved, true, `notes=${JSON.stringify(r.notes)}`);
  assert.equal(r.args.text, '3 of 7', '槽值逐字绑定');
});

test('D-G94-①c: 重锚文案与失败词族叠加 —— 仍以真实结局为准', async () => {
  // 成功 + 文案含失败词：成功
  const ok = await resolveStep(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, selector: { findText: 'FAILED' } },
    { locate: async () => ({ x: 0.5, y: 0.5 }), slots: { MISSING: 'x' } },
  );
  assert.equal(ok.resolved, true);
  // 失败 + 文案干净：失败（无假绿）
  const miss = await resolveStep(
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, selector: { findText: '保存' } },
    { locate: async () => null },
  );
  assert.equal(miss.resolved, false);
  assert.deepEqual(miss.args, { x: 0.5, y: 0.5 }, '落空不冒充新锚');
});

test('D-G94-①d: 真失败面零放松 —— 缺席槽 / 落空 / 无定位器 恒 resolved=false', async () => {
  const slotStep: SkillStep = { tool: 'type_text', args: { text: '保存 {{slot:name}}' } };
  const noSlot = await resolveStep(slotStep, {});
  assert.equal(noSlot.resolved, false);
  assert.equal(noSlot.args.text, '保存 {{slot:name}}', '缺席占位原样保留');
  const selStep: SkillStep = {
    tool: 'click_mouse', args: { x: 0.5, y: 0.5 }, selector: { findText: '保存' },
  };
  const noLocator = await resolveStep(selStep, {});
  assert.equal(noLocator.resolved, false);
  const drift = await resolveStep(selStep, { locate: async () => null });
  assert.equal(drift.resolved, false);
});

test('D-G94-①e: 审计文案逐字节不变（notes 是 execution_log 面 —— 只解耦不改写）', async () => {
  const selStep: SkillStep = {
    tool: 'click_mouse', args: { x: 0.9, y: 0.9 }, selector: { findText: '保存', offset: { x: 0.05, y: -0.02 } },
  };
  const anchored = await resolveStep(selStep, { locate: async () => ({ x: 0.5, y: 0.5 }) });
  assert.deepEqual(anchored.notes, ['re-anchored "保存" → (0.550, 0.480)']);
  const drift = await resolveStep(selStep, { locate: async () => null });
  assert.deepEqual(drift.notes, ['re-anchor FAILED: "保存" not found on screen (UI drifted beyond text)']);
  const noLocator = await resolveStep(selStep, {});
  assert.deepEqual(noLocator.notes, ['selector present but no locator wired (honest: cannot re-anchor)']);
  const bound = await resolveStep(
    { tool: 'type_text', args: { text: '{{slot:a}} {{slot:b}}' } },
    { slots: { a: '1', b: '2' } },
  );
  assert.deepEqual(bound.notes, ['slots bound: a,b']);
  const missing = await resolveStep(
    { tool: 'type_text', args: { text: '{{slot:a}} {{slot:mode}}' } },
    { slots: { a: '1' } },
  );
  assert.deepEqual(missing.notes, [
    'slots bound: a',
    'slots MISSING: mode (bind via run_skill params_json)',
  ]);
  assert.equal(missing.resolved, false);
});

test('D-G94-①f: 源级 —— 成败不再由注记字样反推', () => {
  const src = readFileSync(new URL('../src/skillResolve.ts', import.meta.url), 'utf8');
  const body = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'); // 注释行不计
  assert.ok(!body.includes("n.includes('FAILED')"), 'resolved 不得扫 FAILED 字样');
  assert.ok(!body.includes("n.includes('MISSING')"), 'resolved 不得扫 MISSING 字样');
  assert.ok(!body.includes("n.includes('cannot re-anchor')"), 'resolved 不得扫 cannot re-anchor 字样');
});

test('D-G94-①g: 消费面单源 —— run_skill 只读 r.resolved 记账', () => {
  const src = readFileSync(new URL('../src/tools/skillTools.ts', import.meta.url), 'utf8');
  const body = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.match(body, /if \(!r\.resolved\) \{/, '步成败单源 = resolveStep 的 resolved');
  assert.ok(!/r\.notes\.(some|every|find|filter)\(/.test(body), 'run_skill 不得另从 notes 反推成败');
});

// ─── ③ autonomyConstitution：立法文本 = 行为 ───

function target(label: string): NonNullable<PolicyAction['target']> {
  return { bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, center: { x: 5, y: 5 }, label };
}

function act(o: Partial<PolicyAction> & { kind: PolicyAction['kind'] }): PolicyAction {
  return {
    kind: o.kind,
    ...(o.target !== undefined ? { target: o.target } : {}),
    ...(o.payload !== undefined ? { payload: o.payload } : {}),
    rationale: o.rationale ?? '测试动作',
    expectedEffect: o.expectedEffect ?? '无',
    utility: o.utility ?? 0.5,
    riskTier: o.riskTier ?? 'benign',
  };
}

function cctx(goalText?: string): ConstitutionContext {
  return { consecutiveNoEffect: 0, stepsTaken: 0, ...(goalText !== undefined ? { goalText } : {}) };
}

test('D-G94-③a: 终版立法 —— goalText 危险词恒并入本步扫描面（动作面证据在场且干净也顶格）', () => {
  const c = new AutonomyConstitution();
  // 动作面证据齐全且干净（label + payload 双在场）：中间版立法会放行，终版旧律顶格
  const scroll = act({ kind: 'scroll', target: target('页面'), payload: { direction: 'down' } });
  const irreversible = c.check(scroll, cctx('删除临时文件'));
  assert.equal(irreversible.riskTier, 'destructive');
  assert.equal(irreversible.allowed, true);
  assert.equal(irreversible.requiresApproval, true);
  assert.equal(irreversible.backgroundRisk, 'high');
  assert.match(irreversible.reason, /已按旧律并入本步扫描面保守顶格/);
  // 一般危险词（不在不可逆族）⇒ 至少 sensitive
  const elevated = c.check(scroll, cctx('发送周报'));
  assert.equal(elevated.riskTier, 'sensitive');
  assert.equal(elevated.requiresApproval, true);
  assert.equal(elevated.backgroundRisk, 'elevated');
  // goalText 干净 ⇒ 分层只由动作面决定、无标注（判决形态与无 goalText 逐字节一致）
  const clean = c.check(scroll, cctx('整理桌面文件'));
  assert.deepEqual(clean, c.check(scroll, cctx()));
  assert.equal(clean.requiresApproval, false);
  assert.ok(!('backgroundRisk' in clean));
});

test('D-G94-③b: 顶格贯穿全部裁决出口（黑名单 / 卡死 / 超步 / 审批 / 放行）', () => {
  const scroll = act({ kind: 'scroll', payload: { direction: 'down' } });
  const ctx = cctx('格式化磁盘');
  const c = new AutonomyConstitution();
  const stuck = c.check(scroll, { ...ctx, consecutiveNoEffect: 3 });
  const spent = c.check(scroll, { ...ctx, stepsTaken: 40 });
  const banned = new AutonomyConstitution({ forbiddenActions: ['scroll'] }).check(scroll, ctx);
  const approval = c.check(scroll, ctx);
  const whitelisted = new AutonomyConstitution({
    allowAutonomousTiers: ['benign', 'sensitive', 'destructive'],
  }).check(scroll, ctx); // 硬法：destructive 即使入白名单也恒审批
  for (const v of [stuck, spent, banned, approval, whitelisted]) {
    assert.equal(v.riskTier, 'destructive', v.reason);
    assert.equal(v.backgroundRisk, 'high', v.reason);
  }
  assert.deepEqual(
    [stuck.allowed, spent.allowed, banned.allowed],
    [false, false, false],
  );
  assert.deepEqual(
    [approval.allowed, approval.requiresApproval, whitelisted.requiresApproval],
    [true, true, true],
  );
});

test('D-G94-③c: 立法文本与行为一致 —— 被翻案的中间版措辞不得残留在源文件', () => {
  const src = readFileSync(new URL('../src/autonomy/autonomyConstitution.ts', import.meta.url), 'utf8');
  // 中间版立法（「goalText 只标注不顶格」）已被 Σ-3⑦/W7-D3 执法翻案 —— 公布面不得再说它
  // （注：ΠΑΝ-61 的 unknownTarget 标注确为纯审计不顶格 —— 那是另一条律，不在黑名单内）
  const stale: readonly string[] = [
    '不再直接顶格每步动作的风险档',
    'goalText 不再拼进动作面扫描',
    'goalText 背景风险不进 tier',
    '证据缺席向重取',
    '不再直接顶格',
  ];
  for (const phrase of stale) {
    assert.ok(!src.includes(phrase), `立法文本残留与行为相反的旧措辞：「${phrase}」`);
  }
  // 终版立法的公布句在场（头注 + 律③条文两处）
  assert.match(src, /ΑΩ-R43（终版立法[\s\S]{0,200}恒并入本步扫描面保守/, '头注公布终版立法');
  assert.match(src, /③ 文本扫描律（ΑΩ-R43 终版立法）/, '律③条文名实相符');
});
