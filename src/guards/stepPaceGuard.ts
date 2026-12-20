// src/guards/stepPaceGuard.ts
// Provider-RPM 感知步速 pacing（真机立法 2026-11-18：kimi org max RPM 3 ——
// 宿主规划与插件 VLM 共享配额，burst 重试同窗全 429 ⇒ turn error 会话夭折）。
// 进程级 last-start 时戳（配额是 org/进程级共享，非会话级）；onToolPre 睡眠补足
// 最小步间隔再放行 ⇒ 步周期 ≥ interval ⇒ 宿主+插件合计调用率 ≤ 2*60/interval RPM。
// 缺省 0 = 不注册不睡眠，零回归；低 RPM 部署设 ~45000（2.67 RPM < 3）。
import type { Context } from '@deepseek-ai/cordis';
import { onToolPre } from './hooks';

/** 纯函数：距上次步起点还需等待的毫秒（interval≤0 或首步 ⇒ 0） */
export function paceDelayMs(lastStart: number, now: number, intervalMs: number): number {
  if (!(intervalMs > 0) || lastStart <= 0) return 0;
  return Math.max(0, lastStart + intervalMs - now);
}

export function registerStepPaceGuard(ctx: Context, intervalMs: number): void {
  if (!(intervalMs > 0)) return;
  let lastStart = 0;
  onToolPre(ctx, async (_call, next) => {
    const wait = paceDelayMs(lastStart, Date.now(), intervalMs);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastStart = Date.now();
    return next();
  });
}