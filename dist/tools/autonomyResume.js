// src/tools/autonomyResume.ts
// 纪元 Σ（Σ-3 断点续跑）：autonomy_resume 元工具 —— 自主任务中断后凭 token
// 恢复续跑。血脉：autonomous_run 每次运行经 PilotStore 铸档（begin → 步级
// recordStep → 终局 finish），终局非 achieved 的锚点携带 resume_token；
// 本工具 load 该档案 → 以 record.goal 重铸 GoalSpec + 判据账回放（已 met/violated
// 的判据逐条 recordCriterion 重建；met 是待复核主张，终局仍须同帧 OCR 再证真）
// → runPilotLoop（与 autonomous_run 同一套栈组装/进化/锚点契约）。
// 门控：autonomyEnabled（与 autonomous_run 同门）；deps 注入口（RuntimeDeps）
// 供全离线测试；绝不抛异常。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { toolErr } from '../toolResult.js';
import { GoalStateMachine } from '../autonomy/index.js';
import { runPilotLoop, pilotStoreFor, workflowRecoveryRefusal } from './autonomousRun.js';
import { resolveFinalStateObserver } from '../autonomy/finalStateObserver.js';
const ACTION_KINDS = new Set([
    'click', 'type', 'scroll', 'hotkey', 'drag', 'inspect',
    'ask_vlm', 'zoom_inspect', 'switch_window', 'recall_skill', 'macro', 'mcp_invoke', 'cli_invoke', 'wait', 'escalate', 'declare',
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit',
]);
function restoreOutcome(outcome) {
    return outcome === 'progress' || outcome === 'no_effect' || outcome === 'regress' || outcome === 'error'
        ? outcome
        : 'error';
}
/** 摘要只恢复策略/审计消费的动作身份与判据身份，不伪造坐标、键入文本或可执行 payload。 */
function restoreTrajectory(trajectory) {
    return trajectory.map(summary => {
        const kind = ACTION_KINDS.has(summary.kind)
            ? summary.kind
            : 'declare';
        const action = {
            kind,
            ...(summary.label !== undefined ? {
                target: {
                    bbox: { x0: 0, y0: 0, x1: 0, y1: 0 },
                    center: { x: 0, y: 0 },
                    label: summary.label,
                },
            } : {}),
            rationale: summary.rationale ?? '',
            ...(summary.criterion !== undefined ? { payload: { criterion: summary.criterion } } : {}),
            expectedEffect: '',
            utility: 0,
            riskTier: summary.effectiveRiskTier ?? summary.riskTier ?? 'benign',
        };
        return {
            stepIndex: summary.stepIndex,
            action,
            outcome: restoreOutcome(summary.outcome),
            snapshotDhash: summary.snapshotDhash ?? null,
            at: summary.at,
            ...(summary.effectiveRiskTier !== undefined ? { effectiveRiskTier: summary.effectiveRiskTier } : {}),
        };
    });
}
/**
 * 判据回放（GoalStateMachine 无 restore —— 逐条 recordCriterion 即 restore）：
 * 已 met/violated 的判据仅在相同 criterion 文本对位成功后回放；文本不一致
 * 绝不按序号授权（steer 修订即新主张，旧证据不得跨文本复用）。回放 met 只
 * 重建历史主张，派发终局前由同帧 OCR 重新证真；缺席或不可读即撤回。unverified
 * 不回放（新机生而 unverified）。回放异常整段吞掉（绝不炸续跑）。
 */
function replayCriteria(machine, criteriaStatus) {
    try {
        if (!Array.isArray(criteriaStatus) || criteriaStatus.length === 0)
            return;
        let live = [];
        try {
            live = machine.progress.criteriaStatus;
        }
        catch {
            return;
        }
        criteriaStatus.forEach((cs, i) => {
            if (cs === null || typeof cs !== 'object')
                return;
            if (typeof cs.criterion !== 'string')
                return;
            if (cs.status !== 'met' && cs.status !== 'violated')
                return;
            const sameIndex = live[i]?.criterion === cs.criterion;
            const idx = sameIndex ? i : live.findIndex(c => c.criterion === cs.criterion);
            if (idx >= 0)
                machine.recordCriterion(idx, cs.status);
        });
    }
    catch {
        /* 回放异常吞掉 —— 新机保持全 unverified，靠本轮证据重新核判（诚实降级） */
    }
}
/** 档案 goal 快照 + 已验证的最新判据账 → 重铸 GoalSpec（判据账是 steer 修订后的权威文本） */
function reforgeSpec(goal, latestCriteria) {
    const spec = {
        goal: typeof goal.goal === 'string' ? goal.goal : '',
        successCriteria: latestCriteria,
    };
    const failure = Array.isArray(goal.failureCriteria)
        ? goal.failureCriteria.filter((f) => typeof f === 'string' && f.trim() !== '')
        : [];
    if (failure.length > 0)
        spec.failureCriteria = failure;
    if (typeof goal.maxSteps === 'number' && Number.isFinite(goal.maxSteps)) {
        spec.maxSteps = goal.maxSteps;
    }
    if (typeof goal.timeBudgetSec === 'number' && Number.isFinite(goal.timeBudgetSec)) {
        spec.timeBudgetSec = goal.timeBudgetSec;
    }
    return spec;
}
export function createAutonomyResumeTool(config, deps = {}, systemDeps = {}) {
    const resolvedSystemDeps = {
        ...systemDeps,
        getInputHolds: systemDeps.getInputHolds ?? deps.inputHolds?.getInputHolds ?? (() => system.getInputHolds()),
    };
    const runtimeDeps = {
        ...deps,
        finalStateObserver: resolveFinalStateObserver(config, deps.finalStateObserver, resolvedSystemDeps),
    };
    return defineTool({
        name: 'autonomy_resume',
        description: 'Resumes an INTERRUPTED autonomous run from its resume_token: reloads the pilot record ' +
            '(goal spec + criteria ledger + trajectory so far + bounded consumed semantic-update history + ' +
            'bounded semantic seen-id ledger), ' +
            'forges a fresh GoalStateMachine from the ' +
            'latest criterion ledger (steer amendments included) with the already-met/violated criteria ' +
            'REPLAYED only when their text still matches (replayed met remains a claim until the same final ' +
            'screen OCR re-verifies every criterion; missing/unreadable evidence revokes met), ' +
            'restores the semantic-update history only into policy context and its separate seen-id ledger ' +
            '(up to 4096 IDs; never reapplies updates or acknowledges them again), then drives the same ' +
            'autonomous loop (perceive -> judge -> constitution -> execute -> verify -> evolve) under the ' +
            'SAME token — steps and trajectory keep accumulating in the record. ' +
            'Fresh budgets are granted per resume (maxSteps counts steps of THIS continuation, wall-clock restarts). ' +
            'Use the resume_token anchor field of a resumable autonomous_run. Completed runs, host-bound application ' +
            'choices and runs with an unconfirmed live commit cannot be resumed.',
        parameters: {
            token: {
                type: 'string',
                required: true,
                description: 'Resume token from a previous autonomous_run anchor (resume_token field), e.g. "AUTO-1a2b3c4d".',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            try {
                // 门卫：与 autonomous_run 同门（buildAllTools 挂载门之外的纵深防御）
                if (!config.autonomyEnabled) {
                    return toolErr('autonomy_resume unavailable.', 'Autonomy is disabled (set autonomyEnabled: true in config to mount this tool).', 'Enable autonomyEnabled in cordis.yml, or drive the loop yourself with take_screenshot + click_mouse.');
                }
                const token = typeof args.token === 'string' ? args.token.trim() : '';
                if (!token) {
                    return toolErr('autonomy_resume validation failed.', 'Empty token argument.', 'Pass the resume_token from a resumable autonomous_run anchor.');
                }
                const store = pilotStoreFor(config);
                const claim = store.acquireResume(token);
                if (!claim.ok) {
                    return toolErr(claim.reason === 'busy' ? 'autonomy_resume is already in progress.' : 'autonomy_resume validation failed.', claim.reason === 'busy'
                        ? `Pilot run '${token}' is busy: ${claim.detail}.`
                        : `Could not lock pilot run '${token}': ${claim.detail}.`, claim.reason === 'busy'
                        ? 'Wait for the active resume to finish, then retry. If its process crashed, confirm the owner is gone ' +
                            'before removing the exact lock file named in the error; a stale lock is never bypassed automatically.'
                        : 'Check autonomy trace storage permissions and retry; no action was executed.');
                }
                try {
                    if (!store.refreshRecord(token)) {
                        return toolErr('autonomy_resume failed.', `Could not refresh pilot run '${token}' from authoritative storage: ${store.lastError ?? 'storage unavailable'}.`, 'Check autonomy trace storage permissions and retry; the cached snapshot was not used and no action was executed.');
                    }
                    // 载档：与 autonomous_run 同一血脉（tracePath 空 ⇒ 内存档；非空 ⇒ 落盘重放）
                    const record = store.load(token);
                    if (!record) {
                        return toolErr('autonomy_resume failed.', `No pilot run found for token '${token}'.`, 'Use the resume_token from a resumable autonomous_run anchor. ' +
                            'If the run started in ANOTHER process, set autonomyTracePath in config so records persist to disk.');
                    }
                    const recoveryRefusal = workflowRecoveryRefusal(record);
                    if (recoveryRefusal)
                        return recoveryRefusal;
                    if (record.corruption) {
                        return toolErr('autonomy_resume validation failed.', `Pilot run '${token}' is corrupt: ${record.corruption}.`, 'Start a fresh autonomous_run with explicit success_criteria; refusing this token avoids ' +
                            'replaying incomplete evidence or silently restoring superseded criteria.');
                    }
                    if (record.applicationChoice) {
                        return toolErr('Resume refused.', 'A host-bound application choice is single-use.', 'Use the host read-only operation lookup. Do not replay this choice.', record.browserFormCommit === 'unknown' || record.pendingPublication
                            ? { browser_form_commit: 'unknown' } : undefined);
                    }
                    if (record.browserFormCommit === 'unknown' || record.pendingPublicationKind === 'browser-form') {
                        return toolErr('Resume refused.', 'A prior browser form change has no confirmed receipt.', 'Check the form and application state before any further input. Do not replay the change.', { browser_form_commit: 'unknown' });
                    }
                    if (record.speculativeCommit === 'unknown' || record.pendingPublication) {
                        return toolErr('Resume refused.', 'A prior live commit has no confirmed receipt.', 'Check the original operation in the application before any further input. Do not replay it.', { speculative_commit: 'unknown' });
                    }
                    if (record.status === 'done') {
                        return toolErr('autonomy_resume failed.', `Pilot run '${token}' is already done (phase '${record.phase}') — nothing to resume.`, 'Start a fresh autonomous_run with a sharpened goal/success_criteria instead of resuming a finished one.');
                    }
                    // 重铸：最新判据账必须与出生 spec 等量且逐条有效；amend 只换文本不增删判据。
                    // 截断/全坏账一律拒绝，绝不静默缩小目标或回退到修订前旧判据。
                    const expectedCriteria = Array.isArray(record.goal.successCriteria)
                        ? record.goal.successCriteria.filter(c => typeof c === 'string' && c.trim() !== '').length
                        : 0;
                    const ledger = record.criteriaStatus;
                    const ledgerValid = Array.isArray(ledger) &&
                        ledger.length === expectedCriteria &&
                        ledger.every(cs => cs !== null && typeof cs === 'object' &&
                            typeof cs.criterion === 'string' && cs.criterion.trim() !== '' &&
                            (cs.status === 'unverified' || cs.status === 'met' || cs.status === 'violated'));
                    if (!ledgerValid) {
                        return toolErr('autonomy_resume validation failed.', `Pilot run '${token}' has an incomplete or invalid criterion ledger ` +
                            `(expected ${expectedCriteria} entries, got ${Array.isArray(ledger) ? ledger.length : 'non-array'}).`, 'The pilot record may be corrupted. Start a fresh autonomous_run with explicit success_criteria; ' +
                            'refusing this token avoids dropping requirements or reviving pre-amendment claims.');
                    }
                    const spec = reforgeSpec(record.goal, ledger.map(cs => cs.criterion));
                    const goalMachine = new GoalStateMachine(spec, deps.now);
                    replayCriteria(goalMachine, ledger);
                    const birthCriteria = Array.isArray(record.goal.successCriteria)
                        ? record.goal.successCriteria.filter((c) => typeof c === 'string' && c.trim() !== '')
                        : [];
                    const freshEvidenceCriteria = ledger
                        .filter((cs, i) => cs.criterion !== birthCriteria[i])
                        .map(cs => cs.criterion);
                    // 续用原 token（JSDoc 已明示）：同档累计轨迹与步账 —— 中断前后同一条血脉
                    return await runPilotLoop({
                        toolName: 'autonomy_resume',
                        config,
                        deps: runtimeDeps,
                        spec,
                        goalMachine,
                        freshEvidenceCriteria,
                        store,
                        token,
                        startedAt: record.startedAt,
                        initialTrajectory: restoreTrajectory(record.trajectory),
                        initialSemanticUpdates: record.semanticUpdates,
                        initialSemanticSeenIds: record.semanticSeenIds,
                        resumeLease: claim.lease,
                    });
                }
                finally {
                    claim.lease.release();
                }
            }
            catch (error) {
                return toolErr('autonomy_resume failed.', error?.message ?? 'unknown error', 'The resume crashed unexpectedly — check the capture/OCR/execution pipeline with take_screenshot, ' +
                    'then retry autonomy_resume with the same token (the record is untouched on crash).');
            }
        },
    });
}
