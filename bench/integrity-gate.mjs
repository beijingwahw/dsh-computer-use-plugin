#!/usr/bin/env node
// Thin CLI for the pure Benchmark Integrity Gate core.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { auditBenchmarkIntegrity, renderIntegrityMarkdown } from './integrityGateCore.mjs';

const USAGE = '用法: node bench/integrity-gate.mjs <suite.json> <report.json> [--json <out.json>] [--md <out.md>]';

function parseArgs(argv) {
  const opts = { suite: null, report: null, json: null, md: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--json') opts.json = argv[++i] ?? null;
    else if (arg === '--md') opts.md = argv[++i] ?? null;
    else if (!opts.suite) opts.suite = arg;
    else if (!opts.report) opts.report = arg;
    else throw new Error(`未知参数: ${arg}`);
  }
  return opts;
}

async function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || !opts.suite || !opts.report) {
      console.log(USAGE);
      return opts.help ? 0 : 2;
    }
    const suite = JSON.parse(await readFile(opts.suite, 'utf8'));
    const report = JSON.parse(await readFile(opts.report, 'utf8'));
    const audit = auditBenchmarkIntegrity({ suite, report });
    const json = JSON.stringify(audit, null, 2) + '\n';
    const markdown = renderIntegrityMarkdown(audit) + '\n';
    if (opts.json) await writeFile(opts.json, json, 'utf8');
    if (opts.md) await writeFile(opts.md, markdown, 'utf8');
    process.stdout.write(opts.md && !opts.json ? markdown : json);
    return audit.ok ? 0 : 1;
  } catch (error) {
    console.error(`[integrity-gate] ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

const invoked = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (invoked && import.meta.url === invoked) {
  main().then(code => { process.exitCode = code; }, error => {
    console.error(`[integrity-gate] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  });
}
