#!/usr/bin/env node
// Shared semantic verifier for repeated real-application receipts.
// CI and the local evidence-set gate must use the same row-level contract.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLongHorizonRecoveryChainReport } from './verify_long_horizon_recovery_chain_report.mjs';
import { validateLinuxNativeEditorMatrixReport } from './verify_linux_native_editor_matrix_report.mjs';
import { validateCrossPlatformRealAppsReport } from './verify_cross_platform_real_apps_report.mjs';

const validators = {
  'native-app': report => validateCrossPlatformRealAppsReport(report, true),
  'long-horizon': validateLongHorizonRecoveryChainReport,
  'linux-editor-matrix': validateLinuxNativeEditorMatrixReport,
};

export function readRepetitionRows(path, canonical = false) {
  if (!existsSync(path)) throw new Error(`missing:${path}`);
  const bytes = readFileSync(path);
  const lines = bytes.toString('utf8').split(/\r?\n/).filter(Boolean);
  if (!lines.length) throw new Error(`empty-jsonl:${path}`);
  const rows = lines.map((line, index) => {
    try { return JSON.parse(line); }
    catch { throw new Error(`invalid-jsonl:${path}:${index + 1}`); }
  });
  if (canonical && !bytes.equals(Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join(''))))
    throw new Error('noncanonical repetition bytes:' + path);
  return rows;
}

export function validateRepetitionRows(rows, options) {
  return validateRows(rows, options, false);
}

export function validateRepetitionAnchor(options) {
  return validateRows([], options, true);
}

function validateRows(rows, {
  kind,
  platform,
  expectedCount,
  anchor = undefined,
  expectedRunId = process.env.DSH_EVIDENCE_RUN,
} = {}, anchorOnly) {
  const errors = [];
  if (!Object.hasOwn(validators, kind)) return ['kind:unsupported-' + kind];
  if (!['linux', 'win32', 'darwin'].includes(platform) ||
      (kind === 'native-app' && platform !== 'darwin') || (kind === 'linux-editor-matrix' && platform !== 'linux'))
    return ['platform:unsupported-' + platform];
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1) return ['count:invalid'];
  if (!Array.isArray(rows)) return ['rows:must-be-array'];
  if (!anchorOnly && rows.length !== expectedCount) errors.push('count:expected-' + expectedCount + '-found-' + rows.length);
  const seen = new Set();
  for (const [position, row] of [anchor, ...rows].entries()) {
    const index = position ? String(position - 1) : 'anchor';
    const host = kind === 'native-app' ? row?.host?.platform : row?.platform;
    if (row?.status !== 'PASS' || host !== platform) errors.push(index + ':host-or-status');
    if (typeof row?.runId !== 'string' || !row.runId.trim() ||
        (expectedRunId !== undefined && row.runId !== expectedRunId)) errors.push(index + '.runId:missing-or-run-mismatch');
    for (const field of ['runId', 'distManifestSha256', 'evidenceCodeSha256'])
      if (row?.[field] !== anchor?.[field]) errors.push(index + '.' + field + ':anchor-mismatch');
    const reportErrors = validators[kind](row);
    if (reportErrors.length) {
      errors.push(index + ':' + reportErrors.join('|'));
      continue;
    }
    const ids = kind === 'long-horizon'
      ? [row.resume, ...row.controls, row.cold, row.concurrent, row.browserCold].flatMap(s => s.orderedLifecycleIds)
      : kind === 'linux-editor-matrix' ? row.editors.map(item => item.expectedTextDigest)
      : [row.platforms[2].expectedTextDigest, row.platforms[2].textEditEvidenceDigest];
    if (kind === 'native-app') {
      if (JSON.stringify(row.platforms[2].macPreflight) !== JSON.stringify(anchor?.platforms?.[2]?.macPreflight))
        errors.push(index + ':preflight-mismatch');
    }
    for (const id of ids) {
      if (!id || seen.has(id)) errors.push(index + ':reused-or-missing-identity');
      seen.add(id);
    }
  }
  return [...new Set(errors)];
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [input, kind, platform, countText, anchorPath] = process.argv.slice(2);
  const expectedCount = Number(countText);
  try {
    const rows = readRepetitionRows(resolve(input));
    const anchor = anchorPath ? JSON.parse(readFileSync(resolve(anchorPath), 'utf8')) : undefined;
    const errors = validateRepetitionRows(rows, { kind, platform, expectedCount, anchor });
    if (errors.length) {
      errors.forEach(error => console.error(`✖ ${error}`));
      process.exitCode = 1;
    } else console.log(`✔ repetition receipts verified: ${input}`);
  } catch (error) {
    console.error(`✖ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
