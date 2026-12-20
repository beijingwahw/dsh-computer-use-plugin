// src/physicalBackend.ts
// D-1 工具层的物理躯体：懒启动 D-5 Python 微服务并暴露 throw 语义的同步包装。
//
// 为什么存在：批次 E 移除了 nut-js / screenshot-desktop / sharp / tesseract.js
// 四个原生依赖，但 D-1 工具层（模型实际调用的 20+ 工具）从未接线到 D-5 ——
// 真机安装里 take_screenshot / click_mouse 全部抛「removed (batch-E)」。
// 本模块把 system.ts 的系统调用面整体路由到微服务：
//   - 截图：服务端叠加(SoM) + 缩放 + 编码 + 指纹(dhash/phash) + 变化门控
//   - 键鼠：click / type(SendInput) / scroll / hotkey / drag
//   - 感知：cursor / displays / 帧统计(物理规则) / 帧行亮度 / 帧差分
//
// 生命周期：懒启动（首个调用触发）；密钥与 mmap 目录用稳定路径
// （~/.dsh/physical.key / ~/.dsh/shots）—— 插件重载后可「收养」仍存活的服务
// （同一密钥 ⇒ HMAC 令牌互通），避免端口占用导致的启动失败。
//
// ── 融合纪（本地 Ψ/Φ/Σ 线 × 远程 ΝΩ/ΤΕΛ/W4-5 线）──
// 本地强项全保留：Ψ-2 起搏器 live() 通道（transport 死亡自愈）、A7 停止纪元、
// A2 收尸律、M5-2 测试隔离、Ω-6 数值版本比较、Ψ-1/Φ-3/Σ/感-4 服务端门面。
// 远程强项全吸收：ΝΩ-25 结构化错误 kind + 并行探活、ΑΩ-R27 端口单源、
// W6-2 卫星分区（internal/surface）、Σ-5 display / W4-5 surface 透传、
// ΤΕΛ-5 signal 断流、R2-3 getActiveWindow、W4-5 设备清单。
// 融合要点：全部端点经 live() 起搏器通道（远程端点获得自愈能力）；live()
// 出口换 unwrapK（kind 透传），catch 保留结构化 kind（否则 ΝΩ-25 缺席判定
// 被 internal_error 抹消）。中止安全律：signal 中止 → httpClient 归类
// CLIENT_TIMEOUT（非 transport_error）⇒ 起搏器永不重放被中止的动作。
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizePointerModifiers, type PointerModifier } from './pointerModifiers.js';
import {
  PhysicalServiceManager,
  createPhysicalExecution,
  type PhysicalExecutionAdapter,
  type PhysicalExecutionAdapterImpl,
  type HealthInfo,
  type ScreenshotResult,
  type ActiveWindowResult,
  type ListWindowsResult,
  type ExpectedScreenGeometry,
  type InputHoldResult,
  type ReleaseHoldResult,
  type ReleaseAllHoldsResult,
  type ActiveInputHold,
  type InputHoldAuditEntry,
  type TypeResult,
  type RuntimeProfile,
  normalizeRuntimeProfile,
} from './physicalExecution/index.js';
import type { TabIdentityElement } from './physicalExecution/tabIdentity.js';
import { pacemaker, resetPacemaker } from './pacemaker.js';
import { observationSignal } from './taskDeadline.js';
import { checkInputTime, isPhysicalInput } from './ioMutex.js';
// ΑΩ-R27 端口策略单源：BASE/SPAN 不再本地铸造 —— 与 serviceManager 的缺省
// 端口同源（完整策略对照表与「为何双策略并存」见 serviceManager.ts 文件头）。
// 本模块走「扫描 + 同密钥收养」策略（稳定密钥 ⇒ 重载后可收养旧服务），
// manager 走「单端口如实快报」策略（每回合随机密钥 ⇒ 收养永不可能成立）。
// 直引子模块与 contracts.js/shmReader.js 先例同律（常量非器官表面，不经 barrel）。
import {
  PHYSICAL_TCP_BASE_PORT as BASE_PORT,
  PHYSICAL_TCP_PORT_SPAN as PORT_SPAN,
} from './physicalExecution/serviceManager.js';

/** 稳定密钥路径 —— 与 Python 端默认值一致（收养已存活服务的前提） */
export function defaultKeyPath(): string {
  return process.env.DSH_PHYSICAL_KEY_PATH ?? join(homedir(), '.dsh', 'physical.key');
}

export function defaultMmapDir(): string {
  return process.env.DSH_PHYSICAL_MMAP_DIR ?? join(homedir(), '.dsh', 'shots');
}

// 端口扫描范围 8421..8428：常量已单源化至 serviceManager.ts（ΑΩ-R27）——
// 本文件经顶部 import 以 BASE_PORT / PORT_SPAN 别名消费，勿在此重新铸造数字。

export interface ProcessedCapture {
  exactFrameId?: string;
  capturePhases?: ScreenshotResult['capture_phases'];
  coordinateMap?: ScreenshotResult['coordinate_map'];
  clickFrame?: string;
  /** 最终图像（叠加层已烧入）—— unchanged 时为 null */
  buffer: Buffer | null;
  width: number;
  height: number;
  /** 干净帧指纹（服务端计算） */
  dhash: string | null;
  phash: string | null;
  regionDhash: string | null;
  unchanged: boolean;
  /** 帧环 id（keepFrame 时）—— frame_stats/frame_diff 引用锚 */
  frameId: number | null;
  transport: string;
  /** Y-1/Y-2：显著度图（服务端熵引擎） */
  salience: import('./physicalExecution/contracts.js').SalienceMap | null;
  /**
   * Σ-5 多屏感知：实际捕获的显示器索引。null = 主屏缺省（未请求 display，
   * 或非 Windows 平台诚实降级 —— 此时服务端响应附 note）。仅 opts.display
   * 在场时由服务端回填。
   */
  display?: number | null;
  /**
   * W4-5 移动 Surface：实际捕获的 surface id（'host:<i>' / 'android:<serial>'）。
   * null = 未请求 surface（主机主屏现状）。仅 opts.surface 在场时由服务端回填
   * （兼容铁律：缺省调用不引入新键）。
   */
  surface?: string | null;
  /**
   * R32（任务栏自动隐藏方差收口）：主屏缺省捕获捎带的任务栏地真。null = 非
   * 病态或通道缺席（服务端仅病态才附键 —— 兼容铁律 + token 经济）。
   */
  taskbar?: import('./physicalExecution/contracts.js').TaskbarInfo | null;
}

export interface OverlayBox {
  x: number; y: number; width: number; height: number;
  label?: string;
}

export interface CaptureOptions {
  format?: 'png' | 'jpeg';
  quality?: number;
  /** 归一化 region（zoom_inspect 用） */
  region?: { x: number; y: number; width: number; height: number };
  /** SoM 叠加层：网格分割数 */
  gridDivisions?: number;
  gridLabels?: boolean;
  /** Y-1：服务端熵引擎自动中央凹 —— 热点区内网格 2x 加密 */
  autoFoveate?: boolean;
  /** 准星（全屏归一化） */
  crosshair?: { x: number; y: number };
  /** 元素框（全屏归一化） */
  boxes?: OverlayBox[];
  /** 编码前最大宽度 */
  maxWidth?: number;
  /** 叠加前放大倍数（zoom 用） */
  upscale?: number;
  wantHashes?: boolean;
  wantRegionHash?: { x: number; y: number; r: number };
  /** 变化门控：与参考指纹距离 ≤ distance ⇒ unchanged */
  gate?: { dhashRef: string; distance: number };
  keepFrame?: boolean;
  /** 同时保留干净全分辨率 PNG，供事后按原帧铸造区域指纹。 */
  keepEvidence?: boolean;
  captureWindowId?: string;
  /** 只取指纹/帧缓存，不编码不传图（稳定轮询用） */
  metaOnly?: boolean;
  /** Y-1/Y-2：块级梯度熵显著度图 */
  wantSalience?: boolean;
  /**
   * Σ-5 多屏感知：显示器索引（0 起，/v1/displays 清单序）。缺省 = 主屏 = 现状
   * （请求字节等同）。选定后 region / crosshair / boxes 的归一化基准 = **所选
   * 显示器的矩形**（服务端在 PIL 最上游裁剪，下游管线无感继承）。
   * 非 Windows 服务端诚实降级主屏并附 note。
   */
  display?: number;
  /**
   * W4-5 移动 Surface：display 的字符串泛化 —— 'host:<i>' ≡ display=i；
   * 'android:<serial>' 路由到 scrcpy/adb 帧源（帧进同一管线 ⇒ dhash 变化
   * 门控 / 帧环 / 叠加层全部复用）。region / crosshair / boxes 的归一化基准
   * = 所选 surface 的矩形（[0,1]² 契约不破）。与 display 并存时 surface 获胜。
   */
  surface?: string;
}

interface BackendState {
  starting: Promise<PhysicalExecutionAdapter> | null;
  adapter: PhysicalExecutionAdapter | null;
  manager: PhysicalServiceManager | null;
  health: HealthInfo | null;
  screen: { width: number; height: number } | null;
  displays: Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }> | null;
  /** Ψ-2：当前躯体的健康探针基址（含 /v1 前缀，与 adapter.baseUrl 同形） */
  baseUrl: string | null;
}

// Frontier Cross-Platform Runtime 部署开关；只影响后续 lazy adapter 的构造。
let runtimeProfileEnabled = false;

/** 组合根在 apply 期注入；缺省 false，构造器与 ensureBackend 不提前探活。 */
export function configurePhysicalRuntimeProfile(enabled: boolean): void {
  runtimeProfileEnabled = enabled === true;
}

const state: BackendState = {
  starting: null, adapter: null, manager: null,
  health: null, screen: null, displays: null, baseUrl: null,
};

import { hostSurface as hostSurfaceOf, parseSurfaceId, resetDiffFrameRing } from './physicalBackend.surface';
export { parseSurfaceId, hostSurface, androidSurface, noteFrameForDiff, lastTwoDiffFrames } from './physicalBackend.surface';
export type { SurfaceSpec } from './physicalBackend.surface';

/** 端口占用探测：健康端点有响应即视为「已有服务存活」 */
export async function probeAlive(port: number): Promise<boolean> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      signal: AbortSignal.timeout(800),
    });
    const alive = resp.ok;
    // 取消响应体：未消费的 body 会占住连接池里挂起的 socket
    resp.body?.cancel().catch(() => { /* 取消失败与探活结论无关 */ });
    return alive;
  } catch {
    return false;
  }
}

// A7 停止纪元：stopBackend/_reset_forTests 递增；在飞启动落地时校验 ——
// 纪元已变 ⇒ 丢弃新躯体（dispose 受管子进程）而非复活已停机的插件单例。
let stopEpoch = 0;

export class PhysicalBackendError extends Error {
  readonly kind: string;
  readonly delivery?: 'not_sent';
  readonly operation?: string;
  constructor(message: string, kind: string, delivery?: 'not_sent', operation?: string) {
    super(message);
    this.name = 'PhysicalBackendError';
    this.operation = operation;
    this.kind = kind;
    if (delivery === 'not_sent') this.delivery = delivery;
  }
}

/** ΝΩ-25：unwrap 的 kind 透传版（消息格式与既有 unwrap 方言逐字节一致） */
function unwrapK<T>(result: WireResult<T>, what: string): T {
  if (result.ok) return result.value;
  throw new PhysicalBackendError(`[physicalBackend] ${what} failed: ${result.error.kind}: ${result.error.detail}`, result.error.kind, result.error.delivery, what);
}

// ── Ω 纪元（Ω-6）：服务版本数值比较 ──
// 旧实现是字符串字典序比较：`'0.10.0' < '0.5.0'` 在字典序下为真（'1'<'5'），
// 未来任何 0.10+ 的服务都会被误判为「太旧不收养」。逐段数值比较才是语义正确。
/** 语义化两段/三段版本比较：a 的数值段逐位 ≥ b ⇒ true（解析失败的段视作 0） */
export function svcVersionAtLeast(version: string | null | undefined, min: string): boolean {
  const parse = (v: string) => v.split('.').map(seg => {
    const n = Number.parseInt(seg, 10);
    return Number.isFinite(n) ? n : 0;
  });
  const a = parse(version ?? '0.0.0');
  const b = parse(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] ?? 0, bv = b[i] ?? 0;
    if (av !== bv) return av > bv;
  }
  return true;
}

// Only the current adapter may update the host's geometry cache.
function publishHealth(owner: PhysicalExecutionAdapter, health: HealthInfo | null): void {
  if (state.adapter !== owner) return;
  const previous = state.health;
  const screen = health?.screen;
  const size = screen && 'width' in screen ? { width: screen.width, height: screen.height } : null;
  if (!health || !previous || previous.dispatch_fence_epoch !== health.dispatch_fence_epoch ||
      state.screen?.width !== size?.width || state.screen?.height !== size?.height) {
    resetDiffFrameRing();
  }
  state.health = health;
  state.screen = size;
  state.displays = null;
}

async function startOnPort(port: number, epoch: number): Promise<PhysicalExecutionAdapter> {
  const manager = new PhysicalServiceManager({
    tcpPort: port,
    keyPath: defaultKeyPath(),
    mmapDir: defaultMmapDir(),
    screenshotTransport: 'mmap-file',
    startupTimeoutMs: 20_000,
  });
  const res = await manager.start();
  if (!res.ok) {
    // ΝΩ-25：启动失败同样透传 kind（spawn_failed/startup_timeout/crashed/port_squatted）
    throw new PhysicalBackendError(
      `[physicalBackend] service start failed on :${port}: ${res.error?.kind}: ${res.error?.detail}`,
      res.error?.kind ?? 'spawn_failed',
    );
  }
  const adapter: PhysicalExecutionAdapter = createPhysicalExecution({
    baseUrl: res.baseUrl,
    timeoutMs: 15_000,
    keyPath: res.keyPath,
    ...(res.health ? { initialHealth: res.health } : {}),
    runtimeProfile: runtimeProfileEnabled,
    onHealthChange: (snapshot): void => publishHealth(adapter, snapshot),
  });
  // A2：manager 已活 ⇒ init/health 失败必须即刻收尸再上抛 —— 否则活的
  // python 子进程泄漏，且端口循环还会继续 spawn 更多同类。
  try {
    unwrapK(await adapter.init(), 'adapter.init');
    const health = unwrapK(await adapter.health(), 'adapter.health');
    // A7：停机竞态 —— 启动期间发生过 stopBackend（纪元已变）⇒ 新躯体作废
    //（受管子进程 dispose，不给插件留孤儿）。
    if (epoch !== stopEpoch) {
      throw new Error('[physicalBackend] backend stopped during startup (epoch changed) — fresh service disposed');
    }
    state.manager = manager;
    state.adapter = adapter;
    publishHealth(adapter, health);
    state.baseUrl = res.baseUrl;
  } catch (e) {
    try { await manager.dispose(); } catch { /* 尽力清理（尸体可能已死） */ }
    throw e;
  }
  return adapter;
}

/** 收养已存活服务：稳定密钥路径 ⇒ 同一 HMAC ⇒ 令牌互通 */
async function adoptExisting(port: number, epoch: number): Promise<boolean> {
  const adapter: PhysicalExecutionAdapter = createPhysicalExecution({
    baseUrl: `http://127.0.0.1:${port}/v1`,
    timeoutMs: 15_000,
    keyPath: defaultKeyPath(),
    runtimeProfile: runtimeProfileEnabled,
    onHealthChange: (snapshot): void => publishHealth(adapter, snapshot),
  });
  unwrapK(await adapter.init(), 'adapter.init(adopt)');
  const health = await adapter.health();
  if (!health.ok) return false;
  // 版本闸门：旧版本服务（旧键表/旧端点面）不收养 —— 宁可换端口 spawn 新码。
  // 0.4.0：Z-1 世界行动端点（/move_mouse、/cursor_kind）入伍
  // 0.5.0（Ω-5）：/v1/hit_test_batch 入伍
  // Ω-6：数值段比较（旧字典序把 0.10.0 误判为 < 0.5.0）
  // 融合注：门槛取两线较高者 0.10.0（跨动作输入租约要求独立 input_hold
  // 能力与 input_holds 特性；收养旧服务会在保持动作上翻车）。
  const MIN_SVC_VERSION = '0.10.0';
  if (!svcVersionAtLeast(health.value.version, MIN_SVC_VERSION)) return false;
  // 鉴权握手验证（收养的前提是同一密钥）：cursor 是最便宜的已鉴权端点
  const cursor = await adapter.getCursor();
  if (!cursor.ok) return false;
  // A7：停机竞态 —— 收养无受管子进程可清，静默放弃即可（ensureBackend 的
  // 纪元检查会终止端口循环，不复活已停单例）。
  if (epoch !== stopEpoch) return false;
  state.adapter = adapter;
  publishHealth(adapter, health.value);
  state.baseUrl = `http://127.0.0.1:${port}/v1`;
  return true;
}

/**
 * ΝΩ-25：候选端口并行探活（上限并发 limit）。返回「首活」序的活端口清单 ——
 * 谁先给出活证据谁排前（Promise.any 的聚合等价物，但保留全量结果供回退）。
 * 串行最坏探活墙 = 端口数 × 800ms（端口被非 HTTP 监听占住时每次吃满超时）；
 * 并行后压缩为 ⌈n/limit⌉ 批。探活是只读 GET /health，并行无副作用。
 */
async function probeCandidatesOrdered(ports: readonly number[], limit: number): Promise<number[]> {
  const alive: number[] = [];
  let next = 0; // 单线程事件循环：同步段自增无交错
  const workerCount = Math.max(1, Math.min(limit, ports.length));
  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < workerCount; w++) {
    workers.push((async () => {
      while (next < ports.length) {
        const port = ports[next++];
        if (await probeAlive(port)) alive.push(port);
      }
    })());
  }
  await Promise.all(workers);
  return alive;
}

/**
 * 懒启动（并发安全）：已在跑 → 复用；端口被占 → 尝试收养；否则逐端口 spawn。
 *  ΑΩ-R27：本「扫描+收养」策略与 serviceManager 的「单端口如实快报」有意不同
 *  （密钥形态差异 + 重载收养收益），完整对照见 serviceManager.ts 文件头注释块。
 *  ΝΩ-25：候选端口并行探活（cap 4）→ 活端口按「首活」序收养（version 闸门
 *  语义不动：旧版本/密钥不通的服务不被收养，如实换位）→ 全不活/全不可收养
 *  ⇒ 死端口按序串行 spawn（同屏只铸一具躯体 —— spawn 不并行，失败换下一端口）。
 *  A7：两个循环每圈先验停止纪元 —— 停机后不再收养/spawn（在飞启动自我作废）。
 */
export function ensureBackend(): Promise<PhysicalExecutionAdapter> {
  if (state.adapter) return Promise.resolve(state.adapter);
  if (state.starting) return state.starting;

  const myEpoch = stopEpoch; // A7：本在飞启动的世代戳（stopBackend 递增全局值）
  const starting = (async () => {
    // M5-2（测试隔离律）：DSH_FORCE_LEGACY_SYSTEM=1 ⇒ 微服务通道整体禁用 ——
    // 测试进程绝不收养/连接宿主正在运行的 dsh_physical（否则 undici keep-alive
    // socket 与被收养进程令测试事件环不排空，且测试会真机截图）。消费方的
    // catch 路径即既有「服务缺席」语义 —— 与宿主停机时逐位一致。
    if (process.env.DSH_FORCE_LEGACY_SYSTEM === '1') {
      throw new Error('[physicalBackend] microservice disabled (DSH_FORCE_LEGACY_SYSTEM=1)');
    }
    let lastErr: Error | null = null;
    const candidates = Array.from({ length: PORT_SPAN }, (_, i) => BASE_PORT + i);
    const alive = await probeCandidatesOrdered(candidates, 4);
    const aliveSet = new Set(alive);
    for (const port of alive) {
      // A7：停机竞态 —— 纪元已变即终止（不再收养/spawn 更多躯体）
      if (myEpoch !== stopEpoch) {
        throw new Error('[physicalBackend] backend stopped during startup');
      }
      try {
        if (await adoptExisting(port, myEpoch)) return state.adapter!;
        // 有服务但密钥/版本不通（外部实例）—— 换下一个活端口
      } catch (e: any) {
        lastErr = e; // 收养链路自身失败（传输/超时）→ 记因后继续
      }
    }
    for (const port of candidates) {
      if (aliveSet.has(port)) continue; // 活而不可收养（外部实例）—— 不在其上 spawn
      // A7：同上 —— spawn 循环逐圈验纪元
      if (myEpoch !== stopEpoch) {
        throw new Error('[physicalBackend] backend stopped during startup');
      }
      try {
        return await startOnPort(port, myEpoch);
      } catch (e: any) {
        lastErr = e;
        // spawn 失败（端口被占但探活超时/python 缺失等）→ 尝试下一端口
      }
    }
    throw lastErr ?? new Error('[physicalBackend] no free port in range');
  })();
  state.starting = starting;

  // A7：失败清槽按身份校验 —— 旧 promise 的失败尾巴不该清掉更新的在飞启动
  //（ΝΩ-25 同律：拒绝清理只认自身承诺 —— 并发双 spawn 竞态不留缝）。
  const clearStarting = () => { if (state.starting === starting) state.starting = null; };
  starting.then(clearStarting, clearStarting);
  return starting;
}

// ─── Ψ 纪元（Ψ-2 起搏器）：transport 死亡 ⇒ 探活 → 复活 → 单次重试 ───
//
// 微服务中途死亡（崩溃/被杀/OOM）时 state.adapter 指向尸体，旧拓扑此后每次
// 调用都是 transport_error 且永不自愈。起搏器在 Result 形态的 transport_error
// 上接管：连接被拒 = 请求从未送达（无双重执行风险）⇒ 探活确认死亡 ⇒ 清尸
// （受管子进程 dispose；收养的外部实例只遗忘不杀）⇒ 重走 ensureBackend
// （重 spawn 或重新收养）⇒ 同一指令重放一次。timeout/业务失败永不入此通道
//（歧义与诚实的边界，见 pacemaker.ts 律注）。
// 融合注：ΤΕΛ-5 signal 中止经 httpClient 归类 CLIENT_TIMEOUT —— 不入死亡
// 判决 ⇒ 被中止的动作永不重放（无双重执行）；远程全部端点改经本通道后
// 同样获得 transport 死亡自愈（本地线此前已覆盖全部端点）。

let pacemakerWired = false;

function ensurePacemakerWired(): void {
  if (pacemakerWired) return;
  pacemakerWired = true;
  pacemaker.wire({
    probe: async () => {
      const base = state.baseUrl;
      if (!base) return false;
      try {
        const resp = await fetch(`${base.replace(/\/$/, '')}/health`, {
          signal: AbortSignal.timeout(800),
        });
        void resp.body?.cancel().catch(() => {});
        return resp.ok;
      } catch {
        return false;
      }
    },
    revive: async () => {
      const m = state.manager;
      const previous = state.adapter;
      state.manager = null;
      state.adapter = null;
      previous?.reset?.();
      resetDiffFrameRing();
      state.health = null;
      state.screen = null;
      state.displays = null;
      state.baseUrl = null;
      try { await m?.dispose(); } catch { /* 尽力清理（尸体可能已死） */ }
      // A7：在飞启动在场 ⇒ 等它落地（失败也吞 —— 下面统一重走 ensure），
      // 不清 state.starting、不另起炉灶 —— 否则第二个 spawn 与在飞启动双开。
      try {
        const inflight = state.starting;
        if (inflight) await inflight.catch(() => { /* 在飞启动失败 ⇒ 重走 ensureBackend */ });
        if (!state.adapter) await ensureBackend();
      } catch { return false; }
      return !!state.adapter;
    },
  });
}

type WireResult<T> = { ok: true; value: T } | { ok: false; error: { kind: string; detail: string; delivery?: 'not_sent' } };

/** 经起搏器的调用通道：启动/直连层异常 → Result 形态（起搏器只裁决 Result 失败） */
async function live<T>(
  what: string,
  fn: (a: PhysicalExecutionAdapter) => Promise<WireResult<T>>,
): Promise<T> {
  ensurePacemakerWired();
  const input = isPhysicalInput(what);
  const attempt = async (): Promise<WireResult<T>> => {
    let dispatched = false;
    try {
      if (input) checkInputTime();
      const a = state.adapter ?? await ensureBackend();
      if (input) checkInputTime();
      dispatched = true;
      return await fn(a);
    } catch (e: any) {
      if (typeof e?.kind === 'string' && e.kind !== '') {
        return { ok: false, error: {
          kind: e.kind,
          detail: String(e?.message ?? e),
          ...(!dispatched || e.delivery === 'not_sent' ? { delivery: 'not_sent' as const } : {}),
        } };
      }
      throw e;
    }
  };
  // Read-only observations may be replayed after a connection-before-send death.
  // Physical writes require a fresh caller-level observation and never reuse the
  // old body after the service has crossed a restart boundary.
  const r = await pacemaker.execute(attempt, { replaySafe: !input });
  return unwrapK(r, what);
}

// ─── 截图：一次服务端往返完成叠加/缩放/编码/指纹/门控 ───

export async function captureProcessed(opts: CaptureOptions = {}): Promise<ProcessedCapture> {
  return readCapture(opts);
}

async function readCapture(opts: CaptureOptions, exactFrameRef?: string): Promise<ProcessedCapture> {
  const signal = observationSignal();
  signal?.throwIfAborted();
  const overlay: Record<string, unknown> = {};
  if (opts.gridDivisions) overlay.grid_divisions = opts.gridDivisions;
  if (opts.gridLabels) overlay.grid_labels = true;
  if (opts.autoFoveate) overlay.auto_foveate = true;
  if (opts.crosshair) overlay.crosshair = opts.crosshair;
  if (opts.boxes?.length) overlay.boxes = opts.boxes;

  // Σ-5：display 透传需 impl 的扩展参数面（contracts 的接口签名未含 display ——
  // 产权铁律下不改 contracts.ts，桥接类型断言到 impl）
  const { owner, meta } = await live('take_screenshot', async a => {
    // Startup and revival can be shared with another task. Cancel only this
    // observation, including any attempt scheduled after the wait.
    signal?.throwIfAborted();
    const result = await (a as PhysicalExecutionAdapterImpl).takeScreenshot({
      ...(signal ? { signal } : {}),
      format: opts.format ?? 'jpeg',
      ...(exactFrameRef !== undefined ? { exactFrameRef } : {}),
      quality: opts.quality,
      region: opts.region,
      overlay: Object.keys(overlay).length ? overlay : undefined,
      maxWidth: opts.maxWidth,
      upscale: opts.upscale,
      wantHashes: opts.wantHashes,
      wantRegionHash: opts.wantRegionHash,
      gate: opts.gate,
      keepFrame: opts.keepFrame,
      ...(opts.keepEvidence !== undefined ? { keepEvidence: opts.keepEvidence } : {}),
      ...(opts.captureWindowId !== undefined ? { captureWindowId: opts.captureWindowId } : {}),
      metaOnly: opts.metaOnly,
      wantSalience: opts.wantSalience,
      // Σ-5：undefined ⇒ JSON 序列化丢弃键 ⇒ 请求字节与现状等同（兼容铁律）
      display: opts.display,
      // W4-5：同律（缺省键缺席 ⇒ 请求字节与现状等同）
      surface: opts.surface,
    });
    if (!result.ok) signal?.throwIfAborted();
    // 起搏器或并发调用可能换掉 state.adapter；句柄始终归成功分配它的躯体。
    return result.ok ? { ok: true, value: {
      owner: a,
      meta: result.value as ScreenshotResult & { display?: number | null; surface?: string | null },
    } } : result;
  });

  const unchanged = !!meta.unchanged;
  const conditional = exactFrameRef !== undefined && typeof meta.exact_frame_id === 'string'
    && /^[0-9a-f]{64}$/.test(meta.exact_frame_id)
    && (meta.surface ?? null) === (opts.surface ?? null)
    ? { exactFrameId: meta.exact_frame_id, capturePhases: meta.capture_phases } : {};
  if (exactFrameRef !== undefined && unchanged && (
    meta.unchanged !== true || !exactFrameRef || conditional.exactFrameId !== exactFrameRef ||
    meta.transport !== 'none' || meta.name !== '' || meta.size !== 0 || meta.image_base64 !== '' ||
    meta.frame_id != null || meta.click_frame != null || meta.width !== 0 || meta.height !== 0
  )) {
    if (meta.name && (meta.transport === 'shm' || meta.transport === 'mmap-file')) {
      unwrapK(await owner.releaseShm(meta.name), 'release_shm');
    }
    throw new Error('[physicalBackend] invalid conditional screenshot response');
  }
  if (unchanged || opts.metaOnly) {
    signal?.throwIfAborted();
    return {
      ...conditional,
      buffer: null, width: meta.width || 0, height: meta.height || 0,
      dhash: meta.dhash ?? null, phash: meta.phash ?? null,
      regionDhash: meta.region_dhash ?? null,
      unchanged, frameId: meta.frame_id ?? null,
      transport: meta.transport,
      salience: meta.salience ?? null,
      display: meta.display ?? null,
      surface: meta.surface ?? null,
      taskbar: meta.taskbar ?? null,
    };
  }

  // 读取图像字节：readShm 统一处理 base64（内联）与 mmap-file（零拷贝文件）
  let buffer: Buffer;
  if (!meta.name && !(meta.transport === 'base64' && meta.image_base64)) {
    throw new Error(`[physicalBackend] screenshot returned no image (transport=${meta.transport})`);
  }
  const { readShm, evictShmFd } = await import('./physicalExecution/shmReader.js');
  let readFailure: { error: unknown } | undefined;
  try {
    // Even a late response owns its handle. Cleanup below must run without
    // inheriting cancellation from the abandoned observation.
    signal?.throwIfAborted();
    buffer = await readShm(meta);
  } catch (error) {
    readFailure = { error };
    throw error;
  } finally {
    if (meta.name && (meta.transport === 'shm' || meta.transport === 'mmap-file')) {
      try {
        // 字节已复制到 Buffer；先关闭 Node 缓存 FD，避免 Windows 删除锁。
        await evictShmFd(meta.name);
        unwrapK(await owner.releaseShm(meta.name), 'release_shm');
      } catch (error) {
        if (readFailure) {
          throw new AggregateError([readFailure.error, error], '[physicalBackend] screenshot read and shm release failed');
        }
        throw error;
      }
    }
  }

  signal?.throwIfAborted();
  return {
    buffer,
    ...conditional,
    ...(meta.coordinate_map ? { coordinateMap: meta.coordinate_map } : {}),
    ...(meta.coordinate_map && opts.keepEvidence ? { clickFrame: meta.click_frame ?? '' } : {}),
    width: meta.width,
    height: meta.height,
    dhash: meta.dhash ?? null,
    phash: meta.phash ?? null,
    regionDhash: meta.region_dhash ?? null,
    unchanged: false,
    frameId: meta.frame_id ?? null,
    transport: meta.transport,
    salience: meta.salience ?? null,
    display: meta.display ?? null,
    surface: meta.surface ?? null,
    taskbar: meta.taskbar ?? null,
  };
}

// ─── 纯净截屏（无叠加层）：语义核对 OCR / 记忆预验等 ───

export async function captureCleanPng(region?: { x: number; y: number; width: number; height: number }, surface?: string): Promise<Buffer> {
  const r = await captureProcessed({ format: 'png', region, maxWidth: 1600, ...(surface !== undefined ? { surface } : {}) });
  if (!r.buffer) throw new Error('[physicalBackend] clean capture unexpectedly unchanged-gated');
  return r.buffer;
}

export interface CleanCaptureTiming {
  totalMs: number;
  payloadBytes: number;
  reused: boolean;
  phases?: ScreenshotResult['capture_phases'];
}

// One private PNG lease per task. Neither a TTL nor a perceptual match can
// satisfy a read. Even simultaneous callers must independently sample the OS.
export function createCleanFrameReader() {
  type Lease = { id: string; png: Buffer; expires: number; key: string; owner: typeof state.adapter };
  let lease: Lease | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  function discard() {
    clearTimeout(timer);
    timer = undefined;
    lease = undefined;
  }
  return async (surface: string | undefined, windowId: string | null,
                report?: (sample: CleanCaptureTiming) => void): Promise<Buffer> => {
    const started = performance.now();
    const ticket = ++revision;
    if (!state.adapter) {
      observationSignal()?.throwIfAborted();
      await ensureBackend();
    }
    const key = () => JSON.stringify([surface, windowId, stopEpoch, state.health?.dispatch_fence_epoch]);
    const scope = key();
    if (lease && (lease.expires <= started || lease.key !== scope || lease.owner !== state.adapter)) discard();
    const prior = lease;
    try {
      const result = await readCapture({ format: 'png', maxWidth: 1600, surface }, prior?.id ?? '');
      if (result.unchanged && (!prior || prior.owner !== state.adapter || scope !== key())) {
        throw new Error('[physicalBackend] conditional screenshot crossed a backend change');
      }
      const png = result.unchanged && prior ? prior.png : result.buffer;
      if (!png?.length || (result.surface ?? null) !== (surface ?? null)) {
        throw new Error('[physicalBackend] missing or mismatched clean screenshot');
      }
      if (ticket === revision) {
        discard();
        if (result.exactFrameId && png.length <= 8 * 1024 * 1024 && scope === key()) {
          lease = { id: result.exactFrameId, png: result.unchanged ? png : Buffer.from(png),
            key: scope, owner: state.adapter, expires: performance.now() + 1500 };
          timer = setTimeout(discard, 1500);
          timer.unref();
        }
      }
      const bytes = result.unchanged ? Buffer.from(png) : png;
      try {
        report?.({ totalMs: performance.now() - started, payloadBytes: result.buffer?.length ?? 0,
          reused: result.unchanged, phases: result.capturePhases });
      } catch { /* Metrics cannot control dispatch. */ }
      return bytes;
    } catch (error) {
      if (ticket === revision) discard();
      throw error;
    }
  };
}

// ─── 键鼠动作（Ψ-2：全部经起搏器通道 —— transport 死亡自愈）───
// ΤΕΛ-5 D-G23：门面函数补可选 signal 透传面（adapter 侧 ΠΑΝ-64 管线已在：
// signal → microFetch options.signal 断流）。缺席 ⇒ JSON 丢键 ⇒ 请求字节等同
// 现状（零回归）；system.ts 的 ioMutex 取消端口经此抵达 D-5 HTTP 调用。

export async function clickMouse(x: number, y: number, button: 'left' | 'right' | 'middle' = 'left', dryRun = false, surface?: string, signal?: AbortSignal, clickCount?: 1 | 2, modifiers?: readonly PointerModifier[], expectedGeometry?: ExpectedScreenGeometry, expectedWindowId?: string, expectedControlToken?: string, expectedClickFrame?: string): Promise<void> {
  const normalized = normalizePointerModifiers(modifiers);
  if (!normalized.ok) throw new Error(`[physicalBackend] click_mouse modifiers invalid: ${normalized.reason}`);
  if (normalized.modifiers?.length && surface?.startsWith('android:')) {
    throw new Error('[physicalBackend] modified pointer actions are unsupported on Android surfaces');
  }
  // W4-5：surface 经 impl 扩展参数面透传（Σ-5 的 display 同型 —— contracts
  // 接口签名未含，桥接断言到 impl；undefined ⇒ JSON 丢键 ⇒ 请求字节等同现状）
  await live('click_mouse', a => (a as PhysicalExecutionAdapterImpl).clickMouse({ x, y, button, dryRun, surface, signal, ...(expectedClickFrame !== undefined ? { expectedClickFrame } : {}), ...(expectedControlToken !== undefined ? { expectedControlToken } : {}), ...(clickCount !== undefined ? { clickCount } : {}), ...(normalized.modifiers?.length ? { modifiers: normalized.modifiers } : {}), ...(expectedGeometry !== undefined ? { expectedGeometry } : {}), ...(expectedWindowId !== undefined ? { expectedWindowId } : {}) }));
}

export async function inspectFields(windowId: string, fields: import('./physicalExecution/contracts').EditTarget[]) {
  return live('inspect_fields', a => (a as PhysicalExecutionAdapterImpl).inspectFields(windowId, fields));
}

export async function typeTextResult(text: string, clearFirst = false, dryRun = false, surface?: string, signal?: AbortSignal, expectedWindowId?: string, verifyValue = false, expectedField?: string, expectedAnchor?: import('./physicalExecution/contracts').EditAnchor): Promise<TypeResult> {
  return live('type_text', a => (a as PhysicalExecutionAdapterImpl).typeText({
    text, clearFirst, dryRun, surface, signal,
    ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
    ...(verifyValue ? { verifyValue: true } : {}),
    ...(expectedField !== undefined ? { expectedField } : {}),
    ...(expectedAnchor !== undefined ? { expectedAnchor } : {}),
  }));
}

/** 兼容旧调用方：只返回字符数；详细 UIA 回执请用 typeTextResult。 */
export async function typeText(text: string, clearFirst = false, dryRun = false, surface?: string, signal?: AbortSignal, expectedWindowId?: string): Promise<number> {
  return (await typeTextResult(text, clearFirst, dryRun, surface, signal, expectedWindowId)).typed_chars;
}

export async function scrollPage(direction: 'up' | 'down' | 'left' | 'right', amount: number, dryRun = false, surface?: string, signal?: AbortSignal): Promise<void> {
  await live('scroll_page', a => (a as PhysicalExecutionAdapterImpl).scrollPage({ direction, amount, dryRun, surface, signal }));
}

export async function pressHotkey(keys: string[], dryRun = false, surface?: string, signal?: AbortSignal, expectedEffectiveKeys?: string[], expectedWindowId?: string): Promise<void> {
  await live('press_hotkey', a => (a as PhysicalExecutionAdapterImpl).pressHotkey({
    keys, dryRun, surface, signal,
    ...(expectedEffectiveKeys !== undefined ? { expectedEffectiveKeys } : {}),
    ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
  }));
}

export function inputHoldsAvailable(): boolean {
  return typeof state.adapter?.getInputHolds === 'function';
}

export async function holdKey(key: string, ttlMs = 30_000, dryRun = false, signal?: AbortSignal): Promise<InputHoldResult> {
  return live('hold_key', a => a.holdKey({ key, ttlMs, dryRun, ...(signal ? { signal } : {}) }));
}

export async function holdMouse(button: 'left' | 'right' | 'middle' = 'left', ttlMs = 30_000, dryRun = false, signal?: AbortSignal): Promise<InputHoldResult> {
  return live('hold_mouse', a => a.holdMouse({ button, ttlMs, dryRun, ...(signal ? { signal } : {}) }));
}

export async function releaseHold(holdId: string, signal?: AbortSignal): Promise<ReleaseHoldResult> {
  return live('release_hold', a => a.releaseHold({ holdId, ...(signal ? { signal } : {}) }));
}

export async function releaseAllHolds(reason = 'explicit', signal?: AbortSignal): Promise<ReleaseAllHoldsResult> {
  return live('release_all_holds', a => a.releaseAllHolds({ reason, ...(signal ? { signal } : {}) }));
}

export async function getInputHolds(signal?: AbortSignal): Promise<ActiveInputHold[]> {
  return live('input_holds', a => a.getInputHolds(signal));
}

export async function getInputHoldAudit(signal?: AbortSignal): Promise<InputHoldAuditEntry[]> {
  return live('input_hold_audit', a => a.getInputHoldAudit(signal));
}

export async function dragMouse(start: { x: number; y: number }, end: { x: number; y: number }, dryRun = false, surface?: string, signal?: AbortSignal, modifiers?: readonly PointerModifier[], expectedGeometry?: ExpectedScreenGeometry, expectedWindowId?: string): Promise<void> {
  const normalized = normalizePointerModifiers(modifiers);
  if (!normalized.ok) throw new Error(`[physicalBackend] drag_mouse modifiers invalid: ${normalized.reason}`);
  if (normalized.modifiers?.length && surface?.startsWith('android:')) {
    throw new Error('[physicalBackend] modified pointer actions are unsupported on Android surfaces');
  }
  await live('drag_mouse', a => (a as PhysicalExecutionAdapterImpl).dragMouse({
    start, end, dryRun, surface, signal,
    ...(normalized.modifiers?.length ? { modifiers: normalized.modifiers } : {}),
    ...(expectedGeometry !== undefined ? { expectedGeometry } : {}),
    ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
  }));
}

/** 移动鼠标（无点击）—— Z-1 交互性探针的悬停躯体（归一化坐标） */
export async function moveMouse(x: number, y: number, durationMs = 0, dryRun = false, signal?: AbortSignal): Promise<void> {
  await live('move_mouse', a => a.moveMouse({ x, y, durationMs, dryRun, signal }));
}

/** 当前全局光标形态 —— Z-1 交互性探针的 OS 判决通道 */
export async function getCursorKind(): Promise<import('./physicalExecution/contracts.js').CursorKindInfo> {
  return live('cursor_kind', a => a.getCursorKind());
}

/** UIA 单点结构查询 —— Z-1 第三通道（结构层判决，零物理副作用） */
export async function hitTest(x: number, y: number): Promise<import('./physicalExecution/contracts.js').HitTestResult> {
  return live('hit_test', a => a.hitTest({ x, y }));
}

/** R31（D-G80 治本）：UIA 焦点元素包围盒（归一化 [0,1]）—— 无点击记账场景
 *  （保存对话框自动聚焦框）的真 caret 锚。通道缺席/库缺席 ⇒ available:false
 *  诚实缺席（调用方落鼠标兜底旧路，零回归）。 */
export async function getFocusRect(): Promise<import('./physicalExecution/contracts.js').FocusRectInfo> {
  return live('focus_rect', a => a.focusRect());
}

/** Ω 纪元（Ω-5）：批量 UIA 结构查询 —— Z-1 第一遍的往返合并 */
export async function hitTestBatch(
  points: Array<{ x: number; y: number }>,
): Promise<import('./physicalExecution/contracts.js').HitTestResult[]> {
  const r = await live('hit_test_batch', a => a.hitTestBatch({ points }));
  return r.results;
}

export async function switchWindow(keyword: string): Promise<{ method: string; matched: string | null; window_id?: string; next_step?: string }> {
  return live('switch_window', a => a.switchWindow({ keyword }));
}

export async function switchWindowById(windowId: string): Promise<{ method: string; matched: string | null; window_id?: string; next_step?: string }> {
  return live('switch_window_by_id', async a => {
    if (typeof a.switchWindowById !== 'function') {
      return { ok: false, error: {
        kind: 'window_unavailable', detail: 'exact window-id switching is unavailable', delivery: 'not_sent',
      } };
    }
    return a.switchWindowById({ windowId });
  });
}

export async function listWindows(): Promise<ListWindowsResult> {
  return live('windows', async a => {
    if (typeof a.getWindows !== 'function') {
      return { ok: false, error: {
        kind: 'window_unavailable', detail: 'window inventory is unavailable', delivery: 'not_sent',
      } };
    }
    return a.getWindows();
  });
}

// ─── R2-3（焦点保卫）：前台窗口只读探测（type_text 前置校验的数据源） ───

export async function getActiveWindow(): Promise<ActiveWindowResult> {
  return live('active_window', a => a.getActiveWindow());
}

// ─── 感知辅助 ───

export async function getCursor(): Promise<{ x: number; y: number }> {
  return live('cursor', a => a.getCursor());
}

export async function getDisplays(fresh = false): Promise<Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }>> {
  if (state.displays && !fresh) return structuredClone(state.displays);
  let owner: PhysicalExecutionAdapter | undefined;
  let health: HealthInfo | null = null;
  const r = await live('displays', a => {
    owner = a;
    health = state.health;
    return a.getDisplays();
  });
  if (owner !== state.adapter || health !== state.health) throw new PhysicalBackendError(
    'display observation superseded', 'invalid_state');
  state.displays = structuredClone(r.displays);
  return r.displays;
}

// ─── W4-5 移动 Surface：surface id 方言已提取至 physicalBackend.surface.ts ───

/** /v1/devices 响应体（镜像 Python 端 AndroidController.list_devices ——
 *  impl 侧 getDevices 的返回型；契约层 contracts.ts 未含此 DTO，本地结构化）。 */
export interface MobileDeviceInventory {
  devices: Array<{
    serial: string;
    state: string;
    surface_id: string;
    resolution: { width: number; height: number } | null;
  }>;
  degraded: boolean;
  reason?: string;
}

/** adb 设备清单（真机/adb 缺席 ⇒ 空清单 + degraded + 真实原因 —— 诚实降级）。 */
export async function listMobileDevices(): Promise<MobileDeviceInventory> {
  return live('devices', a => (a as PhysicalExecutionAdapterImpl).getDevices());
}

/** 全量 surface 清单（主机显示器 + 移动设备统一入列 —— 多屏感知的移动扩展）。 */
export async function listSurfaces(): Promise<{
  host: string[];
  android: string[];
  degraded: boolean;
  reason?: string;
}> {
  const [displays, inventory] = await Promise.all([getDisplays(), listMobileDevices()]);
  return {
    host: displays.map((_, i) => hostSurfaceOf(i)),
    android: inventory.devices.map(d => d.surface_id),
    degraded: inventory.degraded,
    ...(inventory.reason ? { reason: inventory.reason } : {}),
  };
}

export async function getScreenSize(fresh = false): Promise<{ width: number; height: number }> {
  if (state.screen && !fresh) return { ...state.screen };
  let owner: PhysicalExecutionAdapter | undefined;
  const h = await live('health', a => {
    owner = a;
    return fresh ? a.health(true) : a.health();
  });
  if (!owner || owner !== state.adapter) throw new PhysicalBackendError('screen observation superseded', 'invalid_state');
  publishHealth(owner, h);
  if (!h.screen || !('width' in h.screen)) {
    throw new Error(`[physicalBackend] screen size unavailable: ${JSON.stringify(h.screen)}`);
  }
  return { width: h.screen.width, height: h.screen.height };
}

export async function frameStats(frameId: number, regions: Array<{ x: number; y: number; width: number; height: number }>): Promise<Array<{ mean: number | null; stdev: number | null }>> {
  const r = await live('frame_stats', a => a.frameStats(frameId, regions));
  return r.stats;
}

export async function frameRegionHash(frameId: number, region: { x: number; y: number; r: number }): Promise<string> {
  const r = await live('frame_region_hash', a => {
    if (!a.frameRegionHash) throw new Error('frame evidence hashing is unavailable');
    return a.frameRegionHash(frameId, region);
  });
  return r.region_dhash;
}

export async function frameRowmeans(frameId: number, grid = 64): Promise<number[]> {
  const r = await live('frame_rowmeans', a => a.frameRowmeans(frameId, grid));
  return r.rows;
}

export async function frameDiff(args: {
  frameA: number; frameB: number; block?: number; annotate?: boolean;
}): Promise<{
  changed_regions: Array<{ x: number; y: number; width: number; height: number }>;
  region_count: number;
  annotated_image_base64?: string;
}> {
  return live('frame_diff', a => a.frameDiff(args));
}

export async function frameText(query: import('./physicalExecution/contracts').FrameTextQuery) {
  return live('frame_text', a => {
    if (!a.frameText) throw new Error('Frame text is unavailable');
    return a.frameText(query);
  });
}

export async function ocrImage(buffer: Buffer, signal?: AbortSignal) {
  return live('ocr_image', a => a.ocrImage({ imageBase64: buffer.toString('base64'), ...(signal ? { signal } : {}) }));
}

export async function getUiTree(args?: {
  source?: 'auto' | 'tree' | 'ocr' | 'vlm';
  surface?: string;
  region?: { x: number; y: number; width: number; height: number };
  funnelCeiling?: 'L1' | 'L2' | 'L3';
  deepL1?: boolean;
  windowId?: string;
}) {
  return live('get_ui_tree', a => a.getUiTree(args));
}

let tabIdentityCaptureOverride:
  ((surface?: string) => Promise<ReadonlyArray<TabIdentityElement> | null>) | null = null;

export function _setTabIdentityCaptureForTest(
  fn: ((surface?: string) => Promise<ReadonlyArray<TabIdentityElement> | null>) | null,
): void {
  tabIdentityCaptureOverride = fn;
}

export async function captureTabIdentityElements(surface?: string) {
  let target: ReturnType<typeof parseSurfaceId> | undefined;
  if (surface !== undefined) {
    try {
      target = parseSurfaceId(surface);
    } catch {
      return null;
    }
  }
  if (tabIdentityCaptureOverride) return tabIdentityCaptureOverride(surface);
  if (target !== undefined && target.kind !== 'host') return null;
  if (healthSnapshot() === null) return null;
  try {
    const result = await getUiTree({
      source: 'tree', funnelCeiling: 'L1', ...(surface !== undefined ? { surface } : {}),
    });
    return result.elements;
  } catch {
    return null;
  }
}

// ─── Ψ 纪元（Ψ-1 脊髓反射下沉）：settle 轮询的服务端门面 ───

export interface StableWaitResult {
  /** 是否在 maxWaitMs 内判稳 */
  stable: boolean;
  /** 终帧（稳定帧或超时时刻最后一帧）dHash（原始十六进制，未归一化） */
  dhash: string | null;
  phash: string | null;
  regionDhash: string | null;
  /** Σ-2（0.8.0）：第二区域 dHash（拖拽终点 —— Y-4 输运三元组用） */
  regionDhash2: string | null;
  frameId: number | null;
  /** 判稳时刻的相邻帧汉明距离（stable=false 时 null）—— E5 噪声底样本 */
  stableDistance: number | null;
  polls: number;
  elapsedMs: number;
}

/** 脊髓反射是否在场（服务能力版本 ≥0.6.0；旧服务 ⇒ 客户端轮询诚实回退） */
export function spinalReflexAvailable(): boolean {
  return svcVersionAtLeast(state.health?.version, '0.6.0');
}

// ─── Φ 纪元（Φ-3 运动通路髓鞘化）→ Σ 纪元（Σ 统合）：动作-证据原子的服务端门面 ───

/** 原子动词全集（Σ 后五动词全编 —— 与 contracts.AtomicVerb 同源） */
export type AtomicVerb = 'click_mouse' | 'scroll_page' | 'press_hotkey' | 'type_text' | 'drag_mouse';

export interface AtomicEvidence {
  verb: AtomicVerb;
  receipt: Record<string, unknown>;
  before: { dhash: string | null; phash: string | null; regionDhash: string | null; regionDhash2: string | null; frameId: number | null };
  after: StableWaitResult;
}

/** 髓鞘是否在场（服务能力版本 ≥0.7.0；旧服务 ⇒ 三段旧路诚实回退） */
export function myelinAvailable(): boolean {
  return svcVersionAtLeast(state.health?.version, '0.7.0');
}

/**
 * Σ 纪元（Σ-1/Σ-2）宽髓鞘门：能力版本 ≥0.8.0 —— type_text/drag_mouse 两
 * 动词入原子白名单 + want_region_hash2 双区域通道。0.7.0 的旧服务不认这
 * 两个动词（verb not atomizable）—— 与其每击一次吞一次 invalid_args 再
 * 静默回退，不如门前裁决：门不开就直走三段旧路（省一次注定失败的往返）。
 */
export function wideMyelinAvailable(): boolean {
  return svcVersionAtLeast(state.health?.version, '0.8.0');
}

/** 动作-证据原子：前帧→动作→判稳→证据帧同锁一次往返（经 Ψ-2 live 通道） */
export async function atomicAction(opts: {
  verb: AtomicVerb;
  params: Record<string, unknown>;
  pollMs?: number;
  maxWaitMs?: number;
  tolerance?: number;
  wantRegionHash?: { x: number; y: number; r: number } | null;
  wantRegionHash2?: { x: number; y: number; r: number } | null;
  keepFrame?: boolean;
  expectedEffectiveKeys?: string[];
  expectedGeometry?: import('./physicalExecution/contracts.js').ExpectedScreenGeometry;
  expectedWindowId?: string;
}): Promise<AtomicEvidence> {
  const r = await live('action', a => a.atomicAction(opts));
  return {
    verb: r.verb,
    receipt: r.receipt ?? {},
    before: {
      dhash: r.before?.dhash ?? null,
      phash: r.before?.phash ?? null,
      regionDhash: r.before?.region_dhash ?? null,
      regionDhash2: r.before?.region_dhash2 ?? null,
      frameId: r.before?.frame_id ?? null,
    },
    after: {
      stable: !!r.after?.stable,
      dhash: r.after?.dhash ?? null,
      phash: r.after?.phash ?? null,
      regionDhash: r.after?.region_dhash ?? null,
      regionDhash2: r.after?.region_dhash2 ?? null,
      frameId: r.after?.frame_id ?? null,
      stableDistance: r.after?.stable_distance ?? null,
      polls: r.after?.polls ?? 0,
      elapsedMs: r.after?.elapsed_ms ?? 0,
    },
  };
}

export async function waitStable(opts: {
  pollMs?: number;
  maxWaitMs?: number;
  tolerance?: number;
  wantRegionHash?: { x: number; y: number; r: number } | null;
  keepFrame?: boolean;
}): Promise<StableWaitResult> {

  const r = await live('wait_stable', a => a.waitStable(opts));
  return {
    stable: !!r.stable,
    dhash: r.dhash ?? null,
    phash: r.phash ?? null,
    regionDhash: r.region_dhash ?? null,
    regionDhash2: r.region_dhash2 ?? null,
    frameId: r.frame_id ?? null,
    stableDistance: r.stable_distance ?? null,
    polls: r.polls ?? 0,
    elapsedMs: r.elapsed_ms ?? 0,
  };
}

// 感-4（0.9.x）：事件源 —— 阻塞等待屏幕偏离参考指纹（推语义；握手律见 python 端）
export async function waitChange(opts: {
  referenceDhash?: string | null;
  minDistance?: number;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<{ changed: boolean; dhash: string | null; distance: number | null; elapsed_ms: number }> {
  const r = await live('wait_change', a => a.waitChange(opts));
  return {
    changed: !!r.changed,
    dhash: r.dhash ?? null,
    distance: r.distance ?? null,
    elapsed_ms: r.elapsed_ms ?? 0,
  };
}

export function healthSnapshot(): HealthInfo | null {
  return state.health ? structuredClone(state.health) : null;
}

/** Frontier Surface Director：首次 resolve 才确保后端并取 fresh health。 */
export async function ensureRuntimeProfile(): Promise<RuntimeProfile | null> {
  const adapter = await ensureBackend();
  const health = await adapter.health(true);
  if (adapter !== state.adapter) return null;
  publishHealth(adapter, health.ok ? health.value : null);
  if (!health.ok) return null;
  return normalizeRuntimeProfile(health.value);
}

/** UIA 焦点值核验是否由当前服务显式声明；缺席/非 true 一律视为不可用。 */
export function uiaValueVerificationAvailable(): boolean {
  return state.health?.execution_features?.uia_value_verification === true;
}

/** Ψ-2：起搏器节律审计面（诊断/测试消费） */
export function pacemakerStats(): { revives: number; probes: number; lastVerdict: string; inCooldown: boolean } {
  return pacemaker.stats();
}

// ─── diff_view 帧登记：W6-2 已搬迁至 physicalBackend.surface.ts（再分发见顶部） ───

/** 生命周期归零（插件卸载 / 测试） */
export async function stopBackend(): Promise<void> {
  stopEpoch++; // A7：停止纪元递增 —— 在飞启动落地时自我作废（不复活已停单例）
  const adapter = state.adapter;
  if (typeof adapter?.releaseAllHolds === 'function') {
    try { await adapter.releaseAllHolds({ reason: 'shutdown' }); } catch { /* 服务已死时由 OS/进程关停兜底 */ }
  }
  state.starting = null;
  state.adapter = null;
  adapter?.reset?.();
  state.health = null;
  state.screen = null;
  state.displays = null;
  state.baseUrl = null;
  resetDiffFrameRing(); // W6-2：帧环随 surface 分区搬迁，归零语义逐字节不变
  resetPacemaker(); // Ψ-2：节律器与躯体同归（复活计数/冷却窗不留尸）
  pacemakerWired = false; // 下次调用重接真实探活/复活通道（测试伪躯体不泄漏）
  if (state.manager) {
    const m = state.manager;
    state.manager = null;
    try { await m.dispose(); } catch { /* noop */ }
  }
}

export function _reset_forTests(): void {
  stopEpoch++; // A7：与 stopBackend 同律 —— 复位后旧的在飞启动不得复活状态
  runtimeProfileEnabled = false;
  state.starting = null;
  state.adapter = null;
  state.manager = null;
  state.health = null;
  state.screen = null;
  state.displays = null;
  state.baseUrl = null;
  resetPacemaker();
  pacemakerWired = false;
}

/** Σ-5 测试面：假 adapter 直入 state（免 spawn —— CaptureOptions 透传的纯逻辑测试）。
 *  传 null 清除 adapter（不 dispose manager —— 测试自管）。 */
export function _setAdapterForTests(a: PhysicalExecutionAdapter | null, health?: HealthInfo | null): void {
  state.starting = null;
  state.adapter = a;
  if (a) publishHealth(a, health ?? null);
  else { state.health = null; state.screen = null; state.displays = null; }
}

/** Ψ-2 执法缝：受管子进程 pid（真机复活律测试用 —— 杀死后验自愈） */
export function _managedPid_forTests(): number | null {
  return state.manager?.pid ?? null;
}

/** Ψ-2 执法缝：当前是否持有受管子进程（收养的外部实例 = false） */
export function _hasManager_forTests(): boolean {
  return state.manager !== null;
}

/** Ψ-2 执法缝：注入伪躯体 + 伪起搏器（半集成复活律 —— 不 spawn 真 python） */
export function _installBodyForTests(a: PhysicalExecutionAdapter, baseUrl: string, deps: { probe(): Promise<boolean>; revive(): Promise<boolean> }): void {
  pacemakerWired = true;
  state.adapter = a;
  state.baseUrl = baseUrl;
  publishHealth(a, null);
  pacemaker.wire(deps);
}
