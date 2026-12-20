import { readText, readTextControlRegions, mergeOcrResults, } from '../textReader.js';
import { getSharp } from '../_legacyDeps.js';
import { classifyWordShape } from '../wordShape.js';
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp01 = (v) => finite(v) ? Math.min(1, Math.max(0, v)) : 0;
const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
function validWord(w) {
    return !!w && typeof w.label === 'string' && w.label.trim() !== '' &&
        !!w.bbox && [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1].every(finite) &&
        w.bbox.x1 > w.bbox.x0 && w.bbox.y1 > w.bbox.y0;
}
/** OCR 词按垂直重叠聚成行；行内从左到右，行间从上到下，全部确定性。 */
export function groupOcrLines(words) {
    const items = (Array.isArray(words) ? words : [])
        .map((w, index) => ({ w, index }))
        .filter((entry) => validWord(entry.w))
        .map(({ w, index }) => ({
        index, label: w.label, confidence: clamp01(w.confidence),
        x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1,
        cy: (w.bbox.y0 + w.bbox.y1) / 2,
    }))
        .sort((a, b) => a.cy - b.cy || a.x0 - b.x0 || a.index - b.index);
    const lines = [];
    for (const item of items) {
        const h = item.y1 - item.y0;
        let line = lines.find(l => {
            const lh = l.bbox.y1 - l.bbox.y0;
            const overlap = Math.min(item.y1, l.bbox.y1) - Math.max(item.y0, l.bbox.y0);
            return overlap >= 0.5 * Math.min(h, lh);
        });
        if (!line) {
            line = {
                label: '',
                bbox: { x0: item.x0, y0: item.y0, x1: item.x1, y1: item.y1 },
                confidence: 0,
                wordIndexes: [],
                words: [],
            };
            lines.push(line);
        }
        line.words.push(item);
        line.bbox.x0 = Math.min(line.bbox.x0, item.x0);
        line.bbox.y0 = Math.min(line.bbox.y0, item.y0);
        line.bbox.x1 = Math.max(line.bbox.x1, item.x1);
        line.bbox.y1 = Math.max(line.bbox.y1, item.y1);
    }
    const splitLines = [];
    for (const line of lines) {
        const ordered = [...line.words].sort((a, b) => a.x0 - b.x0 || a.index - b.index);
        let segment = [];
        const flush = () => {
            if (segment.length === 0)
                return;
            splitLines.push({
                label: segment.map(w => w.label).join(' ').replace(/\s+/g, ' ').trim(),
                bbox: {
                    x0: Math.min(...segment.map(w => w.x0)),
                    y0: Math.min(...segment.map(w => w.y0)),
                    x1: Math.max(...segment.map(w => w.x1)),
                    y1: Math.max(...segment.map(w => w.y1)),
                },
                confidence: segment.reduce((sum, w) => sum + w.confidence, 0) / segment.length,
                wordIndexes: segment.map(w => w.index).sort((a, b) => a - b),
            });
            segment = [];
        };
        for (let i = 0; i < ordered.length; i++) {
            const current = ordered[i];
            if (segment.length > 0) {
                const previous = segment[segment.length - 1];
                const gap = current.x0 - previous.x1;
                const splitThreshold = Math.max(24, Math.max(previous.y1 - previous.y0, current.y1 - current.y0) * 2.5);
                if (gap > splitThreshold)
                    flush();
            }
            segment.push(current);
        }
        flush();
    }
    return splitLines.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
}
function mergeBands(runs, tolerance) {
    const out = [];
    for (const run of runs) {
        const hit = out.find(b => Math.abs(b.x0 - run.x0) <= tolerance && Math.abs(b.x1 - run.x1) <= tolerance &&
            Math.abs(b.y0 - run.y1) <= 1);
        if (hit)
            hit.y1 = Math.max(hit.y1, run.y1);
        else
            out.push({ ...run });
    }
    return out;
}
function mergeVerticalBands(runs, tolerance) {
    const out = [];
    for (const run of runs) {
        const hit = out.find(b => Math.abs(b.y0 - run.y0) <= tolerance && Math.abs(b.y1 - run.y1) <= tolerance &&
            Math.abs(b.x0 - run.x1) <= 1);
        if (hit)
            hit.x1 = Math.max(hit.x1, run.x1);
        else
            out.push({ ...run });
    }
    return out;
}
function luminance(frame, x, y) {
    return frame.data[y * frame.width + x] ?? 0;
}
/**
 * 四边闭合矩形检测。只接受长边带组成的矩形；文字碎片产生的短边不成环。
 * 返回坐标统一取边框带内缘，兼容 SVG/原生控件的 1–2px 抗锯齿边框。
 */
export function detectRectangles(frame) {
    try {
        const w = frame?.width;
        const h = frame?.height;
        const data = frame?.data;
        if (!Number.isInteger(w) || !Number.isInteger(h) || (w ?? 0) < 24 || (h ?? 0) < 24 || !data || data.length < w * h)
            return [];
        const width = w;
        const height = h;
        const edgeThreshold = 10;
        const minRun = Math.max(10, Math.round(Math.min(width, height) * 0.015));
        const tolerance = Math.max(2, Math.round(Math.min(width, height) * 0.006));
        const horizontalRuns = [];
        const verticalRuns = [];
        // 原生控件经 DPI 缩放后，1px 边框可能分散到两行/两列；单像素差均低于
        // threshold，但两像素累计差仍足以证明边界。长边带与四边闭合守卫不变。
        const singleHorizontalEdge = (x, y) => Math.abs(luminance(frame, x, y) - luminance(frame, x, y - 1)) >= edgeThreshold;
        const singleVerticalEdge = (x, y) => Math.abs(luminance(frame, x, y) - luminance(frame, x - 1, y)) >= edgeThreshold;
        // 原生控件经 DPI 缩放后，1px 边框可能分散到两行/两列；单像素差均低于
        // threshold，但两像素累计差仍足以证明边界。补充边只在原始边缺席时生效，
        // 且只取补充簇首，既有 SVG/原生边框坐标与长边带四边闭合守卫保持不变。
        const supplementalHorizontalEdge = (x, y) => y >= 2 && !singleHorizontalEdge(x, y) && !singleHorizontalEdge(x, y - 1) &&
            Math.abs(luminance(frame, x, y) - luminance(frame, x, y - 2)) >= edgeThreshold;
        const supplementalVerticalEdge = (x, y) => x >= 2 && !singleVerticalEdge(x, y) && !singleVerticalEdge(x - 1, y) &&
            Math.abs(luminance(frame, x, y) - luminance(frame, x - 2, y)) >= edgeThreshold;
        const horizontalEdge = (x, y) => singleHorizontalEdge(x, y) ||
            (supplementalHorizontalEdge(x, y) && (y === 1 || !supplementalHorizontalEdge(x, y - 1)));
        const verticalEdge = (x, y) => singleVerticalEdge(x, y) ||
            (supplementalVerticalEdge(x, y) && (x === 1 || !supplementalVerticalEdge(x - 1, y)));
        for (let y = 1; y < height; y++) {
            let start = -1;
            for (let x = 0; x <= width; x++) {
                const edge = x < width && horizontalEdge(x, y);
                if (edge && start < 0)
                    start = x;
                if (!edge && start >= 0) {
                    if (x - start >= minRun)
                        horizontalRuns.push({ x0: start, x1: x - 1, y0: y, y1: y });
                    start = -1;
                }
            }
        }
        for (let x = 1; x < width; x++) {
            let start = -1;
            for (let y = 0; y <= height; y++) {
                const edge = y < height && verticalEdge(x, y);
                if (edge && start < 0)
                    start = y;
                if (!edge && start >= 0) {
                    if (y - start >= minRun)
                        verticalRuns.push({ x0: x, x1: x, y0: start, y1: y - 1 });
                    start = -1;
                }
            }
        }
        const horizontal = mergeBands(horizontalRuns.slice(0, 4096), tolerance);
        const vertical = mergeVerticalBands(verticalRuns.slice(0, 4096), tolerance);
        const minWidth = Math.max(24, Math.round(width * 0.015));
        const minHeight = Math.max(12, Math.round(height * 0.01));
        // DPI 缩放/抗锯齿会让横边左或右端点碎掉几像素；容差以最小长边带预算
        // 为上限，避免 NOTE 这类宽输入框因 9px 端点差被误判为不闭合。
        const horizontalTolerance = Math.max(tolerance, Math.round(minRun * 0.75));
        const rectangles = [];
        const seen = new Set();
        for (const top of horizontal) {
            for (const bottom of horizontal) {
                const gap = bottom.y0 - top.y1;
                if (gap < minHeight || gap > height * 0.45)
                    continue;
                if (Math.abs(top.x0 - bottom.x0) > horizontalTolerance || Math.abs(top.x1 - bottom.x1) > horizontalTolerance)
                    continue;
                for (const left of vertical) {
                    if (left.y0 > top.y1 + tolerance || left.y1 < bottom.y1 - tolerance)
                        continue;
                    for (const right of vertical) {
                        const wg = right.x0 - left.x1;
                        if (wg < minWidth || wg > width * 0.9)
                            continue;
                        if (Math.abs(left.y0 - right.y0) > tolerance || Math.abs(left.y1 - right.y1) > tolerance)
                            continue;
                        if (top.x0 > left.x1 + horizontalTolerance || top.x1 < right.x1 - horizontalTolerance)
                            continue;
                        if (bottom.x0 > left.x1 + horizontalTolerance || bottom.x1 < right.x1 - horizontalTolerance)
                            continue;
                        const rect = {
                            x0: Math.round((left.x0 + left.x1) / 2),
                            y0: Math.round((top.y0 + top.y1) / 2),
                            x1: Math.round((right.x0 + right.x1) / 2),
                            y1: Math.round((bottom.y0 + bottom.y1) / 2),
                        };
                        if (rect.x1 <= rect.x0 || rect.y1 <= rect.y0)
                            continue;
                        const key = `${rect.x0},${rect.y0},${rect.x1},${rect.y1}`;
                        if (seen.has(key))
                            continue;
                        seen.add(key);
                        rectangles.push(rect);
                    }
                }
            }
        }
        const ordered = rectangles.sort((a, b) => area(a) - area(b) || a.y0 - b.y0 || a.x0 - b.x0);
        const clusters = [];
        const centerTolerance = Math.max(3, Math.round(Math.min(width, height) * 0.01));
        const sizeTolerance = Math.max(4, Math.round(Math.min(width, height) * 0.015));
        for (const rect of ordered) {
            const cx = (rect.x0 + rect.x1) / 2;
            const cy = (rect.y0 + rect.y1) / 2;
            const cluster = clusters.find(group => {
                const r = group[0];
                return Math.abs((r.x0 + r.x1) / 2 - cx) <= centerTolerance &&
                    Math.abs((r.y0 + r.y1) / 2 - cy) <= centerTolerance &&
                    Math.abs((r.x1 - r.x0) - (rect.x1 - rect.x0)) <= sizeTolerance &&
                    Math.abs((r.y1 - r.y0) - (rect.y1 - rect.y0)) <= sizeTolerance;
            });
            if (cluster)
                cluster.push(rect);
            else
                clusters.push([rect]);
        }
        const median = (values) => {
            const sorted = [...values].sort((a, b) => a - b);
            const mid = Math.floor(sorted.length / 2);
            return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        };
        return clusters.map(group => {
            const cx = (Math.min(...group.map(r => r.x0)) + Math.max(...group.map(r => r.x1))) / 2;
            const cy = (Math.min(...group.map(r => r.y0)) + Math.max(...group.map(r => r.y1))) / 2;
            const w = median(group.map(r => r.x1 - r.x0));
            const h = median(group.map(r => r.y1 - r.y0));
            return {
                x0: Math.round(cx - w / 2),
                y0: Math.round(cy - h / 2),
                x1: Math.round(cx + w / 2),
                y1: Math.round(cy + h / 2),
            };
        }).filter(r => r.x1 > r.x0 && r.y1 > r.y0)
            .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0 || area(a) - area(b));
    }
    catch {
        return [];
    }
}
/** Full-frame OCR plus one bounded control-region montage pass when rectangles exist. */
export async function readTextWithControlRegions(buffer, lang = 'eng', signal) {
    signal?.throwIfAborted();
    const sharp = await getSharp();
    const meta = await sharp(buffer).metadata();
    const width = meta.width;
    const height = meta.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || (width ?? 0) < 24 || (height ?? 0) < 24) {
        return readText(buffer, lang, signal);
    }
    const decoded = await sharp(buffer).grayscale().raw().toBuffer({ resolveWithObject: true });
    const { data, info } = decoded;
    if (info.width !== width || info.height !== height || info.channels !== 1)
        return readText(buffer, lang, signal);
    const rectangles = detectRectangles({ width: width, height: height, data });
    if (rectangles.length === 0)
        return readText(buffer, lang, signal);
    const [full, controls] = await Promise.all([
        readText(buffer, lang, signal),
        readTextControlRegions(buffer, rectangles, lang, signal),
    ]);
    return mergeOcrResults(full, controls);
}
function contains(outer, inner, tolerance) {
    return outer.x0 <= inner.x0 + tolerance && outer.y0 <= inner.y0 + tolerance &&
        outer.x1 >= inner.x1 - tolerance && outer.y1 >= inner.y1 - tolerance;
}
/**
 * 从真实像素矩形推断控件角色。按钮要求文字位于矩形内部；输入框要求紧凑标签
 * 正下方存在更宽的矩形。词形先验只用于排除明显正文，不单独构成角色证据。
 */
export async function inferOcrRoleHints(buffer, words, width, height) {
    try {
        if (!Buffer.isBuffer(buffer) || buffer.length === 0 || !Number.isInteger(width) || !Number.isInteger(height) ||
            width < 24 || height < 24 || !Array.isArray(words) || words.length === 0)
            return [];
        const rectKey = (r) => `${r.x0},${r.y0},${r.x1},${r.y1}`;
        const directGroups = new Map();
        for (let index = 0; index < words.length; index++) {
            const word = words[index];
            const box = word?.controlBbox;
            if (!validWord(word) || !box || ![box.x0, box.y0, box.x1, box.y1].every(finite)
                || box.x0 < 0 || box.y0 < 0 || box.x1 > width || box.y1 > height || box.x1 <= box.x0 || box.y1 <= box.y0)
                continue;
            const key = rectKey(box);
            const group = directGroups.get(key) ?? { bbox: { ...box }, indexes: [], words: [] };
            group.indexes.push(index);
            group.words.push(word);
            directGroups.set(key, group);
        }
        const directHints = [...directGroups.values()].map(group => {
            const ordered = [...group.words].sort((a, b) => a.bbox.x0 - b.bbox.x0 || a.bbox.y0 - b.bbox.y0);
            return {
                label: ordered.map(word => word.label).join(' ').replace(/\s+/g, ' ').trim(),
                role: 'button',
                bbox: group.bbox,
                confidence: Math.min(0.9, ordered.reduce((sum, word) => sum + clamp01(word.confidence), 0) / ordered.length),
                wordIndexes: group.indexes.sort((a, b) => a - b),
            };
        }).filter(hint => hint.label !== '');
        const directIndexes = new Set(directHints.flatMap(hint => hint.wordIndexes));
        const sharp = await getSharp();
        const decoded = await sharp(buffer).grayscale().raw().toBuffer({ resolveWithObject: true });
        const { data, info } = decoded;
        if (info.width !== width || info.height !== height || info.channels !== 1)
            return [];
        const rectangles = detectRectangles({ width, height, data });
        if (rectangles.length === 0)
            return directHints;
        const lines = groupOcrLines(words);
        const hints = [...directHints];
        const usedRectangles = new Set(directHints.map(hint => rectKey(hint.bbox)));
        for (const line of lines) {
            if (line.wordIndexes.some(index => directIndexes.has(index)))
                continue;
            const normalized = {
                x0: line.bbox.x0 / width, y0: line.bbox.y0 / height,
                x1: line.bbox.x1 / width, y1: line.bbox.y1 / height,
            };
            const shape = classifyWordShape({ bbox_normalized: normalized });
            if (shape === 'content-like')
                continue;
            const lineWidth = line.bbox.x1 - line.bbox.x0;
            const lineHeight = line.bbox.y1 - line.bbox.y0;
            const tolerance = Math.max(2, Math.round(Math.min(width, height) * 0.004));
            const containing = rectangles
                .filter(r => contains(r, line.bbox, tolerance))
                .filter(r => lineWidth >= (r.x1 - r.x0) * 0.25 && lineHeight >= (r.y1 - r.y0) * 0.2)
                .sort((a, b) => area(a) - area(b))[0];
            if (containing) {
                if (usedRectangles.has(rectKey(containing)))
                    continue;
                usedRectangles.add(rectKey(containing));
                hints.push({
                    label: line.label,
                    role: 'button',
                    bbox: containing,
                    confidence: Math.min(0.9, line.confidence),
                    wordIndexes: line.wordIndexes,
                });
                continue;
            }
            const available = rectangles.filter(r => !usedRectangles.has(rectKey(r)));
            const cx = (line.bbox.x0 + line.bbox.x1) / 2;
            const cy = (line.bbox.y0 + line.bbox.y1) / 2;
            const minInputWidth = Math.max(40, lineWidth);
            const below = available
                .filter(r => r.y0 >= line.bbox.y1 - tolerance)
                .filter(r => r.y0 - line.bbox.y1 <= Math.max(16, lineHeight * 1.5))
                // 正上方标签必须在水平方向基本落在输入框内；只检查中心会让宽状态句
                // 抢占下方真实输入框，随后真正标签反而错配到更下方的按钮。
                .filter(r => r.x0 <= line.bbox.x0 + tolerance && r.x1 >= line.bbox.x1 - tolerance)
                .filter(r => (r.x1 - r.x0) >= minInputWidth && (r.y1 - r.y0) >= Math.max(12, lineHeight * 0.6))
                .filter(r => (r.x1 - r.x0) / Math.max(1, r.y1 - r.y0) >= 1.8)
                .sort((a, b) => a.y0 - b.y0 || b.x1 - b.x0 - (a.x1 - a.x0))[0];
            const right = available
                // OCR 标签框与原生输入框左缘可有少量抗锯齿/字距重叠；只放宽水平
                // 起点，垂直重叠、宽高比与最近关系守卫保持原样。
                .filter(r => r.x0 >= line.bbox.x1 - Math.max(tolerance, Math.round(lineHeight * 0.25)))
                .filter(r => r.x0 - line.bbox.x1 <= Math.max(24, lineWidth))
                .filter(r => r.y0 <= cy + tolerance && r.y1 >= cy - tolerance)
                .filter(r => Math.min(r.y1, line.bbox.y1) - Math.max(r.y0, line.bbox.y0) >= lineHeight * 0.5)
                .filter(r => (r.x1 - r.x0) >= minInputWidth && (r.y1 - r.y0) >= Math.max(12, lineHeight * 0.6))
                .filter(r => (r.x1 - r.x0) / Math.max(1, r.y1 - r.y0) >= 1.8)
                .sort((a, b) => a.x0 - b.x0 || area(a) - area(b))[0];
            const input = below && right
                ? ((right.x0 - line.bbox.x1) / Math.max(1, lineWidth) <= (below.y0 - line.bbox.y1) / Math.max(1, lineHeight) ? right : below)
                : below ?? right;
            if (input) {
                usedRectangles.add(rectKey(input));
                hints.push({
                    label: line.label,
                    role: 'input',
                    bbox: input,
                    confidence: Math.min(0.9, line.confidence),
                    wordIndexes: line.wordIndexes,
                });
            }
        }
        return hints;
    }
    catch {
        return [];
    }
}
