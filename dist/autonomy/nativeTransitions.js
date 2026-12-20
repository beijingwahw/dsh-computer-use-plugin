import { isDeepStrictEqual } from 'node:util';
import { nativeCriterionTarget } from './criteriaEval.js';
import { nativeLanding } from './nativeLanding.js';
import { classifyClickRisk } from './policyEngineUtil.js';
// This is an explicit alternative grammar. A missing target in an ordinary
// sequence must never turn that instruction into permission for a partial run.
export function transitionStages(goal) {
    if (!goal || goal.length > 1024 || /[\p{Cc}\p{Cf}]/u.test(goal))
        return null;
    const quotes = [];
    const masked = goal.trim().replace(/"([^"]+)"|「([^」]+)」|“([^”]+)”/gu, (_, a, b, c) => '\u0001' + (quotes.push(a ?? b ?? c) - 1) + '\u0001');
    if (/["“”「」]/u.test(masked))
        return null;
    let rest = masked.replace(/\s+/gu, ' ').replace(/^(?:please |请 *)/i, '').replace(/[.。]$/, '');
    const stages = [];
    const seen = new Set();
    const add = (raw, role, condition, delayMs = 0) => {
        const ref = /^\u0001(\d+)\u0001$/.exec(raw);
        if (!ref && !/^[a-z0-9_][a-z0-9_-]*$/i.test(raw))
            return false;
        const label = ref ? quotes[Number(ref[1])] : raw;
        if (!label || (!ref && /^(?:it|none|nothing|any|all|or|not|then|this|that|them|either|anything)$/i.test(label)))
            return false;
        const criterion = 'CLICK CONTROL ' + role.toUpperCase() + ': "' + label + '"';
        const key = label.normalize('NFKC').toLowerCase();
        if (seen.has(key) || nativeCriterionTarget(criterion) !== label ||
            classifyClickRisk(label) !== 'benign' || stages.length >= 6)
            return false;
        seen.add(key);
        stages.push({ label, role, condition, delayMs, criterion });
        return true;
    };
    const en = /^click (?:on )?(?:the )?(button|tab) ([^ ,]+)(?=, )/i.exec(rest);
    const zh = /^(点击|切换到) *(\u0001\d+\u0001) *(按钮|标签页)(?=[，,])/u.exec(rest);
    const start = en ?? zh;
    if (!start || (zh && zh[1] === '切换到' && zh[3] !== '标签页') ||
        !add(start[2], en?.[1].toLowerCase() === 'tab' || zh?.[3] === '标签页' ? 'tab' : 'button', 'visible'))
        return null;
    rest = rest.slice(start[0].length);
    while (rest) {
        const verify = en ? /^, then verify button ([^ ,]+) (appears|becomes enabled)$/i.exec(rest)
            : /^[，,] *然后确认 *(\u0001\d+\u0001) *按钮(出现|可用)$/u.exec(rest);
        if (verify) {
            if (!add(verify[1], 'button', /^(appears|出现)$/i.test(verify[2]) ? 'appears' : 'enabled'))
                return null;
            stages[stages.length - 1].verify = true;
            break;
        }
        const timed = en ? /^, wait ([1-9]|10) seconds?, then click button ([^ ,]+)(?=, |$)/i.exec(rest)
            : /^[，,] *等待 *([1-9]|10) *秒[，,]? *再点击 *(\u0001\d+\u0001) *按钮(?=[，,]|$)/u.exec(rest);
        if (timed) {
            if (!add(timed[2], 'button', 'delay', Number(timed[1]) * 1000))
                return null;
            rest = rest.slice(timed[0].length);
            continue;
        }
        const when = en ? /^, then click button ([^ ,]+) when it (appears|becomes enabled)(?=, |$)/i.exec(rest)
            : /^[，,] *等(?:到)? *(\u0001\d+\u0001) *按钮(出现|可用)后点击它(?=[，,]|$)/u.exec(rest);
        if (!when || !add(when[1], 'button', /^(appears|出现)$/i.test(when[2]) ? 'appears' : 'enabled'))
            return null;
        rest = rest.slice(when[0].length);
    }
    return stages.length >= 2 ? stages : null;
}
function controlState(tree, stage, width, height) {
    const key = stage.label.normalize('NFKC').toLowerCase();
    const matches = (e) => e.label.normalize('NFKC').toLowerCase() === key;
    const active = tree.elements.filter(matches);
    const disabled = (tree.disabledControls ?? []).filter(matches);
    if (!active.length && !disabled.length)
        return 'absent';
    if (active.length + disabled.length !== 1)
        return 'conflict';
    const e = active[0] ?? disabled[0];
    if (e.source !== 'uia' || e.label !== stage.label || e.role !== stage.role ||
        !Number.isFinite(e.confidence) || e.confidence < 0.8)
        return 'conflict';
    if (disabled.length)
        return 'disabled';
    return nativeLanding(tree, stage.label, width, height) ?? 'conflict';
}
function inScope(plan, tree, index) {
    if (!isDeepStrictEqual(tree.windowRect, plan.initial.windowRect) ||
        tree.elements.length > 4096 || (tree.disabledControls?.length ?? 0) > 4096)
        return false;
    for (const [i, stage] of plan.stages.entries()) {
        if (i <= index && stage.role !== 'tab')
            continue;
        const state = controlState(tree, stage, plan.width, plan.height);
        if (stage.role === 'tab') {
            if (typeof state === 'string' || state.control.selected !== (index > 0))
                return false;
        }
        else if (stage.condition === 'delay' ? typeof state === 'string' :
            state !== (stage.condition === 'appears' ? 'absent' : 'disabled'))
            return false;
    }
    return true;
}
export function planTransitions(goal, tree, width, height) {
    const stages = transitionStages(goal);
    if (!stages || !tree.windowRect || !Number.isSafeInteger(width) || !Number.isSafeInteger(height))
        return null;
    const plan = {
        stages, width, height, initial: structuredClone(tree), points: [], steps: [],
        accepts: live => inScope(plan, live, 0),
    };
    if (!plan.accepts(tree))
        return null;
    for (const stage of stages) {
        const { label, role, criterion, condition, delayMs } = stage;
        if (stage.verify) {
            plan.postcondition = { role: 'button', label, condition, timeout_ms: 4000 };
            continue;
        }
        const deferred = condition === 'appears' || condition === 'enabled';
        if (!deferred) {
            const hit = controlState(tree, stage, width, height);
            if (typeof hit === 'string')
                return null;
            plan.points.push({ label, role, nx: hit.x / width, ny: hit.y / height });
        }
        plan.steps.push({ criterion, role, expected_input: 'click', click_risk: 'benign',
            transition: { condition, preflight: deferred ? 'pending' : 'visible',
                ...(delayMs ? { minimum_delay_ms: delayMs } : {}), ...(deferred ? { timeout_ms: 4000 } : {}) } });
    }
    return plan;
}
// One run owns one clock and cursor. Only the last queue check can issue a
// permit. Only a returned host click can acknowledge it and start the next clock.
export function createTransitionGate(plan, budgetMs, ports) {
    const { stages, width, height } = plan;
    const started = ports.now();
    const deadline = started + budgetMs;
    let last = started, index = 0, receipt = started;
    let ready = true, checked = false, issued = false, failure = '';
    let pinned;
    let verifiedMs;
    const events = [];
    function stop(reason) {
        failure ||= reason;
        throw new Error('Native transition stopped: ' + failure);
    }
    function now() {
        const n = ports.now();
        if (failure || !Number.isFinite(n) || n < last || !Number.isFinite(deadline) || n >= deadline)
            stop('clock-or-budget');
        last = n;
        return n;
    }
    async function pause(ms) {
        const before = now();
        await ports.sleep(ms);
        if (now() <= before)
            stop('clock-stalled');
        await ports.confirm();
        now();
    }
    const current = (tree) => {
        if (failure || !ready || issued || !stages[index] || !inScope(plan, tree, index))
            return false;
        const hit = controlState(tree, stages[index], width, height);
        return typeof hit !== 'string' && (!pinned || isDeepStrictEqual(hit, pinned));
    };
    async function observe() {
        const stage = stages[index];
        if (failure)
            stop(failure);
        if (!stage || ready)
            return;
        try {
            const until = Math.min(deadline, receipt + 4000);
            let previous;
            for (let count = 0; count < 68 && now() < until; count++) {
                await ports.confirm();
                const tree = await ports.read();
                await ports.confirm();
                if (now() >= until || !tree || !inScope(plan, tree, index))
                    stop('changed-window-or-sequence');
                const state = controlState(tree, stage, width, height);
                if (typeof state === 'string') {
                    if (previous || state !== (stage.condition === 'appears' ? 'absent' : 'disabled'))
                        stop('conflict');
                }
                else {
                    if (previous && !isDeepStrictEqual(previous, state))
                        stop('unstable');
                    if (!await ports.hit(state.x / width, state.y / height, stage))
                        stop('covered');
                    await ports.confirm();
                    if (now() >= until)
                        stop('timeout');
                    if (previous) {
                        pinned = structuredClone(state);
                        if (stage.verify)
                            verifiedMs = Math.floor(now() - receipt);
                        ready = true;
                        return;
                    }
                    previous = structuredClone(state);
                }
                await pause(60);
            }
            stop('timeout');
        }
        catch {
            stop('observation-unavailable');
        }
    }
    function requireStage(criterion) {
        if (failure || !ready || issued || !stages[index] || stages[index].verify || stages[index].criterion !== criterion)
            stop('out-of-order');
        now();
        return stages[index];
    }
    const prepare = async (criterion) => {
        const stage = requireStage(criterion);
        checked = false;
        const due = receipt + stage.delayMs;
        if (due >= deadline)
            stop('insufficient-budget');
        try {
            // Sleep outside the system input queue and before the last frame and
            // UIA checks. Time spent verifying the prior click already counts.
            while (now() < due)
                await pause(Math.max(1, Math.min(100, Math.ceil(due - last))));
        }
        catch {
            stop('lost-foreground');
        }
    };
    return {
        observe, current, prepare,
        async verifyResult() {
            if (stages[index]?.verify)
                await observe();
        },
        allow(criterion, tree) {
            requireStage(criterion);
            if (!tree || !current(tree))
                stop('changed-control');
            checked = true;
        },
        issue(criterion) {
            const stage = requireStage(criterion);
            if (!checked)
                stop('missing-live-check');
            if (last < receipt + stage.delayMs)
                stop('too-early');
            checked = false;
            issued = true;
        },
        acknowledge(criterion) {
            if (!issued || failure || stages[index]?.criterion !== criterion)
                stop('missing-permit');
            // The host already returned. Keep the physical receipt even if a slow
            // dispatch crossed the run deadline. A late receipt never enables input.
            const n = ports.now();
            if (!Number.isFinite(n) || n < last)
                stop('invalid-receipt-clock');
            last = n;
            events.push({ step: index + 1, condition: stages[index].condition,
                receipt_ms: Math.floor(n - started), since_previous_ms: Math.floor(n - receipt) });
            if (n >= deadline)
                stop('late-receipt');
            receipt = n;
            index++;
            issued = false;
            pinned = undefined;
            ready = stages[index]?.condition === 'delay';
        },
        matches(criteria) {
            return !failure && criteria.length === plan.steps.length && criteria.every((c, i) => c === stages[i].criterion);
        },
        report: () => ({ receipts: events.map(e => ({ ...e })),
            complete: index === plan.steps.length && !failure && (!plan.postcondition || verifiedMs !== undefined),
            ...(plan.postcondition ? { result_verified: verifiedMs !== undefined, verification_ms: verifiedMs } : {}),
            ...(failure ? { stopped: failure } : {}) }),
    };
}
