// src/arousal.ts
// Φ 纪元（Φ-2 边缘系统）：全局唤醒标量 —— 身体第一次有"情绪"。
//
// 旧况：链路上的器官各自为政 —— 熔断器数自己的失败、起搏器数自己的复活、
// 弹窗守卫看自己的布尔；没有全局状态，settle 时长、验证视野、上下文钉扎
// 全是静态参数。生物的解法是内分泌系统：一个标量（唤醒度）调制一切器官
// 的增益 —— 惊弓之鸟瞳孔放大（看更宽）、肌肉紧绷（动更慢）、注意力收窄
// （记忆钉得更牢）。工程对应：增益调度（gain scheduling）—— 控制论里
// 对"系统置信度变化"的标准答法。
//
// 数学形状：
//   融合 —— 噪声或（noisy-OR）：level ← 1 − (1−level)·(1−w)。多源证据
//     非线性叠加，单源强证据可逼近 1，永不为负，天然有界 —— 与其捏造
//     权重和的量纲，不如用概率或语义。
//   衰减 —— 非对称时间常数：证据即刻抬升（惊吓是一瞬的），平复走 τ=90s
//     指数衰减（安全感必须重新挣得）。惰性求值：只在读写时结算时间账。
//   零回归律 —— 唤醒 0 ⇒ 一切乘子恒 1（逐位等于旧参数）；证据通道
//     全部关闭 ⇒ 唤醒恒 0。
//
// 诚实边界：唤醒只调制参数（等待更久、视野更宽、钉扎更多），绝不改判决
// 语义（不改变 detected/熔断的判定）—— 情绪影响风格，不影响事实。
import { registerAutonomic } from './autonomic';

// ─── 算法形状字面量（出册常数） ───

/** 平复时间常数(ms)：指数衰减 τ。90s ≈ 十几次动作的呼吸 —— 惊吓跨过
 *  若干动作仍在，但绝不跨会话。 */
const DECAY_TAU_MS = 90_000;
/** 证据通道的权重表（噪声或的单源强度）。命名即审计面。 */
const CAUSE_WEIGHTS = {
  'no-effect': 0.3,          // 世界对动作沉默（点了没反应）
  'intent-betrayed': 0.4,    // 世界变了但不是预期的样子
  'oscillation': 0.3,        // 状态在动作间反复回归（开/关/开/关）
  'guard-blocked': 0.25,     // 守卫拦截（重复动作/越界/熔断）
  'transport-death': 0.5,    // 躯体死亡又复活（最深的恐惧）
  'popup-active': 0.35,      // 弹窗横在面前（世界拒绝合作）
  // Γ 纪元（编-4）：观测引擎的判决入环 —— 相态/铁律是行为层的早期预警
  'stuck-phase': 0.3,          // HMM 相态透视判卡死（行为惯性的实时信号）
  'invariant-violation': 0.35, // LTLf 铁律违例（世界变了或立法过拟合）
} as const;

export type ArousalCause = keyof typeof CAUSE_WEIGHTS;

/** 唤醒档位（增益调度的锚点 —— 测试与锚点消费） */
export interface Mood {
  arousal: number;
  causes: Array<{ cause: ArousalCause; weight: number }>;
}

class LimbicSystem {
  private level = 0;
  private updatedAt = 0;
  private causes = new Map<ArousalCause, number>(); // cause → 最近刺激时刻
  private enabled = true;

  /** config 接线（index.ts apply）：关闭 ⇒ 恒 0（零回归的字面保证） */
  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) { this.level = 0; this.causes.clear(); }
  }

  /** 惰性衰减结算：从上次更新到现在，level *= exp(−Δt/τ) */
  private decayTo(now: number): void {
    if (this.updatedAt === 0) { this.updatedAt = now; return; }
    const dt = Math.max(0, now - this.updatedAt);
    this.level *= Math.exp(-dt / DECAY_TAU_MS);
    if (this.level < 1e-4) this.level = 0; // 数值地板：彻底平静（乘子恢复恒 1）
    this.updatedAt = now;
  }

  /** 刺激（噪声或融合）：证据即刻抬升，平复交给时间 */
  stimulate(cause: ArousalCause, now?: number): void {
    if (!this.enabled) return;
    const t = now ?? Date.now();
    this.decayTo(t);
    const w = CAUSE_WEIGHTS[cause];
    this.level = 1 - (1 - this.level) * (1 - w);
    this.causes.set(cause, t);
  }

  /** 当前唤醒度 ∈ [0,1]（读取即结算 —— 无需心跳定时器） */
  levelNow(now?: number): number {
    if (!this.enabled) return 0;
    this.decayTo(now ?? Date.now());
    return Math.round(this.level * 1000) / 1000;
  }

  // ── 增益调度面（效应器） ──

  /** settle 等待乘子：受惊多等（1 + 0.5·level —— 满唤醒 ×1.5） */
  settleMultiplier(now?: number): number {
    return 1 + 0.5 * this.levelNow(now);
  }

  /** 区域验证视野乘子：受惊看宽（1 + 0.25·level —— 满唤醒 ×1.25） */
  regionRadiusMultiplier(now?: number): number {
    return 1 + 0.25 * this.levelNow(now);
  }

  /** 钉扎名额加成：唤醒 ≥0.6 时上下文多钉一张（保命信息优先驻留） */
  pinBonus(now?: number): number {
    return this.levelNow(now) >= 0.6 ? 1 : 0;
  }

  /** 心境自报表（锚点透明面）：唤醒度 + 最近两条成因 */
  mood(now?: number): Mood {
    const arousal = this.levelNow(now);
    const causes = [...this.causes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([cause]) => ({ cause, weight: CAUSE_WEIGHTS[cause] }));
    return { arousal, causes };
  }

  /** 可观测面（quality_checkup / 测试） */
  stats(): { level: number; enabled: boolean; channels: number } {
    return { level: this.levelNow(), enabled: this.enabled, channels: this.causes.size };
  }

  /** 生命周期归零（自主神经点名；测试同用） */
  reset(): void {
    this.level = 0;
    this.updatedAt = 0;
    this.causes.clear();
  }
}

export const limbic = new LimbicSystem();

// Ψ 纪元律（Ψ-3）：复位反射在器官出生地入册 —— 情绪不跨插件重载存活
registerAutonomic({
  id: 'limbic-arousal', order: 76,
  reset: () => limbic.reset(),
  note: '边缘系统唤醒归零（惊吓不跨会话）',
});
