#!/usr/bin/env node
// One admission path for native jobs and the archived Windows/Linux batch.
// The shared reader snapshots every receipt before semantic validation.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceErrors, readDesktopBatch, validateDesktopBatches } from './desktop_evidence.mjs';
import { DEFAULT_ROOT, validateCurrentEvidenceSet } from './verify_current_evidence_set.mjs';

export function validateCurrentJobEvidenceSet(baseDir, expectedRunId = process.env.DSH_EVIDENCE_RUN, platform = process.platform) {
  return evidenceErrors(() => validateDesktopBatches(
    [readDesktopBatch(baseDir, platform)], { expectedRunId, live: true },
  ));
}

export function validateCurrentPairEvidenceSet(windowsDir, linuxDir, expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return evidenceErrors(() => validateDesktopBatches([
    readDesktopBatch(windowsDir, 'win32'), readDesktopBatch(linuxDir, 'linux'),
  ], { expectedRunId, live: true }));
}

export function validateCurrentTripleEvidenceSet(windowsDir, linuxDir, darwinDir,
  expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return evidenceErrors(() => validateDesktopBatches([
    readDesktopBatch(windowsDir, 'win32'), readDesktopBatch(linuxDir, 'linux'),
    readDesktopBatch(darwinDir, 'darwin'),
  ], { expectedRunId, live: true }));
}

export function validateDarwinCurrentEvidenceSet(baseDir = DEFAULT_ROOT, expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return validateCurrentJobEvidenceSet(baseDir, expectedRunId, 'darwin');
}

export function validateCurrentHostEvidenceSet(baseDir = DEFAULT_ROOT, expectedRunId = process.env.DSH_EVIDENCE_RUN, actualPlatform = process.platform) {
  if (actualPlatform === 'darwin') return validateDarwinCurrentEvidenceSet(baseDir, expectedRunId);
  if (!['win32', 'linux'].includes(actualPlatform)) return ['job:unsupported host'];
  return validateCurrentEvidenceSet(baseDir, expectedRunId);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const mode = args[0]?.startsWith('--') ? args.shift() : 'archive';
  const valid = mode === '--pair' ? args.length === 2 : mode === '--triple' ? args.length === 3
    : mode === '--job' ? args.length === 1 : mode === 'archive' && args.length <= 1;
  if (!valid || args.some(path => !path.trim() || path.startsWith('-'))) {
    console.error('usage: npm run verify:evidence -- [<archive> | --job <directory> | --pair <windows> <linux> | --triple <windows> <linux> <darwin>]');
    process.exitCode = 1;
  } else {
    const paths = args.map(path => resolve(path));
    const errors = mode === '--pair' ? validateCurrentPairEvidenceSet(paths[0], paths[1])
      : mode === '--triple' ? validateCurrentTripleEvidenceSet(paths[0], paths[1], paths[2])
      : mode === '--job' ? validateCurrentJobEvidenceSet(paths[0]) : validateCurrentHostEvidenceSet(paths[0]);
    if (errors.length) { errors.forEach(error => console.error(`✖ ${error}`)); process.exitCode = 1; }
    else console.log(`✔ ${mode} evidence set verified: ${paths.join(', ') || DEFAULT_ROOT}`);
  }
}

