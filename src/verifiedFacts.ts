// src/verifiedFacts.ts
// ΑΚΜΗ-1（已证事实账）：终局复核经济学的记忆面 —— R33 在案① 的修法半一。
//
// 真机病灶（r33a 实录）：任务判据已被世界证据验证（expected_text 语义核对
// 通过 / expected_effect 意图裁决满足）后，系统没有把「这一判据已证」记下来
// ——锚点仍然一律输出 MANDATORY take_screenshot，模型只能反复重验，烧穿
// 10min 钳制档。已验证的事实在会话内是不可再生资源：它是 L1-L4 验证栈
// 花真金白银（截图/OCR/等待稳定）买来的，却用一次即弃。
//
// 修法：会话级已证事实账。
//   · 记账方：click_mouse / type_text 的验证链（expected_text 语义核对确认 /
//     expected_effect 意图裁决满足 ⇒ 世界亲口证实了判据）；
//   · 消费方：复核预算守卫（reverifyBudgetGuard —— 已证判据的复核类调用被
//     拦截并给出决定性完成信号）+ 终局信号面（verified 锚点 + 决定性话术）；
//   · 同屏律：判据带着证据帧整屏 dHash 入账，查账须世界指纹相似度 ≥0.9
//     （与 UI 记忆场景加成 Σ 同律）—— 世界已漂移（弹窗/切窗/滚动）⇒ 旧
//     证据对新世界无话语权，自动失效重验；
//   · TTL：15min —— 会话内有效，跨任务长跑中远古证据不冒充新知。
//
// W-1 单例隔离律：模块级账必带 resetForTests 归零缝（脏化 → reset → 必须
// 回到初值）；登记 UNLOAD_CHECKLIST（'verifiedFacts.reset'）。
// 防御式：一切公开面绝不抛 —— 脏输入收敛为 null/false，不炸记账方。
import { similarity } from './perceptualHash';
import { parseCriterion } from './autonomy/criteriaEval';

/** 事实有效期（ms）—— 会话内跨任务不复用远古证据 */
export const VERIFIED_FACT_TTL_MS = 15 * 60_000;

/** 同屏判定阈 —— 与 UI 记忆场景加成（Σ 纪元 0.9）同律（模块内立法常量，
 *  行为由 akme2 f 的 1bit 命中/10bit 拒绝双案钉死） */
const VERIFIED_FACT_MIN_SIMILARITY = 0.9;

/** 会话内 LRU 上界（判据条数） */
const SESSION_CAP = 64;

/** 全局上界（会话数 —— 防会话洪泛；超限逐出最旧会话） */
const GLOBAL_SESSION_CAP = 32;

/** 判据族（哪一类期望声明被世界证实） */
export type VerifiedCriterionKind = 'expected_text' | 'expected_change' | 'expected_effect' | 'typed_text';

/** 一条已证事实（判据 × 世界指纹 × 证据引用） */
export interface VerifiedFact {
  id: number;
  sessionId: string;
  criterion: string;
  kind: VerifiedCriterionKind;
  /** 证据帧整屏 dHash（hex）—— null = 无指纹（查账须同缺席才命中，保守） */
  fingerprint: string | null;
  /** 证据所属 surface；缺席保持旧主屏语义，查询须严格同身份。 */
  surface?: string;
  /** 证据引用（journal 步标识 / 工具锚 —— 拦截话术回指用） */
  evidenceRef: string;
  /** 动作点（归一化坐标 —— zoom/read 复核的近点匹配；缺席 = 无点位匹配面） */
  point: { x: number; y: number } | null;
  at: number;
}

export interface RecordVerifiedFactInput {
  /** 会话键：缺席 ⇒ 走 provider 供给（W8-C1 同律；供给亦缺席 ⇒ '_anon'） */
  sessionId?: string;
  criterion: string;
  kind: VerifiedCriterionKind;
  fingerprint?: string | null;
  surface?: string;
  evidenceRef?: string;
  point?: { x: number; y: number } | null;
}

// ── 模块级账（W-1：有归零缝的单例） ──
interface FactStore {
  nextId: number;
  bySession: Map<string, VerifiedFact[]>; // 每会话数组，尾部最新
}
let store: FactStore = { nextId: 1, bySession: new Map() };

// W8-C1 同律（会话键供电）：组合根经 session/event 武装会话 id 供给 —— 工具层
// 记账/查账无需逐处传 sessionId（guard 侧的 call.sessionId 与本供给同源同键）。
// 供给缺席 ⇒ '_anon'（历史单会话行为；跨会话隔离由账本按会话分键天然成立）。
let sessionIdProvider: (() => string | null) | null = null;

/** 武装/卸下会话 id 供给（W8-C1 同款先例：setVisionSessionIdProvider） */
export function setVerifiedFactsSessionIdProvider(fn: (() => string | null) | null): void {
  sessionIdProvider = fn;
}

function effectiveSessionId(explicit?: string): string {
  if (typeof explicit === 'string' && explicit) return explicit;
  try {
    const fromProvider = sessionIdProvider?.();
    if (typeof fromProvider === 'string' && fromProvider) return fromProvider;
  } catch { /* 供给故障 ⇒ '_anon' 兜底 */ }
  return '_anon';
}

/** 归零缝（W-1 单例隔离律）：脏化 → reset → 回到初值（含供给卸下） */
export function resetVerifiedFactsForTests(): void {
  store = { nextId: 1, bySession: new Map() };
  sessionIdProvider = null;
}

/**
 * 记账：判据被世界证据证实时调用。同判据同 surface 重复记账 = 覆盖刷新（保最新证据，
 * 不堆冗余条目）；防御式收口（criterion 空/非字符串 ⇒ 拒收返回占位事实）。
 */
export function recordVerifiedFact(input: RecordVerifiedFactInput, now: number = Date.now()): VerifiedFact {
  const sessionId = effectiveSessionId(input?.sessionId);
  const criterion = typeof input?.criterion === 'string' ? input.criterion.trim() : '';
  const fact: VerifiedFact = {
    id: store.nextId++,
    sessionId,
    criterion,
    kind: input?.kind ?? 'expected_text',
    fingerprint: typeof input?.fingerprint === 'string' && input.fingerprint.length > 0 ? input.fingerprint : null,
    ...(typeof input?.surface === 'string' ? { surface: input.surface } : {}),
    evidenceRef: typeof input?.evidenceRef === 'string' ? input.evidenceRef : '',
    point: input?.point && Number.isFinite(input.point.x) && Number.isFinite(input.point.y)
      ? { x: input.point.x, y: input.point.y }
      : null,
    at: Number.isFinite(now) ? now : Date.now(),
  };
  const list = store.bySession.get(sessionId) ?? [];
  // 同判据同 surface 覆盖：跨屏即使判据与指纹相同也保独立证据。
  const filtered = list.filter(f => f.criterion !== criterion || f.surface !== fact.surface);
  filtered.push(fact);
  while (filtered.length > SESSION_CAP) filtered.shift(); // LRU：逐出最旧
  store.bySession.set(sessionId, filtered);
  // 全局会话上界：超限逐出最旧会话（Map 保序，首键最旧）
  while (store.bySession.size > GLOBAL_SESSION_CAP) {
    const oldest = store.bySession.keys().next().value;
    if (oldest === undefined) break;
    store.bySession.delete(oldest);
  }
  return fact;
}

export interface LookupOptions {
  sessionId: string;
  /** 当前世界整屏指纹 —— 与存证指纹相似度 ≥阈 视为同屏；null 须与存证同缺席 */
  fingerprint?: string | null;
  surface?: string;
  now?: number;
  /** 同屏阈覆写（测试用） */
  minSimilarity?: number;
}

/**
 * 查账：判据在当前世界是否已有新鲜已证事实。
 * 命中条件：同判据 ∧ 同会话 ∧ 同 surface ∧ 未过期 ∧ 同屏（指纹相似度 ≥0.9，双缺席亦同屏）。
 * 多条命中取最新（尾部）。
 */
export function lookupVerifiedFact(criterion: string, opts: LookupOptions): VerifiedFact | null {
  try {
    if (typeof criterion !== 'string' || !criterion) return null;
    const sessionId = effectiveSessionId(opts?.sessionId);
    const now = Number.isFinite(opts?.now) ? (opts!.now as number) : Date.now();
    const minSim = Number.isFinite(opts?.minSimilarity) ? (opts!.minSimilarity as number) : VERIFIED_FACT_MIN_SIMILARITY;
    const list = store.bySession.get(sessionId);
    if (!list || list.length === 0) return null;
    const queryFp = typeof opts?.fingerprint === 'string' && opts.fingerprint.length > 0 ? opts.fingerprint : null;
    const querySurface = typeof opts?.surface === 'string' ? opts.surface : undefined;
    for (let i = list.length - 1; i >= 0; i--) {
      const f = list[i]!;
      if (f.surface !== querySurface || f.criterion !== criterion) continue;
      if (now - f.at > VERIFIED_FACT_TTL_MS || now - f.at < -60_000) continue; // 过期（-60s 容忍时钟微抖）
      // 同屏律：双缺席 ⇒ 同屏；双在场 ⇒ 相似度判决；单侧缺席 ⇒ 不命中（保守）
      if (queryFp === null && f.fingerprint === null) return f;
      if (queryFp !== null && f.fingerprint !== null) {
        if (similarity(f.fingerprint, queryFp) >= minSim) return f;
      }
      // 单侧缺席：继续向前找同判据的更老记录无意义（覆盖刷新已保最新）——判不命中
      return null;
    }
    return null;
  } catch {
    return null; // 防御式：查账故障 ⇒ 无事实（调用方按未验证处理）
  }
}

/** 快照（观察面：锚点披露 / 测试） */
export function listVerifiedFacts(sessionId?: string): readonly VerifiedFact[] {
  if (sessionId !== undefined) {
    return (store.bySession.get(sessionId) ?? []).slice();
  }
  const all: VerifiedFact[] = [];
  for (const list of store.bySession.values()) all.push(...list);
  return all;
}

// ── 判据键铸造（纯函数） ──

export interface ExpectationInputs {
  expectedText?: string | null;
  expectedChange?: string | null;
  expectedEffect?: string | null;
}

/**
 * 期望声明 → 判据键。优先序 expected_text > expected_change > expected_effect
 * （L3 语义核对强于自由文本预期强于意图 kind —— 最强证据层先行）；全缺席 ⇒
 * null（无声明即无判据，不记账）。判据键前缀族（text:/change:/effect:）与
 * kind 一一对应 —— 复核守卫按前缀分流匹配策略。
 */
export function criterionOfExpectation(input: ExpectationInputs): { criterion: string; kind: VerifiedCriterionKind } | null {
  const t = typeof input?.expectedText === 'string' ? input.expectedText.trim() : '';
  if (t) return { criterion: `text:${t}`, kind: 'expected_text' };
  const c = typeof input?.expectedChange === 'string' ? input.expectedChange.trim() : '';
  if (c) return { criterion: `change:${c}`, kind: 'expected_change' };
  const e = typeof input?.expectedEffect === 'string' ? input.expectedEffect.trim() : '';
  if (e) return { criterion: `effect:${e}`, kind: 'expected_effect' };
  return null;
}

// ─── ΑΚΜΗ-1：判据核对的事实查账面（autonomy runtime 消费 · 纯函数） ───

// A cached assertion is already interpreted evidence. Reapplying OCR
// tolerance or substring matching would silently change what was verified.
function foldedNeedleMatch(needle: string, bareFact: string): boolean {
  return needle === bareFact.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * 判据账的事实查账（纯函数、绝不抛）：给定判据对（text + 原始下标）与当前
 * 世界指纹，返回**经已证事实直接判 met** 的判据证据。
 * 判决律：
 *   · 只查肯定判据（must-appear）—— 否定判据（证伪面）永远要新鲜语料，
 *     「过去没有」证明不了「现在没有」；
 *   · 同屏律：事实指纹与当前世界相似度 ≥0.9（双缺席亦同屏；单侧缺席不命中
 *     —— 保守）；
 *   · TTL / 会话键 / surface 身份由账本侧严格过滤，provider 仅供给默认会话。
 *   · freshEvidenceCriteria 内的文本是修订后的新主张：旧事实（含包含匹配）一律
 *     无授权，必须由本轮 OCR 重新证明。
 * 消费方（autonomy runtime.checkCriteria）：OCR 未证真的肯定判据先过本面 ——
 * 已付费证据不重复付费（r33a 终局复核经济学）。
 */
export function criteriaMetViaFacts(
  criteria: Array<{ text: unknown; index: number }>,
  worldFingerprint: string | null,
  now: number = Date.now(),
  opts: { sessionId?: string; surface?: string; freshEvidenceCriteria?: ReadonlySet<string> } = {},
): Array<{ index: number; status: 'met' }> {
  try {
    if (!Array.isArray(criteria) || criteria.length === 0) return [];
    const wf = typeof worldFingerprint === 'string' && worldFingerprint.length > 0 ? worldFingerprint : null;
    const querySurface = typeof opts.surface === 'string' ? opts.surface : undefined;
    const facts = listVerifiedFacts(effectiveSessionId(opts.sessionId)).filter(f =>
      f.surface === querySurface && now - f.at >= -60_000 && now - f.at <= VERIFIED_FACT_TTL_MS);
    if (facts.length === 0) return [];
    const out: Array<{ index: number; status: 'met' }> = [];
    for (const pair of criteria) {
      if (pair === null || typeof pair !== 'object') continue;
      if (typeof pair.index !== 'number' || !Number.isInteger(pair.index) || pair.index < 0) continue;
      if (typeof pair.text === 'string' && opts.freshEvidenceCriteria?.has(pair.text)) continue;
      const parsed = parseCriterion(pair.text);
      if (parsed.polarity !== 'must-appear' || parsed.needle === '') continue;
      const hit = facts.some(f => {
        const bare = f.criterion.replace(/^[a-z]+:/, '');
        if (!foldedNeedleMatch(parsed.needle, bare)) return false;
        if (wf === null && f.fingerprint === null) return true;
        if (wf !== null && f.fingerprint !== null) return similarity(f.fingerprint, wf) >= VERIFIED_FACT_MIN_SIMILARITY;
        return false;
      });
      if (hit) out.push({ index: pair.index, status: 'met' });
    }
    return out;
  } catch {
    return []; // 防御式：查账故障 ⇒ 零贡献（判定与无账时一致）
  }
}
