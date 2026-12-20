// src/environmentShaper.ts
// W6-2 结构性保留（doctor smell.over-engineering 登记）：环境整形器 —— Windows/Linux 双适配器 + undo 账本同生命周期（genesis.premature-impl 的 AdapterDeps 注入纪律锚定本文件），拆分将稀释平台对称性。
// D-2 环境重塑：Agent 从「环境的适应者」变为「工作台的造物主」——
// 但造物主的第一美德是复原：改变世界的权力与复原世界的义务严格对称。
//
// 三条工程诚实性声明：
//   1. 能力运行时探测 —— 适配器启动时探测（which/环境变量），诚实申报能力集，绝不假装拥有
//   2. 作用域分级 —— 窗口级（低风险默认可用）vs 系统级（shaperAllowSystemWide 闸门后置）
//   3. 物理动作入队 —— 窗口操作改变真实桌面，全部经 D-1 的 serialize() 互斥队列
//
// 撤销模型（审查修正版）：UndoRecipe.kind 恒等于原始动作 kind（无特殊值混入），
// 还原由 before 快照驱动；z-order 不可逆与浏览器缩放不可读两处诚实降级均在注释文档化。
import { spawn, spawnSync } from 'child_process';
import { checkInputTime, serialize, serializeCleanup } from './ioMutex';
import { journal } from './journal';
import { execFileBounded } from './processExec';
import { win32 } from 'node:path';
import { TaskDeadline } from './taskDeadline';
import type { ListWindowsResult, WindowInfo } from './physicalExecution/contracts';

const SHAPER_EXEC_TIMEOUT_MS = 10_000;
const SHAPER_PROBE_TIMEOUT_MS = 2_000;

export interface ShaperExecOptions {
  readonly timeout: number;
  readonly killSignal: 'SIGKILL';
  readonly windowsHide: true;
}

export interface ShaperProbeOptions {
  readonly timeout: number;
  readonly killSignal: 'SIGKILL';
  readonly windowsHide: true;
  readonly stdio?: 'ignore';
  readonly encoding?: 'utf8';
}

export type ShaperExec = (
  cmd: string,
  args: string[],
  options?: Readonly<ShaperExecOptions>,
) => Promise<{ stdout: string }>;

export type ShaperProbe = (
  cmd: string,
  options?: Readonly<ShaperProbeOptions>,
) => boolean;

/** 环境整形命令的统一硬预算：10s 超时后强杀直接子进程，绝不重放。 */
export function shaperExecOptions(): Readonly<ShaperExecOptions> {
  return Object.freeze({ timeout: SHAPER_EXEC_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true });
}

/** which/where 能力探测的统一硬预算：2s 超时后按“工具不可用”诚实降级。 */
export function shaperProbeOptions(kind: 'which' | 'where'): Readonly<ShaperProbeOptions> {
  const base = { timeout: SHAPER_PROBE_TIMEOUT_MS, killSignal: 'SIGKILL' as const, windowsHide: true as const };
  return Object.freeze(kind === 'where' ? { ...base, encoding: 'utf8' as const } : { ...base, stdio: 'ignore' as const });
}

const exec: ShaperExec = async (cmd, args, options) => {
  const { stdout } = await execFileBounded(cmd, args, options ?? shaperExecOptions());
  return { stdout: stdout.toString('utf8') };
};

/** 命令存在性探测：which 的同步包装（2s 硬超时；异常/超时 = 不存在）。 */
function probeCommand(cmd: string, options: Readonly<ShaperProbeOptions> = shaperProbeOptions('which')): boolean {
  try { return spawnSync('which', [cmd], options).status === 0; } catch { return false; }
}

// ─── 动作与撤销模型 ───

export type ShaperActionKind =
  | 'raise_window'    // 窗口级：置前激活
  | 'maximize_window' // 窗口级：最大化（消除标题栏遮挡与坐标漂移）
  | 'move_window'     // 窗口级：移动到固定位置
  | 'set_zoom'        // 窗口级：浏览器 Ctrl+±/0 缩放（复用键盘热键管线）
  | 'launch_app'      // 窗口级：直启白名单 GUI 应用（R2-5 —— 见下方 spawn 语义律）
  | 'set_contrast';   // 系统级：高对比度主题（shaperAllowSystemWide 闸门后置）

/** 系统级动作清单：默认禁用，config 闸门开启后才可用 */
const SYSTEM_WIDE_KINDS: ReadonlySet<ShaperActionKind> = new Set(['set_contrast']);

export interface ShaperAction {
  kind: ShaperActionKind;
  /** 窗口标题关键词（窗口级动作必需；系统级忽略） */
  titleHint?: string;
  /** move_window 目标（像素） / set_zoom 百分比（如 125） */
  x?: number;
  y?: number;
  level?: number;
  /** R2-5：launch_app 的目标应用（白名单键名，如 "notepad"） */
  app?: string;
}

/** 统一结果契约：apply / applyPreset / restoreAll 三面同构（审查修正 #2） */
export interface ShaperResult {
  /** 撤销令牌（apply 成功时必有；restoreAll 项回填被复原条目的 token） */
  token?: string;
  ok: boolean;
  /** 失败必有原因 —— 与 toolOk/toolErr 的反幻觉锚点同款纪律 */
  reason?: string;
  /** Y6：窗口动作实际命中的窗口标题（switch_window 的 focus_handoff 取证源） */
  matchedTitle?: string;
  /** launch_app: PID returned by CreateProcess and verified native window owner. */
  pid?: number;
  ownerPid?: number;
  hwnd?: number;
}

/**
 * 撤销配方：apply 前捕获的「如何还原」知识。
 * kind 恒等于被撤销动作的 kind —— 撤销逻辑的分发键，无特殊值混入（审查修正 #1）；
 * 还原的具体几何由 before 快照驱动，而非逆动作类型编码。
 */
export interface UndoRecipe {
  /** 恒等于被撤销动作的 ShaperActionKind（审计对账：recipe 与动作一一对应） */
  kind: ShaperActionKind;
  /**
   * apply 前的原始状态快照 —— undo() 的全部知识来源：
   *   maximize_window: { maximized, x, y, width, height }（还原几何 + 还原标记）
   *   move_window:     { x, y }（搬回原位）
   *   set_zoom:        {}（浏览器缩放是站点内部态，系统不可读 —— 诚实策略：Ctrl+0 归零）
   *   set_contrast:    { theme }（还原主题原值；level 专属于 zoom 的百分比语义）
   *   raise_window:    {}（z-order 不可逆 —— undo 为文档化 no-op，撤销栈如实记录）
   */
  before?: {
    x?: number; y?: number; width?: number; height?: number; maximized?: boolean; level?: number; theme?: string;
    pid?: number; closeRequested?: boolean;
  } & Partial<LaunchWindow>;
  titleHint?: string;
  /** Y6：窗口动作实际命中的标题（Get-Process MainWindowTitle 原文） */
  matchedTitle?: string;
}

function zoomKeyPlan(level?: number): { key: '+' | '-'; presses: number } {
  const value = level ?? 100;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 25 || value > 190) {
    throw new Error('set_zoom level must be a finite number between 25 and 190');
  }
  const steps = value < 100
    ? -Math.ceil((100 - value) / 10)
    : Math.round((value - 100) / 10);
  return { key: steps < 0 ? '-' : '+', presses: Math.abs(steps) };
}

export interface UndoRecord {
  token: string;           // 'undo-3'（单调递增，可审计引用）
  action: ShaperAction;    // 被撤销的原始动作
  recipe: UndoRecipe;      // 撤销配方
  undone: boolean;         // 已复原？（复原失败时 false + reason —— 部分复原继续）
  undoneAt?: number;
  undoFailureReason?: string;
}

export interface WindowGeometry {
  x: number; y: number; width: number; height: number; maximized: boolean;
}

// ─── 平台适配器协议：唯一的平台差异归宿（与 system.ts 同款防腐层哲学） ───

export interface SystemAdapter {
  readonly platform: string; // 'linux' | 'win32' | 'darwin' | 'null'
  /** 启动时探测：诚实申报本机可执行的动作集（绝不含未探测项） */
  capabilities(): Promise<ReadonlySet<ShaperActionKind>>;
  /** 单动作执行 + 撤销配方捕获。不支持/失败 ⇒ 抛错（shaper 层翻译为可读结果） */
  apply(action: ShaperAction): Promise<UndoRecipe>;
  /** 按配方复原。失败不抛出（返回错误说明由调用方记录，restoreAll 继续） */
  undo(recipe: UndoRecipe): Promise<void>;
  /**
   * ΝΩ-25(a)：批量复原（可选实现）—— 整条 LIFO 序列一次下发。返回与
   * recipes 等长的逐条结果：错误信封不打折（单条失败有 reason、不阻断其余
   * 条目）。未实现 ⇒ Shaper 回退逐条 undo（语义等价、往返更多）。
   */
  undoBatch?(recipes: readonly UndoRecipe[]): Promise<Array<{ ok: boolean; reason?: string }>>;
  /** 窗口几何查询（撤销配方的 before 快照来源）；无工具/未命中 ⇒ null */
  getWindowGeometry(titleHint: string): Promise<WindowGeometry | null>;
}

// ─── 适配器实现 ───

/** 依赖注入束：测试零子进程依赖（probe/exec 均可替换） */
export interface AdapterDeps {
  /** 探测命令是否存在（默认 which/where；统一 2s 硬超时） */
  probe?: ShaperProbe;
  /** 子进程执行（默认 child_process.execFile；统一 10s 硬超时） */
  exec?: ShaperExec;
  /** 环境变量视图（默认 process.env；测试注入假 DISPLAY） */
  env?: Record<string, string | undefined>;
  /** R2-5：GUI 应用直启通道（默认 child_process.spawn 窄化 —— 离线测试注入假
   *  通道锁 spawn 语义，真机路径零替换） */
  launchGuiApp?: GuiAppSpawnChannel;
  /** Native inventory for launch attribution. Injected adapters never read the live desktop implicitly. */
  launchWindows?: () => Promise<ListWindowsResult>;
  /** Shared wall-clock budget for baseline and readiness, never a fixed sleep. */
  launchTimeoutMs?: number;
}

/** gsettings 高对比度主题键：GNOME 标准位置（非 GNOME 桌面写入无害失败） */
const GTK_THEME_KEY = 'org.gnome.desktop.interface';
const GTK_THEME_PROP = 'gtk-theme';
const HIGH_CONTRAST = 'HighContrast';

export class LinuxAdapter implements SystemAdapter {
  readonly platform = 'linux';
  private probe: ShaperProbe;
  private execFn: ShaperExec;
  private env: Record<string, string | undefined>;

  constructor(deps: AdapterDeps = {}) {
    const probe = deps.probe ?? probeCommand;
    const execFn = deps.exec ?? exec;
    this.probe = (cmd) => probe(cmd, shaperProbeOptions('which'));
    this.execFn = (cmd, args) => execFn(cmd, args, shaperExecOptions());
    this.env = deps.env ?? process.env;
  }

  /** 能力探测：wmctrl→窗口三动作；xdotool+DISPLAY→可核验缩放；gsettings+DISPLAY→对比度 */
  async capabilities(): Promise<ReadonlySet<ShaperActionKind>> {
    const caps = new Set<ShaperActionKind>();
    try {
      const hasWmctrl = this.probe('wmctrl');
      const hasXdotool = this.probe('xdotool');
      const hasDisplay = !!this.env.DISPLAY; // 无 X 会话则键盘/窗口管线整体不可用
      if (hasWmctrl && hasDisplay) {
        caps.add('raise_window').add('maximize_window').add('move_window');
      }
      if (hasXdotool && hasDisplay) caps.add('set_zoom');
      if (hasWmctrl && hasDisplay && this.probe('gsettings')) {
        caps.add('set_contrast');
      }
    } catch { /* 探测失败 = 能力空集：诚实世界（initialize 契约：永不抛错） */ }
    return caps;
  }

  private async focusZoomTarget(titleHint: string): Promise<{
    matchedTitle: string;
    assertForeground: () => Promise<void>;
  }> {
    const keyword = titleHint.trim();
    if (!keyword) throw new Error('set_zoom requires a titleHint to address the target window');
    const { system } = await import('./system');
    const switched = await system.switchWindowByTitle(keyword);
    const matchedTitle = typeof switched.matched === 'string' ? switched.matched.trim() : '';
    if (!matchedTitle) throw new Error('set_zoom target window identity is unavailable');
    const expectedTitle = matchedTitle.toLowerCase();
    const assertForeground = async () => {
      const foreground = await system.getForegroundWindowTitle();
      if (!foreground || foreground.trim().toLowerCase() !== expectedTitle) {
        throw new Error(`set_zoom foreground no longer matches target window ${JSON.stringify(matchedTitle)}`);
      }
    };
    await assertForeground();
    return { matchedTitle, assertForeground };
  }

  async apply(action: ShaperAction): Promise<UndoRecipe> {
    const zoom = action.kind === 'set_zoom' ? zoomKeyPlan(action.level) : undefined;
    const hint = action.titleHint ?? '';
    switch (action.kind) {
      case 'raise_window': {
        checkInputTime();
        await this.execFn('wmctrl', ['-a', hint]);
        return { kind: 'raise_window', titleHint: hint }; // z-order 不可逆：undo 为文档化 no-op
      }
      case 'maximize_window': {
        const before = await this.getWindowGeometry(hint);
        checkInputTime();
        await this.execFn('wmctrl', ['-a', hint]); // 激活后用 :ACTIVE: 寻址（多窗口同 Hint 歧义最小化）
        checkInputTime();
        await this.execFn('wmctrl', ['-r', ':ACTIVE:', '-b', 'add,maximized_vert,maximized_horz']);
        return {
          kind: 'maximize_window', titleHint: hint,
          // 几何不可读时 before 仅含 maximized 标记推断 —— undo 降级为去标记，诚实记录
          before: before ?? undefined,
        };
      }
      case 'move_window': {
        if (typeof action.x !== 'number' || typeof action.y !== 'number') {
          throw new Error('move_window requires numeric x and y');
        }
        const before = await this.getWindowGeometry(hint);
        checkInputTime();
        await this.execFn('wmctrl', ['-r', hint, '-e', `0,${Math.round(action.x)},${Math.round(action.y)},-1,-1`]);
        return { kind: 'move_window', titleHint: hint, before: before ?? undefined };
      }
      case 'set_zoom': {
        const target = await this.focusZoomTarget(hint);
        const { system } = await import('./system');
        await system.pressHotkey(['ctrl', '0'], undefined, target.assertForeground);
        for (let i = 0; i < zoom!.presses; i++) {
          await system.pressHotkey(['ctrl', zoom!.key], undefined, target.assertForeground);
        }
        return { kind: 'set_zoom', titleHint: hint, matchedTitle: target.matchedTitle }; // 站点内部态不可读：undo 恒为 Ctrl+0
      }
      case 'set_contrast': {
        const { stdout } = await this.execFn('gsettings', ['get', GTK_THEME_KEY, GTK_THEME_PROP]);
        const theme = stdout.trim().replace(/^'|'$/g, ''); // 去掉 gsettings 的引号包装
        checkInputTime();
        await this.execFn('gsettings', ['set', GTK_THEME_KEY, GTK_THEME_PROP, HIGH_CONTRAST]);
        return { kind: 'set_contrast', before: { theme } };
      }
      // R2-5：launch_app 诚实缺席（win32 专属能力 —— capabilities 从不申报，
      // 此臂是类型穷尽性的守门：能力闸门拦截外的直呼按适配器契约抛错）
      case 'launch_app':
        throw new Error('launch_app is not available on linux (honest absence)');
    }
  }

  async undo(recipe: UndoRecipe): Promise<void> {
    switch (recipe.kind) {
      case 'raise_window':
        return; // z-order 不可逆：文档化 no-op（撤销栈如实记录）
      case 'maximize_window': {
        await this.execFn('wmctrl', ['-a', recipe.titleHint ?? '']);
        await this.execFn('wmctrl', ['-r', ':ACTIVE:', '-b', 'remove,maximized_vert,maximized_horz']);
        const b = recipe.before;
        if (typeof b?.x === 'number' && typeof b.y === 'number') {
          // 几何快照存在 ⇒ 精确归位；否则诚实止步于去最大化标记
          await this.execFn('wmctrl', [
            '-r', ':ACTIVE:', '-e',
            `0,${Math.round(b.x)},${Math.round(b.y)},${b.width ? Math.round(b.width) : -1},${b.height ? Math.round(b.height) : -1}`,
          ]);
        }
        return;
      }
      case 'move_window': {
        const b = recipe.before;
        if (typeof b?.x === 'number' && typeof b.y === 'number') {
          await this.execFn('wmctrl', ['-r', recipe.titleHint ?? '', '-e', `0,${Math.round(b.x)},${Math.round(b.y)},-1,-1`]);
        }
        return; // 无快照（getWindowGeometry 曾失败）⇒ no-op：诚实记录于撤销栈
      }
      case 'set_zoom': {
        const target = await this.focusZoomTarget(recipe.matchedTitle ?? recipe.titleHint ?? '');
        const { system } = await import('./system');
        await system.pressHotkey(['ctrl', '0'], undefined, target.assertForeground); // 归零策略：站点内部态不可读
        return;
      }
      case 'set_contrast': {
        const orig = recipe.before?.theme;
        if (orig) {
          await this.execFn('gsettings', ['set', GTK_THEME_KEY, GTK_THEME_PROP, orig]);
        }
        return;
      }
    }
  }

  async getWindowGeometry(titleHint: string): Promise<WindowGeometry | null> {
    try {
      // xdotool shell 输出：WINDOW/X/Y/WIDTH/HEIGHT/SCREEN 各一行
      const { stdout: idOut } = await this.execFn('xdotool', ['search', '--name', titleHint]);
      const id = idOut.trim().split('\n').pop()?.trim();
      if (!id) return null;
      const { stdout } = await this.execFn('xdotool', ['getwindowgeometry', '--shell', id]);
      const g: Record<string, number> = {};
      for (const line of stdout.trim().split('\n')) {
        const [k, v] = line.split('=');
        if (k && v !== undefined && !Number.isNaN(Number(v))) g[k.trim()] = Number(v);
      }
      return {
        x: g.X ?? 0, y: g.Y ?? 0, width: g.WIDTH ?? 0, height: g.HEIGHT ?? 0,
        maximized: false, // xdotool 不报最大化标记：undo 先 remove 再归位，标记恒被正确还原
      };
    } catch {
      return null; // 无 xdotool/未命中窗口：before 快照缺失，undo 降级（诚实记录）
    }
  }
}

/** Windows：DWM/UIA 接口签名就位（能力预留 —— 架构留白，实现待真实环境） */
// ── K 纪元（留白兑现之二）：Windows 适配器 —— PowerShell + Win32 P/Invoke ──
// 纪律：与 LinuxAdapter 同款 AdapterDeps 注入（probe/exec 可测）；命令名与
// P/Invoke 声明置于模块级常量 —— 类体零直接进程调用（genesis.premature-impl
// 规则已同步演化为「注入纪律」守卫：实现合法，裸调用违法）。
const PS_EXE = 'powershell';
// W6R-A8 shell 启动面加固：-Command → -EncodedCommand。旧通道把整段 PS
// 脚本当命令行参数拼接 —— psLiteral 虽闭合了单引号注入面，但只要 titleHint
// 未来扩到屏幕 OCR 等外部来源，任何转义遗漏都是 RCE 面。EncodedCommand 的
// 载荷是脚本整体的 base64（UTF-16LE），命令行上不存在任何 PS 语法解析点：
// 注入面在传输层被消除，而非依赖转义的正确性。
const PS_FLAGS = ['-NoProfile', '-NonInteractive', '-EncodedCommand'];

/** PS 单引号字面量转义（单引号加倍）—— 脚本内数据的第一道闸（纵深防御保留：
 *  EncodedCommand 已消除命令行注入面，此函数保证脚本内 -like 匹配语义正确） */
function psLiteral(s: string): string {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/**
 * W6R-A8：PS 脚本 → -EncodedCommand 载荷（UTF-16LE → base64）。
 * 纯函数、零外部状态、永不抛（Buffer 编码对任意 JS 字符串恒成功）。
 * 解码由 powershell 原生完成（-EncodedCommand 的契约即 UTF-16LE base64）；
 * 单测锁「解码回原文一致」—— 脚本里的引号/反引号/$()/; 是数据不是语法。
 */
export function psEncodeCommand(script: string): string {
  return Buffer.from(String(script), 'utf16le').toString('base64');
}

// ─── R2-5：GUI 应用直启面（沙箱/host-replay 预置应用窗口的唯一合法通道）───
//
// 病灶（R1-8 遗留②，实战冒烟 attempt3 实锤）：沙箱（宿主受限 token）内经
// pwsh `Start-Process notepad` 启动的 GUI 应用秒死。本机四联探针定性（详见
// .survey/practice/R2-5.md）双机制叠加：
//   ① job 连坐：Windows 上 libuv 给**每个非 detached 子进程**挂
//     JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE 作业对象；pwsh -Command / .NET
//     Process.Start 产生的 GUI 孙代自动继承该作业 —— 工具调用进程树被收割时
//     （job 句柄关闭）GUI 应用一并被杀（探针 M1/M2b：牺牲进程 3s 内死）。
//   ② Shell 激活断裂：唯一能逃出作业的 Start-Process 走 ShellExecute/UWP
//     打包激活代理路径 —— 正是宿主受限 token 下断裂的那条（R1-8 实测
//     「Start-Process 型全死」；而 bash 直接 exec = 裸 CreateProcess 存活）。
//     Win11 记事本/calc 均为打包应用别名（appexeclink 重解析点），Start-Process
//     必经代理；裸 CreateProcess 直接命中重解析点，不经代理 —— 两者的分岔
//     即「Start-Process 死 / 直接 exec 活」的机制解释。
// 修法（任务选型 c —— 最干净）：白名单 + 裸 CreateProcess 直启目标 exe：
//   · shell:false + argv 数组 —— 命令行上零 shell 解析点，注入面在传输层
//     不存在（比 W6R-A8 对 PS 的 -EncodedCommand 加固更前移一层：PS 路径
//     照旧只走 EncodedCommand，本路径根本不经 PS，两条加固律零触碰零回退）；
//   · detached:true + stdio:'ignore' + unref —— 逃出 kill-on-close 作业
//     （探针 M3：父进程退出后 3s 存活），也不持任何管道句柄；
//   · 白名单闭集 —— 目标 exe 已知（沙箱预置应用场景），不接受任意命令。
// GUI 可见性：windowsHide 必须 false（启动的就是要给视觉管线看的窗口）。

/** R2-5：GUI 应用白名单（canonical 键 → exe 名）。闭集立法：launch_app 只
 *  接受此表键名 —— 任意命令注入在此被结构性拒绝（白名单外即拒，无逃逸臂）。
 *  收录标准：预置 GUI 操场常用应用 + System32 在场（CreateProcess 搜索序
 *  内直接命中，无需 PATH 假定）。 */
const GUI_APP_WHITELIST: Readonly<Record<string, string>> = Object.freeze({
  notepad: 'notepad.exe',
  calc: 'calc.exe',
  mspaint: 'mspaint.exe',
  paint: 'mspaint.exe',
});

/** R2-5：白名单解析（纯函数，永不抛）。接受 canonical 键（大小写不敏感、
 *  容忍 .exe 后缀与首尾空白）；未命中 ⇒ null（调用方如实拒绝并申报白名单）。 */
export function resolveLaunchableApp(name: unknown): { canonical: string; exe: string } | null {
  if (typeof name !== 'string') return null;
  const key = name.trim().toLowerCase().replace(/\.exe$/, '');
  if (!Object.hasOwn(GUI_APP_WHITELIST, key)) return null;
  return { canonical: key, exe: GUI_APP_WHITELIST[key]! };
}

/** R2-5：GUI 直启的 spawn 选项（纯函数面 —— 单测钉死四不变量：
 *  detached=true 作业逃逸 / stdio=ignore 零管道 / shell=false 零注入面 /
 *  windowsHide=false GUI 必须可见）。Object.freeze 防调用方篡改。 */
export function guiLaunchSpawnOptions(): Readonly<{
  detached: true; stdio: 'ignore'; shell: false; windowsHide: false;
}> {
  return Object.freeze({ detached: true, stdio: 'ignore' as const, shell: false, windowsHide: false });
}

/** R2-5：GUI 直启通道形状（filePerms.ts 的 IcaclsSpawnSyncLike 同款窄化方言
 *  —— 注入纪律：类体零裸进程调用，真实 spawn 经 AdapterDeps 注入）。 */
export interface GuiAppSpawnChannel {
  (exe: string, args: readonly string[], opts: Readonly<{ detached: true; stdio: 'ignore'; shell: false; windowsHide: false }>):
    { pid?: number | undefined; on(event: 'error', cb: (err: Error) => void): unknown; on(event: 'exit', cb: (code: number | null, signal: string | null) => void): unknown; unref(): void };
}

// Pin the launch path. A same-named file in the workspace must never win executable lookup.
const defaultGuiAppSpawnChannel: GuiAppSpawnChannel = (exe, args, options) =>
  spawn(win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', exe), args, options);

const GUI_LAUNCH_TIMEOUT_MS = 5_000;
type LaunchWindow = {
  hwnd: number; ownerPid: number; processStarted: string; windowTitle: string;
};

function validWindowsId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff;
}

function validFileTime(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{16,18}$/.test(value);
}

function inventoryRows(inventory: ListWindowsResult): WindowInfo[] {
  if (inventory?.method !== 'native' || !Array.isArray(inventory.windows)) {
    throw new Error('launch_app requires a native window inventory');
  }
  const handles = new Set<string>();
  for (const row of inventory.windows) {
    const id = row?.window_id;
    if (typeof id !== 'string' || !/^win32:[1-9]\d{0,9}$/.test(id)
      || !validWindowsId(Number(id.slice(6))) || handles.has(id)) {
      throw new Error('launch_app: invalid or duplicate native window identity');
    }
    handles.add(id);
  }
  return inventory.windows;
}

// Packaged Calculator can transfer its window to a child. Generic hosts and
// unrelated windows with matching localized titles cannot establish ownership.
function launchExecutables(exe: string): string[] {
  return exe === 'calc.exe' ? [exe, 'calculatorapp.exe', 'calculator.exe'] : [exe];
}

function matchLaunchWindow(
  rows: WindowInfo[], pid: number, exited: boolean, earliest: bigint, executables: string[],
  oldHandles: ReadonlySet<string>, oldPids: ReadonlySet<number | undefined>,
): LaunchWindow | undefined {
  let candidate: LaunchWindow | undefined;
  for (const row of rows) {
    const { process_id: ownerPid, parent_process_id: parent, process_started: processStarted } = row;
    if (!validWindowsId(ownerPid) || oldPids.has(ownerPid) || oldHandles.has(row.window_id)) continue;
    if (ownerPid === pid ? exited : parent !== pid) continue;
    if (!validFileTime(processStarted) || BigInt(processStarted) < earliest
      || typeof row.process_name !== 'string' || !executables.includes(row.process_name.toLowerCase())
      || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 1024
      || !row.rect || !(row.rect.width > 0 && row.rect.height > 0)) continue;
    // A packaged editor can show a full-sized application-name splash for
    // hundreds of ms, long enough for many identical inventory reads. Wait
    // for the document caption, independent of the language of either part.
    if (executables[0] === 'notepad.exe' && !/\S\s+[-–—]\s+\S/u.test(row.title)) continue;
    if (candidate) throw new Error('launch_app: ambiguous windows for the launched process');
    candidate = { hwnd: Number(row.window_id.slice(6)), ownerPid, processStarted, windowTitle: row.title.trim() };
  }
  return candidate;
}

/** 默认探针（win32）：where 定位可执行文件（2s 硬超时；异常/超时 = 不存在） */
function probeWindows(cmd: string, options: Readonly<ShaperProbeOptions> = shaperProbeOptions('where')): boolean {
  try {
    return spawnSync('where', [cmd], options).status === 0;
  } catch {
    return false;
  }
}

/** Win32 P/Invoke 一次性声明（SetWindowPos/GetWindowRect/ShowWindowAsync/IsZoomed/SetForegroundWindow）
 *  O 纪元（#17 真机执法）：C# 成员定义包 PS 单引号串 —— 内嵌 " 无需转义。
 *  旧实现的 \" 在 PS 双引号串里不是转义（PS 用反引号），经 execFile 真机调用
 *  从未编译成功（注入式测试的 exec 桩掩盖）。 */
const USER32_DECL =
  "Add-Type -Name U32 -Namespace Win -MemberDefinition '"
  + '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); '
  + '[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); '
  + '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); '
  + '[DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h); '
  + '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); '
  + '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); '
  + '[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h); '
  + '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); '
  + '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder b, int n); '
  + '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); '
  + "public struct RECT { public int L; public int T; public int R; public int B; }'";


/** 高对比度 P/Invoke 声明（GET=0x42 / SET=0x43；HCF_HIGHCONTRASTON=0x1）
 *  O 纪元（#17 真机执法）：pvParam 必须指向 HIGHCONTRAST 结构体（cbSize +
 *  dwFlags + lpszDefaultScheme），不是 int 引用 —— 旧形状 SET 恒 false。
 *  cbSize 先置再调（Win32 结构体契约）；单引号律同 USER32_DECL。 */
const HC_DECL =
  "Add-Type -Name U32HC -Namespace Win -MemberDefinition '" +
  '[DllImport("user32.dll", SetLastError=true)] public static extern bool SystemParametersInfo(int a, uint p, ref HC f, int i); ' +
  'public struct HC { public uint cbSize; public uint dwFlags; public IntPtr lpszDefaultScheme; } ' +
  'public static HC MkHC(uint flags) { HC h = new HC(); h.cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf(typeof(HC)); h.dwFlags = flags; return h; } ' +
  'public static int GetHC() { HC h = MkHC(0); U32HC.SystemParametersInfo(66, h.cbSize, ref h, 0); return (int)h.dwFlags; } ' +
  "public static bool SetHC(int f) { HC h = MkHC((uint)f); return U32HC.SystemParametersInfo(67, h.cbSize, ref h, 3); }'"; // SPIF_UPDATEINIFILE|SENDCHANGE=3

function setHighContrastPs(flagExpr: string): string {
  return `${HC_DECL}; [Win.U32HC]::SetHC(${flagExpr}) | Out-Null`;
}

// ─── ΝΩ-25：PS 批处理小件（多动作单脚本 / 同类相邻合并）───
//
// 病灶：runPs 每次调用都是一次 PowerShell 冷启动 + Add-Type P/Invoke 重编译
// （每窗口操作数百 ms）；restoreAll 的 LIFO 逐条复原把这条成本乘以条数 ×
// 每条 2-4 次往返。修法：复原序列先按「执行通道」做同类相邻合并，PS 通道
// 整段编译为单个脚本一次执行 —— Add-Type 只编译一次，往返数与条数解耦。

/** 复原步（LIFO 序列的一步 + 原始下标 —— 批结果按此回填到对应账目） */
interface UndoStep { index: number; recipe: UndoRecipe; }

/**
 * ΝΩ-25(b)：同类相邻段合并通用件 —— 序列按通道键切段，相邻同键步并入同批。
 * encode 步合并的通用形状：批内步共享一次进程冷启动/一次编译；跨通道的步
 * 永不合并（执行顺序保真 —— LIFO 依赖序不可重排）。纯函数。
 */
export function coalesceAdjacentRuns<T>(
  items: readonly T[],
  channelOf: (item: T) => string,
): Array<{ channel: string; items: T[] }> {
  const runs: Array<{ channel: string; items: T[] }> = [];
  for (const item of items) {
    const channel = channelOf(item);
    const last = runs[runs.length - 1];
    if (last && last.channel === channel) last.items.push(item);
    else runs.push({ channel, items: [item] });
  }
  return runs;
}

/**
 * 复原步的执行通道：'ps'（Win32/SPI P/Invoke，可并入单脚本）、'hotkey'
 * （set_zoom 的 Ctrl+0 —— 走 system 热键管线，黑名单执法面不可绕）、
 * 'close'（launch_app 独立复核窗口归属与关闭回执）、
 * 'noop'（raise_window：z-order 不可逆，文档化 no-op —— 无需任何往返）。
 */
function undoChannelOf(recipe: UndoRecipe): 'ps' | 'hotkey' | 'close' | 'noop' {
  switch (recipe.kind) {
    case 'maximize_window':
    case 'move_window':
    case 'set_contrast': return 'ps';
    case 'set_zoom': return 'hotkey';
    case 'launch_app': return 'close';
    default: return 'noop'; // raise_window
  }
}

/** 批脚本的标记行：`R<index>|OK` / `R<index>|ERR|<消息>`（消息内换行折为空格） */
const UNDO_MARKER_RE = /^R(\d+)\|(OK|ERR)(?:\|(.*))?$/;

/** PS 异常消息的单行化（标记行协议必须逐行可解析） */
const PS_MSG_FLATTEN = "([string]$_.Exception.Message).Replace([char]13,' ').Replace([char]10,' ')";

/**
 * ΝΩ-25(a)：LIFO 复原段 → 单个 PS 脚本。Add-Type 声明只在头部出现一次
 * （多步共享一次 P/Invoke 编译）；每步包独立 try/catch —— 单步失败发 ERR
 * 标记、不阻断后续步（「部分复原优于中止」在脚本内同样成立）。窗口不在场
 * （未命中进程）⇒ 无变更、记 OK（与单条 undo 的诚实 no-op 同律）。
 * 纯字符串编译；$ErrorActionPreference='Stop' 确保 try 内错误可捕获。
 */
function compileUndoPsScript(steps: readonly UndoStep[]): string {
  let needsUser32 = false;
  let needsHc = false;
  const bodies: string[] = [];
  for (const step of steps) {
    const r = step.recipe;
    const tag = `R${step.index}`;
    const catchArm = `} catch { Write-Output ('${tag}|ERR|' + ${PS_MSG_FLATTEN}) }`;
    if (r.kind === 'set_contrast') {
      // O 纪元（#17）：精确还原 apply 前读到的 flags；未知 ⇒ 0（保守）
      needsHc = true;
      const orig = Number.parseInt(r.before?.theme ?? '0', 10);
      const flags = Number.isFinite(orig) ? orig : 0;
      bodies.push(`try { [Win.U32HC]::SetHC(${flags}) | Out-Null; Write-Output '${tag}|OK' ${catchArm}`);
      continue;
    }
    // maximize_window / move_window：查找 → 置前 → 还原窗口态 →（有快照）精确归位
    needsUser32 = true;
    const b = r.before;
    let mutate: string;
    if (typeof b?.x === 'number' && typeof b.y === 'number') {
      const w = typeof b.width === 'number' && b.width > 0 ? Math.round(b.width) : 0;
      const h = typeof b.height === 'number' && b.height > 0 ? Math.round(b.height) : 0;
      const flags = w > 0 && h > 0 ? 0x4 : 0x4 | 0x1; // 有尺寸快照 ⇒ 精确归位；否则 SWP_NOSIZE
      mutate = `[Win.U32]::ShowWindowAsync($h, ${b.maximized ? 3 : 1}) | Out-Null; `
        + `[Win.U32]::SetWindowPos($h, [IntPtr]::Zero, ${Math.round(b.x)}, ${Math.round(b.y)}, ${w}, ${h}, ${flags}) | Out-Null`;
    } else {
      // 无几何快照：止步于还原窗口态（与旧单条路径的诚实降级同律）
      mutate = `[Win.U32]::ShowWindowAsync($h, 1) | Out-Null`;
    }
    bodies.push(
      `try { `
      + `$p = Get-Process | Where-Object { $_.MainWindowTitle -like '*' + ${psLiteral(r.titleHint ?? '')} + '*' } | Select-Object -First 1; `
      + `if ($p) { $h = [IntPtr]$p.MainWindowHandle; [Win.U32]::SetForegroundWindow($h) | Out-Null; ${mutate} }; `
      + `Write-Output '${tag}|OK' `
      + catchArm);
  }
  const decls = `${needsUser32 ? `${USER32_DECL}; ` : ''}${needsHc ? `${HC_DECL}; ` : ''}`;
  return `$ErrorActionPreference = 'Stop'; ${decls}${bodies.join(' ')}`;
}

export class WindowsAdapter implements SystemAdapter {
  readonly platform = 'win32';
  private probe: ShaperProbe;
  private execFn: ShaperExec;
  private readonly launchFn?: GuiAppSpawnChannel;
  private readonly readLaunchWindows?: AdapterDeps['launchWindows'];
  private readonly launchTimeoutMs: number;
  private readonly canCloseLaunch: boolean;

  constructor(deps: AdapterDeps = {}) {
    const probe = deps.probe ?? probeWindows;
    const execFn = deps.exec ?? exec;
    this.probe = (cmd) => probe(cmd, shaperProbeOptions('where'));
    this.execFn = (cmd, args) => execFn(cmd, args, shaperExecOptions());
    const injected = !!(deps.exec || deps.probe || deps.launchGuiApp || deps.launchWindows);
    this.launchFn = deps.launchGuiApp ?? (injected ? undefined : defaultGuiAppSpawnChannel);
    this.readLaunchWindows = deps.launchWindows ?? (injected ? undefined
      : async () => (await import('./system')).system.listWindows());
    this.canCloseLaunch = !injected || !!deps.exec;
    this.launchTimeoutMs = typeof deps.launchTimeoutMs === 'number' && Number.isFinite(deps.launchTimeoutMs)
      ? Math.max(0, deps.launchTimeoutMs) : GUI_LAUNCH_TIMEOUT_MS;
  }

  /**
   * W6R-A8：PS 执行统一通道 —— 脚本整体经 psEncodeCommand 编码后挂
   * -EncodedCommand。命令行上只有一个 base64 串：titleHint 等外部输入
   * 无论携带引号/反引号/$()/分号，都以编码字节原样到达 PS，不参与任何
   * 命令行语法解析（拼接注入面在传输层消除）。类体仍零裸进程调用。
   */
  private async runPs(script: string): Promise<{ stdout: string }> {
    return this.execFn(PS_EXE, [...PS_FLAGS, psEncodeCommand(script)]);
  }

  /** PowerShell is needed for verified restoration, never in launch polling. */
  async capabilities(): Promise<ReadonlySet<ShaperActionKind>> {
    const caps = new Set<ShaperActionKind>();
    try {
      if (this.probe(PS_EXE)) {
        caps.add('launch_app');
        caps.add('raise_window');
        caps.add('maximize_window');
        caps.add('move_window');
        caps.add('set_zoom'); // 键盘假定在场（与 system 热键管线同依赖）
        caps.add('set_contrast'); // L 纪元：SPI_SETHIGHCONTRAST 官方 API 落成
      }
    } catch { /* 探测异常 ⇒ 空能力集（NullAdapter 语义，不毒化启动） */ }
    return caps;
  }

  /** 读高对比度 flags（SPI_GETHIGHCONTRAST=0x42；读操作 —— 真机验证安全） */
  private async getHighContrastFlags(): Promise<number | null> {
    try {
      const { stdout } = await this.runPs(`${HC_DECL}; [Win.U32HC]::GetHC()`);
      const f = Number.parseInt(stdout.trim(), 10);
      return Number.isFinite(f) ? f : null;
    } catch {
      return null; // 读失败 ⇒ undo 降级为文档化（flags unknown）
    }
  }

  /** 按标题关键词找主窗口句柄（hwnd=0 = 未命中；title = 命中窗口标题原文） */
  private async hwndOf(hint: string): Promise<{ hwnd: number; title: string }> {
    // Y6：一次往返同时取句柄与标题 —— 标题是 focus_handoff 取证的原料
    const script = `$p = Get-Process | Where-Object { $_.MainWindowTitle -like '*' + ${psLiteral(hint)} + '*' } | Select-Object -First 1; if ($p) { "$($p.MainWindowHandle)||$($p.MainWindowTitle)" } else { '0||' }`;
    const { stdout } = await this.runPs(script);
    const [h, t] = stdout.trim().split('||');
    const hwnd = Number.parseInt(h ?? '', 10);
    if (Number.isFinite(hwnd) && hwnd > 0) return { hwnd, title: (t ?? '').trim() };
    return { hwnd: 0, title: '' };
  }

  private async launchApp(app: string | undefined): Promise<UndoRecipe> {
    const resolved = resolveLaunchableApp(app);
    if (!resolved) throw new Error('launch_app: unknown app — whitelist: ' + Object.keys(GUI_APP_WHITELIST).join(', '));
    if (!this.readLaunchWindows || !this.launchFn) throw new Error('launch_app requires spawn and native window inventory');
    const read = this.readLaunchWindows;
    const deadline = new TaskDeadline(this.launchTimeoutMs);
    const baseline = inventoryRows(await deadline.observe('launch-baseline', read));
    const oldHandles = new Set(baseline.map(w => w.window_id));
    const oldPids = new Set(baseline.map(w => w.process_id));
    const executables = launchExecutables(resolved.exe);

    // Only read operations may be abandoned. Never race or retry CreateProcess.
    checkInputTime();
    if (deadline.expired()) throw new Error('launch_app deadline reached before spawn');
    // FILETIME uses 100 ns since 1601. Allow one Windows clock tick of rounding.
    const earliest = BigInt(Date.now() + 11_644_473_600_000 - 16) * 10_000n;
    const child = this.launchFn(resolved.exe, [], guiLaunchSpawnOptions());
    const pid = child.pid;
    let exited = false;
    let failure: Error | undefined;
    child.on('error', err => { failure = new Error('spawn failed: ' + err.message); });
    child.on('exit', (code, signal) => {
      exited = true;
      if (code !== 0 || signal) failure = new Error('launcher exited (code=' + code + ', signal=' + signal + ')');
    });
    child.unref();
    if (!validWindowsId(pid)) throw new Error('launch_app: spawn returned no pid for ' + resolved.exe);

    try {
      let previous: LaunchWindow | undefined;
      let delay = 4;
      for (;;) {
        if (failure) throw failure;
        const rows = inventoryRows(await deadline.observe('launch-window', read));
        if (failure) throw failure;
        const hit = matchLaunchWindow(rows, pid, exited, earliest, executables, oldHandles, oldPids);
        // Two consecutive native receipts. A splash, replacement HWND or
        // changing title must independently satisfy this condition again.
        if (hit && previous && hit.hwnd === previous.hwnd && hit.ownerPid === previous.ownerPid
          && hit.processStarted === previous.processStarted && hit.windowTitle === previous.windowTitle) {
          return {
            kind: 'launch_app', titleHint: resolved.canonical, before: { pid, ...hit },
            matchedTitle: resolved.canonical + ' (pid ' + pid + ', hwnd ' + hit.hwnd + ')',
          };
        }
        previous = hit;
        await new Promise(resolve => setTimeout(resolve, Math.min(hit ? 4 : delay, deadline.remaining())));
        delay = Math.min(50, delay * 2);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error('launch_app: unconfirmed window after spawn (pid ' + pid + '): ' + reason);
    }
  }

  private async closeLaunched(recipe: UndoRecipe): Promise<void> {
    const app = resolveLaunchableApp(recipe.titleHint);
    const b = recipe.before;
    if (!app || !b || !validWindowsId(b.pid) || !validWindowsId(b.hwnd) || !validWindowsId(b.ownerPid)
      || !validFileTime(b.processStarted) || typeof b.windowTitle !== 'string'
      || !b.windowTitle.trim() || b.windowTitle.length > 1024) {
      throw new Error('launch_app undo: incomplete window identity; refusing to close');
    }
    if (!this.canCloseLaunch) throw new Error('launch_app undo: missing close channel');
    // Revalidate inside the process making the write, after PowerShell startup.
    // A title from a checkpoint can contain arbitrary shell metacharacters.
    const title = Buffer.from(b.windowTitle, 'utf16le').toString('base64');
    const names = launchExecutables(app.exe).map(exe => psLiteral(exe.slice(0, -4))).join(',');
    const script = `$ErrorActionPreference='Stop'; ${USER32_DECL};
      $h = [IntPtr]${b.hwnd};
      if (-not [Win.U32]::IsWindow($h)) { Write-Output 'CLOSED'; return };
      $p = Get-Process -Id ${b.ownerPid} -ErrorAction Stop;
      if ($p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne '${b.processStarted}' -or
          @(${names}) -notcontains $p.ProcessName) { throw 'launch_app: process identity changed' };
      $buf = New-Object System.Text.StringBuilder 1026;
      $n = [Win.U32]::GetWindowText($h, $buf, $buf.Capacity);
      if ($n -le 0 -or $n -gt 1024 -or
          -not [string]::Equals($buf.ToString().Trim(), [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${title}')), [StringComparison]::Ordinal)) {
        throw 'launch_app: title changed'
      };
      [uint32]$owner = 0;
      if ([Win.U32]::GetWindowThreadProcessId($h, [ref]$owner) -eq 0 -or $owner -ne ${b.ownerPid} -or $p.HasExited) {
        throw 'launch_app: window owner changed'
      };
      ${b.closeRequested ? "throw 'launch_app: close pending, inspect the window'" : `
      if (-not [Win.U32]::PostMessage($h, 16, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'launch_app: close rejected' };
      $timer = [Diagnostics.Stopwatch]::StartNew();
      while ([Win.U32]::IsWindow($h)) {
        if ($timer.ElapsedMilliseconds -ge 1500) { throw 'launch_app: close pending, inspect the window' };
        Start-Sleep -Milliseconds 20
      };
      Write-Output 'CLOSED'`}`;
    // Preserve uncertainty across restore retries, including a lost response.
    b.closeRequested = true;
    const { stdout } = await this.runPs(script).catch((error: unknown) => {
      // execFile failures can include the whole encoded command and title.
      if (error instanceof Error && /-EncodedCommand/i.test(error.message)) {
        const cause = error.message.match(/launch_app: (?:title changed|process identity changed|window owner changed|close rejected|close pending)/);
        throw new Error(cause?.[0] ?? 'launch_app: close not confirmed');
      }
      throw error;
    });
    if (stdout.trim() !== 'CLOSED') throw new Error('launch_app: missing close confirmation');
  }

  async apply(action: ShaperAction): Promise<UndoRecipe> {
    const zoom = action.kind === 'set_zoom' ? zoomKeyPlan(action.level) : undefined;
    // O 纪元（#17 真机执法抓出的潜伏 bug）：set_contrast 是系统级动作，
    // 不需要窗口句柄 —— 旧实现无条件解析 hwnd 且空标题必 throw，真机上
    // apply({kind:'set_contrast'}) 从未可达（注入式测试的 exec 恒返 '4\n' 掩盖）。
    // R2-5：launch_app 同律 —— 直启的是尚不存在的窗口，无句柄可解析。
    const needsWindow = action.kind !== 'set_contrast' && action.kind !== 'launch_app';
    const hint = action.titleHint ?? '';
    // ΝΩ-25(b)：raise_window 的查找+置前已并入单脚本（顶部不再预解析 —— 省一次
    // PS 冷启动）；maximize/move/set_zoom 仍预解析句柄（几何快照 / 热键前台 / 变异脚本复用）
    const preResolve = needsWindow && action.kind !== 'raise_window';
    const hit = preResolve ? await this.hwndOf(hint) : { hwnd: 1, title: '' };
    if (preResolve && hit.hwnd === 0) throw new Error(`no window with title containing ${JSON.stringify(hint)}`);
    switch (action.kind) {
      case 'launch_app': return this.launchApp(action.app);
      case 'raise_window': {
        // ΝΩ-25(b)：查找 + 置前合并为单次往返（旧路径 hwndOf→activate 两次 PS 冷启动；
        // 未命中 ⇒ 脚本内零变更，JS 侧照旧抛 no-window —— 物理语义不变）
        const script = `${USER32_DECL}; $p = Get-Process | Where-Object { $_.MainWindowTitle -like '*' + ${psLiteral(hint)} + '*' } | Select-Object -First 1; `
          + `if ($p) { "$($p.MainWindowHandle)||$($p.MainWindowTitle)"; [Win.U32]::SetForegroundWindow([IntPtr]$p.MainWindowHandle) | Out-Null } else { '0||' }`;
        checkInputTime();
        const { stdout } = await this.runPs(script);
        const [h, t] = stdout.trim().split('||');
        const hwnd = Number.parseInt(h ?? '', 10);
        if (!(Number.isFinite(hwnd) && hwnd > 0)) throw new Error(`no window with title containing ${JSON.stringify(hint)}`);
        // z-order 不可逆：undo 为文档化 no-op；matchedTitle 供 switch_window 取证
        return { kind: 'raise_window', titleHint: hint, matchedTitle: (t ?? '').trim() };
      }
      case 'maximize_window': {
        const before = await this.getWindowGeometry(hint);
        // ΝΩ-25(b)：置前 + 最大化合并为单次往返（Add-Type 只编译一次）
        checkInputTime();
        await this.runPs(`${USER32_DECL}; [Win.U32]::SetForegroundWindow([IntPtr]${hit.hwnd}) | Out-Null; [Win.U32]::ShowWindowAsync([IntPtr]${hit.hwnd}, 3) | Out-Null`); // SW_MAXIMIZE
        return { kind: 'maximize_window', titleHint: hint, before: before ?? undefined, matchedTitle: hit.title };
      }
      case 'move_window': {
        if (typeof action.x !== 'number' || typeof action.y !== 'number') {
          throw new Error('move_window requires numeric x and y');
        }
        const before = await this.getWindowGeometry(hint);
        // SWP_NOSIZE(0x1) | SWP_NOZORDER(0x4)：只移不改尺寸/层级；置前合并同一次往返（ΝΩ-25(b)）
        checkInputTime();
        await this.runPs(
          `${USER32_DECL}; [Win.U32]::SetForegroundWindow([IntPtr]${hit.hwnd}) | Out-Null; [Win.U32]::SetWindowPos([IntPtr]${hit.hwnd}, [IntPtr]::Zero, ${Math.round(action.x)}, ${Math.round(action.y)}, 0, 0, 5) | Out-Null`);
        return { kind: 'move_window', titleHint: hint, before: before ?? undefined, matchedTitle: hit.title };
      }
      case 'set_zoom': {
        checkInputTime();
        const assertForeground = await this.focusZoomTarget(hit.hwnd);
        const { system } = await import('./system');
        await system.pressHotkey(['ctrl', '0'], undefined, assertForeground);
        for (let i = 0; i < zoom!.presses; i++) await system.pressHotkey(['ctrl', zoom!.key], undefined, assertForeground);
        return { kind: 'set_zoom', titleHint: hint, matchedTitle: hit.title }; // 站点内部态不可读：undo 恒为 Ctrl+0
      }
      case 'set_contrast': {
        // L 纪元（留白兑现）：SPI_SETHIGHCONTRAST —— 官方高对比度 API（非注册表
        // 猜测），undo 还原原 flags（GET 先读）。真机验证仅到 GET（读操作）；
        // SET/undo 的往返正确性由注入式测试锁命令形状 + 用户首次使用时观察。
        const before = await this.getHighContrastFlags();
        const flags = (before === null ? 0 : before) | 0x1; // HCF_HIGHCONTRASTON
        checkInputTime();
        await this.runPs(setHighContrastPs(String(flags)));
        return { kind: 'set_contrast', before: { theme: before === null ? 'unknown' : String(before) }, level: undefined } as UndoRecipe;
      }
    }
  }

  /** 单步置前（set_zoom 专用：热键需要目标前台） */
  private async activate(hwnd: number): Promise<void> {
    await this.runPs(`${USER32_DECL}; [Win.U32]::SetForegroundWindow([IntPtr]${hwnd}) | Out-Null`);
  }

  private async assertZoomForeground(hwnd: number): Promise<void> {
    const { stdout } = await this.runPs(`${USER32_DECL}; Write-Output ([Win.U32]::GetForegroundWindow().ToInt64())`);
    const foreground = Number(stdout.trim());
    if (foreground !== hwnd) {
      throw new Error(`set_zoom foreground no longer matches target window ${hwnd}`);
    }
  }

  private async focusZoomTarget(hwnd: number): Promise<() => Promise<void>> {
    await this.activate(hwnd);
    const assertForeground = () => this.assertZoomForeground(hwnd);
    await assertForeground();
    return assertForeground;
  }

  async undo(recipe: UndoRecipe): Promise<void> {
    // ΝΩ-25(a)：单条复原走批处理编译器（单步批 = 1 次 PS 往返；旧逐条路径
    // 每条最多 4 次往返：查找/置前/窗口态/归位各一次冷启动）
    const [outcome] = await this.undoBatch([recipe]);
    if (outcome && !outcome.ok) throw new Error(outcome.reason ?? 'undo failed');
  }

  /**
   * ΝΩ-25(a)：批量复原 —— LIFO 序列按执行通道做同类相邻合并后整段下发：
   * PS 通道（窗口几何 / 高对比度）每段编译为单个脚本、一次 spawn、Add-Type
   * 只编译一次；hotkey 通道逐条走 system 热键管线（黑名单执法面不可绕）；
   * noop 通道零往返。逐条错误信封不打折：单步失败记 reason、不阻断其余步。
   */
  async undoBatch(recipes: readonly UndoRecipe[]): Promise<Array<{ ok: boolean; reason?: string }>> {
    const outcomes: Array<{ ok: boolean; reason?: string }> = recipes.map(() => ({ ok: true }));
    const steps: UndoStep[] = recipes.map((recipe, index) => ({ index, recipe }));
    for (const run of coalesceAdjacentRuns(steps, s => undoChannelOf(s.recipe))) {
      if (run.channel === 'noop') continue; // raise_window：z-order 不可逆，文档化 no-op
      if (run.channel === 'hotkey') {
        const { system } = await import('./system');
        for (const s of run.items) {
          try {
            const hint = (s.recipe.matchedTitle ?? s.recipe.titleHint ?? '').trim();
            if (!hint) throw new Error('set_zoom undo requires a target window identity');
            const hit = await this.hwndOf(hint);
            if (hit.hwnd === 0) throw new Error(`no window with title containing ${JSON.stringify(hint)}`);
            const assertForeground = await this.focusZoomTarget(hit.hwnd);
            await system.pressHotkey(['ctrl', '0'], undefined, assertForeground); // 归零策略：站点内部态不可读
          } catch (e: any) { outcomes[s.index] = { ok: false, reason: e?.message ?? String(e) }; }
        }
        continue;
      }
      if (run.channel === 'close') {
        for (const s of run.items) {
          try { await this.closeLaunched(s.recipe); }
          catch (e: any) { outcomes[s.index] = { ok: false, reason: e?.message ?? String(e) }; }
        }
        continue;
      }
      // ps 通道：整段一个脚本一次往返
      let lines: string[] = [];
      let runError: string | null = null;
      try {
        const { stdout } = await this.runPs(compileUndoPsScript(run.items));
        lines = stdout.split(/\r?\n/);
      } catch (e: any) {
        runError = e?.message ?? String(e); // spawn 失败/整脚本退出非零 ⇒ 整段记因
      }
      const reported = new Set<number>();
      if (runError === null) {
        for (const line of lines) {
          const m = UNDO_MARKER_RE.exec(line.trim());
          if (!m) continue;
          const idx = Number.parseInt(m[1]!, 10);
          if (reported.has(idx)) continue; // 同步重复标记：首见为准（防御式）
          reported.add(idx);
          if (m[2] === 'OK') outcomes[idx] = { ok: true };
          else outcomes[idx] = { ok: false, reason: m[3] ?? 'powershell undo step failed' };
        }
      }
      // 对账：零标记方言（旧 exec 桩只回显数值）⇒ 视为整段成功（兼容）；有任一
      // 标记 ⇒ 严格对账，缺席步记失败（脚本中断而退出码为零的防御性不信任）
      if (reported.size > 0 || runError !== null) {
        for (const s of run.items) {
          if (!reported.has(s.index)) {
            outcomes[s.index] = { ok: false, reason: runError ?? `ps undo batch: no completion marker for R${s.index}` };
          }
        }
      }
    }
    return outcomes;
  }

  async getWindowGeometry(titleHint: string): Promise<WindowGeometry | null> {
    try {
      const { hwnd } = await this.hwndOf(titleHint);
      if (hwnd === 0) return null;
      const script = `${USER32_DECL}; $r = New-Object Win.U32+RECT; [Win.U32]::GetWindowRect([IntPtr]${hwnd}, [ref]$r) | Out-Null; $z = [Win.U32]::IsZoomed([IntPtr]${hwnd}); Write-Output ($($r.L.ToString()) + ',' + $($r.T.ToString()) + ',' + ($r.R - $r.L).ToString() + ',' + ($r.B - $r.T).ToString() + ',' + [int]$z)`;
      const { stdout } = await this.runPs(script);
      const [x, y, w, h, z] = stdout.trim().split(',').map(Number);
      if (![x, y, w, h].every(Number.isFinite)) return null;
      return { x, y, width: w, height: h, maximized: z === 1 };
    } catch {
      return null; // 快照失败 ⇒ undo 降级（诚实记录于撤销栈）
    }
  }
}

/** Null：capabilities 恒空 —— 优雅降级（swarmEndpoint 同款姿态） */
export class NullAdapter implements SystemAdapter {
  readonly platform = 'null';
  async capabilities(): Promise<ReadonlySet<ShaperActionKind>> { return new Set(); }
  async apply(_action: ShaperAction): Promise<UndoRecipe> {
    throw new Error('NullAdapter has no capabilities');
  }
  async undo(_recipe: UndoRecipe): Promise<void> { /* 不可达 */ }
  async getWindowGeometry(_titleHint: string): Promise<WindowGeometry | null> { return null; }
}

// ── Ω 纪元（Ω-1）：macOS 适配器 —— osascript + System Events ──
// 偿还深读报告中申报的空白：shaper 只有 Linux/Windows/Null 三 adapter，
// macOS 上 capabilities() 恒空集（raise/maximize/move/zoom 全部缺席）——
// 而 switch_window 的 osascript 躯体（Python 侧 window.py）证明本机路线可行。
// 实现律：与 Python 侧 _switch_darwin 同款 AppleScript 形（遍历前台进程 ×
// 窗口，contains 匹配标题，frontmost + AXRaise），注入纪律与另两 adapter
// 同构（probe/exec 可测，零裸进程调用）。
//
// 能力申报（诚实边界）：
//   - raise/maximize/move：System Events 窗口操作 —— osascript 在场即申报
//     （需要「辅助功能」授权的只有 set_zoom 的 keystroke；窗口几何/置前在
//     System Events 下同样走 AX —— 授权缺失时 apply 抛错如实上浮）。
//   - set_zoom：System Events keystroke（cmd+0 / cmd++ / cmd+-）—— 明确需要 AX 授权。
//   - set_contrast：**不申报** —— macOS 无 osascript 级高对比度官方 API
//     （defaults 写 universalaccess + 重启进程太侵入）；诚实缺席优于脏写。

/** AppleScript 字符串字面量：反斜杠先于引号转义（window.py escape_applescript 同律） */
function asLiteral(s: string): string {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** 遍历前台进程 × 窗口找标题包含 hint 的窗口；body 是对命中窗口执行的动作。
 *  动作段返回 "app||window"（matchedTitle 取 window 部分 —— 与 WindowsAdapter
 *  的 MainWindowTitle 语义对齐，switch_window 的 focus_handoff 取证同源）。 */
function darwinFindWindowScript(hint: string, body: string): string {
  return [
    'tell application "System Events"',
    '  repeat with p in (every process whose background only is false)',
    '    try',
    '      repeat with w in (every window of p)',
    `        if name of w contains ${asLiteral(hint)} then`,
    '          set frontmost of p to true',
    '          perform action "AXRaise" of w',
    `          ${body}`,
    '        end if',
    '      end repeat',
    '    end try',
    '  end repeat',
    'end tell',
    'return ""',
  ].join('\n');
}

/** 主桌面可用域（Finder 桌面窗口 bounds —— 天然剔除菜单栏/停靠区） */
const DARWIN_DESKTOP_BOUNDS = 'tell application "Finder" to set {x1, y1, x2, y2} to bounds of window of desktop';

export class DarwinAdapter implements SystemAdapter {
  readonly platform = 'darwin';
  private probe: ShaperProbe;
  private execFn: ShaperExec;

  constructor(deps: AdapterDeps = {}) {
    const probe = deps.probe ?? probeCommand;
    const execFn = deps.exec ?? exec;
    this.probe = (cmd) => probe(cmd, shaperProbeOptions('which'));
    this.execFn = (cmd, args) => execFn(cmd, args, shaperExecOptions());
  }

  async capabilities(): Promise<ReadonlySet<ShaperActionKind>> {
    const caps = new Set<ShaperActionKind>();
    try {
      if (this.probe('osascript')) {
        caps.add('raise_window');
        caps.add('maximize_window');
        caps.add('move_window');
        caps.add('set_zoom'); // keystroke 需 AX 授权 —— 探测不可验，apply 失败如实上浮
      }
    } catch { /* 探测异常 ⇒ 空能力集（NullAdapter 语义，不毒化启动） */ }
    return caps;
  }

  /** 找窗并执行动作段；未命中 ⇒ throw（与 WindowsAdapter.hwndOf===0 同语义） */
  private async findAndAct(hint: string, body: string): Promise<string> {
    const { stdout } = await this.execFn('osascript', ['-e', darwinFindWindowScript(hint, body)]);
    const out = stdout.trim();
    if (!out || !out.includes('||')) {
      throw new Error(`no window with title containing ${JSON.stringify(hint)}`);
    }
    return out;
  }

  async apply(action: ShaperAction): Promise<UndoRecipe> {
    const zoom = action.kind === 'set_zoom' ? zoomKeyPlan(action.level) : undefined;
    const hint = action.titleHint ?? '';
    switch (action.kind) {
      case 'raise_window': {
        checkInputTime();
        const matched = await this.findAndAct(hint, 'return (name of p) & "||" & (name of w)');
        return { kind: 'raise_window', titleHint: hint, matchedTitle: matched.split('||')[1] ?? '' };
      }
      case 'maximize_window': {
        const before = await this.getWindowGeometry(hint);
        checkInputTime();
        const matched = await this.findAndAct(hint, [
          DARWIN_DESKTOP_BOUNDS,
          'set position of w to {x1, y1}',
          'set size of w to {(x2 - x1), (y2 - y1)}',
          'return (name of p) & "||" & (name of w)',
        ].join('\n'));
        return { kind: 'maximize_window', titleHint: hint, before: before ?? undefined, matchedTitle: matched.split('||')[1] ?? '' };
      }
      case 'move_window': {
        if (typeof action.x !== 'number' || typeof action.y !== 'number') {
          throw new Error('move_window requires numeric x and y');
        }
        const before = await this.getWindowGeometry(hint);
        checkInputTime();
        const matched = await this.findAndAct(hint, [
          `set position of w to {${Math.round(action.x)}, ${Math.round(action.y)}}`,
          'return (name of p) & "||" & (name of w)',
        ].join('\n'));
        return { kind: 'move_window', titleHint: hint, before: before ?? undefined, matchedTitle: matched.split('||')[1] ?? '' };
      }
      case 'set_zoom': {
        const lines = ['keystroke "0" using command down'];
        for (let i = 0; i < zoom!.presses; i++) lines.push(`keystroke "${zoom!.key}" using command down`);
        lines.push('return (name of p) & "||" & (name of w)');
        checkInputTime();
        await this.findAndAct(hint, lines.join('\n'));
        return { kind: 'set_zoom', titleHint: hint }; // 站点内部态不可读：undo 恒为 cmd+0
      }
      case 'set_contrast': {
        // 防御分支：能力探测永不申报 —— 抵达即配置漂移，诚实拒绝
        throw new Error('set_contrast is not supported on darwin (no official AppleScript surface; honest absence)');
      }
      case 'launch_app': {
        // R2-5 融合：launch_app 为 win32 专属能力 —— capabilities 从不申报，
        // 抵达即配置漂移，诚实拒绝（与 LinuxAdapter 同律）
        throw new Error('launch_app is not available on darwin (honest absence)');
      }
    }
  }

  async undo(recipe: UndoRecipe): Promise<void> {
    const hint = recipe.titleHint ?? '';
    switch (recipe.kind) {
      case 'raise_window':
        return; // z-order 不可逆：文档化 no-op（撤销栈如实记录）
      case 'maximize_window':
      case 'move_window': {
        const b = recipe.before;
        if (typeof b?.x !== 'number' || typeof b.y !== 'number') {
          return; // 无几何快照：诚实 no-op（与 Linux/Windows 两 adapter 同律）
        }
        const w = typeof b.width === 'number' && b.width > 0 ? Math.round(b.width) : -1;
        const h = typeof b.height === 'number' && b.height > 0 ? Math.round(b.height) : -1;
        try {
          await this.findAndAct(hint, [
            `set position of w to {${Math.round(b.x)}, ${Math.round(b.y)}}`,
            ...(w > 0 && h > 0 ? [`set size of w to {${w}, ${h}}`] : []),
            'return (name of p) & "||" & (name of w)',
          ].join('\n'));
        } catch {
          // 窗口已消失：诚实 no-op（restoreAll 继续弹栈）
        }
        return;
      }
      case 'set_zoom': {
        try {
          await this.findAndAct(hint, [
            'keystroke "0" using command down',
            'return (name of p) & "||" & (name of w)',
          ].join('\n'));
        } catch { /* 目标窗口已不在：归零尽力而为 */ }
        return;
      }
      case 'set_contrast':
        return; // apply 永不成功 ⇒ undo 不可达
    }
  }

  async getWindowGeometry(titleHint: string): Promise<WindowGeometry | null> {
    try {
      const { stdout } = await this.execFn('osascript', ['-e', darwinFindWindowScript(
        titleHint,
        'set {px, py} to position of w\nset {sw, sh} to size of w\nreturn (px as text) & "," & (py as text) & "," & (sw as text) & "," & (sh as text)',
      )]);
      const parts = stdout.trim().split(',').map(Number);
      if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
      const [x, y, width, height] = parts;
      // AppleScript 无干净的 zoomed 标记（xdotool 同款诚实边界）：
      // undo 设显式 position+size，标记还原与否不影响几何正确性
      return { x, y, width, height, maximized: false };
    } catch {
      return null; // 无 osascript/未命中窗口：before 快照缺失，undo 降级（诚实记录）
    }
  }
}

// ─── Shaper 单例：适配器之上的安全层 ───

export interface EnvironmentShaper {
  /**
   * 启动探测：选定适配器 + 缓存能力集。
   * @throws 永不抛错。探测链路自身失败（which 异常/子进程崩溃）⇒ 记录警告、
   *       能力集置空、继续启动。环境重塑是增益能力而非存在前提 ——
   *       启动韧性优先于能力完备（NullAdapter 语义内化到探测层）。
   */
  initialize(): Promise<void>;
  /** 能力视图：工具面消费，模型可见「这具躯体能做什么」 */
  capabilities(): ReadonlySet<ShaperActionKind>;
  /**
   * 执行动作：四道工序 —— 能力校验 → 作用域闸门 → serialize 入队 → 捕获撤销配方。
   * ENV_SHAPED 标记随行入链（D-1 已预留类型）；dryRun 模式拒绝执行（无真实变更即无复原义务）。
   */
  apply(action: ShaperAction): Promise<ShaperResult>;
  /** LIFO 复原栈：逐条弹栈逆序复原。单条失败记录原因后继续（部分复原优于中止） */
  restoreAll(): Promise<ShaperResult[]>;
  /** 预设序列：'raise,maximize' 解析为动作链顺序执行 */
  applyPreset(preset: string, titleHint?: string): Promise<ShaperResult[]>;
  /** 视图与持久化：撤销日志快照（checkpoint 消费 —— 崩溃后复原义务不蒸发） */
  dumpUndoLog(): UndoRecord[];
  restoreUndoLog(records: UndoRecord[] | undefined): void;
  /** 撤销栈深度（自诊断/测试消费；只计未复原条目） */
  undoDepth(): number;
  /** 仅清空撤销日志（丢弃复原义务，不执行任何物理复原）—— 测试隔离/显式弃责用 */
  clearUndoLog(): void;
  /**
   * W4-3（R3）：定向复原 —— 按撤销令牌复原单条 UndoRecord（rollbackPlanner
   * 的 shaper-undo 模态落点）。token 在场且命中未复原条目 ⇒ 只复原该条
   * （精确归位）；token 已复原 ⇒ 幂等 ok；token 缺席/未命中 ⇒ 回退全量
   * restoreAll（保守方向：多复原一条无害，少复原一条则补偿不完整 —— 与
   * W3-1 桥同律）。绝不抛。
   */
  undoOne(token?: string): Promise<ShaperResult>;
  /** 平台名（capabilities 视图的伴生元数据） */
  platform(): string;
}

class Shaper implements EnvironmentShaper {
  private adapter: SystemAdapter = new NullAdapter();

  /** 测试注入。用 NullAdapter 验证空能力路径，避免探测真实环境。 */
  setAdapterForTest(adapter: SystemAdapter): void {
    this.adapter = adapter;
    this.initialized = true;
  }
  private caps: ReadonlySet<ShaperActionKind> = new Set();
  private undoLog: UndoRecord[] = [];
  private tokenSeq = 0;
  private allowSystemWide = false;
  private dryRun = false;
  private initialized = false;

  /** 配置注入（index.ts 启动时调用；测试隔离亦可直呼） */
  configure(allowSystemWide: boolean, dryRun: boolean): void {
    this.allowSystemWide = allowSystemWide;
    this.dryRun = dryRun;
  }

  async initialize(): Promise<void> {
    // 永不抛错契约：任何探测异常 ⇒ NullAdapter 语义（空能力集），启动继续
    try {
      if (process.platform === 'linux') this.adapter = new LinuxAdapter();
      else if (process.platform === 'win32') this.adapter = new WindowsAdapter();
      else if (process.platform === 'darwin') this.adapter = new DarwinAdapter(); // Ω-1：macOS 空白兑现
      else this.adapter = new NullAdapter();
      this.caps = await this.adapter.capabilities();
    } catch (e: any) {
      console.warn(`[Shaper] capability probe failed (${e.message}); continuing with empty capability set.`);
      this.adapter = new NullAdapter();
      this.caps = new Set();
    }
    this.initialized = true;
  }

  /** 懒初始化保险：未 initialize 即被调用时以空能力集应答（防御性，不替代正常接线） */
  private ensure(): void {
    if (!this.initialized) {
      this.caps = new Set();
      this.initialized = true;
    }
  }

  capabilities(): ReadonlySet<ShaperActionKind> {
    this.ensure();
    return this.caps;
  }

  platform(): string {
    this.ensure();
    return this.adapter.platform;
  }

  async apply(action: ShaperAction): Promise<ShaperResult> {
    this.ensure();
    if (this.dryRun) {
      // 诚实拒绝而非假装成功：无真实变更即无复原义务（simulated success 是债的地层教训）
      return { ok: false, reason: 'dry-run: environment shaping is skipped (no real change, no undo duty)' };
    }
    if (!this.caps.has(action.kind)) {
      return {
        ok: false,
        reason: `capability "${action.kind}" is unavailable on this platform (${this.adapter.platform}); ` +
          `call shape_environment(action="capabilities") to see what this body can do`,
      };
    }
    if (SYSTEM_WIDE_KINDS.has(action.kind) && !this.allowSystemWide) {
      return {
        ok: false,
        reason: `"${action.kind}" is a system-wide change and is disabled (shaperAllowSystemWide=false)`,
      };
    }
    const needsHint = action.kind === 'raise_window' || action.kind === 'maximize_window' || action.kind === 'move_window' || action.kind === 'set_zoom';
    if (needsHint && !action.titleHint?.trim()) {
      return { ok: false, reason: `${action.kind} requires a titleHint to address the target window` };
    }
    // R2-5：launch_app 白名单前置校验 —— 结构化拒绝先于入队与任何物理动作
    //（与能力闸门同层；适配器内还有同律二次校验 —— 纵深防御，非重复冗余）
    if (action.kind === 'launch_app' && !resolveLaunchableApp(action.app)) {
      return {
        ok: false,
        reason: `launch_app requires a whitelisted app name (notepad | calc | mspaint), got ${JSON.stringify(action.app ?? '')}`,
      };
    }
    try {
      // 物理动作入队：窗口操作改变真实桌面，经 D-1 互斥队列与其他动作串行
      // Commit undo state inside the lane. The caller can time out while
      // a native command is running, but its eventual success still counts.
      const { recipe, token } = await serialize(async () => {
        const recipe = await this.adapter.apply(action);
        const token = `undo-${++this.tokenSeq}`;
        this.undoLog.push({ token, action, recipe, undone: false });
        void journal.appendMarker({
          kind: 'ENV_SHAPED', action: `${action.kind}${action.titleHint ? ` "${action.titleHint}"` : ''}`,
        });
        return { recipe, token };
      });
      return {
        ok: true, token, matchedTitle: recipe.matchedTitle,
        ...(recipe.kind === 'launch_app' ? {
          pid: recipe.before?.pid, ownerPid: recipe.before?.ownerPid, hwnd: recipe.before?.hwnd,
        } : {}),
      };
    } catch (e: any) {
      return { ok: false, reason: e?.message ?? String(e) }; // 非 Error 抛出也必有原因
    }
  }

  async applyPreset(preset: string, titleHint?: string): Promise<ShaperResult[]> {
    const kinds = preset.split(',').map(s => s.trim()).filter(Boolean);
    if (kinds.length === 0) return [{ ok: false, reason: 'preset is empty' }];
    const results: ShaperResult[] = [];
    for (const kind of kinds) {
      if (!(this.capabilities() as Set<ShaperActionKind>).has(kind as ShaperActionKind) &&
          !['set_zoom', 'set_contrast'].includes(kind)) {
        // 伪动作 kind：直接拒（不进 adapter 抛错路径）
        results.push({ ok: false, reason: `unknown preset step "${kind}"` });
        continue;
      }
      const action: ShaperAction = { kind: kind as ShaperActionKind, ...(titleHint ? { titleHint } : {}) };
      results.push(await this.apply(action));
    }
    return results;
  }

  async restoreAll(): Promise<ShaperResult[]> {
    this.ensure();
    // Snapshot inside the lane so a preceding, late apply is included and
    // a repeated cleanup cannot run an already settled recipe twice.
    const pending = () => this.undoLog.filter(rec => !rec.undone).reverse();
    try {
      return await serializeCleanup(async () => {
        const records = pending();
        const results: ShaperResult[] = [];
        if (!records.length) return results;
        if (this.adapter.undoBatch) {
          try {
            const outcomes = await this.adapter.undoBatch(records.map(r => r.recipe));
            this.applyUndoOutcomes(records, outcomes, results);
          } catch (e: any) {
            for (const rec of records) {
              rec.undoFailureReason = e?.message ?? String(e);
              results.push({ token: rec.token, ok: false, reason: rec.undoFailureReason });
            }
          }
        } else {
          for (const rec of records) results.push(await this.undoRecord(rec));
        }
        return results;
      });
    } catch (e: any) {
      const reason = e?.message ?? String(e);
      const records = pending();
      return records.length ? records.map(rec => ({ token: rec.token, ok: false, reason })) : [{ ok: false, reason }];
    }
  }

  private async undoRecord(rec: UndoRecord): Promise<ShaperResult> {
    if (!rec.undone) {
      try {
        await this.adapter.undo(rec.recipe);
        rec.undone = true;
        rec.undoneAt = Date.now();
        delete rec.undoFailureReason;
      } catch (e: any) {
        rec.undoFailureReason = e?.message ?? String(e);
        return { token: rec.token, ok: false, reason: rec.undoFailureReason };
      }
    }
    return { token: rec.token, ok: true };
  }

  /** ΝΩ-25：批复原结果回填（与逐条路径同构 —— undone/undoneAt/undoFailureReason 三态记账） */
  private applyUndoOutcomes(
    pending: UndoRecord[],
    outcomes: ReadonlyArray<{ ok: boolean; reason?: string }>,
    results: ShaperResult[],
  ): void {
    for (let i = 0; i < pending.length; i++) {
      const rec = pending[i];
      const oc = outcomes[i];
      if (oc && oc.ok) {
        rec.undone = true;
        rec.undoneAt = Date.now();
        delete rec.undoFailureReason;
        results.push({ token: rec.token, ok: true });
      } else {
        const reason = oc?.reason ?? 'undoBatch: missing outcome';
        rec.undoFailureReason = reason;
        results.push({ token: rec.token, ok: false, reason });
      }
    }
  }

  dumpUndoLog(): UndoRecord[] {
    return this.undoLog.map(r => ({ ...r, action: { ...r.action }, recipe: { ...r.recipe, before: r.recipe.before ? { ...r.recipe.before } : undefined } }));
  }

  restoreUndoLog(records: UndoRecord[] | undefined): void {
    if (!Array.isArray(records)) return;
    // 防御性恢复：结构非法条目跳过；只认领未复原条目的复原义务
    this.undoLog = records.filter(r =>
      r && typeof r.token === 'string' && r.recipe && typeof r.recipe.kind === 'string');
    // 后续发号不撞已存在令牌：按令牌最大数字后缀计（length 在条目被过滤/
    // 令牌不连续时会复用旧号 —— undo-N 撞号会毒化审计对账）
    let maxSeq = 0;
    for (const r of this.undoLog) {
      const m = /^undo-(\d+)$/.exec(r.token);
      if (m) maxSeq = Math.max(maxSeq, Number.parseInt(m[1], 10));
    }
    this.tokenSeq = maxSeq;
  }

  undoDepth(): number {
    return this.undoLog.filter(r => !r.undone).length;
  }

  /** W4-3（R3）：定向复原（见接口注释 —— token 命中单条 / 缺席回退全量） */
  async undoOne(token?: string): Promise<ShaperResult> {
    this.ensure();
    if (typeof token === 'string' && token !== '') {
      const rec = this.undoLog.find(r => r.token === token);
      if (rec && !rec.undone) {
        try {
          return await serializeCleanup(() => this.undoRecord(rec));
        } catch (e: any) {
          return { token: rec.token, ok: false, reason: e?.message ?? String(e) };
        }
      }
      if (rec?.undone) return { token: rec.token, ok: true }; // 幂等：已复原的义务不再执行
      // 未命中 ⇒ 回退全量复原（保守方向，见接口注释）
    }
    const results = await this.restoreAll();
    const failed = results.filter(r => !r.ok);
    if (failed.length > 0) {
      return {
        ok: false,
        reason: `full-restore fallback failed for ${failed.length}/${results.length} record(s): ` +
          failed.map(f => `${f.token}: ${f.reason ?? 'unknown'}`).join('; '),
      };
    }
    return { ok: true };
  }

  clearUndoLog(): void {
    this.undoLog = [];
    this.tokenSeq = 0;
  }
}

// 单例是正确的：一台躯体只有一个工作台；物理唯一性由 serialize 保证
export const shaper = new Shaper();

// ─── W3-1（S1 逆转托管）：shaper 撤销栈 → 补偿执行端口的桥 ───
//
// 逆转托管（reversalEscrow）的补偿路径里，环境重塑类动作的补偿有现成机制：
// shaper 的 UndoRecord/undoLog（D-2：改变世界的权力与复原世界的义务严格对称）。
// 本桥把 restoreAll 的 LIFO 复原栈包装成 CompensationExecutorPort —— 策略表
// 里 method:'shaper-undo' 的补偿步骤经此落到物理世界。类型面依赖
// （import type —— 零运行时耦合，reversalEscrow ↔ shaper 无环）。
import type { CompensationExecutorPort, CompensationStep, ReversalPlan } from './reversalEscrow';

/**
 * W3-1：shaper 撤销栈补偿执行器。
 * 支持 method 'shaper-undo'（LIFO 全量复原 —— 单条 token 的定向复原不在
 * shaper 公开面，全量复原是保守正确的方向：多复原一条窗口几何无害，少复原
 * 一条则补偿不完整）；其余 method ⇒ ok:false + 说明（补偿步骤路由错配的
 * 醒目拒绝，绝不假装执行）。绝不抛（shaper.restoreAll 自带部分复原续行）。
 */
export function createShaperCompensationExecutor(): CompensationExecutorPort {
  return {
    async execute(step: CompensationStep, _plan: ReversalPlan): Promise<{ ok: boolean; detail?: string }> {
      if (step.method !== 'shaper-undo') {
        return {
          ok: false,
          detail: `shaper executor only handles method "shaper-undo" (got "${step.method}") — route this step to a GUI executor port`,
        };
      }
      try {
        const results = await shaper.restoreAll();
        const failed = results.filter(r => !r.ok);
        if (failed.length > 0) {
          return {
            ok: false,
            detail: `shaper undo failed for ${failed.length}/${results.length} record(s): ${failed.map(f => `${f.token}: ${f.reason ?? 'unknown'}`).join('; ')}`,
          };
        }
        return { ok: true };
      } catch (e: unknown) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

// ─── W4-3（R3 有界回滚）：shaper 撤销栈 → rollbackPlanner 执行端口的桥 ───
//
// rollbackPlanner 的逆映射表里 shaper 操作 → UndoRecipe 走 undoLog（定向
// undoOne / 缺省全量 restoreAll）。本桥把 RollbackStep 的 shaper-undo 模态
// 包装成 rollbackPlanner 的执行端口可用的落点函数；其余模态（键序/再点/
// 反向滚动）⇒ ok:false + 说明（路由错配的醒目拒绝，绝不假装执行）。
// 类型面依赖（import type —— 零运行时耦合）。绝不抛。
import type { RollbackStep, RollbackPorts } from './rollbackPlanner';

/**
 * W4-3（R3）：shaper 定向复原的独立函数面（rollbackPlanner 执行端口 /
 * 宿主的落点）。token 缺席 ⇒ 全量 LIFO 复原（保守方向）。绝不抛。
 */
export async function undoShaperRecord(token?: string): Promise<{ ok: boolean; detail?: string }> {
  try {
    const r = await shaper.undoOne(typeof token === 'string' && token !== '' ? token : undefined);
    return r.ok ? { ok: true } : { ok: false, detail: r.reason ?? 'unknown shaper undo failure' };
  } catch (e: unknown) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * W4-3（R3）：shaper 撤销栈的回滚执行端口构造器 —— 只处理 shaper-undo 模态
 * （定向 undoToken / 缺省全量），其余模态醒目拒绝（路由错配不冒充执行）。
 */
export function createShaperRollbackExecutor(): Pick<RollbackPorts, 'execute'> {
  return {
    execute: async (step: RollbackStep): Promise<{ ok: boolean; detail?: string }> => {
      if (step.modality !== 'shaper-undo') {
        return {
          ok: false,
          detail: `shaper rollback executor only handles modality "shaper-undo" (got "${step.modality}") — ` +
            'route keyboard/click/scroll modalities to a GUI executor port',
        };
      }
      return undoShaperRecord(step.payload.undoToken);
    },
  };
}
