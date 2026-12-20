import { selectionCriterion } from './criteriaEval.js';
import { nativeLanding, sameNativeLanding } from './nativeLanding.js';
// A span has one ordinary policy decision. It may change only the first
// checkbox. Every subsequent member must already match at preflight.
// Never cross a button, another required input or an approval boundary.
export function createNativeReadback(plan, tree, width, height) {
    const { steps, points } = plan;
    if (steps.length < 2 || points.length !== steps.length ||
        new Set(steps.map(s => s.criterion)).size !== steps.length ||
        steps.some((s, i) => s.role !== 'checkbox' && !(i === steps.length - 1 && s.role === 'button')))
        return null;
    const spans = new Map();
    const tracked = [];
    const passive = new Set();
    let group;
    for (const [index, step] of steps.entries()) {
        if (step.role !== 'checkbox' || step.click_risk !== 'benign') {
            group = undefined;
            continue;
        }
        const desired = selectionCriterion(step.criterion);
        if (!desired?.name || desired.role !== 'checkbox' || desired.name !== points[index].label)
            return null;
        const landing = nativeLanding(tree, desired.name, width, height);
        if (!landing || landing.control.role !== 'checkbox' || typeof landing.control.checked !== 'boolean' ||
            (landing.control.checked === desired.checked) !== (step.expected_input === 'observe'))
            return null;
        if (step.expected_input === 'click' || !group) {
            group = { first: index, peers: [] };
            continue;
        }
        const peer = { index, criterion: step.criterion, name: desired.name, checked: desired.checked,
            landing: { ...landing, win: { ...landing.win },
                control: { ...landing.control, bbox: { ...landing.control.bbox } } } };
        group.peers.push(peer);
        spans.set(steps[group.first].criterion, group);
        tracked.push(peer);
        passive.add(peer.criterion);
    }
    if (!tracked.length)
        return null;
    let stopped;
    let receipt;
    const committed = new Set();
    let consumed = 0;
    const fail = (why) => { stopped ??= why; return false; };
    const current = (live, peer) => {
        const hit = nativeLanding(live, peer.name, width, height);
        const ref = peer.landing;
        return hit?.control.checked === peer.checked &&
            sameNativeLanding(hit, ref.win, ref.control.bbox, 'checkbox', ref, ref.radius);
    };
    function peers(box) {
        return !stopped && receipt && receipt.selection === box ? receipt.span.peers : [];
    }
    return {
        decisions: steps.length - tracked.length,
        accepts(live) {
            if (stopped)
                return false;
            return tracked.every(m => current(live, m)) || fail('read-only-field-changed');
        },
        matches(criteria, action) {
            const criterion = action.payload?.criterion;
            const index = steps.findIndex(s => s.criterion === criterion);
            const step = steps[index];
            if (!step || committed.has(index) || (spans.has(step.criterion) && action.riskTier !== 'benign'))
                return false;
            for (const group of spans.values())
                if (group.first < index && !committed.has(group.first))
                    return false;
            return !stopped && !receipt && criteria.length === steps.length &&
                steps.every((s, i) => criteria[i] === s.criterion) && !passive.has(step.criterion) &&
                action.payload?.grounding === 'native-control' && action.payload.nativeRole === step.role &&
                action.target?.label === points[index].label &&
                action.kind === (step.expected_input === 'click' ? 'click' : 'inspect');
        },
        // Apply the same host checks to each derived selection criterion. A
        // restriction can match its payload even when the user's words differ.
        inspections(action) {
            const criterion = action.payload?.criterion;
            const span = typeof criterion === 'string' ? spans.get(criterion) : undefined;
            if (!span || stopped || committed.has(span.first))
                return [];
            return span.peers.map(({ criterion, name, landing }) => ({
                kind: 'inspect', riskTier: 'benign', utility: Math.min(0.8, landing.control.confidence),
                target: { label: name, bbox: { ...landing.control.bbox }, center: { x: landing.x, y: landing.y } },
                payload: { criterion, grounding: 'native-control', nativeRole: 'checkbox',
                    nativeWindow: { ...landing.win }, radius: landing.radius },
                rationale: '复用同一表单的两次读取，单独检查此字段', expectedEffect: '仅读取，不点击',
            }));
        },
        // Bound to one verifyNativeSelection invocation. Each peer must pass
        // fresh geometry and state checks on both sides of independent hit tests.
        begin(criterion) {
            const span = spans.get(criterion);
            if (!span || committed.has(span.first))
                return null;
            let phase = 'first';
            return {
                observe(live) {
                    if (stopped || (phase !== 'first' && phase !== 'second') ||
                        !span.peers.every(m => current(live, m)))
                        return fail('readback-mismatch');
                    phase = phase === 'first' ? 'probe' : 'ready';
                    return true;
                },
                async probe(hit) {
                    if (phase !== 'probe' || stopped)
                        return fail('readback-order');
                    phase = 'running';
                    try {
                        for (const peer of span.peers) {
                            if (!await hit(peer.landing.x / width, peer.landing.y / height, peer.name))
                                return fail('peer-occluded');
                        }
                    }
                    catch {
                        return fail('peer-probe-unavailable');
                    }
                    phase = 'second';
                    return !stopped;
                },
                seal(box) {
                    const step = steps[span.first];
                    if (phase !== 'ready' || stopped || receipt || committed.has(span.first) || box.criterion !== criterion ||
                        box.changed !== (step.expected_input === 'click') ||
                        box.checked !== selectionCriterion(criterion)?.checked)
                        return fail('readback-order');
                    phase = 'sealed';
                    receipt = { selection: Object.freeze(box), span };
                    return true;
                },
            };
        },
        // An untrusted executor, a copied JSON receipt or ordinary OCR evidence
        // cannot introduce additional met criteria. The receipt expires on use.
        peers,
        consume(box, first) {
            const verified = peers(box);
            if (!receipt || receipt.span.first !== first || verified.length === 0)
                return [];
            receipt = undefined;
            committed.add(first);
            consumed += verified.length;
            return verified.map(({ index, criterion, checked }) => ({ index, criterion, checked }));
        },
        report: () => ({
            decisions_planned: steps.length - tracked.length, fields_shared: tracked.length,
            fields_verified_together: consumed,
            groups: Array.from(spans.values(), g => ({ first_step: g.first + 1, fields: 1 + g.peers.length })),
            ...(stopped ? { stopped } : {}),
        }),
    };
}
