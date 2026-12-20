import { distantTaps } from './browserTap.js';
import { AsyncLocalStorage } from 'node:async_hooks';
// Only the built-in socket correlates and retires individual pending ids.
// An injected transport may queue requests or associate replies by position.
const correlated = new WeakMap();
// One physical contact per native CDP target, across driver recreation.
// Do not evict unresolved targets on a timer, navigation or socket close.
const owners = new Map();
// Chromium can count two independent tasks as one double tap. Measure from
// observation of the previous release, even when activation was inconclusive.
export const tapSeparationMs = 550;
const nextTap = new Map();
export function waitForContact(request, next) {
    const key = correlated.get(request);
    const last = key && nextTap.get(key);
    if (!last || performance.now() >= last.until)
        return;
    const { until, verified } = last;
    if (next && verified && verified.chain === next.chain &&
        distantTaps(verified.point, next.point)) {
        return waitUnlessUnscaled(request, next.point, until);
    }
    return sleepUntil(until);
}
async function waitUnlessUnscaled(request, point, until) {
    try {
        const metrics = await request('Page.getLayoutMetrics');
        const v = metrics?.cssVisualViewport;
        if (v?.zoom === 1 && v.scale === 1 &&
            v.clientWidth === point.width && v.clientHeight === point.height)
            return;
    }
    catch { /* Missing geometry cannot justify a shorter wait. */ }
    await sleepUntil(until);
}
async function sleepUntil(until) {
    // A timer may wake early. The reservation remains held across the wait.
    for (;;) {
        const remaining = until - performance.now();
        if (remaining <= 0)
            return;
        await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining)));
    }
}
export function nativeContact(request) {
    return correlated.has(request);
}
export class UnresolvedBrowserContact extends Error {
    active;
    constructor(active) {
        super(active ? 'Browser contact in progress' : 'Browser contact termination unconfirmed');
        this.active = active;
    }
}
export function assertContactAvailable(request) {
    const key = correlated.get(request);
    if (key && owners.has(key))
        throw new UnresolvedBrowserContact(owners.get(key) !== null);
}
// A competing binding might have been prepared before the press. Reject
// subsequent probes on it as well, without revoking the owner's cleanup.
export function assertContactOwner(request) {
    const key = correlated.get(request);
    if (key && owners.has(key) && owners.get(key) !== request)
        throw new UnresolvedBrowserContact(owners.get(key) !== null);
}
export function reserveContact(request) {
    const key = correlated.get(request);
    if (!key)
        return;
    assertContactAvailable(request);
    owners.set(key, request);
    let done = false;
    return (terminated, released = false, verified) => {
        if (done || owners.get(key) !== request)
            return;
        done = true;
        if (!terminated) {
            owners.set(key, null);
            return;
        }
        owners.delete(key);
        if (released) {
            const now = performance.now();
            for (const [target, { until }] of nextTap)
                if (until <= now)
                    nextTap.delete(target);
            nextTap.set(key, { until: now + tapSeparationMs, verified });
        }
    };
}
const scope = new AsyncLocalStorage();
export function correlatedBrowserRequest(request, target) {
    correlated.set(request, target);
    return request;
}
// Called at the actual socket boundary. Late continuations may not issue new
// requests, even after the outer dispatch has closed its scope.
export function contactReads() {
    const active = scope.getStore();
    if (active && (active.expired || performance.now() >= active.until))
        throw Error('Contact expired');
    return active?.pending;
}
export async function checkContact(request, until, validate, cancel) {
    if (!correlated.has(request))
        return validate();
    const active = { until, pending: new Set(), expired: false };
    const close = () => {
        active.expired = true;
        for (const retire of active.pending)
            retire();
        active.pending.clear();
    };
    // The timer runs outside the read scope. Cancellation and the independent
    // event witness remain available even when all verification reads expire.
    const timer = setTimeout(() => {
        close();
        cancel();
    }, Math.max(0, Math.ceil(until - performance.now())));
    try {
        const valid = await scope.run(active, validate);
        return !active.expired && valid;
    }
    finally {
        clearTimeout(timer);
        close();
    }
}
