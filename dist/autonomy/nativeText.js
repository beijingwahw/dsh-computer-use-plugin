import { isCanonicalNativeWindowId } from '../physicalExecution/contracts.js';
import { alignFields } from './fieldRelations.js';
import { textGoalMarker, textRequests } from './nativeTextSyntax.js';
import { planNativeGoal } from './nativeGoal.js';
import { matchesNativeHit, nativeLanding, sameNativeLanding } from './nativeLanding.js';
function locate(tree, requests, { width, height, layout }) {
    const win = tree.windowRect;
    if (!win || ![width, height, win.x0, win.x1, win.y0, win.y1].every(Number.isFinite) ||
        win.x0 < 0 || win.y0 < 0 || win.x1 > width || win.y1 > height)
        return null;
    const all = [...tree.elements, ...(tree.disabledControls ?? [])].filter(e => e.role === 'input');
    const targets = [];
    const positionCache = new Map();
    for (const r of requests) {
        let candidates = all.filter(e => !r.label || e.label === r.label);
        let anchor;
        if (r.side || (r.label && !candidates.length && layout === 'preview')) {
            const graph = tree.fieldLayout;
            if (!layout || !graph || candidates.length || !r.label)
                return null;
            const { labels, edits } = graph;
            const names = labels.filter(l => l.name.trim().replace(/[：:]$/u, '').trim() === r.label);
            if (names.length !== 1 || !names[0].enabled || names[0].name.length > 19)
                return null;
            const source = names[0], a = source.bbox;
            if (a.x0 < win.x0 || a.y0 < win.y0 || a.x1 > win.x1 || a.y1 > win.y1 ||
                a.x1 - a.x0 < 5 || a.y1 - a.y0 < 5)
                return null;
            let pairs = positionCache.get(r.side);
            if (!pairs) {
                pairs = alignFields(labels.map(l => l.bbox), edits.map(e => e.bbox), r.side);
                positionCache.set(r.side, pairs);
            }
            const pair = pairs.find(p => p.label === labels.indexOf(source));
            if (!pair)
                return null;
            const edit = edits[pair.edit];
            if (!edit?.enabled || edit.name !== '')
                return null;
            const b = edit.bbox;
            candidates = all.filter(e => e.bbox.x0 === b.x0 && e.bbox.y0 === b.y0 &&
                e.bbox.x1 === b.x1 && e.bbox.y1 === b.y1 && e.label === '');
            anchor = { label: source.name, side: pair.side,
                box: [Math.round(a.x0), Math.round(a.y0), Math.round(a.x1), Math.round(a.y1)] };
        }
        const one = candidates[0];
        if (candidates.length !== 1 || !one || !tree.elements.includes(one) || one.source !== 'uia' ||
            one.label !== (anchor ? '' : r.label))
            return null;
        const { x0, y0, x1, y1 } = one.bbox;
        if (![x0, y0, x1, y1].every(Number.isFinite) || x1 - x0 < 10 || y1 - y0 < 10 ||
            x0 < win.x0 || y0 < win.y0 || x1 > win.x1 || y1 > win.y1)
            return null;
        const box = [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)];
        if (targets.some(({ box: b }) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1]))
            return null;
        targets.push({ label: one.label, expected: r.expected, box, ...(anchor ? { anchor } : {}) });
    }
    return targets;
}
export function matchesEditHit(hit, label) {
    return hit?.available === true && hit.enabled === true && hit.controlType === 'Edit' &&
        hit.classification === 'text' && (hit.name ?? '') === label;
}
export async function createNativeText(goal, ports) {
    // Only a complete, separate final clause can request a button. The plain
    // field grammar never discards trailing instructions or infers "Submit".
    if (goal.length > 2048 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const terminal = /(?:\s+(?:and|then)\s+(?:press|click)\s+(?:button\s+)?(?:"([^"「」“”]+)"|(Submit))|[，；]\s*(?:再|然后)?(?:点击|按下)(?:按钮)?「([^"「」“”]+)」)[.。]?$/iu.exec(goal);
    const button = terminal?.[1] ?? terminal?.[2] ?? terminal?.[3];
    const requests = textRequests(terminal ? goal.slice(0, terminal.index) : goal);
    const { width, height, windowId } = ports;
    if (!requests || !isCanonicalNativeWindowId(windowId) || !windowId.startsWith('win32:') ||
        !Number.isFinite(ports.budgetMs) || ports.budgetMs <= 0)
        return null;
    const deadline = performance.now() + ports.budgetMs;
    const first = await ports.read();
    const targets = first && locate(first, requests, ports);
    if (!targets || !first)
        return null;
    const finalPlan = button ? planNativeGoal('Click button "' + button + '"', first, width, height) : null;
    const landing = button ? nativeLanding(first, button, width, height) : null;
    if (terminal && (!landing || landing.control.role !== 'button' || finalPlan?.steps.length !== 1 ||
        finalPlan.points[0]?.label !== button || finalPlan.steps[0].click_risk === 'destructive'))
        return null;
    const activation = () => ({
        kind: 'click',
        target: { label: button, bbox: { ...landing.control.bbox }, center: { x: landing.x, y: landing.y } },
        payload: { criterion: finalPlan.steps[0].criterion, grounding: 'native-control', nativeRole: 'button',
            nativeWindow: { ...landing.win }, radius: landing.radius },
        rationale: '显式请求的末尾按钮需要单独审批并在派发前核实所有输入框',
        expectedEffect: '仅点击一次并确认界面响应', utility: 0.8, riskTier: 'sensitive',
    });
    const points = targets.map(({ label, box: [l, t, r, b] }) => ({ role: 'edit', label, nx: (l + r) / (2 * width), ny: (t + b) / (2 * height) }));
    const windowRect = JSON.stringify(first.windowRect);
    const accepts = (tree) => JSON.stringify(tree.windowRect) === windowRect &&
        JSON.stringify(locate(tree, requests, ports)) === JSON.stringify(targets) &&
        (!landing || sameNativeLanding(nativeLanding(tree, button, width, height), landing.win, landing.control.bbox, 'button', landing, landing.radius));
    let previous;
    let verified = 0, writes = 0, reads = 0;
    let stopped;
    let executing = false;
    let receipt = false;
    let activationIssued = false, activated = false;
    // Each read checks ALL earlier results and all still-unwritten fields. Retain
    // only process-scoped identities and comparison states, never the observed values.
    async function check(after, mustFocus = -1) {
        try {
            if (stopped || performance.now() >= deadline)
                return false;
            await ports.confirm();
            const tree = await ports.read();
            if (!tree || !accepts(tree))
                return false;
            // inspectFields performs a point hit and identity check for every Edit
            // in a single service call. Cross-check the first pair of reads through
            // the independent hit-test path. Runtime repeats it at each focus action.
            if (!previous || reads === 1) {
                for (const p of points)
                    if (!matchesEditHit(await ports.hit(p.nx, p.ny), p.label))
                        return false;
            }
            for (const { anchor } of targets) {
                if (!anchor)
                    continue;
                const [l, t, r, b] = anchor.box;
                const hit = await ports.hit((l + r) / (2 * width), (t + b) / (2 * height));
                if (hit?.available !== true || hit.enabled !== true || hit.classification !== 'text' ||
                    hit.controlType !== 'Text' || hit.name !== anchor.label)
                    return false;
            }
            if (landing && !matchesNativeHit(await ports.hit(landing.x / width, landing.y / height), 'button', button))
                return false;
            const result = await ports.inspect(windowId, targets);
            await ports.confirm();
            const rows = result?.fields;
            if (performance.now() >= deadline || result?.available !== true || !Array.isArray(rows) ||
                rows.length !== points.length || new Set(rows.map(r => r.token)).size !== rows.length ||
                !rows.every((r, i) => typeof r.token === 'string' && /^[0-9a-f]{64}$/.test(r.token) &&
                    (r.state === 'empty' || r.state === 'matched') && typeof r.focused === 'boolean' &&
                    (i !== mustFocus || r.focused) && (!previous || (r.token === previous[i].token &&
                    r.state === (i < after ? 'matched' : previous[i].state)))))
                return false;
            previous ??= rows.map(r => ({ ...r }));
            reads++;
            return true;
        }
        catch {
            return false;
        }
    }
    if (!await check(0) || !await check(0))
        return null;
    const initial = previous;
    const plan = {
        points, accepts,
        steps: targets.map(({ anchor }, i) => ({
            criterion: 'FIELD STATE #' + (i + 1), role: 'edit', field: requests[i].label,
            ...(anchor ? { position: anchor.side, inferred: !requests[i].side } : {}),
            expected_input: initial[i].state === 'matched' ? 'observe' : 'type', click_risk: 'benign',
        })),
    };
    if (finalPlan) {
        plan.steps.push({ ...finalPlan.steps[0], click_risk: 'sensitive' });
        // Separate arrays keep Edit comparisons scoped to fields only.
        plan.points = [...points, ...finalPlan.points];
    }
    const criteria = plan.steps.map(s => s.criterion);
    const matches = (spec) => spec.goal === textGoalMarker && JSON.stringify(spec.successCriteria) === JSON.stringify(criteria);
    const next = () => {
        if (verified === targets.length)
            return activation();
        const { box: [x0, y0, x1, y1] } = targets[verified];
        const label = requests[verified].label;
        return {
            kind: initial[verified].state === 'matched' ? 'inspect' : 'type',
            target: { label, bbox: { x0, y0, x1, y1 }, center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } },
            payload: { grounding: 'native-edit', criterion: criteria[verified], clearFirst: false },
            rationale: '核对目标输入框，仅向已证实为空的字段填写指定内容',
            expectedEffect: '同一控件精确回读，已填字段保持不变', utility: 0.95, riskTier: 'benign',
        };
    };
    const validAction = (a) => {
        if (verified >= criteria.length || stopped)
            return false;
        const expected = next();
        return a.kind === expected.kind && a.riskTier === expected.riskTier &&
            JSON.stringify(a.target) === JSON.stringify(expected.target) &&
            JSON.stringify(a.payload) === JSON.stringify(expected.payload);
    };
    return {
        plan, matches,
        proves(index, text) {
            return !stopped && index >= 0 && index < verified && criteria[index] === text;
        },
        async review() {
            // A terminal activation may navigate away. The evidence describes the
            // verified fields just before the click and a GUI response, not remote acceptance.
            if (activated)
                return;
            if (stopped || (verified && !await check(verified)))
                stopped ??= 'Field state changed at final review.';
        },
        report: () => ({ fields: targets.length, verified: Math.min(verified, targets.length), writes, reads, stopped,
            ...(button ? { button, activation_verified: activated } : {}),
            complete: !stopped && verified === criteria.length }),
        // Host rules see the original instruction and requested literal transiently.
        // Persistence, decision history and public responses use only the field index.
        constitution(base) {
            return { check(action, context) {
                    const actual = validAction(action) && action.kind === 'type'
                        ? { ...action, payload: { ...action.payload, text: targets[verified].expected } } : action;
                    const original = { ...context, goalText: goal };
                    const verdict = base.check(actual, original);
                    if (button && actual.kind !== 'click' && verdict.allowed && !verdict.requiresApproval) {
                        const end = base.check(activation(), original);
                        if (!end.allowed || end.requiresApproval)
                            return end;
                    }
                    return verdict;
                } };
        },
        async decide(ctx) {
            if (ports.layout === 'preview' || !matches(ctx.spec) || stopped || verified >= criteria.length || ctx.snapshot.popups.length ||
                ctx.snapshot.width !== width || ctx.snapshot.height !== height || !await check(verified)) {
                stopped ??= 'Field plan is stale or unavailable.';
                return { uncertain: true, degraded: true, action: { kind: 'escalate', rationale: '无法核实输入框',
                        expectedEffect: '停止填写并请求复核', utility: 0, riskTier: 'benign' } };
            }
            return { uncertain: false, degraded: false, action: next() };
        },
        input() {
            if (!executing || stopped || initial[verified]?.state !== 'empty')
                throw new Error('Unbound field input');
            return { text: targets[verified].expected, token: initial[verified].token, windowId,
                anchor: targets[verified].anchor };
        },
        async guard(focused) {
            if (!executing || !await check(verified, focused ? verified : -1))
                throw new Error('Field changed before dispatch');
            return windowId;
        },
        async issue(criterion) {
            if (!executing || activationIssued || !button || verified !== targets.length ||
                criterion !== criteria[verified] || !await check(verified))
                throw new Error('Button no longer authorized');
            activationIssued = true;
        },
        acknowledge(ok) { receipt = executing && ok; },
        async execute(action, dispatch) {
            let result = { outcome: 'progress', physicalDispatches: 0 };
            try {
                if (ports.layout === 'preview' || executing || !validAction(action) || !await check(verified))
                    throw new Error();
                executing = true;
                receipt = false;
                if (action.kind === 'click') {
                    result = await dispatch(action);
                    if (!activationIssued || result.outcome !== 'progress' || result.physicalDispatches !== 1)
                        throw new Error();
                    activated = true;
                    return { ...result, criteriaEvidence: [{ index: verified++, status: 'met' }] };
                }
                if (action.kind === 'type') {
                    result = await dispatch(action);
                    if (!receipt || !result.physicalDispatches || result.outcome !== 'progress')
                        throw new Error();
                    writes++;
                }
                if (!await check(verified + 1) || !await check(verified + 1))
                    throw new Error();
                return { ...result, criteriaEvidence: [{ index: verified++, status: 'met' }] };
            }
            catch {
                stopped = 'Field or receipt did not verify. Check for partial input.';
                return { outcome: 'error', physicalDispatches: result.physicalDispatches, note: stopped };
            }
            finally {
                executing = false;
            }
        },
    };
}
