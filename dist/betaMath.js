// src/betaMath.ts
// Beta 族数学的公共单源（Φ 纪元立法：与 auditGuard 词表单源化同款）。
// 旧况：lgamma/正则化不完全 Beta 长在 circuitBreakerGuard 里 —— 熔断层用
// 它算后验熔断质量，别处要用就得复制（漂移的温床）。Φ-1 前额叶预演需要
// 同一门数学（Jeffreys 后验区间），于是把 Numerical Recipes 形的三件套
// （lgamma / betacf / regularizedBeta）提为公共模块 —— 熔断臂与前额叶
// 共用同一份连分式，数值行为逐位一致。
/** ln Γ(x)（Lanczos 近似 g=7 —— |ε| < 1e-13；Math.lgamma 尚未进 ES） */
export function lgamma(x) {
    const g = [
        0.99999999999980993, 676.5203681218851, -1259.1392167224028,
        771.32342877765313, -176.61502916214059, 12.507343278686905,
        -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
    ];
    if (x < 0.5) {
        return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
    }
    x -= 1;
    let a = g[0];
    const t = x + 7.5;
    for (let i = 1; i < 9; i++)
        a += g[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
/** 正则化不完全 Beta 函数 I_x(a,b)（Lentz 连分式；a,b > 0，x ∈ [0,1]） */
export function regularizedBeta(x, a, b) {
    if (x <= 0)
        return 0;
    if (x >= 1)
        return 1;
    const lbeta = lgamma(a + b) - lgamma(a) - lgamma(b)
        + a * Math.log(x) + b * Math.log(1 - x);
    const bt = Math.exp(lbeta);
    if (x < (a + 1) / (a + b + 2)) {
        return bt * betacf(x, a, b) / a;
    }
    return 1 - bt * betacf(1 - x, b, a) / b;
}
/** 分位数二分的迭代上限（2^-60 区间宽 —— 与 I_x 连分式的 3e-12 内精度同数量级余量） */
const BISECT_MAX_ITERS = 60;
/** 分位数二分的区间宽地板（I_x 连分式精度的同数量级） */
const BISECT_EPS = 1e-9;
/**
 * Beta(s+α, f+β) 后验的成功率 credible bound（纯函数）。
 * lowerCredible(s, f, mass) = 成功率的 mass 下界（Beta 后验的 mass 分位数），
 * upperCredible 对称给出上界。Jeffreys 先验 α=β=½ 时即唯一有不变性推导的
 * 无信息先验（与 worldModel.SURPRISE_ALPHA 同一族数值纪律）。
 */
export function betaPosteriorBound(successes, failures, mass, upper, priorA = 0.5, priorB = 0.5) {
    const a = successes + priorA; // Beta 分布的 α（成功侧）
    const b = failures + priorB; // β（失败侧）
    if (a <= 0 || b <= 0)
        return upper ? 1 : 0;
    // 二分求分位数：regularizedBeta 单调 ⇒ BISECT_MAX_ITERS 轮内收敛到 1e-9
    //（I_x 已含连分式的 3e-12 内精度，外层二分只需同数量级）。被积函数光滑，无病态。
    let lo = 0, hi = 1;
    for (let i = 0; i < BISECT_MAX_ITERS && hi - lo > BISECT_EPS; i++) {
        const mid = (lo + hi) / 2;
        const cdf = regularizedBeta(mid, a, b);
        if (upper ? cdf < mass : cdf < 1 - mass)
            lo = mid;
        else
            hi = mid;
    }
    return (lo + hi) / 2;
}
/** 连分式（NR 6.4：迭代至 |Δ| < 3e-12，上限 200 轮） */
function betacf(x, a, b) {
    const FPMIN = 1e-300;
    const qab = a + b, qap = a + 1, qam = a - 1;
    let c = 1, d = 1 - (qab * x) / qap;
    if (Math.abs(d) < FPMIN)
        d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 200; m++) {
        const m2 = 2 * m;
        let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
        d = 1 + aa * d;
        if (Math.abs(d) < FPMIN)
            d = FPMIN;
        c = 1 + aa / c;
        if (Math.abs(c) < FPMIN)
            c = FPMIN;
        d = 1 / d;
        h *= d * c;
        aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
        d = 1 + aa * d;
        if (Math.abs(d) < FPMIN)
            d = FPMIN;
        c = 1 + aa / c;
        if (Math.abs(c) < FPMIN)
            c = FPMIN;
        d = 1 / d;
        const del = d * c;
        h *= del;
        if (Math.abs(del - 1) < 3e-12)
            break;
    }
    return h;
}
