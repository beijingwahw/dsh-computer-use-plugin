// src/tools/extractUiVision.ts
// 云-端混合定位：云端大模型负责理解任务，本地小模型（OmniParser 类）负责精确坐标。
// 修复原版：未导入 system、硬编码 1920/1080、依赖 axios —— 改用动态分辨率 + 原生 fetch。
// B-5：fetch 超时护栏（AbortSignal.timeout）—— 本地视觉服务挂起时快速失败而非永挂；
//      未配置端点时零网络请求直接降级。保留：Token 预算(slice 10) + 失败降级路由。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { toolErr, toolOk } from '../toolResult.js';
import { isPointEndpoint, locateScreenTarget, viewVerification } from '../vlm/pointGrounding.js';
import { observeFrame, sameLandings, samePixelRegion } from '../autonomy/visualFreshness.js';
import { isolatedLabelRegion, labelRegion, supportsLabel, validLabel } from '../vlm/labelCheck.js';
import { readTextControlRegions } from '../textReader.js';
async function locate(config, args) {
    const { target, requiredLabel, contextCheck = false, actionabilityCheck = false, pixelCheck = false, identityCheck = false, focusCheck = false, quorumCheck = false, adaptiveCheck = false, pairedCheck = false, selectiveCheck = false, agreementCheck = false } = args;
    const scaleCheck = args.scaleCheck || selectiveCheck || agreementCheck;
    if (!isPointEndpoint(config.localVisionApi) || typeof target !== 'string' || !target.trim() || target.length > 512) {
        return toolErr('Local target lookup unavailable.', 'Expected a target and a loopback point endpoint.', 'Configure localVisionApi for UI-Venus and describe one visible control.');
    }
    if (requiredLabel !== undefined && (!validLabel(requiredLabel) || config.enableOcr !== true)) {
        return toolErr('Label check unavailable.', 'Expected a visible text label and enabled OCR.', 'Supply the exact text of the requested control, with its original case.');
    }
    const image = Buffer.from(await system.captureScreen());
    const budget = config.visionApiTimeoutMs;
    if (!Number.isSafeInteger(budget) || budget <= 0 || budget > 600000) {
        return toolErr('No verified location.', 'timeout', 'Check the local vision timeout.');
    }
    const signal = requiredLabel !== undefined || adaptiveCheck || pairedCheck || scaleCheck || identityCheck ? AbortSignal.timeout(budget) : undefined;
    const result = await locateScreenTarget(image, {
        endpoint: config.localVisionApi, target, pixelCheck, actionabilityCheck, identityCheck, selectiveCheck, agreementCheck, signal, timeoutMs: budget,
        verify: scaleCheck ? 'scale-auto' : pairedCheck ? 'paired' : adaptiveCheck ? 'adaptive' : quorumCheck ? (contextCheck ? 'context-quorum' : 'quorum') :
            viewVerification(contextCheck, focusCheck),
    });
    if (!result.ok) {
        return toolErr('No verified location.', result.reason, 'Inspect the current view. Do not infer coordinates from a failed lookup.');
    }
    let checkedRegion;
    let isolated = false;
    if (requiredLabel !== undefined && signal) {
        // Workers may settle after the deadline. Never let late OCR publish a point.
        let abort = () => { };
        try {
            signal.throwIfAborted();
            const expired = new Promise((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
            });
            const read = (area) => Promise.race([
                readTextControlRegions(image, [area], config.ocrLang, signal, { offline: true, normalizePolarity: true }), expired,
            ]);
            let previous;
            for (const expanded of [false, true]) {
                const area = labelRegion(result, result.point, requiredLabel, expanded);
                if (previous && area.x0 === previous.x0 && area.y0 === previous.y0 &&
                    area.x1 === previous.x1 && area.y1 === previous.y1)
                    break;
                previous = area;
                const { words } = await read(area);
                signal.throwIfAborted();
                if (supportsLabel(words, result, result.point, area, requiredLabel)) {
                    checkedRegion = area;
                    break;
                }
            }
            if (!checkedRegion && previous && args.isolateLabel && !/\s/u.test(requiredLabel.trim())) {
                const area = await Promise.race([
                    isolatedLabelRegion(image, result, result.point, previous, signal), expired,
                ]);
                if (area) {
                    const { words } = await read(area);
                    signal.throwIfAborted();
                    if (supportsLabel(words, result, result.point, area, requiredLabel)) {
                        checkedRegion = previous; // The whitespace outside the OCR crop influenced this decision.
                        isolated = true;
                    }
                }
            }
            if (!checkedRegion) {
                return toolErr('No verified location.', 'label-unconfirmed', 'The proposed point lacks matching text. Inspect the screen before acting.');
            }
        }
        catch {
            return toolErr('No verified location.', signal.aborted ? 'timeout' : 'label-unavailable', 'Check the local OCR installation and language files.');
        }
        finally {
            signal.removeEventListener('abort', abort);
        }
    }
    const before = await observeFrame(image, 'desktop', null);
    const after = await observeFrame(await system.captureScreen(), 'desktop', before);
    if (signal?.aborted)
        return toolErr('No verified location.', 'timeout', 'Inspect the latest screen before acting.');
    // If an additional view settled an ambiguity, the losing control is also
    // part of the evidence. Never publish its coordinates in the tool result.
    const locations = [{ nx: result.normalized.x, ny: result.normalized.y }];
    if (result.alternativeNormalized) {
        locations.push({ nx: result.alternativeNormalized.x, ny: result.alternativeNormalized.y });
    }
    // Both comparison patches or multiple scales can affect selection. Reject any change on the
    // screen for those modes or when a blind description influenced the result.
    const paired = result.evidence === 'paired-original' || result.evidence === 'paired-crop';
    if (((identityCheck || paired || scaleCheck) && !samePixelRegion(before, after, { x0: 0, y0: 0, x1: result.width, y1: result.height })) ||
        !sameLandings(before, after, locations) ||
        (checkedRegion && !samePixelRegion(before, after, checkedRegion))) {
        return toolErr('Local target changed.', 'stale-frame', 'Inspect the latest screen before acting.');
    }
    return toolOk('Located one visual target on the current screen.', {
        screen_resolution: `${result.width}x${result.height}`,
        extracted_count: 1, elements: [{ center_normalized: result.normalized }],
        frame_sha256: result.digest, evidence: result.evidence,
        ...(checkedRegion ? { labelChecked: true } : {}),
        ...(isolated ? { labelIsolated: true } : {}),
        ...(result.pixelChecked ? { pixelChecked: true } : {}),
        ...(result.selectiveChecked ? { selectiveChecked: true } : {}),
        ...(result.agreementChecked ? { agreementChecked: true } : {}),
        ...(result.identityChecked ? { identityChecked: true } : {}),
        ...(result.actionabilityChecked ? { actionabilityChecked: true } : {}),
    }, result.evidence === 'scale-crop' || result.evidence === 'scale-detail'
        ? 'The most detailed location agreed with a coarser view. Zooming can hide context. Verify the target before acting.'
        : paired
            ? 'Both patch orders supported one prior point. Similar controls can still be confused. Check the control before acting.'
            : result.evidence === 'adaptive-original' || result.evidence === 'adaptive-crop'
                ? 'The offset view was inconclusive. Only one prior location was confirmed by magnification. Check the control before acting.'
                : result.evidence === 'crop-context-agreement'
                    ? 'The original point was not confirmed. The crop and offset full frame agreed on a nearby alternative. Check the control before acting.'
                    : result.evidence === 'crop-focus-agreement'
                        ? 'The full frame disagreed. The crop and magnified full frame agreed on this alternative. Check the actual control before acting.'
                        : result.evidence === 'focus-agreement' || result.evidence === 'consensus-agreement'
                            ? 'The crop disagreed. A full-screen view magnifying the original proposal corroborated it. Check the target before acting.'
                            : result.evidence === 'context-agreement'
                                ? 'The crop disagreed. Only the full frame and offset full frame agreed. Confirm the actual target before acting.'
                                : 'This is a visual location only. Check the visible control and action permissions before acting.');
}
export function createExtractUiVisionTool(config) {
    return defineTool({
        name: 'extract_ui_vision',
        description: 'Extracts interactive UI elements and their normalized centers from the current screen ' +
            'using a local lightweight vision model. Use this to get precise coordinates ' +
            'without relying on the cloud LLM. With a local UI-Venus endpoint, supply target to locate one ' +
            'control, including an unlabeled icon. The tool checks a second view and never clicks.',
        parameters: {
            isolateLabel: {
                type: 'boolean',
                description: 'Optional with requiredLabel. After unsuccessful OCR, try one more crop around a single token bounded by whitespace. Spaced letters can split a word. Defaults to false.',
            },
            requiredLabel: {
                type: 'string',
                description: 'For a local target with visible text only. Return the point only if local OCR reads this exact label at the point. Case sensitive, up to 80 characters. Needs enabled OCR and installed Tesseract language data. Does not establish clickability.',
            },
            pixelCheck: {
                type: 'boolean',
                description: 'For target lookup only. Reject low contrast or dimmed background points without another inference. Included in actionabilityCheck.',
            },
            identityCheck: {
                type: 'boolean',
                description: 'Read-only local target check. After pixel checks, describe the marked control without the request, then compare using text alone. Adds up to two model calls. May reject valid targets. Does not establish clickability. Defaults to false.',
            },
            actionabilityCheck: {
                type: 'boolean',
                description: 'For target lookup only. Reject low contrast or dimmed background points and ask the local model to review the marked target. Adds at most one inference. May reject valid controls.',
            },
            agreementCheck: {
                type: 'boolean',
                description: 'Experimental read-only local lookup. Includes selectiveCheck. Also require a marked YES when any two of the full view, crop and selected point differ by more than half the spatial tolerance. May reject valid controls and miss disabled ones. Defaults to false.',
            },
            selectiveCheck: {
                type: 'boolean',
                description: 'Read-only UI-Venus lookup. Includes scaleCheck and pixel checks. Use token logprobs to withhold uncertain points or request a marked review. Explicit actionabilityCheck always requires review. May miss valid controls or return inactive ones. Requires compatible local logprobs. Defaults to false.',
            },
            scaleCheck: {
                type: 'boolean',
                description: 'Read-only local target lookup. On large frames refine on progressively smaller crops, requiring cross-scale agreement (up to three spatial calls). On smaller frames use adaptive verification (up to four). Zooming may lose context. Cannot combine with other spatial modes. Defaults to false.',
            },
            pairedCheck: {
                type: 'boolean',
                description: 'Local read-only target lookup. Includes adaptive verification. For unresolved candidates outside the focus route, compare two patches in both orders. Up to five spatial calls. Similar controls can be confused. Cannot combine with other spatial modes. Defaults to false.',
            },
            adaptiveCheck: {
                type: 'boolean',
                description: 'Local target lookup only. Use up to four spatial views. On nearby unresolved disagreement, magnification may confirm one of two previous points. May be wrong. Cannot combine with contextCheck, focusCheck or quorumCheck. Defaults to false.',
            },
            quorumCheck: {
                type: 'boolean',
                description: 'Local target lookup only. On disagreement, use one additional view. A nearby crop proposal can replace the first point if uniquely confirmed. With contextCheck, keep confirmed original points and consider a nearby crop point only if the offset view missed the first point. Cannot combine with focusCheck. May be wrong. Defaults to false.',
            },
            focusCheck: {
                type: 'boolean',
                description: 'Only on a spatial disagreement, magnify the proposed area while retaining the whole screen. With contextCheck both extra views must corroborate the original point. Defaults to false. Can still accept false matches.',
            },
            contextCheck: {
                type: 'boolean',
                description: 'For target lookup only. On disagreement, try one full-context view. May recover locations but can also accept false matches. Defaults to false.',
            },
            target: {
                type: 'string',
                description: 'Describe a single visible control, e.g. the magnifying glass in the toolbar. Omit for a box-list server.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            // 空配置快速失败：不发起网络请求，直接给出降级路径
            if (!config.localVisionApi) {
                return toolErr('Local vision extraction unavailable.', 'localVisionApi is not configured.', "Use standard 'take_screenshot' + visual grounding, or configure localVisionApi to enable this tool.");
            }
            try {
                if (args?.isolateLabel !== undefined && (typeof args.isolateLabel !== 'boolean' ||
                    (args.isolateLabel && args.requiredLabel === undefined))) {
                    return toolErr('Invalid isolation option.', 'Expected a boolean and a required label when enabled.', 'Provide requiredLabel or omit isolateLabel.');
                }
                if (args?.pixelCheck !== undefined && typeof args.pixelCheck !== 'boolean') {
                    return toolErr('Invalid pixel check.', 'Expected a boolean.', 'Use true or false for pixelCheck.');
                }
                if (args?.identityCheck !== undefined && typeof args.identityCheck !== 'boolean') {
                    return toolErr('Invalid identity option.', 'Expected a boolean.', 'Use true or false for identityCheck.');
                }
                if (args?.actionabilityCheck !== undefined && typeof args.actionabilityCheck !== 'boolean') {
                    return toolErr('Invalid review option.', 'Expected a boolean.', 'Use true or false for actionabilityCheck.');
                }
                if (args?.focusCheck !== undefined && typeof args.focusCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for focusCheck.');
                }
                if (args?.contextCheck !== undefined && typeof args.contextCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for contextCheck.');
                }
                if (args?.quorumCheck !== undefined && typeof args.quorumCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for quorumCheck.');
                }
                if (args?.agreementCheck !== undefined && typeof args.agreementCheck !== 'boolean') {
                    return toolErr('Invalid review option.', 'Expected a boolean.', 'Use true or false for agreementCheck.');
                }
                if (args?.selectiveCheck !== undefined && typeof args.selectiveCheck !== 'boolean') {
                    return toolErr('Invalid review option.', 'Expected a boolean.', 'Use true or false for selectiveCheck.');
                }
                if (args?.scaleCheck !== undefined && typeof args.scaleCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for scaleCheck.');
                }
                if ((args?.scaleCheck || args?.selectiveCheck || args?.agreementCheck) && (args.pairedCheck || args.adaptiveCheck || args.contextCheck || args.focusCheck || args.quorumCheck)) {
                    return toolErr('Conflicting verification options.', 'Choose one verification strategy.', 'Use scaleCheck, selectiveCheck or agreementCheck without pairedCheck, adaptiveCheck, contextCheck, focusCheck or quorumCheck.');
                }
                if (args?.pairedCheck !== undefined && typeof args.pairedCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for pairedCheck.');
                }
                if (args?.pairedCheck && (args.adaptiveCheck || args.contextCheck || args.focusCheck || args.quorumCheck)) {
                    return toolErr('Conflicting verification options.', 'Choose one verification strategy.', 'Use pairedCheck without adaptiveCheck, contextCheck, focusCheck or quorumCheck.');
                }
                if (args?.adaptiveCheck !== undefined && typeof args.adaptiveCheck !== 'boolean') {
                    return toolErr('Invalid verification option.', 'Expected a boolean.', 'Use true or false for adaptiveCheck.');
                }
                if (args?.adaptiveCheck && (args.contextCheck || args.focusCheck || args.quorumCheck)) {
                    return toolErr('Conflicting verification options.', 'Choose one verification strategy.', 'Use adaptiveCheck without contextCheck, focusCheck or quorumCheck.');
                }
                if (args?.quorumCheck && args.focusCheck) {
                    return toolErr('Conflicting verification options.', 'Choose one verification strategy.', 'Disable either focusCheck or quorumCheck. Both allow contextCheck.');
                }
                if (args?.target !== undefined || args?.requiredLabel !== undefined || args?.adaptiveCheck === true || args?.identityCheck === true ||
                    args?.agreementCheck === true || args?.selectiveCheck === true || args?.scaleCheck === true || args?.pairedCheck === true ||
                    args?.quorumCheck === true || args?.pixelCheck === true || args?.actionabilityCheck === true ||
                    args?.contextCheck === true || args?.focusCheck === true || isPointEndpoint(config.localVisionApi)) {
                    return await locate(config, args ?? {});
                }
                // 1. 截屏 + 动态获取真实分辨率（修复硬编码除数）
                const rawBuffer = await system.captureScreen();
                const size = await system.getScreenSize();
                // 2. 调用本地视觉模型（Node >= 18 全局 fetch/FormData/Blob，免 axios 依赖）
                //    B-5：超时护栏 —— 服务挂起时 AbortError 快速失败，agent 不永挂
                const formData = new FormData();
                formData.append('image', new Blob([new Uint8Array(rawBuffer)]), 'screen.png');
                const response = await fetch(config.localVisionApi, {
                    method: 'POST',
                    body: formData,
                    signal: AbortSignal.timeout(config.visionApiTimeoutMs),
                });
                if (!response.ok)
                    throw new Error(`Local vision API responded ${response.status}`);
                const data = await response.json();
                // 3. bbox -> 归一化中心（畸形条目剔除 —— 缺 bbox/非数值会产生 NaN→null 坐标污染 SUCCESS 载荷）
                const elements = (data.elements ?? []);
                const normalizedElements = elements
                    .filter(el => Array.isArray(el?.bbox) && el.bbox.length >= 4 && el.bbox.every(Number.isFinite))
                    .map(el => {
                    const [x1, y1, x2, y2] = el.bbox;
                    return {
                        label: el.label,
                        center_normalized: {
                            x: parseFloat(((x1 + x2) / 2 / size.width).toFixed(3)),
                            y: parseFloat(((y1 + y2) / 2 / size.height).toFixed(3)),
                        },
                    };
                });
                // 4. 状态锚点：只回传前 10 个关键元素 —— 返回值也做 Token 预算
                // W8/B-4：回执走工厂（toolOk —— 本工具历史形状含 action，逐字节同构）
                return toolOk(`Extracted ${normalizedElements.length} element(s) via local vision model.`, {
                    screen_resolution: `${size.width}x${size.height}`,
                    extracted_count: normalizedElements.length,
                    elements: normalizedElements.slice(0, 10),
                }, "Review the extracted elements. If the target is found, use its 'center_normalized' to call 'click_mouse'.");
            }
            catch (error) {
                if (args?.target !== undefined || args?.requiredLabel !== undefined || isPointEndpoint(config.localVisionApi)) {
                    return toolErr('No verified location.', 'capture-unavailable', 'Check screen capture and inspect the current view before acting.');
                }
                // 失败路径即降级指南：错误消息里写好 Plan B
                const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
                return toolErr('Local vision extraction failed.', timedOut
                    ? `Local vision API timed out after ${config.visionApiTimeoutMs}ms.`
                    : error.message, "Local vision model failed. Fallback to standard 'take_screenshot' and estimate coordinates manually." +
                    (timedOut ? ' (The service may be down — avoid retrying immediately.)' : ''));
            }
        },
    });
}
