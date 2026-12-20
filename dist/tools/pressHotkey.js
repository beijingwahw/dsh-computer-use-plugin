// src/tools/pressHotkey.ts
// Σ 纪元（Σ-3）重铸：从 46 行薄委托（白名单下沉 + 锚点）进化为带验证环的
// 完整动作工具 —— 「按下即成功」的盲信由 hotkeySemantics 的三分判决律接管：
//   copy 类（回执即证据）：屏幕零变化是常态，绝不误报 no-op；
//   window/paste/cut 类（变化即证据）：世界必须回应，无变化才是警报；
//   unknown 类（语义随焦点）：保守默认回执即证据 —— 宁可少一次警报，
//   不可一次假警报（假警报的代价：模型无谓重击 + 边缘系统慢性焦虑）。
// 白名单、数量对账、对称时序仍全部下沉 system.pressHotkey；B-4：锚点走
// toolResult 工厂。Φ-3 髓鞘 + Φ-1 动力学 + Φ-2 唤醒三器官随验证环一并接线
//（click 是范式，本工具是其热键方言）。回退律：髓鞘缺席 ⇒ 三段旧路零回归。
//
// P1-3：系统级热键黑名单拦截在 system 层执法，工具层按错误类别给出针对性 next_step。
// P1-1：IO 排队超时（[TIMEOUT] 方言）透传 + 专属恢复指引。
//
// ΠΑΝ-12（键盘侧门封堵 · 批判报告 C1-5 H5 的修法面）：press_hotkey 接入
// actionGate 闸门（此前完全在 ActionKind 闭集之外 —— 点击危险按钮后
// press_hotkey(['enter']) 激活确认零审批；敏感焦点上 ctrl+v 把剪贴板粘进
// 凭据框绕过 sensitive-input 闸）。执法三层（判定事实源 = actionGate）：
//   ① 黑名单和弦（config.hotkeyBlacklist 随 config 在场时前置结构化拒绝；
//     缺 config 的调用方保持完全旧路径 —— system 层 P1-3 执法不变，p1-fixes
//     的 FAILED 方言逐字节保持）；
//   ② ctrl/cmd+v × 敏感焦点 ⇒ sensitive-input（凭据粘贴不代劳）；
//   ③ context_description 命中危险词 ⇒ 审批域（enter 激活危险默认钮的主通道，
//     一枚已授予令牌可解 —— 与 click 闸门同律）。
// 危险语义放行后的一次性令牌律：物理派发前 beginAttempt 预留，派发后仅在世界
// 验证通过时 consume；死步、证据缺席或异常均 attemptFailed 续期，绝不焚毁同意。
//
// 融合注（Σ-3 × ΑΝΒ-2 裁决）：证据车道只对「选族和弦 + 验证面就绪 + 锚在场」
// 开放 —— 远程兼容铁律硬钉（anab2 C4/C6：非选族零快照、无锚零快照，回执逐字节
// 不变；C7：快照车道故障 ⇒ 诚实 blind，绝不抛、不阻断派发）。Σ-3 接线（髓鞘
// 优先/三段回退/三分判决单源消费）在选族车道内全数保留；选族验证锚定 caret
// 阶梯（点击 ＞ 窗口中心伪锚）、区域半径用 plain regionVerifyRadius（95% 可见
// 性阈的校准口径）—— 选区检查与验证环共用同一对前/后帧（单证据车道，不双倍
// 往返）。非选族和弦无验证面：effect 缺席 ⇒ hotkeyFailureAlarm 无证据不警报。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system, isHotkeyBlacklistError } from '../system.js';
import { IoTimeoutError, isIoTimeoutError } from '../ioMutex.js';
import { captureBefore, settleAndVerify, actWithEvidence } from '../actionVerifier.js';
import { toolOk, toolErr } from '../toolResult.js';
import { classifyHotkey, hotkeyFailureAlarm } from '../hotkeySemantics.js';
import { parseExpectation } from '../intent.js';
import { quantum } from '../quantumSense.js';
import { limbic } from '../arousal.js';
import { actionDynamics, actionKeyOf } from '../actionDynamics.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { assertActionAllowed } from './actionGate.js';
import { reserveActionAttempt, settleActionAttemptDetailed } from './actionSpine.js';
import { runActionLifecycle } from '../actionLifecycle.js';
import { compensationStateAnchor } from '../compensationRecovery.js';
import { replayTargetHintOf } from '../replayCore.js';
import { focusTracker, resolveCaretAnchor, refreshCaretPseudoAnchorAfterNavKey, recordSelectionVerification, invalidateSelectionVerification, } from '../focusTracker.js';
import { guardClickFocus, markersOfConfig } from '../windowFocusGuard.js';
/**
 * ΝΩ-31（人体工学）：白名单键集 —— system 层 `_getKey` fallbackMap 的键名镜像
 * （单一执法事实源仍在 system 层：白名单外的键名由 system.pressHotkey 拒绝；
 * 系统级热键黑名单 alt+f4/meta/... 在其上再拦一道）。此处枚举进 schema 的唯一
 * 目的是把合法键集**前置呈现给模型**：协议层即拒（ToolArgsError），模型不必
 * 先错一次才知道键名是否合法。漂移防线：no31 测试对照 system.ts 源码
 * fallbackMap —— system 层改键集而此处未跟 ⇒ 测试红。
 */
export const HOTKEY_WHITELIST_KEYS = [
    'ctrl', 'cmd', 'alt', 'shift',
    'enter', 'tab', 'space', 'backspace', 'delete', 'esc',
    // R2-2: 导航/编辑键补齐（home/end/pageup/pagedown/方向键）—— suite-full 行级
    // 编辑任务的主路径（ctrl+home 回文首 / ctrl+end 跳文末 / shift+end 选整行 /
    // 方向键移动）。python 侧 _KEY_MAP 早已立法同集（"导航与编辑键——滚动/选择/
    // 对话框导航的键盘模态"），本镜像收口使三层（schema/system fallbackMap/python）
    // 收敛到同一生效键集。
    'home', 'end', 'pageup', 'pagedown', 'up', 'down', 'left', 'right',
    'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
    // R2-2: 全字母表补齐（原 a/c/v/z 四字母子集收口）—— 根因修复 R1-8 冒烟
    // 遗留①：白名单缺 s ⇒ ctrl+s 在协议层（schema 枚举 ToolArgsError）被拒 ⇒
    // 一切"ctrl+s 保存"类套件话术被迫走菜单旁路（R1-8 attempt5-9 的主要成本源）。
    // 立法依据：黑名单的宪法边界是**射向 OS 壳层/会话管理器的逃逸和弦**
    // （alt+f4 / meta 族 / ctrl+alt+delete / ctrl+shift+esc / alt+space），
    // 字母键无论与什么修饰键组合都在应用表面 + 纯视觉闭环内（效果可见可验证、
    // 可 ctrl+z 回滚）；危险和弦由 config.hotkeyBlacklist 独立执法且**不因本
    // 扩员弱化**——cmd+q（归一为 meta+q）仍被黑名单的 meta 单键条目与和弦条目
    // 双重命中。与 python _KEY_MAP 既有立法（"全字母表补齐——ctrl+s/ctrl+o/
    // ctrl+n 等组合的完整覆盖"）双向同步；win/meta/printscreen/insert/capslock
    // 刻意**不**入白名单（OS 壳层域 / 无套件需求面）。
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
    'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
    // D-G57（R2-2 余量）：数字键 0-9 补齐 —— 与字母同律（应用内安全面）。
    // 根因同源镜像滞后：python _KEY_MAP 早已含 range(0,10)、shaper Linux 臂已用
    // ctrl+0 缩放归零，但本白名单与 system fallbackMap 缺 0-9 ⇒ ctrl+0/ctrl+1..9
    // （浏览器/IDE 标签导航）协议层即拒。数字和弦无论与 ctrl/alt/shift 何组合都在
    // 应用表面 + 纯视觉闭环内（可逆）；win/meta 仍排除 ⇒ win+1..9 任务栏发射和弦
    // 无法成形，黑名单语义不动（安全边界不因本扩员弱化）。'+' 符号为离线不可验
    // 余量（nut-js PascalCase 枚举/布局相关，须真机确认），不在本扩员内。
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
];
/**
 * R5-2（T8·选区回执）：选族和弦判定 —— shift + 导航键（home/end/方向键/
 * pageup/pagedown）会改变文本选区。此类和弦的效果（选区高亮）在回执中
 * 不可机检（无光标锚定的验证区域），须明示「未证实」并前置视觉核验。
 * 纯文本增强：锚点形状与非选族和弦回执逐字节不变。
 */
const SELECTION_NAV_KEYS = new Set([
    'home', 'end', 'left', 'right', 'up', 'down', 'pageup', 'pagedown',
]);
export function isSelectionChord(keys) {
    if (!Array.isArray(keys) || keys.length < 2)
        return false;
    const lower = keys.map((k) => (typeof k === 'string' ? k.toLowerCase() : ''));
    return lower.includes('shift') && lower.some((k) => SELECTION_NAV_KEYS.has(k));
}
// ─── ΑΝΒ-2（W-08 · D2-d）：选族区域 dHash 效果验证的立法常量与话术 ───
/**
 * ΑΝΒ-2（W-08）：选区可见性判定阈（区域相似度百分比上界，低于此 = 区域差分
 * 超阈 = 选区蓝条/反色可见）。立法理由：比 noopSimilarityThreshold 缺省 0.97
 * 更严 —— 假 VERIFIED 会把 type_text 变成盲插入（T8 危害方向：三段拼接），
 * 而假 UNVERIFIED 只是多保留一句防盲打话术（安全方向）；R5-2 §4.3 离线实证
 * 选区蓝条的区域 sim≈0.80（r=0.15），对 95 阈余量充足，对全屏 2 bit 余量
 * （0.9688）的问题免疫（全屏通道根本不参与本判定）。
 */
export const SELECTION_VERIFY_REGION_SIM_MAX_PCT = 95;
/** ΑΝΒ-2（W-08）：R5-2 选族盲态回执（字节级原样保留 —— 无验证面时的降级文案，
 *  也是 r52 T8-C1 回归钉的锁定文本）。 */
const SELECTION_BLIND_RECEIPT = 'SELECTION UNVERIFIED: this receipt CANNOT see whether a text selection was actually made — the ' +
    'selection highlight (blue/reversed strip) is the ONLY ground truth that the intended range is ' +
    'selected. Verify it FIRST (take_screenshot + ask_screen asking specifically about the highlight, ' +
    'or zoom_inspect for small text) BEFORE typing over the selection: typing with NO active selection ' +
    'INSERTS at the caret instead of replacing — a duplicate-text hazard.';
/** ΑΝΒ-2（W-08）：验证锚的诚实标签（回执申报 —— 伪锚绝不冒充实测位）。 */
const anchorLabel = (kind) => kind === 'click-tracked'
    ? 'click-tracked focus'
    : 'window-center PSEUDO anchor (NOT the real caret — the verified region is centered on the target window center)';
/** ΑΝΒ-2（W-07）：keys 是否含导航键（含 shift 组合 —— 选族与裸导航都是光标移动）。 */
function hasNavigationKey(keys) {
    if (!Array.isArray(keys))
        return false;
    return keys.some((k) => typeof k === 'string' && SELECTION_NAV_KEYS.has(k.toLowerCase()));
}
/**
 * ΠΑΝ-12：config 改为可选 —— index.ts 装配面传 config（闸门随之激活）；
 * 零参调用（既有测试/独立装配）保持完全旧路径（闸门对黑名单缺席不重复执法，
 * system 层 P1-3 事实源不变）。
 */
export function createPressHotkeyTool(config) {
    return defineTool({
        name: 'press_hotkey',
        description: 'Presses a combination of keyboard keys simultaneously. ' +
            'Useful for shortcuts (e.g., ctrl+c, ctrl+shift+t). Effect verification is built-in and ' +
            'semantics-aware: clipboard shortcuts (ctrl+c) are judged by delivery receipt (screen unchanged is NORMAL); ' +
            'window/app shortcuts (alt+tab) are judged by the world answering back. ' +
            'Only whitelisted key names are accepted (see keys enum); ' +
            'system-level hotkeys (alt+f4, meta/win combos, ctrl+alt+delete) are blacklist-rejected. ' +
            'Activation keys (enter/space) acting on a DANGEROUS context (e.g., a delete/pay confirmation ' +
            'dialog) require approval_token — describe the context in context_description. ' +
            'Recovery chords are always safe and NEVER gated: ctrl+z / ctrl+shift+z / ctrl+y (undo/redo) ' +
            'and bare delete/backspace (editor text keys, undoable) — use them freely to roll back a ' +
            'botched edit instead of working around the gate.',
        parameters: {
            keys: {
                type: 'array',
                required: true,
                description: 'An array of key names to press. Examples: ["ctrl", "c"], ["ctrl", "shift", "tab"]. ' +
                    `Allowed key names (whitelist): ${HOTKEY_WHITELIST_KEYS.join(', ')}.`,
                items: { type: 'string', enum: HOTKEY_WHITELIST_KEYS },
            },
            // ΠΑΝ-12：热键作用面的模型自述通道（与 click 的 target_description 同律）——
            // enter/space 激活的是哪个对话框/按钮。命中危险词 ⇒ 审批域。
            context_description: {
                type: 'string',
                description: 'Short description of WHAT this hotkey acts on (e.g., "the 删除订单 confirmation dialog\'s ' +
                    'default button", "the search box"). Feeds the danger/approval gate: an activation key (enter) in a ' +
                    'dangerous context (delete/send/pay/submit dialog) requires approval_token.',
            },
            approval_token: {
                type: 'string',
                description: 'One-shot token from request_approval. Required when this hotkey acts in an irreversible ' +
                    'context (e.g., enter confirming a delete/pay dialog).',
            },
            expected_effect: {
                type: 'string',
                description: 'EXPECTED visual effect if this hotkey succeeds — a kind string or JSON. ' +
                    'Kinds: menu_expand, page_navigate, text_appear... Example: {"kind":"page_navigate"}',
            },
            surface: {
                type: 'string',
                description: 'Explicit target surface: "host:<index>" or "android:<serial>". Omit for the legacy host focus.',
            },
            reasoning: {
                type: 'string',
                description: 'Why you chose this hotkey (one sentence). Recorded into the causal journal.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const { keys, context_description, approval_token, expected_effect } = args;
            let surface;
            if (args.surface !== undefined) {
                if (typeof args.surface !== 'string') {
                    return toolErr('Hotkey validation failed.', 'Invalid surface: expected a string.', 'Use host:<index> or android:<serial>.');
                }
                try {
                    parseSurfaceId(args.surface);
                    surface = args.surface.trim();
                }
                catch (error) {
                    return toolErr('Hotkey validation failed.', error.message, 'Use host:<index> or android:<serial>.');
                }
            }
            if (surface?.startsWith('android:')
                && (args.expected_window_id !== undefined || args.expectedWindowId !== undefined)) {
                return toolErr('Hotkey validation failed.', 'Android actions cannot inherit a host window identity.', 'Omit host window identity when targeting an Android surface.');
            }
            // ── ΠΑΝ-12：键盘侧门闸门（结构化拒绝，绝不抛；判定事实源 = actionGate）───
            let effectiveKeys;
            try {
                effectiveKeys = await system.effectiveHotkeyKeys(keys, surface);
            }
            catch (error) {
                return toolErr('Hotkey safety check failed.', error?.message ?? String(error), 'Do not dispatch while active input holds cannot be verified. Check physical-service health and input_holds.');
            }
            const gate = assertActionAllowed('press_hotkey', { keys: effectiveKeys, context_description, approval_token, surface }, config);
            if (!gate.allowed) {
                // 黑名单和弦：OS 壳层逃逸动作令牌不可解 —— 常规途径出口（P1-3 同律）
                if (gate.reason === 'blacklisted-hotkey') {
                    return JSON.stringify({
                        status: 'ACTION_REQUIRED',
                        state_anchor: {
                            ...(surface ? { surface } : {}),
                            keys: effectiveKeys,
                            danger_signal: 'blacklist',
                            reason: gate.reason,
                            note: 'This chord escapes the application surface into the OS shell / session manager — its ' +
                                'effects are outside the visual closed loop (invisible to verification) and mostly irreversible.',
                        },
                        next_step: '系统级热键被闸门拦截：改用常规途径 —— 关闭窗口点其关闭按钮（click_mouse）、' +
                            '切换窗口用 switch_window、打开地址用 open_url。',
                    }, null, 2);
                }
                // 粘贴面：敏感焦点上的 ctrl/cmd+v —— 凭据粘贴不代劳（type 臂的键盘孪生）
                if (gate.reason === 'sensitive-input') {
                    return JSON.stringify({
                        status: 'ACTION_REQUIRED',
                        state_anchor: {
                            ...(surface ? { surface } : {}),
                            keys: effectiveKeys,
                            danger_signal: gate.dangerSignalChannel ?? 'focus',
                            reason: gate.reason,
                            note: 'The current focus is marked as a credentials/input-secret area — pasting the clipboard ' +
                                'into it is credential handling, which the agent must not do on the user\'s behalf.',
                        },
                        next_step: 'STOP: do not paste into this sensitive field yourself. Ask the user to press Ctrl+V ' +
                            'personally (or provide the value explicitly in chat). After the user finishes, continue with ' +
                            'take_screenshot.',
                    }, null, 2);
                }
                // 审批域：危险上下文（enter 激活危险默认钮等）—— 与 click/drag 闸门同律
                return JSON.stringify({
                    status: 'ACTION_REQUIRED',
                    state_anchor: {
                        ...(surface ? { surface } : {}),
                        keys: effectiveKeys,
                        target: context_description ?? '(undescribed context)',
                        danger_signal: gate.dangerSignalChannel ?? 'context_description',
                        reason: gate.reason,
                        note: approval_token
                            ? 'The token exists but the user has not granted it yet (or it expired).'
                            : 'This hotkey acts in an irreversible context (activating a delete/send/pay/submit dialog...).',
                    },
                    next_step: 'PAUSE: this hotkey needs explicit user approval. Call request_approval with a clear ' +
                        'description (what dialog the key acts on and what it triggers), relay the message, wait for ' +
                        'consent, call grant_approval(token, true), then re-invoke press_hotkey with the returned ' +
                        'approval_token. Never proceed without consent. Alternatively use click_mouse on the specific ' +
                        'button — it goes through the same gate.',
                }, null, 2);
            }
            const reservedApprovalToken = gate.dangerous && approval_token && config?.dryRun !== true
                ? String(approval_token)
                : undefined;
            const approvalTarget = reservedApprovalToken
                ? replayTargetHintOf('press_hotkey', { keys: effectiveKeys, context_description, surface })
                : undefined;
            const lifecycleEnabled = config?.actionSpineLifecycle === true;
            const approvalAttemptUnavailable = () => JSON.stringify({
                status: 'ACTION_REQUIRED',
                state_anchor: {
                    ...(surface ? { surface } : {}),
                    keys: effectiveKeys,
                    target: context_description ?? '(undescribed context)',
                    danger_signal: gate.dangerSignalChannel ?? 'context_description',
                    reason: 'approval-attempt-unavailable',
                    note: 'The approval is already in flight, exhausted its attempt budget, or failed its bound-target/capability check.',
                },
                next_step: 'PAUSE: do not dispatch this dangerous hotkey again while its prior attempt is unsettled. ' +
                    'Inspect the screen and retry only after the previous attempt has been settled.',
            }, null, 2);
            let approvalSettlement = 'attempt-registered';
            let approvalSettled = false;
            let worldVerified = null;
            let compensationAnchor = {};
            let foregroundBefore = null;
            const finalBlock = { value: null };
            const dispatchGuard = async (currentKeys) => {
                const currentGate = assertActionAllowed('press_hotkey', { keys: [...currentKeys], context_description, approval_token, surface }, config);
                if (!currentGate.allowed) {
                    finalBlock.value = {
                        reason: currentGate.reason ?? 'effective-hotkey-blocked',
                        keys: [...currentKeys],
                    };
                    throw new Error(`[safety-gate-blocked] ${currentGate.reason ?? 'effective-hotkey-blocked'}: ${currentKeys.join('+')}`);
                }
                if (currentKeys.length !== effectiveKeys.length
                    || currentKeys.some((key, index) => key !== effectiveKeys[index])) {
                    finalBlock.value = { reason: 'hotkey-holds-changed', keys: [...currentKeys] };
                    throw new Error('[safety-gate-blocked] hotkey-holds-changed: effective keys changed after approval');
                }
                if (config?.clickFocusGuard === true && config.dryRun !== true
                    && (!surface || surface.startsWith('host:'))) {
                    const focus = await guardClickFocus(markersOfConfig(config), {
                        probeForeground: () => system.getForegroundWindowTitle(),
                        probeIdentity: () => system.getForegroundWindowIdentity(),
                    });
                    if (focus.blocked)
                        throw new Error(`[focus-gate-blocked] ${focus.reason}`);
                    foregroundBefore = {
                        title: focus.foreground_title,
                        ...(focus.windowId ? { windowId: focus.windowId } : {}),
                    };
                    return focus.windowId;
                }
                return undefined;
            };
            if (reservedApprovalToken && config?.dryRun !== true
                && config?.verifyActions !== true && config?.allowUnverifiedDangerous !== true) {
                return JSON.stringify({
                    status: 'ACTION_REQUIRED',
                    state_anchor: {
                        ...(surface ? { surface } : {}),
                        keys,
                        target: context_description ?? '(undescribed context)',
                        reason: 'effect-verification-required',
                        note: 'Dangerous approval-token hotkeys require before/after world evidence. ' +
                            'verifyActions=false alone cannot bypass acceptance; explicitly set allowUnverifiedDangerous=true ' +
                            'to accept the legacy unverified-dispatch dialect.',
                    },
                    next_step: 'EFFECT VERIFICATION REQUIRED: re-enable verifyActions=true (recommended), or explicitly ' +
                        'set allowUnverifiedDangerous=true as a second deployment-level key. No physical dispatch happened ' +
                        'and the approval token is still valid.',
                }, null, 2);
            }
            if (reservedApprovalToken && !lifecycleEnabled) {
                const reservation = reserveActionAttempt({
                    token: reservedApprovalToken,
                    dangerous: true,
                    targetHint: approvalTarget,
                });
                if (!reservation.reserved)
                    return approvalAttemptUnavailable();
            }
            // ── ΑΝΒ-2（W-08）：选族效果验证前置 —— 派发前定锚（快照与通用验证环共享）──
            // 锚定阶梯（R5-2 §4.3 结论「选区蓝块 dHash 看得见——但前提是区域锚在光标处」
            // 的接线）：点击记账焦点（实测位，光标最可能仍在其邻域）＞ 窗口中心伪锚
            //（W-07：目标窗记账物化 —— 消灭 T8 的「锚在任务栏鼠标位 ⇒ 恒 100%」假 noop）。
            // 验证是旁路证据车道：定锚失败 ⇒ 诚实降级 blind（R5-2 盲态回执原样），
            // 绝不阻断热键派发本身。
            const selectionChord = isSelectionChord(keys);
            // 区域验证资格：config 在场 + verifyActions 开 + 非 dry-run + 区域半径 > 0。
            // 显式 surface 的身份证据只用 verificationConfig；区域半径为 0 不得关闭同屏取证。
            const verificationConfig = config
                && config.verifyActions === true
                && config.dryRun !== true
                ? config
                : null;
            const vcfg = verificationConfig && verificationConfig.regionVerifyRadius > 0
                ? verificationConfig
                : null;
            let verifyAnchor = null;
            if (selectionChord && vcfg && !surface) {
                verifyAnchor = resolveCaretAnchor(vcfg.focusMaxAgeMs);
            }
            try {
                const semantics = classifyHotkey(keys);
                const expectation = config?.intentVerify ? parseExpectation(expected_effect) : null;
                const verify = config?.verifyActions && !config?.dryRun;
                // 证据车道资格（ΑΝΒ-2 兼容铁律）：选族 + vcfg 就绪 + 锚在场，缺一 ⇒
                // 零快照盲态（非选族/无锚的和弦回执逐字节不变 —— anab2 C4/C6 硬钉）。
                const evidenceOn = surface
                    ? !!(verificationConfig && verify)
                    : !!(selectionChord && vcfg && verifyAnchor);
                // 焦点即热键的作用域：区域验证中心 + 动力学空间方言的锚点
                //（press_hotkey 的语义落在"当前焦点处"—— 菜单在焦点元素上展开、
                // 粘贴进焦点输入框；无跟踪焦点时退化为全屏验证）。
                // 融合注（Σ-3 × ΑΝΒ-2）：选族和弦锚定 caret 阶梯（选区发生在光标处），
                // 区域半径用 plain 口径（SELECTION_VERIFY_REGION_SIM_MAX_PCT 的校准半径，
                // limbic 乘子会稀释蓝条占比）；非选族维持 Σ-3 原锚原半径。
                const focus = surface ? null : (selectionChord && vcfg ? verifyAnchor : focusTracker.get(config?.focusMaxAgeMs));
                const regionRadius = focus && config
                    ? (selectionChord && vcfg ? vcfg.regionVerifyRadius : config.regionVerifyRadius * limbic.regionRadiusMultiplier())
                    : 0;
                const hotkeyState = { atomic: null, before: null, priorType: null, foresight: null, effect: null };
                let verificationFailed = false;
                let verificationError;
                // ── Φ-1 前额叶预演（Σ-3 接线）：热键键 = 动作方言 + 焦点量化 ——
                // "这类屏的这个区域按这组键"第一次有了历史档案。
                const akey = actionKeyOf({ kind: 'press_hotkey', args: { ...(focus ? { x: focus.x, y: focus.y } : {}), ...(surface ? { surface } : {}) } });
                const updateForesight = () => {
                    const before = hotkeyState.before;
                    hotkeyState.priorType = hotkeyState.atomic
                        ? (surface ? actionDynamics.currentType(surface) : actionDynamics.currentType(null))
                        : (before
                            ? (surface ? actionDynamics.classify(before.screen, before.phash, surface) : actionDynamics.classify(before.screen, before.phash))
                            : null);
                    hotkeyState.foresight = config?.enableActionDynamics
                        ? actionDynamics.foresee(hotkeyState.priorType, akey)
                        : null;
                };
                const captureBeforeEvidence = async () => {
                    if (!hotkeyState.atomic && evidenceOn) {
                        // 显式 surface 的证据身份是派发前提；宿主旧路仍保留旁路故障降级。
                        if (surface) {
                            hotkeyState.before = await captureBefore(focus, regionRadius, false, surface);
                        }
                        else {
                            try {
                                hotkeyState.before = await captureBefore(focus, regionRadius, false);
                            }
                            catch {
                                hotkeyState.before = null;
                            }
                        }
                    }
                };
                const afterDispatchBookkeeping = () => {
                    // ── ΑΝΒ-2（W-07）：导航键派发成功 ⇒ 伪锚记账/保鲜 + 选区账本维护 ──
                    // 键击落在当时前台窗（= 目标窗记账的窗）⇒ 光标仍在其内 ⇒ 伪锚在场/保鲜。
                    // 选区账本失效律：非选族派发（裸导航折叠选区 / 其他键可能消费选区）⇒ 清账
                    //（保守方向：假 UNVERIFIED 只是多一句防盲打话术，假 VERIFIED 是盲插入）。
                    // 融合注：原子/旧路两派发径同律覆盖（派发成功后执行）。
                    if (hasNavigationKey(keys) && !surface) {
                        refreshCaretPseudoAnchorAfterNavKey(config?.focusMaxAgeMs);
                    }
                    if (!selectionChord && !surface) {
                        invalidateSelectionVerification();
                    }
                };
                const verifyEffect = async () => {
                    hotkeyState.effect = hotkeyState.atomic?.effect ?? null;
                    // 融合注：补 verify 判别（before 非空 ⇒ verify 必真，行为逐位不变；
                    // TS 5.0.4 经别名条件收窄 config —— 与原子径同一把收窄钥匙）
                    if (!hotkeyState.atomic && hotkeyState.before && verify) {
                        // ΑΝΒ-2 C7 同律：比对车道故障 ⇒ effect 缺席 ⇒ 选族诚实 blind，绝不抛
                        try {
                            hotkeyState.effect = await settleAndVerify(hotkeyState.before, {
                                adaptive: config.adaptiveSettle,
                                settleMs: config.actionSettleMs,
                                threshold: config.noopSimilarityThreshold,
                                regionRadius,
                                ...(surface ? { surface } : {}),
                                physicsRules: config.physicsRules,
                                tool: 'hotkey',
                            }, expectation);
                        }
                        catch (error) {
                            if (surface)
                                throw error;
                        }
                    }
                };
                if (lifecycleEnabled) {
                    const lifecycle = await runActionLifecycle({
                        token: reservedApprovalToken,
                        dangerous: reservedApprovalToken !== undefined,
                        targetHint: approvalTarget ?? { tool: 'press_hotkey', keys: effectiveKeys, ...(surface ? { surface } : {}) },
                        actionKey: akey,
                        dryRun: config?.dryRun === true,
                        verifyActions: config?.verifyActions === true,
                        allowUnverifiedDangerous: config?.allowUnverifiedDangerous === true,
                        audit: config?.actionSpineLifecycleAudit === true,
                        durable: config?.actionSpineLifecycleDurable === true,
                        compensationWaitMs: config?.actionSpineCompensationWaitMs,
                        dispatch: async (boundary) => {
                            // ── Σ-3 髓鞘优先（0.7.0 起热键在原子白名单内）：一次往返带回
                            // 前帧→键击→判稳→证据帧；缺席 ⇒ null ⇒ 诚实回退三段旧路（零回归律）。
                            hotkeyState.atomic = evidenceOn && verify && !surface
                                ? await actWithEvidence('press_hotkey', { keys }, focus, {
                                    adaptive: config.adaptiveSettle,
                                    settleMs: config.actionSettleMs,
                                    threshold: config.noopSimilarityThreshold,
                                    regionRadius,
                                    physicsRules: config.physicsRules,
                                    tool: 'hotkey',
                                }, expectation, undefined, undefined, dispatchGuard, () => boundary.markDispatched())
                                : null;
                            hotkeyState.before = hotkeyState.atomic?.before ?? null;
                            await captureBeforeEvidence();
                            updateForesight();
                            if (!hotkeyState.atomic) {
                                const guardedDispatch = async (currentKeys) => {
                                    const windowId = await dispatchGuard(currentKeys);
                                    boundary.markDispatched();
                                    return windowId;
                                };
                                if (surface)
                                    await system.pressHotkey(keys, surface, guardedDispatch);
                                else
                                    await system.pressHotkey(keys, undefined, guardedDispatch);
                            }
                            afterDispatchBookkeeping();
                        },
                        verify: async () => {
                            try {
                                await verifyEffect();
                                worldVerified = hotkeyState.effect ? hotkeyState.effect.detected === true : null;
                                return { verified: worldVerified, available: verify === true };
                            }
                            catch (error) {
                                verificationFailed = true;
                                verificationError = error;
                                throw error;
                            }
                        },
                    });
                    approvalSettled = true;
                    if (!lifecycle.ok) {
                        if (lifecycle.error === 'attempt-in-flight-or-budget-exhausted')
                            return approvalAttemptUnavailable();
                        throw new Error(lifecycle.error ?? 'press_hotkey lifecycle failed');
                    }
                    if (verificationFailed)
                        throw verificationError;
                    if (config?.actionSpineCompensationLifecycle === true) {
                        compensationAnchor = compensationStateAnchor(lifecycle.compensation);
                    }
                    if (reservedApprovalToken) {
                        approvalSettlement = lifecycle.settlement;
                        worldVerified = lifecycle.verification.verified;
                        if (approvalSettlement === 'redemption-failed') {
                            return toolErr(`Hotkey ${keys.join(' + ')} failed.`, 'approval redemption failed after physical dispatch (token revoked, expired, over budget, or target mismatch).', 'The hotkey may already have changed the world. Do NOT blindly retry; take_screenshot to inspect the result and request fresh approval only if another action is still required.', { surface, keys, world_verified: worldVerified, ...compensationAnchor });
                        }
                    }
                }
                else {
                    // ── Σ-3 髓鞘优先（0.7.0 起热键在原子白名单内）：一次往返带回
                    // 前帧→键击→判稳→证据帧；缺席 ⇒ null ⇒ 诚实回退三段旧路（零回归律）。
                    hotkeyState.atomic = evidenceOn && verify && !surface
                        ? await actWithEvidence('press_hotkey', { keys }, focus, {
                            adaptive: config.adaptiveSettle,
                            settleMs: config.actionSettleMs,
                            threshold: config.noopSimilarityThreshold,
                            regionRadius,
                            physicsRules: config.physicsRules,
                            tool: 'hotkey',
                        }, expectation, undefined, undefined, dispatchGuard)
                        : null;
                    hotkeyState.before = hotkeyState.atomic?.before ?? null;
                    await captureBeforeEvidence();
                    updateForesight();
                    if (!hotkeyState.atomic) {
                        if (surface)
                            await system.pressHotkey(keys, surface, dispatchGuard);
                        else
                            await system.pressHotkey(keys, undefined, dispatchGuard);
                    }
                    afterDispatchBookkeeping();
                    await verifyEffect();
                    if (reservedApprovalToken) {
                        worldVerified = hotkeyState.effect ? hotkeyState.effect.detected === true : null;
                        const settlement = settleActionAttemptDetailed({
                            token: reservedApprovalToken,
                            dangerous: true,
                            targetHint: approvalTarget,
                            reservationHeld: true,
                            dispatched: true,
                            worldVerified,
                            verificationAvailable: verify === true,
                            dryRun: config?.dryRun === true,
                            verifyActions: config?.verifyActions === true,
                            allowUnverifiedDangerous: config?.allowUnverifiedDangerous === true,
                            failureReason: 'hotkey dead-step or world evidence unavailable',
                        });
                        approvalSettlement = settlement.verdict;
                        if (settlement.verdict === 'redemption-failed') {
                            approvalSettled = true;
                            return toolErr(`Hotkey ${keys.join(' + ')} failed.`, 'approval redemption failed after physical dispatch (token revoked, expired, over budget, or target mismatch).', 'The hotkey may already have changed the world. Do NOT blindly retry; take_screenshot to inspect the result and request fresh approval only if another action is still required.', { surface, keys, world_verified: worldVerified, ...compensationAnchor });
                        }
                        approvalSettled = true;
                    }
                }
                const effect = hotkeyState.effect;
                const priorType = hotkeyState.priorType;
                const foresight = hotkeyState.foresight;
                // ── ΑΝΒ-2（W-08）：选族效果验证 —— 与通用验证环共享同一对前/后帧
                //（融合注：单证据车道 —— 独立快照会把 mock/真机的帧序打乱且双倍往返；
                // 选族的 effect.region 就是 caret 锚定区域差分，判据逐字保持 remote 原样）──
                // 判据（Δ-7 同律）：只有**非退化**的区域测量才有判决资格 ——
                // effect_detected=null（指纹退化）⇒ 证据不可用，诚实 blind；
                // 有效测量 ⇒ 必附实测值（verified 与否都比盲态多一个证据维度）。
                let selectionCheck = null;
                if (selectionChord && vcfg && verifyAnchor && !surface) {
                    const region = effect?.region;
                    if (region && region.effect_detected !== null) {
                        const rpct = region.similarity_pct;
                        const verified = region.effect_detected === true
                            && rpct < SELECTION_VERIFY_REGION_SIM_MAX_PCT;
                        selectionCheck = { verified, region_similarity_pct: rpct, anchor: verifyAnchor.kind };
                        recordSelectionVerification({
                            verdict: verified ? 'verified' : 'unverified',
                            region_similarity_pct: rpct,
                            keys,
                            anchor: verifyAnchor.kind,
                        });
                    }
                }
                if (selectionChord && !selectionCheck && !surface) {
                    // 无验证面（无 config/verify 关/无锚/区域指纹缺席）⇒ R5-2 盲态，
                    // 账本如实记 blind —— type_text 侧维持防盲打话术
                    recordSelectionVerification({
                        verdict: 'blind', region_similarity_pct: null, keys,
                        anchor: verifyAnchor ? verifyAnchor.kind : null,
                    });
                }
                // R27：ctrl+n 后模型常因拥挤标签栏不敢继续。派发前守卫已经读到权威
                // 前台身份；派发后再读一次，直接披露窗口转换，省掉一次“截图猜标签”。
                // 仅默认宿主焦点守卫、非显式 surface、非 dry-run 生效；旧路径零新增键。
                let foregroundTransition;
                const beforeIdentity = foregroundBefore;
                if (beforeIdentity && !surface && config?.clickFocusGuard === true && config.dryRun !== true) {
                    let after = null;
                    try {
                        after = await system.getForegroundWindowIdentity();
                    }
                    catch { /* 诚实缺席 */ }
                    const before = {
                        title: beforeIdentity.title,
                        ...(beforeIdentity.windowId ? { window_id: beforeIdentity.windowId } : {}),
                    };
                    const afterAnchor = after
                        ? { title: after.title, ...(after.windowId ? { window_id: after.windowId } : {}) }
                        : null;
                    const changed = afterAnchor
                        ? before.title !== afterAnchor.title
                            || (before.window_id !== undefined && afterAnchor.window_id !== undefined
                                && before.window_id !== afterAnchor.window_id)
                        : null;
                    foregroundTransition = {
                        before,
                        after: afterAnchor,
                        changed,
                        note: 'OS-reported foreground identity around the hotkey; a change proves focus transition, not semantic success.',
                    };
                }
                // ── Σ-3 三分判决的统一消费：量子感知 / 边缘系统 / 对账共用一份
                // 「这次热键是否算失败」的判决（回执即证据律在 hotkeyFailureAlarm 单源）。
                const alarm = hotkeyFailureAlarm(semantics, effect?.detected);
                quantum.recordEffect(effect ? (effect.detected || !alarm) : undefined);
                if (alarm)
                    limbic.stimulate('no-effect');
                if (effect?.oscillation)
                    limbic.stimulate('oscillation');
                if (effect?.intent && !effect.intent.satisfied && effect.detected)
                    limbic.stimulate('intent-betrayed');
                // ── Φ-1 对账：转移登记（成功语义 = 世界回应 OR 回执即证据类）──
                let transitionSurpriseBits;
                if (config?.enableActionDynamics && effect && !config.dryRun) {
                    const afterType = surface
                        ? actionDynamics.classify(effect.afterHash, effect.afterPhash ?? null, surface)
                        : actionDynamics.classify(effect.afterHash, effect.afterPhash ?? null);
                    if (priorType && afterType) {
                        actionDynamics.observe(priorType, akey, afterType, effect.detected || semantics.expectsScreenChange === false);
                        const sr = actionDynamics.surprise(priorType, akey, afterType);
                        if (sr)
                            transitionSurpriseBits = sr.bits;
                    }
                }
                // ── next_step 阶梯：警报 > 振荡 > 选族判词（ΑΝΒ-2）> 类别措辞（copy 的
                // "屏未变是常态"直说 —— 模型不必为剪贴板操作截一张注定没变化的图）──
                // R5-2（T8 深因·选区回执）：选族和弦（shift+home/end/方向键/pageup/
                // pagedown）会改变文本选区。R5-2 时点回执看不见选区（SELECTION
                // UNVERIFIED 盲态）；ΑΝΒ-2（W-08）升级为区域 dHash 效果验证：
                //   · 差分超阈 ⇒ SELECTION VERIFIED（附实测值与锚标签）；
                //   · 已测量未达阈 ⇒ SELECTION UNVERIFIED + 区域差分实测值；
                //   · 无验证面 ⇒ 盲态回执逐字节原样（R5-2 话术，r52 T8-C1 钉）。
                // 非选族和弦回执逐字节不变。
                let nextStep;
                if (alarm) {
                    nextStep = 'WARNING: This shortcut should change the screen but NOTHING changed — the hotkey may not have ' +
                        'taken effect (wrong app focus / shortcut disabled). Verify with take_screenshot and consider a different approach.';
                }
                else if (effect?.oscillation) {
                    nextStep = `OSCILLATION DETECTED: ${effect.oscillation} Verify with take_screenshot.`;
                }
                else if (selectionChord) {
                    nextStep = selectionCheck === null
                        ? SELECTION_BLIND_RECEIPT
                        : selectionCheck.verified
                            ? 'SELECTION VERIFIED: the regional dHash check detected a visible change consistent ' +
                                'with a selection being made — region around the ' + anchorLabel(selectionCheck.anchor) +
                                ` measured ${selectionCheck.region_similarity_pct}% similarity before vs after the chord ` +
                                `(visibility threshold: below ${SELECTION_VERIFY_REGION_SIM_MAX_PCT}%). It is now safe to ` +
                                'type over the selection: type_text will REPLACE the verified selected range (not insert at ' +
                                'the caret). Honesty note: the check proves a visible regional change, not WHICH text got ' +
                                'selected — if the exact range matters, one take_screenshot still beats assumption.'
                            : 'SELECTION UNVERIFIED: the regional visual check found NO selection highlight — the region ' +
                                'around the ' + anchorLabel(selectionCheck.anchor) +
                                ` measured ${selectionCheck.region_similarity_pct}% similarity before vs after the chord ` +
                                `(visibility threshold: below ${SELECTION_VERIFY_REGION_SIM_MAX_PCT}%), i.e. the change a ` +
                                'selection bar would cause was NOT detected inside the verified region. The selection may ' +
                                'still exist OUTSIDE the verified region; the selection highlight (blue/reversed strip) is ' +
                                'the ONLY ground truth that the intended range is selected. Verify it FIRST (take_screenshot + ' +
                                'ask_screen asking specifically about the highlight, or zoom_inspect for small text) BEFORE ' +
                                'typing over the selection: typing with NO active selection INSERTS at the caret instead of ' +
                                'replacing — a duplicate-text hazard.';
                }
                else if (semantics.category === 'copy') {
                    nextStep = 'Clipboard write delivered (screen unchanged is NORMAL for copy). Verify downstream by focusing a ' +
                        'target and pressing ctrl+v, or proceed with your next step.';
                }
                else if (foregroundTransition?.changed === true && foregroundTransition.after) {
                    const beforeLabel = foregroundTransition.before.title
                        ?? (foregroundTransition.before.window_id ? `untitled ${foregroundTransition.before.window_id}` : 'untitled window');
                    const afterLabel = foregroundTransition.after.title
                        ?? (foregroundTransition.after.window_id ? `untitled ${foregroundTransition.after.window_id}` : 'untitled window');
                    nextStep = `Foreground window changed from "${beforeLabel}" to "${afterLabel}". ` +
                        'This confirms a focus transition, not semantic success. If the new title matches your intent, proceed; ' +
                        'otherwise call take_screenshot to inspect the result.';
                }
                else if (foregroundTransition?.changed === false) {
                    const beforeLabel = foregroundTransition.before.title
                        ?? (foregroundTransition.before.window_id ? `untitled ${foregroundTransition.before.window_id}` : 'untitled window');
                    nextStep = `Foreground window remained "${beforeLabel}". The shortcut may be app-internal ` +
                        '(for example a new tab) or have no visible effect; call take_screenshot if visual confirmation is needed.';
                }
                else {
                    nextStep = "Call 'take_screenshot' to verify the shortcut took effect.";
                }
                if (foresight?.caution) {
                    nextStep = `HISTORY CAUTION: in scenes like this, ${akey} has failed ${foresight.evidence - Math.round(foresight.successProb * foresight.evidence)}/${foresight.evidence} times ` +
                        `(success 95% upper bound ${foresight.successUpper95}). Consider a different approach before repeating. ${nextStep}`;
                }
                const mood = limbic.levelNow() > 0.05 ? limbic.mood() : undefined;
                return toolOk(`Hotkey ${keys.join(' + ')} pressed.`, {
                    ...(surface ? { surface } : {}),
                    keys,
                    note: 'keys are whitelist-enforced at the system layer',
                    // Σ-3：语义判决透明化（模型第一次知道系统对这组键的验证哲学）
                    hotkey_semantics: {
                        category: semantics.category,
                        expects_screen_change: semantics.expectsScreenChange === null ? 'unknown' : semantics.expectsScreenChange,
                    },
                    ...(foregroundTransition ? { foreground_transition: foregroundTransition } : {}),
                    // Φ-1/Φ-2/验证环锚点（与 click 的锚点方言同族）
                    prior: foresight ? {
                        evidence: foresight.evidence,
                        success_prob: foresight.successProb,
                        success_upper95: foresight.successUpper95,
                        destination: foresight.destination
                            ? `${foresight.destination.typeId} (${Math.round(foresight.destination.prob * 100)}%)`
                            : undefined,
                    } : undefined,
                    transition_surprise_bits: transitionSurpriseBits,
                    mood: mood || undefined,
                    effect: effect ? {
                        detected: effect.detected,
                        scale: effect.scale,
                        screen_similarity_pct: effect.screen.similarity_pct,
                        region_similarity_pct: effect.region ? effect.region.similarity_pct : undefined,
                        intent: effect.intent ?? undefined,
                        where: effect.changedRegions ?? undefined,
                        oscillation: effect.oscillation ?? undefined,
                        // Δ-7：指纹退化注记 —— detected 保守 false 时区分「未验证」与「判定无变化」
                        ...(effect.unverifiable ? { unverifiable: effect.unverifiable } : {}),
                    } : 'verification-off',
                    // ΠΑΝ-12：审批域透明化（预留 → 世界证据 → 结算，派发成功不等于同意兑现）
                    ...(reservedApprovalToken ? { approval_gate: {
                            described: true, token_settlement: approvalSettlement, world_verified: worldVerified,
                        } } : {}),
                    ...compensationAnchor,
                    // ΑΝΒ-2（W-08）：选族验证证据（加法式键 —— 无验证面时缺席，锚点形状与
                    // 旧路逐字节一致）。verified=区域差分超阈；诚实申报验证锚种类。
                    ...(selectionCheck
                        ? {
                            selection_check: {
                                verified: selectionCheck.verified,
                                region_similarity_pct: selectionCheck.region_similarity_pct,
                                verification_anchor: selectionCheck.anchor,
                            },
                        }
                        : {}),
                }, nextStep);
            }
            catch (error) {
                if (reservedApprovalToken && !approvalSettled) {
                    try {
                        settleActionAttemptDetailed({
                            token: reservedApprovalToken,
                            dangerous: true,
                            targetHint: approvalTarget,
                            reservationHeld: true,
                            dispatched: true,
                            worldVerified: false,
                            verificationAvailable: true,
                            dryRun: config?.dryRun === true,
                            verifyActions: config?.verifyActions === true,
                            allowUnverifiedDangerous: config?.allowUnverifiedDangerous === true,
                            failureReason: 'hotkey dispatch or evidence failed',
                        });
                    }
                    catch { /* 结算旁路不炸运行层 */ }
                }
                const blocked = finalBlock.value;
                if (blocked) {
                    return JSON.stringify({
                        status: 'ACTION_REQUIRED',
                        state_anchor: {
                            ...(surface ? { surface } : {}),
                            keys: blocked.keys,
                            ...compensationAnchor,
                            reason: blocked.reason,
                            note: 'The effective hotkey changed or became unsafe immediately before physical dispatch; nothing was dispatched.',
                        },
                        next_step: 'Inspect input_holds and the current focus, then retry only after the held keys and approval target are stable.',
                    }, null, 2);
                }
                // P1-3：黑名单拦截 ⇒ 明说被什么拦住 + 常规途径出口（逃逸动作没有合法通道）
                if (isHotkeyBlacklistError(error)) {
                    return toolErr(`Hotkey ${keys.join(' + ')} press failed.`, error.message, '系统级热键被黑名单拦截：改用常规途径 —— 关闭窗口点其关闭按钮（click_mouse）、' +
                        '切换窗口用 switch_window、打开地址用 open_url、复制粘贴用右键菜单（click_mouse button=right）。', { ...compensationAnchor });
                }
                // P1-1：IO 排队超时 ⇒ [TIMEOUT] 方言专属指引（底层假死的恢复路径）
                if (isIoTimeoutError(error)) {
                    return toolErr(`Hotkey ${keys.join(' + ')} press failed.`, error.message, error instanceof IoTimeoutError && error.phase === 'queued'
                        ? '物理 IO 队列超时，本次输入未派发。重新核对任务、窗口和焦点后再决定是否操作。'
                        : '物理 IO 队列超时。先用 take_screenshot 核对动作是否已生效，结果未知时不要重复发送。', { ...compensationAnchor });
                }
                // R2-2: 拒绝指引的键集速记与白名单同步（字母表全集 + 导航键）
                return toolErr(`Hotkey ${keys.join(' + ')} press failed.`, error.message, "Check key names against the whitelist (ctrl/cmd/alt/shift/enter/tab/space/backspace/delete/esc/" +
                    "home/end/pageup/pagedown/up/down/left/right/f1-f12/a-z letters). " +
                    "For unsupported keys, fall back to click_mouse on the target UI control.", { ...compensationAnchor });
            }
        },
    });
}
