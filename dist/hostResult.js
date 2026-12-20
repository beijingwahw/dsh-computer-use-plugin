// src/hostResult.ts
// 宿主事件表面结果归一化的**全库单源**（ΑΩ-R16 正主的中立居所）。
//
// 立法背景（ΑΩ-R16）：rc.6 ToolExecutionResult → 旧字符串值语义的适配，曾是
// guards/hooks.ts 的私有正主，telemetryGuard 一度按「别簇所有」纪律镜像一份
// （行为逐行相同），两份仅靠注释锚定 —— 宿主表面再演进时漏改一份的漂移风险
// 真实存在，故收口为单源。
//
// 融合裁定（ΑΩ-R16 × C6）：本地线在 sandbox/events.ts 又铸了一份本地复刻
// （hostResultText），理由是「不拖入 guards 依赖方向」（C6：sandbox 事件表面
// 不应依赖 guards 层）。两律冲突 —— 单源律要一份实现，C6 要 sandbox 不碰
// guards。解法 = 把这份**纯函数**（零 import、零 ctx、零副作用）迁到中立模块：
//   · guards/hooks.ts 与 telemetryGuard 从此处 import（ΑΩ-R16 单源不变）；
//   · sandbox/events.ts 也从此处 import —— 依赖的是中立纯函数，**不是 guards**
//     （C6 依赖边界不破），也不拖入 resultContract 的 approval 重依赖。
// 改只改此处：宿主事件表面再演进，全库消费方自动同源。
/**
 * rc.6 ToolExecutionResult → 旧字符串值语义（守卫的 resultContract 解析面 /
 * sandbox 指纹嗅探的文本视图，二者共用此单源）。
 */
export function extractResultValue(result) {
    if (result == null || typeof result === 'string')
        return result;
    if (result.isError === true) {
        // 失败臂：错误文本（circuitBreaker 的失败计数依赖可解析的失败签名）
        const content = Array.isArray(result.content)
            ? result.content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
            : '';
        return content || (result.error ? `[Error]: ${JSON.stringify(result.error).slice(0, 300)}` : '[Error]');
    }
    if ('value' in result)
        return result.value;
    if (Array.isArray(result.content)) {
        return result.content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
    }
    return result;
}
