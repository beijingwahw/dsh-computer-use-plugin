// src/tools/dreamSearchTool.ts
// M6-2（adv-10 修复）：dream_search 主插件注册面 —— 无论沙箱插件是否被
// 宿主装载，该工具始终可用。逻辑委托 sandbox/mint + deliberation/dreamSearch
// 单源（与沙箱插件版完全同律——这是注册面的扩展，不是实现的重写）。
//
// 与沙箱插件的分工：沙箱插件在场时提供完整排练引擎（rehearse/recall/
// replay_on_host/verify_sandbox_log）；本面只暴露 dream_search 这一个
// 模型侧入口（候选输入 → 排练 → 排名/abstain），引擎经 ensureSandbox()
// 懒获取。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { dreamSearch } from '../deliberation/dreamSearch.js';
import { mintVirtualScene } from '../sandbox/mint.js';
import { uiMemory } from '../uiMemory.js';
import { probeMemory } from '../probeMemory.js';
/** 懒获取沙箱引擎（主插件不持排练状态——在场则用，缺席则 mint-only abstain） */
async function ensureSandboxRehearse() {
    try {
        const svc = globalThis.__dsh_sandbox_engine;
        if (svc && typeof svc.rehearse === 'function')
            return svc.rehearse;
        return null;
    }
    catch {
        return null;
    }
}
export function createDreamSearchTool(config) {
    return defineTool({
        name: 'dream_search',
        description: 'Dream Search: rehearse K candidate action sequences against a virtual scene minted from ' +
            'REAL verified evidence (uiMemory landmarks x probeMemory interactivity verdicts), rank them by ' +
            'deterministic rehearsal scoring, and return the winner — or an honest ABSTAIN. ' +
            'Dreams judge interaction structure only (which control / which order / where to type); ' +
            'they NEVER judge semantic consequences. Use for risky or uncertain subtasks BEFORE touching the real machine.',
        parameters: {
            task: { type: 'string', required: true, description: 'The subtask the candidates claim to accomplish.' },
            candidates: {
                type: 'string', required: true,
                description: 'JSON array of candidates: [{"id":"a","description":"open via Start menu","actions":[' +
                    '{"kind":"click_mouse","args":{"x":0.5,"y":0.5},"expect":{"kind":"menu_open"}}]}]. ' +
                    'kinds: click_mouse|type_text|scroll_page|press_hotkey|drag_mouse|switch_tab|switch_window|noop.',
            },
            mint_from_memory: {
                type: 'boolean',
                description: 'Mint the scene from uiMemory + probeMemory (default true). Scene is empty without verified evidence.',
            },
            scene_widgets: {
                type: 'string',
                description: 'Optional explicit scene JSON (VirtualWidget[]) overriding/supplementing the minted world.',
            },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
        async execute(args) {
            try {
                let candidates = [];
                try {
                    const parsed = JSON.parse(String(args.candidates ?? '[]'));
                    if (Array.isArray(parsed)) {
                        candidates = parsed.filter((c) => c && typeof c.id === 'string' && Array.isArray(c.actions));
                    }
                }
                catch { /* 坏 JSON ⇒ 空候选 ⇒ 诚实 abstain */ }
                // 铸币：真机验证过的证据 → 控件世界
                let scene = [];
                if (args.mint_from_memory !== false) {
                    const lm = uiMemory.dump().landmarks.map(l => ({
                        description: l.description,
                        normalized: l.normalized,
                        successCount: l.successCount,
                        failCount: l.failCount ?? 0,
                    }));
                    const probes = probeMemory.dump().entries
                        .filter(e => e.verdict === 'control' || e.verdict === 'text')
                        .map(e => ({ point: e.point, verdict: e.verdict, controlType: e.controlType ?? undefined }));
                    scene = mintVirtualScene({ landmarks: lm, probeVerdicts: probes }).widgets;
                }
                if (typeof args.scene_widgets === 'string' && args.scene_widgets.trim()) {
                    try {
                        const extra = JSON.parse(args.scene_widgets);
                        if (Array.isArray(extra))
                            scene = [...scene, ...extra];
                    }
                    catch { /* 显式场景坏 JSON ⇒ 只用铸币世界 */ }
                }
                // 引擎：沙箱在场则排练；缺席则 mint-only abstain（诚实降级）
                const rehearse = await ensureSandboxRehearse();
                // 引擎缺席 ⇒ 降级排练桩（一切 degraded ⇒ 合奏分 ≤0.3 ⇒ 诚实 abstain）
                const degradedRehearse = async () => ({
                    chainId: 'no-engine', snapshotId: 'none', verdict: 'degraded',
                    steps: [], failedAtIndex: null, score: 0,
                    verificationLayers: [], totalLatencyMs: 0, chainTip: '',
                    reportPath: '', createdAt: Date.now(), budgetMs: 0,
                });
                const verdict = await dreamSearch(rehearse ?? degradedRehearse, {
                    task: String(args.task ?? ''),
                    scene,
                    candidates: candidates.map(c => ({
                        id: c.id, description: String(c.description ?? ''),
                        actions: c.actions,
                    })),
                });
                // ΑΩ-R29 锚点方言：判决物料收入 state_anchor（三键 {status, state_anchor,
                // next_step} —— 与沙箱插件版同律；旧顶层散键方言收编，普查豁免册不留幽灵）。
                return JSON.stringify({
                    status: verdict.decidable ? 'SUCCESS' : 'ACTION_REQUIRED',
                    state_anchor: {
                        decidable: verdict.decidable,
                        winner: verdict.winner,
                        reason: verdict.reason,
                        ranking: verdict.ranking.map(r => ({
                            id: r.id, score: r.score, verdict: r.verdict,
                            steps: `${r.stepsPassed}/${r.stepsTotal}`, failed_at: r.failedAtIndex,
                            expectation_met: r.expectationMet,
                            layers: r.layers.join(','), does: r.description.slice(0, 80),
                        })),
                        scene_widgets: scene.length,
                    },
                    next_step: verdict.decidable
                        ? `Execute candidate "${verdict.winner}" on the REAL machine (its interaction structure is dream-verified; verify semantics there).`
                        : 'ABSTAINED — dreams cannot decide this. Explore on the real machine (take_screenshot / find_text), then either re-dream with sharper candidates or act with verification.',
                }, null, 2);
            }
            catch (e) {
                return `[Error]: dream_search failed: ${e?.message ?? e}`;
            }
        },
    });
}
