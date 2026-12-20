// src/actionVerifier.effect.ts
// W6-2（doctor smell.over-engineering 清偿）：自 actionVerifier.ts 低风险分区提取 ——
// EffectReport 三态报告类型与 reportEffect 纯对比函数（指纹退化 Δ-7 诚实降级）。
// 纯函数零外部依赖，行为零变化；actionVerifier.ts 以再导出保持导入面不变。
import { normalizeHash, hammingDistance, similarity } from './perceptualHash.js';
/** 纯对比：给定前后指纹生成报告。
 *  Δ-7 指纹退化三态（诚实降级，防边界假信号）：
 *    ① absent —— 任一侧指纹为空（服务端未返回 dhash 时 captureBefore 以 '' 占位）
 *    ② zero   —— 归一化后全零（非法输入收敛的全零哨兵；与真·无梯度平面帧
 *      的 dHash 不可区分 —— 全零指纹信息量为零，任意两张平面帧都判 sim=1）
 *    ③ length —— 归一化输出恒为 64 位；此臂仅防御该长度不变量被未来实现破坏，
 *      防止 hammingDistance 取 max(len) 后把 sim 压到 0 虚报变化
 *  任一态 ⇒ effect_detected=null（无法判定）+ unverifiable 原因；distance/
 *  similarity_pct 照报原始测量值（证据保留），但其判决资格已被 null 否决。 */
export function reportEffect(before, after, noopThreshold) {
    const nb = normalizeHash(before);
    const na = normalizeHash(after);
    // 归一化域判退化：'' 经 hexToBits 回退为全零（BigInt('0x') 抛错 → '0'.repeat(64)），
    // 故 absent 检查必须在归一化**前**的原始串上做；zero 检查在归一化后做。
    // 严格归一只接受 64 位位串或 16 位 hex，输出恒为 64 位；length 是防御臂。
    const unverifiable = before === '' || after === '' ? 'absent'
        : (/^0+$/.test(nb) || /^0+$/.test(na)) ? 'zero'
            : nb.length !== na.length ? 'length'
                : undefined;
    const distance = hammingDistance(nb, na);
    const sim = similarity(nb, na);
    if (unverifiable) {
        return {
            effect_detected: null,
            similarity_pct: Math.round(sim * 1000) / 10,
            distance,
            unverifiable,
        };
    }
    return {
        effect_detected: sim < noopThreshold,
        similarity_pct: Math.round(sim * 1000) / 10,
        distance,
    };
}
