// src/hotkeySemantics.ts
// Σ 纪元（Σ-3 热键验证哲学）：回执即证据 —— press_hotkey 从「按下即成功」
// 的盲信进化为有语义分层的验证。
//
// 旧况：press_hotkey 是 46 行薄委托 —— 无验证环、无效果锚点、无动力学。
// 接上验证环的第一问不是「怎么验」，而是「何为热键生效的证据」：
//   ctrl+c 把内容写进剪贴板 —— 屏幕零变化是**正常**而非失败；
//   alt+tab 切换窗口 —— 屏幕必变，无变化才是异常；
//   ctrl+enter 在聊天框发送 —— 语义取决于焦点，诚实回答是「不知道」。
// 把三类混为一谈的旧验证律（无变化 ⇒ no-op ⇒ 喂醒边缘系统 + 污染熔断）
// 会对每一次复制产生一次假警报。本器官给出分类判决：
//
//   expectsScreenChange = false ⇒ 回执即证据（receipt-as-evidence）：
//     键击送达回执就是成功的证据；屏幕变化是顺带情报（detected 仍如实
//     报告，但绝不解读为失败 —— 不喂醒、不入熔断失败账、不劝模型重试）。
//   expectsScreenChange = true  ⇒ 变化即证据：世界必须回应，无变化才是
//     警报（与 click 的验证律同族）。
//   expectsScreenChange = null  ⇒ 诚实未知（语义取决于焦点的键）：回执即
//     证据的保守默认 —— 宁可少一次警报，不可一次假警报（假警报的代价是
//     模型无谓重击 + 边缘系统慢性焦虑）。
//
// 纯函数模块（零导入 ⇒ 与 betaMath/worldGraph 同族的单源数学岛纪律）。

/** 热键语义判决 */
export interface HotkeySemantics {
  /** 语义类别（锚点透明 + next_step 措辞的分型） */
  category: 'copy' | 'paste' | 'cut' | 'window' | 'unknown';
  /**
   * 此热键生效时屏幕是否应发生变化：
   *   false = 回执即证据（剪贴板类 —— 无变化是常态）
   *   true  = 变化即证据（窗口类/内容增删类 —— 无变化才是警报）
   *   null  = 诚实未知（语义取决于焦点 —— 保守默认回执即证据）
   */
  expectsScreenChange: boolean | null;
}

/** 修饰键集合（判决用小写方言 —— 与 system 层键位白名单同词表） */
const MODIFIERS = new Set(['ctrl', 'control', 'cmd', 'command', 'meta', 'super', 'win', 'windows', 'alt', 'option', 'shift']);
/** OS 键通道：Win/Super 组合键不是剪贴板通道，不能并入 ctrlish。 */
const OS_KEYS = new Set(['win', 'windows', 'super']);

/**
 * 热键语义分类（纯函数）。
 *
 * 判决律（末键 = 最后一个非修饰键 —— 修饰键只是通道，末键才是语义）：
 *   ctrl/cmd + c ⇒ copy（回执即证据）；ctrl/cmd + x ⇒ cut（选中内容消失，
 *     变化即证据 —— 无选区时无变化，故仍偏保守？不：cut 的主用途是删内容，
 *     无变化时值得一次温和提醒）；ctrl/cmd + v ⇒ paste（粘贴内容上屏，
 *     变化即证据）。
 *   alt/cmd + tab、单 win/meta/super/cmd 键、alt+f4、cmd+space ⇒ window
 *   （窗口/系统面 —— 变化即证据）。
 *   其余（enter/esc/方向键/功能键/字母快捷键……）⇒ unknown —— 语义随
 *   焦点应用漂移，诚实说不知道。
 */
export function classifyHotkey(keys: readonly string[]): HotkeySemantics {
  const norm = (Array.isArray(keys) ? keys : [])
    .map(k => (typeof k === 'string' ? k.trim().toLowerCase() : ''))
    .filter(k => k.length > 0);
  if (norm.length === 0) return { category: 'unknown', expectsScreenChange: null };
  // 末键律（docstring 立法）：语义键 = 最后一个**非修饰键**（修饰键只是通道，序无关 ——
  // 与 judgeHotkeyFace 的 .includes 比对律同族）。纯修饰键和弦（无唯一语义键，如单
  // win/meta/cmd）回退字面末键，单键窗口语义保持。
  const nonMods = norm.filter(k => !MODIFIERS.has(k));
  const last = nonMods.length > 0 ? nonMods[nonMods.length - 1] : norm[norm.length - 1];
  const has = (m: string) => norm.includes(m);
  const ctrlish = has('ctrl') || has('control') || has('cmd') || has('command') || has('meta');
  const altish = has('alt') || has('option');
  const osh = norm.some(key => OS_KEYS.has(key));

  if (ctrlish) {
    if (last === 'c') return { category: 'copy', expectsScreenChange: false };
    if (last === 'x') return { category: 'cut', expectsScreenChange: true };
    if (last === 'v') return { category: 'paste', expectsScreenChange: true };
  }
  if (last === 'tab' && (altish || ctrlish || osh)) {
    return { category: 'window', expectsScreenChange: true };
  }
  if (norm.length === 1 && (osh || has('meta') || has('cmd') || has('command'))) {
    return { category: 'window', expectsScreenChange: true };
  }
  if (last === 'f4' && altish) return { category: 'window', expectsScreenChange: true };
  if (last === 'space' && (has('cmd') || has('command') || has('meta'))) {
    return { category: 'window', expectsScreenChange: true };
  }
  return { category: 'unknown', expectsScreenChange: null };
}

/**
 * Σ-3 核心判决（纯函数）：验证结果是否构成「失败警报」。
 *
 * 回执即证据律：expectsScreenChange !== true 时，detected=false 永不构成
 * 失败 —— 量子感知/边缘系统/next_step 警报三处消费同一判决（单一真理源，
 * 消除「锚点说没事、情绪系统在焦虑」的分裂）。
 * 诚实边界：detected = null/undefined（验证关闭/无证据帧）⇒ 不警报 ——
 * 没看就不能说失败。
 */
export function hotkeyFailureAlarm(semantics: HotkeySemantics, effectDetected: boolean | null | undefined): boolean {
  if (semantics.expectsScreenChange !== true) return false;
  return effectDetected === false; // 变化即证据类：看了且无变化 ⇒ 警报
}
