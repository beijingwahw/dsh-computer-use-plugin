import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { journal } from '../src/journal.ts';
import { system } from '../src/system.ts';
import { buildAllTools } from '../src/tools/index.ts';
import {
  createExecutionRecoveryTool,
  createSelfDiagnoseTool,
  createVerifyJournalTool,
} from '../src/tools/observabilityTools.ts';
import type { DurableActionLifecycleEvent } from '../src/actionLifecycleJournal.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
const ID = `ALC-${'a'.repeat(32)}`;
let dir = '';
let journalPath = '';
let walPath = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-execution-recovery-tool-'));
  journalPath = path.join(dir, 'journal.jsonl');
  walPath = `${journalPath}.wal`;
  journal.reset();
  journal.configure(true, journalPath, 1000);
});

afterEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

function event(stage: DurableActionLifecycleEvent['stage'], at: number, overrides: Partial<DurableActionLifecycleEvent> = {}): DurableActionLifecycleEvent {
  const value: DurableActionLifecycleEvent = {
    v: 1,
    lifecycleId: ID,
    stage,
    at,
    phase: stage === 'intent' ? 'preparing' : stage === 'boundary' ? 'dispatched' : 'settled',
    dangerous: false,
    dryRun: false,
    actionKey: 'click_mouse',
    surface: 'host:0',
  };
  if (stage === 'boundary') Object.assign(value, { dispatched: true, boundaryCrossed: true });
  if (stage === 'settlement') Object.assign(value, { dispatched: true, boundaryCrossed: true, settlement: 'consumed' });
  return { ...value, ...overrides };
}

function appendStages(
  stages: Array<DurableActionLifecycleEvent['stage']>,
  dangerous = false,
  lifecycleId = ID,
  runId?: string,
): void {
  stages.forEach((stage, index) => {
    const result = journal.appendDurableActionLifecycle(event(stage, 1_700_000_000_000 + index, { dangerous, lifecycleId, ...(runId ? { runId } : {}) }));
    assert.equal(result.ok, true, `${stage} should be journaled`);
  });
}

async function runTool(tool: unknown, args: unknown = {}): Promise<any> {
  return JSON.parse(await (tool as { execute: (input: unknown) => Promise<string> }).execute(args));
}

test('execution_recovery is mounted only by the durable gate and does not require telemetry', () => {
  const off = buildAllTools(resolve({ enableTelemetry: false, actionSpineLifecycleDurable: false }));
  assert.equal(off.some(tool => tool.name === 'execution_recovery'), false);
  const on = buildAllTools(resolve({ enableTelemetry: false, actionSpineLifecycleDurable: true }));
  assert.equal(on.some(tool => tool.name === 'execution_recovery'), true);
});

test('execution_recovery returns structured interrupted guidance and never exposes paths or secrets', async () => {
  appendStages(['intent', 'boundary'], true);
  const before = readFileSync(walPath, 'utf8');
  const tool = createExecutionRecoveryTool(resolve({ actionSpineLifecycleDurable: true }));
  const result = await runTool(tool, { limit: 10, include_integrity_issues: true });
  assert.equal(result.status, 'DEGRADED');
  assert.equal(result.state_anchor.durable, true);
  assert.equal(result.state_anchor.counts.interrupted_post_boundary, 1);
  assert.equal(result.recoveries[0]?.classification, 'interrupted-post-boundary');
  assert.equal(result.recoveries[0]?.recommendedAction, 'human-review-required');
  assert.match(result.next_step, /human review/);
  assert.equal(JSON.stringify(result).includes(dir), false);
  assert.equal(JSON.stringify(result).includes('raw-secret-token'), false);
  assert.equal(readFileSync(walPath, 'utf8'), before, 'query is read-only');
});

test('execution_recovery reports missing WAL as FAILED instead of an empty healthy history', async () => {
  const tool = createExecutionRecoveryTool(resolve({ actionSpineLifecycleDurable: true }));
  const result = await runTool(tool);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'wal-missing');
  assert.equal(result.recoveries.length, 0);
  assert.equal(JSON.stringify(result).includes(dir), false);
});

test('execution_recovery supports surface/classification filters and bounded limits', async () => {
  appendStages(['intent', 'boundary']);
  appendStages(['intent', 'boundary', 'settlement'], false, `ALC-${'b'.repeat(32)}`);
  const tool = createExecutionRecoveryTool(resolve({ actionSpineLifecycleDurable: true }));
  const filtered = await runTool(tool, {
    surface: 'host:0',
    classification: 'interrupted-post-boundary',
    include_settled: true,
    limit: 1,
  });
  assert.equal(filtered.recoveries.length, 1);
  assert.equal(filtered.recoveries[0]?.classification, 'interrupted-post-boundary');
  assert.equal(filtered.state_anchor.truncated, false);
  const invalid = await runTool(tool, { surface: ' host:0' });
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.error, 'invalid-query');
});

test('execution_recovery filters by run_id and rejects malformed correlation before reading', async () => {
  appendStages(['intent', 'boundary'], false, `ALC-${'1'.repeat(32)}`, '1111111111111111');
  appendStages(['intent', 'boundary'], false, `ALC-${'2'.repeat(32)}`, '2222222222222222');
  const tool = createExecutionRecoveryTool(resolve({ actionSpineLifecycleDurable: true }));
  const filtered = await runTool(tool, { run_id: '2222222222222222' });
  assert.deepEqual(filtered.recoveries.map((item: any) => item.lifecycleId), [`ALC-${'2'.repeat(32)}`]);
  assert.equal(filtered.recoveries[0]?.runId, '2222222222222222');
  const invalid = await runTool(tool, { run_id: 'raw-pilot-token' });
  assert.equal(invalid.status, 'FAILED');
  assert.equal(invalid.error, 'invalid-query');
  assert.equal(JSON.stringify(filtered).includes('raw-pilot-token'), false);
});

test('verify_journal keeps default output parity and adds durable_wal only when enabled', async () => {
  appendStages(['intent', 'boundary', 'settlement']);
  const legacy = await runTool(createVerifyJournalTool());
  const disabled = await runTool(createVerifyJournalTool(resolve({ actionSpineLifecycleDurable: false })));
  assert.deepEqual(disabled, legacy);
  assert.equal(disabled.state_anchor.durable_wal, undefined);

  const enabled = await runTool(createVerifyJournalTool(resolve({ actionSpineLifecycleDurable: true })));
  assert.equal(enabled.status, 'SUCCESS');
  assert.equal(enabled.state_anchor.chain_integrity, 'INTACT');
  assert.equal(enabled.state_anchor.durable_wal.status, 'SUCCESS');
  assert.equal(enabled.state_anchor.durable_wal.counts.settled, 1);
});

test('verify_journal surfaces durable WAL failures without leaking raw error text', async () => {
  const result = await runTool(createVerifyJournalTool(resolve({ actionSpineLifecycleDurable: true })));
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.chain_integrity, 'INTACT');
  assert.equal(result.state_anchor.durable_wal.status, 'FAILED');
  assert.match(result.next_step, /execution_recovery/);
  assert.equal(JSON.stringify(result).includes(dir), false);
});

test('self_diagnose adds durable-action-lifecycle only when enabled and reports GREEN/AMBER', async t => {
  t.mock.method(system, 'captureScreen', async () => Buffer.from([0]));
  appendStages(['intent', 'boundary', 'settlement']);
  const disabled = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: false })));
  assert.equal(disabled.checks.some((check: any) => check.subsystem === 'durable-action-lifecycle'), false);

  const green = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: true })));
  const greenCheck = green.checks.find((check: any) => check.subsystem === 'durable-action-lifecycle');
  assert.equal(greenCheck?.status, 'GREEN');

  journal.reset();
  journal.configure(true, journalPath, 1000);
  assert.equal(journal.armDurableWal({ fsync: true, singleWriter: true }).ok, true);
  appendStages(['intent', 'boundary'], true, `ALC-${'c'.repeat(32)}`);
  const amber = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: true })));
  const amberCheck = amber.checks.find((check: any) => check.subsystem === 'durable-action-lifecycle');
  assert.equal(amberCheck?.status, 'AMBER');
  assert.match(amberCheck?.detail ?? '', /1 interrupted/);
});

test('self_diagnose reports RED when durable WAL history is missing', async t => {
  t.mock.method(system, 'captureScreen', async () => Buffer.from([0]));
  const result = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: true })));
  const check = result.checks.find((item: any) => item.subsystem === 'durable-action-lifecycle');
  assert.equal(check?.status, 'RED');
  assert.match(check?.detail ?? '', /wal-missing/);
});

test('execution_recovery query does not arm locks or mutate stale lock state', async () => {
  appendStages(['intent', 'boundary']);
  const lockDir = `${walPath}.write.lock`;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(lockDir);
  writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ v: 1, owner: 'f'.repeat(32), pid: 999_999, createdAt: 1, bootId: 'stale' }) + '\n');
  const before = readFileSync(path.join(lockDir, 'owner.json'), 'utf8');
  const result = await runTool(createExecutionRecoveryTool(resolve({ actionSpineLifecycleDurable: true })));
  assert.equal(result.status, 'DEGRADED');
  assert.equal(existsSync(lockDir), true);
  assert.equal(readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), before);
});
