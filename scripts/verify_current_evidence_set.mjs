#!/usr/bin/env node
// Verify two-host diagnostics or three-host acceptance through the shared snapshot gate.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { verifyDesktopArchive } from './desktop_evidence.mjs';

// Published snapshots are separate from the working directory of one-off probes.
export const DEFAULT_ROOT = fileURLToPath(new URL('../bench/evidence-horizon-archive/', import.meta.url));

export function validateCurrentEvidenceSet(baseDir = DEFAULT_ROOT, expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return verifyDesktopArchive(baseDir, ['win32', 'linux'], expectedRunId);
}

export function validateThreePlatformEvidenceSet(baseDir = DEFAULT_ROOT, expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return verifyDesktopArchive(baseDir, ['win32', 'linux', 'darwin'], expectedRunId);
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const three = args[0] === '--three';
  if (three) args.shift();
  if (args.length > 1 || args.some(path => !path.trim() || path.startsWith('-'))) {
    console.error('usage: node scripts/verify_current_evidence_set.mjs [--three] [archive]');
    process.exitCode = 2;
  } else {
    const root = args.length ? resolve(args[0]) : DEFAULT_ROOT;
    const errors = (three ? validateThreePlatformEvidenceSet : validateCurrentEvidenceSet)(root);
    if (errors.length) { errors.forEach(error => console.error(error)); process.exitCode = 1; }
    else console.log((three ? 'Three-platform' : 'Windows/Linux') + ' archive verified:', root);
  }
}
