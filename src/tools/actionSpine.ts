// Frontier Action Spine: shared safety, evidence, and settlement primitives for
// every physical action tool. Default behavior is preserved by moving existing
// implementations verbatim behind one typed module.
import type { Config } from '../config';
import { approval, type RawActionShape } from '../approval';
import { readTextAny } from '../textReader';
import * as physicalBackend from '../physicalBackend';
import {
  reversibilityRegistry,
  dispatchLaneFor,
  type ReversibilityVerdict,
  type DispatchLane,
} from '../riskGate';
import { reversalEscrow } from '../reversalEscrow';
import type { ActionGateKind, NotaryEvidence } from './actionGate';

export interface AmendmentOutcome {
  x?: number;
  y?: number;
  target_description?: string;
  stamp?: {
    applied: true;
    note: string;
    corrected: Record<string, unknown>;
    ignored_out_of_range?: string[];
  };
}

/** Consume a user amendment before gate evaluation; failures mean no amendment. */
export function consumeApprovalAmendment(
  token: string | undefined,
  plan: { tool: string; x?: number; y?: number; surface?: string; target_description?: string },
): AmendmentOutcome {
  if (!token) return {};
  try {
    const patched = approval.applyAmendment(token, plan);
    const corrected: Record<string, unknown> = {};
    const ignored: string[] = [];
    let px: number | undefined;
    let py: number | undefined;
    let pd: string | undefined;
    if (typeof patched.x === 'number' && Number.isFinite(patched.x)) {
      if (patched.x < 0 || patched.x > 1) ignored.push(`x=${patched.x}`);
      else if (patched.x !== plan.x) { px = patched.x; corrected.x = patched.x; }
    }
    if (typeof patched.y === 'number' && Number.isFinite(patched.y)) {
      if (patched.y < 0 || patched.y > 1) ignored.push(`y=${patched.y}`);
      else if (patched.y !== plan.y) { py = patched.y; corrected.y = patched.y; }
    }
    if (typeof patched.target_description === 'string' && patched.target_description
      && patched.target_description !== plan.target_description) {
      pd = patched.target_description;
      corrected.target_description = pd;
    }
    if (px === undefined && py === undefined && pd === undefined) return {};
    const am = approval.amendmentOf(token);
    return {
      x: px, y: py, target_description: pd,
      stamp: {
        applied: true,
        note: am?.note ?? '',
        corrected,
        ...(ignored.length > 0 ? { ignored_out_of_range: ignored } : {}),
      },
    };
  } catch {
    return {};
  }
}

/** Redeem a granted approval with the same target hint used by validation. */
export function redeemApprovalWithHint(
  token: string,
  hint?: RawActionShape,
  planId?: string,
): boolean {
  try {
    if (approval.consume(token, hint, planId)) return true;
  } catch { /* 兑换异常与拒绝同路结算，释放在途预留 */ }
  try {
    approval.attemptFailed(token, 'approval-redemption-failed', planId);
  } catch { /* 结算自身故障不穿透执行器 */ }
  return false;
}

export type LaneGateResult =
  | { applied: false; reason: 'disabled' | 'unknown-semantics' }
  | {
      applied: true;
      verdict: ReversibilityVerdict;
      lane: DispatchLane;
      escrowPlanId?: string;
      surface?: string;
      targetBound?: boolean;
      blocked: string | null;
    };

/** Independent OCR/UIA evidence used by the notarization lock. */
export const notaryEvidence = {
  channelsAvailable(config: Config): { ocr: boolean; structural: boolean } {
    return {
      ocr: notaryOcrAvailable(config),
      structural: notaryStructuralAvailable(config),
    };
  },
  async readOcrLabel(config: Config, nx: number, ny: number): Promise<string | null> {
    if (!notaryOcrAvailable(config)) return null;
    try {
      const r = Math.min(0.25, Math.max(0.05, config.regionVerifyRadius > 0 ? config.regionVerifyRadius : 0.15));
      const left = Math.max(0, nx - r);
      const top = Math.max(0, ny - r);
      const width = Math.min(1 - left, r * 2);
      const height = Math.min(1 - top, r * 2);
      if (width < 0.005 || height < 0.005) return null;
      // 待服务端补该 API 后此处可改吃票据；当前 readTextAny 只收 region，必须自截。
      const result = await readTextAny({ x: left, y: top, width, height }, config.ocrLang);
      const text = (result.text ?? '').replace(/\s+/g, ' ').trim();
      return text ? text.slice(0, 200) : null;
    } catch {
      return null;
    }
  },
  async readStructuralName(config: Config, nx: number, ny: number): Promise<string | null> {
    if (!notaryStructuralAvailable(config)) return null;
    try {
      const hit = await physicalBackend.hitTest(nx, ny);
      if (!hit?.available) return null;
      const name = (hit.name ?? '').trim();
      return name ? name.slice(0, 120) : null;
    } catch {
      return null;
    }
  },
};

function notaryOcrAvailable(config: Config): boolean {
  return config.enableOcr === true && !config.dryRun;
}

function notaryStructuralAvailable(config: Config): boolean {
  return config.enableInteractivityProbe === true
    && !config.dryRun
    && physicalBackend.healthSnapshot() !== null;
}

export function notaryAnchorOf(
  verdict: 'engaged' | 'degraded' | undefined,
  evidence: NotaryEvidence | undefined,
  note?: string,
): Record<string, unknown> | undefined {
  if (verdict === undefined) return undefined;
  return {
    verdict,
    ocr_label: evidence?.ocrLabel ? evidence.ocrLabel.slice(0, 80) : '(absent)',
    structural_name: evidence?.structuralName ?? '(absent)',
    note: note || undefined,
  };
}

/** Select a dispatch lane and mint an escrow plan when required. Never throws. */
export async function gateByReversibility(
  config: { enableReversibilityLanes?: boolean },
  intent: {
    tool: string;
    description?: string;
    approvalToken?: string;
    enforceEscrow?: boolean;
    surface?: string;
    targetHint?: RawActionShape;
  },
): Promise<LaneGateResult> {
  try {
    if (config?.enableReversibilityLanes !== true) return { applied: false, reason: 'disabled' };
    const verdict = reversibilityRegistry.classify({
      tool: intent.tool,
      description: intent.description,
    });
    if (verdict.semantics === 'unknown') {
      return { applied: false, reason: 'unknown-semantics' };
    }
    const lane = dispatchLaneFor(verdict.level);
    if (lane.humanExecution) {
      return {
        applied: true, verdict, lane, blocked: JSON.stringify({
          status: 'ACTION_REQUIRED',
          state_anchor: {
            reason: 'reversibility-human-lane',
            reversibility: {
              level: verdict.level,
              semantics: verdict.semantics,
              source: verdict.source,
              lane: lane.lane,
              note: lane.note,
            },
          },
          next_step: 'IRREVERSIBLE by classification: an action whose effect cannot be undone must be performed ' +
            'by the HUMAN personally. Relay to the user what needs to be done and where; do NOT retry automated ' +
            'dispatch for this intent while reversibility lanes are enabled.',
        }, null, 2),
      };
    }
    if (lane.requiresEscrowPlan && intent.enforceEscrow) {
      const minted = await reversalEscrow.mintPlan({
        semantics: verdict.semantics,
        ...(intent.description !== undefined ? { description: intent.description } : {}),
        ...(intent.approvalToken !== undefined ? { approvalToken: intent.approvalToken } : {}),
        ...(intent.surface !== undefined ? { surface: intent.surface } : {}),
        ...(intent.targetHint !== undefined ? { targetHint: intent.targetHint } : {}),
        tool: intent.tool,
      });
      if (!minted.ok) {
        return {
          applied: true, verdict, lane,
          blocked: JSON.stringify({
            status: 'ACTION_REQUIRED',
            state_anchor: {
              reason: 'reversibility-escrow-unavailable',
              reversibility: {
                level: verdict.level,
                semantics: verdict.semantics,
                lane: lane.lane,
                mint_failure: minted.reason,
              },
              note: minted.detail ?? 'no hosted compensation plan could be minted — fail-closed',
            },
            next_step: 'COMPENSABLE action without a mintageable reversal plan: dispatch refused (fail-closed). ' +
              'The HUMAN must perform this action personally, or the deployment must extend the compensation ' +
              'strategy table for this semantics.',
          }, null, 2),
        };
      }
      return {
        applied: true, verdict, lane,
        escrowPlanId: minted.plan.planId,
        ...(minted.plan.surface !== undefined ? { surface: minted.plan.surface } : {}),
        ...(minted.plan.targetDigest !== undefined ? { targetBound: true } : {}),
        blocked: null,
      };
    }
    return { applied: true, verdict, lane, blocked: null };
  } catch {
    return { applied: false, reason: 'disabled' };
  }
}

export function laneAnchorOf(gate: LaneGateResult): Record<string, unknown> | undefined {
  if (!gate.applied) return undefined;
  return {
    level: gate.verdict.level,
    semantics: gate.verdict.semantics,
    lane: gate.lane.lane,
    ...(gate.escrowPlanId !== undefined ? { escrow_plan: gate.escrowPlanId } : {}),
    ...(gate.surface !== undefined ? { surface: gate.surface } : {}),
    ...(gate.targetBound === true ? { target_bound: true } : {}),
  };
}

export interface ActionAttemptReservation {
  reserved: boolean;
  reason?: 'attempt-in-flight-or-budget-exhausted';
}

/** Atomically reserve one approved physical attempt before dispatch. */
export function reserveActionAttempt(input: {
  token?: string;
  dangerous: boolean;
  targetHint?: RawActionShape;
  escrowPlanId?: string;
  escrowSemantics?: string;
}): ActionAttemptReservation {
  if (!input.dangerous || !input.token) return { reserved: true };
  const ok = approval.beginAttempt(input.token, {
    ...(input.targetHint ? { target: input.targetHint } : {}),
    ...(input.escrowPlanId ? { escrow: { planId: input.escrowPlanId, ...(input.escrowSemantics ? { semantics: input.escrowSemantics } : {}) } } : {}),
  });
  return ok
    ? { reserved: true }
    : { reserved: false, reason: 'attempt-in-flight-or-budget-exhausted' };
}

export type ActionSettlementVerdict =
  | 'not-applicable'
  | 'aborted-pre-dispatch'
  | 'consumed'
  | 'redemption-failed'
  | 'attempt-registered';

export interface ActionSettlementResult {
  verdict: ActionSettlementVerdict;
  remainingAttempts?: number;
  reArmedMs?: number;
  reason?: string;
}

export interface ActionSettlementInput {
  token?: string;
  dangerous: boolean;
  targetHint?: RawActionShape;
  escrowPlanId?: string;
  reservationHeld: boolean;
  dispatched: boolean;
  worldVerified: boolean | null;
  verificationAvailable: boolean;
  dryRun: boolean;
  verifyActions: boolean;
  allowUnverifiedDangerous: boolean;
  failureReason?: string;
}

/**
 * Settle an approved attempt exactly once. Verified world effects consume the
 * token; no-effect/uncertain failures release the reservation for retry. The
 * only dispatch-consumed path is the historical dry-run or double-key escape.
 */
export function settleActionAttemptDetailed(input: ActionSettlementInput): ActionSettlementResult {
  if (!input.dangerous || !input.token) return { verdict: 'not-applicable' };
  if (!input.dispatched) {
    approval.abortPreDispatch(input.token, {
      ...(input.escrowPlanId ? { planId: input.escrowPlanId } : {}),
      releaseReservation: input.reservationHeld,
      reason: input.failureReason ?? 'pre-dispatch-aborted',
    });
    return { verdict: 'aborted-pre-dispatch' };
  }
  if (input.worldVerified === true) {
    return { verdict: redeemApprovalWithHint(input.token, input.targetHint, input.escrowPlanId) ? 'consumed' : 'redemption-failed' };
  }
  if (!input.verificationAvailable && (input.dryRun || (!input.verifyActions && input.allowUnverifiedDangerous))) {
    return { verdict: redeemApprovalWithHint(input.token, input.targetHint, input.escrowPlanId) ? 'consumed' : 'redemption-failed' };
  }
  const failed = approval.attemptFailed(
    input.token,
    input.failureReason ?? 'dispatched action lacked verified world effect',
    input.escrowPlanId,
  );
  return {
    verdict: 'attempt-registered',
    remainingAttempts: failed.remainingAttempts,
    reArmedMs: failed.reArmedMs,
    ...(failed.reason ? { reason: failed.reason } : {}),
  };
}

export function settleActionAttempt(input: ActionSettlementInput): ActionSettlementVerdict {
  return settleActionAttemptDetailed(input).verdict;
}

export interface ActionSpineHooks<T> {
  token?: string;
  dangerous: boolean;
  targetHint?: RawActionShape;
  escrowPlanId?: string;
  escrowSemantics?: string;
  dryRun: boolean;
  verifyActions: boolean;
  allowUnverifiedDangerous: boolean;
  beforeDispatch?: () => Promise<void>;
  dispatch: () => Promise<T>;
  verify?: () => Promise<boolean | null>;
}

export interface ActionSpineOutcome<T> {
  ok: boolean;
  dispatched: boolean;
  value?: T;
  settlement: ActionSettlementVerdict;
  error?: string;
}

/** Typed physical-action lifecycle shared by live tools and future adapters. */
export async function runActionSpine<T>(hooks: ActionSpineHooks<T>): Promise<ActionSpineOutcome<T>> {
  try {
    await hooks.beforeDispatch?.();
  } catch (error) {
    return {
      ok: false,
      dispatched: false,
      settlement: settleActionAttempt({
        token: hooks.token,
        dangerous: hooks.dangerous,
        targetHint: hooks.targetHint,
        escrowPlanId: hooks.escrowPlanId,
        reservationHeld: false,
        dispatched: false,
        worldVerified: null,
        verificationAvailable: false,
        dryRun: hooks.dryRun,
        verifyActions: hooks.verifyActions,
        allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
        failureReason: error instanceof Error ? error.message : String(error),
      }),
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const reservation = reserveActionAttempt({
    token: hooks.token,
    dangerous: hooks.dangerous,
    targetHint: hooks.targetHint,
    escrowPlanId: hooks.escrowPlanId,
    escrowSemantics: hooks.escrowSemantics,
  });
  if (!reservation.reserved) {
    if (hooks.escrowPlanId !== undefined) {
      settleActionAttempt({
        token: hooks.token,
        dangerous: hooks.dangerous,
        targetHint: hooks.targetHint,
        escrowPlanId: hooks.escrowPlanId,
        reservationHeld: false,
        dispatched: false,
        worldVerified: null,
        verificationAvailable: false,
        dryRun: hooks.dryRun,
        verifyActions: hooks.verifyActions,
        allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
        failureReason: reservation.reason ?? 'reservation-denied',
      });
    }
    return { ok: false, dispatched: false, settlement: 'aborted-pre-dispatch', error: reservation.reason };
  }
  let value: T;
  try {
    value = await hooks.dispatch();
  } catch (error) {
    return {
      ok: false,
      dispatched: true,
      settlement: settleActionAttempt({
        token: hooks.token,
        dangerous: hooks.dangerous,
        targetHint: hooks.targetHint,
        escrowPlanId: hooks.escrowPlanId,
        reservationHeld: true,
        dispatched: true,
        worldVerified: false,
        verificationAvailable: true,
        dryRun: hooks.dryRun,
        verifyActions: hooks.verifyActions,
        allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
        failureReason: error instanceof Error ? error.message : String(error),
      }),
      error: error instanceof Error ? error.message : String(error),
    };
  }
  let worldVerified: boolean | null = null;
  if (!hooks.dryRun && hooks.verify !== undefined) {
    try {
      worldVerified = await hooks.verify();
    } catch {
      worldVerified = null;
    }
  }
  const settlement = settleActionAttempt({
    token: hooks.token,
    dangerous: hooks.dangerous,
    targetHint: hooks.targetHint,
    escrowPlanId: hooks.escrowPlanId,
    reservationHeld: true,
    dispatched: true,
    worldVerified,
    verificationAvailable: !hooks.dryRun && hooks.verify !== undefined,
    dryRun: hooks.dryRun,
    verifyActions: hooks.verifyActions,
    allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
  });
  return { ok: true, dispatched: true, value, settlement };
}
