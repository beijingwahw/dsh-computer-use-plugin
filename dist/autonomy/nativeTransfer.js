import { isCanonicalNativeWindowId } from '../physicalExecution/contracts.js';
import { nativeCriterionTarget } from './criteriaEval.js';
import { planNativeGoal } from './nativeGoal.js';
import { nativeLanding } from './nativeLanding.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { uiaElementsFromTree, uiaWindowRectFromTree } from './uiaPerception.js';
const fold = (s) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
// Mask names before parsing separators. Nothing from the UI supplies a name,
// a verb, or an additional step. The only data crossing windows are booleans.
export function transferBindings(goal) {
    if (!goal || goal.length > 2048 || /[\p{Cc}\p{Cf}]/u.test(goal))
        return null;
    const labels = [];
    const masked = goal.trim().replace(/"([^"]+)"|「([^」]+)」|“([^”]+)”/gu, (_, a, b, c) => '\u0001' + (labels.push(a ?? b ?? c) - 1) + '\u0001');
    if (!labels.length || labels.length > 24 || labels.some(s => nativeCriterionTarget('CLICK CONTROL: "' + s + '"') !== s || classifyClickRisk(s) !== 'benign'))
        return null;
    const bindings = [];
    const sources = new Set(), targets = new Set();
    for (const clause of masked.replace(/^(?:please\s+|请\s*)/i, '').replace(/[.。]$/, '')
        .split(/\s*(?:[,，;；]\s*(?:and\s+)?|\s+and\s+)\s*/i)) {
        const en = /^(?:copy|sync)\s+(checkbox|radio|tab)\s+\u0001(\d+)\u0001\s+to\s+(?:checkbox\s+)?\u0001(\d+)\u0001$/i.exec(clause);
        const zh = /^将\s*\u0001(\d+)\u0001\s*(复选框|单选项|标签页)\s*同步到\s*\u0001(\d+)\u0001(?:\s*复选框)?$/u.exec(clause);
        if (!en && !zh)
            return null;
        const from = labels[Number(en?.[2] ?? zh[1])], to = labels[Number(en?.[3] ?? zh[3])];
        const kind = en?.[1].toLowerCase() ?? zh[2];
        if (!from || !to || sources.has(fold(from)) || targets.has(fold(to)))
            return null;
        sources.add(fold(from));
        targets.add(fold(to));
        const role = kind === 'radio' || kind === '单选项' ? 'radio' : kind === 'tab' || kind === '标签页' ? 'tab' : 'checkbox';
        bindings.push({ from, to, role });
    }
    return bindings.length * 2 === labels.length ? bindings : null;
}
function identity(list, id) {
    if (list?.method !== 'native')
        return null;
    const rows = list.windows.filter(w => w.window_id === id);
    const w = rows[0];
    if (rows.length !== 1 || w.surface !== 'host:0' || !Number.isSafeInteger(w.process_id) ||
        !w.process_id || w.process_id < 1 || (w.title !== null && typeof w.title !== 'string'))
        return null;
    return [id, w.process_id, w.title, w.process_name, w.process_path, w.rect];
}
// Win32 providers can expose a top-level HWND as a Pane. Only accept the
// first node of this scoped response and check it against native inventory.
// A nested window is never used as a substitute for a missing root.
function readSource(raw, rect, size, bindings) {
    if (!rect || raw.fault || raw.funnel_depth !== 'L1' || raw.l3_invoked !== false ||
        raw.elements.some(e => e.source !== 'L1-tree'))
        return null;
    // UIElement.to_dict in the physical service caps names at 20 code points.
    // The source has no independent point probe. Reject possible prefixes and
    // collisions before viewport clipping and whitespace trimming lose evidence.
    for (const { from } of bindings) {
        const key = fold(from);
        const matches = raw.elements.filter(e => ['checkbox', 'radiobutton', 'tabitem'].includes(e.role) && fold(e.name) === key);
        if (matches.length !== 1 || matches[0].name !== from || Array.from(from).length >= 20)
            return null;
    }
    const root = raw.elements[0];
    if (!root || root.state === 'disabled' || (root.role !== 'window' && root.role !== 'pane'))
        return null;
    const { width, height } = size;
    const win = uiaWindowRectFromTree([{ ...root, role: 'window' }], width, height);
    if (!win || win.x0 !== rect.x || win.y0 !== rect.y ||
        win.x1 !== rect.x + rect.width || win.y1 !== rect.y + rect.height)
        return null;
    return { windowRect: win, elements: uiaElementsFromTree(raw.elements, width, height),
        disabledControls: uiaElementsFromTree(raw.elements, width, height, true) };
}
function project(tree, bindings, source, size) {
    if (!tree?.windowRect)
        return null;
    const bits = [];
    const geometry = [tree.windowRect];
    const names = new Set();
    for (const b of bindings) {
        const label = source ? b.from : b.to;
        const hit = nativeLanding(tree, label, size.width, size.height);
        if (!hit || hit.control.role !== (source ? b.role : 'checkbox'))
            return null;
        const key = fold(label);
        if (tree.elements.some(e => e !== hit.control && fold(e.label) === key) ||
            tree.disabledControls?.some(e => fold(e.label) === key))
            return null;
        const state = hit.control.role === 'tab' ? hit.control.selected : hit.control.checked;
        if (typeof state !== 'boolean')
            return null;
        names.add(label);
        bits.push(state);
        geometry.push([hit.control.bbox, hit.x, hit.y, hit.radius]);
    }
    // Preserve unrelated state in the edited form, even on the last click.
    // The private comparison never emits other field names in a receipt.
    if (!source) {
        const rest = tree.elements.filter(e => !names.has(e.label) && ['checkbox', 'radio', 'tab'].includes(e.role ?? ''));
        geometry.push(rest.map(e => JSON.stringify([e.role, e.label, e.bbox, e.checked, e.selected])).sort());
    }
    return { bits, shape: JSON.stringify(geometry) };
}
export function createNativeTransfer(bindings, sourceId, targetId, ports) {
    if (!isCanonicalNativeWindowId(sourceId) || !isCanonicalNativeWindowId(targetId) ||
        !sourceId.startsWith('win32:') || !targetId.startsWith('win32:') || sourceId === targetId || !bindings.length)
        return null;
    const from = sourceId, to = targetId;
    const deadline = performance.now() + ports.budgetMs;
    const expired = () => !Number.isFinite(deadline) || performance.now() >= deadline;
    let stopped;
    let pinned;
    let wanted = [], initial = [];
    let plan = null;
    let checks = 0, verified = 0, issued = false, allowed = 0, confirmed = 0, finalReads = 0;
    const fail = (reason) => { stopped ??= reason; return null; };
    async function inventory() {
        await ports.confirm();
        const list = await ports.inventory();
        const a = identity(list, from), b = identity(list, to);
        return a && b ? { key: JSON.stringify([a, b]), rect: list.windows.find(w => w.window_id === from)?.rect } : null;
    }
    async function read() {
        if (stopped)
            return null;
        if (expired())
            return fail('time-budget');
        try {
            const before = await inventory();
            if (!before)
                return fail('window-unavailable');
            const tree = await ports.destination();
            const target = project(tree, bindings, false, ports);
            if (!target || !tree)
                return fail('destination-unavailable');
            const raw = await ports.source({ source: 'tree', windowId: from, deepL1: true, funnelCeiling: 'L1' });
            const source = project(readSource(raw, before.rect, ports, bindings), bindings, true, ports);
            if (!source)
                return fail('source-unavailable');
            const after = await inventory();
            await ports.confirm();
            if (expired())
                return fail('time-budget');
            if (before.key !== after?.key)
                return fail('window-changed');
            const key = JSON.stringify([before.key, source, target.shape]);
            if (!plan) {
                const command = bindings.map(({ to }, i) => (source.bits[i] ? 'Check "' : 'Uncheck "') + to + '"').join(' and ');
                plan = planNativeGoal(command, tree, ports.width, ports.height);
                if (!plan || plan.steps.length !== bindings.length || plan.steps.some(s => s.role !== 'checkbox' || s.click_risk !== 'benign'))
                    return fail('invalid-plan');
                wanted = source.bits;
                initial = target.bits;
                pinned = key;
            }
            if (pinned !== key)
                return fail('binding-changed');
            // Only the current field may be in flight. The runtime still requires
            // two positive checks after a click; it may see the old value once.
            if (target.bits.some((bit, i) => !(issued && i === verified) && bit !== (i < verified ? wanted[i] : initial[i]))) {
                return fail('destination-changed');
            }
            checks++;
            return tree;
        }
        catch {
            return fail('observation-failed');
        }
    }
    return {
        read,
        plan: () => stopped ? null : plan,
        matches(goal, criteria, action) {
            const step = plan?.steps[verified];
            return !stopped && checks >= 2 && !issued && !!step && !!plan &&
                JSON.stringify(transferBindings(goal)) === JSON.stringify(bindings) &&
                criteria.length === bindings.length && plan.steps.every((s, i) => s.criterion === criteria[i]) &&
                action.kind === (step.expected_input === 'click' ? 'click' : 'inspect') &&
                action.riskTier === 'benign' && action.target?.label === bindings[verified].to &&
                action.payload?.grounding === 'native-control' && action.payload.nativeRole === 'checkbox' &&
                action.payload.criterion === step.criterion;
        },
        // Called only inside the serialized physical input guard, after the live hit test.
        async issue(criterion) {
            const step = plan?.steps[verified];
            if (checks < 2 || issued || !step || step.expected_input !== 'click' || step.criterion !== criterion || !await read()) {
                fail('dispatch-refused');
                throw new Error('Window transfer evidence expired.');
            }
            try {
                if (!plan || !await ports.hit(plan.points[verified]))
                    throw new Error();
                await ports.confirm();
            }
            catch {
                fail('dispatch-hit-failed');
                throw new Error('Transfer destination is no longer reachable.');
            }
            if (expired()) {
                fail('time-budget');
                throw new Error('Transfer time budget exhausted.');
            }
            issued = true;
            allowed++;
        },
        async verify(result, peers = []) {
            const evidence = result.selectionEvidence;
            const step = plan?.steps[verified];
            if (stopped || !plan || !step || result.outcome !== 'progress' || !evidence ||
                evidence.criterion !== step.criterion || evidence.checked !== wanted[verified] ||
                issued !== (step.expected_input === 'click') || evidence.changed !== issued ||
                result.physicalDispatches !== Number(issued))
                return fail('selection-unverified');
            for (const [offset, peer] of peers.entries()) {
                const i = verified + 1 + offset;
                if (peer.index !== i || plan.steps[i]?.expected_input !== 'observe' ||
                    plan.steps[i].criterion !== peer.criterion || peer.checked !== wanted[i] ||
                    initial[i] !== wanted[i])
                    return fail('invalid-readback-group');
            }
            if (issued)
                confirmed++;
            issued = false;
            verified += 1 + peers.length;
            if (verified === bindings.length) {
                if (!await read())
                    return null;
                finalReads++;
                try {
                    for (const point of plan.points)
                        if (!await ports.hit(point))
                            return fail('final-hit-failed');
                }
                catch {
                    return fail('final-hit-failed');
                }
                if (!await read())
                    return null;
                finalReads++;
            }
            return true;
        },
        report: () => ({
            fields: bindings.length, verified, paired_reads: checks, dispatches_allowed: allowed,
            clicks_confirmed: confirmed, final_reads: finalReads, complete: !stopped && finalReads === 2,
            ...(stopped ? { stopped } : {}),
        }),
    };
}
