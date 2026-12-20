// test/replayPasteChordParity.test.ts
// Π-Δ #69 巩固（合法覆盖扩展，非新缺陷闭合，src 行为零变更）：
// 重放粘贴和弦凭据律 × 手工 judgeHotkeyFace ② 的**全域等价交叉验证**。
//
// #68/#69 的「与手工路径同一部法律不多不少」claim 全靠 replayCore.isPasteChord
// 镜像与手工 normalizeHotkeyChord + judgeHotkeyFace ② 逐位同律。Δ-2c-ter 只在 4 个
// 样本点钉住该等价；本册用**实际手工事实源** assertActionAllowed（非另一份副本，
// 故能揭示两实现独立漂移）对生成的和弦空间全域扫掠，证两轨在 sensitive→paste 域
// 判决逐位一致 —— 把同律 claim 从抽样升级为机器证明（仿 #24 Welford 独立参考交叉
// 验证 / #23 judgeScroll 全位移域扫掠的巩固模式）。
//
// 隔离纪律：手工侧 cfg 置 dangerPatterns:''（③ 危险上下文恒不命中）+ hotkeyBlacklist
// 缺席（① 不执法）+ enableRiskGate:true，并显式预置敏感焦点 ⇒ 唯一可拦支为 ②
// 粘贴×敏感焦点；重放侧 prescan 敏感点击建立焦点 ⇒ 凭据消费支。两轨比对同一 ② 律。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prescanReplay } from '../src/replayGate.ts';
import { assertActionAllowed } from '../src/tools/actionGate.ts';
import { focusTracker } from '../src/focusTracker.ts';

const REPLAY_CFG = { enableApprovalGate: true, dangerPatterns: '', riskPatterns: '' };
const MANUAL_CFG = { enableRiskGate: true, enableApprovalGate: true, dangerPatterns: '' };
const SENSITIVE_CLICK = { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '密码输入框' } };

/** 手工事实源：敏感焦点上的 press_hotkey 是否被 ② 判 sensitive-input */
function manualBlocksPaste(keys: unknown): boolean {
  focusTracker.set(0.5, 0.5, true); // 重放执行器不登记焦点 ⇒ 手工侧显式预置以隔离 ②
  const d = assertActionAllowed('press_hotkey', { keys } as Record<string, any>, MANUAL_CFG);
  return d.allowed === false && d.reason === 'sensitive-input';
}

/** 重放序列层：敏感点击后的 press_hotkey 是否被 prescan 凭据支拦截 */
function replayBlocksPaste(keys: unknown): boolean {
  const r = prescanReplay(
    [SENSITIVE_CLICK, { tool: 'press_hotkey', args: { keys } as Record<string, any> }],
    REPLAY_CFG,
  );
  return r.blocked !== null && r.blocked.index === 1 && r.blocked.assessment.kind === 'credential';
}

test('Π-Δ-69 巩固: 粘贴和弦凭据律 重放×手工 全域等价（对实际手工事实源的性质扫掠）', () => {
  focusTracker.clear();
  // 和弦空间（确定性，零 Math.random）：修饰键变体 × 字母变体 × 排列/重复折叠 + 边界。
  // 覆盖归一化全立法域：大小写 / 前后空白 / 重复键折叠 / ctrl|cmd|meta 别名 /
  // 非数组 / 空数组 / junk 成员（null/数字/空串）/ 纯修饰 / 无修饰 / alt 在场。
  const modifiers = ['ctrl', 'cmd', 'meta', 'alt', 'shift', 'CTRL', 'Cmd', 'Meta', ' ctrl ', 'command', '', null];
  const letters = ['v', 'V', ' v ', 'c', 'z', 'f4', '', null, 42];
  const chords: unknown[] = [];
  for (const m of modifiers) {
    for (const l of letters) {
      chords.push([m, l]);      // 基本
      chords.push([m, m, l]);   // 重复修饰键折叠
      chords.push([l, m]);      // 顺序无关
      chords.push([m, l, l]);   // 重复字母折叠
    }
  }
  chords.push(
    [], ['v'], ['ctrl'], ['ctrl', 'v'], ['ctrl', 'shift', 'v'], ['alt', 'v'],
    ['meta', 'v'], ['cmd', 'v'], ['ctrl', 'alt', 'v'], ['ctrl', 'c'], ['ctrl', 'shift', 'z'],
    null, undefined, 'ctrl+v', 123, { 0: 'ctrl', 1: 'v' }, [null, 'ctrl', '', 'v', '  ', 42],
  );
  let pasteCount = 0;
  let nonPasteCount = 0;
  for (const keys of chords) {
    const manual = manualBlocksPaste(keys);
    const replay = replayBlocksPaste(keys);
    assert.equal(
      replay, manual,
      `和弦 ${JSON.stringify(keys)} 两轨分叉：手工 sensitive-input=${manual} vs 重放 credential=${replay}`,
    );
    if (manual) pasteCount++; else nonPasteCount++;
  }
  // 判别力守卫（防恒真洗白）：扫掠须真正双向命中 —— 足量真粘贴和弦被两轨同拦，
  // 足量非粘贴和弦被两轨同放。若 isPasteChord 镜像漂移（如漏 cmd 别名 / 错认 alt），
  // 必有一侧分叉 ⇒ 上方 assert.equal 红。
  assert.ok(pasteCount >= 20, `粘贴支命中 ${pasteCount} 过低 —— 须含足量真粘贴和弦（判别力非恒真）`);
  assert.ok(nonPasteCount >= 20, `非粘贴支命中 ${nonPasteCount} 过低 —— 须含足量非粘贴和弦（双向判别）`);
  focusTracker.clear();
});