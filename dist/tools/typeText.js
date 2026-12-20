// src/tools/typeText.ts
// 三层融合：长度防御（迭代中曾丢失，此处找回）+ 平台抽象（全部委托 system）+ 输入状态锚点。
// input_state 的二值语义（Replaced / Appended）让模型在验证截图前就知道该预期什么。
// Σ 纪元（Σ-1 髓鞘化）：type_text 入动作-证据原子白名单 —— 前帧→键击→判稳→
// 证据帧一次往返（0.8.0 宽髓鞘门）。中段证据语义 = 焦点区域指纹：文字上屏
// 在焦点区是巨变、在全屏 dHash 是微澜 —— wantRegionHash 锚在焦点上，语义
// 通道（OCR 核对）与 meta_only 原子响应天然兼容（服务端直接读屏）。
// Φ-1 动力学随行：type 键 = 动作方言 + 焦点量化（"这类屏的这个区域输入"）；
// 预测背叛注入失败记忆（与 click 同律）。回退律：宽髓鞘缺席 ⇒ 三段旧路零回归。
//
// ΑΩ-R29 老工具方言整治：SUCCESS 回执收编 toolOk 工厂 —— 手拼对象的键序
//（status/action/state_anchor/next_step）与缩进（null,2）与工厂产出逐字节相同，
// 消除手拼零形状变化。不收编清单（差异键 + 为什么）：
//   · 超长拒绝 `[Error]: Text too long...` 前缀方言 —— 工厂只产 JSON 四件套，
//     无法复现前缀串；epochDelta.safety.test.ts 以 /^\[Error\]: Text too long\./
//     正则钉死该形状。
//   · 敏感输入 ACTION_REQUIRED：无顶层 action 键、无 reason 键
//    （toolActionRequired 会注入 action 并把 reason 前置合并进 state_anchor，
//     键序漂移）；epochDelta.safety.test.ts 钉死 state_anchor.typed_content
//     ='[REDACTED]' 的锚点结构。
//   · catch FAILED：{status, error, next_step} —— error 在顶层、无 action/
//     state_anchor（toolErr 产 state_anchor.error），键位差异保持零回归。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { captureBefore, settleAndVerify, actWithEvidence } from '../actionVerifier.js';
import { quantum } from '../quantumSense.js';
// ΑΝΒ-2（W-07/W-08 · D2）：光标锚阶梯（点击 ＞ 窗口中心伪锚 ＞ 鼠标兜底）+
// 选区验证账本消费（上一 press_hotkey 选族和弦的 VERIFIED/UNVERIFIED 状态）。
import { resolveCaretAnchor, peekSelectionVerification, consumeSelectionVerification, } from '../focusTracker.js';
import { semanticConfirm } from '../textReader.js';
import { recordVerifiedFact } from '../verifiedFacts.js';
import { matchesRiskPatterns } from '../riskGate.js';
import { actionDynamics, actionKeyOf } from '../actionDynamics.js';
import { limbic } from '../arousal.js';
import { failureMemory } from '../failureMemory.js';
import { journal } from '../journal.js';
import { toolOk, toolErr } from '../toolResult.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { assertActionAllowed } from './actionGate.js';
import { gateByReversibility, laneAnchorOf } from './actionSpine.js';
import { runActionLifecycle } from '../actionLifecycle.js';
import { compensationStateAnchor } from '../compensationRecovery.js';
import { guardTypingFocus, markersOfConfig } from '../windowFocusGuard.js';
// ─── ΠΑΝ-19（脱敏旁路封堵）：OCR 回读片段的脱敏回显 ───
//
// typed_content 命中风险词时无论闸门开关一律 [REDACTED]（J 纪元防御纵深），
// 但 typed_semantic.region_text_snippet 原样回显 semanticConfirm 的焦点邻域
// OCR 片段 —— 该片段正是「刚输入文本」的 OCR 回读（对账面），是敏感明文的
// 第二条回显路径：enableRiskGate=false 的组合配置下明文密码经此回流
// state_anchor（进 journal/公证/遥测）。两级执法：
//   ① snippet 或 typed 任一命中风险词 ⇒ 整段 [REDACTED]（与 typed_content
//     同一脱敏器同一判词 —— typed 侧命中即视为敏感回声：OCR 噪声可能打散
//     词面使 snippet 侧漏判，防御纵深不信任单通道）；
//   ② 脱敏器无法覆盖（双侧都不命中）⇒ 截断到 50 字符（与 typed_content 的
//     回显预算同尺）并加红action标注 —— 语义对账只需片段头部的存在性证据，
//     词面脱敏器的覆盖缺口以截断兜底、以标注申报。
const SNIPPET_ECHO_MAX_CHARS = 50;
function parseFocusValueMatch(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const row = value;
    if (typeof row.available !== 'boolean')
        return null;
    if (row.available && typeof row.matched !== 'boolean')
        return null;
    return {
        available: row.available,
        ...(typeof row.matched === 'boolean' ? { matched: row.matched } : {}),
        ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
        ...(typeof row.control_type === 'string' || row.control_type === null
            ? { control_type: row.control_type }
            : {}),
        ...(row.source === 'value-pattern' || row.source === 'text-pattern'
            ? { source: row.source }
            : {}),
    };
}
function receiptValueMatch(receipt) {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
        return null;
    return parseFocusValueMatch(receipt.value_match);
}
function maskOcrSnippet(snippet, typed, riskPatterns) {
    const s = typeof snippet === 'string' ? snippet : '';
    if (s === '')
        return { text: '', redacted: false };
    if (matchesRiskPatterns(s, riskPatterns) || matchesRiskPatterns(typed, riskPatterns)) {
        return { text: '[REDACTED — sensitive content]', redacted: true };
    }
    return {
        text: s.length > SNIPPET_ECHO_MAX_CHARS
            ? `${s.slice(0, SNIPPET_ECHO_MAX_CHARS)}…[truncated — unredacted OCR echo, verify visually]`
            : s,
        redacted: false,
    };
}
export function createTypeTextTool(config) {
    return defineTool({
        name: 'type_text',
        description: 'Types text into the currently focused UI element. Use this after clicking on an input field. ' +
            // R5-2（D5）：多行语义立法 —— 换行归一为真回车键事件（python 物理层
            // _newline_plan），模型可直接一次成型多行文本，不再需要「逐行+enter」绕行
            //（批1 seed-report 9 浪费步的教训：旧语义下 \n 被编辑控件静默吞掉）。
            'Multi-line text is fully supported: \\n and \\r\\n are typed as real Enter keypresses.',
        parameters: {
            text: {
                type: 'string',
                required: true,
                description: 'The exact text string to type into the focused element.',
            },
            clearFirst: {
                type: 'boolean',
                description: 'Set to true to select all and clear existing text before typing. Default is false.',
            },
            expected_change: {
                type: 'string',
                description: 'What should appear if typing succeeds? e.g., "the typed text shows in the input field".',
            },
            surface: {
                type: 'string',
                description: 'Explicit target surface: "host:<index>" or "android:<serial>". Omit for the legacy host focus.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const { text, clearFirst = false, expected_change } = args;
            let surface;
            if (args.surface !== undefined) {
                if (typeof args.surface !== 'string') {
                    return toolErr('Text input validation failed.', 'Invalid surface: expected a string.', 'Use host:<index> or android:<serial>.');
                }
                try {
                    parseSurfaceId(args.surface);
                    surface = args.surface.trim();
                }
                catch (error) {
                    return toolErr('Text input validation failed.', error.message, 'Use host:<index> or android:<serial>.');
                }
            }
            // R5-2（D5）：换行计数 —— \r\n 记一次回车（与物理层 _newline_plan 同律）。
            // 只统计不改动：归一发生在 python SendInput 边界，TS 全链透传原字节。
            const newlineCount = (text.match(/\r\n|[\r\n]/g) ?? []).length;
            // ── 前哨闸门（Δ 纪元·审计#1：判定抽取至 actionGate.assertActionAllowed ——
            // 工具层与重放层共用同一事实源；语义与原工具内实现逐条等价）──
            // ① 长度防御：工具参数是被模型控制的输入面，防注入恶意长文本；
            // ② 风险闸门（第五轮）：凭据类输入不代劳 —— 两级判定：焦点被标记为
            //    敏感区（点击密码框后），或文本自身命中风险语义（如 "验证码 123456"）。
            //    拦截且绝不回显待输入内容。
            const gate = assertActionAllowed('type_text', { text, surface }, config);
            if (!gate.allowed) {
                if (gate.reason === 'text-too-long') {
                    return `[Error]: Text too long. Maximum length is ${config.maxTextLength} characters.`;
                }
                return JSON.stringify({
                    status: 'ACTION_REQUIRED',
                    state_anchor: {
                        current_state: 'Sensitive input detected (credentials / verification code).',
                        typed_content: '[REDACTED]', // 绝不回显敏感内容
                    },
                    next_step: 'STOP: do not type secrets yourself. Ask the user to enter this value personally ' +
                        '(or provide it explicitly in chat). After the user finishes, continue with take_screenshot.',
                }, null, 2);
            }
            let focusGuard = null;
            if (config.typeFocusGuard === true && !config.dryRun && (!surface || surface.startsWith('host:'))) {
                focusGuard = await guardTypingFocus(markersOfConfig(config), {
                    probeForeground: () => system.getForegroundWindowTitle(),
                    probeIdentity: () => system.getForegroundWindowIdentity(),
                    refocus: (kw, windowId) => windowId ? system.switchWindowById(windowId) : system.switchWindowByTitle(kw),
                });
                if (focusGuard.blocked) {
                    return JSON.stringify({
                        status: 'FAILED',
                        error: `Focus guard: typing was blocked. ${focusGuard.reason}`,
                        next_step: 'Take a fresh screenshot to identify the authorized input target. If needed, explicitly focus ' +
                            'that target and observe again before typing. Do not blindly repeat a previous input.',
                    }, null, 2);
                }
            }
            const expectedWindowId = focusGuard?.windowId;
            const typingFocusGuard = expectedWindowId === undefined
                ? undefined
                : async () => system.getTypingExpectedWindowId(expectedWindowId);
            try {
                // ── W5-0（C 接线 · W4-3 S5）：可逆性分道 —— text-input 恒落 compensable ──
                // type_text 无审批令牌面（危险输入已被上方敏感闸拦截）⇒ 非执法路径：
                // 只分道注记不铸预案（无 beginAttempt/consume 结算语义的铸造 = 无结算
                // 的在途预案，诚实注记更安全 —— 见 gateByReversibility 法条）。开关关
                //（缺省）⇒ applied:false，输出锚点逐字节旧路。
                const laneGate = await gateByReversibility(config, {
                    tool: 'type_text',
                    enforceEscrow: false,
                });
                // 效果验证（焦点区域放大）：输入的变化几乎总发生在「最近点击的位置」——
                // 焦点追踪器把上次点击坐标隐式传给本工具，文字出现这类局部变化
                // 在全屏指纹里撑不动距离，但在焦点区域指纹里是巨变。
                // 锚定阶梯：UIA 当前焦点 ＞ 点击记账 ＞ 窗口中心伪锚 ＞ 鼠标兜底。
                // R27 实录：开始菜单搜索框已聚焦，但陈旧 click-tracked 仍停在任务栏，
                // OCR 在错误区域采样 ⇒ SEMANTIC MISMATCH。UIA GetFocusedControl 的包围盒
                // 是当前真实焦点，必须先于历史点击/伪锚；通道缺席时才逐级降级。
                // 伪锚≠真光标 —— 回执 focus_source='window-center-pseudo' +
                // effect.verification_anchor='pseudo-window-center' 如实申报。
                const verify = config.verifyActions && !config.dryRun;
                let focus = null;
                let focusSource = 'none';
                if (verify && !surface) {
                    try {
                        const fr = await system.getFocusedElementRect();
                        const r = fr?.available ? fr.rect : undefined;
                        if (r && Number.isFinite(r.x) && Number.isFinite(r.y)
                            && Number.isFinite(r.width) && Number.isFinite(r.height)
                            && r.width > 0 && r.height > 0
                            && r.x >= 0 && r.y >= 0 && r.x <= 1 && r.y <= 1) {
                            focus = { x: Math.min(1, r.x + r.width / 2), y: Math.min(1, r.y + r.height / 2) };
                            focusSource = 'uia-focused-element';
                        }
                    }
                    catch { /* UIA 通道缺席：继续点击/伪锚降级（fail-open，绝不炸验证管线） */ }
                }
                if (!focus && !surface) {
                    const caretAnchor = resolveCaretAnchor(config.focusMaxAgeMs);
                    if (caretAnchor) {
                        focus = { x: caretAnchor.x, y: caretAnchor.y };
                        focusSource = caretAnchor.kind;
                    }
                }
                if (!focus && verify && !surface) {
                    try {
                        const [cursor, size] = await Promise.all([system.getMousePosition(), system.getScreenSize()]);
                        if (cursor.x >= 0 && cursor.y >= 0) {
                            focus = { x: Math.min(1, cursor.x / size.width), y: Math.min(1, cursor.y / size.height) };
                            focusSource = 'mouse-position';
                        }
                    }
                    catch { /* 鼠标位置不可得：保持全屏验证 */ }
                }
                // ΑΝΒ-2（W-08 回执贯通）：消费上一 press_hotkey 选族和弦的选区验证状态
                //（共享微状态经 focusTracker 选区账本 —— 工具间无对话、有上下文）。
                // 派发成功后一次性清账（consume 打字即覆盖/消费选区，VERIFIED 语义
                // 不得跨打字存活）；点击/非选族热键已在各自写点清账（保守失效律）。
                // 融合注（Σ-1 × ΑΝΒ-2）：peek 在派发前，consume 移至派发点之后 ——
                // 髓鞘原子路径的派发在 actWithEvidence 内，旧路在 if (!atomic) 块。
                const selectionRec = surface ? null : peekSelectionVerification(config.focusMaxAgeMs);
                // ── Φ-1（前额叶预演，Σ-1 接线）：type 键 = 动作方言 + 焦点量化 ——
                // 旧方言裸 'type_text'（无空间分辨率），现在"这类屏的哪个区域输入"
                // 第一次有了历史档案。髓鞘路径用当前场景缓存型（clickMouse 同律）。
                const akey = actionKeyOf({ kind: 'type_text', args: { ...(focus ? { x: focus.x, y: focus.y } : {}), ...(surface ? { surface } : {}) } });
                let priorType = null;
                let foresight = null;
                let atomic = null;
                let beforeState = null;
                let legacyReceipt;
                let effect = null;
                let typedConfirmed = null;
                let uiaValueMatch = null;
                let semanticLanded = false;
                let compensationAnchor = {};
                if (config.actionSpineLifecycle === true) {
                    const lifecycle = await runActionLifecycle({
                        dangerous: false,
                        actionKey: akey,
                        dryRun: config.dryRun === true,
                        verifyActions: config.verifyActions === true,
                        allowUnverifiedDangerous: config.allowUnverifiedDangerous === true,
                        audit: config.actionSpineLifecycleAudit === true,
                        durable: config.actionSpineLifecycleDurable === true,
                        compensationWaitMs: config.actionSpineCompensationWaitMs,
                        dispatch: async (boundary) => {
                            const atomicUiaValueVerification = verify && !surface && system.uiaValueVerificationAvailable();
                            if (verify && !surface) {
                                atomic = await actWithEvidence('type_text', {
                                    text, clear_first: clearFirst,
                                    ...(atomicUiaValueVerification ? { verify_value: true } : {}),
                                }, focus, {
                                    adaptive: config.adaptiveSettle,
                                    settleMs: config.actionSettleMs,
                                    threshold: config.noopSimilarityThreshold,
                                    regionRadius: focus ? config.regionVerifyRadius * limbic.regionRadiusMultiplier() : 0,
                                    tool: 'type',
                                }, undefined, undefined, undefined, typingFocusGuard, () => boundary.markDispatched());
                                if (atomic)
                                    return;
                            }
                            beforeState = verify
                                ? (surface
                                    ? await captureBefore(focus, 0, false, surface)
                                    : await captureBefore(focus, config.regionVerifyRadius * limbic.regionRadiusMultiplier(), false))
                                : null;
                            const legacyUiaValueVerification = verify
                                && (!surface || surface.startsWith('host:'))
                                && system.uiaValueVerificationAvailable();
                            const guard = async () => {
                                await typingFocusGuard?.();
                                boundary.markDispatched();
                            };
                            if (legacyUiaValueVerification) {
                                legacyReceipt = expectedWindowId === undefined
                                    ? await system.typeText(text, clearFirst, surface, guard, undefined, true)
                                    : await system.typeText(text, clearFirst, surface, guard, expectedWindowId, true);
                            }
                            else {
                                legacyReceipt = expectedWindowId === undefined
                                    ? await system.typeText(text, clearFirst, surface, guard)
                                    : await system.typeText(text, clearFirst, surface, guard, expectedWindowId);
                            }
                        },
                        verify: async () => {
                            const before = atomic?.before ?? beforeState;
                            priorType = atomic
                                ? (surface ? actionDynamics.currentType(surface) : actionDynamics.currentType(null))
                                : (before
                                    ? (surface ? actionDynamics.classify(before.screen, before.phash, surface) : actionDynamics.classify(before.screen, before.phash))
                                    : null);
                            foresight = config.enableActionDynamics ? actionDynamics.foresee(priorType, akey) : null;
                            if (!atomic && beforeState) {
                                effect = await settleAndVerify(beforeState, {
                                    adaptive: config.adaptiveSettle,
                                    settleMs: config.actionSettleMs,
                                    threshold: config.noopSimilarityThreshold,
                                    regionRadius: surface ? 0 : config.regionVerifyRadius * limbic.regionRadiusMultiplier(),
                                    ...(surface ? { surface } : {}),
                                    tool: 'type',
                                });
                            }
                            uiaValueMatch = receiptValueMatch(atomic?.receipt) ?? receiptValueMatch(legacyReceipt);
                            if (config.enableOcr && focus && text.trim().length >= 2) {
                                typedConfirmed = await semanticConfirm(effect?.afterBuffer ?? null, focus.x, focus.y, Math.max(config.regionVerifyRadius * 1.5, 0.2), text.slice(0, 40), config.ocrLang) ?? 'ocr-unavailable';
                            }
                            const ocrLanded = !!(typedConfirmed && typedConfirmed !== 'ocr-unavailable' && typedConfirmed.confirmed);
                            semanticLanded = uiaValueMatch?.available === true && uiaValueMatch.matched === true || ocrLanded;
                            if (semanticLanded && effect && !effect.detected) {
                                effect = { ...effect, detected: true, scale: effect.scale === 'none' ? 'element-level' : effect.scale };
                            }
                            return {
                                verified: !!(effect?.detected || semanticLanded),
                                available: effect !== null || uiaValueMatch?.available === true || typedConfirmed !== null,
                            };
                        },
                    });
                    if (!lifecycle.ok)
                        throw new Error(lifecycle.error ?? 'type_text lifecycle failed');
                    if (config.actionSpineCompensationLifecycle === true) {
                        compensationAnchor = compensationStateAnchor(lifecycle.compensation);
                    }
                }
                else {
                    const atomicUiaValueVerification = verify && !surface && system.uiaValueVerificationAvailable();
                    atomic = verify && !surface
                        ? await actWithEvidence('type_text', {
                            text, clear_first: clearFirst,
                            ...(atomicUiaValueVerification ? { verify_value: true } : {}),
                        }, focus, {
                            adaptive: config.adaptiveSettle,
                            settleMs: config.actionSettleMs,
                            threshold: config.noopSimilarityThreshold,
                            regionRadius: focus ? config.regionVerifyRadius * limbic.regionRadiusMultiplier() : 0,
                            tool: 'type',
                        }, undefined, undefined, undefined, typingFocusGuard)
                        : null;
                    const before = atomic?.before ?? (verify
                        ? (surface
                            ? await captureBefore(focus, 0, false, surface)
                            : await captureBefore(focus, config.regionVerifyRadius * limbic.regionRadiusMultiplier(), false))
                        : null);
                    beforeState = before;
                    priorType = atomic
                        ? (surface ? actionDynamics.currentType(surface) : actionDynamics.currentType(null))
                        : (beforeState
                            ? (surface ? actionDynamics.classify(beforeState.screen, beforeState.phash, surface) : actionDynamics.classify(beforeState.screen, beforeState.phash))
                            : null);
                    foresight = config.enableActionDynamics ? actionDynamics.foresee(priorType, akey) : null;
                    const legacyUiaValueVerification = verify
                        && (!surface || surface.startsWith('host:'))
                        && system.uiaValueVerificationAvailable();
                    if (!atomic) {
                        if (legacyUiaValueVerification) {
                            if (surface) {
                                legacyReceipt = expectedWindowId === undefined
                                    ? await system.typeText(text, clearFirst, surface, undefined, undefined, true)
                                    : await system.typeText(text, clearFirst, surface, undefined, expectedWindowId, true);
                            }
                            else {
                                legacyReceipt = expectedWindowId === undefined
                                    ? await system.typeText(text, clearFirst, undefined, undefined, undefined, true)
                                    : await system.typeText(text, clearFirst, undefined, undefined, expectedWindowId, true);
                            }
                        }
                        else if (surface) {
                            if (expectedWindowId === undefined)
                                await system.typeText(text, clearFirst, surface);
                            else
                                await system.typeText(text, clearFirst, surface, undefined, expectedWindowId);
                        }
                        else {
                            if (expectedWindowId === undefined)
                                await system.typeText(text, clearFirst);
                            else
                                await system.typeText(text, clearFirst, undefined, undefined, expectedWindowId);
                        }
                    }
                    if (selectionRec)
                        consumeSelectionVerification(config.focusMaxAgeMs);
                    effect = atomic?.effect ?? null;
                    if (!atomic && beforeState) {
                        effect = await settleAndVerify(beforeState, {
                            adaptive: config.adaptiveSettle,
                            settleMs: config.actionSettleMs,
                            threshold: config.noopSimilarityThreshold,
                            regionRadius: surface ? 0 : config.regionVerifyRadius * limbic.regionRadiusMultiplier(),
                            ...(surface ? { surface } : {}),
                            tool: 'type',
                        });
                    }
                    uiaValueMatch = receiptValueMatch(atomic?.receipt) ?? receiptValueMatch(legacyReceipt);
                    if (config.enableOcr && focus && text.trim().length >= 2) {
                        typedConfirmed = await semanticConfirm(effect?.afterBuffer ?? null, focus.x, focus.y, Math.max(config.regionVerifyRadius * 1.5, 0.2), text.slice(0, 40), config.ocrLang) ?? 'ocr-unavailable';
                    }
                    const ocrLanded = !!(typedConfirmed && typedConfirmed !== 'ocr-unavailable' && typedConfirmed.confirmed);
                    semanticLanded = uiaValueMatch?.available === true && uiaValueMatch.matched === true || ocrLanded;
                    if (semanticLanded && effect && !effect.detected) {
                        effect = { ...effect, detected: true, scale: effect.scale === 'none' ? 'element-level' : effect.scale };
                    }
                }
                if (config.actionSpineLifecycle === true && selectionRec)
                    consumeSelectionVerification(config.focusMaxAgeMs);
                quantum.recordEffect(effect?.detected);
                const noopSuspected = effect && !effect.detected;
                const uiaValueMatched = uiaValueMatch?.available === true && uiaValueMatch.matched === true;
                const uiaValueSourceLabel = uiaValueMatch?.source === 'text-pattern' ? 'TextPattern' : 'ValuePattern';
                const ocrLanded = !!(typedConfirmed && typedConfirmed !== 'ocr-unavailable' && typedConfirmed.confirmed);
                // ── Φ-1 对账 + Σ-1 语义成功律：文字上屏（像素 OR 语义任一通道）即
                // 转移成功 —— 只认 dHash 会把小文本的成功误记为失败。
                let transitionSurpriseBits;
                if (config.enableActionDynamics && effect && !config.dryRun) {
                    const afterType = surface
                        ? actionDynamics.classify(effect.afterHash, effect.afterPhash ?? null, surface)
                        : actionDynamics.classify(effect.afterHash, effect.afterPhash ?? null);
                    if (priorType && afterType) {
                        actionDynamics.observe(priorType, akey, afterType, effect.detected);
                        const sr = actionDynamics.surprise(priorType, akey, afterType);
                        if (sr)
                            transitionSurpriseBits = sr.bits;
                        // 预测背叛：历史强预测成功而世界说没打进去 —— 注入失败记忆
                        if (foresight && foresight.successProb >= 0.75 && !effect.detected && !semanticLanded) {
                            failureMemory.record(journal.currentTask() || 'interactive session (no complex task)', akey, `history predicted success (p=${foresight.successProb}, n=${foresight.evidence}) but input was not verified`, beforeState?.screen);
                        }
                    }
                }
                // ── Φ-2（边缘系统）：无效果喂醒 —— 语义已上屏的不算世界沉默。
                if (effect && !effect.detected && !semanticLanded)
                    limbic.stimulate('no-effect');
                if (effect?.oscillation)
                    limbic.stimulate('oscillation');
                const mood = limbic.levelNow() > 0.05 ? limbic.mood() : undefined;
                // ΑΩ-R29：SUCCESS 收编 toolOk（工厂产出与旧手拼逐字节相同 —— 键序/缩进一致）。
                // R4-3（b4，证据：R1-8 a6/a7/a9）：SUCCESS 头 + typed_content 回执被读成
                // 「已输入到正确位置」，effect.detected:false 与尾部 WARNING 在锚点尾部
                // 被头部淹没（a9 seq88-99 三次无视直接 enter，路径进了文档正文）。两执法：
                //   ① SUCCESS 语义限定内嵌 action 行 —— 读回执第一眼即知 SUCCESS 只代表
                //      按键已发出；
                //   ② noop WARNING 从 next_step 提级到 action 字段 —— 未验证上屏的输入
                //      在头部就判停，掐断 click→盲 type→enter 链。均为加法式，顶层四键
                //      序与锚点形状不动（r29.dialectCensus 键序铁律）。
                const noopUnconfirmed = !!(noopSuspected && !semanticLanded);
                const mouseProxyBlind = focusSource === 'mouse-position' && noopUnconfirmed;
                const pseudoAnchorBlind = focusSource === 'window-center-pseudo' && noopUnconfirmed;
                const ANTI_BLIND_RETYPE = ' A click, mouse location, or window-center anchor is not a verified caret position. ' +
                    'The text may ALREADY be present; with local verification it may be OUTSIDE the sampled region. ' +
                    'Inspect the intended field using take_screenshot BEFORE retyping — blind retyping duplicates the inserted text.';
                // ΑΝΒ-2（W-08 回执贯通）：VERIFIED 选区在场 ⇒ 覆盖语义（打字替换选区，
                // 而非光标处插入）；UNVERIFIED/blind ⇒ 维持 R5-2 防盲打话术（input_state
                // 仍是 Appended —— 不宣称替换）。clearFirst 优先（工具自带全选清空语义）。
                const replacingVerifiedSelection = !clearFirst && selectionRec?.verdict === 'verified';
                // ── ΑΚΜΗ-1/2（终局信号面 · R33 在案①）：文字上屏被语义证实 ⇒ 记账 ──
                // typed 判据 = 输入文本前 40 字符（与语义自证的核对串同源同长度）；
                // 复核守卫据此拦 find_text 同文复核 / 焦点邻域 zoom·read 复核。
                // ΠΑΝ-19 同律：敏感文本的判据键脱敏入账（criterion 会进锚点 —— 与
                // typed_content/snippet 同一条「敏感回声封死」防线；脱敏键仍保判据
                // 去重语义，find_text 找密码本就不该命中）。
                const typedVerifiedFact = semanticLanded && !config.dryRun
                    ? recordVerifiedFact({
                        criterion: matchesRiskPatterns(text, config.riskPatterns)
                            ? 'typed:[REDACTED — sensitive content]'
                            : `typed:${text.slice(0, 40)}`,
                        kind: 'typed_text',
                        fingerprint: effect?.afterHash ?? null,
                        evidenceRef: uiaValueMatched ? 'type_text·UIA-value' : 'type_text·L3-semantic',
                        point: focus ? { x: focus.x, y: focus.y } : null,
                        ...(surface ? { surface } : {}),
                    })
                    : null;
                return toolOk(noopUnconfirmed
                    ? 'WARNING: keystrokes dispatched but NO screen/focus-region change was verified — input in the ' +
                        'intended field remains UNCONFIRMED. Do NOT chain the next action on this input.' +
                        (mouseProxyBlind
                            ? ' CAVEAT: the verified region was centered on the CURRENT MOUSE POSITION (no click-tracked focus) — ' +
                                'if the target field is keyboard-focused elsewhere (switch_window + arrow-key navigation), the text ' +
                                'may have landed correctly but OUTSIDE the verified region; verify visually BEFORE retyping.'
                            : pseudoAnchorBlind
                                ? ' CAVEAT: the verified region was centered on the WINDOW-CENTER PSEUDO anchor (no click-tracked ' +
                                    'focus, real caret position unknown) — the caret may sit elsewhere inside the target window, so ' +
                                    'the text may have landed correctly but OUTSIDE the verified region; verify visually BEFORE retyping.'
                                : '')
                    : 'Text typed successfully (SUCCESS = keystrokes dispatched, not that the intended field received them).', {
                    ...(surface ? { surface } : {}),
                    // 回显也做 Token 预算：截断到 50 字符。
                    // J 纪元（防御纵深）：文本自身命中风险词时无论闸门开关一律脱敏 ——
                    // 旧实现仅在 enableRiskGate=true 的拦截路径不回显，闸门关闭的
                    // 组合配置下明文密码会进锚点（锚点可能进入日志/遥测）。
                    typed_content: matchesRiskPatterns(text, config.riskPatterns)
                        ? '[REDACTED — sensitive content]'
                        : text.substring(0, 50) + (text.length > 50 ? '...' : ''),
                    char_count: text.length,
                    // R5-2（D5）：多行换行回执 —— 模型可从回执直接确证换行已按真回车
                    // 键注入（勿再退回「逐行+enter」绕行）。单行文本键缺席（锚点
                    // 形状与旧路逐字节一致）。
                    ...(newlineCount > 0
                        ? {
                            newline_count: newlineCount,
                            newline_semantics: 'each newline (\\n or \\r\\n) was sent as a real Enter keypress — multi-line text lands as separate lines',
                        }
                        : {}),
                    cleared_existing: clearFirst,
                    input_state: clearFirst
                        ? 'Replaced all previous content'
                        : replacingVerifiedSelection
                            ? 'Replacing the last VERIFIED selection — typed text overwrites the selected range (not an insert at the caret)'
                            : 'Appended to existing content',
                    // Φ-1/Φ-2（Σ-1 接线）：预演披露 + 转移意外 + 心境（与 click 锚点同族）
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
                    // ΑΝΒ-2（W-08 回执贯通）：上一 press_hotkey 选族和弦的选区验证状态
                    //（加法式键 —— 无选族前驱时缺席）。selection=verified/unverified/
                    // blind 三态如实；unverified 附区域差分实测值（比盲态多一个证据维度）。
                    ...(selectionRec
                        ? {
                            selection_replacement: {
                                selection: selectionRec.verdict,
                                ...(selectionRec.region_similarity_pct !== null
                                    ? { region_similarity_pct: selectionRec.region_similarity_pct }
                                    : {}),
                                ...(selectionRec.anchor
                                    ? { verification_anchor: selectionRec.anchor === 'click-tracked' ? 'click-tracked' : 'pseudo-window-center' }
                                    : {}),
                            },
                        }
                        : {}),
                    // W5-0（C 接线）：可逆性分道注记（compensable 快照；未分道缺席）
                    reversibility_lane: laneAnchorOf(laneGate),
                    ...compensationAnchor,
                    // R2-3（焦点保卫）：前置校验注记 —— ok/refocused/unchecked（开关关
                    // 或 dry-run ⇒ 键缺席，锚点形状与旧路逐字节一致）
                    ...(focusGuard && !focusGuard.blocked
                        ? { focus_guard: { status: focusGuard.status, foreground_title: focusGuard.foreground_title } }
                        : {}),
                    effect: effect ? {
                        detected: effect.detected,
                        scale: effect.scale,
                        screen_similarity_pct: effect.screen.similarity_pct,
                        region_similarity_pct: effect.region ? effect.region.similarity_pct : undefined,
                        verified_around_focus: effect.region ? true : false,
                        focus_source: focusSource,
                        // Ω-2：变化定位（top-3 区域 + 距焦点距离）与振荡告警同律浮出
                        where: effect.changedRegions ?? undefined,
                        oscillation: effect.oscillation ?? undefined,
                        // Δ-7：指纹退化注记 —— detected 保守 false 时区分「未验证」与「判定无变化」
                        ...(effect.unverifiable ? { unverifiable: effect.unverifiable } : {}),
                        // ΑΝΒ-2（W-07）：伪锚诚实申报 —— 验证区域是窗口中心代理位，非真
                        // 光标（加法式键，仅伪锚路径在场）
                        ...(focusSource === 'window-center-pseudo' ? { verification_anchor: 'pseudo-window-center' } : {}),
                        // R31（D-G80 治本）：UIA 焦点元素 rect 锚申报 —— 验证区中心取自
                        // 焦点控件包围盒中心（真 caret 容器；非点击位亦非鼠标代理）。
                        ...(focusSource === 'uia-focused-element' ? { verification_anchor: 'uia-focused-element-rect' } : {}),
                    } : 'verification-off',
                    expected_change: expected_change || undefined,
                    typed_semantic: uiaValueMatch?.available
                        ? {
                            confirmed: semanticLanded,
                            scope: 'uia-focused-value',
                            focus_source: focusSource,
                            matched: uiaValueMatch.matched,
                            ...(uiaValueMatch.source ? { source: uiaValueMatch.source } : {}),
                            ...(uiaValueMatch.reason ? { reason: uiaValueMatch.reason } : {}),
                            ...(uiaValueMatch.control_type ? { control_type: uiaValueMatch.control_type } : {}),
                            ...(typedConfirmed && typedConfirmed !== 'ocr-unavailable'
                                ? {
                                    ocr: (() => {
                                        const masked = maskOcrSnippet(typedConfirmed.snippet, text, config.riskPatterns);
                                        return {
                                            confirmed: typedConfirmed.confirmed,
                                            scope: 'sampled-focus-region',
                                            region_text_snippet: masked.text,
                                            ...(masked.redacted ? { snippet_redacted: true } : {}),
                                        };
                                    })(),
                                }
                                : {}),
                        }
                        : typedConfirmed
                            ? (typedConfirmed === 'ocr-unavailable'
                                ? 'ocr-unavailable'
                                // ΠΑΝ-19：snippet 过与 typed_content 相同的脱敏器（绝不原样回显
                                // 刚输入的敏感文本）；redacted 标记诚实申报脱敏发生
                                : (() => {
                                    const masked = maskOcrSnippet(typedConfirmed.snippet, text, config.riskPatterns);
                                    return {
                                        confirmed: typedConfirmed.confirmed,
                                        scope: 'sampled-focus-region',
                                        focus_source: focusSource,
                                        region_text_snippet: masked.text,
                                        ...(masked.redacted ? { snippet_redacted: true } : {}),
                                    };
                                })())
                            : undefined,
                    ...(uiaValueMatch ? { uia_value_match: uiaValueMatch } : {}),
                    // ΑΚΜΗ-2（终局信号面）：已证事实披露（typed 判据入账回执；未验证缺席）
                    verified_fact: typedVerifiedFact
                        ? { criterion: typedVerifiedFact.criterion, id: typedVerifiedFact.id, evidence: typedVerifiedFact.evidenceRef }
                        : undefined,
                }, 
                // 融合注（Φ-1 × R4-3/R5-2）：历史谨慎前缀（本地）+ 远程尾部阶梯
                //（noop WARNING 已提级 action，尾部保留既有指引 + 防盲重打条款）。
                (foresight?.caution
                    ? `HISTORY CAUTION: in scenes like this, typing around this focus has failed ${foresight.evidence - Math.round(foresight.successProb * foresight.evidence)}/${foresight.evidence} times ` +
                        `(success 95% upper bound ${foresight.successUpper95}). Verify the field is focusable before retyping. `
                    : '')
                    + ((noopSuspected && !semanticLanded)
                        ? 'WARNING: No visible input change was verified. This does NOT prove that input failed.'
                        : (typedConfirmed && typedConfirmed !== 'ocr-unavailable' && !typedConfirmed.confirmed && !uiaValueMatched
                            ? 'SEMANTIC MISMATCH: the expected text was not found in the sampled focus region. This does NOT prove that input failed.'
                            : (uiaValueMatch?.available && uiaValueMatch.matched === false && !ocrLanded
                                ? 'UIA VALUE MISMATCH: the expected text was not found in the focused control value. This does NOT prove that input failed.'
                                : (typedVerifiedFact
                                    ? `VERIFIED — typed text is CONFIRMED ${uiaValueMatched ? `in the focused control by UIA ${uiaValueSourceLabel}` : 'on screen by OCR semantic match'} (fact #${typedVerifiedFact.id}). ` +
                                        'Do NOT re-verify this input (re-verification is blocked as budget waste). ' +
                                        'Proceed to the NEXT action; if all criteria are met, report task completion NOW.'
                                    : "MANDATORY: Call 'take_screenshot' immediately to verify that the text appears correctly in the input field." +
                                        (expected_change ? ` Confirm: "${expected_change}".` : '')))))
                    + (!semanticLanded ? ANTI_BLIND_RETYPE : ''));
            }
            catch (error) {
                return JSON.stringify({
                    status: 'FAILED',
                    error: error.message,
                    next_step: 'The text input failed. Check if an input field is currently focused. Call take_screenshot to verify the UI state.',
                }, null, 2);
            }
        },
    });
}
