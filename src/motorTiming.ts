// src/motorTiming.ts
// E7（Ψ 纪元·小脑计时）：运动潜伏期节律学习。
//
// 生物学对照：小脑不决定"做什么"（皮层的事），它学习"动作何时落定"
// —— 抛接球的时机不是每次现算的，是练出来的。settle 轮询的节律同理：
// 旧实现每次动作都用固定 150ms 首查间隔 —— 在典型潜伏期 400ms 的环境里
// 前 1-2 次轮询注定扑空（白烧截图）；在 100ms 的快环境里又查得太晚。
//
// 数学：每工具族 EWMA(α=0.3) 追踪"判稳耗时"（Ψ-1 的 elapsed_ms —— 免费
// 同纪元样本，无需任何额外截图）；下一动作的首查时刻 = round(ewma × 0.6)
// （提前于 p60 时刻下手 —— 宁早勿晚律：早查失败只多花一次 meta 捕获，
// 晚查拖延整个动作）。钳幅 [50, 400]ms。
//
// 诚实边界：
//   - 冷启动（该工具族 <3 样本且全局 <3 样本）⇒ 150ms —— 与旧字面量
//     逐位一致（启动期零回归）；
//   - 慢环境的 ewma 增长 ⇒ 首查自然后移，节省捕获开销（学习是双向的）；
//   - 纯确定性；reset 归零（卸载经自主神经册）。

import { registerAutonomic } from './autonomic';
import { effectiveShapeValue } from './calibration';

const ALPHA = 0.3;
const MIN_N = 3;
const COLD_START_MS = 150;
const CLAMP_MIN = 50;
const CLAMP_MAX = 400;

interface Track { ewma: number; n: number }

class MotorTiming {
  private perTool = new Map<string, Track>();
  private global: Track = { ewma: 0, n: 0 };

  /** 观测一次判稳耗时（ms）—— settle 环稳定后回喂 */
  observe(tool: string | undefined, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return; // 坏样本不毒化
    this.absorb(this.global, ms);
    if (tool) {
      const t = this.perTool.get(tool) ?? { ewma: ms, n: 0 };
      this.absorb(t, ms);
      this.perTool.set(tool, t);
    }
  }

  private absorb(t: Track, ms: number): void {
    t.ewma = t.n === 0 ? ms : ALPHA * ms + (1 - ALPHA) * t.ewma;
    t.n += 1;
  }

  /** 下一动作的首查间隔（ms）—— 工具族优先，冷启动回退全局，再冷启动回退字面量 */
  suggestPollMs(tool?: string): number {
    const t = tool ? this.perTool.get(tool) : undefined;
    const base = (t && t.n >= MIN_N) ? t : (this.global.n >= MIN_N ? this.global : null);
    if (!base) return COLD_START_MS;
    // 证-1（Π-3）：首查因子经形状常数双轨制（缺省 = 出册 0.6，逐位旧行为）
    const raw = Math.round(base.ewma * effectiveShapeValue('motorTiming.firstPollFactor'));
    return Math.min(CLAMP_MAX, Math.max(CLAMP_MIN, raw));
  }

  /** 审计面：节律学习状态回放 */
  stats(): {
    global: { ewma: number; n: number };
    tools: Record<string, { ewma: number; n: number }>;
  } {
    const tools: Record<string, { ewma: number; n: number }> = {};
    for (const [k, v] of this.perTool) {
      tools[k] = { ewma: Math.round(v.ewma * 10) / 10, n: v.n };
    }
    return {
      global: { ewma: Math.round(this.global.ewma * 10) / 10, n: this.global.n },
      tools,
    };
  }

  reset(): void {
    this.perTool.clear();
    this.global = { ewma: 0, n: 0 };
  }
}

export const motorTiming = new MotorTiming();

export function resetMotorTiming(): void {
  motorTiming.reset();
}

// Ψ 纪元（Ψ-3 自主神经）：节律记忆入册 —— 卸载经 runAutonomicReset() 统一点名
registerAutonomic({ id: 'motor-timing', order: 150, reset: () => motorTiming.reset(), note: 'E7 小脑节律归零（潜伏期是环境属性，重载重学）' });
