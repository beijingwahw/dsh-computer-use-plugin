import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

type Scope = { deadline: TaskDeadline; observation?: AbortSignal; stage?: string; effects?: Set<Promise<void>> };
const active = new AsyncLocalStorage<Scope>();

/** Only observations can be abandoned. Never use this to race an effect. */
export function observationSignal(): AbortSignal | undefined {
  return active.getStore()?.observation;
}

/** A queued action must recheck time after acquiring its input/commit lane. */
export function taskExpired(stage?: string): boolean {
  return active.getStore()?.deadline.expired(stage) ?? false;
}

/** Shared queues drain in a different caller's context. Capture only this
 * reader's clock and stage, without retaining its observation or effects. */
export function captureTaskExpiry(fallback: string): (() => Error | undefined) | undefined {
  const scope = active.getStore();
  if (!scope) return undefined;
  const { deadline, stage = fallback } = scope;
  return () => deadline.expired(stage) ? new Error('Task deadline reached during ' + stage) : undefined;
}

export function taskTimeRemaining(): number {
  return active.getStore()?.deadline.remaining() ?? Infinity;
}

export function observeDuringTask<T>(stage: string, read: () => Promise<T>): Promise<T> {
  const scope = active.getStore();
  if (!scope || scope.observation) return read();
  return scope.deadline.observe(stage, read);
}

/** A window focus repair can be requested by a read. Check at dequeue,
 * then join any started repair even when the enclosing read times out. */
export function dispatchQueuedInput<T>(send: () => Promise<T>): Promise<T> {
  const scope = active.getStore();
  if (!scope) return send();
  const result = scope.deadline.dispatch(send);
  const effects = scope.effects;
  if (effects) {
    const settled = result.then(() => {}, () => {});
    effects.add(settled);
    void settled.then(() => effects.delete(settled));
  }
  return result;
}

export class TaskDeadline {
  private readonly until: number;
  private readonly inherited = active.getStore()?.deadline;
  private stopped?: string;
  private readonly budgetMs: number;
  private readonly elapsed: () => number;
  constructor(budgetMs: number, elapsed: () => number = () => 0, started = performance.now()) {
    this.budgetMs = budgetMs;
    this.elapsed = elapsed;
    this.until = started + budgetMs;
  }

  get expiredAt(): string | undefined { return this.stopped; }

  remaining(): number {
    if (this.stopped !== undefined) return 0;
    const remaining = Math.min(this.until - performance.now(), this.budgetMs - this.elapsed(),
      this.inherited?.remaining() ?? Infinity);
    return remaining > 0 ? remaining : 0;
  }

  expired(stage = 'dispatch'): boolean {
    if (this.remaining() > 0) return false;
    this.stopped ??= stage;
    return true;
  }

  /** Preserve the deadline through asynchronous queuing. The caller waits
   * for the actual outcome, including any required release or settlement. */
  dispatch<T>(fn: () => T): T {
    if (this.expired()) throw new Error('Task expired before dispatch');
    return active.run({ deadline: this }, fn);
  }

  async observe<T>(stage: string, read: () => T | PromiseLike<T>): Promise<T> {
    const effects = new Set<Promise<void>>();
    const controller = new AbortController();
    const reason = () => {
      this.stopped ??= stage;
      const error = new Error('Task deadline reached during ' + stage);
      controller.abort(error);
      return error;
    };
    const remaining = this.remaining();
    if (remaining <= 0) throw reason();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const expiry = new Promise<never>((_, reject) => {
        const arm = (left: number) => {
          if (left <= 0) { reject(reason()); return; }
          timer = setTimeout(() => {
            try { arm(this.remaining()); }
            catch (error) { controller.abort(error); reject(error); }
          }, Math.min(2_147_483_647, Math.ceil(left)));
        };
        arm(remaining);
      });
      const response = active.run({ deadline: this, observation: controller.signal, stage, effects }, read);
      const value = await Promise.race([response, expiry]);
      // A synchronous host callback may have blocked the timer.
      if (this.expired(stage)) throw reason();
      return value;
    } finally {
      clearTimeout(timer);
      if (effects.size) await Promise.all(effects);
    }
  }
}
