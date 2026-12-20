#!/usr/bin/env node
// Publish a two-host diagnostic archive or a complete three-host archive.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  desktopArchiveEntries,
  readDesktopBatch,
  readReceipt,
  validateDesktopBatches,
} from './desktop_evidence.mjs';
import { validateCurrentEvidenceSet, validateThreePlatformEvidenceSet } from './verify_current_evidence_set.mjs';

export function stageDesktopEvidence(windowsDir, linuxDir, skipFile, outputDir,
  expectedRunId = process.env.DSH_EVIDENCE_RUN, darwinDir = undefined) {
  const windows = readDesktopBatch(resolve(windowsDir), 'win32');
  const linux = readDesktopBatch(resolve(linuxDir), 'linux');
  const darwin = darwinDir === undefined ? undefined : readDesktopBatch(resolve(darwinDir), 'darwin');
  const skip = skipFile === undefined ? undefined : readReceipt(resolve(skipFile));
  const batches = darwin ? [windows, linux, darwin] : [windows, linux];
  const errors = validateDesktopBatches(batches, { expectedRunId, live: true, skip: darwin ? undefined : skip });
  if (errors.length) throw new Error('evidence admission failed: ' + errors.join('; '));
  const output = resolve(outputDir);
  if (existsSync(output)) throw new Error('refusing to replace existing evidence directory');
  mkdirSync(dirname(output), { recursive: true });
  const staging = mkdtempSync(output + '.staging-');
  try {
    for (const [relative, content] of desktopArchiveEntries(batches, darwin ? undefined : skip)) {
      const path = join(staging, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, 'utf8');
    }
    const postErrors = darwin
      ? validateThreePlatformEvidenceSet(staging, expectedRunId)
      : validateCurrentEvidenceSet(staging, expectedRunId);
    if (postErrors.length) throw new Error('staged evidence changed during publication: ' + postErrors.join('; '));
    renameSync(staging, output);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return output;
}

export function stageThreePlatformEvidence(windowsDir, linuxDir, darwinDir, outputDir,
  expectedRunId = process.env.DSH_EVIDENCE_RUN) {
  return stageDesktopEvidence(windowsDir, linuxDir, undefined, outputDir, expectedRunId, darwinDir);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const three = args[0] === '--three';
  if (three) args.shift();
  if (args.length !== 4 || args.some(arg => !arg.trim() || arg.startsWith('-'))) {
    console.error('usage: node scripts/publish_desktop_evidence.mjs <windows-job> <linux-job> <mac-preflight-skip> <output>');
    console.error('   or: node scripts/publish_desktop_evidence.mjs --three <windows-job> <linux-job> <darwin-job> <output>');
    process.exitCode = 2;
  } else {
    try { console.log((three ? stageThreePlatformEvidence : stageDesktopEvidence)(...args)); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
  }
}
