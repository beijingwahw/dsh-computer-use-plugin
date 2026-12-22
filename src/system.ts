// src/system.ts
// 系统层：所有平台差异与底层 IO 的唯一归宿（防腐层）。
//
// 批次 E 迁移后的接线路由（本轮修复）：
//   默认 → D-5 物理微服务（physicalBackend：截图叠加/指纹/键鼠/感知全在服务端）
//   DSH_FORCE_LEGACY_SYSTEM=1 → 原生依赖懒加载（宿主自行安装 nut-js 等时可用）
//
// 教训（真机执法战果）：批次 E 删除了四个原生依赖却只留下迁移指引错误——
// D-1 工具层（模型实际调用的 20+ 工具）从未接到 D-5，真机安装里
// take_screenshot / click_mouse 100% 抛错。防腐层的意义正是在于：换底层
// 只改本文件，全部工具无感继承。
import type { Config } from './config';
import { checkInputTime, serialize, serializeCleanup } from './ioMutex';
import { dispatchQueuedInput } from './taskDeadline';
import * as backend from './physicalBackend';
import { parseSurfaceId } from './physicalBackend.surface';
import type { OverlayBox } from './physicalBackend';
import type {
  ActiveInputHold, InputHoldAuditEntry, InputHoldResult,
  ListWindowsResult,
  ReleaseAllHoldsResult, ReleaseHoldResult, TypeResult,
} from './physicalExecution/index.js';
import { normalizePointerModifiers, type PointerModifier } from './pointerModifiers';

export { serialize };

function pointerModifiersOrThrow(modifiers: unknown, allowLegacy: boolean): PointerModifier[] | undefined {
  const normalized = normalizePointerModifiers(modifiers);
  if (!normalized.ok) throw new Error(`[system] pointer modifiers invalid: ${normalized.reason}`);
  if (normalized.modifiers?.length && allowLegacy) {
    throw new Error('[system] legacy backend does not support held pointer modifiers');
  }
  return normalized.modifiers;
}

// ─── legacy 路径（DSH_FORCE_LEGACY_SYSTEM=1 时启用）───

function legacyError(dep: string, extraHint: string): Error {
  return new Error(
    `[system.ts] Cannot load optional dependency '${dep}'. Install it for DSH_FORCE_LEGACY_SYSTEM=1. ${extraHint}`,
  );
}

function forceLegacy(): boolean {
  return process.env.DSH_FORCE_LEGACY_SYSTEM === '1';
}

interface NutJSApi {
  mouse: any;
  keyboard: any;
  screen: any;
  Button: { LEFT: any; RIGHT: any; MIDDLE: any };
  Key: Record<string, any>;
}

let _nutJS: NutJSApi | null = null;
let _nutJSError: Error | null = null;

async function _getNutJS(): Promise<NutJSApi> {
  if (_nutJS) return _nutJS;
  if (_nutJSError) throw _nutJSError;
  try {
    const mod: any = await import('@nut-tree/nut-js');
    const api: NutJSApi = {
      mouse: mod.mouse,
      keyboard: mod.keyboard,
      screen: mod.screen,
      Button: mod.Button,
      Key: mod.Key,
    };
    if (api.mouse && typeof api.mouse.config !== 'undefined') {
      try { api.mouse.config.FAILSAFE = true; } catch { /* noop */ }
    }
    _nutJS = api;
    return api;
  } catch (e: any) {
    _nutJSError = legacyError('@nut-tree/nut-js',
      'Mouse/keyboard actions now route through D-5 Python microservice by default.');
    _nutJSError.cause = e;
    throw _nutJSError;
  }
}

let _screenshotFn: (() => Promise<Buffer>) | null = null;
let _screenshotError: Error | null = null;

async function _getScreenshotFn(): Promise<() => Promise<Buffer>> {
  if (_screenshotFn) return _screenshotFn;
  if (_screenshotError) throw _screenshotError;
  try {
    const mod = await import('screenshot-desktop');
    const fn = mod.default ?? mod;
    _screenshotFn = () => fn();
    return _screenshotFn;
  } catch (e: any) {
    _screenshotError = legacyError('screenshot-desktop',
      'The default path uses the D-5 service for capture + overlay + hashes.');
    _screenshotError.cause = e;
    throw _screenshotError;
  }
}

async function _getKey(keyName: string): Promise<any> {
  const fallbackMap: Record<string, string> = {
    ctrl: 'LeftControl', cmd: 'LeftSuper', alt: 'LeftAlt', shift: 'LeftShift',
    enter: 'Enter', tab: 'Tab', space: 'Space', backspace: 'Backspace',
    delete: 'Delete', esc: 'Escape',
    // R2-2: 导航/编辑键 + 全字母表（原 a/c/v/z 子集收口）—— 与 pressHotkey 的
    // HOTKEY_WHITELIST_KEYS（no31 漂移防线强制同源）及 python _KEY_MAP 三层收敛。
    // 根因：白名单缺 s ⇒ ctrl+s 被协议层拒绝（R1-8 冒烟遗留①）；字母/导航和弦
    // 属应用内安全面，系统级危险和弦仍由 hotkeyBlacklist 独立执法不受本扩员影响。
    home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right',
    f1: 'F1', f2: 'F2', f3: 'F3', f4: 'F4', f5: 'F5',
    f6: 'F6', f7: 'F7', f8: 'F8', f9: 'F9', f10: 'F10',
    f11: 'F11', f12: 'F12',
    a: 'A', b: 'B', c: 'C', d: 'D', e: 'E', f: 'F', g: 'G', h: 'H', i: 'I',
    j: 'J', k: 'K', l: 'L', m: 'M', n: 'N', o: 'O', p: 'P', q: 'Q', r: 'R',
    s: 'S', t: 'T', u: 'U', v: 'V', w: 'W', x: 'X', y: 'Y', z: 'Z',
    // D-G57 数字键 0-9（与 pressHotkey 白名单 / python _KEY_MAP 三层收敛）。
    // 行为保持——nj.Key[name] 与 nj.Key[fallbackMap[name]] 对数字同索引（第二查
    // 恒等第一查），catch 支亦同；唯一功能变化在工具 schema 层不再协议层拒 ctrl+0。
    0: '0', 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
  };
  const name = keyName.toLowerCase();
  try {
    const nj = await _getNutJS();
    // fallbackMap 的值是 nut-js 枚举成员名（PascalCase）—— 必须经 nj.Key 再索引
    // 取枚举值；直接回传字符串名，pressKey 收到的是非法键（legacy 热键全灭的隐形根因）
    return nj.Key[name] ?? nj.Key[fallbackMap[name]] ?? keyName;
  } catch {
    return fallbackMap[name] ?? keyName;
  }
}

// ─── 显示信息接口（导出保持不变）───

export interface DisplayInfo {
  name: string;
  x: number; y: number;
  width: number; height: number;
}

// ─── 模块级状态（保持原有可变模式 —— 插件单例）───

let dryRun = false;
let clickFocusGuardEnabled = false;
let clickHostWindowMarkers: readonly string[] = [];
let typeFocusGuardEnabled = false;
let typeHostWindowMarkers: readonly string[] = [];
let windowDelegate: ((keyword: string) => Promise<void | { matched?: string | null }>) | null = null;

// W6-2（doctor smell.over-engineering 清偿）：P1-3 热键黑名单执法面已分区提取至
// system.hotkeyPolicy.ts（行为零变化；nut-js 导入铁律仍只在本文件）；导入面不变 —— 再分发。
import { hotkeyBlacklistHit, HOTKEY_BLACKLIST_MARKER, getHotkeyBlacklistCsv, setHotkeyBlacklistCsv } from './system.hotkeyPolicy';
export { hotkeyBlacklistHit, isHotkeyBlacklistError, HOTKEY_BLACKLIST_MARKER } from './system.hotkeyPolicy';
// R2-3（焦点保卫）：切窗成功 ⇒ 记账目标窗（type_text 前置校验的复焦依据）。
// 纯记账旁路 —— recordTargetWindow 永不抛，缺席时焦点保卫按「无复焦依据」降级。
import { guardClickFocus, guardTypingFocus, isHostWindowTitle, markersOfConfig, recordTargetWindow } from './windowFocusGuard';



function assertSurfaceExecution(surface?: string): void {
  if (surface === undefined) return;
  parseSurfaceId(surface);
  if (forceLegacy() && !dryRun) {
    throw new Error(`Explicit surface ${surface} requires the D-5 physical backend; legacy host input cannot honor it.`);
  }
}

function guardDryRun(action: string, detail: unknown): boolean {
  if (!dryRun) return false;
  console.log(`[dry-run] ${action}`, detail);
  return true;
}

async function guardConfiguredClickFocus(): Promise<string | undefined> {
  if (!clickFocusGuardEnabled) return undefined;
  const outcome = await guardClickFocus(clickHostWindowMarkers, {
    probeForeground: () => system.getForegroundWindowTitle(),
    probeIdentity: () => system.getForegroundWindowIdentity(),
  });
  if (outcome.blocked) throw new Error(`[focus-gate-blocked] ${outcome.reason}`);
  return outcome.windowId;
}

/** This specific rejection happens before the keyboard backend is entered. */
export class TypingFocusRejected extends Error {}

async function guardConfiguredTypingFocus(expectedWindowId?: string, requireIdentity = false): Promise<string | undefined> {
  if (!typeFocusGuardEnabled && !requireIdentity) return undefined;
  let title: string | null = null;
  let windowId: string | undefined;
  try {
    const identity = await system.getForegroundWindowIdentity();
    title = identity?.title ?? null;
    windowId = identity?.windowId?.trim() || undefined;
    if (!identity) title = await system.getForegroundWindowTitle();
  } catch {
    throw new TypingFocusRejected('[focus-gate-blocked] foreground probe failed; input target is unknown');
  }
  if (!title) throw new TypingFocusRejected('[focus-gate-blocked] foreground title unavailable; input target is unknown');
  if (isHostWindowTitle(title, typeHostWindowMarkers)) {
    throw new TypingFocusRejected('[focus-gate-blocked] foreground window is the agent host itself; typing was blocked');
  }
  if (expectedWindowId !== undefined && windowId !== expectedWindowId) {
    throw new TypingFocusRejected('[focus-gate-blocked] foreground window identity is unavailable or does not match the typing target window_id');
  }
  return windowId;
}

/** 最终派发边界合并工具层审批/焦点守卫与 system 层同律校验；Android 不得继承 HWND。 */
async function resolveDispatchWindowIdentity(
  surface: string | undefined,
  dispatchWindowId: unknown,
): Promise<string | undefined> {
  if (dispatchWindowId !== undefined && (typeof dispatchWindowId !== 'string' || !dispatchWindowId.trim())) {
    throw new Error('[focus-gate-blocked] dispatch guard returned an invalid window identity');
  }
  if (surface?.startsWith('android:')) {
    if (dispatchWindowId !== undefined) {
      throw new Error('[focus-gate-blocked] Android actions cannot inherit a host window identity');
    }
    return undefined;
  }
  const finalWindowId = await guardConfiguredClickFocus();
  if (dispatchWindowId !== undefined && clickFocusGuardEnabled && finalWindowId === undefined) {
    throw new Error('[focus-gate-blocked] foreground window identity is unavailable at the final dispatch boundary');
  }
  if (dispatchWindowId !== undefined && finalWindowId !== undefined && dispatchWindowId !== finalWindowId) {
    throw new Error('[focus-gate-blocked] foreground window identity changed between focus guards');
  }
  return dispatchWindowId ?? finalWindowId;
}

async function resolveEffectiveHotkeyKeys(keys: readonly string[], surface?: string, signal?: AbortSignal): Promise<string[]> {
  if (forceLegacy() || !backend.inputHoldsAvailable() || (surface !== undefined && !surface.startsWith('host:'))) {
    return [...keys];
  }
  const holds = await backend.getInputHolds(signal);
  return [...new Set([...keys, ...holds.filter(hold => hold.kind === 'key').map(hold => hold.target)])];
}

function assertHotkeyNotBlacklisted(keys: readonly string[]): void {
  const hit = hotkeyBlacklistHit(keys, getHotkeyBlacklistCsv());
  if (hit !== null) {
    throw new Error(
      `${HOTKEY_BLACKLIST_MARKER} 系统级热键被黑名单拦截: chord "${keys.join('+')}" ` +
      `hits blacklist entry "${hit}" — system-level hotkeys (window close / OS shell) are ` +
      `rejected outright; use regular channels (click UI controls / switch_window / open_url)`,
    );
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

type ScreenSize = { width: number; height: number; displayKey?: string };
type DisplayGeometry = { name: string; x: number; y: number; width: number; height: number; primary?: boolean };

export class StaleDispatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleDispatchError';
  }
}

function displayGeometryKey(displays: DisplayGeometry[]): string {
  return JSON.stringify(displays.map(d => [d.name, d.x, d.y, d.width, d.height, d.primary === true]));
}

async function readFreshScreenGeometry(
  readDisplays: () => Promise<DisplayGeometry[]>,
  readSize: () => Promise<ScreenSize>,
): Promise<{ displays: DisplayGeometry[]; size: ScreenSize }> {
  const before = await readDisplays();
  const size = await readSize();
  const displays = await readDisplays();
  const validDisplays = (items: DisplayGeometry[]): boolean => items.length > 0 && items.every(d =>
    typeof d.name === 'string' && d.name.length > 0
    && (d.primary === undefined || typeof d.primary === 'boolean')
    && Number.isFinite(d.x) && Number.isFinite(d.y)
    && Number.isFinite(d.width) && Number.isFinite(d.height) && d.width > 0 && d.height > 0);
  const primaries = displays.filter(d => d.primary === true);
  const primary = primaries[0] ?? displays[0];
  if (!validDisplays(before) || !validDisplays(displays)
      || displayGeometryKey(before) !== displayGeometryKey(displays)
      || primaries.length > 1
      || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0
      || primary.width !== size.width || primary.height !== size.height) {
    throw new Error('[system] display geometry changed or is indeterminate; stale pixel action refused');
  }
  return { displays, size: { ...size, displayKey: displayGeometryKey(displays) } };
}

function assertScreenGeometry(
  actual: ScreenSize,
  expected?: ScreenSize,
): void {
  if (expected === undefined) return;
  if (!Number.isFinite(actual.width) || !Number.isFinite(actual.height)
    || actual.width <= 0 || actual.height <= 0
    || actual.width !== expected.width || actual.height !== expected.height
    || (expected.displayKey !== undefined && actual.displayKey !== expected.displayKey)) {
    throw new Error('[system] screen resolution/geometry changed or is indeterminate; stale pixel action refused');
  }
}

/**
 * A4 多屏归一化：像素点 → 所在显示器的局部归一化（D-5 契约域 [0,1]）。
 * 旧公式按主屏尺寸归一并整体夹取 —— 副屏上的点击被静默夹到主屏边缘。
 * 落点不属于任何显示器：近边缘点（两轴出界量 ≤ 半屏）按主屏旧公式兜底
 * （legacy 行为保留）；大幅越界（> 半屏）抛错 —— 诚实拒绝胜过静默点到
 * 错误位置（工具层 catch 转 FAILED 回执，与坐标校验同律）。
 */
function normalizePointInGeometry(
  x: number,
  y: number,
  displays: DisplayGeometry[],
  size: { width: number; height: number },
): { nx: number; ny: number } {
  const hit = displays.find(d =>
    x >= d.x && x <= d.x + d.width &&
    y >= d.y && y <= d.y + d.height,
  );
  if (hit) {
    return {
      nx: clamp01((x - hit.x) / hit.width),
      ny: clamp01((y - hit.y) / hit.height),
    };
  }
  if (displays.length) {
    const nearEdge = displays.some(d => {
      const dx = Math.max(d.x - x, 0, x - (d.x + d.width));
      const dy = Math.max(d.y - y, 0, y - (d.y + d.height));
      return dx <= d.width * 0.5 && dy <= d.height * 0.5;
    });
    if (!nearEdge) {
      throw new Error(
        `[system] pixel point (${x}, ${y}) is far outside all displays — ` +
        'refusing to act (re-estimate the target from the latest screenshot)',
      );
    }
  }
  return { nx: clamp01(x / size.width), ny: clamp01(y / size.height) };
}

async function normalizePoint(x: number, y: number, expectedSize?: ScreenSize): Promise<{ nx: number; ny: number }> {
  if (expectedSize !== undefined) {
    const { displays, size } = await readFreshScreenGeometry(
      () => backend.getDisplays(true),
      () => backend.getScreenSize(true),
    );
    assertScreenGeometry(size, expectedSize);
    return normalizePointInGeometry(x, y, displays, size);
  }
  let displays: DisplayGeometry[] = [];
  try {
    displays = await backend.getDisplays();
  } catch {
    displays = [];
  }
  return normalizePointInGeometry(x, y, displays, await backend.getScreenSize());
}

// ─── W6R-A8：openUrl 壳层启动通道的可注入缝 ───
// 测试注入假 spawn 捕获 (cmd, argv, opts)，断言启动面安全属性：数组形态、
// 无 cmd /c、无手工引号。默认 null = 真实 child_process.spawn；仅供测试，
// 宿主永不触碰。防御式：注入非函数一律按 null（真实通道）处理。
type SpawnLike = (
  cmd: string,
  args: readonly string[],
  opts: { detached: boolean; stdio: 'ignore' },
) => { on(ev: 'error', cb: (e: Error) => void): unknown; unref(): void };
let openUrlSpawnOverride: SpawnLike | null = null;
export function _setOpenUrlSpawnForTest(fn: SpawnLike | null): void {
  openUrlSpawnOverride = typeof fn === 'function' ? fn : null;
}


const ABSENCE_KINDS: ReadonlySet<string> = new Set([
  'window_unavailable', 'transport_error', 'client_timeout',
  'spawn_failed', 'startup_timeout', 'crashed', 'port_squatted',
]);

function backendAbsence(e: unknown): boolean {
  const error = e as { kind?: unknown; delivery?: unknown } | null | undefined;
  return error?.delivery === 'not_sent' && typeof error.kind === 'string' && ABSENCE_KINDS.has(error.kind);
}

export const system = {
  /** 应用插件配置；D-5 路径下仅 dryRun 生效（服务端无鼠标速度概念） */
  async configure(config: Config): Promise<void> {
    dryRun = config.dryRun;
    clickFocusGuardEnabled = config.clickFocusGuard === true;
    clickHostWindowMarkers = markersOfConfig(config);
    typeFocusGuardEnabled = config.typeFocusGuard === true;
    typeHostWindowMarkers = markersOfConfig(config);
    // P1-3：热键黑名单随配置接线（cordis.yml 的 hotkeyBlacklist 直达执法点）
    if (typeof config.hotkeyBlacklist === 'string') setHotkeyBlacklistCsv(config.hotkeyBlacklist);
    if (forceLegacy()) {
      try {
        const nj = await _getNutJS();
        if (nj.mouse?.config?.mouseSpeed != null) {
          nj.mouse.config.mouseSpeed = config.mouseSpeed;
        }
      } catch { /* 无 nut-js：静默跳过，执行时会给出清晰错误 */ }
    }
  },

  /** 屏幕截图（纯净 PNG，无叠加层）—— OCR/记忆预验等下游消费 */
  async captureScreen(): Promise<Buffer> {
    if (forceLegacy()) {
      const fn = await _getScreenshotFn();
      return await fn();
    }
    return backend.captureCleanPng();
  },

  /**
   * 处理截图（D-5 默认路径主入口）：服务端一次往返完成
   * SoM 叠加（网格/准星/元素框）+ 缩放 + JPEG 编码 + 指纹 + 变化门控。
   */
  async captureScreenWithOverlay(opts: backend.CaptureOptions = {}): Promise<backend.ProcessedCapture> {
    return backend.captureProcessed(opts);
  },

  async frameRegionHash(frameId: number, region: { x: number; y: number; r: number }): Promise<string> {
    return backend.frameRegionHash(frameId, region);
  },

  /** 屏幕尺寸 */
  async getScreenSize(fresh = false): Promise<ScreenSize> {
    if (forceLegacy()) {
      const nj = await _getNutJS();
      const readSize = async (): Promise<ScreenSize> => {
        const width = typeof nj.screen.width === 'function' ? await nj.screen.width() : (nj.screen.width as number);
        const height = typeof nj.screen.height === 'function' ? await nj.screen.height() : (nj.screen.height as number);
        return { width, height };
      };
      if (!fresh) return readSize();
      return (await readFreshScreenGeometry(
        async () => (await nj.screen.getAllDisplays()).map((d: any) => ({
          name: d.name ?? `Display@${d.x},${d.y}`,
          x: d.x, y: d.y, width: d.width, height: d.height,
          primary: d.primary === true,
        })),
        readSize,
      )).size;
    }
    if (fresh) {
      return (await readFreshScreenGeometry(
        () => backend.getDisplays(true),
        () => backend.getScreenSize(true),
      )).size;
    }
    return backend.getScreenSize();
  },

  async getMousePosition(): Promise<{ x: number; y: number }> {
    if (forceLegacy()) {
      const nj = await _getNutJS();
      return await nj.mouse.getPosition();
    }
    // 像素域（与旧 nut-js 语义一致 —— crosshair/多屏感知的调用方都按像素消费）
    return backend.getCursor();
  },

  /**
   * R31（D-G80 治本）：UIA 焦点元素包围盒（归一化 [0,1]）—— 无点击记账场景
   * （保存对话框自动聚焦框正是此形：r25 step40 实录阶梯空手落鼠标位的治本锚）。
   * fail-open：任何通道故障（服务缺席/旧服务无端点/传输错误）⇒ null（调用方
   * 落鼠标兜底旧路 —— 锚定升级绝不因通道缺席而劣化既有行为）。
   */
  async getFocusedElementRect(): Promise<import('./physicalExecution/contracts.js').FocusRectInfo | null> {
    try {
      return await backend.getFocusRect();
    } catch {
      return null; // 通道缺席 = 无锚可用，诚实 null（绝不抛进验证管线）
    }
  },

  async getAllDisplays(): Promise<DisplayInfo[]> {
    if (forceLegacy()) {
      const nj = await _getNutJS();
      const raw = await nj.screen.getAllDisplays();
      return raw.map((d: any) => ({
        name: d.name ?? `Display@${d.x},${d.y}`,
        x: d.x, y: d.y, width: d.width, height: d.height,
      }));
    }
    const displays = await backend.getDisplays();
    return displays.map(d => ({
      name: d.name, x: d.x, y: d.y, width: d.width, height: d.height,
    }));
  },

  async getActiveDisplay(): Promise<DisplayInfo> {
    const [pos, displays] = await Promise.all([this.getMousePosition(), this.getAllDisplays()]);
    // pos 与 displays 均为像素域（与旧 nut-js 语义一致）
    return displays.find(d =>
      pos.x >= d.x && pos.x <= d.x + d.width &&
      pos.y >= d.y && pos.y <= d.y + d.height,
    ) ?? displays[0];
  },

  async clickMouse(x: number, y: number, button: string = 'left', clickCount: 1 | 2 = 1, modifiers?: readonly PointerModifier[], expectedSize?: ScreenSize, dispatchGuard?: () => void | string | Promise<void | string | undefined>, expectedControlToken?: string, expectedClickFrame?: string): Promise<void> {
    if (expectedClickFrame !== undefined && (forceLegacy() || !expectedSize)) throw new Error('[system] screenshot click requires primary physical service geometry');
    const normalizedModifiers = pointerModifiersOrThrow(modifiers, forceLegacy());
    if (clickCount !== 1 && clickCount !== 2) throw new Error('[system] clickCount must be integer 1 or 2');
    if (expectedControlToken !== undefined && forceLegacy()) throw new Error('[system] control identity requires the physical service');
    if (guardDryRun('clickMouse', { x, y, button, clickCount, ...(normalizedModifiers !== undefined ? { modifiers: normalizedModifiers } : {}) })) return;
    if (forceLegacy()) {
      const [nj, btn] = await Promise.all([_getNutJS(), _getButton(button)]);
      if (!btn) throw new Error(`Unknown mouse button: ${button}`);
      await serialize(async () => {
        assertScreenGeometry(await system.getScreenSize(true), expectedSize);
        await resolveDispatchWindowIdentity(undefined, await dispatchGuard?.());
        checkInputTime();
        await nj.mouse.move([{ x, y }]);
        checkInputTime();
        await nj.mouse.click(btn);
        if (clickCount === 2) {
          checkInputTime();
          await nj.mouse.click(btn);
        }
      });
      return;
    }
    // A4 多屏归一化：像素 → 所在显示器局部 [0,1]（副屏不再被夹到主屏边缘；
    // 大幅越界抛错，近边缘仍按主屏公式夹取 —— 微浮点溢出容差保留）
    // D-1 物理躯体公理：动作派发入互斥队列（legacy 路径与 typeText/drag 同律；
    // pressHotkey 例外 —— shaper 的 set_zoom 在 serialize 内复用本管线，嵌套即死锁）
    // ΤΕΛ-5 D-G23：取消端口接线 —— serialize 超时即 abort 底层 D-5 调用
    //（signal → microFetch 断流），挂死调用的恢复通路不再缺席；abort 后的
    // 迟来终局由 ioMutex 吞错镜像吸收，队列串行公理不变。
    const io = new AbortController();
    await serialize(
      async () => {
        const { nx, ny } = await normalizePoint(x, y, expectedSize);
        if (expectedClickFrame !== undefined && expectedSize &&
            (Math.round(nx * expectedSize.width) !== x || Math.round(ny * expectedSize.height) !== y)) {
          throw new Error('Screenshot click crossed display coordinates. Take a fresh screenshot.');
        }
        const expectedWindowId = await resolveDispatchWindowIdentity(undefined, await dispatchGuard?.());
        if (expectedClickFrame !== undefined) {
          return backend.clickMouse(nx, ny, button as 'left' | 'right' | 'middle', dryRun, undefined,
            io.signal, clickCount === 2 ? 2 : undefined, normalizedModifiers, expectedSize, expectedWindowId,
            expectedControlToken, expectedClickFrame);
        }
        return normalizedModifiers?.length
          ? backend.clickMouse(nx, ny, button as 'left' | 'right' | 'middle', dryRun, undefined, io.signal, clickCount === 2 ? 2 : undefined, normalizedModifiers, expectedSize, expectedWindowId, ...(expectedControlToken === undefined ? [] : [expectedControlToken]))
          : backend.clickMouse(nx, ny, button as 'left' | 'right' | 'middle', dryRun, undefined, io.signal, clickCount === 2 ? 2 : undefined, undefined, expectedSize, expectedWindowId, ...(expectedControlToken === undefined ? [] : [expectedControlToken]));
      },
      undefined,
      () => io.abort(),
    );
  },

  /** 显式 surface 局部坐标点击；绝不把局部坐标重新当主屏像素解释。 */
  async clickMouseSurface(x: number, y: number, button: string, surface: string, clickCount: 1 | 2 = 1, modifiers?: readonly PointerModifier[], dispatchGuard?: () => void | string | Promise<void | string | undefined>, expectedControlToken?: string): Promise<void> {
    backend.parseSurfaceId(surface);
    const normalizedModifiers = pointerModifiersOrThrow(modifiers, forceLegacy());
    if (clickCount !== 1 && clickCount !== 2) throw new Error('[system] clickCount must be integer 1 or 2');
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      throw new Error('[system] surface-local click coordinates must be finite and within [0,1]');
    }
    if (guardDryRun('clickMouseSurface', { x, y, button, surface, clickCount, ...(normalizedModifiers !== undefined ? { modifiers: normalizedModifiers } : {}) })) return;
    if (forceLegacy()) {
      throw new Error('[system] legacy backend does not support explicit surface routing');
    }
    const io = new AbortController();
    await serialize(
      async () => {
        const expectedWindowId = await resolveDispatchWindowIdentity(surface, await dispatchGuard?.());
        return normalizedModifiers?.length
          ? backend.clickMouse(x, y, button as 'left' | 'right' | 'middle', dryRun, surface, io.signal, clickCount === 2 ? 2 : undefined, normalizedModifiers, undefined, expectedWindowId, ...(expectedControlToken === undefined ? [] : [expectedControlToken]))
          : backend.clickMouse(x, y, button as 'left' | 'right' | 'middle', dryRun, surface, io.signal, clickCount === 2 ? 2 : undefined, undefined, undefined, expectedWindowId, ...(expectedControlToken === undefined ? [] : [expectedControlToken]));
      },
      undefined,
      () => io.abort(),
    );
  },

  /** 显式 surface 的局部坐标拖拽；起终点共用同一 surface，绝不跨屏解释。 */
  async dragMouseSurface(
    start: { x: number; y: number },
    end: { x: number; y: number },
    surface: string,
    modifiers?: readonly PointerModifier[],
    dispatchGuard?: () => void | string | Promise<void | string | undefined>,
  ): Promise<void> {
    backend.parseSurfaceId(surface);
    const normalizedModifiers = pointerModifiersOrThrow(modifiers, forceLegacy());
    for (const point of [start, end]) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
        throw new Error('[system] surface-local drag coordinates must be finite and within [0,1]');
      }
    }
    if (guardDryRun('dragMouseSurface', { start, end, surface, ...(normalizedModifiers !== undefined ? { modifiers: normalizedModifiers } : {}) })) return;
    if (forceLegacy()) {
      throw new Error('[system] legacy backend does not support explicit surface routing');
    }
    const io = new AbortController();
    await serialize(
      async () => {
        const expectedWindowId = await resolveDispatchWindowIdentity(surface, await dispatchGuard?.());
        return normalizedModifiers?.length
          ? backend.dragMouse(start, end, dryRun, surface, io.signal, normalizedModifiers, undefined, expectedWindowId)
          : backend.dragMouse(start, end, dryRun, surface, io.signal, undefined, undefined, expectedWindowId);
      },
      undefined,
      () => io.abort(),
    );
  },

  /** 返回 surface 的物理像素尺寸，供局部坐标回执使用。 */
  async getSurfaceSize(surface: string): Promise<{ width: number; height: number }> {
    const spec = backend.parseSurfaceId(surface);
    if (spec.kind === 'host') {
      const displays = await backend.getDisplays();
      const display = displays[spec.index];
      if (!display || display.width <= 0 || display.height <= 0) {
        throw new Error(`[system] surface ${surface} is unavailable`);
      }
      return { width: display.width, height: display.height };
    }
    const inventory = await backend.listMobileDevices();
    const device = inventory.devices.find(d => d.surface_id === surface);
    if (!device?.resolution || device.resolution.width <= 0 || device.resolution.height <= 0) {
      throw new Error(`[system] surface ${surface} resolution is unavailable`);
    }
    return device.resolution;
  },

  /**
   * 移动鼠标（无点击）—— Z-1 交互性探针的悬停动作。
   * 零破坏语义：绝不按下；探针调用方负责 dwell 观察与位置复位。
   */
  async moveMouse(x: number, y: number, durationMs = 0): Promise<void> {
    if (guardDryRun('moveMouse', { x, y })) return;
    if (forceLegacy()) {
      const nj = await _getNutJS();
      await serialize(() => nj.mouse.move([{ x, y }]));
      return;
    }
    // A4 多屏归一化（与 clickMouse 同律）
    const { nx, ny } = await normalizePoint(x, y);
    // ΤΕΛ-5 D-G23：取消端口接线（同 clickMouse 律 —— 超时 abort 底层 D-5 调用）
    const io = new AbortController();
    await serialize(
      () => backend.moveMouse(nx, ny, durationMs, dryRun, io.signal),
      undefined,
      () => io.abort(),
    );
  },

  async getTypingExpectedWindowId(expectedWindowId?: string): Promise<string | undefined> {
    return guardConfiguredTypingFocus(expectedWindowId);
  },

  /** 当前物理服务是否显式支持 UIA 焦点值核验；旧服务/legacy 路径诚实返回 false。 */
  async inspectFields(windowId: string, fields: import('./physicalExecution/contracts').EditTarget[]) {
    if (forceLegacy()) throw new Error('Guarded edit requires the physical backend');
    return backend.inspectFields(windowId, fields);
  },

  uiaValueVerificationAvailable(): boolean {
    return !forceLegacy() && backend.uiaValueVerificationAvailable();
  },

  async typeText(text: string, clearFirst: boolean = false, surface?: string, dispatchGuard?: () => void | string | Promise<void | string | undefined>, expectedWindowId?: string, verifyValue: boolean = false, expectedField?: string, expectedAnchor?: import('./physicalExecution/contracts').EditAnchor): Promise<TypeResult | void> {
    assertSurfaceExecution(surface);
    if (expectedAnchor !== undefined && !expectedField) throw new Error('Missing field identity');
    if (expectedField !== undefined && (forceLegacy() || !verifyValue || clearFirst || !expectedWindowId ||
        (surface !== undefined && surface !== 'host:0'))) throw new Error('Unguarded field input rejected');
    if (guardDryRun('typeText', { text: expectedField !== undefined ? '[field]' : text.substring(0, 30), clearFirst, ...(surface === undefined ? {} : { surface }) })) return;
    if (forceLegacy()) {
      const nj = await _getNutJS();
      const isMac = process.platform === 'darwin';
      const modKey = await _getKey(isMac ? 'cmd' : 'ctrl');
      const keyA = await _getKey('a');
      const keyBack = await _getKey('backspace');
      await serialize(async () => {
        await dispatchGuard?.();
        await guardConfiguredTypingFocus(expectedWindowId);
        if (clearFirst) {
          checkInputTime();
          await nj.keyboard.pressKey(modKey, keyA);
          await nj.keyboard.releaseKey(modKey, keyA);
          checkInputTime();
          await nj.keyboard.pressKey(keyBack);
          await nj.keyboard.releaseKey(keyBack);
        }
        checkInputTime();
        await nj.keyboard.type(text);
      });
      return;
    }
    // ΤΕΛ-5 D-G23：取消端口接线（同 clickMouse 律 —— 超时 abort 底层 D-5 调用）
    const io = new AbortController();
    return serialize(
      async () => {
        await dispatchGuard?.();
        const finalWindowId = surface?.startsWith('android:')
          ? undefined
          : await guardConfiguredTypingFocus(expectedWindowId, expectedField !== undefined);
        if (expectedField !== undefined) {
          if (!finalWindowId || finalWindowId !== expectedWindowId) throw new Error('Field window changed');
          return backend.typeTextResult(text, false, dryRun, surface, io.signal, finalWindowId, true, expectedField, expectedAnchor);
        }
        if (verifyValue) {
          if (finalWindowId === undefined) {
            return backend.typeTextResult(text, clearFirst, dryRun, surface, io.signal, undefined, true);
          }
          return backend.typeTextResult(text, clearFirst, dryRun, surface, io.signal, finalWindowId, true);
        }
        if (finalWindowId === undefined) {
          await backend.typeText(text, clearFirst, dryRun, surface, io.signal);
          return;
        }
        await backend.typeText(text, clearFirst, dryRun, surface, io.signal, finalWindowId);
        return;
      },
      undefined,
      () => io.abort(),
    );
  },

  async dragMouse(start: { x: number; y: number }, end: { x: number; y: number }, modifiers?: readonly PointerModifier[], expectedSize?: ScreenSize, dispatchGuard?: () => void | string | Promise<void | string | undefined>): Promise<void> {
    const normalizedModifiers = pointerModifiersOrThrow(modifiers, forceLegacy());
    if (guardDryRun('dragMouse', { start, end, ...(normalizedModifiers !== undefined ? { modifiers: normalizedModifiers } : {}) })) return;
    if (forceLegacy()) {
      const [nj, btnLeft] = await Promise.all([_getNutJS(), _getButton('left')]);
      await serialize(async () => {
        assertScreenGeometry(await system.getScreenSize(true), expectedSize);
        await resolveDispatchWindowIdentity(undefined, await dispatchGuard?.());
        checkInputTime();
        await nj.mouse.move([{ x: start.x, y: start.y }]);
        checkInputTime();
        await nj.mouse.pressButton(btnLeft);
        try {
          checkInputTime();
          await nj.mouse.move([{ x: end.x, y: end.y }]);
        } finally {
          await nj.mouse.releaseButton(btnLeft);
        }
      });
      return;
    }
    // A4 多屏归一化（D-5 契约域；起终点各自解析所在显示器）
    // ΤΕΛ-5 D-G23：取消端口接线（同 clickMouse 律 —— 超时 abort 底层 D-5 调用）
    const io = new AbortController();
    await serialize(
      async () => {
        let s: { nx: number; ny: number };
        let e: { nx: number; ny: number };
        if (expectedSize !== undefined) {
          const { displays, size } = await readFreshScreenGeometry(
      () => backend.getDisplays(true),
      () => backend.getScreenSize(true),
    );
          assertScreenGeometry(size, expectedSize);
          s = normalizePointInGeometry(start.x, start.y, displays, size);
          e = normalizePointInGeometry(end.x, end.y, displays, size);
        } else {
          s = await normalizePoint(start.x, start.y);
          e = await normalizePoint(end.x, end.y);
        }
        const expectedWindowId = await resolveDispatchWindowIdentity(undefined, await dispatchGuard?.());
        return normalizedModifiers?.length
          ? backend.dragMouse(
              { x: s.nx, y: s.ny },
              { x: e.nx, y: e.ny },
              dryRun,
              undefined,
              io.signal,
              normalizedModifiers,
              expectedSize,
              expectedWindowId,
            )
          : backend.dragMouse(
              { x: s.nx, y: s.ny },
              { x: e.nx, y: e.ny },
              dryRun,
              undefined,
              io.signal,
              undefined,
              expectedSize,
              expectedWindowId,
            );
      },
      undefined,
      () => io.abort(),
    );
  },

  async scroll(direction: 'up' | 'down' | 'left' | 'right', amount: number, surface?: string, dispatchGuard?: () => void | string | Promise<void | string | undefined>): Promise<void> {
    assertSurfaceExecution(surface);
    if (guardDryRun('scroll', { direction, amount, ...(surface === undefined ? {} : { surface }) })) return;
    if (forceLegacy()) {
      const nj = await _getNutJS();
      await serialize(async () => {
        await dispatchGuard?.();
        checkInputTime();
        switch (direction) {
          case 'up': await nj.mouse.scrollUp(amount); break;
          case 'down': await nj.mouse.scrollDown(amount); break;
          case 'left': await nj.mouse.scrollLeft(amount); break;
          case 'right': await nj.mouse.scrollRight(amount); break;
        }
      });
      return;
    }
    // ΤΕΛ-5 D-G23：取消端口接线（同 clickMouse 律 —— 超时 abort 底层 D-5 调用）
    const io = new AbortController();
    await serialize(
      async () => {
        await dispatchGuard?.();
        return backend.scrollPage(direction, amount, dryRun, surface, io.signal);
      },
      undefined,
      () => io.abort(),
    );
  },

  async effectiveHotkeyKeys(keys: readonly string[], surface?: string, signal?: AbortSignal): Promise<string[]> {
    return resolveEffectiveHotkeyKeys(keys, surface, signal);
  },

  async holdKey(key: string, ttlMs = 30_000, signal?: AbortSignal, dryRun = false): Promise<InputHoldResult> {
    if (dryRun || guardDryRun('holdKey', { key, ttl_ms: ttlMs })) {
      return { hold_id: null, kind: 'key', target: key, ttl_ms: ttlMs, held: false, dry_run: true };
    }
    return serialize(() => dispatchQueuedInput(() => backend.holdKey(key, ttlMs, false, signal)));
  },

  async holdMouse(button: 'left' | 'right' | 'middle' = 'left', ttlMs = 30_000, signal?: AbortSignal, dryRun = false): Promise<InputHoldResult> {
    if (dryRun || guardDryRun('holdMouse', { button, ttl_ms: ttlMs })) {
      return { hold_id: null, kind: 'mouse', target: button, ttl_ms: ttlMs, held: false, dry_run: true };
    }
    return serialize(() => dispatchQueuedInput(() => backend.holdMouse(button, ttlMs, false, signal)));
  },

  async releaseHold(holdId: string, signal?: AbortSignal, dryRun = false): Promise<ReleaseHoldResult> {
    if (dryRun || guardDryRun('releaseHold', { hold_id: holdId })) {
      return { hold_id: holdId, released: false, reason: 'dry_run' };
    }
    return serializeCleanup(() => backend.releaseHold(holdId, signal));
  },

  async releaseAllHolds(reason = 'explicit', signal?: AbortSignal, dryRun = false): Promise<ReleaseAllHoldsResult> {
    if (dryRun || guardDryRun('releaseAllHolds', { reason })) {
      return { released: 0, hold_ids: [], reason: 'dry_run' };
    }
    return serializeCleanup(() => backend.releaseAllHolds(reason, signal));
  },

  async getInputHolds(signal?: AbortSignal): Promise<ActiveInputHold[]> {
    return backend.getInputHolds(signal);
  },

  async getInputHoldAudit(signal?: AbortSignal): Promise<InputHoldAuditEntry[]> {
    return backend.getInputHoldAudit(signal);
  },

  async pressHotkey(keys: string[], surface?: string, dispatchGuard?: (effectiveKeys: readonly string[]) => void | string | Promise<void | string | undefined>): Promise<void> {
    assertSurfaceExecution(surface);
    if (guardDryRun('pressHotkey', { keys, ...(surface === undefined ? {} : { surface }) })) return;
    assertHotkeyNotBlacklisted(keys);
    if (forceLegacy()) {
      const [nj, ...mapped] = await Promise.all([
        _getNutJS(),
        ...keys.map(k => _getKey(k)),
      ]);
      await serialize(async () => {
        await resolveDispatchWindowIdentity(surface, await dispatchGuard?.(keys));
        checkInputTime();
        await nj.keyboard.pressKey(...mapped);
        await nj.keyboard.releaseKey(...mapped);
      });
      return;
    }
    const io = new AbortController();
    const snapshotHolds = backend.inputHoldsAvailable()
      && (surface === undefined || surface.startsWith('host:'));
    await serialize(
      async () => {
        const effectiveKeys = await resolveEffectiveHotkeyKeys(keys, surface, io.signal);
        assertHotkeyNotBlacklisted(effectiveKeys);
        const expectedWindowId = await resolveDispatchWindowIdentity(surface, await dispatchGuard?.(effectiveKeys));
        return backend.pressHotkey(
          keys, dryRun, surface, io.signal,
          snapshotHolds ? effectiveKeys : undefined,
          expectedWindowId,
        );
      },
      undefined,
      () => io.abort(),
    );
  },

  setWindowDelegate(fn: ((keyword: string) => Promise<void | { matched?: string | null }>) | null): void {
    windowDelegate = fn;
  },

  async switchWindowByTitle(keyword: string): Promise<{ method: string; matched: string | null; windowId?: string }> {
    if (typeof keyword !== 'string' || !keyword.trim()) {
      throw new Error('Window title keyword must be non-empty.');
    }
    // Y6 通道仲裁修正：原生 python 后端优先，D-2 委托降为后备。
    // 旧实现委托一经注入即独占 —— 而 raise_window 委托（PowerShell）无标题
    // 回执（focus_handoff 取证因此永远缺席）、无本地化别名、失败时不给可用
    // 窗口清单。原生路径（pygetwindow）三样俱全。委托保留给"无 python 后端"
    // 的环境 —— 那才是 D-2 设计它的场景。
    // ΝΩ-25：缺席判定改 error.kind 优先（backendAbsence），消息正则仅兜底。
    // R2-3：切换成功且带回执 ⇒ 记账目标窗（宿主自抬抢焦后 type_text 前置
    // 校验的复焦依据；纯旁路，失败零影响）。
    // Fallback is part of the same action and cannot restart its IO budget.
    return serialize(async () => {
      if (!forceLegacy()) {
        try {
          // A1：窗口切换是物理桌面动作（raise/热键）—— 与键鼠同律入 IO 互斥队列
          const r = await backend.switchWindow(keyword);
          if (r.method !== 'hotkey_only') {
            const windowId = typeof r.window_id === 'string' ? r.window_id.trim() : '';
            if (r.matched) recordTargetWindow({ keyword, matchedTitle: r.matched, ...(windowId ? { windowId } : {}) });
            return { method: r.method, matched: r.matched ?? null, ...(windowId ? { windowId } : {}) };
          }
        } catch (e: any) {
          // 后端缺席（无 python 服务/窗口后端不可用）→ 委托接管；
          // element_not_found 是真实未命中 → 如实上抛（错误里带可用窗口清单）。
          if (!backendAbsence(e)) throw e;
        }
      }
      if (windowDelegate) {
        const delegate = windowDelegate;
        checkInputTime();
        const r = await delegate(keyword);
        // 委托方言无标题回执时 matched=null —— 取证降级到工具层 OCR 路径
        const matched = r?.matched ?? null;
        if (matched) recordTargetWindow({ keyword, matchedTitle: matched });
        return { method: 'delegate', matched };
      }
      if (forceLegacy()) {
        throw new Error(
          'Native title-directed window management is unavailable in this environment. ' +
          'A native window-management provider is required; no window was switched.',
        );
      }
      throw new Error('Native title-directed window switching is unavailable; no window was switched.');
    });
  },

  /** D-G59：只读窗口清单；旧服务/legacy 通道缺席时诚实抛错。 */
  async listWindows(): Promise<ListWindowsResult> {
    if (forceLegacy()) {
      throw new Error('Native window inventory is unavailable in legacy mode.');
    }
    return backend.listWindows();
  },

  /** D-G59：按稳定 window_id 精确切窗；绝不回退到标题委托或热键轮换。 */
  async switchWindowById(windowId: string): Promise<{ method: string; matched: string | null; windowId?: string;
    activation?: import('./physicalExecution/contracts').SwitchWindowResult['activation'] }> {
    if (typeof windowId !== 'string' || !windowId.trim()) {
      throw new Error('Window id must be non-empty.');
    }
    if (forceLegacy()) {
      throw new Error('Exact window-id switching is unavailable in legacy mode; no window was switched.');
    }
    const r = await serialize(() => dispatchQueuedInput(() => backend.switchWindowById(windowId.trim())));
    const stableId = typeof r.window_id === 'string' ? r.window_id.trim() : '';
    if (r.matched) recordTargetWindow({ keyword: windowId.trim(), matchedTitle: r.matched, ...(stableId ? { windowId: stableId } : {}) });
    const activation = r.activation;
    return { method: r.method, matched: r.matched ?? null, ...(stableId ? { windowId: stableId } : {}),
      ...(activation && ['direct', 'delayed', 'fallback', 'late-fallback', 'reacquired'].includes(activation) ? { activation } : {}) };
  },

  /**
   * R2-3（焦点保卫）：前台窗口身份只读探测 —— type_text 前置焦点校验与
   * switch_window 激活后取证的数据源。macOS 返回 process|window，保留宿主
   * 进程标记同时区分同进程多窗口；Windows 同次返回标题与 HWND；其余平台返回标题。
   * 绝不抛：通道缺席（无 python 后端 / 窗口后端不可用 / legacy 路径无此能力）
   * ⇒ null（调用方按「不可校验」诚实降级）。空标题不伪造；若稳定 windowId
   * 仍在则返回 title=null + windowId，供点击闸按身份绑定，键入闸仍拒盲打。
   */
  async getForegroundWindowIdentity(): Promise<{
    title: string | null;
    windowId?: string;
    ownerWindowId?: string;
    isModal?: boolean;
    surface?: string;
  } | null> {
    if (forceLegacy()) return null;
    try {
      const r = await backend.getActiveWindow();
      const title = typeof r?.title === 'string' ? r.title.trim() : '';
      const processName = typeof r?.process_name === 'string' ? r.process_name.trim() : '';
      const windowId = typeof r?.window_id === 'string' ? r.window_id.trim() : '';
      const ownerWindowId = typeof r?.owner_window_id === 'string' ? r.owner_window_id.trim() : '';
      const surface = typeof r?.surface === 'string' ? r.surface.trim() : '';
      if (title === '' && windowId === '') return null;
      return {
        title: title === ''
          ? null
          : processName !== '' && processName.toLowerCase() !== title.toLowerCase()
            ? `${processName}|${title}`
            : title,
        ...(windowId !== '' ? { windowId } : {}),
        ...(ownerWindowId !== '' ? { ownerWindowId } : {}),
        ...(typeof r?.is_modal === 'boolean' ? { isModal: r.is_modal } : {}),
        ...(surface !== '' ? { surface } : {}),
      };
    } catch {
      return null;
    }
  },

  async getForegroundWindowTitle(): Promise<string | null> {
    return (await system.getForegroundWindowIdentity())?.title ?? null;
  },

  /**
   * 用操作系统默认浏览器打开 URL（AA-1 世界跳转引擎的躯体）。
   *
   * 壳层动作，非屏幕交互 —— 不经 D-5 物理微服务（那里是键鼠/截图的躯体），
   * 直接调用平台 opener：win=rundll32 FileProtocolHandler / darwin=open / linux=xdg-open。
   * 调用方（open_url 工具）负责 URL 安检（scheme 白名单）；本层只管
   * 忠实把已安检的 URL 交给壳层并报告启动方式。fire-and-forget：浏览器
   * 的启动成败由世界回击（take_screenshot / switch_window）验证，本层
   * 不伪造「已打开」。
   */
  async openUrl(url: string): Promise<{ method: string }> {
    if (guardDryRun('openUrl', { url })) return { method: 'dry-run' };
    const { spawn } = await import('child_process');
    // fire-and-forget 的另一半：spawn 失败（ENOENT/EACCES，如缺失 xdg-open）经
    // 异步 'error' 事件到达 —— 无监听即 uncaught exception 炸宿主进程。启动成败
    // 本就由世界回击验证（见 JSDoc），此处只封崩溃面
    if (process.platform === 'win32') {
      // W6R-A8 shell 启动面加固：弃 cmd.exe /c start。cmd 解析层会展开
      // %VAR% 环境变量、把 & | > , 当命令语法 —— 旧实现的手工引号只包住
      // 外层，URL 内部字符仍身处一个 shell 解释器。改走
      // rundll32 url.dll,FileProtocolHandler：不经 shell 解析、不做变量
      // 展开，URL 作为独立 argv 数组元素原样直达（spawn 数组形态 = 无
      // 字符串拼接、无手工引号、无 windowsVerbatimArguments）。
      // FileProtocolHandler 与 start 同落 ShellExecute 的默认协议处理器
      // —— 功能等价，解释层更少。
      const launch = openUrlSpawnOverride ?? (spawn as unknown as SpawnLike);
      const child = launch('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        detached: true, stdio: 'ignore',
      });
      child.on('error', () => {
        // rundll32 不可用（ENOENT/EACCES）⇒ 回退 explorer.exe <url>：
        // 同样数组参数、同样不经 shell —— 回退通道不得比主通道更宽。
        // 回退成败仍由世界回击验证（fire-and-forget 契约不变），此处只封崩溃面。
        try {
          const fb = launch('explorer.exe', [url], { detached: true, stdio: 'ignore' });
          fb.on('error', () => {});
          fb.unref();
        } catch { /* 永不因回退失败炸宿主（防御式吞异常） */ }
      });
      child.unref();
      return { method: 'rundll32:FileProtocolHandler' };
    }
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      return { method: 'open' };
    }
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return { method: 'xdg-open' };
  },
};

async function _getButton(button: string): Promise<any> {
  const fallbackMap: Record<string, string> = {
    left: 'LEFT', right: 'RIGHT', middle: 'MIDDLE',
  };
  try {
    const nj = await _getNutJS();
    // 同 _getKey：fallbackMap 的值须再经 nj.Button 索引取枚举值，不能回传字符串名
    return nj.Button[button as 'LEFT' | 'RIGHT' | 'MIDDLE'] ?? nj.Button[fallbackMap[button] as 'LEFT' | 'RIGHT' | 'MIDDLE'] ?? fallbackMap[button];
  } catch {
    return fallbackMap[button] ?? button;
  }
}

export type { OverlayBox };
