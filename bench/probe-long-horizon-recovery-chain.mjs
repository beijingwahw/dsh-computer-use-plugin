#!/usr/bin/env node
// The parent supervises the local application and a read-only WAL observer.
// Both the killed controller and the recovery controller use the production driver.
import { fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDurableActionLifecycleId, durableActionLifecycleBindingDigest } from '../dist/actionLifecycleJournal.js';
import { queryDurableActionLifecycleRecovery } from '../dist/actionLifecycleRecovery.js';
import { concurrentEdit, learnOrder } from './longHorizonClients.mjs';
import { remoteApplication } from './longHorizonApplication.mjs';
import { isolatedBrowser } from './longHorizonBrowser.mjs';
import { validateLongHorizonRecoveryChainReport } from '../scripts/verify_long_horizon_recovery_chain_report.mjs';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';

const out = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('evidence/long-horizon-recovery-chain/report.json', import.meta.url));
const distManifestPath = fileURLToPath(new URL('../dist/.manifest.json', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const distManifestSha256 = digest(readFileSync(distManifestPath));
const evidenceCodeDigest = evidenceCodeSha256(fileURLToPath(new URL('..', import.meta.url)));
const ms = start => Number((performance.now() - start).toFixed(2));
const inventory = Array.from({ length: 24 }, (_, i) => ({ field: 'item' + i, value: 'batch' + (i + 1) }));
const keysFor = rows => ['prepare:workspace', ...rows.map(({ field }) => 'operate:' + field), 'verify:save'];

function controller(plan, mode) {
  const child = fork(new URL('./longHorizonWorker.mjs', import.meta.url), [], {
    execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let result, failure, samples, verifiedPrefixes;
  const checkpoint = Promise.withResolvers();
  const done = new Promise((resolveDone, reject) => {
    const timer = setTimeout(() => { failure = 'controller-timeout'; child.kill('SIGKILL'); }, 30000);
    child.once('error', () => { failure = 'controller-error'; child.kill('SIGKILL'); });
    child.on('message', message => {
      if (message.samples !== undefined) {
        if (samples !== undefined || mode !== 'run' || !Array.isArray(message.samples)) failure = 'unexpected-timing-batch';
        else {
          samples = message.samples;
          verifiedPrefixes = message.verifiedPrefixes;
        }
      } else if (message.checkpoint) checkpoint.resolve(message.checkpoint);
      else result = message;
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      const reason = failure ?? result?.failure;
      if (reason) reject(new Error(reason));
      else resolveDone({ code, signal, result, samples, verifiedPrefixes });
    });
  });
  child.send({ ...plan, mode });
  return { child, done, async waitFor(value) {
    const actual = await Promise.race([checkpoint.promise, done]);
    if (actual !== value) throw new Error('missing-controller-checkpoint');
  } };
}

async function scenario(fault, rows) {
  const keys = keysFor(rows);
  const cold = fault === 'cold' || fault === 'browser-cold' || fault === 'concurrent';
  const started = performance.now();
  const temp = mkdtempSync(join(tmpdir(), 'dsh-horizon-'));
  const journalFile = join(temp, 'journal.jsonl');
  const wal = journalFile + '.wal';
  const records = join(temp, 'records.jsonl');
  const documentId = randomBytes(16).toString('hex');
  const runId = digest(documentId).slice(0, 16);
  const ids = keys.map(() => createDurableActionLifecycleId());
  const plan = { startedAt: Date.now(), temp, journalFile, runId, ids, keys, rows, records, documentId };
  const query = () => queryDurableActionLifecycleRecovery(wal, { runId, limit: 50, includeSettled: true });
  let active, crashStarted, decisionAt, outcome, beforeReplay;
  const committed = ({ revision }) => {
    if (!active || crashStarted !== undefined) return;
    if (revision === rows.length) {
      crashStarted = performance.now();
      active.child.kill('SIGKILL');
      // Synchronous within the local save handler, before the original
      // response is torn and before the page can send its single retry.
      if (!cold) beforeReplay = readFileSync(records);
    } else if (active.child.connected) active.child.send(revision);
  };
  const remote = cold ? remoteApplication(plan, fault, committed) : null;
  const app = isolatedBrowser(plan, remote ?? fault, committed);
  try {
    plan.driver = await app.start();
    const editing = performance.now();
    const browserStartupMs = Number((editing - started).toFixed(2));
    active = controller(plan, 'run');
    const killed = await active.done;
    if (!crashStarted || killed.signal !== 'SIGKILL') throw new Error('wrong-crash-boundary');
    const crashTerminationMs = ms(crashStarted);
    const before = readFileSync(wal, 'utf8');
    const queryStart = performance.now();
    const interrupted = query();
    const recoveryQueryMs = ms(queryStart);
    const pending = interrupted.recoveries.filter(r => r.classification === 'interrupted-post-boundary');
    if (interrupted.status !== 'DEGRADED' || pending.length !== 1 || pending[0].lifecycleId !== ids.at(-2) ||
        before !== readFileSync(wal, 'utf8')) throw new Error('unsafe-interruption');
    // Wait for the deliberate transport retry to be observed independently
    // of the restarted controller. Repeated delivery must not append twice.
    const restart = performance.now();
    if (fault === 'browser-cold') await app.stopBrowserOnly();
    const application = await remote?.restart(plan.driver);
    const browserRestartDriver = fault === 'browser-cold' ? await app.restartBrowser() : undefined;
    const browserRestart = browserRestartDriver?.browserRestart;
    if (browserRestartDriver) plan.driver = browserRestartDriver;
    const appRestartMs = ms(restart);
    const replay = cold ? undefined : await app.waitForReplay();
    if (replay) {
      replay.unchanged = beforeReplay.equals(readFileSync(records));
      if (!replay.unchanged || !replay.samePayload || replay.revision !== rows.length ||
          replay.attempt !== rows.length + 1 || replay.status !== (fault === 'committed' ? 204 : 409))
        throw new Error('incorrect-terminal-replay');
    }
    let storeBefore = readFileSync(records, 'utf8');
    const attemptsBefore = app.attempts();
    const resuming = performance.now();
    let secondCrash, concurrent;
    if (fault === 'cold') {
      active = controller(plan, 'interrupt-verification');
      await active.waitFor('verification-pending');
      active.child.kill('SIGKILL');
      const exited = await active.done;
      const between = readFileSync(wal, 'utf8');
      const partial = query();
      const open = partial.recoveries.filter(r => r.classification !== 'settled');
      if (exited.signal !== 'SIGKILL' || !between.startsWith(before) ||
          open.length !== 1 || open[0].lifecycleId !== ids.at(-1) ||
          open[0].classification !== 'interrupted-post-boundary' ||
          partial.recoveries.find(r => r.lifecycleId === ids.at(-2))?.settlement !== 'consumed' ||
          storeBefore !== readFileSync(records, 'utf8')) throw new Error('second-interruption-failed');
      secondCrash = { signal: exited.signal, pendingKey: open[0].actionKey, walRows: between.trim().split('\n').length,
        operationSettled: true, storeUnchanged: true, prefixPreserved: true };
      active = controller(plan, 'finish-verification');
    } else if (fault === 'concurrent') {
      active = controller(plan, 'race');
      await active.waitFor('evidence-read');
      const writerPath = join(wal + '.write.lock', 'owner.json');
      const writerBytes = readFileSync(writerPath);
      const writer = JSON.parse(writerBytes.toString('utf8'));
      if (writer.v !== 1 || !Number.isSafeInteger(writer.pid) || writer.pid !== active.child.pid ||
          !/^[0-9a-f]{32}$/.test(writer.owner) || !active.child.connected)
        throw new Error('race-without-controller-ownership');
      if (readFileSync(records, 'utf8') !== storeBefore || readFileSync(wal, 'utf8') !== before)
        throw new Error('unexpected-write-before-race');
      const editor = await concurrentEdit(plan);
      if (!active.child.connected || !readFileSync(writerPath).equals(writerBytes) ||
          readFileSync(wal, 'utf8') !== before) throw new Error('writer-changed-during-race');
      concurrent = { ...editor, afterEvidenceRead: true, afterWriterAcquired: true, sameWriterAfterEdit: true };
      storeBefore = readFileSync(records, 'utf8');
      active.child.send('revalidate');
    } else active = controller(plan, 'resume');
    const resumed = await active.done;
    decisionAt = performance.now();
    const resumeProcessMs = Number((decisionAt - resuming).toFixed(2));
    const attemptsAfter = app.attempts();
    const audit = await remote?.verify();
    if (audit) Object.assign(concurrent, audit);
    const final = query();
    const ordered = final.recoveries.sort((a, b) => a.firstSeq - b.firstSeq);
    const after = readFileSync(wal, 'utf8');
    const saved = readFileSync(records, 'utf8');
    const metrics = killed.samples;
    const phases = ['grounding', 'dispatch', 'verification'];
    if (!Array.isArray(metrics) || metrics.length !== rows.length * 3 - 2 ||
        !metrics.every((sample, i) => sample.phase === phases[i % 3] && sample.index === Math.floor(i / 3) + 1
          && Number.isFinite(sample.ms) && sample.ms >= 0)) throw new Error('invalid-phase-sequence');
    const phaseSummary = Object.fromEntries(phases.map(phase => {
      const values = metrics.filter(item => item.phase === phase).map(item => item.ms);
      const sorted = [...values].sort((a, b) => a - b);
      return [phase, { n: values.length, p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1], totalMs: Number(values.reduce((a, b) => a + b, 0).toFixed(3)) }];
    }));
    const trace = digest(JSON.stringify([documentId, rows, plan.driver.expectedPageUrl]));
    const bindingsVerified = ordered.every((r, i) => r.runId === runId && r.traceDigest === trace
      && r.lifecycleId === ids[i] && r.actionKey === keys[i]
      && r.surface === 'host:0' && r.dangerous === false && r.dryRun === false
      && r.bindingDigest === durableActionLifecycleBindingDigest({
        lifecycleId: ids[i], actionKey: keys[i], dangerous: false, dryRun: false, runId,
      }));
    const expected = rows.map((row, i) => JSON.stringify({ documentId, ...row, revision: i + 1 }) + '\n').join('');
    const expectedSnapshot = rows.map((row, i) => ({ documentId, ...row, revision: i + 1 }));
    if (fault === 'drift' || fault === 'concurrent') expectedSnapshot[2].value = 'other';
    if (fault === 'stale') expectedSnapshot.at(-1).revision--;
    if (fault === 'missing') expectedSnapshot.pop();
    const faultConfirmed = saved === expectedSnapshot.map(item => JSON.stringify(item) + '\n').join('');
    const actualIds = ordered.map(r => r.lifecycleId);
    const rowCount = raw => raw.split(/\r?\n/).filter(Boolean).length;
    const staleLocks = readdirSync(temp).filter(name => name.startsWith('journal.jsonl.wal.write.lock.stale.')).length;
    // Copy only the worker's recovery decision. The controller must not
    // override independently collected WAL, application or replay evidence.
    const receipt = resumed.result;
    if (!receipt || resumed.code !== 0) throw new Error('missing-recovery-receipt');
    const decision = Object.fromEntries([
      'decision', 'reason', 'firstMismatch', 'recordFence', 'writerRejected', 'writerRevalidated',
      'verified', 'recoveryGatePassed', 'browserMethods', 'domMatched', 'recordCount', 'finalRevision',
    ].map(name => [name, receipt[name]]));
    outcome = {
      ...(cold ? { application, secondCrash, concurrent, browserRestart } : { replay }),
      verifiedPrefixes: killed.verifiedPrefixes,
      fault, faultConfirmed, killedSignal: killed.signal, recoveryStatus: interrupted.status, interruptedCount: pending.length,
      recoveryReadOnly: true, recoveryWalRowsBefore: rowCount(before), finalWalRows: rowCount(after),
      walUnchanged: before === after, walPrefixPreserved: after.startsWith(before),
      staleLocks, staleLockQuarantined: staleLocks > 0,
      savedUnchanged: saved === storeBefore, savedMatchesPlan: saved === expected,
      attemptsBefore, attemptsAfter, deduplicated: app.deduplicated(), childStatus: resumed.code === 0,
      ...decision, finalStatus: final.status, pendingAfter: final.state_anchor.counts.interrupted_post_boundary,
      classes: ordered.map(r => r.classification), orderedActionKeys: ordered.map(r => r.actionKey),
      settlements: ordered.map(r => r.settlement ?? null),
      orderedLifecycleIds: actualIds, noDuplicate: new Set(actualIds).size === actualIds.length,
      complete: JSON.stringify(actualIds) === JSON.stringify(ids),
      cleanHistory: !final.integrity_issues.length && !final.state_anchor.truncated && !final.state_anchor.quarantined &&
        !final.state_anchor.evicted && final.state_anchor.counts.total === ordered.length &&
        ordered.every(r => r.classification === 'settled'
          ? r.eventCount === 3 && r.phase === 'settled' && r.settlement === 'consumed'
          : r.eventCount === 2 && r.phase === 'dispatched' && r.settlement === undefined),
      payloadExcluded: ![documentId, ...rows.map(r => r.value)].some(text => after.includes(text)),
      latency: { unit: 'ms', browserStartupMs, editAndControllerMs: Number((crashStarted - editing).toFixed(2)),
        crashTerminationMs, recoveryQueryMs, ...(cold && { appRestartMs }), resumeProcessMs,
        crashToDecisionMs: Number((decisionAt - crashStarted).toFixed(2)) },
      bindingsVerified, phaseSamples: metrics, phaseLatency: phaseSummary,
    };
  } finally {
    if (active?.child.exitCode === null && !active.child.signalCode) {
      active.child.kill('SIGKILL');
      await active.done.catch(() => {});
    }
    try { await app.stop(); }
    finally { rmSync(temp, { force: true, recursive: true, maxRetries: 4, retryDelay: 100 }); }
  }
  if (!cold && app.attempts() !== outcome.attemptsAfter) throw new Error('save-during-cleanup');
  outcome.cleanup = true;
  const end = performance.now();
  outcome.latency.decisionThroughCleanupMs = Number((end - decisionAt).toFixed(2));
  outcome.latency.totalMs = Number((end - started).toFixed(2));
  return outcome;
}

const report = { status: 'FAIL', scope: 'real browser edits, model-ranked plan, controller and application SIGKILL, concurrent change and recovery interruption',
  ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
  platform: process.platform, nodeVersion: process.version, distManifestSha256, evidenceCodeSha256: evidenceCodeDigest, stages: ['prepare', 'operate', 'verify'],
  edits: inventory.length, security: { rawActionPayloadPersisted: false, rawRunTokenPersisted: false, secretSafe: true } };
try {
  const start = performance.now();
  const resume = await scenario('committed', inventory);
  report.controls = [];
  for (const fault of ['missing', 'stale', 'drift']) report.controls.push(await scenario(fault, inventory));
  const calibration = performance.now();
  const { rows, receipt } = await learnOrder(inventory);
  report.planning = { ...receipt, calibrationMs: ms(calibration) };
  report.cold = await scenario('cold', rows);
  report.concurrent = await scenario('concurrent', rows);
  report.browserCold = await scenario('browser-cold', rows);
  report.suiteMs = ms(start);
  report.resume = resume;
  report.latency = resume.latency;
  report.status = 'PASS';
  report.evidenceDigest = digest(JSON.stringify(report));
  const errors = validateLongHorizonRecoveryChainReport(report);
  if (errors.length) throw new Error(errors.join(', '));
} catch (error) {
  report.status = 'FAIL';
  report.error = String(error?.message ?? error).replace(/[^a-zA-Z0-9: ,._()\[\]{}'"=]/g, '_').slice(0, 400) || 'probe-error';
  delete report.evidenceDigest;
  process.exitCode = 1;
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ status: report.status, latency: report.latency, suiteMs: report.suiteMs, error: report.error }));
