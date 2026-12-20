import { embed, cosine } from '../semanticHash.js';
import { normalizePointerModifiers } from '../pointerModifiers.js';
import { effectiveView, materializeDecay, pruneTransitions, routeOver, SWEEP_INTERVAL_MS, } from '../worldGraph.js';
// ─── 算法形状字面量（出册常数 —— 校准无可行区间，值即设计，非调参旋钮）───
/** 空间量化网格（4×4）：元素签名与动作区域共用同一坐标方言。
 *  校准：包络内 [2..8] 不敏感（测试世界元素间距充足）。 */
const TYPE_QUANTIZE = 4;
/** 屏幕同型认定阈值。校准：包络内不敏感（测试世界屏幕类型非歧义）；
 *  正确取值依赖部署域的布局密度分布 —— 值即「布局方言」的定义。 */
const TYPE_MATCH_SIMILARITY = 0.62;
/** ΝΩ-15：近邻合并阈值（周期维护收拢幕）。高于认定阈值（0.62）一档 ——
 *  只有「本就该是一型、却因渐变被分铸」的碎片才收拢；0.62~0.85 之间是
 *  合理的方言内变体，各自成型。值即碎片治理的口径，非调参旋钮。 */
const TYPE_MERGE_SIMILARITY = 0.85;
/**
 * ΠΑΝ-47（有界化）：碎片收拢幕的触发阈值 —— 共享模型的类型数到达该值即扫
 *（mergeSimilarTypes 收拢 + 容量执法，见 maintainCapacity）。导出供 pipeline
 * 的 run-end 维护接线检查触发条件。64 = 「远超真实部署的屏幕类型学规模、
 * 又足以让碎片在驱逐前先获得收拢机会」的保守带（对拍 knowledgeBase 的
 * MAX_ENTRIES=1000 容量纪律 —— 双器官自此对等）。
 */
export const WORLD_MODEL_MERGE_SWEEP_TYPES = 64;
/**
 * ΠΑΝ-47（有界化）：类型容量上界 —— 收拢后仍溢出 ⇒ 驱逐最弱类型（members
 * 最少 = 证据最少；无逐型时间戳，拒绝伪造 LRU —— members 是「最近被使用」的
 * 诚实代理：在线质心下持续命中的类型 members 单调增长）。256 对屏幕类型学
 * 是宽裕上界；溢出计数（evictedTypes）诚实标注在 stats()/快照 —— 驱逐不是
 * 无声的。
 */
export const WORLD_MODEL_MAX_TYPES = 256;
/** ΠΑΝ-47：typeOf 签名缓存容量（LRU —— run 内场景高度复现，重复扫描是纯浪费） */
const TYPE_CACHE_CAPACITY = 128;
/** Laplace 平滑系数 —— Jeffreys 二项不变先验 α=1/2（唯一有不变性推导的
 *  无信息先验，数值由推导固定）。校准：包络内不敏感（novel 直通通道主导）。 */
const SURPRISE_ALPHA = 0.5;
/**
 * Θ 纪元出册常数：世界模型的证据半衰期（30 天）。
 * D-7 记的是语义级动力学（「保存框点 OK 去哪」）—— 应用更新/UI 改版是
 * 周到月尺度的环境变迁；30 天半衰期让上周的转移证据还值一半权重，上月
 * 的只值四分之一。反射环（actionDynamics，7 天）记的是更脆的像素级
 * 场景，遗忘更快 —— 两级半衰期与两级记忆的语义层级对齐。
 */
const WORLD_HALF_LIFE_MS = 30 * 24 * 3600000;
/** 坐标 → 网格号（越界钳回网格内 —— 执行方言的防御性归一） */
function quantizeCell(v) {
    return Math.min(TYPE_QUANTIZE - 1, Math.max(0, Math.floor(v * TYPE_QUANTIZE)));
}
/** 网格号钳回 [0, TYPE_QUANTIZE-1]（邻格越界时归并回主格侧的边格） */
function clampCellIndex(i) {
    return Math.min(TYPE_QUANTIZE - 1, Math.max(0, i));
}
/**
 * 元素签名分词：名称 + 软量化空间位（'OK@22' —— 名字说什么 + 大致在哪）。
 * ΝΩ-15（WM-2 顺修）：单格硬量化在格线上脆断 —— 元素中心跨过 0.25/0.5/0.75
 * 即突变签名，布局微移被放大成换屏。软方案（top-2 近格 0.7/0.3 的等价降维）：
 * 元素同时入主格与最近邻格，双格等权（集合语义）。跨格线移动时主/邻格恰好
 * 互换 ⇒ 签名集合严格不变；跨格中点才翻一枚 token（部分保留）。
 * 邻格 = 四方向边距最小者，并列取左/上 —— 纯几何，随机流零。
 */
function sceneTokens(scene) {
    const tokens = [];
    for (const patch of scene) {
        for (const el of patch.elements) {
            const cx = el.rect.x + el.rect.width / 2;
            const cy = el.rect.y + el.rect.height / 2;
            const qx = quantizeCell(cx);
            const qy = quantizeCell(cy);
            tokens.push(`${el.name}@${qx}${qy}`);
            const w = 1 / TYPE_QUANTIZE;
            const dl = qx > 0 ? cx - qx * w : Infinity;
            const dr = qx < TYPE_QUANTIZE - 1 ? (qx + 1) * w - cx : Infinity;
            const du = qy > 0 ? cy - qy * w : Infinity;
            const dd = qy < TYPE_QUANTIZE - 1 ? (qy + 1) * w - cy : Infinity;
            const m = Math.min(dl, dr, du, dd);
            let nx = qx;
            let ny = qy;
            if (m === dl)
                nx = qx - 1;
            else if (m === dr)
                nx = qx + 1;
            else if (m === du)
                ny = qy - 1;
            else
                ny = qy + 1;
            tokens.push(`${el.name}@${clampCellIndex(nx)}${clampCellIndex(ny)}`);
        }
    }
    return tokens;
}
/** 非空字符串守卫（域执法的原子件） */
function nonEmptyStr(v) {
    return typeof v === 'string' && v.length > 0;
}
/**
 * Laplace 平滑惊讶（bits）—— 惊讶计价的唯一实现，绝不复制。
 * p = (count+α)/(total+α·(distinct+1))：未见过的目的地仍有残余概率 ——
 * 模型绝不把「我没见过」伪装成「这不可能」。surprise() 方法（单转移报告）
 * 与 surpriseSpectrum()（纪元 Κ 谱聚合）共用本函数：两处口径分毫不得漂移，
 * 改这里即同时改两处 —— 这就是「复用现有内部惊讶计算」的落点。
 */
function smoothedSurpriseBits(total, distinct, count) {
    const p = (count + SURPRISE_ALPHA) / (total + SURPRISE_ALPHA * (distinct + 1));
    return -Math.log2(p);
}
/**
 * ΝΩ-15：稀疏向量线性组合 wa·a + wb·b → 归一化重铸 —— 在线球面 k-means 的
 * 质心算术（吸收：wa=1-α/wb=α；合并：wa=mA/(mA+mB)/wb=mB/(mA+mB)）。
 * 与 embed 同律：权重取整到千分位后从同源重算 norm —— cosine(v,v)===1
 * 精确成立，cosine 语义分毫不动。桶号双指针线性合并（两入参皆有序）。
 */
function blend(a, b, wa, wb) {
    const dims = [];
    let i = 0;
    let j = 0;
    while (i < a.dims.length && j < b.dims.length) {
        const [ba, va] = a.dims[i];
        const [bb, vb] = b.dims[j];
        if (ba === bb) {
            dims.push([ba, wa * va + wb * vb]);
            i++;
            j++;
        }
        else if (ba < bb) {
            dims.push([ba, wa * va]);
            i++;
        }
        else {
            dims.push([bb, wb * vb]);
            j++;
        }
    }
    for (; i < a.dims.length; i++)
        dims.push([a.dims[i][0], wa * a.dims[i][1]]);
    for (; j < b.dims.length; j++)
        dims.push([b.dims[j][0], wb * b.dims[j][1]]);
    let sq = 0;
    for (const d of dims) {
        d[1] = Math.round(d[1] * 1000) / 1000;
        sq += d[1] * d[1];
    }
    return { dims, norm: Math.sqrt(sq) };
}
/**
 * 转移动作键：动作在动力学里的身份。
 * 指针动作 ⇒ kind + 量化区域（'click_mouse@22' —— 点哪一片，不记精确像素：
 * 精确坐标是噪声，区域是信号）；无坐标动作 ⇒ kind 本身。
 * 与屏幕签名共用 TYPE_QUANTIZE 网格 —— 「在什么样的屏上点哪个区」是同一门方言。
 */
export function transitionActionKey(action) {
    const args = (action?.args ?? {});
    if (typeof args.x === 'number' && typeof args.y === 'number' &&
        Number.isFinite(args.x) && Number.isFinite(args.y)) {
        const qx = Math.min(TYPE_QUANTIZE - 1, Math.max(0, Math.floor(Math.min(1, Math.max(0, args.x)) * TYPE_QUANTIZE)));
        const qy = Math.min(TYPE_QUANTIZE - 1, Math.max(0, Math.floor(Math.min(1, Math.max(0, args.y)) * TYPE_QUANTIZE)));
        const clickIdentity = args.click_count === 2 ? ':click_count=2' : '';
        const normalized = normalizePointerModifiers(args.modifiers);
        const modifierIdentity = normalized.ok && normalized.modifiers && normalized.modifiers.length > 0
            ? `:mods=${normalized.modifiers.join('+')}`
            : '';
        return `${String(action.kind)}@${qx}${qy}${clickIdentity}${modifierIdentity}`;
    }
    return String(action?.kind ?? 'unknown');
}
/**
 * 内存世界模型（预测编码纪元第一器官）。
 * 零持久化（与 InMemoryKnowledgeBase 同律 —— 落盘是留白）；GC 即归零。
 */
export class InMemoryWorldModel {
    /**
     * 屏幕类型注册表。tokens = 铸造时刻签名（谱系记录）；vec = 在线质心
     * （ΝΩ-15：typeOf 命中即吸收，随布局渐变漂移 —— 不再是 tokens 的派生
     * 缓存；快照双写，旧档无 vec 时由 tokens 重铸）。vec 只整体替换、绝不
     * 原地修改 —— fork 浅层共享稀疏向量的安全性前提。
     */
    types = new Map();
    /** 转移统计表（`${fromType}|${actionKey}` → 下一类型分布 + 成功率 + 时钟）。
     *  Θ 纪元：行携带 lastSeen（最后一次吃到新鲜证据的时刻），读写一律以
     *  有效视图（衰减后）定价 —— 世界模型对外的主张以「现在」计，不以
     *  「记账那一刻」计。 */
    transitions = new Map();
    typeCounter = 0;
    /** Θ 纪元：回收扫描的节流锚（摊销 —— 每次观察全表扫是浪费） */
    lastSweepAt = 0;
    /**
     * ΝΩ-15：碎片治理 alias 表（旧 id → 幸存 id，传递链）。typeOf 产出恒为
     * 幸存 id；observe/predict/surprise 的一切入参 id 先过本表（透明改写）——
     * 外部持有者（挂账转移、预言缓存）对合并无感。
     */
    aliases = new Map();
    /**
     * ΠΑΝ-47：typeOf 签名的 embed 备忘缓存（LRU，键 = 签名 tokens join，
     *  值 = 签名向量）。run 内场景高度复现（重试轮尤甚）—— 全签名重复 embed
     *  是纯浪费（C1-8 H6）。**只缓存 embed，不缓存扫描判决**：argmax 扫描
     *  逐次照跑 —— 在线质心语义下多类型并存时最近邻可能翻转（ΝΩ-15 渐变剧本
     *  正依赖 argmax 吸收驱动双质心相向漂移），缓存判决会钉死首winner、
     *  改变聚类动力学（严格等价论证：embed 是确定性纯函数 ⇒ 备忘零语义漂移；
     *  扫描成本由容量上界 WORLD_MODEL_MAX_TYPES 钳死 —— 有界化本身就是扫描的
     *  缓存）。无需失效：值只依赖输入签名，与 types/aliases 状态无关。
     */
    sigEmbedCache = new Map();
    /** ΠΑΝ-47：容量驱逐累计数（诚实标注面 —— stats()/快照可观测，驱逐绝不无声） */
    evictedTypes = 0;
    // ── O 纪元（#20）：run 级快照 —— 并发 run 隔离 ──
    /** fork 出的实例才记账（根实例 journaling=false —— 根永不 merge 自己） */
    journaling = false;
    /** 重放日志：merge 时按序重放到父（mint/member/observe 三类原子操作）。
     *  ΝΩ-15：member 携带被吸收的 tokens —— 质心漂移随重放等价再现（fork 内
     *  发生的一切学习，merge 后与串行执行同果）。 */
    ops = [];
    /**
     * O 纪元（#20）：run 级快照。并发 run 共享同一模型时，typeOf 的中途定型
     * （会员计数/新类型铸造）会互相污染（J 纪元只隔离了 pendingTransition）。
     * fork = 全量拷贝 + 记账模式：run 内一切读写落 fork，run 终 merge 重放回父。
     * 拷贝是浅层共享不可变数据（tokens 永不修改；vec 只整体替换绝不原地改 ——
     * ΝΩ-15 质心漂移的写律）+ 复制可变壳（entries/next/aliases Map）。
     */
    fork() {
        const child = new InMemoryWorldModel();
        for (const [id, t] of this.types) {
            child.types.set(id, { tokens: t.tokens, vec: t.vec, members: t.members });
        }
        for (const [key, tr] of this.transitions) {
            child.transitions.set(key, { total: tr.total, success: tr.success, next: new Map(tr.next), lastSeen: tr.lastSeen });
        }
        for (const [from, into] of this.aliases)
            child.aliases.set(from, into);
        child.typeCounter = this.typeCounter;
        child.evictedTypes = this.evictedTypes; // ΠΑΝ-47：历史计数随快照继承（fork 不维护，只记账）
        child.journaling = true;
        return child;
    }
    /**
     * O 纪元（#20）：fork 的操作日志重放回本模型（run 终点调用）。
     * 并发 fork 各自铸造的同号类型（screen-N）在此重铸为父计数器的新 id ——
     * 重放是确定性的（日志序 = 发生序），合并结果与串行执行等价。
     * 幂等：收账即关账（child 的 ops 清空 + journaling 关闭）—— 重复 merge
     * 被守卫拦下成为 no-op（检查点前置合并 + finally 双保险的执法前提）。
     *
     * ΝΩ-15 与维护合并的次序语义（确定性，两种次序皆合法）：
     *   · 维护（mergeSimilarTypes）在重放之先：重放按父侧 alias 改写 ——
     *     已收拢的类型绝不因并发重放复活。铸造 op 撞上别名号时：内容与幸存者
     *     当前质心 ≥ TYPE_MATCH_SIMILARITY ⇒ 降级为幸存者的会员吸收（同型
     *     异号归一）；不相似 ⇒ 重铸新号（无关内容不得污染幸存者向量，别名
     *     占用的 id 亦不得复活为类型）。member/observe 一律先过 alias。
     *   · 维护在重放之后：重放按普通语义落地，下一轮维护按当刻余弦收拢
     *     （碎片最多多活一幕 —— 收拢是周期幕，不是即时反射）。
     */
    merge(child) {
        if (!child.journaling || child === this)
            return; // 只收 fork 的账
        const rewrite = new Map();
        const rw = (id) => rewrite.get(id) ?? id;
        for (const op of child.ops) {
            if (op.k === 'mint') {
                const canonical = this.resolveTypeId(op.id); // 父侧维护可能已收拢此号
                if (canonical !== op.id) {
                    const survivor = this.types.get(canonical);
                    if (survivor && cosine(embed(op.tokens.join(' ')), survivor.vec) >= TYPE_MATCH_SIMILARITY) {
                        // 同型异号：铸造降级为幸存者的会员吸收 —— 碎片不复活
                        survivor.members += 1;
                        survivor.vec = blend(survivor.vec, embed(op.tokens.join(' ')), 1 - 1 / survivor.members, 1 / survivor.members);
                        rewrite.set(op.id, canonical);
                        continue;
                    }
                    // 无关内容撞别名号：重铸新号（同并发同号律 —— 各铸各的，绝不复用别名 id）
                    this.typeCounter += 1;
                    const nid = `screen-${this.typeCounter}`;
                    rewrite.set(op.id, nid);
                    this.types.set(nid, { tokens: op.tokens, vec: embed(op.tokens.join(' ')), members: 1 });
                    continue;
                }
                if (this.types.has(op.id)) {
                    // 并发兄弟 fork 已用同号：重铸新 id（父计数器单调递增）
                    this.typeCounter += 1;
                    const nid = `screen-${this.typeCounter}`;
                    rewrite.set(op.id, nid);
                    this.types.set(nid, { tokens: op.tokens, vec: embed(op.tokens.join(' ')), members: 1 });
                }
                else {
                    rewrite.set(op.id, op.id);
                    this.types.set(op.id, { tokens: op.tokens, vec: embed(op.tokens.join(' ')), members: 1 });
                    // 计数器同步到所采 id 的序号（fork 的 id 可能领先父计数器 ——
                    // 不同步则后续重铸撞号覆写：screen-3 之后再铸仍是 screen-3）
                    const seq = Number.parseInt(op.id.slice('screen-'.length), 10);
                    if (Number.isFinite(seq) && seq > this.typeCounter)
                        this.typeCounter = seq;
                }
            }
            else if (op.k === 'member') {
                const t = this.types.get(this.resolveTypeId(rw(op.id)));
                if (t) {
                    t.members += 1;
                    // 质心漂移重放：与 fork 内发生的吸收同律（在线均值，串行等价）
                    t.vec = blend(t.vec, embed(op.tokens.join(' ')), 1 - 1 / t.members, 1 / t.members);
                }
            }
            else {
                // 复用入账（含校验）；id 先并发重写、再过父侧 alias（最新收拢状态）
                this.observe(rw(this.resolveTypeId(op.from)), op.action, rw(this.resolveTypeId(op.to)), op.success);
            }
        }
        // 收账即关账（幂等执法）：ops 清空 + journaling 关闭 —— 二次 merge 被顶部
        // !child.journaling 守卫拦下（run-end 检查点前置合并后，finally 的双保险
        // merge 是 no-op —— 同一笔账至多收一次，绝不双记）
        child.ops = [];
        child.journaling = false;
    }
    /** alias 传递链解析（查询侧压缩：旧→新逐跳到无记录止）。环防御 = 跳数
     *  上界取表长（水合预检拒环，此为纵深）；绝不 throw。 */
    resolveTypeId(id) {
        let cur = id;
        for (let hops = 0; hops < this.aliases.size; hops++) {
            const next = this.aliases.get(cur);
            if (next === undefined)
                return cur;
            cur = next;
        }
        return cur;
    }
    typeOf(scene) {
        if (!Array.isArray(scene))
            return null;
        const tokens = sceneTokens(scene);
        if (tokens.length === 0)
            return null; // 看不见 ≠ 真空屏（fault 补丁零元素同律）
        // ΠΑΝ-47：embed 备忘缓存（确定性纯函数 ⇒ 命中零语义漂移；LRU 新鲜度刷新）
        const sig = tokens.join(' ');
        let vec = this.sigEmbedCache.get(sig);
        if (vec !== undefined) {
            this.sigEmbedCache.delete(sig);
            this.sigEmbedCache.set(sig, vec);
        }
        else {
            vec = embed(sig);
            this.sigEmbedCache.set(sig, vec);
            if (this.sigEmbedCache.size > TYPE_CACHE_CAPACITY) {
                const oldest = this.sigEmbedCache.keys().next().value;
                if (oldest !== undefined)
                    this.sigEmbedCache.delete(oldest);
            }
        }
        // argmax 扫描逐次照跑（见 sigEmbedCache 字段注记的严格等价论证）
        let bestId = null;
        let bestSim = 0;
        for (const [id, t] of this.types) {
            const sim = cosine(vec, t.vec);
            if (sim > bestSim) {
                bestSim = sim;
                bestId = id;
            }
        }
        if (bestId !== null && bestSim >= TYPE_MATCH_SIMILARITY) {
            const t = this.types.get(bestId);
            t.members += 1; // 指认即注册（会员计数 = 观察次数）
            // ΝΩ-15：在线质心 —— α=1/members 增量吸收当前签名（运行均值）：质心
            // 随布局渐变漂移，不再冻结于铸造时刻（旧疾：漂移累积 ⇒ 相似度跌破
            // 0.62 ⇒ 铸新类型 ⇒ 转移表碎片化）。同屏重复命中由 members 加权天然
            // 阻尼（计数越大步长越小 —— 定型类型趋稳，防抖无需额外状态）。
            t.vec = blend(t.vec, vec, 1 - 1 / t.members, 1 / t.members);
            if (this.journaling)
                this.ops.push({ k: 'member', id: bestId, tokens });
            return bestId;
        }
        // 铸造新类型：增量聚类（贪心首遇 + 在线质心 + 周期近邻合并 ——
        // ΝΩ-15 碎片化治理三件套；分裂仍留白）
        this.typeCounter += 1;
        const id = `screen-${this.typeCounter}`;
        this.types.set(id, { tokens, vec, members: 1 });
        if (this.journaling)
            this.ops.push({ k: 'mint', id, tokens });
        // ΠΑΝ-47（根实例的内联容量执法）：非 journaling 的直接消费者（pipeline
        // 走 fork+run-end 维护，不至此路径；测试/工具直调 typeOf 的用户在此执法）。
        // fork 内不驱逐 —— 驱逐不进 journal，重放等价性优先（run-end 维护兜底）。
        if (!this.journaling && this.types.size > WORLD_MODEL_MAX_TYPES)
            this.maintainCapacity();
        return id;
    }
    /**
     * ΝΩ-15：近邻合并（cosine ≥ TYPE_MERGE_SIMILARITY）—— 碎片化治理的收拢
     * 器官。ΠΑΝ-47 起接线：维护入口 = maintainCapacity（pipeline run-end 在
     * 类型数 ≥ WORLD_MODEL_MERGE_SWEEP_TYPES 时调用；typeOf 铸造路径的根实例
     * 内联容量执法亦经它）—— 不再是零调用的孤儿器官。
     * 确定性贪心（单轮）：类型按 members 降序、id 字典升序遍历 —— 每型要么
     * 成为幸存者，要么并入已幸存集合中与其最相似且 ≥ 阈值者（证据多者为
     * 身份之锚）。并入动作：
     *   · members 相加；质心 = 双方 members 加权均值（重铸归一）；
     *   · 转移表重铸：from/next 全过 alias，同 actionKey 的 next 分布计数
     *     求和（sum(next)==total 记账不变量在 re-bucket 下自动保序）；
     *   · alias 留档（含既有链的展平改写），查询侧透明。
     * 运行层铁律：纯算术，永不 throw；返回收拢清单（空 = 无可合并对）。
     */
    mergeSimilarTypes() {
        const order = [...this.types.entries()]
            .sort((a, b) => (b[1].members - a[1].members) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        const survivors = [];
        const localAlias = new Map();
        for (const [id, t] of order) {
            let bestId = null;
            let bestSim = 0;
            for (const sid of survivors) {
                const sim = cosine(t.vec, this.types.get(sid).vec);
                if (sim > bestSim) {
                    bestSim = sim;
                    bestId = sid;
                }
            }
            if (bestId !== null && bestSim >= TYPE_MERGE_SIMILARITY) {
                const s = this.types.get(bestId);
                const total = s.members + t.members;
                s.vec = blend(s.vec, t.vec, s.members / total, t.members / total);
                s.members = total;
                this.types.delete(id);
                localAlias.set(id, bestId);
            }
            else {
                survivors.push(id);
            }
        }
        if (localAlias.size === 0)
            return { merged: [] };
        // 既有链展平：C→B 已在档而 B 新并入 A ⇒ C→A（localAlias 内部无链 —— 幸存者永不并入他人）
        for (const [from, into] of this.aliases) {
            const deeper = localAlias.get(into);
            if (deeper !== undefined)
                this.aliases.set(from, deeper);
        }
        for (const [from, into] of localAlias)
            this.aliases.set(from, into);
        // 转移表重铸：键拆分用首个 '|'（from 不含 '|'，action 可能含 —— 精确还原）
        // 融合注（Θ-1 × ΝΩ-15）：重铸行携带 lastSeen —— 合并取诸行最新时刻
        //（最后吃到新鲜证据的时刻），遗忘动力学在收拢后仍按有效视图定价。
        const reborn = new Map();
        for (const [key, tr] of this.transitions) {
            const bar = key.indexOf('|');
            const from = this.resolveTypeId(bar === -1 ? key : key.slice(0, bar));
            const action = bar === -1 ? '' : key.slice(bar + 1);
            const nk = `${from}|${action}`;
            let st = reborn.get(nk);
            if (!st) {
                st = { total: 0, success: 0, next: new Map(), lastSeen: tr.lastSeen };
                reborn.set(nk, st);
            }
            st.lastSeen = Math.max(st.lastSeen, tr.lastSeen);
            st.total += tr.total;
            st.success += tr.success;
            for (const [to, n] of tr.next) {
                const cto = this.resolveTypeId(to);
                st.next.set(cto, (st.next.get(cto) ?? 0) + n);
            }
        }
        this.transitions = reborn;
        return { merged: [...localAlias.entries()].map(([from, into]) => ({ from, into })) };
    }
    /**
     * ΠΑΝ-47（有界化维护幕）：碎片收拢（mergeSimilarTypes）→ 容量执法（收拢后
     * 仍 > WORLD_MODEL_MAX_TYPES ⇒ 逐出最弱类型直到合规）。接线点：
     *   · pipeline run-end（fork 重放回共享模型后、落盘前，类型数 ≥
     *     WORLD_MODEL_MERGE_SWEEP_TYPES 触发）—— 生产主路径；
     *   · typeOf 铸造路径的根实例内联执法（直调用户）。
     * journaling fork 上拒绝执行（收拢/驱逐不进 ops 日志 —— 重放等价性优先；
     * fork 的膨胀由 run-end 维护兜底，上界 = MAX_ROUNDS 的铸造数）。永不 throw。
     * 返回收拢与驱逐清单（诚实标注面 —— 调用方入链/入账）。
     */
    maintainCapacity() {
        if (this.journaling)
            return { merged: [], evicted: [] };
        const merged = this.mergeSimilarTypes().merged;
        const evicted = [];
        while (this.types.size > WORLD_MODEL_MAX_TYPES) {
            const gone = this.evictWeakestType();
            if (gone === null)
                break; // 空模型防御（不可达 —— size > 上界 ⇒ 非空）
            evicted.push(gone);
        }
        return { merged, evicted };
    }
    /**
     * ΠΑΝ-47：驱逐最弱类型（members 最少 = 证据最少；并列取 id 字典序最小 ——
     * 确定性）。无逐型时间戳，拒绝伪造 LRU —— members 在线质心语义下是「被
     * 使用程度」的诚实代理（持续命中的类型 members 单调增长）。连带修复：
     *   · 别名链清理：指向被逐类型的别名（含经它中转的死链）整体解除 ——
     *     resolveTypeId 绝不把调用方引向幽灵；
     *   · 转移表重铸：from 悬空的行随型死亡；next 中的幽灵计数移除且
     *     total 随降（sum(next)==total 记账不变量保序）；success 取
     *     min(success, 新 total) —— 目的地证据消失时分母收缩，分子不许虚构
     *     超越幸存分母（快照域执法 success ≤ total 的必要修复，诚实截断）。
     * 驱逐计数 evictedTypes +1（stats()/快照可观测 —— 溢出从不无声）。
     */
    evictWeakestType() {
        if (this.types.size === 0)
            return null;
        let weakest = null;
        let weakestMembers = Number.POSITIVE_INFINITY;
        for (const [id, t] of this.types) {
            if (t.members < weakestMembers ||
                (t.members === weakestMembers && weakest !== null && id < weakest)) {
                weakest = id;
                weakestMembers = t.members;
            }
        }
        if (weakest === null)
            return null;
        this.types.delete(weakest);
        // 别名链清理（两遍：直接指向者 → 经死链中转者）
        for (const [from, into] of [...this.aliases]) {
            if (into === weakest)
                this.aliases.delete(from);
        }
        for (const from of [...this.aliases.keys()]) {
            if (!this.types.has(this.resolveTypeId(from)))
                this.aliases.delete(from);
        }
        // 转移表重铸（悬空引用 + 记账不变量修复；lastSeen 取合并诸行最新 —— Θ-1 融合）
        const reborn = new Map();
        for (const [key, tr] of this.transitions) {
            const bar = key.indexOf('|');
            const from = this.resolveTypeId(bar === -1 ? key : key.slice(0, bar));
            if (!this.types.has(from))
                continue; // 该型的动力学证据随型死亡
            const action = bar === -1 ? '' : key.slice(bar + 1);
            const nk = `${from}|${action}`;
            let st = reborn.get(nk);
            if (!st) {
                st = { total: 0, success: 0, next: new Map(), lastSeen: tr.lastSeen };
                reborn.set(nk, st);
            }
            st.lastSeen = Math.max(st.lastSeen, tr.lastSeen);
            for (const [to, n] of tr.next) {
                const cto = this.resolveTypeId(to);
                if (!this.types.has(cto))
                    continue; // 目的地被逐 —— 计数随证据消失
                st.next.set(cto, (st.next.get(cto) ?? 0) + n);
                st.total += n;
            }
            st.success += Math.min(tr.success, tr.total); // 逐入参行内截断（分母未定时先按原分母）
        }
        for (const [nk, st] of reborn) {
            if (st.next.size === 0) {
                reborn.delete(nk);
                continue;
            } // 无目的地证据 ⇒ 行死亡
            st.success = Math.min(st.success, st.total); // 诚实截断：分子 ≤ 幸存分母
        }
        this.transitions = reborn;
        this.evictedTypes += 1;
        return weakest;
    }
    observe(fromTypeId, actionKey, toTypeId, success, now = Date.now()) {
        if (!nonEmptyStr(fromTypeId) || !nonEmptyStr(actionKey) || !nonEmptyStr(toTypeId)) {
            return {
                ok: false,
                error: { field: 'transition', reason: 'fromTypeId, actionKey, toTypeId must be non-empty strings' },
            };
        }
        if (typeof success !== 'boolean') {
            return { ok: false, error: { field: 'success', reason: `success must be boolean, got "${success}"` } };
        }
        // ΝΩ-15：alias 透明改写（旧 id ⇒ 幸存 id）；日志记原始 id —— 重放时按
        // 父侧最新 alias 再解析（父的收拢可能晚于 fork 的观察）。
        const from = this.resolveTypeId(fromTypeId);
        const to = this.resolveTypeId(toTypeId);
        const key = `${from}|${actionKey}`;
        let stats = this.transitions.get(key);
        if (!stats) {
            stats = { total: 0, success: 0, next: new Map(), lastSeen: now };
            this.transitions.set(key, stats);
        }
        // Θ 纪元（遗忘动力学）：吃进新鲜证据前先把旧行折旧到当下（比例缩放
        // 保住 sum(next)===total 与 success≤total 的记账不变量）
        materializeDecay(stats, now, WORLD_HALF_LIFE_MS);
        stats.total += 1;
        if (success)
            stats.success += 1;
        stats.next.set(to, (stats.next.get(to) ?? 0) + 1);
        // Θ 纪元（死证据回收）：有效证据跌破回收线的行整行遗忘。fork（journaling）
        // 不遗忘 —— 证据主权在父：run 内快照保持完整账目，merge 重放经父的
        // observe 在父的时钟上统一回收。
        if (!this.journaling && now - this.lastSweepAt >= SWEEP_INTERVAL_MS) {
            this.lastSweepAt = now;
            pruneTransitions(this.transitions, now, WORLD_HALF_LIFE_MS);
        }
        if (this.journaling)
            this.ops.push({ k: 'observe', from: fromTypeId, action: actionKey, to: toTypeId, success });
        return { ok: true, value: undefined };
    }
    predict(fromTypeId, actionKey, now = Date.now()) {
        if (!nonEmptyStr(fromTypeId) || !nonEmptyStr(actionKey)) {
            return {
                ok: false,
                error: { field: 'transition', reason: 'fromTypeId and actionKey must be non-empty strings' },
            };
        }
        const stats = this.transitions.get(`${this.resolveTypeId(fromTypeId)}|${actionKey}`); // ΝΩ-15：alias 透明
        if (!stats)
            return { ok: true, value: null }; // 诚实的无知：无证据 ⇒ 无预测
        // Θ 纪元：有效视图定价 —— 三周前的证据今天只值折旧后的权重
        const eff = effectiveView(stats, now, WORLD_HALF_LIFE_MS);
        const nextTypes = [...eff.next.entries()]
            .map(([typeId, n]) => ({ typeId, prob: Math.round((n / eff.total) * 1000) / 1000 }))
            .sort((a, b) => b.prob - a.prob);
        // Q 纪元（Q-4）：Dirichlet(1) 平滑预测熵 + 后验集中度（契约字段，纯派生）
        const K = eff.next.size + 1; // 已见目的地 + 一个未见漏斗
        const denom = eff.total + K;
        let entropy = 0;
        for (const n of eff.next.values()) {
            const p = (n + 1) / denom;
            entropy -= p * Math.log2(p);
        }
        entropy -= (1 / denom) * Math.log2(1 / denom); // 未见漏斗的熵贡献
        return {
            ok: true,
            value: {
                nextTypes,
                successProb: Math.round((eff.success / eff.total) * 1000) / 1000,
                evidence: Math.round(eff.total * 1000) / 1000,
                entropyBits: Math.round(entropy * 1000) / 1000,
                posteriorConcentration: Math.round((eff.total / (eff.total + 2)) * 1000) / 1000,
            },
        };
    }
    surprise(fromTypeId, actionKey, actualTypeId, now = Date.now()) {
        if (!nonEmptyStr(fromTypeId) || !nonEmptyStr(actionKey) || !nonEmptyStr(actualTypeId)) {
            return {
                ok: false,
                error: { field: 'transition', reason: 'fromTypeId, actionKey, actualTypeId must be non-empty strings' },
            };
        }
        const stats = this.transitions.get(`${this.resolveTypeId(fromTypeId)}|${actionKey}`); // ΝΩ-15：alias 透明
        if (!stats)
            return { ok: true, value: { bits: 0, novel: true, evidence: 0 } };
        const eff = effectiveView(stats, now, WORLD_HALF_LIFE_MS);
        const count = eff.next.get(this.resolveTypeId(actualTypeId)) ?? 0; // ΝΩ-15：alias 透明
        // Laplace 平滑（唯一实现见 smoothedSurpriseBits，与纪元 Κ 谱聚合同源）；
        // Θ 纪元：count/total/规模皆以有效视图（衰减后）定价 ——
        // 模型绝不把「我没见过」伪装成「这不可能」
        return {
            ok: true,
            value: {
                bits: Math.round(smoothedSurpriseBits(eff.total, eff.next.size, count) * 1000) / 1000,
                novel: count === 0,
                evidence: Math.round(eff.total * 1000) / 1000,
            },
        };
    }
    /**
     * Θ 纪元（路线规划）：从 A 型屏到 B 型屏的已知最佳动作序列。
     * Dijkstra 比特最短路（边权 = −log₂ Jeffreys 平滑成功率）；路线代价与
     * surprise 同一货币（bits）。from===to ⇒ 空步路线；无证据连通 ⇒ null
     * （诚实的无知）。多步前瞻：海马体认知地图的「哪条路通哪里」问句。
     */
    route(fromTypeId, toTypeId, now = Date.now()) {
        if (!nonEmptyStr(fromTypeId) || !nonEmptyStr(toTypeId)) {
            return {
                ok: false,
                error: { field: 'transition', reason: 'fromTypeId and toTypeId must be non-empty strings' },
            };
        }
        return { ok: true, value: routeOver(this.transitions, fromTypeId, toTypeId, now, WORLD_HALF_LIFE_MS) };
    }
    /** 库存快照（可观测面：类型学规模 + 动力学覆盖；Θ：证据以有效值计；
     *  ΠΑΝ-47：溢出驱逐累计诚实标注） */
    stats(now = Date.now()) {
        let observations = 0;
        for (const t of this.transitions.values())
            observations += effectiveView(t, now, WORLD_HALF_LIFE_MS).total;
        return {
            types: this.types.size,
            transitions: this.transitions.size,
            observations: Math.round(observations * 1000) / 1000,
            evictedTypes: this.evictedTypes,
        };
    }
    /**
     * 持久化快照：完整签名 tokens（类型学的序列化真相）+ 转移统计 + 计数器。
     * Θ 纪元：version 2 —— 转移行携带 lastSeen 时钟与（可能衰减过的）小数
     * 计数；v1 快照仍可水合（无时钟 ⇒ 视为「水合时刻刚见过」的新鲜证据，
     * 旧纪元语义原样延续）。
     * ΝΩ-15：质心 vec 漂移后不再可由 tokens 重铸 —— 双写入档（在线均值是
     * 吸收历史的积分，丢失即遗忘）；alias 表随档（旧档无此字段 ⇒ 空表）。
     * 未漂移模型的 vec 与 tokens 重铸值同构 —— 新旧档水合语义统一。
     */
    exportSnapshot() {
        return {
            version: 2,
            types: [...this.types.entries()].map(([id, t]) => ({
                id, tokens: t.tokens, members: t.members, vec: { dims: t.vec.dims, norm: t.vec.norm },
            })),
            transitions: [...this.transitions.entries()].map(([key, t]) => {
                const [from, action] = key.split('|');
                return { from, action, total: t.total, success: t.success, next: [...t.next.entries()], lastSeen: t.lastSeen };
            }),
            typeCounter: this.typeCounter,
            aliases: [...this.aliases.entries()],
            evictedTypes: this.evictedTypes,
        };
    }
    /** 快照水合（异常诚实）：先验后写，任一非法 ⇒ 整体拒绝绝不半水合。
     *  Θ 纪元：v1/v2 双代受审 —— v1 无时钟（水合时刻即重生时刻，证据全新鲜）；
     *  v2 的计数可为衰减小数（容差 1e-6·max(1,total) —— 比例缩放保持的
     *  记账不变量只到浮点精度，逐位相等是非分之想）。 */
    restoreSnapshot(snap) {
        const bad = (field, reason) => ({ ok: false, error: { field, reason } });
        if (!snap || typeof snap !== 'object')
            return bad('snapshot', 'snapshot must be an object');
        const s = snap;
        const isV1 = s.version === 1;
        if (!isV1 && s.version !== 2) {
            return bad('snapshot.version', `unsupported version ${JSON.stringify(s.version)}`);
        }
        if (!Array.isArray(s.types) || !Array.isArray(s.transitions)) {
            return bad('snapshot', 'types and transitions must be arrays');
        }
        const typeIds = new Set();
        let maxSeq = 0; // types 里 screen-N 序号的最大值（计数器同步用，见水合尾部）
        const vecs = []; // ΝΩ-15：漂移质心（与 types 等长对齐；缺省 ⇒ 由 tokens 重铸）
        for (const t of s.types) {
            const ty = t;
            if (!ty || typeof ty.id !== 'string' || !ty.id || typeIds.has(ty.id)) {
                return bad('snapshot.types', `type id must be unique non-empty string, got ${JSON.stringify(ty?.id)}`);
            }
            typeIds.add(ty.id);
            const seq = /^screen-(\d+)$/.exec(ty.id)?.[1];
            if (seq !== undefined)
                maxSeq = Math.max(maxSeq, Number.parseInt(seq, 10));
            if (!Array.isArray(ty.tokens) || ty.tokens.length === 0 || !ty.tokens.every((x) => typeof x === 'string')) {
                return bad('snapshot.types', `type "${ty.id}" tokens must be non-empty string array`);
            }
            if (typeof ty.members !== 'number' || ty.members < 1) {
                return bad('snapshot.types', `type "${ty.id}" members must be number >= 1`);
            }
            // ΝΩ-15：质心 vec 预检（向后兼容：旧档无字段 ⇒ undefined ⇒ tokens 重铸）。
            // 桶号严格递增是 cosine 双指针合并的格式前提（embed/blend 同律）——
            // 乱序/重复桶 = 损档，静默错算不如整体拒绝。
            if (ty.vec === undefined) {
                vecs.push(undefined);
            }
            else {
                if (!ty.vec || typeof ty.vec !== 'object') {
                    return bad('snapshot.types', `type "${ty.id}" vec must be an object`);
                }
                const vo = ty.vec;
                if (!Array.isArray(vo.dims) || typeof vo.norm !== 'number' || !Number.isFinite(vo.norm) || vo.norm < 0) {
                    return bad('snapshot.types', `type "${ty.id}" vec must have dims array and finite norm >= 0`);
                }
                let prevBucket = Number.NEGATIVE_INFINITY;
                const dims = [];
                for (const d of vo.dims) {
                    if (!Array.isArray(d) || d.length !== 2 || typeof d[0] !== 'number' || !Number.isFinite(d[0]) ||
                        typeof d[1] !== 'number' || !Number.isFinite(d[1])) {
                        return bad('snapshot.types', `type "${ty.id}" vec.dims must be [finite number, finite number] pairs`);
                    }
                    if (d[0] <= prevBucket) {
                        return bad('snapshot.types', `type "${ty.id}" vec.dims buckets must be strictly ascending`);
                    }
                    prevBucket = d[0];
                    dims.push([d[0], d[1]]);
                }
                vecs.push({ dims, norm: vo.norm });
            }
        }
        // ΝΩ-15：alias 表预检（向后兼容：旧档无字段 ⇒ 空表）。source 不得是活类型
        // （被并走的 id 已出册）、不得自指、不得重复；每条链沿表走到终点必须是
        // 活类型 —— 环与悬空 = 损档，整体拒绝。
        const aliasPairs = [];
        if (s.aliases !== undefined) {
            if (!Array.isArray(s.aliases)) {
                return bad('snapshot.aliases', 'aliases must be an array of [old, into] pairs');
            }
            const seenSrc = new Set();
            for (const p of s.aliases) {
                if (!Array.isArray(p) || p.length !== 2 || !nonEmptyStr(p[0]) || !nonEmptyStr(p[1])) {
                    return bad('snapshot.aliases', 'aliases must be [non-empty string, non-empty string] pairs');
                }
                if (seenSrc.has(p[0]))
                    return bad('snapshot.aliases', `duplicate alias source "${p[0]}"`);
                seenSrc.add(p[0]);
                if (p[0] === p[1])
                    return bad('snapshot.aliases', `alias source "${p[0]}" points to itself`);
                if (typeIds.has(p[0]))
                    return bad('snapshot.aliases', `alias source "${p[0]}" must not be a live type`);
                aliasPairs.push([p[0], p[1]]);
            }
            const chain = new Map(aliasPairs);
            for (const [src] of aliasPairs) {
                let cur = src;
                let hops = 0;
                while (chain.has(cur)) {
                    cur = chain.get(cur);
                    hops += 1;
                    if (hops > aliasPairs.length) {
                        return bad('snapshot.aliases', `alias chain from "${src}" is cyclic`);
                    }
                }
                if (!typeIds.has(cur)) {
                    return bad('snapshot.aliases', `alias chain from "${src}" dangles: "${cur}" not in snapshot.types`);
                }
            }
        }
        const now = Date.now();
        const tol = (v) => 1e-6 * Math.max(1, v); // v2 浮点容差；v1 仍逐位严审
        for (const t of s.transitions) {
            const tr = t;
            if (!tr || typeof tr.from !== 'string' || typeof tr.action !== 'string' || !tr.from || !tr.action) {
                return bad('snapshot.transitions', 'from/action must be non-empty strings');
            }
            if (!isV1 && (typeof tr.lastSeen !== 'number' || !Number.isFinite(tr.lastSeen) || tr.lastSeen < 0)) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" lastSeen must be finite number >= 0`);
            }
            if (typeof tr.total !== 'number' || !Number.isFinite(tr.total)) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" has invalid total/success counts`);
            }
            const minTotal = isV1 ? 1 : PRUNE_FLOOR_SNAPSHOT;
            if (tr.total < minTotal || typeof tr.success !== 'number' ||
                tr.success < 0 || tr.success > tr.total + tol(tr.total)) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" has invalid total/success counts`);
            }
            if (!Array.isArray(tr.next) || !tr.next.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' &&
                typeof p[1] === 'number' && Number.isFinite(p[1]))) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" next must be [string, number] pairs`);
            }
            // O 纪元（#21 残差根除）：悬空引用不入库 —— from 与 next 的 typeId 必须
            // 指向 types 中真实存在的类型；否则 predict/surprise 将对幽灵类型给出
            // 假概率。附带两重记账不变量：next 键不重复（数组转 Map 会静默去重吞
            // 计数）、sum(next) === total（observe 每次必记 next —— 破缺即篡改/损坏）。
            if (!typeIds.has(tr.from)) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" dangles: from type not in snapshot.types`);
            }
            const seenNext = new Set();
            let nextSum = 0;
            for (const p of tr.next) {
                if (!typeIds.has(p[0])) {
                    return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" dangles: next type "${p[0]}" not in snapshot.types`);
                }
                if (seenNext.has(p[0])) {
                    return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" has duplicate next key "${p[0]}"`);
                }
                seenNext.add(p[0]);
                nextSum += p[1];
            }
            if (Math.abs(nextSum - tr.total) > tol(tr.total)) {
                return bad('snapshot.transitions', `transition "${tr.from}|${tr.action}" bookkeeping broken: sum(next)=${nextSum} != total=${tr.total}`);
            }
        }
        // 换脑：预检全过后整批入账，质心优先档值、缺省由 tokens 重铸
        this.types.clear();
        this.transitions.clear();
        this.aliases.clear();
        for (const [from, into] of aliasPairs)
            this.aliases.set(from, into);
        for (let i = 0; i < s.types.length; i++) {
            const ty = s.types[i];
            this.types.set(ty.id, { tokens: ty.tokens, vec: vecs[i] ?? embed(ty.tokens.join(' ')), members: ty.members });
        }
        for (const t of s.transitions) {
            const tr = t;
            const next = new Map(tr.next);
            // v1 无时钟 ⇒ 水合时刻即其重生的时刻（旧纪元证据按「刚见过」入账）
            this.transitions.set(`${tr.from}|${tr.action}`, {
                total: tr.total, success: tr.success, next, lastSeen: isV1 ? now : tr.lastSeen,
            });
        }
        // 计数器同步到已水合 id 的最大序号（与 merge 的同步律同源）—— 否则快照
        // 携带偏小 typeCounter 时，下次铸造会同号覆写既有类型（members/tokens 静默丢失）
        this.typeCounter = typeof s.typeCounter === 'number' && Number.isFinite(s.typeCounter)
            ? Math.max(0, Math.floor(s.typeCounter), maxSeq) : Math.max(this.types.size, maxSeq);
        // ΠΑΝ-47：溢出驱逐累计随档水合（旧档无此字段 / 域外 ⇒ 0 —— 缺席即语义）
        this.evictedTypes = typeof s.evictedTypes === 'number' &&
            Number.isFinite(s.evictedTypes) &&
            s.evictedTypes >= 0
            ? Math.floor(s.evictedTypes) : 0;
        return { ok: true, value: undefined };
    }
}
/** v2 快照里行 evidence 的下界：回收线之下不该出现在落盘里（回收在 observe
 *  摊销执行），但水合不拒绝略高于回收线的小数 —— 死证据的行由下次回收清走。 */
const PRUNE_FLOOR_SNAPSHOT = 0.25;
// ─── 纪元 Κ（惊异课程）：惊异谱 ───
/**
 * 世界模型的惊异谱：按屏幕类型聚合转移表惊讶，产出 { [screenType]: 平均 bits }。
 * 聚合口径：每类型的全部出弧观察按次数加权平均 —— 类型 T 的谱值 =
 * Σ(count × Laplace 平滑惊讶) / Σcount，逐转移惊讶经 smoothedSurpriseBits
 * 计算（与 surprise() 方法同源同实现，绝不复制口径）。
 * 只入册而无出弧证据的类型记 0（「见过这屏、没见过它去哪」= 对其动力学无
 * 主张的诚实读数，不是零惊讶的伪装 —— 谱消费方自行决定探索权重）。
 * 纯函数（零副作用 —— 经 exportSnapshot 只读快照聚合，不动模型半分）；
 * 异常诚实铁律：model 缺席 / 非 InMemoryWorldModel / 空模型 / 聚合异常
 * ⇒ 空对象（诚实无知，绝不铸造幽灵谱，绝不 throw）。
 */
export function surpriseSpectrum(model) {
    try {
        if (!(model instanceof InMemoryWorldModel))
            return {};
        const snap = model.exportSnapshot();
        const sums = new Map();
        for (const ty of snap.types)
            sums.set(ty.id, { bits: 0, n: 0 });
        for (const tr of snap.transitions) {
            if (typeof tr.from !== 'string' || tr.from === '')
                continue;
            if (!Number.isFinite(tr.total) || tr.total < 1 || !Array.isArray(tr.next))
                continue;
            const acc = sums.get(tr.from) ?? { bits: 0, n: 0 };
            const distinct = tr.next.length;
            for (const [to, count] of tr.next) {
                if (typeof to !== 'string' || !Number.isFinite(count) || count < 1)
                    continue;
                acc.bits += count * smoothedSurpriseBits(tr.total, distinct, count);
                acc.n += count;
            }
            sums.set(tr.from, acc);
        }
        const out = {};
        for (const [id, acc] of sums) {
            out[id] = acc.n > 0 ? Math.round((acc.bits / acc.n) * 1000) / 1000 : 0;
        }
        return out;
    }
    catch {
        return {}; // 谱聚合绝不 throw（运行层铁律）
    }
}
