// src/eventBus.ts
// 感-4（M3）：事件驱动感知 —— 从「拉取式」到「推送式」的第一跳。
//
// 学术对照：Event-VStream（arXiv 2026-01：连续视频重组为离散语义事件）；
// StreamAgent（2026-04：预期式流式理解）。本项目的形态：Python 侧
// /v1/wait_change（阻塞等待屏幕偏离参考指纹——与 wait_stable 对偶：
// 那个等世界安静、这个等世界开口）+ 本器官 ScreenWatcher（后台循环消费
// 事件源 → 类型化事件总线）。旧况：一切感知发生在工具调用时刻——弹窗/
// toast/动画只在下一次截图才被发现（发现延迟 = 一个动作周期）。新律：
// 观察者以空闲恒定成本盯着世界，变化即广播。
//
// 消费面 v1（依赖注入，测试零宿主耦合）：
//   · subscribe(fn)：类型化事件订阅（screen-change）；
//   · onScreenChange 副作用管道：组合根接弹窗推送（变化 → 取帧 →
//     popupDetector → updatePopupState——仍经唯一写入口）/ 记忆失效等；
//   · 事件环（容量 32）：审计面（最新事件只读回放）。
// 永不 throw（旁路义务：观察哨故障不打断动作链）；错误退避（指数，封顶
// 30s——服务缺席时观察哨安静等待而非刷日志）。自主神经册在册（stop+清环）。

export interface ScreenChangeEvent {
  kind: 'screen-change';
  dhash: string;
  distance: number | null;
  at: number;
}

export type WatchEvent = ScreenChangeEvent;

export interface WaitChangeLike {
  changed: boolean;
  dhash: string | null;
  distance: number | null;
}

export interface ScreenWatcherDeps {
  /** 事件源（生产 = adapter.waitChange；测试注入桩） */
  waitChange: (args: { referenceDhash: string | null; minDistance: number; timeoutMs: number }) => Promise<WaitChangeLike>;
  /** 变化副作用管道（组合根接弹窗推送等；异常吞没——旁路义务） */
  onScreenChange?: (e: ScreenChangeEvent) => void | Promise<void>;
  minDistance?: number;
  timeoutMs?: number;
  /** 错误退避基（测试可缩短） */
  errorBackoffMs?: number;
}

const RING_CAPACITY = 32;

const subscribers = new Set<(e: WatchEvent) => void>();
const eventRing: WatchEvent[] = [];
// A5 世代令牌：旧的全局 running 布尔有复活竞态 —— 旧观察哨被 stop 后，
// 新观察哨启动把 running 置回 true，旧循环条件再度成立（尸体复活）。
// 世代制：每次启动 ++generation 取自己的世代；stop 递增世代使所有在飞
// 循环条件失效。
let generation = 0;
let lastReference: string | null = null;

export const screenWatcherBus = {
  subscribe(fn: (e: WatchEvent) => void): () => void {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },
  latest(): readonly WatchEvent[] {
    return [...eventRing];
  },
  /** 测试隔离 */
  reset(): void {
    subscribers.clear();
    eventRing.length = 0;
    lastReference = null;
  },
};

function publish(e: WatchEvent): void {
  eventRing.push(e);
  if (eventRing.length > RING_CAPACITY) eventRing.shift();
  for (const fn of subscribers) {
    try { fn(e); } catch { /* 订阅者故障 = 旁路缺席 */ }
  }
}

/**
 * 观察哨主循环：首帧握手（取参考指纹）→ 循环等待偏离 → 广播 + 副作用管道。
 * stop() 或更新世代（新观察哨接岗）后自然退出（in-flight 的 waitChange 由其自身超时收尾）。
 */
export async function runScreenWatcher(deps: ScreenWatcherDeps, shouldStop: () => boolean): Promise<void> {
  const myGen = ++generation; // A5：领取世代 —— 旧世代循环即刻失效（一哨一岗）
  const backoffBase = deps.errorBackoffMs ?? 1000;
  let backoff = backoffBase;
  while (generation === myGen && !shouldStop()) {
    try {
      const r = await deps.waitChange({
        referenceDhash: lastReference,
        minDistance: deps.minDistance ?? 4,
        timeoutMs: deps.timeoutMs ?? 5000,
      });
      // A stopped or replaced watcher cannot advance the new reference or publish late events.
      if (generation !== myGen) return;
      backoff = backoffBase;
      if (r.dhash) lastReference = r.dhash;
      if (r.changed) {
        const e: ScreenChangeEvent = { kind: 'screen-change', dhash: r.dhash ?? '', distance: r.distance, at: Date.now() };
        publish(e);
        try { await deps.onScreenChange?.(e); } catch { /* 副作用管道旁路 */ }
      }
    } catch {
      if (generation !== myGen) return;
      // 事件源缺席/故障：退避后重试（观察哨安静等待，不刷日志不打断任何人）
      await new Promise(res => setTimeout(res, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

/** 停止观察哨（自主神经复位/配置关闭）—— 递增世代：所有在飞循环条件失效 */
export function stopScreenWatcher(): void {
  generation++;
}

// 出生地入册（Ψ-3）：观察哨状态不跨插件重载存活
import { registerAutonomic } from './autonomic';
registerAutonomic({
  id: 'screen-watcher', order: 121,
  reset: () => {
    stopScreenWatcher();
    screenWatcherBus.reset();
  },
  note: '屏幕观察哨停机归零（事件环与订阅不跨会话）',
});
