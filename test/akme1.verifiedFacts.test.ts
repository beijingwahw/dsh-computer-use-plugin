// test/akme1.verifiedFacts.test.ts
// ΑΚΜΗ-1（已证事实账 + 复核预算守卫）：终局复核经济学的记忆面 —— R33 在案① 闭案执法。
// 真机病灶（r33a 实录）：任务已 verify 后模型过度复核烧穿 10min 钳制档 —— 完成
// 信号面缺失，已验证的判据在系统里没有账，模型只能反复重验。
// 修法：会话级已证事实账（判据 + 世界指纹 + 证据引用 + TTL）+ 复核预算守卫
// （已证判据的复核类调用被拦截并给出决定性完成信号）。
// W-1 单例隔离律：账必带 resetForTests 归零缝，登记 UNLOAD_CHECKLIST。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordVerifiedFact, lookupVerifiedFact, listVerifiedFacts,
  criterionOfExpectation, resetVerifiedFactsForTests,
  VERIFIED_FACT_TTL_MS,
} from '../src/verifiedFacts.ts';
import { registerReverifyBudgetGuard } from '../src/guards/reverifyBudgetGuard.ts';

const FP_A = '0000000000000000'; // 64 位 dHash hex（16 字符）全零
const FP_A_NEAR = '0000000000000001'; // 1 bit 翻转 —— 同屏（相似度 0.984）
const FP_B = 'ffffffffffffffff'; // 全一 —— 异屏

test('ΑΚΜΗ-1 a: 账核心 —— 记账/查账/TTL/会话隔离', () => {
  resetVerifiedFactsForTests();
  const r = recordVerifiedFact({
    sessionId: 's1', criterion: 'text:登录成功', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#42', point: { x: 0.5, y: 0.5 },
  }, 1000);
  assert.equal(r.id >= 1, true);
  assert.equal(r.criterion, 'text:登录成功');

  // 同判据同会话同屏（1bit 翻转）⇒ 命中
  const hit = lookupVerifiedFact('text:登录成功', { sessionId: 's1', fingerprint: FP_A_NEAR, now: 2000 });
  assert.ok(hit, '同屏判据应命中');
  assert.equal(hit!.evidenceRef, 'click_mouse#42');

  // 异屏（世界已漂移）⇒ 不命中 —— 旧证据对新世界无话语权
  assert.equal(lookupVerifiedFact('text:登录成功', { sessionId: 's1', fingerprint: FP_B, now: 2000 }), null);

  // 跨会话 ⇒ 不命中
  assert.equal(lookupVerifiedFact('text:登录成功', { sessionId: 's2', fingerprint: FP_A, now: 2000 }), null);

  // TTL 过期 ⇒ 不命中
  assert.equal(lookupVerifiedFact('text:登录成功', { sessionId: 's1', fingerprint: FP_A, now: 1000 + VERIFIED_FACT_TTL_MS + 1 }), null);

  // 不同判据 ⇒ 不命中
  assert.equal(lookupVerifiedFact('text:注销成功', { sessionId: 's1', fingerprint: FP_A, now: 2000 }), null);

  // 快照按会话过滤
  assert.equal(listVerifiedFacts('s1').length, 1);
  assert.equal(listVerifiedFacts('s2').length, 0);
});

test('ΑΚΜΗ-1 b: 指纹缺席律 —— 存证无指纹 ⇒ 查账须同缺席才命中（保守）', () => {
  resetVerifiedFactsForTests();
  recordVerifiedFact({
    sessionId: 's1', criterion: 'change:菜单展开', kind: 'expected_change',
    fingerprint: null, evidenceRef: 'click_mouse#7',
  }, 1000);
  assert.ok(lookupVerifiedFact('change:菜单展开', { sessionId: 's1', fingerprint: null, now: 2000 }));
  assert.equal(lookupVerifiedFact('change:菜单展开', { sessionId: 's1', fingerprint: FP_A, now: 2000 }), null);
  // 同屏阈 ≥0.9 的行为面由 akme2 f 钉死（1bit 命中 / 10bit 拒绝），常量不再外溢
});

test('ΑΚΜΗ-1 c: 判据键铸造 —— expected_text/change/effect 三族 + 缺席诚实 null', () => {
  assert.deepEqual(
    criterionOfExpectation({ expectedText: '登录成功' }),
    { criterion: 'text:登录成功', kind: 'expected_text' });
  assert.deepEqual(
    criterionOfExpectation({ expectedChange: '下拉菜单展开' }),
    { criterion: 'change:下拉菜单展开', kind: 'expected_change' });
  assert.deepEqual(
    criterionOfExpectation({ expectedEffect: 'menu_expand' }),
    { criterion: 'effect:menu_expand', kind: 'expected_effect' });
  assert.equal(criterionOfExpectation({}), null);
  // 优先序：expected_text > expected_change > expected_effect（最强证据层先行）
  assert.deepEqual(
    criterionOfExpectation({ expectedText: 'a', expectedChange: 'b' }),
    { criterion: 'text:a', kind: 'expected_text' });
});

test('ΑΚΜΗ-1 d: W-1 单例隔离 —— resetForTests 归零 + 容量上界', () => {
  resetVerifiedFactsForTests();
  for (let i = 0; i < 80; i++) {
    recordVerifiedFact({ sessionId: 's1', criterion: `text:c${i}`, kind: 'expected_text', fingerprint: null }, 1000 + i);
  }
  assert.equal(listVerifiedFacts('s1').length <= 64, true, '会话内 LRU 上界 64');
  resetVerifiedFactsForTests();
  assert.equal(listVerifiedFacts('s1').length, 0);
});

// ── 复核预算守卫 ──

function fakeCtx(): { ctx: any; pre: (...a: any[]) => Promise<any> } {
  const holder: { pre: any } = { pre: null };
  const ctx = { on: (ev: string, fn: any) => { if (ev === 'tools/pre-execute') holder.pre = fn; } } as any;
  return { ctx, pre: (...a: any[]) => holder.pre(...a) };
}

test('ΑΚΜΗ-1 e: find_text keyword 命中已证判据 ⇒ 拦截 + VERIFIED 完成信号', async () => {
  resetVerifiedFactsForTests();
  const { ctx, pre } = fakeCtx();
  let now = 5000;
  registerReverifyBudgetGuard(ctx, () => now);
  const fact = recordVerifiedFact({
    sessionId: 's1', criterion: 'text:ROW-2-EDITED', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'type_text#9',
  }, now);
  const next = async () => ({ kind: 'allow' });

  const blocked = await pre({ name: 'find_text', args: { keyword: 'ROW-2-EDITED' }, agent: { id: 's1' } }, next);
  assert.equal(blocked?.kind, 'deny', '已证判据的 find_text 复核须被拦截（rc.6 决策面）');
  assert.match(String(blocked?.reason), /VERIFIED/i);
  assert.match(String(blocked?.reason), new RegExp(`#${fact.id}`));
  assert.match(String(blocked?.reason), /do NOT re-verify/i);

  // 不匹配的 keyword ⇒ 放行（读新内容的正当需求不受扰）
  const pass = await pre({ name: 'find_text', args: { keyword: '完全无关的词' }, agent: { id: 's1' } }, next);
  assert.deepEqual(pass, { kind: 'allow' });

  // 子串方向同样命中（模型用更短的词找同一目标）
  const blockedShort = await pre({ name: 'find_text', args: { keyword: 'ROW-2' }, agent: { id: 's1' } }, next);
  assert.equal(blockedShort?.kind, 'deny');
});

test('ΑΚΜΗ-1 f: zoom_inspect/read_text 近点复核 ⇒ 拦截；远点/无坐标/截图 ⇒ 放行', async () => {
  resetVerifiedFactsForTests();
  const { ctx, pre } = fakeCtx();
  let now = 5000;
  registerReverifyBudgetGuard(ctx, () => now);
  recordVerifiedFact({
    sessionId: 's1', criterion: 'text:登录成功', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#42', point: { x: 0.5, y: 0.5 },
  }, now);
  const next = async () => ({ kind: 'allow' });

  const blockedZoom = await pre({ name: 'zoom_inspect', args: { x: 0.52, y: 0.48 }, agent: { id: 's1' } }, next);
  assert.equal(blockedZoom?.kind, 'deny', '已证动作点邻域的 zoom 复核须拦截');

  const farZoom = await pre({ name: 'zoom_inspect', args: { x: 0.95, y: 0.05 }, agent: { id: 's1' } }, next);
  assert.deepEqual(farZoom, { kind: 'allow' }, '远点 zoom 是新侦察，不拦');

  const blockedRead = await pre({ name: 'read_text', args: { x: 0.5, y: 0.5, half_size: 0.1 }, agent: { id: 's1' } }, next);
  assert.equal(blockedRead?.kind, 'deny', '已证动作点邻域的 read_text 复核须拦截');

  const fullRead = await pre({ name: 'read_text', args: {}, agent: { id: 's1' } }, next);
  assert.deepEqual(fullRead, { kind: 'allow' }, '全屏 read_text 无点匹配，不拦');

  const shot = await pre({ name: 'take_screenshot', args: { x: 0.5, y: 0.5 }, agent: { id: 's1' } }, next);
  assert.deepEqual(shot, { kind: 'allow' }, 'take_screenshot 永不拦（基础观察面）');

  // 逃生门话术：拦截信息必须给出替代路径
  assert.match(String(blockedZoom?.reason), /take_screenshot/i);
});

test('ΑΚΜΗ-1 g: TTL 过期 / 跨会话 / 非复核类工具 ⇒ 全部放行', async () => {
  resetVerifiedFactsForTests();
  const { ctx, pre } = fakeCtx();
  let now = 5000;
  registerReverifyBudgetGuard(ctx, () => now);
  recordVerifiedFact({
    sessionId: 's1', criterion: 'text:登录成功', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#42',
  }, now);
  const next = async () => ({ kind: 'allow' });

  now += VERIFIED_FACT_TTL_MS + 1; // 过期
  const expired = await pre({ name: 'find_text', args: { keyword: '登录成功' }, agent: { id: 's1' } }, next);
  assert.deepEqual(expired, { kind: 'allow' }, '过期事实不复用');

  now = 5000;
  const otherSession = await pre({ name: 'find_text', args: { keyword: '登录成功' }, agent: { id: 's2' } }, next);
  assert.deepEqual(otherSession, { kind: 'allow' }, '跨会话不拦');

  const action = await pre({ name: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'x' }, agent: { id: 's1' } }, next);
  assert.deepEqual(action, { kind: 'allow' }, '动作类工具不归本守卫管');
});

test('ΑΚΜΗ-1 h: 同判据同指纹按 surface 分账，主屏事实不得被副屏覆盖或反授权', () => {
  resetVerifiedFactsForTests();
  recordVerifiedFact({
    sessionId: 's1', criterion: 'text:面板已展开', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#primary', point: { x: 0.4, y: 0.6 },
  }, 1000);
  recordVerifiedFact({
    sessionId: 's1', criterion: 'text:面板已展开', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#secondary', point: { x: 0.4, y: 0.6 },
    surface: 'host:1',
  }, 2000);

  assert.equal(listVerifiedFacts('s1').length, 2, '同判据跨 surface 不得互相覆盖');
  assert.equal(lookupVerifiedFact('text:面板已展开', {
    sessionId: 's1', fingerprint: FP_A, now: 3000,
  })?.evidenceRef, 'click_mouse#primary');
  assert.equal(lookupVerifiedFact('text:面板已展开', {
    sessionId: 's1', fingerprint: FP_A, surface: 'host:1', now: 3000,
  })?.evidenceRef, 'click_mouse#secondary');
  assert.equal(lookupVerifiedFact('text:面板已展开', {
    sessionId: 's1', fingerprint: FP_A, surface: 'host:0', now: 3000,
  }), null, '显式主屏身份不得命中旧的无 surface 事实');
});

test('ΑΚΜΗ-1 i: 复核守卫按 surface 隔离，副屏已证事实不得阻断主屏重观察', async () => {
  resetVerifiedFactsForTests();
  const { ctx, pre } = fakeCtx();
  const now = 5000;
  registerReverifyBudgetGuard(ctx, () => now);
  recordVerifiedFact({
    sessionId: 's1', criterion: 'text:ROW-2-EDITED', kind: 'expected_text',
    fingerprint: FP_A, evidenceRef: 'click_mouse#secondary', point: { x: 0.5, y: 0.5 },
    surface: 'host:1',
  }, now);
  const next = async () => ({ kind: 'allow' });

  assert.deepEqual(await pre({
    name: 'find_text', args: { keyword: 'ROW-2-EDITED' }, agent: { id: 's1' },
  }, next), { kind: 'allow' }, '主屏 find_text 不得被副屏事实阻断');
  assert.deepEqual(await pre({
    name: 'zoom_inspect', args: { x: 0.5, y: 0.5 }, agent: { id: 's1' },
  }, next), { kind: 'allow' }, '主屏局部观察不得被副屏同坐标事实阻断');
  const blocked = await pre({
    name: 'find_text', args: { keyword: 'ROW-2-EDITED', surface: 'host:1' }, agent: { id: 's1' },
  }, next);
  assert.equal(blocked?.kind, 'deny', '显式副屏复核仍消费副屏事实');
  assert.match(String(blocked?.reason), /on host:1/, '完成信号回指证据所属 surface');
});
