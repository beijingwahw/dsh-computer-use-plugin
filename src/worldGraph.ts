// src/worldGraph.ts
// Θ 纪元（世界纪元）立法：世界图景数学的单源模块 —— 遗忘动力学 + 路线规划。
//
// 与 Φ-0 的 betaMath 同一条立法：两个世界模型（D-7 的 worldModel —— 语义类型学；
// 反射环的 actionDynamics —— 指纹类型学）各自维护一份转移统计表，但它们对
// 「证据如何老化」与「如何在图上找路」必须给出同一份答案 —— 否则知识管线说
// 这条路已遗忘、反射环说它仍新鲜，就是两个器官对同一个世界各执一词。
// 数学进本模块单源，漂移在结构上不可表达。
//
// 数学根基：
//   遗忘 —— 指数时间衰减（半衰期族）：有效证据 = 已记证据 × 2^(−Δt/T½)。
//     与 knowledgeBase 的 E-1 间隔重复（halfLifeMs 随复证增长）同族但更简：
//     转移证据不区分「稳定性」，统一半衰期 —— 世界模型记的是环境不是记忆者。
//   路线 —— Dijkstra 最短路，边权 = −log₂(p̂)，p̂ 为 Jeffreys 平滑成功率
//     (s+½)/(n+1)。路线总代价以比特计（与 surprise 同一货币）：
//     一条路线的 bits 就是「世界沿这条路走的总意外」。
//
// 异常诚实铁律（与两器官同律）：纯函数、永不 throw；看不见/到不了 ⇒ null。

// ─── 算法形状字面量（出册常数 —— 与 worldModel/actionDynamics 同族的数值纪律）───

/**
 * 衰减粒度律：流逝时间小于 1s ⇒ 衰减因子恒为 1（数学上的零遗忘）。
 * 理由：1s 老化对 7~30 天半衰期的证据只打 ≤1.2×10⁻⁶ 的相对折扣 —— 远低于
 * 一切输出精度；丢弃它换来的是「同一瞬间写读」的逐位确定性（零回归律的
 * 执法前提）。遗忘从秒级老化开始计账，毫秒级时钟抖动不构成遗忘。
 */
export const DECAY_GRANULARITY_MS = 1_000;

/**
 * 死证据回收线：有效证据（衰减后）跌破半个观察 ⇒ 该转移行整行遗忘删除。
 * 半个观察撑不起任何平滑概率的分子 —— 留着只让图越来越像考古现场。
 */
export const PRUNE_FLOOR = 0.5;

/** 回收扫描最小间隔（ms）：摊销成本 —— 每次观察都全表扫是 O(行数) 的浪费。 */
export const SWEEP_INTERVAL_MS = 60_000;

/** Jeffreys 无信息先验 α=β=½ —— 与 actionDynamics.JEFFREYS_ALPHA、
 *  worldModel.SURPRISE_ALPHA 同族数值纪律（唯一有不变性推导的二先验）。 */
export const JEFFREYS_ALPHA = 0.5;

/**
 * 转移统计行（两个世界模型的公共形状）：total/success 可为小数 ——
 * 衰减之后证据是连续量，不再是整数计数。lastSeen 是该行最后一次
 * 「吃到新鲜证据」的时刻（衰减的锚点）。
 */
export interface TransitionRow {
  total: number;
  success: number;
  next: Map<string, number>;
  lastSeen: number;
}

/** 路线的一步：在某类屏上做一个动作键，以某平滑成功率去往下一类屏 */
export interface WorldRouteStep {
  from: string;
  action: string;
  to: string;
  /** Jeffreys 平滑成功率 (s_eff+½)/(n_eff+1) */
  successProb: number;
}

/** 世界路线：从 A 型屏到 B 型屏的已知最佳动作序列（多步前瞻的产物） */
export interface WorldRoute {
  steps: WorldRouteStep[];
  /** 路线总代价（bits）= Σ −log₂p̂ —— 沿此路线走完的总意外 */
  bits: number;
  /** 复合成功率 = Πp̂ = 2^(−bits)（点估计连乘） */
  successProb: number;
  /** 最弱一环的有效证据（min over steps —— 路线的可信度由最薄弱的边决定） */
  evidence: number;
}

/**
 * 衰减因子：2^(−elapsed/halfLife)。
 * 粒度律执法：elapsed < 1s（或非有限/非正）⇒ 恒 1；halfLife 非正（衰减关闭
 * 的部署形态）⇒ 恒 1。半衰期整数倍时因子是精确的 2 的幂 —— 浮点乘法逐位精确。
 */
export function decayFactor(elapsedMs: number, halfLifeMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
  if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) return 1;
  if (elapsedMs < DECAY_GRANULARITY_MS) return 1;
  return Math.pow(2, -elapsedMs / halfLifeMs);
}

/**
 * 有效视图（纯函数）：行在该时刻的衰减后形态 —— 不修改原行。
 * 读路径（predict/surprise/foresee/route）一律经此视图：世界模型对外的
 * 一切主张都以「现在」定价，不以「记账那一刻」定价。
 */
export function effectiveView(
  row: { total: number; success: number; next: ReadonlyMap<string, number>; lastSeen: number },
  now: number, halfLifeMs: number,
): { total: number; success: number; next: Map<string, number> } {
  const f = decayFactor(now - row.lastSeen, halfLifeMs);
  const next = new Map<string, number>();
  for (const [k, v] of row.next) next.set(k, v * f);
  return { total: row.total * f, success: row.success * f, next };
}

/**
 * 衰减落账（就地）：写路径（observe）在吃进新鲜证据前先把旧行折旧到当下。
 * 比例缩放保持记账不变量 sum(next) === total（同一因子乘两侧）与
 * success ≤ total —— 行内结构关系不因遗忘而破坏。
 */
export function materializeDecay(
  row: { total: number; success: number; next: Map<string, number>; lastSeen: number },
  now: number, halfLifeMs: number,
): void {
  const f = decayFactor(now - row.lastSeen, halfLifeMs);
  if (f !== 1) {
    row.total *= f;
    row.success *= f;
    for (const [k, v] of row.next) row.next.set(k, v * f);
  }
  row.lastSeen = now;
}

/**
 * 死证据回收（有界世界）：有效证据跌破 PRUNE_FLOOR 的行、或 from 型已被
 * 驱逐的悬空行（deadFrom 判定 —— actionDynamics 容量驱逐的诚实代价在此
 * 兑现为回收），整行删除。只删整行（原子性）：绝不留下半行残账破坏
 * sum(next)===total 的记账不变量。返回删除行数（可观测面）。
 */
export function pruneTransitions(
  table: Map<string, TransitionRow>, now: number, halfLifeMs: number,
  deadFrom?: (typeId: string) => boolean,
): number {
  let pruned = 0;
  for (const [key, row] of table) {
    const from = key.slice(0, key.indexOf('|'));
    if ((deadFrom && deadFrom(from)) || effectiveView(row, now, halfLifeMs).total < PRUNE_FLOOR) {
      table.delete(key);
      pruned += 1;
    }
  }
  return pruned;
}

/**
 * 路线规划（Dijkstra）：在转移图上找 总意外（bits）最小的动作序列。
 *   边权 = −log₂p̂，p̂ = (s_eff+½)/(n_eff+1) —— 严格正（Jeffreys 平滑保证
 *   p̂∈(0,1)），Dijkstra 的最优性前提成立；自环边（from===to）恒跳过 ——
 *   正权图上自环永不出现在最短路上，跳过只是省一次无效松弛。
 *   from === to ⇒ 空步路线（bits=0、p=1 —— 「你已经在这」是合法答案）。
 *   到不了（无证据连通）⇒ null：诚实的无知，不是均匀分布的伪装。
 *   确定性：Map 迭代序稳定（插入序），松弛取严格小于 —— 平局取首见，可复现。
 */
export function routeOver(
  table: ReadonlyMap<string, { total: number; success: number; next: ReadonlyMap<string, number>; lastSeen: number }>,
  from: string, to: string, now: number, halfLifeMs: number,
): WorldRoute | null {
  if (!from || !to) return null;
  if (from === to) {
    return { steps: [], bits: 0, successProb: 1, evidence: Number.POSITIVE_INFINITY };
  }
  // 邻接表：from 型 → 边列表（有效视图定价 —— 路线以「现在」的胜率标价）。
  // 平行边（同 from→to 不同动作键）各自入表 —— Dijkstra 自然保留最省的一条，
  // prev 记下取胜的动作键。目的地首见即登记为图节点（无出边 = 死端，诚实）。
  const adj = new Map<string, Array<{ to: string; action: string; p: number; evidence: number }>>();
  for (const [key, row] of table) {
    const pipe = key.indexOf('|');
    if (pipe <= 0) continue;
    const f = key.slice(0, pipe);
    const action = key.slice(pipe + 1);
    const eff = effectiveView(row, now, halfLifeMs);
    if (eff.total <= 0) continue;
    const p = (eff.success + JEFFREYS_ALPHA) / (eff.total + 2 * JEFFREYS_ALPHA);
    if (!Number.isFinite(p) || p <= 0 || p >= 1) continue;
    let list = adj.get(f);
    if (!list) { list = []; adj.set(f, list); }
    for (const [dest] of eff.next) {
      if (dest === f) continue; // 自环边跳过（正权图上永不入最短路）
      if (!adj.has(dest)) adj.set(dest, []);
      list.push({ to: dest, action, p, evidence: eff.total });
    }
  }
  // Dijkstra（小图：数组扫最小 —— 图规模 ≤ 类型数×动作键数，堆是过度工程）
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, { from: string; action: string; p: number; evidence: number }>();
  const done = new Set<string>();
  for (;;) {
    let u: string | null = null;
    let du = Infinity;
    for (const [n, d] of dist) {
      if (!done.has(n) && d < du) { du = d; u = n; }
    }
    if (u === null || u === to) break;
    done.add(u);
    for (const e of adj.get(u) ?? []) {
      if (done.has(e.to)) continue;
      const w = -Math.log2(e.p);
      const nd = du + w;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, { from: u, action: e.action, p: e.p, evidence: e.evidence });
      }
    }
  }
  if (!dist.has(to)) return null;
  // 回溯成步序列
  const steps: WorldRouteStep[] = [];
  let evidence = Number.POSITIVE_INFINITY;
  let cur = to;
  while (cur !== from) {
    const p = prev.get(cur);
    if (!p) return null; // 不可达（防御 —— dist.has 已过滤，此处结构上到不了）
    steps.push({ from: p.from, action: p.action, to: cur, successProb: Math.round(p.p * 1000) / 1000 });
    if (p.evidence < evidence) evidence = p.evidence;
    cur = p.from;
  }
  steps.reverse();
  const bits = dist.get(to)!;
  return {
    steps,
    bits: Math.round(bits * 1000) / 1000,
    successProb: Math.round(Math.pow(2, -bits) * 1000) / 1000,
    evidence: Math.round(evidence * 1000) / 1000,
  };
}
