#!/usr/bin/env node
// Compare two builds on the exact same immutable WAL, excluding fixture creation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { journal } from '../dist/journal.js';
import { createDurableActionLifecycleId, durableActionLifecycleRunId } from '../dist/actionLifecycleJournal.js';

const args = process.argv.slice(2);
const gate = args.includes('--gate');
const paths = args.filter(arg => arg !== '--gate');
if (paths.length !== 1 || args.length !== (gate ? 2 : 1) || paths[0].startsWith('-')) {
  throw new Error('Usage: node bench/probe-recovery-query-cost.mjs <trusted previous dist directory> [--gate]');
}
const roots = [resolve(paths[0]), fileURLToPath(new URL('../dist/', import.meta.url))];
const hashes = file => roots.map(root => createHash('sha256').update(readFileSync(join(root, file))).digest('hex'));
const versions = { journalSha256: hashes('journal.js') };
if (gate) {
  versions.gateSha256 = hashes('autonomy/recoveryGate.js');
  versions.recoverySha256 = hashes('actionLifecycleRecovery.js');
}
assert.ok(Object.values(versions).some(([a, b]) => a !== b), 'Specify a distinct baseline build');
const builds = await Promise.all(roots.map(async root => {
  const load = file => import(pathToFileURL(join(root, file)).href);
  if (!gate) return load('actionLifecycleRecovery.js');
  const { evaluateAutonomyRecoveryGate } = await load('autonomy/recoveryGate.js');
  const { journal } = await load('journal.js');
  return { evaluateAutonomyRecoveryGate, journal };
}));
const dir = mkdtempSync(join(tmpdir(), 'dsh-cost-'));
const results = [];
try {
  for (const count of [25, 256]) {
    const file = join(dir, 'journal-' + count);
    const wal = file + '.wal';
    const input = { token: 'AUTO-cost-probe', toolName: 'autonomy_resume', startedAt: Date.now() };
    const runId = durableActionLifecycleRunId(input.token);
    let pendingId;
    journal.reset();
    journal.configure(true, file, 2000);
    assert.equal(journal.armDurableWal({ fsync: true, singleWriter: true }).ok, true);
    for (let index = 0; index < count; index++) {
      const lifecycleId = createDurableActionLifecycleId();
      if (index === count - 1) pendingId = lifecycleId;
      for (const stage of ['intent', 'boundary', 'settlement']) {
        if (index === count - 1 && stage === 'settlement') break;
        const result = journal.appendDurableActionLifecycle({
          v: 1, lifecycleId, stage, at: Date.now(), dangerous: false, dryRun: false, surface: 'host:0',
          actionKey: 'operate:item' + index,
          ...(gate && { runId }),
          phase: { intent: 'preparing', boundary: 'dispatched', settlement: 'settled' }[stage],
          ...(stage !== 'intent' && { dispatched: true, boundaryCrossed: true }),
          ...(stage === 'settlement' && { settlement: 'consumed' }),
        });
        assert.ok(result.ok && !result.skipped);
      }
    }
    journal.reset();
    const bytes = readFileSync(wal);
    // Exercise the production resume path, including how each build chooses
    // the WAL and reads it. Injecting a query here would bypass that logic.
    const measure = builds.map(build => {
      if (!gate) return () => build.queryDurableActionLifecycleRecovery(wal);
      build.journal.configure(true, file, 2000);
      return () => build.evaluateAutonomyRecoveryGate(input);
    });
    const samples = [[], []];
    let reference;
    for (let round = -4; round < 30; round++) {
      for (const i of round % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const data = measure[i]();
        const elapsed = performance.now() - start;
        if (gate) {
          assert.equal(data.ok, true, data.reasonCode);
          assert.equal(data.runId, runId);
        } else {
          assert.equal(data.integrity_issues.length, 0);
          assert.equal(data.state_anchor.counts.total, count);
          assert.equal(data.state_anchor.counts.interrupted_post_boundary, 1);
        }
        assert.equal(data.recoveries.length, 1);
        assert.equal(data.recoveries[0].lifecycleId, pendingId);
        assert.equal(data.recoveries[0].classification, 'interrupted-post-boundary');
        if (gate) assert.equal(data.recoveries[0].runId, runId);
        reference ??= data.recoveries;
        assert.deepEqual(data.recoveries, reference);
        if (round >= 0) samples[i].push(Number(elapsed.toFixed(3)));
      }
    }
    assert.deepEqual(readFileSync(wal), bytes);
    const stats = ms => {
      const sorted = [...ms].sort((a, b) => a - b);
      return { ms, p50: sorted[14], p95: sorted[28] };
    };
    results.push({ lifecycles: count, bytes: bytes.length, previous: stats(samples[0]), current: stats(samples[1]) });
  }
  console.log(JSON.stringify({ platform: process.platform, node: process.version, ...versions,
    ...(gate && { toolName: 'autonomy_resume', pending: 1 }),
    order: 'AB/BA alternating, 4 warmup pairs and 30 measured pairs', results }, null, 2));
} finally {
  journal.reset();
  rmSync(dir, { force: true, recursive: true });
}
