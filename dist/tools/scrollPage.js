// src/tools/scrollPage.ts
// dirMap 一石二鸟：合法值枚举 + 方向翻译表，自有属性检查完成校验
//（原型链成员 'toString'/'constructor'/'__proto__' 不放行）。
// 修复原版「四方向全部 scrollDown」bug；滚动结果不可见 -> 回显自带复查指令。
// B-4：返回值统一走 toolResult 工厂（反幻觉锚点全覆盖）。
//
// Y-3 闭环滚动（Epoch Y）：滚动从「发射后不管」升维为「发射后测量」——
// 前后帧行亮度互相关（motionEstimator）给出实际内容位移（亚行精度）、
// 方向一致性、滚动边界判决。锚点直接回答「滚了吗 / 滚对了没 / 到底了没」。
//
// W7-0（W6-5 接线收尾）：水平滚动的列亮度证据消费 —— judgeScroll 的第三参
// （colEst）在 W6-5 已就位但生产面从未喂食。backend/adapter 无 frameColmeans
// 端点（实读 contracts.ts 确认），故在工具侧以现有帧数据自算：frameStats 的
// 垂直条带（归一化 region）均值序列即列亮度 —— 不改 adapter/，零协议增量。
// 列证据缺席（frameStats 故障/脏形状/纵向滚动）⇒ judgeScroll 回落旧行为，
// 判决逐字节不变（降级红律）。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import * as backend from '../physicalBackend.js';
import { sleep, actWithEvidence } from '../actionVerifier.js';
import { estimateRowShift, estimateColShift, judgeScroll } from '../motionEstimator.js';
import { toolOk, toolErr } from '../toolResult.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { limbic } from '../arousal.js';
import { runActionLifecycle } from '../actionLifecycle.js';
import { compensationStateAnchor } from '../compensationRecovery.js';
/** W7-0：列亮度采样条带数（frameRowmeans 的 grid=64 同律的横向对偶；32 条带
 *  对 1080p 全屏 ≈ 每条带 60px 列宽 —— estimateColShift 缺省全窗 n-1 + 重叠
 *  置信门 reliable（重叠 ≥ ceil(32/2)=16 才可信，#61）下分辨率与噪声的平衡） */
export const COLUMN_STRIP_COUNT = 32;
/** ΝΩ-31：单次滚动行数上限 —— 与沙箱 actionSchema 的 ACTION_LIMITS.maxScrollAmount
 *  同值（10_000）。工具面与沙箱面共用同一把尺子，不各自立法。 */
export const MAX_SCROLL_AMOUNT = 10000;
/**
 * W7-0：帧 → 列亮度序列（backend 无 frameColmeans 的就地补全 —— frameStats
 * 垂直条带自算，导出供测试离线断言）。任一条带均值缺席/脏形状/端口抛错 ⇒
 * null（列证据诚实缺席，消费方按降级路径处理，绝不抛）。
 */
export async function frameColLuminance(frameId, strips = COLUMN_STRIP_COUNT) {
    try {
        if (typeof frameId !== 'number' || !Number.isFinite(frameId))
            return null;
        const n = Math.floor(strips);
        if (!(n >= 4))
            return null; // 过稀条带无相位分辨力 —— 不产弱证据
        const regions = Array.from({ length: n }, (_, i) => ({
            x: i / n, y: 0, width: 1 / n, height: 1, // 归一化垂直条带（intent.ts focusRegionNorm 同坐标系）
        }));
        const stats = await backend.frameStats(frameId, regions);
        if (!Array.isArray(stats) || stats.length !== n)
            return null;
        const cols = [];
        for (const s of stats) {
            const m = s?.mean;
            if (typeof m !== 'number' || !Number.isFinite(m))
                return null; // 单条带脏 ⇒ 整序列缺席（不零填充伪造平线）
            cols.push(m);
        }
        return cols;
    }
    catch {
        return null; // 端口故障 = 无列证据（诚实降级）
    }
}
/** W7-0：水平方向的列移证据（前后帧列亮度 → estimateColShift；缺席 ⇒ null） */
async function columnShiftEvidence(beforeFrameId, afterFrameId) {
    const [colsA, colsB] = await Promise.all([
        frameColLuminance(beforeFrameId),
        frameColLuminance(afterFrameId),
    ]);
    if (colsA === null || colsB === null)
        return null;
    return estimateColShift(colsA, colsB);
}
export function createScrollPageTool(config) {
    return defineTool({
        name: 'scroll_page',
        description: 'Scrolls the page up/down/left/right to reveal hidden content — CLOSED-LOOP: the result ' +
            'reports the actual content shift (sub-row precision, via row-brightness cross-correlation), ' +
            'whether it matched the requested direction, and whether the scroll boundary was reached.',
        parameters: {
            direction: {
                type: 'string',
                required: true,
                description: 'The scroll direction. Options: "up", "down", "left", "right".',
            },
            amount: {
                type: 'number',
                description: 'The scroll distance (number of scroll lines). Defaults to 5.',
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
            const { direction, amount = 5 } = args;
            let surface;
            if (args.surface !== undefined) {
                if (typeof args.surface !== 'string') {
                    return toolErr('Scroll validation failed.', 'Invalid surface: expected a string.', 'Use host:<index> or android:<serial>.');
                }
                try {
                    parseSurfaceId(args.surface);
                    surface = args.surface.trim();
                }
                catch (error) {
                    return toolErr('Scroll validation failed.', error.message, 'Use host:<index> or android:<serial>.');
                }
            }
            const dirMap = {
                up: 'up', down: 'down', left: 'left', right: 'right',
            };
            // hasOwnProperty 守卫：纯真值查表会被原型链上的 'toString'/'constructor'
            // 等键绕过（dirMap['toString'] 真值 ⇒ 非法方向混入 system.scroll）
            if (typeof direction !== 'string' || !Object.prototype.hasOwnProperty.call(dirMap, direction)) {
                return toolErr('Scroll validation failed.', `Invalid direction "${direction}".`, 'Retry with one of: up, down, left, right.');
            }
            const dir = dirMap[direction];
            // ΝΩ-31（amount 校验）：NaN/Infinity/负数旧路径直通 system.scroll —— 负数
            // 反向滚（方向被 amount 符号劫持）、NaN 物理层未定义行为。对齐沙箱
            // actionSchema 的更严口径：有限正数 + 上限（同 MAX_SCROLL_AMOUNT）。
            if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
                return toolErr('Scroll validation failed.', `Invalid amount ${JSON.stringify(args.amount ?? null)}: must be a finite positive number (scroll lines).`, 'Retry with a positive amount (e.g., 3-10 lines). Direction is chosen by the "direction" argument — ' +
                    'a negative amount does NOT scroll backwards.');
            }
            if (amount > MAX_SCROLL_AMOUNT) {
                return toolErr('Scroll validation failed.', `Amount ${amount} exceeds the limit ${MAX_SCROLL_AMOUNT}.`, 'Retry in batches with a smaller amount; the page scrolls incrementally.');
            }
            let compensationAnchor = {};
            try {
                // 闭环：滚动前帧（入环）→ 滚动 → 稳定 → 滚动后帧（入环）→ 互相关
                // Φ-3（髓鞘化）：三段采集并为一次往返 —— before 帧/动作/判稳/证据帧
                // 同锁配对；髓鞘缺席 ⇒ 诚实回退旧三段路（零回归律）。
                const verify = config.verifyActions && !config.dryRun;
                let atomic = null;
                let beforeFrameId = null;
                let afterFrameId = null;
                const measurement = { est: null, colEst: null, verdict: null };
                let verificationFailed = false;
                let verificationError;
                const captureBeforeFrame = async () => {
                    const before = verify
                        ? await backend.captureProcessed({ metaOnly: true, keepFrame: true, ...(surface ? { surface } : {}) })
                        : null;
                    beforeFrameId = before?.frameId ?? null;
                    if (before && surface && before.surface !== surface) {
                        throw new Error('Scroll evidence capture returned a different surface than requested.');
                    }
                };
                const captureAfterFrame = async () => {
                    await sleep(Math.max(config.actionSettleMs, 250));
                    const after = await backend.captureProcessed({ metaOnly: true, keepFrame: true, ...(surface ? { surface } : {}) });
                    afterFrameId = after?.frameId ?? null;
                    if (surface && after?.surface !== surface) {
                        throw new Error('Scroll evidence capture returned a different surface than requested.');
                    }
                };
                const measureScroll = async () => {
                    if (!beforeFrameId || !afterFrameId)
                        return;
                    const [rowsA, rowsB] = await Promise.all([
                        backend.frameRowmeans(beforeFrameId, 64),
                        backend.frameRowmeans(afterFrameId, 64),
                    ]);
                    measurement.est = estimateRowShift(rowsA, rowsB);
                    measurement.colEst = null;
                    if (dir === 'left' || dir === 'right') {
                        measurement.colEst = await columnShiftEvidence(beforeFrameId, afterFrameId);
                    }
                    measurement.verdict = judgeScroll(measurement.est, dir, measurement.colEst);
                };
                if (config.actionSpineLifecycle === true) {
                    const lifecycle = await runActionLifecycle({
                        dangerous: false,
                        targetHint: { tool: 'scroll_page', ...(surface ? { surface } : {}) },
                        actionKey: `scroll:${dir}:${amount}${surface ? `:${surface}` : ''}`,
                        dryRun: config.dryRun === true,
                        verifyActions: config.verifyActions === true,
                        allowUnverifiedDangerous: config.allowUnverifiedDangerous === true,
                        audit: config.actionSpineLifecycleAudit === true,
                        durable: config.actionSpineLifecycleDurable === true,
                        compensationWaitMs: config.actionSpineCompensationWaitMs,
                        dispatch: async (boundary) => {
                            atomic = verify && !surface
                                ? await actWithEvidence('scroll_page', { direction: dir, amount }, null, {
                                    adaptive: true,
                                    settleMs: Math.max(config.actionSettleMs, 250),
                                    threshold: config.noopSimilarityThreshold,
                                    regionRadius: 0,
                                    physicsRules: config.physicsRules,
                                    tool: 'scroll',
                                }, undefined, undefined, undefined, async () => boundary.markDispatched())
                                : null;
                            beforeFrameId = atomic?.before.frameId ?? null;
                            if (!atomic) {
                                await captureBeforeFrame();
                                const guard = () => boundary.markDispatched();
                                if (surface)
                                    await system.scroll(dir, amount, surface, guard);
                                else
                                    await system.scroll(dir, amount, undefined, guard);
                            }
                        },
                        verify: async () => {
                            try {
                                if (!beforeFrameId)
                                    return { verified: null, available: false };
                                afterFrameId = atomic?.effect.afterFrameId ?? null;
                                if (!afterFrameId)
                                    await captureAfterFrame();
                                if (!afterFrameId)
                                    return { verified: null, available: false };
                                await measureScroll();
                                return { verified: measurement.verdict?.effective ?? null, available: measurement.verdict !== null };
                            }
                            catch (error) {
                                verificationFailed = true;
                                verificationError = error;
                                throw error;
                            }
                        },
                    });
                    if (!lifecycle.ok)
                        throw new Error(lifecycle.error ?? 'scroll_page lifecycle failed');
                    if (verificationFailed)
                        throw verificationError;
                    if (config.actionSpineCompensationLifecycle === true) {
                        compensationAnchor = compensationStateAnchor(lifecycle.compensation);
                    }
                }
                else {
                    atomic = verify && !surface
                        ? await actWithEvidence('scroll_page', { direction: dir, amount }, null, {
                            adaptive: true,
                            settleMs: Math.max(config.actionSettleMs, 250),
                            threshold: config.noopSimilarityThreshold,
                            regionRadius: 0,
                            physicsRules: config.physicsRules,
                            tool: 'scroll',
                        })
                        : null;
                    beforeFrameId = atomic?.before.frameId ?? null;
                    if (!atomic) {
                        await captureBeforeFrame();
                        if (surface)
                            await system.scroll(dir, amount, surface);
                        else
                            await system.scroll(dir, amount);
                    }
                    if (!beforeFrameId) {
                        return toolOk(`Scrolled '${direction}' by ${amount} lines.`, { direction, amount, ...(surface ? { surface } : {}), ...compensationAnchor }, "Call 'take_screenshot' to check if the target element is now visible. " +
                            "If not, scroll again or check whether the page has its own inner scroll region.");
                    }
                    afterFrameId = atomic?.effect.afterFrameId ?? null;
                    if (!afterFrameId)
                        await captureAfterFrame();
                    if (!afterFrameId) {
                        return toolOk(`Scrolled '${direction}' by ${amount} lines.`, { direction, amount, ...(surface ? { surface } : {}), closed_loop: 'unavailable (frame cache miss)', ...compensationAnchor }, "Call 'take_screenshot' to verify.");
                    }
                    await measureScroll();
                }
                if (!beforeFrameId) {
                    return toolOk(`Scrolled '${direction}' by ${amount} lines.`, { direction, amount, ...(surface ? { surface } : {}), ...compensationAnchor }, "Call 'take_screenshot' to check if the target element is now visible. " +
                        "If not, scroll again or check whether the page has its own inner scroll region.");
                }
                if (!afterFrameId) {
                    return toolOk(`Scrolled '${direction}' by ${amount} lines.`, { direction, amount, ...(surface ? { surface } : {}), closed_loop: 'unavailable (frame cache miss)', ...compensationAnchor }, "Call 'take_screenshot' to verify.");
                }
                if (!measurement.est || !measurement.verdict)
                    throw new Error('Scroll verification did not produce a verdict.');
                // 大幅位移但判决不可信（reliable=false 重叠不足半窗 / 残差≥0.5 非平移）
                // ≠ 真微动 —— effective=false 时若内容实际动了 ≥1 行/列，消息绝不可谎称
                // 「barely moved」误导模型点击重试（会再次滚动过冲）。诚实申报大位移 +
                // 方向未核实，引导 take_screenshot 核实。水平臂消费 colEst（纵向消费 est）。
                const dirEvidence = (dir === 'left' || dir === 'right') && measurement.colEst ? measurement.colEst : measurement.est;
                const largeUnverified = !measurement.verdict.effective && Math.abs(dirEvidence.shift) >= 1;
                const shiftUnit = dir === 'left' || dir === 'right' ? 'columns' : 'rows';
                // Φ-2（边缘系统）：滚动无效喂醒（焦点可能丢了 —— 世界拒绝合作）
                if (!measurement.verdict.effective)
                    limbic.stimulate('no-effect');
                return JSON.stringify({
                    status: 'SUCCESS',
                    action: `Scrolled '${direction}' by ${amount} lines.`,
                    state_anchor: {
                        ...(surface ? { surface } : {}),
                        direction,
                        amount,
                        ...compensationAnchor,
                        closed_loop: {
                            ...(surface ? { surface } : {}),
                            content_shift_rows: measurement.est.shift,
                            residual: measurement.est.residual,
                            effective: measurement.verdict.effective,
                            direction_consistent: measurement.verdict.directionConsistent,
                            at_boundary: measurement.verdict.atBoundary,
                            // W7-0：水平滚动的列证据读数（colEst 在场才有 —— 纵向/降级路径
                            // 键缺席，消费方可按缺席判降级；纯增量字段）
                            ...(measurement.colEst ? { content_shift_cols: measurement.colEst.shift, col_residual: measurement.colEst.residual } : {}),
                        },
                    },
                    next_step: measurement.verdict.atBoundary
                        ? 'AT BOUNDARY: the content did not move and the frames are truly static — you have reached the scroll end. ' +
                            'Do NOT keep scrolling in this direction; take_screenshot to reassess.'
                        : !measurement.verdict.effective
                            ? (largeUnverified
                                ? `LARGE SHIFT, DIRECTION UNVERIFIED: content moved ~${Math.round(Math.abs(dirEvidence.shift))} ${shiftUnit}, ` +
                                    'but the scroll direction could not be confirmed reliably (small frame overlap or non-translational change). ' +
                                    "Call 'take_screenshot' to verify the result before any further scroll."
                                : 'NO EFFECT: the content barely moved — the scrollable area may not be focused. ' +
                                    "Click inside the scrollable region first, then retry.")
                            : measurement.verdict.directionConsistent === false
                                ? 'DIRECTION MISMATCH: content moved OPPOSITE to the request (natural scrolling may be inverted). ' +
                                    "Check with take_screenshot before scrolling again."
                                : "Call 'take_screenshot' to check if the target element is now visible. " +
                                    'If not, scroll again or check whether the page has its own inner scroll region.',
                }, null, 2);
            }
            catch (error) {
                return toolErr(`Scroll '${direction}' failed.`, error.message, 'The scroll target may not be focused. Click inside the scrollable area first, then retry.', { ...compensationAnchor });
            }
        },
    });
}
