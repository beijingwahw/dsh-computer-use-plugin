// src/pacemaker.ts
// Ψ 纪元（Ψ-2 起搏器）：物理微服务的心脏节律 —— 死亡判决与复活律。
//
// 旧拓扑的盲区：D-5 微服务一旦中途死亡（崩溃 / 被用户杀 / OOM），
// physicalBackend 的 state.adapter 永远指向尸体 —— 此后每一次调用都是
// transport_error，且**无人尝试复活**：插件级"心跳停止即临床死亡"。
// 起搏器的判决律（每一条都是诚实边界）：
//
//   1. 只有传输层明确标记 not_sent 的连接前拒绝，才允许探活、复活后重试。
//   2. client_timeout = 歧义（动作可能已经发生：点击可能已送达只是回执
//      迟到）⇒ **永不自动重试**（双击的代价由人类支付），也永不判死。
//   3. 业务失败（INVALID_ARGS 等）= 躯体活着，是指令错了 ⇒ 不探活、
//      不复活，失败如实上抛。
//   4. 抗风暴律：复活有冷却窗（冷却窗内的再次死亡直接如实上报 ——
//      起搏器不在空胸腔上永跳）。复活后重试仍失败 ⇒ 如实上抛（单次律）。
//
// 纯器官（无 IO 依赖注入面）：probe/revive 由接线方（physicalBackend）
// 注入 —— 器官本身可在无网络环境下逐条执法。Φ 纪元新增唯一硬依赖：
// 边缘系统（arousal —— 同为纯内存器官，复活成功喂全局唤醒）。

import { limbic } from './arousal';

// A dead server does not prove that the preceding action was never executed.
export function isTransportDeath(kind: string, delivery?: 'not_sent'): boolean {
  return kind === 'transport_error' && delivery === 'not_sent';
}

export interface PacemakerDeps {
  /** 探活：躯体当前是否活着（800ms 量级的廉价探测） */
  probe(): Promise<boolean>;
  /** 复活：清尸 + 重新 ensureBackend；true = 新躯体已就位 */
  revive(): Promise<boolean>;
}

export interface PacemakerExecuteOptions {
  /** Physical writes must never be replayed after a service death. */
  replaySafe?: boolean;
}

/** 冷却窗（ms）：两次复活之间的最小间隔 —— 反复活风暴 */
export const PACEMAKER_COOLDOWN_MS = 5_000;

type WireResult<T> = { ok: true; value: T } | { ok: false; error: { kind: string; detail: string; delivery?: 'not_sent' } };

class Pacemaker {
  private deps: PacemakerDeps | null = null;
  private lastReviveAt = 0;
  private revives = 0;
  private probes = 0;
  private lastVerdict = 'never-used';

  /** 接线（physicalBackend 启动期注入 probe/revive） */
  wire(deps: PacemakerDeps): void {
    this.deps = deps;
  }

  /**
   * 包一次跨进程调用：已证实未送达 ⇒ 探活 → 复活 → 单次重试。
   * 其余一切失败如实直通。调用方的 throw（如 ensureBackend 启动失败）
   * 由调用方自行包装 —— 本器官只裁决 Result 形态的失败。
   */
  async execute<T>(call: () => Promise<WireResult<T>>, options: PacemakerExecuteOptions = {}): Promise<WireResult<T>> {
    const r = await call();
    if (r.ok || !isTransportDeath(r.error.kind, r.error.delivery)) {
      if (!r.ok) this.lastVerdict = `pass-through(${r.error.kind})`;
      return r;
    }
    // Ω-4 已在 fetch 层做过一次瞬断重试且仍 transport_error ⇒ 死亡嫌疑成立
    this.lastVerdict = 'transport-death';
    if (!this.deps) return r; // 未接线（纯器官测试面）—— 如实直通

    let alive = false;
    try {
      this.probes += 1;
      alive = await this.deps.probe();
    } catch {
      alive = false; // 探测本身失败 = 无法证明活着 = 按死亡处理
    }
    if (alive) {
      // 躯体活着：传输层瞬态（中间态竞速）—— 不动尸体，失败如实上抛
      this.lastVerdict = 'probe-alive';
      return r;
    }

    if (Date.now() - this.lastReviveAt < PACEMAKER_COOLDOWN_MS) {
      this.lastVerdict = 'cooldown';
      return r;
    }
    this.lastReviveAt = Date.now();
    let revived = false;
    try {
      revived = await this.deps.revive();
    } catch {
      revived = false; // 复活失败不升级为异常 —— 临床死亡如实上报
    }
    if (!revived) {
      this.lastVerdict = 'revive-failed';
      return r;
    }
    this.revives += 1;
    if (options.replaySafe === false) {
      this.lastVerdict = 'revived-no-replay';
      return {
        ok: false,
        error: {
          kind: 'invalid_state',
          detail: 'physical service recovered after an unsent transport failure; observation required before retry',
          delivery: 'not_sent',
        },
      };
    }
    this.lastVerdict = 'revived';
    // Φ-2（边缘系统）：躯体死亡又复活 —— 最深的恐惧喂醒（settle 放慢/视野放宽）
    limbic.stimulate('transport-death');
    // 单次律：新躯体上重放同一指令；再失败 ⇒ 如实上抛（不无限除颤）
    const retry = await call();
    if (!retry.ok) this.lastVerdict = `revived-retry-failed(${retry.error.kind})`;
    return retry;
  }

  /** 节律审计面（测试 / 诊断消费） */
  stats(): { revives: number; probes: number; lastVerdict: string; inCooldown: boolean } {
    return {
      revives: this.revives,
      probes: this.probes,
      lastVerdict: this.lastVerdict,
      inCooldown: Date.now() - this.lastReviveAt < PACEMAKER_COOLDOWN_MS,
    };
  }

  reset(): void {
    this.lastReviveAt = 0;
    this.revives = 0;
    this.probes = 0;
    this.lastVerdict = 'never-used';
  }
}

export const pacemaker = new Pacemaker();

export function resetPacemaker(): void {
  pacemaker.reset();
}
