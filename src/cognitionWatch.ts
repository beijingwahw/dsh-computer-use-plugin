// src/cognitionWatch.ts
// Γ 纪元（Γ-4 相态与铁律入环 · M2 战役编-4）：观测引擎接上决策环。
//
// 旧况：phaseHmm 的 stuck 相态与 LTLf 的执法违例只进 get_metrics/self_diagnose
// 报告 —— 「行为正在变差」是 retrospective 文本，不是 realtime 信号。编-4
// 把两台观测引擎的判决喂给边缘系统（arousal）：
//   · HMM 相态透视：Viterbi 末端 = stuck（自转移先验 0.85 的行为惯性态）
//     ⇒ stimulate('stuck-phase') —— settle 更久、视野更宽、钉扎更多
//    （唤醒调制参数不改判决语义 —— 情绪影响风格，不影响事实）；
//   · LTLf 双面执法：预铸三条 ReAct 铁律（blind-start / observe-starve /
//     unverified-streak）+ 挖掘性质（前缀立法、全迹执法、只报后缀新违例
//     —— 自己挖的律在自己立法的区间上恒成立，执法的意义在未来）
//     ⇒ stimulate('invariant-violation')。
// 节流：每 WATCH_STRIDE 次观测、迹长 ≥ MIN_TRACE 才拟合（Baum-Welch 是
// 迭代算法，逐动作拟合是把观测引擎当路灯用）。永不 throw（旁路义务：
// 观察哨故障不许打断动作链）。
//
// 接线：telemetryGuard post-settle（每个工具动作后的世界回执点）。
import { fitReactPhases, MIN_TRACE } from './phaseHmm';
import { limbic } from './arousal';
import {
  reactTraceProperties, mineTraceProperties, enforceMinedProperties,
  type TraceEntry,
} from './ltlf';
import { registerAutonomic } from './autonomic';

const RING_CAPACITY = 64;
const WATCH_STRIDE = 8;

const trace: TraceEntry[] = [];
let sinceCheck = 0;
let lastCheckAt = 0;

export interface WatchReport {
  traceLength: number;
  phase: string | null;
  stuck: boolean;
  freshViolations: number;
  stimulated: Array<'stuck-phase' | 'invariant-violation'>;
}

let lastReport: WatchReport = { traceLength: 0, phase: null, stuck: false, freshViolations: 0, stimulated: [] };

/**
 * 观测哨单点（永不 throw）。entry.observed = 动作前有无观察锚点，
 * entry.effect = 验证生效/无效（LTLf 铁律的证据面）。
 */
export function cognitionWatchObserve(tool: string, entry: { observed?: boolean; effect?: boolean } = {}): void {
  try {
    trace.push({ tool, observed: entry.observed, effect: entry.effect });
    if (trace.length > RING_CAPACITY) trace.splice(0, trace.length - RING_CAPACITY);
    sinceCheck++;
    if (sinceCheck < WATCH_STRIDE || trace.length < MIN_TRACE) return;
    sinceCheck = 0;
    lastCheckAt = Date.now();

    const stimulated: WatchReport['stimulated'] = [];

    // ① HMM 相态透视：当前相态 = stuck ⇒ 实时刹车（增益调度，不改判决）
    const phase = fitReactPhases(trace.map(e => e.tool));
    const stuck = phase?.current === 'stuck';
    if (stuck) {
      limbic.stimulate('stuck-phase');
      stimulated.push('stuck-phase');
      console.warn(`[CognitionWatch] phase=stuck (occupancy=${phase!.occupancy.stuck.toFixed(2)}, ` +
        `longestRun=${phase!.longestStuckRun}) — arousal raised, parameters gain-scheduled`);
    }

    // ② LTLf 双面执法：前缀立法 / 全迹执法 / 只数后缀新违例
    const cut = Math.floor((trace.length * 2) / 3);
    let freshViolations = 0;
    for (const p of reactTraceProperties(trace)) {
      freshViolations += p.violations.filter(i => i >= cut).length;
    }
    const mined = mineTraceProperties(trace.slice(0, cut));
    if (mined.length > 0) {
      for (const enf of enforceMinedProperties(trace, mined)) {
        freshViolations += enf.violations.filter(i => i >= cut).length;
      }
    }
    if (freshViolations > 0) {
      limbic.stimulate('invariant-violation');
      stimulated.push('invariant-violation');
      console.warn(`[CognitionWatch] ${freshViolations} fresh LTLf violation(s) in recent trace — ` +
        `world changed or mined law overfit; either way it must be seen`);
    }

    lastReport = { traceLength: trace.length, phase: phase?.current ?? null, stuck, freshViolations, stimulated };
  } catch {
    /* 观察哨故障 = 旁路缺席，不打断动作链 */
  }
}

/** 自省面（get_metrics/测试消费） */
export function cognitionWatchReport(): WatchReport & { checkedAt: number } {
  return { ...lastReport, traceLength: trace.length, checkedAt: lastCheckAt };
}

/** 测试隔离与卸载共用 */
export function resetCognitionWatch(): void {
  trace.length = 0;
  sinceCheck = 0;
  lastCheckAt = 0;
  lastReport = { traceLength: 0, phase: null, stuck: false, freshViolations: 0, stimulated: [] };
}

// 出生地入册（Ψ-3）：观察哨状态不跨插件重载存活
registerAutonomic({
  id: 'cognition-watch', order: 120,
  reset: () => resetCognitionWatch(),
  note: '认知观察哨归零（相态/铁律证据不跨会话累积）',
});
