// src/noiseCalibrator.ts
// 进化纪元（验证栈底座）：指纹噪声底在线自标定器。
//
// 问题：整条验证栈的地基是「同一屏幕的连续两帧 dHash 汉明距离」—— 稳定
// 判决（settle 轮询的 ≤1）、变化门控（≤3）、既视感（≤6）全是**形状字面量**。
// 它们隐含一个假设：采集管线是干净的（JPEG 重编码、光标闪烁、任务栏时钟
// 每分钟跳一格 —— 这些扰动在开发机上贡献 0-1 位）。但噪声底是**环境属性**：
// 高 DPI 缩放、有损投屏、动态壁纸管线可以把 H0（同一屏）噪声底推到 2-3 位
// —— 固定 ≤1 的稳定判据**永真为假**，settle 轮询烧满 maxWaitMs（4×settleMs）
// 才带一个未收敛指纹回来。
//
// 数学：H0 距离的滑动窗充分统计量 —— 最近 64 个「已判稳定」观测距离的
// 朴素均值/方差（Welford 单趟形态，数值稳定免平方和灾难）。为什么是朴素
// 统计而非 EWMA：EWMA 在启动瞬态有收敛伪影（常数流输入的前 12 步 σ 虚高
// ≈40%，实测把干净管线误标到容差 2）；朴素窗无瞬态、逐样本可审计（每个
// 容差判决都能回放成窗内容的直方图），窗滑动本身就是漂移适应器。
// 稳定容差 = round(μ + 2σ)（正态 97.7% 分位的工程形态），限幅 [1, 3]：
// 下界保底旧字面量（标定永不比干净假设更严），上界卡在场景切换距离
//（≥24 位）的量级之下 —— H1 的判别力不因标定而让渡。
// 诚实边界：n < 12 样本不参战（容差恒 1 —— 与旧行为逐位一致，启动期零
// 回归）；样本来自 settle 环自己的「已判稳定」观测 —— 免费的同分布 H0
// 流，无需任何额外截图。
// 纯确定性；reset 归零（插件卸载/测试隔离）。
import { registerAutonomic } from './autonomic.js';
const WINDOW = 64;
const MIN_SAMPLES = 12;
const TOL_MIN = 1;
const TOL_MAX = 3;
class NoiseCalibrator {
    ring = [];
    /** 记录一次 H0 距离（同一屏连续两帧的汉明距离 —— settle 环免费供给） */
    record(distance) {
        if (!Number.isFinite(distance) || distance < 0)
            return; // 坏样本不毒化
        this.ring.push(distance);
        if (this.ring.length > WINDOW)
            this.ring.shift();
    }
    /** 窗口矩（均值/标准差 —— Welford 单趟；stats 与 stableTolerance 共用的底座） */
    moments() {
        const n = this.ring.length;
        if (n === 0)
            return { n: 0, mean: 0, stdev: 0 };
        let mean = 0, m2 = 0, k = 0;
        for (const x of this.ring) {
            k += 1; // 序贯计数（Welford 的除数是第 k 样本，不是窗长 n）
            const d = x - mean;
            mean += d / k;
            m2 += d * (x - mean);
        }
        const varr = n >= 2 ? m2 / (n - 1) : 0;
        return { n, mean, stdev: Math.sqrt(Math.max(0, varr)) };
    }
    /** 当前标定态（审计面：锚点/诊断可回放） */
    stats() {
        const m = this.moments();
        return {
            n: m.n,
            mean: Math.round(m.mean * 1000) / 1000,
            stdev: Math.round(m.stdev * 1000) / 1000,
            tolerance: this.stableTolerance(),
        };
    }
    /**
     * 标定后的稳定容差：n ≥ MIN_SAMPLES 时 round(μ+2σ) 限幅 [1,3]；
     * 样本不足 ⇒ 1（旧字面量 —— 启动期与旧行为逐位一致）。
     */
    stableTolerance() {
        if (this.ring.length < MIN_SAMPLES)
            return TOL_MIN;
        const m = this.moments();
        const t = Math.round(m.mean + 2 * m.stdev);
        return Math.min(TOL_MAX, Math.max(TOL_MIN, t));
    }
    reset() {
        this.ring = [];
    }
}
/** 模块级单例：settle 环喂数；插件卸载经 resetNoiseCalibrator 归零 */
export const noiseCalibrator = new NoiseCalibrator();
export function resetNoiseCalibrator() {
    noiseCalibrator.reset();
}
// Ψ 纪元（Ψ-3 自主神经）：复位反射在器官出生地入册 —— 卸载序经 runAutonomicReset() 统一点名
registerAutonomic({ id: 'noise-calibrator', order: 90, reset: () => noiseCalibrator.reset(), note: '噪声底重载重学（环境可变）' });
