// src/approval.bypass.ts
// approval 旁路面（W8-B3 自 approval.ts 拆出 —— 代码逐字保持，零漂移）：
// Τ 纪元示范事件观察者 + W3-1（S1）逆转托管钩子。共同律：全部是审批主流程
// 的旁路 —— 观察者/钩子缺席或抛错 ⇒ 异常全吞、零行为（旁路义务：教育与
// 托管故障绝不炸审批主流程）。主账本（approval.ledger.ts）是唯一消费方。
//
// ─── Τ 纪元（干预即教育）：示范事件的动作形状（隐私铁律的铸造点） ───
//
// 人机交互研究的经典事实：用户干预（拒绝/手动接管）是最贵的监督信号，业界 agent
// 全部把它扔掉。Τ 把审批事件变成教育事件：
//   验收式消费成功（consume）= 特权正示范 —— 用户亲自背书且世界验证成功的动作模式
//     （这正是「用户同意的动作真的成了」的铁证，双重证据等级高于任何自动归纳）；
//   用户拒绝（grant=false）= 负示范 —— 这条路用户不让走。
// agent 越被纠正越懂这个用户。教育是旁路：观察者异常全吞，绝不炸审批主流程。
//
// 既有审批语义零变化：观察者缺席 / enableDemonstrations 关 ⇒ 零行为；
// 回调异常全吞（旁路义务 —— 教育失败绝不炸审批主流程）。事件的两个且仅两个
// 发射点：consume 成功（验收通过 = 特权正示范）与 grant(false)（用户否决 =
// 负示范）。revoke 是机械作废而非用户裁决，不发射（拒绝的语义主体在用户）。
import { createHash } from 'node:crypto';
import { reversibilityRegistry } from './riskGate';
import type { ActionShape } from './approval.shapes';
import type { ApprovalAmendment, TargetHint } from './approval.security';
import type { PendingApproval } from './approval.registry';

/** Τ 纪元：示范事件（审批事件的蒸馏载荷） */
export interface DemonstrationEvent {
  kind: 'approval-consumed' | 'approval-denied';
  /** 铸造时快照并脱敏的动作形状；调用方未提供 ⇒ undefined 诚实缺席 */
  actionShape?: ActionShape;
  /** 铸造时快照的屏幕指纹（journal/调用方未提供 ⇒ undefined 诚实缺席） */
  sceneFingerprint?: string;
  /** 令牌的 sha256 前 8 位（隐私铁律：完整令牌不出审批模块） */
  tokenId: string;
  /** W1-2（H1）：本审批携带用户批注（同意但修正计划 / 否决附理由）——
   *  最强负示范信号：用户不得不亲手纠正计划。缺省 undefined 诚实缺席。 */
  amended?: boolean;
  /** W1-2（H1）：批注内容随事件对蒸馏下游可见（skillLibrary 现状忽略额外
   *  字段 ⇒ 零行为；未来蒸馏面可直接消费，无需改发射点）。 */
  amendment?: ApprovalAmendment;
}

/** 示范观察者（null = 缺席 ⇒ 零行为） */
let demoObserver: ((ev: DemonstrationEvent) => void) | null = null;
/** 示范总开关：默认 true；由 config.enableDemonstrations 经
 *  configureDemonstrations 铸入（approvalTools 装配时） */
let demonstrationsEnabled = true;

/** 挂载/卸载示范观察者（fn=null 卸载）。回调异常在发射点全吞。 */
export function setDemonstrationObserver(fn: ((ev: DemonstrationEvent) => void) | null): void {
  demoObserver = fn;
}

/** 示范总开关（config.enableDemonstrations 的模块级铸入面） */
export function configureDemonstrations(enabled: boolean): void {
  demonstrationsEnabled = enabled;
}

/** 教育事件发射（旁路）：tokenId 只出 sha256 前 8 位；观察者异常全吞。
 *  W1-2（H1）：批注在场 ⇒ amended 标注 + 批注内容随行（最强负示范对蒸馏
 *  下游可见）。
 *  W4-3（S5）：示范事件同步喂可逆性分级注册表（旁路的旁路 —— 注册表异常
 *  全吞，且只受 demonstrationsEnabled 总闸约束、不依赖观察者在场：注册表是
 *  内部分级知识，不是外部观察通道）。denial = 用户视此为不可逆的最强证据
 *  （adverse++，Beta 证据门防单事件翻级）；consumed = 特权正示范
 *  （supportive++，后验分母）。 */
export function emitDemonstration(pa: PendingApproval, kind: DemonstrationEvent['kind']): void {
  if (demonstrationsEnabled) {
    try {
      reversibilityRegistry.observeDemonstration({
        kind,
        ...(pa.reversibility?.semantics !== undefined ? { semantics: pa.reversibility.semantics } : {}),
        ...(pa.actionShape?.tool !== undefined ? { tool: pa.actionShape.tool } : {}),
        ...(pa.description !== undefined ? { description: pa.description } : {}),
      });
    } catch {
      /* 旁路义务：分级注册表故障绝不炸审批主流程 */
    }
  }
  if (!demonstrationsEnabled || !demoObserver) return;
  try {
    demoObserver({
      kind,
      // ΠΑΝ-8：载荷一律拷贝出栈 —— 旧实现把 pa.actionShape / pa.amendment 的内部
      // 可变引用直接交给外部观察者（C1-1 L3 同族），观察者原地改写即毒化审批簿记
      //（令牌还挂在 pending 上）。旁路面的契约是「只读观察」，拷贝是该契约的执法。
      ...(pa.actionShape !== undefined ? { actionShape: { ...pa.actionShape } } : {}),
      ...(pa.sceneFingerprint !== undefined ? { sceneFingerprint: pa.sceneFingerprint } : {}),
      tokenId: createHash('sha256').update(pa.token).digest('hex').slice(0, 8),
      amended: pa.amendment ? true : undefined,
      ...(pa.amendment !== undefined ? {
        amendment: {
          ...pa.amendment,
          targetDescriptionDelta: { ...pa.amendment.targetDescriptionDelta },
          actionShapeCorrection: { ...pa.amendment.actionShapeCorrection },
        },
      } : {}),
    });
  } catch {
    /* 旁路义务：教育失败=跳过（此处无下游注记消费方，静默即诚实） */
  }
}

/** W-1 隔离缝的旁路面归零（resetApproval 组合面调用 —— 观察者卸载、开关回
 *  默认 true；config 的铸入由下一次装配重做）。 */
export function resetDemonstrationState(): void {
  demoObserver = null;
  demonstrationsEnabled = true;
}

// ─── W3-1（旗舰 S1 逆转托管）：派发托管钩子 —— beginAttempt 前后，别无他处 ───
//
// S1 把 saga 补偿语义移植到 GUI 物理操作：危险动作派发前必须铸造逆转预案
// （reversalEscrow.mintPlan —— 焦点窗口/前态哈希/剪贴板备份/补偿路径，WAL 先行
// 落盘）；验收失败或用户喊停 ⇒ 按预案自动补偿；补偿失败 ⇒ 升级人工介入报告。
// 本模块只加两个**旁路钩子**，令牌/批注/队列语义零变化：
//   · 派发前置闸门（setDispatchEscrowHook）—— beginAttempt(token, {escrow:{planId}})
//     携托管预案调用时同步校验：无预案/预案无效/令牌错配/TTL 已过 ⇒ false
//     （fail-closed：没有预案就绝无派发预留；不烧预算、不动令牌 —— 拒绝发生在
//     一切簿记变异之前）。缺省不携带 escrow opts 或钩子未注册 ⇒ 零行为
//     （既有调用方与既有测试原样通过）。
//   · 结算钩子（setEscrowSettlementHook）—— consume 成功 ⇒ 'verified'（预案
//     关闭，无需补偿）；attemptFailed ⇒ 'attempt-failed'（触发补偿）。
//     fire-and-forget + 异常全吞（旁路义务：托管故障绝不炸审批主流程）。

/** W3-1（S1）：派发前置闸门的校验请求（beginAttempt 的 opts.escrow 投影） */
export interface DispatchEscrowCheck {
  token: string;
  /** 派发层铸造所得的预案 id（缺席 ⇒ plan-required —— 预案先行铸造的执法点） */
  planId?: string;
  semantics?: string;
  /** 本次派发的 canonical surface（预案声明绑定时必须匹配） */
  surface?: string;
  /** 本次派发的瞬时目标提示（只用于摘要比对，绝不持久化） */
  targetHint?: TargetHint;
}

/** W3-1（S1）：闸门裁决（reason 供派发层组装结构化「人类亲办」指引） */
export type DispatchEscrowVerdict =
  | { ok: true }
  | {
    ok: false;
    reason:
    | 'plan-required'      // 未携带预案 —— 必须先 mintPlan（fail-closed）
    | 'plan-invalid'       // 预案不在场（未知/已结算/内部故障）
    | 'plan-expired'       // 预案 TTL 已过（重铸后再派发）
    | 'plan-token-mismatch' // 预案为另一令牌铸造
    | 'plan-surface-mismatch' // 预案绑定的 surface 与本次派发不同
    | 'plan-target-required'  // 预案绑定目标但本次派发未携 targetHint
    | 'plan-target-mismatch'; // 预案目标摘要与本次派发不同
    detail?: string;
  };

/** beginAttempt 的托管 opts（缺省 undefined ⇒ 零行为 —— 正交性的执法面）。
 *  ΠΑΝ-5：target —— 兑换时点的目标提示（携带绑定的令牌强制比对；不携带
 *  绑定的令牌 ⇒ 此字段零行为 —— 兼容律）。 */
export interface BeginAttemptOpts {
  escrow?: { planId?: string; semantics?: string; surface?: string; targetHint?: TargetHint };
  target?: TargetHint;
}

/** 派发前中止：调用方必须掌握“物理写点尚未开始”的结构化事实，不能用 reason 猜测。 */
export interface AbortPreDispatchOpts {
  /** 本次调用铸造的预案；无预案的普通审批流可缺席。 */
  planId?: string;
  /** 仅本调用确实经 beginAttempt 持有时为 true，避免释放其他调用的预留。 */
  releaseReservation: boolean;
  reason?: string;
}

/** 派发前置闸门（null = 未注册 ⇒ beginAttempt 的托管面缺席，零行为） */
let dispatchEscrowHook: ((check: DispatchEscrowCheck) => DispatchEscrowVerdict) | null = null;
/** 结算判决：派发前中止必须与真实派发失败分开，后者仍触发补偿。 */
export type EscrowSettlementVerdict = 'verified' | 'attempt-failed' | 'aborted-pre-dispatch';
/** 结算钩子（null = 未注册）。派发前中止携 planId 时只关闭该预案，避免误关同令牌的新预案。 */
let escrowSettlementHook: ((
  token: string,
  verdict: EscrowSettlementVerdict,
  reason?: string,
  planId?: string,
) => void) | null = null;
/** 最近一次托管拦截（透明化面 —— 派发层组装拒绝指引的事实源） */
let lastEscrowBlock: EscrowBlockInfo | null = null;

/** ΠΑΝ-8：托管闸门武装探针（reversalEscrow.arm 注册 hook 后为 true）——
 *  「闸门已武装 ⇒ 不可逆动作绝无裸派发」反向验证的事实源。 */
export function escrowGateArmed(): boolean {
  return dispatchEscrowHook !== null;
}

/** 挂载/卸载派发前置闸门（fn=null 卸载）。钩子由 reversalEscrow.arm 单点注册。 */
export function setDispatchEscrowHook(fn: ((check: DispatchEscrowCheck) => DispatchEscrowVerdict) | null): void {
  dispatchEscrowHook = fn;
}

/** 挂载/卸载结算钩子（fn=null 卸载）。钩子内的一切异常由发射点全吞。 */
export function setEscrowSettlementHook(fn: ((
  token: string,
  verdict: EscrowSettlementVerdict,
  reason?: string,
  planId?: string,
) => void) | null): void {
  escrowSettlementHook = fn;
}

/** 最近一次托管拦截的透明化（派发层把 reason 组装进 ACTION_REQUIRED 指引） */
export interface EscrowBlockInfo {
  token: string;
  planId?: string;
  semantics?: string;
  reason: 'plan-required' | 'plan-invalid' | 'plan-expired' | 'plan-token-mismatch'
    | 'plan-surface-mismatch' | 'plan-target-required' | 'plan-target-mismatch';
  detail?: string;
  at: number;
}

/** 最近一次托管拦截（无拦截 ⇒ null；仅最近一条 —— 透明化面，非审计面） */
export function escrowBlockOf(): EscrowBlockInfo | null {
  return lastEscrowBlock;
}

/** W3-1（S1）：结算钩子发射（旁路义务 —— 异常全吞，绝不炸审批主流程）。
 *  verified：consume 成功（世界出现预期变化 —— 预案关闭，无需补偿）；
 *  attempt-failed：attemptFailed（验收失败 —— 触发托管补偿）。钩子内部
 *  fire-and-forget，无在途预案时 no-op（普通审批流零参与 —— 正交性）。 */
export function fireEscrowSettlement(
  token: string,
  verdict: EscrowSettlementVerdict,
  reason?: string,
  planId?: string,
): void {
  if (escrowSettlementHook === null) return;
  try {
    escrowSettlementHook(token, verdict, reason, planId);
  } catch {
    /* 旁路义务：托管结算故障绝不炸审批主流程 */
  }
}

/** W3-1（S1）：派发前置闸门（W8-B3 拆分缝 —— 原为 beginAttempt 体内的守卫块，
 *  逐字提取；返回 true = 拦截（fail-closed 拒绝），false = 放行/零行为）。
 *  「没有逆转预案就绝无派发预留」的执法点。策略表查不到补偿路径的拒绝发生在
 *  铸造面（reversalEscrow.mintPlan fail-closed），此处兜底的是「跳过铸造直接派发」
 *  的路径：钩子未注册或不携预案 ⇒ 零行为；携预案但预案无效/错配 ⇒
 *  记 lastEscrowBlock 并拦截（拒绝置于一切簿记变异之前 —— 不烧预算与令牌）。
 *  ΠΑΝ-8（bypass 面复审 · M6 死闸门复活）：requirePlan=true 时「闸门已武装而
 *  调用方裸派发」不再零行为放行 —— 旧实现里 escrow===undefined ⇒ 直接 false
 *  （放行），而全部生产调用点（clickMouse/clickElement/replayActions）都不携
 *  escrow opts，托管前置闸门沦为纯配置摆设：enableReversibilityLanes 开启
 *  （hook 已注册）+ 令牌携带 irreversible 分级 + 裸调用 ⇒ 现在记 lastEscrowBlock
 *  并拦截（reason='plan-required'，方向与 mintPlan 同律 —— fail-closed）。
 *  兼容律：hook 未注册（缺省部署）或令牌非 irreversible 携带 ⇒ 行为逐位不变。 */
export function escrowBlockedByGate(token: string, escrow: BeginAttemptOpts['escrow'], requirePlan = false): boolean {
  if (dispatchEscrowHook === null) return false;
  if (escrow === undefined) {
    if (requirePlan) {
      // ΠΑΝ-8：反向验证 —— 闸门已武装的部署里，不可逆动作的裸派发（未铸预案、
      // 也未携预案调用）是「配置承诺了保护、运行时实际没有」的 fail-open 缝。
      lastEscrowBlock = {
        token,
        reason: 'plan-required',
        detail: 'irreversible-carry token dispatched without any escrow plan while the escrow gate is armed — naked dispatch refused (ΠΑΝ-8)',
        at: Date.now(),
      };
      return true;
    }
    return false;
  }
  let verdict: DispatchEscrowVerdict;
  try {
    verdict = dispatchEscrowHook({
      token: String(token ?? ''),
      planId: escrow.planId,
      semantics: escrow.semantics,
      ...(escrow.surface !== undefined ? { surface: escrow.surface } : {}),
      ...(escrow.targetHint !== undefined ? { targetHint: escrow.targetHint } : {}),
    });
  } catch {
    verdict = { ok: false, reason: 'plan-invalid', detail: 'escrow gate threw — failing closed' };
  }
  if (!verdict.ok) {
    lastEscrowBlock = {
      token: String(token ?? ''),
      planId: escrow.planId,
      semantics: escrow.semantics,
      reason: verdict.reason,
      ...(verdict.detail !== undefined ? { detail: verdict.detail } : {}),
      at: Date.now(),
    };
    return true;
  }
  return false;
}

/** W-1 隔离缝的托管面归零（resetApproval 组合面调用 —— 托管面回「未武装」
 *  默认；生产由 reversalEscrow.arm 重接）。 */
export function resetEscrowState(): void {
  dispatchEscrowHook = null;
  escrowSettlementHook = null;
  lastEscrowBlock = null;
}
