// src/windowFocusGuard.ts
// R2-3 焦点保卫（窗口级）：宿主窗口回合结束自抬抢焦的插件侧防线。
//
// 与 focusTracker 的分工：focusTracker 是**坐标级**焦点（最近点击落点，服务
// 区域验证）；本模块是**窗口级**焦点（前台窗口标题，服务串窗防御）。两者
// 同名不同物，互不替代。
//
// 病灶（R1-8 §5.4 实战遗留）：DSH 桌面宿主（Electron）在回合结束渲染会话
// 事件时自抬主窗口抢焦；插件的键鼠动作由 python 服务 SendInput 派发到
// **当时的前台窗口** —— 抢焦后 click/type 全落宿主。最危险的具体危害：
// type_text 落进宿主聊天输入框，文本成为下一回合 user prompt 的一部分
// （自我注入 / prompt 污染）。本模块提供：
//   1. 宿主窗口标记判定（纯函数）：前台标题命中标记 ⇒ 视为宿主抢焦；
//   2. 目标窗记账：switch_window / shape_environment(raise_window) 成功时
//      记录关键词与命中标题（复焦的依据来源）；
//   3. 焦点未知或复焦回执未被复测印证时拒绝键入；标题检查不等于窗口授权。
import type { Config } from './config';

// ─── 宿主窗口标记（纯数据 + 纯函数） ───

/**
 * R2-3：缺省宿主窗口标记（小写子串匹配）。
 * 实测（本机 Get-Process）：宿主进程名与主窗口标题均为 "DeepSeek Harness"；
 * 'dsh' 是日志/文档里的通用简称 —— 双标记降低标题方言漂移的漏判面。
 * 可经 config.hostWindowMarkersCsv 覆盖（换宿主发行版/改窗口标题时）。
 */
export const HOST_WINDOW_MARKERS_DEFAULT: readonly string[] = ['dsh', 'deepseek harness'];

/** R2-3：标记 CSV → 小写标记表（空串/空白项丢弃；全空 ⇒ 缺省表兜底）。纯函数。 */
export function parseHostMarkersCsv(csv: string | undefined | null, fallback: readonly string[] = HOST_WINDOW_MARKERS_DEFAULT): string[] {
  const raw = typeof csv === 'string' ? csv : '';
  const items = raw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s !== '');
  return items.length > 0 ? items : [...fallback];
}

/**
 * R2-3：前台标题是否命中宿主窗口标记（小写子串）。纯函数、永不抛。
 * null/空标题（无前台窗口可读、桌面焦点）⇒ false —— 诚实方向：证据缺失
 * 不算宿主抢焦（拦截面只认正证据）。
 */
export function isHostWindowTitle(title: string | null | undefined, markers: readonly string[]): boolean {
  const t = typeof title === 'string' ? title.trim().toLowerCase() : '';
  if (t === '') return false;
  try {
    return markers.some((m) => typeof m === 'string' && m.trim() !== '' && t.includes(m.trim().toLowerCase()));
  } catch {
    return false; // 防御式：markers 非法输入按无标记处理
  }
}

/** R2-3：config 视图的标记表（缺省 true 开关的伴生数据源）。纯函数。 */
export function markersOfConfig(config: Partial<Pick<Config, 'hostWindowMarkersCsv'>> | undefined): string[] {
  return parseHostMarkersCsv(config?.hostWindowMarkersCsv);
}

// ─── 目标窗记账（会话内存态；与 focusTracker 同款单例纪律） ───

export interface TargetWindowRecord {
  /** 复焦用的关键词（switch_window 的 titleKeyword / shaper 的 titleHint） */
  keyword: string;
  /** 当次命中的窗口标题原文（取证/诊断） */
  matchedTitle: string;
  windowId?: string;
  at: number;
}

export interface ObservedWindowRecord {
  foregroundTitle: string | null;
  windowId?: string;
  sessionId?: string;
  surface?: string;
  at: number;
}

let targetWindow: TargetWindowRecord | null = null;
let observedWindow: ObservedWindowRecord | null = null;

/** R2-3：记录目标窗（switch_window / raise_window 成功路径调用）。空关键词不入账。 */
export function recordTargetWindow(rec: { keyword: string; matchedTitle?: string | null; windowId?: string | null }): void {
  const kw = typeof rec?.keyword === 'string' ? rec.keyword.trim() : '';
  if (kw === '') return; // 复焦依据必须是可重放的寻址词 —— 空词无复焦价值
  const title = typeof rec.matchedTitle === 'string' ? rec.matchedTitle.trim() : '';
  const windowId = typeof rec.windowId === 'string' ? rec.windowId.trim() : '';
  targetWindow = { keyword: kw, matchedTitle: title, ...(windowId !== '' ? { windowId } : {}), at: Date.now() };
}

/** R2-3：读取当前目标窗记账（无 ⇒ null）。只读视图，调用方不得篡改。 */
export function peekTargetWindow(): Readonly<TargetWindowRecord> | null {
  return targetWindow ? { ...targetWindow } : null;
}

export function observeScreenshotWindow(rec: {
  foregroundTitle: string | null | undefined;
  windowId?: string;
  sessionId?: string;
  surface?: string;
}): void {
  const title = typeof rec.foregroundTitle === 'string' ? rec.foregroundTitle.trim() : '';
  const windowId = typeof rec.windowId === 'string' ? rec.windowId.trim() : '';
  observedWindow = {
    foregroundTitle: title === '' ? null : title,
    ...(windowId !== '' ? { windowId } : {}),
    ...(rec.sessionId ? { sessionId: rec.sessionId } : {}),
    ...(rec.surface ? { surface: rec.surface } : {}),
    at: Date.now(),
  };
}

function peekObservedWindow(): Readonly<ObservedWindowRecord> | null {
  return observedWindow ? { ...observedWindow } : null;
}

/** R2-3：清空目标窗记账（测试隔离 / 显式弃账）。 */
export function clearTargetWindow(): void {
  targetWindow = null;
}

/** R2-3：测试隔离入口 —— 全态复位（生产代码不得调用）。 */
export function _resetWindowFocusGuardForTest(): void {
  targetWindow = null;
  observedWindow = null;
}

// ─── type_text 前置焦点校验（编排；端口注入 ⇒ 零子进程依赖可测） ───

/** R2-3：guard 的物理端口（生产由 system 提供；测试注入桩）。 */
export interface FocusGuardPorts {
  /** 读前台窗口标题；通道缺席/失败 ⇒ null（诚实降级信号）。 */
  probeForeground?(): Promise<string | null>;
  /** 同次读取标题与稳定窗口标识；生产点击闸优先使用，避免标题/标识分查询错配。 */
  probeIdentity?(): Promise<{ title: string | null; windowId?: string } | null>;
  /** 复焦（switch_window 同款语义）；稳定 ID 在场时优先精确复焦。 */
  refocus?(keyword: string, windowId?: string): Promise<{ matched: string | null; windowId?: string }>;
}

export type FocusGuardOutcome =
  | { blocked: false; status: 'ok'; foreground_title: string | null; windowId?: string }
  | {
    blocked: false; status: 'refocused'; foreground_title: string; was_host_title: string; refocus_keyword: string; windowId?: string;
  }
  | { blocked: true; foreground_title: string | null; reason: string };

export async function guardClickFocus(markers: readonly string[], ports: FocusGuardPorts): Promise<FocusGuardOutcome> {
  const observed = peekObservedWindow();
  const target = peekTargetWindow();
  if (observed?.surface && !observed.surface.startsWith('host:')) {
    return {
      blocked: true,
      foreground_title: null,
      reason: 'latest screenshot belongs to a different surface; host click target is unproven',
    };
  }
  const expected = observed
    ? observed.foregroundTitle
    : (target?.matchedTitle.trim() || null);
  const expectedWindowId = observed?.windowId;
  if (!expected && !expectedWindowId) {
    return { blocked: true, foreground_title: null, reason: 'no observed click target window; take a fresh screenshot or switch_window first' };
  }
  let title: string | null = null;
  let windowId: string | undefined;
  try {
    if (typeof ports.probeIdentity === 'function') {
      const identity = await ports.probeIdentity();
      title = typeof identity?.title === 'string' ? identity.title : null;
      windowId = typeof identity?.windowId === 'string' ? identity.windowId.trim() || undefined : undefined;
    } else {
      title = ports.probeForeground ? await ports.probeForeground() : null;
    }
  } catch {
    return { blocked: true, foreground_title: null, reason: 'foreground probe failed; click target is unknown' };
  }
  if (expectedWindowId && windowId !== expectedWindowId) {
    return {
      blocked: true,
      foreground_title: title,
      reason: 'foreground window identity is unavailable or does not match the observed window_id; take a fresh screenshot',
    };
  }
  const readableTitle = typeof title === 'string' ? title.trim() : '';
  if (readableTitle !== '' && isHostWindowTitle(readableTitle, markers)) {
    return { blocked: true, foreground_title: readableTitle, reason: 'foreground window is the agent host itself; click was blocked' };
  }
  // 稳定 HWND 与截图观察一致即可授权点击；标题不可读不伪造，但也不抹掉身份。
  if (expectedWindowId && windowId === expectedWindowId
      && (expected === null || readableTitle === '' || readableTitle === expected)) {
    return { blocked: false, status: 'ok', foreground_title: readableTitle || null, ...(windowId ? { windowId } : {}) };
  }
  if (readableTitle === '') {
    return { blocked: true, foreground_title: null, reason: 'foreground title unavailable; click target is unknown' };
  }
  if (expected !== null && readableTitle !== expected) {
    return { blocked: true, foreground_title: readableTitle, reason: 'foreground window does not match the observed click target; take a fresh screenshot' };
  }
  return { blocked: false, status: 'ok', foreground_title: readableTitle, ...(windowId ? { windowId } : {}) };
}

export async function guardTypingFocus(markers: readonly string[], ports: FocusGuardPorts): Promise<FocusGuardOutcome> {
  const probe = async (): Promise<{ title: string | null; windowId?: string } | null> => {
    if (typeof ports.probeIdentity === 'function') {
      const identity = await ports.probeIdentity();
      if (identity) return identity;
    }
    return { title: ports.probeForeground ? await ports.probeForeground() : null };
  };
  let title: string | null = null;
  let windowId: string | undefined;
  try {
    const identity = await probe();
    title = identity?.title ?? null;
    windowId = typeof identity?.windowId === 'string' ? identity.windowId.trim() || undefined : undefined;
  } catch {
    return { blocked: true, foreground_title: null, reason: 'foreground probe failed; input target is unknown' };
  }
  if (typeof title !== 'string' || title.trim() === '') {
    return { blocked: true, foreground_title: null, reason: 'foreground title unavailable; input target is unknown' };
  }
  if (!isHostWindowTitle(title, markers)) {
    return { blocked: false, status: 'ok', foreground_title: title, ...(windowId ? { windowId } : {}) };
  }
  const target = peekTargetWindow();
  if (!target) {
    return {
      blocked: true, foreground_title: title,
      reason: 'foreground window is the agent host itself and no refocus target is recorded',
    };
  }
  if (typeof ports.refocus !== 'function') {
    return {
      blocked: true, foreground_title: title,
      reason: 'foreground window is the agent host itself and refocus channel is unavailable',
    };
  }
  let matched: string | null = null;
  let receiptWindowId: string | undefined;
  try {
    const receipt = await ports.refocus(target.keyword, target.windowId);
    matched = typeof receipt.matched === 'string' ? receipt.matched.trim() : null;
    receiptWindowId = typeof receipt.windowId === 'string' ? receipt.windowId.trim() || undefined : undefined;
  } catch (e: unknown) {
    return {
      blocked: true, foreground_title: title,
      reason: `refocus via "${target.keyword}" failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  let afterIdentity: { title: string | null; windowId?: string } | null = null;
  try {
    afterIdentity = await probe();
  } catch {
    afterIdentity = null;
  }
  const after = afterIdentity?.title ?? null;
  const afterWindowId = typeof afterIdentity?.windowId === 'string' ? afterIdentity.windowId.trim() || undefined : undefined;
  if (target.windowId && (receiptWindowId !== target.windowId || afterWindowId !== target.windowId)) {
    return {
      blocked: true, foreground_title: after ?? title,
      reason: `refocus via "${target.keyword}" did not preserve the recorded window identity; observe again before typing`,
    };
  }
  if (matched && typeof after === 'string' && after.trim() === matched && !isHostWindowTitle(after, markers)) {
    return {
      blocked: false, status: 'refocused', foreground_title: after, was_host_title: title, refocus_keyword: target.keyword,
      ...(afterWindowId ? { windowId: afterWindowId } : {}),
    };
  }
  return {
    blocked: true, foreground_title: after ?? title,
    reason: `refocus via "${target.keyword}" did not verify the matched foreground target; observe again before typing`,
  };
}
