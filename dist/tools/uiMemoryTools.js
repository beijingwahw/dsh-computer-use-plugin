// src/tools/uiMemoryTools.ts
// 突破二的工具面：remember_ui / recall_ui。
// remember 在「验证生效的点击」后自动调用（或模型手动调用）；
// recall 用自然语言召回历史位置先验 —— 注意先验≠事实，锚点强制要求截图复核。
// B-4：返回值统一走 toolResult 工厂（反幻觉锚点全覆盖）。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { uiMemory } from '../uiMemory.js';
import { contextManager } from '../contextManager.js';
import { toolOk, toolErr } from '../toolResult.js';
import { dhash, regionDhash, regionDhashForMap, normalizeHash } from '../perceptualHash.js';
import { system } from '../system.js';
export function createRememberUiTool(config) {
    return defineTool({
        name: 'remember_ui',
        description: 'Saves a verified UI location as a reusable landmark (e.g., "GitHub 搜索框"). ' +
            'Call this after a successful, verified interaction with an important element. ' +
            'screenshot_id must identify the latest screenshot from which the coordinates were read.',
        parameters: {
            description: {
                type: 'string', required: true,
                description: 'Natural-language description of the UI element (short and recognizable).',
            },
            x: { type: 'number', required: true, description: 'Verified normalized X (0.0-1.0).' },
            y: { type: 'number', required: true, description: 'Verified normalized Y (0.0-1.0).' },
            screenshot_id: {
                type: 'number', required: true,
                description: 'The latest screenshot_id from take_screenshot / zoom_inspect that supplied these coordinates.',
            },
            app_hint: { type: 'string', description: 'Optional app/context hint (e.g., "Chrome", "VS Code").' },
            note: {
                type: 'string',
                description: 'Optional positive tip for future recall (e.g., "需先展开高级设置才能看到"). Λ 忆-5.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args, exec) {
            // ΝΩ-31（坐标校验）：NaN 与任何比较皆 false，旧面无校验 —— 越界/非有限坐标
            // 直接铸进长期记忆（recall 后成为 click_mouse 的有毒先验）。与 zoomInspect
            // 的 NaN 卫兵同律：Number.isFinite + 值域 [0,1] 双闸。
            const { x, y } = args;
            if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
                return toolErr('Landmark validation failed.', `Invalid coordinates x=${JSON.stringify(x)}, y=${JSON.stringify(y)} — must be finite numbers within 0.0-1.0 in the latest screenshot's coordinate space.`, 'Only save VERIFIED positions: take the coordinates from a recent take_screenshot / find_text / ' +
                    'click verification anchor, not from memory or estimation.');
            }
            const rawSid = exec?.agent?.id ?? exec?.agent?.session?.id;
            const sessionId = rawSid ? String(rawSid) : undefined;
            const screenshot = contextManager.lastImageRecord();
            if (!Number.isSafeInteger(args.screenshot_id) || !screenshot
                || screenshot.id !== args.screenshot_id || screenshot.grounding?.sessionId !== sessionId) {
                return toolErr('Landmark evidence unavailable.', 'The screenshot identity is missing, superseded, or belongs to another session.', 'Call take_screenshot, locate the element in that fresh image, then pass its latest screenshot_id.');
            }
            let localX = x;
            let localY = y;
            const map = screenshot.grounding?.coordinateMap;
            const display = screenshot.grounding?.display;
            const surface = screenshot.grounding?.surface
                ?? (display !== undefined ? `host:${display}` : undefined);
            if (map) {
                const values = [map.x, map.y, map.width, map.height, map.screen_width, map.screen_height];
                if (!values.every(Number.isFinite) || map.x < 0 || map.y < 0 || map.width <= 0 || map.height <= 0
                    || map.x + map.width > 1 + 1e-9 || map.y + map.height > 1 + 1e-9
                    || map.screen_width <= 0 || map.screen_height <= 0) {
                    return toolErr('Landmark evidence unavailable.', 'The latest screenshot has an invalid coordinate map.', 'Take a fresh full-screen screenshot and retry remember_ui.');
                }
                localX = (x - map.x) / map.width;
                localY = (y - map.y) / map.height;
                if (localX < 0 || localX > 1 || localY < 0 || localY > 1) {
                    return toolErr('Landmark validation failed.', 'The normalized coordinates fall outside the latest screenshot region.', 'Use coordinates from that screenshot, transformed to full-screen normalized space for primary-screen maps; surface-local screenshots already use surface-local coordinates.');
                }
            }
            const radius = config?.regionVerifyRadius ?? 0.15;
            let sceneHash;
            let regionHash;
            let regionHashOrigin = 'node';
            try {
                if (screenshot.grounding?.annotated) {
                    regionHashOrigin = 'python';
                    const frameId = screenshot.grounding.frameId;
                    if (!screenshot.hash || !Number.isSafeInteger(frameId)) {
                        return toolErr('Landmark evidence unavailable.', 'The annotated screenshot has no retained clean-frame evidence.', 'Take a fresh screenshot and retry remember_ui before its evidence frame is evicted.');
                    }
                    sceneHash = normalizeHash(screenshot.hash);
                    if (radius > 0) {
                        regionHash = normalizeHash(await system.frameRegionHash(frameId, { x: localX, y: localY, r: radius }));
                    }
                }
                else {
                    const pixels = Buffer.from(screenshot.base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
                    sceneHash = await dhash(pixels);
                    if (radius > 0) {
                        regionHash = map
                            ? await regionDhashForMap(pixels, localX, localY, radius, map)
                            : await regionDhash(pixels, localX, localY, radius);
                    }
                }
            }
            catch (error) {
                return toolErr('Landmark evidence unavailable.', `Screenshot appearance hashing failed: ${error instanceof Error ? error.message : 'unknown error'}.`, 'Take a fresh screenshot and retry; no landmark was saved without pre-verification evidence.');
            }
            const latest = contextManager.lastImageRecord();
            if (latest?.id !== screenshot.id || latest.grounding?.sessionId !== sessionId) {
                return toolErr('Landmark evidence unavailable.', 'The screenshot was superseded while its appearance evidence was being collected.', 'Locate the element in the latest screenshot and retry remember_ui with that screenshot_id.');
            }
            const lm = uiMemory.remember(args.description, surface ? localX : x, surface ? localY : y, args.app_hint, sceneHash, regionHash, radius, regionHashOrigin, surface, display);
            if (typeof args.note === 'string' && args.note.trim()) {
                uiMemory.setTip(lm.id, args.note); // Λ 忆-5：正向附注随地标入库
            }
            return toolOk(`Landmark #${lm.id} "${lm.description}" saved.`, {
                landmark_id: lm.id,
                description: lm.description,
                normalized: lm.normalized,
                ...(lm.surface !== undefined ? { surface: lm.surface, display: lm.display, coordinate_space: 'surface_local' } : {}),
                verified_count: lm.successCount,
                screenshot_id: screenshot.id,
                pre_verifiable: Boolean(lm.regionHash) && (lm.regionRadius ?? 0) > 0 && lm.regionHashOrigin !== undefined,
            }, `Recall it later via recall_ui ("${lm.description}"), and pass the returned id as ` +
                'from_memory_id to click_mouse — the system will pre-verify the target is still in place.');
        },
    });
}
export function createRecallUiTool() {
    return defineTool({
        name: 'recall_ui',
        description: 'Recalls previously verified UI locations by natural-language query. ' +
            'Use this before searching the screen for a known element — remembered coordinates are strong priors. ' +
            // R33-d：首调预防常驻面（r27/r31 徘徊实录 —— 空手态先看 session_priors）。
            'Returns nothing until landmarks exist — check `session_priors` on your first screenshot before calling.',
        parameters: {
            query: {
                type: 'string', required: true,
                description: 'What are you looking for? e.g., "设置按钮", "search box".',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            // 场景感知召回：用当前窗口内最新截图的指纹做场景匹配加成
            const current = contextManager.lastImageRecord();
            const currentScene = current?.hash;
            const currentSurface = current?.grounding?.surface
                ?? (current?.grounding?.display !== undefined ? `host:${current.grounding.display}` : undefined);
            const hits = uiMemory.recall(args.query, 5, currentScene, currentSurface);
            if (hits.length === 0) {
                return toolOk('No matching landmarks.', { query: args.query, landmark_count: 0 }, 
                // R33-c：空手转向硬化 —— 补「存入前恒空」反重复律（r27/r31 徘徊形态
                // 的回执面收口：同查询重试零收益）。
                'Locate the element visually via take_screenshot / zoom_inspect; recall_ui stays empty until ' +
                    'remember_ui saves a landmark — do not re-query the same thing. After a verified click, ' +
                    'remember_ui will save it for future recall.');
            }
            const lines = hits.map(h => `- [${h.id}] "${h.description}"${h.appHint ? ` @${h.appHint}` : ''} ` +
                `-> (${h.normalized.x}, ${h.normalized.y}) score=${h.score} verified=${h.successCount}x` +
                (h.surface !== undefined ? ` surface=${h.surface} display=${h.display} coordinate_space=surface_local` : '') +
                ` pre_verifiable=${Boolean(h.regionHash) && (h.regionRadius ?? 0) > 0 && h.regionHashOrigin !== undefined}` +
                // 召回时效诚实：stale/decay 系 producer 已算出的先验时效信号（越旧越可能失效）
                ` stale=${h.stale} decay=${h.decay}` +
                (h.tips ? ` tip: ${h.tips}` : ''));
            return toolOk(`Recalled ${hits.length} landmark(s) for "${args.query}".`, { query: args.query, landmarks: lines }, 'These are PRIORS, not facts. Call take_screenshot to confirm the element is still there. ' +
                'Only landmarks marked pre_verifiable=true can be passed as from_memory_id to click_mouse ' +
                'for automatic appearance pre-verification; re-locate and save the others from a fresh screenshot.');
        },
    });
}
