// src/autonomy/runtime.perceive.ts
// W8-B2（doctor smell.over-engineering 清偿 · D-F2 千行文件群）：自 runtime.ts
// 低风险分区提取 —— 感知铸造厂（createPerceive + 缺省词级 OCR + 缺省云脑接地
// 工厂）。闭包状态全部以参数织成（无环内共享可变状态），可整体搬迁；逐字节
// 保持判决语义；runtime.ts 以再导出保持导入面不变。
// 本文件两处 W8-B2 终态接线（行为面均为「缺席/关 ⇒ 逐字节旧路径」）：
//   ① makeDefaultGroundVlm 透传 RuntimeDeps.verifyTaskId → groundElements
//      opts.verifyTaskId（复核预算任务作用域化 —— 与跑环边界 reset 同键闭环）；
//   ② 增量账本消费段把 LedgerVerdict 显式投喂 contextManager.recordIncrementalDelta
//      （W8-A5 备好的投喂面 —— 开关关时拒收 = 零行为；开启时省内部账本重复差分）。
import { observationSignal, taskExpired } from '../taskDeadline.js';
import { getSharp } from '../_legacyDeps.js';
import { imageDigest } from '../perceptualHash.js';
import { readTextImage } from '../textReader.js';
import { getGlmClient, isGlmConfigured } from '../vlm/glmClient.js';
import { groundElements } from '../vlm/grounding.js';
import { normalizeGroundingCandidateLabels } from '../vlm/som.js';
import { refineGroundedElementsWithLocal } from '../vlm/arbitration.js';
import { createHash } from 'node:crypto';
import { measureFrame, visualScope } from './visualFreshness.js';
import { composeSnapshot } from './worldSnapshot.js';
import { applyDisabledGeometry, disabledCaption, disabledGeometry } from './disabledControls.js';
import { SceneSemanticsCache } from './sceneSemantics.js';
import { kernelRegistry } from '../kernel/registry.js';
import { contextManager } from '../contextManager.js';
// ΠΑΝ-57（生产 popup 供方）：popupDetector 的纯函数面 —— 几何启发式 + 施密特
// 迟滞滤波器（src 根既有器官，import 零环：popupDetector 不依赖 autonomy）。
import { detectPopupHeuristic, matchPopupKeywords, SchmittPopupFilter } from '../popupDetector.js';
// W4-1（顺带接线）：增量账本消费 —— ScreenStateLedger.ingest → deliverIncremental
import { ScreenStateLedger, incrementalEncodingEnabled } from '../visualDiff.js';
import { deliverIncremental } from '../imageDelivery.js';
import { clamp01 } from './runtime.utils.js';
import { w1HashDistance } from './runtime.verdict.js';
import { inferOcrRoleHints, readTextWithControlRegions } from './ocrLayout.js';
import { assessLocalGroundingSufficiency, mergeUiaAndOcrElements, normalizeUiaPerceptionPayload, scopeOcrWordsToUiaWindow, } from './uiaPerception.js';
import { cropBufferForVlmWindow, mapVlmElementsFromWindow } from './vlmWindowScope.js';
import { runGroundingSpine } from '../vlm/groundingSpine.js';
import { consumePredictiveResidual } from './predictiveResidual.js';
import { parseCandidateAliasGroupsJson } from '../vlm/candidateAlias.js';
import { recordSnapshotEvidence } from './evidenceGraphAdapters.js';
import { captureRuntime, resolveRuntimeSurface, runtimeEvidenceSurface } from './runtime.surface.js';
function shiftLocalElementsToWindow(elements, crop) {
    return elements.map(element => ({
        ...element,
        bbox: {
            x0: element.bbox.x0 - crop.offsetX,
            y0: element.bbox.y0 - crop.offsetY,
            x1: element.bbox.x1 - crop.offsetX,
            y1: element.bbox.y1 - crop.offsetY,
        },
    })).filter(element => [element.bbox.x0, element.bbox.y0, element.bbox.x1, element.bbox.y1].every(Number.isFinite)
        && element.bbox.x1 > element.bbox.x0 && element.bbox.y1 > element.bbox.y0);
}
function shiftPredictiveResidualsToWindow(targets, crop) {
    return targets.map(target => ({
        ...target,
        bbox: {
            x0: target.bbox.x0 - crop.offsetX,
            y0: target.bbox.y0 - crop.offsetY,
            x1: target.bbox.x1 - crop.offsetX,
            y1: target.bbox.y1 - crop.offsetY,
        },
    })).filter(target => [target.bbox.x0, target.bbox.y0, target.bbox.x1, target.bbox.y1].every(Number.isFinite)
        && target.bbox.x1 > target.bbox.x0 && target.bbox.y1 > target.bbox.y0);
}
// Cache model output in the coordinate space seen by the model. Every hit is
// mapped into the *current* desktop and fused with this frame's local evidence.
class GroundingCache {
    entries = new Map();
    read(key, now) {
        const entry = this.entries.get(key);
        if (!entry)
            return null;
        this.entries.delete(key);
        const age = now - entry.at;
        if (!(age >= 0 && age < 30000))
            return null;
        this.entries.set(key, entry); // LRU promotion never renews the TTL
        return entry.elements;
    }
    remember(key, at, elements) {
        if (!elements.length || elements.length > 256)
            return;
        if (this.entries.size >= 4)
            this.entries.delete(this.entries.keys().next().value);
        this.entries.set(key, { at, elements: elements.map(({ id, label, role, bbox, center, confidence, source }) => ({ id, label, role, bbox: { ...bbox }, center: { ...center }, confidence, source })) });
    }
}
// ─── 感知铸造厂 ───
/**
 * 铸造 perceive()：截屏 → (宽高, dhash, OCR 词, VLM 元素可选) → composeSnapshot。
 *
 * 纪元 Η（Η-5）：云脑在场且 dhash 指纹在场时，另经 Φ-6 SceneSemanticsCache 读屏
 * 认场景（dhash+question 组合键、TTL 30s、LRU-16 —— 同屏零重拨），非降级读数的
 * sceneLabel 透传进快照；离线/指纹缺席 ⇒ 零网络零编码，行为与接线前一致。
 *
 * 分工律：capture 失败 ⇒ 原样上抛（闭环记 error 步 —— 感知失败是诚实错误，
 * 不是降级）；dhash/OCR/VLM 接地/场景语义失败 ⇒ 各自降级（快照 degraded 记账），
 * 绝不让次级传感器的故障拖垮主感知。合成后的快照写入 lastSnapshotRef
 * （在场时）供 execute 做变化判决的 before 帧。
 *
 * 复用只针对当前栈内、相同模型输入和相同本地证据的定位结果。
 * 每帧重读 OCR/UIA，窗口裁剪使用相对坐标。快照不携带原图或分块指纹。
 */
export function createPerceive(deps = {}, frameRef, observeControls) {
    const imageSize = deps.imageSize ??
        (async (buf) => {
            const sharp = await getSharp();
            const meta = await sharp(buf).metadata();
            return { width: meta.width ?? 0, height: meta.height ?? 0 };
        });
    const readWords = deps.readWords ?? makeDefaultReadWords(deps.ocrLang, { serverFirst: deps.ocrServerFirst === true });
    const uiaElements = typeof deps.uiaElements === 'function' ? deps.uiaElements : null;
    const defaultGroundVlm = deps.groundVlm === undefined;
    const groundVlm = deps.groundVlm ?? makeDefaultGroundVlm(deps.client, deps.verifyTaskId);
    const now = deps.now ?? (() => Date.now());
    // ΠΑΝ-57（生产 popup 供方）：弹窗注记通道 —— 显式注入端口优先（离线测试生命
    // 线）；缺席且 popupKeywords 词表在场（buildAutonomyStack 以 config.enableOcr
    // 门控铸入，缺省关 ⇒ 缺席 ⇒ 感知行为与接线前逐字节一致）⇒ 缺省供方：
    // popupDetector 几何启发式 + 全帧 OCR 词证（语义通道复用本帧已跑的 OCR 全文
    // —— 零二次 OCR）+ 施密特迟滞滤波（**本感知工厂私有实例** —— 不与
    // take_screenshot 的模块级单例互喂，两条观察流各自记账互不污染）。迟滞 ON ⇒
    // 快照 popups 产注记（策略①弹窗优先律与免看门控的弹窗红线自此在生产可达）。
    const popupNotesPort = typeof deps.popupNotes === 'function'
        ? deps.popupNotes
        : typeof deps.popupKeywords === 'string' && deps.popupKeywords.trim() !== ''
            ? makeDefaultPopupNotes(deps.popupKeywords)
            : null;
    // Scene and grounding caches have independent budgets. Both require the
    // exact scoped image identity before returning any model output.
    const sceneCache = new SceneSemanticsCache({
        ...(deps.client ? { client: deps.client } : {}),
        ...(deps.now ? { now: deps.now } : {}),
    });
    // W4-1（顺带接线）：屏幕状态账本 —— perceive 生命周期内持有（任务级状态机：
    // 关键帧代际 + 累计脏掩码跨帧记账）。prevDhash 是惊异信号的源（与本帧指纹
    // 的汉明距离 —— 与 contextManager 页面级跳变判据同律）。
    const incrementalLedger = new ScreenStateLedger({}, {});
    let prevIncrementalDhash = null;
    const groundingCache = new GroundingCache();
    let prevFoveaState = null;
    let prevFoveaStateKey = null;
    // W4-1：惊异信号（前帧 vs 本帧 dhash 的汉明距离；证据缺席 ⇒ 0 —— 不伪报惊异）
    const surpriseBitsOf = (fingerprint) => {
        if (!prevIncrementalDhash || !fingerprint)
            return 0;
        const d = w1HashDistance(prevIncrementalDhash, fingerprint);
        return d === null ? 0 : d;
    };
    let latest = 0;
    return async () => {
        const ticket = ++latest;
        let scope;
        const current = () => {
            observationSignal()?.throwIfAborted();
            if (taskExpired())
                throw new Error('Perception deadline exceeded');
            if (ticket !== latest)
                throw new Error('Perception superseded by a newer observation');
            if (scope !== undefined && scope !== visualScope(deps, deps.surfaceDirector?.current() ?? null)) {
                throw new Error('visual scope changed during perception');
            }
        };
        current();
        const surface = await resolveRuntimeSurface(deps);
        scope = visualScope(deps, surface);
        current();
        const buf = await captureRuntime(deps, surface); // 失败上抛 —— 闭环收敛为 error 步
        current();
        const hostStructureSurface = surface === null || surface === 'host:0';
        // Size, visual identity and OCR consume the same observation concurrently.
        // Reuse only pure visual derivatives. UIA and OCR remain live sensors.
        const sizePromise = imageSize(buf);
        const uiaResultPromise = uiaElements === null || !hostStructureSurface
            ? Promise.resolve(undefined)
            : sizePromise
                .then(size => { current(); return uiaElements(size); })
                .catch(() => null);
        const [{ width, height }, { hash: fingerprint, frame }, words, uiaResult] = await Promise.all([
            sizePromise,
            measureFrame(deps, buf, scope, frameRef?.current, deps.nativeWatchPoints),
            readWords(buf).catch(() => []),
            uiaResultPromise,
        ]);
        current();
        const uiaPayload = normalizeUiaPerceptionPayload(uiaResult);
        // Freeze the current observation before asynchronous model work. The
        // cache owns model boxes only, never permission to interact with them.
        const obstacles = disabledGeometry(uiaPayload?.disabledControls, width, height);
        const candidateLabels = defaultGroundVlm && uiaPayload
            ? normalizeGroundingCandidateLabels(uiaPayload.elements.map(element => element.label))
            : [];
        const candidateLabelsKey = JSON.stringify(candidateLabels);
        // Window cropping and OCR role inference depend on the same immutable frame
        // but never on each other. Start both before awaiting either one so the
        // perception path pays max(crop, hints), rather than their sum. Each branch
        // keeps its previous failure contract. Crop failures still reject the frame,
        // while OCR role-hint failures degrade to an empty hint list.
        const vlmWindowCropPromise = defaultGroundVlm && uiaPayload?.windowRect
            ? cropBufferForVlmWindow(buf, uiaPayload.windowRect, width, height)
            : Promise.resolve(null);
        const scopedWords = uiaPayload?.windowRect
            ? scopeOcrWordsToUiaWindow(words, uiaPayload.windowRect)
            : { words, filtered: 0 };
        const perceptionWords = scopedWords.words;
        const indexedWords = perceptionWords
            .map((w, index) => ({ w, index }))
            .filter((entry) => !!entry.w && typeof entry.w.label === 'string' && entry.w.label.trim() !== '');
        current();
        const [vlmWindowCrop, hints] = await Promise.all([
            vlmWindowCropPromise,
            inferOcrRoleHints(buf, perceptionWords, width, height).catch(() => []),
        ]);
        current();
        const vlmWindowScopeUnavailable = defaultGroundVlm && uiaPayload?.windowRect != null && vlmWindowCrop === null;
        if (!defaultGroundVlm || vlmWindowScopeUnavailable
            || kernelRegistry.getOrDefault('grounding.activePerception', 0) <= 0.5
            || kernelRegistry.getOrDefault('grounding.foveaFocus', 0) <= 0.5
            || kernelRegistry.getOrDefault('grounding.foveaFocusCrossFrame', 0) <= 0.5) {
            prevFoveaState = null;
            prevFoveaStateKey = null;
        }
        const vlmImage = vlmWindowCrop?.buffer ?? buf;
        const predictiveResidualTargets = consumePredictiveResidual(deps.predictiveResidualState, fingerprint, width, height);
        const scopedPredictiveResiduals = vlmWindowCrop
            ? shiftPredictiveResidualsToWindow(predictiveResidualTargets, vlmWindowCrop)
            : predictiveResidualTargets;
        // Expanding a word to its enclosing control must not move a disabled
        // caption onto an otherwise clear centre. Preserve its original word box.
        const roleHints = obstacles.length ? hints.filter(hint => !hint.wordIndexes.some(i => disabledCaption(obstacles, perceptionWords[i]?.bbox))) : hints;
        current();
        const hintedIndexes = new Set();
        const hintByFirstIndex = new Map();
        for (const hint of roleHints) {
            const indexes = hint.wordIndexes.filter(i => Number.isInteger(i) && i >= 0 && i < perceptionWords.length);
            for (const index of indexes)
                hintedIndexes.add(index);
            if (indexes.length > 0 && !hintByFirstIndex.has(indexes[0]))
                hintByFirstIndex.set(indexes[0], hint);
        }
        const localElements = [];
        for (const { w, index } of indexedWords) {
            const hint = hintByFirstIndex.get(index);
            if (hint) {
                localElements.push({ label: hint.label, bbox: hint.bbox, confidence: hint.confidence, role: hint.role, source: 'ocr' });
                continue;
            }
            if (hintedIndexes.has(index))
                continue;
            localElements.push({
                label: w.label,
                bbox: w.bbox && typeof w.bbox === 'object'
                    ? {
                        x0: typeof w.bbox.x0 === 'number' && Number.isFinite(w.bbox.x0) ? w.bbox.x0 : 0,
                        y0: typeof w.bbox.y0 === 'number' && Number.isFinite(w.bbox.y0) ? w.bbox.y0 : 0,
                        x1: typeof w.bbox.x1 === 'number' && Number.isFinite(w.bbox.x1) ? w.bbox.x1 : 0,
                        y1: typeof w.bbox.y1 === 'number' && Number.isFinite(w.bbox.y1) ? w.bbox.y1 : 0,
                    }
                    : { x0: 0, y0: 0, x1: 0, y1: 0 },
                confidence: clamp01(w.confidence),
                source: 'ocr',
            });
        }
        const combined = uiaPayload
            ? mergeUiaAndOcrElements(uiaPayload.elements.map(({ controlToken: _, ...element }) => element), localElements, obstacles)
            : localElements;
        const readableOnly = [];
        const mergedLocalElements = obstacles.length ? combined.filter(word => {
            if (word.source !== 'ocr' || !disabledCaption(obstacles, word.bbox))
                return true;
            readableOnly.push(word);
            return false;
        }) : combined;
        const perceptionNotes = roleHints.length > 0 ? ['ocr-role-inferred'] : [];
        if (vlmWindowCrop)
            perceptionNotes.push('vlm-window-scoped');
        else if (vlmWindowScopeUnavailable)
            perceptionNotes.push('vlm-window-scope-unavailable');
        if (!vlmWindowScopeUnavailable && candidateLabels.length > 0) {
            perceptionNotes.push(`vlm-candidate-labels:${candidateLabels.length}`);
        }
        if (uiaResult === null || (uiaResult !== undefined && uiaPayload === null)) {
            perceptionNotes.push('uia-degraded');
        }
        else if (uiaPayload) {
            const structuredUia = uiaResult !== null && !Array.isArray(uiaResult);
            if (structuredUia && uiaPayload.windowRect === null) {
                perceptionNotes.push('uia-window-rect-unavailable');
            }
            if (scopedWords.filtered > 0)
                perceptionNotes.push('ocr-window-scoped');
            if (uiaPayload.elements.length > 0)
                perceptionNotes.push('uia-perceived');
        }
        const ocrText = perceptionWords.map(w => (typeof w.label === 'string' ? w.label : '')).filter(Boolean).join(' ');
        // ΠΑΝ-57（生产 popup 供方）：弹窗注记生产 —— 通道在场才跑（缺席 ⇒ 本段
        // 整跳过，感知行为与接线前逐字节一致）；供方任何故障 ⇒ null 降级（弹窗是
        // 感知增益不是依赖，绝不拖垮主感知 —— 次级传感器纪律）。
        // Popup geometry and scene semantics are independent secondary sensors over
        // the same frozen frame. Start both before awaiting either one so a slow
        // popup detector cannot serialize a VLM read. Their results are still
        // joined before composing the grounding cache key, so cache identity and
        // safety decisions remain exactly the same.
        const popupNotesPromise = popupNotesPort === null
            ? Promise.resolve(null)
            : (async () => {
                try {
                    const notes = await popupNotesPort(buf, ocrText);
                    return Array.isArray(notes)
                        ? notes.filter((n) => typeof n === 'string' && n !== '')
                        : null;
                }
                catch {
                    return null; // 供方故障吞掉 —— 诚实缺席
                }
            })();
        // Include the exact view in the scene key too. A small changed label can
        // leave every bit of a full-screen dHash unchanged.
        // measureFrame already produced the exact-frame digest for the common
        // full-screen path. Reuse it when composing the scene key so visual
        // dispatch does not hash the same PNG twice. A window crop has a distinct
        // coordinate space and therefore keeps its own digest.
        const viewDigest = vlmWindowCrop ? imageDigest(vlmImage) : frame?.digest ?? imageDigest(buf);
        const viewKey = JSON.stringify([scope, width, height, vlmWindowCrop?.width, vlmWindowCrop?.height,
            viewDigest]);
        const scenePromise = !deps.localIconPerception
            && !vlmWindowScopeUnavailable
            && typeof fingerprint === 'string'
            && fingerprint.trim() !== ''
            ? (async () => {
                try {
                    const scene = await sceneCache.read(vlmImage, fingerprint, undefined, viewKey);
                    return scene && scene.degraded === false && scene.reading
                        && typeof scene.reading.sceneLabel === 'string'
                        ? scene.reading.sceneLabel
                        : '';
                }
                catch {
                    return ''; // 场景语义是次级传感器 —— 失败绝不拖垮主感知
                }
            })()
            : Promise.resolve('');
        const [popupNotes, sceneLabel] = await Promise.all([popupNotesPromise, scenePromise]);
        current();
        // Never reuse a failed crop, missing observation or a prediction-driven
        // request. A crop can move without changing its content. Store the model's
        // local coordinates and include local geometry in the same coordinate space.
        const canReuse = !vlmWindowScopeUnavailable && uiaResult !== null && !!fingerprint
            && /^[a-f0-9]+$/i.test(fingerprint) && scopedPredictiveResiduals.length === 0;
        const cacheKey = canReuse ? createHash('sha256').update(JSON.stringify([
            viewKey, vlmWindowCrop ? null : fingerprint, candidateLabels, deps.vlmCandidateAliases,
            vlmWindowCrop ? shiftLocalElementsToWindow(mergedLocalElements, vlmWindowCrop) : mergedLocalElements,
            popupNotes, perceptionNotes, ocrText,
            Object.entries(kernelRegistry.snapshot()).filter(([k]) => k.startsWith('grounding.')),
        ])).digest('hex') : null;
        const composeBase = {
            image: buf,
            width,
            height,
            dhash: fingerprint,
            localElements: mergedLocalElements,
            ocrText,
            // ΠΑΝ-57：弹窗注记入快照（迟到于 0 步的弹窗在场证据 —— 策略①级与免看
            // 门控红线的生产供血；缺席 ⇒ 键不入场，composeSnapshot 行为同旧律）
            ...(popupNotes !== null && popupNotes.length > 0 ? { popupNotes } : {}),
            ...(sceneLabel !== '' ? { sceneLabel } : {}),
            notes: perceptionNotes,
            now: now(),
        };
        let snap = null;
        const cached = cacheKey && groundingCache.read(cacheKey, composeBase.now);
        if (cached) {
            snap = composeSnapshot({
                ...composeBase,
                vlmElements: vlmWindowCrop ? mapVlmElementsFromWindow(cached, vlmWindowCrop) : cached,
                notes: [...perceptionNotes, 'vlm-reused-unchanged'],
            });
        }
        if (snap === null) {
            let vlmElements = [];
            const groundingNotes = [];
            if (deps.localIconPerception) {
                groundingNotes.push('local-icon-perception');
            }
            else if (!vlmWindowScopeUnavailable) {
                // Raw OCR word boxes are often tighter than the visible control. Only
                // structured local evidence may refine VLM unless the exact-label OCR
                // anchor refinement capability is explicitly enabled.
                const ocrAnchorRefinement = kernelRegistry.getOrDefault('grounding.ocrAnchorRefinement', 0) > 0.5;
                const structuredLocal = mergedLocalElements.filter(element => (typeof element.role === 'string' && element.role !== '')
                    || (ocrAnchorRefinement && element.source === 'ocr'));
                const localGroundingSufficiency = kernelRegistry.getOrDefault('grounding.localGroundingSufficiency', 0) > 0.5;
                const localGroundingReport = localGroundingSufficiency && defaultGroundVlm
                    && uiaPayload?.windowRect != null && vlmWindowCrop !== null
                    ? assessLocalGroundingSufficiency({
                        candidateLabels,
                        localElements: uiaPayload.elements,
                        width,
                        height,
                    })
                    : null;
                if (localGroundingReport) {
                    groundingNotes.push(`vlm-local-grounding-sufficiency:${localGroundingReport.candidateLabelCount}/${localGroundingReport.uniqueLocalLabelCount}/${localGroundingReport.coveredLocalLabelCount}/${localGroundingReport.sufficient ? 1 : 0}`);
                    if (localGroundingReport.sufficient)
                        groundingNotes.push('vlm-local-grounding-skip:1');
                }
                if (defaultGroundVlm && localGroundingReport?.sufficient !== true) {
                    const activePerception = kernelRegistry.getOrDefault('grounding.activePerception', 0) > 0.5;
                    const maxPasses = activePerception
                        ? kernelRegistry.getOrDefault('grounding.activeMaxPasses', 2)
                        : 1;
                    const activeRoiPlanner = activePerception
                        && kernelRegistry.getOrDefault('grounding.activeRoiPlanner', 0) > 0.5;
                    const foveaFocus = activePerception
                        && kernelRegistry.getOrDefault('grounding.foveaFocus', 0) > 0.5;
                    const foveaCrossFrame = foveaFocus
                        && kernelRegistry.getOrDefault('grounding.foveaFocusCrossFrame', 0) > 0.5;
                    const foveaStateKey = foveaCrossFrame
                        ? JSON.stringify({
                            candidateLabelsKey, scope,
                            width: vlmWindowCrop?.width ?? width,
                            height: vlmWindowCrop?.height ?? height,
                            crop: vlmWindowCrop
                                ? { offsetX: vlmWindowCrop.offsetX, offsetY: vlmWindowCrop.offsetY }
                                : null,
                            windowId: deps.activeTargetWindowId?.() ?? deps.targetWindowId ?? '',
                        })
                        : null;
                    const priorFoveaState = foveaCrossFrame && prevFoveaStateKey === foveaStateKey
                        ? prevFoveaState
                        : null;
                    if (!foveaCrossFrame) {
                        prevFoveaState = null;
                        prevFoveaStateKey = null;
                    }
                    const conservativeActiveMerge = activePerception
                        && kernelRegistry.getOrDefault('grounding.conservativeActiveMerge', 0) > 0.5;
                    const candidateScoped = kernelRegistry.getOrDefault('grounding.candidateScoped', 0) > 0.5;
                    let candidateAliases;
                    if (candidateScoped && typeof deps.vlmCandidateAliases === 'string' && deps.vlmCandidateAliases.trim() !== '') {
                        const parsed = parseCandidateAliasGroupsJson(deps.vlmCandidateAliases);
                        if (parsed.ok)
                            candidateAliases = parsed.groups;
                        else
                            groundingNotes.push('vlm-candidate-alias-invalid');
                    }
                    const localRefinementSufficiency = activePerception
                        && kernelRegistry.getOrDefault('grounding.localRefinementSufficiency', 0) > 0.5;
                    const candidateAliasDuplicateConsolidation = candidateScoped
                        && candidateAliases !== undefined
                        && kernelRegistry.getOrDefault('grounding.candidateAliasDuplicateConsolidation', 0) > 0.5;
                    const verifyClient = kernelRegistry.getOrDefault('grounding.verifyZoom', 1) > 0.5
                        ? deps.client ?? getGlmClient()
                        : undefined;
                    current();
                    const spine = await runGroundingSpine({
                        image: vlmImage,
                        // The per-stack cache already includes window, surface and UIA
                        // evidence. Do not let a process-wide hit bypass that boundary.
                        bypassModelCache: true,
                        width: vlmWindowCrop?.width ?? width,
                        height: vlmWindowCrop?.height ?? height,
                        candidateLabels,
                        localElements: vlmWindowCrop
                            ? shiftLocalElementsToWindow(structuredLocal, vlmWindowCrop)
                            : structuredLocal,
                        ...(deps.client ? { client: deps.client } : {}),
                        ...(verifyClient ? { verifyClient } : {}),
                        ...(deps.verifyTaskId ? { verifyTaskId: deps.verifyTaskId } : {}),
                        // Historical runtime grounding omitted width/height, so the VLM saw
                        // encoded dimensions and the production backmap restored source pixels.
                        declareSize: false,
                        activePerception,
                        maxPasses,
                        activeRoiPlanner,
                        foveaFocus,
                        ...(foveaCrossFrame ? { foveaCrossFrame: true } : {}),
                        ...(priorFoveaState ? {
                            foveaState: priorFoveaState,
                            foveaCenter: {
                                x: Math.max(0, Math.min(1, priorFoveaState.plan.center.x / (vlmWindowCrop?.width ?? width))),
                                y: Math.max(0, Math.min(1, priorFoveaState.plan.center.y / (vlmWindowCrop?.height ?? height))),
                            },
                        } : {}),
                        conservativeActiveMerge,
                        candidateScoped,
                        ...(candidateAliases !== undefined ? { candidateAliases } : {}),
                        candidateAliasDuplicateConsolidation,
                        localRefinementSufficiency,
                        ocrAnchorRefinement,
                        ...(activeRoiPlanner && scopedPredictiveResiduals.length > 0
                            ? { activeRoiResidualTargets: scopedPredictiveResiduals }
                            : {}),
                    }).catch(() => null);
                    current();
                    if (spine?.ok) {
                        if (foveaCrossFrame) {
                            if (spine.foveaState) {
                                prevFoveaState = spine.foveaState;
                                prevFoveaStateKey = foveaStateKey;
                            }
                            else {
                                prevFoveaState = null;
                                prevFoveaStateKey = null;
                            }
                        }
                        vlmElements = spine.elements;
                        if ((spine.localRefine?.refined ?? 0) > 0) {
                            groundingNotes.push(`vlm-local-refined:${spine.localRefine.refined}`);
                        }
                        if (spine.candidateFilter) {
                            groundingNotes.push(`vlm-candidate-scope:${spine.candidateFilter.candidateLabelCount}/${spine.candidateFilter.inputCount}/${spine.candidateFilter.outputCount}/${spine.candidateFilter.removedCount}`);
                        }
                        if (spine.candidateAlias) {
                            const report = spine.candidateAlias;
                            groundingNotes.push(`vlm-candidate-alias:${report.groupCount}/${report.aliasCount}/${report.resolvedCandidateCount}/${report.ambiguousCandidateCount}/${report.applied ? 1 : 0}`);
                        }
                        if (spine.localRefine?.duplicateGroups !== undefined) {
                            const report = spine.localRefine;
                            groundingNotes.push(`vlm-candidate-alias-consolidated:${report.duplicateGroups}/${report.consolidatedGroups ?? 0}/${report.consolidatedElements ?? 0}/${report.ambiguousDuplicateGroups ?? 0}`);
                        }
                        if (spine.localSufficiency) {
                            const report = spine.localSufficiency;
                            groundingNotes.push(`vlm-local-sufficiency:${report.candidateLabelCount}/${report.uniqueVlmLabelCount}/${report.uniqueLocalLabelCount}/${report.sufficient ? 1 : 0}/${report.skippedPasses}`);
                        }
                        if (activePerception || candidateScoped)
                            groundingNotes.push(...spine.notes);
                    }
                    else if (foveaCrossFrame) {
                        prevFoveaState = null;
                        prevFoveaStateKey = null;
                    }
                }
                else if (!defaultGroundVlm) {
                    current();
                    const grounded = await groundVlm(vlmImage).catch(() => []); // 注入式接地保持旧调用面
                    const refinement = refineGroundedElementsWithLocal(grounded, structuredLocal);
                    vlmElements = refinement.elements;
                    if (refinement.report.refined > 0) {
                        groundingNotes.push(`vlm-local-refined:${refinement.report.refined}`);
                    }
                }
            }
            current();
            if (cacheKey)
                groundingCache.remember(cacheKey, composeBase.now, vlmElements);
            snap = composeSnapshot({
                ...composeBase,
                localElements: vlmElements.length ? mergedLocalElements : combined,
                vlmElements: vlmWindowCrop ? mapVlmElementsFromWindow(vlmElements, vlmWindowCrop) : vlmElements,
                notes: [...perceptionNotes, ...groundingNotes],
            });
        }
        if (uiaResult === null && !snap.degraded.includes('uia'))
            snap.degraded.push('uia');
        // W4-1（顺带接线 · 增量账本消费）：总闸 incrementalEncodingEnabled() 缺省关
        // ⇒ 本段整跳过，感知行为与接线前逐字节一致（零回归）。开 ⇒ 每帧入账
        // （惊异 = 前帧与本帧 dhash 的汉明距离）→ deliverIncremental 出投递产物；
        // 账本/投递/观察面任一失败 ⇒ 旁路吞掉（增量是增益不是依赖，绝不带崩感知）。
        if (incrementalEncodingEnabled()) {
            try {
                const verdict = await incrementalLedger.ingest(buf, {
                    surpriseBits: surpriseBitsOf(fingerprint),
                });
                let delivery = null;
                try {
                    delivery = await deliverIncremental(verdict, buf); // 附件服务缺席 ⇒ null（诚实降级）
                }
                catch {
                    delivery = null;
                }
                current();
                if (deps.incrementalObserver)
                    deps.incrementalObserver.current = { verdict, delivery };
                // W8-B2（D-C3 显式投喂终态接线）：把账本判决直喂 contextManager ——
                // W8-A5 备好的显式投喂面（recordIncrementalDelta）。三重零行为闸：
                //   · contextManager 增量开关关（缺省）⇒ 拒收 false = 零行为；
                //   · 开 ⇒ 下次 addScreenshot 优先消费显式判决（省内部账本对本帧的
                //     重复差分 —— 调用方已有判决时不必再算一遍）；
                //   · 投喂绝不抛（内部防御式）；外层旁路义务已兜，此处再守一层。
                try {
                    contextManager.recordIncrementalDelta({
                        ...verdict,
                        ...(width >= 1 && height >= 1 ? { sourceWidth: width, sourceHeight: height } : {}),
                    });
                }
                catch { /* 投喂是增益不是依赖 */ }
            }
            catch { /* 旁路义务：账本/投递失败绝不拖垮主感知 */ }
        }
        current();
        prevIncrementalDhash = typeof fingerprint === 'string' && fingerprint !== '' ? fingerprint : prevIncrementalDhash;
        // Restore readable words withheld from VLM fusion. The local-only path
        // already has them in OCR order. Apply the same veto on cache hits.
        if (readableOnly.length && snap.elements.some(element => element.source !== 'local')) {
            const readable = composeSnapshot({ width, height, localElements: readableOnly });
            for (const element of readable.elements)
                snap.elements.push(element);
        }
        applyDisabledGeometry(snap, obstacles);
        observeControls?.(snap, uiaPayload);
        if (frameRef && frame)
            frameRef.current = frame;
        if (deps.lastSnapshotRef)
            deps.lastSnapshotRef.current = snap;
        if (deps.evidenceGraph) {
            try {
                recordSnapshotEvidence(deps.evidenceGraph, snap, {
                    sessionId: deps.pilotId ?? '_anon',
                    surface: runtimeEvidenceSurface(deps),
                    at: snap.takenAt,
                });
            }
            catch { /* evidence graph is an observation sidecar; never block perception */ }
        }
        return snap;
    };
}
export function makeDefaultReadWords(lang, opts) {
    const langUse = typeof lang === 'string' && lang.trim() !== '' ? lang : 'eng';
    return async (buf) => {
        const image = Buffer.from(buf);
        const sharp = await getSharp();
        const { width: W, height: H } = await sharp(image).metadata();
        if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1)
            return [];
        const result = opts?.serverFirst === true
            ? await readTextImage(image, langUse, observationSignal())
            : await readTextWithControlRegions(image, langUse, observationSignal());
        return result.words.filter(w => {
            const b = w.bbox_normalized;
            return typeof w.text === 'string' && w.text.trim() !== '' && w.confidenceAssumed !== true
                && typeof w.confidence === 'number' && Number.isFinite(w.confidence)
                && w.confidence >= 0 && w.confidence <= 100
                && b && [b.x0, b.y0, b.x1, b.y1].every(v => typeof v === 'number' && Number.isFinite(v))
                && b.x0 >= 0 && b.y0 >= 0 && b.x1 <= 1 && b.y1 <= 1 && b.x1 > b.x0 && b.y1 > b.y0;
        }).map(w => ({
            label: w.text,
            bbox: {
                x0: Math.round(w.bbox_normalized.x0 * W),
                y0: Math.round(w.bbox_normalized.y0 * H),
                x1: Math.round(w.bbox_normalized.x1 * W),
                y1: Math.round(w.bbox_normalized.y1 * H),
            },
            confidence: w.confidence / 100,
            ...(w.control_bbox_normalized ? {
                controlBbox: {
                    x0: Math.round(w.control_bbox_normalized.x0 * W),
                    y0: Math.round(w.control_bbox_normalized.y0 * H),
                    x1: Math.round(w.control_bbox_normalized.x1 * W),
                    y1: Math.round(w.control_bbox_normalized.y1 * H),
                },
            } : {}),
        }));
    };
}
// Reuse the supplied OCR; keep the filter private to this perception stream.
export function makeDefaultPopupNotes(keywordsCsv) {
    const keywords = (typeof keywordsCsv === 'string' ? keywordsCsv : '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(s => s !== '');
    const filter = new SchmittPopupFilter();
    return async (buf, ocrText) => {
        try {
            const geometric = await detectPopupHeuristic(null, buf && buf.length > 0 ? buf : null);
            const matched = matchPopupKeywords(ocrText, keywords);
            const semantic = matched === null ? null : matched.length > 0;
            const { belief, active } = filter.update({ geometric, semantic });
            if (!active)
                return null;
            const via = matched !== null && matched.length > 0
                ? `语义词证 ${matched.join('/')}`
                : geometric
                    ? '几何证据'
                    : '迟滞保持（前帧证据在带内）';
            return [`弹窗在场（${via}，belief ${belief}）`];
        }
        catch {
            return null; // 供方故障 ⇒ 诚实缺席（弹窗是感知增益不是依赖）
        }
    };
}
/**
 * 缺省云脑接地：注入 client 优先；否则 isGlmConfigured() 时 groundElements，否则零网络 []。
 * W8-B2：verifyTaskId（RuntimeDeps.verifyTaskId）透传 groundElements —— 复核
 * 预算按任务作用域键记账（跑环任务 `pilot:<token>` 与 runPilotLoop 起点的
 * resetVerifyGateBudget 同键闭环）；缺席/空串 ⇒ 不传键 ⇒ 共用模块缺省账本
 * （历史行为，逐字节一致）。
 */
export function makeDefaultGroundVlm(client, verifyTaskId) {
    return async (buf, question, candidateLabels) => {
        if (!client && !isGlmConfigured())
            return []; // 未配置 ⇒ 零网络降级
        const result = await groundElements(buf, {
            ...(client ? { client } : {}),
            ...(typeof verifyTaskId === 'string' && verifyTaskId.trim() !== '' ? { verifyTaskId } : {}),
            ...(typeof question === 'string' && question.trim() !== '' ? { question } : {}),
            ...(Array.isArray(candidateLabels) && candidateLabels.length > 0 ? { candidateLabels } : {}),
            // W2-0（C 接线）：Zoom 复核端口（W1-8 P3）—— grounding.verifyZoom 内核键
            //（宿主 index.ts 以 config.vlmZoomVerify 铸入，缺省 1=开）控制；端口取注入
            // client 或已配置单例（同一颗脑自任第二意见 —— 复核流量仍走独立预算闸，
            // grounding.verifyBudget 任务级 8 次封顶）。关 ⇒ 端口缺席，触发事件以
            // port-absent 诚实放行原值。
            ...(kernelRegistry.getOrDefault('grounding.verifyZoom', 1) > 0.5
                ? { verifyClient: client ?? getGlmClient() }
                : {}),
        });
        return result.ok ? result.elements : [];
    };
}
