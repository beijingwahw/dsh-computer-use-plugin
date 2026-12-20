import { createHash } from 'node:crypto';

// src/benchScience.ts
// Π 纪元（Π-1 电池 v2 · M1 战役基-1）：评测方法学的科学内核 —— 纯函数岛。
//
// 立法背景（2026 学界实测）：33 题基准的 95% CI 宽约 30 分、36 个模型差距
// 中 33 个是统计平局（beri.net 2026-09）；多种子配对 + BCa bootstrap 置信
// 区间已是标准操作（When +1% Is Not Enough, arXiv 2025-11）。旧电池
// （bench/battery.mjs）单轮、正则判分、无方差 —— 连回归检测都勉强。
// 本器官把「尺子」铸成三件：
//   ① 判分科学化：正则 expect 升格为类型化锚点（anchor-spec）+ checkpoint
//      过程级 partial 得分 —— 「调用了 switch_window」≠「切对了窗」；
//   ② 方差纪律：每任务多种子多轮，Wilson 区间报告单任务通过率；
//   ③ 平局诚实：套件级对比走配对 BCa bootstrap，CI 跨零 ⇒ 如实宣布
//      statistical-tie（禁止把噪声写成胜利 —— 审判日文化在评测侧的延伸）。
//
// 确定性纪律：bootstrap 用 mulberry32 种子 PRNG（同种子逐位可复现）；
// 一切函数纯（无 IO、无 Date.now）—— bench/battery2.mjs 只是薄驱动。

// ─── 确定性 PRNG（mulberry32：32 位状态、乘法散列，足够 bootstrap 洗牌） ───

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── ② Wilson 区间：单任务多轮通过率的精确区间（无 bootstrap 依赖） ───

/** 标准正态 CDF（Abramowitz-Stegun 7.1.26 —— telemetry.ts 同源先例） */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const p = 1 - (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)) * poly;
  return z >= 0 ? p : 1 - p;
}

/** 正态分位数（bisection on normalCdf —— betaMath 分位数同款确定性形态） */
function normalQuantile(p: number): number {
  let lo = -10, hi = 10;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface WilsonInterval {
  k: number;
  n: number;
  rate: number;
  low: number;
  high: number;
}

/** Wilson score 区间（k 成功 / n 轮；z 缺省 1.96 = 95%） */
export function wilsonInterval(k: number, n: number, z = 1.959964): WilsonInterval {
  if (n <= 0) return { k, n, rate: 0, low: 0, high: 1 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return { k, n, rate: p, low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

// ─── ③ BCa bootstrap：套件级区间与配对对比（平局诚实律的执法点） ───

export interface BcaInterval {
  estimate: number;
  low: number;
  high: number;
  nBoot: number;
}

/**
 * BCa（bias-corrected and accelerated）bootstrap 区间：
 *   z₀ = Φ⁻¹(#{θ*_b < θ̂}/B)     —— 偏差校正（中位偏置）
 *   a  = Σ(θ̄ⱼₐₖ − θ_j)³ / (6·(Σ(θ̄ⱼₐₖ − θ_j)²)^{3/2})  —— 加速（jackknife）
 *   α₁ = Φ(z₀ + (z₀ + z_α)/(1 − a(z₀ + z_α)))，α₂ 同理 z_{1−α}
 * 加速项退化（jackknife 全等/方差零）时回退百分位法 —— 诚实降级不硬算。
 */
export function bcaBootstrap(
  samples: readonly number[],
  stat: (xs: readonly number[]) => number = xs => xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length),
  opts: { nBoot?: number; seed?: number; alpha?: number } = {},
): BcaInterval {
  const nBoot = opts.nBoot ?? 2000;
  const alpha = opts.alpha ?? 0.05;
  const rnd = mulberry32(opts.seed ?? 20260925);
  const n = samples.length;
  if (n === 0) return { estimate: 0, low: 0, high: 0, nBoot: 0 };
  const estimate = stat(samples);

  const boots: number[] = [];
  for (let b = 0; b < nBoot; b++) {
    const xs = new Array<number>(n);
    for (let i = 0; i < n; i++) xs[i] = samples[Math.floor(rnd() * n)];
    boots.push(stat(xs));
  }
  boots.sort((a, b) => a - b);
  const pct = (q: number) => boots[Math.min(boots.length - 1, Math.max(0, Math.floor(q * boots.length)))];

  // 偏差校正 z₀（严格小于的占比；全零/全一 ⇒ Φ⁻¹ 域外 ⇒ 回退百分位）
  const below = boots.filter(b => b < estimate).length / boots.length;
  if (below <= 0 || below >= 1) {
    return { estimate, low: pct(alpha / 2), high: pct(1 - alpha / 2), nBoot };
  }
  const z0 = normalQuantile(below);

  // jackknife 加速项 a
  const jacks: number[] = [];
  for (let i = 0; i < n; i++) jacks.push(stat(samples.filter((_, j) => j !== i)));
  const jMean = jacks.reduce((s, v) => s + v, 0) / n;
  let num = 0, den = 0;
  for (const j of jacks) { num += (jMean - j) ** 3; den += (jMean - j) ** 2; }
  const rootDen = Math.sqrt(den) ** 3;
  const a = rootDen > 0 ? num / (6 * rootDen) : 0;

  const za = normalQuantile(alpha / 2);
  const adjust = (zz: number): number => {
    const d = 1 - a * (z0 + zz);
    return d === 0 ? zz : normalCdf(z0 + zz / d);
  };
  const a1 = Math.min(1, Math.max(0, adjust(za)));
  const a2 = Math.min(1, Math.max(0, adjust(-za)));
  return { estimate, low: pct(a1), high: pct(a2), nBoot };
}

export interface PairedComparison {
  meanDiff: number;
  ci: [number, number];
  /** CI 不跨零且方向一致 ⇒ 显著；否则 statistical-tie（平局诚实律） */
  verdict: 'a-better' | 'b-better' | 'statistical-tie';
}

export interface ExperimentArm {
  provider: string;
  model: string;
  policy: string;
  commit: string;
  seed: string;
}

export interface ExperimentTaskSpec {
  id: string;
  family: string;
  specSha256: string;
}

export interface ExperimentManifest {
  schema: 'dsh-bench-experiment/1';
  tasks: ExperimentTaskSpec[];
  arm: ExperimentArm;
}

export interface BenchmarkComparisonFile {
  overall: {
    experimentManifest?: unknown;
    runs?: number;
    tasks: Array<{ id: string; aggregate: { n: number; meanScore: number } }>;
  };
  results: Array<{
    id: string;
    run: number;
    score: number;
    taskSpecSha256: string;
    seed: string;
  }>;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  throw new TypeError('任务规范必须是有限 JSON 值');
}

export function canonicalTaskSpecHash(task: unknown): string {
  if (!task || typeof task !== 'object' || Array.isArray(task)) throw new TypeError('任务规范必须是对象');
  const record = task as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.id.trim() || record.id.length > 256) {
    throw new TypeError('任务规范缺合法 id');
  }
  if (typeof record.category !== 'string' || !record.category.trim() || record.category.length > 256) {
    throw new TypeError(`任务 ${record.id} 缺合法 category/family`);
  }
  return createHash('sha256').update(canonicalJson(task), 'utf8').digest('hex');
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || value !== value.trim()) {
    throw new TypeError(`实验清单缺合法 ${field}`);
  }
  return value;
}

function validateArm(value: unknown): ExperimentArm {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('实验清单缺 arm');
  const arm = value as Record<string, unknown>;
  const commit = requiredText(arm.commit, 'commit');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new TypeError('实验清单 commit 必须是完整小写 Git SHA-1');
  return {
    provider: requiredText(arm.provider, 'provider'),
    model: requiredText(arm.model, 'model'),
    policy: requiredText(arm.policy, 'policy'),
    commit,
    seed: requiredText(arm.seed, 'seed'),
  };
}

export function buildExperimentManifest(suite: readonly unknown[], armInput: ExperimentArm): ExperimentManifest {
  if (!Array.isArray(suite) || suite.length === 0) throw new TypeError('实验清单必须有非空任务集');
  const arm = validateArm(armInput);
  const tasks = suite.map(task => {
    const record = task as Record<string, unknown>;
    return {
      id: requiredText(record.id, 'task id'),
      family: requiredText(record.category, 'task category/family'),
      specSha256: canonicalTaskSpecHash(task),
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(tasks.map(t => t.id)).size !== tasks.length) throw new TypeError('实验清单任务 id 重复');
  return { schema: 'dsh-bench-experiment/1', tasks, arm };
}

function readExperimentManifest(file: BenchmarkComparisonFile): ExperimentManifest {
  const value = file?.overall?.experimentManifest;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('比较缺少 experimentManifest 实验清单');
  }
  const manifest = value as Record<string, unknown>;
  if (manifest.schema !== 'dsh-bench-experiment/1') throw new TypeError('实验清单 schema 不支持');
  if (!Array.isArray(manifest.tasks) || manifest.tasks.length === 0) throw new TypeError('实验清单任务集为空');
  const tasks = manifest.tasks.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('实验清单任务行畸形');
    const task = raw as Record<string, unknown>;
    const specSha256 = requiredText(task.specSha256, 'task specSha256');
    if (!/^[0-9a-f]{64}$/.test(specSha256)) throw new TypeError('任务 specSha256 必须是 SHA-256');
    return {
      id: requiredText(task.id, 'task id'),
      family: requiredText(task.family, 'task family'),
      specSha256,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(tasks.map(t => t.id)).size !== tasks.length) throw new TypeError('实验清单任务 id 重复');
  return { schema: 'dsh-bench-experiment/1', tasks, arm: validateArm(manifest.arm) };
}

function validatedTaskScores(file: BenchmarkComparisonFile): Map<string, { n: number; score: number }> {
  const manifest = readExperimentManifest(file);
  if (file.overall?.runs !== undefined && (!Number.isInteger(file.overall.runs) || file.overall.runs < 1)) {
    throw new TypeError('实验 overall.runs 非法');
  }
  if (!Array.isArray(file.results) || file.results.length === 0) throw new TypeError('比较缺少逐轮 results');
  const specs = new Map(manifest.tasks.map(t => [t.id, t]));
  const runs = new Map<string, { count: number; sum: number; indices: Set<number> }>();
  const seen = new Set<string>();
  for (const result of file.results) {
    const spec = specs.get(result?.id);
    if (!spec) throw new TypeError(`结果包含清单外任务 ${result?.id ?? '(missing)'}`);
    if (!Number.isInteger(result.run) || result.run < 0) throw new TypeError(`结果 ${result.id} run 非法`);
    const key = `${result.id}\u0000${result.run}`;
    if (seen.has(key)) throw new TypeError(`结果 ${result.id} run=${result.run} 重复`);
    seen.add(key);
    if (result.taskSpecSha256 !== spec.specSha256) throw new TypeError(`结果 ${result.id} taskSpecSha256 与任务规范不一致`);
    if (result.seed !== manifest.arm.seed) throw new TypeError(`结果 ${result.id} seed 与实验臂不一致`);
    if (!Number.isFinite(result.score) || result.score < 0 || result.score > 1) throw new TypeError(`结果 ${result.id} score 非法`);
    const aggregate = runs.get(result.id) ?? { count: 0, sum: 0, indices: new Set<number>() };
    aggregate.count++;
    aggregate.sum += result.score;
    aggregate.indices.add(result.run);
    runs.set(result.id, aggregate);
  }
  const rows = new Map<string, { n: number; meanScore: number }>();
  if (!Array.isArray(file.overall?.tasks)) throw new TypeError('比较缺少任务聚合');
  for (const row of file.overall.tasks) {
    if (rows.has(row.id)) throw new TypeError(`任务聚合 ${row.id} 重复`);
    rows.set(row.id, row.aggregate);
  }
  const scores = new Map<string, { n: number; score: number }>();
  for (const spec of manifest.tasks) {
    const run = runs.get(spec.id);
    const aggregate = rows.get(spec.id);
    if (!run || !aggregate) throw new TypeError(`任务 ${spec.id} 在结果或聚合中缺失`);
    for (let runIndex = 0; runIndex < run.count; runIndex++) {
      if (!run.indices.has(runIndex)) throw new TypeError(`任务 ${spec.id} run 编号不连续，缺 run=${runIndex}`);
    }
    if (file.overall.runs !== undefined && aggregate.n !== file.overall.runs) {
      throw new TypeError(`任务 ${spec.id} 轮数与 overall.runs 不一致`);
    }
    if (!Number.isFinite(aggregate.meanScore) || aggregate.n !== run.count || Math.abs(aggregate.meanScore - run.sum / run.count) > 1e-12) {
      throw new TypeError(`任务 ${spec.id} 聚合 meanScore/n 与逐轮结果不一致`);
    }
    scores.set(spec.id, { n: aggregate.n, score: aggregate.meanScore });
  }
  if (rows.size !== manifest.tasks.length) throw new TypeError('任务聚合与实验清单不一致');
  const runCounts = new Set([...scores.values()].map(score => score.n));
  if (runCounts.size !== 1) throw new TypeError('实验内各任务轮数不一致');
  return scores;
}

export function compareExperimentArms(
  fileA: BenchmarkComparisonFile,
  fileB: BenchmarkComparisonFile,
  opts: { nBoot?: number; seed?: number; alpha?: number } = {},
): {
  arms: { a: ExperimentArm; b: ExperimentArm };
  tasks: Array<{ id: string; family: string; scoreA: number; scoreB: number }>;
  families: Record<string, PairedComparison & { taskCount: number; inferable: boolean }>;
  overall: PairedComparison & { taskCount: number; inferable: boolean };
} {
  const manifestA = readExperimentManifest(fileA);
  const manifestB = readExperimentManifest(fileB);
  const specsB = new Map(manifestB.tasks.map(t => [t.id, t]));
  if (manifestA.tasks.length !== manifestB.tasks.length || manifestA.tasks.some(t => {
    const other = specsB.get(t.id);
    return !other || other.family !== t.family || other.specSha256 !== t.specSha256;
  })) throw new TypeError('两实验任务集、family 或规范哈希不一致；缺失任务不得记零');
  const scoresA = validatedTaskScores(fileA);
  const scoresB = validatedTaskScores(fileB);
  if (fileA.overall.runs !== undefined && fileB.overall.runs !== undefined && fileA.overall.runs !== fileB.overall.runs) {
    throw new TypeError('两实验 overall.runs 不一致');
  }
  const tasks = manifestA.tasks.map(t => {
    const a = scoresA.get(t.id)!;
    const b = scoresB.get(t.id)!;
    if (a.n !== b.n) throw new TypeError(`任务 ${t.id} 两实验轮数不一致`);
    return { id: t.id, family: t.family, scoreA: a.score, scoreB: b.score };
  });
  const summarize = (rows: typeof tasks) => {
    const comparison = comparePaired(rows.map(t => t.scoreA), rows.map(t => t.scoreB), opts);
    const inferable = rows.length >= 2;
    return {
      ...comparison,
      verdict: inferable ? comparison.verdict : 'statistical-tie' as const,
      taskCount: rows.length,
      inferable,
    };
  };
  const families: Record<string, PairedComparison & { taskCount: number; inferable: boolean }> = Object.create(null);
  for (const family of [...new Set(tasks.map(t => t.family))].sort()) {
    families[family] = summarize(tasks.filter(t => t.family === family));
  }
  return {
    arms: { a: manifestA.arm, b: manifestB.arm },
    tasks,
    families,
    overall: summarize(tasks),
  };
}

/** 配对对比：同任务集上两个配置的得分差（A−B）的 BCa 区间 */
export function comparePaired(
  scoresA: readonly number[],
  scoresB: readonly number[],
  opts: { nBoot?: number; seed?: number; alpha?: number } = {},
): PairedComparison {
  if (scoresA.length !== scoresB.length || scoresA.length === 0) {
    return { meanDiff: 0, ci: [-1, 1], verdict: 'statistical-tie' };
  }
  const diffs = scoresA.map((v, i) => v - scoresB[i]);
  const bca = bcaBootstrap(diffs, xs => xs.reduce((s, v) => s + v, 0) / xs.length, opts);
  const verdict: PairedComparison['verdict'] =
    bca.low > 0 ? 'a-better' : bca.high < 0 ? 'b-better' : 'statistical-tie';
  return { meanDiff: bca.estimate, ci: [bca.low, bca.high], verdict };
}

// ─── ① 判分科学化：类型化锚点 + checkpoint 过程级 partial ───

/** 锚点（anchor-spec v2）：旧正则 expect 的类型化升格（legacy expect 自动转换） */
export type BenchAnchor =
  | { type: 'regex'; pattern: string; flags?: string }
  | { type: 'tool_call'; name: string; minCalls?: number }
  | { type: 'result_contains'; tool?: string; pattern: string; flags?: string }
  | { type: 'no_turn_error' }
  | { type: 'tool_absent'; name: string };

/** 判分上下文：battery2 驱动从事件流铸出（与旧 hay 正则兼容） */
export interface JudgeContext {
  /** 压缩事件流的 JSON 串（legacy 正则的猎场） */
  hay: string;
  toolCalls: string[];
  /** 每条工具结果正文（result_contains 的猎场；与 toolCalls 等长对齐） */
  resultTexts: string[];
  turnErrors: number;
}

/** 单锚点判决（纯函数；异常锚点 = 不通过 —— 判分器自身不许崩电池） */
export function judgeAnchor(anchor: BenchAnchor, ctx: JudgeContext): boolean {
  try {
    switch (anchor.type) {
      case 'regex':
        return new RegExp(anchor.pattern, anchor.flags ?? 'i').test(ctx.hay);
      case 'tool_call': {
        const calls = ctx.toolCalls.filter(t => t === anchor.name).length;
        return calls >= (anchor.minCalls ?? 1);
      }
      case 'result_contains': {
        const re = new RegExp(anchor.pattern, anchor.flags ?? 'i');
        return ctx.resultTexts.some((text, i) =>
          anchor.tool ? ctx.toolCalls[i] === anchor.tool && re.test(text) : re.test(text));
      }
      case 'no_turn_error':
        return ctx.turnErrors === 0;
      case 'tool_absent':
        return !ctx.toolCalls.includes(anchor.name);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/** legacy expect（正则数组）→ 锚点数组（电池 v1 套件零迁移成本） */
export function legacyExpectToAnchors(expect: readonly string[]): BenchAnchor[] {
  return expect.map(pattern => ({ type: 'regex', pattern }) as BenchAnchor);
}

export interface BenchTaskSpec {
  id: string;
  anchors?: BenchAnchor[];
  expect?: string[]; // legacy（anchors 在场时忽略）
  checkpoints?: Array<{ id: string; anchors: BenchAnchor[] }>;
}

export interface RunVerdict {
  pass: boolean;
  anchorsPassed: number;
  anchorsTotal: number;
  checkpointsPassed: number;
  checkpointsTotal: number;
  /** 过程分：全锚点 ⇒ 1；否则 checkpoint 通过占比（无 checkpoint ⇒ 0） */
  score: number;
  failedAnchors: string[];
}

/** 单轮判分：主锚点全中 ⇒ pass；过程分按 checkpoint 给 partial */
export function judgeRun(task: BenchTaskSpec, ctx: JudgeContext): RunVerdict {
  const anchors = task.anchors ?? (task.expect ? legacyExpectToAnchors(task.expect) : []);
  const failedAnchors = anchors.filter(a => !judgeAnchor(a, ctx)).map(describeAnchor);
  const anchorsPassed = anchors.length - failedAnchors.length;
  const cps = task.checkpoints ?? [];
  const checkpointsPassed = cps.filter(c => c.anchors.every(a => judgeAnchor(a, ctx))).length;
  const pass = anchors.length > 0 && failedAnchors.length === 0;
  const score = pass ? 1 : (cps.length > 0 ? checkpointsPassed / cps.length : 0);
  return {
    pass, anchorsPassed, anchorsTotal: anchors.length,
    checkpointsPassed, checkpointsTotal: cps.length, score, failedAnchors,
  };
}

function describeAnchor(a: BenchAnchor): string {
  switch (a.type) {
    case 'regex': return `regex:${a.pattern.slice(0, 40)}`;
    case 'tool_call': return `tool_call:${a.name}`;
    case 'result_contains': return `result:${a.tool ?? '*'}:${a.pattern.slice(0, 40)}`;
    case 'no_turn_error': return 'no_turn_error';
    case 'tool_absent': return `tool_absent:${a.name}`;
  }
}

/** 多轮聚合：Wilson 区间 + 轮间一致率（判分器稳定性的直接度量）。
 *  入参为 RunVerdict 的结构子集 {pass, score} —— 消费面最小化（测试与
 *  驱动可直接喂轻量记录）。 */
export interface TaskAggregate extends WilsonInterval {
  rounds: number;
  meanScore: number;
  /** 判分一致率（全 pass 或全 fail ⇒ 1；判分抖动 ⇒ 下降） */
  agreement: number;
}

export function aggregateTask(verdicts: ReadonlyArray<{ pass: boolean; score: number }>): TaskAggregate {
  const n = verdicts.length;
  const k = verdicts.filter(v => v.pass).length;
  const w = wilsonInterval(k, n);
  const meanScore = n > 0 ? verdicts.reduce((s, v) => s + v.score, 0) / n : 0;
  const agreement = n > 0 ? Math.max(k, n - k) / n : 0;
  return { ...w, rounds: n, meanScore, agreement };
}

// ─── 基-6（bench↔验证栈因果对接）：事件流 → 轨迹合奏的桥 ───
//
// battery2 的压缩事件流（tool/result）→ JournalEntry 形状的伪条目 →
// verifierEnsemble.scoreTrajectory —— 电池侧与插件侧用**同一台仪器**度量
// 「动作有效比率/noop 率/轨迹分」，消融基准与真机 suite 从此同口径。

import type { JournalEntry } from './journal';
import { scoreTrajectory, type TrajectoryScore } from './deliberation/verifierEnsemble';

export interface CompactEvent {
  ev: string;
  name?: string;
  isError?: boolean;
  text?: string;
}

/** 从压缩事件流提取轨迹证据（纯函数）：result 事件 → {tool, status, effect_detected}
 *  配对律：callId 已由驱动侧折叠为序 —— call 与 result 按事件序一一对应
 *  （D-G98 遍历 P2-04：建后永不写入的 calls Map 占位退役，配对律逐字节不变）。 */
export function extractTrajectoryFromEvents(events: readonly CompactEvent[]): JournalEntry[] {
  const callOrder: string[] = [];
  for (const e of events) {
    if (e.ev === 'call' && e.name) {
      callOrder.push(e.name);
    }
  }
  const results = events.filter(e => e.ev === 'result');
  const out: JournalEntry[] = [];
  for (let i = 0; i < results.length && i < callOrder.length; i++) {
    const r = results[i];
    const tool = r.name && r.name !== '?' ? r.name : callOrder[i];
    const m = /"effect_detected"\s*:\s*(true|false)/.exec(r.text ?? '');
    out.push({
      ts: out.length,
      tool,
      args: {},
      status: r.isError ? 'FAILED' : 'SUCCESS',
      effect_detected: m ? m[1] === 'true' : undefined,
    });
  }
  return out;
}

/** 电池侧轨迹合奏分（纯函数）：事件流 → TrajectoryScore */
export function trajectoryScoreFromEvents(events: readonly CompactEvent[]): TrajectoryScore {
  return scoreTrajectory(extractTrajectoryFromEvents(events));
}

// ─── 感-5 验收度量：id 引用占比（编号引用 vs 裸坐标引用）───
//
// 同号对齐的验收指标：「模型输出中 id 引用占比 ≥60%」。事实源 = journal
// 的工具使用分布（click_element = id 引用；click_mouse = 坐标引用）。
// 纯函数 —— self_diagnose 与电池报告共用同一把尺。

export function idReferenceRatio(entries: ReadonlyArray<{ tool: string }>): { ratio: number | null; byId: number; byCoord: number } {
  const byId = entries.filter(e => e.tool === 'click_element').length;
  const byCoord = entries.filter(e => e.tool === 'click_mouse').length;
  const total = byId + byCoord;
  return { ratio: total > 0 ? byId / total : null, byId, byCoord };
}

// ─── 套件 Schema 级执法（v2 任务集作者面的 lint）───

const ANCHOR_TYPES = new Set(['regex', 'tool_call', 'result_contains', 'no_turn_error', 'tool_absent']);

/** 套件 lint（纯函数）：每个任务必须 id/prompt/(expect|anchors)，锚点/检查点形状合法 */
export function validateSuiteSchema(tasks: readonly unknown[]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(tasks) || tasks.length === 0) return { ok: false, errors: ['suite must be a non-empty array'] };
  tasks.forEach((t: any, i: number) => {
    const at = `task[${i}]`;
    if (!t || typeof t !== 'object') { errors.push(`${at}: not an object`); return; }
    if (typeof t.id !== 'string' || !t.id.trim()) errors.push(`${at}: missing id`);
    else if (ids.has(t.id)) errors.push(`${at}: duplicate id "${t.id}"`);
    else ids.add(t.id);
    if (typeof t.prompt !== 'string' || t.prompt.length < 10) errors.push(`${at}: prompt missing/too short`);
    const hasExpect = Array.isArray(t.expect) && t.expect.length > 0;
    const hasAnchors = Array.isArray(t.anchors) && t.anchors.length > 0;
    if (!hasExpect && !hasAnchors) errors.push(`${at}: needs expect[] or anchors[]`);
    for (const a of (t.anchors ?? []) as any[]) {
      if (!a || !ANCHOR_TYPES.has(a.type)) errors.push(`${at}: unknown anchor type ${JSON.stringify(a?.type)}`);
      else if (a.type === 'regex' && !(typeof a.pattern === 'string')) errors.push(`${at}: regex anchor missing pattern`);
      else if (a.type === 'tool_call' && !(typeof a.name === 'string')) errors.push(`${at}: tool_call anchor missing name`);
      else if (a.type === 'result_contains' && !(typeof a.pattern === 'string')) errors.push(`${at}: result_contains missing pattern`);
      else if (a.type === 'tool_absent' && !(typeof a.name === 'string')) errors.push(`${at}: tool_absent missing name`);
    }
    for (const c of (t.checkpoints ?? []) as any[]) {
      if (!c || typeof c.id !== 'string') errors.push(`${at}: checkpoint missing id`);
      else if (!Array.isArray(c.anchors) || c.anchors.length === 0) errors.push(`${at}: checkpoint "${c.id}" needs anchors`);
    }
    if (t.timeoutMs !== undefined && !(typeof t.timeoutMs === 'number' && t.timeoutMs >= 30000)) {
      errors.push(`${at}: timeoutMs must be >= 30000`);
    }
  });
  return { ok: errors.length === 0, errors };
}
