// src/physicalExecution/router.ts
// D-5 SandboxAction → 微服务动作路由。
//
// 造物主契约（Step 1 §五）：
//   - 将 D-7 的动作词汇表（kind + args）路由到对应的微服务调用
//   - 失败一律映射为 ExecutionResult.failure.kind（对齐 D-7 §173）
//   - 物理执行不做效果验证（D-5 sandbox 的活）—— effectDetected 恒 null
//     （switch_tab 例外：活动标签身份是独立可验证效果，见 D-G106）
//   - rehearsed 恒 false（物理执行 = 真 deliver，非预演）
//
// 路由表：
//   click_mouse    → adapter.clickMouse
//   type_text      → adapter.typeText
//   scroll_page    → adapter.scrollPage
//   press_hotkey   → adapter.pressHotkey
//   drag_mouse     → adapter.dragMouse
//   switch_tab     → adapter.pressHotkey [ctrl+tab/ctrl+shift+tab]（next/previous，全平台）
//   switch_window  → adapter.switchWindow 或 pressHotkey [alt+tab]
//   dismiss_popup  → adapter.pressHotkey [esc]
//   noop           → 直接 ok（不调用微服务）
//
// 定向切窗要求原生能力；无 keyword 的显式轮换才使用热键。
import { isUnit as isNormalized } from '../dialects/numbers.js';
import { isCanonicalNativeWindowId, PhysicalErrorKind } from './contracts.js';
import { normalizePointerModifiers } from '../pointerModifiers.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { observeTabSwitch, } from './tabIdentity.js';
import { CapabilityCache, syncCapabilityFromSwitchWindowResult, } from './capabilityCache.js';
/** 默认操作延迟（用于 noop 与延迟路径） */
const NOOP_LATENCY_MS = 0;
/** D-5 物理执行路由器实现 */
export class PhysicalActionRouterImpl {
    _capability;
    adapter;
    constructor(adapter, capability) {
        this.adapter = adapter;
        this._capability = capability ?? new CapabilityCache();
    }
    /** 暴露 capability cache 给调用方（启动期探活后 sync） */
    get capability() {
        return this._capability;
    }
    /** 运行层方法：永不抛错 —— 失败入 ExecutionResult.failure。
     *  ΠΑΝ-64（止损链断裂修复）：第三可选参 signal —— 接收（d7HostPort 经
     *  SignalDispatch seam 下发的 ExecutionOrder.signal）并透传给全部动作方法
     *  （→ adapter → microFetch 组合超时断流）。signal 缺席 ⇒ 旧路径逐字节。 */
    async dispatch(action, seq, signal) {
        const startedAt = Date.now();
        // noop：直接返回，不调用微服务
        if (action.kind === 'noop') {
            return {
                seq,
                effectDetected: null,
                latencyMs: NOOP_LATENCY_MS,
                rehearsed: false,
            };
        }
        try {
            const result = await this.route(action, signal);
            const latencyMs = Date.now() - startedAt;
            if (!result.ok) {
                return this.toFailureResult(seq, latencyMs, result.error);
            }
            if (action.kind === 'switch_tab') {
                return this.toTabIdentityResult(seq, latencyMs, result.value);
            }
            return {
                seq,
                effectDetected: null,
                latencyMs,
                rehearsed: false, // 真 deliver，非预演
            };
        }
        catch (e) {
            // 理论不可达：adapter 已是 Result 降级；此处仅兜底
            const latencyMs = Date.now() - startedAt;
            return {
                seq,
                effectDetected: false,
                latencyMs,
                rehearsed: false,
                failure: {
                    kind: 'host-error',
                    detail: `router unexpected error: ${e?.message ?? 'unknown'}`,
                },
            };
        }
    }
    /** 单动作路由 —— 派发到对应 adapter 方法（ΠΑΝ-64：signal 随路由透传全动作面） */
    async route(action, signal) {
        switch (action.kind) {
            case 'click_mouse': {
                const args = action.args ?? {};
                if (!validSurface(args.surface)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse surface must be a non-empty identity',
                            delivery: 'not_sent',
                        } };
                }
                if ((args.coordinate_space !== undefined && args.coordinate_space !== 'full_screen') || args.screenshot_id !== undefined) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'Screenshot coordinate references require a fresh live click_mouse call; this router accepts only full-screen coordinates.',
                        } };
                }
                // J 纪元修正（诚实话义前置）：x/y 缺失/非法时旧实现静默缺省 0.5 ——
                // 畸形 args 不会报错而是点击屏幕中心（真实点击！）。域外拒绝：
                // 指针动作必须有显式坐标，gate-rejected 先于物理执行。
                if (!isNormalized(args?.x) || !isNormalized(args?.y)) {
                    return {
                        ok: false,
                        error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse requires finite normalized x/y in [0,1] (got ' +
                                `${JSON.stringify(args?.x)}, ${JSON.stringify(args?.y)} — refusing to click screen center by default)`,
                        },
                    };
                }
                if (args.button !== undefined && asButton(args.button) === undefined) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse button must be left, right, or middle',
                        } };
                }
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse dry_run must be a boolean',
                        } };
                }
                if (args.click_count !== undefined && (!Number.isInteger(args.click_count) || (args.click_count !== 1 && args.click_count !== 2))) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse click_count must be integer 1 or 2',
                        } };
                }
                if (args.expected_window_id !== undefined && typeof args.expected_window_id !== 'string') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'click_mouse expected_window_id must be a string',
                            delivery: 'not_sent',
                        } };
                }
                const modifiers = normalizePointerModifiers(args.modifiers);
                if (!modifiers.ok) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `click_mouse modifiers invalid: ${modifiers.reason}`,
                        } };
                }
                return this.adapter.clickMouse({
                    x: args.x,
                    y: args.y,
                    button: asButton(args.button),
                    ...(args.click_count !== undefined ? { clickCount: args.click_count } : {}),
                    dryRun: bool(args.dry_run),
                    surface: args.surface,
                    signal,
                    ...(modifiers.modifiers?.length ? { modifiers: modifiers.modifiers } : {}),
                    ...(typeof args.expected_window_id === 'string' ? { expectedWindowId: args.expected_window_id } : {}),
                });
            }
            case 'type_text': {
                const args = action.args ?? {};
                if (!validSurface(args.surface)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'type_text surface must be a non-empty identity',
                            delivery: 'not_sent',
                        } };
                }
                if (typeof args.text !== 'string') {
                    return {
                        ok: false,
                        error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `type_text requires a string text (got ${typeof args.text})`,
                        },
                    };
                }
                for (const field of ['clear_first', 'clearFirst']) {
                    if (args[field] !== undefined && typeof args[field] !== 'boolean') {
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.INVALID_ARGS,
                                detail: `type_text ${field} must be a boolean`,
                            } };
                    }
                }
                if (args.clear_first !== undefined && args.clearFirst !== undefined
                    && args.clear_first !== args.clearFirst) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'type_text clear_first and clearFirst must not conflict',
                        } };
                }
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'type_text dry_run must be a boolean',
                        } };
                }
                if (args.expected_window_id !== undefined && typeof args.expected_window_id !== 'string') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'type_text expected_window_id must be a string',
                            delivery: 'not_sent',
                        } };
                }
                return this.adapter.typeText({
                    text: args.text,
                    clearFirst: bool(args.clear_first ?? args.clearFirst),
                    dryRun: bool(args.dry_run),
                    surface: args.surface,
                    signal,
                    ...(typeof args.expected_window_id === 'string' ? { expectedWindowId: args.expected_window_id } : {}),
                });
            }
            case 'scroll_page': {
                const args = action.args ?? {};
                if (!validSurface(args.surface)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'scroll_page surface must be a non-empty identity',
                            delivery: 'not_sent',
                        } };
                }
                const direction = args.direction === undefined ? 'down' : asDirection(args.direction);
                if (direction === undefined) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `scroll_page direction must be up, down, left, or right (got ${JSON.stringify(args.direction)})`,
                        } };
                }
                const amount = args.amount === undefined ? 3 : args.amount;
                if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `scroll_page amount must be a finite positive number (got ${JSON.stringify(args.amount)})`,
                        } };
                }
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'scroll_page dry_run must be a boolean',
                        } };
                }
                return this.adapter.scrollPage({
                    direction,
                    amount,
                    dryRun: bool(args.dry_run),
                    surface: args.surface,
                    signal,
                });
            }
            case 'press_hotkey': {
                const args = action.args ?? {};
                if (!validSurface(args.surface)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'press_hotkey surface must be a non-empty identity',
                            delivery: 'not_sent',
                        } };
                }
                if (!Array.isArray(args.keys) || args.keys.length === 0
                    || args.keys.some((key) => typeof key !== 'string' || key.trim().length === 0)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'press_hotkey keys must be a non-empty array of non-blank strings',
                        } };
                }
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'press_hotkey dry_run must be a boolean',
                        } };
                }
                if (args.expected_window_id !== undefined && typeof args.expected_window_id !== 'string') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'press_hotkey expected_window_id must be a string',
                            delivery: 'not_sent',
                        } };
                }
                const keys = args.keys.slice();
                return this.adapter.pressHotkey({
                    keys, dryRun: bool(args.dry_run), surface: args.surface, signal,
                    ...(typeof args.expected_window_id === 'string' ? { expectedWindowId: args.expected_window_id } : {}),
                });
            }
            case 'drag_mouse': {
                const args = action.args ?? {};
                if (!validSurface(args.surface)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'drag_mouse surface must be a non-empty identity',
                            delivery: 'not_sent',
                        } };
                }
                if ((args.start !== undefined && !isPointArgs(args.start))
                    || (args.end !== undefined && !isPointArgs(args.end))) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'drag_mouse start/end must be objects with numeric x/y',
                        } };
                }
                const start = args.start ?? { x: args.startX, y: args.startY };
                const end = args.end ?? { x: args.endX, y: args.endY };
                // J 纪元修正：drag 坐标缺失/非法时旧实现静默缺省 0 —— 点到屏幕左上角。
                // 与 click 同律域外拒绝（指针动作必须显式给坐标）。
                for (const [label, pt] of [['start', start], ['end', end]]) {
                    if (!isNormalized(pt?.x) || !isNormalized(pt?.y)) {
                        return {
                            ok: false,
                            error: {
                                kind: PhysicalErrorKind.INVALID_ARGS,
                                detail: `drag_mouse requires finite normalized ${label}.x/y in [0,1] (got ` +
                                    `${JSON.stringify(pt?.x)}, ${JSON.stringify(pt?.y)})`,
                            },
                        };
                    }
                }
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'drag_mouse dry_run must be a boolean',
                        } };
                }
                if (args.expected_window_id !== undefined && typeof args.expected_window_id !== 'string') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'drag_mouse expected_window_id must be a string',
                            delivery: 'not_sent',
                        } };
                }
                const modifiers = normalizePointerModifiers(args.modifiers);
                if (!modifiers.ok) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `drag_mouse modifiers invalid: ${modifiers.reason}`,
                        } };
                }
                return this.adapter.dragMouse({
                    start: { x: start.x, y: start.y },
                    end: { x: end.x, y: end.y },
                    dryRun: bool(args.dry_run),
                    surface: args.surface,
                    signal,
                    ...(modifiers.modifiers?.length ? { modifiers: modifiers.modifiers } : {}),
                    ...(typeof args.expected_window_id === 'string' ? { expectedWindowId: args.expected_window_id } : {}),
                });
            }
            case 'hold_key': {
                const args = action.args ?? {};
                if (args.surface !== undefined)
                    return holdInvalid('hold_key is host-only; surface is unsupported');
                if (typeof args.key !== 'string' || !args.key.trim() || args.key.length > 64) {
                    return holdInvalid('hold_key requires a non-blank key of at most 64 characters');
                }
                if (!validHoldTtl(args.ttl_ms))
                    return holdInvalid('hold_key ttl_ms must be an integer in [1,120000]');
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return holdInvalid('hold_key dry_run must be a boolean');
                }
                return this.adapter.holdKey({
                    key: args.key, ttlMs: args.ttl_ms ?? 30000, dryRun: bool(args.dry_run) ?? false, signal,
                });
            }
            case 'hold_mouse': {
                const args = action.args ?? {};
                if (args.surface !== undefined)
                    return holdInvalid('hold_mouse is host-only; surface is unsupported');
                if (args.button !== undefined && asButton(args.button) === undefined) {
                    return holdInvalid('hold_mouse button must be left, right, or middle');
                }
                if (!validHoldTtl(args.ttl_ms))
                    return holdInvalid('hold_mouse ttl_ms must be an integer in [1,120000]');
                if (args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
                    return holdInvalid('hold_mouse dry_run must be a boolean');
                }
                return this.adapter.holdMouse({
                    button: asButton(args.button) ?? 'left', ttlMs: args.ttl_ms ?? 30000,
                    dryRun: bool(args.dry_run) ?? false, signal,
                });
            }
            case 'release_hold': {
                const args = action.args ?? {};
                if (args.surface !== undefined)
                    return holdInvalid('release_hold is host-only; surface is unsupported');
                if (!validHoldId(args.hold_id))
                    return holdInvalid('release_hold requires a non-blank hold_id of at most 128 characters');
                return this.adapter.releaseHold({ holdId: args.hold_id, signal });
            }
            case 'release_all_holds': {
                const args = action.args ?? {};
                if (args.surface !== undefined)
                    return holdInvalid('release_all_holds is host-only; surface is unsupported');
                if (args.reason !== undefined && (typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 64)) {
                    return holdInvalid('release_all_holds reason must be a non-blank string of at most 64 characters');
                }
                return this.adapter.releaseAllHolds({ reason: args.reason ?? 'explicit', signal });
            }
            case 'input_holds': {
                if (Object.keys(action.args ?? {}).length > 0)
                    return holdInvalid('input_holds accepts no arguments');
                return this.adapter.getInputHolds(signal);
            }
            case 'input_hold_audit': {
                if (Object.keys(action.args ?? {}).length > 0)
                    return holdInvalid('input_hold_audit accepts no arguments');
                return this.adapter.getInputHoldAudit(signal);
            }
            case 'switch_tab': {
                const direction = action.args?.direction;
                if (direction !== undefined && direction !== 'next' && direction !== 'previous') {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: `switch_tab direction must be next or previous (got ${JSON.stringify(direction)})`,
                            delivery: 'not_sent',
                        } };
                }
                // Cmd+Tab 是应用切换器；标签页前后切换分别使用 Ctrl+Tab 与 Ctrl+Shift+Tab。
                const keys = direction === 'previous' ? ['ctrl', 'shift', 'tab'] : ['ctrl', 'tab'];
                let surface;
                let canCaptureIdentity = true;
                if (action.args?.surface !== undefined) {
                    if (typeof action.args.surface !== 'string') {
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.INVALID_ARGS,
                                detail: 'invalid surface: switch_tab surface must be a host:<index> or android:<serial> identity',
                                delivery: 'not_sent',
                            } };
                    }
                    try {
                        const target = parseSurfaceId(action.args.surface);
                        surface = action.args.surface.trim();
                        canCaptureIdentity = target.kind === 'host';
                    }
                    catch (error) {
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.INVALID_ARGS,
                                detail: error?.message ?? 'invalid switch_tab surface',
                                delivery: 'not_sent',
                            } };
                    }
                }
                const observed = await observeTabSwitch(() => canCaptureIdentity ? this.captureTabIdentity(surface, signal) : Promise.resolve(null), () => this.adapter.pressHotkey({ keys, surface, signal }));
                if (!observed.delivery.ok)
                    return observed.delivery;
                return { ok: true, value: observed.identity };
            }
            case 'switch_window': {
                const args = action.args ?? {};
                const route = this._capability.switchWindowRoute();
                if (args.windowId !== undefined) {
                    if (args.titleKeyword !== undefined || args.keyword !== undefined
                        || !isCanonicalNativeWindowId(args.windowId)) {
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.INVALID_ARGS,
                                detail: 'windowId must be the only target and a canonical win32:<HWND>, x11:<WINDOW>, or macos:<WINDOW> identity',
                                delivery: 'not_sent',
                            } };
                    }
                    if (route === 'unavailable' || route === 'hotkey_only' || typeof this.adapter.switchWindowById !== 'function') {
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.WINDOW_UNAVAILABLE,
                                detail: 'exact window-id switching is unavailable; no window was switched',
                                delivery: 'not_sent',
                            } };
                    }
                    const result = await this.adapter.switchWindowById({ windowId: args.windowId, signal });
                    if (result.ok)
                        syncCapabilityFromSwitchWindowResult(this._capability, result.value);
                    return result;
                }
                if ((args.titleKeyword !== undefined && (typeof args.titleKeyword !== 'string' || !args.titleKeyword.trim()))
                    || (args.keyword !== undefined && (typeof args.keyword !== 'string'
                        || (args.keyword !== '' && !args.keyword.trim())))
                    || (args.titleKeyword !== undefined && args.keyword !== undefined && args.titleKeyword !== args.keyword)) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.INVALID_ARGS,
                            detail: 'window target fields must be non-blank strings and must not conflict',
                            delivery: 'not_sent',
                        } };
                }
                const keyword = typeof args.titleKeyword === 'string' ? args.titleKeyword
                    : typeof args.keyword === 'string' ? args.keyword : '';
                if (route === 'unavailable' || (keyword !== '' && route === 'hotkey_only')) {
                    return { ok: false, error: {
                            kind: PhysicalErrorKind.WINDOW_UNAVAILABLE,
                            detail: 'requested window management is unavailable; no window was switched',
                            delivery: 'not_sent',
                        } };
                }
                if (keyword === '') {
                    const mod = process.platform === 'darwin' ? 'cmd' : 'alt';
                    return this.adapter.pressHotkey({ keys: [mod, 'tab'], signal });
                }
                const result = await this.adapter.switchWindow({ keyword, signal });
                if (result.ok) {
                    syncCapabilityFromSwitchWindowResult(this._capability, result.value);
                    if (result.value.method === 'hotkey_only') {
                        // Non-delivery does not authorize a different target selected by Alt+Tab.
                        return { ok: false, error: {
                                kind: PhysicalErrorKind.WINDOW_UNAVAILABLE,
                                detail: 'native title-directed switching is unavailable; refusing an unrelated window cycle',
                            } };
                    }
                }
                return result;
            }
            case 'dismiss_popup': {
                // 降级为 Esc
                return this.adapter.pressHotkey({ keys: ['esc'], signal });
            }
            // noop 在 dispatch() 入口已提前返回 —— 永不抵达此处（不可达分支已移除）
            default:
                return {
                    ok: false,
                    error: {
                        kind: PhysicalErrorKind.INVALID_ARGS,
                        detail: `unknown action kind: ${action.kind}`,
                    },
                };
        }
    }
    async captureTabIdentity(surface, signal) {
        const result = await this.adapter.getUiTree({
            source: 'tree', funnelCeiling: 'L1', ...(surface !== undefined ? { surface } : {}), signal,
        });
        return result.ok ? result.value.elements : null;
    }
    toTabIdentityResult(seq, latencyMs, identity) {
        const before = identity.before.status === 'observed'
            ? identity.before.tabs[identity.before.activeIndex] ?? '?'
            : identity.before.status;
        const after = identity.after === undefined
            ? 'not-observed'
            : identity.after.status === 'observed'
                ? identity.after.tabs[identity.after.activeIndex] ?? '?'
                : identity.after.status;
        const base = { seq, latencyMs, rehearsed: false };
        if (identity.outcome === 'changed')
            return { ...base, effectDetected: true };
        if (identity.outcome === 'unchanged') {
            return {
                ...base,
                effectDetected: false,
                failure: {
                    kind: 'effect-conflict',
                    detail: `[TAB_IDENTITY_UNCHANGED] shortcut delivered but active tab stayed "${before}"`,
                },
            };
        }
        return {
            ...base,
            effectDetected: null,
            failure: {
                kind: 'effect-unverified',
                detail: `[TAB_IDENTITY_${identity.outcome.toUpperCase()}] before=${before}; after=${after}; do not auto-repeat`,
            },
        };
    }
    /** PhysicalError → ExecutionResult.failure 映射 */
    toFailureResult(seq, latencyMs, error) {
        return {
            seq,
            effectDetected: false,
            latencyMs,
            rehearsed: false,
            failure: {
                kind: this.mapErrorKind(error.kind),
                detail: `[${error.kind}] ${error.detail}`,
                ...(error.delivery === 'not_sent' ? { delivery: 'not_sent' } : {}),
            },
        };
    }
    /** PhysicalErrorKind → ExecutionFailureKind 映射（对齐 D-7 §173）。
     *  ΝΩ-27：细分透传 —— 与 PhysicalErrorKind 同构（旧实现 14 压 2，
     *  unauthorized/element_not_found/internal_error 不可区分，上层重试策略
     *  失去判据）。timeout 二元保留（D-7 超时预算语义同一性）；其余 12 种
     *  snake_case → kebab-case 一一对应；detail 保留 [snake_case] 结构化前缀。 */
    mapErrorKind(kind) {
        switch (kind) {
            case 'client_timeout':
            case 'action_timeout':
                return 'timeout';
            case 'invalid_args':
                return 'invalid-args';
            case 'invalid_state':
                return 'invalid-state';
            case 'out_of_bounds':
                return 'out-of-bounds';
            case 'unknown_button':
                return 'unknown-button';
            case 'unknown_key':
                return 'unknown-key';
            case 'element_not_found':
                return 'element-not-found';
            case 'screen_capture_failed':
                return 'screen-capture-failed';
            case 'ocr_unavailable':
                return 'ocr-unavailable';
            case 'vlm_unavailable':
                return 'vlm-unavailable';
            case 'window_unavailable':
                return 'window-unavailable';
            case 'unauthorized':
                return 'unauthorized';
            case 'internal_error':
                return 'internal-error';
            case 'device_unreachable':
                return 'device-unreachable';
            case 'busy':
                return 'busy';
            case 'transport_error':
                return 'transport-error';
            default:
                return 'host-error';
        }
    }
}
// ─── 类型守卫 / 安全转换（容错的 args 解析）───
function validHoldTtl(value) {
    return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 120000);
}
function validHoldId(value) {
    return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}
function holdInvalid(detail) {
    return {
        ok: false,
        error: { kind: PhysicalErrorKind.INVALID_ARGS, detail, delivery: 'not_sent' },
    };
}
function isPointArgs(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function bool(v) {
    return typeof v === 'boolean' ? v : undefined;
}
function validSurface(v) {
    return v === undefined || (typeof v === 'string' && v.trim().length > 0);
}
function asButton(v) {
    return v === 'left' || v === 'right' || v === 'middle' ? v : undefined;
}
function asDirection(v) {
    return v === 'up' || v === 'down' || v === 'left' || v === 'right' ? v : undefined;
}
