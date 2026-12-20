import { onToolPre } from './hooks.js';
/** 纯函数：距上次步起点还需等待的毫秒（interval≤0 或首步 ⇒ 0） */
export function paceDelayMs(lastStart, now, intervalMs) {
    if (!(intervalMs > 0) || lastStart <= 0)
        return 0;
    return Math.max(0, lastStart + intervalMs - now);
}
export function registerStepPaceGuard(ctx, intervalMs) {
    if (!(intervalMs > 0))
        return;
    let lastStart = 0;
    onToolPre(ctx, async (_call, next) => {
        const wait = paceDelayMs(lastStart, Date.now(), intervalMs);
        if (wait > 0)
            await new Promise(r => setTimeout(r, wait));
        lastStart = Date.now();
        return next();
    });
}
