const REGION_MAX = 3;
const REGION_MIN = 0;
/** 区域值夹域（量化纪律 —— 绑定不越域） */
function clampRegion(v) {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0;
    return Math.min(REGION_MAX, Math.max(REGION_MIN, n));
}
/** 合法动作判定（防御式：kind 非空串 + 区域夹域） */
function validAction(a) {
    if (!a || typeof a !== 'object')
        return false;
    const x = a;
    if (typeof x.kind !== 'string' || x.kind.trim() === '')
        return false;
    if (x.region !== undefined) {
        if (!Array.isArray(x.region) || x.region.length !== 2)
            return false;
        for (const c of x.region) {
            if (typeof c !== 'number' || !Number.isFinite(c) || c < REGION_MIN || c > REGION_MAX)
                return false;
        }
    }
    return true;
}
/** 守卫合成：键集交集且值恒同（无 pre 的示范以空集参与 —— 交集收缩，保守） */
function synthGuards(pres) {
    const defined = pres.filter((p) => !!p && typeof p === 'object');
    if (defined.length === 0)
        return undefined;
    const guard = {};
    const [first] = defined;
    for (const key of Object.keys(first)) {
        const v = first[key];
        if (defined.every(p => key in p && p[key] === v))
            guard[key] = v;
    }
    return Object.keys(guard).length > 0 ? guard : undefined;
}
/**
 * LGG 归纳（纯函数，永不抛）：形状律一票否决（步数/动作类/区域有无不齐 ⇒
 * null；<2 次示范 ⇒ null）；区域逐坐标变 ⇒ 参数槽（常量坐标保留常量）。
 */
function induceImpl(traces) {
    try {
        if (!Array.isArray(traces) || traces.length < 2)
            return null;
        const parsed = [];
        for (const t of traces) {
            if (!t || typeof t !== 'object')
                return null;
            const steps = t.steps;
            if (!Array.isArray(steps) || steps.length === 0)
                return null;
            const row = [];
            for (const s of steps) {
                const step = s;
                if (!step || !validAction(step.action))
                    return null;
                row.push({
                    action: step.action,
                    pre: step.pre && typeof step.pre === 'object' ? step.pre : undefined,
                });
            }
            parsed.push(row);
        }
        const L = parsed[0].length;
        if (!parsed.every(r => r.length === L))
            return null; // 步数不齐 ⇒ 拒绝
        let slotSeq = 0;
        const steps = [];
        for (let j = 0; j < L; j++) {
            const col = parsed.map(r => r[j]);
            const kind = col[0].action.kind;
            if (!col.every(c => c.action.kind === kind))
                return null; // 动作类不齐 ⇒ 拒绝
            const hasRegion = col[0].action.region !== undefined;
            if (!col.every(c => (c.action.region !== undefined) === hasRegion))
                return null; // 区域有无不齐
            const guard = synthGuards(col.map(c => c.pre));
            if (!hasRegion) {
                steps.push({ action: { kind }, guard });
                continue;
            }
            const regions = col.map(c => c.action.region);
            const constants = [regions[0][0], regions[0][1]];
            const slots = [-1, -1];
            for (let d = 0; d < 2; d++) {
                const values = regions.map(r => r[d]);
                if (!values.every(v => v === values[0]))
                    slots[d] = slotSeq++;
            }
            steps.push(slots[0] < 0 && slots[1] < 0
                ? { action: { kind, region: [constants[0], constants[1]] }, guard }
                : { kind, param: true, regionSlots: slots, regionConstants: constants, guard });
        }
        return { version: 1, steps, paramSlots: slotSeq, source: 'lgg' };
    }
    catch {
        return null; // 归纳绝不抛（运行层铁律）
    }
}
/** 槽绑定键名（单槽 'param'，多槽 'param0'…；兼容双写：单槽也认 'param0'） */
function bindingFor(binding, slot, total) {
    if (!binding || typeof binding !== 'object')
        return undefined;
    if (total === 1) {
        return 'param' in binding ? binding.param : binding.param0;
    }
    return binding[`param${slot}`];
}
/** 程序运行（纯函数，永不抛）：守卫检查 → 槽绑定展开（区域夹域）。 */
function runImpl(prog, binding, world) {
    try {
        if (!prog || typeof prog !== 'object' || !Array.isArray(prog.steps)) {
            return { ok: false, reason: 'missing-binding' };
        }
        const p = prog;
        const b = binding && typeof binding === 'object' ? binding : undefined;
        const w = world && typeof world === 'object' ? world : undefined;
        const actions = [];
        for (let i = 0; i < p.steps.length; i++) {
            const step = p.steps[i];
            // 守卫检查（世界缺席 = 无守卫可查 —— 直跑；在场则逐键比对）
            if (w !== undefined && step.guard) {
                for (const key of Object.keys(step.guard)) {
                    if (!(key in w) || w[key] !== step.guard[key]) {
                        return { ok: false, violatedStep: i, reason: 'guard-violated' };
                    }
                }
            }
            if (step.action) {
                actions.push({ kind: step.action.kind, ...(step.action.region ? { region: [...step.action.region] } : {}) });
                continue;
            }
            // 槽步：绑定缺席 ⇒ 诚实拒跑（绝不猜 0）
            const xSlot = step.regionSlots[0];
            const ySlot = step.regionSlots[1];
            let x = step.regionConstants[0];
            let y = step.regionConstants[1];
            if (xSlot >= 0) {
                const v = bindingFor(b, xSlot, p.paramSlots);
                if (v === undefined)
                    return { ok: false, violatedStep: i, reason: 'missing-binding' };
                x = clampRegion(v);
            }
            if (ySlot >= 0) {
                const v = bindingFor(b, ySlot, p.paramSlots);
                if (v === undefined)
                    return { ok: false, violatedStep: i, reason: 'missing-binding' };
                y = clampRegion(v);
            }
            actions.push({ kind: step.kind, region: [x, y] });
        }
        return { ok: true, actions };
    }
    catch {
        return { ok: false, reason: 'missing-binding' }; // 运行绝不抛
    }
}
/**
 * 程序器官门面（命名空间函数：归纳主面 + 序列化附件）。
 * induceProgram(demos) ⇒ InducedProgram | null（形状不齐/证据不足 ⇒ null）。
 */
export const induceProgram = Object.assign(induceImpl, {
    /** 序列化（技能入学消费面 —— JSON 确定性） */
    serialize(prog) {
        return JSON.stringify(prog);
    },
    /** 防御式水合：坏档 ⇒ null（半水合不适用 —— 程序是原子整体） */
    deserialize(raw) {
        try {
            const s = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!s || typeof s !== 'object')
                return null;
            const p = s;
            if (p.version !== 1 || p.source !== 'lgg' || !Array.isArray(p.steps))
                return null;
            if (typeof p.paramSlots !== 'number' || !Number.isInteger(p.paramSlots) || p.paramSlots < 0)
                return null;
            return p;
        }
        catch {
            return null;
        }
    },
});
/** 程序运行面（纯函数，永不抛） */
export function runProgram(prog, binding, world) {
    return runImpl(prog, binding, world);
}
