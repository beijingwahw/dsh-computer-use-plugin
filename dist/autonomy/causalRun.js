import { canonicalDigest } from '../contentDigest.js';
import { CausalSpine, verifyCausalSpineSnapshot } from '../kernel/causalSpine.js';
import { CausalSpineForkLedger } from '../kernel/causalSpineFork.js';
import { CausalChoice } from './causalChoice.js';
// These are mutually exclusive forecasts of one action. No branch has an executor.
const routes = {
    effect: ['accepted', 'completed', 'completed'],
    unchanged: ['accepted', 'unknown', 'unknown'],
    failed: ['accepted', 'failed', 'failed'],
    withheld: ['rejected', 'failed', 'failed'],
};
const stages = ['act', 'verify', 'terminal'];
function digestAction(action) {
    return canonicalDigest({ kind: action.kind, risk: action.riskTier,
        expected: action.expectedEffect, target: action.target, payload: action.payload });
}
/** One bounded execution segment. A resumed pilot gets a new segment. */
export class AutonomousCausalRun {
    #live;
    #choice = new CausalChoice();
    #recent = [];
    #attempts = 0;
    #comparisons = 0;
    #divergences = 0;
    #interruptions = 0;
    #feedbackCurrent = false;
    #disabled = false;
    #choicesEnabled;
    constructor(runId, choicesEnabled = true) {
        this.#live = new CausalSpine({ runId, maxEvents: 12 });
        this.#choicesEnabled = choicesEnabled;
    }
    get needsObservation() { return this.#choicesEnabled && !this.#disabled && this.#choice.needsObservation; }
    choose(ctx, decision, surface, revision) {
        if (!this.#choicesEnabled || this.#disabled)
            return decision;
        try {
            return this.#choice.propose(this.#live, ctx, decision, surface, revision, digestAction);
        }
        catch {
            this.#choice.reset();
            return decision;
        }
    }
    /** The only data returned to a policy is a detached, descriptive summary. */
    feedback(previous) {
        const row = this.#recent.at(-1);
        if (!row || !this.#feedbackCurrent || this.#disabled)
            return undefined;
        // A skipped or synthetic step can change history without a new physical
        // attempt. Only feed back a verified result for the actual prior action.
        if (previous) {
            try {
                if (!row.runtimeDigest || digestAction(previous) !== row.actionDigest)
                    return undefined;
            }
            catch {
                return undefined;
            }
        }
        const { attempt, forecast, observed, firstDifference, physicalDispatches } = row;
        return { attempt, forecast, observed, physicalDispatches,
            ...(firstDifference === undefined ? {} : { firstDifference }) };
    }
    interrupt(stage) {
        if (this.#disabled)
            return;
        try {
            this.#interruptions++;
            this.#choice.reset();
            this.#live.recover('failed', undefined, stage);
            this.#live.terminal('aborted', undefined, stage);
            // Feedback from a previous observation cannot describe this interruption.
            this.#feedbackCurrent = false;
        }
        catch {
            this.#disabled = true;
        }
    }
    /** Prepare synchronously before the deadline and publication fences are rechecked. */
    prepare(action, frame) {
        if (this.#disabled)
            return undefined;
        try {
            const attempt = ++this.#attempts;
            this.#feedbackCurrent = false;
            const actionDigest = digestAction(action);
            const choice = this.#choice.take(actionDigest, this.#live.snapshot().snapshotDigest, frame);
            this.#live.observe(frame ? 'accepted' : 'unknown', { frame, attempt });
            this.#live.decide('accepted', { actionDigest, ...(choice ? { choice } : {}) });
            const ledger = new CausalSpineForkLedger({ maxBranches: 4 });
            const branches = new Map();
            const forecast = action.expectedEffect === 'none' ? 'unchanged' : 'effect';
            for (const route of Object.keys(routes)) {
                const id = ledger.fork(this.#live, route).forkId;
                if (!id)
                    throw new Error('fork');
                for (const [i, stage] of stages.entries()) {
                    if (!ledger.record(id, { stage, status: routes[route][i], at: attempt }).accepted)
                        throw new Error('record');
                }
                if (!ledger.seal(id).ok)
                    throw new Error('seal');
                branches.set(route, id);
            }
            const selected = ledger.adopt(branches.get(forecast), this.#live).proposal;
            if (!selected)
                throw new Error('stale');
            const forecastDigest = ledger.snapshot().ledgerDigest;
            let settled = false;
            return (result) => {
                if (settled || this.#disabled)
                    return;
                settled = true;
                try {
                    if (this.#live.snapshot().snapshotDigest !== selected.parentSnapshotDigest) {
                        this.#disabled = true;
                        return;
                    }
                    const count = result.physicalDispatches;
                    const physicalDispatches = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
                    const runtime = result.causalEvidence;
                    const valid = runtime && verifyCausalSpineSnapshot(runtime).ok &&
                        runtime.runId === selected.runId && runtime.stage === 'terminal';
                    const stale = result.dispatchFreshness === 'stale';
                    const uncertain = result.browserFormCommit === 'unknown' || result.speculativeCommit === 'unknown' ||
                        (runtime !== undefined && !valid);
                    const act = physicalDispatches === null ? 'unknown' : physicalDispatches ? 'accepted' : 'rejected';
                    const effect = stale || uncertain ? 'unknown'
                        : result.outcome === 'error' ? 'failed' : result.outcome === 'regress' ? 'rejected'
                            : result.outcome === 'progress' && valid && runtime.status === 'completed' ? 'completed' : 'unknown';
                    this.#live.act(act, { physicalDispatches });
                    this.#live.verify(effect, { outcome: result.outcome, runtime: valid ? runtime.snapshotDigest : null });
                    this.#live.terminal(stale ? 'aborted' : effect, { stale, uncertain });
                    const observedTrace = this.#live.snapshot();
                    let observed = stale ? 'stale' : uncertain ? 'interrupted' : 'unclassified';
                    let firstDifference;
                    for (const [route, id] of branches) {
                        const comparison = ledger.compare(id, observedTrace);
                        if (comparison.outcome === 'inconclusive')
                            throw new Error('unverifiable');
                        if (!stale && !uncertain && comparison.outcome === 'matched')
                            observed = route;
                        if (route === forecast && comparison.outcome === 'diverged')
                            firstDifference = comparison.firstDifference;
                    }
                    this.#comparisons += branches.size;
                    if (firstDifference !== undefined)
                        this.#divergences++;
                    this.#recent.push({ attempt, forecast, observed, actionDigest, physicalDispatches,
                        ...(choice ? { choiceDigest: canonicalDigest(choice) } : {}),
                        prefixDigest: selected.parentSnapshotDigest, forecastDigest, headDigest: observedTrace.headDigest,
                        ...(firstDifference !== undefined ? { firstDifference } : {}),
                        ...(valid ? { runtimeDigest: runtime.snapshotDigest } : {}) });
                    if (this.#recent.length > 4)
                        this.#recent.shift();
                    if (this.#choicesEnabled) {
                        this.#choice.settle(choice, this.#recent.at(-1), !!valid && !uncertain &&
                            (result.outcome === 'progress' || (result.outcome === 'no_effect' && runtime.status === 'unknown')));
                    }
                    this.#feedbackCurrent = !stale && !uncertain;
                }
                catch {
                    this.#disabled = true;
                }
            };
        }
        catch {
            this.#disabled = true;
            return undefined;
        }
    }
    report() {
        if (this.#disabled || (!this.#attempts && !this.#interruptions))
            return undefined;
        const snapshot = this.#live.snapshot();
        if (!verifyCausalSpineSnapshot(snapshot).ok || this.#comparisons !== 4 * this.#attempts)
            return undefined;
        const choices = this.#choicesEnabled ? this.#choice.summary() : undefined;
        const body = { version: 1, runId: snapshot.runId, attempts: this.#attempts,
            ...(choices ? { choices } : {}),
            comparisons: this.#comparisons, divergences: this.#divergences, interruptions: this.#interruptions,
            headDigest: snapshot.headDigest, recent: this.#recent.map(row => ({ ...row })) };
        return { ...body, reportDigest: canonicalDigest(body) };
    }
}
