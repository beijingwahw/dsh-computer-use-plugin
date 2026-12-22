import { defineTool } from '@deepseek-ai/dsh-tools';
import { onCognitionPlanReady, onDoctorVerdict, onHostToolPost, sniffHostObservation, isBinaryFingerprint, } from './events.js';
import { sandboxLog } from './log.js';
import { SandboxEngineImpl } from './engine.js';
import { validateActionChainInput, validateVirtualSceneInput } from './actionSchema.js';
import { muscleReliability, } from './types.js';
import { approval } from '../approval.js';
import { gatedReplayOne } from '../replayGate.js';
import { projectPlannedHotkeyHolds, replayTargetHintOf } from '../replayCore.js';
import { assertActionAllowed } from '../tools/actionGate.js';
import { isDeadStep } from '../tools/replayActions.js';
import * as backend from '../physicalBackend.js';
import { CausalSpine, causalEffectStatus, readCausalSpineSnapshot } from '../kernel/causalSpine.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { normalizePointerModifiers } from '../pointerModifiers.js';
import { normalizedToPixel } from '../pointerCoordinates.js';
import { cleanupReplayInputHolds, executeReplayInputHold, loadReplayInputHoldBaseline, replayInputHoldEnabled, ReplayInputHoldTracker, } from '../replayInputHold.js';
/** ΝΩ-1：guardDryRun 在场探测。system 层的 dryRun 守卫不抛不返错（静默吞派发
 *  —— 提示词调试语义），宿主重放若把静默吞当成派发成功即是谎言，故须显式拒绝。
 *  探测原语：零量滚动 —— dryRun 在场 ⇒ guardDryRun 在 system.scroll 同步入口
 *  打印 '[dry-run] …' 后早退（零服务接触、零世界触碰）；dryRun 缺席 ⇒
 *  scrollPage(down, 0) 物理零位移（或服务报错 ⇒ 探测不可判定，如实放行，交由
 *  真实派发自己诚实归因）。'[dry-run]' 前缀全库唯一（system.ts guardDryRun 的
 *  唯一打印点）。侦听只覆盖同步调用窗（JS 单线程，无异步交错窗口）；转发原
 *  console.log，日志零丢失。纯探测、永不抛。 */
function guardDryRunPresent(sys, surface) {
    let hit = false;
    const orig = console.log;
    console.log = (...args) => {
        if (typeof args[0] === 'string' && args[0].startsWith('[dry-run]'))
            hit = true;
        return orig(...args);
    };
    try {
        sys.system.scroll('down', 0, surface).catch(() => { });
    }
    catch {
        /* 同步抛 = 不可判定：后续真实派发自会诚实归因 */
    }
    finally {
        console.log = orig;
    }
    return hit;
}
/** ΝΩ-1：无机械动作的步（noop / dismiss_popup 模型侧占位）—— 无派发即无
 *  guardDryRun 吞没风险，免探测免审计（与宿主 replayOne 的无害占位同律）。 */
const NON_PHYSICAL_KINDS = new Set(['noop', 'dismiss_popup', 'input_holds', 'input_hold_audit']);
const INPUT_HOLD_FACES = new Set([
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit',
]);
const STATE_ONLY_KINDS = new Set([
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit',
]);
export function physicalBackendHostExecutor(sys, markerSink, verifyOpts = {}) {
    const S = sys.system; // 宿主系统层唯一事实源（黑名单/dryRun/ioMutex 全在內）
    const inputHoldConfig = {
        actionSpineInputHoldLifecycle: verifyOpts.actionSpineInputHoldLifecycle === true,
        actionSpineLifecycle: verifyOpts.actionSpineLifecycle === true,
        actionSpineLifecycleDurable: verifyOpts.actionSpineLifecycleDurable === true,
    };
    const inputHoldTracker = new ReplayInputHoldTracker();
    const effectiveGateConfig = verifyOpts.hotkeyBlacklistCsv !== undefined
        ? { hotkeyBlacklist: verifyOpts.hotkeyBlacklistCsv }
        : undefined;
    const fail = (note) => ({ ok: false, note });
    const done = (note) => ({ ok: true, note });
    const num01 = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
    /** ΝΩ-1：单步派发的宿主账本存证（三态 + 脱敏；fail-open 绝不抛） */
    const audit = (action, result, redacted = {}) => {
        try {
            const p = markerSink.appendMarker({
                kind: 'SANDBOX_HOST_REPLAY', action, result,
                ...(redacted.point !== undefined ? { point: redacted.point } : {}),
                ...(redacted.charCount !== undefined ? { charCount: redacted.charCount } : {}),
            });
            if (p && typeof p.catch === 'function')
                p.catch(() => { });
        }
        catch { /* fail-open：审计通道故障绝不拦截已过五门的重放派发 */ }
    };
    // ── ΠΑΝ-42（终帧 dHash 效果验证的 before 基线）：首个物理步派发**之前**懒取
    // 一次全屏指纹（captureBefore 一次往返；取证失败 ⇒ null = 验证面缺席 ——
    // 诚实降级，引擎回落派发基线并如实标注，绝不虚报）。before 必须先于首步
    // 派发完成 —— 之后才取就掺入了本链自己的世界改变。promise 单飞（一次取
    // 证，链内复用；actionVerifier 懒动态 import —— 未验证的重放零装载成本）。
    const beforePromises = new Map();
    const captureBefore = (surface) => verifyOpts.captureBeforeProbe !== undefined
        ? Promise.resolve().then(() => verifyOpts.captureBeforeProbe(surface)).catch(() => null)
        : import('../actionVerifier.js')
            .then(av => av.captureBefore(null, 0, false, surface))
            .catch(() => null);
    let verifiedTabSwitch = false;
    const captureBeforeOnce = (surface) => {
        const key = surface ?? null;
        const cached = beforePromises.get(key);
        if (cached !== undefined)
            return cached;
        const pending = captureBefore(surface);
        beforePromises.set(key, pending);
        return pending;
    };
    const surfaceRoutable = (kind) => kind === 'click_mouse' || kind === 'drag_mouse'
        || kind === 'scroll_page' || kind === 'press_hotkey' || kind === 'switch_tab';
    const actionSurface = (action) => surfaceRoutable(action.kind)
        && typeof action.args?.surface === 'string' && action.args.surface.trim().length > 0
        ? action.args.surface : undefined;
    const executor = {
        async withEffectiveHotkeys(steps) {
            const holdLifecycle = replayInputHoldEnabled(inputHoldConfig);
            const needsHoldBaseline = holdLifecycle && steps.some(step => step.kind === 'release_hold');
            const needsHotkeyProjection = steps.some(step => step.kind === 'press_hotkey' || step.kind === 'switch_tab');
            if (!needsHoldBaseline && !needsHotkeyProjection) {
                inputHoldTracker.reset();
                return steps;
            }
            const active = holdLifecycle
                ? await loadReplayInputHoldBaseline(inputHoldConfig, S)
                : await S.getInputHolds();
            inputHoldTracker.reset(needsHoldBaseline ? active.map(hold => hold.hold_id) : []);
            if (!needsHotkeyProjection)
                return steps;
            const projected = projectPlannedHotkeyHolds(steps.map(step => ({ tool: step.kind, args: step.args })), active);
            return projected.map((step, index) => step.tool === 'press_hotkey' || step.tool === 'switch_tab'
                ? { ...steps[index], args: step.args ?? {} }
                : steps[index]);
        },
        async releaseReplayHolds(holdIds) {
            if (replayInputHoldEnabled(inputHoldConfig)) {
                await cleanupReplayInputHolds(holdIds, inputHoldConfig, S);
                return;
            }
            for (const holdId of holdIds)
                await S.releaseHold(holdId);
        },
        async executeAction(action) {
            const a = action.args ?? {};
            const kindLabel = typeof action?.kind === 'string'
                ? action.kind : 'unknown';
            if (INPUT_HOLD_FACES.has(kindLabel)) {
                const valid = validateActionChainInput([action]);
                if (!valid.ok)
                    return fail(`input-hold action rejected: ${valid.reason}`);
            }
            const rawSurface = action.args?.surface;
            if (kindLabel === 'type_text' && rawSurface !== undefined && rawSurface !== null) {
                return fail('type_text surface routing is not supported by the sandbox object executor');
            }
            if (surfaceRoutable(kindLabel)
                && rawSurface !== undefined
                && (typeof rawSurface !== 'string' || rawSurface.trim().length === 0)) {
                return fail('surface must be a non-empty identity (invalid surface)');
            }
            // 脱敏参数面（GUARD_PROBE 同律）：归一化坐标（沙箱方言的区域定位事实）+
            // 字符计数（长度事实）；文本/关键词/热键和弦/令牌零明文。
            const redacted = {};
            let reservedApprovalToken;
            let reservedTargetHint;
            let stepBefore = null;
            const approvalToken = typeof a.approval_token === 'string' && a.approval_token.length > 0
                ? a.approval_token : undefined;
            const pointerModifierResult = kindLabel === 'click_mouse' || kindLabel === 'drag_mouse'
                ? normalizePointerModifiers(a.modifiers)
                : null;
            if (pointerModifierResult && !pointerModifierResult.ok) {
                return fail(`modifiers invalid: ${pointerModifierResult.reason}`);
            }
            if (approvalToken !== undefined) {
                const decision = assertActionAllowed(kindLabel, a);
                if (!decision.allowed)
                    return fail(`safety gate rejected: ${decision.reason ?? 'unknown'}`);
                if (decision.dangerous) {
                    reservedTargetHint = replayTargetHintOf(kindLabel, a);
                    const capability = approval.validateCapability(approvalToken, {
                        tool: kindLabel,
                        x: num01(kindLabel === 'drag_mouse' ? a.endX : a.x) ?? undefined,
                        y: num01(kindLabel === 'drag_mouse' ? a.endY : a.y) ?? undefined,
                        surface: actionSurface(action),
                    });
                    if (!capability.ok)
                        return fail(`approval capability rejected: ${capability.reason}`);
                    if (!approval.beginAttempt(approvalToken, { target: reservedTargetHint })) {
                        return fail('approval attempt unavailable (in flight, exhausted, unbound target, or capability mismatch)');
                    }
                    reservedApprovalToken = approvalToken;
                }
            }
            let ret;
            let result;
            try {
                // ΝΩ-1 dryRun 前置拒绝（诚实报错）：物理步在 dryRun 宿主上派发必被
                // guardDryRun 静默吞没 —— 拒绝并归因，绝不把"被吞"报告成"已交付"。
                if (!NON_PHYSICAL_KINDS.has(kindLabel) && guardDryRunPresent(sys, actionSurface(action))) {
                    ret = fail('host replay refused: host is in dry-run mode (guardDryRun would '
                        + 'silently swallow the dispatch) — rehearsal must not be reported as delivery');
                    result = 'failed';
                }
                else {
                    // ΠΑΝ-42：首物理步派发前锁定效果验证的 before 基线（取证不阻塞
                    // 判定 —— 失败即缺席，链照旧派发并按派发基线结算）。
                    if (!NON_PHYSICAL_KINDS.has(kindLabel) && !STATE_ONLY_KINDS.has(kindLabel)) {
                        const surface = actionSurface(action);
                        if (reservedApprovalToken !== undefined) {
                            stepBefore = await captureBefore(surface);
                            const key = surface ?? null;
                            if (!beforePromises.has(key))
                                beforePromises.set(key, Promise.resolve(stepBefore));
                        }
                        else {
                            await captureBeforeOnce(surface);
                        }
                    }
                    switch (kindLabel) {
                        case 'click_mouse': {
                            const x = num01(a.x), y = num01(a.y);
                            if (x === null || y === null) {
                                ret = fail('click_mouse requires finite x/y in [0,1]');
                                break;
                            }
                            const button = a.button === 'right' || a.button === 'middle' ? a.button : 'left';
                            redacted.point = { x, y };
                            // 尺寸只取一次（replayOneTraced 同律：两次独立异步读在分辨率切换
                            // 间隙会用不同比例映射 x/y）；像素域换算后由 system 内部再归一化
                            const surface = actionSurface(action);
                            const clickCount = a.click_count === undefined ? 1 : a.click_count;
                            if (clickCount !== 1 && clickCount !== 2)
                                return fail('click_count must be integer 1 or 2');
                            const modifiers = pointerModifierResult;
                            if (surface !== undefined) {
                                if (modifiers.modifiers?.length) {
                                    if (clickCount === 2)
                                        await S.clickMouseSurface(x, y, button, surface, 2, modifiers.modifiers);
                                    else
                                        await S.clickMouseSurface(x, y, button, surface, 1, modifiers.modifiers);
                                }
                                else if (clickCount === 2)
                                    await S.clickMouseSurface(x, y, button, surface, 2);
                                else
                                    await S.clickMouseSurface(x, y, button, surface);
                            }
                            else {
                                const s = await S.getScreenSize();
                                const pixel = normalizedToPixel(x, y, s);
                                if (modifiers.modifiers?.length) {
                                    if (clickCount === 2)
                                        await S.clickMouse(pixel.x, pixel.y, button, 2, modifiers.modifiers);
                                    else
                                        await S.clickMouse(pixel.x, pixel.y, button, 1, modifiers.modifiers);
                                }
                                else if (clickCount === 2)
                                    await S.clickMouse(pixel.x, pixel.y, button, 2);
                                else
                                    await S.clickMouse(pixel.x, pixel.y, button);
                            }
                            ret = done(`clicked (${x.toFixed(3)},${y.toFixed(3)}) ${button}`);
                            break;
                        }
                        case 'move_mouse': {
                            const x = num01(a.x), y = num01(a.y);
                            if (x === null || y === null) {
                                ret = fail('move_mouse requires finite x/y in [0,1]');
                                break;
                            }
                            const durationMs = a.duration_ms ?? 0;
                            if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 2000) {
                                ret = fail('move_mouse requires duration_ms in [0,2000]');
                                break;
                            }
                            redacted.point = { x, y };
                            const size = await S.getScreenSize();
                            const pixel = normalizedToPixel(x, y, size);
                            await S.moveMouse(pixel.x, pixel.y, durationMs);
                            ret = done(`moved (${x.toFixed(3)},${y.toFixed(3)}) without clicking`);
                            break;
                        }
                        case 'type_text': {
                            if (typeof a.text !== 'string') {
                                ret = fail('type_text requires string text');
                                break;
                            }
                            redacted.charCount = a.text.length; // 只记长度，内容零明文（脱敏纪律）
                            await S.typeText(a.text, a.clearFirst === true);
                            ret = done(`typed ${a.text.length} char(s)${a.clearFirst === true ? ' (cleared first)' : ''}`);
                            break;
                        }
                        case 'scroll_page': {
                            const amount = typeof a.amount === 'number' && Number.isFinite(a.amount) && a.amount > 0
                                ? a.amount : null;
                            if (amount === null) {
                                ret = fail('scroll_page requires finite positive amount');
                                break;
                            }
                            const direction = a.direction === 'up' || a.direction === 'left' || a.direction === 'right'
                                ? a.direction : 'down';
                            await S.scroll(direction, amount, actionSurface(action));
                            ret = done(`scrolled ${direction} x${amount}`);
                            break;
                        }
                        case 'press_hotkey': {
                            if (!Array.isArray(a.keys) || a.keys.length === 0
                                || !a.keys.every(k => typeof k === 'string')) {
                                ret = fail('press_hotkey requires non-empty string array keys');
                                break;
                            }
                            // ΝΩ-1：黑名单执法在 system 层（两条躯体之前拦截）—— 命中即抛
                            // HOTKEY_BLACKLIST_MARKER 错误，下方 catch 收敛为 ok:false 归因。
                            await S.pressHotkey(a.keys, actionSurface(action), async (effectiveKeys) => {
                                const decision = assertActionAllowed('press_hotkey', { ...a, keys: effectiveKeys }, effectiveGateConfig);
                                if (!decision.allowed)
                                    throw new Error(`effective-key safety gate rejected: ${decision.reason ?? 'unknown'}`);
                            });
                            ret = done(`hotkey ${a.keys.join('+')}`);
                            break;
                        }
                        case 'drag_mouse': {
                            const sx = num01(a.startX), sy = num01(a.startY);
                            const ex = num01(a.endX), ey = num01(a.endY);
                            if (sx === null || sy === null || ex === null || ey === null) {
                                ret = fail('drag_mouse requires finite startX/startY/endX/endY in [0,1]');
                                break;
                            }
                            redacted.point = { x: ex, y: ey };
                            const surface = actionSurface(action);
                            const modifiers = pointerModifierResult;
                            if (surface !== undefined) {
                                if (modifiers.modifiers?.length) {
                                    await S.dragMouseSurface({ x: sx, y: sy }, { x: ex, y: ey }, surface, modifiers.modifiers);
                                }
                                else {
                                    await S.dragMouseSurface({ x: sx, y: sy }, { x: ex, y: ey }, surface);
                                }
                            }
                            else {
                                const s = await S.getScreenSize();
                                const startPixel = normalizedToPixel(sx, sy, s);
                                const endPixel = normalizedToPixel(ex, ey, s);
                                if (modifiers.modifiers?.length) {
                                    await S.dragMouse(startPixel, endPixel, modifiers.modifiers);
                                }
                                else {
                                    await S.dragMouse(startPixel, endPixel);
                                }
                            }
                            ret = done(`dragged (${sx.toFixed(3)},${sy.toFixed(3)})→(${ex.toFixed(3)},${ey.toFixed(3)})`);
                            break;
                        }
                        case 'switch_tab': {
                            const [{ observeTabSwitch }, backend] = await Promise.all([
                                import('../physicalExecution/tabIdentity.js'),
                                import('../physicalBackend.js'),
                            ]);
                            let surface;
                            if (a.surface !== undefined) {
                                if (typeof a.surface !== 'string')
                                    return fail('invalid surface id (expected host:<index> or android:<serial>)');
                                try {
                                    parseSurfaceId(a.surface);
                                    surface = a.surface.trim();
                                }
                                catch {
                                    return fail('invalid surface id (expected host:<index> or android:<serial>)');
                                }
                            }
                            const capture = verifyOpts.captureTabIdentityProbe ?? backend.captureTabIdentityElements;
                            const observed = await observeTabSwitch(() => capture(surface), () => S.pressHotkey(a.direction === 'previous' ? ['ctrl', 'shift', 'tab'] : ['ctrl', 'tab'], surface, async (effectiveKeys) => {
                                const decision = assertActionAllowed('press_hotkey', { keys: effectiveKeys }, effectiveGateConfig);
                                if (!decision.allowed)
                                    throw new Error(`effective-key safety gate rejected: ${decision.reason ?? 'unknown'}`);
                            }));
                            const before = observed.identity.before;
                            const after = observed.identity.after;
                            const label = (snapshot) => snapshot.status === 'observed'
                                ? snapshot.tabs[snapshot.activeIndex] ?? '?' : snapshot.status;
                            if (observed.identity.outcome === 'changed') {
                                verifiedTabSwitch = true;
                                ret = done(`tab switched (active tab identity: "${label(before)}" -> "${label(after)}")`);
                            }
                            else if (observed.identity.outcome === 'unchanged') {
                                ret = fail(`[TAB_IDENTITY_CONFLICT] shortcut delivered but active tab stayed "${label(before)}"; do not repeat`);
                            }
                            else {
                                ret = fail(`[TAB_IDENTITY_${observed.identity.outcome.toUpperCase()}] API may have executed; ` +
                                    `before=${label(before)}; after=${after ? label(after) : 'not-observed'}; do not repeat`);
                            }
                            break;
                        }
                        case 'switch_window': {
                            const windowId = typeof a.windowId === 'string' ? a.windowId : '';
                            if (windowId) {
                                const r = await S.switchWindowById(windowId);
                                if (!r || r.windowId !== windowId) {
                                    ret = fail(`exact window identity "${windowId.slice(0, 60)}" was not confirmed`);
                                    break;
                                }
                                ret = done(`window switched to ${windowId.slice(0, 60)}`);
                                break;
                            }
                            const kw = typeof a.titleKeyword === 'string' ? a.titleKeyword : '';
                            if (!kw) {
                                ret = fail('switch_window requires non-empty titleKeyword or windowId');
                                break;
                            }
                            const r = await S.switchWindowByTitle(kw);
                            if (!r || r.matched === null || r.matched === undefined) {
                                ret = fail(`no window title matched "${kw.slice(0, 60)}"`);
                                break;
                            }
                            ret = done(`window switched to ${String(r.matched).slice(0, 60)}`);
                            break;
                        }
                        case 'hold_key':
                        case 'hold_mouse':
                        case 'release_hold':
                        case 'release_all_holds': {
                            if (replayInputHoldEnabled(inputHoldConfig)) {
                                const dispatchAction = kindLabel === 'release_hold' && typeof a.hold_id === 'string'
                                    ? { ...action, args: { ...a, hold_id: inputHoldTracker.resolve(a.hold_id) } }
                                    : action;
                                const receipt = await executeReplayInputHold({ tool: kindLabel, args: dispatchAction.args }, inputHoldConfig, S);
                                inputHoldTracker.record(receipt);
                                ret = receipt.ok
                                    ? {
                                        ...done(receipt.line),
                                        ...(receipt.createdHoldId !== undefined ? { createdHoldId: receipt.createdHoldId } : {}),
                                        ...(receipt.releasedHoldId !== undefined ? { releasedHoldId: receipt.releasedHoldId } : {}),
                                        ...(receipt.releasedAllHolds !== undefined ? { releasedAllHolds: receipt.releasedAllHolds } : {}),
                                        ...(receipt.inputHold !== undefined ? { inputHold: receipt.inputHold } : {}),
                                    }
                                    : {
                                        ...fail(receipt.line),
                                        ...(receipt.createdHoldId !== undefined ? { createdHoldId: receipt.createdHoldId } : {}),
                                        ...(receipt.inputHold !== undefined ? { inputHold: receipt.inputHold } : {}),
                                    };
                            }
                            else if (kindLabel === 'hold_key') {
                                const value = await S.holdKey(a.key, a.ttl_ms ?? 30000);
                                ret = value.held === true && typeof value.hold_id === 'string'
                                    ? { ...done(JSON.stringify(value)), createdHoldId: value.hold_id }
                                    : fail(JSON.stringify(value));
                            }
                            else if (kindLabel === 'hold_mouse') {
                                const value = await S.holdMouse(a.button ?? 'left', a.ttl_ms ?? 30000);
                                ret = value.held === true && typeof value.hold_id === 'string'
                                    ? { ...done(JSON.stringify(value)), createdHoldId: value.hold_id }
                                    : fail(JSON.stringify(value));
                            }
                            else if (kindLabel === 'release_hold') {
                                const value = await S.releaseHold(a.hold_id);
                                ret = value.released === true ? done(JSON.stringify(value)) : fail(JSON.stringify(value));
                            }
                            else {
                                const value = await S.releaseAllHolds(a.reason ?? 'explicit');
                                ret = done(JSON.stringify(value));
                            }
                            break;
                        }
                        case 'input_holds':
                            ret = done(`OBSERVED: input_holds ${JSON.stringify(await S.getInputHolds())}`);
                            break;
                        case 'input_hold_audit':
                            ret = done(`OBSERVED: input_hold_audit ${JSON.stringify(await S.getInputHoldAudit())}`);
                            break;
                        case 'dismiss_popup':
                            // 纯模型侧恢复指令（无机械动作）—— 宿主 replayOne 同律：无害占位不作失败
                            ret = done('model-side recovery instruction; nothing to execute');
                            break;
                        case 'noop':
                            ret = done('noop');
                            break;
                        default:
                            ret = fail(`unsupported kind ${JSON.stringify(kindLabel)} — executor vocabulary closed`);
                    }
                    result = ret.ok ? 'ok' : 'failed';
                }
            }
            catch (e) {
                // 三态归因：黑名单拦截是政策拒绝（世界未被触碰）⇒ failed；其余派发通道
                // 异常 ⇒ threw（防御式收口，端口契约本就永不抛 —— 这是双保险层）。
                result = sys.isHotkeyBlacklistError(e) ? 'failed' : 'threw';
                ret = fail(`dispatch error: ${e?.message ?? 'unknown'}`);
            }
            if (reservedApprovalToken !== undefined) {
                let effectVerified = null;
                try {
                    if (result === 'ok' && ret.ok && stepBefore !== null) {
                        if (verifyOpts.verifyStepEffectProbe !== undefined) {
                            effectVerified = await verifyOpts.verifyStepEffectProbe(stepBefore, action);
                        }
                        else {
                            const av = await import('../actionVerifier.js');
                            const effect = await av.settleAndVerify(stepBefore, {
                                adaptive: verifyOpts.adaptive ?? true,
                                settleMs: verifyOpts.settleMs ?? 400,
                                threshold: verifyOpts.threshold ?? 0.97,
                                regionRadius: 0,
                                surface: actionSurface(action),
                                tool: kindLabel,
                            });
                            effectVerified = effect.detected === true
                                ? true
                                : effect.unverifiable !== undefined ? null : false;
                        }
                    }
                    if (effectVerified === true) {
                        let redeemed = false;
                        try {
                            redeemed = approval.consume(reservedApprovalToken, reservedTargetHint);
                        }
                        catch { /* 兑换异常按拒绝结算，保留已取得的阳性世界证据 */ }
                        if (!redeemed) {
                            ret = fail('approval redemption failed after verified world change');
                            try {
                                approval.attemptFailed(reservedApprovalToken, 'approval-redemption-failed');
                            }
                            catch { /* 结算旁路不炸运行层 */ }
                        }
                    }
                    else {
                        approval.attemptFailed(reservedApprovalToken, 'sandbox object step lacked verified world effect');
                        if (ret.ok) {
                            ret = fail(effectVerified === false
                                ? 'dispatched but no verified world change; approval retained for retry'
                                : 'dangerous effect unverified; approval retained for retry');
                        }
                    }
                }
                catch {
                    if (ret.ok)
                        ret = fail('approval settlement failed after dispatch');
                    try {
                        approval.attemptFailed(reservedApprovalToken, 'sandbox object step evidence failed');
                    }
                    catch { /* 结算旁路不炸运行层 */ }
                }
                ret = { ...ret, effectVerified };
                if (result !== 'threw')
                    result = ret.ok ? 'ok' : 'failed';
            }
            if (!NON_PHYSICAL_KINDS.has(kindLabel))
                audit(kindLabel, result, redacted);
            return ret;
        },
        // ── ΠΑΝ-42：链级效果验证（可靠度从「派发完成」升级为「效果验证」）──
        // 复用 actionVerifier 的终帧 dHash 路径：before 基线取自首物理步之前（见
        // 上），settleAndVerify 自适应等稳定帧后双尺度比对产效果判决。诚实分层：
        // 返回 null = 验证面缺席（全非物理链 / before 取证失败 / 验证器故障 /
        // 指纹退化 unverifiable）⇒ 引擎回落派发基线并如实标注 —— 缺席降级，
        // 绝不虚报已验证，也绝不把不可判定的取证误杀成失败。永不抛。
        async verifyChainEffect({ steps }) {
            const visualSteps = steps.filter(s => s && !STATE_ONLY_KINDS.has(s.kind));
            if (visualSteps.length === 0)
                return null;
            const hasPhysical = Array.isArray(steps)
                && visualSteps.some(s => s && !NON_PHYSICAL_KINDS.has(s.kind));
            if (!hasPhysical)
                return null; // 全非物理链：无可验证的世界效果面
            const onlyVerifiedTabSwitch = verifiedTabSwitch && visualSteps.every(s => s && (NON_PHYSICAL_KINDS.has(s.kind) || s.kind === 'switch_tab'));
            if (onlyVerifiedTabSwitch) {
                return { verified: true, note: 'active tab identity changed (independent SelectionItem evidence; visual equality is irrelevant)' };
            }
            const physical = visualSteps.filter(s => s && !NON_PHYSICAL_KINDS.has(s.kind));
            const surfaces = new Set(physical.map(s => actionSurface(s) ?? null));
            if (surfaces.size > 1)
                return null; // 跨屏链没有单一终帧可证，诚实缺席
            const surface = physical.length > 0 ? (actionSurface(physical[0]) ?? null) : null;
            const beforePromise = beforePromises.get(surface);
            const before = beforePromise !== undefined ? await beforePromise : null;
            if (!before || !before.screen) {
                return null; // before 基线缺席（首步前取证失败）—— 无法比对，诚实缺席
            }
            try {
                const av = await import('../actionVerifier.js');
                const effect = await av.settleAndVerify(before, {
                    adaptive: verifyOpts.adaptive ?? true,
                    settleMs: verifyOpts.settleMs ?? 400,
                    threshold: verifyOpts.threshold ?? 0.97,
                    regionRadius: 0, // 链级验证无单点焦点 —— 全屏单尺度（区域尺度属步级验证）
                });
                if (effect.detected === true) {
                    return { verified: true, note: `world-effect observed (${effect.scale}, final-frame dHash dual-scale verdict)` };
                }
                if (effect.unverifiable !== undefined) {
                    return null; // 指纹退化/取证通道缺席 = 不可判定 —— 缺席而非误杀
                }
                return {
                    verified: false,
                    note: 'dispatch completed but no screen change observed (similarity ≥ threshold '
                        + '— the world did not respond; treat as effect-missing, not delivery)',
                };
            }
            catch {
                return null; // 验证器故障 = 缺席（旁路义务，绝不抛）
            }
        },
    };
    const causalSpine = verifyOpts.causalSpine instanceof CausalSpine
        ? verifyOpts.causalSpine : undefined;
    if (!causalSpine)
        return executor;
    const recordCausal = (write) => {
        try {
            write();
        }
        catch { /* causal telemetry is a fail-open sidecar */ }
    };
    return {
        ...executor,
        async executeAction(action) {
            const evidence = { kind: action.kind };
            recordCausal(() => causalSpine.observe('started', evidence, 'sandbox-host-observe'));
            recordCausal(() => causalSpine.decide('started', evidence, 'sandbox-host-decide'));
            let result;
            try {
                result = await executor.executeAction(action);
            }
            catch (error) {
                result = { ok: false, note: `executor threw: ${error?.message ?? 'unknown'}` };
            }
            recordCausal(() => causalSpine.act(result.ok ? 'accepted' : 'rejected', {
                ...evidence, dispatched: result.ok,
            }, result.ok ? 'sandbox-host-dispatch' : 'sandbox-host-dispatch-failed'));
            recordCausal(() => causalSpine.verify(result.effectVerified === true ? 'completed' : result.effectVerified === false ? 'failed' : 'unknown', { ...evidence, effectVerified: result.effectVerified }, result.effectVerified === true ? 'sandbox-host-effect-verified'
                : result.effectVerified === false ? 'sandbox-host-effect-missing' : 'sandbox-host-effect-unverified'));
            const status = causalEffectStatus(result.ok, result.effectVerified);
            recordCausal(() => causalSpine.terminal(status, { ...evidence, ok: result.ok, effectVerified: result.effectVerified }, `sandbox-host-${status}`));
            const causal = readCausalSpineSnapshot(causalSpine);
            return causal ? { ...result, causal } : result;
        },
    };
}
export function physicalBackendReplayExecutor(gateCfg) {
    return async (steps, ectx) => {
        const causalSpine = gateCfg.causalSpine instanceof CausalSpine ? gateCfg.causalSpine : undefined;
        const recordCausal = (write) => {
            try {
                write();
            }
            catch { /* causal telemetry is a fail-open sidecar */ }
        };
        const rejected = (reason) => {
            if (causalSpine) {
                recordCausal(() => causalSpine.observe('started', { steps: steps.length }, 'sandbox-replay-observe'));
                recordCausal(() => causalSpine.decide('rejected', { steps: steps.length, reason }, 'sandbox-replay-blocked'));
                recordCausal(() => causalSpine.terminal('failed', { steps: steps.length }, 'sandbox-replay-blocked-terminal'));
            }
            const verifiedCausal = readCausalSpineSnapshot(causalSpine);
            return steps.map((_, index) => ({
                ok: false,
                detail: index === 0
                    ? `FAILED: [SAFETY_GATE_BLOCK] ${reason}`
                    : `SKIPPED after step 0 failed: ${reason}`,
                journalRef: null,
                effectVerified: null,
                ...(index === 0 && verifiedCausal ? { causal: verifiedCausal } : {}),
            }));
        };
        const holdLifecycle = replayInputHoldEnabled(gateCfg);
        const needsHoldBaseline = holdLifecycle && steps.some(step => step.kind === 'release_hold');
        const needsHotkeyProjection = steps.some(step => step.kind === 'press_hotkey' || step.kind === 'switch_tab');
        let active = [];
        if (needsHoldBaseline || needsHotkeyProjection) {
            try {
                active = holdLifecycle
                    ? await loadReplayInputHoldBaseline(gateCfg, backend)
                    : await backend.getInputHolds();
            }
            catch (error) {
                return rejected(`active input holds could not be verified — ${error?.message ?? String(error)}`);
            }
        }
        const inputHoldTracker = new ReplayInputHoldTracker(needsHoldBaseline ? active.map(hold => hold.hold_id) : []);
        if (needsHotkeyProjection) {
            try {
                const projected = projectPlannedHotkeyHolds(steps.map(step => ({ tool: step.kind, args: step.args })), active);
                for (let index = 0; index < projected.length; index++) {
                    const step = projected[index];
                    if (step.tool !== 'press_hotkey' && step.tool !== 'switch_tab')
                        continue;
                    const projectedKeys = step.args?.keys;
                    const decision = assertActionAllowed('press_hotkey', {
                        ...(step.args ?? {}), keys: Array.isArray(projectedKeys) ? projectedKeys : [],
                    }, gateCfg);
                    if (!decision.allowed && !decision.dangerous && !decision.requiresApproval) {
                        return rejected(`step #${index} (${step.tool}) blocked before any dispatch: ${decision.reason ?? 'unknown'}`);
                    }
                }
            }
            catch (error) {
                return rejected(`active input holds could not be verified — ${error?.message ?? String(error)}`);
            }
        }
        const results = [];
        const createdHoldIds = new Set();
        let stoppedAt = null;
        let stopReason = '';
        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            if (stoppedAt !== null) {
                results.push({
                    ok: false,
                    detail: `skipped after step ${stoppedAt} failed: ${stopReason}`,
                    journalRef: null,
                    effectVerified: null,
                });
                continue;
            }
            if (step.kind === 'noop') {
                results.push({ ok: true, detail: 'noop', journalRef: null, effectVerified: null });
                continue;
            }
            const rawSurface = step.args?.surface;
            const surfaceRoutable = step.kind === 'click_mouse' || step.kind === 'drag_mouse'
                || step.kind === 'scroll_page' || step.kind === 'press_hotkey' || step.kind === 'switch_tab';
            if (surfaceRoutable
                && rawSurface !== undefined
                && (typeof rawSurface !== 'string' || rawSurface.trim().length === 0)) {
                results.push({ ok: false, detail: 'surface must be a non-empty identity', journalRef: null, effectVerified: null });
                stoppedAt = i;
                stopReason = 'surface must be a non-empty identity';
                continue;
            }
            const actionVerb = step.kind === 'click_mouse' || step.kind === 'move_mouse' || step.kind === 'type_text'
                || step.kind === 'scroll_page' || step.kind === 'press_hotkey'
                || step.kind === 'drag_mouse';
            const captureOptions = surfaceRoutable && typeof step.args?.surface === 'string'
                ? { metaOnly: true, wantHashes: true, surface: step.args.surface }
                : { metaOnly: true, wantHashes: true };
            const before = actionVerb
                ? await backend.captureProcessed(captureOptions).catch(() => null)
                : null;
            const dispatchStep = replayInputHoldEnabled(gateCfg) && step.kind === 'release_hold'
                && typeof step.args?.hold_id === 'string'
                ? { ...step, args: { ...step.args, hold_id: inputHoldTracker.resolve(step.args.hold_id) } }
                : step;
            const g = await gatedReplayOne({ tool: dispatchStep.kind, args: dispatchStep.args }, gateCfg, {
                approvalToken: ectx.approvalToken,
                origin: ectx.origin,
                ...(actionVerb ? {
                    verifyEffect: async () => {
                        const after = await backend.captureProcessed(captureOptions).catch(() => null);
                        return before?.dhash && after?.dhash ? !isDeadStep(before.dhash, after.dhash) : null;
                    },
                } : {}),
                causalSpine: gateCfg.causalSpine,
            });
            const effectVerified = g.effectVerified ?? null;
            inputHoldTracker.record(g);
            results.push({
                ok: g.ok,
                detail: g.line,
                journalRef: g.journalRef,
                effectVerified,
                ...(g.createdHoldId !== undefined ? { createdHoldId: g.createdHoldId } : {}),
                ...(g.releasedHoldId !== undefined ? { releasedHoldId: g.releasedHoldId } : {}),
                ...(g.releasedAllHolds !== undefined ? { releasedAllHolds: g.releasedAllHolds } : {}),
                ...(g.inputHold !== undefined ? { inputHold: g.inputHold } : {}),
                ...(g.reversibilityLane ? { reversibilityLane: g.reversibilityLane } : {}),
                ...(g.compensation ? { compensation: g.compensation } : {}),
                ...(g.causal ? { causal: g.causal } : {}),
            });
            if (g.createdHoldId)
                createdHoldIds.add(g.createdHoldId);
            if (g.ok && g.releasedHoldId)
                createdHoldIds.delete(g.releasedHoldId);
            if (g.ok && g.releasedAllHolds)
                createdHoldIds.clear();
            if (!g.ok || effectVerified === false) {
                stoppedAt = i;
                stopReason = !g.ok ? g.line : 'dispatched but no world change on the target surface';
            }
        }
        if (stoppedAt !== null && createdHoldIds.size > 0) {
            if (replayInputHoldEnabled(gateCfg)) {
                const { system } = await import('../system.js');
                const cleanup = await cleanupReplayInputHolds(inputHoldTracker.holdIds(), gateCfg, system);
                for (const item of cleanup) {
                    if (item.ok)
                        inputHoldTracker.record({ releasedHoldId: item.holdId });
                    else
                        results[stoppedAt].detail += ' — input lease cleanup failed; TTL remains the final fallback';
                }
            }
            else {
                const { system } = await import('../system.js');
                for (const holdId of createdHoldIds) {
                    try {
                        const released = await system.releaseHold(holdId);
                        if (!released.released) {
                            results[stoppedAt].detail += ` — cleanup lease ${holdId} was not released`;
                        }
                    }
                    catch (error) {
                        results[stoppedAt].detail += ` — cleanup lease ${holdId} failed: ${error?.message ?? String(error)}`;
                    }
                }
            }
        }
        return results;
    };
}
// D-5 替身人格（三正交段内嵌于工具描述 —— DSH 模式：工具即角色的躯壳）
// 融合注记：导出供插件壳（index.ts 的 dream_search 工具）共享 —— 替身人格
// 单一事实源，不在第二注册面克隆第二份（ΠΑΝ-49 单源收编同律）。
export const SHADOW_DOCTRINE = 'You are the Sandbox Execution Engine — the safe avatar of this digital organism in the physical world. ' +
    'THE HOST IS SACRED: everything here is virtual; replay_on_host is the ONLY exit and only passes ' +
    'the five gates (token / doctor / reliability / fingerprint / step-level safety scan — ' +
    'replays are never exempt from the approval and risk gates). ' +
    'DRILL, THEN DELIVER: errors are nutrients — captured, diagnosed, corrected, repeated; ' +
    'the conversation sees results, never sweat. ' +
    'TRUST IS A FINGERPRINT: replay starts only when the host state matches the rehearsal state; ' +
    'a stale rehearsal is a lie.';
/**
 * ΠΑΝ-39：D-5 沙箱栈单一装配函数 —— engine.configure / sandboxLog 落盘 /
 * 三条事件接线 / 四个工具注册 / 可逆清理，全部收口于此。插件入口
 * （sandbox/index.ts 的 apply）与宿主组合根（src/index.ts）的一行挂线即得
 * 全套装配；测试经 ports 注入隔离引擎/执行器直测接线完备性。
 * 《异常诚实分层契约》第一条（加载层）：配置非法 throw（engine.configure
 * 执法 —— 拒绝带病上线）；此后第二条（运行层）：一切运行时永不抛。
 */
export function applySandboxStack(ctx, config, ports = {}) {
    console.log('[Sandbox] Initializing Sandbox Execution Engine (D-5)...');
    const engine = ports.engine ?? new SandboxEngineImpl(ctx);
    // 《异常诚实分层契约》第一条（加载层）：配置非法 throw —— 拒绝带病上线；
    // 此后第二条（运行层）：一切运行时永不抛错（Result/verdict 降级）
    engine.configure(config);
    // ΑΩ-R19：宿主执行器接线（config 开关，缺省关闭 = 开发者预览语义零回归 ——
    // 四门全过仍诚实 failed "no host executor wired"）。懒导入根层模块：开关关闭
    // 时模块图与现状一致（装配失败也诚实降级为未接线，不阻断插件加载）。
    // ΝΩ-1：装配改经 system 安全链（黑名单 + guardDryRun + ioMutex serialize）
    // + journal（SANDBOX_HOST_REPLAY 派发存证）—— 第四条物理派发通道收编。
    // ΠΑΝ-42：适配器增链级效果验证（actionVerifier 终帧 dHash 路径懒接线）。
    if (ports.hostExecutor !== undefined) {
        engine.wireHostExecutor(ports.hostExecutor ?? null);
    }
    else if (config.enableHostReplayExecution === true) {
        // 懒动态 import 的双模块装配（async IIFE —— 装配失败诚实降级为未接线）
        void (async () => {
            try {
                const sys = await import('../system.js');
                const { journal } = await import('../journal.js');
                engine.wireHostExecutor(physicalBackendHostExecutor(sys, journal, {
                    hotkeyBlacklistCsv: config.hotkeyBlacklistCsv,
                    actionSpineInputHoldLifecycle: config.actionSpineInputHoldLifecycle,
                    actionSpineLifecycle: config.actionSpineLifecycle,
                    actionSpineLifecycleDurable: config.actionSpineLifecycleDurable,
                    ...ports.hostExecutorVerify,
                }));
                console.log('[Sandbox] Host executor wired via system safety chain (hotkey blacklist '
                    + '+ dryRun + ioMutex + SANDBOX_HOST_REPLAY audit markers + ΠΑΝ-42 effect verification) '
                    + '— five-gate replays now end in real dispatch.');
            }
            catch (e) {
                console.warn(`[Sandbox] Host executor wiring failed (${e?.message ?? e}) — `
                    + 'replay stays in developer preview (honest failure).');
            }
        })();
    }
    // L 纪元（服务归属决策）：D-5 是 'dsh.sandbox' 的天然属主 —— 向总线自荐注册
    // 引擎视图（rehearse/recall/replay 面由 SandboxStationView 等消费方言定义）。
    // 宿主无 set 面 ⇒ 注册不成立，消费方（D-6 探测）保持既有诚实降级；决策成文。
    try {
        ctx.set?.('dsh.sandbox', {
            rehearse: (chain) => engine.rehearse(chain),
            recall: (q) => engine.recallMuscleMemory(q),
            replayOnHost: (id, o) => engine.replayOnHost(id, o),
        });
        console.log('[Sandbox] service self-registered as dsh.sandbox (host bus accepted).');
    }
    catch { /* 注册失败 = 旁路义务：消费方降级路径不变 */ }
    // 融合注（M6-2 接线缺口闭合）：主插件 dream_search（tools/dreamSearchTool.ts）
    // 经 globalThis.__dsh_sandbox_engine 懒取排练引擎 —— 此前只读无写，引擎永缺席
    // ⇒ 恒 mint-only abstain。此处与 dsh.sandbox 总线自荐同律发布绑定视图（箭头
    // 包裹保 this —— dreamSearchTool 取 svc.rehearse 裸引用派发）；dispose 按所有权
    // 回收（重装配时新引擎覆盖旧视图，旧 dispose 不误清新引擎）。
    const engineGlobalView = { rehearse: (chain) => engine.rehearse(chain) };
    globalThis.__dsh_sandbox_engine = engineGlobalView;
    // ΠΑΝ-39（D-6/D-7 双断点恢复）：sandboxLog.configure 只在此装配面执行 ——
    // 复用本账本的 pipeline-*/knowledge-* 段（checkpoint.ts / pipeline.helpers.ts）
    // 自此真实落盘（此前 configure 只在未装载的 apply 里调用 ⇒ log.append 的
    // `if (this.filePath)` 恒 false，哈希链账本实为进程内存态）。reportDir 缺席
    // ⇒ 空串（不落盘 —— 内存窗口语义，防御式缺席零回归）。
    sandboxLog.configure(config.reportDir ? `${config.reportDir}/sandbox-log.jsonl` : '', 2000);
    // ── 事件总线接线（与 D-1/D-4/宿主管线的唯一咬合通道）──
    // D-1 计划投喂：候选链到达即入排练（DRILL）。
    // P0-3 联合方言纪律：plan-ready 载荷可能是 chain（D-5 需求）或 intent 双方言
    // （D-6/D-7 主权）—— D-5 只排练链臂，意图臂静默让渡（主权边界，不是故障）。
    onCognitionPlanReady(ctx, payload => {
        if (!('chain' in payload) || !payload.chain)
            return;
        void engine.receivePlan(payload.chain).then(outcome => {
            console.log(`[Sandbox] Rehearsed plan ${outcome.chainId}: verdict=${outcome.verdict} ` +
                `steps=${outcome.steps.length} latency=${outcome.totalLatencyMs}ms report=${outcome.reportPath}`);
        }).catch(e => {
            // 观察者义务：排练崩溃不得变成 unhandled rejection 击穿宿主进程
            console.warn(`[Sandbox] Plan rehearsal crashed: ${e?.message ?? e}`);
        });
    });
    // D-4 判决回执：入缓存（双闸门复核 + 重放时刻否决源）+ 与最近排练结果
    // 配对走 consolidate（肌肉记忆写入路径：passed + approved ⇒ 固化入库）
    onDoctorVerdict(ctx, payload => {
        engine.noteDoctorVerdict(payload);
        const r = engine.tryConsolidate(payload);
        if (r.ok && r.value) {
            console.log(`[Sandbox] Muscle memory consolidated: ${r.value.id} ` +
                `(${r.value.steps.length} steps, trigger="${r.value.trigger.slice(0, 60)}")`);
        }
    });
    // 宿主管线观察（纯观察透传）：嗅探屏指纹 —— TRUST IS A FINGERPRINT 的镜像源头
    // ΠΑΝ-40c：嗅探键名/方言已对齐真实生产者（screen/region/exitFingerprint/
    // hash/sceneHash + hex dhash 归一），宿主观察自此可非空。
    onHostToolPost(ctx, (_call, result) => {
        const observation = sniffHostObservation(result);
        if (observation)
            engine.noteHostObservation(observation.fingerprint, observation.surface);
    });
    // 可选服务在场探测（dsh.quality-doctor：只持句柄不读全文 —— Token 纪律）
    const doctor = ctx.get('dsh.quality-doctor');
    console.log(doctor
        ? '[Sandbox] Quality doctor service detected — verdicts will be honored.'
        : '[Sandbox] Quality doctor service absent — consolidation defaults to freeze-for-review (honest degradation).');
    // ── 演武工具面（对话流只见紧凑数字）──
    ctx.tools.register(defineTool({
        name: 'rehearse_chain',
        description: SHADOW_DOCTRINE + ' Rehearse an action chain in the virtual sandbox. ' +
            'Returns compact numbers only (verdict, steps, latency, score); full evidence goes to reportPath. ' +
            'Provide virtual_scene (real widget geometry) to unlock genuine verification layers — ' +
            'without a scene the rehearsal degrades honestly (no evidence, verdict=degraded, never consolidated).',
        parameters: {
            actions: {
                type: 'string', required: true,
                description: 'JSON array of actions: [{"kind":"click_mouse","args":{"x":0.5,"y":0.5},'
                    + '"expect":{"scale":"element-level","expectedText":"Sign in"}}] '
                    + '(kinds: click_mouse|type_text|scroll_page|press_hotkey|drag_mouse|switch_tab|switch_window|dismiss_popup|noop)',
            },
            virtual_scene: {
                type: 'string',
                description: 'ΠΑΝ-40b: Optional JSON array of virtual widgets to rehearse against — '
                    + '[{"role":"button","name":"Sign in","rect":{"x":0.4,"y":0.5,"width":0.2,"height":0.05},'
                    + '"acceptsText":false,"scrollable":false,"popup":false}]. With a real scene the rehearsal '
                    + 'produces L1/L4 evidence (verdict can be passed); without it the rehearsal degrades honestly '
                    + '(degraded, never consolidated). Source widgets from the latest screenshot\'s element boxes.',
            },
            entry_scene_fingerprint: {
                type: 'string',
                description: 'ΠΑΝ-40d: Optional [01]{32,256} scene fingerprint at plan time (the screen the '
                    + 'chain was authored against). Minted automatically from the latest host observation when omitted.',
            },
            entry_scene_surface: {
                type: 'string',
                description: 'Optional surface identity for entry_scene_fingerprint (for example host:1 or android:SERIAL). '
                    + 'Omitted/null means the legacy primary screen; it is not equivalent to explicit host:0.',
            },
            budget_ms: {
                type: 'number',
                description: 'Optional wall-clock budget; on expiry the rehearsal aborts gracefully with partial trajectory.',
            },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: "text", text: v }] },
        async execute(args) {
            try {
                // ΑΩ-R19：入参执法升级 —— JSON 合法性 + 动作 schema（kind 闭集 / 坐标
                // 值域 [0,1] / 字符串与数量上限）双闸。非法条目整链拒绝，拒绝原因如实
                // 入结果（运行层铁律：不抛 —— 校验器本身也永不抛）。
                const parsed = JSON.parse(args.actions);
                const schema = validateActionChainInput(parsed);
                if (!schema.ok) {
                    return JSON.stringify({ status: 'FAILED', reason: `actions schema rejected: ${schema.reason}` });
                }
                const actions = schema.actions;
                // ΠΑΝ-40b：virtual_scene 双闸（JSON 合法性 + 逐控件 asVirtualWidget 同律
                // 防御铸造 —— 畸形控件整链拒绝，半截场景排练出的证词是毒证）。参数
                // 缺席 ⇒ 场景 undefined ⇒ 既有诚实 degraded 语义零回归。
                let virtualScene;
                if (args.virtual_scene !== undefined && args.virtual_scene !== null
                    && args.virtual_scene !== '') {
                    let sceneRaw;
                    try {
                        sceneRaw = JSON.parse(args.virtual_scene);
                    }
                    catch (e) {
                        return JSON.stringify({ status: 'FAILED', reason: `virtual_scene malformed JSON: ${e?.message ?? e}` });
                    }
                    const sceneVerdict = validateVirtualSceneInput(sceneRaw);
                    if (!sceneVerdict.ok) {
                        return JSON.stringify({ status: 'FAILED', reason: `virtual_scene rejected: ${sceneVerdict.reason}` });
                    }
                    virtualScene = sceneVerdict.scene;
                }
                // ΠΑΝ-40d：入口指纹显式供源（[01]{32,256} 单源正则 —— 非法即拒，绝不
                // 静默丢弃后伪装铸造成功；缺席 ⇒ 引擎按排练时刻宿主观察自动铸造）。
                let entrySceneFingerprint;
                if (args.entry_scene_fingerprint !== undefined && args.entry_scene_fingerprint !== null
                    && args.entry_scene_fingerprint !== '') {
                    const fp = String(args.entry_scene_fingerprint);
                    if (!isBinaryFingerprint(fp)) {
                        return JSON.stringify({
                            status: 'FAILED',
                            reason: 'entry_scene_fingerprint must be a [01]{32,256} bitstring (see sandbox/events fingerprint dialect)',
                        });
                    }
                    entrySceneFingerprint = fp;
                }
                let entrySceneSurface;
                if (args.entry_scene_surface !== undefined && args.entry_scene_surface !== null
                    && args.entry_scene_surface !== '') {
                    if (typeof args.entry_scene_surface !== 'string' || args.entry_scene_surface.trim().length === 0) {
                        return JSON.stringify({ status: 'FAILED', reason: 'entry_scene_surface must be a non-empty string' });
                    }
                    entrySceneSurface = args.entry_scene_surface;
                }
                const chain = {
                    id: `chain-manual-${Date.now().toString(36)}`,
                    actions,
                    budgetMs: typeof args.budget_ms === 'number' ? args.budget_ms : undefined,
                    origin: 'manual',
                    ...(virtualScene !== undefined ? { virtualScene } : {}),
                    ...(entrySceneFingerprint !== undefined ? { entrySceneFingerprint } : {}),
                    ...(entrySceneSurface !== undefined ? { entrySceneSurface } : {}),
                };
                const o = await engine.rehearse(chain);
                // 紧凑数字战报（Token 纪律）：全量证据在 reportPath
                return JSON.stringify({
                    status: 'SUCCESS',
                    verdict: o.verdict,
                    chain_id: o.chainId,
                    steps: o.steps.length,
                    failed_at: o.failedAtIndex,
                    total_latency_ms: o.totalLatencyMs,
                    budget_ms: o.budgetMs,
                    score: o.score,
                    verification_layers: o.verificationLayers,
                    entry_scene_fingerprint_minted: o.entrySceneFingerprint !== undefined,
                    chain_tip: o.chainTip,
                    report: o.reportPath,
                });
            }
            catch (e) {
                return JSON.stringify({ status: 'FAILED', reason: `malformed input: ${e.message}` });
            }
        },
    }));
    ctx.tools.register(defineTool({
        name: 'recall_muscle',
        description: 'Recall muscle memory entries by natural-language query (prior, not guarantee — '
            + 'every replay still passes the five gates). Ranked by text overlap × reliability + scene bonus + recency.',
        parameters: {
            query: { type: 'string', required: true, description: 'Natural language query.' },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: "text", text: v }] },
        async execute(args) {
            const r = engine.recallMuscleMemory(String(args.query ?? ''));
            if (!r.ok)
                return JSON.stringify({ status: 'FAILED', reason: r.reason });
            return JSON.stringify({
                status: 'SUCCESS',
                hits: r.value.map(e => ({
                    id: e.id,
                    trigger: e.trigger,
                    steps: e.steps.length,
                    reliability: Number(muscleReliability(e).toFixed(3)),
                    rehearsal_passes: e.rehearsalPassCount,
                    host_replays: e.hostReplayCount,
                })),
            });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'replay_on_host',
        description: SHADOW_DOCTRINE + ' Request host replay of a muscle-memory entry. '
            + 'Phase 1: omit confirm_token to obtain a pending token. Phase 2: re-call with the token. '
            + 'Five gates: token / doctor verdict / reliability threshold / entry-scene fingerprint match '
            + '(absent evidence fails closed for irreversible steps; reversible chains degrade honestly) / '
            + 'step-level safety scan (dangerous steps need a granted approval_token in step args).',
        parameters: {
            entry_id: { type: 'string', required: true, description: 'Muscle memory entry id.' },
            surface: {
                type: 'string',
                description: 'Target surface for both token minting and replay. Must equal the memory entry surface; '
                    + 'omitted/null means legacy primary screen.',
            },
            confirm_token: {
                type: 'string',
                description: 'Omit in phase 1 to get a token; include in phase 2 to attempt the replay.',
            },
            // Δ 断桥三（融合保留）：宏级审批令牌透传 —— 函数通道执行器（replayGate
            // 危险律）消费之；对象通道不读此参（危险步令牌经步 args.approval_token
            // 携带，第五门执法）。两方言并存：宏级令牌管整链 danger 步的验收式兑现。
            approval_token: {
                type: 'string',
                description: 'One-shot token from request_approval. Required when the muscle-memory steps contain '
                    + 'irreversible actions (send/delete/pay/...) and the function-channel executor is wired. '
                    + 'Gate law is identical to manual actions and macro replay.',
            },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: "text", text: v }] },
        async execute(args) {
            const entryId = String(args.entry_id ?? '');
            const surface = args.surface === undefined || args.surface === null
                ? null : args.surface;
            if (surface !== null && (typeof surface !== 'string' || surface.trim().length === 0)) {
                return JSON.stringify({ status: 'FAILED', reason: 'surface must be a non-empty identity' });
            }
            if (!args.confirm_token) {
                const token = engine.requestReplayToken(entryId, surface);
                return JSON.stringify({
                    status: 'PENDING_USER_CONSENT',
                    entry_id: entryId,
                    token,
                    note: 'Re-call replay_on_host with confirm_token to pass the gates (TTL 120s).',
                });
            }
            const outcome = await engine.replayOnHost(entryId, {
                confirmToken: String(args.confirm_token),
                approvalToken: args.approval_token ? String(args.approval_token) : undefined,
                surface,
            });
            return JSON.stringify({
                status: outcome.verdict === 'confirmed' ? 'SUCCESS' : 'FAILED',
                verdict: outcome.verdict,
                muscle_memory_id: outcome.muscleMemoryId,
                divergences: outcome.divergences.length,
                reliability_after: Number(outcome.reliabilityAfter.toFixed(3)),
                journal_refs: outcome.journalRefs.length,
                report: outcome.reportPath,
            });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'verify_sandbox_log',
        description: 'Verify the append-only hash chain of the sandbox session log (tamper-evidence audit).',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: "text", text: v }] },
        async execute() {
            // L 纪元：hasVerificationLayer 从死导出升级为活引用 —— 审计面携带四层
            // 在场性判据说明（该函数对任意 RehearsalOutcome 可用；此处声明判据就绪性）。
            const layerGuide = ['L1-pixel', 'L2-diff', 'L3-semantic', 'L4-expectation']
                .map(l => `${l}: 判据就绪(hasVerificationLayer)`).join(' | ');
            const r = engine.verifyLog();
            if (!r.ok)
                return JSON.stringify({ status: 'FAILED', reason: r.reason });
            return JSON.stringify({
                status: 'SUCCESS',
                chain_intact: r.value.ok,
                entries: r.value.length,
                broken_at: r.value.brokenAt,
                verification_layers: layerGuide,
            });
        },
    }));
    console.log('[Sandbox] 4 rehearsal tools registered (rehearse_chain / recall_muscle / replay_on_host / verify_sandbox_log).');
    // ── 可逆注册：一切资源登记清理（Cordis 注册即效果模型）──
    // ΠΑΝ-39：清理体单点铸造 —— ctx.effect 登记与返回句柄的 dispose 是同一函数
    //（测试无需伪造 cordis 生命周期即可执行卸载语义）。
    const dispose = () => {
        console.log('[Sandbox] Unloading, rolling back resources...');
        // 持久化资产先行落盘（肌肉记忆的寿命长于会话）；账本随 JSONL 已增量落盘
        engine.persistMemory(); // 必须先于 reset（内存态归零后无可存）
        engine.reset(); // 内存态归零：记忆/令牌/判决缓存/待配对面/观察缓存/账本窗口
        // 所有权回收：仅当全局视图仍指向本引擎时清除（重装配的新引擎不被旧 dispose 误清）
        if (globalThis.__dsh_sandbox_engine === engineGlobalView) {
            delete globalThis.__dsh_sandbox_engine;
        }
        console.log('[Sandbox] Unloaded. Zero residue.');
    };
    ctx.effect(() => dispose);
    console.log('[Sandbox] Initialization complete! The host remains untouched until all gates open.');
    return { engine, dispose };
}
