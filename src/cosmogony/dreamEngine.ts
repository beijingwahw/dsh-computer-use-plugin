// src/cosmogony/dreamEngine.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-1（梦引擎）：习得的前向模拟器 —— P(变化区域 | 动作键, 场景簇)。
//
// 立意（世界级 novelty）：业界 GUI agent 全部「做了才知道」；本仓 prophecy
// （纪元 Ε）审计「下一屏型」的转移，答不了「变化会发生在**哪里**」。梦引擎
// 在线学区域级前向分布 —— 起飞前反事实门（L10 守卫）、沙箱统计模拟器（L8，
// virtualScreen 脱「永 degraded」）、推测性证据预取（L9，motorTiming×预测
// settle 热区）与 prophecy 屏型身份精化（L7 桥）的公共地基。
//
// 数学：
//   · 区域网格 4×4 = 16 格（prophecyActionKey TYPE_QUANTIZE=4 同门方言 ——
//     「在什么样的屏上哪个区」，区域是信号、精确坐标是噪声）。
//   · 每格 Dirichlet/Jeffreys 平滑的伯努利族：p[r] = (h[r]+½)/(n+1)
//     （½ 先验与 worldModel.SURPRISE_ALPHA / betaPosteriorBound 同一数值纪律）。
//   · pAnyChange = (any+½)/(n+1) —— **空变化观察是合法样本**（「按了没反应」
//     的世界学得出停滞概率）；95% Jeffreys CI 复用 betaMath 单源。
//   · 熵：区域命中分布 q_r = h[r]/Σh 的 Shannon 熵（bits）—— 确定性世界 ≈0，
//     均匀世界 ≈ log2(16)=4。
//   · 二层借据（与 PG-7 分层自模型同纲）：簇×动作层（≥5 条）→ 动作全局层
//     （≥12 条）→ 诚实 null（绝不伪造均匀分布的「预测」）。
//
// 诚实铁律：证据不足 ⇒ null；一切公开面永不抛异常。场景簇身份不透明化
//（适配器供 —— 如 actionDynamics 双指共识簇；本器官不重铸指纹方言）。
// 无单例（消费方构造，W-1 无义务）；快照方言 version 1（checkpoint 消费面）。
import { betaPosteriorBound } from '../betaMath';

/** 区域网格边长（4×4 —— prophecy TYPE_QUANTIZE=4 同门方言） */
export const REGION_GRID = 4;
/** 区域格总数 = 16 */
export const REGION_CELLS = REGION_GRID * REGION_GRID;
/** 簇×动作层最小证据量（借据下界：少于 5 条不独立发言） */
export const MIN_EVIDENCE_CLUSTER = 5;
/** 动作全局层最小证据量（上层须更稳 —— 12 条起借） */
export const MIN_EVIDENCE_ACTION = 12;
/** Jeffreys 先验 α=β=½（与 betaPosteriorBound 缺省同纪律） */
const PRIOR_HALF = 0.5;
/** topRegions 的概率门槛（<5% 的区域不进榜 —— 噪声不冒充热区） */
const TOP_REGION_P_MIN = 0.05;
/** topRegions 榜容量 */
const TOP_REGION_MAX = 6;
/** 动作全局层的键前缀（簇键不含 '*' —— 方言不撞） */
const ACTION_GLOBAL_PREFIX = '*|';

/** 学习样本：一次 (场景, 动作) 的真实变化观察（重放/journal 适配器铸造） */
export interface DreamSample {
  /** 场景簇身份（不透明串 —— 适配器供，本器官不重铸指纹方言） */
  sceneCluster: string;
  /** 动作键（prophecyActionKey 方言：kind 或 kind@qx qy） */
  actionKey: string;
  /** 变化区域索引集（0..15；空数组 = 合法的「无变化」观察） */
  changedRegions: number[];
}

/** 前向预测：变化会发生在哪里的分布读数 */
export interface DreamPrediction {
  /** 'cluster'（簇×动作层，n = 簇级证据）| 'action-global'（动作全局借据层） */
  provenance: 'cluster' | 'action-global';
  /** 支撑证据量（对应层） */
  n: number;
  /** P(≥1 区域变化)（Jeffreys 平滑） */
  pAnyChange: number;
  /** P(≥1 变化) 的 Jeffreys 95% CI */
  ciLowPAnyChange: number;
  ciHighPAnyChange: number;
  /** 每区域 P(变化)：长度 16，下标 = 区域索引 */
  regionProb: number[];
  /** 每区域 P(变化) 的 Jeffreys 95% CI 下界（估计量自身不确定度入册 ——
   *  校准审判（kg1 c）与消费方阈值裁决共用同一区间，不另铸第二把尺） */
  regionCiLow: number[];
  /** 每区域 95% CI 上界 */
  regionCiHigh: number[];
  /** 热区榜（p ≥ 0.05，p 降序、索引升序破平，≤6 条） */
  topRegions: Array<{ region: number; p: number }>;
  /** 区域命中分布的 Shannon 熵（bits）：≈0 确定性 / ≈4 均匀 */
  entropyBits: number;
  /** 溯源标记：梦引擎（习得前向模拟） */
  source: 'dream-engine';
}

/** 格子账：一个 (层, 键) 上的计数累积 */
interface Cell { n: number; hits: number[]; any: number }

/** 快照（checkpoint 消费面）：格子账本的水合真相 */
export interface DreamEngineSnapshot {
  version: 1;
  cells: Array<{ key: string; n: number; hits: number[]; any: number }>;
}

/** 合法区域索引（0..15 整数） */
function validRegion(r: unknown): r is number {
  return typeof r === 'number' && Number.isInteger(r) && r >= 0 && r < REGION_CELLS;
}

/**
 * 梦引擎（无单例 —— 消费方构造；一切公开面永不抛）。
 * learn 每条样本双写：簇×动作格 + 动作全局格（借据层的证据源）。
 */
export class DreamEngine {
  private cells = new Map<string, Cell>();

  /** 学习面：一条真实变化观察入账。垃圾样本静默吸收（不抛、不入账）。 */
  learn(sample: unknown): void {
    try {
      if (!sample || typeof sample !== 'object') return;
      const s = sample as { sceneCluster?: unknown; actionKey?: unknown; changedRegions?: unknown };
      const cluster = typeof s.sceneCluster === 'string' ? s.sceneCluster.trim() : '';
      const action = typeof s.actionKey === 'string' ? s.actionKey.trim() : '';
      if (cluster === '' || action === '') return;
      if (!Array.isArray(s.changedRegions)) return;
      const regions: number[] = [];
      for (const r of s.changedRegions) {
        if (validRegion(r) && !regions.includes(r)) regions.push(r);
      }
      const clusterKey = `${cluster}|${action}`;
      const globalKey = ACTION_GLOBAL_PREFIX + action;
      for (const key of [clusterKey, globalKey]) {
        let cell = this.cells.get(key);
        if (!cell) {
          cell = { n: 0, hits: new Array(REGION_CELLS).fill(0), any: 0 };
          this.cells.set(key, cell);
        }
        cell.n += 1;
        if (regions.length > 0) cell.any += 1;
        for (const r of regions) cell.hits[r] += 1;
      }
    } catch { /* 学习绝不抛（运行层铁律） */ }
  }

  /**
   * 预测面：二层借据（簇×动作 ≥5 → 动作全局 ≥12 → 诚实 null）。
   * 永不抛；坏参数 ⇒ null。
   */
  predict(sceneCluster: unknown, actionKey: unknown): DreamPrediction | null {
    try {
      const cluster = typeof sceneCluster === 'string' ? sceneCluster.trim() : '';
      const action = typeof actionKey === 'string' ? actionKey.trim() : '';
      if (cluster === '' || action === '') return null;
      const clusterCell = this.cells.get(`${cluster}|${action}`);
      const globalCell = this.cells.get(ACTION_GLOBAL_PREFIX + action);
      let cell: Cell, provenance: 'cluster' | 'action-global';
      if (clusterCell && clusterCell.n >= MIN_EVIDENCE_CLUSTER) {
        cell = clusterCell; provenance = 'cluster';
      } else if (globalCell && globalCell.n >= MIN_EVIDENCE_ACTION) {
        cell = globalCell; provenance = 'action-global';
      } else {
        return null; // 诚实无知：绝不伪造均匀分布的「预测」
      }
      const n = cell.n;
      const regionProb = cell.hits.map(h => (h + PRIOR_HALF) / (n + 2 * PRIOR_HALF));
      // 每区域 95% Jeffreys CI（估计量自身不确定度 —— 与 p̂ 同一后验，不另铸尺）
      const regionCiLow: number[] = [], regionCiHigh: number[] = [];
      for (let r = 0; r < REGION_CELLS; r++) {
        regionCiLow.push(betaPosteriorBound(cell.hits[r], n - cell.hits[r], 0.95, false));
        regionCiHigh.push(betaPosteriorBound(cell.hits[r], n - cell.hits[r], 0.95, true));
      }
      const pAny = (cell.any + PRIOR_HALF) / (n + 2 * PRIOR_HALF);
      const topRegions: Array<{ region: number; p: number }> = [];
      for (let r = 0; r < REGION_CELLS; r++) {
        const p = regionProb[r];
        if (p >= TOP_REGION_P_MIN) topRegions.push({ region: r, p: Math.round(p * 1e6) / 1e6 });
      }
      topRegions.sort((a, b) => (b.p - a.p) || (a.region - b.region));
      topRegions.length = Math.min(topRegions.length, TOP_REGION_MAX);
      // 区域命中分布的熵（Σh = 0 ⇒ 无命中史 ⇒ 熵 0 —— 「从不变」也是确定性的世界）
      const totalHits = cell.hits.reduce((a, b) => a + b, 0);
      let entropyBits = 0;
      if (totalHits > 0) {
        for (const h of cell.hits) {
          if (h <= 0) continue;
          const q = h / totalHits;
          entropyBits -= q * Math.log2(q);
        }
      }
      return {
        provenance,
        n,
        pAnyChange: pAny,
        ciLowPAnyChange: betaPosteriorBound(cell.any, n - cell.any, 0.95, false),
        ciHighPAnyChange: betaPosteriorBound(cell.any, n - cell.any, 0.95, true),
        regionProb,
        regionCiLow,
        regionCiHigh,
        topRegions,
        entropyBits: Math.round(entropyBits * 1e6) / 1e6,
        source: 'dream-engine',
      };
    } catch {
      return null; // 预测绝不抛（运行层铁律）
    }
  }

  /** 自省面：格子数（含借据层）+ 总样本量（簇级入账数 —— 双写的全局层不计） */
  stats(): { cells: number; samples: number } {
    try {
      let samples = 0;
      for (const [key, cell] of this.cells) {
        if (!key.startsWith(ACTION_GLOBAL_PREFIX)) samples += cell.n;
      }
      return { cells: this.cells.size, samples };
    } catch {
      return { cells: 0, samples: 0 };
    }
  }

  /** 快照（确定性序列化 —— Map 插入序；checkpoint 消费面）。永不抛。 */
  dump(): DreamEngineSnapshot {
    try {
      const cells: DreamEngineSnapshot['cells'] = [];
      for (const [key, cell] of this.cells) {
        cells.push({ key, n: cell.n, hits: [...cell.hits], any: cell.any });
      }
      return { version: 1, cells };
    } catch {
      return { version: 1, cells: [] };
    }
  }

  /** 水合（防御式整体替换）：坏行跳过、整体坏 ⇒ 账本不动。永不抛。 */
  restore(snapshot: unknown): void {
    try {
      if (!snapshot || typeof snapshot !== 'object') return;
      const s = snapshot as { cells?: unknown };
      if (!Array.isArray(s.cells)) return;
      const next = new Map<string, Cell>();
      for (const row of s.cells) {
        const r = row as { key?: unknown; n?: unknown; hits?: unknown; any?: unknown } | null;
        if (!r || typeof r.key !== 'string' || r.key === '') continue;
        if (typeof r.n !== 'number' || !Number.isFinite(r.n) || r.n <= 0) continue;
        if (!Array.isArray(r.hits) || r.hits.length !== REGION_CELLS) continue;
        let ok = true;
        const hits: number[] = [];
        for (const h of r.hits) {
          if (typeof h !== 'number' || !Number.isFinite(h) || h < 0 || h > r.n) { ok = false; break; }
          hits.push(h);
        }
        if (!ok) continue;
        if (typeof r.any !== 'number' || !Number.isFinite(r.any) || r.any < 0 || r.any > r.n) continue;
        next.set(r.key, { n: r.n, hits, any: r.any });
      }
      this.cells = next;
    } catch { /* 水合绝不抛（运行层铁律） */ }
  }

  /** 归零面（会话边界/测试隔离 —— 无单例，实例持有方自调） */
  reset(): void {
    this.cells.clear();
  }
}
