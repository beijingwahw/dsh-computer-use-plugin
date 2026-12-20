// Frontier predictive residual bridge: turn a model-backed planner transition
// into a bounded observation priority for the next grounding pass. Predictions
// never become element facts, action receipts, or completion evidence.
import { clampUnit as clamp01 } from '../dialects/numbers.js';
import { validRoiBox as validBox, clampRoiBox as clampBox } from '../vlm/bbox.js';
import { quantizedScreenTypeOf } from './counterfactualUtil.js';
function cleanType(value) {
    return typeof value === 'string' ? value.trim().slice(0, 128) : '';
}
/** Project only the first, model-backed step of the chosen planner path. */
export function projectPredictiveResidual(plan, snapshot) {
    try {
        if (!plan || !Array.isArray(plan.path) || plan.path.length === 0 || !snapshot)
            return null;
        const step = plan.path[0];
        if (!step || step.modelBacked !== true || step.action !== plan.chosen)
            return null;
        const sourceType = quantizedScreenTypeOf(typeof snapshot.dhash === 'string' ? snapshot.dhash : '');
        const expectedType = quantizedScreenTypeOf(cleanType(step.toType));
        const bbox = clampBox(step.action?.target?.bbox, Number(snapshot.width), Number(snapshot.height));
        if (sourceType === '' || expectedType === '' || bbox === null)
            return null;
        if (typeof step.probability !== 'number' || !Number.isFinite(step.probability))
            return null;
        if (typeof step.modelEvidence !== 'number' || !Number.isFinite(step.modelEvidence) || step.modelEvidence < 0)
            return null;
        if (typeof step.conflicts !== 'number' || !Number.isFinite(step.conflicts) || step.conflicts < 0)
            return null;
        return {
            sourceType,
            expectedType,
            probability: clamp01(step.probability),
            modelEvidence: Math.min(1000000, step.modelEvidence),
            conflicts: Math.min(64, Math.floor(step.conflicts)),
            bbox,
            step: 1,
        };
    }
    catch {
        return null;
    }
}
/** Store a defensive copy; callers never retain mutable planner geometry. */
export function setPredictiveResidual(state, record) {
    if (!state)
        return;
    state.current = record && validBox(record.bbox)
        ? { ...record, bbox: { ...record.bbox } }
        : null;
}
/**
 * Resolve and clear the one-shot handoff against the freshly observed screen
 * type. A confident match produces no extra crop; mismatch, low confidence, or
 * unresolved conflicts raise observation priority only.
 */
export function consumePredictiveResidual(state, actualDhash, width, height) {
    if (!state)
        return [];
    const record = state.current;
    state.current = null;
    if (!record || !validBox(record.bbox))
        return [];
    const actualType = quantizedScreenTypeOf(typeof actualDhash === 'string' ? actualDhash : '');
    const expectedType = quantizedScreenTypeOf(cleanType(record.expectedType));
    const bbox = clampBox(record.bbox, width, height);
    if (actualType === '' || expectedType === '' || bbox === null)
        return [];
    const probability = typeof record.probability === 'number' && Number.isFinite(record.probability)
        ? clamp01(record.probability)
        : 0;
    const evidence = typeof record.modelEvidence === 'number' && Number.isFinite(record.modelEvidence)
        ? Math.max(0, record.modelEvidence)
        : 0;
    const conflicts = typeof record.conflicts === 'number' && Number.isFinite(record.conflicts)
        ? Math.max(0, record.conflicts)
        : 0;
    const mismatch = actualType !== expectedType;
    const uncertainty = 1 - probability;
    if (!mismatch && probability >= 0.8 && conflicts <= 0)
        return [];
    const base = mismatch
        ? 0.65 + 0.35 * uncertainty
        : 0.35 + 0.45 * uncertainty + 0.2 * clamp01(conflicts);
    const evidenceFactor = 0.25 + 0.75 * clamp01(evidence / 4);
    const weight = clamp01(base * evidenceFactor);
    if (weight < 0.2)
        return [];
    return [{ label: 'predictive-residual', bbox, weight }];
}
