// src/actionDynamics.ts
// Φ 纪元（Φ-1 前额叶预演）：反射环的动作动力学记忆 —— 身体第一次在落锤前
// 预演、落锤后对账。
//
// 旧况：知识管线（D-7）里住着一个世界模型（worldModel.ts：屏幕类型学 +
// 转移动力学 + 预测误差），但反射环（click/type/scroll 工具）从不咨询它 ——
// 海马体与运动皮层之间没有神经连接。本器官是反射级的动力学前额叶：
//
//   场景类型 —— 在线贪心聚类（与 worldModel.typeOf 的"增量聚类、贪心首遇"
//     同族），但用反射环免费就有的双指纹（dhash×phash，S-6 双指共识方言）
//     而非元素场景补丁：零额外感知成本，每次 captureBefore 顺手分类。
//   转移统计 —— (类型, 动作键) → 成败 + 去向分布；动作键单源复用
//     knowledge/worldModel.transitionActionKey（4×4 量化方言 —— D-7 与反射环
//     说同一门坐标语言）。
//   预演 foresee —— Jeffreys Beta(½,½) 后验：成功率点估计 + 95% 上界
//     （Lentz 连分式，与熔断臂同门数学 —— betaMath.ts 公共单源）+ 最可能去向。
//   对账 learn/surprise —— 动作后登记转移；去向的 -log2 惊讶比特
//     （Laplace 平滑，α=½ 与 worldModel.SURPRISE_ALPHA 同族）。
//
// Θ 纪元（世界纪元）升级：反射世界图景从"永不忘的计数器"进化为时变系统 ——
//   遗忘：证据半衰期 7 天（像素级场景比 D-7 的语义类型学更脆，遗忘更快）；
//     读（foresee/surprise）以有效视图定价，写（observe）先折旧后入账。
//   路线：route() 多步前瞻（Dijkstra 比特最短路，worldGraph 单源）——
//     "从这类屏怎么走到那类屏"第一次有答案。
//   回收：衰减到回收线以下的行、from 型已被容量驱逐的悬空行，整行遗忘。
//   固化：exportSnapshot/restoreSnapshot —— 反射动力学第一次能活过进程边界
//     （海马固化；persistence.ts 第三器官）。
//
// 诚实边界：无证据 ⇒ foresee 返回 null（诚实的无知，绝不编造预测）；
// 预演只做透明披露（锚点 prior + 谨慎提示），不拦动作 —— 拦截权在熔断器
// 与守卫（决策面分离：前额叶出意见，杏仁核才有刹车）。
import { similarity } from './perceptualHash';
import { betaPosteriorBound } from './betaMath';
import { transitionActionKey } from './knowledge/worldModel';
import type { AtomicAction } from './knowledge/contracts';
import type { KnowledgeError, Result } from './knowledge/contracts';
import {
  effectiveView, materializeDecay, pruneTransitions, routeOver,
  SWEEP_INTERVAL_MS, type TransitionRow, type WorldRoute,
} from './worldGraph';
import { registerAutonomic } from './autonomic';

// ─── 算法形状字面量（出册常数 —— 与 worldModel 同族的数值纪律） ───

/** 场景同型认定阈值（dHash 相似度）：与 uiMemory 场景匹配 / 既视感召回
 *  同一门方言（≥0.90 = 同场景）。校准：包络内不敏感 —— 值即"场景"的定义。 */
const TYPE_MATCH_SIMILARITY = 0.90;
/** 双指共识复核阈值（pHash 频谱域 ≥0.85 才认同型）—— S-6 既视感同律：
 *  同梯度不同内容的假同型被第二指否决；任一指缺席 ⇒ 单指判定（降级诚实）。 */
const TYPE_CONSENSUS_SIMILARITY = 0.85;
/** 场景类型容量：超出驱逐"会员数最少"的类型（在线聚类的有界性义务 ——
 *  反射环每小时可能过百屏，无界注册表是内存泄漏的温床）。 */
const TYPE_CAPACITY = 24;
/** Jeffreys 无信息先验 α=β=½（唯一有不变性推导的二先验 —— 与
 *  worldModel.SURPRISE_ALPHA、E1 舰队先验下限 0.5 同族数值纪律）。 */
const JEFFREYS_ALPHA = 0.5;
/** 预演披露的最小证据门槛：少于此的"预测"是噪声不是知识。 */
const FORESEE_MIN_EVIDENCE = 3;
/** 谨慎提示门槛：成功率 95% 上界仍低于此值（证据 ≥5）—— 历史强烈暗示
 *  此处动作会失败。只提示，不拦截（拦截权在守卫）。 */
const CAUTION_UPPER95 = 0.35;
const CAUTION_MIN_EVIDENCE = 5;
/**
 * Θ 纪元出册常数：反射动力学的证据半衰期（7 天）。
 * 反射环的"场景"是像素指纹（dhash）—— 一次应用改版/换主题/换分辨率就换
 * 了整个类型学，比 D-7 的语义类型学（30 天）更脆，遗忘更快。
 */
const REFLEX_HALF_LIFE_MS = 7 * 24 * 3_600_000;

/** 场景类型条目：双指纹（phash 缺席 = 单指降级）+ 会员计数 */
interface ScreenType {
  surface: string | null;
  dhash: string;
  phash: string | null;
  members: number;
}

/** 转移统计条目（与 worldModel.transitions 同构 —— 反射级小兄弟；
 *  Θ：携带 lastSeen 时钟，证据随时间折旧） */
interface TransitionStats {
  total: number;
  success: number;
  next: Map<string, number>;
  lastSeen: number;
}

/** 预演报告：动作前的期望披露（null = 无证据的诚实无知） */
export interface Foresight {
  /** 此 (场景类型, 动作键) 上的有效观察次数（Θ：折旧后 —— 老证据不值新钱） */
  evidence: number;
  /** Jeffreys 后验成功率点估计 (s+½)/(n+1) */
  successProb: number;
  /** 成功率的 95% 上界（Beta 分位数）—— 上界也低 = 历史强烈说"别" */
  successUpper95: number;
  /** 最可能去向类型（null = 历史全部原地踏步/去向未铸型） */
  destination: { typeId: string; prob: number } | null;
  /** 历史强烈暗示失败（evidence ≥ CAUTION_MIN_EVIDENCE 且上界 < CAUTION_UPPER95） */
  caution: boolean;
}

/** 意外报告：动作后对账（世界去了预测之外的哪） */
export interface OutcomeSurprise {
  bits: number;
  novel: boolean;
}

/** 反射环动作的最小结构（kind + 坐标参数 —— 与 AtomicAction 结构相容） */
export type ReflexAction = Pick<AtomicAction, 'kind'> & { args?: Record<string, unknown> };

/** 动作键（单源代理）：D-7 与反射环共用 transitionActionKey 的量化方言 */
export function actionKeyOf(action: ReflexAction): string {
  return transitionActionKey(action as AtomicAction);
}

/**
 * Σ 纪元（Σ-4 罗盘）：标签分词器（纯函数，单一真理源 —— labelType 投票与
 * compass 意图匹配共用同一门语言）。拉丁/数字连续段 ≥2 字符成词；CJK
 * 连续段整段成词（"设置面板"是一词不是四个字）。
 */
export function labelTokens(text: string): string[] {
  if (!text || typeof text !== 'string') return [];
  const raw = text.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? [];
  return raw.filter(t => /[\u4e00-\u9fff]/.test(t) || t.length >= 2);
}

/** Σ-4：每类型标签词上限（词频表的容量纪律 —— 与 TYPE_CAPACITY 同族的有界性义务） */
const LABEL_WORDS_CAP = 16;

class ActionDynamics {
  private types = new Map<string, ScreenType>();
  private transitions = new Map<string, TransitionStats>();
  private typeCounter = 0;
  private enabled = true;
  /** 当前场景类型（最近一次 classify 的判归 —— 髓鞘路径下 foresee 的诚实缓存：
   *  原子端点的 before 指纹在动作后才随证据返回，预演只能用"动作前最近
   *  稳定场景"的代理；stale 风险由 learn 侧的实分类对账兜底） */
  private current: string | null = null;
  private currentBySurface = new Map<string | null, string>();
  /** Θ 纪元：回收扫描节流锚 + 容量驱逐脏标记（驱逐后悬空行即刻可回收） */
  private lastSweepAt = 0;
  private evictedSinceSweep = false;
  /** Σ 纪元（Σ-4）：场景类型标签投票册 —— typeId → 词频表（罗盘的语义索引） */
  private labels = new Map<string, Map<string, number>>();

  /** config 接线（index.ts apply）：关闭 ⇒ foresee 恒 null、observe 丢弃 */
  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  /** 当前场景类型：无参为最近判归；null 为旧主屏；显式 surface 为该屏缓存。 */
  currentType(surface?: string | null): string | null {
    return surface === undefined ? this.current : (this.currentBySurface.get(surface) ?? null);
  }

  /**
   * 场景分类：在线贪心聚类（指认即注册 —— 与 worldModel.typeOf 同律）。
   * dHash 相似度 ≥0.90 的既有类型中取最似者；双指在场则 pHash 复核（<0.85
   * 否决 —— 同梯度不同内容的假同型）；无匹配 ⇒ 铸新类型（容量满驱逐最少
   * 会员的旧类型，其转移统计由回收扫描收走 —— Θ 纪元：诚实代价兑现为
   * 回收，悬空行不再永生）。无 dhash（验证关闭/降级路径）⇒ null：看不见
   * ≠ 真空屏。
   */
  classify(dhash: string | null | undefined, phash?: string | null, surface?: string | null): string | null {
    if (!dhash) return null;
    const surfaceKey = surface ?? null;
    if (surfaceKey !== null && (typeof surfaceKey !== 'string' || surfaceKey.length === 0)) return null;
    let bestId: string | null = null;
    let bestSim = 0;
    for (const [id, t] of this.types) {
      if (t.surface !== surfaceKey) continue;
      const sim = similarity(dhash, t.dhash);
      if (sim > bestSim) { bestSim = sim; bestId = id; }
    }
    let classified: string;
    if (bestId !== null && bestSim >= TYPE_MATCH_SIMILARITY) {
      const t = this.types.get(bestId)!;
      // 双指共识：两指俱在 ⇒ 频谱域复核；任一缺席 ⇒ 单指判定（降级诚实，
      // 与 S-6 既视感同律 —— 第二指只做否决，不做第二门票）
      if (t.phash && phash && similarity(phash, t.phash) < TYPE_CONSENSUS_SIMILARITY) {
        // 第一指说同型、第二指异议 ⇒ 视为异型：铸新类型（两指指纹各自入册）
        classified = this.mint(dhash, phash, surfaceKey);
      } else {
        t.members += 1;
        if (phash && !t.phash) t.phash = phash; // 后见补指：下次起双指复核
        classified = bestId;
      }
    } else {
      classified = this.mint(dhash, phash, surfaceKey);
    }
    this.current = classified;
    this.currentBySurface.set(surfaceKey, classified);
    return classified;
  }

  /** 铸新类型（容量满驱逐最少会员的旧类型 —— 在线聚类的有界性义务） */
  private mint(dhash: string, phash: string | null | undefined, surface: string | null): string {
    this.typeCounter += 1;
    const id = `scene-${this.typeCounter}`;
    if (this.types.size >= TYPE_CAPACITY) {
      let evictId: string | null = null;
      let evictMembers = Infinity;
      for (const [tid, t] of this.types) {
        if (t.members < evictMembers) { evictMembers = t.members; evictId = tid; }
      }
      if (evictId !== null) {
        this.types.delete(evictId);
        this.labels.delete(evictId); // Σ-4：标签随型殉葬（悬空标签 = 记忆幽灵）
        for (const [screen, currentId] of this.currentBySurface) {
          if (currentId === evictId) this.currentBySurface.delete(screen);
        }
        this.evictedSinceSweep = true; // Θ：驱逐 ⇒ 悬空行进入下次回收的清册
      }
    }
    this.types.set(id, { surface, dhash, phash: phash ?? null, members: 1 });
    return id;
  }

  /**
   * Σ 纪元（Σ-4 罗盘）：场景类型命名 —— 模型的 target_description 向类型
   * 投票。typeId（scene-N）是黑话，LLM 读不懂；标签让"scene-3"变成
   * "scene-3 (settings panel)"，罗盘的意图→目标映射才有语义面可用。
   * 投票律：一词一票；词频表超容（LABEL_WORDS_CAP）淘汰最少票词 ——
   * 场景的常用名自然沉淀，一次性噪声词自然出局。
   */
  labelType(typeId: string, text: string): void {
    if (!typeId || !this.types.has(typeId)) return;
    const tokens = labelTokens(text);
    if (tokens.length === 0) return;
    let words = this.labels.get(typeId);
    if (!words) {
      words = new Map<string, number>();
      this.labels.set(typeId, words);
    }
    for (const tok of tokens) {
      words.set(tok, (words.get(tok) ?? 0) + 1);
    }
    if (words.size > LABEL_WORDS_CAP) {
      const keep = [...words.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, LABEL_WORDS_CAP);
      this.labels.set(typeId, new Map(keep));
    }
  }

  /** Σ-4：类型标签（票数降序 top-3 词，空格连接；无名 ⇒ null 诚实缺席） */
  typeLabel(typeId: string): string | null {
    const words = this.labels.get(typeId);
    if (!words || words.size === 0) return null;
    return [...words.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([w]) => w)
      .join(' ');
  }

  /** Σ-4：已命名类型数（体检面 —— 罗盘的语义覆盖率） */
  labeledTypes(): number {
    let n = 0;
    for (const id of this.labels.keys()) if (this.types.has(id)) n += 1;
    return n;
  }

  /** Σ-4：已命名类型清单（罗盘的候选枚举面 —— 只读，升序稳定） */
  labeledTypeIds(): string[] {
    const ids: string[] = [];
    for (const id of this.labels.keys()) if (this.types.has(id)) ids.push(id);
    return ids.sort();
  }

  /** 转移登记（异常诚实：非法输入整批拒绝 —— 与 worldModel.observe 同律）。
   *  Θ 纪元：先折旧后入账（证据带时钟）；回收扫描摊销在此执行。 */
  observe(fromTypeId: string, actionKeyStr: string, toTypeId: string, success: boolean, now: number = Date.now()): boolean {
    if (!fromTypeId || !actionKeyStr || !toTypeId || typeof success !== 'boolean') return false;
    const from = this.types.get(fromTypeId);
    const to = this.types.get(toTypeId);
    if (from && to && from.surface !== to.surface) return false;
    if (!this.enabled) return true; // 关闭 ⇒ 丢弃但不动既有记忆（开关语义：静默，不忘却）
    const key = `${fromTypeId}|${actionKeyStr}`;
    let stats = this.transitions.get(key);
    if (!stats) {
      stats = { total: 0, success: 0, next: new Map(), lastSeen: now };
      this.transitions.set(key, stats);
    }
    materializeDecay(stats, now, REFLEX_HALF_LIFE_MS);
    stats.total += 1;
    if (success) stats.success += 1;
    stats.next.set(toTypeId, (stats.next.get(toTypeId) ?? 0) + 1);
    // Θ 纪元（死证据回收）：节流 60s，或容量驱逐后即刻一次（悬空行不隔夜）
    if (now - this.lastSweepAt >= SWEEP_INTERVAL_MS || this.evictedSinceSweep) {
      this.lastSweepAt = now;
      this.evictedSinceSweep = false;
      pruneTransitions(this.transitions as Map<string, TransitionRow>, now, REFLEX_HALF_LIFE_MS,
        typeId => !this.types.has(typeId));
    }
    return true;
  }

  /** 预演：Jeffreys Beta(½,½) 后验的成功率估计 + 去向分布（无证据 ⇒ null）。
   *  Θ：有效视图定价 —— 证据折旧后不足门槛 ⇒ 前额叶重新装作不知道。 */
  foresee(typeId: string | null, actionKeyStr: string, now: number = Date.now()): Foresight | null {
    if (!this.enabled || !typeId || !actionKeyStr) return null;
    const stats = this.transitions.get(`${typeId}|${actionKeyStr}`);
    if (!stats) return null;
    const eff = effectiveView(stats, now, REFLEX_HALF_LIFE_MS);
    if (eff.total < FORESEE_MIN_EVIDENCE) return null;
    const s = eff.success;
    const f = eff.total - s;
    let destination: Foresight['destination'] = null;
    let bestN = 0;
    for (const [toId, n] of eff.next) {
      if (n > bestN && toId !== typeId) { bestN = n; destination = { typeId: toId, prob: Math.round((n / eff.total) * 1000) / 1000 }; }
    }
    return {
      evidence: Math.round(eff.total * 1000) / 1000,
      successProb: Math.round(((s + JEFFREYS_ALPHA) / (eff.total + 1)) * 1000) / 1000,
      successUpper95: Math.round(betaPosteriorBound(s, f, 0.95, true, JEFFREYS_ALPHA, JEFFREYS_ALPHA) * 1000) / 1000,
      destination,
      caution: eff.total >= CAUTION_MIN_EVIDENCE
        && betaPosteriorBound(s, f, 0.95, true, JEFFREYS_ALPHA, JEFFREYS_ALPHA) < CAUTION_UPPER95,
    };
  }

  /**
   * 对账（意外比特）：实际去向的 -log2 平滑概率 —— 与 worldModel.surprise
   * 同公式族（Laplace α=½；"我没见过"≠"这不可能"）。Θ：有效视图定价。
   */
  surprise(typeId: string | null, actionKeyStr: string, actualTypeId: string | null, now: number = Date.now()): OutcomeSurprise | null {
    if (!typeId || !actionKeyStr || !actualTypeId || typeId === actualTypeId) return null;
    const stats = this.transitions.get(`${typeId}|${actionKeyStr}`);
    if (!stats) return null;
    const eff = effectiveView(stats, now, REFLEX_HALF_LIFE_MS);
    const count = eff.next.get(actualTypeId) ?? 0;
    const p = (count + JEFFREYS_ALPHA) / (eff.total + JEFFREYS_ALPHA * (eff.next.size + 1));
    return {
      bits: Math.round(-Math.log2(p) * 1000) / 1000,
      novel: count === 0,
    };
  }

  /**
   * Λ 忆-3（睡眠固化作业①）：死证据回收的公开触发面 —— 常规路径靠 60s
   * 节流自动回收；睡眠周期显式扫一次（悬空行/过期证据不隔夜）。返回回收行数。
   */
  sweepNow(now: number = Date.now()): number {
    const before = this.transitions.size;
    pruneTransitions(this.transitions as Map<string, TransitionRow>, now, REFLEX_HALF_LIFE_MS,
      typeId => !this.types.has(typeId));
    this.lastSweepAt = now;
    this.evictedSinceSweep = false;
    return before - this.transitions.size;
  }

  /**
   * Θ 纪元（路线规划）：从当前/指定场景型到目标场景型的已知最佳动作序列。
   * Dijkstra 比特最短路（worldGraph 单源 —— 与 D-7 worldModel.route 同一份
   * 数学）。from===to ⇒ 空步路线；没画过这张图 ⇒ null（诚实的无知）。
   */
  route(typeId: string | null, targetTypeId: string | null, now: number = Date.now()): WorldRoute | null {
    if (!this.enabled || !typeId || !targetTypeId) return null;
    return routeOver(this.transitions as ReadonlyMap<string, TransitionRow>, typeId, targetTypeId, now, REFLEX_HALF_LIFE_MS);
  }

  /**
   * Θ 纪元（世界图景摘要）：最值得信任的已知路线的可读摘要（self_diagnose
   * 的体检面）。取舍律：先取最弱一环证据最厚（≥1 步）的路线，平局取总意外
   * 更小的 —— 体检只报"最像真知识的一条路"，不倾倒整张图。
   */
  bestRouteDigest(now: number = Date.now()): string | null {
    const typeIds = [...this.types.keys()];
    let best: WorldRoute | null = null;
    for (const from of typeIds) {
      for (const to of typeIds) {
        if (from === to) continue;
        const r = this.route(from, to, now);
        if (!r || r.steps.length === 0 || !Number.isFinite(r.evidence)) continue;
        if (!best
          || r.evidence > best.evidence
          || (r.evidence === best.evidence && r.bits < best.bits)) {
          best = r;
        }
      }
    }
    if (!best) return null;
    // Σ-4：类型带名出场（无名类型退化为裸 id —— 诚实缺席）
    const named = (id: string) => {
      const label = this.typeLabel(id);
      return label ? `${id}(${label})` : id;
    };
    const hops = best.steps
      .map(s => `${named(s.from)} -[${s.action} p=${s.successProb}]-> ${named(s.to)}`)
      .join(' ')
      .slice(0, 200);
    return `${hops} (${best.bits}b, weakest edge n=${best.evidence})`;
  }

  /** 可观测面（quality_checkup / 测试消费；Θ：observations 为有效值） */
  stats(now: number = Date.now()): { types: number; transitions: number; observations: number; enabled: boolean } {
    let observations = 0;
    for (const t of this.transitions.values()) observations += effectiveView(t, now, REFLEX_HALF_LIFE_MS).total;
    return {
      types: this.types.size,
      transitions: this.transitions.size,
      observations: Math.round(observations * 1000) / 1000,
      enabled: this.enabled,
    };
  }

  /**
   * Θ 纪元（海马固化）：反射动力学的持久化快照 —— 完整类型学（双指纹 +
   * 会员数）+ 转移统计（含时钟）+ 计数器。current 判归不落盘（运行时状态，
   * 重启后由下一次 classify 重铸）。
   * Σ 纪元（Σ-4）：labels 追加为**可选**字段 —— Θ 旧纪元快照（无此键）
   * 自然降级为"无名类型"，不构成版本升级（加法字段双向兼容：旧读新丢
   * labels、新读旧无 labels，语义字段零改动）。
   */
  exportSnapshot(): {
    version: 1;
    types: Array<{ id: string; surface: string | null; dhash: string; phash: string | null; members: number }>;
    transitions: Array<{ from: string; action: string; total: number; success: number; next: Array<[string, number]>; lastSeen: number }>;
    typeCounter: number;
    labels?: Array<{ type: string; words: Array<[string, number]> }>;
  } {
    return {
      version: 1,
      types: [...this.types.entries()].map(([id, t]) => ({ id, surface: t.surface, dhash: t.dhash, phash: t.phash, members: t.members })),
      transitions: [...this.transitions.entries()].map(([key, t]) => {
        const pipe = key.indexOf('|');
        return {
          from: key.slice(0, pipe), action: key.slice(pipe + 1),
          total: t.total, success: t.success, next: [...t.next.entries()], lastSeen: t.lastSeen,
        };
      }),
      typeCounter: this.typeCounter,
      labels: [...this.labels.entries()].map(([type, words]) => ({ type, words: [...words.entries()] })),
    };
  }

  /** 快照水合（异常诚实）：先验后写，任一非法 ⇒ 整体拒绝绝不半水合。
   *  悬空执法：from 型必须在类型册上（运行时回收保证不落悬空行）；next 的
   *  目的地允许悬空 —— 被容量驱逐的目的地是合法的历史（计数不撒谎）。 */
  restoreSnapshot(snap: unknown): Result<void, KnowledgeError> {
    const bad = (field: string, reason: string): Result<void, KnowledgeError> =>
      ({ ok: false, error: { field, reason } });
    if (!snap || typeof snap !== 'object') return bad('snapshot', 'snapshot must be an object');
    const s = snap as Record<string, unknown>;
    if (s.version !== 1) return bad('snapshot.version', `unsupported version ${JSON.stringify(s.version)}`);
    if (!Array.isArray(s.types) || !Array.isArray(s.transitions)) {
      return bad('snapshot', 'types and transitions must be arrays');
    }
    const typeIds = new Set<string>();
    const typeEntries: Array<[string, ScreenType]> = [];
    for (const t of s.types) {
      const ty = t as { id?: unknown; surface?: unknown; dhash?: unknown; phash?: unknown; members?: unknown } | null;
      if (!ty || typeof ty.id !== 'string' || !ty.id || typeIds.has(ty.id)) {
        return bad('snapshot.types', `type id must be unique non-empty string, got ${JSON.stringify(ty?.id)}`);
      }
      typeIds.add(ty.id);
      const surface = ty.surface === undefined ? null : ty.surface;
      if (surface !== null && (typeof surface !== 'string' || surface.length === 0)) {
        return bad('snapshot.types', `type "${ty.id}" surface must be non-empty string or null`);
      }
      if (typeof ty.dhash !== 'string' || ty.dhash.length === 0) {
        return bad('snapshot.types', `type "${ty.id}" dhash must be non-empty string`);
      }
      if (ty.phash !== null && typeof ty.phash !== 'string') {
        return bad('snapshot.types', `type "${ty.id}" phash must be string or null`);
      }
      if (typeof ty.members !== 'number' || ty.members < 1) {
        return bad('snapshot.types', `type "${ty.id}" members must be number >= 1`);
      }
      typeEntries.push([ty.id, { surface, dhash: ty.dhash, phash: ty.phash, members: ty.members }]);
    }
    const typeById = new Map(typeEntries);
    const tol = (v: number) => 1e-6 * Math.max(1, v);
    for (const t of s.transitions) {
      const tr = t as { from?: unknown; action?: unknown; total?: unknown; success?: unknown; next?: unknown; lastSeen?: unknown } | null;
      if (!tr || typeof tr.from !== 'string' || typeof tr.action !== 'string' || !tr.from || !tr.action) {
        return bad('snapshot.transitions', 'from/action must be non-empty strings');
      }
      if (!typeIds.has(tr.from)) {
        return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" dangles: from type not in snapshot.types`);
      }
      if (typeof tr.lastSeen !== 'number' || !Number.isFinite(tr.lastSeen) || tr.lastSeen < 0) {
        return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" lastSeen must be finite number >= 0`);
      }
      if (typeof tr.total !== 'number' || !Number.isFinite(tr.total) || tr.total < 0.25 ||
          typeof tr.success !== 'number' || tr.success < 0 || tr.success > tr.total + tol(tr.total)) {
        return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" has invalid total/success counts`);
      }
      if (!Array.isArray(tr.next) || !tr.next.every((p: unknown) =>
        Array.isArray(p) && p.length === 2 && typeof (p as unknown[])[0] === 'string' &&
        typeof (p as unknown[])[1] === 'number' && Number.isFinite((p as unknown[])[1] as number))) {
        return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" next must be [string, number] pairs`);
      }
      const seenNext = new Set<string>();
      let nextSum = 0;
      for (const p of tr.next as Array<[string, number]>) {
        if (seenNext.has(p[0])) {
          return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" has duplicate next key "${p[0]}"`);
        }
        seenNext.add(p[0]);
        const destination = typeById.get(p[0]);
        if (destination && destination.surface !== typeById.get(tr.from)!.surface) {
          return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" crosses surface to "${p[0]}"`);
        }
        nextSum += p[1];
      }
      if (Math.abs(nextSum - tr.total) > tol(tr.total)) {
        return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" bookkeeping broken: sum(next)=${nextSum} != total=${tr.total}`);
      }
    }
    // Σ-4：可选标签预检（Θ 旧纪元快照无此键 ⇒ 无名，诚实降级不拒收）。
    // 预检先于换脑：标签段的非法要在**任何**写入前裁决 —— 中途返回会留下
    // 半水合的脑（类型/转移已换、typeCounter 未换 ⇒ mint() 与恢复的型 id
    // 撞号，转移悄悄挂错屏型）。
    if (s.labels !== undefined && !Array.isArray(s.labels)) {
      return bad('snapshot.labels', 'labels must be an array when present');
    }
    const labelEntries: Array<[string, Map<string, number>]> = [];
    if (Array.isArray(s.labels)) {
      for (const l of s.labels) {
        const lb = l as { type?: unknown; words?: unknown } | null;
        if (!lb || typeof lb.type !== 'string' || !typeIds.has(lb.type)) {
          return bad('snapshot.labels', `label type must be a known type id, got ${JSON.stringify(lb?.type)}`);
        }
        if (!Array.isArray(lb.words) || !lb.words.every((p: unknown) => {
          if (!Array.isArray(p) || p.length !== 2) return false;
          const [w, n] = p as unknown[];
          return typeof w === 'string' && w.length > 0 &&
            typeof n === 'number' && Number.isFinite(n) && n > 0;
        })) {
          return bad('snapshot.labels', `labels for "${lb.type}" must be [word, count>0] pairs`);
        }
        labelEntries.push([lb.type, new Map(lb.words as Array<[string, number]>)]);
      }
    }
    // 换脑：预检全过后整批入账（类型、转移、标签、计数器、判归一体落位）
    this.types.clear();
    this.transitions.clear();
    this.labels.clear();
    this.currentBySurface.clear();
    for (const [id, type] of typeEntries) this.types.set(id, type);
    for (const t of s.transitions) {
      const tr = t as { from: string; action: string; total: number; success: number; next: Array<[string, number]>; lastSeen: number };
      this.transitions.set(`${tr.from}|${tr.action}`, {
        total: tr.total, success: tr.success, next: new Map(tr.next), lastSeen: tr.lastSeen,
      });
    }
    for (const [type, words] of labelEntries) this.labels.set(type, words);
    this.typeCounter = typeof s.typeCounter === 'number' && Number.isFinite(s.typeCounter)
      ? Math.max(0, Math.floor(s.typeCounter)) : this.types.size;
    this.current = null; // 运行时判归不复活 —— 下一次 classify 重铸
    return { ok: true, value: undefined };
  }

  /** 生命周期归零（自主神经点名；测试同用） */
  reset(): void {
    this.types.clear();
    this.transitions.clear();
    this.labels.clear();
    this.currentBySurface.clear();
    this.typeCounter = 0;
    this.current = null;
    this.lastSweepAt = 0;
    this.evictedSinceSweep = false;
  }
}

export const actionDynamics = new ActionDynamics();

// Ψ 纪元律（Ψ-3）：复位反射在器官出生地入册
registerAutonomic({
  id: 'action-dynamics', order: 75,
  reset: () => actionDynamics.reset(),
  note: '前额叶动力学记忆归零（场景类型 + 转移统计）',
});
