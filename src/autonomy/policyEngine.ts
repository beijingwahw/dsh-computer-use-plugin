// src/autonomy/policyEngine.ts
// 纪元 Φ（Φ-3 自主判断中枢）：给定世界快照与目标进度，裁决下一步动作。
//
// 定位：自主智能环的「意志」—— 不执行、只决策。输入 Φ-2 的世界快照与 Φ-1 的
// 目标状态，输出一个自带理据（rationale）、预期效应（expectedEffect）、效用
// （utility）与风险分层（riskTier）的 PolicyAction，交执行层落地、Φ-4 验证层核对。
//
// 决策铁律（与全仓一致）：
//   1. 确定性优先 —— 七级决策序逐级裁决、先到先得（详见 decide 的 JSDoc）；
//      云脑只在元素匹配「低置信或并列」时被咨询一次，失败即回退确定性选择。
//   2. 绝不抛异常 —— 任何内部异常收敛为 escalate 决策（degraded:true）。
//   3. 可审计 —— 每个动作自带一句中文 rationale 与预期效应，喂给验证层与人类。
//   4. 零新增依赖 —— 分词/匹配自带轻量实现（中文 2-gram + 英文单词），不复用
//      fuzzy.ts（那是对 OCR 逐字噪声的编辑距离容错，语义与此处不同）。
//   5. 分词结果有界缓存（纪元 Δ）—— GoalSpec 关键词按对象 WeakMap 缓存、字符串
//      分词走 1024 条上限的 Map：同输入同输出（行为透明），跨步复用的判据/标签/
//      技能描述零重算；缓存数组只读共享，调用方不得原地修改。
//   6. 并列破平（纪元 Η-4）—— 判据匹配得分并列带（差 < tieGap，与 uncertain 判据
//      同带）内的候选用 Φ-9 反事实效用分（counterfactual.scoreOptions 真实 API：
//      U = 0.5·progress + 0.3·info − 0.2·risk，重复动作折价含内）择优；效用并列取
//      信息增益高者、再并列取带内输入次序（确定性稳定序兜底，同输入同输出）——
//      效用全并列时保持旧确定性排序（得分→元素置信→原序）逐字节不变。
import { getGlmClient, isGlmConfigured, type GlmClient } from '../vlm/glmClient';
import type { SnapshotElement, WorldSnapshot } from './worldSnapshot';
import type { CriterionStatus, GoalProgress, GoalSpec } from './goalState';
import type { CapabilityRouteSummary } from './capabilityRouter';
import type { ObservationBudgetReason, ObservationBudgetSnapshotInput } from './observationBudget';
import type { ContinuationExecutionContext } from './continuationCarriers';
import type { ContinuationCompactionSummary } from './continuationCompaction';
import type { WorkflowStageSummary } from './workflowStageGraph';
import type { StageContract } from './stageContract';
import type { CommitContractSummary } from './commitContracts';
import type { DecisionStateSummary } from './decisionState';
import type { EodaSummary } from './eodaLedger';
import type { SemanticUpdateArbitrationSummary } from './semanticUpdateArbitration';
import { kernelRegistry } from '../kernel/registry';

// ─── 契约类型（Φ 纪元行动词汇表） ───

/** 动作种类 —— 本中枢发出 click/hotkey/scroll/inspect 等动作；type/drag 由判据语义产生，
 *  wait 与输入保持面供规划层或外部策略经同一执行契约扩展。 */
export type AutonomyActionKind =
  | 'hover'
  | 'focus'
  | 'click'
  | 'type'
  | 'scroll'
  | 'hotkey'
  | 'drag'
  | 'inspect'
  | 'ask_vlm'
  | 'zoom_inspect'
  | 'switch_window'
  | 'recall_skill'
  | 'mcp_invoke'
  | 'cli_invoke'
  | 'wait'
  | 'escalate'
  | 'declare'
  | 'hold_key'
  | 'hold_mouse'
  | 'release_hold'
  | 'release_all_holds'
  | 'input_holds'
  | 'input_hold_audit';

/** 一次政策裁决产出的动作 —— rationale / expectedEffect 恒为非空中文 */
export interface PolicyAction {
  kind: AutonomyActionKind;
  /** 世界坐标系内的动作落点（click / 弹窗确认点击时必有） */
  target?: {
    bbox: { x0: number; y0: number; x1: number; y1: number };
    center: { x: number; y: number };
    label: string;
  };
  /** 动作参数（如 {keys:['esc']}、{direction:'down'}、{criterion:...}） */
  payload?: Record<string, unknown>;
  /** 一句中文：为什么选这个动作（人类审计与日志主料） */
  rationale: string;
  /** 预期变化（中文，喂给 Φ-4 验证层做前后对照） */
  expectedEffect: string;
  /** 效用估计 0..1（决策序各级有约定基线，见 decide JSDoc） */
  utility: number;
  /** 风险分层：benign 无害 / sensitive 需留意 / destructive 破坏性（执行层风险闸门的预分类） */
  riskTier: 'benign' | 'sensitive' | 'destructive';
  /**
   * Secret-safe recovery binding marker. It is intentionally persisted with a
   * serialized action, while the live proof remains process-local. A restored
   * marker without its live binding must fail closed instead of becoming an
   * ordinary action after a restart or queue replay.
   */
  recoveryBinding?: {
    version: 1;
    processEpoch: string;
    stage: number;
    stageIdDigest: string;
    planDigest: string;
    workflowDigest: string;
    taskRevision: number;
    foldedAt: number;
    surfaceDigest: string | null;
  };
}

/** 一步执行后的世界反馈（由 Φ-4 验证层标注回灌 history） */
export type StepOutcome = 'progress' | 'no_effect' | 'regress' | 'error';

/** Secret-safe recovery summary available to custom policies after the recovery gate. */
export interface PolicyRecoverySummary {
  lifecycleId: string;
  runId: string;
  classification: 'interrupted-post-boundary';
  recommendedAction: 're-perceive-same-surface';
  actionKey?: string;
  dangerous: false;
  surface?: string;
  firstAt: number;
  lastAt: number;
}

/** decide 的全部输入 —— 一次世界状态 + 目标状态 + 行动史 + 可选技能与预算 */
export interface PolicyContext {
  /** Descriptive feedback from the last execution, never a capability to repeat it. */
  causalFeedback?: Readonly<import('./causalRun').CausalFeedback>;
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  goal: GoalProgress;
  history: Array<{ action: PolicyAction; outcome: StepOutcome }>;
  /** 上一轮 ask_vlm 的答案；只供本轮决策消费一次。 */
  vlmAdvice?: string;
  /** 已消费的外部任务语义更新；保留来源与正文，供重规划与审计。 */
  semanticUpdates?: readonly import('./semanticUpdates').TaskSemanticUpdate[];
  /** 恢复闸门已确认的秘密安全中断摘要；内置 policy 忽略，自定义 policy 可消费。 */
  recovery?: readonly PolicyRecoverySummary[];
  /** Opt-in long-horizon task-state summary; built-in policy ignores it, custom policies may consume it. */
  taskState?: {
    revision: number;
    unmetCriteria: string[];
    activeConstraints: string[];
    staleFacts: number;
    pendingCheckpoints: number;
  };
  /** Latest opt-in capability route; built-in policy ignores it, custom policies may consume it. */
  capabilityRoute?: CapabilityRouteSummary;
  /** Opt-in observation-action budget summary; built-in policy ignores it, custom policies may consume it. */
  observationBudget?: ObservationBudgetSnapshotInput;
  /** Opt-in evidence-bound continuation context; built-in policy ignores it, custom policies may consume it. */
  continuation?: ContinuationExecutionContext;
  /** Opt-in continuation-compaction integrity summary; built-in policy ignores it, custom policies may consume it. */
  continuationCompaction?: ContinuationCompactionSummary;
  /** Opt-in evidence-bound workflow stage summary; built-in policy ignores it, custom policies may consume it. */
  workflowStages?: WorkflowStageSummary;
  stageContract?: StageContract;
  /** Opt-in secret-safe transactional commit summary; built-in policy ignores it, custom policies may consume it. */
  commitContracts?: CommitContractSummary;
  /** Opt-in secret-safe decision-sufficient-state summary; built-in policy ignores it, custom policies may consume it. */
  decisionState?: DecisionStateSummary;
  /** Opt-in secret-safe EODA temporal summary; built-in policy ignores it, custom policies may consume it. */
  eoda?: EodaSummary;
  /** Opt-in secret-safe semantic-update batch arbitration summary; custom policies may consume it. */
  semanticUpdateArbitration?: SemanticUpdateArbitrationSummary;
  skills?: Array<{ id: string; description: string; reliability: number }>;
  budgetRemaining?: { steps: number; ms: number };
  /**
   * ΠΑΝ-60（多 pilot 隔离）：本决策所属的 pilot 域键（非空串 ⇒ 破平带的评分
   * 上下文携带该键，世界模型只读面回落按域取接线；缺席 ⇒ 最近登记域 —— 单
   * pilot 语义零回归）。由闭环驱动器（autoPilot policyDecide）从 deps.pilotId
   * 透传；不设此键的既有调用方逐字节不变。
   */
  pilotId?: string;
}

/** 一次裁决的产出：动作 + 置信/降级标记（note 记录云脑裁决或回退原因） */
export interface PolicyDecision {
  action: PolicyAction;
  /** true = 本地确定性证据不足（匹配低置信或候选并列），已请云脑仲裁或待仲裁 */
  uncertain: boolean;
  /** true = 决策管线降级（云脑咨询失败回退 / 云脑未配置 / 内部异常） */
  degraded: boolean;
  note?: string;
  /**
   * ΝΩ-10（候选透出）：② 级裁决随行携带的排名候选清单（breakTieBand 后的前
   * 3-8 名、与真实点击动作同构 —— 供岔路账消费，autoPilot 侧接线）。仅 ② 级
   * 判决产出（候选存在时）；其余各级缺席（undefined）—— 消费方按缺席回退。
   * 首位为确定性最佳（云脑改选时 action 可与 candidates[0] 不同）。
   */
  candidates?: PolicyAction[];
}

/** 构造选项 —— client 注入假件供测试；useVlmWhenUncertain 缺省 true（不确定即咨询，云脑只在此刻介入） */
export interface PolicyEngineOptions {
  /** Installed only after window-bound native preflight. */
  matchesNativePlan?: (goal: string, criteria: readonly string[], current: string) => boolean;
  client?: GlmClient;
  useVlmWhenUncertain?: boolean;
  resolveNative?: (ctx: PolicyContext, criterion: string, name: string) => Promise<PolicyDecision>;
  resolveIcon?: (ctx: PolicyContext, criterion: string, target: string) => Promise<PolicyDecision>;
}

// W6-1（doctor 债清偿·smell.over-engineering）：常量 + 纯函数工具区（分词/缓存/
// 词法风险预分类/候选构建/并列破平/僵局探测/提示词铸造）逐字节搬至
// ./policyEngineUtil —— 导入面不变（extractGoalKeywords 原位再导出）。
export { extractGoalKeywords } from './policyEngineUtil';
import {
  BUDGET_MS_LOW, BUDGET_STEPS_LOW, MATCH_CONFIDENT, POPUP_CONFIRM_RE, TIE_GAP, VLM_CANDIDATE_CAP,
  buildCandidates, buildPickPrompt, breakTieBand, candidatesToActions, centerInPopupHabitat,
  classifyClickRisk, clamp01,
  composeTypeOrDragAction, detectStagnation, digestHas, extractGoalKeywords, nextSwitchKind,
  normalizeWs, round2, skillOverlap, tokenizeCached, unmetCriteria,
} from './policyEngineUtil';
import type { ScoredCandidate } from './policyEngineUtil';
import { originalClick, resolveClick } from './clickTarget';
import type { TargetMatch } from './namedTarget';
import { menuOccluded } from './menuOcclusion';
import { menuCaption, weakReading, word } from './ocrCaption';
import { inCorner } from './clickPosition';
import { requestsCaption } from './ocrSubject';
import { actionSignature } from './counterfactual';
import { isBrowserCriterion } from './browserGoal';
import { selectionCriterion, nativeCriterionTarget, iconCriterionTarget, isClickCriterion, isFileSelectionCriterion, isHotkeyCriterion, isTypeCriterion, isScrollCriterion, parseHotkeyCriterion, parseTypeCriterion, parseScrollCriterion } from './criteriaEval';

// ─── 决策中枢 ───

function advisedClickLabel(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const text = value.trim().slice(0, 1000);
  if (/无法|不能|不可|没法|无需|不必|不建议|不确定|不清楚|未知|不知道|未见|未找到|找不到|不要|请勿|勿|避免|禁止|不准|拒绝|不应|不该|不宜|未确认|不是|并非|(?:不|未|没|无需|无须|不必|不用|别|非|莫|勿|禁止|拒绝|避免)\s*(?:需要|须|需|必须|应该|应|要)?\s*(?:点击|单击|点按|click)|不得(?=\s*(?:点击|单击|点按|click))|do\s+not|don['’]t|shouldn['’]t|cannot|can['’]t|unable|avoid|never|not\b|no\s+(?=(?:need\s+to\s+)?click)|uncertain|unknown|unclear/i.test(text)) {
    return null;
  }
  let parsed: unknown;
  let json = false;
  const structured = /[{}]/.test(text) || /\[(?=\s*(?:["'{]|\]))/.test(text);
  try {
    parsed = JSON.parse(text);
    json = true;
  } catch {
    if (structured) return null;
    // 纯自然语言建议走下方保守点击句式解析。
  }
  if (json) {
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const v = parsed as Record<string, unknown>;
    const allowed = new Set(['kind', 'action', 'label', 'status', 'state', 'certainty',
      'confirmed', 'shouldClick', 'should', 'recommend', 'recommended', 'ok', 'click']);
    if (Object.keys(v).some(key => !allowed.has(key))) return null;
    const kinds = [v.kind, v.action].filter(x => x !== undefined);
    if (kinds.length === 0 || kinds.some(x => x !== 'click')) return null;
    const qualifiers = [v.status, v.state, v.certainty].filter(x => x !== undefined);
    const affirmative = new Set(['confirmed', 'certain', 'ok', 'success', 'recommended', '明确', '确定']);
    const affirmativeBooleans = [v.confirmed, v.shouldClick, v.should, v.recommend, v.recommended, v.ok, v.click]
      .filter(x => x !== undefined);
    if (qualifiers.some(x => typeof x !== 'string' || !affirmative.has(x.trim().toLowerCase()))
      || affirmativeBooleans.some(x => x !== true)) return null;
    if (typeof v.label !== 'string' || v.label.trim() === '') return null;
    return v.label.trim().slice(0, 80);
  }
  const quotedLabels = [...text.matchAll(/[「“"'《]([^」”"'》\n]{1,80})[」”"'》]/g)]
    .map(match => normalizeWs(match[1]).toLowerCase());
  if (new Set(quotedLabels).size > 1) return null;
  const outsideQuotes = text.replace(/[「“"'《][^」”"'》\n]*[」”"'》]/g, ' ');
  if (/(?:或|或者|还是|要么|抑或|然后|接着|随后|之后|稍后|待会儿?|过一会儿?|稍候|\bthen\b|\bafter\b|\blater\b|\bafterwards?\b|\bsubsequently\b|(?:并|且|[，,])\s*(?:输入|键入|等待|拖|滚动|按|回车|type|wait|drag|scroll|press)|\b(?:type|wait|drag|scroll|press|enter)\b|键入|输入(?!框)|[；;。！？!?\n]\s*(?:再|然后|接着|随后|之后|按|输入|键入|点击|单击|点按|等待|滚动|拖|press|type|wait|drag|scroll|enter|click)|再\s*(?:点击|单击|点按|按|输入|键入|等待|滚动|拖|press|type|wait|drag|scroll|enter|click)|按\s*(?:回车|enter)|回车)/i.test(outsideQuotes)) return null;
  const matches = [...text.matchAll(/(点击|单击|点按|\bclick\b)\s*(?:一下|on\s+)?[「“"'《]?([^」”"'》\n，。；;!?！？]{1,60})/gi)];
  const labels = matches.map(match => match[2].trim()
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/\s*(?:按钮|button)$/i, '')
    .trim())
    .filter(label => label !== '');
  if (matches.length !== 1 || labels.length === 0 || new Set(labels.map(label => normalizeWs(label).toLowerCase())).size !== 1) {
    return null;
  }
  return labels[0].slice(0, 80);
}

function advisedClickTarget(
  elements: SnapshotElement[],
  advice: unknown,
  width: unknown,
  height: unknown,
): SnapshotElement | null {
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0
    || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return null;
  const needle = normalizeWs(advisedClickLabel(advice) ?? '').toLowerCase();
  if (needle.length < 2) return null;
  const finitePoint = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  const exactMatches = elements.filter(e => e.interactive === true && typeof e.label === 'string'
    && normalizeWs(e.label).toLowerCase() === needle);
  if (exactMatches.length !== 1) return null;
  const target = exactMatches[0];
  if (!target.bbox || !target.center) return null;
  const { x0, y0, x1, y1 } = target.bbox;
  if (![x0, y0, x1, y1, target.center.x, target.center.y].every(finitePoint)) return null;
  if (x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0 || x1 > width || y1 > height
    || target.center.x < x0 || target.center.x > x1
    || target.center.y < y0 || target.center.y > y1) return null;
  return target;
}

/**
 * Φ-3 自主判断中枢 —— 无状态、确定性优先、绝不抛异常。
 *
 * decide() 的七级确定性决策序（先到先得，每级 rationale 见实现）：
 *  ① 弹窗优先：popups 非空 ⇒ 点弹窗内确认类元素（label 命中 确认/确定/同意/
 *     允许/继续/是/ok/allow/yes）或按 Esc（payload {keys:['esc']}），utility 0.9；
 *  ② 判据匹配点击：未 met 判据关键词与元素标签重合（覆盖率打分）且
 *     interactive !== false ⇒ click 最佳候选，utility = 元素 confidence；
 *     ΝΩ-10 ②′（紧邻 ② 之前）：判据含「输入/填/enter/密码」语义锚词且匹配候选
 *     为 role=input ⇒ type（payload.text 取判据引号内容或合格后缀）；判据含
 *     「拖/移动到」且两个引号落点可在快照锚定 ⇒ drag。拿不准不产（保守窄门，
 *     ② 点击与 escalate 兜底仍在）。
 *  ③ 文本宣称：无元素匹配但 textDigest 已含某判据全部关键词 ⇒ declare
 *     （宣称达成，交验证层核对），utility 0.6；
 *  ④ 僵局切换（ΝΩ-10 三级退避）：尾部同类动作连续 ≥2 次 no_effect ⇒
 *     scroll（{direction:'down'}）→ inspect（聚焦区域放大）→ hotkey Tab
 *     焦点周游 三级轮换，utility 0.5；
 *  ⑤ 技能召回：skills 描述与目标关键词重合 ⇒ recall_skill，
 *     utility = reliability × 0.8；
 *  ⑥ 预算升级：剩余步数 ≤2 或剩余毫秒 ≤15000 ⇒ escalate，utility 0.4；
 *  ⑦ 云脑兜底：ask_vlm（uncertain:true，utility 0.3，动作本身由执行层持图
 *     发问）；若云脑未配置（无注入 client 且 isGlmConfigured()=false）⇒
 *     escalate（degraded:true，utility 0.3）。
 *
 * 不确定判定（仅 ②）：最佳候选得分 <0.55 或与次佳差 <0.05 ⇒ uncertain；
 * 此时若 useVlmWhenUncertain 且云脑可用，用 client.chatJson 问一次
 * 「给定目标与元素标签列表，该点哪个 index」（纯文本对话，输出 {index, reason}），
 * 命中 ⇒ 用云脑选择；越界/失败/异常 ⇒ 回退确定性最佳选择并标 degraded:true。
 */
export class PolicyEngine {
  private readonly injectedClient: GlmClient | undefined;
  private readonly useVlmWhenUncertain: boolean;
  private readonly matchesNativePlan: PolicyEngineOptions['matchesNativePlan'];
  private readonly resolveNative: PolicyEngineOptions['resolveNative'];
  private readonly resolveIcon: PolicyEngineOptions['resolveIcon'];

  constructor(options: PolicyEngineOptions = {}) {
    this.injectedClient = options?.client;
    this.resolveNative = options?.resolveNative;
    this.matchesNativePlan = options?.matchesNativePlan;
    this.resolveIcon = options?.resolveIcon;
    // 缺省 true：不确定即咨询 —— 云脑只在这一刻介入，其余时刻全确定性
    this.useVlmWhenUncertain = options?.useVlmWhenUncertain !== false;
  }

  /** 解析可用云脑：注入 client 优先，其次全局单例（须已配置）；注入了未配置的真 client 视同未配置 */
  private resolveClient(): GlmClient | null {
    try {
      const c = this.injectedClient ?? (isGlmConfigured() ? getGlmClient() : null);
      if (!c) return null;
      if ((c as { configured?: boolean }).configured === false) return null;
      return c;
    } catch {
      return null;
    }
  }

  /**
   * 云脑选点咨询（只问一次）：候选列表 index → {index, reason}。
   * 越界 / 非法 / 调用失败 / 抛异常 ⇒ { picked:null, note:回退原因 }，绝不抛。
   */
  private async consultVlmPick(
    client: GlmClient,
    goalText: string,
    unmetTexts: string[],
    candidates: ScoredCandidate[],
  ): Promise<{ picked: ScoredCandidate | null; note: string }> {
    const labels = candidates.map(c =>
      typeof c.element.label === 'string' ? c.element.label : '',
    );
    const prompt = buildPickPrompt(goalText, unmetTexts, labels);
    try {
      const res = await client.chatJson<{ index?: unknown; reason?: unknown }>({
        images: [], // 快照不含像素，纯文本语义仲裁（协议允许空图对话）
        prompt,
        temperature: 0.1,
        maxTokens: 512,
      });
      if (!res.ok) {
        return { picked: null, note: `云脑咨询失败（${res.error ?? '未知错误'}），回退确定性最佳匹配` };
      }
      const v = res.value;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return { picked: null, note: '云脑回复非 JSON 对象，回退确定性最佳匹配' };
      }
      const idx = (v as { index?: unknown }).index;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= candidates.length) {
        return { picked: null, note: `云脑给出的 index 越界（${String(idx)}），回退确定性最佳匹配` };
      }
      const reason = String((v as { reason?: unknown }).reason ?? '').slice(0, 80);
      return { picked: candidates[idx], note: reason || '点击该候选最有利于推进目标' };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { picked: null, note: `云脑咨询异常（${msg}），回退确定性最佳匹配` };
    }
  }

  /**
   * 裁决下一步动作 —— 永不抛错；任何内部异常收敛为 escalate（degraded:true）。
   * 输入缺字段按空集处理（宁可保守升级，不可凭空动作）。
   */
  async decide(ctx: PolicyContext): Promise<PolicyDecision> {
    const decision = await this.decideInternal(ctx);
    try {
      const budget = ctx?.observationBudget;
      if (!budget || (budget.version !== 1 && budget.version !== 2) || budget.secretSafe !== true || budget.enabled !== true) return decision;
      const kind = decision?.action?.kind;
      if (kind !== 'scroll' && kind !== 'inspect' && kind !== 'ask_vlm' && kind !== 'zoom_inspect' && kind !== 'switch_window') return decision;
      const reason: ObservationBudgetReason = budget.remainingActions <= 0
        ? 'action-limit'
        : budget.remainingMs <= 0
          ? 'time-limit'
          : budget.consecutiveNoGain >= budget.limits.maxNoGain
            ? 'no-gain-limit'
            : 'allowed';
      if (reason === 'allowed') return decision;
      const note = `observation-budget:${reason}`;
      return {
        action: {
          kind: 'escalate',
          payload: { reason: 'observation-budget', budgetReason: reason },
          rationale: `观察动作预算耗尽：${reason}`,
          expectedEffect: '控制权移交上游重新规划或人工介入',
          utility: 0.1,
          riskTier: 'benign',
        },
        uncertain: false,
        degraded: false,
        note: decision.note ? `${decision.note}；${note}` : note,
      };
    } catch {
      return decision;
    }
  }

  private async decideInternal(ctx: PolicyContext): Promise<PolicyDecision> {
    try {
      const snapshot = (ctx?.snapshot ?? {}) as Partial<WorldSnapshot>;
      const spec = (ctx?.spec ?? {}) as Partial<GoalSpec>;
      const goal = (ctx?.goal ?? {}) as Partial<GoalProgress>;
      const history = Array.isArray(ctx?.history) ? ctx.history : [];
      const elements = (Array.isArray(snapshot.elements) ? snapshot.elements : []).filter(
        e => !!e,
      ) as SnapshotElement[];
      const popups = (Array.isArray(snapshot.popups) ? snapshot.popups : []).filter(
        p => typeof p === 'string' && p.trim() !== '',
      );
      const unmet = unmetCriteria(goal, spec);
      const unmetTexts = unmet.map(u => u.criterion);
      const goalText = typeof spec.goal === 'string' ? spec.goal : '';

      // Derived success conditions describe a state, not permission to click
      // another control. Apply original constraints before any dispatcher.
      const firstCriterion = unmet[0]?.criterion;
      const visible = ({statusEvidence,corner,element}: TargetMatch) =>
        (!corner || inCorner(element,corner,snapshot.width,snapshot.height)) &&
        (!statusEvidence || (typeof snapshot.width === 'number' && typeof snapshot.height === 'number' &&
          statusEvidence.bbox.x1 <= snapshot.width && statusEvidence.bbox.y1 <= snapshot.height));
      const obscured = (target: TargetMatch) => target.menuBar && menuOccluded(
        elements,target.element,snapshot.width ?? 0,snapshot.height ?? 0);
      const derived = goalText && goalText !== firstCriterion;
      // An ordered hotkey may precede an explicit ICON request. Native steps
      // are authorized only by the window-bound compiler, never by their syntax.
      const iconPrelude = derived && !!iconCriterionTarget(goalText) && isHotkeyCriterion(firstCriterion)
        && unmet.slice(1).some(c => c.criterion === goalText);
      const preflighted = derived && !!firstCriterion && !!this.resolveNative && Array.isArray(spec.successCriteria)
        && nativeCriterionTarget(firstCriterion) !== null
        && this.matchesNativePlan?.(goalText, spec.successCriteria, firstCriterion) === true;
      const original = derived && !iconPrelude && !preflighted ? originalClick(elements, goalText) : null;
      if (original) {
        const proposed = firstCriterion && !('reason' in original) ? resolveClick(elements, firstCriterion) : null;
        if (!('index' in original) || !proposed || !('index' in proposed) || proposed.index !== original.index ||
            proposed.element.label !== original.element.label || !visible(original) || obscured(original)) {
          return {
            action: { kind: 'escalate', payload: { criterion: firstCriterion, reason: 'goal-click-constraint' },
              rationale: '原始目标的点击限制无法由当前判据核实', expectedEffect: '核对目标限制和判据', utility: 0, riskTier: 'benign' },
            uncertain: true, degraded: false,
          };
        }
      }

      // Reserved criteria must never fall through to a keyword or popup click.
      const nativeCriterion = unmet[0]?.criterion;
      if (isBrowserCriterion(nativeCriterion)) return {
        action: { kind: 'escalate', payload: { reason: 'browser-session-required' }, riskTier: 'benign', utility: 0,
          rationale: '网页点击须绑定指定标签页和原始节点', expectedEffect: '使用 browser_goal 重新观察' },
        degraded: true, uncertain: true,
      };
      const name = selectionCriterion(nativeCriterion)?.name ?? nativeCriterionTarget(nativeCriterion);
      if (name !== null) {
        if (!popups.length && this.resolveNative && name) return await this.resolveNative(ctx, nativeCriterion, name);
        return {
          action: {
            kind: 'escalate', payload: { criterion: nativeCriterion, reason: popups.length ? 'native-popup' : 'native-unconfigured' },
            rationale: '具名控件需要精确引号名称、指定窗口、UIA 与执行探针',
            expectedEffect: '核对配置和目标，暂不点击', utility: 0, riskTier: 'benign',
          },
          uncertain: true, degraded: true,
        };
      }
      // Never replace an explicit icon request with a keyword or popup click.
      const iconCriterion = unmet[0]?.criterion;
      const icon = iconCriterionTarget(iconCriterion);
      if (icon !== null) {
        if (!popups.length && this.resolveIcon && icon) return await this.resolveIcon(ctx, iconCriterion, icon);
        return {
          action: {
            kind: 'escalate', payload: { criterion: iconCriterion, reason: popups.length ? 'icon-popup' : 'icon-unconfigured' },
            rationale: '图标定位需要明确描述、未被弹窗遮挡的指定窗口、UIA 和本地定位服务',
            expectedEffect: '核对配置和目标，暂不点击', utility: 0, riskTier: 'benign',
          },
          uncertain: true, degraded: true,
        };
      }

      const boundClick = firstCriterion ? resolveClick(elements, firstCriterion) : null;
      if (boundClick && !('reason' in boundClick)) {
        const targets = 'alternatives' in boundClick ? boundClick.alternatives : [boundClick];
        if (targets.some(obscured)) return {
          action: { kind:'escalate', payload:{ criterion:firstCriterion, reason:'menu-may-be-occluded' },
            rationale:'检测到可能拦截菜单操作的对话框', expectedEffect:'复查前台窗口与菜单可用性', utility:0, riskTier:'benign' },
          uncertain:true, degraded:false,
        };
        if (targets.some(target => !visible(target) ||
          (snapshot.width !== undefined && !(target.element.bbox.x1 <= snapshot.width)) ||
          (snapshot.height !== undefined && !(target.element.bbox.y1 <= snapshot.height)))) {
          return {
            action: { kind: 'escalate', payload: { criterion: firstCriterion, reason: 'target-out-of-frame' },
              rationale: '目标不在当前观测范围内', expectedEffect: '重新观测目标窗口', utility: 0.1, riskTier: 'benign' },
            uncertain: true, degraded: false,
          };
        }
      }
      const captionRequest = !!firstCriterion && !boundClick && requestsCaption(firstCriterion);
      if ((boundClick || captionRequest) && popups.length) return {
        action: { kind: 'escalate', payload: { criterion: firstCriterion, reason: 'popup-obscures-target' },
          rationale: '弹窗可能遮挡指定控件，不能改点确认按钮', expectedEffect: '先核对弹窗和目标窗口', utility: 0.1, riskTier: 'benign' },
        uncertain: true, degraded: false,
      };

      // ① 弹窗优先：弹窗遮挡下的其余决策都不可信，先恢复主界面
      // ΤΕΛ-5 D-G22（弹窗确认点击限定）：确认类元素还须落弹窗栖息地（中央 40%
      // 带 —— popupDetector 同一几何先验，popupHabitatNorm 单源方言）。弹窗注记
      // 无真 bounds，此为诚实代位：弹窗外任意同词位置（主界面角落的「确定/是」）
      // 不再被点击；栖息地外/几何缺席 ⇒ 无确认候选 ⇒ 退 Esc（benign，fail-closed
      // 方向：宁可取消也不点未知目标）。
      if (popups.length > 0) {
        const popupName = popups[0];
        const confirmEl = elements
          .filter(
            e => e.interactive !== false && POPUP_CONFIRM_RE.test(normalizeWs(e.label)),
          )
          .filter(e => centerInPopupHabitat(e, snapshot.width, snapshot.height))
          .sort((a, b) => clamp01(b.confidence) - clamp01(a.confidence))[0];
        if (confirmEl) {
          return {
            action: {
              kind: 'click',
              target: {
                bbox: confirmEl.bbox,
                center: confirmEl.center,
                label: confirmEl.label,
              },
              payload: { popup: popupName },
              rationale: `检测到弹窗「${popupName}」，点击其确认类元素「${confirmEl.label}」以关闭`,
              expectedEffect: '弹窗确认后关闭，下一帧快照 popups 为空',
              utility: 0.9,
              riskTier: classifyClickRisk(confirmEl.label),
            },
            uncertain: false,
            degraded: false,
          };
        }
        return {
          action: {
            kind: 'hotkey',
            payload: { keys: ['esc'] },
            rationale: `检测到弹窗「${popupName}」且无确认类元素，按 Esc 先行关闭以恢复主界面`,
            expectedEffect: '弹窗关闭，下一帧快照 popups 为空',
            utility: 0.9,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      }

      // D-G209：显式动作判据是有序步骤。首个未达成判据为 HOTKEY 时只派发该
      // 精确和弦；畸形 HOTKEY 必须升级，不能回落后续点击。首个为 CLICK 时
      // 只允许该判据参与候选/type/drag/declare，避免后续目标抢先生效。
      // D-G145：SELECT/CHOOSE 文件判据同样有序，且只能由宿主教程的精确 filePath 结算。
      const explicitOrdered = isClickCriterion(firstCriterion) || isHotkeyCriterion(firstCriterion) ||
        isTypeCriterion(firstCriterion) || isScrollCriterion(firstCriterion) || isFileSelectionCriterion(firstCriterion);
      const activeUnmet = explicitOrdered || boundClick || captionRequest ? unmet.slice(0, 1) : unmet;
      if (isFileSelectionCriterion(firstCriterion)) {
        return {
          action: {
            kind: 'escalate',
            payload: { criterion: firstCriterion, reason: 'file-selection-requires-host-tutorial' },
            rationale: `文件选择判据「${firstCriterion}」只能由宿主教程绑定精确 filePath，策略不得自选本地路径或退化为像素点击`,
            expectedEffect: '宿主提供有效教程文件绑定后重新规划；否则停止派发',
            utility: 0.4,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: true,
        };
      }

      if (isScrollCriterion(firstCriterion)) {
        const scroll = parseScrollCriterion(firstCriterion);
        if (scroll === null) {
          return {
            action: {
              kind: 'escalate',
              payload: { criterion: firstCriterion, reason: 'malformed-scroll-criterion' },
              rationale: `显式滚动判据「${firstCriterion}」畸形，拒绝派发并升级`,
              expectedEffect: '修正判据后重新规划，不执行后续点击',
              utility: 0.4,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: true,
          };
        }
        return {
          action: {
            kind: 'scroll',
            payload: { direction: scroll.direction, amount: scroll.amount, criterion: firstCriterion },
            rationale: `首个显式判据「${firstCriterion}」要求精确滚动 ${scroll.direction} ${scroll.amount} 行`,
            expectedEffect: '视口按指定方向与行数滚动，判据由执行层回执结算',
            utility: 0.9,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      }

      if (isHotkeyCriterion(firstCriterion)) {
        const keys = parseHotkeyCriterion(firstCriterion);
        if (keys === null) {
          return {
            action: {
              kind: 'escalate',
              payload: { criterion: firstCriterion, reason: 'malformed-hotkey-criterion' },
              rationale: `显式快捷键判据「${firstCriterion}」畸形，拒绝派发并升级`,
              expectedEffect: '修正判据后重新规划，不执行后续点击',
              utility: 0.4,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: true,
          };
        }
        return {
          action: {
            kind: 'hotkey',
            payload: { keys, criterion: firstCriterion },
            rationale: `首个显式判据「${firstCriterion}」要求精确快捷键 ${keys.join('+')}`,
            expectedEffect: '快捷键送达当前焦点，判据由执行层回执结算',
            utility: 0.9,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      }

      if (isTypeCriterion(firstCriterion)) {
        const text = parseTypeCriterion(firstCriterion);
        if (text === null) {
          return {
            action: {
              kind: 'escalate',
              payload: { criterion: firstCriterion, reason: 'malformed-type-criterion' },
              rationale: `显式键入判据「${firstCriterion}」畸形，拒绝派发并升级`,
              expectedEffect: '修正判据后重新规划，不执行后续点击',
              utility: 0.4,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: true,
          };
        }
        return {
          action: {
            kind: 'type',
            payload: { text, clearFirst: true, criterion: firstCriterion },
            rationale: `首个显式判据「${firstCriterion}」要求向当前焦点键入精确文本`,
            expectedEffect: '当前焦点值精确命中，判据由 UIA 值回执结算',
            utility: 0.9,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      }

      if (boundClick && 'reason' in boundClick) {
        return {
          action: {
            kind: 'escalate',
            payload: { reason: boundClick.reason, criterion: firstCriterion },
            rationale: '指定的点击目标缺失、位置不明或有多个候选，需要补充界面证据',
            expectedEffect: '重新感知或由上游指定目标，等待期间不点击',
            utility: 0.1,
            riskTier: 'benign',
          },
          uncertain: true,
          degraded: false,
        };
      }

      // ② 判据匹配点击：未达成判据的关键词在可交互元素标签上的最佳覆盖
      //    （纪元 Η-4：并列带内经 Φ-9 反事实效用分破平 —— 见 breakTieBand）
      // ΠΑΝ-60：pilot 域键透传（世界模型回落按域取接线；缺席 ⇒ 旧律）
      let candidates = breakTieBand(
        buildCandidates(elements, activeUnmet, boundClick),
        spec,
        snapshot,
        history,
        typeof ctx?.pilotId === 'string' && ctx.pilotId !== '' ? ctx.pilotId : undefined,
      );
      // ΝΩ-10（僵局落点退场）：尾部同类 click 连续 ≥2 次 no_effect 时，把刚失败的
      //    落点从候选剔除 —— 否则 ② 级反复重提同一失败匹配元素（死链经世界模型记忆
      //    回灌，即便已从感知面消失仍被重提），抢占 ④ 僵局切换，自主环空转烧满时间
      //    预算。剔除后若有新鲜候选仍点新鲜者（试替代路）；候选清空则落穿 ④ 切换
      //    scroll/inspect/hotkey。单次 no_effect（count<2）不剔除 —— 留一次重试余地
      //    （与 ④ 阈值同律）。死亡世界（scroll 亦无效）由诚实化验证（runtime 无 ROI
      //    步 dhash 判变）记 no_effect ⇒ 宪法卡死律连续 3 步升级人工，不会因假 progress
      //    重置连击而震荡。stagnation 在此单点求出，④ 复用（history 全程不变）。
      const stagnation = detectStagnation(history);
      if (stagnation !== null && stagnation.kind === 'click') {
        const failedKeys = new Set(
          history.slice(history.length - stagnation.count)
            .filter(h => h?.outcome === 'no_effect' && h?.action?.kind === 'click')
            .map(h => actionSignature(h.action)),
        );
        candidates = candidates.filter(c => !failedKeys.has(actionSignature({
          kind: 'click',
          target: { bbox: c.element.bbox, center: c.element.center, label: c.element.label },
          rationale: '', expectedEffect: '', utility: 0, riskTier: 'benign',
        })));
      }
      // ΝΩ-10（候选透出）：② 级裁决随行携带排名候选（岔路账消费面，其余级缺席）
      if (!boundClick) {
        candidates = candidates.filter(({ element }) => {
          if (!captionRequest && !word(element)) return true;
          const { bbox } = element;
          return (snapshot.width === undefined || bbox.x1 <= snapshot.width)
            && (snapshot.height === undefined || bbox.y1 <= snapshot.height)
            && !(menuCaption(elements, element) &&
              menuOccluded(elements, element, snapshot.width ?? 0, snapshot.height ?? 0));
        });
      }
      const candidateActions = candidatesToActions(candidates);

      // ②′ ΝΩ-10（type/drag 产生通道）：type 此前只在行动词汇表、无产生路径 ——
      //    判据含「输入/填/enter/密码」语义锚词且匹配候选为 role=input ⇒ 产 type；
      //    判据含「拖/移动到」+ 两个引号锚定落点 ⇒ 产 drag。键入语义比点击更具体，
      //    故排在 ② 点击之前；拿不准不产（通道内部保守守卫），escalate 兜底仍在。
      const composed = boundClick ? null : composeTypeOrDragAction(candidates, activeUnmet, elements);
      if (composed) {
        return {
          action: composed,
          uncertain: false,
          degraded: false,
        };
      }

      if (candidates.length > 0) {
        const best = candidates[0];
        const second = candidates[1];
        // 纪元 Θ（Θ-4 生产接线）：不确定判据双阈值读内核注册表 —— 未注册 ⇒
        // getOrDefault 回声模块常量（0.55 / 0.05），行为逐字节不变。
        const tied = second !== undefined && best.score - second.score < kernelRegistry.getOrDefault('policy.tieGap', TIE_GAP);
        const low = best.score < kernelRegistry.getOrDefault('policy.matchConfident', MATCH_CONFIDENT);
        const uncertain = tied || low;
        let chosen = best;
        let degraded = false;
        let note: string | undefined;
        let rationale = boundClick || captionRequest ? `已核实判据「${best.criterion}」的目标「${best.element.label}」` : `判据「${best.criterion}」关键词与元素「${best.element.label}」标签重合（得分 ${round2(best.score)}），点击推进目标`;
        if (uncertain && this.useVlmWhenUncertain) {
          const client = this.resolveClient();
          if (client) {
            const r = await this.consultVlmPick(
              client,
              goalText,
              unmetTexts,
              candidates.slice(0, VLM_CANDIDATE_CAP),
            );
            if (r.picked) {
              chosen = r.picked;
              note = `云脑裁决：${r.note}`;
              rationale = `元素匹配不确定（${tied ? '候选得分并列' : '匹配置信不足'}），${note}，点击「${chosen.element.label}」`;
            } else {
              degraded = true;
              note = r.note;
            }
          } else {
            note = '云脑未配置或不可用，保留确定性最佳匹配';
          }
        }
        return {
          action: {
            kind: 'click',
            target: {
              bbox: chosen.element.bbox,
              center: chosen.element.center,
              label: chosen.element.label,
            },
            payload: { criterion: chosen.criterion, matchScore: round2(chosen.score) },
            rationale,
            expectedEffect: `「${chosen.element.label}」被激活，页面状态变化使判据「${chosen.criterion}」可被验证`,
            utility: clamp01(chosen.element.confidence),
            riskTier: classifyClickRisk(chosen.element.label),
          },
          uncertain,
          degraded,
          // ΝΩ-10：候选透出（仅 ② 级；云脑改选只动 action，candidates 保持确定性排名）
          ...(candidateActions.length > 0 ? { candidates: candidateActions } : {}),
          ...(note ? { note } : {}),
        };
      }

      // ③ 文本宣称：判据关键词已全部见于文本摘要 ⇒ 宣称达成，交验证层核对
      const digest = normalizeWs(snapshot.textDigest);
      if (!boundClick && !captionRequest && digest) {
        for (const c of activeUnmet) {
          const tokens = [...new Set(tokenizeCached(c.criterion))];
          if (tokens.length > 0 && tokens.every(t => digestHas(digest, t))) {
            return {
              action: {
                kind: 'declare',
                payload: { criterion: c.criterion },
                rationale: `判据「${c.criterion}」的全部关键词已见于页面文本摘要，宣称其达成并交验证层核对`,
                expectedEffect: '验证层复核后，该判据状态更新为 met',
                utility: 0.6,
                riskTier: 'benign',
              },
              uncertain: false,
              degraded: false,
            };
          }
        }
      }

      // ④ 僵局切换（ΝΩ-10 三级退避）：尾部同类动作连续 ≥2 次无效果 ⇒ 三级轮换
      //    scroll → inspect → hotkey Tab 焦点周游 → scroll（与探索层全局候选
      //    hotkey#tab 同先例）；轮换状态按最近一次切换家族动作（见 nextSwitchKind）
      //    stagnation 已在 ② 级单点求出（history 全程不变），此处复用。
      if (stagnation) {
        // Once the existing stagnation rule has exhausted click candidates,
        // inspect a surprising, dispatched click before moving the viewport.
        // This can only replace a scroll with a budgeted observation.
        const fallback = nextSwitchKind(history);
        const feedback = ctx?.causalFeedback;
        const inspectMiss = fallback === 'scroll' && stagnation.kind === 'click' &&
          history.at(-1)?.action.kind === 'click' && history.at(-2)?.action.kind === 'click' &&
          feedback?.forecast === 'effect' && feedback.observed === 'unchanged' &&
          feedback.firstDifference !== undefined && feedback.physicalDispatches === 1;
        const next = inspectMiss ? 'inspect' : fallback;
        if (next === 'scroll') {
          return {
            action: {
              kind: 'scroll',
              payload: { direction: 'down' },
              rationale: `「${stagnation.kind}」连续 ${stagnation.count} 次无效果，切换策略：向下滚动暴露未见内容`,
              expectedEffect: '视口下移，快照出现新元素或新文本',
              utility: 0.5,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        }
        if (next === 'inspect') {
          const fr = snapshot.focusedRegion;
          const region =
            fr && typeof fr === 'object'
              ? fr
              : {
                  x0: 0,
                  y0: 0,
                  x1: typeof snapshot.width === 'number' && snapshot.width > 0 ? snapshot.width : 1920,
                  y1: typeof snapshot.height === 'number' && snapshot.height > 0 ? snapshot.height : 1080,
                };
          return {
            action: {
              kind: 'inspect',
              payload: { region },
              rationale: inspectMiss
                ? '连续点击未生效。上次点击已派发，画面未出现预期变化，先检查当前区域'
                : `「${stagnation.kind}」连续 ${stagnation.count} 次无效果，切换策略：聚焦区域放大细察`,
              expectedEffect: '聚焦区域被放大细察，识别出更精细的元素或文本',
              utility: 0.5,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        }
        // 第三级：hotkey Tab 焦点周游 —— 视口滚动与放大细察都失灵后，换键盘通路
        return {
          action: {
            kind: 'hotkey',
            payload: { keys: ['tab'] },
            rationale: `「${stagnation.kind}」连续 ${stagnation.count} 次无效果，切换策略：Tab 周游焦点寻找可达路径`,
            expectedEffect: '焦点移至下一可交互元素，键盘通路被探测',
            utility: 0.5,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      }

      // ⑤ 技能召回：技能描述与目标关键词重合 ⇒ 复用可靠流程
      //    （描述只分词一次，重叠计算与长词复查共用 —— 纪元 Δ 每步重复分词修律）
      if (Array.isArray(ctx?.skills) && ctx.skills.length > 0) {
        const goalTokens = new Set(tokenizeCached(goalText));
        const overlapping = ctx.skills
          .map((s, i) => {
            const descTokens = tokenizeCached(s?.description);
            return { skill: s, i, descTokens, shared: skillOverlap(goalTokens, descTokens) };
          })
          .filter(
            e =>
              e.shared >= 2 ||
              (e.shared >= 1 &&
                e.descTokens.some(
                  t => goalTokens.has(t) && t.length >= 4,
                )),
          )
          .sort((a, b) => clamp01(b.skill?.reliability) - clamp01(a.skill?.reliability) || a.i - b.i);
        const top = overlapping[0];
        if (top) {
          return {
            action: {
              kind: 'recall_skill',
              payload: { skillId: top.skill.id, description: top.skill.description },
              rationale: `技能「${top.skill.id}」描述与目标重合（共享 ${top.shared} 个关键词），召回其可靠流程`,
              expectedEffect: '技能流程逐步展开执行，推进目标判据',
              utility: clamp01(top.skill.reliability) * 0.8,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        }
      }

      // ⑥ 预算升级：步数/时间将尽 ⇒ 交上游裁决，避免半途失控
      // 纪元 Ξ（Ξ-D 生产接线）：预算红线读内核注册表 —— policy.budgetStepsLow
      //（缺省 2）/ policy.budgetMsLow（缺省 15000）。未注册 ⇒ getOrDefault 回声
      // 字面量，升级判决逐字节不变；每次 decide 单次读取（set 即时生效）。
      const budget = ctx?.budgetRemaining;
      if (budget && typeof budget === 'object') {
        const steps = typeof budget.steps === 'number' && Number.isFinite(budget.steps) ? budget.steps : Number.POSITIVE_INFINITY;
        const ms = typeof budget.ms === 'number' && Number.isFinite(budget.ms) ? budget.ms : Number.POSITIVE_INFINITY;
        if (steps <= kernelRegistry.getOrDefault('policy.budgetStepsLow', BUDGET_STEPS_LOW)
          || ms <= kernelRegistry.getOrDefault('policy.budgetMsLow', BUDGET_MS_LOW)) {
          return {
            action: {
              kind: 'escalate',
              payload: {
                reason: 'budget-low',
                ...(Number.isFinite(steps) ? { stepsLeft: steps } : {}),
                ...(Number.isFinite(ms) ? { msLeft: ms } : {}),
              },
              rationale: `预算将尽（剩 ${Number.isFinite(steps) ? steps : '?'} 步 / ${Number.isFinite(ms) ? ms : '?'}ms），升级上游裁决避免半途失控`,
              expectedEffect: '控制权移交上游（人工介入或重新规划）',
              utility: 0.4,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        }
      }

      // ⑥′ 上一轮云脑建议：仅在所有确定性与预算规则均未命中时锚定可见元素
      const advisedTarget = !captionRequest && advisedClickTarget(elements, ctx?.vlmAdvice, ctx?.snapshot?.width, ctx?.snapshot?.height);
      if (advisedTarget) {
        return {
          action: {
            kind: 'click',
            target: {
              bbox: advisedTarget.bbox,
              center: advisedTarget.center,
              label: advisedTarget.label,
            },
            payload: { vlmAdvised: true },
            rationale: `按上一轮云脑建议点击可见元素「${advisedTarget.label}」`,
            expectedEffect: '执行云脑建议的点击，下一帧验证目标状态变化',
            utility: clamp01(advisedTarget.confidence),
            riskTier: classifyClickRisk(advisedTarget.label),
          },
          uncertain: true,
          degraded: false,
        };
      }

      // One read-only retry per criterion. It still goes through the normal
      // observation budget. Explicit clicks and ambiguous bindings stay closed.
      if (firstCriterion && !boundClick && !captionRequest && !popups.length &&
          !history.some(h => h.action?.kind === 'inspect' && h.action.payload?.weakCriterion === firstCriterion)) {
        const region = weakReading(elements, firstCriterion, snapshot.width ?? 0, snapshot.height ?? 0);
        if (region) return {
          action: {
            kind:'inspect', payload:{ region, weakCriterion:firstCriterion },
            rationale:'目标附近文字置信度偏低，放大复查一次', expectedEffect:'核实文字和位置后重新决策',
            utility:0.3, riskTier:'benign',
          }, uncertain:true, degraded:false,
        };
      }

      // ⑦ 云脑兜底：本地七级规则均未命中 —— 有云脑则交开放语义，无云脑则升级
      const client = this.resolveClient();
      if (client) {
        return {
          action: {
            kind: 'ask_vlm',
            payload: {
              question: `目标「${goalText || '（未给出）'}」在当前快照中无确定性动作可推进；请观察整屏并给出下一步建议（未达成判据：${unmetTexts.length > 0 ? unmetTexts.join('；') : '无'}）。若建议点击，请明确写出界面元素的完整标签。`,
            },
            rationale: '本地七级确定性规则均未命中，交云脑开放语义观察整屏给出建议',
            expectedEffect: '云脑给出下一步动作建议，进入下一决策循环',
            utility: 0.3,
            riskTier: 'benign',
          },
          uncertain: true,
          degraded: false,
        };
      }
      return {
        action: {
          kind: 'escalate',
          payload: { reason: 'no-deterministic-action' },
          rationale: '本地规则未命中且云脑未配置（缺 API Key），升级上游或人工裁决',
          expectedEffect: '控制权移交上游或人工，本环暂停',
          utility: 0.3,
          riskTier: 'benign',
        },
        uncertain: true,
        degraded: true,
      };
    } catch (e) {
      // 绝不抛异常：未知异常（含注入物炸裂）收敛为升级决策
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      return {
        action: {
          kind: 'escalate',
          payload: { reason: 'policy-engine-internal-error', detail: msg },
          rationale: `决策管线内部异常（${msg}），升级上游裁决`,
          expectedEffect: '本轮不执行世界动作，等待上游指令',
          utility: 0.3,
          riskTier: 'benign',
        },
        uncertain: true,
        degraded: true,
        note: 'policy-engine-internal-error',
      };
    }
  }
}
