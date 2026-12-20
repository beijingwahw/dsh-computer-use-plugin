// src/autonomy/pilotStore.ts
// 纪元 Σ（Σ-3 断点续跑）：自主环运行档案库 —— token → PilotRunRecord。
// autonomous_run 开环 begin 铸档（token='AUTO-'+8 位十六进制），每步入轨迹即
// recordStep 落轨迹摘要 + 判据账快照，终局 finish 定档（phase→status 映射）；
// autonomy_resume 凭 token load 同一档案复活铸态 —— 中断处续跑的血脉。
//
// 落盘律（与 config.autonomyTracePath 对偶）：
//  · 构造 filePath 空/缺席 ⇒ 纯内存 Map（缺省行为：不落盘，token 生命周期 = 进程）；
//  · 非空 ⇒ 追加式 JSONL：每行 {type:'begin'|'step'|'criteria'|'publication'|'finish'|'snapshot', ...}，
//    criteria 可同事件携带 semanticUpdate（有界解释史，仅续跑恢复上下文）；
//    构造时重放铸态（跨进程续跑）；断尾行容忍，完整坏行拒绝续跑；
//  · 首档或判据修订写失败 ⇒ 拒绝执行；其他写失败 ⇒ 永久降级纯内存并记 lastError；
//  · ΑΩ-R17 档案有界律：库容上限（缺省 500，构造可调）—— 超限驱逐「最旧
//    已完成」（进行中永不驱逐；全在进行中 ⇒ 诚实跳过等待完成），被驱逐 run
//    的 resume_token 自然失效 —— 档案有界，老令牌过期是设计而非事故；
//    JSONL 以追加为主，驱逐累计达阈值（⌊上限/10⌋ 且 ≥1）时唯一 tmp+rename 原子
//    重写压缩；重放并档全部事件后再写幸存快照，避免吞掉他进程追加的完成态。
// 铁律：公共方法绝不抛异常（内部异常吞掉并记 lastError）。
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  openSync,
  readSync,
  writeSync,
  fsyncSync,
  closeSync,
  fstatSync,
  lstatSync,
  truncateSync,
} from 'fs';
import { createHash, randomBytes } from 'crypto';
import path from 'path';
import type { GoalSpec } from './goalState';
import { normalizeTaskSemanticUpdate, type TaskSemanticUpdate } from './semanticUpdates';

type PublicationKind = 'speculative' | 'browser-form' | 'application-choice' | 'workflow-recovery';

/**
 * 一次自主环运行的完整可序列化档案（断点续跑的铸态源）。
 * trajectory 是 StepRecord 的可序列化摘要（步号/动作身份/结局/时刻 + 审计元数据）——
 * 仅保留判据身份，不保存坐标、键入文本或可执行 payload；判据账才是续跑的刚需。
 */
export interface PilotRunRecord {
  /** 断点续跑令牌（'AUTO-' + 8 位十六进制；锚点 resume_token 同源） */
  token: string;
  /** 铸档时的 GoalSpec 快照（重铸 GoalStateMachine 的原料） */
  goal: {
    goal: string;
    successCriteria: string[];
    failureCriteria?: string[];
    maxSteps?: number;
    timeBudgetSec?: number;
  };
  /** begin 时刻（注入时钟） */
  startedAt: number;
  /** 最近一次落账时刻 */
  updatedAt: number;
  /** running（进行中/审批中断等未终局）| done（achieved）| failed | aborted（可续跑的中止） */
  status: 'running' | 'done' | 'failed' | 'aborted';
  /** 终局（或最近一次）目标机相位 */
  phase: string;
  /** 轨迹步数（含 error 步与 wait 步；续跑累计） */
  steps: number;
  /** 轨迹摘要序列（可序列化 StepRecord；不含动作 payload/坐标） */
  trajectory: Array<{
    stepIndex: number;
    kind: string;
    label?: string;
    outcome: string;
    at: number;
    rationale?: string;
    /** Secret-safe criterion identity only; never typed text or executable payload. */
    criterion?: string;
    riskTier?: 'benign' | 'sensitive' | 'destructive';
    snapshotDhash?: string | null;
    effectiveRiskTier?: 'benign' | 'sensitive' | 'destructive';
  }>;
  /** 判据账快照（最后一次落账时的全量状态 —— 续跑回放的原料） */
  criteriaStatus: Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }>;
  /** 已消费语义更新的有界解释史；续跑只灌回策略上下文，绝不重放修订或确认。 */
  semanticUpdates?: TaskSemanticUpdate[];
  /** 已消费语义更新 ID 的有界去重账；与策略解释史窗口分离。 */
  semanticSeenIds?: string[];
  /** 终局总结（finish 后在场） */
  summary?: string;
  /** The live effect may have occurred. This run cannot be resumed or retried. */
  speculativeCommit?: 'unknown';
  /** A browser form input may already have reached the page. */
  browserFormCommit?: 'unknown';
  /** Live recovery input may have reached the application without a verified receipt. */
  workflowRecoveryCommit?: 'unknown';
  /** A host-bound choice is never resumable, including after a verified write. */
  applicationChoice?: true;
  /** A run reserved live publication but has no matching durable finish yet. */
  pendingPublication?: string;
  /** Absent on legacy speculative reservations. */
  pendingPublicationKind?: PublicationKind;
  /** 磁盘重放发现的不可恢复损坏；在场时 autonomy_resume 必须 fail-closed。 */
  corruption?: string;
}

export interface PilotResumeLease {
  /** True only while this process still owns the exact durable lease record. */
  isHeld(): boolean;
  release(): void;
}

export type PilotResumeClaim =
  | { ok: true; lease: PilotResumeLease }
  | { ok: false; reason: 'busy' | 'unavailable'; detail: string };

/** JSONL 事件行（追加式；重放器按 type 分派铸态） */
type PilotEvent =
  | { type: 'snapshot'; record: PilotRunRecord } // ΑΩ-R17 压缩重写行：一行一档全量快照（旧读方按垃圾行静默忽略 —— 前向兼容）
  | { type: 'begin'; token: string; goal: PilotRunRecord['goal']; startedAt: number }
  | { type: 'publication'; token: string; nonce: string; kind?: PublicationKind }
  | {
      type: 'step';
      token: string;
      step: PilotRunRecord['trajectory'][number];
      criteriaStatus: PilotRunRecord['criteriaStatus'];
    }
  | {
      type: 'criteria';
      token: string;
      criteriaStatus: PilotRunRecord['criteriaStatus'];
      /** 与判据账同事件提交；旧读方忽略未知字段，新读方保留解释史。 */
      semanticUpdate?: TaskSemanticUpdate;
      at: number;
    }
  | {
      type: 'finish';
      token: string;
      phase: string;
      summary: string;
      status: PilotRunRecord['status'];
      steps: number;
      speculativeCommit?: PilotRunRecord['speculativeCommit'];
      browserFormCommit?: PilotRunRecord['browserFormCommit'];
      workflowRecoveryCommit?: PilotRunRecord['workflowRecoveryCommit'];
      publicationNonce?: string;
      criteriaStatus?: PilotRunRecord['criteriaStatus'];
      at: number;
    }
  | { type: 'corruption'; reason: string };

/** 异常归因为安全字符串（绝不二次抛出） */
function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    const text = String(err);
    return text === '' ? '未知异常' : text;
  } catch {
    return '未知异常';
  }
}

/** 档案深拷贝（档案恒为 JSON 安全数据 —— JSON 往返即深拷贝；异常时原样返回不炸） */
function copyRecord(rec: PilotRunRecord): PilotRunRecord {
  try {
    return JSON.parse(JSON.stringify(rec)) as PilotRunRecord;
  } catch {
    return rec;
  }
}

/** GoalSpec（或任何 begin/JSONL 来源的疑似对象）防御式铸成可序列化 goal 快照 */
function serializeGoal(goal: Partial<GoalSpec> | undefined | null): PilotRunRecord['goal'] {
  const g = (goal ?? {}) as Partial<GoalSpec>;
  const out: PilotRunRecord['goal'] = {
    goal: typeof g.goal === 'string' ? g.goal : '',
    successCriteria: Array.isArray(g.successCriteria)
      ? g.successCriteria.filter((c): c is string => typeof c === 'string')
      : [],
  };
  const failure = Array.isArray(g.failureCriteria)
    ? g.failureCriteria.filter((f): f is string => typeof f === 'string')
    : [];
  if (failure.length > 0) out.failureCriteria = failure;
  if (typeof g.maxSteps === 'number' && Number.isFinite(g.maxSteps)) out.maxSteps = g.maxSteps;
  if (typeof g.timeBudgetSec === 'number' && Number.isFinite(g.timeBudgetSec)) {
    out.timeBudgetSec = g.timeBudgetSec;
  }
  return out;
}

/** 判据账防御式净化（非法条目剔除；非数组 ⇒ null 表示不可用） */
function sanitizeCriteria(
  from: unknown,
): Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }> | null {
  if (!Array.isArray(from)) return null;
  const out: Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }> = [];
  for (const item of from) {
    if (item === null || typeof item !== 'object') continue;
    const c = item as { criterion?: unknown; status?: unknown };
    if (typeof c.criterion !== 'string' || c.criterion === '') continue;
    if (c.status !== 'unverified' && c.status !== 'met' && c.status !== 'violated') continue;
    out.push({ criterion: c.criterion, status: c.status });
  }
  return out;
}

/** 磁盘判据账严格校验：任一非法/空白/截断条目都使整账不可用。 */
function strictCriteria(
  from: unknown,
): Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }> | null {
  if (!Array.isArray(from)) return null;
  const out: Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }> = [];
  for (const item of from) {
    if (item === null || typeof item !== 'object') return null;
    const c = item as { criterion?: unknown; status?: unknown };
    if (typeof c.criterion !== 'string' || c.criterion.trim() === '') return null;
    if (c.status !== 'unverified' && c.status !== 'met' && c.status !== 'violated') return null;
    out.push({ criterion: c.criterion, status: c.status });
  }
  return out;
}

const PILOT_SEMANTIC_HISTORY_MAX = 16;
const PILOT_SEMANTIC_SEEN_MAX = 4_096;
const PILOT_SEMANTIC_UPDATE_MAX_BYTES = 65_536;
const PILOT_SEMANTIC_INDEX_MAX = 64;

function sanitizeSemanticId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id !== '' && id.length <= 128 ? id : null;
}

function appendSemanticSeenId(rec: PilotRunRecord, id: string): boolean {
  const seen = rec.semanticSeenIds ?? [];
  if (seen.includes(id)) return true;
  if (seen.length >= PILOT_SEMANTIC_SEEN_MAX) return false;
  rec.semanticSeenIds = [...seen, id];
  return true;
}

function strictSemanticSeenIds(from: unknown): string[] | null {
  if (!Array.isArray(from) || from.length > PILOT_SEMANTIC_SEEN_MAX) return null;
  const ids: string[] = [];
  const unique = new Set<string>();
  for (const value of from) {
    const id = sanitizeSemanticId(value);
    if (id === null || unique.has(id)) return null;
    unique.add(id);
    ids.push(id);
  }
  return ids;
}

function sanitizeSemanticUpdate(from: unknown): TaskSemanticUpdate | null {
  const update = normalizeTaskSemanticUpdate(from);
  if (update === null) return null;
  if ((update.amendments?.length ?? 0) > PILOT_SEMANTIC_INDEX_MAX ||
      (update.invalidate?.length ?? 0) > PILOT_SEMANTIC_INDEX_MAX) return null;
  try {
    if (Buffer.byteLength(JSON.stringify(update), 'utf8') > PILOT_SEMANTIC_UPDATE_MAX_BYTES) return null;
  } catch {
    return null;
  }
  return update;
}

function appendSemanticUpdate(rec: PilotRunRecord, update: TaskSemanticUpdate): void {
  if (rec.semanticUpdates?.some(existing => existing.id === update.id)) return;
  rec.semanticUpdates = [...(rec.semanticUpdates ?? []), update].slice(-PILOT_SEMANTIC_HISTORY_MAX);
}

function strictSemanticHistory(from: unknown): TaskSemanticUpdate[] | null {
  if (!Array.isArray(from) || from.length > PILOT_SEMANTIC_HISTORY_MAX) return null;
  const history: TaskSemanticUpdate[] = [];
  const ids = new Set<string>();
  for (const item of from) {
    const update = sanitizeSemanticUpdate(item);
    if (update === null || ids.has(update.id)) return null;
    ids.add(update.id);
    history.push(update);
  }
  return history;
}

type PilotTrajectoryStep = PilotRunRecord['trajectory'][number];
type PilotRiskTier = NonNullable<PilotTrajectoryStep['riskTier']>;

function pilotRiskTier(from: unknown): PilotRiskTier | undefined {
  return from === 'benign' || from === 'sensitive' || from === 'destructive'
    ? from
    : undefined;
}

function reviveTrajectoryStep(from: unknown, fallbackIndex: number, fallbackAt: number): PilotTrajectoryStep {
  const s = (from !== null && typeof from === 'object' ? from : {}) as Record<string, unknown>;
  const action = (s.action !== null && typeof s.action === 'object' ? s.action : {}) as Record<string, unknown>;
  const target = (action.target !== null && typeof action.target === 'object' ? action.target : {}) as Record<string, unknown>;
  const payload = (action.payload !== null && typeof action.payload === 'object' ? action.payload : {}) as Record<string, unknown>;
  const entry: PilotTrajectoryStep = {
    stepIndex:
      typeof s.stepIndex === 'number' && Number.isFinite(s.stepIndex)
        ? Math.floor(s.stepIndex)
        : fallbackIndex,
    kind: typeof action.kind === 'string' && action.kind !== ''
      ? action.kind
      : typeof s.kind === 'string' && s.kind !== '' ? s.kind : 'unknown',
    outcome: typeof s.outcome === 'string' && s.outcome !== '' ? s.outcome : 'unknown',
    at: typeof s.at === 'number' && Number.isFinite(s.at) ? s.at : fallbackAt,
  };
  const label = typeof target.label === 'string' && target.label !== ''
    ? target.label
    : typeof s.label === 'string' && s.label !== '' ? s.label : undefined;
  if (label !== undefined) entry.label = label;
  const rationale = typeof action.rationale === 'string'
    ? action.rationale
    : typeof s.rationale === 'string' ? s.rationale : undefined;
  if (rationale !== undefined) entry.rationale = rationale;
  const criterion = typeof payload.criterion === 'string' && payload.criterion.trim() !== '' && payload.criterion.length <= 2_000
    ? payload.criterion
    : typeof s.criterion === 'string' && s.criterion.trim() !== '' && s.criterion.length <= 2_000 ? s.criterion : undefined;
  if (criterion !== undefined) entry.criterion = criterion;
  const riskTier = pilotRiskTier(action.riskTier) ?? pilotRiskTier(s.riskTier);
  if (riskTier !== undefined) entry.riskTier = riskTier;
  const effectiveRiskTier = pilotRiskTier(s.effectiveRiskTier);
  if (effectiveRiskTier !== undefined) entry.effectiveRiskTier = effectiveRiskTier;
  if (s.snapshotDhash === null) entry.snapshotDhash = null;
  else if (typeof s.snapshotDhash === 'string' && s.snapshotDhash !== '') entry.snapshotDhash = s.snapshotDhash;
  return entry;
}

/** 铸档初始判据账：successCriteria 逐条 unverified（空数组原样 —— 重铸时 GoalStateMachine 自行降级） */
function initialCriteria(goal: Partial<GoalSpec> | undefined | null): PilotRunRecord['criteriaStatus'] {
  const g = (goal ?? {}) as Partial<GoalSpec>;
  const criteria = Array.isArray(g.successCriteria)
    ? g.successCriteria.filter((c): c is string => typeof c === 'string' && c.trim() !== '')
    : [];
  return criteria.map(criterion => ({ criterion, status: 'unverified' as const }));
}

/** 终局相位 → 档案状态映射：achieved ⇒ done；failed ⇒ failed；aborted/blocked ⇒ aborted（可续跑）；其余保持 running */
function statusForPhase(phase: string): PilotRunRecord['status'] {
  if (phase === 'achieved') return 'done';
  if (phase === 'failed') return 'failed';
  if (phase === 'aborted' || phase === 'blocked') return 'aborted';
  return 'running';
}

/**
 * ΑΩ-R17 快照行防御式复活（压缩重写行的重放面）：逐字段净化，垃圾档 null 弃置
 * —— 判据账非法/截断时保留出生判据供审计，但整档标记 corruption，绝不放行续跑。
 */
function reviveRecord(from: unknown): PilotRunRecord | null {
  if (from === null || typeof from !== 'object') return null;
  const r = from as Record<string, unknown>;
  if (typeof r.token !== 'string' || r.token === '') return null;
  const goal = serializeGoal(r.goal as Partial<GoalSpec>);
  const startedAt =
    typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) ? r.startedAt : 0;
  const updatedAt =
    typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : startedAt;
  const status: PilotRunRecord['status'] =
    r.status === 'done' || r.status === 'failed' || r.status === 'aborted' || r.status === 'running'
      ? r.status
      : 'running';
  const phase = typeof r.phase === 'string' && r.phase !== '' ? r.phase : 'planning';
  const statusValid =
    (r.status === 'done' || r.status === 'failed' || r.status === 'aborted' || r.status === 'running') &&
    status === statusForPhase(phase);
  const trajectory: PilotRunRecord['trajectory'] = [];
  if (Array.isArray(r.trajectory)) {
    for (const item of r.trajectory) {
      if (item === null || typeof item !== 'object') continue;
      trajectory.push(reviveTrajectoryStep(item, trajectory.length, updatedAt));
    }
  }
  const expectedCriteria = initialCriteria(goal);
  const snapshotCriteria = strictCriteria(r.criteriaStatus);
  const criteriaValid = snapshotCriteria !== null && snapshotCriteria.length === expectedCriteria.length;
  const snapshotSemantic = r.semanticUpdates === undefined ? undefined : strictSemanticHistory(r.semanticUpdates);
  const semanticValid = r.semanticUpdates === undefined || snapshotSemantic !== null;
  const snapshotSeen = r.semanticSeenIds === undefined ? undefined : strictSemanticSeenIds(r.semanticSeenIds);
  const seenValid = r.semanticSeenIds === undefined || snapshotSeen !== null;
  const derivedSeen = snapshotSemantic?.map(update => update.id) ?? [];
  const restoredSeen = snapshotSeen ?? derivedSeen;
  const seenCoversHistory = snapshotSemantic == null ||
    snapshotSemantic.every(update => restoredSeen.includes(update.id));
  const corruption = new Set<string>();
  if (typeof r.corruption === 'string' && r.corruption.trim() !== '') corruption.add(r.corruption);
  if (!criteriaValid) corruption.add('snapshot criteriaStatus is invalid or truncated');
  if (!semanticValid) corruption.add('snapshot semantic update history is invalid, duplicated, or oversized');
  if (!seenValid) corruption.add('snapshot semantic seen-id ledger is invalid, duplicated, or oversized');
  if (!seenCoversHistory) corruption.add('snapshot semantic seen-id ledger does not cover update history');
  if (!statusValid) corruption.add(`snapshot status/phase mismatch (${status}/${phase})`);
  if (r.speculativeCommit !== undefined && r.speculativeCommit !== 'unknown') {
    corruption.add('snapshot speculative commit marker is invalid');
  }
  if (r.browserFormCommit !== undefined && r.browserFormCommit !== 'unknown') {
    corruption.add('snapshot browser form commit marker is invalid');
  }
  if (r.workflowRecoveryCommit !== undefined && r.workflowRecoveryCommit !== 'unknown') {
    corruption.add('snapshot workflow recovery commit marker is invalid');
  }
  if ((r.applicationChoice !== undefined && r.applicationChoice !== true) ||
      (r.applicationChoice === true && r.pendingPublication !== undefined) !==
        (r.pendingPublicationKind === 'application-choice')) {
    corruption.add('snapshot application choice marker is invalid');
  }
  if (r.pendingPublication !== undefined && !validPublication(r.pendingPublication)) {
    corruption.add('snapshot publication reservation is invalid');
  }
  if (r.pendingPublicationKind !== undefined &&
      (!validPublicationKind(r.pendingPublicationKind) || !validPublication(r.pendingPublication))) {
    corruption.add('snapshot publication reservation kind is invalid');
  }
  const rec: PilotRunRecord = {
    token: r.token,
    goal,
    startedAt,
    updatedAt,
    status,
    phase,
    steps: trajectory.length,
    trajectory,
    criteriaStatus: criteriaValid ? snapshotCriteria : expectedCriteria,
    ...(snapshotSemantic !== undefined && snapshotSemantic !== null ? { semanticUpdates: snapshotSemantic } : {}),
    ...(snapshotSeen !== undefined || snapshotSemantic !== undefined ? { semanticSeenIds: restoredSeen } : {}),
    ...(corruption.size > 0 ? { corruption: [...corruption].join('; ') } : {}),
  };
  if (typeof r.steps === 'number' && Number.isFinite(r.steps)) {
    rec.steps = Math.max(rec.steps, Math.floor(r.steps));
  }
  if (typeof r.summary === 'string') rec.summary = r.summary;
  if (r.speculativeCommit === 'unknown') rec.speculativeCommit = 'unknown';
  if (r.browserFormCommit === 'unknown') rec.browserFormCommit = 'unknown';
  if (r.workflowRecoveryCommit === 'unknown') rec.workflowRecoveryCommit = 'unknown';
  if (r.applicationChoice === true || r.pendingPublicationKind === 'application-choice') rec.applicationChoice = true;
  if (validPublication(r.pendingPublication)) {
    rec.pendingPublication = r.pendingPublication;
    if (validPublicationKind(r.pendingPublicationKind)) rec.pendingPublicationKind = r.pendingPublicationKind;
  }
  return rec;
}

function validPublicationKind(kind: unknown): kind is PublicationKind {
  return kind === 'speculative' || kind === 'browser-form' || kind === 'application-choice' || kind === 'workflow-recovery';
}

function validPublication(nonce: unknown): nonce is string {
  return typeof nonce === 'string' && /^[0-9a-f]{64}$/.test(nonce);
}

function unresolvedPublication(rec: PilotRunRecord): boolean {
  return !!(rec.pendingPublication || rec.speculativeCommit || rec.browserFormCommit || rec.workflowRecoveryCommit);
}

// A settled single-use token can expire under the ordinary capacity limit.
// While retained, it still forbids another publication or replacement record.
function publicationBlocked(rec: PilotRunRecord): boolean {
  return rec.applicationChoice === true || unresolvedPublication(rec);
}

function reserveRecord(rec: PilotRunRecord, nonce: string, kind?: PublicationKind): void {
  rec.pendingPublication = nonce;
  if (kind !== undefined) rec.pendingPublicationKind = kind;
  if (kind === 'application-choice') rec.applicationChoice = true;
}

function settleReservation(rec: PilotRunRecord): void {
  delete rec.pendingPublication;
  delete rec.pendingPublicationKind;
}

/** list() 返回条数上限（记账库不是档案库 —— 最近 50 次运行足矣） */
const LIST_CAP = 50;

/**
 * ΑΩ-R17 档案库容量上限缺省值：长驻进程 + 高频 run 下档案只增不减 ⇒ 内存 Map
 * 与 JSONL 双侧缓慢膨胀。500 档 × 每档数十步摘要 —— 有界且够回溯（list() 本就
 * 只示最近 50）；超限驱逐政策见 PilotStore 类注释。
 */
export const PILOT_MAX_RUNS = 500;

/** ΑΩ-R17 构造选项（全部可选；非法值静默回缺省） */
export interface PilotStoreOptions {
  /** 档案容量上限：超限驱逐「最旧已完成」（缺省 PILOT_MAX_RUNS） */
  maxRuns?: number;
}

/** ΑΩ-R17 档案库审计快照（dump() 返回面 —— 驱逐留痕，运维取证） */
export interface PilotStoreStats {
  /** 在库档数（仅进行中或提交结果未知的档案可超出 maxRuns） */
  total: number;
  /** 容量上限（构造可调；缺省 PILOT_MAX_RUNS） */
  maxRuns: number;
  /** 累计驱逐档数（终身审计账 —— reset 不清零：留痕是义务不是状态） */
  evicted: number;
  /** 累计压缩重写次数（tmp+rename 原子换档的次数） */
  compactions: number;
  /** 磁盘镜像是否仍在工作（降级后 false —— 纯内存） */
  persistent: boolean;
  /** 最近一次磁盘故障（null = 无故障） */
  lastError: string | null;
}

/**
 * 自主环运行档案库（断点续跑的存储面）。
 *
 * 生命周期：begin（铸档 running）→ recordStep×N（轨迹摘要 + 判据账快照）→
 * finish（终局定档）。load/list 返回防御性深拷贝 —— 外部篡改不透档案。
 *
 * 判据账时效性说明：步级快照在 onStep 时刻摄取 —— 该步的 criteriaEvidence 由
 * 闭环在此之后才回填目标机，故第 N 步行携带的是「第 N-1 步证据后」的账面；
 * 终局 finish 携带最终全量账（若有传）。进程被杀（finish 未达）时，续跑回放
 * 至多缺失最后一StepRecord 的证据 —— 诚实降级，绝不谎报。
 *
 * ΑΩ-R17 档案有界律（驱逐政策 —— 诚实条款）：
 *  · 在库档数超过 maxRuns（缺省 500，构造 opts.maxRuns 可调）时，驱逐「最旧
 *    已完成」档（done/failed/aborted 按 startedAt 取最旧，token 字典序破平）；
 *  · 进行中、提交尚未结算或结果未知的档案不驱逐。若所有档案均受保护，
 *    数量可超过上限，待有可驱逐档案时再执行清理；
 *  · 被驱逐档的 resume_token 自然失效：档案有界，老令牌过期是设计而非事故
 *    （autonomy_resume 对失效 token 走既有「No pilot run found」诚实拒绝）；
 *  · 驱逐计数（dump().evicted）终身累计留痕，reset() 不清零。
 * 落盘压缩：驱逐只动内存；盘上死行（被逐档的旧行）累计达阈值（⌊maxRuns/10⌋
 * 且 ≥1）时 tmp+rename 原子重写 —— 重写后文件只含幸存档快照行，append 续脉
 * 不断；重写失败同降级律（永久内存 + lastError 留痕）。
 */
export class PilotStore {
  private readonly runs = new Map<string, PilotRunRecord>();
  private readonly filePath: string;
  private diskEnabled: boolean;
  private dirEnsured = false;
  private _lastError: string | null = null;
  private _replayCorruption: string | null = null;
  /** ΑΩ-R17 容量上限（构造可调；缺省 PILOT_MAX_RUNS） */
  private readonly maxRuns: number;
  /** ΑΩ-R17 压缩阈值：盘上死行累计达此数才重写（防每次驱逐都全量重写的抖动） */
  private readonly compactThreshold: number;
  /** ΑΩ-R17 累计驱逐档数（终身审计账） */
  private _evicted = 0;
  /** ΑΩ-R17 累计压缩重写次数 */
  private _compactions = 0;
  /** ΑΩ-R17 待压缩的盘上死行数（驱逐 +1，重写清零） */
  private dropsSinceCompact = 0;
  /** 已被本进程主动驱逐的 token：并档不得从旧追加行复活，压缩成功后清理。 */
  private readonly evictedTokens = new Set<string>();
  private readonly activeResumes = new Map<string, string>();
  private readonly writeWait = new Int32Array(new SharedArrayBuffer(4));

  /**
   * @param filePath JSONL 落盘路径：空/缺席 ⇒ 纯内存；非空 ⇒ 构造即重放铸态，
   *                 此后 begin/recordStep/recordCriteria/finish 追加事件行。
   * @param opts     ΑΩ-R17 可选项：maxRuns 容量上限（非法值静默回缺省）。
   */
  constructor(filePath?: string, opts?: PilotStoreOptions) {
    this.filePath = typeof filePath === 'string' && filePath.trim() !== '' ? filePath : '';
    this.diskEnabled = this.filePath !== '';
    const rawMax = opts?.maxRuns;
    this.maxRuns =
      typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= 1
        ? Math.floor(rawMax)
        : PILOT_MAX_RUNS;
    this.compactThreshold = Math.max(1, Math.floor(this.maxRuns / 10));
    if (this.diskEnabled) {
      let release: (() => void) | undefined;
      try {
        mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirEnsured = true;
        release = this.acquireWriteLock();
        this.replay(undefined, false);
      } catch (err) {
        this.diskEnabled = false;
        this._lastError = `replay: ${errText(err)}`;
      } finally {
        release?.();
      }
      if (this.diskEnabled) this.enforceCapacity();
    }
  }

  /** 最近一次磁盘故障（降级取证；null = 无故障） */
  get lastError(): string | null {
    return this._lastError;
  }

  /** 磁盘镜像是否仍在工作（降级后 false —— 纯内存） */
  get persistent(): boolean {
    return this.diskEnabled;
  }

  /** ΑΩ-R17 累计驱逐档数（终身审计账 —— reset 不清零：留痕是义务不是状态） */
  get evicted(): number {
    return this._evicted;
  }

  /** ΑΩ-R17 审计快照：容量/驱逐/压缩/降级一图流（只读账 —— 驱逐政策可见性条款） */
  dump(): PilotStoreStats {
    return {
      total: this.runs.size,
      maxRuns: this.maxRuns,
      evicted: this._evicted,
      compactions: this._compactions,
      persistent: this.diskEnabled,
      lastError: this._lastError,
    };
  }

  /**
   * 铸档：新 token + running 状态 + 判据账全 unverified。
   * @param goal 目标规格（铸 GoalStateMachine 的同一份原料）
   * @param now  注入时钟（缺省 Date.now）
   * @returns token（'AUTO-' + randomBytes(4).hex；撞号重铸）；持久化失败 ⇒ ''（绝不伪造可执行令牌）
   */
  begin(goal: GoalSpec, now?: number): string {
    try {
      let token = '';
      do {
        token = 'AUTO-' + randomBytes(4).toString('hex');
      } while (this.runs.has(token));
      const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
      const goalSnap = serializeGoal(goal);
      const record: PilotRunRecord = {
        token,
        goal: goalSnap,
        startedAt: t,
        updatedAt: t,
        status: 'running',
        phase: 'planning',
        steps: 0,
        trajectory: [],
        criteriaStatus: initialCriteria(goal),
      };
      this.runs.set(token, record);
      if (!this.appendEvent({ type: 'begin', token, goal: copyShallowGoal(goalSnap), startedAt: t })) {
        this.runs.delete(token);
        return '';
      }
      this.enforceCapacity(); // ΑΩ-R17：超限驱逐最旧已完成（新档 running 永不在驱逐候选）
      return token;
    } catch (err) {
      this.noteError(err);
      return '';
    }
  }

  /**
   * 步级落账：轨迹摘要入档 + 判据账快照整账替换 + steps 前滚。
   * 未知 token 静默忽略（绝不抛）。
   * @param step            可序列化步摘要原料（仅保留动作身份与审计元数据）
   * @param criteriaStatus  判据账全量快照（非法输入 ⇒ 沿用档内旧账）
   */
  recordStep(
    token: string,
    step: {
      stepIndex: number;
      action: {
        kind: string;
        target?: { label?: unknown };
        rationale?: string;
        payload?: { criterion?: unknown };
        riskTier?: PilotRiskTier;
      };
      outcome: string;
      at: number;
      snapshotDhash?: string | null;
      effectiveRiskTier?: PilotRiskTier;
    },
    criteriaStatus: PilotRunRecord['criteriaStatus'],
  ): boolean {
    try {
      const rec = this.runs.get(token);
      if (!rec) return false;
      const summary = reviveTrajectoryStep(step, rec.trajectory.length, Date.now());
      const cs = sanitizeCriteria(criteriaStatus) ?? rec.criteriaStatus;
      if (!this.appendEvent({
        type: 'step',
        token,
        step: { ...summary },
        criteriaStatus: copyCriteria(cs),
      })) return false;
      this.applyStep(rec, summary, cs);
      return true;
    } catch (err) {
      this.noteError(err);
      return false;
    }
  }

  /**
   * 判据账即时落账：不增加步数、不改相位，供 steer amend 与外部语义更新在首步前持久化。
   * semanticUpdate 与判据账同事件提交；未知 token、非法/截断判据或畸形更新 ⇒ false。
   * @returns  true 表示内存与配置的持久化面均已接受；false 时调用方不得执行修订后的目标。
   */
  recordCriteria(
    token: string,
    criteriaStatus: PilotRunRecord['criteriaStatus'],
    now?: number,
    semanticUpdate?: TaskSemanticUpdate,
  ): boolean {
    try {
      const rec = this.runs.get(token);
      if (!rec) return false;
      const cs = sanitizeCriteria(criteriaStatus);
      if (!cs || cs.length !== initialCriteria(rec.goal).length) return false;
      let semantic: TaskSemanticUpdate | undefined;
      if (semanticUpdate !== undefined) {
        const normalized = sanitizeSemanticUpdate(semanticUpdate);
        if (normalized === null) return false;
        const seen = rec.semanticSeenIds ?? [];
        if (!seen.includes(normalized.id) && seen.length >= PILOT_SEMANTIC_SEEN_MAX) return false;
        semantic = normalized;
      }
      const at = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
      if (!this.appendEvent({
        type: 'criteria',
        token,
        criteriaStatus: copyCriteria(cs),
        ...(semantic !== undefined ? { semanticUpdate: semantic } : {}),
        at,
      })) return false;
      rec.criteriaStatus = cs;
      rec.updatedAt = at;
      if (semantic !== undefined) {
        appendSemanticSeenId(rec, semantic.id);
        appendSemanticUpdate(rec, semantic);
      }
      return true;
    } catch (err) {
      this.noteError(err);
      return false;
    }
  }

  /** Caller holds the run lease. One write covers all publications until finish. */
  reservePublication(token: string, kind: PublicationKind = 'speculative'): string | null {
    try {
      const rec = this.runs.get(token);
      if (!rec || rec.corruption || this._replayCorruption || publicationBlocked(rec) ||
          !validPublicationKind(kind)) return null;
      const nonce = randomBytes(32).toString('hex');
      const marker = kind === 'speculative' ? undefined : kind;
      if (!this.appendEvent({ type: 'publication', token, nonce, ...(marker && { kind: marker }) })) return null;
      reserveRecord(rec, nonce, marker);
      return nonce;
    } catch (err) {
      this.noteError(err);
      return null;
    }
  }

  /**
   * 终局定档：phase/summary/status 落账（status 由 phase 映射，见 statusForPhase）。
   * 非终局相位（如审批中断的 acting）亦合法落账 —— 映射为 running，档案可续跑。
   * @param criteriaStatus 终局判据账全量（可选；传入则整账替换 —— 续跑回放的权威源）
   */
  finish(
    token: string,
    phase: string,
    summary: string,
    now?: number,
    criteriaStatus?: PilotRunRecord['criteriaStatus'],
    speculativeCommit?: PilotRunRecord['speculativeCommit'],
    publicationNonce?: string,
    browserFormCommit?: PilotRunRecord['browserFormCommit'],
    options?: Pick<PilotRunRecord, 'workflowRecoveryCommit'>,
  ): boolean {
    try {
      const rec = this.runs.get(token);
      if (!rec) return false;
      const workflowRecoveryCommit = options?.workflowRecoveryCommit;
      if ((speculativeCommit !== undefined && speculativeCommit !== 'unknown') ||
          (browserFormCommit !== undefined && browserFormCommit !== 'unknown') ||
          (workflowRecoveryCommit !== undefined && workflowRecoveryCommit !== 'unknown')) return false;
      if (publicationNonce !== undefined && (!validPublication(publicationNonce) ||
          publicationNonce !== rec.pendingPublication)) return false;
      const t = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
      const nextPhase = typeof phase === 'string' && phase !== '' ? phase : rec.phase;
      const nextStatus = statusForPhase(nextPhase);
      const nextSummary = typeof summary === 'string' ? summary : rec.summary ?? '';
      const cs = criteriaStatus === undefined ? null : sanitizeCriteria(criteriaStatus);
      // A later generic finish cannot establish what the original publication did.
      const unknown = speculativeCommit === 'unknown' || rec.speculativeCommit === 'unknown';
      const formUnknown = browserFormCommit === 'unknown' || rec.browserFormCommit === 'unknown';
      const recoveryUnknown = workflowRecoveryCommit === 'unknown' || rec.workflowRecoveryCommit === 'unknown';
      const line: PilotEvent = {
        type: 'finish',
        token,
        phase: nextPhase,
        summary: nextSummary,
        status: nextStatus,
        steps: rec.steps,
        at: t,
        ...(unknown ? { speculativeCommit: 'unknown' } : {}),
        ...(formUnknown ? { browserFormCommit: 'unknown' } : {}),
        ...(recoveryUnknown ? { workflowRecoveryCommit: 'unknown' } : {}),
        ...(publicationNonce ? { publicationNonce } : {}),
        ...(cs ? { criteriaStatus: copyCriteria(cs) } : {}),
      };
      if (!this.appendEvent(line)) return false;
      rec.phase = nextPhase;
      rec.summary = nextSummary;
      rec.status = nextStatus;
      rec.updatedAt = t;
      if (unknown) rec.speculativeCommit = 'unknown';
      if (formUnknown) rec.browserFormCommit = 'unknown';
      if (recoveryUnknown) rec.workflowRecoveryCommit = 'unknown';
      if (publicationNonce) settleReservation(rec);
      if (cs) rec.criteriaStatus = cs;
      this.enforceCapacity();
      return true;
    } catch (err) {
      this.noteError(err);
      return false;
    }
  }

  /** 按 token 取档案（防御性深拷贝；无档 ⇒ null） */
  load(token: string): PilotRunRecord | null {
    const rec = typeof token === 'string' ? this.runs.get(token) : undefined;
    if (!rec) return null;
    const copy = copyRecord(rec);
    if (this._replayCorruption && !copy.corruption) copy.corruption = this._replayCorruption;
    return copy;
  }

  private resumeLockPath(token: string): string {
    const digest = createHash('sha256').update(token).digest('hex');
    return `${this.filePath}.${digest}.resume.lock`;
  }

  /** 同 token 续跑原子租约；持久化面用 wx 文件创建，锁残留一律 fail-closed。 */
  acquireResume(token: string): PilotResumeClaim {
    if (typeof token !== 'string' || token.trim() === '') {
      return { ok: false, reason: 'unavailable', detail: 'empty resume token' };
    }
    if (this.activeResumes.has(token)) {
      return { ok: false, reason: 'busy', detail: `pilot '${token}' is already being resumed in this process` };
    }
    const owner = randomBytes(12).toString('hex');
    const lockPath = this.filePath === '' ? '' : this.resumeLockPath(token);
    const payload = JSON.stringify({ owner, pid: process.pid, createdAt: Date.now() });
    if (lockPath !== '') {
      let fd: number | undefined;
      let created = false;
      try {
        fd = openSync(lockPath, 'wx', 0o600);
        created = true;
        const chunk = Buffer.from(payload, 'utf8');
        const written = writeSync(fd, chunk);
        if (written !== chunk.length) throw new Error(`short resume lock write (${written}/${chunk.length} bytes)`);
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
      } catch (err) {
        if (fd !== undefined) {
          try { closeSync(fd); } catch { /* 关闭失败不掩盖原始归因 */ }
        }
        const code = (err as NodeJS.ErrnoException)?.code;
        if (created) {
          try { unlinkSync(lockPath); } catch { /* 清理失败留锁，安全侧仍 fail-closed */ }
        }
        if (code === 'EEXIST') {
          return { ok: false, reason: 'busy', detail: `resume lock exists: ${lockPath}` };
        }
        this.noteError(err);
        return { ok: false, reason: 'unavailable', detail: this.lastError ?? 'resume lock could not be created' };
      }
    }
    this.activeResumes.set(token, owner);
    let released = false;
    return {
      ok: true,
      lease: {
        isHeld: (): boolean => {
          if (released || this.activeResumes.get(token) !== owner) return false;
          if (lockPath === '') return true;
          try {
            return readFileSync(lockPath, 'utf8') === payload;
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') this.noteError(err);
            return false;
          }
        },
        release: (): void => {
          if (released) return;
          released = true;
          if (this.activeResumes.get(token) !== owner) return;
          this.activeResumes.delete(token);
          if (lockPath === '') return;
          try {
            if (readFileSync(lockPath, 'utf8') === payload) unlinkSync(lockPath);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') this.noteError(err);
          }
        },
      },
    };
  }

  /** 取锁后只重读目标 token，避免沿用他进程完成或修订前的缓存快照。 */
  refreshRecord(token: string): boolean {
    if (typeof token !== 'string' || token === '') return false;
    if (!this.diskEnabled) return this.filePath === '';
    let release: (() => void) | undefined;
    try {
      release = this.acquireWriteLock();
      const target = new Map<string, PilotRunRecord>();
      const previousCorruption = this._replayCorruption;
      this._replayCorruption = null;
      let replayed: boolean;
      let replayCorruption: string | null;
      try {
        replayed = this.replay(target, false);
        replayCorruption = this._replayCorruption;
      } finally {
        this._replayCorruption = previousCorruption;
      }
      if (!replayed) return false;
      const rec = target.get(token);
      if (rec && (!this.evictedTokens.has(token) || unresolvedPublication(rec))) this.runs.set(token, rec);
      else this.runs.delete(token);
      this._replayCorruption = replayCorruption ?? previousCorruption;
      return true;
    } catch (err) {
      this.noteError(err);
      return false;
    } finally {
      release?.();
    }
  }

  /**
   * 全部档案：startedAt 倒序（新者先），至多 50 条，深拷贝。
   * ΑΩ-R17：被驱逐档案不在列（load 亦 null —— 老令牌过期是设计而非事故；
   * 驱逐计数见 dump()）。
   */
  list(): PilotRunRecord[] {
    try {
      return [...this.runs.values()]
        .sort(
          (a, b) =>
            b.startedAt - a.startedAt || (a.token < b.token ? -1 : a.token > b.token ? 1 : 0),
        )
        .slice(0, LIST_CAP)
        .map(copyRecord)
        .map(rec => {
          if (this._replayCorruption && !rec.corruption) rec.corruption = this._replayCorruption;
          return rec;
        });
    } catch (err) {
      this.noteError(err);
      return [];
    }
  }

  /**
   * 清空内存铸态（磁盘档案不删 —— 文件清理属宿主运维职权，存储面绝不做破坏性动作）。
   * ΑΩ-R17：驱逐/压缩计数为终身审计账，reset 不清零；待压缩死行计数随内存归零。
   */
  reset(): void {
    this.runs.clear();
    this._lastError = null;
    this._replayCorruption = null;
    this.dirEnsured = false;
    this.dropsSinceCompact = 0;
  }

  // ─── 内部机制 ───

  /** 步落账共用核（在线 recordStep 与重放 applyEvent 同一语义） */
  private applyStep(
    rec: PilotRunRecord,
    summary: PilotRunRecord['trajectory'][number],
    criteria: Array<{ criterion: string; status: 'unverified' | 'met' | 'violated' }> | null,
  ): void {
    rec.trajectory.push(summary);
    rec.steps = rec.trajectory.length;
    rec.updatedAt = summary.at;
    if (criteria) rec.criteriaStatus = criteria;
  }

  /** 构造期重放：读 JSONL → 逐行铸态（文件不存在 = 空库首用，合法态） */
  private replay(runs: Map<string, PilotRunRecord> = this.runs, enforceCapacity = true): boolean {
    const marker = this.corruptionMarkerReason() ?? this.appendIntentReason();
    if (marker !== null) {
      this._replayCorruption ??= marker;
      this.diskEnabled = false;
    }
    let text: string;
    try {
      text = readFileSync(this.filePath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        this.diskEnabled = false;
        this._lastError = `replay: ${errText(err)}`;
        return false;
      }
      return true;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (line === '') continue;
      let ev: unknown;
      try {
        ev = JSON.parse(line);
      } catch {
        if (i === lines.length - 1 && !text.endsWith('\n')) continue;
        this._replayCorruption ??= `JSONL line ${i + 1} is malformed`;
        continue;
      }
      this.applyEvent(ev, runs);
    }
    // ΑΩ-R17：重放可能超限（盘上死行未压缩 / 宿主调小 maxRuns）—— 重放毕即守恒
    if (enforceCapacity) this.enforceCapacity();
    return true;
  }

  /**
   * ΠΑΝ-60（压缩不吞档）：并档 —— 在全局写锁内重读盘面，于独立 Map 上重放
   * **全部事件**，以磁盘事件顺序覆盖同 token 的陈旧缓存，并补入本进程缺席的
   * token。已被本进程驱逐的 token 不得从旧行复活，除非磁盘上有未结算的提交。
   * 完整坏行使压缩失败。
   */
  private mergeForeignDiskRecords(): void {
    try {
      const marker = this.corruptionMarkerReason() ?? this.appendIntentReason();
      if (marker !== null) throw new Error(marker);
      const text = readFileSync(this.filePath, 'utf8');
      const foreign = new Map<string, PilotRunRecord>();
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!.trim();
        if (line === '') continue;
        let ev: unknown;
        try {
          ev = JSON.parse(line);
        } catch {
          if (i === lines.length - 1 && !text.endsWith('\n')) continue;
          throw new Error(`malformed JSONL line ${i + 1}`);
        }
        if (ev !== null && typeof ev === 'object' && (ev as Record<string, unknown>).type === 'corruption') {
          throw new Error('JSONL contains an append rollback corruption marker');
        }
        this.applyEvent(ev, foreign);
      }
      const merged = new Map<string, PilotRunRecord>();
      for (const [token, rec] of foreign) {
        if (!this.evictedTokens.has(token) || unresolvedPublication(rec)) merged.set(token, rec);
      }
      this.runs.clear();
      for (const [token, rec] of merged) this.runs.set(token, rec);
    } catch (err) {
      throw new Error(`merge foreign records: ${errText(err)}`);
    }
  }

  /** 重放判据账必须完整且与出生判据数守恒；损坏时留痕，绝不留旧 met 放行。 */
  private replayCriteria(
    rec: PilotRunRecord,
    from: unknown,
  ): PilotRunRecord['criteriaStatus'] | null {
    const cs = strictCriteria(from);
    if (!cs || cs.length !== initialCriteria(rec.goal).length) {
      const reason = `criteria ledger is invalid or truncated (${rec.token})`;
      rec.corruption ??= reason;
      this._replayCorruption ??= reason;
      return null;
    }
    return cs;
  }

  /** 单事件铸态（垃圾事件静默忽略） */
  private applyEvent(ev: unknown, runs: Map<string, PilotRunRecord> = this.runs): void {
    if (ev === null || typeof ev !== 'object') return;
    const e = ev as Record<string, unknown>;
    if (e.type === 'corruption' && typeof e.reason === 'string' && e.reason.trim() !== '') {
      this._replayCorruption ??= e.reason;
      return;
    }
    if (e.type === 'snapshot') {
      // ΑΩ-R17 压缩重写行：一行一档全量快照（reviveRecord 防御式净化）
      const rec = reviveRecord(e.record);
      if (!rec) return;
      const prior = runs.get(rec.token);
      if (prior && publicationBlocked(prior)) {
        prior.corruption ??= 'snapshot overwrote an unresolved publication or application choice';
        return;
      }
      runs.set(rec.token, rec);
      return;
    }
    if (e.type === 'begin' && typeof e.token === 'string') {
      const prior = runs.get(e.token);
      if (prior && publicationBlocked(prior)) {
        prior.corruption ??= 'begin reused a token with an unresolved publication or application choice';
        return;
      }
      const startedAt =
        typeof e.startedAt === 'number' && Number.isFinite(e.startedAt) ? e.startedAt : 0;
      const goalSnap = serializeGoal(e.goal as Partial<GoalSpec>);
      runs.set(e.token, {
        token: e.token,
        goal: goalSnap,
        startedAt,
        updatedAt: startedAt,
        status: 'running',
        phase: 'planning',
        steps: 0,
        trajectory: [],
        criteriaStatus: initialCriteria(e.goal as Partial<GoalSpec>),
      });
      return;
    }
    if (e.type === 'step' && typeof e.token === 'string') {
      const rec = runs.get(e.token);
      if (!rec) return;
      const summary = reviveTrajectoryStep(e.step, rec.trajectory.length, rec.updatedAt);
      const cs = this.replayCriteria(rec, e.criteriaStatus);
      this.applyStep(rec, summary, cs);
      return;
    }
    if (e.type === 'criteria' && typeof e.token === 'string') {
      const rec = runs.get(e.token);
      if (!rec) return;
      let semantic: TaskSemanticUpdate | undefined;
      if (e.semanticUpdate !== undefined) {
        const normalized = sanitizeSemanticUpdate(e.semanticUpdate);
        if (normalized === null) {
          rec.corruption ??= `semantic update history is invalid or oversized (${rec.token})`;
          return;
        }
        semantic = normalized;
        if (!appendSemanticSeenId(rec, normalized.id)) {
          rec.corruption ??= `semantic seen-id ledger limit exceeded (${rec.token})`;
          return;
        }
      }
      const cs = this.replayCriteria(rec, e.criteriaStatus);
      if (!cs) return;
      rec.criteriaStatus = cs;
      if (typeof e.at === 'number' && Number.isFinite(e.at)) rec.updatedAt = e.at;
      if (semantic !== undefined) appendSemanticUpdate(rec, semantic);
      return;
    }
    if (e.type === 'publication' && typeof e.token === 'string') {
      const rec = runs.get(e.token);
      if (!rec) return;
      if (!validPublication(e.nonce) || (e.kind !== undefined && !validPublicationKind(e.kind)) ||
          publicationBlocked(rec)) {
        rec.corruption ??= 'invalid or overlapping publication reservation';
      } else {
        reserveRecord(rec, e.nonce, e.kind);
      }
      return;
    }
    if (e.type === 'finish' && typeof e.token === 'string') {
      const rec = runs.get(e.token);
      if (!rec) return;
      if (e.speculativeCommit === 'unknown') rec.speculativeCommit = 'unknown';
      else if (e.speculativeCommit !== undefined) rec.corruption ??= 'finish speculative commit marker is invalid';
      if (e.browserFormCommit === 'unknown') rec.browserFormCommit = 'unknown';
      else if (e.browserFormCommit !== undefined) rec.corruption ??= 'finish browser form commit marker is invalid';
      if (e.workflowRecoveryCommit === 'unknown') rec.workflowRecoveryCommit = 'unknown';
      else if (e.workflowRecoveryCommit !== undefined) rec.corruption ??= 'finish workflow recovery commit marker is invalid';
      if (e.publicationNonce !== undefined) {
        if (!validPublication(e.publicationNonce) || e.publicationNonce !== rec.pendingPublication) {
          rec.corruption ??= 'finish publication reservation mismatch';
        } else if (!rec.corruption) settleReservation(rec);
      }
      if (typeof e.phase === 'string' && e.phase !== '') rec.phase = e.phase;
      if (typeof e.summary === 'string') rec.summary = e.summary;
      const eventStatus: PilotRunRecord['status'] =
        e.status === 'done' || e.status === 'failed' || e.status === 'aborted' || e.status === 'running'
          ? e.status
          : statusForPhase(rec.phase);
      const eventStatusValid =
        e.status === 'done' || e.status === 'failed' || e.status === 'aborted' || e.status === 'running';
      rec.status = eventStatus;
      if (!eventStatusValid || rec.status !== statusForPhase(rec.phase)) {
        rec.corruption ??= `finish status/phase mismatch (${String(e.status)}/${rec.phase})`;
      }
      if (typeof e.steps === 'number' && Number.isFinite(e.steps)) {
        rec.steps = Math.max(rec.steps, Math.floor(e.steps));
      }
      if (typeof e.at === 'number' && Number.isFinite(e.at)) rec.updatedAt = e.at;
      if (e.criteriaStatus !== undefined) {
        const cs = this.replayCriteria(rec, e.criteriaStatus);
        if (cs) rec.criteriaStatus = cs;
      }
      return;
    }
  }

  /** 同一 JSONL 的追加与压缩共用原子写锁；锁残留一律 fail-closed。 */
  private acquireWriteLock(): () => void {
    const lockPath = `${this.filePath}.write.lock`;
    const payload = JSON.stringify({ owner: randomBytes(12).toString('hex'), pid: process.pid, createdAt: Date.now() });
    for (let attempt = 0; attempt <= 40; attempt++) {
      let fd: number | undefined;
      let created = false;
      try {
        fd = openSync(lockPath, 'wx', 0o600);
        created = true;
        const chunk = Buffer.from(payload, 'utf8');
        const written = writeSync(fd, chunk);
        if (written !== chunk.length) throw new Error(`short write lock write (${written}/${chunk.length} bytes)`);
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          try {
            if (readFileSync(lockPath, 'utf8') === payload) unlinkSync(lockPath);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') this.noteError(err);
          }
        };
      } catch (err) {
        if (fd !== undefined) {
          try { closeSync(fd); } catch { /* 保留原始锁失败归因 */ }
        }
        if (created) {
          try { unlinkSync(lockPath); } catch { /* 清理失败仍保持 fail-closed */ }
        }
        if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
        if (attempt < 40) Atomics.wait(this.writeWait, 0, 0, 25);
      }
    }
    throw new Error(`write lock busy: ${lockPath}`);
  }

  /** 追加事件行（目录一次保证；写失败 ⇒ 永久降级内存并留痕）
   * ΠΑΝ-60（写入原子性）：appendFileSync 改为显式 'a' 追加模式句柄 +
   * writeSync + fsyncSync —— 追加模式由内核保证写偏移的原子定位（Windows
   * 上 appendFileSync 的多次打开-写-关在同文件双进程并发时可交错撕裂行尾，
   * 单句柄单写调用 + fsync 把「整行原子落盘」钉死）；失败降级律不变。 */
  private appendEvent(line: PilotEvent): boolean {
    if (!this.diskEnabled || this.filePath === '') return this.filePath === '';
    let release: (() => void) | undefined;
    try {
      if (!this.dirEnsured) {
        mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirEnsured = true;
      }
      release = this.acquireWriteLock();
      const marker = this.corruptionMarkerReason() ?? this.appendIntentReason();
      if (marker !== null) {
        this._replayCorruption ??= marker;
        throw new Error(marker);
      }
      // One writer can have loaded the run before a different writer recorded
      // a lost reply. Compare the durable state under the append lock, before
      // issuing another reservation or consuming a nonce from a stale copy.
      if (line.type === 'publication' || line.type === 'finish' && line.publicationNonce !== undefined) {
        const disk = new Map<string, PilotRunRecord>();
        if (!this.replay(disk, false) || this._replayCorruption) return false;
        const live = disk.get(line.token);
        if (!live || live.corruption ||
            (line.type === 'publication' ? publicationBlocked(live) : live.pendingPublication !== line.publicationNonce)) {
          if (live) this.runs.set(line.token, live);
          else this.runs.delete(line.token);
          return false;
        }
      }
      const intentPath = `${this.filePath}.append-intent`;
      const intentFd = openSync(intentPath, 'wx', 0o600);
      try {
        const intent = Buffer.from(JSON.stringify({ type: 'append-intent', owner: randomBytes(12).toString('hex'), createdAt: Date.now() }) + '\n', 'utf8');
        const written = writeSync(intentFd, intent);
        if (written !== intent.length) throw new Error(`short append intent write (${written}/${intent.length} bytes)`);
        fsyncSync(intentFd);
      } finally {
        closeSync(intentFd);
      }
      const createFd = openSync(this.filePath, 'a');
      closeSync(createFd);
      const inspectFd = openSync(this.filePath, 'r+');
      let size = 0;
      let terminated = true;
      try {
        size = fstatSync(inspectFd).size;
        if (size > 0) {
          const last = Buffer.allocUnsafe(1);
          const read = readSync(inspectFd, last, 0, 1, size - 1);
          if (read !== 1) throw new Error('short trailing byte read');
          terminated = last[0] === 0x0a;
        }
      } finally {
        closeSync(inspectFd);
      }
      if (!terminated) {
        const bytes = readFileSync(this.filePath);
        const tailStart = bytes.lastIndexOf(0x0a) + 1;
        let validTail = false;
        try { JSON.parse(bytes.subarray(tailStart).toString('utf8')); validTail = true; } catch { /* 无终止换行的畸形尾行只可能是崩溃半行 */ }
        if (validTail) {
          const newlineFd = openSync(this.filePath, 'a');
          try {
            const chunk = Buffer.from('\n', 'utf8');
            if (writeSync(newlineFd, chunk) !== chunk.length) throw new Error('short trailing newline write');
          } finally {
            closeSync(newlineFd);
          }
        } else {
          truncateSync(this.filePath, tailStart);
        }
        const syncFd = openSync(this.filePath, 'r+');
        try { fsyncSync(syncFd); } finally { closeSync(syncFd); }
      }
      const chunk = Buffer.from(JSON.stringify(line) + '\n', 'utf8');
      const fd = openSync(this.filePath, 'a');
      let appendStart: number | undefined;
      let appendFailure: unknown;
      try {
        appendStart = fstatSync(fd).size;
        const written = writeSync(fd, chunk);
        if (written !== chunk.length) throw new Error(`short write (${written}/${chunk.length} bytes)`);
        fsyncSync(fd);
      } catch (err) {
        appendFailure = err;
      } finally {
        try { closeSync(fd); } catch (err) { appendFailure ??= err; }
      }
      if (appendFailure !== undefined) {
        if (appendStart !== undefined) {
          try {
            truncateSync(this.filePath, appendStart);
            const rollbackFd = openSync(this.filePath, 'r+');
            try { fsyncSync(rollbackFd); } finally { closeSync(rollbackFd); }
            unlinkSync(intentPath);
          } catch (rollbackErr) {
            this.persistCorruptionMarker(
              `append rollback failed after ${errText(appendFailure)}: ${errText(rollbackErr)}`,
            );
          }
        } else {
          try { unlinkSync(intentPath); } catch (err) { this.noteError(err); }
        }
        throw appendFailure;
      }
      unlinkSync(intentPath);
      return true;
    } catch (err) {
      // 降级律：磁盘故障 ⇒ 此后纯内存（内存档仍完整），错误留痕供运维取证
      this.diskEnabled = false;
      this._lastError = `append: ${errText(err)}`;
      return false;
    } finally {
      release?.();
    }
  }

  private corruptionMarkerReason(): string | null {
    if (this.filePath === '') return null;
    const markerPath = `${this.filePath}.corruption`;
    let stat;
    try { stat = lstatSync(markerPath); }
    catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      return `corruption marker is unavailable: ${errText(err)}`;
    }
    if (!stat.isFile()) return 'corruption marker is not a regular file';
    if (stat.size > 4096) return 'corruption marker exceeds the size limit';
    let text: string;
    try { text = readFileSync(markerPath, 'utf8'); }
    catch (err) { return `corruption marker could not be read: ${errText(err)}`; }
    try {
      const value = JSON.parse(text) as { type?: unknown; reason?: unknown } | null;
      if (value?.type === 'corruption' && typeof value.reason === 'string' && value.reason.trim() !== '') {
        return value.reason;
      }
    } catch { /* empty or partial marker is still a committed corruption signal */ }
    return 'corruption marker is empty, partial, or invalid';
  }

  private appendIntentReason(): string | null {
    if (this.filePath === '') return null;
    try {
      lstatSync(`${this.filePath}.append-intent`);
      return 'append intent exists: previous append was not durably committed or cleaned up';
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      return `append intent is unavailable: ${errText(err)}`;
    }
  }

  /** 回滚失败时以独立侧标的存在性提交损坏；标记短写也不能被 JSONL 断尾修复洗白。 */
  private persistCorruptionMarker(reason: string): void {
    this._replayCorruption ??= reason;
    const markerPath = `${this.filePath}.corruption`;
    let fd: number | undefined;
    try {
      fd = openSync(markerPath, 'wx', 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        this._lastError = `corruption marker: ${errText(err)}`;
      }
      return;
    }
    try {
      const chunk = Buffer.from(JSON.stringify({ type: 'corruption', reason }) + '\n', 'utf8');
      if (writeSync(fd, chunk) !== chunk.length) throw new Error('short corruption marker write');
      fsyncSync(fd);
    } catch (err) {
      this._lastError = `corruption marker: ${errText(err)}`;
    } finally {
      try { closeSync(fd); } catch { /* marker presence already commits fail-closed replay */ }
    }
  }

  /**
   * ΑΩ-R17 容量守卫：在库数超上限 ⇒ 逐档驱逐「最旧已完成」（进行中永不驱逐；
   * 全在进行中 ⇒ 诚实跳过 —— 有界以完成为界）。驱逐只动内存 + 计数；盘上
   * 死行累计达压缩阈值时原子重写。绝不抛异常。
   */
  private enforceCapacity(compact = true): void {
    try {
      while (this.runs.size > this.maxRuns) {
        let victim: PilotRunRecord | undefined;
        for (const rec of this.runs.values()) {
          if (rec.status === 'running' || unresolvedPublication(rec)) continue;
          if (
            !victim ||
            rec.startedAt < victim.startedAt ||
            (rec.startedAt === victim.startedAt && rec.token < victim.token)
          ) {
            victim = rec;
          }
        }
        if (!victim) break; // 全在进行中：诚实跳过，待完成后的 begin/finish 补驱
        this.runs.delete(victim.token);
        this.evictedTokens.add(victim.token);
        this._evicted++;
        this.dropsSinceCompact++;
      }
      if (compact && this.dropsSinceCompact >= this.compactThreshold) this.compactFile();
    } catch (err) {
      this.noteError(err);
    }
  }

  /**
   * ΑΩ-R17 压缩重写：tmp + fsync + rename 原子换档（checkpoint.ts 同一原子写律）
   * —— 重写后文件只含幸存档快照行（startedAt 升序），与断尾容忍读兼容（快照
   * 行本身即完整行；旧读方对未知 type 按垃圾行静默忽略）。失败 ⇒ 同降级律：
   * 永久纯内存 + lastError 留痕（内存档与驱逐政策不受影响）。
   * ΠΑΝ-60（写入原子性）：压缩前先**全事件并档** —— 在独立账上重读重放，把他
   * 进程追加的 begin/step/criteria/finish 也铸成最新态后再压缩。唯一临时文件
   * 消除同路径竞争；完整坏行拒绝换档。追加与压缩受同路径原子写锁约束。
   */
  private compactFile(): void {
    if (!this.diskEnabled || this.filePath === '') {
      this.dropsSinceCompact = 0;
      return;
    }
    const tmp = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    let release: (() => void) | undefined;
    try {
      if (!this.dirEnsured) {
        mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirEnsured = true;
      }
      release = this.acquireWriteLock();
      // ΠΑΝ-60：并档 —— 盘上全部事件在独立账上重放，完成态不得退化成 snapshot 前态
      this.mergeForeignDiskRecords();
      this.enforceCapacity(false);
      const body = [...this.runs.values()]
        .sort(
          (a, b) =>
            a.startedAt - b.startedAt || (a.token < b.token ? -1 : a.token > b.token ? 1 : 0),
        )
        .map(rec => JSON.stringify({ type: 'snapshot', record: copyRecord(rec) } as PilotEvent))
        .join('\n');
      const text = body === '' ? '' : body + '\n';
      // fsync 落盘后再换名：崩溃后要么完整旧档要么完整新档，绝无半档（页缓存不算落盘）
      const fd = openSync(tmp, 'w');
      try {
        const chunk = Buffer.from(text, 'utf8');
        const written = writeSync(fd, chunk);
        if (written !== chunk.length) throw new Error(`short write (${written}/${chunk.length} bytes)`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.filePath);
      this.dropsSinceCompact = 0;
      this.evictedTokens.clear();
      this._compactions++;
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* tmp 可能未创建 */
      }
      // 降级律（与 appendEvent 同源）：任何磁盘写失败 ⇒ 永久纯内存并留痕
      this.diskEnabled = false;
      this._lastError = `compact: ${errText(err)}`;
    } finally {
      release?.();
    }
  }

  /** 内部异常留痕（绝不外抛） */
  private noteError(err: unknown): void {
    this._lastError = errText(err);
  }
}

/** goal 快照浅拷贝（数组复制 —— 事件行序列化前的防御） */
function copyShallowGoal(goal: PilotRunRecord['goal']): PilotRunRecord['goal'] {
  const out: PilotRunRecord['goal'] = {
    goal: goal.goal,
    successCriteria: [...goal.successCriteria],
  };
  if (goal.failureCriteria !== undefined) out.failureCriteria = [...goal.failureCriteria];
  if (goal.maxSteps !== undefined) out.maxSteps = goal.maxSteps;
  if (goal.timeBudgetSec !== undefined) out.timeBudgetSec = goal.timeBudgetSec;
  return out;
}

/** 判据账深拷贝 */
function copyCriteria(
  from: PilotRunRecord['criteriaStatus'],
): PilotRunRecord['criteriaStatus'] {
  return from.map(c => ({ criterion: c.criterion, status: c.status }));
}
