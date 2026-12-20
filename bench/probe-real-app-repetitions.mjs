#!/usr/bin/env node
// Materialize one independent JSON document per process. Publish only a fully
// validated JSONL series. Never retry an input or silently discard a failure.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { readPreflightSnapshot } from './textEditIdentity.mjs';
import { validateRepetitionAnchor, validateRepetitionRows } from '../scripts/verify_real_app_repetitions.mjs';

const probes = new Map([
  ['long-horizon', 'probe-long-horizon-recovery-chain.mjs'],
  ['linux-editor-matrix', 'probe-linux-native-editor-matrix.mjs'],
  ['native-app', 'probe-cross-platform-real-apps.mjs'],
]);
const [output, kind, platform, count, primary, preflight] = process.argv.slice(2);
const expectedCount = Number(count);
if (!probes.has(kind) || platform !== process.platform || !process.env.DSH_EVIDENCE_RUN?.trim() ||
    !Number.isSafeInteger(expectedCount) || expectedCount < 1 || !output || !primary || existsSync(output) ||
    (kind === 'native-app' && !preflight)) throw new Error('invalid repetition request or output already exists');
const anchor = JSON.parse(readFileSync(primary, 'utf8'));
const manifest = new URL('../dist/.manifest.json', import.meta.url);
const checkBuild = () => {
  if (anchor.evidenceCodeSha256 !== evidenceCodeSha256() ||
      anchor.distManifestSha256 !== createHash('sha256').update(readFileSync(manifest)).digest('hex'))
    throw new Error('probe source or build differs from anchor');
};
const rows = [];
const validate = () => {
  const errors = validateRepetitionRows(rows, { kind, platform, expectedCount: rows.length, anchor });
  if (errors.length) throw new Error(errors.join(', '));
};
checkBuild();
const requestErrors = validateRepetitionAnchor({ kind, platform, expectedCount, anchor });
if (requestErrors.length) throw new Error(requestErrors.join(', '));
const probe = fileURLToPath(new URL(probes.get(kind), import.meta.url));
const textEditProbe = fileURLToPath(new URL('probe-macos-textedit.mjs', import.meta.url));
function execute(args, index) {
  const child = spawnSync(process.execPath, args, {
    stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, timeout: 300_000,
  });
  if (child.error || child.status !== 0) throw new Error(kind + ' sample ' + (index + 1) + ' failed: ' +
    (child.error?.code ?? child.signal ?? child.status));
}
const work = mkdtempSync(join(tmpdir(), 'dsh-repetition-'));
try {
  for (let i = 0; i < expectedCount; i++) {
    const sample = join(work, String(i) + '.json');
    const args = [probe, sample];
    if (kind === 'native-app') {
      const source = resolve(preflight);
      if (readPreflightSnapshot(source).digest !== anchor.platforms[2].textEditReceipt.sourcePreflightDigest)
        throw new Error('preflight changed before TextEdit sample');
      const receipt = join(work, i + '-textedit.json');
      execute([textEditProbe, receipt, source], i);
      args.push(join(work, 'unused.json'), source, receipt);
    }
    execute(args, i);
    rows.push(JSON.parse(readFileSync(sample, 'utf8')));
    validate();
  }
  checkBuild();
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, rows.map(row => JSON.stringify(row) + '\n').join(''), { flag: 'wx' });
} catch (error) {
  console.error('Incomplete samples retained for diagnosis in', work);
  throw error;
}
rmSync(work, { recursive: true, force: true });
