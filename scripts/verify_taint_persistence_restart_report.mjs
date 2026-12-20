#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPORT_PATH = join(ROOT, 'bench', 'evidence', 'taint-persistence-restart', 'report.json');

export function readTaintPersistenceRestartReport(path = REPORT_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function validateTaintPersistenceRestartReport(report) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.status !== 'PASS') fail('status', 'must be PASS');
  if (!['win32', 'linux', 'darwin'].includes(report.platform)) fail('platform', 'unsupported');
  if (!/^[0-9a-f]{64}$/.test(report.distManifestSha256 ?? '')) fail('distManifestSha256', 'missing build identity');
  if (!/^[0-9a-f]{64}$/.test(report.evidenceCodeSha256 ?? '')) fail('evidenceCodeSha256', 'missing evidence source identity');
  if (report.durability?.fileFsync !== true || !['supported', 'unsupported'].includes(report.durability?.directoryFsync) ||
      report.durability?.powerLossBoundary !== (report.durability.directoryFsync === 'supported' ? 'file-and-directory-fsync' : 'file-fsync-only'))
    fail('durability', 'must state observed file and directory fsync boundaries');
  if (!/^[0-9a-f]{64}$/.test(report.restart?.incidentDigest ?? '')) fail('restart.incidentDigest', 'invalid identity');
  for (const key of ['tamperRejection', 'rollbackRejection']) {
    const item = report[key];
    if (item?.walUnchanged !== true || item.restart?.appendOk !== false ||
        item.restart?.appendError !== 'taint-persistence-untrusted' || item.restart?.maxRevision !== 0)
      fail(key, 'must refuse an actual append and leave the ledger unchanged');
  }
  const snapshot = report.snapshotRecovery;
  const duration = value => Number.isFinite(value) && value >= 0;
  if (!duration(snapshot?.createMs) || !duration(snapshot?.recoverAndSaveMs) || !duration(snapshot?.rejectStaleMs))
    fail('snapshotRecovery', 'missing create, stale-lock recovery/save or rejection duration');
  if (!Array.isArray(snapshot?.outcomes) || snapshot.outcomes.length !== 2 ||
      !['before', 'after'].every((position, i) => {
        const row = snapshot.outcomes[i];
        return row?.position === position && row.killedSignal === 'SIGKILL' && row.revision === i + 1 && row.signed === true && duration(row.restoreMs);
      }) || snapshot.staleWriterRejected !== true || snapshot.preservedRevision !== 3 ||
      snapshot.quarantined !== 2 || snapshot.wrongRoleRejected !== true || snapshot.protectedFile !== true || snapshot.unchanged !== true)
    fail('snapshotRecovery', 'must recover the prior or published signed generation and protect rejected state');
  if (report.restart?.status !== 'PASS') fail('restart.status', 'must be PASS');
  if (report.restart?.second?.restored !== 1 || report.restart?.third?.restored !== 2) fail('restart.restored', 'must show one then two restored rows');
  if (report.restart?.third?.maxRevision !== 2) fail('restart.maxRevision', 'must be two');
  if (report.crashLockRecovery?.status !== 'PASS' || report.crashLockRecovery?.killedSignal !== 'SIGKILL') fail('crashLockRecovery', 'must prove SIGKILL recovery');
  if (report.crashLockRecovery?.staleLockQuarantined !== true) fail('crashLockRecovery.staleLockQuarantined', 'must be true');
  if (report.tamperRejection?.status !== 'PASS' || report.tamperRejection?.restart?.status !== 'tampered' || report.tamperRejection?.restart?.restored !== 0) fail('tamperRejection', 'must fail closed as tampered with zero restored rows');
  if (report.rollbackRejection?.status !== 'PASS' || report.rollbackRejection?.restart?.status !== 'tampered'
    || report.rollbackRejection?.restart?.restored !== 0 || report.rollbackRejection?.sidecarWitnessRetained !== true) {
    fail('rollbackRejection', 'must reject a valid WAL prefix when the authenticated head commits a longer history');
  }
  if (report.security?.rawIncidentTextPersisted !== false || report.security?.keyOrOwnerTokenPersisted !== false) fail('security', 'must exclude raw text and secrets');
  for (const [index, name] of ['first', 'second', 'third'].entries()) {
    const result = report.restart?.[name];
    if (result?.status !== 'trusted' || result.restored !== index || result.maxRevision !== Math.min(index + 1, 2)
        || result.appendOk !== (index < 2 ? true : null) || result.incidentDigest !== report.restart?.incidentDigest)
      fail('restart.' + name, 'must preserve the exact revision and incident');
  }
  const recovered = report.crashLockRecovery?.recovered;
  if (recovered?.appendOk !== true || recovered.status !== 'trusted' || recovered.restored !== 0 ||
      recovered.maxRevision !== 1 || recovered.incidentDigest !== report.restart?.incidentDigest)
    fail('crashLockRecovery', 'must recover the writer');
  for (const field of ['restartTrusted','snapshotAtomicPublication','snapshotWriterIsolation','revisionMonotonic','crashLockRecovered','tamperFailClosed','rollbackFailClosed','rawIncidentTextExcluded','noSecretsInReport'])
    if (report.checks?.[field] !== true) fail('checks.' + field, 'missing or failed');
  const forbidden = new Set(['text', 'rawText', 'rawIncident', 'key', 'token', 'ownerToken', 'secret', 'path', 'filePath']);
  function checkKeys(value) {
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (forbidden.has(k)) fail('security', 'unexpected raw field');
        checkKeys(v);
      }
    }
  }
  checkKeys(report);
  const { evidenceDigest, ...payload } = report;
  if (createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== evidenceDigest) fail('evidenceDigest', 'payload mismatch');
  if (!report.checks || Object.values(report.checks).some(value => value !== true)) fail('checks', 'must contain only true values');
  if (typeof report.evidenceDigest !== 'string' || !/^[0-9a-f]{64}$/.test(report.evidenceDigest)) fail('evidenceDigest', 'must be a SHA-256 digest');
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2] ? resolve(process.argv[2]) : REPORT_PATH;
  const report = existsSync(path) ? readTaintPersistenceRestartReport(path) : null;
  const errors = report ? validateTaintPersistenceRestartReport(report) : ['report is missing'];
  if (process.env.DSH_EVIDENCE_RUN && (report?.runId !== process.env.DSH_EVIDENCE_RUN || report.platform !== process.platform))
    errors.push('host or run identity mismatch');
  if (errors.length > 0) {
    for (const error of errors) console.error(`✖ ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`✔ taint persistence restart report verified: ${path}`);
  }
}
