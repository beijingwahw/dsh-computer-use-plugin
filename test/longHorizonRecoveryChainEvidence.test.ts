import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { linuxEvidence, windowsEvidence } from './lib/appEvidence.js';
import { sha } from './lib/evidenceDigest.js';
import { readLongHorizonRecoveryChainReport, validateLongHorizonRecoveryChainReport } from '../scripts/verify_long_horizon_recovery_chain_report.mjs';

const currentReport = () => readLongHorizonRecoveryChainReport(windowsEvidence.long);

test('long-horizon recovery chain evidence passes its machine gate', () => {
  const report = currentReport();
  assert.deepEqual(validateLongHorizonRecoveryChainReport(report), []);
  for (const scenario of [report.resume, report.cold, report.concurrent, report.browserCold]) {
    for (const phase of ['grounding', 'dispatch', 'verification']) {
      assert.ok(Number.isFinite(scenario.phaseLatency?.[phase]?.p50));
      assert.ok(Number.isFinite(scenario.phaseLatency?.[phase]?.p95));
    }
  }
});

test('browser form readiness retries only empty paint windows and rejects contradictory state', async () => {
  const { readyForm } = await import('../bench/longHorizonBrowser.mjs' as string) as any;
  const expected = { documentId: 'doc', item0: 'batch1' };
  let reads = 0;
  const browser = { observeForm: async () => {
    reads++;
    return reads === 1
      ? { values: {}, visibleFields: [], invalidFields: [] }
      : { values: expected, visibleFields: ['documentId', 'item0'], invalidFields: [] };
  } };
  assert.deepEqual(await readyForm(browser as any, 'doc', expected), {
    values: expected, visibleFields: ['documentId', 'item0'], invalidFields: [],
  });
  await assert.rejects(() => readyForm({ observeForm: async () => ({
    values: { documentId: 'other' }, visibleFields: ['documentId'], invalidFields: [],
  }) } as any, 'doc', expected), /wrong-document/);
  await assert.rejects(() => readyForm({ observeForm: async () => ({
    values: { documentId: 'doc', item0: 'tampered' }, visibleFields: ['documentId', 'item0'], invalidFields: [],
  }) } as any, 'doc', expected), /form-state-mismatch/);
});

function rejectionErrors(baseline: ReturnType<typeof currentReport>, mutate: (r: any) => void) {
  const { evidenceDigest, ...r } = structuredClone(baseline);
  mutate(r);
  const updated = sha(JSON.stringify(r));
  assert.notEqual(updated, evidenceDigest, String(mutate));
  const errors = validateLongHorizonRecoveryChainReport({ ...r, evidenceDigest: updated });
  assert.ok(errors.length > 0, String(mutate));
  assert.ok(!errors.some(error => error.includes('evidenceDigest')));
  return errors;
}

for (const [field, mutate] of [
  ['resume', (r: any) => { r.resume.complete = false; }],
  ['recoveryReadOnly', (r: any) => { r.resume.recoveryReadOnly = false; }],
  ['orderedActionKeys', (r: any) => { r.resume.orderedActionKeys.reverse(); }],
] as const) {
  test('long-horizon recovery rejects inconsistent ' + field, () => {
    const report = currentReport();
    assert.deepEqual(validateLongHorizonRecoveryChainReport(report), []);
    assert.ok(rejectionErrors(report, mutate).some(error => error.includes(field)));
  });
}

test('re-hashed malformed recovery results still fail independent semantic checks', () => {
  const baseline = currentReport();
  assert.deepEqual(validateLongHorizonRecoveryChainReport(baseline), [], 'mutations require an intact baseline');
  for (const mutate of [
    (r: any) => { r.controls[0].decision = 'settled'; },
    (r: any) => { r.cold.browserMethods.push('setChoice'); },
    (r: any) => { delete r.concurrent.browserMethods; },
    (r: any) => { r.controls[1].finalWalRows++; },
    (r: any) => { r.controls[2].firstMismatch = 24; },
    (r: any) => { r.controls[2].faultConfirmed = false; },
    (r: any) => { r.controls[2].verifiedPrefixes = 3; },
    (r: any) => { r.controls[0].replay.status = 204; r.controls[0].deduplicated = 1; },
    (r: any) => { r.controls[1].replay.samePayload = false; },
    (r: any) => { r.controls[2].replay.unchanged = false; },
    (r: any) => { r.resume.replay.revision--; },
    (r: any) => { r.resume.replay.attempt--; },
    (r: any) => { r.resume.replay.status = 409; },
    (r: any) => { r.resume.settlements[24] = 'unknown'; },
    (r: any) => { r.cold.settlements[25] = 'released'; },
    (r: any) => { r.concurrent.settlements[24] = 'consumed'; },
    (r: any) => { r.resume.deduplicated++; r.resume.attemptsBefore++; r.resume.attemptsAfter++; },
    (r: any) => { r.resume.attemptsAfter++; },
    (r: any) => { r.cold.bindingsVerified = false; },
    (r: any) => { delete r.cold.recordFence; },
    (r: any) => { delete r.concurrent.concurrent.afterWriterAcquired; },
    (r: any) => { r.concurrent.concurrent.sameWriterAfterEdit = false; },
    (r: any) => { r.browserCold.phaseSamples[1].index++; },
    (r: any) => { r.resume.phaseSamples.pop(); },
    (r: any) => { r.concurrent.phaseLatency.grounding.p95++; },
    (r: any) => { r.resume.orderedLifecycleIds[1] = r.resume.orderedLifecycleIds[2]; },
    (r: any) => { delete r.resume.latency.browserStartupMs; },
    (r: any) => { delete r.controls[0].latency.crashToDecisionMs; },
    (r: any) => { r.cold.latency.decisionThroughCleanupMs += 1; },
    (r: any) => { r.browserCold.latency.appRestartMs = r.browserCold.latency.crashToDecisionMs; },
    (r: any) => { r.controls[1].latency.appRestartMs = 0; },
    (r: any) => { r.concurrent.latency.decisionThroughCleanupMs = -1; },
    (r: any) => { r.resume.recoveryGatePassed = false; },
    (r: any) => { delete r.resume.writerRevalidated; },
    (r: any) => { r.planning.order.reverse(); },
    (r: any) => { r.planning.overrides = 0; },
    (r: any) => { r.planning.modelBacked = 0; },
    (r: any) => { r.cold.orderedActionKeys = r.resume.orderedActionKeys; },
    (r: any) => { delete r.cold.application; },
    (r: any) => { r.cold.application.restored--; },
    (r: any) => { r.cold.application.newPid = r.cold.application.previousPid; },
    (r: any) => { r.cold.application.samePort = false; },
    (r: any) => { r.cold.application.duplicateStatus = 409; },
    (r: any) => { r.cold.application.conflictStatus = 204; },
    (r: any) => { r.cold.secondCrash.pendingKey = 'operate:item23'; },
    (r: any) => { r.cold.secondCrash.walRows++; },
    (r: any) => { r.cold.staleLocks = 1; },
    (r: any) => { r.cold.orderedLifecycleIds[0] = r.resume.orderedLifecycleIds[0]; },
    (r: any) => { r.concurrent.concurrent.afterEvidenceRead = false; },
    (r: any) => { r.concurrent.concurrent.staleReplayStatus = 204; },
    (r: any) => { r.concurrent.concurrent.stalePageStatus = 200; },
    (r: any) => { delete r.concurrent.concurrent.stalePageEmpty; },
    (r: any) => { r.concurrent.concurrent.attemptsAfterAudit++; },
    (r: any) => { r.concurrent.writerRejected = false; },
    (r: any) => { r.browserCold.browserRestart.newPid = r.browserCold.browserRestart.previousPid; },
    (r: any) => { delete r.browserCold.browserRestart.newProfileDigest; },
    (r: any) => { r.concurrent.firstMismatch = 24; },
    (r: any) => { r.concurrent.decision = 'settled'; },
    (r: any) => { r.concurrent.walUnchanged = false; },
    (r: any) => { r.suiteMs -= r.cold.latency.totalMs; },
  ]) {
    rejectionErrors(baseline, mutate);
  }
});

test('six real suites across seven fault types have distinct controller lifecycles and consistent outcomes', () => {
  const lifecycles = new Set<string>();
  const runs = new Set<string>();
  const sources = new Set<string>();
  const builds = new Set<string>();
  for (const [platform, files] of [
    ['linux', linuxEvidence],
    ['win32', windowsEvidence],
  ] as const) {
    const previous = readFileSync(files.repeats, 'utf8').trim().split('\n');
    assert.equal(previous.length, 2);
    for (const data of [...previous, readFileSync(files.long, 'utf8')]) {
      const report = JSON.parse(data);
      assert.deepEqual(validateLongHorizonRecoveryChainReport(report), []);
      assert.equal(report.platform, platform);
      assert.ok(report.runId);
      runs.add(report.runId);
      sources.add(report.evidenceCodeSha256);
      builds.add(report.distManifestSha256);
      for (const item of [report.resume, ...report.controls, report.cold, report.concurrent, report.browserCold]) {
        for (const id of item.orderedLifecycleIds) {
          assert.equal(lifecycles.has(id), false);
          lifecycles.add(id);
        }
      }
    }
  }
  assert.equal(runs.size, 1);
  assert.equal(sources.size, 1);
  assert.equal(builds.size, 1);
  assert.equal(lifecycles.size, 6 * (3 * 26 + 4 * 25));
});

test('a lost final acknowledgement triggers a retry against the complete durable prefix', async () => {
  const { application } = await import(new URL('../bench/longHorizonBrowser.mjs', import.meta.url).href);
  const temp = mkdtempSync(join(tmpdir(), 'dsh-warm-replay-'));
  const documentId = 'localDocument';
  // Six steps distinguish final-boundary drift from early drift at step four.
  const rows = Array.from({ length: 6 }, (_, i) => ({ field: 'item' + i, value: 'batch' + i }));
  const lines = rows.map((row, i) => JSON.stringify({ documentId, ...row, revision: i + 1 }) + '\n');
  try {
    for (const fault of ['committed', 'missing', 'stale', 'drift']) {
      const records = join(temp, fault);
      const commits: number[] = [];
      const app = application({ documentId, rows, records }, fault,
        ({ revision }: { revision: number }) => commits.push(revision));
      const { server } = app;
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + server.address().port;
        const send = (revision: number) => fetch(origin + '/' + documentId + '/save', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...rows[revision - 1], revision }),
        });
        for (let i = 1; i < rows.length; i++) {
          assert.equal((await send(i)).status, 204);
          assert.equal(readFileSync(records, 'utf8'), lines.slice(0, i).join(''), fault);
        }
        await assert.rejects(async () => (await send(rows.length)).text());
        const expected = [...lines];
        if (fault === 'missing') expected.pop();
        if (fault === 'stale') expected[5] = expected[5]!.replace('"revision":6', '"revision":5');
        if (fault === 'drift') expected[2] = expected[2]!.replace('batch2', 'other');
        const saved = readFileSync(records);
        assert.equal(saved.toString('utf8'), expected.join(''));
        const valid = fault === 'committed';
        const status = valid ? 204 : 409;
        assert.equal((await send(rows.length)).status, status, fault);
        assert.deepEqual(await app.waitForReplay(), { attempt: 7, revision: 6, samePayload: true, status });
        assert.deepEqual(app.counts(), { attempts: 7, restored: 0, deduplicated: Number(valid), conflicts: Number(!valid) });
        assert.deepEqual(commits, [1, 2, 3, 4, 5, 6]);
        assert.deepEqual(readFileSync(records), saved);
      } finally {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('a cold application rejects torn, stale, duplicate and foreign receipts without modifying them', async () => {
  const { application } = await import(new URL('../bench/longHorizonBrowser.mjs', import.meta.url).href);
  const temp = mkdtempSync(join(tmpdir(), 'dsh-receipt-check-'));
  const records = join(temp, 'store');
  const rows = [{ field: 'a', value: 'one' }, { field: 'b', value: 'two' }];
  const documentId = 'thisDocument';
  const data = rows.map((row, i) => JSON.stringify({ documentId, ...row, revision: i + 1 }) + '\n');
  try {
    for (const raw of [data[0], data[0] + data[0], data.join('').slice(0, -1),
      data.join('').replace('two', 'other'), data.join('').replace(documentId, 'wrongDocument')]) {
      writeFileSync(records, raw);
      assert.throws(() => application({ documentId, rows, records }, 'restart'), /ledger/);
      assert.equal(readFileSync(records, 'utf8'), raw);
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('a restarted form refuses a stale, deleted or truncated backing document on the next GET', async t => {
  const { application } = await import(new URL('../bench/longHorizonBrowser.mjs', import.meta.url).href);
  const temp = mkdtempSync(join(tmpdir(), 'dsh-restored-read-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const records = join(temp, 'store');
  const documentId = 'privateForm';
  const rows = [{ field: 'item0', value: 'batch1' }];
  const raw = JSON.stringify({ documentId, ...rows[0], revision: 1 }) + '\n';
  writeFileSync(records, raw);
  const { server } = application({ documentId, rows, records }, 'restart');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const read = () => fetch('http://127.0.0.1:' + server.address().port + '/' + documentId + '/',
    { signal: AbortSignal.timeout(2000) });
  assert.match(await (await read()).text(), /value="batch1" selected/);
  for (const content of [raw.replace('batch1', 'batch2'), raw.slice(0, -1), null]) {
    if (content === null) rmSync(records);
    else writeFileSync(records, content);
    const response = await read();
    assert.equal(response.status, 409);
    assert.equal(await response.text(), '');
  }
});

test('reversing calibration outcomes changes the plan without inventing a new action', async () => {
  const { planInventory } = await import(new URL('../bench/longHorizonPlanner.mjs', import.meta.url).href);
  const items = Array.from({ length: 24 }, (_, i) => ({ field: 'item' + i, value: 'batch' + (i + 1) }));
  const samples = items.map(({ field }, i) => ({ field, ok: i % 6 !== 0 }));
  const a = planInventory(items, samples);
  const b = planInventory(items, samples.map(({ field, ok }) => ({ field, ok: !ok })));
  assert.deepEqual(a.receipt.order, currentReport().planning.order);
  assert.notDeepEqual(a.receipt.order, b.receipt.order);
  for (const result of [a, b]) {
    assert.deepEqual(new Set(result.rows), new Set(items));
    assert.equal(result.rows.at(-1), items.at(-1));
  }
  assert.throws(() => planInventory(items, [samples[1], ...samples.slice(1)]));
});
