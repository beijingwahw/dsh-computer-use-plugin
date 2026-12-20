// Trusted pre-dispatch compensation planning for replay steps.
// Replay input never supplies a plan id; the only source is a fresh mint for
// the current validated step, token, and invocation.
import { gateByReversibility, laneAnchorOf } from './tools/actionSpine.js';
import { SAFETY_GATE_BLOCK } from './tools/actionGate.js';
import { replayDescriptionOf, replayTargetHintOf } from './replayCore.js';
/** Mint an invocation-local exact plan when replay lanes and lifecycle are both enabled. */
export async function prepareReplayCompensation(input) {
    if (!input.lifecycleEnabled || !input.dangerous || !input.token || input.dryRun
        || input.config?.enableReversibilityLanes !== true) {
        return { ok: true };
    }
    const laneGate = await gateByReversibility(input.config, {
        tool: input.tool,
        description: replayDescriptionOf(input.tool, input.args),
        approvalToken: input.token,
        enforceEscrow: true,
        targetHint: replayTargetHintOf(input.tool, input.args),
    });
    const reversibilityLane = laneAnchorOf(laneGate);
    if (!laneGate.applied) {
        return {
            ok: false,
            laneGate,
            ...(reversibilityLane ? { reversibilityLane } : {}),
            reason: `reversibility-${laneGate.reason}`,
        };
    }
    if (laneGate.blocked !== null) {
        return { ok: false, laneGate, reversibilityLane, reason: 'reversibility-blocked' };
    }
    if (laneGate.escrowPlanId === undefined) {
        return { ok: false, laneGate, reversibilityLane, reason: 'compensation-plan-required' };
    }
    return {
        ok: true,
        laneGate,
        escrowPlanId: laneGate.escrowPlanId,
        escrowSemantics: laneGate.verdict.semantics,
        reversibilityLane,
    };
}
export function replayCompensationFailureLine(binding) {
    return `FAILED: [${SAFETY_GATE_BLOCK}] replay compensation ${binding.reason ?? 'unavailable'}`;
}
