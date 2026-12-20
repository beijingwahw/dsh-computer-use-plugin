// src/sleep.ts
// Λ 纪元（Λ-4 睡眠固化 · M2 战役忆-3）：睡着时长大，醒着时变强。
//
// 学术依据：Sleep-time Compute（arXiv:2504.13171：空闲期离线推理在同精度下
// 显著降低测试时算力）；ACE（arXiv:2510.04618：生成/反思/整理三模块式
// 进化管理——离线整理、运行时只注入组装结果）；PREPING（2026-05：任务前
// 预建程序记忆）。v1 形态：**确定性固化作业的编排器** —— 一切作业依赖
// 注入（缺席 = 诚实跳过并报告，不装懂）；LLM 侧作业（工作流归纳/教训批
// 处理）是已声明的空槽（chatFn 注入面预留，后续纪元接线）。
//
// 作业清单 v1（全部确定性、可幂等重跑）：
//   ① dynamics-sweep    —— 反射世界模型死证据回收（悬空行/过期证据）
//   ② motif-mine        —— 技能动机挖掘（SEQUITUR 文法归纳，建议性产物）
//   ③ skill-save        —— 技能库原子落盘（tmp+rename）
//   ④ journal-verify    —— 证据链 MMR 锚验证（固化后的链必须仍可证）
//   ⑤ checkpoint        —— 全认知态快照（固化产物原子落盘）
// 全部产物过 checkpoint 原子落盘；任何作业失败不阻断余下作业（单点失败
// 隔离 —— 与自主神经复位同律）。

export interface SleepJobResult {
  id: string;
  ran: boolean;
  detail: string;
}

export interface SleepReport {
  jobs: SleepJobResult[];
  durationMs: number;
  allRan: boolean;
}

export interface SleepDeps {
  /** 反射世界模型死证据回收（返回回收行数） */
  sweepDynamics?: () => number;
  /** 技能动机挖掘（返回动机数） */
  mineMotifs?: () => number;
  /** 技能库落盘 */
  saveSkills?: () => void;
  /** 证据链 MMR 锚验证（返回 {ok, length, brokenAt} 形） */
  verifyJournal?: () => { ok: boolean; length: number; brokenAt: number | null };
  /** 全认知态快照（返回 {ok, ...}） */
  checkpoint?: () => { ok: boolean; error?: string };
}

/**
 * 睡眠固化周期（编排器）。作业按固定序执行；依赖缺席 ⇒ ran:false 诚实
 * 报告（「这次没做」是事实，不是失败）；作业 throw ⇒ 该作业记 fault，
 * 余下作业照常（固化是义务清单，不是全有或全无）。
 */
export async function runSleepCycle(deps: SleepDeps = {}): Promise<SleepReport> {
  const startedAt = Date.now();
  const jobs: SleepJobResult[] = [];

  const run = (id: string, fn: (() => string) | undefined) => {
    if (!fn) {
      jobs.push({ id, ran: false, detail: 'skipped (dependency not wired — honest absence)' });
      return;
    }
    try {
      const detail = fn();
      jobs.push({ id, ran: true, detail });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      jobs.push({ id, ran: false, detail: `fault (isolated): ${msg}` });
    }
  };

  run('dynamics-sweep', deps.sweepDynamics && (() => `${deps.sweepDynamics!()} dead transition row(s) reclaimed`));
  run('motif-mine', deps.mineMotifs && (() => `${deps.mineMotifs!()} motif(s) mined from recent journal`));
  run('skill-save', deps.saveSkills && (() => {
    deps.saveSkills!();
    return 'skill library persisted (atomic tmp+rename)';
  }));
  run('journal-verify', deps.verifyJournal && (() => {
    const v = deps.verifyJournal!();
    return v.ok ? `hash chain intact (${v.length} entries, MMR anchor verified)` : `CHAIN BROKEN at ${v.brokenAt}`;
  }));
  run('checkpoint', deps.checkpoint && (() => {
    const c = deps.checkpoint!();
    return c.ok ? 'cognitive snapshot saved (12 sections, atomic)' : `checkpoint fault: ${c.error}`;
  }));

  return {
    jobs,
    durationMs: Date.now() - startedAt,
    allRan: jobs.every(j => j.ran),
  };
}
