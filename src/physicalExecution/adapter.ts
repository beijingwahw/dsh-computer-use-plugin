// src/physicalExecution/adapter.ts
// W6-2 结构性保留（doctor smell.over-engineering 登记）：单一传输适配器类 —— capToken 鉴权/微取/生命周期共享同一 AdapterState 私有状态机；方法级拆分须跨模块外泄私有状态，安全面风险 > 拆分收益。
// D-5 物理执行适配器 —— PhysicalExecutionAdapter 主类实现。
//
// 职责（造物主契约 Step 1）：
//   - Node 端只负责 HTTP 通信和类型转换
//   - 异步 HTTP 请求 + 严格受 D-7 attemptTimeoutMs 控制（零阻塞铁律）
//   - 实现超时降级和 Result<T> 包装（异常诚实铁律）
//
// 接口对接：
//   - 上游：D-7 ExecutionStation.execute(ExecutionOrder) → 通过 PhysicalActionRouter
//   - 下游：Python 微服务（FastAPI + UDS + Cap Token）
//
// 铁律对齐：
//   - 加载层 configure：失败 throw，拒绝带病上线
//   - 预热 init：异步加载 HMAC 密钥（configure 末尾 fire-and-forget，call 内 await 兜底）
//   - 运行层 health/clickMouse/typeText/...：永不抛错，失败入 Result.error
//   - 契约驱动：所有跨进程通信为强类型 JSON Payload
import type { PointerModifier } from '../pointerModifiers.js';
import type {
  ActiveWindowResult, ActiveInputHold, AtomicActionResult, ClickResult, CursorKindInfo, DragResult, ExpectedScreenGeometry, HealthInfo, HitTestResult, HotkeyResult,
  InputHoldAuditEntry, InputHoldResult,
  ListWindowsResult,
  FrameTextQuery, FrameTextResult, MoveResult, OcrImageResult, PhysicalError, PhysicalExecutionAdapter, PhysicalExecutionConfig, PhysicalExecutionFeature, Result,
  ReleaseAllHoldsResult, ReleaseHoldResult,
  ScreenshotResult, ScrollResult, SwitchWindowResult, TypeResult, UiTreeResult,
  WaitStableResult,
  WaitChangeResult,
} from './contracts.js';
import { ALL_CAPS, PhysicalErrorKind } from './contracts.js';
import { ensureKey, mintToken, mintNonce } from './capToken.js';
import { microFetch, parseUnixBaseUrl, type HttpClientConfig } from './httpClient.js';
import { isPhysicalInput } from '../ioMutex.js';
import { ScreenshotHandle } from './screenshotHandle.js';
import {
  RuntimeProfileMachine,
  evaluateRuntimeEndpoint,
  isRuntimeProfiledEndpoint,
  type RuntimeProfile,
  type RuntimeRouteIssue,
} from './runtimeProfile.js';

/** Cap Token 提前刷新阈值（避免请求时刻过期） */
const TOKEN_REFRESH_MARGIN_MS = 5_000;

const WINDOW_IDENTITY_VERBS: ReadonlySet<string> = new Set([
  'click_mouse', 'type_text', 'drag_mouse', 'press_hotkey',
]);

function invalidWindowIdentity(detail: string): PhysicalError {
  return { kind: PhysicalErrorKind.INVALID_ARGS, detail, delivery: 'not_sent' };
}

function runtimeProfileError(path: string, issue: RuntimeRouteIssue): PhysicalError {
  const kind = issue === 'invalid-profile' || issue === 'feature-unavailable'
    ? PhysicalErrorKind.INVALID_STATE
    : issue === 'window-switch-unavailable'
      ? PhysicalErrorKind.WINDOW_UNAVAILABLE
      : PhysicalErrorKind.INVALID_ARGS;
  return { kind, detail: `runtime profile rejected ${path}: ${issue}`, delivery: 'not_sent' };
}

function validateWindowIdentity(surface: string | undefined, expectedWindowId: unknown): PhysicalError | null {
  if (expectedWindowId === undefined) return null;
  if (typeof expectedWindowId !== 'string') {
    return invalidWindowIdentity('expected_window_id must be a string');
  }
  if (surface?.startsWith('android:')) {
    return invalidWindowIdentity('expected_window_id is a host window identity and cannot be used on an Android surface');
  }
  return null;
}

function validClickFrame(token: unknown): token is string {
  return typeof token === 'string' && /^[a-f0-9]{32}$/.test(token);
}

function validateAtomicWindowIdentity(
  verb: string,
  params: Record<string, unknown>,
  expectedWindowId: unknown,
): PhysicalError | null {
  const paramsIdentity = params.expected_window_id;
  if ((expectedWindowId !== undefined && typeof expectedWindowId !== 'string')
      || (paramsIdentity !== undefined && typeof paramsIdentity !== 'string')) {
    return invalidWindowIdentity('expected_window_id must be a string');
  }
  if (expectedWindowId === undefined && paramsIdentity === undefined) return null;
  if (!WINDOW_IDENTITY_VERBS.has(verb)) {
    return invalidWindowIdentity(`expected window identity is not valid for ${verb}`);
  }
  if (expectedWindowId !== undefined && paramsIdentity !== undefined && expectedWindowId !== paramsIdentity) {
    return invalidWindowIdentity('conflicting expected_window_id values in atomic action');
  }
  return validateWindowIdentity(typeof params.surface === 'string' ? params.surface : undefined,
    expectedWindowId ?? paramsIdentity);
}

/** W4-5 移动 Surface：/v1/devices 响应体（镜像 Python 端 AndroidController.list_devices）。
 *  impl 侧类型面（Σ-5 的 display 同型 —— 契约层 contracts.ts 不动）。 */
export interface DeviceInventory {
  devices: Array<{
    serial: string;
    state: string;
    surface_id: string;
    resolution: { width: number; height: number } | null;
  }>;
  degraded: boolean;
  reason?: string;
}

type OcrResponse = Result<OcrImageResult, PhysicalError>;
type OcrWaiter = (response: OcrResponse) => void;
type OcrRequest = { controller: AbortController; readers: Set<OcrWaiter> };

function cancelledOcr(): OcrResponse {
  return { ok: false, error: { kind: PhysicalErrorKind.CLIENT_TIMEOUT, detail: 'OCR read cancelled' } };
}

type Rejection = { ok: false; error: PhysicalError };

function notSent(detail: string, kind = PhysicalErrorKind.INVALID_STATE): Rejection {
  return { ok: false, error: { kind, detail, delivery: 'not_sent' } };
}

function cancelledWait(): Rejection {
  return notSent('request cancelled or expired before dispatch', PhysicalErrorKind.CLIENT_TIMEOUT);
}

// Authentication and discovery are shared. The signal and deadline belong to
// one waiter only, and neither can retire another caller's in-flight probe.
function waitForPreflight<T>(promise: Promise<T>, signal?: AbortSignal, deadline?: number): Promise<T | Rejection> {
  if (!signal && deadline === undefined) return promise;
  if (signal?.aborted || (deadline !== undefined && performance.now() >= deadline)) return Promise.resolve(cancelledWait());
  return new Promise<T | Rejection>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    };
    const cancel = () => { cleanup(); resolve(cancelledWait()); };
    signal?.addEventListener('abort', cancel, { once: true });
    if (deadline !== undefined) {
      timer = setTimeout(cancel, Math.min(2_147_483_647, Math.max(1, Math.ceil(deadline - performance.now()))));
      timer.unref?.();
    }
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}

function validEpoch(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

// Break all joins before aborting. An old completion must never evict a new
// request or return an observation made under a prior configuration.
function closeOcrRequests(state: AdapterState | null): void {
  if (!state) return;
  const pending = [...state.ocrRequests.values()];
  state.ocrRequests.clear();
  for (const request of pending) {
    for (const reply of request.readers) reply(cancelledOcr());
    request.controller.abort();
  }
}

/** 适配器内部状态 */
interface DispatchContext {
  generation: number;
  epoch: string | null | undefined;
  info?: HealthInfo;
}

interface AdapterState {
  ocrRequests: Map<string, OcrRequest>;
  config: PhysicalExecutionConfig;
  httpClientConfig: HttpClientConfig;
  /** HMAC 密钥加载 Promise（init 期间填充，后续业务调用 await 兜底） */
  keyPromise: Promise<Uint8Array> | null;
  /** HMAC 密钥（keyPromise resolve 后缓存） */
  key: Uint8Array | null;
  /** 当前持有的 Cap Token（带过期时间） */
  token: { value: string; expiresAt: number } | null;
  /** 最近一次 health 缓存（避免频繁探活） */
  healthCache: { info: HealthInfo; fetchedAt: number } | null;
  /** 同一适配器内的 fresh health 单飞，避免并发语义检查重复占用往返。 */
  healthProbePromise: Promise<Result<HealthInfo, PhysicalError>> | null;
  fenceRequired: boolean;
  generation: number;
  /** Frontier Cross-Platform Runtime；缺省 null = 零画像、零额外探活。 */
  runtimeProfile: RuntimeProfileMachine | null;
}

export class PhysicalExecutionAdapterImpl implements PhysicalExecutionAdapter {
  private state: AdapterState | null = null;

  /** 加载层方法（《异常诚实分层契约》第一条）：失败 throw —— 拒绝带病上线 */
  configure(config: PhysicalExecutionConfig): void {
    const errors: string[] = [];
    if (!config.baseUrl || !/^(http|http\+unix):\/\//.test(config.baseUrl)) {
      errors.push(`baseUrl must start with http:// or http+unix://, got ${config.baseUrl}`);
    }
    // O 纪元（#16）：UDS 客户端半兑现 —— J 纪元的加载层显式拒绝退役。
    // http+unix:// 现经 undici Agent(socketPath) dispatcher 传输；宿主须注入
    // undici 桥（setUndiciBridge）或依赖运行时 transport_error 诚实归因。
    if (config.baseUrl?.startsWith('http+unix://')) {
      const uds = parseUnixBaseUrl(config.baseUrl);
      if (!uds) {
        errors.push('http+unix:// baseUrl must contain a ".sock" socket path, e.g. http+unix:///var/run/dsh-physical.sock/v1');
      }
    }
    if (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0) {
      errors.push(`timeoutMs must be positive finite, got ${config.timeoutMs}`);
    }
    if (config.enableAuth !== false && !config.keyPath) {
      errors.push('keyPath is required for Cap Token authentication (set enableAuth=false to disable)');
    }
    if (config.dispatchFenceEpoch !== undefined && !validEpoch(config.dispatchFenceEpoch)) {
      errors.push('invalid dispatchFenceEpoch');
    }
    if (errors.length > 0) {
      throw new Error(`[PhysicalExecutionAdapter] invalid configuration:\n  - ${errors.join('\n  - ')}`);
    }

    const httpClientConfig: HttpClientConfig = {
      baseUrl: config.baseUrl,
      defaultTimeoutMs: config.timeoutMs,
      beforeSend: () => this.state?.httpClientConfig === httpClientConfig
        ? undefined : notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR).error,
      // headers callback 是 sync，故仅返回已缓存的 token；首次调用前需 await init()
      headers: config.enableAuth === false ? undefined : () => this.buildAuthHeadersSync(),
    };

    const previous = this.state;
    this.state = {
      ocrRequests: new Map(),
      config: { ...config, ...(config.defaultCaps && { defaultCaps: [...config.defaultCaps] }) },
      httpClientConfig,
      keyPromise: null,
      key: null,
      token: null,
      healthCache: null,
      healthProbePromise: null,
      fenceRequired: config.dispatchFenceEpoch !== undefined,
      generation: 0,
      runtimeProfile: config.runtimeProfile === true ? new RuntimeProfileMachine() : null,
    };
    // The service manager has already authenticated this exact health body
    // with a nonce challenge. Seed the cache so startup does not pay a second
    // identical HTTP round trip. Validation is repeated here before the body
    // can influence dispatch policy.
    if (config.initialHealth) this.seedInitialHealth(this.state, config.initialHealth);
    closeOcrRequests(previous);

    // fire-and-forget 加载密钥（调用方应 await init() 确保就绪；未就绪时 call 内 await 兜底）。
    // 挂 no-op catch：无人 await 时（如 configure 后立即 reset）的拒绝不至于
    // 升级为进程级 unhandled rejection —— init()/call() await 同一 promise 时错误仍如实上抛
    if (config.enableAuth !== false) {
      this.state.keyPromise = this.loadKey();
      this.state.keyPromise.catch(() => { /* 已处理：见上 */ });
    }
  }

  /** 预热：异步加载 HMAC 密钥（configure 后立即调用一次最佳） */
  async init(): Promise<Result<void, PhysicalError>> {
    if (!this.state) {
      return {
        ok: false,
        error: { kind: PhysicalErrorKind.INTERNAL_ERROR, detail: 'adapter not configured' },
      };
    }
    if (this.state.config.enableAuth === false) {
      return { ok: true, value: undefined };
    }
    if (this.state.key) {
      return { ok: true, value: undefined };
    }
    // 与 loadKey 同律：await 期间 reset()/二次 configure 可能换掉 state ——
    // 只写回快照，绝不把旧配置的密钥写进新 state（或写进 null 抛 TypeError）
    const state = this.state;
    const key = state.keyPromise ?? (state.keyPromise = this.loadKey());
    try {
      state.key = await key;
      return { ok: true, value: undefined };
    } catch (e: any) {
      // ΠΑΝ-67（连接韧性）：拒绝的 keyPromise 不得永久缓存 —— 旧实现失败后
      // state.keyPromise 仍是同一 rejected promise，此后每次 init()/call() 都
      // await 它 ⇒ 密钥文件迟到/暂时 EACCES 的一次瞬态失败 = 适配器终身瘫痪
      //（之后所有请求带空 token ⇒ 永久 unauthorized，只能重建实例）。清零后
      // 下一次调用重新 loadKey（d7HostPort._ensureInitialized 的 J 纪元同款
      // 修正回扫到本类）。只清仍属于自己的 state/promise（await 期间
      // reset/二次 configure 已换 state 的场合不动新 state 的 promise）。
      if (this.state === state && state.keyPromise === key) state.keyPromise = null;
      return {
        ok: false,
        error: { kind: PhysicalErrorKind.INTERNAL_ERROR, detail: `key load failed: ${e.message}` },
      };
    }
  }

  async health(fresh = false, signal?: AbortSignal): Promise<Result<HealthInfo, PhysicalError>> {
    const state = this.state;
    if (!state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const result = await this.readHealth(state, fresh, signal);
    // External callers must never hold a mutable reference to the dispatch policy.
    if (!result.ok) return result;
    if (this.state !== state || state.healthCache?.info !== result.value) return notSent('health superseded');
    try { return { ok: true, value: structuredClone(result.value) }; }
    catch { return notSent('health response could not be copied', PhysicalErrorKind.INTERNAL_ERROR); }
  }

  private invalidateHealth(state: AdapterState): void {
    state.generation++;
    state.healthCache = null;
    state.healthProbePromise = null;
    state.runtimeProfile?.reset();
    if (this.state === state) {
      try { state.config.onHealthChange?.(null); } catch { /* keep dispatch invalidated */ }
    }
  }

  private seedInitialHealth(state: AdapterState, info: HealthInfo): void {
    if (!info || typeof info !== 'object' || Array.isArray(info) || info.status !== 'ok'
        || (info.dispatch_fencing !== undefined && typeof info.dispatch_fencing !== 'boolean')
        || (info.dispatch_feature_check !== undefined && typeof info.dispatch_feature_check !== 'boolean')) {
      return;
    }
    if (info.dispatch_fencing === true) {
      if (!validEpoch(info.dispatch_fence_epoch)) return;
      if (state.config.dispatchFenceEpoch !== undefined
          && info.dispatch_fence_epoch !== state.config.dispatchFenceEpoch) return;
      state.fenceRequired = true;
    } else if (state.fenceRequired || info.dispatch_feature_check || info.dispatch_fence_epoch != null) {
      return;
    }
    try {
      const copy = structuredClone(info);
      state.runtimeProfile?.update(copy);
      state.healthCache = { info: copy, fetchedAt: performance.now() };
    } catch {
      // A malformed or non-cloneable body is ignored and the normal probe path
      // remains available to recover a fresh health snapshot.
    }
  }

  private async readHealth(
    state: AdapterState, fresh: boolean, signal?: AbortSignal, deadline?: number,
  ): Promise<Result<HealthInfo, PhysicalError>> {
    if (signal?.aborted || (deadline !== undefined && performance.now() >= deadline)) return cancelledWait();
    if (state !== this.state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    if (!state.healthProbePromise) {
      const cached = state.healthCache;
      const ttl = state.config.healthCheckIntervalMs ?? 30_000;
      if (!fresh && cached && performance.now() - cached.fetchedAt < ttl) {
        return { ok: true, value: cached.info };
      }
      const generation = state.generation;
      const probe = this.probeHealth(state, generation)
        .catch(() => notSent('health probe failed', PhysicalErrorKind.INTERNAL_ERROR))
        .then(result => {
          if (!result.ok && state.generation === generation) this.invalidateHealth(state);
          return result;
        }).finally(() => {
          if (state.healthProbePromise === probe) state.healthProbePromise = null;
        });
      state.healthProbePromise = probe;
    }
    return waitForPreflight(state.healthProbePromise, signal, deadline);
  }

  private async probeHealth(state: AdapterState, generation: number): Promise<Result<HealthInfo, PhysicalError>> {
    const deadline = performance.now() + state.config.timeoutMs;
    if (state.config.enableAuth !== false && !state.key) await this.init();
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const result = await microFetch<HealthInfo>(state.httpClientConfig, '/health', { method: 'GET', deadline });
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    if (generation !== state.generation) return notSent('health superseded by dispatch rejection');
    if (!result.ok) return result;
    const resp = result.response;
    if (resp.status === 'failure') return { ok: false, error: { ...resp.error, kind: resp.error.kind as PhysicalErrorKind } };
    const info = resp.data;
    if (!info || typeof info !== 'object' || Array.isArray(info)
        || (info.dispatch_fencing !== undefined && typeof info.dispatch_fencing !== 'boolean')
        || (info.dispatch_feature_check !== undefined && typeof info.dispatch_feature_check !== 'boolean')) {
      return notSent('malformed service health');
    }
    if (info.dispatch_fencing === true) {
      state.fenceRequired = true;
      if (!validEpoch(info.dispatch_fence_epoch)) return notSent('dispatch fence epoch missing from service health');
      if (state.config.dispatchFenceEpoch !== undefined && info.dispatch_fence_epoch !== state.config.dispatchFenceEpoch) {
        return notSent('service epoch does not match configured dispatch fence');
      }
    } else if (state.fenceRequired || info.dispatch_feature_check || info.dispatch_fence_epoch != null) {
      return notSent('dispatch fencing downgraded or inconsistent');
    }
    state.runtimeProfile?.update(info);
    state.healthCache = { info, fetchedAt: performance.now() };
    state.config.onHealthChange?.(structuredClone(info));
    return { ok: true, value: info };
  }

  /** Frontier Cross-Platform Runtime 观察面；缺省关时恒 null。 */
  runtimeProfile(): RuntimeProfile | null {
    return this.state?.runtimeProfile?.snapshot() ?? null;
  }

  // ─── 运行层方法：永不抛错（异常诚实第二条）───

  async clickMouse(args: {
    x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: 1 | 2; dryRun?: boolean;
    /** W4-5 移动 Surface：'host:<i>' / 'android:<serial>'；缺省 = 主机现状 */
    surface?: string;
    /** ΠΑΝ-64：止损信号（与内部超时组合断流）—— router 透传 */
    signal?: AbortSignal;
    modifiers?: PointerModifier[];
    expectedGeometry?: ExpectedScreenGeometry;
    expectedWindowId?: string;
    expectedControlToken?: string;
    expectedClickFrame?: string;
  }): Promise<Result<ClickResult, PhysicalError>> {
    const identityError = validateWindowIdentity(args.surface, args.expectedWindowId);
    if (identityError) return { ok: false, error: identityError };
    const requiredFeatures: PhysicalExecutionFeature[] = [];
    if (args.expectedClickFrame !== undefined) {
      if (!validClickFrame(args.expectedClickFrame) || !args.expectedGeometry || args.surface !== undefined) {
        return { ok: false, error: invalidWindowIdentity('invalid screenshot click binding') };
      }
      requiredFeatures.push('click_frame_check');
    }
    if (args.expectedControlToken !== undefined) {
      if (!args.expectedWindowId || typeof args.expectedControlToken !== 'string' ||
          !/^[a-f0-9]{64}$/.test(args.expectedControlToken) || args.modifiers?.length ||
          (args.clickCount ?? 1) !== 1 || (args.button ?? 'left') !== 'left') {
        return { ok: false, error: invalidWindowIdentity('invalid guarded control click') };
      }
      requiredFeatures.push('expected_control_identity');
    }
    if (args.clickCount !== undefined && args.clickCount !== 1) requiredFeatures.push('double_click');
    if (args.modifiers?.length) requiredFeatures.push('pointer_modifiers');
    if (args.expectedGeometry !== undefined) requiredFeatures.push('expected_geometry');
    if (args.expectedWindowId !== undefined) requiredFeatures.push('expected_window_identity');
    if (args.surface !== undefined) requiredFeatures.push('surface_routing');
    return this.call('/click_mouse', {
      ...(args.expectedClickFrame !== undefined ? { expected_click_frame: args.expectedClickFrame } : {}),
      ...(args.expectedControlToken !== undefined ? { expected_control_token: args.expectedControlToken } : {}),
      x: args.x, y: args.y,
      button: args.button ?? 'left',
      ...(args.clickCount !== undefined ? { click_count: args.clickCount } : {}),
      dry_run: args.dryRun ?? false,
      // W4-5：undefined ⇒ JSON 序列化丢键 ⇒ 请求字节与现状等同（兼容铁律）
      surface: args.surface,
      ...(args.modifiers?.length ? { modifiers: args.modifiers } : {}),
      ...(args.expectedGeometry !== undefined
        ? { expected_geometry: args.expectedGeometry }
        : {}),
      ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}),
    }, args.signal, requiredFeatures);
  }

  async inspectFields(windowId: string, fields: import('./contracts').EditTarget[]):
    Promise<Result<import('./contracts').EditInspection, PhysicalError>> {
    return this.call('/inspect_fields', { expected_window_id: windowId, fields }, undefined,
      fields.some(field => field.anchor !== undefined)
        ? ['expected_window_identity', 'uia_value_verification', 'guarded_edit', 'guarded_edit_anchor']
        : ['expected_window_identity', 'uia_value_verification', 'guarded_edit']);
  }

  async typeText(args: {
    text: string; clearFirst?: boolean; dryRun?: boolean;
    surface?: string;
    signal?: AbortSignal;
    expectedWindowId?: string;
    verifyValue?: boolean;
    expectedField?: string;
    expectedAnchor?: import('./contracts').EditAnchor;
  }): Promise<Result<TypeResult, PhysicalError>> {
    const identityError = validateWindowIdentity(args.surface, args.expectedWindowId);
    if (identityError) return { ok: false, error: identityError };
    if (args.verifyValue === true && args.surface?.startsWith('android:')) {
      return {
        ok: false,
        error: {
          kind: PhysicalErrorKind.INVALID_ARGS,
          detail: 'UIA focus value verification is only supported on host surfaces',
          delivery: 'not_sent',
        },
      };
    }
    const requiredFeatures: PhysicalExecutionFeature[] = args.surface !== undefined ? ['surface_routing'] : [];
    if (args.expectedWindowId !== undefined) requiredFeatures.push('expected_window_identity');
    if (args.verifyValue === true) requiredFeatures.push('uia_value_verification');
    if (args.expectedAnchor !== undefined) {
      if (!args.expectedField) return { ok: false, error: invalidWindowIdentity('missing field binding') };
      requiredFeatures.push('guarded_edit_anchor');
    }
    if (args.expectedField !== undefined) {
      if (!args.expectedWindowId || args.verifyValue !== true || args.clearFirst ||
          (args.surface !== undefined && args.surface !== 'host:0') || !/^[0-9a-f]{64}$/.test(args.expectedField)) {
        return { ok: false, error: { kind: PhysicalErrorKind.INVALID_ARGS, detail: 'invalid field input', delivery: 'not_sent' } };
      }
      requiredFeatures.push('guarded_edit');
    }
    return this.call(args.expectedField !== undefined ? '/type_field' : '/type_text', {
      ...(args.expectedField !== undefined ? { expected_field: args.expectedField } : {}),
      ...(args.expectedAnchor !== undefined ? { expected_anchor: args.expectedAnchor } : {}),
      text: args.text,
      clear_first: args.clearFirst ?? false,
      dry_run: args.dryRun ?? false,
      surface: args.surface,
      ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}),
      ...(args.verifyValue !== undefined ? { verify_value: args.verifyValue } : {}),
    }, args.signal, requiredFeatures);
  }

  async scrollPage(args: {
    direction: 'up' | 'down' | 'left' | 'right'; amount: number; dryRun?: boolean;
    surface?: string; // W4-5
    signal?: AbortSignal; // ΠΑΝ-64
  }): Promise<Result<ScrollResult, PhysicalError>> {
    return this.call('/scroll_page', {
      direction: args.direction,
      amount: args.amount,
      dry_run: args.dryRun ?? false,
      surface: args.surface, // W4-5
    }, args.signal, args.surface !== undefined ? ['surface_routing'] : []);
  }

  async pressHotkey(args: {
    keys: string[]; dryRun?: boolean;
    surface?: string; // W4-5
    signal?: AbortSignal; // ΠΑΝ-64
    expectedEffectiveKeys?: string[];
    expectedWindowId?: string;
  }): Promise<Result<HotkeyResult, PhysicalError>> {
    const identityError = validateWindowIdentity(args.surface, args.expectedWindowId);
    if (identityError) return { ok: false, error: identityError };
    const requiredFeatures: PhysicalExecutionFeature[] = args.surface !== undefined ? ['surface_routing'] : [];
    if (args.expectedEffectiveKeys !== undefined) requiredFeatures.push('effective_hotkey_snapshot');
    if (args.expectedWindowId !== undefined) requiredFeatures.push('expected_window_identity');
    return this.call('/press_hotkey', {
      keys: args.keys,
      dry_run: args.dryRun ?? false,
      surface: args.surface, // W4-5
      ...(args.expectedEffectiveKeys !== undefined
        ? { expected_effective_keys: args.expectedEffectiveKeys }
        : {}),
      ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}),
    }, args.signal, requiredFeatures);
  }

  async holdKey(args: {
    key: string; ttlMs?: number; dryRun?: boolean; signal?: AbortSignal;
  }): Promise<Result<InputHoldResult, PhysicalError>> {
    return this.call('/hold_key', {
      key: args.key,
      ttl_ms: args.ttlMs ?? 30_000,
      dry_run: args.dryRun ?? false,
    }, args.signal, ['input_holds']);
  }

  async holdMouse(args: {
    button?: 'left' | 'right' | 'middle'; ttlMs?: number; dryRun?: boolean; signal?: AbortSignal;
  }): Promise<Result<InputHoldResult, PhysicalError>> {
    return this.call('/hold_mouse', {
      button: args.button ?? 'left',
      ttl_ms: args.ttlMs ?? 30_000,
      dry_run: args.dryRun ?? false,
    }, args.signal, ['input_holds']);
  }

  async releaseHold(args: {
    holdId: string; signal?: AbortSignal;
  }): Promise<Result<ReleaseHoldResult, PhysicalError>> {
    return this.call('/release_hold', { hold_id: args.holdId }, args.signal, ['input_holds']);
  }

  async releaseAllHolds(args: {
    reason?: string; signal?: AbortSignal;
  } = {}): Promise<Result<ReleaseAllHoldsResult, PhysicalError>> {
    return this.call('/release_all_holds', { reason: args.reason ?? 'explicit' }, args.signal, ['input_holds']);
  }

  async getInputHolds(signal?: AbortSignal): Promise<Result<ActiveInputHold[], PhysicalError>> {
    return this.callGet('/input_holds', signal, ['input_holds']);
  }

  async getInputHoldAudit(signal?: AbortSignal): Promise<Result<InputHoldAuditEntry[], PhysicalError>> {
    return this.callGet('/input_hold_audit', signal, ['input_holds']);
  }

  async dragMouse(args: {
    start: { x: number; y: number };
    end: { x: number; y: number };
    dryRun?: boolean;
    surface?: string; // W4-5
    signal?: AbortSignal; // ΠΑΝ-64
    modifiers?: PointerModifier[];
    expectedGeometry?: ExpectedScreenGeometry;
    expectedWindowId?: string;
  }): Promise<Result<DragResult, PhysicalError>> {
    const identityError = validateWindowIdentity(args.surface, args.expectedWindowId);
    if (identityError) return { ok: false, error: identityError };
    const requiredFeatures: PhysicalExecutionFeature[] = [];
    if (args.modifiers?.length) requiredFeatures.push('pointer_modifiers');
    if (args.expectedGeometry !== undefined) requiredFeatures.push('expected_geometry');
    if (args.expectedWindowId !== undefined) requiredFeatures.push('expected_window_identity');
    if (args.surface !== undefined) requiredFeatures.push('surface_routing');
    return this.call('/drag_mouse', {
      start: args.start,
      end: args.end,
      dry_run: args.dryRun ?? false,
      surface: args.surface, // W4-5
      ...(args.modifiers?.length ? { modifiers: args.modifiers } : {}),
      ...(args.expectedGeometry !== undefined
        ? { expected_geometry: args.expectedGeometry }
        : {}),
      ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}),
    }, args.signal, requiredFeatures);
  }

  /** 移动鼠标（无点击）—— Z-1 交互性探针的悬停躯体 */
  async moveMouse(args: {
    x: number; y: number; durationMs?: number; dryRun?: boolean;
    surface?: string; // W4-5（android surface 服务端诚实拒绝 —— 触屏无悬停语义）
    signal?: AbortSignal; // ΠΑΝ-64
  }): Promise<Result<MoveResult, PhysicalError>> {
    return this.call('/move_mouse', {
      x: args.x, y: args.y,
      duration_ms: args.durationMs ?? 0,
      dry_run: args.dryRun ?? false,
      surface: args.surface, // W4-5
    }, args.signal, args.surface !== undefined ? ['surface_routing'] : []);
  }

  async takeScreenshot(args?: {
    exactFrameRef?: string;
    signal?: AbortSignal;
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
    metaOnly?: boolean;
    wantSalience?: boolean;
    /** Σ-5 多屏感知：显示器索引（0 起，/v1/displays 清单序）。缺省=主屏=现状；
     *  选定后 region/overlay 归一化基准 = 所选显示器矩形（服务端裁剪） */
    display?: number;
    /** W4-5 移动 Surface：display 的字符串泛化 —— 'host:<i>' ≡ display=i、
     *  'android:<serial>' 路由到 scrcpy/adb 帧源。与 display 并存时 surface 获胜 */
    surface?: string;
    keepEvidence?: boolean;
    captureWindowId?: string;
  }): Promise<Result<ScreenshotResult, PhysicalError>> {
    const requiredFeatures: PhysicalExecutionFeature[] = [];
    if (args?.wantRegionHash != null) requiredFeatures.push('region_hash_v2');
    if (args?.keepEvidence === true) requiredFeatures.push('frame_evidence_hash');
    if (args?.surface !== undefined) requiredFeatures.push('surface_routing');
    if (args?.display !== undefined) requiredFeatures.push('display_selection');
    return this.call('/take_screenshot', {
      format: args?.format ?? 'png',
      quality: args?.quality,
      region: args?.region,
      overlay: args?.overlay ?? null,
      max_width: args?.maxWidth ?? null,
      ...(args?.exactFrameRef !== undefined ? { exact_frame_ref: args.exactFrameRef } : {}),
      upscale: args?.upscale ?? null,
      want_hashes: args?.wantHashes ?? false,
      want_region_hash: args?.wantRegionHash ?? null,
      gate: args?.gate ?? null,
      keep_frame: args?.keepFrame ?? false,
      keep_evidence: args?.keepEvidence ?? false,
      capture_window_id: args?.captureWindowId,
      meta_only: args?.metaOnly ?? false,
      want_salience: args?.wantSalience ?? false,
      // Σ-5：undefined ⇒ JSON.stringify 丢弃键 ⇒ 请求字节与现状等同（兼容铁律）
      display: args?.display,
      // W4-5：同律（缺省键缺席 ⇒ 兼容铁律）
      surface: args?.surface,
    }, args?.signal, requiredFeatures);
  }

  /** W4-5 移动 Surface：adb 设备清单（真机缺席 ⇒ 空清单 + degraded + 真实原因） */
  async getDevices(): Promise<Result<DeviceInventory, PhysicalError>> {
    return this.callGet('/devices');
  }

  /** 感知辅助（D-1 工具层接线）：当前鼠标位置（全屏像素） */
  async getCursor(): Promise<Result<{ x: number; y: number }, PhysicalError>> {
    return this.callGet('/cursor');
  }

  /** 感知辅助（Z-1 交互性探针）：当前全局光标形态 —— OS 的交互性判决 */
  async getCursorKind(): Promise<Result<CursorKindInfo, PhysicalError>> {
    return this.callGet('/cursor_kind');
  }

  /** 感知辅助（Z-1 第三通道）：UIA 单点结构查询 —— 零物理副作用的结构层判决 */
  async hitTest(args: { x: number; y: number }): Promise<Result<HitTestResult, PhysicalError>> {
    return this.call('/hit_test', { x: args.x, y: args.y });
  }

  /** 感知辅助（R31 D-G80 治本）：UIA 焦点元素包围盒（GET /focus_rect，只读零副作用） */
  async focusRect(): Promise<Result<import('./contracts.js').FocusRectInfo, PhysicalError>> {
    return this.callGet('/focus_rect');
  }

  /** Ω 纪元（Ω-5）：批量 UIA 结构查询 —— 一次往返判决全部残余点 */
  async hitTestBatch(args: {
    points: Array<{ x: number; y: number }>;
  }): Promise<Result<{ results: HitTestResult[] }, PhysicalError>> {
    return this.call('/hit_test_batch', { points: args.points });
  }

  /** 感知辅助：显示器清单（全屏虚拟坐标系） */
  async getDisplays(): Promise<Result<{
    displays: Array<{ name: string; x: number; y: number; width: number; height: number; primary?: boolean }>;
  }, PhysicalError>> {
    return this.callGet('/displays');
  }

  /** GET 版 call —— 只读感知端点（/cursor /displays）复用同一鉴权与信封解析 */
  private async callGet<T>(
    path: string,
    signal?: AbortSignal,
    requiredFeatures: readonly PhysicalExecutionFeature[] = [],
  ): Promise<Result<T, PhysicalError>> {
    const state = this.state;
    if (!state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const deadline = performance.now() + state.config.timeoutMs;
    const featureError = await this.requireFeatures(state, requiredFeatures, signal, deadline);
    if (featureError) return featureError;
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const generation = state.generation;
    const epoch = state.healthCache?.info.dispatch_fence_epoch;
    const result = await microFetch<T>(state.httpClientConfig, path, {
      method: 'GET', retries: 1, signal, deadline,
    });
    if (this.state !== state || state.generation !== generation ||
        (epoch != null && epoch !== state.healthCache?.info.dispatch_fence_epoch)) {
      return { ok: false, error: {
        kind: PhysicalErrorKind.INVALID_STATE, detail: 'observation from previous adapter configuration',
      } };
    }
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    const resp = result.response;
    if (resp.status === 'failure') {
      return {
        ok: false,
        error: { kind: resp.error.kind as PhysicalErrorKind, detail: resp.error.detail },
      };
    }
    return { ok: true, value: resp.data as T };
  }

  /** 感知辅助：缓存帧区域统计（物理规则 / popup 几何传感的躯体） */
  async frameStats(frameId: number, regions: Array<{
    x: number; y: number; width: number; height: number;
  }>): Promise<Result<{ frame_id: number; stats: Array<{ mean: number | null; stdev: number | null }> }, PhysicalError>> {
    return this.call('/frame_stats', { frame_id: frameId, regions });
  }

  async frameRegionHash(frameId: number, region: { x: number; y: number; r: number }): Promise<Result<{
    frame_id: number; region_dhash: string;
  }, PhysicalError>> {
    return this.call('/frame_region_hash', { frame_id: frameId, region }, undefined, ['frame_evidence_hash']);
  }

  /** 感知辅助：缓存帧行亮度序列（内容平移检测） */
  async frameRowmeans(frameId: number, grid?: number): Promise<Result<{
    frame_id: number; rows: number[];
  }, PhysicalError>> {
    return this.call('/frame_rowmeans', { frame_id: frameId, grid: grid ?? 64 });
  }

  /** 感知辅助：两缓存帧差分 → 变化区域清单 + 可选红框标注 JPEG(base64) */
  async frameDiff(args: {
    frameA: number; frameB: number; block?: number; annotate?: boolean;
  }): Promise<Result<{
    frame_a: number; frame_b: number;
    changed_regions: Array<{ x: number; y: number; width: number; height: number }>;
    region_count: number; block_threshold: number;
    annotated_image_base64?: string;
  }, PhysicalError>> {
    return this.call('/frame_diff', {
      frame_a: args.frameA, frame_b: args.frameB,
      block: args.block ?? 24, annotate: args.annotate ?? false,
    });
  }

  /**
   * 截图并返回 RAII 资源句柄 —— 世界级创新：自动资源管理。
   *
   * 与 `takeScreenshot` 的区别：
   *   - `takeScreenshot` 仅返回元数据（调用方需自行调 readShm + releaseShm）
   *   - `takeScreenshotHandle` 返回 ScreenshotHandle，封装 read/stream/transfer/release
   *
   * 资源安全：handle 被 GC 时自动调 releaseShm（FinalizationRegistry 兜底）
   *
   * 使用范式：
   *   const handle = await adapter.takeScreenshotHandle();
   *   if (!handle.ok) return handle;
   *   using h = handle.value;  // TC39 using（Node 22+ 实验性）
   *   const buf = await h.read();
   *   // 作用域结束时自动 release
   *
   * 或显式管理：
   *   const handle = await adapter.takeScreenshotHandle();
   *   if (!handle.ok) return handle;
   *   try {
   *     const buf = await handle.value.read();
   *   } finally {
   *     await handle.value.release();
   *   }
   */
  async takeScreenshotHandle(args?: {
    format?: 'png' | 'jpeg';
    quality?: number;
    region?: { x: number; y: number; width: number; height: number };
  }): Promise<Result<ScreenshotHandle, PhysicalError>> {
    const meta = await this.takeScreenshot(args);
    if (!meta.ok) {
      return { ok: false, error: meta.error };
    }
    return { ok: true, value: new ScreenshotHandle(meta.value, this) };
  }

  /** Ψ 纪元（Ψ-1 脊髓反射下沉）：settle 轮询下沉到服务端 —— 一次往返 = 稳定等待 + 最终证据帧 */
  async waitStable(args?: {
    pollMs?: number;
    maxWaitMs?: number;
    tolerance?: number;
    wantRegionHash?: { x: number; y: number; r: number } | null;
    keepFrame?: boolean;
  }): Promise<Result<WaitStableResult, PhysicalError>> {
    return this.call('/wait_stable', {
      poll_ms: Math.round(args?.pollMs ?? 150),
      max_wait_ms: Math.round(args?.maxWaitMs ?? 1200),
      tolerance: args?.tolerance ?? 1,
      want_region_hash: args?.wantRegionHash ?? null,
      keep_frame: args?.keepFrame ?? false,
      timeout_ms: Math.max(1, Math.round(this.state?.httpClientConfig.defaultTimeoutMs ?? 15_000)),
    }, undefined, args?.wantRegionHash != null ? ['region_hash_v2'] : []);
  }

  async waitChange(args?: {
    referenceDhash?: string | null;
    minDistance?: number;
    timeoutMs?: number;
    pollMs?: number;
  }): Promise<Result<WaitChangeResult, PhysicalError>> {
    return this.call('/wait_change', {
      reference_dhash: args?.referenceDhash ?? null,
      min_distance: args?.minDistance ?? 4,
      timeout_ms: args?.timeoutMs ?? 5000,
      poll_ms: args?.pollMs ?? 250,
      request_timeout_ms: Math.max(1, Math.round(this.state?.httpClientConfig.defaultTimeoutMs ?? 15_000)),
    });
  }

  /** Φ 纪元（Φ-3 髓鞘化）→ Σ 纪元（Σ 统合）：动作-证据原子 —— 前帧→动作→判稳→证据帧一次往返 */
  async atomicAction(args: {
    verb: 'click_mouse' | 'scroll_page' | 'press_hotkey' | 'type_text' | 'drag_mouse';
    params: Record<string, unknown>;
    pollMs?: number;
    maxWaitMs?: number;
    tolerance?: number;
    wantRegionHash?: { x: number; y: number; r: number } | null;
    wantRegionHash2?: { x: number; y: number; r: number } | null;
    keepFrame?: boolean;
    expectedEffectiveKeys?: string[];
    expectedGeometry?: ExpectedScreenGeometry;
    expectedWindowId?: string;
  }): Promise<Result<AtomicActionResult, PhysicalError>> {
    const identityError = validateAtomicWindowIdentity(args.verb, args.params, args.expectedWindowId);
    if (identityError) return { ok: false, error: identityError };
    if (args.verb === 'type_text' && args.params.verify_value === true
        && typeof args.params.surface === 'string' && args.params.surface.startsWith('android:')) {
      return {
        ok: false,
        error: {
          kind: PhysicalErrorKind.INVALID_ARGS,
          detail: 'UIA focus value verification is only supported on host surfaces',
          delivery: 'not_sent',
        },
      };
    }
    const requiredFeatures: PhysicalExecutionFeature[] = ['atomic_deadline'];
    if (args.params.expected_click_frame !== undefined) {
      if (args.verb !== 'click_mouse' || !validClickFrame(args.params.expected_click_frame)
          || !args.expectedGeometry || args.params.surface !== undefined) {
        return { ok: false, error: invalidWindowIdentity('invalid atomic screenshot click binding') };
      }
      requiredFeatures.push('click_frame_check');
    }
    if (args.params.expected_control_token !== undefined) {
      if (args.verb !== 'click_mouse' || !(args.expectedWindowId ?? args.params.expected_window_id)
          || typeof args.params.expected_control_token !== 'string' || !/^[a-f0-9]{64}$/.test(args.params.expected_control_token)) {
        return { ok: false, error: invalidWindowIdentity('invalid atomic guarded control click') };
      }
      requiredFeatures.push('expected_control_identity');
    }
    if (args.params.click_count !== undefined && args.params.click_count !== 1) {
      requiredFeatures.push('double_click');
    }
    if (args.params.modifiers !== undefined
      && (!Array.isArray(args.params.modifiers) || args.params.modifiers.length > 0)) {
      requiredFeatures.push('pointer_modifiers');
    }
    if (args.expectedEffectiveKeys !== undefined) requiredFeatures.push('effective_hotkey_snapshot');
    if (args.expectedGeometry !== undefined) requiredFeatures.push('expected_geometry');
    if (args.expectedWindowId !== undefined || args.params.expected_window_id !== undefined) {
      requiredFeatures.push('expected_window_identity');
    }
    if (args.params.dry_run !== undefined && args.params.dry_run !== false) {
      requiredFeatures.push('atomic_dry_run');
    }
    if (args.params.surface !== undefined) requiredFeatures.push('surface_routing');
    if (args.verb === 'type_text' && args.params.verify_value === true) {
      requiredFeatures.push('uia_value_verification');
    }
    if (args.wantRegionHash != null || args.wantRegionHash2 != null) {
      requiredFeatures.push('region_hash_v2');
    }
    return this.call('/action', {
      verb: args.verb,
      params: { ...args.params, ...(args.expectedWindowId !== undefined ? { expected_window_id: args.expectedWindowId } : {}) },
      poll_ms: Math.round(args.pollMs ?? 150),
      max_wait_ms: Math.round(args.maxWaitMs ?? 1200),
      timeout_ms: Math.max(1, Math.round(this.state?.httpClientConfig.defaultTimeoutMs ?? 15_000)),
      tolerance: args.tolerance ?? 1,
      want_region_hash: args.wantRegionHash ?? null,
      want_region_hash2: args.wantRegionHash2 ?? null,
      keep_frame: args.keepFrame ?? true,
      ...(args.expectedEffectiveKeys !== undefined
        ? { expected_effective_keys: args.expectedEffectiveKeys }
        : {}),
      ...(args.expectedGeometry !== undefined
        ? { expected_geometry: args.expectedGeometry }
        : {}),
    }, undefined, requiredFeatures);
  }

  async frameText(query: FrameTextQuery): Promise<Result<FrameTextResult, PhysicalError>> {
    if (!validClickFrame(query.click_frame)) {
      return { ok: false, error: invalidWindowIdentity('invalid screenshot text binding') };
    }
    return this.call('/frame_text', { ...query }, undefined, ['click_frame_check', 'frame_text']);
  }

  async ocrImage(args: { imageBase64: string; signal?: AbortSignal }): Promise<Result<OcrImageResult, PhysicalError>> {
    const state = this.state;
    const { imageBase64, signal } = args;
    if (signal?.aborted) return cancelledOcr();
    if (!state) return { ok: false, error: { kind: PhysicalErrorKind.INTERNAL_ERROR, detail: 'adapter not configured' } };

    // Only exact-frame OCR is a pure function of these bytes. Never join live
    // screen reads, frame identity checks, model requests or physical writes.
    const existing = state.ocrRequests.get(imageBase64);
    const request = existing ?? { controller: new AbortController(), readers: new Set<OcrWaiter>() };
    const result = new Promise<OcrResponse>(resolve => {
      const reply: OcrWaiter = response => {
        signal?.removeEventListener('abort', abort);
        request.readers.delete(reply);
        resolve(response);
      };
      const abort = () => {
        reply(cancelledOcr());
        if (request.readers.size === 0 && state.ocrRequests.get(imageBase64) === request) {
          state.ocrRequests.delete(imageBase64);
          request.controller.abort();
        }
      };
      request.readers.add(reply);
      signal?.addEventListener('abort', abort, { once: true });
    });
    if (!existing) {
      state.ocrRequests.set(imageBase64, request);
      const finish = (response: OcrResponse) => {
        if (state.ocrRequests.get(imageBase64) !== request) return;
        state.ocrRequests.delete(imageBase64);
        try {
          for (const reply of request.readers) {
            // Give the original to the last reader. A singleton never clones.
            reply(request.readers.size > 1 ? structuredClone(response) : response);
          }
        } catch {
          // A valid but deeply nested JSON value can exceed the clone stack.
          for (const reply of request.readers) reply({ ok: false, error: {
            kind: PhysicalErrorKind.INTERNAL_ERROR, detail: 'OCR response could not be copied',
          } });
        }
      };
      void this.call<OcrImageResult>('/ocr_image', { image_base64: imageBase64 }, request.controller.signal)
        .then(finish, () => finish({ ok: false, error: {
          kind: PhysicalErrorKind.INTERNAL_ERROR, detail: 'OCR transport failed',
        } }));
    }
    return result;
  }

  async getUiTree(args?: {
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
  }): Promise<Result<UiTreeResult, PhysicalError>> {
    const requiredFeatures: PhysicalExecutionFeature[] = [];
    if (args?.source !== undefined && args.source !== 'auto') requiredFeatures.push('ui_tree_source');
    if (args?.surface !== undefined) requiredFeatures.push('ui_tree_surface');
    return this.call('/get_ui_tree', {
      source: args?.source ?? 'auto',
      ...(args?.surface !== undefined ? { surface: args.surface } : {}),
      region: args?.region,
      // ΠΑΝ-68（缺省花钱权对齐）：缺省 ceiling 改 'L2' —— D-6 立法
      // 「funnelCeiling 是唯一闸门、L3 治理归属中枢、缺省授权 L2」；旧缺省
      // 'L3' 是 D-5 层自铸花钱权（任何漏传 ceiling 的调用方即获 L3 授权，
      // 外接真 VLM 后端时是计划外花钱口）。消费方显式要 L3 才花钱。
      funnel_ceiling: args?.funnelCeiling ?? 'L2',
      deep_l1: args?.deepL1 ?? false,
      ...(args?.windowId !== undefined ? { window_id: args.windowId } : {}),
      timeout_ms: Math.max(1, Math.round(this.state?.httpClientConfig.defaultTimeoutMs ?? 15_000)),
    }, args?.signal, requiredFeatures);
  }

  async switchWindow(args: { keyword: string; signal?: AbortSignal }): Promise<Result<SwitchWindowResult, PhysicalError>> {
    return this.call('/switch_window', { keyword: args.keyword }, args.signal);
  }

  async switchWindowById(args: { windowId: string; signal?: AbortSignal }): Promise<Result<SwitchWindowResult, PhysicalError>> {
    return this.call('/switch_window_by_id', { window_id: args.windowId }, args.signal);
  }

  async getWindows(): Promise<Result<ListWindowsResult, PhysicalError>> {
    return this.callGet('/windows');
  }

  /** 感知辅助（R2-3 焦点保卫）：前台窗口身份只读探测（GET /active_window） */
  async getActiveWindow(): Promise<Result<ActiveWindowResult, PhysicalError>> {
    return this.callGet('/active_window');
  }

  async releaseShm(name: string): Promise<Result<{ released: boolean }, PhysicalError>> {
    if (!this.state) {
      return {
        ok: false,
        error: { kind: PhysicalErrorKind.INTERNAL_ERROR, detail: 'adapter not configured' },
      };
    }
    const result = await microFetch<{ released: boolean; name: string }>(
      this.state.httpClientConfig,
      `/shm/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    );
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    const resp = result.response;
    if (resp.status === 'failure') {
      return {
        ok: false,
        error: { kind: resp.error.kind as PhysicalErrorKind, detail: resp.error.detail },
      };
    }
    return { ok: true, value: { released: resp.data.released } };
  }

  reset(): void {
    const previous = this.state;
    this.state = null;
    closeOcrRequests(previous);
  }

  // ─── 私有辅助 ───

  private async requireFeatures(
    state: AdapterState,
    requiredFeatures: readonly PhysicalExecutionFeature[],
    signal?: AbortSignal,
    deadline?: number,
    dispatch?: DispatchContext,
    needsProfile = false,
  ): Promise<Rejection | null> {
    if (signal?.aborted) return cancelledWait();
    if (state.config.enableAuth !== false && !state.key) {
      const ready = await waitForPreflight(this.init(), signal, deadline);
      if (!ready.ok) return notSent(ready.error.detail, ready.error.kind);
    }
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    if (!dispatch && !requiredFeatures.length && !needsProfile) return null;
    const cached = state.healthCache?.info;
    // A cached manifest may authorize writes only if the server checks it
    // again alongside the process epoch. Legacy servers get fresh discovery.
    const reusable = dispatch && cached?.dispatch_feature_check === true
      && cached.dispatch_fencing === true
      && requiredFeatures.every(feature => cached.execution_features?.[feature] === true);
    const fresh = requiredFeatures.length > 0 && !reusable;
    const health = await this.readHealth(state, fresh, signal, deadline);
    if (!health.ok) return notSent(health.error.detail, health.error.kind);
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const info = health.value;
    if (info !== state.healthCache?.info) return notSent('health superseded before dispatch');
    if (dispatch) {
      if (dispatch.generation !== state.generation || (dispatch.epoch != null && dispatch.epoch !== info.dispatch_fence_epoch)) {
        return notSent('dispatch fencing epoch changed during preflight');
      }
      dispatch.info = info;
    }
    const missing = requiredFeatures.filter(feature => info.execution_features?.[feature] !== true);
    return missing.length ? notSent('physical service lacks required execution features: ' + missing.join(', ')) : null;
  }

  /** 异步加载 HMAC 密钥（首次 configure 末尾 fire-and-forget 启动） */
  private async loadKey(): Promise<Uint8Array> {
    const state = this.state;
    if (!state) throw new Error('adapter not configured');
    const key = await ensureKey(state.config.keyPath);
    // reset() 可能已换掉 state：只写回仍属于自己的 state（否则 TypeError 飞入本 promise）
    if (this.state === state) this.state.key = key;
    return key;
  }

  /** 通用 POST 调用 —— 处理 Cap Token / 错误转换 / Result 包装 */
  private async call<T>(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    requiredFeatures: readonly PhysicalExecutionFeature[] = [],
  ): Promise<Result<T, PhysicalError>> {
    const state = this.state;
    if (!state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    const deadline = performance.now() + state.config.timeoutMs;
    const dispatch: DispatchContext | undefined = isPhysicalInput(path)
      ? { generation: state.generation, epoch: state.healthCache?.info.dispatch_fence_epoch } : undefined;
    const profiled = state.runtimeProfile && isRuntimeProfiledEndpoint(path);
    const featureError = await this.requireFeatures(state, requiredFeatures, signal, deadline, dispatch, !!profiled);
    if (featureError) return featureError;
    if (this.state !== state) return notSent('adapter not configured', PhysicalErrorKind.INTERNAL_ERROR);
    if (profiled) {
      const profile = state.runtimeProfile?.snapshot();
      if (!profile) return notSent('runtime profile unavailable after health', PhysicalErrorKind.INTERNAL_ERROR);
      const decision = evaluateRuntimeEndpoint(profile, path, body);
      if (!decision.ok) return { ok: false, error: runtimeProfileError(path, decision.issue) };
    }

    const info = dispatch?.info;
    const extraHeaders: Record<string, string> = {};
    if (info?.dispatch_fencing && info.dispatch_fence_epoch) {
      extraHeaders['X-Dispatch-Fence'] = info.dispatch_fence_epoch;
      if (info.dispatch_feature_check && requiredFeatures.length) {
        extraHeaders['X-Required-Features'] = [...new Set(requiredFeatures)].join(',');
      }
    }
    const result = await microFetch<T>(state.httpClientConfig, path, {
      method: 'POST', body, extraHeaders, signal, deadline,
      authorizeSend: dispatch ? () => {
        if (dispatch.generation !== state.generation || !info || state.healthCache?.info !== info) {
          return notSent('health changed before physical dispatch').error;
        }
        return undefined;
      } : undefined,
    });
    // Never replay a write or block its rejection on another round trip.
    // Only a subsequent action may negotiate a new service instance.
    if (dispatch && !result.ok && state.healthCache?.info === info
        && (result.error.detail.startsWith('HTTP 409 Conflict ') ||
            (result.error.kind === PhysicalErrorKind.INVALID_STATE &&
              /dispatch fencing epoch|required execution features/i.test(result.error.detail)))) {
      this.invalidateHealth(state);
    }
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    const resp = result.response;
    if (resp.status === 'failure') {
      return {
        ok: false,
        error: {
          kind: resp.error.kind as PhysicalErrorKind,
          detail: resp.error.detail,
          ...(resp.error.delivery === 'not_sent' ? { delivery: 'not_sent' as const } : {}),
        },
      };
    }
    // After a send the outcome is uncertain across a configuration switch.
    // A concurrent refresh of the same epoch does not discard a valid receipt.
    if (dispatch && (this.state !== state || state.generation !== dispatch.generation ||
        info?.dispatch_fence_epoch !== state.healthCache?.info.dispatch_fence_epoch)) {
      return { ok: false, error: {
        kind: PhysicalErrorKind.INVALID_STATE, detail: 'service changed while physical input was in flight',
      } };
    }
    return { ok: true, value: resp.data };
  }

  /** 构造鉴权头（sync，由 httpClient headers callback 调用） */
  private buildAuthHeadersSync(): Record<string, string> {
    if (!this.state || this.state.config.enableAuth === false) return {};
    const token = this.ensureTokenSync();
    const nonce = mintNonce();
    return {
      'X-Cap-Token': token,
      'X-Request-Id': nonce,
    };
  }

  /** 确保 Cap Token 在有效期内（sync，调用前必须 init 完成） */
  private ensureTokenSync(): string {
    if (!this.state || !this.state.key) {
      // key 未就绪 —— 返回空串，Python 端会拒绝并返回 unauthorized（诚实降级）
      return '';
    }
    const now = Date.now();
    if (this.state.token && this.state.token.expiresAt - now > TOKEN_REFRESH_MARGIN_MS) {
      return this.state.token.value;
    }
    const ttl = this.state.config.tokenTtlSeconds ?? 60;
    const pid = this.state.config.pid ?? process.pid;
    const caps = this.state.config.defaultCaps ?? ALL_CAPS;
    const value = mintToken(this.state.key, pid, caps, ttl);
    this.state.token = { value, expiresAt: now + ttl * 1000 };
    return value;
  }
}
