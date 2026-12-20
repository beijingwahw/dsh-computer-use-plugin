#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPORT_PATH = join(ROOT, 'bench', 'evidence', 'long-horizon-recovery-chain', 'report.json');

export function readLongHorizonRecoveryChainReport(path = REPORT_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function validateLongHorizonRecoveryChainReport(report) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.status !== 'PASS') fail('status', 'must be PASS');
  if (!['win32', 'linux', 'darwin'].includes(report.platform)) fail('platform', 'unsupported');
  if (!/^[0-9a-f]{64}$/.test(report.distManifestSha256 ?? '')) fail('distManifestSha256', 'missing build identity');
  if (!/^[0-9a-f]{64}$/.test(report.evidenceCodeSha256 ?? '')) fail('evidenceCodeSha256', 'missing evidence source identity');
  const n = 24;
  const original = Array.from({ length: n }, (_, i) => i);
  const rejected = [0, 6, 12, 18];
  const pending = original.slice(0, -1);
  const order = [];
  let overrides = 0;
  while (pending.length > 1) {
    const selected = Number(rejected.includes(pending[0]) && !rejected.includes(pending[1]));
    order.push(pending.splice(selected, 1)[0]);
    overrides += selected;
  }
  order.push(...pending, n - 1);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (report.edits !== n || !same(report.stages, ['prepare', 'operate', 'verify'])) fail('stages', 'must cover 24 edits');
  if (!Array.isArray(report.controls) || report.controls.length !== 3) fail('controls', 'missing, stale or drift control absent');
  const p = report.planning;
  if (p?.observed !== n || p.accepted !== n - rejected.length || !same(p.rejectedIndices, rejected) ||
      p.decisions !== n - 2 || p.modelReads !== 2 * p.decisions || p.modelBacked !== p.decisions ||
      p.overrides !== overrides || !same(p.order, order) || !Number.isFinite(p.calibrationMs) || p.calibrationMs <= 0)
    fail('planning', 'unverified model calibration or candidate order');
  let total = p?.calibrationMs ?? 0;
  const ids = new Set();
  for (const [i, fault] of ['committed', 'missing', 'stale', 'drift', 'cold', 'concurrent', 'browser-cold'].entries()) {
    const restarted = i >= 4;
    const path = restarted ? fault : i === 0 ? 'resume' : 'controls.' + fault;
    const item = restarted ? report[fault === 'browser-cold' ? 'browserCold' : fault]
      : i === 0 ? report.resume : report.controls?.[i - 1];
    const committed = i === 0 || fault === 'cold' || fault === 'browser-cold';
    const race = fault === 'concurrent';
    const keys = ['prepare:workspace', ...(restarted ? order : original).map(k => 'operate:item' + k), 'verify:save'];
    if (!item || item.fault !== fault) { fail(path, 'missing scenario'); continue; }
    if (!same(item.browserMethods, ['close', 'observeForm']))
      fail(path + '.browserMethods', 'recovery must receive only the read-only form session');
    if (item.verifiedPrefixes !== n - 1) fail(path + '.verifiedPrefixes', 'missing acknowledged prefix check');
    if (restarted) {
      const a = item.application;
      if (item.replay !== undefined || a?.killedSignal !== 'SIGKILL' || a.newProcess !== true || a.sameOrigin !== true || a.restored !== n ||
          !Number.isSafeInteger(a.previousPid) || !Number.isSafeInteger(a.newPid) ||
          a.previousPid <= 0 || a.newPid <= 0 || a.previousPid === a.newPid || a.samePort !== true ||
          a.duplicateStatus !== 204 || a.conflictStatus !== 409 || a.conflicts !== 1 ||
          a.replayUnchanged !== true)
        fail(path + '.application', 'missing restart, deduplication or conflict check');
      if (fault === 'browser-cold') {
        const b = item.browserRestart;
        if (!Number.isSafeInteger(b?.previousPid) || !Number.isSafeInteger(b?.newPid) || b.previousPid <= 0 || b.newPid <= 0 || b.newPid === b.previousPid
            || !/^[0-9a-f]{64}$/.test(b?.previousProfileDigest ?? '')
            || !/^[0-9a-f]{64}$/.test(b?.newProfileDigest ?? '')
            || b.previousProfileDigest === b.newProfileDigest || b.sameOrigin !== true
            || Object.keys(b).some(key => !['previousPid', 'newPid', 'previousProfileDigest', 'newProfileDigest', 'sameOrigin'].includes(key)))
          fail(path + '.browserRestart', 'missing browser process/profile rebind');
        if (item.secondCrash !== undefined || item.concurrent !== undefined)
          fail(path + '.browserRestart', 'unexpected fault fields');
      } else if (race) {
        const c = item.concurrent;
        if (c?.independentBrowser !== true || c.changedRow !== 3 || c.writes !== 1 || c.readbackVerified !== true ||
            c.afterEvidenceRead !== true || c.afterWriterAcquired !== true || c.sameWriterAfterEdit !== true ||
            c.stalePageStatus !== 409 || c.stalePageEmpty !== true || c.staleReplayStatus !== 409 || c.staleReplayUnchanged !== true ||
            c.attemptsAfterAudit !== item.attemptsAfter + 1 || item.writerRejected !== true || item.secondCrash !== undefined)
          fail(path + '.concurrent', 'missing or mistimed change');
      } else {
        const c = item.secondCrash;
        if (c?.signal !== 'SIGKILL' || c.pendingKey !== keys.at(-1) || c.walRows !== 3 * (n + 2) ||
            c.operationSettled !== true || c.storeUnchanged !== true || c.prefixPreserved !== true ||
            item.concurrent !== undefined || item.writerRejected !== undefined)
          fail(path + '.secondCrash', 'unverified second interruption');
      }
    } else {
      const replay = item.replay;
      if (item.application !== undefined || replay?.revision !== n || replay.attempt !== n + 1 ||
          replay.samePayload !== true || replay.unchanged !== true || replay.status !== (committed ? 204 : 409))
        fail(path + '.replay', 'must verify the final retry against the durable document');
    }
    const expected = committed ? keys : keys.slice(0, -1);
    if (!same(item.orderedActionKeys, expected)) fail(path + '.orderedActionKeys', 'action sequence mismatch');
    if (!Array.isArray(item.orderedLifecycleIds) || item.orderedLifecycleIds.length !== expected.length ||
        item.orderedLifecycleIds.some(id => {
          if (typeof id !== 'string' || !/^ALC-[0-9a-f]{32}$/.test(id) || ids.has(id)) return true;
          ids.add(id);
          return false;
        })) fail(path + '.orderedLifecycleIds', 'missing or duplicated identity');
    const classes = expected.map((_, j) => !committed && j === n ? 'interrupted-post-boundary' : 'settled');
    if (!same(item.settlements, classes.map(kind => kind === 'settled' ? 'consumed' : null)))
      fail(path + '.settlements', 'a terminal lifecycle alone does not prove a consumed action');
    if (!same(item.classes, classes) || item.complete !== committed || item.pendingAfter !== (committed ? 0 : 1)
        || item.finalStatus !== (committed ? 'SUCCESS' : 'DEGRADED')) fail(path, 'inconsistent recovery result');
    if (item.killedSignal !== 'SIGKILL' || item.recoveryStatus !== 'DEGRADED' || item.interruptedCount !== 1)
      fail(path, 'missing interrupted write');
    for (const check of ['faultConfirmed', 'recoveryGatePassed', 'recoveryReadOnly', 'walPrefixPreserved', 'savedUnchanged', 'domMatched', 'childStatus',
      'noDuplicate', 'cleanHistory', 'payloadExcluded', 'cleanup', 'bindingsVerified']) {
      if (item[check] !== true) fail(path + '.' + check, 'missing or failed');
    }
    if (item.recordFence !== (committed || race ? true : undefined))
      fail(path + '.recordFence', 'application receipt must be revalidated under writer ownership');
    if (item.recoveryWalRowsBefore !== 3 * (n + 1) || item.finalWalRows !== 3 * (n + 1) + (committed ? 4 : 0)
        || item.walUnchanged !== !committed || item.staleLockQuarantined !== (committed || race) ||
        item.staleLocks !== (fault === 'cold' ? 2 : committed || race ? 1 : 0))
      fail(path + '.walRows', 'unexpected WAL or writer change');
    if (item.recordCount !== (fault === 'missing' ? n - 1 : n) || item.finalRevision !== (committed || race || fault === 'drift' ? n : n - 1)
        || item.firstMismatch !== (committed ? undefined : race || fault === 'drift' ? 3 : n)
        || item.savedMatchesPlan !== committed || item.attemptsBefore !== item.attemptsAfter ||
        item.deduplicated !== Number(restarted || committed) || item.attemptsAfter !== n + 1 + Number(restarted))
      fail(path + '.store', 'unconfirmed write or replay');
    if (committed ? (item.decision !== 'settled' || item.writerRevalidated !== true || item.verified !== true) :
      (item.decision !== 'hold' || item.writerRevalidated !== undefined || item.reason !== (race ? 'concurrent-change' : fault) || item.verified !== undefined)) fail(path + '.decision', 'unsafe settlement');
    const t = item.latency;
    const phases = ['browserStartupMs', 'editAndControllerMs', 'crashToDecisionMs', 'decisionThroughCleanupMs'];
    const recovery = ['crashTerminationMs', 'recoveryQueryMs', 'resumeProcessMs'];
    if (restarted) recovery.push('appRestartMs');
    total += t?.totalMs ?? 0;
    if (t?.unit !== 'ms' || [...phases, ...recovery, 'totalMs'].some(k => !Number.isFinite(t[k]) || t[k] < 0)
      || (!restarted && t.appRestartMs !== undefined)
      || recovery.reduce((sum, k) => sum + t[k], 0) > t.crashToDecisionMs + 0.026
      || Math.abs(phases.reduce((sum, k) => sum + t[k], 0) - t.totalMs) > 0.026)
      fail(path + '.latency', 'inconsistent crash, decision or cleanup timings');
    const phasesInOrder = ['grounding', 'dispatch', 'verification'];
    const samples = item.phaseSamples;
    if (!Array.isArray(samples) || samples.length !== 3 * n - 2 ||
        samples.some((v, j) => v?.phase !== phasesInOrder[j % 3] || v?.index !== Math.floor(j / 3) + 1
          || !Number.isFinite(v?.ms) || v.ms < 0 || Object.keys(v).some(key => !['phase', 'index', 'ms'].includes(key)))) {
      fail(path + '.phaseSamples', 'ordered samples must stop before the unacknowledged final dispatch');
      continue;
    }
    const measured = samples.reduce((sum, v) => sum + v.ms, 0);
    if (measured > t?.editAndControllerMs + 0.05) fail(path + '.phaseSamples', 'samples exceed wall time');
    for (const phase of phasesInOrder) {
      const value = item.phaseLatency?.[phase];
      const sorted = samples.filter(v => v.phase === phase).map(v => v.ms).sort((a, b) => a - b);
      const sum = Number(sorted.reduce((a, b) => a + b, 0).toFixed(3));
      if (!value || value.n !== sorted.length || value.p50 !== sorted[Math.ceil(sorted.length / 2) - 1] ||
          value.p95 !== sorted[Math.ceil(sorted.length * 0.95) - 1] || value.totalMs !== sum)
        fail(path + '.phaseLatency.' + phase, 'summary differs from ordered samples');
    }
  }
  if (!same(report.latency, report.resume?.latency) || !Number.isFinite(report.suiteMs) ||
      !Number.isFinite(total) || report.suiteMs + 0.05 < total)
    fail('latency', 'invalid suite timing');
  if (report.security?.rawActionPayloadPersisted !== false || report.security?.rawRunTokenPersisted !== false ||
      report.security?.secretSafe !== true) fail('security', 'unexpected raw data');
  const { evidenceDigest, ...payload } = report;
  if (evidenceDigest !== createHash('sha256').update(JSON.stringify(payload)).digest('hex')) fail('evidenceDigest', 'payload mismatch');
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2] ? resolve(process.argv[2]) : REPORT_PATH;
  const report = existsSync(path) ? readLongHorizonRecoveryChainReport(path) : null;
  const errors = report ? validateLongHorizonRecoveryChainReport(report) : ['report is missing'];
  if (process.env.DSH_EVIDENCE_RUN && (report?.runId !== process.env.DSH_EVIDENCE_RUN || report.platform !== process.platform))
    errors.push('host or run identity mismatch');
  if (errors.length > 0) {
    for (const error of errors) console.error('✖ ' + error);
    process.exitCode = 1;
  } else console.log('✔ long-horizon recovery chain report verified: ' + path);
}
