#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCrossPlatformRealAppsReport } from './verify_cross_platform_real_apps_report.mjs';
import { validateTaintPersistenceRestartReport } from './verify_taint_persistence_restart_report.mjs';
import { validateLongHorizonRecoveryChainReport } from './verify_long_horizon_recovery_chain_report.mjs';
import { validateMacPreflightReport } from './verify_macos_preflight_report.mjs';
import { validateMacTextEditReport } from './verify_macos_textedit_report.mjs';
import { readPreflightSnapshot } from '../bench/textEditIdentity.mjs';
import { validateLinuxNativeEditorMatrixReport } from './verify_linux_native_editor_matrix_report.mjs';

const sha256 = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const expected = ['win32', 'linux', 'darwin'];

function validateDurabilityReport(report, validator, label, platform) {
  const errors = validator(report);
  if (errors.length) throw new Error(`${label} invalid: ${errors.join('; ')}`);
  if (report.platform !== platform) throw new Error(`${label} platform mismatch: expected ${platform}`);
  if (typeof report.evidenceDigest !== 'string' || !/^[0-9a-f]{64}$/.test(report.evidenceDigest)) {
    throw new Error(`${label} evidenceDigest is missing or invalid`);
  }
  return report.evidenceDigest;
}

export function mergeCrossPlatformRealAppsReports(reports, durability, suppliedMacPreflight = undefined, linuxNativeMatrix = undefined, suppliedMacTextEdit = undefined) {
  if (!Array.isArray(reports) || reports.length !== expected.length) throw new Error('exactly three platform reports are required');
  if (!durability || typeof durability !== 'object' || Array.isArray(durability)) {
    throw new Error('durabilityEvidence requires restart and long-horizon reports for every platform');
  }
  const darwinSource = reports.find(report => report?.host?.platform === 'darwin');
  const embeddedMacPreflight = darwinSource?.platforms?.find(item => item?.platform === 'darwin')?.macPreflight;
  const macPreflight = suppliedMacPreflight;
  const preflightErrors = validateMacPreflightReport(macPreflight);
  if (preflightErrors.length || macPreflight?.status !== 'PASS') {
    throw new Error(`macOS preflight invalid: ${preflightErrors.join('; ') || 'PASS required'}`);
  }
  const entries = new Map();
  const runId = reports[0]?.runId;
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('source reports require one non-empty run identity');
  const manifestIds = [...new Set(reports.map(report => report?.distManifestSha256).filter(value => typeof value === 'string'))];
  if (manifestIds.length !== 1 || !/^[0-9a-f]{64}$/.test(manifestIds[0])) throw new Error('source reports must share one valid build manifest');
  const evidenceCodeIds = [...new Set(reports.map(report => report?.evidenceCodeSha256).filter(value => typeof value === 'string'))];
  if (evidenceCodeIds.length !== 1 || !/^[0-9a-f]{64}$/.test(evidenceCodeIds[0])) throw new Error('source reports must share one valid evidence source identity');
  if (process.env.DSH_EVIDENCE_RUN && runId !== process.env.DSH_EVIDENCE_RUN) throw new Error('workflow run mismatch');
  if (macPreflight.runId !== undefined && macPreflight.runId !== runId) throw new Error('macOS preflight run mismatch');
  if (macPreflight.distManifestSha256 !== manifestIds[0] || macPreflight.evidenceCodeSha256 !== evidenceCodeIds[0])
    throw new Error('macOS preflight identity mismatch');
  const darwinItem = darwinSource?.platforms?.find(item => item?.platform === 'darwin');
  const embeddedMacTextEdit = darwinItem?.textEditReceipt;
  const macTextEdit = suppliedMacTextEdit;
  const textEditErrors = validateMacTextEditReport(macTextEdit, { expectedRunId: runId, preflight: macPreflight });
  if (textEditErrors.length || macTextEdit?.status !== 'PASS')
    throw new Error(`macOS TextEdit receipt invalid: ${textEditErrors.join('; ') || 'PASS required'}`);
  if (macTextEdit.distManifestSha256 !== manifestIds[0] || macTextEdit.evidenceCodeSha256 !== evidenceCodeIds[0] ||
      darwinItem?.textEditEvidenceDigest !== macTextEdit.evidenceDigest)
    throw new Error('macOS TextEdit receipt identity or binding mismatch');
  if (!linuxNativeMatrix || typeof linuxNativeMatrix !== 'object') throw new Error('Linux native editor matrix is required');
  const matrixErrors = validateLinuxNativeEditorMatrixReport(linuxNativeMatrix);
  if (matrixErrors.length) throw new Error(`Linux native editor matrix invalid: ${matrixErrors.join('; ')}`);
  if (linuxNativeMatrix.runId !== runId || linuxNativeMatrix.distManifestSha256 !== manifestIds[0] ||
      linuxNativeMatrix.evidenceCodeSha256 !== evidenceCodeIds[0])
    throw new Error('Linux native editor matrix identity mismatch');
  if (suppliedMacPreflight && embeddedMacPreflight &&
      sha256(JSON.stringify(suppliedMacPreflight)) !== sha256(JSON.stringify(embeddedMacPreflight)))
    throw new Error('macOS preflight artifact differs from Darwin source receipt');
  if (suppliedMacTextEdit && embeddedMacTextEdit &&
      sha256(JSON.stringify(suppliedMacTextEdit)) !== sha256(JSON.stringify(embeddedMacTextEdit)))
    throw new Error('macOS TextEdit artifact differs from Darwin source receipt');
  const durabilityEvidence = {};
  for (const report of reports) {
    if (report.runId !== runId) throw new Error('different evidence runs for source reports');
    const errors = validateCrossPlatformRealAppsReport(report, true);
    if (errors.length) throw new Error(`source report invalid: ${errors.join('; ')}`);
    const platform = report.host?.platform;
    if (!expected.includes(platform)) throw new Error(`source host platform invalid: ${platform}`);
    const current = report.platforms.find(item => item.platform === platform);
    if (report.status !== 'PASS' || current?.status !== 'PASS' || current.inputGateExecuted !== true) {
      throw new Error(`source ${platform} lacks a passing current-host input gate`);
    }
    if (entries.has(platform)) throw new Error(`duplicate source platform: ${platform}`);
    entries.set(platform, {
      ...current,
      ...(platform === 'darwin' && { macPreflight, textEditReceipt: macTextEdit, textEditEvidenceDigest: macTextEdit.evidenceDigest }),
      provenance: { hostPlatform: platform, reportDigest: report.evidenceDigest },
    });
    const pair = durability[platform];
    if (!pair?.restart || !pair?.longHorizon) throw new Error('durability reports missing for ' + platform);
    if ([report, pair.restart, pair.longHorizon].some(source => source.runId !== runId))
      throw new Error('different evidence runs for ' + platform);
    if ([report, pair.restart, pair.longHorizon].some(source => source.distManifestSha256 !== manifestIds[0]))
      throw new Error('different build manifests for ' + platform);
    if ([report, pair.restart, pair.longHorizon].some(source => source.evidenceCodeSha256 !== evidenceCodeIds[0]))
      throw new Error('different evidence source identities for ' + platform);
    durabilityEvidence[platform] = {
      restartStatus: pair.restart.status,
      restartEvidenceDigest: validateDurabilityReport(pair.restart, validateTaintPersistenceRestartReport, platform + ' restart report', platform),
      longHorizonStatus: pair.longHorizon.status,
      longHorizonEvidenceDigest: validateDurabilityReport(pair.longHorizon, validateLongHorizonRecoveryChainReport, platform + ' long-horizon report', platform),
      distManifestSha256: manifestIds[0],
      evidenceCodeSha256: evidenceCodeIds[0],
      recoveryLatency: pair.longHorizon.latency,
    };
  }
  const platforms = expected.map(platform => entries.get(platform));
  const merged = {
    schema: 1,
    scope: 'merged cross-platform real application evidence from independent host runners',
    host: { platform: 'multi', nodeVersion: process.version },
    platforms,
    ...(runId && { runId }),
    distManifestSha256: manifestIds[0],
    evidenceCodeSha256: evidenceCodeIds[0],
    macPreflight: {
      ...macPreflight,
      evidenceDigest: sha256(JSON.stringify(macPreflight)),
    },
    macTextEdit: structuredClone(macTextEdit),
    linuxNativeMatrix: structuredClone(linuxNativeMatrix),
    sourceReports: platforms.map(({ platform, provenance }) => ({ platform, evidenceDigest: provenance.reportDigest, distManifestSha256: manifestIds[0], evidenceCodeSha256: evidenceCodeIds[0] })),
    durabilityEvidence: Object.fromEntries(expected.map(p => [p, durabilityEvidence[p]])),
    boundary: {
      currentHostOnly: false,
      inputGateRequiredForPass: true,
      nonWindowsInputGatePending: false,
      userBrowserProfileTouched: false,
      crossPlatform: true,
    },
    status: 'PASS',
    evidenceDigest: null,
  };
  merged.evidenceDigest = sha256(JSON.stringify(merged));
  const errors = validateCrossPlatformRealAppsReport(merged, true);
  if (errors.length) throw new Error('merged evidence invalid: ' + errors.join(', '));
  return merged;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2).map(path => resolve(path));
  if (args.length !== 13) {
    console.error('usage: node scripts/merge_cross_platform_real_apps_reports.mjs <win32-app> <win32-restart> <win32-long> <linux-app> <linux-restart> <linux-long> <darwin-app> <darwin-restart> <darwin-long> <mac-preflight> <linux-editor-matrix> <macos-textedit> <out>');
    process.exitCode = 2;
  } else {
    try {
      const reports = [args[0], args[3], args[6]].map(path => JSON.parse(readFileSync(path, 'utf8')));
      const durability = {
        win32: { restart: JSON.parse(readFileSync(args[1], 'utf8')), longHorizon: JSON.parse(readFileSync(args[2], 'utf8')) },
        linux: { restart: JSON.parse(readFileSync(args[4], 'utf8')), longHorizon: JSON.parse(readFileSync(args[5], 'utf8')) },
        darwin: { restart: JSON.parse(readFileSync(args[7], 'utf8')), longHorizon: JSON.parse(readFileSync(args[8], 'utf8')) },
      };
      const merged = mergeCrossPlatformRealAppsReports(reports, durability,
        readPreflightSnapshot(args[9]).report,
        JSON.parse(readFileSync(args[10], 'utf8')),
        JSON.parse(readFileSync(args[11], 'utf8')));
      const output = args.at(-1);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, JSON.stringify(merged, null, 2) + '\n', 'utf8');
      console.log(JSON.stringify(merged));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
