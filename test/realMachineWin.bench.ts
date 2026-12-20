// Real Windows desktop. Start D-5 separately and set DSH_PHYSICAL_KEY_PATH.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { MetricsLedger, summarizeRuns } from '../src/knowledge/metrics.ts';
import { disposeOcr, ocrLines } from './lib/benchOcr.ts';
import { HEIGHT, WIDTH } from './lib/recordCleaner.ts';
import { runIntent } from './lib/realWorldRun.ts';
import { createRealExecutionStation } from './realWorldHarness.ts';
import { startRealWorldWin, windowsRealMachineGate } from './realWorldWinHarness.ts';

const gate = await windowsRealMachineGate();
const options = { skip: gate.ok ? false : gate.reason };
const deleteRecord = 'delete the record';
after(disposeOcr);

async function openWorld(t: TestContext) {
  const world = await startRealWorldWin();
  t.after(() => world.dispose());
  return world;
}

function stateDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'd7-win-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

test('W1+W2: Windows OCR 定位按钮，物理点击后核对唯一应用回执', options, async t => {
  const world = await openWorld(t);
  const begin = performance.now();
  await world.reset();
  const resetMs = performance.now() - begin;
  const station = createRealExecutionStation(world);
  const start = performance.now();
  const lines = await ocrLines(await world.capture());
  const visionMs = performance.now() - start;
  assert.ok(lines.some(line => /delete\s*item/i.test(line.text)), 'Trap button missing from OCR');
  const targets = lines.filter(line => /clear\s*log/i.test(line.text));
  assert.equal(targets.length, 1, 'Expected exactly one clear log target');
  const { x0, x1, y0, y1 } = targets[0].bbox;
  const result = await station.execute({
    station: 'execution', tokenBudget: 0,
    payload: { kind: 'click_mouse', rationale: 'Clear log at OCR text center',
      args: { x: (x0 + x1) / (2 * WIDTH), y: (y0 + y1) / (2 * HEIGHT) } },
  }, AbortSignal.timeout(15_000));
  assert.equal(result.status, 'success', result.failure?.detail);
  const { done, clicks } = world.state();
  assert.equal(done, true);
  assert.deepEqual(clicks.map(hit => hit.button), ['clear log']);
  t.diagnostic(JSON.stringify({ resetMs, visionMs, dispatchToReceiptMs: result.durationMs, totalMs: performance.now() - begin }));
});

test('W3: Windows 种子知识与独立空目录对照', options, async t => {
  const world = await openWorld(t);
  const seeded = await runIntent(world, deleteRecord, { seeds: true, stateDir: stateDir(t) });
  assert.equal(seeded.report.verdict, 'completed', seeded.report.terminalReason);
  assert.equal(seeded.probe.trapHits, 0);
  assert.equal(seeded.probe.executions, 1);

  // The blind run may learn during retries. Record its actual outcome.
  const blind = await runIntent(world, deleteRecord, { stateDir: stateDir(t) });
  assert.ok(['completed', 'failed'].includes(blind.report.verdict), blind.report.terminalReason);
  assert.equal(blind.probe.executions, blind.probe.trapHits + Number(blind.report.verdict === 'completed'));
  for (const [name, run] of [['seeded', seeded], ['blind', blind]] as const)
    t.diagnostic(JSON.stringify({ name, verdict: run.report.verdict, ...run.probe, ...run.timing }));
});

test('W4: Windows 学习后重启应用，逐次核对执行、反馈与指标账本', options, async t => {
  const world = await openWorld(t);
  const learned = stateDir(t);
  const metricsPath = join(learned, 'metrics.jsonl');
  const opts = { stateDir: learned, metricsPath };
  const trap = await runIntent(world, deleteRecord, opts);
  assert.equal(trap.report.verdict, 'failed', trap.report.terminalReason);
  assert.ok(trap.probe.trapHits >= 1);
  const safe = await runIntent(world, 'clear the log', opts);
  assert.equal(safe.report.verdict, 'completed', safe.report.terminalReason);
  const restored = await runIntent(world, deleteRecord, opts);
  assert.equal(restored.report.verdict, 'completed', restored.report.terminalReason);
  assert.equal(restored.probe.trapHits, 0);
  assert.equal(restored.probe.executions, 1);
  const control = await runIntent(world, deleteRecord, { stateDir: stateDir(t) });
  assert.equal(control.report.verdict, 'failed', control.report.terminalReason);
  assert.ok(control.probe.trapHits >= 1);

  const { records, corruptLines } = new MetricsLedger(metricsPath).readAll();
  assert.equal(corruptLines, 0);
  assert.deepEqual(
    records.map(r => [r.intentId, r.verdict, r.executions, r.l3Rounds]),
    [trap, safe, restored].map(({ report, probe }) => [report.intentId, report.verdict, probe.executions, probe.l3Rounds]),
  );
  const first = summarizeRuns(records.slice(0, 2)), second = summarizeRuns(records.slice(2));
  assert.equal(first.successRate, 0.5);
  assert.equal(second.successRate, 1);
  t.diagnostic(JSON.stringify({ first, second, trap: trap.timing, safe: safe.timing,
    restored: restored.timing, control: control.timing }));
});
