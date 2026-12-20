// src/tools/zoomInspect.ts
// 突破四：二阶段定位（coarse → zoom → precise）。
// SOTA CUA 的抗幻觉关键：全屏估坐标误差大时，裁剪目标邻域放大重绘细网格，
// 让模型在小图上做精细定位，再把「裁剪框内坐标」映射回全屏归一化坐标系。
// 锚点中直接给出映射公式与裁剪框边界 —— 坐标换算的 ground truth 随图附带。
// 本轮接线：裁剪/放大/细网格/编码整体迁至 D-5 服务端（PIL）。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import * as backend from '../physicalBackend.js';
import { contextManager } from '../contextManager.js';
import { normalizeHash } from '../perceptualHash.js';
import { saveScreenshotAttachment, imageBlockFromValue } from '../imageDelivery.js';
import { observeScreenshotWindow } from '../windowFocusGuard.js';
import { nextPyramidRegion, pyramidShouldStop } from '../zoomPyramid.js';
export { nextPyramidRegion, pyramidShouldStop, PYRAMID_DEFAULTS } from '../zoomPyramid.js';
export function createZoomInspectTool(config) {
    return defineTool({
        name: 'zoom_inspect',
        description: 'Crops and upscales a region around a point, overlaying a fine grid for precise grounding. ' +
            'Use this when you are unsure about a target location from the full screenshot, ' +
            'before clicking SMALL targets (menu bar entries, dropdown menu items, toolbar icons) ' +
            // R2-4：小目标/菜单词形显式点名 —— 全屏估坐标误差与菜单行高同量级（实战
            // R1-8 菜单项点击系统性偏移的根因），描述层把 zoom 前置为菜单操作缺省步。
            'whose full-screen estimates are unreliable, or after a click that produced no visible effect.',
        parameters: {
            x: { type: 'number', required: true, description: 'Center X of the region (0.0-1.0).' },
            y: { type: 'number', required: true, description: 'Center Y of the region (0.0-1.0).' },
            half_size: {
                type: 'number',
                description: 'Half-size of the region as a fraction of screen width/height. Default 0.15.',
            },
            auto_descend: {
                type: 'boolean',
                description: 'Entropy-guided pyramid: refine toward high-information sub-regions while keeping the requested (x, y) point inside the crop ' +
                    '(default true). If no suitable sub-region exists, keep the requested region. The anchor records the descent path.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [
                { type: 'text', text: value },
                ...imageBlockFromValue(value),
            ],
        },
        async execute(args, exec) {
            const rawSid = exec?.agent?.id ?? exec?.agent?.session?.id;
            const sessionId = rawSid ? String(rawSid) : undefined;
            const { x, y, half_size = 0.15, auto_descend = true } = args;
            // ΝΩ-31（NaN 卫兵）：NaN 与任何比较皆为 false，旧判 x<0||x>1 对 NaN 全放行
            // （与 dragMouse.ts 的 NaN 卫兵同律）—— 补 Number.isFinite，非有限数直达拒绝
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(half_size) ||
                x < 0 || x > 1 || y < 0 || y > 1 || half_size <= 0 || half_size > 0.5) {
                return `[Error]: Invalid arguments. x/y must be finite numbers in 0.0-1.0 and half_size a finite number in (0, 0.5].`;
            }
            try {
                // 裁剪框（归一化域，双侧夹取 —— 与坐标映射公式严格一致）
                const x0 = Math.max(0, x - half_size);
                const y0 = Math.max(0, y - half_size);
                const x1 = Math.min(1, x + half_size);
                const y1 = Math.min(1, y + half_size);
                let region = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
                // ── Y-2 熵引导金字塔：逐层下降到信息最密的子区，停止法则见纯函数 ──
                const descent = [];
                function curEntropyPlaceholder() { return 0; }
                if (auto_descend) {
                    let depth = 0;
                    let prevEntropy = curEntropyPlaceholder();
                    for (;;) {
                        const probe = await backend.captureProcessed({ metaOnly: true, wantSalience: true, region });
                        const sal = probe.salience;
                        const curEntropy = sal?.stats?.max ?? 0;
                        descent.push({ level: depth, region: { ...region }, entropy: Math.round(curEntropy * 100) / 100 });
                        if (pyramidShouldStop(prevEntropy, curEntropy, depth))
                            break;
                        const next = sal ? nextPyramidRegion(region, sal, { x, y }) : null;
                        if (!next || (next.region.width >= region.width * 0.95 && next.region.height >= region.height * 0.95))
                            break;
                        region = next.region;
                        prevEntropy = curEntropy;
                        depth++;
                    }
                }
                const screen = await system.getScreenSize();
                const cropExtent = Math.max(screen.width * region.width, screen.height * region.height);
                const upscale = Math.min(8, Math.max(1, config.compressWidth / cropExtent));
                const gridDivisions = config.gridDivisions * 2;
                const gridLabels = gridDivisions > 1;
                const foregroundIdentity = config.clickFocusGuard === true
                    ? await system.getForegroundWindowIdentity()
                    : null;
                const foregroundTitle = foregroundIdentity?.title ?? null;
                const foregroundWindowId = foregroundIdentity?.windowId;
                const cap = await system.captureScreenWithOverlay({
                    format: 'jpeg',
                    // R26（真机校准立法，r25 step40-42 实录）：zoom 裁剪帧的细字形保真度下限。
                    // JPEG q75 下保存对话框文件名框里的 '\' 细斜杠被压缩涂抹到模型无法判读，
                    // agent 两轮 zoom 复核仍不能确认、把任务时钟烧尽在验证上（30min 超时）。
                    // zoom 的全部价值就是细读，裁剪帧体积远小于全屏 ⇒ 质量下限兜底：
                    // max(config.jpegQuality, 92)；高于下限的显式配置不降级。基线截图
                    // （take_screenshot 全屏帧）质量语义逐字节不变（体积约束仍在）。
                    quality: Math.max(config.jpegQuality, 92),
                    region,
                    upscale,
                    gridDivisions,
                    gridLabels,
                    maxWidth: config.compressWidth,
                    wantHashes: true,
                    keepFrame: true,
                    keepEvidence: true,
                    ...(foregroundWindowId?.startsWith('win32:') ? { captureWindowId: foregroundWindowId } : {}),
                });
                if (!cap.buffer) {
                    throw new Error('zoom capture returned no image');
                }
                const base64 = `data:image/jpeg;base64,${cap.buffer.toString('base64')}`;
                const { currentId } = await contextManager.addScreenshot(base64, cap.dhash ? normalizeHash(cap.dhash) : undefined, { coordinateMap: cap.coordinateMap, sessionId, annotated: true,
                    ...(foregroundTitle !== null ? { foregroundTitle } : {}),
                    ...(foregroundWindowId !== undefined ? { windowId: foregroundWindowId } : {}),
                    ...(cap.frameId !== null ? { frameId: cap.frameId } : {}),
                    ...(cap.display != null ? { display: cap.display } : {}),
                    ...(cap.surface != null ? { surface: cap.surface } : {}) }, cap.clickFrame);
                observeScreenshotWindow({ foregroundTitle, windowId: foregroundWindowId, sessionId, surface: cap.surface ?? undefined });
                const attachment = await saveScreenshotAttachment(cap.buffer, `zoom-${currentId}.jpg`);
                return JSON.stringify({
                    status: 'SUCCESS',
                    image_attachment: attachment ?? undefined,
                    state_anchor: {
                        screenshot_id: currentId,
                        ...(cap.coordinateMap ? {
                            click_coordinates: 'Use coordinate_space="screenshot", this screenshot_id, and x/y normalized INSIDE this image. Do not perform the mapping formula yourself.',
                        } : {}),
                        zoom: 'REGION_CROP_UPSCALED',
                        crop_bounds_normalized: { x0: region.x, y0: region.y, x1: region.x + region.width, y1: region.y + region.height },
                        requested_bounds_normalized: { x0, y0, x1, y1 },
                        fine_grid: `${gridDivisions}x${gridDivisions}`,
                        ...(gridLabels ? { grid_coordinate_space: 'full-screen normalized' } : {}),
                        ...(descent.length
                            ? {
                                pyramid_descent: descent.map(l => `L${l.level}: bbox=(${l.region.x.toFixed(2)},${l.region.y.toFixed(2)})-(${(l.region.x + l.region.width).toFixed(2)},${(l.region.y + l.region.height).toFixed(2)}) H=${l.entropy}`),
                                pyramid_note: 'Entropy-guided refinement keeps the requested (x, y) point inside every crop; unrelated hotspots are ignored.',
                            }
                            : {}),
                        // 坐标映射公式：把裁剪图内的位置换算回全屏归一化坐标
                        mapping_formula: 'full_x = x0 + fx * (x1 - x0); full_y = y0 + fy * (y1 - y0)',
                        mapping_hint: 'where (fx, fy) is the target position estimated INSIDE this zoomed image (0.0-1.0).',
                    },
                    next_step: 'Locate the target in this latest image only. ' +
                        (cap.coordinateMap
                            ? 'Prefer click_mouse with coordinate_space="screenshot", screenshot_id=' + currentId +
                                ', and image-local normalized x/y (left/top=0, right/bottom=1). The program converts them; do not remap. ' +
                                'Only if explicitly choosing coordinate_space="full_screen", use the mapping formula once. '
                            : gridLabels
                                ? 'The x= labels across the top and y= labels down the left are already FULL-screen normalized coordinates: ' +
                                    'interpolate between them and call click_mouse without remapping. ' +
                                    'If instead estimating image-local (fx, fy), use the mapping formula once. '
                                : 'Estimate image-local (fx, fy) and use the mapping formula once to obtain full-screen coordinates for click_mouse. ') +
                        'If the target is not visible, do not reuse coordinates from earlier images; take_screenshot to observe the current screen.',
                }, null, 2);
            }
            catch (error) {
                return JSON.stringify({
                    status: 'FAILED',
                    error: error.message,
                    next_step: 'Zoom inspection failed. Fallback to full take_screenshot.',
                }, null, 2);
            }
        },
    });
}
