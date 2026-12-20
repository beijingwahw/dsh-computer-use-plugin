// src/sandbox/events.ts
// D-5 事件表面单点收口（hooks.ts 方言：as-any 集中于此，换 DSH 版本只改一处）。
// 事件载荷铁律：Skinny 载荷 + 落盘句柄 —— 事件只传信号与定位锚，
// 报告全文走 reportPath（Token 纪律）。
// 产权：sandbox/* 四事件名与载荷归 D-5 发射主权；
//      cognition/plan-ready 事件名与联合方言载荷契约归 D-1 主权（cognitionEvents.ts
//      唯一事实源，P0-3 收敛）—— 本文件仅消费侧再导出（依赖倒置：ActionChain 的
//      D-5 主权类型经 cognitionEvents 的 chain 臂进入联合方言）。
import type { Context } from '@deepseek-ai/cordis';
import type { DoctorVerdictPayload } from '../doctorEvents';
import { DOCTOR_VERDICT_EVENT } from '../doctorEvents';
// P0-3：事件名与载荷联合方言收敛 D-1 单源（cognitionEvents.ts 唯一事实源），
// 本文件只做消费侧再导出 —— 依赖方向对齐 doctorEvents 先例（D-5 import D-4 契约）。
import { COGNITION_PLAN_READY_EVENT } from '../cognitionEvents';
import type { CognitionPlanReadyPayload } from '../cognitionEvents';
// ΠΑΝ-40c：hex dhash 方言归一的单源转换器（ΝΩ-24 域检 —— 恰 16 hex 才展开；
// perceptualHash 只懒依赖 sharp，无环）。见下方 fingerprintBitsOf。
import { hexToBits } from '../perceptualHash';
// 融合（ΑΩ-R16 × C6）：宿主结果归一化单源正主（中立纯函数，不依赖 guards）。
import { extractResultValue } from '../hostResult';
import type {
  HostReplayOutcome, MuscleMemoryEntry, RehearsalVerdict, Score,
} from './types';

/** D-5 发射事件名注册表（as const 防拼写漂移） */
export const SANDBOX_EVENTS = {
  rehearsalBegin: 'sandbox/rehearsal-begin',
  rehearsalEnd: 'sandbox/rehearsal-end',
  memoryConsolidated: 'sandbox/memory-consolidated',
  hostReplayEnd: 'sandbox/host-replay-end',
} as const;

/** D-1 发射、D-5 消费 —— 事件名与载荷契约归 D-1 主权（cognitionEvents.ts 单源再导出） */
export { COGNITION_PLAN_READY_EVENT };
export type { CognitionPlanReadyPayload };

// ─── D-5 发射的载荷契约 ───

export interface RehearsalBeginPayload {
  chainId: string;
  snapshotId: string;
  startedAt: number;
}

export interface RehearsalEndPayload {
  chainId: string;
  snapshotId: string;
  verdict: RehearsalVerdict;
  /** makeScore 铸造；D-4 翻译的原始输入 */
  score: Score;
  /** doctor/verdict 回执的关联锚（逐字对应） */
  chainTip: string;
  /** 全量证据落盘句柄 */
  reportPath: string;
  endedAt: number;
}

export interface MemoryConsolidatedPayload {
  entryId: string;
  trigger: string;
  /** 0-1 域裸 number（Reliability brand 按先例暂缓：隐患现形再扩展） */
  reliability: number;
  rehearsalPassCount: number;
}

export interface HostReplayEndPayload {
  muscleMemoryId: string;
  /** 索引访问 —— 单一事实源，绝不复写联合类型 */
  verdict: HostReplayOutcome['verdict'];
  divergenceCount: number;
  reportPath: string;
  endedAt: number;
}

/** D-1 计划就绪载荷 —— 联合方言契约见 cognitionEvents.ts（P0-3 单源收敛）；
 *  D-5 只消费 chain 臂（排练投喂需求），intent 双方言臂是 D-6/D-7 主权 */

// ─── 类型化挂载 / 发射表面 ───
// emit 经集中 as-any：宿主 stub 未声明 emit（与 hooks.ts 对 on 的处理同方言）；
// 一切表面永不抛错 —— 发射失败是旁路义务，不阻断主流程。

export function emitRehearsalBegin(ctx: Context, p: RehearsalBeginPayload): void {
  (ctx as any).emit(SANDBOX_EVENTS.rehearsalBegin, p);
}

export function emitRehearsalEnd(ctx: Context, p: RehearsalEndPayload): void {
  (ctx as any).emit(SANDBOX_EVENTS.rehearsalEnd, p);
}

export function emitMemoryConsolidated(ctx: Context, p: MemoryConsolidatedPayload): void {
  (ctx as any).emit(SANDBOX_EVENTS.memoryConsolidated, p);
}

export function emitHostReplayEnd(ctx: Context, p: HostReplayEndPayload): void {
  (ctx as any).emit(SANDBOX_EVENTS.hostReplayEnd, p);
}

export function onCognitionPlanReady(
  ctx: Context,
  handler: (p: CognitionPlanReadyPayload) => void,
): void {
  (ctx as any).on(COGNITION_PLAN_READY_EVENT, handler);
}
// 联合方言消费纪律：handler 收到的是三方言联合 —— 消费方必须自行收窄
// （D-5 只认 'chain' in payload 的链臂；intent 臂属 D-6/D-7 主权，D-5 绝不排练意图）。

export function onDoctorVerdict(
  ctx: Context,
  handler: (p: DoctorVerdictPayload) => void,
): void {
  (ctx as any).on(DOCTOR_VERDICT_EVENT, handler);
}

// ─── 宿主观察嗅探（TRUST IS A FINGERPRINT 的镜像源头）───
// D-5 监听宿主管线 post-execute，尽力嗅探结果 JSON 中的屏指纹字段。
// 嗅探缺席 ⇒ 快照诚实降级（screenDhash=''）—— 无证据 = 门禁拒绝，保守方向。
// ΠΑΝ-40c（嗅探键名对齐生产者）：旧四键 ['scene_fingerprint','screen_dhash',
// 'dhash','scene_hash'] 全库 grep 只有 events.ts 自己 —— 生产工具锚点实际携带
// 的指纹字段名与之零重合，嗅探恒 null（C2-3 H2-4）。修法：按生产代码**实际
// 写入**的键名对齐增补（grep 考古，逐键注明生产者）：
//   · screen / region      —— actionVerifier.BeforeState 方言（clickMouse.ts
//                             beforeCaptureStage：normalizeHash 后的 64 位位串）
//   · exitFingerprint      —— skillTools 技能/模板离场指纹（cap.dhash 原样
//                             hex；snake_case 变体 exit_fingerprint 一并收）
//   · hash / sceneHash     —— contextManager 帧记录（record.hash，64 位位串；
//                             flashback/uiMemory 的 sceneHash 驼峰变体同源）
// 旧四键保留（零成本兼容 —— 形状卫兵恒在，多试几个键不产生假阳性）。
/** 宿主工具结果中可接受的指纹字段名（按宿主锚点方言增补，收口于此）；
 *  C6：scene_dhash 入册 —— takeScreenshot 的 state_anchor 携带指纹（融合保留） */
const FINGERPRINT_KEYS = [
  // ΠΑΝ-40c：生产者实键（对齐面）
  'screen', 'region', 'exitFingerprint', 'exit_fingerprint', 'hash', 'sceneHash',
  // 旧方言（兼容保留）+ C6 scene_dhash
  'scene_fingerprint', 'scene_dhash', 'screen_dhash', 'dhash', 'scene_hash',
] as const;

// ΝΩ-1：指纹位宽域常量（摄取侧与 engine.noteHostObservation 同一事实源）。
// ΑΩ-R19 只修了比对侧（engine.fpSimilarity 不等宽前缀比对 + truncatedTo 注记），
// 摄取侧仍硬编码 64 位 ⇒ truncatedTo 分支永不可达 —— 修复自相矛盾。位宽放宽为
// [32,256]：现行 64 位串照常摄取（零回归），128 位等演进格式可入缓存，与
// fpSimilarity 的公共前缀比对协同（摄取不再先于比对没收演进格式）。
/** 指纹最小位宽（低于 = 证据量不足，保守拒绝摄取） */
export const FINGERPRINT_MIN_BITS = 32;
/** 指纹最大位宽（高于 = 非已知指纹方言，保守拒绝摄取） */
export const FINGERPRINT_MAX_BITS = 256;

/** 二进制指纹串判据（[01]{32,256} —— 摄取侧唯一正则事实源，两处消费共用） */
const BINARY_FINGERPRINT_RE = new RegExp(`^[01]{${FINGERPRINT_MIN_BITS},${FINGERPRINT_MAX_BITS}}$`);

/** ΝΩ-1：二进制指纹形状判定的单点导出（sniffFingerprint 与 engine 的
 *  noteHostObservation 共用 —— 摄取纪律单源，漂移即测试可见）。纯函数。 */
export function isBinaryFingerprint(v: string): boolean {
  return BINARY_FINGERPRINT_RE.test(v);
}

// ΠΑΝ-40c（格式对齐）：生产指纹有两种方言 —— 位串（normalizeHash 后的
// [01]{32,256}）与 hex（backend cap.dhash / skillTools exitFingerprint 直存
// 的 16 位 hex = 64 bit）。旧嗅探只认位串 ⇒ hex 方言的生产者（技能离场指纹）
// 即便键名对上了也被形状卫兵没收。收编转换走顶部单源 import（hexToBits，
// ΝΩ-24 域检：恰 16 hex 才展开，截断/超长/脏串 null）—— 本文件零复刻。

/** 指纹方言归一：位串原样透传（[01]{32,256}）；16-hex dhash 展开为 64 位
 *  位串；其余（含取证摘要等任意长 hex）null —— 诚实缺席，绝不夹取。 */
function fingerprintBitsOf(v: string): string | null {
  if (typeof v !== 'string') return null;
  if (isBinaryFingerprint(v)) return v;
  const bits = hexToBits(v);
  return bits !== null && isBinaryFingerprint(bits) ? bits : null;
}

/** 从任意宿主工具结果中嗅探指纹（位串/hex 双方言归一为位串）；
 *  缺席返回 null（诚实，不伪造） */
function sniffFingerprint(result: unknown): string | null {
  if (typeof result !== 'string') return null;
  const trimmed = result.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, any>;
    // C6：锚点优先（takeScreenshot 的指纹在 state_anchor 内），顶层兜底（旧方言）
    const anchor = typeof parsed.state_anchor === 'object' && parsed.state_anchor !== null
      ? (parsed.state_anchor as Record<string, any>)
      : parsed;
    for (const key of FINGERPRINT_KEYS) {
      // 融合：本地逐键顶层兜底（anchor 缺该键时查 parsed）× 远端双方言归一
      const v = typeof anchor[key] === 'string' ? anchor[key] : parsed[key];
      if (typeof v === 'string') {
        const bits = fingerprintBitsOf(v);
        if (bits !== null) return bits;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface HostObservation {
  fingerprint: string | null;
  surface: string | null;
}

/** 指纹与 surface 必须来自同一条宿主回执；畸形身份整条拒绝，不能降级成主屏。 */
export function sniffHostObservation(result: unknown): HostObservation | null {
  if (typeof result !== 'string' || !result.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(result) as Record<string, any>;
    const anchor = typeof parsed.state_anchor === 'object' && parsed.state_anchor !== null
      ? parsed.state_anchor as Record<string, any>
      : parsed;
    const raw = Object.prototype.hasOwnProperty.call(anchor, 'surface')
      ? anchor.surface : parsed.surface;
    if (raw !== undefined && raw !== null && (typeof raw !== 'string' || raw.trim().length === 0)) return null;
    return { fingerprint: sniffFingerprint(result), surface: raw ?? null };
  } catch {
    return null;
  }
}

/** 供 engine 注册宿主观察缓存时使用的事件表面（复用 hooks 的 ToolCall 方言） */
export interface HostToolPostCall {
  name: string;
  args: Record<string, any>;
}

// C6 宿主结果文本视图：sniffFingerprint 只吃字符串，原始 result 对象在此前恒
// 嗅探失败（宿主指纹镜像结构性断线）。融合（ΑΩ-R16 × C6）：本地复刻 hostResultText
// 已收口为单源 extractResultValue（src/hostResult.ts 中立纯函数）—— 单源律达成，
// 且依赖的是中立模块而非 guards，C6「不拖入 guards 依赖方向」边界不破。

export function onHostToolPost(
  ctx: Context,
  handler: (call: HostToolPostCall, result: any) => void,
): void {
  (ctx as any).on('tools/post-execute', (call: HostToolPostCall, result: any, next: (v: any) => any) => {
    handler(call, extractResultValue(result)); // C6：先归一化为文本视图再交嗅探（ΑΩ-R16 单源）
    return next(result); // 纯观察，原样透传（waterfall 礼仪）
  });
}

export type { MuscleMemoryEntry };
