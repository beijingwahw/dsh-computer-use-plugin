#!/usr/bin/env node
// Unified cross-restart recovery evidence orchestrator.
// It owns phase ordering, atomic session state, fail-closed verification and resumability.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { validateTaintPersistenceRestartReport, readTaintPersistenceRestartReport } from './verify_taint_persistence_restart_report.mjs';
import { validateLongHorizonRecoveryChainReport, readLongHorizonRecoveryChainReport } from './verify_long_horizon_recovery_chain_report.mjs';
import { readRepetitionRows, validateRepetitionRows } from './verify_real_app_repetitions.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORMS = new Set(['win32', 'linux', 'darwin']);
export const RECOVERY_PHASES = Object.freeze([
  Object.freeze({ id: 'restart-security', report: 'taint-persistence-restart/report.json', probe: 'bench/probe-taint-persistence-restart.mjs' }),
  Object.freeze({ id: 'long-horizon-recovery', report: 'long-horizon-recovery-chain/report.json', probe: 'bench/probe-long-horizon-recovery-chain.mjs' }),
  Object.freeze({ id: 'long-horizon-repetitions', report: 'long-horizon-recovery-chain/long-horizon-repeats.jsonl', probe: 'bench/probe-real-app-repetitions.mjs' }),
]);
const hex = /^[0-9a-f]{64}$/;
const sha = value => createHash('sha256').update(value).digest('hex');
const fileSha = path => sha(readFileSync(path));
const json = path => JSON.parse(readFileSync(path, 'utf8'));

export function planRecoveryPhases(manifest) {
  const phases = Array.isArray(manifest?.phases) ? manifest.phases : [];
  return RECOVERY_PHASES.filter(spec => phases.find(p => p.id === spec.id)?.status !== 'PASS').map(spec => spec.id);
}

export function validateRecoverySession(manifest, { expectedRunId, expectedPlatform, expectedBuild, expectedCode } = {}) {
  const errors = [];
  const fail = message => errors.push(message);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return ['manifest must be an object'];
  if (manifest.schema !== 1 || manifest.kind !== 'desktop-recovery-session') fail('schema/kind mismatch');
  if (!PLATFORMS.has(manifest.platform)) fail('unsupported platform');
  if (expectedPlatform && manifest.platform !== expectedPlatform) fail('platform mismatch');
  if (expectedRunId && manifest.runId !== expectedRunId) fail('runId mismatch');
  if (typeof manifest.runId !== 'string' || !manifest.runId.trim()) fail('runId missing');
  for (const [key, value] of [['distManifestSha256', manifest.distManifestSha256], ['evidenceCodeSha256', manifest.evidenceCodeSha256]]) if (!hex.test(value ?? '')) fail(key + ' invalid');
  if (expectedBuild && manifest.distManifestSha256 !== expectedBuild) fail('build mismatch');
  if (expectedCode && manifest.evidenceCodeSha256 !== expectedCode) fail('evidence source mismatch');
  if (!['IN_PROGRESS', 'PASS', 'FAILED'].includes(manifest.sessionStatus)) fail('invalid sessionStatus');
  if (!Number.isSafeInteger(manifest.attempt) || manifest.attempt < 1) fail('invalid attempt');
  const phases = Array.isArray(manifest.phases) ? manifest.phases : [];
  if (phases.length !== RECOVERY_PHASES.length || phases.map(p => p.id).join('|') !== RECOVERY_PHASES.map(p => p.id).join('|')) fail('phase layout mismatch');
  for (const phase of phases) {
    if (!['PENDING', 'RUNNING', 'PASS', 'FAILED'].includes(phase.status)) fail(phase.id + ':invalid status');
    if (phase.status === 'PASS' && !hex.test(phase.reportSha256 ?? '')) fail(phase.id + ':missing report digest');
  }
  const passCount = phases.filter(p => p.status === 'PASS').length;
  if (manifest.sessionStatus === 'PASS' && passCount !== RECOVERY_PHASES.length) fail('PASS session has incomplete phases');
  if (manifest.sessionStatus === 'FAILED' && !manifest.failedPhase) fail('FAILED session missing failedPhase');
  if (manifest.retryAllowed !== (manifest.sessionStatus !== 'PASS')) fail('retryAllowed mismatch');
  if (!hex.test(manifest.manifestSha256 ?? '')) fail('manifestSha256 invalid');
  else { const { manifestSha256: _ignored, ...unsigned } = manifest; if (manifest.manifestSha256 !== sha(JSON.stringify(unsigned))) fail('manifestSha256 mismatch'); }
  return [...new Set(errors)];
}

function atomicWrite(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  // Windows requires write access for FlushFileBuffers. Keep the exclusive
  // creation handle through the flush so the bytes and handle stay together.
  const descriptor = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(descriptor, JSON.stringify(value, null, 2) + '\n');
      fsyncSync(descriptor);
    } finally { closeSync(descriptor); }
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  try {
    const directory = openSync(dirname(path), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } catch { /* Windows does not expose directory fsync. File fsync remains durable. */ }
}
function buildManifest({ runId, platform, build, code, attempt, status, phases, failedPhase = null, history = [] }) {
  const unsigned = { schema: 1, kind: 'desktop-recovery-session', runId, platform, distManifestSha256: build, evidenceCodeSha256: code, attempt, sessionStatus: status, retryAllowed: status !== 'PASS', failedPhase, phases, history };
  return { ...unsigned, manifestSha256: sha(JSON.stringify(unsigned)) };
}
function runNode(script, args, env) {
  const result = spawnSync(process.execPath, [resolve(ROOT, script), ...args], { cwd: ROOT, stdio: 'inherit', env, windowsHide: true, timeout: 900_000 });
  if (result.error || result.status !== 0) throw new Error(`${script} failed (${result.error?.code ?? result.signal ?? result.status})`);
}
function verifyPhase(id, path, platform, runId, anchorPath) {
  if (id === 'restart-security') {
    const report = readTaintPersistenceRestartReport(path);
    const errors = validateTaintPersistenceRestartReport(report);
    if (report.runId !== runId || report.platform !== platform) errors.push('identity mismatch');
    if (errors.length) throw new Error(errors.join(', '));
    return;
  }
  if (id === 'long-horizon-recovery') {
    const report = readLongHorizonRecoveryChainReport(path);
    const errors = validateLongHorizonRecoveryChainReport(report);
    if (report.runId !== runId || report.platform !== platform) errors.push('identity mismatch');
    if (errors.length) throw new Error(errors.join(', '));
    return;
  }
  const rows = readRepetitionRows(path, true);
  const anchor = json(anchorPath);
  const errors = validateRepetitionRows(rows, { kind: 'long-horizon', platform, expectedCount: 2, anchor, expectedRunId: runId });
  if (errors.length) throw new Error(errors.join(', '));
}

export async function runRecoverySession({ outputDir, platform = process.platform, runId = process.env.DSH_EVIDENCE_RUN, resume = false } = {}) {
  if (!outputDir || !PLATFORMS.has(platform) || platform !== process.platform) throw new Error('outputDir/platform must match this host');
  if (!runId?.trim()) throw new Error('DSH_EVIDENCE_RUN or --run-id is required');
  const out = resolve(outputDir);
  const sessionPath = resolve(out, 'recovery-session.json');
  const build = fileSha(resolve(ROOT, 'dist/.manifest.json'));
  const code = evidenceCodeSha256(ROOT);
  let previous;
  if (existsSync(sessionPath)) {
    previous = json(sessionPath);
    const errors = validateRecoverySession(previous, { expectedRunId: runId, expectedPlatform: platform, expectedBuild: build, expectedCode: code });
    if (errors.length) throw new Error('existing session rejected: ' + errors.join(', '));
    if (!resume || previous.sessionStatus === 'PASS') throw new Error('session exists, use --resume only for incomplete sessions');
  }
  const attempt = (previous?.attempt ?? 0) + 1;
  const history = [...(previous?.history ?? []), ...(previous ? [{ attempt: previous.attempt, status: previous.sessionStatus, failedPhase: previous.failedPhase ?? null }] : [])];
  const phases = RECOVERY_PHASES.map(spec => ({ id: spec.id, status: previous?.phases?.find(p => p.id === spec.id)?.status === 'PASS' ? 'PASS' : 'PENDING', reportSha256: previous?.phases?.find(p => p.id === spec.id)?.reportSha256 ?? null }));
  const save = (status, failedPhase = null) => atomicWrite(sessionPath, buildManifest({ runId, platform, build, code, attempt, status, phases, failedPhase, history }));
  save('IN_PROGRESS');
  const env = { ...process.env, DSH_EVIDENCE_RUN: runId };
  let currentPhase;
  try {
    for (const spec of RECOVERY_PHASES) {
      const phase = phases.find(p => p.id === spec.id);
      currentPhase = phase;
      const path = resolve(out, spec.report);
      if (phase.status === 'PASS') {
        if (fileSha(path) !== phase.reportSha256) throw new Error(spec.id + ':previous report changed');
        verifyPhase(spec.id, path, platform, runId, resolve(out, RECOVERY_PHASES[1].report));
        continue;
      }
      phase.status = 'RUNNING'; save('IN_PROGRESS', spec.id);
      mkdirSync(dirname(path), { recursive: true });
      if (spec.id === 'restart-security') runNode(spec.probe, [path], env);
      else if (spec.id === 'long-horizon-recovery') runNode(spec.probe, [path], env);
      else runNode(spec.probe, [path, 'long-horizon', platform, '2', resolve(out, RECOVERY_PHASES[1].report)], env);
      verifyPhase(spec.id, path, platform, runId, resolve(out, RECOVERY_PHASES[1].report));
      phase.status = 'PASS'; phase.reportSha256 = fileSha(path); save('IN_PROGRESS');
    }
    save('PASS');
    return json(sessionPath);
  } catch (error) {
    const failed = currentPhase ?? phases.find(p => p.status === 'RUNNING') ?? phases.find(p => p.status !== 'PASS');
    if (failed) failed.status = 'FAILED';
    save('FAILED', failed?.id ?? null);
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2); const outputDir = args.find(a => !a.startsWith('--'));
  const platform = args.find(a => a.startsWith('--platform='))?.slice(11) ?? process.platform;
  const runId = args.find(a => a.startsWith('--run-id='))?.slice(9) ?? process.env.DSH_EVIDENCE_RUN;
  const resume = args.includes('--resume');
  runRecoverySession({ outputDir, platform, runId, resume }).then(() => console.log('recovery session PASS:', resolve(outputDir, 'recovery-session.json'))).catch(error => { console.error('recovery session FAILED:', error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
