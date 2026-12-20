// test/akme2.endgameSignal.test.ts
// ΑΚΜΗ-2（终局信号面）：R33 在案① 闭案执法 —— 全闭环集成。
// 链路：期望声明 + 世界验证通过 ⇒ 已证事实入账（ΑΚΜΗ-1）⇒ 锚点披露
// verified_fact + 决定性 VERIFIED 话术（替换 MANDATORY 复核指令）⇒ 复核守卫
// 拦截同判据复核（find_text/zoom）⇒ 判据核对（criteriaMetViaFacts）先查账
// 直接 met。零回归律：无期望声明 / 未验证 ⇒ 锚点与 next_step 逐字节同旧版。
// 全离线确定性：假 adapter + 假 system（delta7.unverifiableFace 同款工坊）。
import { patchSystem as installPatch } from './lib/systemPatch.ts';
import { frameSequence } from './lib/frameSequence.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { createClickMouseTool } from '../src/tools/clickMouse.ts';
import {
  recordVerifiedFact, resetVerifiedFactsForTests, listVerifiedFacts,
  lookupVerifiedFact, criteriaMetViaFacts, VERIFIED_FACT_TTL_MS,
} from '../src/verifiedFacts.ts';
import { registerReverifyBudgetGuard } from '../src/guards/reverifyBudgetGuard.ts';

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;
async function runJson(t: unknown, args: unknown): Promise<any> {
  return JSON.parse(await exec(t)(args));
}

const originalSystem = {
  clickMouse: system.clickMouse.bind(system),
  getScreenSize: system.getScreenSize.bind(system),
};
const patchSystem = installPatch<Record<string, unknown>>;
after(() => {
  backend._setAdapterForTests(null);
  const host = system as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(originalSystem)) host[k] = v;
  resetVerifiedFactsForTests();
});

let TINY_JPEG = '';
async function castTinyJpeg(): Promise<void> {
  if (TINY_JPEG) return;
  const { default: sharp } = await import('sharp');
  TINY_JPEG = (await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg().toBuffer()).toString('base64');
}

/** 可编程指纹适配器（delta7 同款）：before/after 屏幕指纹按序出队 */
const fingerprintAdapter = frameSequence(() => TINY_JPEG);

const SCREEN_A = '7777777777777777';
const SCREEN_B = '7fffffffffffffff'; // 与 A 汉明距 15/64 ⇒ 相似度 0.766 < 0.97 ⇒ detected=true
const REGION_R = 'aaaaaaaaaaaaaaaa';

const CFG = {
  maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableRiskGate: false, riskPatterns: '', enableApprovalGate: false, dangerPatterns: '',
  enableNotarizationLock: false, enableRefuteCourt: false,
  enableOcr: false, ocrLang: 'eng', dryRun: false,
  verifyActions: true, intentVerify: false, autoRemember: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15, physicsRules: '', enableInteractivityProbe: false,
  enableJournal: false,
} as unknown as Config;

test('ΑΚΜΗ-2 a: 全闭环 —— 期望声明 + 像素验证通过 ⇒ 入账 + verified_fact 锚 + VERIFIED 决定性话术', async () => {
  await castTinyJpeg();
  resetVerifiedFactsForTests();
  patchSystem({
    clickMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter([SCREEN_A, SCREEN_B], [REGION_R, REGION_R]) as never);
  const out = await runJson(createClickMouseTool(CFG), {
    x: 0.5, y: 0.5,
    target_description: 'File menu',
    expected_change: '下拉菜单展开',
  });

  // ① 判据入账（afterHash 为读图路径本地重算的 64 位比特串 —— 非适配器元数据）
  const facts = listVerifiedFacts();
  assert.equal(facts.length, 1, '已证事实恰一条');
  assert.equal(facts[0]!.criterion, 'change:下拉菜单展开');
  assert.equal(typeof facts[0]!.fingerprint, 'string');
  assert.equal(facts[0]!.fingerprint!.length, 64, '证据帧指纹 = 64 位比特串');
  assert.deepEqual(facts[0]!.point, { x: 0.5, y: 0.5 });

  // ② 锚点披露 verified_fact
  assert.equal(out.state_anchor.verified_fact.criterion, 'change:下拉菜单展开');
  assert.equal(out.state_anchor.verified_fact.id, facts[0]!.id);
  assert.equal(typeof out.state_anchor.verified_fact.evidence, 'string');

  // ③ 决定性话术替换 MANDATORY（r33a 病灶的修法面）
  assert.match(out.next_step, /VERIFIED — expected "下拉菜单展开" is CONFIRMED/);
  assert.match(out.next_step, /Do NOT re-verify/);
  assert.match(out.next_step, /report task completion NOW/);
  assert.doesNotMatch(out.next_step, /MANDATORY/);
});

test('ΑΚΜΗ-2 b: 闭环下半 —— 已证判据的 find_text 复核被守卫拦截（完成信号回执）', async () => {
  // 沿用 a 的账（顺序依赖同文件内先跑 a —— node:test 默认顺序执行）
  const holder: { pre: any } = { pre: null };
  const ctx = { on: (ev: string, fn: any) => { if (ev === 'tools/pre-execute') holder.pre = fn; } } as any;
  registerReverifyBudgetGuard(ctx, () => Date.now());
  const decision = await holder.pre(
    { name: 'find_text', args: { keyword: '下拉菜单展开' }, agent: { id: '_anon' } },
    async () => ({ kind: 'allow' }),
  );
  assert.equal(decision?.kind, 'deny', '同判据复核被拦截');
  assert.match(String(decision?.reason), /ALREADY VERIFIED/);
  assert.match(String(decision?.reason), /report task completion NOW/);
});

test('ΑΚΜΗ-2 c: 零回归 —— 无期望声明 ⇒ 无 verified_fact 键 + MANDATORY 话术保持', async () => {
  await castTinyJpeg();
  resetVerifiedFactsForTests();
  patchSystem({
    clickMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter([SCREEN_A, SCREEN_B], [REGION_R, REGION_R]) as never);
  const out = await runJson(createClickMouseTool(CFG), {
    x: 0.5, y: 0.5, target_description: 'File menu',
  });
  assert.equal('verified_fact' in out.state_anchor, false, '无期望声明 ⇒ 键缺席');
  assert.match(out.next_step, /MANDATORY/);
  assert.equal(listVerifiedFacts().length, 0);
});

test('ΑΚΜΗ-2 d: 判据核对查账面 criteriaMetViaFacts —— 肯定判据查账 / 否定判据免查 / 指纹漂移拒绝', () => {
  resetVerifiedFactsForTests();
  const t0 = 100_000;
  recordVerifiedFact({
    sessionId: '_anon', criterion: 'text:ROW-2-EDITED', kind: 'expected_text',
    fingerprint: SCREEN_A, evidenceRef: 'type_text#9',
  }, t0);

  const criteria = [
    { text: 'ROW-2-EDITED', index: 0 },            // 肯定判据 —— 查账命中
    { text: 'mustNotAppear:删除', index: 1 },      // 否定判据 —— 免查（证伪面要新鲜语料）
    { text: '完全无关的判据', index: 2 },           // 文本不匹配
    { text: 'row-2-edited', index: 3 },            // 折叠（大小写）后命中
  ];
  const met = criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000);
  assert.deepEqual(met.map(m => m.index).sort(), [0, 3], '肯定判据文本互含（含折叠形）命中');

  // 指纹漂移（世界已变）⇒ 拒绝
  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_B, t0 + 1000), []);

  // 双缺席指纹 ⇒ 同屏命中
  resetVerifiedFactsForTests();
  recordVerifiedFact({ sessionId: '_anon', criterion: 'text:ROW-2-EDITED', kind: 'expected_text', fingerprint: null }, t0);
  assert.deepEqual(criteriaMetViaFacts(criteria, null, t0 + 1000).map(m => m.index).sort(), [0, 3]);

  // TTL 过期 ⇒ 零贡献
  assert.deepEqual(criteriaMetViaFacts(criteria, null, t0 + VERIFIED_FACT_TTL_MS + 1), []);
});

test('cached evidence must describe the same claim without further fuzzy or substring matching', () => {
  const now = 101_000;
  try {
    for (const [expected, stored] of [
      ['RegionSouth', 'RegionNorth'], ['Invoice 42', 'Invoice 420'], ['Order ID 1234', 'Order ID 123'],
      ['payment accepted', 'Payment NOT accepted'], ['payment accepted', 'accepted'],
      ['report.txt', 'report.txt.bak'], ['订单已提交', '订单未提交'],
    ]) {
      resetVerifiedFactsForTests();
      recordVerifiedFact({
        sessionId: '_anon', criterion: 'text:' + stored, kind: 'expected_text', fingerprint: SCREEN_A,
      }, now);
      const criteria = [{ text: expected, index: 0 }, { text: stored.toUpperCase(), index: 1 }];
      assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, now + 1), [{ index: 1, status: 'met' }], expected);
    }
  } finally { resetVerifiedFactsForTests(); }
});

test('ΑΚΜΗ-2 e: type_text 终局信号源级金丝雀（L3 语义路径离线不可执行 —— 源级钉死接线）', () => {
  const src = readFileSync('src/tools/typeText.ts', 'utf-8');
  assert.ok(src.includes('recordVerifiedFact'), 'type_text 语义证实 ⇒ 已证事实入账');
  assert.ok(src.includes('VERIFIED — typed text is CONFIRMED'), '决定性完成话术在场（替换 MANDATORY 复核）');
  assert.ok(src.includes('verified_fact:'), '锚点披露 verified_fact');
});

test('ΑΚΜΗ-2 f: lookupVerifiedFact 同屏律 —— 存证指纹命中 / 大幅漂移拒绝', async () => {
  await castTinyJpeg();
  resetVerifiedFactsForTests();
  patchSystem({
    clickMouse: async () => { /* noop */ },
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
  });
  backend._setAdapterForTests(fingerprintAdapter([SCREEN_A, SCREEN_B], [REGION_R, REGION_R]) as never);
  await runJson(createClickMouseTool(CFG), {
    x: 0.5, y: 0.5, target_description: 'File menu', expected_change: '菜单打开',
  });
  const fp = listVerifiedFacts()[0]!.fingerprint!;
  assert.ok(lookupVerifiedFact('change:菜单打开', { sessionId: '_anon', fingerprint: fp }), '存证指纹同屏命中');
  // 1 bit 翻转 ⇒ 相似度 0.984 ≥0.9 ⇒ 仍同屏
  const near = fp.slice(0, -1) + (fp.endsWith('0') ? '1' : '0');
  assert.ok(lookupVerifiedFact('change:菜单打开', { sessionId: '_anon', fingerprint: near }), '1 bit 抖动仍同屏');
  // 10 bit 翻转 ⇒ 0.844 <0.9 ⇒ 世界漂移拒绝
  const far = fp.split('').map((c, i) => (i < 10 ? (c === '0' ? '1' : '0') : c)).join('');
  assert.equal(lookupVerifiedFact('change:菜单打开', { sessionId: '_anon', fingerprint: far }), null, '大幅漂移拒绝');
});

test('ΑΚΜΗ-2 g: 终局判据查账按会话与 surface 隔离，同指纹不构成跨屏证据', () => {
  resetVerifiedFactsForTests();
  const t0 = 200_000;
  recordVerifiedFact({
    sessionId: 'secondary-session', criterion: 'text:ROW-2-EDITED', kind: 'expected_text',
    fingerprint: SCREEN_A, evidenceRef: 'click_mouse#secondary', surface: 'host:1',
  }, t0);
  const criteria = [{ text: 'ROW-2-EDITED', index: 0 }];

  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000, {
    sessionId: 'secondary-session', surface: 'host:1',
  }), [{ index: 0, status: 'met' }], '同会话同 surface 命中');
  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000, {
    sessionId: 'secondary-session', surface: 'host:0',
  }), [], '同指纹主屏不得借用副屏已证事实');
  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000, {
    sessionId: 'other-session', surface: 'host:1',
  }), [], '其他会话不得借用本会话已证事实');

  recordVerifiedFact({
    sessionId: 'primary-session', criterion: 'text:ROW-2-EDITED', kind: 'expected_text',
    fingerprint: SCREEN_A, evidenceRef: 'click_mouse#primary',
  }, t0);
  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000, {
    sessionId: 'primary-session',
  }), [{ index: 0, status: 'met' }], '旧主屏无 surface 契约保持');
  assert.deepEqual(criteriaMetViaFacts(criteria, SCREEN_A, t0 + 1000, {
    sessionId: 'primary-session', surface: 'host:1',
  }), [], '副屏查询不得命中主屏事实');
});
