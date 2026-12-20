// src/textReader.ts
// 第四轮创新之二：文字感知层（本地 OCR）。
// 纯视觉架构的最后一道认知缺口：模型「看得见」却难以百分百确认文字内容。
// OCR 补上语义闭环的三块拼图：
//   1. find_text：文字 → 精确坐标（带文字标签的元素不再靠坐标估算）
//   2. read_text：区域文字读取（用文本替代截图，Token 数量级下降）
//   3. semanticConfirm：动作后自动核对「预期文字是否出现」
//
// 双路径（本轮接线）：D-5 服务端 L2 OCR（RapidOCR，getUiTree）优先；
// tesseract.js（懒动态导入）保留为 legacy 路径。enableOcr 语义不变。
// 纪元 Ω（云脑皮层接线）：semanticConfirm 增第三路径 —— 本地双路径皆败且
// vlmAssistOcr 开启且 GLM 可用时，readTextViaVlm 云脑兜底读屏（config 经
// setSemanticVlmOptions 模块级注入 —— 本文件无 Config 通道，最小侵入方案）。
// 融合：判决线保持本地进化纪元 ocrFuzzyIncludes（epochR 源钉），远端 Ω 注释保留。
import { createHash } from 'node:crypto';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { OCR_IMAGE_MAX_BYTES, OCR_IMAGE_MAX_PIXELS, OCR_IMAGE_MAX_SIDE } from './physicalExecution/contracts.js';
import { ocrFuzzyIncludes } from './fuzzy.js';
import { getSharp, getTesseract, } from './_legacyDeps.js';
import { documentMode, documentInk, reconcileFields } from './autonomy/documentFields.js';
import { parsePointer, resolvePointer } from './autonomy/textPointer.js';
import { opticalSpan } from './autonomy/opticalSpan.js';
import { parseSpanGoal } from './autonomy/textSpan.js';
import * as backend from './physicalBackend.js';
import { kernelRegistry } from './kernel/registry.js';
import { captureTaskExpiry, observationSignal } from './taskDeadline.js';
// Tesseract has no per-job cancellation after recognize(). Keep the backlog
// here so an expired frame can leave the queue before entering the worker.
// Only concurrent reads of identical, privately owned bytes share raw output.
// Each caller still projects its own words and coordinates. No result cache.
class RecognitionQueue {
    jobs = new Map();
    running = false;
    disposed = false;
    ready;
    constructor(ready) { this.ready = ready; }
    recognize(image, signal) {
        signal?.throwIfAborted();
        if (this.disposed)
            throw new Error('OCR worker disposed');
        const key = createHash('sha256').update(image).digest('hex');
        const job = this.jobs.get(key) ?? { image, readers: new Set() };
        if (!job.image.equals(image))
            throw new Error('OCR image digest mismatch');
        this.jobs.set(key, job);
        return new Promise((resolve, reject) => {
            const done = () => {
                signal?.removeEventListener('abort', abort);
                job.readers.delete(reader);
                if (!job.readers.size && this.jobs.get(key) === job)
                    this.jobs.delete(key);
            };
            const expiry = captureTaskExpiry('ocr');
            const reader = {
                check() {
                    try {
                        const error = expiry?.();
                        if (!error)
                            return true;
                        reader.reject(error);
                    }
                    catch (error) {
                        reader.reject(error);
                    }
                    return false;
                },
                resolve(value) { if (reader.check()) {
                    done();
                    resolve(value);
                } },
                reject(error) { done(); reject(error); },
            };
            const abort = () => reader.reject(signal?.reason);
            job.readers.add(reader);
            signal?.addEventListener('abort', abort, { once: true });
            if (!this.running)
                void this.drain();
        });
    }
    async drain() {
        this.running = true;
        try {
            const worker = await this.ready;
            // Map iteration follows arrival order and skips withdrawn entries.
            // An abandoned in-flight job stays exclusive until Tesseract settles.
            for (const job of this.jobs.values()) {
                try {
                    // Logical time can advance before abort timers are delivered.
                    for (const reader of job.readers)
                        reader.check();
                    if (!job.readers.size)
                        continue;
                    const result = await worker.recognize(job.image, {}, { blocks: true });
                    for (const reader of job.readers)
                        reader.resolve(result);
                }
                catch (error) {
                    for (const reader of job.readers)
                        reader.reject(error);
                }
            }
        }
        catch (error) {
            this.rejectAll(error);
        }
        finally {
            this.running = false;
        }
    }
    rejectAll(error) {
        for (const job of this.jobs.values()) {
            for (const reader of job.readers)
                reader.reject(error);
        }
    }
    async dispose() {
        // Explicit plugin shutdown is the only operation allowed to terminate a
        // worker. A native termination need not settle outstanding promises.
        this.disposed = true;
        this.rejectAll(new Error('OCR worker disposed'));
        try {
            await (await this.ready).terminate();
        }
        catch { /* already dead */ }
    }
}
const workers = new Map();
/** Control-region OCR batches keep montage memory bounded without dropping regions. */
const CONTROL_REGION_BATCH = 32;
const CONTROL_REGION_PADDING = 20;
const CONTROL_REGION_SCALE = 2;
const CONTROL_REGION_INSET = 3;
const CONTROL_REGION_MAX_SIDE = 8192;
const CONTROL_REGION_MAX_PIXELS = 16000000;
/** 测试钩子：替换 worker 铸造（离线注入假 worker —— 绝不联网/下语言包）；
 *  null 还原生产路径。命名对齐 _setServerOcrFailedAt_forTest 的 _forTest 约定。 */
let workerFactory_forTest = null;
export function _setWorkerFactory_forTest(factory) {
    workerFactory_forTest = typeof factory === 'function' ? factory : null;
}
// Label checks may only use installed packs. An explicit local path prevents
// a cache miss from downloading a language. Keep this worker out of the default pool keys.
async function offlineWorker(lang, dir) {
    if (!/^[a-z][a-z0-9_]{1,20}(?:\+[a-z][a-z0-9_]{1,20}){0,3}$/.test(lang))
        throw Error('Invalid OCR language');
    await Promise.all(lang.split('+').map(code => access(resolve(dir, code + '.traineddata'))));
    const tess = await getTesseract();
    // Some worker initialization failures reach only the error handler.
    return new Promise((resolveWorker, reject) => {
        tess.createWorker(lang, 1, { langPath: dir, gzip: false, cacheMethod: 'none', errorHandler: reject })
            .then(resolveWorker, reject);
    });
}
function getWorker(lang, psm, localOnly = false) {
    const dir = localOnly ? resolve('.') : '';
    const key = JSON.stringify([dir, lang, psm]);
    let queue = workers.get(key);
    if (!queue) {
        let ready = workerFactory_forTest
            ? workerFactory_forTest(lang)
            : localOnly ? offlineWorker(lang, dir) : getTesseract().then(tess => tess.createWorker(lang));
        if (psm !== undefined) {
            ready = ready.then(async (worker) => {
                try {
                    await worker.setParameters?.({ tessedit_pageseg_mode: psm });
                    return worker;
                }
                catch (error) {
                    try {
                        await worker.terminate();
                    }
                    catch { /* keep the initialization error */ }
                    throw error;
                }
            });
        }
        queue = new RecognitionQueue(ready);
        workers.set(key, queue);
        ready.catch(() => {
            if (workers.get(key) === queue)
                workers.delete(key);
        });
    }
    return queue;
}
// Only this caller stops waiting. The pool owns initialization and the worker,
// which may be serving another request. Keep a rejection handler on late work.
function ocrSignal(signal) {
    const task = observationSignal();
    return task && signal && task !== signal ? AbortSignal.any([task, signal]) : signal ?? task;
}
function waitForOcr(signal, start) {
    if (!signal)
        return start();
    signal.throwIfAborted();
    let abort;
    const pending = new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        start().then(resolve, reject);
    });
    return pending.finally(() => signal.removeEventListener('abort', abort));
}
export async function locateTextPointer(goal, lang) {
    return (await locateTextPointers([goal], lang))?.[0] ?? null;
}
// A frame and all derived text live only for this call. Validate every
// instruction before capture. A missing match keeps its own output slot.
export async function locateTextPointers(goals, lang) {
    if (!Array.isArray(goals) || !goals.length || goals.length > 8)
        return null;
    const queries = [];
    for (const goal of goals) {
        const query = parsePointer(goal);
        if (!query)
            return null;
        queries.push(query);
    }
    const sharp = await getSharp();
    const frame = await backend.captureCleanPng(undefined);
    const { width, height } = await sharp(frame).metadata();
    if (!width || !height || width * height > 16000000)
        return null;
    const hasFields = queries.some(q => q.field);
    const hasText = queries.some(q => !q.field);
    const side = Math.max(width, height);
    if (hasFields && side > 8192)
        return null;
    const results = queries.map(() => null);
    const language = resolveOcrLang(lang);
    const recognize = async (input, mode) => {
        const signal = observationSignal();
        signal?.throwIfAborted();
        const { data } = await getWorker(language, mode).recognize(input, signal);
        return data.blocks ?? [];
    };
    let compare = false;
    if (hasFields) {
        const rgb = await sharp(frame).removeAlpha().raw().toBuffer();
        const plan = documentMode(rgb, width, height);
        if (!plan)
            return null;
        const w = width * plan.scale, h = height * plan.scale;
        let input = frame;
        if (plan.ink) {
            const ink = documentInk(rgb, width, height);
            if (!ink)
                return null;
            input = await sharp(ink, { raw: { width, height, channels: 1 } }).resize(w, h).blur(1.1).png().toBuffer();
        }
        const blocks = await recognize(input, plan.mode);
        for (const [i, query] of queries.entries()) {
            if (query.field)
                results[i] = resolvePointer(query, blocks, w, h, undefined, plan.ink);
        }
        compare = !plan.ink && width * height <= 4000000 && side <= 4096;
    }
    // One sparse pass serves both glyphs and the alternate field reading.
    if (hasText || compare) {
        const scale = width * height <= 4000000 ? 2 : 1;
        const w = width * scale, h = height * scale;
        const image = sharp(frame).resize(w, h);
        const input = scale === 1 ? frame : await image.clone().png().toBuffer();
        const blocks = await recognize(input, '11');
        const pixels = hasText ? await image.removeAlpha().raw().toBuffer() : undefined;
        for (const [i, query] of queries.entries()) {
            if (!query.field) {
                results[i] = resolvePointer(query, blocks, w, h, pixels);
            }
            else if (compare) {
                const first = results[i], second = resolvePointer(query, blocks, w, h);
                results[i] = reconcileFields(first && 'box' in first ? first : null, second && 'box' in second ? second : null);
            }
        }
    }
    return results;
}
export async function locateTextSelection(goal, lang) {
    const parsed = parseSpanGoal(goal, true);
    if (!parsed)
        return null;
    const sharp = await getSharp();
    const frame = await backend.captureCleanPng(undefined);
    const { width, height } = await sharp(frame).metadata();
    if (!width || !height || width * height > 16000000)
        return null;
    const signal = observationSignal();
    signal?.throwIfAborted();
    const { data } = await getWorker(resolveOcrLang(lang), '3').recognize(frame, signal);
    const pixels = ['style', 'inside', 'titlePart'].includes(parsed.highlight.kind) ? await sharp(frame).removeAlpha().raw().toBuffer() : undefined;
    const span = opticalSpan(parsed.highlight, data.blocks ?? [], width, height, pixels);
    return span ? { start: span.start, end: span.end } : null;
}
/** 生命周期清理：插件卸载时终止全部 OCR worker（DSH 注册即效果模型的良好公民）。
 *  ΝΩ-24：终止是池级清算（逐 lang terminate），不再由语言切换代行。 */
export async function disposeOcr() {
    const all = [...workers.values()];
    workers.clear();
    await Promise.all(all.map(queue => queue.dispose()));
}
const normalize = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
// ─── M1 战役（感-3）中文化三件套的本地单源 ───
/**
 * 感-3③：OCR 语言解析。'auto'（新出册缺省）按运行环境 locale 推断 ——
 * 中文系统 → 'chi_sim+eng' 双语包（中文主场 + 拉丁字符兜底），其余 → 'eng'。
 * 显式配置（'eng' / 'chi_sim+eng' / …）逐字尊重 —— 零回归律：改的只是
 * 「未配置」的语义，从「恒 eng」升级为「随环境」。
 * locale 源优先级：注入参数（测试确定性）> LC_ALL/LANG 环境变量 > Intl。
 */
export function resolveOcrLang(lang, locale) {
    const l = (lang ?? '').trim().toLowerCase();
    if (l !== '' && l !== 'auto')
        return l;
    const loc = (locale ?? process.env.LC_ALL ?? process.env.LANG ?? safeIntlLocale() ?? '').toLowerCase();
    return loc.startsWith('zh') ? 'chi_sim+eng' : 'eng';
}
function safeIntlLocale() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().locale ?? '';
    }
    catch {
        return '';
    }
}
/**
 * 感-3①：服务端词级置信度 [0,1] → OcrWord.confidence [0,100] 的出册换算工具。
 * 缺席/域外回退出册值 90 —— 旧版 Python 服务（能力 <0.9 形态）不传 score，
 * 回退保既有行为（诚实降级：回退不是错误，是版本兼容的出册常量）。
 * 融合注：生产映射（readScreenTextServer）走远端 PyS 双态方言（有限值夹取
 * [0,1] 仍真值态 + 旧态 confidenceAssumed 标记，p3-ocrscore 行为+源双钉）；
 * 本函数保留感-3① 出册契约（取整 + 域外按缺席回退，epochPi 钉）供工具调用。
 */
export function serverWordConfidence(score) {
    return typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1
        ? Math.round(score * 100)
        : 90;
}
// ─── D-5 服务端 L2 OCR 路径 ───
/**
 * 服务端 L2 OCR 可用性探测缓存。失败只做**限时负缓存**（60s）—— 引擎可能
 * 随部署修复/依赖安装恢复，一次失败锁死整个会话会把语义验证层饿死。
 */
const OCR_RETRY_MS = 60000;
let serverOcrFailedAt = 0;
async function readScreenTextServer(region) {
    if (Date.now() - serverOcrFailedAt < OCR_RETRY_MS)
        return null;
    let tree;
    try {
        tree = await backend.getUiTree({ source: 'ocr', region, funnelCeiling: 'L2' });
    }
    catch {
        serverOcrFailedAt = Date.now();
        return null;
    }
    if (tree.fault?.source === 'L2') {
        // L1 在场也必须披露 L2 失败；否则 Node 会把截屏/引擎故障伪装成“成功但无文字”。
        serverOcrFailedAt = Date.now();
        return null;
    }
    const words = tree.elements
        .filter(el => el.source === 'L2-ocr' ||
        (el.source === 'L1-tree' && typeof el.score === 'number' && Number.isFinite(el.score)))
        .map(el => {
        // 缝隙闭合：词级真值跨线（PyS）—— 双态语义（P2a-3 的语义位兑现：
        // 「python 端加 score 字段后此语义位可接真值」）：
        //   真值态：UIElement.score 在场且为有限数 ⇒ 消毒律夹 [0,1] 后 ×100 换算
        //     到 confidence 的 0-100 方言（tesseract 同尺度；autonomy/runtime.ts
        //     消费按 confidence/100 归一），confidenceAssumed 缺席 —— 有真值
        //     就不标假设；
        //   旧态：score 缺席 / 非数 / 非有限（NaN/±∞）⇒ 90 + confidenceAssumed:
        //     true 逐字节维持 P2a-3 方言（旧服务/旧帧真值缺席的诚实降级臂）。
        const s = el.score;
        const truth = typeof s === 'number' && Number.isFinite(s)
            ? Math.min(Math.max(s, 0), 1) * 100
            : null;
        return {
            text: el.name,
            confidence: truth !== null ? truth : 90,
            // P2a-3 语义位：仅旧态在场（真值态缺席 —— 有测量值不标假设值）
            ...(truth === null ? { confidenceAssumed: true } : {}),
            bbox_normalized: {
                x0: el.rect.x, y0: el.rect.y,
                x1: el.rect.x + el.rect.width, y1: el.rect.y + el.rect.height,
            },
            center_normalized: {
                x: el.rect.x + el.rect.width / 2,
                y: el.rect.y + el.rect.height / 2,
            },
        };
    });
    // 旧服务可能把 L2 词元合并成无 score 的 L1 元素；此时空词表不是可信的
    // “屏幕无字”，必须交给精确帧 OCR 再判定。真正空树仍直接返回空结果。
    if (words.length === 0 && tree.elements.some(el => el.source === 'L1-tree' && typeof el.name === 'string' && el.name.trim() !== '')) {
        return null;
    }
    return { text: words.map(w => w.text).join(' '), words };
}
/**
 * 三路径区域读取：服务端 UI 树 → 同帧 /ocr_image → legacy tesseract。
 * region 缺省 = 全屏；后两路径共享同一份捕获字节，绝不重截第二帧。
 */
export async function readTextAny(region, lang = 'eng') {
    // 感-3③：'auto'（新出册缺省）在唯一入口解析 —— 三路径与全部调用面同律
    const resolved = resolveOcrLang(lang);
    // 1) 服务端 UI 树（L1+L2 仲裁）
    const server = await readScreenTextServer(region);
    if (server)
        return server;
    // 2) 依赖预检保留 Δ-5 契约：legacy 栈缺席时零截屏；成功后精确帧 OCR 与
    // legacy 只共享这一份捕获字节，服务端失败绝不诱发第二次实时截屏。
    await getTesseract();
    await getSharp();
    const buf = await backend.captureCleanPng(region);
    try {
        return await readTextImage(buf, resolved, undefined, false);
    }
    catch (error) {
        if (error instanceof backend.PhysicalBackendError && error.kind === 'invalid_args')
            throw error;
        // 3) legacy 只接收同一帧。
        return readText(buf, resolved);
    }
}
const FIND_TEXT_TILE_GRID = 3;
const FIND_TEXT_TILE_OVERLAP = 0.08;
const normalizeFindText = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const wordHeight = (word) => word.bbox_normalized.y1 - word.bbox_normalized.y0;
/** 同一行相邻 OCR 词组成短语；只接受几何相邻，避免把屏幕两处无关文字拼成伪命中。 */
export function findKeywordWords(words, keyword) {
    const needle = normalizeFindText(keyword);
    if (!needle)
        return [];
    const indexed = words
        .map((word, index) => ({ word, index, normalized: normalizeFindText(word.text) }))
        .filter(item => item.normalized !== '');
    const hits = indexed
        .filter(item => item.normalized.includes(needle))
        .map(item => item.word);
    const ordered = [...indexed].sort((a, b) => a.word.center_normalized.y - b.word.center_normalized.y
        || a.word.bbox_normalized.x0 - b.word.bbox_normalized.x0
        || a.index - b.index);
    const lines = [];
    for (const item of ordered) {
        let line;
        for (let i = lines.length - 1; i >= 0; i--) {
            const candidate = lines[i];
            const previous = candidate[candidate.length - 1];
            const tolerance = Math.max(0.006, Math.max(wordHeight(previous.word), wordHeight(item.word)) * 0.75);
            if (Math.abs(previous.word.center_normalized.y - item.word.center_normalized.y) <= tolerance) {
                line = candidate;
                break;
            }
        }
        if (line)
            line.push(item);
        else
            lines.push([item]);
    }
    for (const line of lines) {
        line.sort((a, b) => a.word.bbox_normalized.x0 - b.word.bbox_normalized.x0 || a.index - b.index);
        for (let start = 0; start < line.length; start++) {
            if (line[start].normalized.includes(needle))
                continue;
            let combined = '';
            const parts = [];
            for (let end = start; end < Math.min(line.length, start + 12); end++) {
                const current = line[end];
                // 单词本身已命中时，直接命中覆盖其后缀；不得再扩成包含额外邻词的长短语。
                if (current.normalized.includes(needle))
                    break;
                if (end > start) {
                    const previous = line[end - 1];
                    const gap = current.word.bbox_normalized.x0 - previous.word.bbox_normalized.x1;
                    const maxGap = Math.max(0.008, Math.max(wordHeight(previous.word), wordHeight(current.word)) * 1.25);
                    if (gap > maxGap)
                        break;
                }
                combined += current.normalized;
                parts.push(current);
                if (combined.length > needle.length + 64)
                    break;
                const matchAt = combined.indexOf(needle);
                if (matchAt >= 0) {
                    // 匹配必须从首词开始（允许首词自带前缀），不得由后续词起点倒扩前词。
                    if (matchAt >= parts[0].normalized.length)
                        break;
                    if (parts.length > 1) {
                        const boxes = parts.map(part => part.word.bbox_normalized);
                        const x0 = Math.min(...boxes.map(box => box.x0));
                        const y0 = Math.min(...boxes.map(box => box.y0));
                        const x1 = Math.max(...boxes.map(box => box.x1));
                        const y1 = Math.max(...boxes.map(box => box.y1));
                        hits.push({
                            text: parts.map(part => part.word.text.trim()).join(' '),
                            confidence: Math.min(...parts.map(part => part.word.confidence)),
                            ...(parts.some(part => part.word.confidenceAssumed === true) ? { confidenceAssumed: true } : {}),
                            bbox_normalized: { x0, y0, x1, y1 },
                            center_normalized: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
                        });
                    }
                    break;
                }
            }
        }
    }
    return mergeOcrWords(hits);
}
function sameOcrWord(a, b) {
    if (normalizeFindText(a.text) !== normalizeFindText(b.text))
        return false;
    const ax0 = Math.min(a.bbox_normalized.x0, b.bbox_normalized.x0);
    const ay0 = Math.min(a.bbox_normalized.y0, b.bbox_normalized.y0);
    const ax1 = Math.max(a.bbox_normalized.x1, b.bbox_normalized.x1);
    const ay1 = Math.max(a.bbox_normalized.y1, b.bbox_normalized.y1);
    const intersection = Math.max(0, ax1 - ax0) * Math.max(0, ay1 - ay0);
    const union = (a.bbox_normalized.x1 - a.bbox_normalized.x0) * (a.bbox_normalized.y1 - a.bbox_normalized.y0)
        + (b.bbox_normalized.x1 - b.bbox_normalized.x0) * (b.bbox_normalized.y1 - b.bbox_normalized.y0)
        - intersection;
    return union > 0 && intersection / union >= 0.35;
}
export function mergeOcrResults(...results) {
    const words = mergeOcrWords(...results.map(result => Array.isArray(result?.words) ? result.words : []));
    return { text: words.map(word => word.text).join(' '), words };
}
function mergeOcrWords(...groups) {
    const merged = [];
    for (const group of groups) {
        for (const word of group) {
            const existingIndex = merged.findIndex(candidate => sameOcrWord(candidate, word));
            if (existingIndex < 0)
                merged.push(word);
            else {
                const existing = merged[existingIndex];
                if (!existing.control_bbox_normalized && word.control_bbox_normalized) {
                    merged[existingIndex] = { ...existing, control_bbox_normalized: word.control_bbox_normalized };
                }
            }
        }
    }
    return merged;
}
const FIND_TEXT_WINDOW_ROI_LIMIT = 3;
const FIND_TEXT_WINDOW_ROI_MARGIN_PX = 32;
function validNormalizedRect(rect) {
    if (!rect || typeof rect !== 'object')
        return false;
    const value = rect;
    return [value.x, value.y, value.width, value.height].every(v => typeof v === 'number' && Number.isFinite(v))
        && value.x >= 0 && value.y >= 0
        && value.width > 0 && value.height > 0
        && value.x + value.width <= 1
        && value.y + value.height <= 1;
}
/** 小对话框在复杂背景的大图/固定分区中会被检测器整体漏掉；L1 窗口矩形提供有界 ROI。 */
async function readTextWindowRois(buffer, lang) {
    let tree;
    try {
        tree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1' });
    }
    catch {
        return { text: '', words: [] };
    }
    if (tree.fault)
        return { text: '', words: [] };
    const seenRects = new Set();
    const candidates = tree.elements
        .filter(element => {
        const role = element.role?.toLowerCase();
        return (role === 'window' || role === 'dialog') && validNormalizedRect(element.rect);
    })
        .map(element => ({ rect: element.rect, area: element.rect.width * element.rect.height }))
        .filter(candidate => candidate.area >= 0.0005 && candidate.area <= 0.5)
        .filter(candidate => {
        const rect = candidate.rect;
        const key = [rect.x, rect.y, rect.width, rect.height].join(',');
        if (seenRects.has(key))
            return false;
        seenRects.add(key);
        return true;
    })
        .sort((a, b) => a.area - b.area)
        .slice(0, FIND_TEXT_WINDOW_ROI_LIMIT);
    if (candidates.length === 0)
        return { text: '', words: [] };
    const sharp = await getSharp();
    const { width, height } = await sharp(buffer).metadata();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new Error('invalid OCR frame dimensions');
    }
    const W = width, H = height;
    const words = [];
    for (const candidate of candidates) {
        const rect = candidate.rect;
        const left = Math.max(0, Math.floor(rect.x * W) - FIND_TEXT_WINDOW_ROI_MARGIN_PX);
        const top = Math.max(0, Math.floor(rect.y * H) - FIND_TEXT_WINDOW_ROI_MARGIN_PX);
        const right = Math.min(W, Math.ceil((rect.x + rect.width) * W) + FIND_TEXT_WINDOW_ROI_MARGIN_PX);
        const bottom = Math.min(H, Math.ceil((rect.y + rect.height) * H) + FIND_TEXT_WINDOW_ROI_MARGIN_PX);
        const tileWidth = Math.max(1, Math.min(W - left, right - left));
        const tileHeight = Math.max(1, Math.min(H - top, bottom - top));
        try {
            const tile = await sharp(buffer).extract({ left, top, width: tileWidth, height: tileHeight }).png().toBuffer();
            const result = await readTextImage(tile, lang, undefined, false);
            const tileX0 = left / W, tileY0 = top / H;
            const tileX1 = (left + tileWidth) / W, tileY1 = (top + tileHeight) / H;
            for (const word of result.words) {
                words.push({
                    ...word,
                    bbox_normalized: {
                        x0: tileX0 + word.bbox_normalized.x0 * (tileX1 - tileX0),
                        y0: tileY0 + word.bbox_normalized.y0 * (tileY1 - tileY0),
                        x1: tileX0 + word.bbox_normalized.x1 * (tileX1 - tileX0),
                        y1: tileY0 + word.bbox_normalized.y1 * (tileY1 - tileY0),
                    },
                    center_normalized: {
                        x: tileX0 + word.center_normalized.x * (tileX1 - tileX0),
                        y: tileY0 + word.center_normalized.y * (tileY1 - tileY0),
                    },
                });
            }
        }
        catch {
            // ROI 是增强而非前置条件；一个窗口失败不得抹掉已有全屏/分区结果。
        }
    }
    const merged = mergeOcrWords(words);
    return { text: merged.map(word => word.text).join(' '), words: merged };
}
async function readTextTiled(buffer, lang) {
    const sharp = await getSharp();
    const { width, height } = await sharp(buffer).metadata();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new Error('invalid OCR frame dimensions');
    }
    const W = width, H = height;
    const words = [];
    for (let row = 0; row < FIND_TEXT_TILE_GRID; row++) {
        for (let col = 0; col < FIND_TEXT_TILE_GRID; col++) {
            const x0 = Math.max(0, col / FIND_TEXT_TILE_GRID - (col > 0 ? FIND_TEXT_TILE_OVERLAP : 0));
            const y0 = Math.max(0, row / FIND_TEXT_TILE_GRID - (row > 0 ? FIND_TEXT_TILE_OVERLAP : 0));
            const x1 = Math.min(1, (col + 1) / FIND_TEXT_TILE_GRID + (col + 1 < FIND_TEXT_TILE_GRID ? FIND_TEXT_TILE_OVERLAP : 0));
            const y1 = Math.min(1, (row + 1) / FIND_TEXT_TILE_GRID + (row + 1 < FIND_TEXT_TILE_GRID ? FIND_TEXT_TILE_OVERLAP : 0));
            const left = Math.floor(x0 * W);
            const top = Math.floor(y0 * H);
            const tileWidth = Math.max(1, Math.min(W - left, Math.ceil(x1 * W) - left));
            const tileHeight = Math.max(1, Math.min(H - top, Math.ceil(y1 * H) - top));
            const tile = await sharp(buffer).extract({ left, top, width: tileWidth, height: tileHeight }).png().toBuffer();
            const result = await readTextImage(tile, lang, undefined, false);
            const tileX0 = left / W, tileY0 = top / H;
            const tileX1 = (left + tileWidth) / W, tileY1 = (top + tileHeight) / H;
            for (const word of result.words) {
                words.push({
                    ...word,
                    bbox_normalized: {
                        x0: tileX0 + word.bbox_normalized.x0 * (tileX1 - tileX0),
                        y0: tileY0 + word.bbox_normalized.y0 * (tileY1 - tileY0),
                        x1: tileX0 + word.bbox_normalized.x1 * (tileX1 - tileX0),
                        y1: tileY0 + word.bbox_normalized.y1 * (tileY1 - tileY0),
                    },
                    center_normalized: {
                        x: tileX0 + word.center_normalized.x * (tileX1 - tileX0),
                        y: tileY0 + word.center_normalized.y * (tileY1 - tileY0),
                    },
                });
            }
        }
    }
    const merged = mergeOcrWords(words);
    return { text: merged.map(w => w.text).join(' '), words: merged };
}
/**
 * find_text 专用读取：全屏词表零命中后，用同一捕获帧做有界 3×3 OCR。
 * 全屏命中不增加截屏；回退绝不重新截第二帧，也不把分区坐标留在裁剪域。
 */
export async function readTextAnyForFind(keyword, lang = 'eng') {
    const resolved = resolveOcrLang(lang);
    if (!keyword.trim())
        return { text: '', words: [] };
    const server = await readScreenTextServer(undefined);
    if (server && findKeywordWords(server.words, keyword).length > 0)
        return server;
    try {
        const buf = await backend.captureCleanPng(undefined);
        let full;
        try {
            full = await readTextImage(buf, resolved, undefined, false);
        }
        catch (error) {
            if (error instanceof backend.PhysicalBackendError && error.kind === 'invalid_args')
                throw error;
            full = await readText(buf, resolved);
        }
        if (findKeywordWords(full.words, keyword).length > 0)
            return full;
        const tiled = await readTextTiled(buf, resolved);
        let words = mergeOcrWords(full.words, tiled.words);
        if (findKeywordWords(words, keyword).length > 0)
            return { text: words.map(w => w.text).join(' '), words };
        const windowRois = await readTextWindowRois(buf, resolved);
        words = mergeOcrWords(words, windowRois.words);
        return { text: words.map(w => w.text).join(' '), words };
    }
    catch (error) {
        // 回退是增强而非前置条件：全屏 OCR 已成功时，保留其真实无匹配结果。
        if (server)
            return server;
        throw error;
    }
}
export async function readTextImage(buffer, lang = 'eng', signal, allowLegacyFallback = true) {
    signal = ocrSignal(signal);
    signal?.throwIfAborted();
    if (buffer.length === 0 || buffer.length > OCR_IMAGE_MAX_BYTES) {
        throw new Error('invalid or oversized OCR image');
    }
    const image = Buffer.from(buffer);
    signal?.throwIfAborted();
    const sharp = await getSharp();
    const { width, height, format } = await sharp(image).metadata();
    signal?.throwIfAborted();
    const scale = Math.min(width, height) < 640 ? 2 : 1;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
        || (format !== 'png' && format !== 'jpeg')
        || Math.max(width, height) * scale > OCR_IMAGE_MAX_SIDE
        || width * height * scale * scale > OCR_IMAGE_MAX_PIXELS) {
        throw new Error('invalid or oversized OCR image');
    }
    if (format === 'png') {
        // libvips metadata does not consistently expose APNG frame counts.
        for (let offset = 8; offset + 12 <= image.length;) {
            const size = image.readUInt32BE(offset);
            if (size > image.length - offset - 12)
                throw new Error('invalid or oversized OCR image');
            const chunk = image.toString('ascii', offset + 4, offset + 8);
            if (chunk === 'acTL')
                throw new Error('animated OCR image is unsupported');
            offset += size + 12;
            if (chunk === 'IEND')
                break;
        }
    }
    const digest = createHash('sha256').update(image).digest('hex');
    try {
        const result = await backend.ocrImage(image, signal);
        signal?.throwIfAborted();
        if (!result || result.image_sha256 !== digest || result.width !== width || result.height !== height
            || !Array.isArray(result.elements)) {
            throw new Error('OCR image receipt mismatch');
        }
        const words = [];
        for (const el of result.elements) {
            const r = el?.rect;
            if (el?.source !== 'L2-ocr' || typeof el.name !== 'string' || !el.name.trim()
                || typeof el.score !== 'number' || !Number.isFinite(el.score) || el.score < 0 || el.score > 1
                || (el.score_kind === 'cross-scale-iou' && el.score < 0.5)
                || !r || ![r.x, r.y, r.width, r.height].every(v => typeof v === 'number' && Number.isFinite(v))
                || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0
                || r.x + r.width > 1 || r.y + r.height > 1)
                continue;
            words.push({
                text: el.name, confidence: el.score * 100,
                bbox_normalized: { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height },
                center_normalized: { x: r.x + r.width / 2, y: r.y + r.height / 2 },
            });
        }
        return { text: words.map(w => w.text).join(' '), words };
    }
    catch (error) {
        signal?.throwIfAborted();
        if (!allowLegacyFallback || (error instanceof backend.PhysicalBackendError && error.kind === 'invalid_args'))
            throw error;
        // A failed receipt may fall back to these bytes, never to the current screen.
        return readText(image, lang, signal);
    }
}
function flattenTesseractWords(data) {
    const lineWords = (lines) => Array.isArray(lines)
        ? lines.flatMap((line) => Array.isArray(line?.words) ? line.words : [])
        : [];
    const blockWords = (blocks) => Array.isArray(blocks)
        ? blocks.flatMap((block) => Array.isArray(block?.paragraphs)
            ? block.paragraphs.flatMap((paragraph) => lineWords(paragraph?.lines))
            : [])
        : [];
    if (Array.isArray(data?.words) && data.words.length > 0)
        return data.words;
    const fromLines = lineWords(data?.lines);
    return fromLines.length > 0 ? fromLines : blockWords(data?.blocks);
}
/** legacy 路径：tesseract.js 识别既有 buffer（开发/测试路径，需 sharp+tesseract） */
export async function readText(buffer, lang = 'eng', signal) {
    signal = ocrSignal(signal);
    signal?.throwIfAborted();
    const image = Buffer.from(buffer);
    const { data } = await getWorker(resolveOcrLang(lang)).recognize(image, signal);
    signal?.throwIfAborted();
    const sharp = await getSharp();
    const meta = await sharp(image).metadata();
    signal?.throwIfAborted();
    const W = meta.width, H = meta.height;
    // ΠΑΝ-111（NaN 卫兵族）：元数据缺席宽高 ⇒ 归一化分母 NaN，词级 bbox/center
    // 全 NaN。诚实降级：放弃词级坐标、保留全文（词表为空 —— 与 OCR 零词同形状）。
    if (!Number.isFinite(W) || !Number.isFinite(H) || W < 1 || H < 1) {
        return { text: data.text ?? '', words: [] };
    }
    // tesseract v5/v6 expose words or lines.words; v7 exposes the same leaves under
    // blocks → paragraphs → lines → words and does not return them by default.
    const rawWords = flattenTesseractWords(data);
    const words = rawWords
        // 纪元 Θ（Θ-4 生产接线）：词置信截断线读内核注册表（ocr.wordConfidenceFloor，
        // 区间 [30,90]）—— 未注册 ⇒ getOrDefault 回声 60，过滤行为逐字节不变。
        .filter(w => (w.confidence ?? 0) > kernelRegistry.getOrDefault('ocr.wordConfidenceFloor', 60) && w.text?.trim())
        .map(w => {
        const b = w.bbox;
        return {
            text: w.text.trim(),
            confidence: w.confidence,
            bbox_normalized: { x0: b.x0 / W, y0: b.y0 / H, x1: b.x1 / W, y1: b.y1 / H },
            center_normalized: { x: (b.x0 + b.x1) / 2 / W, y: (b.y0 + b.y1) / 2 / H },
        };
    });
    return { text: data.text ?? '', words };
}
function controlMontageLayout(crops, scale) {
    const scaled = crops.map(crop => ({
        width: Math.max(1, Math.round(crop.width * scale)),
        height: Math.max(1, Math.round(crop.height * scale)),
    }));
    const cellWidth = Math.max(...scaled.map(crop => crop.width)) + CONTROL_REGION_PADDING * 2;
    const cellHeight = Math.max(...scaled.map(crop => crop.height)) + CONTROL_REGION_PADDING * 2;
    const width = cellWidth;
    const height = cellHeight * crops.length;
    return { scale, cellWidth, cellHeight, scaled, width, height, pixels: width * height };
}
function controlLayoutFits(layout) {
    return layout.width <= CONTROL_REGION_MAX_SIDE && layout.height <= CONTROL_REGION_MAX_SIDE
        && layout.pixels <= CONTROL_REGION_MAX_PIXELS;
}
// A dark label on a white montage and a light label on a dark button need
// the same reading polarity. Inspect only the resized crop, never the page.
// The detector, original bytes and pixel hashes still use the original frame.
async function normalizeLabelPolarity(sharp, crop) {
    const gray = await sharp(crop).removeAlpha().grayscale().raw().toBuffer();
    let dark = 0;
    for (const value of gray)
        if (value < 112)
            dark++;
    if (dark <= gray.length * 0.55)
        return crop;
    return sharp(crop).negate({ alpha: false }).png().toBuffer();
}
/**
 * Recognize text inside known control rectangles. Crops are packed into bounded
 * montages and read with one PSM 6 pass per batch, then words are mapped back to
 * source-image normalized coordinates. No live capture or network is involved.
 */
export async function readTextControlRegions(buffer, regions, lang = 'eng', signal, options = {}) {
    signal = ocrSignal(signal);
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || !Array.isArray(regions) || regions.length === 0) {
        return { text: '', words: [] };
    }
    const sharp = await getSharp();
    const meta = await sharp(buffer).metadata();
    signal?.throwIfAborted();
    const W = meta.width;
    const H = meta.height;
    if (!Number.isFinite(W) || !Number.isFinite(H) || (W ?? 0) < 1 || (H ?? 0) < 1)
        return { text: '', words: [] };
    const width = W;
    const height = H;
    const crops = [];
    const seen = new Set();
    for (const region of regions) {
        if (!region || ![region.x0, region.y0, region.x1, region.y1].every(v => typeof v === 'number' && Number.isFinite(v)))
            continue;
        const left = Math.max(0, Math.floor(region.x0));
        const top = Math.max(0, Math.floor(region.y0));
        const right = Math.min(width, Math.ceil(region.x1));
        const bottom = Math.min(height, Math.ceil(region.y1));
        if (right <= left || bottom <= top)
            continue;
        const inset = Math.min(CONTROL_REGION_INSET, Math.floor((right - left) / 4), Math.floor((bottom - top) / 4));
        const crop = {
            left: left + inset,
            top: top + inset,
            width: right - left - inset * 2,
            height: bottom - top - inset * 2,
            region: { x0: left, y0: top, x1: right, y1: bottom },
        };
        if (crop.width < 1 || crop.height < 1)
            continue;
        const key = `${crop.left},${crop.top},${crop.width},${crop.height}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        crops.push(crop);
    }
    if (crops.length === 0)
        return { text: '', words: [] };
    const batches = [];
    let current = [];
    for (const crop of crops) {
        const candidate = [...current, crop];
        const layout = controlMontageLayout(candidate, CONTROL_REGION_SCALE);
        if (current.length > 0 && (candidate.length > CONTROL_REGION_BATCH || !controlLayoutFits(layout))) {
            batches.push(current);
            current = [crop];
        }
        else {
            current = candidate;
        }
    }
    if (current.length > 0)
        batches.push(current);
    const worker = getWorker(resolveOcrLang(lang), '6', options.offline);
    await waitForOcr(signal, () => worker.ready);
    const words = [];
    const floor = kernelRegistry.getOrDefault('ocr.wordConfidenceFloor', 60);
    for (const batch of batches) {
        signal?.throwIfAborted();
        let layout = controlMontageLayout(batch, CONTROL_REGION_SCALE);
        while (!controlLayoutFits(layout) && layout.scale > 0.125) {
            layout = controlMontageLayout(batch, layout.scale / 2);
        }
        if (!controlLayoutFits(layout))
            continue;
        const composites = [];
        for (let index = 0; index < batch.length; index++) {
            const crop = batch[index];
            const scaled = layout.scaled[index];
            const input = await sharp(buffer)
                .extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height })
                .resize({ width: scaled.width, height: scaled.height, fit: 'fill' })
                .png()
                .toBuffer();
            const pixels = options.normalizePolarity ? await normalizeLabelPolarity(sharp, input) : input;
            signal?.throwIfAborted();
            composites.push({ input: pixels, left: CONTROL_REGION_PADDING, top: index * layout.cellHeight + CONTROL_REGION_PADDING });
        }
        const montage = await sharp({ create: { width: layout.width, height: layout.height, channels: 3, background: '#ffffff' } })
            .composite(composites)
            .png()
            .toBuffer();
        const { data } = await worker.recognize(montage, signal);
        signal?.throwIfAborted();
        for (const raw of flattenTesseractWords(data)) {
            const bbox = raw?.bbox;
            if (!bbox || !['x0', 'y0', 'x1', 'y1'].every(k => typeof bbox[k] === 'number' && Number.isFinite(bbox[k])))
                continue;
            if (!(raw.confidence > floor) || typeof raw.text !== 'string' || raw.text.trim() === '')
                continue;
            const centerY = (bbox.y0 + bbox.y1) / 2;
            const index = Math.max(0, Math.min(batch.length - 1, Math.floor(centerY / layout.cellHeight)));
            const crop = batch[index];
            const scaled = layout.scaled[index];
            const cropTop = index * layout.cellHeight + CONTROL_REGION_PADDING;
            const centerX = (bbox.x0 + bbox.x1) / 2;
            if (centerX < CONTROL_REGION_PADDING || centerX > CONTROL_REGION_PADDING + scaled.width
                || centerY < cropTop || centerY > cropTop + scaled.height)
                continue;
            const x0 = crop.left + (bbox.x0 - CONTROL_REGION_PADDING) / layout.scale;
            const y0 = crop.top + (bbox.y0 - cropTop) / layout.scale;
            const x1 = crop.left + (bbox.x1 - CONTROL_REGION_PADDING) / layout.scale;
            const y1 = crop.top + (bbox.y1 - cropTop) / layout.scale;
            const clamped = {
                x0: Math.max(crop.left, Math.min(crop.left + crop.width, x0)),
                y0: Math.max(crop.top, Math.min(crop.top + crop.height, y0)),
                x1: Math.max(crop.left, Math.min(crop.left + crop.width, x1)),
                y1: Math.max(crop.top, Math.min(crop.top + crop.height, y1)),
            };
            if (clamped.x1 <= clamped.x0 || clamped.y1 <= clamped.y0)
                continue;
            words.push({
                text: raw.text.trim(),
                confidence: raw.confidence,
                bbox_normalized: { x0: clamped.x0 / width, y0: clamped.y0 / height, x1: clamped.x1 / width, y1: clamped.y1 / height },
                center_normalized: { x: (clamped.x0 + clamped.x1) / 2 / width, y: (clamped.y0 + clamped.y1) / 2 / height },
                control_bbox_normalized: {
                    x0: crop.region.x0 / width,
                    y0: crop.region.y0 / height,
                    x1: crop.region.x1 / width,
                    y1: crop.region.y1 / height,
                },
            });
        }
    }
    const merged = mergeOcrWords(words);
    return { text: merged.map(word => word.text).join(' '), words: merged };
}
let semanticVlmOpts = null;
/**
 * VLM 兜底配置注入（宿主 apply 接线；传 null 归零）。
 * 不注入 / assistOcr=false ⇒ semanticConfirm 行为与本纪元之前逐字节一致（无 Key 用户零变化）。
 */
export function setSemanticVlmOptions(opts) {
    semanticVlmOpts = opts && typeof opts === 'object'
        ? { assistOcr: opts.assistOcr === true, ...(opts.client ? { client: opts.client } : {}) }
        : null;
}
/**
 * 第三路径取字：本地双路径皆败后由云脑读邻域。
 * 邻域坐标是归一化百分比，readTextViaVlm 吃像素 —— 用 fullBuf 尺寸换算
 * （fullBuf 缺席则跳过：D-5 路径下可为 null，无像素即无换算）。
 * 对结果文本的模糊匹配由调用方（semanticConfirm）按 fuzzyIncludes 同律执行。
 * 任何不可用/失败返回 null（降级律：绝不抛、未配置零网络 —— 不改变无 Key 用户的行为）。
 */
async function vlmFallbackText(fullBuf, region, lang) {
    if (!semanticVlmOpts?.assistOcr)
        return null; // 开关关闭：维持旧世界
    if (!fullBuf || fullBuf.length === 0)
        return null; // 像素换算无从谈起
    try {
        const { isGlmConfigured } = await import('./vlm/glmClient.js');
        if (!semanticVlmOpts.client && !isGlmConfigured())
            return null; // 无 Key：零网络零行为变化
        const { readTextViaVlm } = await import('./vlm/vlmOcr.js');
        const sharp = await getSharp();
        const meta = await sharp(fullBuf).metadata();
        const W = meta.width, H = meta.height;
        if (!W || !H || W < 1 || H < 1)
            return null;
        // 归一化 → 像素 bbox：左上 floor、右下 ceil（整数盒包含原浮点盒），夹回图内
        const px = {
            x0: Math.max(0, Math.floor(region.x * W)),
            y0: Math.max(0, Math.floor(region.y * H)),
            x1: Math.min(W, Math.ceil((region.x + region.width) * W)),
            y1: Math.min(H, Math.ceil((region.y + region.height) * H)),
        };
        if (px.x1 <= px.x0 || px.y1 <= px.y0)
            return null;
        const r = await readTextViaVlm(fullBuf, { region: px, lang, client: semanticVlmOpts.client });
        return r.ok ? r.text : null;
    }
    catch {
        return null; // 兜底自身失败 = 不可用：绝不抛、不毒化调用方（降级律最后一行）
    }
}
/** 测试钩子：预置服务端 OCR 负缓存时刻（测试环境避免触发 D-5 微服务启动；命名对齐 _legacyDeps 的 _forTest 约定） */
export function _setServerOcrFailedAt_forTest(ts) {
    serverOcrFailedAt = typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
}
/**
 * 语义核对：在动作点邻域内 OCR，检查预期文字是否出现。
 * 大小写/空白不敏感的包含匹配。任何失败返回 null（调用方降级为 ocr-unavailable）。
 * fullBuf 在 D-5 路径下可为 null（服务端 OCR 直接读屏，无需本地解码）。
 * 取字三路径（纪元 Ω）：服务端 L2 → legacy tesseract → VLM 云脑兜底
 * （第三路径仅在 vlmAssistOcr 开启且 GLM 可用时激活；前两路径皆败且第三路径
 * 不可用 ⇒ return null，与既往行为一致 —— 降级律：绝不抛）。
 */
export async function semanticConfirm(fullBuf, cxPct, cyPct, radiusPct, expected, lang = 'eng') {
    try {
        // ΠΑΝ-111（NaN 卫兵族）：数值参数非有限 ⇒ 诚实缺席（return null）——
        // 旧实现 NaN 一路流进 Math.max/min 产出 NaN 区域（NaN < 0.005 为 false
        // 穿过宽度闸），污染服务端请求与 sharp 裁剪。降级律同本函数其余故障面。
        const finite = (v) => typeof v === 'number' && Number.isFinite(v);
        if (!finite(cxPct) || !finite(cyPct) || !finite(radiusPct) || typeof expected !== 'string') {
            return null;
        }
        const left = Math.max(0, cxPct - radiusPct);
        const top = Math.max(0, cyPct - radiusPct);
        const width = Math.min(1 - left, radiusPct * 2);
        const height = Math.min(1 - top, radiusPct * 2);
        if (width < 0.005 || height < 0.005)
            return null;
        const region = { x: left, y: top, width, height };
        let text = null;
        const server = await readScreenTextServer(region);
        if (server) {
            text = server.text;
        }
        else if (fullBuf && fullBuf.length > 0) {
            // legacy 放大路径：区域裁剪 + resize 1200（小字命中率关键）。
            // 纪元 Ω：本路径失败不再直接落入总 catch —— 记 null 交第三路径裁决
            //（VLM 兜底不可用时与旧行为一致：return null）。
            try {
                const sharp = await getSharp();
                const meta = await sharp(fullBuf).metadata();
                const W = meta.width, H = meta.height;
                // 左上/宽高都夹回帧内：边缘区域的取整和 (left+width)*W 的舍入可能把
                // extract 盒推出帧外 1px —— sharp 对越界盒直接抛错，整条 legacy 路径
                // 因此白白降级（vlmFallbackText 的 floor/ceil 夹取同律）
                const pxLeft = Math.min(W - 1, Math.round(left * W));
                const pxTop = Math.min(H - 1, Math.round(top * H));
                const pxW = Math.max(1, Math.min(W - pxLeft, Math.round(width * W)));
                const pxH = Math.max(1, Math.min(H - pxTop, Math.round(height * H)));
                const crop = await sharp(fullBuf)
                    .extract({ left: pxLeft, top: pxTop, width: pxW, height: pxH })
                    .resize(1200)
                    .toBuffer();
                text = (await readText(crop, lang)).text;
            }
            catch {
                text = null; // legacy 亦败 —— 落第三路径（不可用则 return null，同旧律）
            }
        }
        if (!text) {
            // 纪元 Ω 第三路径：本地双路径皆败（报错或空读皆算败 —— 空读对「预期文字
            // 在场与否」不构成证据，小字号漏读常态）+ vlmAssistOcr 开启 + 云脑可用
            // ⇒ VLM 兜底读屏；兜底不可用 ⇒ null（诚实缺席，同旧律）
            text = await vlmFallbackText(fullBuf, region, lang);
            if (!text)
                return null;
        }
        const hay = normalize(text);
        const needle = normalize(expected);
        // R 纪元（R-1 模糊层）→ 进化纪元：OCR 混淆加权判决。旧平坦容差 ⌈m/6⌉
        // 对错误种类不敏感 —— 短标签（m≤2）下单字符随机误配也放行（「确定」能
        // 命中「确宝」= 意图背叛检测的假阴性）。混淆加权：传感器错误族（0/O、
        // 1/l、rn/m、全角/连字…）替换代价 0.25，双字符重组 0.5，语义偏离全价
        // 1.0；预算亚线性放宽但全价位减半 —— 混淆族召回恒优于旧容差，随机
        // 误配恒严于旧容差。fuzzyIncludes 保留为可审计的经典基线（epochR 执法）。
        return {
            confirmed: hay.includes(needle) || ocrFuzzyIncludes(needle, hay),
            snippet: text.replace(/\s+/g, ' ').trim().slice(0, 120),
        };
    }
    catch {
        return null;
    }
}
