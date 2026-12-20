// Read-only crash recovery composition for durable input-hold leases.
// It never dispatches, acquires, releases or compensates a physical hold.
import { journal, readDurableInputHoldWal, } from './journal.js';
import { recoverDurableInputHoldEvents, } from './inputHoldLifecycle.js';
export function recoverDurableInputHoldJournal(walPath, options = {}) {
    try {
        const wal = readDurableInputHoldWal(walPath);
        const report = recoverDurableInputHoldEvents(wal.rows, {
            incompleteHistory: wal.incompleteHistory,
            now: options.now ?? Date.now(),
        });
        return {
            ok: wal.ok && report.ok,
            quarantined: wal.quarantined,
            incompleteHistory: wal.incompleteHistory,
            integrityIssues: [...wal.integrityIssues],
            report,
            ...(wal.error !== undefined ? { error: wal.error } : {}),
        };
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
            ok: false,
            quarantined: 0,
            incompleteHistory: true,
            integrityIssues: ['recovery-failed'],
            report: { ok: false, holds: [], integrityIssues: [{ code: 'recovery-failed' }], evicted: 0 },
            error: message,
        };
    }
}
const RECOVERY_CLASSES = new Set([
    'acquire-unknown', 'held', 'expiry-unverified', 'release-unknown',
    'release-failed', 'released', 'orphan', 'duplicate', 'incomplete',
]);
function emptyCapability() {
    return {
        level: 'os-delivery', singleWriter: false, platform: process.platform,
        directoryFsync: 'not-configured', lock: 'not-configured', adopted: false,
        walTip: null, walSeq: null, boot: null, incompleteHistory: true,
    };
}
function safeCapability(read) {
    try {
        return read();
    }
    catch {
        return emptyCapability();
    }
}
function queryLimit(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return 10;
    return Math.max(1, Math.min(50, Math.floor(value)));
}
function emptyCounts() {
    return {
        total: 0, acquire_unknown: 0, held: 0, expiry_unverified: 0,
        release_unknown: 0, release_failed: 0, released: 0, orphan: 0,
        duplicate: 0, incomplete: 0,
    };
}
function countsOf(holds) {
    const counts = emptyCounts();
    for (const item of holds) {
        counts.total++;
        if (item.classification === 'acquire-unknown')
            counts.acquire_unknown++;
        else if (item.classification === 'held')
            counts.held++;
        else if (item.classification === 'expiry-unverified')
            counts.expiry_unverified++;
        else if (item.classification === 'release-unknown')
            counts.release_unknown++;
        else if (item.classification === 'release-failed')
            counts.release_failed++;
        else if (item.classification === 'released')
            counts.released++;
        else if (item.classification === 'orphan')
            counts.orphan++;
        else if (item.classification === 'duplicate')
            counts.duplicate++;
        else if (item.classification === 'incomplete')
            counts.incomplete++;
    }
    return counts;
}
function failedQuery(capability, error, nextStep) {
    return {
        status: 'FAILED',
        state_anchor: {
            durable: true,
            capability,
            counts: emptyCounts(),
            quarantined: 0,
            evicted: 0,
            truncated: false,
        },
        holds: [],
        integrity_issues: [],
        next_step: nextStep,
        error,
    };
}
/**
 * Bounded, secret-safe, side-effect-free input-hold recovery query.
 * Invalid filters are rejected before the WAL reader is invoked.
 */
export function queryDurableInputHoldRecovery(walPath, options = {}) {
    const capability = safeCapability(options.capability ?? (() => journal.durableWalCapability()));
    if (options.classification !== undefined && !RECOVERY_CLASSES.has(options.classification)) {
        return failedQuery(capability, 'invalid-query', 'Invalid input-hold recovery query; no WAL read was performed.');
    }
    let recovery;
    try {
        const read = options.readWal ?? recoverDurableInputHoldJournal;
        recovery = options.now === undefined ? read(walPath) : read(walPath, { now: options.now });
    }
    catch {
        return failedQuery(capability, 'recovery-failed', 'The input-hold recovery query failed; inspect the durable journal configuration.');
    }
    if (recovery.error !== undefined) {
        const missing = recovery.error.includes('no retained generation');
        return failedQuery(capability, missing ? 'wal-missing' : 'wal-unreadable', missing
            ? 'No durable WAL history is available; configure a readable journal path before querying input-hold recovery.'
            : 'The durable WAL is unreadable; repair or restore it before trusting input-hold history.');
    }
    const counts = countsOf(recovery.report.holds);
    const filtered = recovery.report.holds
        .filter(item => options.classification !== undefined
        ? item.classification === options.classification
        : options.includeReleased === true || item.classification !== 'released')
        .sort((a, b) => b.lastAt - a.lastAt || a.holdLifecycleId.localeCompare(b.holdLifecycleId));
    const limit = queryLimit(options.limit);
    const truncated = filtered.length > limit;
    const holds = filtered.slice(0, limit);
    // The WAL scanner can reject a generation even if all retained events
    // are well formed. Do not let event-level success mask that rejection.
    const integrity = [...recovery.report.integrityIssues];
    if (recovery.integrityIssues.length > 0 || !recovery.ok || !recovery.report.ok) {
        if (!integrity.length)
            integrity.push({ code: 'wal-integrity-failed' });
    }
    const capabilityDegraded = capability.incompleteHistory || capability.directoryFsync === 'failed'
        || (capability.singleWriter && capability.lock !== 'acquired' && capability.lock !== 'stale-recovered');
    const hasIntegrityIssue = integrity.length > 0 || recovery.quarantined > 0
        || recovery.report.evicted > 0 || recovery.incompleteHistory;
    const unresolved = counts.acquire_unknown + counts.held + counts.expiry_unverified
        + counts.release_unknown + counts.release_failed + counts.orphan + counts.duplicate + counts.incomplete;
    const status = hasIntegrityIssue || unresolved > 0 || capabilityDegraded ? 'DEGRADED' : 'SUCCESS';
    let nextStep;
    if (counts.release_failed > 0) {
        nextStep = 'An input hold has a confirmed release failure; inspect input_holds/input_hold_audit and release or review it manually.';
    }
    else if (counts.held > 0) {
        nextStep = 'An input lease remains held; release it explicitly or wait for verified TTL expiry; do not blindly replay it.';
    }
    else if (counts.acquire_unknown + counts.release_unknown + counts.expiry_unverified > 0) {
        nextStep = 'Inspect input_holds/input_hold_audit before retrying; physical acquisition or release is unverified.';
    }
    else if (hasIntegrityIssue) {
        nextStep = 'Investigate WAL integrity issues before trusting input-hold history.';
    }
    else if (recovery.report.evicted > 0 || truncated) {
        nextStep = 'Narrow the input-hold recovery query; the report is bounded and older leases may be omitted.';
    }
    else {
        nextStep = 'No unresolved input holds require action.';
    }
    return {
        status,
        state_anchor: {
            durable: true,
            capability,
            counts,
            quarantined: recovery.quarantined,
            evicted: recovery.report.evicted,
            truncated,
        },
        holds,
        integrity_issues: options.includeIntegrityIssues === false ? [] : integrity,
        next_step: nextStep,
    };
}
