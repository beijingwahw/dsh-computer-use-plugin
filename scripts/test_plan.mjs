#!/usr/bin/env node
// Plan and execute from the same repository-relative paths. Reading bytes
// once keeps classification and each file digest tied to the same revision.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { testSourceSnapshot } from './test_execution.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLASSES = ['fast', 'contract', 'real'];
export const TIERS = Object.freeze([...CLASSES, 'all']);

// These suites run a service process. "Real" in a file name is insufficient:
// report validators, mocked routers and synthetic workflows are contracts.
const SERVICES = new Set([
  'test/epochSigma.display.test.ts',
  'test/physicalExecution.adapter.http.test.ts',
  'test/physicalExecution.d7HostPort.test.ts',
  'test/physicalExecution.v090.test.ts',
  'test/w4mobile.test.ts',
  'test/w5pyreg.test.ts',
  'test/w9real.test.ts',
]);
const CONTRACT = /integration|recovery|persistence|lifecycle|dispatch|settlement|evidence|journal|checkpoint|taint|workflow|durableWal|real|e2e|physicalExecution|crossPlatform|notepad|serviceManager|shmReader|runtimeProfile|d7HostPort/i;
const PROCESS_IMPORT = /\b(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?(?:child_process|http|https|net|tls|worker_threads)['"]/;

function fileClass(path, source) {
  // Only leading // comments may set the tier. Test strings and examples in
  // the body must not silently change whether the test itself is selected.
  let declared;
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    if (!text.startsWith('//')) break;
    const comment = text.slice(2).trim();
    if (!comment.startsWith('@test-tier')) continue;
    const tier = /^@test-tier\s+(\w+)$/.exec(comment)?.[1];
    if (!CLASSES.includes(tier)) throw new Error(`invalid @test-tier in ${path}`);
    if (declared) throw new Error(`duplicate @test-tier in ${path}`);
    declared = tier;
  }
  if (declared) return declared;
  if (SERVICES.has(path)) return 'real';
  if (CONTRACT.test(path) || PROCESS_IMPORT.test(source)) return 'contract';
  return 'fast';
}

export function classify(path, root = ROOT) {
  return fileClass(path, readFileSync(resolve(root, path), 'utf8'));
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function compileTestPlan(tier = 'all', root = ROOT) {
  if (!TIERS.includes(tier)) throw new Error(`unknown test tier "${tier}" (expected ${TIERS.join('|')})`);
  const counts = { fast: 0, contract: 0, real: 0 };
  const { manifest, helpers } = testSourceSnapshot(root, '.test.ts', fileClass);
  for (const item of manifest) counts[item.class]++;
  const selectedFiles = manifest
    .filter(item => tier === 'all' || item.class === tier || (tier === 'contract' && item.class === 'fast'))
    .map(item => item.path);
  const scope = { schema: 'dsh-test-plan/3', tier, totalFiles: manifest.length, counts, manifest, helpers, selectedFiles };
  return { ...scope, digest: sha256(JSON.stringify(scope)) };
}

// Compare with an independent discovery, not a digest supplied by the plan.
// This detects entries added, dropped, reclassified or edited during the run.
export function assertCurrentPlan(plan, tier, root = ROOT) {
  if (!isDeepStrictEqual(plan, compileTestPlan(tier, root))) throw new Error('test plan differs from current inventory');
  if (!plan.selectedFiles.length) throw new Error('empty planned scope');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const list = args.at(-1) === '--files';
  if (list) args.pop();
  if (args.length > 1) throw new Error('expected [tier] [--files]');
  const plan = compileTestPlan(args[0]);
  if (list) process.stdout.write(plan.selectedFiles.join('\n') + (plan.selectedFiles.length ? '\n' : ''));
  else console.log(JSON.stringify(plan, null, 2));
}
