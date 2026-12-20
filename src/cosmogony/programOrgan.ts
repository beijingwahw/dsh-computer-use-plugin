// src/cosmogony/programOrgan.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-3（程序器官）：示范 → 参数化程序综合（LGG 反统一 + 守卫合成）。
//
// 病灶：技能库的归纳停在「模板/DTW 检索」（相似即重放）—— 从多次示范里
// **综合出参数化程序**（参数槽 + 守卫条件）的能力缺席，重复性工作流每次
// 靠检索相似度硬套。修法（Programming-by-Demonstration 的经典数学）：
//   · LGG（least general generalization，反统一）：≤N 次量化动作轨迹逐位置
//     比较 —— 同值位置收为常量、变异位置开**参数槽**（一票否决的形状律：
//     步数/动作类/区域有无不齐 ⇒ 拒绝归纳，绝不多数表决硬凑）。
//   · 守卫合成：每步前置世界谓词在全部示范中恒同的键入册为守卫 —— 程序
//     只在「世界长成示范时的样子」才肯跑（守卫破坏 ⇒ 拒跑并指认破约步）。
//   · 槽绑定：runProgram(prog, {param | param0..k}) 绑定后逐步展开为具体
//     动作；区域值夹 [0,3]（prophecyActionKey TYPE_QUANTIZE=4 同门方言 ——
//     量化域是纪律，绑定不越域）。
//
// 诚实铁律：形状不齐 / <2 次示范 ⇒ null；序列化（技能入学消费面）防御式
// 水合；纯函数无钟无随机永不抛。沙箱确定性重放验证的入学门（L8 接线）在
// 本模块之外 —— 模块只产程序，不冒充验证。
export interface ProgramAction {
  /** 动作类（click/type/scroll@dir 方言 —— prophecyActionKey 同门） */
  kind: string;
  /** 量化区域 [qx, qy] ∈ [0,3]²（指针动作）；缺席 = 无区域动作 */
  region?: [number, number];
}

/** 一次示范：逐步动作 + 前置世界谓词（守卫合成的素材） */
export interface ProgramTrace {
  steps: Array<{
    action: ProgramAction;
    /** 该步执行前的世界谓词（真值由观察方供 —— 本器官不臆造） */
    pre?: Record<string, unknown>;
  }>;
  meta?: Record<string, unknown>;
}

/** 归纳出的程序步：常量动作或参数槽 + 守卫 */
export interface ProgramStep {
  /** 常量动作（无槽时在场） */
  action?: ProgramAction;
  /** 参数槽步（动作类 + 区域占位）：单槽程序绑 'param'，多槽绑 'param{i}' */
  kind?: string;
  /** 槽步标记（消费面一眼可判：true = 该步带参数槽） */
  param?: true;
  /** 区域槽标记：[x 槽号 | -1 常量, y 槽号 | -1 常量] + 常量值（slots < 0 时用 constants） */
  regionSlots?: [number, number];
  regionConstants?: [number, number];
  /** 该步守卫（全部示范恒同的前置谓词） */
  guard?: Record<string, unknown>;
}

/** 参数化程序（序列化真相 = JSON.stringify 的这个形状） */
export interface InducedProgram {
  version: 1;
  steps: ProgramStep[];
  /** 参数槽总数（0 = 常量程序） */
  paramSlots: number;
  source: 'lgg';
}

/** 运行结果 */
export interface ProgramRun {
  ok: boolean;
  /** 展开后的逐步动作（ok 时在场） */
  actions?: ProgramAction[];
  /** 破约步（0 基；守卫破坏或缺绑定时指认） */
  violatedStep?: number;
  reason?: 'guard-violated' | 'missing-binding';
}

const REGION_MAX = 3;
const REGION_MIN = 0;

/** 区域值夹域（量化纪律 —— 绑定不越域） */
function clampRegion(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0;
  return Math.min(REGION_MAX, Math.max(REGION_MIN, n));
}

/** 合法动作判定（防御式：kind 非空串 + 区域夹域） */
function validAction(a: unknown): a is ProgramAction {
  if (!a || typeof a !== 'object') return false;
  const x = a as { kind?: unknown; region?: unknown };
  if (typeof x.kind !== 'string' || x.kind.trim() === '') return false;
  if (x.region !== undefined) {
    if (!Array.isArray(x.region) || x.region.length !== 2) return false;
    for (const c of x.region) {
      if (typeof c !== 'number' || !Number.isFinite(c) || c < REGION_MIN || c > REGION_MAX) return false;
    }
  }
  return true;
}

/** 守卫合成：键集交集且值恒同（无 pre 的示范以空集参与 —— 交集收缩，保守） */
function synthGuards(pres: Array<Record<string, unknown> | undefined>): Record<string, unknown> | undefined {
  const defined = pres.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object');
  if (defined.length === 0) return undefined;
  const guard: Record<string, unknown> = {};
  const [first] = defined;
  for (const key of Object.keys(first)) {
    const v = first[key];
    if (defined.every(p => key in p && p[key] === v)) guard[key] = v;
  }
  return Object.keys(guard).length > 0 ? guard : undefined;
}

/**
 * LGG 归纳（纯函数，永不抛）：形状律一票否决（步数/动作类/区域有无不齐 ⇒
 * null；<2 次示范 ⇒ null）；区域逐坐标变 ⇒ 参数槽（常量坐标保留常量）。
 */
function induceImpl(traces: unknown): InducedProgram | null {
  try {
    if (!Array.isArray(traces) || traces.length < 2) return null;
    const parsed: ProgramTrace['steps'][] = [];
    for (const t of traces) {
      if (!t || typeof t !== 'object') return null;
      const steps = (t as { steps?: unknown }).steps;
      if (!Array.isArray(steps) || steps.length === 0) return null;
      const row: ProgramTrace['steps'] = [];
      for (const s of steps) {
        const step = s as { action?: unknown; pre?: unknown } | null;
        if (!step || !validAction(step.action)) return null;
        row.push({
          action: step.action,
          pre: step.pre && typeof step.pre === 'object' ? step.pre as Record<string, unknown> : undefined,
        });
      }
      parsed.push(row);
    }
    const L = parsed[0]!.length;
    if (!parsed.every(r => r.length === L)) return null; // 步数不齐 ⇒ 拒绝

    let slotSeq = 0;
    const steps: ProgramStep[] = [];
    for (let j = 0; j < L; j++) {
      const col = parsed.map(r => r[j]!);
      const kind = col[0]!.action.kind;
      if (!col.every(c => c.action.kind === kind)) return null; // 动作类不齐 ⇒ 拒绝
      const hasRegion = col[0]!.action.region !== undefined;
      if (!col.every(c => (c.action.region !== undefined) === hasRegion)) return null; // 区域有无不齐
      const guard = synthGuards(col.map(c => c.pre));
      if (!hasRegion) {
        steps.push({ action: { kind }, guard });
        continue;
      }
      const regions = col.map(c => c.action.region as [number, number]);
      const constants: [number, number] = [regions[0]![0], regions[0]![1]];
      const slots: [number, number] = [-1, -1];
      for (let d = 0; d < 2; d++) {
        const values = regions.map(r => r[d]);
        if (!values.every(v => v === values[0])) slots[d] = slotSeq++;
      }
      steps.push(slots[0] < 0 && slots[1] < 0
        ? { action: { kind, region: [constants[0], constants[1]] }, guard }
        : { kind, param: true, regionSlots: slots, regionConstants: constants, guard });
    }
    return { version: 1, steps, paramSlots: slotSeq, source: 'lgg' };
  } catch {
    return null; // 归纳绝不抛（运行层铁律）
  }
}

/** 槽绑定键名（单槽 'param'，多槽 'param0'…；兼容双写：单槽也认 'param0'） */
function bindingFor(binding: Record<string, unknown> | undefined, slot: number, total: number): unknown {
  if (!binding || typeof binding !== 'object') return undefined;
  if (total === 1) {
    return 'param' in binding ? binding.param : binding.param0;
  }
  return binding[`param${slot}`];
}

/** 程序运行（纯函数，永不抛）：守卫检查 → 槽绑定展开（区域夹域）。 */
function runImpl(prog: unknown, binding: unknown, world?: unknown): ProgramRun {
  try {
    if (!prog || typeof prog !== 'object' || !Array.isArray((prog as InducedProgram).steps)) {
      return { ok: false, reason: 'missing-binding' };
    }
    const p = prog as InducedProgram;
    const b = binding && typeof binding === 'object' ? binding as Record<string, unknown> : undefined;
    const w = world && typeof world === 'object' ? world as Record<string, unknown> : undefined;
    const actions: ProgramAction[] = [];
    for (let i = 0; i < p.steps.length; i++) {
      const step = p.steps[i]!;
      // 守卫检查（世界缺席 = 无守卫可查 —— 直跑；在场则逐键比对）
      if (w !== undefined && step.guard) {
        for (const key of Object.keys(step.guard)) {
          if (!(key in w) || w[key] !== step.guard![key]) {
            return { ok: false, violatedStep: i, reason: 'guard-violated' };
          }
        }
      }
      if (step.action) {
        actions.push({ kind: step.action.kind, ...(step.action.region ? { region: [...step.action.region] as [number, number] } : {}) });
        continue;
      }
      // 槽步：绑定缺席 ⇒ 诚实拒跑（绝不猜 0）
      const xSlot = step.regionSlots![0];
      const ySlot = step.regionSlots![1];
      let x = step.regionConstants![0];
      let y = step.regionConstants![1];
      if (xSlot >= 0) {
        const v = bindingFor(b, xSlot, p.paramSlots);
        if (v === undefined) return { ok: false, violatedStep: i, reason: 'missing-binding' };
        x = clampRegion(v);
      }
      if (ySlot >= 0) {
        const v = bindingFor(b, ySlot, p.paramSlots);
        if (v === undefined) return { ok: false, violatedStep: i, reason: 'missing-binding' };
        y = clampRegion(v);
      }
      actions.push({ kind: step.kind!, region: [x, y] });
    }
    return { ok: true, actions };
  } catch {
    return { ok: false, reason: 'missing-binding' }; // 运行绝不抛
  }
}

/**
 * 程序器官门面（命名空间函数：归纳主面 + 序列化附件）。
 * induceProgram(demos) ⇒ InducedProgram | null（形状不齐/证据不足 ⇒ null）。
 */
export const induceProgram = Object.assign(induceImpl, {
  /** 序列化（技能入学消费面 —— JSON 确定性） */
  serialize(prog: InducedProgram): string {
    return JSON.stringify(prog);
  },
  /** 防御式水合：坏档 ⇒ null（半水合不适用 —— 程序是原子整体） */
  deserialize(raw: unknown): InducedProgram | null {
    try {
      const s = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!s || typeof s !== 'object') return null;
      const p = s as InducedProgram;
      if (p.version !== 1 || p.source !== 'lgg' || !Array.isArray(p.steps)) return null;
      if (typeof p.paramSlots !== 'number' || !Number.isInteger(p.paramSlots) || p.paramSlots < 0) return null;
      return p;
    } catch {
      return null;
    }
  },
});

/** 程序运行面（纯函数，永不抛） */
export function runProgram(prog: unknown, binding?: unknown, world?: unknown): ProgramRun {
  return runImpl(prog, binding, world);
}
