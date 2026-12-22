// src/physicalExecution/contracts.ts
// D-5 物理执行适配器 —— 契约层（批次 B：Node.js 侧）。
// 造物主契约（Step 1）：
//   - 仅负责 HTTP 通信与类型转换；底层物理操作全在 Python 微服务
//   - 异步 HTTP 请求受 D-7 PipelineConfig.attemptTimeoutMs 控制（零阻塞铁律）
//   - 异常诚实：运行层永不抛错，失败入 Result<T> 失败臂
//   - 契约驱动：跨进程仅传强类型 JSON Payload，绝不传自然语言
//
// 产权铁律：跨器官类型一律 import ——
//   SandboxAction / ExecutionResult / ExecutionFailureKind / ConfigError 来自 D-7 + D-5；
//   本文件只拥有 D-5 物理执行方言（PhysicalExecutionAdapter / PhysicalError / …）。
import type { PointerModifier } from '../pointerModifiers.js';
import type { SandboxAction } from '../sandbox/types';
import type { RuntimeProfile } from './runtimeProfile.js';
import type {
  ConfigError, ExecutionFailureKind, ExecutionResult, Result,
} from '../orchestration/contracts';

export type { SandboxAction, ConfigError, ExecutionFailureKind, ExecutionResult, Result };

// ─── 0. 统一结果协议（D-7 单源消费，绝不另立方言）───
// 复用 ../orchestration/contracts 的 Result<T, E>；失败臂 E = PhysicalError

/** 物理执行错误种类（镜像 Python 端 ErrorKind 枚举） */
export type PhysicalErrorKind =
  | 'invalid_args' | 'out_of_bounds' | 'unknown_button' | 'unknown_key'
  | 'element_not_found' | 'screen_capture_failed' | 'ocr_unavailable'
  | 'vlm_unavailable' | 'action_timeout' | 'window_unavailable'
  | 'unauthorized' | 'internal_error'
  /** 融合（ΠΑΝ-128 × 执-3）：资源状态越界（shm 注册表满等）——镜像 Python
   *  errors.py ErrorKind.INVALID_STATE（本地 0.9.0 独有），与 invalid_args 区分 */
  | 'invalid_state'
  /** ΠΑΝ-128（镜像 ΠΑΝ-95）：设备级失败（adb 离线/未授权/USB 抖动）——
   *  高频可预期失败，Node 端可据此与 internal_error 区分做重试/重连策略 */
  | 'device_unreachable'
  /** ΠΑΝ-128（镜像 ΠΑΝ-93）：池背压拒绝（队列深度达上界）——不是失败是"忙"，
   *  调用方按退避重试（排队被拒时尚未开始执行，无部分副作用） */
  | 'busy'
  /** Node 端独有：HTTP 传输层失败（连接拒绝 / DNS 失败 / 网络断开） */
  | 'transport_error'
  /** Node 端独有：超时（AbortController 触发） */
  | 'client_timeout';

/** PhysicalErrorKind 运行时值（声明合并：const + type 同名，TS 支持） */
export const PhysicalErrorKind = {
  INVALID_ARGS: 'invalid_args' as PhysicalErrorKind,
  // 融合（ΠΑΝ-128 × 执-3）：镜像 Python ErrorKind.INVALID_STATE（资源状态越界）
  INVALID_STATE: 'invalid_state' as PhysicalErrorKind,
  OUT_OF_BOUNDS: 'out_of_bounds' as PhysicalErrorKind,
  UNKNOWN_BUTTON: 'unknown_button' as PhysicalErrorKind,
  UNKNOWN_KEY: 'unknown_key' as PhysicalErrorKind,
  ELEMENT_NOT_FOUND: 'element_not_found' as PhysicalErrorKind,
  SCREEN_CAPTURE_FAILED: 'screen_capture_failed' as PhysicalErrorKind,
  OCR_UNAVAILABLE: 'ocr_unavailable' as PhysicalErrorKind,
  VLM_UNAVAILABLE: 'vlm_unavailable' as PhysicalErrorKind,
  ACTION_TIMEOUT: 'action_timeout' as PhysicalErrorKind,
  WINDOW_UNAVAILABLE: 'window_unavailable' as PhysicalErrorKind,
  UNAUTHORIZED: 'unauthorized' as PhysicalErrorKind,
  INTERNAL_ERROR: 'internal_error' as PhysicalErrorKind,
  // ΠΑΝ-128: 与 Python 端 errors.py ErrorKind 闭集对齐（additive —— 旧 kind 语义不变）
  DEVICE_UNREACHABLE: 'device_unreachable' as PhysicalErrorKind,
  BUSY: 'busy' as PhysicalErrorKind,
  TRANSPORT_ERROR: 'transport_error' as PhysicalErrorKind,
  CLIENT_TIMEOUT: 'client_timeout' as PhysicalErrorKind,
} as const;

/** D-5 物理执行方言的错误臂（D-7 Result 的 E 参数化） */
export interface PhysicalError {
  kind: PhysicalErrorKind;
  detail: string;
  delivery?: 'not_sent';
}

// ─── 1. 微服务响应信封（镜像 Python 端 success / failure）───

export interface MicroSuccess<T> {
  status: 'success';
  data: T;
  latency_ms: number;
}

export interface MicroFailure {
  status: 'failure';
  error: { kind: string; detail: string; delivery?: 'not_sent' };
  latency_ms: number;
}

export type MicroResponse<T> = MicroSuccess<T> | MicroFailure;

// ─── 2. 配置 ───

export interface PhysicalExecutionConfig {
  /** 微服务 Base URL —— UDS 模式：http+unix:///var/run/dsh-physical.sock/v1
   *  TCP 模式：http://127.0.0.1:8421/v1 */
  baseUrl: string;
  /** 单步墙钟上限（毫秒）—— 复用 D-7 PipelineConfig.attemptTimeoutMs */
  timeoutMs: number;
  /** Maximum age of cached health in milliseconds. Zero disables reuse. */
  healthCheckIntervalMs?: number;
  /** HMAC 密钥落盘路径（与 Python 端 auth.key_path 一致） */
  keyPath: string;
  /** Cap Token TTL（秒）—— 复用 Python 端 token_ttl_seconds */
  tokenTtlSeconds?: number;
  /** 本进程 PID（铸 token 时写入 payload；缺省 = process.pid） */
  pid?: number;
  /** 鉴权开关：false = 不发 X-Cap-Token（仅诊断模式，配合 Python 端 disabled 后端） */
  enableAuth?: boolean;
  /** 默认能力位图：缺省 = ALL_CAPS（全权 token） */
  defaultCaps?: readonly Capability[];
  /** Frontier Cross-Platform Runtime：缺省 false；开启后按 health 画像在派发前 fail closed */
  runtimeProfile?: boolean;
  /** Optional pre-negotiated service epoch for physical dispatch fencing. */
  dispatchFenceEpoch?: string;
  /** Authenticated health body from the service manager startup handshake. */
  initialHealth?: HealthInfo;
  /** Invalidate derived geometry and observations when discovery changes. */
  onHealthChange?: (snapshot: HealthInfo | null) => void;
}

// ─── 3. 能力位图（镜像 Python auth.ALL_CAPS）───

export type Capability =
  | 'click' | 'type' | 'scroll' | 'hotkey' | 'drag'
  | 'screenshot' | 'ui_tree' | 'switch_window' | 'shm_delete'
  // Φ 纪元（Φ-3）：动作-证据原子端点的独立能力位（一位一义；与 Python
  // auth.py 同步发版 —— 旧服务对未知位丢弃而非拒绝，收养兼容矩阵不受扰）
  | 'action' | 'input_hold'
  // ΠΑΝ-128（镜像 ΠΑΝ-25）：管理面能力位 —— shutdown 独立 admin 位（关停是
  // 最高权动作，与读写动作位隔离）；stats/input_events/devices 归 observe
  // （只读观测；input_events 是键盘 vk 审计流，敏感度独立于截图位）。
  // additive：既有九位语义不变；全权 token（ALL_CAPS）自此含新位。
  | 'admin' | 'observe';

export const ALL_CAPS: readonly Capability[] = [
  'click', 'type', 'scroll', 'hotkey', 'drag',
  'screenshot', 'ui_tree', 'switch_window', 'shm_delete',
  'action', 'input_hold',
  // ΠΑΝ-128: 与 Python auth.ALL_CAPS 闭集同源镜像（程序化对账：test/pan128.capContract.test.ts）
  'admin', 'observe',
] as const;

// ─── 4. 响应 DTO（镜像 Python 端 routes 响应）───

export type PhysicalExecutionFeature =
  | 'double_click'
  | 'pointer_modifiers'
  | 'expected_geometry'
  | 'expected_window_identity'
  | 'expected_control_identity'
  | 'region_hash_v2'
  | 'frame_evidence_hash'
  | 'click_frame_check'
  | 'frame_text'
  | 'surface_routing'
  | 'display_selection'
  | 'atomic_dry_run'
  | 'atomic_deadline'
  | 'input_holds'
  | 'effective_hotkey_snapshot'
  | 'ui_tree_source'
  | 'ui_tree_surface'
  | 'uia_value_verification'
  | 'guarded_edit'
  | 'guarded_edit_anchor';

export interface HealthInfo {
  status: 'ok';
  version: string;
  platform: 'darwin' | 'win32' | 'linux';
  python: string;
  screen: { width: number; height: number } | { error: string };
  capabilities: string[];
  switch_window_method: 'native' | 'hotkey_only' | 'unavailable';
  ui_funnel: {
    l1_tree: 'available' | 'unavailable';
    l2_ocr: 'available' | 'unavailable';
    l3_vlm: string;
    l3_arbitration_enabled: boolean;
  };
  screenshot_transport: 'shm' | 'mmap-file' | 'base64';
  /** 缺席表示旧服务；只有显式 true 才授权对应语义，未知/畸形值均 fail-closed。 */
  execution_features?: Partial<Record<PhysicalExecutionFeature, boolean>>;
  /** Additive service-level fencing capability and current process epoch. */
  dispatch_fencing?: boolean;
  /** Server revalidates X-Required-Features at the same boundary as the epoch. */
  dispatch_feature_check?: boolean;
  dispatch_fence_epoch?: string | null;
  /** W4-5：host/android surface 清单；旧服务缺席时画像诚实标记 unknown。 */
  surfaces?: {
    host: string[];
    android: string[];
    android_probed: boolean;
    android_degraded_reason?: string;
  };
  /** 控制器存在性清单；capabilities 位图不能被解释为控制器 availability。 */
  controllers?: string[];
  /** DPI 像素域申报；仅消费显式枚举，不推断坐标转换。 */
  pixel_domain?: { pixel_domain?: string; [key: string]: unknown };
  /** ΠΑΝ-128: auth 面增补 attestation_mode（镜像 Python 端 auth.attestation_mode()
   *  的诚实形态申报：proc_* / win_* 为真实信号，loopback_hmac_only 为降级）。
   *  可选字段 —— 旧服务无此键照常工作（防御解析容忍缺席）。
   *  ΠΑΝ-127: 注释内星斜线序列曾提前终结块注释致 tsc 解析失败——已改写
   *  （纯注释文本修复，行为零变化）。 */
  auth: { pid_attestation: boolean; capability_token: boolean; attestation_mode?: string };
}

export interface ClickResult {
  pixel: { x: number; y: number };
  screen: { width: number; height: number };
}

/** UIA 焦点控件 ValuePattern/TextPattern 的隐私安全核验；绝不包含控件文本。 */
export interface FocusValueMatchInfo {
  available: boolean;
  matched?: boolean;
  reason?: string;
  control_type?: string | null;
  source?: 'value-pattern' | 'text-pattern';
}

export interface EditAnchor {
  label: string;
  side: 'right' | 'below';
  box: [number, number, number, number];
}

export interface EditTarget {
  anchor?: EditAnchor;
  label: string;
  expected: string;
  box: [number, number, number, number];
}

export interface EditInspection {
  available: boolean;
  fields?: { token: string; state: 'empty' | 'matched' | 'other'; focused: boolean }[];
}

export interface TypeResult {
  typed_chars: number;
  /** 仅 verify_value=true 时在场；缺席/异常由 available=false 诚实申报。 */
  value_match?: FocusValueMatchInfo;
}
export interface ScrollResult { scrolled: number; }
export interface HotkeyResult { pressed: string[]; }
export interface DragResult {
  start_pixel: { x: number; y: number };
  end_pixel: { x: number; y: number };
}

export interface InputHoldResult {
  hold_id: string | null;
  kind: 'key' | 'mouse';
  target: string;
  ttl_ms: number;
  held: boolean;
  dry_run: boolean;
}

export interface ActiveInputHold {
  hold_id: string;
  kind: 'key' | 'mouse';
  target: string;
  ttl_ms: number;
  remaining_ms: number;
}

export interface InputHoldAuditEntry {
  audit_seq: number;
  event: string;
  hold_id: string;
  kind: 'key' | 'mouse';
  target: string;
  ttl_ms: number;
  reason?: string;
  error?: string;
}

export interface ReleaseHoldResult {
  hold_id: string;
  released: boolean;
  reason: string;
}

export interface ReleaseAllHoldsResult {
  released: number;
  hold_ids: string[];
  reason: string;
}

/** 移动鼠标（无点击）—— Z-1 交互性探针的悬停躯体 */
export interface MoveResult {
  pixel: { x: number; y: number };
}

/**
 * 当前全局光标形态 —— OS 对「指针下是什么」的原生判决。
 * hand=可点击热区；ibeam=可选择文本（正文/聊天消息）；
 * arrow/custom=未知（原生按钮常保持箭头，需悬停重绘旁证）。
 */
export interface CursorKindInfo {
  kind: 'arrow' | 'ibeam' | 'hand' | 'wait' | 'busy' | 'resize' | 'cross'
    | 'unavailable' | 'hidden' | 'custom' | 'error' | 'unsupported';
  handle?: number;
  detail?: string;
  platform?: string;
}

/**
 * UIA 单点结构查询（Z-1 第三通道：判别力天花板）。
 * classification：control=命中交互控件（含祖先链）；text=Text/Edit/Document
 * 且无交互祖先；unknown=Pane/Custom 等（交回悬停双通道）；
 * unavailable=库缺席/COM 失败/l1 门控关闭。
 */
export interface HitTestResult {
  control_token?: string;
  available: boolean;
  /** IsEnabled of the matched interactive ancestor, otherwise the leaf. */
  enabled?: boolean;
  control_type?: string | null;
  name?: string;
  matched_depth?: number | null;
  chain?: Array<{ type: string; name: string; depth: number }>;
  classification: 'control' | 'text' | 'unknown' | 'unavailable';
  reason?: string;
  pixel?: { x: number; y: number };
}

/** R31（D-G80 治本）：UIA 焦点元素包围盒 —— 归一化 [0,1]（J 纪元坐标方言）。
 *  available=false 时 reason 在场（库缺席/COM 失败/无焦点/退化矩形 —— 诚实缺席）。 */
export interface FocusRectInfo {
  available: boolean;
  reason?: string;
  control_type?: string | null;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface ScreenshotCoordinateMap {
  x: number;
  y: number;
  width: number;
  height: number;
  screen_width: number;
  screen_height: number;
}

export interface ScreenshotResult {
  exact_frame_id?: string;
  capture_phases?: { source: 'dxgi-present' | 'dxgi-repeat' | 'dxgi-idle' | 'pixels'; grab_ms: number; identity_ms: number; compose_ms: number; encode_ms: number };
  coordinate_map?: ScreenshotCoordinateMap;
  /** Opaque primary-screen reference for an in-lock final pixel check. */
  click_frame?: string;
  transport: 'shm' | 'mmap-file' | 'base64' | 'none';
  /** shm 模式：shm 对象名；mmap-file 模式：文件路径；base64 模式：空串 */
  name: string;
  size: number;
  shape: [number, number, number]; // [height, width, channels]
  dtype: string;
  stride: number;
  format: string;
  width: number;
  height: number;
  captured_at: number;
  /** 仅 base64 模式：内联图像字节 */
  image_base64: string;
  /** ── D-1 工具层接线扩展（服务端计算，无原生图像依赖）── */
  /** 干净帧（无叠加层）dHash —— 变化门控 / 前后对比 */
  dhash?: string | null;
  /** 干净帧 pHash（DCT 频谱第二指纹） */
  phash?: string | null;
  /** want_region_hash 请求的区域 dHash */
  region_dhash?: string | null;
  /** gate 命中（屏幕未变）—— 此时无图像句柄 */
  unchanged?: boolean;
  /** keep_frame 帧环 id（frame_stats / frame_diff 的引用锚） */
  frame_id?: number | null;
  frame_count?: number;
  /** Y-1/Y-2：块级梯度熵显著度（zones 热点区/blocks 网格熵/stats） */
  salience?: SalienceMap | null;
  /**
   * R32（任务栏自动隐藏方差收口）：主屏缺省捕获捎带的任务栏地真 —— 服务端
   * 仅在病态（auto-hide 且当前不在屏）才附键；可见/未启用/通道缺席 ⇒ 键缺席
   * （兼容铁律：非病态机器响应字节不变）。零新端点：搭 /take_screenshot 车。
   */
  taskbar?: TaskbarInfo | null;
}

/** R32：任务栏地真（Win32 SHAppBarMessage + Shell_TrayWnd，python 侧 taskbar.py）。
 *  PII 律：恰两布尔 —— 零窗口文本（标题可含用户名/固定应用清单）。 */
export interface TaskbarInfo {
  auto_hide: boolean;
  visible: boolean;
}

/** 块级梯度熵显著度图（服务端 PIL 计算） */
export interface SalienceMap {
  zones: Array<{ x: number; y: number; width: number; height: number; entropy: number }>;
  blocks: number[];
  stats: { mean: number; std: number; max: number };
}

/**
 * Ψ 纪元（Ψ-1 脊髓反射下沉）：/v1/wait_stable 响应信封。
 *
 * 稳定轮询在服务端自旋 —— 一次往返 = 稳定等待 + 最终证据帧。
 * ``stable_distance`` 是脊髓判稳时的相邻帧汉明距离（回传以喂 Node 侧噪声底
 * 标定器，E5 的免费 H0 样本流不断供）；``stable=false`` = 超时未收敛
 * （终帧指纹仍如实携带 —— 与旧客户端轮询循环的语义逐位一致）。
 */
export interface WaitStableResult {
  /** 是否在 max_wait_ms 内判稳 */
  stable: boolean;
  /** 终帧（稳定帧或超时时刻最后一帧）dHash */
  dhash: string | null;
  /** 稳定帧 pHash（仅 stable=true 时携带） */
  phash?: string | null;
  /** want_region_hash 请求的区域 dHash（仅 stable=true 时携带） */
  region_dhash?: string | null;
  /** Σ-2（0.8.0）：want_region_hash2 请求的第二区域 dHash（拖拽终点） */
  region_dhash2?: string | null;
  /** keep_frame 帧环 id（仅 stable=true 且请求时携带） */
  frame_id?: number | null;
  frame_count?: number;
  /** 判稳时刻的相邻帧汉明距离（stable=false 时 null） */
  stable_distance: number | null;
  /** 实际执行的轮询次数 */
  polls: number;
  /** 服务端单调钟耗时（ms） */
  elapsed_ms: number;
}

// ─── Φ 纪元（Φ-3 运动通路髓鞘化）：动作-证据原子响应 ───

/** 原子动词全集（Σ 统合纪元后五动词全编 —— 与 Python _ATOMIC_VERBS 镜像） */
export type AtomicVerb = 'click_mouse' | 'scroll_page' | 'press_hotkey' | 'type_text' | 'drag_mouse';

/** D-G181：工具新鲜几何读值与全显示器布局指纹（服务端锁内独立复核）。 */
export interface ExpectedScreenGeometry {
  width: number;
  height: number;
  displayKey?: string;
}

/** 原子帧指纹（before/after 同构 —— 双帧各一份） */
export interface AtomicFramePrints {
  dhash: string | null;
  phash: string | null;
  region_dhash: string | null;
  /** Σ-2：第二区域指纹（拖拽终点区 —— before/after 同帧携带，输运三元组用） */
  region_dhash2?: string | null;
  frame_id: number | null;
}

/** /v1/action 响应（镜像 python_service/dsh_physical/atomic.py） */
export interface AtomicActionResult {
  verb: AtomicVerb;
  /** 动词常规回执（与各动词端点 body 逐字段一致） */
  receipt: Record<string, unknown>;
  /** 动作前帧指纹（与动作在同一 io_lock 临界区内配对 —— 因果纯度） */
  before: AtomicFramePrints;
  /** Ψ-1 判稳信封：稳定帧即证据帧 */
  after: WaitStableResult;
}

export interface UIElement {
  control_token?: string;
  source: 'L1-tree' | 'L2-ocr' | 'L3-vlm' | null;
  role: string;
  name: string;
  state?: 'enabled' | 'disabled' | 'masked' | 'checked' | 'unchecked' | null;
  /** tabitem/listitem/treeitem 的真实选中态；缺席/null = 不可用，不能由 enabled 或屏幕变化推断 */
  selected?: boolean | null;
  rect: { x: number; y: number; width: number; height: number };
  /** 感-3①：词级置信度 [0,1]（L2-ocr 专属；缺席 = 旧版服务未传 —— 消费方回退出册值）。
   *  融合注（缝隙闭合/PyS）：python 端 RapidOCR 已夹取 [0,1]；越界值消费方按
   *  消毒律自夹。L1/L3 路径无分数 ⇒ 键缺席（诚实方言）。 nullable 超集保留
   *  （本地感-3① 的 null 臂 —— 防御解析容忍缺席/null 两态）。 */
  score?: number | null;
  /** Windows OCR 在两个缩放视图中读到相同标签时测得的框交并比。 */
  score_kind?: 'cross-scale-iou';
}

export interface WaitChangeResult {
  changed: boolean;
  dhash: string | null;
  distance: number | null;
  elapsed_ms: number;
}

export const OCR_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const OCR_IMAGE_MAX_PIXELS = 32_000_000;
export const OCR_IMAGE_MAX_SIDE = 8192;

export interface FrameTextQuery {
  click_frame: string;
  keyword: string;
  row_label?: string;
  card_label?: string;
  expected_window_id?: string;
  require_control?: true;
}

export type FrameTextResult = { frame_id: number; view: [number, number, number, number] } & (
  | { status: 'located'; point: [number, number]; target_frame: string; control_check?: 'bound' }
  | { status: 'invalid_query' | 'owner_missing' | 'owner_ambiguous' | 'target_missing' | 'target_ambiguous' | 'uncertain' | 'control_conflict' | 'control_unavailable' }
);

export interface OcrImageResult {
  image_sha256: string;
  width: number;
  height: number;
  elements: UIElement[];
}

export interface UiTreeResult {
  elements: UIElement[];
  funnel_depth: 'L1' | 'L2' | 'L3' | 'empty';
  fault: { source: 'L1' | 'L2' | 'L3'; detail: string } | null;
  captured_at: number;
  l3_invoked: boolean;
}

export interface SwitchWindowResult {
  /** Only set by the Windows exact-id route after native foreground readback. */
  activation?: 'direct' | 'delayed' | 'fallback' | 'late-fallback' | 'reacquired';
  method: 'native' | 'hotkey_only';
  matched: string | null;
  keyword: string;
  window_id?: string;
  next_step?: string;
}

export interface NativeWindowRect {
  /** Physical pixels in the full virtual-desktop coordinate system. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * R2-3（焦点保卫）：前台窗口只读探测的结果契约。
 * title=null ⇒ 标题不可读；若 window_id 仍在，稳定身份仍可用于点击绑定。
 * 两者皆缺席才是无前台窗口可读（桌面焦点/枚举拒绝），调用方绝不猜标题。
 */
export interface ActiveWindowResult {
  method: 'native';
  title: string | null;
  /** macOS：前台窗口所属进程名；与标题联合区分同进程多窗口。 */
  process_name?: string | null;
  /** Windows HWND、X11 window id 或 macOS System Events window id；不可读时缺席。 */
  window_id?: string;
  /** Windows：当前窗口的 owner HWND；仅真实读取成功时出现。 */
  owner_window_id?: string;
  /** Windows：UIA WindowPattern.IsModal；仅真实读取成功时出现。 */
  is_modal?: boolean;
  /** Physical virtual-desktop rectangle; present only after a successful native read. */
  rect?: NativeWindowRect;
  /** Canonical host surface containing the window; never inferred from title or process. */
  surface?: string;
}

/** D-G59：规范原生窗口身份（Windows HWND、X11 window id 或 macOS window id）。 */
export function isCanonicalNativeWindowId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(win32|x11|macos):([1-9][0-9]{0,9})$/.exec(value);
  return match !== null && Number.parseInt(match[2], 10) <= 0xFFFFFFFF;
}

/** D-G59：只读窗口清单条目；title=null 保留空标题窗口的稳定身份。 */
export interface WindowInfo {
  window_id: string;
  title: string | null;
  process_id?: number;
  /** Decimal Windows FILETIME, intentionally never converted to number. */
  process_started?: string;
  parent_process_id?: number;
  process_name?: string;
  process_path?: string;
  /** Physical virtual-desktop rectangle; best-effort per window. */
  rect?: NativeWindowRect;
  /** Canonical host surface from MonitorFromWindow; best-effort per window. */
  surface?: string;
}

export interface ListWindowsResult {
  method: 'native';
  windows: WindowInfo[];
}

/**
 * ScreenshotHandle 的结构化契约 —— 用于接口定义（避免循环 import）。
 *
 * 真实实现见 `screenshotHandle.ts` 的 `ScreenshotHandle` 类（含 FinalizationRegistry 兜底）。
 * 本接口仅声明调用方需可见的最小表面：read / stream / transfer / release / meta / released。
 *
 * 注：未声明 `[Symbol.asyncDispose]`（`using` 语法需 TS 5.2+，现行 5.9.3 已满足）；
 * 显式 release() 即可。ΑΩ-R34：旧注释「升级 TS 版本后可补充」的版本前提已过时 ——
 * 是否补充 asyncDispose 属行为面决定，本接口维持未声明（零回归，不破坏接口）。
 */
export interface ScreenshotHandleLike {
  readonly meta: Readonly<ScreenshotResult>;
  readonly released: boolean;
  read(): Promise<Buffer>;
  stream(): AsyncGenerator<Buffer, void, void>;
  transfer(): Promise<Buffer>;
  release(): Promise<void>;
}

// ─── 5. 适配器接口（D-7 ExecutionStation 的物理躯体对偶）───

export interface PhysicalExecutionAdapter {
  /** 加载层方法（《异常诚实分层契约》第一条）：失败 throw */
  configure(config: PhysicalExecutionConfig): void;

  /**
   * 预热：异步加载 HMAC 密钥。
   *
   * 加载层方法：configure 末尾 fire-and-forget 启动密钥加载，
   * 调用方可显式 ``await adapter.init()`` 确保就绪；未就绪时 call 内 await 兜底。
   * 失败入 Result.error（运行层降级路径，不抛错）。
   */
  init(): Promise<Result<void, PhysicalError>>;

  /** 启动期探活 —— Result 降级，永不抛错 */
  health(fresh?: boolean, signal?: AbortSignal): Promise<Result<HealthInfo, PhysicalError>>;

  /** Frontier Cross-Platform Runtime 观察面；旧适配器可缺席。 */
  runtimeProfile?(): RuntimeProfile | null;

  // 下列方法均运行层（异常诚实第二条）：永不抛错，失败入 Result.error
  // ΠΑΝ-64（止损链断裂修复）：全部动作方法增补可选 signal（ExecutionOrder.signal
  // 的下游通道 —— 与内部超时组合断流，消灭「超时后幽灵动作落地」）；
  // 兼容式可选字段，缺席 ⇒ 请求字节与现状等同（兼容铁律）。
  clickMouse(args: { x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: 1 | 2; dryRun?: boolean; surface?: string; signal?: AbortSignal; modifiers?: PointerModifier[]; expectedGeometry?: ExpectedScreenGeometry; expectedWindowId?: string; expectedControlToken?: string; expectedClickFrame?: string }):
    Promise<Result<ClickResult, PhysicalError>>;
  typeText(args: { text: string; clearFirst?: boolean; dryRun?: boolean; surface?: string; signal?: AbortSignal; expectedWindowId?: string; verifyValue?: boolean }):
    Promise<Result<TypeResult, PhysicalError>>;
  scrollPage(args: { direction: 'up' | 'down' | 'left' | 'right'; amount: number; dryRun?: boolean; surface?: string; signal?: AbortSignal }):
    Promise<Result<ScrollResult, PhysicalError>>;
  pressHotkey(args: { keys: string[]; dryRun?: boolean; surface?: string; signal?: AbortSignal; expectedWindowId?: string }):
    Promise<Result<HotkeyResult, PhysicalError>>;
  holdKey(args: { key: string; ttlMs?: number; dryRun?: boolean; signal?: AbortSignal }):
    Promise<Result<InputHoldResult, PhysicalError>>;
  holdMouse(args: { button?: 'left' | 'right' | 'middle'; ttlMs?: number; dryRun?: boolean; signal?: AbortSignal }):
    Promise<Result<InputHoldResult, PhysicalError>>;
  releaseHold(args: { holdId: string; signal?: AbortSignal }):
    Promise<Result<ReleaseHoldResult, PhysicalError>>;
  releaseAllHolds(args: { reason?: string; signal?: AbortSignal }):
    Promise<Result<ReleaseAllHoldsResult, PhysicalError>>;
  getInputHolds(signal?: AbortSignal):
    Promise<Result<ActiveInputHold[], PhysicalError>>;
  getInputHoldAudit(signal?: AbortSignal):
    Promise<Result<InputHoldAuditEntry[], PhysicalError>>;
  dragMouse(args: {
    start: { x: number; y: number };
    end: { x: number; y: number };
    dryRun?: boolean;
    surface?: string;
    signal?: AbortSignal;
    modifiers?: PointerModifier[];
    expectedGeometry?: ExpectedScreenGeometry;
    expectedWindowId?: string;
  }): Promise<Result<DragResult, PhysicalError>>;
  /** 移动鼠标（无点击）—— Z-1 交互性探针的悬停躯体（归一化坐标） */
  moveMouse(args: {
    x: number; y: number; durationMs?: number; dryRun?: boolean; signal?: AbortSignal;
  }): Promise<Result<MoveResult, PhysicalError>>;
  takeScreenshot(args?: {
    exactFrameRef?: string;
    format?: 'png' | 'jpeg';
    quality?: number;
    region?: { x: number; y: number; width: number; height: number };
    overlay?: Record<string, unknown>;
    maxWidth?: number;
    upscale?: number;
    wantHashes?: boolean;
    wantRegionHash?: { x: number; y: number; r: number };
    gate?: { dhashRef: string; distance: number };
    keepFrame?: boolean;
    keepEvidence?: boolean;
    captureWindowId?: string;
    metaOnly?: boolean;
    wantSalience?: boolean;
    /** W4-5 surface routing for capture/probe; undefined preserves legacy request bytes. */
    surface?: string;
  }): Promise<Result<ScreenshotResult, PhysicalError>>;
  /** 截图并返回 RAII 资源句柄 —— 调用方无需自行管 readShm/releaseShm */
  takeScreenshotHandle(args?: {
    format?: 'png' | 'jpeg';
    quality?: number;
    region?: { x: number; y: number; width: number; height: number };
  }): Promise<Result<ScreenshotHandleLike, PhysicalError>>;
  /**
   * Ψ 纪元（Ψ-1）：settle 轮询下沉 —— 一次往返 = 稳定等待 + 最终证据帧。
   * 旧服务（<0.6.0）无此端点 ⇒ 失败入 Result，调用方回退客户端轮询循环
   * （版本偏斜的诚实降级，与 hitTestBatch 同律）。
   */
  waitStable(args?: {
    pollMs?: number;
    maxWaitMs?: number;
    tolerance?: number;
    wantRegionHash?: { x: number; y: number; r: number } | null;
    keepFrame?: boolean;
  }): Promise<Result<WaitStableResult, PhysicalError>>;
  /** 感-4：事件源 —— 阻塞等待屏幕偏离参考指纹（推语义；握手律见 python 端） */
  waitChange(args?: {
    referenceDhash?: string | null;
    minDistance?: number;
    timeoutMs?: number;
    pollMs?: number;
  }): Promise<Result<WaitChangeResult, PhysicalError>>;
  /**
   * Φ 纪元（Φ-3）→ Σ 纪元（Σ 统合）：动作-证据原子 —— 前帧→动作→判稳→
   * 证据帧同锁一次往返。旧服务（<0.7.0）无此端点 ⇒ 失败入 Result，调用方
   * 回退三段旧路（版本偏斜的诚实降级，与 waitStable 同律）；0.7.0 旧服务
   * 不认 type_text/drag_mouse 动词与第二区域 ⇒ 同律回退（Σ 新动词走
   * wideMyelin 门先行裁决，不打无效端点）。
   */
  atomicAction(args: {
    verb: AtomicVerb;
    params: Record<string, unknown>;
    pollMs?: number;
    maxWaitMs?: number;
    tolerance?: number;
    wantRegionHash?: { x: number; y: number; r: number } | null;
    /** Σ-2：第二区域（拖拽终点）—— 输运三元组的协议通道（0.8.0） */
    wantRegionHash2?: { x: number; y: number; r: number } | null;
    keepFrame?: boolean;
    expectedEffectiveKeys?: string[];
    /** D-G181：可选几何期望；生产 click/drag 必传，缺席保持旧请求形状。 */
    expectedGeometry?: ExpectedScreenGeometry;
    expectedWindowId?: string;
  }): Promise<Result<AtomicActionResult, PhysicalError>>;
  frameText?(query: FrameTextQuery): Promise<Result<FrameTextResult, PhysicalError>>;
  ocrImage(args: { imageBase64: string; signal?: AbortSignal }):
    Promise<Result<OcrImageResult, PhysicalError>>;
  getUiTree(args?: {
    source?: 'auto' | 'tree' | 'ocr' | 'vlm';
    surface?: string;
    region?: { x: number; y: number; width: number; height: number };
    funnelCeiling?: 'L1' | 'L2' | 'L3';
    /** 执-2（0.9.0）：L1 预算深树（缺省 false = 顶层骨架旧行为） */
    deepL1?: boolean;
    /** 精确原生窗口作用域；仅 Windows UIA 支持 win32:<HWND>。 */
    windowId?: string;
    /** 外部止损信号（流水线感知步超时 abort）—— 与内部超时组合断流 */
    signal?: AbortSignal;
  }): Promise<Result<UiTreeResult, PhysicalError>>;
  switchWindow(args: { keyword: string; signal?: AbortSignal }):  // ΠΑΝ-64：动作方法同律增补 signal
    Promise<Result<SwitchWindowResult, PhysicalError>>;
  /** D-G59：稳定窗口 ID 精确切窗；旧适配器/服务缺席 ⇒ 调用方诚实降级。 */
  switchWindowById?(args: { windowId: string; signal?: AbortSignal }):
    Promise<Result<SwitchWindowResult, PhysicalError>>;
  /** D-G59：只读窗口清单（稳定 ID、标题、进程名与可读路径）。 */
  getWindows?(): Promise<Result<ListWindowsResult, PhysicalError>>;
  /** R2-3（焦点保卫）：前台窗口标题只读探测（type_text 前置校验的数据源） */
  getActiveWindow(): Promise<Result<ActiveWindowResult, PhysicalError>>;

  // ─── 感知辅助端点（D-1 工具层接线 —— 只读，与截图同能力位）───
  /** 当前鼠标位置（全屏像素）—— SoM 准星与多屏感知的数据源 */
  getCursor(): Promise<Result<{ x: number; y: number }, PhysicalError>>;
  /** 当前全局光标形态（hand/ibeam/arrow/...）—— Z-1 交互性探针的 OS 判决通道 */
  getCursorKind(): Promise<Result<CursorKindInfo, PhysicalError>>;
  /** UIA 单点结构查询 —— Z-1 第三通道（结构层判决，零物理副作用） */
  hitTest(args: { x: number; y: number }): Promise<Result<HitTestResult, PhysicalError>>;
  /** R31（D-G80 治本）：UIA 焦点元素包围盒（只读零副作用；旧服务无此端点 ⇒
   *  transport 失败，调用方落鼠标兜底旧路 —— 版本偏斜诚实降级）。 */
  focusRect(): Promise<Result<FocusRectInfo, PhysicalError>>;
  /**
   * Ω 纪元（Ω-5）：批量 UIA 结构查询 —— Z-1 第一遍的往返合并。
   * 结果数组与入参点序一一对应；旧服务（<0.5.0）无此端点 ⇒ invalid_args/
   * transport 失败，调用方回退逐点 hitTest（版本偏斜的诚实降级）。
   */
  hitTestBatch(args: { points: Array<{ x: number; y: number }> }): Promise<Result<{ results: HitTestResult[] }, PhysicalError>>;
  /** 显示器清单（全屏虚拟坐标系） */
  getDisplays(): Promise<Result<{
    displays: Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }>;
  }, PhysicalError>>;
  /** 缓存帧区域统计（物理规则 / popup 几何传感的躯体） */
  frameStats(frameId: number, regions: Array<{
    x: number; y: number; width: number; height: number;
  }>): Promise<Result<{ frame_id: number; stats: Array<{ mean: number | null; stdev: number | null }> }, PhysicalError>>;
  /** 原截图干净全分辨率证据帧的区域指纹（与全屏 click 预验同尺）。 */
  frameRegionHash?(frameId: number, region: { x: number; y: number; r: number }): Promise<Result<{
    frame_id: number; region_dhash: string;
  }, PhysicalError>>;
  /** 缓存帧行亮度序列（内容平移检测） */
  frameRowmeans(frameId: number, grid?: number): Promise<Result<{
    frame_id: number; rows: number[];
  }, PhysicalError>>;
  /** 两缓存帧差分 → 变化区域清单 + 可选红框标注 JPEG(base64) */
  frameDiff(args: {
    frameA: number; frameB: number; block?: number; annotate?: boolean;
  }): Promise<Result<{
    frame_a: number; frame_b: number;
    changed_regions: Array<{ x: number; y: number; width: number; height: number }>;
    region_count: number; block_threshold: number;
    annotated_image_base64?: string;
  }, PhysicalError>>;

  /** 显式释放 shm 对象（Node 端读完截图后调用） */
  releaseShm(name: string): Promise<Result<{ released: boolean }, PhysicalError>>;

  /** 生命周期归零 */
  reset(): void;
}

// ─── 6. SandboxAction 路由契约（D-7 SandboxAction → 微服务调用）───

export interface PhysicalActionRouter {
  /** 运行层方法：永不抛错 —— 失败入 ExecutionResult.failure。
   *  ΠΑΝ-64（止损链断裂修复）：第三可选参 signal —— 编排器 ExecutionOrder.signal
   *  经 d7HostPort → dispatch → adapter 动作方法 → microFetch 直达 HTTP 层断流。
   *  兼容式可选参数：既有两参调用方零改动（signal 缺席 ⇒ 旧路径逐字节）。 */
  dispatch(action: SandboxAction, seq: number, signal?: AbortSignal): Promise<ExecutionResult>;
}
