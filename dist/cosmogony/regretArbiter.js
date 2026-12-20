// src/cosmogony/regretArbiter.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-4（无悔仲裁）：Hart–Mas-Colell 遗憾匹配 —— 对抗世界的选臂保证。
//
// 病灶：通道仲裁（orchestrator 通道成功率 EMA）与 ensemble BoN 选派都是
// 「追指数」—— 对抗性漂移（供应商质量轮转、任务族偏移、非平稳世界）下
// 可线性后悔，且无任何理论界。修法（Hart & Mas-Colell 2000, regret matching）：
//   · 全信息面：每轮 observe(context, rewards[臂]) 给出**所有臂**的实现收益
//     （BoN 打分、ensemble 评分天然全信息；通道仲裁由消费方供估值或退化为
//     bandit 面——本器官立法全信息，bandit 估计面留消费方）。
//   · 累积遗憾：Rᵢ ← Rᵢ + rᵢ − m·r（对**实现混合**的反事实差 —— 逐轮贴现可选，
//     缺省不贴现；HM 原形）。
//   · 混合律：mᵢ = Rᵢ⁺/ΣR⁺（正遗憾归一）；ΣR⁺ = 0 ⇒ 均匀（无优势证据不偏袒）。
//     外部遗憾界 O(√(T·lnN))——对抗世界无悔（执法册 kg4 b 实测）。
//   · 冷启动零回归：上下文桶零观察 ⇒ 逐字节返回消费方 fallbackWeights
//     （缺省均匀）—— 现行 EMA 仲裁的接缝面由此保逐字节兼容。
//
// 诚实铁律：rewards 越界/坏值按域外拒绝（该轮整轮不入账，绝不部分采信）；
// 上下文桶 LRU 有界（缺省 64）；无钟无随机（pick 的随机源注入）；一切公开面
// 永不抛异常。无单例（消费方构造，W-1 无义务）；快照 version 1。
import { mulberry32 } from '../dialects/random.js';
/** 缺省上下文桶容量（LRU 上界 —— 仲裁史是滚动窗不是无限账） */
const DEFAULT_MAX_CONTEXTS = 64;
/** 桶容量夹取上限（防注入式爆内存） */
const MAX_CONTEXTS_CAP = 4096;
/** 最小臂数 */
const MIN_ARMS = 2;
/**
 * 遗憾匹配仲裁器（无单例 —— 消费方构造；一切公开面永不抛）。
 * 数学：Hart–Mas-Colell regret matching（全信息外部遗憾 O(√(T·lnN))）。
 */
export class RegretArbiter {
    arms;
    fallback;
    maxContexts;
    buckets = new Map();
    constructor(opts = {}) {
        const arms = typeof opts.arms === 'number' && Number.isFinite(opts.arms)
            ? Math.floor(opts.arms) : 0;
        this.arms = arms >= MIN_ARMS ? arms : MIN_ARMS;
        this.maxContexts =
            typeof opts.maxContexts === 'number' && Number.isFinite(opts.maxContexts)
                ? Math.min(MAX_CONTEXTS_CAP, Math.max(1, Math.floor(opts.maxContexts)))
                : DEFAULT_MAX_CONTEXTS;
        this.fallback = this.normalizeFallback(opts.fallbackWeights);
    }
    /** fallback 归一（非法/缺席 ⇒ 均匀；负值/NaN 行拒绝退均匀 —— 消费方接缝的安全面） */
    normalizeFallback(w) {
        if (!Array.isArray(w) || w.length !== this.arms) {
            return new Array(this.arms).fill(1 / this.arms);
        }
        let sum = 0;
        for (const v of w) {
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
                return new Array(this.arms).fill(1 / this.arms);
            }
            sum += v;
        }
        if (!(sum > 0))
            return new Array(this.arms).fill(1 / this.arms);
        // 已归一（|Σ−1| < 1e-12）⇒ 原样直通 —— 冷启动逐字节律（零回归的仲裁面：
        // 消费方喂的 EMA 权重不许被浮点重归一改写一个比特）
        if (Math.abs(sum - 1) < 1e-12)
            return w.map(v => v);
        return w.map(v => v / sum);
    }
    /** 桶取用（LRU 触达序维护 + 容量逐出最旧） */
    bucket(key) {
        let b = this.buckets.get(key);
        if (!b) {
            while (this.buckets.size >= this.maxContexts) {
                const oldest = this.buckets.keys().next();
                if (oldest.done)
                    break;
                this.buckets.delete(oldest.value);
            }
            b = { regrets: new Array(this.arms).fill(0), rounds: 0 };
            this.buckets.set(key, b);
        }
        else {
            // LRU 触达：删后重插（Map 插入序 = 冷热序）
            this.buckets.delete(key);
            this.buckets.set(key, b);
        }
        return b;
    }
    /**
     * 观察面（全信息）：一轮所有臂的实现收益（期望 ∈ [0,1]；越界按值裁到界内后
     * 仍非有限 ⇒ 整轮拒绝——绝不部分采信）。混合基准 = 当前混合（观察前读 ——
     * 与实现序一致：先打分后选派的消费时序）。永不抛。
     */
    observe(contextKey, rewards) {
        try {
            if (typeof contextKey !== 'string' || contextKey.trim() === '')
                return;
            if (!Array.isArray(rewards) || rewards.length !== this.arms)
                return;
            const r = [];
            for (const v of rewards) {
                if (typeof v !== 'number' || !Number.isFinite(v))
                    return; // 坏轮整轮拒绝
                r.push(Math.min(1, Math.max(0, v))); // 域裁剪（[0,1] 收益律）
            }
            const m = this.mixture(contextKey);
            const b = this.bucket(contextKey.trim());
            const realized = m.reduce((acc, p, i) => acc + p * r[i], 0);
            for (let i = 0; i < this.arms; i++) {
                b.regrets[i] += r[i] - realized;
            }
            b.rounds += 1;
        }
        catch { /* 观察绝不抛（运行层铁律） */ }
    }
    /**
     * 混合面：mᵢ = Rᵢ⁺/ΣR⁺（正遗憾归一）；零观察 ⇒ 逐字节 fallback；
     * ΣR⁺ = 0（无优势证据）⇒ 均匀。归一保证 Σ=1。永不抛。
     */
    mixture(contextKey) {
        try {
            if (typeof contextKey !== 'string' || contextKey.trim() === '') {
                return [...this.fallback];
            }
            const b = this.buckets.get(contextKey.trim());
            if (!b || b.rounds === 0)
                return [...this.fallback]; // 冷启动逐字节（零回归律）
            const positive = b.regrets.map(r => (r > 0 ? r : 0));
            const sum = positive.reduce((a, c) => a + c, 0);
            if (!(sum > 0))
                return new Array(this.arms).fill(1 / this.arms); // 无优势证据 ⇒ 均匀
            return positive.map(p => p / sum);
        }
        catch {
            return new Array(this.arms).fill(1 / this.arms);
        }
    }
    /**
     * 选派面：按混合抽样（注入随机源缺省 = mulberry32(确定性种子) —— 生产消费方
     **必须*注入自己的随机源；缺省源只为测试可复现立法）。永不抛。
     */
    pick(contextKey, rand) {
        try {
            const m = this.mixture(contextKey);
            const rng = typeof rand === 'function' ? rand : mulberry32(0x9e3779b9);
            let u = rng();
            if (!Number.isFinite(u))
                u = 0;
            u = Math.min(1, Math.max(0, u));
            let acc = 0;
            for (let i = 0; i < m.length; i++) {
                acc += m[i];
                if (u < acc)
                    return i;
            }
            return m.length - 1; // 浮点尾差兜底
        }
        catch {
            return 0;
        }
    }
    /** 自省面：桶数（有界）+ 总观察轮数 */
    stats() {
        try {
            let rounds = 0;
            for (const b of this.buckets.values())
                rounds += b.rounds;
            return { contexts: this.buckets.size, rounds };
        }
        catch {
            return { contexts: 0, rounds: 0 };
        }
    }
    /** 快照（确定性序列化 —— LRU 序）。永不抛。 */
    dump() {
        try {
            const buckets = [];
            for (const [key, b] of this.buckets) {
                buckets.push({ key, regrets: [...b.regrets], rounds: b.rounds });
            }
            return { version: 1, arms: this.arms, buckets };
        }
        catch {
            return { version: 1, arms: this.arms, buckets: [] };
        }
    }
    /** 水合（防御式整体替换）：坏行跳过；臂数不符 ⇒ 拒水合（保旧账）。永不抛。 */
    restore(snapshot) {
        try {
            if (!snapshot || typeof snapshot !== 'object')
                return;
            const s = snapshot;
            if (s.arms !== this.arms || !Array.isArray(s.buckets))
                return;
            const next = new Map();
            for (const row of s.buckets) {
                const r = row;
                if (!r || typeof r.key !== 'string' || r.key === '')
                    continue;
                if (!Array.isArray(r.regrets) || r.regrets.length !== this.arms)
                    continue;
                let ok = true;
                const regs = [];
                for (const v of r.regrets) {
                    if (typeof v !== 'number' || !Number.isFinite(v)) {
                        ok = false;
                        break;
                    }
                    regs.push(v);
                }
                if (!ok)
                    continue;
                if (typeof r.rounds !== 'number' || !Number.isInteger(r.rounds) || r.rounds < 0)
                    continue;
                next.set(r.key, { regrets: regs, rounds: r.rounds });
            }
            this.buckets = next;
        }
        catch { /* 水合绝不抛（运行层铁律） */ }
    }
    /** 归零面（会话边界/测试隔离） */
    reset() {
        this.buckets.clear();
    }
}
