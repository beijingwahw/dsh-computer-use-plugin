// test/delta7.journalProcessScore.test.ts
// Δ-7 第四消费面（journal 链 → processScore）：指纹退化的保守 false 不得被
// 过程评分器误杀成 no-effect=0。processScore header 铁律 2 明文「与 Δ-7 诚实
// 降级同律·缺席不是 0 分」，但 journal.verifyEvidenceOf 只直录 scale/intent/
// phashCorroborates 三兄弟，丢弃 unverifiable ⇒ 链上 effect_detected:false 无
// 法区分「未验证」与「判定无变化」⇒ effect 通道定罪盲点（0 而非 0.5 中性）。
// 本册执法：① unverifiable 顶层入链往返（链校验仍绿）；② 退化行 effect/wait
// 记 0.5 中性 + detected=null + 不累积 no_effect_streak；③ 判定无变化（无
// unverifiable）仍 effect=0（零回归）。全离线确定性：纯文本/假 ctx、零 IO。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { journal, registerJournalGuard } from '../src/journal.ts';
import { scoreJournalText } from '../src/processScore.ts';
import type { Config } from '../src/config.ts';

function makeConfig(over: Partial<Config> = {}): Config {
  return { enableJournal: true, journalPath: '', ...(over as object) } as Config;
}

const jl = (...lines: Record<string, unknown>[]): string =>
  lines.map(l => JSON.stringify(l)).join('\n');

function click(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { tool: 'click_mouse', ts: 1700000000000, status: 'SUCCESS', args: { x: 0.5, y: 0.5 }, ...over };
}

// ─── ① journal 链：unverifiable 顶层入链往返（W4-E 同法，链校验仍绿）───

test('Δ-7 journal: 退化指纹 unverifiable 顶层入链 + 链校验仍绿；判定行该键诚实缺席', async () => {
  type PostHook = (exec: unknown, result: unknown, next: () => Promise<unknown>) => Promise<unknown>;
  let hook: PostHook | undefined; // 无初始化器 —— 跨闭包赋值不被 TS 收窄
  const fakeCtx = {
    on: (ev: string, cb: PostHook) => { if (ev === 'tools/post-execute') hook = cb; },
  };
  registerJournalGuard(fakeCtx as never, makeConfig());
  assert.ok(hook, '观察者挂载成功（假 ctx 捕获）');

  // 退化指纹：detected 保守 false + unverifiable 在场（Δ-7 双尺度退化）
  await hook(
    { name: 'click_mouse', arguments: { x: 0.5, y: 0.5 } },
    { value: JSON.stringify({
      status: 'SUCCESS',
      state_anchor: { effect: { detected: false, scale: 'none', unverifiable: 'screen:absent' } },
    }) },
    async () => 'passthrough',
  );
  let entries = journal.list(false);
  let e = entries[entries.length - 1];
  assert.equal(e.tool, 'click_mouse');
  assert.equal(e.effect_detected, false, '保守 false 照旧直录（契约不变）');
  assert.equal(e.unverifiable, 'screen:absent', 'Δ-7：unverifiable 顶层入链（第四兄弟）');
  assert.ok(typeof e.hash === 'string' && e.hash !== '', '链哈希在场');
  assert.equal(journal.verify().ok, true, '链校验仍绿（新可选字段在 canonical 载荷域内）');

  // 判定无变化（无 unverifiable）：该键诚实缺席，链继续延伸
  await hook(
    { name: 'type_text', arguments: { text: 'hi' } },
    { value: JSON.stringify({ status: 'SUCCESS', state_anchor: { effect: { detected: false, scale: 'none' } } }) },
    async () => 'passthrough',
  );
  entries = journal.list(false);
  e = entries[entries.length - 1];
  assert.equal(e.unverifiable, undefined, '无退化 ⇒ unverifiable 诚实缺席（零污染）');
  assert.equal(journal.verify().ok, true, '混合行链校验仍绿（哈希链语义零变更）');
});

// ─── ② processScore：退化行 ⇒ 缺席中性（Δ-7 同律兑现）───

test('Δ-7 processScore: unverifiable 在场 ⇒ effect/wait=0.5 中性 + detected=null + 不累积 streak', () => {
  const rep = scoreJournalText(jl(click({ effect_detected: false, scale: 'none', unverifiable: 'screen:absent' })));
  assert.equal(rep.steps[0].channels.effect, 0.5, '未验证 ≠ 判定无变化 ⇒ 中性 0.5（缺席不是 0 分）');
  assert.equal(rep.steps[0].absent.effect, true, '退化 = 证据缺席，计入缺席计数');
  assert.equal(rep.steps[0].evidence.detected, null, 'detected 诚实降级为 null（未验证）');
  assert.equal(rep.steps[0].channels.wait, 0.5, 'wait 通道同律：无效果信息 = 中性');
  assert.equal(rep.steps[0].absent.wait, true);
  assert.equal(rep.steps[0].evidence.no_effect_streak, 0, '退化不累积 no-effect streak（不定罪）');
  assert.equal(rep.channel_absence.effect, 1);
});

test('Δ-7 processScore: 连续退化步不累积 streak（wait 恒 0.5，非递减定罪）', () => {
  const rep = scoreJournalText(jl(
    click({ args: { x: 1, y: 1 }, effect_detected: false, unverifiable: 'screen:zero' }),
    click({ args: { x: 2, y: 2 }, effect_detected: false, unverifiable: 'screen:zero' }),
    click({ args: { x: 3, y: 3 }, effect_detected: false, unverifiable: 'screen:zero' }),
  ));
  assert.deepEqual(rep.steps.map(s => s.channels.wait), [0.5, 0.5, 0.5], '退化步 wait 恒中性');
  assert.deepEqual(rep.steps.map(s => s.evidence.no_effect_streak), [0, 0, 0], 'streak 不累积');
  assert.deepEqual(rep.steps.map(s => s.channels.effect), [0.5, 0.5, 0.5]);
});

// ─── ③ 零回归：判定无变化（无 unverifiable）仍 effect=0 ───

test('Δ-7 零回归: 判定无变化（无 unverifiable）仍 effect=0 + streak 照旧递减（既有口径不动）', () => {
  const judged = scoreJournalText(jl(click({ effect_detected: false })));
  assert.equal(judged.steps[0].channels.effect, 0, '链上明示无效果（盲点）= 0（既有口径）');
  assert.equal(judged.steps[0].absent.effect, false, '明示 false 不是缺席');
  assert.equal(judged.steps[0].evidence.detected, false);

  const streak = scoreJournalText(jl(
    click({ args: { x: 1, y: 1 }, effect_detected: false }),
    click({ args: { x: 2, y: 2 }, effect_detected: false }),
  ));
  assert.deepEqual(streak.steps.map(s => s.channels.wait), [0.6, 0.2], '判定无变化 streak 照旧递减');
});