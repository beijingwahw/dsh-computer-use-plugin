import { telemetry } from '../telemetry.js';
import { cognitionWatchObserve } from '../cognitionWatch.js';
import { classifyResult, isSuccess, isFailure } from '../resultContract.js';
import { extractResultValue } from '../hostResult.js';
export function registerTelemetryGuard(ctx) {
    // 融合注：本地 C7（hooks 挂载 + __raw 配对键）与远程 Δ（原始事件挂载 + 引用
    // 配对键）治同一病灶（延迟恒 0）；取 Δ 挂载 —— hooks 适配层先提取字符串值，
    // 经其透传会丢失原始 result 的图像块（P-3 身份透传执法）；C7 立法意图由
    // 原始引用配对同律兑现。Γ 编-4 认知观察哨喂数保留（本地立法）。
    const startedAt = new WeakMap();
    // 原始事件挂载（不经 normalizeExec —— 归一化对象每事件新建，按其为键永不命中）：
    // rc.6 表面 exec 为 ToolExecution（.name/.arguments）；旧表面（≤rc.5）exec 为
    // {name, args} —— 两种表面的 .name 均在原始对象上，无需归一化即可观察。
    ctx.on('tools/pre-execute', async (call, next) => {
        if (call != null && typeof call === 'object')
            startedAt.set(call, Date.now());
        return next(); // 纯观察：不拦截、不改写，原样放行
    });
    ctx.on('tools/post-execute', async (call, result, next) => {
        // 结算耗时：以原始 exec 引用查表 —— pre 与 post 拿到的是同一对象 ⇒ 命中。
        // 宿主若对 post 复制 exec（非同一引用），降级为 0（计数仍准确，仅延迟缺精度）。
        const t0 = call != null && typeof call === 'object' ? startedAt.get(call) : undefined;
        const c = classifyResult(extractResultValue(result));
        const status = isSuccess(c) ? 'SUCCESS' : isFailure(c) ? 'FAILED' : 'UNKNOWN';
        telemetry.observe(typeof call?.name === 'string' ? call.name : '', status, t0 !== undefined ? Date.now() - t0 : 0, c.noop);
        // Γ 编-4：认知观察哨旁路喂数（相态/铁律证据 —— 节流且永不 throw）
        if (call != null && typeof call === 'object') {
            cognitionWatchObserve(call.name, { effect: isSuccess(c) ? true : isFailure(c) ? false : undefined });
        }
        return next(result); // 原始 result 透传（观察者绝不改写透传值）
    });
}
