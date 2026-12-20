// Separate controller processes. Only the initial process can dispatch edits.
// The recovery process must corroborate the pending lifecycle before arming a writer.
import { readyForm } from './longHorizonBrowser.mjs';
import { readFileSync } from 'node:fs';
import { durableWalAcquireLock } from '../dist/durableWal.js';
import { durableActionLifecycleBindingDigest } from '../dist/actionLifecycleJournal.js';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { evaluateAutonomyRecoveryGate } from '../dist/autonomy/recoveryGate.js';
import { journal } from '../dist/journal.js';
import { createBrowserFormReader, createBrowserChoiceSession } from '../dist/autonomy/webBrowser.js';
import { queryDurableActionLifecycleRecovery, recoverDurableActionLifecycleJournal } from '../dist/actionLifecycleRecovery.js';

function requireState(value, reason) {
  if (!value) throw new Error(reason);
}

async function execute(plan) {
  const { mode, driver, journalFile, runId, ids, keys, rows, documentId, records } = plan;
  const wal = journalFile + '.wal';
  const last = rows.length;
  // Bind the journal to the logical document and origin. CDP endpoint and
  // target identifiers are ephemeral and must be replaceable after a browser
  // process restart without invalidating an already durable receipt chain.
  const binding = createHash('sha256').update(JSON.stringify([documentId, rows, driver.expectedPageUrl])).digest('hex');
  const arm = () => {
    journal.configure(true, journalFile, 1000);
    const armed = journal.armDurableWal({ fsync: true, singleWriter: true, staleRecovery: true, staleAfterMs: 1 });
    requireState(armed.ok, 'writer-unavailable');
  };
  const bindings = ids.map((lifecycleId, index) => durableActionLifecycleBindingDigest({
    lifecycleId, actionKey: keys[index], dangerous: false, dryRun: false, runId,
  }));
  const append = (index, stage) => {
    const result = journal.appendDurableActionLifecycle({
      v: 1, lifecycleId: ids[index], actionKey: keys[index], traceDigest: binding, bindingDigest: bindings[index],
      stage, at: Date.now(), dangerous: false, dryRun: false, surface: 'host:0', runId,
      phase: { intent: 'preparing', boundary: 'dispatched', settlement: 'settled' }[stage],
      ...(stage !== 'intent' && { dispatched: true, boundaryCrossed: true }),
      ...(stage === 'settlement' && { settlement: 'consumed' }),
    });
    requireState(result.ok && !result.skipped, 'wal-append-failed');
  };
  const begin = index => { append(index, 'intent'); append(index, 'boundary'); };
  // The application's durable receipt is one canonical JSON object per LF.
  // Trimming or accepting duplicate keys could turn a torn write into a receipt.
  const store = () => {
    const bytes = readFileSync(records);
    const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\n');
    requireState(lines.pop() === '', 'unterminated-record');
    return lines.map(line => {
      const record = JSON.parse(line);
      const { documentId, field, value, revision } = record;
      requireState(typeof documentId === 'string' && typeof field === 'string' && typeof value === 'string' &&
        Number.isSafeInteger(revision) && line === JSON.stringify({ documentId, field, value, revision }), 'invalid-record');
      return record;
    });
  };
  const matches = (record, i) => record?.documentId === documentId && record?.field === rows[i].field
    && record.value === rows[i].value && record.revision === i + 1;
  const canEdit = mode === 'run';
  const browser = canEdit ? await createBrowserChoiceSession(driver) : await createBrowserFormReader(driver);
  // Measurements are observational. Transfer a single ordered batch before
  // the deliberate last-ack crash instead of forcing a filesystem sync on
  // every phase. The final incomplete edit has no dispatch/verification time.
  const samples = [];
  let verifiedPrefixes = 0;
  const metric = (phase, index, started) => {
    samples.push({ phase, index, ms: Number((performance.now() - started).toFixed(3)) });
  };
  const publishMetrics = () => new Promise((resolve, reject) => {
    process.send({ samples, verifiedPrefixes }, error => error ? reject(error) : resolve());
  });
  const readDOM = async blank => {
    // A freshly restarted browser can expose an empty execution context before
    // the document body has painted. Reuse the bounded identity poll for every
    // read, so recovery never mistakes that transient empty form for a DOM
    // mismatch. The poll only accepts the exact document id and still returns
    // the live values for the current page.
    const expected = Object.fromEntries([['documentId', documentId], ...rows.map(row => [row.field, blank ? '' : row.value])]);
    const form = await readyForm(browser, documentId, expected);
    return form.values.documentId === documentId && form.invalidFields?.length === 0 &&
      rows.every(row => form.values[row.field] === (blank ? '' : row.value));
  };
  try {
    const browserMethods = Reflect.ownKeys(browser).sort();
    requireState(Object.isFrozen(browser) && JSON.stringify(browserMethods) ===
      JSON.stringify(canEdit ? ['close', 'observeForm', 'setChoice'] : ['close', 'observeForm']), 'unexpected-browser-capability');
    if (mode === 'run') {
      arm();
      begin(0);
      requireState(await readDOM(true), 'unexpected-initial-form');
      append(0, 'settlement');
      for (const [i, row] of rows.entries()) {
        append(i + 1, 'intent');
        // The application sends the ack through the parent only after its
        // own save handler has flushed the record. The last ack never arrives.
        const grounding = performance.now();
        const current = await readyForm(browser, documentId, Object.fromEntries([
          ['documentId', documentId],
          ...rows.map((previous, index) => [previous.field, index < i ? previous.value : '']),
        ]));
        requireState(current.invalidFields?.length === 0 &&
          current.visibleFields?.length === rows.length + 1 &&
          rows.every((previous, index) => current.values[previous.field] === (index < i ? previous.value : '')),
        'grounding-mismatch');
        metric('grounding', i + 1, grounding);
        if (i + 1 === last) await publishMetrics();
        const ack = once(process, 'message');
        append(i + 1, 'boundary');
        const dispatch = performance.now();
        const receipt = await browser.setChoice({ label: row.field, value: row.value });
        requireState(receipt.name === row.field && receipt.value === row.value, 'incorrect-receipt');
        metric('dispatch', i + 1, dispatch);
        const verification = performance.now();
        const [revision] = await ack;
        const saved = store();
        requireState(revision === i + 1, 'wrong-message');
        requireState(saved.length === revision, 'wrong-record-count');
        requireState(saved.every(matches), 'wrong-record');
        verifiedPrefixes++;
        metric('verification', i + 1, verification);
        append(i + 1, 'settlement');
      }
      throw new Error('final-ack-unexpected');
    }
    const finalOnly = mode === 'finish-verification';
    requireState(finalOnly || mode === 'resume' || mode === 'interrupt-verification' || mode === 'race', 'unknown-mode');
    const pending = finalOnly ? last + 1 : last;
    const review = () => {
      // The run filter, legacy check and exact sequence must refer to the
      // same immutable read. Rebuild the snapshot after acquiring the lock.
      const history = recoverDurableActionLifecycleJournal(wal);
      const query = options => queryDurableActionLifecycleRecovery(wal, { ...options, readWal: () => history });
      const gate = evaluateAutonomyRecoveryGate({
        token: documentId, startedAt: plan.startedAt, toolName: 'autonomy_resume',
        query: (_, options) => query(options),
      });
      requireState(gate.ok && gate.runId === runId && gate.recoveries.length === 1 &&
        gate.recoveries[0].lifecycleId === ids[pending], 'production-gate-rejected');
      const found = query({ runId, limit: 50, includeSettled: true });
      const ordered = found.recoveries.sort((a, b) => a.firstSeq - b.firstSeq);
      requireState(found.status === 'DEGRADED' && !found.integrity_issues.length &&
        !found.state_anchor.quarantined && !found.state_anchor.evicted && !found.state_anchor.truncated &&
        found.state_anchor.counts.total === pending + 1 && ordered.length === pending + 1 &&
        ordered.every((r, i) => r.runId === runId && r.lifecycleId === ids[i] && r.actionKey === keys[i] && r.traceDigest === binding && r.bindingDigest === bindings[i] &&
          r.surface === 'host:0' && r.dangerous === false && r.dryRun === false &&
          r.eventCount === (i === pending ? 2 : 3) && r.phase === (i === pending ? 'dispatched' : 'settled') &&
          r.settlement === (i === pending ? undefined : 'consumed') &&
          r.classification === (i === pending ? 'interrupted-post-boundary' : 'settled')),
        'wrong-interruption ' + JSON.stringify({ status: found.status, counts: found.state_anchor.counts,
          integrity: found.integrity_issues, ordered: ordered.map(r => ({ key: r.actionKey, events: r.eventCount,
            class: r.classification, settlement: r.settlement })) }));
    };
    review();
    const visible = await readDOM(false);
    requireState(visible, 'unexpected-dom');
    const saved = store();
    const receipt = { recoveryGatePassed: true, browserMethods, domMatched: visible,
      recordCount: saved.length, finalRevision: saved.at(-1)?.revision };
    const mismatch = rows.findIndex((_, i) => !matches(saved[i], i));
    if (saved.length !== last || mismatch !== -1) {
      const reason = saved.length !== last ? 'missing' : saved[mismatch].revision !== mismatch + 1 ? 'stale' : 'drift';
      return { ...receipt, decision: 'hold', reason, firstMismatch: mismatch + 1 };
    }
    arm();
    review();
    const withRecordFence = commit => {
      const guard = durableWalAcquireLock({ walPath: records, staleRecovery: true, staleAfterMs: 1 });
      requireState(guard.ok, 'record-writer-busy');
      try {
        const current = store();
        const mismatch = rows.findIndex((_, i) => !matches(current[i], i));
        if (current.length !== last || mismatch !== -1) {
          return { ...receipt, decision: 'hold', reason: 'concurrent-change', recordFence: true,
            firstMismatch: mismatch === -1 ? last + 1 : mismatch + 1, writerRejected: true };
        }
        commit();
      } finally { guard.release(); }
    };
    if (!finalOnly) {
      requireState(await readDOM(false), 'dom-changed');
      if (mode === 'race') {
        // Force the independent edit *after* WAL ownership and the last DOM read.
        const proceed = once(process, 'message');
        process.send({ checkpoint: 'evidence-read' });
        requireState((await proceed)[0] === 'revalidate', 'unexpected-barrier');
      }
      const conflict = withRecordFence(() => {
        append(last, 'settlement');
        begin(last + 1);
      });
      if (conflict) return conflict;
      if (mode === 'interrupt-verification') {
        const wait = once(process, 'message');
        process.send({ checkpoint: 'verification-pending' });
        await wait;
        throw new Error('unplanned-verification-continuation');
      }
    }
    requireState(await readDOM(false), 'verification-failed');
    const conflict = withRecordFence(() => append(last + 1, 'settlement'));
    return conflict ?? { ...receipt, decision: 'settled', recordFence: true, writerRevalidated: true, verified: true };
  } finally {
    journal.reset();
    await browser.close();
  }
}

const [plan] = await once(process, 'message');
try {
  process.send(await execute(plan));
} catch (error) {
  const detail = String(error?.message ?? error).replace(/[^a-zA-Z0-9: ,._()\[\]{}'"=]/g, '_').slice(0, 120);
  process.send({ failure: detail || 'controller-failed' });
  process.exitCode = 1;
} finally { process.disconnect(); }
