// src/sandbox/index.ts
// D-5 沙箱执行引擎 —— DSH 插件入口（第五器官降生）。
// ΠΑΝ-39（死接线修复）：装配面已收口至 ./apply.ts 的单一装配函数
// applySandboxStack（engine.configure / sandboxLog 落盘 / 三条事件接线 /
// 四个工具注册 / 可逆清理，含宿主执行器适配层 physicalBackendHostExecutor）。
// 本文件只是 cordis 插件壳：name/inject 导出 + apply 挂线 —— 宿主组合根
//（src/index.ts）装载本插件（ctx.plugin）或直接调用 applySandboxStack 均得
// 全套装配（修复前：dsh.plugin.json entry 唯一指向根插件且根插件从不装载
// 本插件 ⇒ 装配层生产不可达，D-6/D-7 复用的 sandboxLog 永不落盘）。
// 融合注记（Δ 断桥三 × Γ 沙-2/3 × ΠΑΝ-39）：插件壳在单一装配之上追加三件
// 本地线器官 —— ① 函数通道宿主执行器（replayGate 四律闸门化，危险步走宏级
// 令牌；对象通道仍由 applySandboxStack 按 enableHostReplayExecution 开关装配，
// 函数通道在场时引擎优先取它 —— 双通道分岔见 engine.replayOnHost）；
// ② dsh.sandbox 服务增 mint 铸币面（Γ 沙-2，D-6/D-7 消费）；③ dream_search
// 工具（Γ 沙-3 —— 主插件 M6-2 另有独立注册面：沙箱缺席时 mint-only abstain，
// 本面随沙箱插件装载在场，引擎供血排练）。
// 物理法则合规：
//   一切皆插件     → 标准 apply(ctx, config)，name/inject 导出
//   依赖驱动加载   → inject 声明 tools（必需）+ dsh.cognition? / dsh.quality-doctor?（可选，
//                    缺席时引擎仍加载，排练/门禁诚实降级 —— 服务就绪后经事件自动咬合）
//   可逆注册与隔离 → 一切监听与内存资源随 ctx.effect 登记清理（Cordis 注册即效果模型）
//   事件总线通信   → 与 D-1/D-4 零直接调用，咬合只走事件（events.ts 单点收口）
//   可观测性对齐   → 沙箱独立 append-only 哈希链账本（log.ts，规范对齐 journal）
// Token 纪律：工具返回只进紧凑数字（尝试/漂移/置信度），全量证据走 reportPath 句柄。
import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { applySandboxStack, physicalBackendReplayExecutor, SHADOW_DOCTRINE } from './apply';
import type { SandboxConfig } from './types';
import { defaultReplayGateConfig, type ReplayGateConfig } from '../replayGate';
// Γ 沙-3：梦境搜索 —— 铸币世界排练 K 候选，合奏打分择优或诚实 abstain。
// 记忆铸币源（同进程父模块方向 —— 与 mint 的证据分账律一致）：
import { dreamSearch, type DreamCandidate } from '../deliberation/dreamSearch';
import { uiMemory } from '../uiMemory';
import { probeMemory } from '../probeMemory';
import type { SandboxAction } from './types';

export type { SandboxConfig } from './types';
export { SandboxEngineImpl } from './engine';
export { muscleReliability, resolveConsolidation, hasVerificationLayer } from './types';
// ΝΩ-1：宿主执行器适配层公开（装配产物可独立执法测试 —— dryRun 拒绝/黑名单
// 拦截/存证 marker 均在适配层执法，不依赖 cordis 宿主在场）。ΠΑΝ-39 后实现
// 移驻 apply.ts，此处再导出维持既有公开导入面（测试/消费方零改动）。
export { physicalBackendHostExecutor } from './apply';
export type { HostExecutorVerifyOptions } from './apply';
// ΠΑΝ-39：单一装配函数公开（宿主组合根与测试的挂线面 —— 见 apply.ts）。
export { applySandboxStack } from './apply';
export type { SandboxStackPorts, SandboxStackHandle } from './apply';

export const name = 'sandbox-execution-plugin';

// 可选依赖 '?' 语法：缺席不阻断加载，相关能力诚实降级
export const inject = ['tools', 'dsh.cognition?', 'dsh.quality-doctor?'];

export async function apply(
  ctx: Context,
  config: SandboxConfig,
  gateCfg: ReplayGateConfig & { verifyActions?: boolean } = defaultReplayGateConfig(),
): Promise<void> {
  // ΠΑΝ-39：单一装配函数挂线 —— 全套基础装配（配置执法/事件接线/四件演武
  // 工具/可逆清理）收口在 applySandboxStack；返回句柄的 dispose 与 ctx.effect
  // 登记的清理是同一函数（插件生命周期由 cordis 托管）。
  const { engine } = applySandboxStack(ctx, config);

  // Δ 纪元（断桥三）：函数通道宿主执行器接线 —— 门禁全过后，肌肉记忆经闸门化
  // 通道逐动作上真机。词表用 riskGate 出册默认值（沙箱自持配置面 —— 主插件
  // 自定义词表的属主是主配置，两轨合并属安-2 能力对象纪元，此处诚实声明）。
  // 语义：每步 replayGate 四律 → replayOne 执行 → 动作动词做死步世界判决
  //（effectVerified）→ journal 入链（thought=replay:muscle:<id> 溯源）。
  // danger 步走宏级令牌（approval_token 由 replay_on_host 工具透传）：
  // 全部 danger 步活步 ⇒ 兑现同意；任一死步 ⇒ 登记尝试不烧（V 纪元语义）。
  const effectiveGateCfg: ReplayGateConfig = {
    ...gateCfg,
    actionSpineInputHoldLifecycle: config.actionSpineInputHoldLifecycle ?? gateCfg.actionSpineInputHoldLifecycle,
    actionSpineLifecycle: config.actionSpineLifecycle ?? gateCfg.actionSpineLifecycle,
    actionSpineLifecycleDurable: config.actionSpineLifecycleDurable ?? gateCfg.actionSpineLifecycleDurable,
  };
  engine.setHostExecutor(physicalBackendReplayExecutor(effectiveGateCfg));

  // L 纪元（服务归属决策）：D-5 是 'dsh.sandbox' 的天然属主 —— 向总线自荐注册
  // 引擎视图（rehearse/recall/replay 面由 SandboxStationView 等消费方言定义）。
  // 宿主无 set 面 ⇒ 注册不成立，消费方（D-6 探测）保持既有诚实降级；决策成文。
  try {
    (ctx as any).set?.('dsh.sandbox', {
      rehearse: (chain: any) => engine.rehearse(chain),
      recall: (q: string) => engine.recallMuscleMemory(q),
      replayOnHost: (id: string, o: any) => engine.replayOnHost(id, o),
      // Γ 沙-2：铸世界面（D-6/D-7 消费 —— 真机证据 → 虚拟控件集 → 排练链）
      mint: (src: any) => engine.mintScene(src),
    });
    console.log('[Sandbox] service self-registered as dsh.sandbox (host bus accepted, mint face included).');
  } catch { /* 注册失败 = 旁路义务：消费方降级路径不变 */ }

  // Γ 沙-3（dream_search）：候选动作序列在铸币世界里排练 → 排名 + 胜者或
  // abstain。梦只裁决交互结构（点哪/顺序/输哪），绝不裁决语义后果 ——
  // 结构性平局与证据不完整都诚实弃权（梦话不当证据）。
  ctx.tools.register(defineTool({
    name: 'dream_search',
    description: SHADOW_DOCTRINE + ' Dream Search: rehearse K candidate action sequences against a virtual scene '
      + 'minted from REAL verified evidence (uiMemory landmarks x probeMemory interactivity verdicts), rank them by '
      + 'deterministic rehearsal scoring, and return the winner — or an honest ABSTAIN. Dreams judge interaction '
      + 'structure only (which control / which order / where to type); they NEVER judge semantic consequences. '
      + 'Use for risky or uncertain subtasks BEFORE touching the real machine.',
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
        description: 'Optional explicit scene JSON (VirtualWidget[]) overriding/ supplementing the minted world.',
      },
    },
    output: { schema: { type: 'string' }, render: (_a: any, v: any) => [{ type: 'text', text: v }] },
    async execute(args: any) {
      try {
        let candidates: DreamCandidate[] = [];
        try {
          const parsed = JSON.parse(String(args.candidates ?? '[]'));
          if (Array.isArray(parsed)) {
            candidates = parsed.filter((c: any) => c && typeof c.id === 'string' && Array.isArray(c.actions));
          }
        } catch { /* 坏 JSON ⇒ 空候选 ⇒ 诚实 abstain */ }

        // 铸币：真机验证过的证据 → 控件世界（成色法见 sandbox/mint）
        let scene: import('./types').VirtualWidget[] = [];
        if (args.mint_from_memory !== false) {
          const lm = uiMemory.dump().landmarks.map(l => ({
            description: l.description,
            normalized: l.normalized,
            successCount: l.successCount,
            failCount: l.failCount ?? 0,
          }));
          const probes = probeMemory.dump().entries
            .filter(e => e.verdict === 'control' || e.verdict === 'text')
            .map(e => ({ point: e.point, verdict: e.verdict as 'control' | 'text', controlType: e.controlType ?? undefined }));
          scene = engine.mintScene({ landmarks: lm, probeVerdicts: probes }).widgets;
        }
        if (typeof args.scene_widgets === 'string' && args.scene_widgets.trim()) {
          try {
            const extra = JSON.parse(args.scene_widgets);
            if (Array.isArray(extra)) scene = [...scene, ...extra];
          } catch { /* 显式场景坏 JSON ⇒ 只用铸币世界 */ }
        }

        const verdict = await dreamSearch(chain => engine.rehearse(chain), {
          task: String(args.task ?? ''),
          scene,
          candidates: candidates.map(c => ({
            id: c.id, description: String(c.description ?? ''),
            actions: c.actions as SandboxAction[],
          })),
        });
        // ΑΩ-R29 锚点方言：与主插件 dreamSearchTool 同律（判决物料收入 state_anchor）。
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
      } catch (e: any) {
        return `[Error]: dream_search failed: ${e?.message ?? e}`;
      }
    },
  }));

  console.log('[Sandbox] 5 rehearsal tools registered (rehearse_chain / recall_muscle / replay_on_host / dream_search / verify_sandbox_log).');
}
