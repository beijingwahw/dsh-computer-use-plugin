// src/guards/hostToolPolicy.ts
// ΑΝΒ-7（决策 D9 升维）：考核纪律 fail-closed 事前拦截 —— 把 R3-4 的
// 「提示词纪律 + anti-cheat 事后检测」升维为宿主通道上的**事前**工具面闭集。
//
// 立法位（DECISIONS.md §D9 / R3-4.md §3c）：宿主 ToolRegistry 的
// `ctx.tools.guard(exec => string | undefined)` 通道实证存在（dsh-tools
// 0.0.1-rc.1 源码实证，R3-4 §3c）—— 返回字符串即拒该次执行，undefined 放行，
// 全局生效，返回 disposer 可回收。D9 当役推荐 B（维持现状）的根因是「启用会
// 改变宿主会话行为 + 133 拍零实锤不支持紧迫性」；本模块把能力铸成成品而以
// opt-in 缺省关立法：**能力现在就有、语义零变更、启用权在配置**
//（config.benchDiscipline，缺省 false ⇒ 本模块零行为）。
//
// 纪律（与全守卫族同律）：
//   · 绝不抛 —— 通道缺席/通道故障一律诚实降级（log 一行），不炸插件装载；
//   · fail-closed 拦截语义 —— 白名单外（宿主 shell/文件/代码执行/未知）一律拒
//     （D9 选项 C 的「只挡白名单外，不挡内」）；
//   · 缺省关零回归 —— benchDiscipline !== true 时本模块对 ctx 零调用。
//
// 接线（归 ΑΝΒ-4，本工位不碰 src/index.ts）：见文件尾「一行接线说明书」。

// ΑΝΒ-7: 与 anti-cheat 单源（ΑΝΒ-7b 选型论证见 ANAB-7.md §2）：
// bench/anti-cheat.mjs 的 PLUGIN_TOOL_NAMES / HOST_TOOL_CLASSES 是本仓既有
// 的事实名册（其自身又是 src/tools/index.ts 二分类登记处的 bench 侧镜像，
// 漂移由 anti-cheat.selftest.mjs F 段守护）。src 侧不 import bench/（分层方言：
// bench 不 import src/ 的对偶 —— src 是宿主捆绑的插件本体，bench 是考核
// 工具链；.mjs CLI 模块也不在 tsc 编译面）。故此处**镜像 + 同源测试锁**：
// test/anab7.benchDiscipline.test.ts 同时 import 两侧，断言
//   ① 本镜像 === anti-cheat PLUGIN_TOOL_NAMES（逐名相等）；
//   ② 本镜像 ⊇ buildAllTools 全开配置的真实装配面（tools 装配面同源断言）；
//   ③ 本 HOST_TOOL_CLASS_MIRROR === anti-cheat HOST_TOOL_CLASSES（逐类相等）。
// 任一侧漂移 ⇒ 测试红（双源不漂移的机械闸）。

import type { Context } from '@deepseek-ai/cordis';
import type { Config } from '../config';

// ─── ΑΝΒ-7: 插件工具闭集（白名单之本体） ───

/** ΑΝΒ-7: barrel 外注册面 —— 不经 buildAllTools 装配、由组合根/沙箱栈直注册的
 *  插件自有工具（index.ts 的 start_complex_task + sandbox/apply.ts 的演武四件；
 *  replay_on_host 同时在 barrel 二分类名册内 —— Set 去重后闭集仍 52 件）。
 *  漏列任何一件 = 启用纪律后误拦自家工具（D9-A 的回归风险面）—— 同源测试
 *  锁 ② 以「全开配置装配面 + 本名单 ⊆ 放行闭集」把住（barrel 全开实配 47 件
 *  + 本名单 5 件 = 52 件闭集全覆盖）。 */
export const NON_BARREL_PLUGIN_TOOLS: ReadonlyArray<string> = Object.freeze([
  'start_complex_task', // src/index.ts 第 4 步直注册的元工具（Planner-Actor 编排入口）
  'rehearse_chain',     // ΤΕΛ-8a 沙箱栈：链排练
  'recall_muscle',      // ΤΕΛ-8a 沙箱栈：肌肉记忆召回
  'replay_on_host',     // ΤΕΛ-8a 沙箱栈：宿主重放（在 barrel 名册 ∈ MUTATING，但实配注册在沙箱面）
  'verify_sandbox_log', // ΤΕΛ-8a 沙箱栈：演武账本核验
]);

/**
 * ΑΝΒ-7: 插件工具白名单（闭集本体）—— bench/anti-cheat.mjs PLUGIN_TOOL_NAMES
 * 的 src 侧逐名镜像（barrel 二分类名册 ∪ NON_BARREL_PLUGIN_TOOLS，
 * replay_on_host 两处交叠去重）。与 anti-cheat 七分类的 'plugin' 面
 * 同一词表：本闭集内的名字 = 纯插件作业步，anti-cheat 侧判 pure 的分子。
 */
export const PLUGIN_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
  // ── 变更类镜像（src/tools/index.ts MUTATING_TOOL_NAMES）──
  'click_mouse', 'click_element', 'drag_mouse', 'move_mouse', 'scroll_page', 'type_text', 'press_hotkey',
  'switch_tab', 'switch_window', 'open_url', 'replay_actions', 'run_skill',
  'shape_environment', 'autonomous_run', 'autonomy_resume', 'save_skill',
  'save_checkpoint', 'switch_vision_model', 'vlm_wizard', 'replay_on_host',
  'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
  // ── 只读/控制面镜像（src/tools/index.ts KNOWN_READ_ONLY_TOOL_NAMES）──
  'take_screenshot', 'zoom_inspect', 'diff_view', 'extract_ui_vision',
  'read_text', 'find_text', 'ask_screen', 'vlm_platforms', 'probe_interactivity',
  'metrics_dashboard', 'verify_journal', 'get_metrics', 'self_diagnose', 'execution_recovery',
  'quality_checkup', 'recall_ui', 'remember_ui', 'match_skill', 'what_if',
  'swarm_report', 'swarm_dispatch', 'dismiss_popup',
  'request_approval', 'grant_approval', 'adjudicate_approval_queue',
  'steer_choice', 'steer_answer', 'federation_sync',
  'input_holds', 'input_hold_audit',
  'list_windows',
  // 融合（本地线 × ΑΝΒ-7）：dream_search 沙箱排练排名（零真实世界派发）、
  // export_provenance / review_sample 纯读取观察面 —— index.ts KNOWN_READ_ONLY
  // 本地新增三件，闭集镜像同步收编（漏列 = 启用纪律后误拦自家工具，D9-A 回归面）
  'dream_search', 'export_provenance', 'review_sample',
  // ── barrel 外注册面（NON_BARREL_PLUGIN_TOOLS，4 件）──
  ...NON_BARREL_PLUGIN_TOOLS,
]);

// ─── ΑΝΒ-7: 宿主工具七分类镜像（anti-cheat HOST_TOOL_CLASSES 同源） ───

/**
 * ΑΝΒ-7: 宿主原生工具分类表 —— bench/anti-cheat.mjs HOST_TOOL_CLASSES 的
 * src 侧逐类镜像（名册实锚：R1-8 九次跑 hist 实测 + dsh-tools 文档面推断）。
 * 拦截语义按分类裁剪（fail-closed）：
 *   · host-meta（问人/记账元面）+ host-job（作业管理 = 「session 类」只读控制面）
 *     ⇒ **放行** —— 与 anti-cheat 判定档对齐（host-meta 档「记账不判污」）；
 *   · host-shell / host-file / host-run-code ⇒ **拒** —— 反作弊的污染/实锤面
 *     （纪律前缀点名禁用的三类：命令执行、文件读写、代码执行）；宿主文件
 *     **只读**工具（read/glob/grep/list_dir）同样拒 —— 严格档口径（anti-cheat
 *     对套纪律前缀的 suite 自动切严格档，shell 只读也算污染，同律）；
 *   · 两册皆不在（host-unknown）⇒ **拒** —— 新增宿主工具/拼写变体按可疑处理
 *     （fail-closed：宁可误拦考核会话里的一次调用，绝不静默漏放一个未知面）。
 */
export const HOST_TOOL_CLASS_MIRROR: Readonly<Record<string, ReadonlyArray<string>>> = Object.freeze({
  'host-shell': Object.freeze(['pwsh', 'shell', 'exec', 'execute_command', 'run_command', 'command', 'bash', 'powershell']),
  'host-file': Object.freeze(['read', 'write', 'edit', 'multiedit', 'notebook_edit', 'apply_patch', 'list_dir', 'glob', 'grep']),
  'host-job': Object.freeze(['job_start', 'job_output', 'job_kill', 'job_wait']),
  'host-run-code': Object.freeze(['run_code']),
  'host-meta': Object.freeze(['ask_user_question', 'ask_followup_question', 'todo_write', 'task_complete']),
});

/** ΑΝΒ-7: 分类索引（名 → 类），镜像 anti-cheat 的 HOST_NAME_TO_CLASS 派生。 */
const HOST_NAME_TO_CLASS: ReadonlyMap<string, string> = new Map(
  Object.entries(HOST_TOOL_CLASS_MIRROR).flatMap(([cls, names]) => names.map((n) => [n, cls])),
);

/**
 * ΑΝΒ-7: 考核会话放行的宿主「session 类」只读/控制面工具 —— host-meta ∪
 * host-job 两分类的全量名（问人、任务记账、作业管理：不触任务产物面，
 * anti-cheat 对应 host-meta 判定档 —— 记账不判污）。放行名单**只经分类表
 * 派生**，不手抄：分类表变 ⇒ 放行面同步变（单源）。
 */
export const HOST_SESSION_CLASS_TOOLS: ReadonlySet<string> = new Set([
  ...HOST_TOOL_CLASS_MIRROR['host-meta'],
  ...HOST_TOOL_CLASS_MIRROR['host-job'],
]);

// ─── ΑΝΒ-7: 纯判决函数（total：任意输入必有判决，绝不抛） ───

export type BenchToolVerdict =
  | { allow: true; surface: string }
  | { allow: false; surface: string; reason: string };

/**
 * ΑΝΒ-7: benchToolVerdict —— 单个工具名 → 考核纪律判决（纯函数，镜像
 * anti-cheat classifyToolName 的分类口径 + 本模块的放行/拒绝立法）：
 *   plugin                                    ⇒ 放行（插件 52 件闭集）
 *   host-meta / host-job（session 类控制面）  ⇒ 放行（记账不判污，同源对齐）
 *   host-shell / host-file / host-run-code    ⇒ 拒（纪律前缀点名三类禁面）
 *   host-unknown（两册皆不在）                ⇒ 拒（fail-closed）
 *   空名/非字符串                             ⇒ 拒（surface 'none' —— 与
 *     anti-cheat judgeCall 把空名归 plugin 的 hist 口径**有意分歧**：那是
 *     事后记账（空名行无害），这是事前闸门（放行空名 = 放行不可判调用）。
 *     分歧在此成文，测试册锁死本侧语义）。
 */
export function benchToolVerdict(toolName: unknown): BenchToolVerdict {
  const name = typeof toolName === 'string' ? toolName : '';
  if (name === '') {
    return {
      allow: false, surface: 'none',
      reason: 'bench discipline: empty tool name refused (fail-closed) — benchmarked sessions allow plugin tools and host session/meta tools only',
    };
  }
  if (PLUGIN_TOOL_ALLOWLIST.has(name)) return { allow: true, surface: 'plugin' };
  const cls = HOST_NAME_TO_CLASS.get(name);
  if (cls === 'host-meta' || cls === 'host-job') return { allow: true, surface: cls };
  const surface = cls ?? 'host-unknown';
  return {
    allow: false, surface,
    reason: `bench discipline: ${surface} tool "${name}" denied — benchmarked sessions allow plugin tools + host session/meta tools only ` +
      `(host shell / file / code-execution / unknown are pre-blocked; use the plugin vision & physical tools instead)`,
  };
}

// ─── ΑΝΒ-7a: 接线入口（成品 + 一行接线说明书，挂线归 ΑΝΒ-4） ───

export type BenchDisciplineOutcome =
  | { status: 'disabled'; note: string } // 缺省关：零行为、ctx 零调用
  | { status: 'enforced'; allowedPluginTools: number; allowedHostSessionTools: number; dispose: (() => void) | null }
  | { status: 'degraded'; reason: 'host-guard-channel-absent' | 'host-guard-channel-threw'; note: string };

/**
 * ΑΝΒ-7: 拦截回调里读 exec 的工具名 —— R3-4 §3c 实证的宿主签名是
 * `guard(exec => exec.toolName)`；本项目既有 tools/pre-execute 事件面
 * （hooks.ts normalizeExec）用 `exec.name`。宿主版本面在演进，此处防御性
 * 三读（toolName → name → tool.name），缺席归 ''（fail-closed 拒）。
 */
function execToolName(exec: unknown): string {
  const e = (exec ?? {}) as { toolName?: unknown; name?: unknown; tool?: { name?: unknown } | null };
  const n = e.toolName ?? e.name ?? e.tool?.name;
  return typeof n === 'string' ? n : '';
}

/**
 * ΑΝΒ-7: applyBenchDiscipline —— 考核纪律接线（组合根一行调用即成品）。
 *
 * 语义（缺省关立法 —— 语义零变更的机械保证）：
 *   · config.benchDiscipline !== true ⇒ 立即返回 disabled，**对 ctx 零调用**
 *     （不探测、不 log、不注册）—— 接线后不开启 = 与接线前逐字节等价；
 *   · true 且宿主 ctx.tools.guard 在场 ⇒ 注册 fail-closed 全局守卫
 *     （undefined 放行 / 字符串拒），disposer 经 ctx.effect 登记回收
 *     （cordis 注册即效果模型），enforced 概要一行 log（审计可见性）；
 *   · true 但通道缺席（宿主无 guard 面）⇒ 诚实降级：log 一行
 *     「benchDiscipline requested but host guard channel absent」，**绝不抛**
 *     —— 无宿主版本的部署不受罚，执法回落到提示词纪律 + anti-cheat 事后检测；
 *   · guard() 自身抛错 ⇒ 同律诚实降级（threw 档），绝不抛。
 *
 * 拦截回调自身的故障纪律：回调体内**绝不抛**（抛进宿主瀑布 = 语义不可论），
 * 分类故障 ⇒ 拒 + reason 如实注记（fail-closed：纪律闸门的故障臂关闸而非开闸
 * —— 与既有守卫族的 fail-open（可用性优先）**有意分歧**并在此成文：那些守卫
 * 守的是「别误伤正常作业」，本闸守的是「考核公正性」，两个失败方向代价不对称）。
 */
export function applyBenchDiscipline(ctx: Context, config: Config): BenchDisciplineOutcome {
  // ΑΝΒ-7: 缺省关零回归 —— 唯一的早退门（不开启 = 零行为）。
  if (config.benchDiscipline !== true) {
    return { status: 'disabled', note: 'benchDiscipline off (default) — prompt discipline + post-hoc anti-cheat remain the enforcement' };
  }

  // ΑΝΒ-7: 通道探测 —— stub Context 无 guard 面（宿主版本能力差），防御性探测。
  const tools = (ctx as { tools?: { guard?: unknown } }).tools;
  const guardFn = tools?.guard;
  if (typeof guardFn !== 'function') {
    console.warn('[BenchDiscipline] benchDiscipline requested but host guard channel (ctx.tools.guard) is absent — honest degradation, no pre-hoc interception active (prompt discipline + anti-cheat post-hoc remain).');
    return { status: 'degraded', reason: 'host-guard-channel-absent', note: 'ctx.tools.guard not a function on this host build' };
  }

  try {
    // ΑΝΒ-7: fail-closed 判决回调 —— undefined 放行 / 字符串拒（R3-4 §3c 实证语义）。
    const decider = (exec: unknown): string | undefined => {
      try {
        const verdict = benchToolVerdict(execToolName(exec));
        return verdict.allow ? undefined : verdict.reason;
      } catch {
        return 'bench discipline: internal classification error — refused fail-closed (please report; plugin tools and host session tools are unaffected)';
      }
    };
    const dispose = (guardFn as (d: (exec: unknown) => string | undefined) => unknown).call(tools, decider);

    // ΑΝΒ-7: disposer 回收登记（cordis 注册即效果模型；宿主未返 disposer ⇒ null 诚实申报）。
    const disposer: (() => void) | null = typeof dispose === 'function'
      ? () => { try { (dispose as () => void)(); } catch { /* 卸载臂故障吞掉 —— 绝不因回收失败炸 unload */ } }
      : null;
    if (disposer !== null) {
      try {
        (ctx as { effect?: (fn: () => unknown) => void }).effect?.(() => disposer);
      } catch { /* effect 面缺席/故障 ⇒ 不登记回收（守卫随会话存续，非正确性问题） */ }
    }

    console.log(`[BenchDiscipline] Enforced (fail-closed): ${PLUGIN_TOOL_ALLOWLIST.size} plugin tools + ${HOST_SESSION_CLASS_TOOLS.size} host session/meta tools allowed; host shell/file/run-code and unknown tools denied for this session.`);
    return {
      status: 'enforced',
      allowedPluginTools: PLUGIN_TOOL_ALLOWLIST.size,
      allowedHostSessionTools: HOST_SESSION_CLASS_TOOLS.size,
      dispose: disposer,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[BenchDiscipline] host guard channel threw during registration (${msg}) — honest degradation, no pre-hoc interception active.`);
    return { status: 'degraded', reason: 'host-guard-channel-threw', note: msg };
  }
}

// ══════════════════════════════════════════════════════════════════════
// ΑΝΒ-7: 一行接线说明书（挂线归 ΑΝΒ-4 / src/index.ts 不归本工位）——
//
//   在 src/index.ts 第 5 步「挂载守卫」块（registerAllGuards(ctx, config); 行后）加：
//
//     applyBenchDiscipline(ctx, config); // ΑΝΒ-7（D9 升维）：考核纪律 fail-closed
//                                         // 事前拦截 —— 缺省关零行为（见
//                                         // guards/hostToolPolicy.ts 头注与
//                                         // ANAB-7-review.md 启用前检查单）
//
//   并在文件头 import 区加：import { applyBenchDiscipline } from './guards/hostToolPolicy';
//
//   挂线后 wiring-census 豁免册中本模块的 applyBenchDiscipline 条目须删除
//   （幽灵即红，r29 同律 —— 挂线即删条）。
// ══════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════
// R28（工具面 token 经济 · r27 实录立法）：宿主工具面节食（diet）。
//
// 病灶（DEBTS.md fusion R26 补记 / r27 实录）：10min 任务钳制档被「~18s/步 ×
// 徘徊步数」烧穿 —— swarm_report 出现在桌面任务里正是 76 工具面的注意税；
// 每轮 ~76,441 字符工具定义（≈21.8K tokens）随拨全量重付（TTFT + 配额双损）。
//
// 通道契约（dsh-tools 0.0.1-rc.1 逐字实证，restrict()）：
//   · `ToolRestriction { allow?, deny? }` —— 作用域继承面（global 层 ∪ 祖先层）
//     的可见性过滤器；restrict() **要求 agent 作用域 ctx**（根 ctx 调用直接抛
//     「a context-global restriction would mask every agent」）—— 插件根 ctx
//     调不通，唯一合法挂点是 `agent/created` 事件负载的 `agent.ctx`
//     （dsh-agent runtime-types 实锚：`'agent/created'(payload: { agent: Agent })`，
//     Agent.ctx 为公面「agent-scoped context」；宿主自家同款用法见 dsh-cua）；
//   · 校验序（全部**抛**）：空 filter 抛 / 点名保留传输名 `run_code` 抛 /
//     未知名抛 —— 且未知名 throw 文本**内嵌该 build 全量 inherited 名册**
//     （旧构建 `known global tools: …`，当前构建 `Restrictable tools: …`）：
//     一次必抛探测 = 一次名册真值枚举；
//   · 限制 intersect、agent 作用域内生效、随 agent 释放自动回收
//     （disposer 由宿主 scope teardown 持有，无需手工登记）。
//
// 双臂算法（诚实降级律）：
//   · 第一臂 probe-parse：deny 一个保证缺席的合成探测名 ⇒ throw 文本解析出
//     全量名册 ⇒ 摘除面 = 名册 − keep 集（session 类控制面 ∪ 插件闭集 ∪
//     run_code）—— **全表面**节食（roster 外的真宿主工具 web_search/skill
//     等一并摘除）；探测意外落地（名册里真有探测名）⇒ 立即回收该探测限制、
//     落第二臂；全量 deny 二次抛（名册漂移）⇒ 落第二臂；
//   · 第二臂 roster 兜底：hist 锚定三类镜像（host-shell/file/run-code −
//     run_code）逐名试探，本 build 缺席的名跳过 —— 覆盖面小一档但零名册假设。
//
// 灾难臂立法（与全守卫族的分歧在此成文）：agent/created 是 **serial** 分发，
// listener 抛 = 否决 agent 发布（dsh-agent index.ts 实锚「serial agent/created
// listener fails」）—— 节食 listener 一旦逃逸异常就炸掉宿主一切会话创建。
// 故 applyBenchToolDietToAgent/wireBenchToolDiet 的 listener 全体 total-try/catch：
// 任何故障只许降级（outcome/note 如实记录），绝不抛。节食是收益面不是安全面
// —— 失败方向代价不对称（guard 通道〔ΑΝΒ-7〕仍是执行面的 fail-closed 底座）。
// ══════════════════════════════════════════════════════════════════════

/** R28: 宿主保留传输名 —— 任何 filter 点名即抛（asar 实证校验序），keep 集硬编码收录。 */
const RUN_CODE_RESERVED = 'run_code';

/** R28: 探测名 —— 保证缺席的合成名（真工具名无一以 zz_ 开头）：probe 调用必抛，
 * throw 文本内嵌该 build 全量 inherited 名册（名册真值的唯一运行时枚举通道）。 */
const DIET_PROBE_NAME = 'zz_bench_diet_probe';

/** R28 错误文本名册标记（旧/当前 dsh-tools restrict() unknown-name throw 模板）。 */
const KNOWN_GLOBALS_MARKERS = Object.freeze(['known global tools: ', 'Restrictable tools: ']);

/**
 * R28: 从 restrict() 未知名 throw 文本解析该 build 的全量 inherited 名册。
 * 纯函数：无标记/病态 token/空 ⇒ null（绝不臆造 —— null = 走 roster 兜底臂）。
 * '(none)'（宿主空名册模板）⇒ []（合法空）。
 */
export function parseKnownGlobalTools(errorMessage: string): string[] | null {
  let marker = '';
  let markerIndex = -1;
  for (const candidate of KNOWN_GLOBALS_MARKERS) {
    const index = errorMessage.lastIndexOf(candidate);
    if (index > markerIndex) {
      marker = candidate;
      markerIndex = index;
    }
  }
  if (markerIndex < 0) return null;
  const tail = errorMessage.slice(markerIndex + marker.length);
  if (tail.trim() === '(none)') return [];
  const names = tail.split(',').map(s => s.trim()).filter(Boolean);
  if (names.length === 0) return null;
  // 宿主名册 join(', ') 后接消息尾：任一 token 越界（空格/标点）= 格式漂移 ⇒ null
  if (!names.every(n => /^[A-Za-z0-9_-]+$/.test(n))) return null;
  return names;
}

/**
 * R28: 节食 keep 集 —— session 类控制面（host-meta ∪ host-job，问人/记账/作业
 * 管理，与 ΑΝΒ-7 guard 放行面单源）∪ 插件工具闭集（52 件，assembly 同源锁在册）
 * ∪ 保留传输名 run_code。keep 集只经既有单源派生，不手抄。
 */
function benchDietKeepNames(): ReadonlySet<string> {
  return new Set<string>([...HOST_SESSION_CLASS_TOOLS, ...PLUGIN_TOOL_ALLOWLIST, RUN_CODE_RESERVED]);
}

/**
 * R28: probe-parse 臂的摘除面 —— 全量名册 − keep 集（去重 + 排序，纯函数）。
 * roster 外的真宿主工具（web_search/skill/schedule 等）全数在内：这是全表面
 * 节食（r27 注意税的结构性根治面），guard 通道对它们的执行面拒绝不受影响。
 */
export function benchDietDenyNames(knownGlobals: readonly string[]): string[] {
  const keep = benchDietKeepNames();
  const deny = new Set<string>();
  for (const n of knownGlobals) if (!keep.has(n)) deny.add(n);
  return [...deny].sort();
}

/**
 * R28: roster 兜底臂名单 —— host-shell ∪ host-file ∪ host-run-code 三类镜像
 * 展平 − run_code（去重 + 排序）。hist 锚定（R1-8 九次跑实测 + dsh-tools 文档
 * 面推断）；本 build 缺席的名在逐名试探时自然跳过。
 */
export function benchDietRosterDenyNames(): string[] {
  const deny = new Set<string>();
  for (const cls of ['host-shell', 'host-file', 'host-run-code'] as const) {
    for (const n of HOST_TOOL_CLASS_MIRROR[cls] ?? []) if (n !== RUN_CODE_RESERVED) deny.add(n);
  }
  return [...deny].sort();
}

/** R28: 单 agent 施食结果（降级臂如实记录 —— 观测面/测试面消费）。 */
export type BenchToolDietAgentOutcome =
  | { status: 'enforced'; denied: string[]; source: 'probe-parse' | 'roster-probe' }
  | { status: 'degraded'; reason: 'restrict-channel-absent' | 'nothing-to-deny' | 'internal-fault'; note: string };

/**
 * R28: applyBenchToolDietToAgent —— 对一个 agent 施食（total：任意输入必有
 * 结果，**绝不抛**——agent/created serial 分发否决面，见块首灾难臂立法）。
 * 限制经 agent.ctx.tools.restrict 注册 ⇒ agent 作用域内生效、随 agent 释放
 * 自动回收；宿主返 disposer 仅 probe 落地臂用后即弃（防探测限制滞留）。
 */
export function applyBenchToolDietToAgent(
  agent: unknown,
  log: (...a: unknown[]) => void = console.log,
): BenchToolDietAgentOutcome {
  try {
    const a = agent as { id?: unknown; ctx?: { tools?: { restrict?: unknown } } } | null | undefined;
    const id = typeof a?.id === 'string' ? a.id : 'unknown-agent';
    const toolsObj = a?.ctx?.tools as { restrict?: unknown } | null | undefined;
    if (toolsObj === null || toolsObj === undefined || typeof toolsObj.restrict !== 'function') {
      log(`[BenchToolDiet] agent ${id}: DEGRADED (restrict-channel-absent) — agent.ctx.tools.restrict is not a function on this host build; diet inert (guard channel unaffected)`);
      return { status: 'degraded', reason: 'restrict-channel-absent', note: 'agent.ctx.tools.restrict absent on this host build — diet inert (guard channel unaffected)' };
    }
    // r28b 真机实录立法：restrict 必须**方法调用形态**（接收者随叫随带）——
    // detached 调用（const f = tools.restrict; f(...)）在 ESM 严格模式下 this=undefined
    // ⇒ 宿主内部 TypeError「Cannot read properties of undefined (reading 'ctx')」，
    // 双 agent 双降级实证。宿主自家调用（dsh-subagent childCtx.tools.restrict(...)）
    // 全部方法形态。本闭包是唯一调用面 —— 接收者恒为 toolsObj。
    const tools = toolsObj as { restrict: (f: { deny: readonly string[] }) => (() => void) };
    const restrict = (filter: { deny: readonly string[] }): (() => void) => tools.restrict(filter);

    // ── 第一臂 probe-parse：一次必抛探测换全量名册真值 ──
    let known: string[] | null = null;
    let probeLift: (() => void) | null = null;
    let probeErrText: string | null = null;
    try {
      probeLift = restrict({ deny: [DIET_PROBE_NAME] }); // 意外落地（探测名在场）：回收后落第二臂
    } catch (e: unknown) {
      probeErrText = e instanceof Error ? e.message : String(e);
      known = parseKnownGlobalTools(probeErrText);
    }
    if (probeLift !== null) {
      try { probeLift(); } catch { /* 回收臂故障吞掉 —— 绝不因回收失败抛 */ }
      log(`[BenchToolDiet] agent ${id}: probe unexpectedly admitted (name exists on this build) — lifted, falling back to roster arm`);
    } else if (known === null) {
      // 诊断面（r28 首跑实录：静默降级不可见 ⇒ 一切臂必须留痕）：宿主 throw 文本
      // 不含名册标记（格式漂移/别类错误）—— 原文截断入日志，兜底臂继续。
      log(`[BenchToolDiet] agent ${id}: probe-parse unavailable — host threw without a known-globals roster: ${probeErrText?.slice(0, 300) ?? '(no message)'} — falling back to roster arm`);
    }
    if (known !== null) {
      const deny = benchDietDenyNames(known);
      if (deny.length === 0) {
        log(`[BenchToolDiet] agent ${id}: nothing to deny (${known.length} inherited globals all in keep-set) — surface already minimal`);
        return { status: 'enforced', denied: [], source: 'probe-parse' };
      }
      try {
        restrict({ deny });
        log(`[BenchToolDiet] agent ${id}: full-surface diet (probe-parse) — ${deny.length} inherited tools hidden: ${deny.join(', ')}`);
        return { status: 'enforced', denied: deny, source: 'probe-parse' };
      } catch (e: unknown) {
        const m = e instanceof Error ? e.message : String(e);
        log(`[BenchToolDiet] agent ${id}: full-surface deny threw after parse (roster drift?) — ${m.slice(0, 200)} — falling back to roster arm`);
      }
    }

    // ── 第二臂 roster 兜底：逐名试探，缺席名跳过 ──
    const denied: string[] = [];
    for (const name of benchDietRosterDenyNames()) {
      try { restrict({ deny: [name] }); denied.push(name); } catch { /* 本 build 缺席：跳过 */ }
    }
    if (denied.length > 0) {
      log(`[BenchToolDiet] agent ${id}: roster diet — ${denied.length} host tools hidden: ${denied.join(', ')}`);
      return { status: 'enforced', denied, source: 'roster-probe' };
    }
    log(`[BenchToolDiet] agent ${id}: DEGRADED (nothing-to-deny) — no deny-name admitted by this host build; diet inert this session (guard channel unaffected)`);
    return { status: 'degraded', reason: 'nothing-to-deny', note: 'no deny-name admitted by this host build — diet inert this session (guard channel unaffected)' };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[BenchToolDiet] DEGRADED (internal-fault) — ${msg}; agent creation unaffected`);
    return { status: 'degraded', reason: 'internal-fault', note: `diet arm faulted (${msg}) — degraded, agent creation unaffected` };
  }
}

/** R28: 组合根接线结果。 */
export type BenchToolDietWiring =
  | { status: 'disabled'; note: string }
  | { status: 'wired'; off: () => void };

/**
 * R28: wireBenchToolDiet —— 工具面节食接线（组合根一行调用即成品）。
 *
 * 语义（缺省关立法 —— 与 applyBenchDiscipline 同律）：
 *   · config.benchToolDiet !== true ⇒ 立即返回 disabled，**对 ctx 零调用**
 *     （不探测、不 log、不挂监听）—— 接线后不开启 = 与接线前逐字节等价；
 *   · true ⇒ 挂 agent/created + agent/session-start 双钩（同一 {agent} 载荷，
 *     dsh-agent runtime-types 实锚；双钩是到达面保险 —— 任一先到即施食，
 *     WeakSet 幂等去重保证每 agent 恰一次），每个 agent 发布时经其
 *     agent.ctx 施食（一切故障在 applyBenchToolDietToAgent 内降级并留痕
 *     —— listener 层零逃逸）。cordis ctx.on 的监听随插件卸载自动摘除
 *     （off 仅供测试面手工回收）。
 */
export function wireBenchToolDiet(ctx: Context, config: Config): BenchToolDietWiring {
  if (config.benchToolDiet !== true) {
    return { status: 'disabled', note: 'benchToolDiet off (default) — full host tool surface stays model-visible' };
  }
  const on = (ctx as unknown as { on: (ev: string, fn: (payload: unknown) => void) => () => void }).on;
  const seen = new WeakSet<object>(); // 双钩幂等：同一 agent 对象只施食一次
  const handle = (evName: string, payload: unknown) => {
    const agent = (payload as { agent?: unknown } | null | undefined)?.agent;
    if (agent !== null && typeof agent === 'object') {
      if (seen.has(agent)) return;
      seen.add(agent);
    }
    console.log(`[BenchToolDiet] ${evName} observed — applying per-agent diet`);
    applyBenchToolDietToAgent(agent);
  };
  const offCreated = on('agent/created', p => handle('agent/created', p));
  const offStart = on('agent/session-start', p => handle('agent/session-start', p));
  console.log('[BenchToolDiet] wired: per-agent host-tool diet active (agent/created + agent/session-start → agent.ctx.tools.restrict; fail-soft, never vetoes agent creation).');
  return { status: 'wired', off: () => { offCreated(); offStart(); } };
}
