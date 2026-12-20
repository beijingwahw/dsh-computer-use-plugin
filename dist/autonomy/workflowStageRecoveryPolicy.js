import { canonicalDigest } from '../contentDigest.js';
import { resolveRecoveryTarget } from './workflowRecoveryTarget.js';
import { bindRecoveryAction, recoveryDispatch, stageCanRecover } from './workflowRecoveryDispatch.js';
function actionKey(action) {
    const payload = action.payload;
    const keys = payload && Array.isArray(payload.keys) ? payload.keys : [];
    const target = action.target;
    return JSON.stringify([
        action.kind,
        target?.label ?? '',
        target ? [target.bbox.x0, target.bbox.y0, target.bbox.x1, target.bbox.y1, target.center.x, target.center.y] : null,
        payload?.criterion ?? '',
        payload?.text ?? '',
        keys,
    ]);
}
function criterionOf(ctx, action) {
    const index = action.criterionIndex;
    return typeof index === 'number' && Number.isInteger(index) && index >= 0
        ? ctx.spec.successCriteria[index]
        : undefined;
}
function buildStageDependencyIndex(plan) {
    const indexById = new Map(plan.stages.map((stage, index) => [stage.id, index]));
    const ancestors = new Map();
    const visit = (index, active) => {
        const cached = ancestors.get(index);
        if (cached)
            return cached;
        if (active.has(index))
            return new Set();
        active.add(index);
        const result = new Set();
        for (const id of plan.stages[index]?.dependsOn ?? []) {
            const parent = indexById.get(id);
            if (parent === undefined)
                continue;
            result.add(parent);
            for (const ancestor of visit(parent, active))
                result.add(ancestor);
        }
        active.delete(index);
        ancestors.set(index, result);
        return result;
    };
    for (let index = 0; index < plan.stages.length; index++)
        visit(index, new Set());
    return { indexById, ancestors };
}
function orderRecoverableStages(stale, completed, plan, dependencyIndex) {
    const candidates = [...stale].filter(index => Number.isInteger(index) && index >= 0 && index < plan.stages.length && !completed.has(index));
    const remaining = new Set(candidates);
    const ordered = [];
    // Recover causal roots before dependent stages. This prevents a downstream
    // symptom from consuming the recovery budget while its stale prerequisite is
    // still unresolved. Stable index order remains the tie-breaker for unrelated
    // stages and for malformed host summaries.
    while (remaining.size > 0) {
        const ready = [...remaining].filter(index => {
            const dependencies = plan.stages[index]?.dependsOn ?? [];
            return dependencies.every(id => {
                const stageIndex = dependencyIndex.indexById.get(id);
                return stageIndex === undefined || !remaining.has(stageIndex);
            });
        }).sort((a, b) => a - b);
        const batch = ready.length > 0 ? ready : [...remaining].sort((a, b) => a - b);
        for (const index of batch) {
            remaining.delete(index);
            ordered.push(index);
        }
    }
    return ordered;
}
function buildAction(ctx, recovery) {
    const binding = resolveRecoveryTarget(ctx.snapshot, recovery);
    if (!binding)
        return null;
    const { target, identity } = binding;
    const criterion = criterionOf(ctx, recovery);
    let action;
    if (recovery.kind === 'click') {
        action = {
            kind: 'click',
            target,
            ...(criterion ? { payload: { criterion } } : {}),
            rationale: `工作流阶段失效，按宿主恢复计划点击「${recovery.label}」`,
            expectedEffect: '返回失效阶段或推进到下一阶段',
            utility: 0.9,
            riskTier: 'benign',
        };
    }
    else if (recovery.kind === 'type') {
        action = {
            kind: 'type',
            target,
            payload: { text: recovery.text, clearFirst: true, ...(criterion ? { criterion } : {}) },
            rationale: '工作流阶段失效，按宿主恢复计划键入秘密安全文本',
            expectedEffect: '输入框值精确命中修订判据',
            utility: 0.9,
            riskTier: 'benign',
        };
    }
    else {
        action = {
            kind: 'hotkey',
            payload: { keys: [...recovery.keys], ...(criterion ? { criterion } : {}) },
            rationale: `工作流阶段失效，按宿主恢复计划发送快捷键 ${recovery.keys.join('+')}`,
            expectedEffect: '快捷键送达当前焦点并推进恢复',
            utility: 0.9,
            riskTier: 'benign',
        };
    }
    return { action, identity };
}
function unavailableDecision(reason) {
    return {
        action: {
            kind: 'escalate',
            payload: { reason },
            rationale: '工作流恢复计划未满足执行前提，停止派发并升级',
            expectedEffect: '宿主重新观察或修订恢复计划',
            utility: 0.1,
            riskTier: 'benign',
        },
        uncertain: false,
        degraded: true,
    };
}
const RECOVERY_ACTION_MAX_ATTEMPTS = 2;
export function createWorkflowStageRecoveryPolicy(inner, declaredPlan) {
    const plan = structuredClone(declaredPlan);
    const dependencyIndex = buildStageDependencyIndex(plan);
    const planDigest = canonicalDigest(plan);
    let activeSpecKey = null;
    let activeStageIndex = null;
    let actionIndex = 0;
    let pending = null;
    const completed = new Set();
    const failed = new Set();
    const resetFor = (specKey) => {
        if (activeSpecKey === specKey)
            return;
        activeSpecKey = specKey;
        activeStageIndex = null;
        actionIndex = 0;
        pending = null;
        completed.clear();
        failed.clear();
    };
    return {
        async decide(ctx) {
            const summary = ctx.workflowStages;
            const contract = ctx.stageContract;
            if (!summary)
                return pending ? unavailableDecision('workflow-recovery-state-missing') : inner.decide(ctx);
            const specKey = JSON.stringify([
                ctx.spec.goal,
                ctx.spec.successCriteria,
                (ctx.semanticUpdates ?? []).map(update => update.id),
            ]);
            if (summary.planDrift || (contract && (contract.planDrift || contract.planDigest !== planDigest ||
                contract.taskRevision !== summary.taskRevision)) || (pending?.liveAction && activeSpecKey !== specKey)) {
                return unavailableDecision('workflow-recovery-plan-drift');
            }
            resetFor(specKey);
            if (pending?.liveAction) {
                const dispatched = recoveryDispatch(pending.liveAction);
                const last = ctx.history.at(-1);
                if (!contract || !dispatched?.settled || ctx.history.length !== pending.historyLength + 1 ||
                    last?.action !== pending.liveAction || dispatched.settled.outcome !== last.outcome ||
                    contract.surfaceDigest !== dispatched.binding.surfaceDigest) {
                    return unavailableDecision('workflow-recovery-outcome-unavailable');
                }
                if (!Number.isSafeInteger(ctx.snapshot.takenAt) || ctx.snapshot.takenAt <= dispatched.settled.at) {
                    return unavailableDecision('workflow-recovery-observation-stale');
                }
                if (contract.stages[pending.stageIndex]?.status === 'verified') {
                    completed.add(pending.stageIndex);
                    pending = null;
                }
            }
            const stale = new Set(summary.staleStageIndexes);
            if (pending?.liveAction)
                stale.add(pending.stageIndex);
            const update = ctx.semanticUpdates?.at(-1);
            if (update && update.goal === ctx.spec.goal) {
                const affected = new Set([...(update.invalidate ?? []), ...(update.amendments ?? []).map(item => item.index)]);
                const unmet = new Set(ctx.taskState?.unmetCriteria ?? []);
                const attempted = new Set(ctx.history.map(row => row.action?.payload?.criterion));
                for (const [index, stage] of plan.stages.entries()) {
                    if (!stage.recoveryActions?.length || !stage.exitCriteria.some(i => affected.has(i)))
                        continue;
                    if (stage.exitCriteria.some(i => attempted.has(ctx.spec.successCriteria[i])) &&
                        stage.exitCriteria.some(i => affected.has(i) && unmet.has(ctx.spec.successCriteria[i])))
                        stale.add(index);
                }
            }
            if (!stale.size)
                return inner.decide(ctx);
            const failedStage = [...stale].find(index => failed.has(index));
            if (failedStage !== undefined)
                return unavailableDecision('workflow-recovery-action-failed');
            const recoverable = orderRecoverableStages(stale, completed, plan, dependencyIndex);
            const unrecoverableRoot = recoverable.find(candidate => (plan.stages[candidate]?.recoveryActions ?? []).length > 0 &&
                [...stale].some(root => root !== candidate && !completed.has(root) &&
                    (plan.stages[root]?.recoveryActions ?? []).length === 0 && dependencyIndex.ancestors.get(candidate)?.has(root)));
            if (unrecoverableRoot !== undefined)
                return unavailableDecision('workflow-recovery-root-unavailable');
            if (recoverable.length === 0) {
                pending = null;
                return inner.decide(ctx);
            }
            const stageIndex = recoverable[0];
            const stage = plan.stages[stageIndex];
            const actions = stage.recoveryActions ?? [];
            if (actions.length === 0)
                return inner.decide(ctx);
            if (pending?.liveAction && pending.stageIndex !== stageIndex)
                return unavailableDecision('workflow-recovery-root-changed');
            if (contract && !stageCanRecover(contract, stageIndex))
                return unavailableDecision('workflow-recovery-evidence-unavailable');
            if (ctx.snapshot.popups?.length)
                return unavailableDecision('workflow-recovery-occluded');
            if (activeStageIndex !== stageIndex) {
                activeStageIndex = stageIndex;
                actionIndex = 0;
                pending = null;
            }
            let retry = null;
            if (pending) {
                const last = ctx.history[ctx.history.length - 1];
                if (!last || actionKey(last.action) !== pending.key) {
                    return unavailableDecision('workflow-recovery-outcome-unavailable');
                }
                // A recovery outcome is meaningful only after a newer observation.
                // Reusing the same snapshot can make a delayed or externally handled
                // action appear to have advanced the workflow and chain more actions
                // against stale geometry. Missing or invalid timestamps fail closed.
                const observedAt = ctx.snapshot?.takenAt;
                if (!Number.isSafeInteger(observedAt) || observedAt <= pending.snapshotTakenAt) {
                    return unavailableDecision('workflow-recovery-observation-stale');
                }
                // A matching label is insufficient after a stale-stage recovery. Rebind
                // the pending host action against the current snapshot before accepting
                // its outcome. If the control moved, disappeared, or changed identity,
                // stop instead of advancing a recovery plan on inherited evidence.
                const pendingRecovery = actions[pending.actionIndex];
                const currentPendingAction = pendingRecovery === undefined ? null : buildAction(ctx, pendingRecovery);
                if (currentPendingAction === null) {
                    // A disappeared target has no replacement identity to compare. Keep
                    // the outcome's progress semantics, but require a fresh observation
                    // before the next recovery action can be emitted.
                    if (last.outcome === 'progress')
                        actionIndex = pending.actionIndex + 1;
                    pending = null;
                    return unavailableDecision('workflow-recovery-target-unavailable');
                }
                if (actionKey(currentPendingAction.action) !== pending.key || currentPendingAction.identity !== pending.targetIdentity) {
                    pending = null;
                    return unavailableDecision('workflow-recovery-target-drift');
                }
                if (last.outcome === 'progress') {
                    actionIndex = pending.actionIndex + 1;
                    pending = null;
                }
                else {
                    if (pending.attempts >= RECOVERY_ACTION_MAX_ATTEMPTS) {
                        failed.add(stageIndex);
                        pending = null;
                        return unavailableDecision('workflow-recovery-action-failed');
                    }
                    retry = currentPendingAction;
                    pending.attempts++;
                    actionIndex = pending.actionIndex;
                }
            }
            if (actionIndex >= actions.length) {
                completed.add(stageIndex);
                return inner.decide(ctx);
            }
            const recovery = actions[actionIndex];
            const resolved = retry ?? buildAction(ctx, recovery);
            if (!resolved)
                return unavailableDecision('workflow-recovery-target-unavailable');
            const { action, identity } = resolved;
            if (!Number.isSafeInteger(ctx.snapshot.takenAt) || ctx.snapshot.takenAt < 0 ||
                (contract && ctx.snapshot.takenAt > contract.foldedAt)) {
                return unavailableDecision('workflow-recovery-observation-stale');
            }
            if (contract)
                bindRecoveryAction(action, stageIndex, stage.id, contract);
            pending = {
                ...(contract && { liveAction: action }),
                historyLength: ctx.history.length,
                stageIndex,
                actionIndex,
                key: actionKey(action),
                targetIdentity: identity,
                attempts: pending?.attempts ?? 1,
                snapshotTakenAt: ctx.snapshot.takenAt,
            };
            return { action, uncertain: false, degraded: false };
        },
    };
}
