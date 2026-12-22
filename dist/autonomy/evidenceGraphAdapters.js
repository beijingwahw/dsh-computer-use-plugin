import { verifyActionEvidenceContract } from './actionEvidenceContract.js';
import { safeCount } from '../dialects/numbers.js';
import { verifyCausalSpineSnapshot } from '../kernel/causalSpine.js';
const clip = (value, max = 256) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fold = (value) => clip(value, 256).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const surfaceKey = (surface) => surface && surface.trim() !== '' ? surface.trim() : 'main';
export function snapshotEvidenceSubject(sessionId, surface) {
    return `snapshot:${clip(sessionId, 128) || '_anon'}:${surfaceKey(surface)}`;
}
export function criterionEvidenceSubject(surface, criterion) {
    return `criterion:${surfaceKey(surface)}:${fold(criterion)}`;
}
function snapshotValue(snapshot) {
    return {
        width: snapshot.width,
        height: snapshot.height,
        dhash: snapshot.dhash,
        textDigest: typeof snapshot.textDigest === 'string' ? snapshot.textDigest.slice(0, 512) : '',
        popups: Array.isArray(snapshot.popups) ? snapshot.popups.slice(0, 16).map(item => clip(item, 200)) : [],
        focusedRegion: snapshot.focusedRegion,
        sceneLabel: clip(snapshot.sceneLabel, 200),
        notes: Array.isArray(snapshot.notes) ? snapshot.notes.slice(0, 16).map(item => clip(item, 200)) : [],
        degraded: Array.isArray(snapshot.degraded) ? snapshot.degraded.slice(0, 16).map(item => clip(item, 64)) : [],
    };
}
function elementClaim(element) {
    const box = element.bbox;
    return [
        clip(element.role, 64) || 'unknown',
        Number.isFinite(box?.x0) ? Math.round(box.x0 * 1000) / 1000 : 0,
        Number.isFinite(box?.y0) ? Math.round(box.y0 * 1000) / 1000 : 0,
        Number.isFinite(box?.x1) ? Math.round(box.x1 * 1000) / 1000 : 0,
        Number.isFinite(box?.y1) ? Math.round(box.y1 * 1000) / 1000 : 0,
    ].join('|');
}
function elementValue(element) {
    return {
        label: clip(element.label, 256),
        role: clip(element.role, 64),
        bbox: element.bbox,
        center: element.center,
        confidence: element.confidence,
        snapshotSource: element.source,
        interactive: element.interactive,
    };
}
function sourceOfElement(element) {
    if (element.source === 'vlm' || element.source === 'fusion')
        return 'vlm';
    return 'local';
}
function safeActionValue(action) {
    const target = action?.target;
    const payload = action?.payload && typeof action.payload === 'object' ? action.payload : {};
    const text = payload.text;
    const keys = Array.isArray(payload.keys) ? payload.keys.filter((key) => typeof key === 'string').slice(0, 16) : [];
    const modifiers = Array.isArray(payload.modifiers)
        ? payload.modifiers.filter((key) => typeof key === 'string').slice(0, 8)
        : [];
    return {
        kind: clip(action?.kind, 64) || 'unknown',
        targetLabel: clip(target?.label, 256),
        targetCenter: target?.center ?? null,
        targetBbox: target?.bbox ?? null,
        clickCount: typeof payload.click_count === 'number' ? payload.click_count : typeof payload.clickCount === 'number' ? payload.clickCount : null,
        direction: clip(payload.direction, 32),
        keys,
        modifiers,
        textLength: typeof text === 'string' ? text.length : null,
        payloadKeys: Object.keys(payload).sort().slice(0, 24),
        rationaleLength: typeof action?.rationale === 'string' ? action.rationale.length : 0,
        expectedEffectLength: typeof action?.expectedEffect === 'string' ? action.expectedEffect.length : 0,
        riskTier: clip(action?.riskTier, 32),
    };
}
function safeOutcomeValue(outcome) {
    let contract = null;
    if (outcome.actionEvidenceContract) {
        try {
            const candidate = structuredClone(outcome.actionEvidenceContract);
            if (verifyActionEvidenceContract(candidate, outcome))
                contract = candidate;
        }
        catch { /* An invalid graph projection does not invalidate the executor result. */ }
    }
    const verification = outcome.verification;
    const flag = (value) => typeof value === 'boolean' ? value : null;
    let causal;
    if (outcome.causalEvidence && verifyCausalSpineSnapshot(outcome.causalEvidence).ok) {
        const snapshot = outcome.causalEvidence;
        causal = {
            version: snapshot.version,
            runId: snapshot.runId,
            stage: snapshot.stage,
            status: snapshot.status,
            seq: snapshot.seq,
            anchorDigest: snapshot.anchorDigest,
            headDigest: snapshot.headDigest,
            snapshotDigest: snapshot.snapshotDigest,
            eventCount: snapshot.events.length,
            invariantCount: snapshot.invariants.length,
        };
    }
    const macroReasons = ['resolve-failed', 'provenance-rejected', 'gate-rejected', 'budget-steps', 'budget-ms',
        'reanchor-failed', 'dispatch-failed', 'dispatch-stale', 'spot-flat'];
    return {
        outcome: outcome.outcome,
        physicalDispatches: safeCount(outcome.physicalDispatches) ? outcome.physicalDispatches : null,
        criteriaEvidence: Array.isArray(outcome.criteriaEvidence)
            ? outcome.criteriaEvidence.slice(0, 64).flatMap(({ index, status }) => safeCount(index) && (status === 'met' || status === 'violated') ? [{ index, status }] : [])
            : [],
        dispatchFreshness: outcome.dispatchFreshness === 'stale' ? 'stale' : null,
        verification: verification ? {
            roiChanged: flag(verification.roiChanged),
            expectedHit: flag(verification.expectedHit),
            roiOcrChanged: flag(verification.roiOcrChanged),
            fullscreenChanged: flag(verification.fullscreenChanged),
            noise: flag(verification.noise),
            steady: flag(verification.steady),
            steadyPolls: safeCount(verification.steadyPolls) ? verification.steadyPolls : null,
            retries: safeCount(verification.retries) ? verification.retries : null,
            degraded: Array.isArray(verification.degraded) ? verification.degraded.slice(0, 32).filter(tag => tag === 'roi' || tag === 'steady-sample' || tag === 'steady-timeout' ||
                (typeof tag === 'string' && tag.length <= 256 && tag.startsWith('macro:') &&
                    tag.slice(6).split('/').every(reason => macroReasons.includes(reason)))) : [],
        } : null,
        actionEvidenceContract: contract,
        ...(causal ? { causal } : {}),
    };
}
export function recordSnapshotEvidence(graph, snapshot, context = {}) {
    try {
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? null;
        const at = Number.isFinite(context.at) ? context.at : snapshot.takenAt;
        const subject = snapshotEvidenceSubject(sessionId, surface);
        const previous = graph.latest(subject, { sessionId, surface, kind: 'observation', now: at });
        const observation = graph.addNode({
            kind: 'observation',
            subject,
            claim: snapshot.dhash ? `dhash:${snapshot.dhash}` : `frame:${snapshot.takenAt}`,
            value: snapshotValue(snapshot),
            confidence: null,
            source: 'perception',
            sourceRef: context.sourceRef ?? `snapshot:${snapshot.takenAt}`,
            sessionId,
            surface,
            frameId: snapshot.dhash,
            scope: `frame:${snapshot.dhash ?? snapshot.takenAt}`,
            at,
        });
        if (!observation)
            return null;
        if (previous)
            graph.supersede(previous.id, observation.id, 'new perception frame');
        const frameScope = `frame:${snapshot.dhash ?? snapshot.takenAt}`;
        for (const element of snapshot.elements) {
            const label = fold(element.label);
            if (label === '')
                continue;
            const elementSubject = `element:${surfaceKey(surface)}:${label}`;
            const oldElement = graph.latest(elementSubject, { sessionId, surface, kind: 'element', now: at });
            const row = graph.addNode({
                kind: 'element',
                subject: elementSubject,
                claim: elementClaim(element),
                value: elementValue(element),
                confidence: element.confidence,
                source: sourceOfElement(element),
                sourceRef: observation.id,
                sessionId,
                surface,
                frameId: snapshot.dhash,
                scope: frameScope,
                at,
            });
            if (!row)
                continue;
            graph.addEdge({ from: row.id, to: observation.id, relation: 'observed-in', at });
            if (oldElement)
                graph.supersede(oldElement.id, row.id, 'same element observed in a newer frame');
        }
        if (typeof snapshot.textDigest === 'string' && snapshot.textDigest !== '') {
            const textSubject = `text:${surfaceKey(surface)}`;
            const oldText = graph.latest(textSubject, { sessionId, surface, kind: 'text', now: at });
            const text = graph.addNode({
                kind: 'text',
                subject: textSubject,
                claim: snapshot.textDigest.slice(0, 120),
                value: {
                    text: snapshot.textDigest.slice(0, 512),
                    truncated: snapshot.degraded.includes('digest-truncated'),
                },
                confidence: null,
                source: 'ocr',
                sourceRef: observation.id,
                sessionId,
                surface,
                frameId: snapshot.dhash,
                scope: frameScope,
                at,
            });
            if (text) {
                graph.addEdge({ from: text.id, to: observation.id, relation: 'observed-in', at });
                if (oldText)
                    graph.supersede(oldText.id, text.id, 'new OCR observation');
            }
        }
        for (const popup of snapshot.popups) {
            const text = clip(popup, 200);
            if (text === '')
                continue;
            const row = graph.addNode({
                kind: 'text',
                subject: `popup:${surfaceKey(surface)}:${fold(text)}`,
                claim: text,
                value: { popup: text },
                confidence: null,
                source: 'system',
                sourceRef: observation.id,
                sessionId,
                surface,
                frameId: snapshot.dhash,
                scope: frameScope,
                at,
            });
            if (row)
                graph.addEdge({ from: row.id, to: observation.id, relation: 'observed-in', at });
        }
        if (snapshot.sceneLabel !== '') {
            const sceneSubject = `scene:${surfaceKey(surface)}`;
            const oldScene = graph.latest(sceneSubject, { sessionId, surface, kind: 'fact', now: at });
            const scene = graph.addNode({
                kind: 'fact',
                subject: sceneSubject,
                claim: clip(snapshot.sceneLabel, 200),
                value: { sceneLabel: clip(snapshot.sceneLabel, 200) },
                confidence: null,
                source: 'vlm',
                sourceRef: observation.id,
                sessionId,
                surface,
                frameId: snapshot.dhash,
                scope: frameScope,
                at,
            });
            if (scene) {
                graph.addEdge({ from: scene.id, to: observation.id, relation: 'observed-in', at });
                if (oldScene)
                    graph.supersede(oldScene.id, scene.id, 'new scene observation');
            }
        }
        const latestAction = graph.latest(undefined, { sessionId, surface, kind: 'action', until: at, now: at });
        if (latestAction) {
            // The observation was allocated above. Its ID cannot have a prior link.
            graph.addEdge({
                from: latestAction.id,
                to: observation.id,
                relation: 'follows',
                at,
                reason: 'observation followed the most recent action',
            });
        }
        return observation;
    }
    catch {
        return null;
    }
}
export function recordActionEvidence(graph, action, outcome, context = {}) {
    try {
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? null;
        const at = Number.isFinite(context.at) ? context.at : Date.now();
        const value = safeActionValue(action);
        const kind = clip(value.kind, 64) || 'unknown';
        const targetLabel = clip(value.targetLabel, 256);
        const actionNode = graph.addNode({
            kind: 'action',
            subject: `action:${sessionId}:${surfaceKey(surface)}`,
            claim: `${kind}:${targetLabel || 'unlabelled'}`,
            value,
            confidence: null,
            source: 'model',
            sourceRef: context.sourceRef ?? 'autonomy:execute',
            sessionId,
            surface,
            scope: `action:${at}`,
            at,
        });
        if (!actionNode)
            return null;
        const outcomeNode = graph.addNode({
            kind: 'outcome',
            subject: `outcome:${actionNode.id}`,
            claim: outcome.outcome,
            value: safeOutcomeValue(outcome),
            confidence: null,
            source: 'system',
            sourceRef: actionNode.id,
            sessionId,
            surface,
            scope: `outcome:${at}`,
            at,
        });
        if (!outcomeNode)
            return null;
        graph.addEdge({ from: actionNode.id, to: outcomeNode.id, relation: 'causes', at });
        if (context.beforeNodeId && graph.getNode(context.beforeNodeId)) {
            graph.addEdge({ from: actionNode.id, to: context.beforeNodeId, relation: 'used', at });
        }
        return { action: actionNode, outcome: outcomeNode };
    }
    catch {
        return null;
    }
}
const RECOVERY_CLASSES = new Set([
    'interrupted-post-boundary', 'orphan-settlement', 'orphan-event', 'duplicate-terminal', 'incomplete-history',
]);
/** Project only closed, secret-safe durable recovery facts; never changes execution behavior. */
export function recordRecoveryEvidence(graph, recovery, context = {}) {
    try {
        if (!recovery || typeof recovery !== 'object' || !RECOVERY_CLASSES.has(recovery.classification))
            return null;
        if (typeof recovery.lifecycleId !== 'string' || !/^ALC-[0-9a-f]{32}$/.test(recovery.lifecycleId))
            return null;
        if (typeof recovery.runId !== 'string' || !/^[0-9a-f]{16}$/.test(recovery.runId))
            return null;
        if (!Number.isSafeInteger(recovery.firstAt) || !Number.isSafeInteger(recovery.lastAt) || recovery.lastAt < recovery.firstAt)
            return null;
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? recovery.surface ?? null;
        const surfaceKey = surface && surface.trim() !== '' ? surface.trim() : 'main';
        const at = Number.isSafeInteger(recovery.lastAt) ? recovery.lastAt : Date.now();
        const row = graph.addNode({
            kind: 'recovery',
            subject: `recovery:${recovery.runId}:${surfaceKey}`,
            claim: recovery.classification,
            value: {
                lifecycleId: recovery.lifecycleId,
                runId: recovery.runId,
                classification: recovery.classification,
                recommendedAction: clip(recovery.recommendedAction, 64),
                actionKey: clip(recovery.actionKey, 128),
                dangerous: recovery.dangerous === true,
                planId: clip(recovery.planId, 64),
                windowId: clip(recovery.windowId, 64),
                tokenId: clip(recovery.tokenId, 8),
                traceDigest: clip(recovery.traceDigest, 64),
                firstAt: recovery.firstAt,
                lastAt: recovery.lastAt,
            },
            confidence: null,
            source: 'system',
            sourceRef: `durable-wal:${recovery.lifecycleId}`,
            sessionId,
            surface,
            scope: `recovery:${recovery.runId}`,
            at,
        });
        if (!row || !context.observationNodeId)
            return row;
        const observation = graph.getNode(context.observationNodeId);
        if (!observation || observation.kind !== 'observation' || observation.sessionId !== sessionId || observation.surface !== surface)
            return row;
        if (!Number.isSafeInteger(observation.at) || observation.at < recovery.lastAt)
            return row;
        graph.addEdge({
            from: row.id,
            to: observation.id,
            relation: 'follows',
            at: observation.at,
            reason: 'fresh same-surface perception after interrupted lifecycle',
        });
        return row;
    }
    catch {
        return null;
    }
}
const INPUT_HOLD_RECOMMENDATIONS = new Set([
    'inspect-input-holds', 'release-required', 'human-review-required', 'none', 'integrity-review-required',
]);
/** Project only physically reviewed, closed input-hold recovery facts; never mutates lease state. */
export function recordInputHoldRecoveryEvidence(graph, recovery, context = {}) {
    try {
        if (!recovery || typeof recovery !== 'object' || recovery.classification !== 'expiry-unverified')
            return null;
        if (typeof recovery.holdLifecycleId !== 'string' || !/^IHL-[0-9a-f]{32}$/.test(recovery.holdLifecycleId))
            return null;
        if (recovery.kind !== 'key' && recovery.kind !== 'mouse')
            return null;
        if (typeof recovery.targetDigest !== 'string' || !/^[0-9a-f]{16}$/.test(recovery.targetDigest))
            return null;
        if (recovery.holdRef !== undefined && (typeof recovery.holdRef !== 'string' || !/^[0-9a-f]{16}$/.test(recovery.holdRef)))
            return null;
        if (recovery.ttlMs !== undefined && (!Number.isInteger(recovery.ttlMs) || recovery.ttlMs < 1 || recovery.ttlMs > 120000))
            return null;
        if (recovery.expiresAt !== undefined && (!Number.isSafeInteger(recovery.expiresAt) || recovery.expiresAt < 0))
            return null;
        if (recovery.reasonCode !== undefined && (typeof recovery.reasonCode !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(recovery.reasonCode)))
            return null;
        if (!INPUT_HOLD_RECOMMENDATIONS.has(recovery.recommendedAction))
            return null;
        if (!Number.isSafeInteger(recovery.firstAt) || !Number.isSafeInteger(recovery.lastAt) || recovery.lastAt < recovery.firstAt)
            return null;
        if (recovery.surface !== 'host:0')
            return null;
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? recovery.surface;
        if (surface !== 'host:0' || !context.observationNodeId)
            return null;
        const observation = graph.getNode(context.observationNodeId);
        if (!observation || observation.kind !== 'observation' || observation.sessionId !== sessionId || observation.surface !== surface)
            return null;
        if (!Number.isSafeInteger(observation.at) || observation.at < recovery.lastAt)
            return null;
        const row = graph.addNode({
            kind: 'input-hold-recovery',
            subject: `input-hold-recovery:${recovery.holdLifecycleId}:host:0`,
            claim: 'expiry-unverified',
            value: {
                holdLifecycleId: recovery.holdLifecycleId,
                classification: 'expiry-unverified',
                recommendedAction: recovery.recommendedAction,
                kind: recovery.kind,
                targetDigest: recovery.targetDigest,
                ...(recovery.holdRef !== undefined ? { holdRef: recovery.holdRef } : {}),
                ...(recovery.ttlMs !== undefined ? { ttlMs: recovery.ttlMs } : {}),
                ...(recovery.expiresAt !== undefined ? { expiresAt: recovery.expiresAt } : {}),
                ...(recovery.reasonCode !== undefined ? { reasonCode: recovery.reasonCode } : {}),
                firstAt: recovery.firstAt,
                lastAt: recovery.lastAt,
                physicalReview: 'empty-active-holds',
            },
            confidence: null,
            source: 'system',
            sourceRef: `durable-wal:${recovery.holdLifecycleId}`,
            sessionId,
            surface,
            scope: `input-hold-recovery:${recovery.holdLifecycleId}`,
            at: recovery.lastAt,
        });
        if (!row)
            return null;
        graph.addEdge({
            from: row.id,
            to: observation.id,
            relation: 'follows',
            at: observation.at,
            reason: 'fresh same-surface empty active-holds review after input-hold expiry',
        });
        return row;
    }
    catch {
        return null;
    }
}
export function recordFactEvidence(graph, fact, context = {}) {
    try {
        const sessionId = clip(context.sessionId, 128) || fact.sessionId || '_anon';
        const surface = context.surface ?? fact.surface ?? null;
        const source = fact.evidenceRef.includes('UIA')
            ? 'uia'
            : fact.evidenceRef.includes('pixel')
                ? 'pixel'
                : fact.evidenceRef.includes('semantic')
                    ? 'ocr'
                    : 'memory';
        return graph.addNode({
            kind: 'fact',
            subject: criterionEvidenceSubject(surface, fact.criterion),
            claim: fact.criterion,
            value: {
                kind: fact.kind,
                fingerprint: fact.fingerprint,
                evidenceRef: clip(fact.evidenceRef, 256),
                point: fact.point,
            },
            confidence: null,
            source,
            sourceRef: fact.evidenceRef,
            sessionId,
            surface,
            frameId: fact.fingerprint,
            scope: `fact:${surfaceKey(surface)}`,
            at: fact.at,
        });
    }
    catch {
        return null;
    }
}
export function recordFinalStateEvidence(graph, observation, context = {}) {
    try {
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? null;
        const at = Number.isFinite(context.at) ? context.at : Date.now();
        const row = graph.addNode({
            kind: 'final-state',
            subject: `final-state:${sessionId}:${surfaceKey(surface)}`,
            claim: observation.status,
            value: {
                status: observation.status,
                evidence: clip(observation.evidence, 512),
                checkpoints: Array.isArray(observation.checkpoints)
                    ? observation.checkpoints.slice(0, 256).map(check => ({
                        index: check.index,
                        kind: clip(check.kind, 128),
                        status: check.status,
                        evidence: clip(check.evidence, 512),
                    }))
                    : [],
                partialScore: observation.partialScore ?? null,
            },
            confidence: observation.status === 'pass' ? 1 : observation.status === 'fail' ? 0 : null,
            source: 'final-state',
            sourceRef: context.sourceRef ?? 'final-state-observer',
            sessionId,
            surface,
            scope: `final:${clip(context.specRevision, 128) || 'none'}`,
            at,
        });
        if (!row || !Array.isArray(observation.checkpoints) || !Array.isArray(context.criteria))
            return row;
        for (const check of observation.checkpoints) {
            if (check.status === 'error')
                continue;
            const criterion = context.criteria[check.index];
            if (typeof criterion !== 'string' || criterion === '')
                continue;
            const fact = graph.latest(criterionEvidenceSubject(surface, criterion), { sessionId, surface, kind: 'fact', now: at });
            if (!fact)
                continue;
            graph.addEdge({
                from: row.id,
                to: fact.id,
                relation: check.status === 'pass' ? 'supports' : 'contradicts',
                at,
                reason: `final-state checkpoint ${check.index} ${check.status}`,
            });
        }
        return row;
    }
    catch {
        return null;
    }
}
/** Store only sanitized planning metadata; predictions never become verified facts. */
export function recordPredictivePlanEvidence(graph, plan, context = {}) {
    try {
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? null;
        const at = Number.isFinite(context.at) ? context.at : Date.now();
        const row = graph.addNode({
            kind: 'prediction',
            subject: `prediction:${sessionId}:${surfaceKey(surface)}`,
            claim: `choose:${clip(plan.chosenSignature, 160) || 'unknown'}`,
            value: {
                chosenSignature: clip(plan.chosenSignature, 160),
                score: Number.isFinite(plan.score) ? plan.score : null,
                ranked: Array.isArray(plan.ranked)
                    ? plan.ranked.slice(0, 16).map(item => ({
                        signature: clip(item.signature, 160),
                        score: Number.isFinite(item.score) ? item.score : null,
                    }))
                    : [],
                path: Array.isArray(plan.path)
                    ? plan.path.slice(0, 8).map(step => ({
                        signature: clip(step.signature, 160),
                        fromType: clip(step.fromType, 128),
                        toType: clip(step.toType, 128),
                        probability: Number.isFinite(step.probability) ? step.probability : null,
                        utility: Number.isFinite(step.utility) ? step.utility : null,
                        modelEvidence: Number.isFinite(step.modelEvidence) ? step.modelEvidence : null,
                        conflicts: Number.isFinite(step.conflicts) ? step.conflicts : null,
                    }))
                    : [],
                budget: {
                    depth: Number.isFinite(plan.budget?.depth) ? plan.budget.depth : null,
                    nodes: Number.isFinite(plan.budget?.nodes) ? plan.budget.nodes : null,
                    modelReads: Number.isFinite(plan.budget?.modelReads) ? plan.budget.modelReads : null,
                    durationMs: Number.isFinite(plan.budget?.durationMs) ? plan.budget.durationMs : null,
                    exhausted: plan.budget?.exhausted === true,
                },
                ...(plan.calibration && plan.calibration.version === 1 && plan.calibration.secretSafe === true
                    ? {
                        calibration: {
                            version: 1,
                            secretSafe: true,
                            observed: Number.isSafeInteger(plan.calibration.observed) ? plan.calibration.observed : null,
                            matchRate: Number.isFinite(plan.calibration.matchRate) ? plan.calibration.matchRate : null,
                            meanBrierScore: Number.isFinite(plan.calibration.meanBrierScore) ? plan.calibration.meanBrierScore : null,
                            reliability: Number.isFinite(plan.calibration.reliability) ? plan.calibration.reliability : null,
                            applied: plan.calibration.applied === true,
                            reason: clip(plan.calibration.reason, 32),
                        },
                    }
                    : {}),
            },
            confidence: null,
            source: 'model',
            sourceRef: context.sourceRef ?? 'predictive-planner',
            sessionId,
            surface,
            scope: `plan:${at}`,
            at,
        });
        if (row && context.beforeNodeId && graph.getNode(context.beforeNodeId)) {
            graph.addEdge({ from: row.id, to: context.beforeNodeId, relation: 'derived-from', at });
        }
        return row;
    }
    catch {
        return null;
    }
}
const PREDICTIVE_OUTCOME_STATUSES = new Set([
    'matched', 'mismatched', 'not-dispatched', 'unobserved', 'invalid-observation',
]);
/** Project a closed calibration record without turning a forecast into a fact. */
export function recordPredictiveOutcomeEvidence(graph, record, context = {}) {
    try {
        if (!record || typeof record !== 'object' || !PREDICTIVE_OUTCOME_STATUSES.has(record.status))
            return null;
        if (typeof record.id !== 'string' || !/^po:[1-9]\d*$/.test(record.id))
            return null;
        if (typeof record.actionDigest !== 'string' || !/^[0-9a-f]{64}$/.test(record.actionDigest))
            return null;
        if (typeof record.expectedTypeDigest !== 'string' || !/^[0-9a-f]{64}$/.test(record.expectedTypeDigest))
            return null;
        const sessionId = clip(context.sessionId, 128) || '_anon';
        const surface = context.surface ?? null;
        const at = Number.isFinite(context.at)
            ? context.at
            : Number.isFinite(record.settledAt)
                ? record.settledAt
                : record.armedAt;
        const row = graph.addNode({
            kind: 'prediction-outcome',
            subject: `prediction-outcome:${record.sessionDigest.slice(0, 16)}:${record.id}:${record.armedAt}`,
            claim: record.status,
            value: {
                recordId: record.id,
                predictionNodeId: record.predictionNodeId,
                observationNodeId: record.observationNodeId,
                actionDigest: record.actionDigest,
                sourceTypeDigest: record.sourceTypeDigest,
                expectedTypeDigest: record.expectedTypeDigest,
                actualTypeDigest: record.actualTypeDigest,
                sessionDigest: record.sessionDigest,
                surfaceDigest: record.surfaceDigest,
                probability: Number.isFinite(record.probability) ? record.probability : null,
                modelEvidence: Number.isFinite(record.modelEvidence) ? record.modelEvidence : null,
                conflicts: Number.isFinite(record.conflicts) ? record.conflicts : null,
                physicalDispatches: Number.isFinite(record.physicalDispatches) ? record.physicalDispatches : null,
                brierScore: Number.isFinite(record.brierScore) ? record.brierScore : null,
                latencyMs: Number.isFinite(record.latencyMs) ? record.latencyMs : null,
            },
            confidence: null,
            source: 'verifier',
            sourceRef: record.predictionNodeId ?? 'predictive-outcome-ledger',
            sessionId,
            surface,
            scope: `prediction-outcome:${record.id}`,
            at,
        });
        if (!row)
            return null;
        const prediction = record.predictionNodeId ? graph.getNode(record.predictionNodeId) : null;
        if (prediction && prediction.kind === 'prediction' && prediction.sessionId === sessionId && prediction.surface === surface) {
            graph.addEdge({
                from: row.id,
                to: prediction.id,
                relation: record.status === 'matched' ? 'supports' : record.status === 'mismatched' ? 'refines' : 'derived-from',
                at,
                reason: 'forecast reconciled with fresh perception',
            });
        }
        const observation = record.observationNodeId ? graph.getNode(record.observationNodeId) : null;
        if (observation && observation.kind === 'observation' && observation.sessionId === sessionId && observation.surface === surface) {
            graph.addEdge({ from: row.id, to: observation.id, relation: 'derived-from', at, reason: 'fresh same-surface observation' });
        }
        return row;
    }
    catch {
        return null;
    }
}
