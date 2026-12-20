// src/doctorChannel.ts
// D-4 判决回执通道（P0-4 发射端补全）：订阅 sandbox/rehearsal-end → 自主触发诊断
// （sandbox/types.ts §8 契约：includeChainAudit: true）→ 翻译 DiagnosisReport →
// 发射 doctor/verdict 回执。D-5（固化双闸门）/ D-6（attempt 判决索引）/
// D-7（验收结算门）三方消费者至此闭环 —— 此前消费侧全部接线而发射端缺席。
// 依赖方向：本文件 import D-5 的发射契约（sandbox/events）—— 消费方向合法
// （对齐 D-5 import doctorEvents 先例）；qualityDoctor.ts 核心绝不 import D-5
// 模块（doctorEvents.ts 头注的反向环红线），故通道独立成文件而非并入医生本体。
// 异常诚实：回执失败 = 沉默（D-5 消费侧默认 freeze-for-review —— 无证据即冻结，
// 保守方向）；本通道一切路径永不 throw。
import type { Context } from '@deepseek-ai/cordis';
import { doctor, ensureDoctorConfigured } from './qualityDoctor';
import type { Config } from './config';
import type { DiagnosisReport } from './doctorTypes';
import { DOCTOR_VERDICT_EVENT, makeScore } from './doctorEvents';
import type { DoctorVerdictPayload } from './doctorEvents';
import { SANDBOX_EVENTS } from './sandbox/events';
import type { SandboxDoctorView } from './sandbox/types';
import type { RehearsalEndPayload } from './sandbox/events';
import { setConfirmCodeChannel, armApprovalQueue, createApprovalQueueFileStorage, type ConfirmCodeDelivery } from './approval';

/** 判决阈值（D-4 通道主权立法）：approved 的分数下限。
 *  三重前置（缺一即 needs_review）：genesisVerdict='intact' + 零 critical/major
 *  + chainAudited（闸三哲学：未执行的验证层之上无完美分）。 */
const APPROVAL_SCORE_FLOOR = 80;

/** rationale 预算（对齐 DoctorVerdictPayload.rationale 契约 ≤200 —— Token 纪律） */
function clampRationale(s: string): string {
  return s.length > 200 ? s.slice(0, 197) + '...' : s;
}

/** 首个发现的一行式证据（rejected/needs_review 的 rationale 素材） */
function topFindingLine(report: DiagnosisReport): string {
  const f = report.findings.find(x => x.severity === 'critical') ?? report.findings[0];
  return f ? `top: ${f.ruleId} ${f.location.file}:${f.location.line} — ${f.evidence}` : '';
}

/**
 * 纯翻译（D-4 内部主权）：DiagnosisReport → doctor/verdict 三态判决。
 * 永不抛错。映射规则：
 *   rejected     ⇐ genesisVerdict='violated' 或任何 critical 发现（创世铁律 = 否决权）
 *   approved     ⇐ intact + 零 critical/major + score ≥ 80 + chainAudited
 *   needs_review ⇐ 其余一切（含分数域外 —— makeScore 失败即降级，绝不 clamp 掩埋）
 */
export function translateReportToVerdict(
  report: DiagnosisReport,
  subject: string,
  chainTip: string,
): DoctorVerdictPayload {
  const minted = makeScore(report.score);
  if (minted === null) {
    return {
      subject, chainTip, verdict: 'needs_review', score: makeScore(0)!,
      rationale: clampRationale(`score ${report.score} out of 0-100 domain — reminted to 0, needs human review`),
    };
  }
  const critical = report.findings.filter(f => f.severity === 'critical').length;
  const major = report.findings.filter(f => f.severity === 'major').length;
  if (report.genesisVerdict === 'violated' || critical > 0) {
    return {
      subject, chainTip, verdict: 'rejected', score: minted,
      rationale: clampRationale(
        `genesis ${report.genesisVerdict}, ${critical} critical / ${major} major finding(s); ${topFindingLine(report)}`),
    };
  }
  if (report.genesisVerdict === 'intact' && major === 0 && minted >= APPROVAL_SCORE_FLOOR && report.chainAudited) {
    return { subject, chainTip, verdict: 'approved', score: minted };
  }
  return {
    subject, chainTip, verdict: 'needs_review', score: minted,
    rationale: clampRationale(
      `score ${minted} below floor ${APPROVAL_SCORE_FLOOR} or major=${major}/chainAudited=${report.chainAudited}; ${topFindingLine(report)}`),
  };
}

/**
 * 通道接线（组合根调用一次）：rehearsal-end 到达 ⇒ 惰性装配 ⇒ 自主诊断 ⇒ 回执。
 * 回执沉默的一切路径（装配失败 / 诊断故障）都是诚实降级 ——
 * D-5 的固化闸门默认 freeze-for-review，绝不因通道故障而放行。
 * J 纪元修正：busy 期间的到达进小型 FIFO 队列（上限 4，溢出丢最旧并警告）——
 * 旧实现直接丢弃（连重试都没有），长诊断 + 高频 rehearsal 场景下系统性丢回执，
 * 对应 D-5 链条永久冻结直到下一次 rehearsal-end。
 */
const PENDING_RECEIPTS_MAX = 4;

/**
 * Δ 纪元（战役 0 · 断桥一）：busy 期间回执入队 —— T-3 同链合并的纯函数落地。
 * 旧实现是「filter(自比较) + concat」的无赋值表达式：变量遮蔽使谓词恒假、
 * 且结果被丢弃 —— busy 期间到达的判决从未入队 ⇒ D-5 固化闸门静默冻结。
 * 修复 = 同 chainId 旧回执被最新取代（一次排练只留一份判决需求），
 * 随后溢出丢最旧（保守方向不变）。
 */
export function coalesceEnqueue(
  queue: RehearsalEndPayload[],
  receipt: RehearsalEndPayload,
  max: number,
): RehearsalEndPayload[] {
  const kept = queue.filter(q => q.chainId !== receipt.chainId).concat(receipt);
  while (kept.length > max) kept.shift();
  return kept;
}

/**
 * L 纪元：SandboxDoctorView 从死导出升级为活契约 —— 沙箱侧消费医生的
 * 最小门面适配（Token 纪律：reportPath 句柄 + 记忆摘要；医生本体绝不进沙箱）。
 */
export function toSandboxDoctorView(doc: { reportPath(): string | null; memory(): { totalDiagnoses: number; lastReport: { score: number } | null } }): SandboxDoctorView {
  return {
    reportPath: () => doc.reportPath(),
    memory: () => doc.memory(),
  };
}

// ─── W1-2（S2 带外人证通道）：审批确认码的带外投递挂点 ───
//
// 威胁模型：审批协议的旧软肋是「同意」与「人」之间只隔着模型的转述 —— 被注入
// 的模型可以谎称"用户同意了"。S2 给同意加一道带外人证：request_approval 铸造
// 6 位确认码，码只经**模型上下文不可见**的通道投给人类（宿主事件总线的弹窗、
// toast、推送），grant_approval 必须携带人类读码后交回的码。
// 挂点选择（实读裁定）：本文件是插件唯一既有的「宿主侧通知通道」事实源
// （D-4 判决回执即走宿主 console + ctx.emit），S2 的带外面复用同一主权。
// W6R 安全修复（两律）：
//   1. 明文码只走事件总线（宿主进程内总线，不在模型上下文里）—— 控制台输出
//      一律脱敏（"确认码已投递(6位)"）：宿主可能把控制台日志回传进模型上下文，
//      明文码进 console/log 即等于对模型可见，「码对模型不可见」的承诺失效；
//   2. 事件总线缺席/投递失败 ⇒ 通道投递失败 ⇒ approval 侧记 degraded 且
//      grantDetailed 拒绝（fail-closed，见 approval.ts W6R 段）—— 不再降级为
//      无码 grant（旧 fail-open 让屏幕注入文本可驱动自批不可逆操作）。
// 本段一切路径永不 throw。

/** W1-2（S2）：确认码带外事件（宿主 UI 的挂点 —— 弹窗/toast/推送）。
 *  载荷含明文码：事件总线是宿主进程内总线，不在模型上下文里。
 *  W6R：这是**唯一**携带明文码的通道 —— console/log/遥测一律脱敏。 */
export const APPROVAL_CONFIRM_CODE_EVENT = 'approval/confirm-code';

/** W1-2（S2）：带外投递载荷（与 approval.ConfirmCodeDelivery 同形） */
export interface ApprovalConfirmCodePayload {
  token: string;
  description: string;
  confirmCode: string;
  expiresAt: number;
}

/**
 * W1-2（S2）：武装带外人证通道（幂等；组合根调用一次）。
 * W6R 安全修复后的投递语义：
 *   · **唯一携码通道**是 cordis 事件总线 approval/confirm-code —— 宿主 UI 在此挂
 *     弹窗/toast/推送。D-G54：经 ctx.events.dispatch 解析监听者后发射（cordis 公开
 *     API，emit 返回 void 无法判零监听者）；**确有监听者收码** ⇒ 已投递（带码模式）。
 *   · 控制台只打**脱敏**回执（"确认码已投递(6位)" / "投递失败：零监听者"，不含码本身）：
 *     宿主可能把控制台日志回传进模型上下文，任何路径都不得把明文码写进 console/log/遥测。
 *   · ctx 缺席 / 无总线 / **零监听者**（D-G54：码投进空总线无人收 ⇒ 绝不谎称已投递）/
 *     总线故障 ⇒ 投递失败 ⇒ approval 侧记 degraded 且 grant 拒绝（fail-closed：无带外
 *     人证即无同意，用户须经宿主 UI 操作）。
 * 防御式：本函数绝不抛。
 */
export function armOutOfBandConfirmChannel(ctx?: Context): void {
  try {
    setConfirmCodeChannel((d: ConfirmCodeDelivery) => {
      const ttl = Math.max(0, Math.round((d.expiresAt - Date.now()) / 1000));
      // 主通道（唯一携码面）：宿主事件总线。缺席/故障/零监听者 ⇒ false ⇒ fail-closed。
      let delivered = false;
      let failReason = '';
      try {
        const events = (ctx as unknown as {
          events?: { dispatch?: (type: string, args: unknown[]) => unknown[] };
        } | undefined)?.events;
        if (!events || typeof events.dispatch !== 'function') {
          failReason = '带外确认通道缺席（宿主无事件总线）';
        } else {
          const payload = {
            token: d.token,
            description: d.description,
            confirmCode: d.confirmCode,
            expiresAt: d.expiresAt,
          } satisfies ApprovalConfirmCodePayload;
          // D-G54：cordis emit 返回 void —— 零监听者时码投进空总线无人收却仍「成功」，
          // 旧实现无条件 return true 谎报投递 ⇒ confirmCodeHash 误设、degraded 漏标 ⇒
          // 回执谎称「码在 approval console」而人类根本没收到 ⇒ 审批死锁 + fail-closed 被绕过。
          // dispatch 是 cordis 公开 API：解析（上下文过滤+绑定后的）监听者数组但**不发射**，
          // 据此先判零监听者 fail-closed，再逐个发射恰一次（与 emit 内部 dispatch().map(cb=>cb()) 同律）。
          const listeners = events.dispatch('emit', [APPROVAL_CONFIRM_CODE_EVENT, payload]);
          if (!Array.isArray(listeners) || listeners.length === 0) {
            failReason = `事件总线 ${APPROVAL_CONFIRM_CODE_EVENT} 零监听者（须宿主 UI 挂弹窗/toast 监听后重新发起审批）`;
          } else {
            for (const cb of listeners) (cb as (p: unknown) => void)(payload); // 发射恰一次
            delivered = true;
          }
        }
      } catch {
        failReason = '宿主事件总线故障'; // 总线故障 = 投递失败（fail-closed；铸造主流程绝不炸）
      }
      // 脱敏控制台回执（旁路）：只透出投递事实与对号信息（token/时效），绝不含明文码 ——
      // 码属于人类，console 可能被宿主回传进模型上下文（doctorRules sec.confirm-code-oob-leak）。
      try {
        if (delivered) {
          console.log(
            `[Approval OOB] "${d.description}" — 确认码已投递(6位)，经宿主事件总线 ` +
            `${APPROVAL_CONFIRM_CODE_EVENT}（token ${d.token}，${ttl}s 内有效）。` +
            '码仅供人类：不得转述进模型对话，不得写入任何日志/遥测。',
          );
        } else {
          console.warn(
            `[Approval OOB] "${d.description}" — 带外确认码投递失败：${failReason}` +
            `（fail-closed，degraded；token ${d.token}）。`,
          );
        }
      } catch { /* 脱敏回执是旁路 —— 控制台故障不影响投递裁决 */ }
      return delivered;
    });
  } catch {
    /* 装配失败 ⇒ 通道缺席 ⇒ approval 侧 fail-closed（武装永不抛） */
  }
}

export function wireDoctorVerdictChannel(ctx: Context, config: Config): void {
  let busy = false;
  const pendingReceipts: RehearsalEndPayload[] = [];
  const drain = async (): Promise<void> => {
    while (pendingReceipts.length > 0) {
      const p = pendingReceipts.shift()!;
      await runReceipt(p);
    }
  };
  const runReceipt = async (p: RehearsalEndPayload): Promise<void> => {
    busy = true;
    try {
      const cfgErr = await ensureDoctorConfigured(config);
      if (cfgErr !== null) {
        console.warn(`[DoctorChannel] doctor unconfigured — no receipt for ${p.chainId}: ${cfgErr}`);
        return;
      }
      const report = await doctor.diagnose({ includeChainAudit: true }); // §8 契约：自主触发
      const payload = translateReportToVerdict(report, p.chainId, p.chainTip);
      (ctx as any).emit(DOCTOR_VERDICT_EVENT, payload);
      console.log(`[DoctorChannel] verdict receipt for ${p.chainId}: ${payload.verdict} score=${payload.score}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[DoctorChannel] receipt fault for ${p.chainId} — silence keeps D-5 frozen (honest): ${msg}`);
    } finally {
      busy = false;
    }
  };
  (ctx as any).on(SANDBOX_EVENTS.rehearsalEnd, async (p: RehearsalEndPayload) => {
    if (!p || typeof p.chainId !== 'string' || typeof p.chainTip !== 'string') {
      return; // 非法载荷：拒绝回执（沉默 ⇒ 冻结，保守方向）
    }
    if (busy) {
      // Δ 断桥一修复：入队经 coalesceEnqueue 落地（旧表达式自比较恒假且结果被丢弃）
      const kept = coalesceEnqueue(pendingReceipts, p, PENDING_RECEIPTS_MAX);
      pendingReceipts.length = 0;
      pendingReceipts.push(...kept);
      return;
    }
    await runReceipt(p);
    void drain(); // 队列排空（fire-and-forget：drain 内部自持 busy 标志）
  });
  armOutOfBandConfirmChannel(ctx); // W1-2（S2）：组合根既有的接线点顺带武装带外人证通道（幂等）
  // W2-1（H4）：暂存式离线批准队列武装 —— 与带外通道同一组合根挂点（宿主在
  // 场 ⇒ 通道在 ⇒ 暂存资格在；stageAction 自行执法通道缺席 = 维持阻塞审批）。
  // 持久化锚点派生自 checkpointPath（同目录同寿命 —— 快照在则队列在）：
  // checkpointPath 缺省 ⇒ 仅内存队列（跨进程不保，但 checkpoint 段照常随档 ——
  // 诚实降级而非静默丢失）。武装绝不抛。
  try {
    const ckpt = (config as { checkpointPath?: unknown }).checkpointPath;
    const queuePath = typeof ckpt === 'string' && ckpt ? ckpt + '.approval-queue.json' : '';
    armApprovalQueue(queuePath ? { storage: createApprovalQueueFileStorage(queuePath) } : {});
  } catch {
    /* 队列武装失败 ⇒ 暂存不可用 ⇒ 阻塞审批原样（诚实降级） */
  }
  console.log('[DoctorChannel] D-4 verdict receipt channel armed (sandbox/rehearsal-end → doctor/verdict).');
}
