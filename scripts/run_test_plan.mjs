#!/usr/bin/env node
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';
import { collectSummaries, selectionErrors } from './test_execution.mjs';
import { assertCurrentPlan, compileTestPlan } from './test_plan.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);
const tier = process.argv[2] ?? 'fast';
if (process.argv.length > 3) throw new Error('expected a single test tier');
const filters = selectionErrors(process.execArgv, process.env.NODE_OPTIONS);
if (filters.length) throw new Error(filters.join('\n'));
const plan = compileTestPlan(tier);
const files = plan.selectedFiles;
if (!files.length) throw new Error(`test plan ${tier} selected no files`);

// Node starts one isolated worker per file. The list never crosses a Windows
// command line and concurrent copies share neither plan files nor env vars.
const summaries = collectSummaries(files);
console.error(`[test-plan] tier=${tier} selected=${files.length}/${plan.totalFiles} digest=${plan.digest}`);
const events = run({
  files: files.map(file => resolve(root, file)),
  concurrency: 4,
  execArgv: ['--import', new URL('../test/register.mjs', import.meta.url).href],
});
events.on('test:summary', summaries.record);
await pipeline(events, new spec(), process.stdout, { end: false });

const { errors, total, failed } = summaries.finish();
assertCurrentPlan(plan, tier);
if (errors.length) throw new Error(`${errors.length} discrepancies\n${errors.slice(0, 12).join('\n')}`);
if (failed) process.exitCode = 1;
console.error(`[test-plan] tier=${tier} files=${files.length} tests=${total.tests} passed=${total.passed} failed=${total.failed} skipped=${total.skipped} todo=${total.todo} cancelled=${total.cancelled} desktopEvidence=false`);
