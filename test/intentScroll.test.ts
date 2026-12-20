// test/intentScroll.test.ts
// 意图滚动验证升级执法册（单源 motionEstimator + 残差门控 + 边界感知）。
//
// 真实缺口（生产可达）：模型经 expected_effect=scroll_content_up/down 在
// clickMouse/pressHotkey/switchTab 上声明滚动期望（如按 PageDown、点「加载更多」）。
// 旧 intent.ts 的 crude detectShift 仅在 ±8/64 行（±12.5% 屏高）搜索、无残差、
// 无边界检测 —— 大幅滚动（PageDown ~90% 屏高）漏判为「negligible」⇒ 成功的
// 滚动被误报失败；边界滚动（到底了）也被误报失败而非「at boundary」⇒ 模型徒劳重试。
//
// 升级：scroll_content_up/down 规则单源复用 motionEstimator.estimateRowShift
// （全幅相位相关 + 亚行抛物线细化 + 归一化残差），搜索窗 ±24 行（±37.5% 屏高），
// 残差门控（≥0.5 = 非平移，方向不可信）+ 边界感知（内容静止且帧真静 ⇒ at boundary）。
// 与 scroll_page 工具同族数学（单源哲学）；清洁案的 satisfied 语义零回归。
//
// 全离线确定性：假 adapter（backend._setAdapterForTests）按帧查表返回行亮度序列；
// 纯平移用主信号窗口构造（after[i]=before[i-K]，无 wrap 不连续 ⇒ 残差近零）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEnabledPhysicsRules, type PhysicsContext } from '../src/intent.ts';
import * as backend from '../src/physicalBackend.ts';
import type { PhysicalExecutionAdapter } from '../src/physicalExecution/contracts.ts';

const ok = <T,>(value: T) => ({ ok: true as const, value });
const GRID = 64;

/** 主信号窗口构造纯平移：after[i] = before[i - shift]（shift>0 = 内容下移）。
 *  用长度 GRID+|shift| 的平滑非周期主信号取两窗口 ⇒ 无 wrap 不连续，残差近零。 */
function translatedRows(shift: number): { before: number[]; after: number[] } {
  const k = Math.abs(shift);
  const master = Array.from({ length: GRID + k }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  // shift>0（内容下移）：before[i]=M[i+k], after[i]=M[i] ⇒ after[i]=before[i-k]
  // shift<0（内容上移）：before[i]=M[i], after[i]=M[i+k] ⇒ after[i]=before[i+k]
  const before = shift >= 0 ? master.slice(k) : master.slice(0, GRID);
  const after = shift >= 0 ? master.slice(0, GRID) : master.slice(k);
  return { before, after };
}

/** 假 adapter：frameRowmeans 按帧查表（1=before, 2=after）。滚动规则只叩行亮度。 */
function setRows(before: number[], after: number[]): () => void {
  const adapter = {
    frameRowmeans: async (frameId: number) =>
      ok({ frame_id: frameId, rows: frameId === 1 ? [...before] : [...after] }),
  } as unknown as PhysicalExecutionAdapter;
  backend._setAdapterForTests(adapter);
  return () => backend._setAdapterForTests(null);
}

function ctx(): PhysicsContext {
  return {
    beforeBuf: Buffer.alloc(0), afterBuf: Buffer.alloc(0),
    beforeFrameId: 1, afterFrameId: 2, focus: null, regionRadius: 0.15,
  };
}

function rule(kind: 'scroll_content_up' | 'scroll_content_down') {
  const r = getEnabledPhysicsRules('').get(kind);
  assert.ok(r, `${kind} 规则在册`);
  return r!;
}

test('意图滚动①：大幅下移（15 行 > 旧 ±8 窗）⇒ scroll_content_down 判生效（单源全幅修复）', async () => {
  const { before, after } = translatedRows(15);
  const restore = setRows(before, after);
  try {
    const v = await rule('scroll_content_down').check(ctx());
    assert.equal(v.satisfied, true, `15 行下移应判生效（旧 crude ±8 漏判）：${v.evidence}`);
    assert.ok(!v.notApplicable, '滚动规则无需焦点，不应 not-applicable');
    assert.ok(/15/.test(v.evidence), `证据携带实测位移：${v.evidence}`);
  } finally { restore(); }
});

test('意图滚动②：大幅上移（15 行）⇒ scroll_content_up 判生效；down 判方向不符', async () => {
  const { before, after } = translatedRows(-15);
  const restore = setRows(before, after);
  try {
    const up = await rule('scroll_content_up').check(ctx());
    assert.equal(up.satisfied, true, `15 行上移应判 up 生效：${up.evidence}`);
    const down = await rule('scroll_content_down').check(ctx());
    assert.equal(down.satisfied, false, '内容上移时 down 期望不应满足');
    assert.ok(/opposite/i.test(down.evidence), `证据申报方向相反：${down.evidence}`);
  } finally { restore(); }
});

test('意图滚动③：边界滚动（前后帧全同）⇒ satisfied=false 且证据申报 at boundary（非失败）', async () => {
  const { before } = translatedRows(0);
  const restore = setRows(before, [...before]);
  try {
    const v = await rule('scroll_content_down').check(ctx());
    assert.equal(v.satisfied, false, '内容静止 ⇒ 不满足滚动期望');
    assert.ok(/boundary/i.test(v.evidence), `证据申报到达边界（防徒劳重试）：${v.evidence}`);
  } finally { restore(); }
});

test('意图滚动④：噪声（after 与 before 无关）⇒ 高残差门控拒判（方向不可信）', async () => {
  const before = Array.from({ length: GRID }, (_, i) => 128 + 60 * Math.sin(i / 3.7));
  // 无关图案（不同频率/相位）⇒ 任何位移的错位误差都高 ⇒ 残差 ≥ 0.5
  const after = Array.from({ length: GRID }, (_, i) => 128 + 60 * Math.sin(i / 1.3 + 2.1));
  const restore = setRows(before, after);
  try {
    const v = await rule('scroll_content_down').check(ctx());
    assert.equal(v.satisfied, false, '非平移噪声不应判生效');
    assert.ok(/residual|translation|untrustworthy|noise/i.test(v.evidence),
      `证据申报残差/非平移（诚实降级）：${v.evidence}`);
  } finally { restore(); }
});

test('意图滚动⑤：小幅下移（3 行，旧窗内）⇒ 仍判生效（清洁案零回归）', async () => {
  const { before, after } = translatedRows(3);
  const restore = setRows(before, after);
  try {
    const v = await rule('scroll_content_down').check(ctx());
    assert.equal(v.satisfied, true, `3 行下移（旧 ±8 窗内）应保持生效：${v.evidence}`);
  } finally { restore(); }
});

test('意图滚动⑥：亚行精度 + 残差读数入证据（单源 motionEstimator 的测量增益）', async () => {
  const { before, after } = translatedRows(10);
  const restore = setRows(before, after);
  try {
    const v = await rule('scroll_content_down').check(ctx());
    assert.equal(v.satisfied, true);
    assert.ok(/residual/i.test(v.evidence), `证据携带残差（平移假设成立度）：${v.evidence}`);
  } finally { restore(); }
});