// Read each receipt once. The semantic gates, cross-host checks and
// publication consume the same snapshot, including all repetition samples.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { validateWindowsInputBinding, validateCrossPlatformRealAppsReport } from './verify_cross_platform_real_apps_report.mjs';
import { validateMacPreflightReport } from './verify_macos_preflight_report.mjs';
import { validateMacTextEditReport } from './verify_macos_textedit_report.mjs';
import { preflightBytes, readPreflightSnapshot } from '../bench/textEditIdentity.mjs';
import { validateTaintPersistenceRestartReport } from './verify_taint_persistence_restart_report.mjs';
import { readRepetitionRows, validateRepetitionRows } from './verify_real_app_repetitions.mjs';
import { validateRecoveryConsistency } from './verify_recovery_consistency.mjs';
import { desktopAcceptance } from './desktop_acceptance.mjs';
import { validateRunnerManifest } from './runner_manifest.mjs';

const cross = 'cross-platform-real-apps/';
const linux = cross + 'linux/';
const long = 'long-horizon-recovery-chain/';
const common = {
  cross: cross + 'report.json',
  restart: 'taint-persistence-restart/report.json',
  long: long + 'report.json',
  repeats: long + 'long-horizon-repeats.jsonl',
};
const editors = { native: linux + 'editor-matrix.json', nativeRepeats: linux + 'editor-current-repeats.jsonl' };
const jobs = {
  win32: { ...common, native: 'windows-input-gate/probe.json', manifest: 'runner-manifest.json' },
  linux: { ...common, ...editors, manifest: 'runner-manifest.json' },
  darwin: {
    ...common,
    preflight: 'mac-preflight.json',
    native: 'macos-textedit.json',
    nativeRepeats: cross + 'native-app-repeats.jsonl',
    manifest: 'runner-manifest.json',
  },
};
const archive = {
  win32: { ...common, native: 'real-app-input-gate-e2e/probe.json', manifest: 'win32/runner-manifest.json' },
  linux: {
    cross: linux + 'report.json', restart: linux + 'restart.json', long: linux + 'long-horizon.json',
    repeats: linux + 'long-horizon-repeats.jsonl', ...editors, manifest: 'linux/runner-manifest.json',
  },
  darwin: {
    cross: 'darwin/cross-platform-real-apps/report.json',
    restart: 'darwin/taint-persistence-restart/report.json',
    long: 'darwin/long-horizon-recovery-chain/report.json',
    repeats: 'darwin/long-horizon-recovery-chain/long-horizon-repeats.jsonl',
    preflight: 'darwin/mac-preflight.json',
    native: 'darwin/macos-textedit.json',
    nativeRepeats: 'darwin/cross-platform-real-apps/native-app-repeats.jsonl',
    manifest: 'darwin/runner-manifest.json',
  },
};
export const skipPath = cross + 'mac-preflight.json';
export function readReceipt(file, canonical = false) {
  if (!existsSync(file)) throw new Error('missing:' + file);
  const bytes = readFileSync(file);
  const report = JSON.parse(bytes.toString('utf8'));
  if (canonical && !bytes.equals(Buffer.from(JSON.stringify(report) + '\n')))
    throw new Error('noncanonical receipt:' + file);
  return report;
}

export function readDesktopBatch(dir, platform, archived = false) {
  const layouts = archived ? archive : jobs;
  if (!Object.hasOwn(layouts, platform)) throw new Error('job:unsupported host');
  const paths = layouts[platform];
  const report = readReceipt(join(dir, paths.cross), archived);
  if (report?.host?.platform !== platform) {
    if (archived && report?.host?.platform === 'darwin') throw new Error('cross:darwin evidence requires a darwin host');
    throw new Error('cross:host must be ' + platform);
  }
  const batch = { platform, cross: report };
  for (const [field, path] of Object.entries(paths)) {
    if (field === 'cross') continue;
    if (field === 'manifest') {
      const file = join(dir, path);
      if (!existsSync(file)) {
        if (archived) continue;
        throw new Error('missing:' + file);
      }
      batch.manifest = readReceipt(file, archived);
      continue;
    }
    if (field === 'preflight') {
      const file = join(dir, path);
      if (!existsSync(file)) throw new Error('missing:' + file);
      const snapshot = readPreflightSnapshot(file);
      batch.preflight = snapshot.report;
      batch.preflightFileDigest = snapshot.digest;
      continue;
    }
    batch[field] = (path.endsWith('.jsonl') ? readRepetitionRows : readReceipt)(join(dir, path), archived);
  }
  return batch;
}

function* receiptEntries(batches, skip) {
  for (const batch of batches) {
    for (const [field, path] of Object.entries(archive[batch.platform])) {
      if (field === 'preflight') {
        yield [path, preflightBytes(batch.preflight)];
        continue;
      }
      if (field === 'manifest') {
        if (batch.manifest) yield [path, JSON.stringify(batch.manifest) + '\n'];
        continue;
      }
      const rows = path.endsWith('.jsonl') ? batch[field] : [batch[field]];
      yield [path, rows.map(row => JSON.stringify(row) + '\n').join('')];
    }
  }
  if (skip !== undefined) yield [skipPath, JSON.stringify(skip) + '\n'];
}

export function* desktopArchiveEntries(batches, skip) {
  const entries = [...receiptEntries(batches, skip)];
  yield* entries;
  yield ['acceptance.json', JSON.stringify(desktopAcceptance(batches, entries), null, 2) + '\n'];
}

export function verifyDesktopArchive(dir, platforms, expectedRunId) {
  return evidenceErrors(() => {
    const batches = platforms.map(platform => readDesktopBatch(dir, platform, true));
    const skip = platforms.includes('darwin') ? undefined : readReceipt(join(dir, skipPath), true);
    const errors = validateDesktopBatches(batches, { expectedRunId, live: true, skip });
    if (errors.length) return errors;
    const expected = desktopAcceptance(batches, receiptEntries(batches, skip));
    const file = join(dir, 'acceptance.json');
    if (!existsSync(file)) return ['missing:' + file];
    if (!readFileSync(file).equals(Buffer.from(JSON.stringify(expected, null, 2) + '\n')))
      return ['acceptance:summary or receipt digest mismatch'];
    return [];
  });
}

export function validateDesktopBatches(batches, { expectedRunId, live = true, skip } = {}) {
  if (!Array.isArray(batches) || batches.length === 0) return ['evidence:missing-batches'];
  const runId = batches[0].cross?.runId;
  const errors = [];
  const add = (label, messages) => { for (const message of messages) errors.push(label + ':' + message); };
  if (typeof runId !== 'string' || !runId.trim()) errors.push('runId:missing');
  if (expectedRunId !== undefined && runId !== expectedRunId)
    errors.push('runId:expected-' + expectedRunId + '-found-' + runId);
  const manifestBytes = live ? readFileSync(new URL('../dist/.manifest.json', import.meta.url)) : undefined;
  const contentDigest = live ? JSON.parse(manifestBytes.toString('utf8')).contentDigest : undefined;
  const manifest = live
    ? createHash('sha256').update(manifestBytes).digest('hex')
    : batches[0].cross.distManifestSha256;
  const code = evidenceCodeSha256();
  const manifestsPresent = batches.some(batch => batch.manifest !== undefined);
  for (const batch of batches) {
    if (!manifestsPresent) continue;
    if (!batch.manifest) {
      errors.push(batch.platform + ':runner-manifest:missing');
      continue;
    }
    for (const message of validateRunnerManifest(batch.manifest, {
      expectedRunId: runId,
      expectedPlatform: batch.platform,
    })) errors.push(batch.platform + ':runner-manifest:' + message);
  }
  if (new Set(batches.map(batch => batch.cross?.runId)).size !== 1) errors.push('runId:cross-host-mismatch');
  if (new Set(batches.map(batch => batch.cross?.distManifestSha256)).size !== 1) errors.push('distManifestSha256:cross-host-mismatch');
  if (new Set(batches.map(batch => batch.cross?.evidenceCodeSha256)).size !== 1) errors.push('evidenceCodeSha256:cross-host-mismatch');
  const identity = (name, report, platform) => {
    if (report?.runId !== runId) errors.push(name + ':runId mismatch');
    if (report?.distManifestSha256 !== manifest) errors.push(name + ':distManifestSha256 mismatch');
    if (report?.evidenceCodeSha256 !== code) errors.push(name + ':evidenceCodeSha256 mismatch');
    if ((name === 'cross' ? report?.host?.platform : report?.platform) !== platform)
      errors.push(name + ':host must be ' + platform);
  };
  for (const { platform, cross, native, preflight, preflightFileDigest, nativeRepeats, restart, long, repeats } of batches) {
    const name = { linux: 'matrix', win32: 'input', darwin: 'textedit' }[platform];
    identity('cross', cross, platform);
    identity(name, native, platform);
    if (platform === 'darwin') identity('preflight', preflight, platform);
    identity('restart', restart, platform);
    identity('long', long, platform);
    add('restart', validateTaintPersistenceRestartReport(restart));
    const series = (kind, anchor, rows, expectedCount) =>
      add(kind, validateRepetitionRows(rows, { kind, platform, expectedCount, anchor, expectedRunId: runId }));
    series('long-horizon', long, repeats, 2);
    if (platform === 'darwin') {
      add('cross', validateCrossPlatformRealAppsReport(cross, true));
      add('preflight', validateMacPreflightReport(preflight));
      if (preflight?.status !== 'PASS') errors.push('preflight:status must be PASS');
      add('textedit', validateMacTextEditReport(native, { preflight, expectedRunId: runId }));
      if (native?.status !== 'PASS') errors.push('textedit:status must be PASS');
      if (native?.sourcePreflightDigest !== preflightFileDigest)
        errors.push('textedit:preflight source bytes mismatch');
      if (JSON.stringify(preflight) !== JSON.stringify(cross.platforms?.[2]?.macPreflight))
        errors.push('preflight:differs from cross-platform receipt');
      if (cross.platforms?.[2]?.textEditEvidenceDigest !== native?.evidenceDigest)
        errors.push('textedit:differs from cross-platform receipt');
      series('native-app', cross, nativeRepeats, 2);
    } else {
      add('cross', validateCrossPlatformRealAppsReport(cross, true));
      if (platform === 'win32') {
        if (live && (typeof contentDigest !== 'string' || !contentDigest || native?.distContentDigest !== contentDigest))
          errors.push('input:distContentDigest mismatch');
        add('input', validateWindowsInputBinding(cross, native));
      } else {
        series('linux-editor-matrix', native, nativeRepeats, 5);
        const marker = cross.platforms?.[1]?.expectedTextDigest;
        for (const row of [native, ...nativeRepeats]) {
          if (Array.isArray(row?.editors) && row.editors.some(item => item?.expectedTextDigest === marker))
            errors.push('cross:reused editor marker');
        }
      }
    }
  }
  if (skip !== undefined) {
    identity('macPreflight', skip, 'darwin');
    add('macPreflight', validateMacPreflightReport(skip));
    if (skip?.status !== 'SKIP' || skip?.reason !== 'non-darwin-host') errors.push('macPreflight:host-or-status');
  }
  return [...new Set([...errors, ...validateRecoveryConsistency(batches)])];
}

export function evidenceErrors(fn) {
  try { return fn(); }
  catch (error) { return [error instanceof Error ? error.message : String(error)]; }
}
