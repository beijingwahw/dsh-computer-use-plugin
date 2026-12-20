// src/cosmogony/dreamGym.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-2（对抗梦健身）：不确定性最大投注（active-learning）课程生产线。
//
// 病灶：gym 有 PCG 世界生成却无生产钩子（文档自认「天然钩子是睡眠周期未来
// 的训练幕」）；课程采样无经济学 —— 均匀刷已知世界浪费预算。修法（首版
// ZPD「均值贴 0.5」律被准入审判击败后的精化，如实入注：贴边格被永久锤打、
// 已知格无直证 ⇒ 全局估计误差反输均匀基线 2/10）：
//   · 信息课程：每轮把预算投给**分层置信区间最宽的世界格**（不确定度最大
//     投注 —— active learning 经典律：max-variance 采样最小化全局后验不
//     确定度）；无证据格 CI 视为最宽（最优先）；借 PG-7 分层读数（冷格借
//     族先验定位）。ZPD 边缘精神保留为其特例（边缘格初始 CI 最宽），但
//     证据足后自然释放 —— 过度投注根治。
//   · 战役（dreamGymCampaign）：等预算下逐步「选格 → 尝试（Bernoulli 真值）
//     → 证据入账 → 失败收割」；全局估计误差 = 全部分层估计 vs 真值的平均
//     绝对误差（准入审判的尺 —— 信息课程须严格优于均匀基线）。
//   · 消费面：失败收割（族身份 + 尝试号）→ failureMemory/技能归纳（L8 睡眠
//     训练幕接线）；本器官不冒充「策略训练」—— 它产**课程与证据**。
//
// 诚实铁律：空世界/坏预算 ⇒ 零战役诚实返回；确定性（种子注入 mulberry32）；
// 纯函数战役核 + 无状态模块（无单例，W-1 无义务）；永不抛。
import { mulberry32 } from '../dialects/random';
import { hierCompetenceFromCells } from './hierSelfModel';

/** 课程世界格：一族 × 一难度 = 一个可训练世界 */
export interface GymCell {
  family: string;
  difficulty: number;
  /** 该格真实成功概率（生成律保证 ∈ (0.02, 0.98) —— 边缘可学） */
  pTrue: number;
}

/** ZPD 让位阈：mean ≥ 此且证据足 ⇒ 已稳不选 */
const SETTLED_MEAN = 0.85;
/** ZPD 让位阈：mean ≤ 此且证据足 ⇒ 已弃不选 */
const ABANDONED_MEAN = 0.15;
/** 让位的证据下限（n < 此时即使是 0/1 极值也仍是脆知识 —— 可再问） */
const SETTLE_MIN_N = 8;

/**
 * 课表生成（确定性）：5 族 × 8 难度 = 40 格；族技能 ~U、难度效应单调、
 * 真值 = clamp(族基 + 0.5·难度斜率 + 抖动, 0.05, 0.95) —— 族间有共享结构
 * （分层借据有东西可借），格间有独立噪声（借据不能白拿）。
 */
export function makeCurriculumCells(rng: () => number): GymCell[] {
  const families = ['forms', 'menus', 'dialogs', 'canvases', 'terminals'];
  const skills = new Map<string, number>();
  for (const f of families) skills.set(f, 0.25 + rng() * 0.5);
  const cells: GymCell[] = [];
  for (const family of families) {
    for (let d = 0; d < 8; d++) {
      const difficulty = d / 7;
      const p = (skills.get(family) ?? 0.5) + 0.45 * difficulty - 0.2 + (rng() - 0.5) * 0.2;
      cells.push({ family, difficulty, pTrue: Math.min(0.95, Math.max(0.05, p)) });
    }
  }
  return cells;
}

/** 证据账行（hierCompetenceFromCells 的 dump 方言：key = family|difficulty） */
type LedgerRow = { key: string; s: number; f: number; lastTs: number };

/** 战役选项 */
export interface CampaignOptions {
  cells: GymCell[];
  /** 总尝试预算 */
  budget?: number;
  /** 课程：'zpd'（边缘投注）| 'uniform'（诚实基线） */
  curriculum?: 'zpd' | 'uniform';
  /** 种子（确定性生命线） */
  seed?: number;
}

/** 战役结果 */
export interface CampaignResult {
  attempts: number;
  /** 证据账（逐次入账；checkpoint/消费面方言） */
  ledger: Array<{ cell: number; ok: boolean }>;
  /** 失败收割（族身份 + 尝试号 —— failureMemory/技能归纳的喂料） */
  failures: Array<{ cell: number; family: string; difficulty: number; attempt: number }>;
  /** 全局估计误差：全部分层估计 vs 真值的平均绝对误差 */
  meanAbsError: number;
  /** 自省面 */
  stats(): { cells: number; attempts: number; failureRate: number };
}

/** 证据账 → dump 行方言（family|difficulty 键 —— 分层核心的opaque 桶方言） */
function ledgerToRows(ledger: Array<{ cell: number; ok: boolean }>, cells: GymCell[]): LedgerRow[] {
  const acc = new Map<string, { s: number; f: number }>();
  for (const row of ledger) {
    const cell = cells[row.cell];
    if (!cell) continue;
    const key = `${cell.family}|${cell.difficulty.toFixed(3)}`;
    let a = acc.get(key);
    if (!a) { a = { s: 0, f: 0 }; acc.set(key, a); }
    if (row.ok) a.s += 1; else a.f += 1;
  }
  return [...acc.entries()].map(([key, a]) => ({ key, s: a.s, f: a.f, lastTs: 0 }));
}

/**
 * 课程选格（纯函数，永不抛）：**分层 CI 最宽**的可训练格（不确定度最大投注
// —— active learning；无证据格 CI 视为最宽 ⇒ 最优先）；已稳/已弃且证据足者
 * 让位（它们 CI 天然窄，双保险立法）；全让位 ⇒ 回落。平票按 CI 宽并列集内
 * 注入随机破平（无注入 ⇒ 确定性首格）。
 */
export function zpdPickCell(cells: GymCell[], ledger: Array<{ cell: number; ok: boolean }>, rand?: () => number): number {
  try {
    if (!Array.isArray(cells) || cells.length === 0) return -1;
    const rows = ledgerToRows(ledger ?? [], cells);
    const counts = new Map<number, { s: number; f: number }>();
    for (const row of rows) {
      const idx = cells.findIndex(c => `${c.family}|${c.difficulty.toFixed(3)}` === row.key);
      if (idx >= 0) counts.set(idx, { s: row.s, f: row.f });
    }
    type Cand = { idx: number; width: number };
    const active: Cand[] = [];
    const benched: Cand[] = [];
    for (let i = 0; i < cells.length; i++) {
      const c = counts.get(i);
      const rep = c
        ? hierCompetenceFromCells(rows, {
          actionKind: cells[i]!.family, sceneBucket: cells[i]!.difficulty.toFixed(3),
        })
        : null;
      // 无证据 ⇒ CI 视为最宽（2.0 > 任何真实 CI 宽）；有据 ⇒ 实测 CI 宽
      const width = rep ? rep.ciHigh - rep.ciLow : 2.0;
      const mean = rep ? rep.mean : 0.5;
      const n = c ? c.s + c.f : 0;
      const benchedNow = n >= SETTLE_MIN_N && (mean >= SETTLED_MEAN || mean <= ABANDONED_MEAN);
      (benchedNow ? benched : active).push({ idx: i, width });
    }
    const pool = active.length > 0 ? active : benched; // 全让位 ⇒ 回落（世界尽在掌握时仍可指派最宽格）
    if (pool.length === 0) return -1;
    pool.sort((a, b) => b.width - a.width || a.idx - b.idx);
    const tie = pool.filter(c => Math.abs(c.width - pool[0]!.width) < 1e-12);
    if (tie.length <= 1 || typeof rand !== 'function') return pool[0]!.idx;
    return tie[Math.floor(Math.min(0.9999, Math.max(0, rand()))) * tie.length]!.idx;
  } catch {
    return -1;
  }
}

/**
 * 课程战役（纯函数，永不抛）：等预算逐步选格 → 尝试 → 入账 → 收割；
// 结算全局估计误差（分层估计 vs 真值）。种子确定性贯穿全程。
 */
export function dreamGymCampaign(opts: CampaignOptions): CampaignResult {
  const empty: CampaignResult = {
    attempts: 0, ledger: [], failures: [], meanAbsError: 0,
    stats: () => ({ cells: 0, attempts: 0, failureRate: 0 }),
  };
  try {
    if (!opts || typeof opts !== 'object' || !Array.isArray(opts.cells) || opts.cells.length === 0) return empty;
    const cells = opts.cells as GymCell[];
    const budget = typeof opts.budget === 'number' && Number.isFinite(opts.budget)
      ? Math.min(100_000, Math.max(0, Math.floor(opts.budget))) : 0;
    const curriculum = opts.curriculum === 'uniform' ? 'uniform' : 'zpd';
    const rng = mulberry32(typeof opts.seed === 'number' && Number.isFinite(opts.seed)
      ? Math.floor(opts.seed) & 0x7fffffff : 0);

    const ledger: CampaignResult['ledger'] = [];
    const failures: CampaignResult['failures'] = [];
    for (let t = 0; t < budget; t++) {
      const pick = curriculum === 'zpd'
        ? zpdPickCell(cells, ledger, rng)
        : Math.floor(rng() * cells.length);
      const cell = cells[Math.min(cells.length - 1, Math.max(0, pick))];
      const ok = rng() < cell.pTrue;
      ledger.push({ cell: cells.indexOf(cell), ok });
      if (!ok) {
        failures.push({ cell: cells.indexOf(cell), family: cell.family, difficulty: cell.difficulty, attempt: t + 1 });
      }
    }
    // 全局估计误差（分层读数 —— 冷格借族先验，这正是 ZPD+PG-7 的协同面）
    const rows = ledgerToRows(ledger, cells);
    let errSum = 0;
    for (let i = 0; i < cells.length; i++) {
      const rep = hierCompetenceFromCells(rows, {
        actionKind: cells[i]!.family, sceneBucket: cells[i]!.difficulty.toFixed(3),
      });
      errSum += Math.abs((rep ? rep.mean : 0.5) - cells[i]!.pTrue);
    }
    const meanAbsError = errSum / cells.length;
    return {
      attempts: budget,
      ledger,
      failures,
      meanAbsError,
      stats: () => ({
        cells: cells.length,
        attempts: budget,
        failureRate: budget > 0 ? failures.length / budget : 0,
      }),
    };
  } catch {
    return empty;
  }
}
