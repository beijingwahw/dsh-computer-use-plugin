// src/ioMutex.ts
// A single FIFO owns physical input. Expiry before admission removes an
// ordinary waiter. After admission only settlement can release the lane.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { Config } from './config.js';
import { taskExpired, taskTimeRemaining } from './taskDeadline.js';
/** config.ioTimeoutMs 缺省镜像：schema 不可载时的诚实降级值（宪章第一条：依赖缺席不炸宿主） */
const FALLBACK_IO_TIMEOUT_MS = 15000;
/** 模块级缺省超时：单一事实源是 config schema 声明的 ioTimeoutMs 缺省（P1-1 立法） */
let ioTimeoutDefaultMs = (() => {
    try {
        const v = Config({}).ioTimeoutMs;
        return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : FALLBACK_IO_TIMEOUT_MS;
    }
    catch {
        return FALLBACK_IO_TIMEOUT_MS; // schema 调用失败：降级为镜像值，绝不阻断模块装载
    }
})();
/**
 * 运行时改写缺省超时（部署配置接线面）：宿主把 cordis.yml 的 ioTimeoutMs 值
 * 灌入此处后，全部不传参的 serialize 调用即刻生效。0 = 无限等（旧行为）。
 */
export function configureIoTimeout(ms) {
    ioTimeoutDefaultMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : 0;
}
/** 缺省超时当前值（测试/遥测观测面） */
export function getIoTimeoutDefault() {
    return ioTimeoutDefaultMs;
}
/** P1-1 超时标记：与 orchestrator 的 '[TIMEOUT]' 方言逐字一致（resultContract 消费方按 includes 判定） */
export const IO_TIMEOUT_MARKER = '[TIMEOUT]';
/**
 * P1-1 超时错误：仅承载「这一次 IO 没能在预算内落定」的事实。
 * message 以 [TIMEOUT] 开头 —— 工具层 catch 后把 error.message 透传进 toolErr，
 * 即自动获得项目现有超时方言（无需逐工具改造）。
 * ΠΑΝ-33：文案只陈述「本调用已出局 + 队列保持严格串行」的事实 —— 回执形状
 * （[TIMEOUT] 前缀 + 预算数字）不变，语义描述随队列执法修正。
 */
export class IoTimeoutError extends Error {
    phase;
    budget;
    constructor(timeoutMs, phase = 'running', budget = 'io') {
        const detail = phase === 'queued' ? 'expired in queue before callback entry'
            : phase === 'preflight' ? 'expired before physical dispatch'
                : 'did not settle, the queue waits for the underlying operation';
        super(`${IO_TIMEOUT_MARKER} ioMutex physical IO ${detail} (${budget} budget ${timeoutMs}ms)`);
        this.name = 'IoTimeoutError';
        this.phase = phase;
        this.budget = budget;
    }
}
/** 工具层/调用方的程序化判别：这次失败是不是 IO 排队超时（区别于底层真实错误） */
export function isIoTimeoutError(e) {
    return e instanceof IoTimeoutError ||
        (e instanceof Error && e.message.startsWith(IO_TIMEOUT_MARKER));
}
/** 超时参数裁决：显式传参优先（0/负/NaN = 无限等，与 config.ioTimeoutMs=0 语义同）；
 *  缺省走模块缺省值（configureIoTimeout 可运行时改写）。返回 0 = 旧行为（无限等） */
function resolveIoTimeout(timeoutMs) {
    if (timeoutMs !== undefined) {
        return Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
    }
    return ioTimeoutDefaultMs > 0 ? ioTimeoutDefaultMs : 0;
}
const ioContext = new AsyncLocalStorage();
// Set iteration is FIFO. Removing an expired waiter also frees its callback
// and captured data when a device at the head never returns.
class Lane {
    waiting = new Set();
    occupied = false;
    onIdle;
    schedule() {
        if (this.occupied || !this.waiting.size)
            return;
        this.occupied = true;
        queueMicrotask(() => {
            const next = this.waiting.values().next().value;
            if (!next) {
                this.release();
                return;
            }
            this.waiting.delete(next);
            next();
        });
    }
    release() {
        this.occupied = false;
        if (this.waiting.size)
            this.schedule();
        else
            this.onIdle?.();
    }
    // Only the owner waits here, after closing admission to its child lane.
    drain() {
        if (this.occupied)
            return new Promise(resolve => { this.onIdle = resolve; });
        return undefined;
    }
}
const physical = new Lane();
/** Also used after asynchronous preflight and before each physical send. */
export function checkInputTime() {
    const owner = ioContext.getStore();
    if (owner && performance.now() >= owner.until) {
        throw new IoTimeoutError(owner.timeout, 'preflight');
    }
    if (taskExpired('input-preflight'))
        throw new IoTimeoutError(0, 'preflight', 'task');
}
// The service and the frontend use the same input names. Releases, metadata,
// screenshots and cleanup of transport handles are deliberately absent.
const inputEndpoints = new Set([
    'click_mouse', 'drag_mouse', 'move_mouse', 'scroll_page', 'type_text', 'type_field',
    'press_hotkey', 'hold_key', 'hold_mouse', 'switch_window', 'switch_window_by_id', 'action',
]);
const hidInputEndpoints = new Set(['click', 'move', 'drag', 'scroll', 'hotkey', 'type_text']);
export function isPhysicalInput(endpoint) {
    if (!endpoint.includes('/') && !endpoint.includes('?') && !endpoint.includes('#'))
        return inputEndpoints.has(endpoint);
    const path = endpoint.split(/[?#]/, 1)[0].replace(/\/+$/, '');
    const name = path.slice(path.lastIndexOf('/') + 1);
    return inputEndpoints.has(name) || (hidInputEndpoints.has(name) && /(?:^|\/)hid\/[^/]+$/.test(path));
}
/** A task deadline governs admission only. The IO timeout includes both
 * queueing and execution. Neither one transfers ownership of a live device. */
export function serialize(fn, timeoutMs, cancel) {
    return enqueue(fn, resolveIoTimeout(timeoutMs), cancel, false);
}
/** An already incurred cleanup obligation must still drain in queue order.
 * A caller timeout reports an unsettled release but cannot drop it. */
export function serializeCleanup(fn) {
    return enqueue(fn, resolveIoTimeout(undefined), undefined, true);
}
function enqueue(fn, timeout, cancel, cleanup) {
    const outer = ioContext.getStore();
    // Compound actions can await nested calls without queueing behind
    // themselves. Siblings still serialize. An asynchronous descendant of a
    // closed owner rejoins the global queue with the earlier IO deadline.
    const lane = outer?.active ? (outer.children ??= new Lane()) : physical;
    const local = timeout > 0 ? performance.now() + timeout : Infinity;
    const inherited = !cleanup && outer && outer.until <= local ? outer : undefined;
    const until = inherited?.until ?? local;
    const taskBudget = cleanup ? Infinity : taskTimeRemaining();
    const owner = { active: false, until, timeout: inherited?.timeout ?? timeout };
    return new Promise((resolve, reject) => {
        let timer;
        let reported = false;
        const fail = (error) => {
            if (reported)
                return;
            reported = true;
            clearTimeout(timer);
            if (!cleanup)
                lane.waiting.delete(start);
            reject(error);
            try {
                if (cancel)
                    void Promise.resolve(cancel()).catch(() => { });
            }
            catch { /* a cancellation hook cannot release or poison the lane */ }
        };
        const remaining = () => owner.active || cleanup ? Infinity : taskTimeRemaining();
        const check = () => {
            const taskLeft = remaining();
            const ioLeft = until - performance.now();
            if (taskLeft <= 0) {
                taskExpired('input-queue');
                fail(new IoTimeoutError(Math.ceil(taskBudget), 'queued', 'task'));
            }
            else if (ioLeft <= 0) {
                fail(new IoTimeoutError(owner.timeout, owner.active || cleanup ? 'running' : 'queued'));
            }
            return Math.min(taskLeft, ioLeft);
        };
        const arm = (left) => {
            if (reported || !Number.isFinite(left))
                return;
            timer = setTimeout(() => {
                try {
                    arm(check());
                }
                catch (error) {
                    fail(error);
                }
            }, Math.min(2147483647, Math.max(1, Math.ceil(left))));
        };
        // A previous owner (or its timer) can schedule the next microtask.
        // Bind all request-local state, including the submitting task's clock.
        const start = AsyncLocalStorage.bind(async () => {
            try {
                if (!reported)
                    check(); // Timer may have been starved by synchronous work.
                if (reported && !cleanup)
                    return;
                owner.active = true;
                const value = await ioContext.run(owner, fn);
                // A synchronous operation can also starve its own timeout timer.
                if (!reported && performance.now() >= until)
                    fail(new IoTimeoutError(owner.timeout));
                if (!reported)
                    resolve(value);
            }
            catch (error) {
                if (!reported && !isIoTimeoutError(error) && performance.now() >= until) {
                    fail(new IoTimeoutError(owner.timeout));
                }
                else if (!reported)
                    reject(error);
            }
            finally {
                reported = true;
                owner.active = false;
                clearTimeout(timer);
                const draining = owner.children?.drain();
                if (draining)
                    await draining;
                lane.release();
            }
        });
        if (taskBudget <= 0) {
            taskExpired('input-queue');
            fail(new IoTimeoutError(0, 'queued', 'task'));
            return;
        }
        lane.waiting.add(start);
        arm(Math.min(until - performance.now(), taskBudget));
        lane.schedule();
    });
}
