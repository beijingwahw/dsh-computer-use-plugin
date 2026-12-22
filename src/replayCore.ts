// src/replayCore.ts
// Δ 纪元（战役 0 · 断桥二）：重放闸门 —— 宏重放与手工动作**逐位同律**的单一法律源。
//
// 旧债：replay_actions / run_skill / orchestrator 技能通道的宏内部每一步
// click/type 直通 system.* —— 外层工具调用虽过守卫瀑布，但守卫看见的是一次
// 「replay_actions」而非宏内的 15 次点击：riskGate 两段式凭据闸门、审批令牌、
// boundsGuard、SHA-256 链对内部步骤全部失明。一个被篡改（或重组出危险序列）
// 的技能 JSON 可以在零闸门下执行物理输入 —— 这是当时系统最大的单点安全债。
//
// 新律（与手工路径的 clickMouse/typeText/boundsGuard 同一部法律，不多不少）：
//   ① 边界律：坐标必须在 [0,1] 且为有限数（比 boundsGuard 更严 —— NaN 字符串
//      数字在重放数据里必须被拒，不静默夹取）；
//   ② 描述律：审批闸开启时，可判危险的动词（click/drag）必须携带至少一个
//      描述通道（target_description / expected_text）—— 省略即拒（同律
//      clickMouse 的「undescribed-click」：无描述 = 闸门无法审判 = 不放行）；
//   ③ 危险律：描述通道命中 danger 词 ⇒ 该步需**已授予**的一次性审批令牌
//      （request_approval → grant_approval → 携令牌重放；验收式消费语义见
//      replayGate.settleReplayApproval）；
//   ④ 凭据律：type_text 的文本命中 risk 词，或宏内先点击了敏感目标（描述命中
//      risk 词）再输入 ⇒ 拒绝 —— 凭据不该由 Agent 代劳，令牌也买不通这一条
//      （手工路径同律：typeText 的 PENDING_USER_CONSENT）；
//   ⑤ 入链律：每个被执行的内部步进入 journal 哈希链（thought 字段携带
//      replay:<origin> 溯源）；被拦截的步以 GUARD_BLOCKED 标记入链 ——
//      重放的审计面与手工动作同构，守卫裁决不可抵赖。
//
// 纯函数岛纪律：assessReplayStep / prescanReplay 纯函数（测试的确定性事实源）
// 只依赖 riskGate（零 approval/journal 副作用）—— 本模块即该纯函数岛的中性单源。
//
// 融合注（Δ 断桥二 × lint:cycle 断桥）：tools/replayActions 静态引用 prescanReplay，
// 而 replayGate.gatedReplayOne 动态 import replayActions.replayOne 作缺省执行器 ——
// 若纯函数岛与编排同居 replayGate，则 replayActions ⇄ replayGate 构成全 value 边
// 闭环（运行时循环依赖）。故纯函数岛析出至 replayCore（叶子，只依赖 riskGate）：
// replayActions → replayCore，replayGate → replayCore + 动态 replayActions，无回路。
// replayGate 再导出本岛全部符号（sandbox/skillTools/测试的既有 import 面不变）；
// ⑤ 入链律的编排落地（journal + approval + 可注入执行器）仍在 replayGate.ts。
import { matchesRiskPatterns, matchesDangerPatterns, DEFAULT_DANGER_PATTERNS, DEFAULT_RISK_PATTERNS } from './riskGate';
import { normalizePointerModifiers, type PointerModifier } from './pointerModifiers';
import type { ActiveInputHold } from './physicalExecution/contracts';
import type { CausalSpine } from './kernel/causalSpine';

/** 重放步（journal 条目 / 技能步 / 沙箱肌肉步的同构最小面） */
export interface ReplayStep {
  tool: string;
  args?: Record<string, any>;
}

/** 把现有与链内计划的键盘保持投影到每个热键，只用于安全预扫描。 */
export function projectPlannedHotkeyHolds(
  steps: ReadonlyArray<ReplayStep>,
  activeHolds: ReadonlyArray<Pick<ActiveInputHold, 'hold_id' | 'kind' | 'target'>>,
): ReplayStep[] {
  const heldKeys = new Map<string, string>();
  for (const hold of activeHolds) {
    if (hold.kind === 'key') heldKeys.set(hold.hold_id, hold.target);
  }
  return steps.map((step, index) => {
    const args = step.args ?? {};
    if (step.tool === 'hold_key' && typeof args.key === 'string') {
      heldKeys.set(`planned:${index}`, args.key);
    } else if (step.tool === 'release_hold' && typeof args.hold_id === 'string') {
      heldKeys.delete(args.hold_id);
    } else if (step.tool === 'release_all_holds') {
      heldKeys.clear();
    } else if (step.tool === 'press_hotkey' || step.tool === 'switch_tab') {
      const keys = step.tool === 'press_hotkey'
        ? (Array.isArray(args.keys) ? args.keys : [])
        : (args.direction === 'previous' ? ['ctrl', 'shift', 'tab'] : ['ctrl', 'tab']);
      return { ...step, args: { ...args, keys: [...keys, ...heldKeys.values()] } };
    }
    return step;
  });
}

export interface ReplayTargetHint {
  tool: string;
  x?: number;
  y?: number;
  surface?: string;
  clickCount?: 1 | 2;
  modifiers?: PointerModifier[];
  target_description?: string;
  keys?: string[];
}

/** Canonical human-facing replay description shared by approval hints and escrow plans. */
export function replayDescriptionOf(tool: string, a: Record<string, any>): string | undefined {
  if (tool === 'click_mouse') {
    return typeof a.target_description === 'string' && a.target_description.trim() !== ''
      ? a.target_description
      : typeof a.expected_text === 'string' && a.expected_text.trim() !== '' ? a.expected_text : undefined;
  }
  if (tool === 'press_hotkey') {
    return typeof a.context_description === 'string' && a.context_description.trim() !== ''
      ? a.context_description
      : typeof a.target_description === 'string' && a.target_description.trim() !== ''
        ? a.target_description
        : typeof a.expected_text === 'string' && a.expected_text.trim() !== '' ? a.expected_text : undefined;
  }
  return typeof a.target_description === 'string' && a.target_description.trim() !== ''
    ? a.target_description
    : undefined;
}

/** 绑定令牌的兑换形状在预检、预留与结算三面共用。 */
export function replayTargetHintOf(
  tool: string,
  a: Record<string, any>,
  descOverride?: string,
): ReplayTargetHint {
  const hint: ReplayTargetHint = { tool };
  if (tool === 'click_mouse' || tool === 'click_element') {
    if (tool === 'click_mouse') {
      if (typeof a.x === 'number' && Number.isFinite(a.x)) hint.x = a.x;
      if (typeof a.y === 'number' && Number.isFinite(a.y)) hint.y = a.y;
    }
    if (a.click_count === 1 || a.click_count === 2) hint.clickCount = a.click_count;
  }
  if (typeof a.surface === 'string') hint.surface = a.surface;
  if (tool === 'click_mouse' || tool === 'click_element' || tool === 'drag_mouse') {
    const normalized = normalizePointerModifiers(a.modifiers);
    if (normalized.ok && normalized.modifiers && normalized.modifiers.length > 0) {
      hint.modifiers = normalized.modifiers;
    }
  }
  if (tool === 'press_hotkey' && Array.isArray(a.keys)) {
    hint.keys = [...new Set(a.keys
      .filter((key): key is string => typeof key === 'string')
      .map(key => key.trim().toLowerCase())
      .filter(Boolean))].sort();
  }
  const rawDesc = typeof descOverride === 'string' && descOverride.trim() !== ''
    ? descOverride
    : replayDescriptionOf(tool, a);
  if (rawDesc !== undefined) hint.target_description = rawDesc;
  return hint;
}

/** 闸门所需的配置切片（主 Config 结构兼容；沙箱等自持插件用 defaultReplayGateConfig） */
export interface ReplayGateConfig {
  enableApprovalGate: boolean;
  dangerPatterns: string;
  riskPatterns: string;
  verifyActions?: boolean;
  allowUnverifiedDangerous?: boolean;
  dryRun?: boolean;
  actionSpineLifecycle?: boolean;
  actionSpineLifecycleAudit?: boolean;
  actionSpineLifecycleDurable?: boolean;
  actionSpineInputHoldLifecycle?: boolean;
  enableReversibilityLanes?: boolean;
  actionSpineCompensationLifecycle?: boolean;
  actionSpineCompensationWaitMs?: number;
  /** Optional digest-only causal spine shared by replay steps. */
  causalSpine?: CausalSpine;
}

/** 沙箱插件的自持配置面：词表用 riskGate 出册默认值（主插件自定义词表的属主
 *  是主配置 —— 两轨合并是安-2 能力对象纪元的工程，此处诚实声明边界）。 */
export function defaultReplayGateConfig(): ReplayGateConfig {
  return {
    enableApprovalGate: true,
    dangerPatterns: DEFAULT_DANGER_PATTERNS,
    riskPatterns: DEFAULT_RISK_PATTERNS,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dryRun: false,
    actionSpineLifecycle: false,
    actionSpineLifecycleAudit: false,
    actionSpineLifecycleDurable: false,
    actionSpineInputHoldLifecycle: false,
    enableReversibilityLanes: false,
    actionSpineCompensationLifecycle: false,
    actionSpineCompensationWaitMs: 0,
  };
}

export type ReplayBlockKind = 'bounds' | 'undescribed-click' | 'credential' | 'danger-token' | 'invalid-modifiers';

export interface ReplayGateAssessment {
  /** false = 该步被拦截（reason 为教学话术） */
  ok: boolean;
  kind?: ReplayBlockKind;
  reason?: string;
  /** 命中 danger 词（需审批令牌） */
  danger: boolean;
  /** 凭据类输入（无论令牌一律拒绝） */
  credential: boolean;
}

const PASS: ReplayGateAssessment = { ok: true, danger: false, credential: false };

/** 有限数且在 [0,1]（比 boundsGuard 严一档：NaN/Infinity/字符串数字拒收） */
function isNormalizedCoord(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

/** 宏内两段式的第一步：描述通道是否命中凭据词（命中 ⇒ 后续 type_text 按凭据拒） */
export function isSensitiveDescription(text: string | undefined, config: ReplayGateConfig): boolean {
  return !!text && matchesRiskPatterns(text, config.riskPatterns);
}

/**
 * 单步判决（纯函数）。动词分类对齐手工路径的执法面：
 *   - 坐标动词（click_mouse/drag_mouse）：边界律 + 描述律 + 危险律
 *   - type_text：凭据律（文本 risk 词；宏内敏感焦点由 prescan 的两段式追踪）
 *   - scroll_page/switch_*：放行（视口导航/窗口切换，手工路径同律不设危险闸）
 *   - press_hotkey：本纯函数岛放行 —— ReplayGateConfig 不含 hotkeyBlacklist/enableRiskGate/
 *     focusMaxAgeMs，且敏感焦点是 focusTracker 单例态（纯函数不可达）。键盘侧门三层闸
 *     （ΠΑΝ-12 黑名单/敏感粘贴/危险上下文）由执行器 replayOneTraced 的 assertActionAllowed
 *     以手工同一事实源执法（click/type/drag 亦在执行器再闸一道 —— 双轨同律，不多不少）。
 */
export function assessReplayStep(step: ReplayStep, config: ReplayGateConfig): ReplayGateAssessment {
  const a = step.args ?? {};
  if (step.tool === 'click_mouse' || step.tool === 'drag_mouse') {
    const normalized = normalizePointerModifiers(a.modifiers);
    if (!normalized.ok) {
      return {
        ok: false, kind: 'invalid-modifiers', danger: false, credential: false,
        reason: `${step.tool} modifiers invalid: ${normalized.reason}`,
      };
    }
  }
  switch (step.tool) {
    case 'click_mouse': {
      // Image-local screenshot references can only be resolved by a freshly grounded live click.
      if (a.screenshot_id !== undefined ||
          (a.coordinate_space !== undefined && a.coordinate_space !== 'full_screen' && a.coordinate_space !== 'surface') ||
          (a.coordinate_space === 'surface' &&
            (typeof a.surface !== 'string' || !/^(host:\d+|android:.+)$/.test(a.surface)))) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: 'click_mouse replay requires full_screen coordinates or an explicit surface without screenshot_id. ' +
            'Screenshot references are ephemeral; take_screenshot to re-observe and re-ground this click live via click_mouse instead of replaying an old screenshot reference.',
        };
      }
      if (!isNormalizedCoord(a.x) || !isNormalizedCoord(a.y)) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: `click_mouse 坐标非法 (x: ${a.x}, y: ${a.y}) —— 必须是 [0,1] 内的有限数。宏记录时的分辨率语境已失效或数据被篡改。`,
        };
      }
      if (a.click_count !== undefined && a.click_count !== 1 && a.click_count !== 2) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: 'click_mouse click_count must be integer 1 or 2.',
        };
      }
      const desc = typeof a.target_description === 'string' && a.target_description
        ? a.target_description
        : (typeof a.expected_text === 'string' ? a.expected_text : undefined);
      if (config.enableApprovalGate && !desc) {
        return {
          ok: false, kind: 'undescribed-click', danger: false, credential: false,
          reason: '点击步缺少描述通道（target_description / expected_text 均缺席）—— 审批闸门无法审判未描述的目标（同律手工 click_mouse）。',
        };
      }
      const danger = config.enableApprovalGate && !!desc && matchesDangerPatterns(desc, config.dangerPatterns);
      return { ok: true, danger, credential: false };
    }
    case 'drag_mouse': {
      const coords = [a.startX, a.startY, a.endX, a.endY];
      if (coords.some(v => !isNormalizedCoord(v))) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: `drag_mouse 坐标非法 (start: ${a.startX},${a.startY} end: ${a.endX},${a.endY}) —— 四值必须是 [0,1] 内的有限数。`,
        };
      }
      // 危险律③（同律手工 dragMouse 的 judgeDragFace → judgePointerFace）：描述
      // 通道仅 target_description（drag 无 expected_text 通道）；描述可选 —— 无描述
      // 拖拽照常放行（judgeDragFace 折叠 undescribed-click，不设 click 式硬前置），
      // 但描述命中 danger 词 ⇒ danger=true，由 gatedReplayOne 的 danger-token 闸消费。
      const desc = typeof a.target_description === 'string' && a.target_description
        ? a.target_description : undefined;
      const danger = config.enableApprovalGate && !!desc && matchesDangerPatterns(desc, config.dangerPatterns);
      return { ok: true, danger, credential: false };
    }
    case 'move_mouse': {
      if (!isNormalizedCoord(a.x) || !isNormalizedCoord(a.y)) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: `move_mouse 坐标非法 (x: ${a.x}, y: ${a.y}) —— 必须是 [0,1] 内的有限数。`,
        };
      }
      const durationMs = a.duration_ms ?? 0;
      if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 2000) {
        return {
          ok: false, kind: 'bounds', danger: false, credential: false,
          reason: 'move_mouse duration_ms must be a finite number from 0 through 2000.',
        };
      }
      return PASS;
    }
    case 'type_text': {
      const text = typeof a.text === 'string' ? a.text : '';
      if (matchesRiskPatterns(text, config.riskPatterns)) {
        return {
          ok: false, kind: 'credential', danger: false, credential: true,
          reason: 'type_text 文本命中凭据词 —— 凭据类输入不由 Agent 代劳（宏重放与手工路径同律，令牌不可豁免）。',
        };
      }
      return PASS;
    }
    default:
      return PASS;
  }
}

/** 粘贴和弦判定（纯函数，镜像 actionGate.normalizeHotkeyChord + judgeHotkeyFace ②
 *  的同一比对律：小写/去空白/去重后 ctrl|cmd|meta + v —— ΠΑΝ-12 凭据代输的键盘孪生）。
 *  纯函数岛自持归一（不引 actionGate 重模块，保 replayCore 只依赖 riskGate 的叶子纪律）。 */
function isPasteChord(rawKeys: unknown): boolean {
  if (!Array.isArray(rawKeys)) return false;
  const keys = [...new Set(rawKeys.map(k => String(k ?? '').trim().toLowerCase()).filter(Boolean))];
  return keys.includes('v') && (keys.includes('ctrl') || keys.includes('meta') || keys.includes('cmd'));
}

export interface ReplayPrescan {
  /** 首个被拦截的步（index + 判决）—— 宏级 fail-fast：有一步非法即整体拒发 */
  blocked: { index: number; assessment: ReplayGateAssessment } | null;
  /** 任一步命中 danger 词 ⇒ 宏需要已授予的审批令牌 */
  dangerous: boolean;
}

/**
 * 宏级预检（纯函数）—— 两段式凭据追踪在序列层完成：
 * 敏感点击/拖拽（描述命中 risk 词）之后的 type_text 与粘贴和弦（ctrl/cmd/meta+v）
 * 按凭据拒绝（保守方向：一旦敏感焦点入场，宏内后续输入/粘贴全部按凭据对待 ——
 * 宁误拦不漏拦）。drag 同律（ΠΑΝ-13）：手工 dragMouse 终点登记 sensitiveEnd ⇒ 后续
 * type 被焦点臂拦截；重放执行器直派 system.dragMouse 不登记 focusTracker，故序列层
 * 必须在此覆盖 drag 终点描述，否则 drag(敏感)→type 双闸皆盲（凭据律④「手工同律」缺口）。
 * 粘贴键盘孪生同律（ΠΑΝ-12②）：手工 judgeHotkeyFace 拦 ctrl+v × 敏感焦点，执行器
 * 焦点臂在纯重放恒死（不登记 focusTracker），故序列层亦须覆盖敏感焦点上的粘贴和弦。
 */
export function prescanReplay(steps: readonly ReplayStep[], config: ReplayGateConfig): ReplayPrescan {
  let blocked: ReplayPrescan['blocked'] = null;
  let dangerous = false;
  let sensitiveFocus = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const a = step.args ?? {};
    if (step.tool === 'click_mouse') {
      const desc = typeof a.target_description === 'string' && a.target_description
        ? a.target_description
        : (typeof a.expected_text === 'string' ? a.expected_text : undefined);
      if (isSensitiveDescription(desc, config)) sensitiveFocus = true;
    } else if (step.tool === 'drag_mouse') {
      // ΠΑΝ-13 同律：drag 终点描述命中凭据词 ⇒ 敏感焦点（手工 dragMouse sensitiveEnd）。
      // 描述通道仅 target_description（drag 无 expected_text —— 同 assessReplayStep）。
      const desc = typeof a.target_description === 'string' && a.target_description
        ? a.target_description : undefined;
      if (isSensitiveDescription(desc, config)) sensitiveFocus = true;
    }
    let assessment = assessReplayStep(step, config);
    if (step.tool === 'type_text' && assessment.ok && sensitiveFocus) {
      assessment = {
        ok: false, kind: 'credential', danger: false, credential: true,
        reason: '宏内两段式：先点击了敏感目标（描述命中凭据词）再输入 —— 凭据代输拒绝（手工路径 riskGate 同律）。',
      };
    }
    if (step.tool === 'press_hotkey' && assessment.ok && sensitiveFocus && isPasteChord(a.keys)) {
      assessment = {
        ok: false, kind: 'credential', danger: false, credential: true,
        reason: '宏内两段式（键盘孪生）：敏感焦点（点击/拖拽描述命中凭据词）上的 ctrl/cmd+v 粘贴 —— 凭据代输拒绝（手工 judgeHotkeyFace ② 同律，令牌不可豁免）。',
      };
    }
    if (!assessment.ok && !blocked) blocked = { index: i, assessment };
    if (assessment.danger) dangerous = true;
  }
  return { blocked, dangerous };
}
