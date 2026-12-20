import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import * as backend from '../src/physicalBackend.ts';
import { buildAllTools } from '../src/tools/index.ts';
import { replayOneTraced, replayStepExecuted, createReplayActionsTool } from '../src/tools/replayActions.ts';
import { journal } from '../src/journal.ts';
import { ACTION_TOOLS } from '../src/journal.ts';
import { SCORE_TOOL_SETS } from '../src/processScore.ts';
import { REPLAYABLE } from '../src/skillLibrary.signatures.ts';
import { validateActionChainInput } from '../src/sandbox/actionSchema.ts';
import { physicalBackendHostExecutor, physicalBackendReplayExecutor } from '../src/sandbox/apply.ts';
import { SandboxEngineImpl } from '../src/sandbox/engine.ts';
import { MuscleMemoryStore } from '../src/sandbox/memory.ts';
import { makeScore } from '../src/doctorEvents.ts';
import type { HostExecutor, RehearsalOutcome, SandboxAction } from '../src/sandbox/types.ts';
import { focusTracker } from '../src/focusTracker.ts';

const CFG = {
  enableApprovalGate: false, enableRiskGate: false, dangerPatterns: '', riskPatterns: '',
  hotkeyBlacklist: 'alt+f4', maxTextLength: 1000, focusMaxAgeMs: 30_000,
  verifyActions: false, allowUnverifiedDangerous: false, dryRun: false,
  adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15, enableOcr: false, enableActionDynamics: false,
  intentVerify: false, typeFocusGuard: false, physicsRules: '',
  enableElementIdMode: false, enableJournal: false, replayMaxSteps: 20,
} as unknown as Config;

type Exec = (a: unknown) => Promise<string>;
function execute(tool: unknown): Exec {
  return (tool as unknown as { execute: Exec }).execute;
}
async function run(tool: unknown, args: unknown): Promise<any> {
  try {
    return JSON.parse(await execute(tool)(args));
  } catch (error: any) {
    if (error?.code !== 'INVALID_ARGS') throw error;
    return { status: 'FAILED', code: error.code, violations: error.violations };
  }
}
function named(tools: ReturnType<typeof buildAllTools>, name: string): unknown {
  const tool = tools.find(candidate => candidate.name === name);
  assert.ok(tool, `${name} must be registered`);
  return tool;
}
function required(tools: ReturnType<typeof buildAllTools>, name: string): string[] {
  return (named(tools, name) as any).parameters.required ?? [];
}

const originalForceLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;
beforeEach(() => { delete process.env.DSH_FORCE_LEGACY_SYSTEM; journal.reset(); focusTracker.clear(); });
afterEach(() => {
  backend._setAdapterForTests(null);
  focusTracker.clear();
  if (originalForceLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = originalForceLegacy;
});

test('OSWorld input-hold tools are registered and audit-classified', () => {
  const tools = buildAllTools(CFG);
  const names = tools.map(tool => tool.name);
  for (const name of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit']) {
    assert.equal(names.filter(candidate => candidate === name).length, 1, `${name} must be registered exactly once`);
  }
});

test('OSWorld public hold schemas bound key, button, lease id, reason, and TTL', () => {
  const tools = buildAllTools(CFG);
  const properties = (name: string): Record<string, any> =>
    (named(tools, name) as any).parameters.properties;
  const key = properties('hold_key').key;
  assert.ok(required(tools, 'hold_key').includes('key'));
  assert.equal(key.type, 'string');
  assert.match(key.description, /1.{0,20}64/);
  const mouse = properties('hold_mouse');
  assert.equal(mouse.button.enum.join(','), 'left,right,middle');
  assert.equal(mouse.ttl_ms.type, 'integer');
  assert.match(mouse.ttl_ms.description, /1–120000/);
  const release = properties('release_hold').hold_id;
  assert.ok(required(tools, 'release_hold').includes('hold_id'));
  assert.equal(release.type, 'string');
  assert.match(release.description, /128/);
  assert.match(properties('release_all_holds').reason.description, /64/);
  assert.deepEqual(properties('input_holds'), {});
  assert.deepEqual(properties('input_hold_audit'), {});
});

test('OSWorld public hold tools preserve service lease identities and expose active/audit state', async () => {
  const calls: Array<{ method: string; args: unknown }> = [];
  const held = {
    hold_id: 'opaque-lease', kind: 'key', target: 'alt', ttl_ms: 1234, held: true, dry_run: false,
  } as const;
  const values = {
    holdKey: held,
    holdMouse: { ...held, hold_id: 'mouse-lease', kind: 'mouse', target: 'right', ttl_ms: 4321 },
    releaseHold: { hold_id: 'opaque-lease', released: true, reason: 'explicit' },
    releaseAllHolds: { released: 2, hold_ids: ['mouse-lease', 'opaque-lease'], reason: 'workflow-complete' },
    getInputHolds: [{ hold_id: 'opaque-lease', kind: 'key', target: 'alt', ttl_ms: 1234, remaining_ms: 1000 }],
    getInputHoldAudit: [{ audit_seq: 1, event: 'hold_acquired', hold_id: 'opaque-lease', kind: 'key', target: 'alt', ttl_ms: 1234 }],
  } as const;
  const adapter = {
    async holdKey(args: unknown) { calls.push({ method: 'holdKey', args }); return { ok: true, value: values.holdKey }; },
    async holdMouse(args: unknown) { calls.push({ method: 'holdMouse', args }); return { ok: true, value: values.holdMouse }; },
    async releaseHold(args: unknown) { calls.push({ method: 'releaseHold', args }); return { ok: true, value: values.releaseHold }; },
    async releaseAllHolds(args: unknown) { calls.push({ method: 'releaseAllHolds', args }); return { ok: true, value: values.releaseAllHolds }; },
    async getInputHolds() { calls.push({ method: 'getInputHolds', args: undefined }); return { ok: true, value: values.getInputHolds }; },
    async getInputHoldAudit() { calls.push({ method: 'getInputHoldAudit', args: undefined }); return { ok: true, value: values.getInputHoldAudit }; },
  };
  backend._setAdapterForTests(adapter as never);
  const tools = buildAllTools(CFG);

  const key = await run(named(tools, 'hold_key'), { key: 'alt', ttl_ms: 1234 });
  assert.equal(key.status, 'SUCCESS');
  assert.equal(key.state_anchor.hold_id, 'opaque-lease');
  assert.deepEqual(calls[0], { method: 'holdKey', args: { key: 'alt', ttlMs: 1234, dryRun: false } });
  const mouse = await run(named(tools, 'hold_mouse'), { button: 'right', ttl_ms: 4321 });
  assert.equal(mouse.state_anchor.hold_id, 'mouse-lease');
  const released = await run(named(tools, 'release_hold'), { hold_id: 'opaque-lease' });
  assert.deepEqual(released.state_anchor, values.releaseHold);
  const all = await run(named(tools, 'release_all_holds'), { reason: 'workflow-complete' });
  assert.deepEqual(all.state_anchor.hold_ids, ['mouse-lease', 'opaque-lease']);
  const active = await run(named(tools, 'input_holds'), {});
  assert.deepEqual(active.state_anchor.holds, values.getInputHolds);
  const audit = await run(named(tools, 'input_hold_audit'), {});
  assert.deepEqual(audit.state_anchor.audit, values.getInputHoldAudit);
  assert.deepEqual(calls.map(call => call.method), [
    'holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds', 'getInputHolds', 'getInputHoldAudit',
  ]);
});

test('OSWorld public hold tools reject invalid and explicit-surface calls before backend dispatch', async () => {
  let calls = 0;
  backend._setAdapterForTests({
    async holdKey() { calls++; throw new Error('must not dispatch'); },
    async holdMouse() { calls++; throw new Error('must not dispatch'); },
    async releaseHold() { calls++; throw new Error('must not dispatch'); },
    async releaseAllHolds() { calls++; throw new Error('must not dispatch'); },
  } as never);
  const tools = buildAllTools(CFG);
  for (const [name, args] of [
    ['hold_key', { key: '', ttl_ms: 1000 }],
    ['hold_key', { key: 'alt', ttl_ms: 0 }],
    ['hold_key', { key: 'alt', ttl_ms: 120001 }],
    ['hold_key', { key: 'alt', ttl_ms: 1.5 }],
    ['hold_key', { key: 'alt', surface: 'host:0' }],
    ['hold_mouse', { button: 'back' }],
    ['release_hold', { hold_id: '' }],
    ['release_all_holds', { reason: '' }],
  ] as const) {
    const result = await run(named(tools, name), args);
    assert.equal(result.status, 'FAILED', `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(calls, 0);
});

test('OSWorld public dry-run hold creates no physical lease', async () => {
  let calls = 0;
  backend._setAdapterForTests({
    async holdKey() { calls++; throw new Error('must not dispatch'); },
    async holdMouse() { calls++; throw new Error('must not dispatch'); },
    async releaseHold() { calls++; throw new Error('must not dispatch'); },
    async releaseAllHolds() { calls++; throw new Error('must not dispatch'); },
  } as never);
  const tools = buildAllTools({ ...CFG, dryRun: true } as Config);
  const key = await run(named(tools, 'hold_key'), { key: 'alt' });
  const mouse = await run(named(tools, 'hold_mouse'), { button: 'left' });
  const released = await run(named(tools, 'release_hold'), { hold_id: 'opaque-lease' });
  const all = await run(named(tools, 'release_all_holds'), {});
  assert.equal(key.state_anchor.held, false);
  assert.equal(key.state_anchor.hold_id, null);
  assert.equal(mouse.state_anchor.held, false);
  assert.equal(released.state_anchor.released, false);
  assert.equal(released.state_anchor.reason, 'dry_run');
  assert.equal(all.state_anchor.released, 0);
  assert.deepEqual(all.state_anchor.hold_ids, []);
  assert.equal(calls, 0);
});

function heldAltAdapter(dispatches: unknown[][]): unknown {
  return {
    async getInputHolds() {
      return { ok: true, value: [{ hold_id: 'lease', kind: 'key', target: 'alt', ttl_ms: 30_000, remaining_ms: 20_000 }] };
    },
    async pressHotkey(args: unknown) {
      dispatches.push([args]);
      return { ok: true, value: { keys: ['f4'] } };
    },
  };
}

test('OSWorld held Alt reaches the public hotkey approval gate before dispatch', async () => {
  const dispatches: unknown[][] = [];
  backend._setAdapterForTests(heldAltAdapter(dispatches) as never);
  const result = await run(named(buildAllTools(CFG), 'press_hotkey'), { keys: ['f4'] });
  assert.equal(result.status, 'ACTION_REQUIRED');
  assert.equal(result.state_anchor.reason, 'blacklisted-hotkey');
  assert.deepEqual(result.state_anchor.keys, ['f4', 'alt']);
  assert.equal(dispatches.length, 0);
});

test('OSWorld held Alt reaches replay hotkey safety and bound-target decisions before dispatch', async () => {
  const dispatches: unknown[][] = [];
  backend._setAdapterForTests(heldAltAdapter(dispatches) as never);
  const result = await replayOneTraced({ tool: 'press_hotkey', args: { keys: ['f4'] } }, CFG);
  assert.match(result.line, /safety-gate-blocked/);
  assert.match(result.line, /blacklisted-hotkey/);
  assert.equal(dispatches.length, 0);
});

function hotkeyHoldRaceAdapter(dispatches: unknown[][]): unknown {
  let reads = 0;
  return {
    async getInputHolds() {
      reads++;
      return {
        ok: true,
        value: reads === 1 ? [] : [
          { hold_id: 'late-ctrl', kind: 'key', target: 'ctrl', ttl_ms: 30_000, remaining_ms: 20_000 },
        ],
      };
    },
    async pressHotkey(args: unknown) {
      dispatches.push([args]);
      return { ok: true, value: { keys: ['v'] } };
    },
  };
}

test('OSWorld live hotkey rechecks holds acquired after the initial safety gate', async () => {
  const dispatches: unknown[][] = [];
  backend._setAdapterForTests(hotkeyHoldRaceAdapter(dispatches) as never);
  focusTracker.set(0.5, 0.5, true);
  const result = await run(named(buildAllTools({ ...CFG, enableRiskGate: true } as Config), 'press_hotkey'), { keys: ['v'] });
  assert.equal(result.status, 'ACTION_REQUIRED');
  assert.equal(result.state_anchor.reason, 'sensitive-input');
  assert.equal(dispatches.length, 0, 'a late Ctrl hold must prevent the paste dispatch');
});

test('OSWorld live hotkey binds the final effective-key snapshot into ordinary dispatch', async () => {
  const dispatches: unknown[][] = [];
  backend._setAdapterForTests({
    async getInputHolds() { return { ok: true, value: [] }; },
    async pressHotkey(args: unknown) {
      dispatches.push([args]);
      return { ok: true, value: { keys: ['f4'] } };
    },
  } as never);
  const result = await run(named(buildAllTools(CFG), 'press_hotkey'), { keys: ['f4'] });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(dispatches.length, 1);
  const dispatched = dispatches[0]?.[0] as {
    keys: string[]; dryRun: boolean; surface?: string;
    signal?: AbortSignal; expectedEffectiveKeys?: string[];
  };
  assert.deepEqual(dispatched.keys, ['f4']);
  assert.equal(dispatched.dryRun, false);
  assert.equal(dispatched.surface, undefined);
  assert.ok(dispatched.signal instanceof AbortSignal);
  assert.deepEqual(dispatched.expectedEffectiveKeys, ['f4']);
});

test('OSWorld replay hotkey rechecks holds acquired after the initial safety gate', async () => {
  const dispatches: unknown[][] = [];
  backend._setAdapterForTests(hotkeyHoldRaceAdapter(dispatches) as never);
  focusTracker.set(0.5, 0.5, true);
  const result = await replayOneTraced({ tool: 'press_hotkey', args: { keys: ['v'] } }, { ...CFG, enableRiskGate: true } as Config);
  assert.match(result.line, /safety-gate-blocked/);
  assert.match(result.line, /sensitive-input/);
  assert.equal(dispatches.length, 0, 'a late Ctrl hold must prevent the paste dispatch');
});

test('OSWorld hold writes and observations stay synchronized across replay, journal, skills, and scoring', () => {
  for (const name of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds']) {
    assert.ok(ACTION_TOOLS.includes(name), `${name} must be journaled`);
    assert.ok(REPLAYABLE.has(name), `${name} must be skill-replayable`);
    assert.ok(SCORE_TOOL_SETS.scored.has(name), `${name} must be process-scored`);
  }
  for (const name of ['input_holds', 'input_hold_audit']) {
    assert.equal(ACTION_TOOLS.includes(name), false);
    assert.equal(REPLAYABLE.has(name), false);
    assert.equal(SCORE_TOOL_SETS.scored.has(name), false);
  }
});

test('OSWorld replay dispatches all six input-hold faces without losing service identities', async () => {
  const calls: string[] = [];
  const lease = { hold_id: 'replay-lease', kind: 'key', target: 'alt', ttl_ms: 1000, held: true, dry_run: false };
  backend._setAdapterForTests({
    async holdKey(args: unknown) { calls.push('holdKey'); return { ok: true, value: { ...lease, ...(args as Record<string, unknown>) } }; },
    async holdMouse(args: unknown) { calls.push('holdMouse'); return { ok: true, value: { ...lease, hold_id: 'mouse-lease', kind: 'mouse', ...(args as Record<string, unknown>) } }; },
    async releaseHold(args: unknown) { calls.push('releaseHold'); return { ok: true, value: { hold_id: (args as any).holdId, released: true, reason: 'explicit' } }; },
    async releaseAllHolds() { calls.push('releaseAllHolds'); return { ok: true, value: { released: 2, hold_ids: ['mouse-lease', 'replay-lease'], reason: 'done' } }; },
    async getInputHolds() { calls.push('input_holds'); return { ok: true, value: [lease] }; },
    async getInputHoldAudit() { calls.push('input_hold_audit'); return { ok: true, value: [{ event: 'hold_acquired', hold_id: 'replay-lease' }] }; },
  } as never);
  const steps = [
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } },
    { tool: 'hold_mouse', args: { button: 'right', ttl_ms: 1000 } },
    { tool: 'release_hold', args: { hold_id: 'replay-lease' } },
    { tool: 'release_all_holds', args: { reason: 'done' } },
    { tool: 'input_holds', args: {} },
    { tool: 'input_hold_audit', args: {} },
  ];
  const lines: string[] = [];
  for (const step of steps) {
    const result = await replayOneTraced(step, CFG);
    assert.doesNotMatch(result.line, /FAILED|SKIPPED/, JSON.stringify(result));
    lines.push(result.line);
  }
  assert.match(lines[0], /replay-lease/);
  assert.match(lines[1], /mouse-lease/);
  assert.match(lines[2], /"released":true/);
  assert.match(lines[3], /"released":2/);
  assert.match(lines[4], /OBSERVED:/);
  assert.match(lines[5], /OBSERVED:/);
  assert.equal(replayStepExecuted(lines[0]), true);
  assert.equal(replayStepExecuted(lines[4]), null);
  assert.deepEqual(calls, ['holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds', 'input_holds', 'input_hold_audit']);
});

test('OSWorld replay rejects malformed input-hold steps and configuration dry-run before backend dispatch', async () => {
  let calls = 0;
  backend._setAdapterForTests({
    async holdKey() { calls++; throw new Error('must not dispatch'); },
    async holdMouse() { calls++; throw new Error('must not dispatch'); },
    async releaseHold() { calls++; throw new Error('must not dispatch'); },
    async releaseAllHolds() { calls++; throw new Error('must not dispatch'); },
    async getInputHolds() { calls++; throw new Error('must not dispatch'); },
    async getInputHoldAudit() { calls++; throw new Error('must not dispatch'); },
  } as never);
  for (const step of [
    { tool: 'hold_key', args: { key: '', ttl_ms: 1000 } },
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 0 } },
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1.5 } },
    { tool: 'hold_key', args: { key: 'alt', surface: 'host:0' } },
    { tool: 'hold_mouse', args: { button: 'back' } },
    { tool: 'release_hold', args: { hold_id: '' } },
    { tool: 'release_all_holds', args: { reason: '' } },
    { tool: 'input_holds', args: { surface: 'host:0' } },
    { tool: 'input_hold_audit', args: { extra: true } },
  ]) {
    const result = await replayOneTraced(step, CFG);
    assert.match(result.line, /^FAILED:/, JSON.stringify(step));
  }
  for (const step of [
    { tool: 'hold_key', args: { key: 'alt' } },
    { tool: 'hold_mouse', args: { button: 'left' } },
    { tool: 'release_hold', args: { hold_id: 'lease' } },
    { tool: 'release_all_holds', args: {} },
  ]) {
    const result = await replayOneTraced(step, { ...CFG, dryRun: true });
    assert.doesNotMatch(result.line, /FAILED/, JSON.stringify(result));
  }
  assert.equal(calls, 0);
});

test('OSWorld macro replay pre-scans planned holds before any physical dispatch', async () => {
  const calls: string[] = [];
  backend._setAdapterForTests({
    async getInputHolds() { calls.push('getInputHolds'); return { ok: true, value: [] }; },
    async holdKey() { calls.push('holdKey'); return { ok: true, value: { hold_id: 'new-lease', kind: 'key', target: 'alt', ttl_ms: 1000, held: true, dry_run: false } }; },
    async pressHotkey() { calls.push('pressHotkey'); return { ok: true, value: { keys: ['f4'] } }; },
  } as never);
  journal.append({ ts: 1, tool: 'hold_key', args: { key: 'alt', ttl_ms: 1000 }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'press_hotkey', args: { keys: ['f4'] }, status: 'SUCCESS' });
  const result = await run(createReplayActionsTool({ ...CFG, enableJournal: true }), { confirm: true });
  assert.equal(result.status, 'FAILED');
  assert.match(result.state_anchor.error, /blacklisted-hotkey|safety gate/i);
  assert.deepEqual(calls, ['getInputHolds']);
});

test('OSWorld macro replay fails closed when active hold state is unavailable', async () => {
  const calls: string[] = [];
  backend._setAdapterForTests({
    async getInputHolds() { calls.push('getInputHolds'); throw new Error('hold state offline'); },
    async holdKey() { calls.push('holdKey'); throw new Error('must not dispatch'); },
    async pressHotkey() { calls.push('pressHotkey'); throw new Error('must not dispatch'); },
  } as never);
  journal.append({ ts: 1, tool: 'hold_key', args: { key: 'alt' }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'press_hotkey', args: { keys: ['f4'] }, status: 'SUCCESS' });
  const result = await run(createReplayActionsTool({ ...CFG, enableJournal: true }), { confirm: true });
  assert.equal(result.status, 'FAILED');
  assert.match(result.state_anchor.error, /hold state offline|active input holds/i);
  assert.deepEqual(calls, ['getInputHolds']);
});

test('OSWorld macro replay reclaims only leases created before a later failure', async () => {
  const calls: string[] = [];
  backend._setAdapterForTests({
    async holdKey() { calls.push('holdKey'); return { ok: true, value: { hold_id: 'new-lease', kind: 'key', target: 'ctrl', ttl_ms: 120000, held: true, dry_run: false } }; },
    async releaseHold(args: unknown) {
      const id = (args as any).holdId;
      calls.push(`releaseHold:${id}`);
      return { ok: true, value: { hold_id: id, released: id === 'new-lease', reason: id === 'new-lease' ? 'explicit' : 'not_found' } };
    },
  } as never);
  journal.append({ ts: 1, tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 120000 }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'release_hold', args: { hold_id: 'old-run-lease' }, status: 'SUCCESS' });
  const result = await run(createReplayActionsTool({ ...CFG, enableJournal: true }), { confirm: true });
  assert.equal(result.status, 'PARTIAL_FAILURE');
  assert.deepEqual(calls, ['holdKey', 'releaseHold:old-run-lease', 'releaseHold:new-lease']);
});

test('OSWorld sandbox schema accepts bounded holds and rejects malformed or explicit-surface leases', () => {
  const valid = validateActionChainInput([
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } },
    { kind: 'hold_mouse', args: { button: 'middle', ttl_ms: 1000 } },
    { kind: 'release_hold', args: { hold_id: 'lease' } },
    { kind: 'release_all_holds', args: { reason: 'done' } },
    { kind: 'input_holds', args: {} },
    { kind: 'input_hold_audit', args: {} },
  ]);
  assert.equal(valid.ok, true, valid.ok ? '' : valid.reason);
  for (const action of [
    { kind: 'hold_key', args: { key: '', ttl_ms: 1000 } },
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 0 } },
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1.5 } },
    { kind: 'hold_key', args: { key: 'alt', surface: 'host:0' } },
    { kind: 'hold_mouse', args: { button: 'back' } },
    { kind: 'release_hold', args: { hold_id: '' } },
    { kind: 'release_all_holds', args: { reason: '' } },
    { kind: 'input_holds', args: { extra: true } },
    { kind: 'input_hold_audit', args: { surface: 'host:0' } },
  ]) {
    const verdict = validateActionChainInput([action]);
    assert.equal(verdict.ok, false, JSON.stringify(action));
  }
});

function holdExecutorFixture(verify: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const dispatches: string[] = [];
  const active = new Map<string, { hold_id: string; kind: 'key' | 'mouse'; target: string }>();
  let sequence = 0;
  const S = {
    async scroll() {},
    async getInputHolds() { calls.push('getInputHolds'); return [...active.values()]; },
    async getInputHoldAudit() { calls.push('input_hold_audit'); return []; },
    async holdKey(key: string, ttl_ms = 30_000) {
      dispatches.push('hold_key'); calls.push('holdKey');
      const hold_id = `key-lease-${++sequence}`;
      active.set(hold_id, { hold_id, kind: 'key', target: key });
      return { hold_id, kind: 'key', target: key, ttl_ms, held: true };
    },
    async holdMouse(button: string, ttl_ms = 30_000) {
      dispatches.push('hold_mouse'); calls.push('holdMouse');
      const hold_id = `mouse-lease-${++sequence}`;
      active.set(hold_id, { hold_id, kind: 'mouse', target: button });
      return { hold_id, kind: 'mouse', target: button, ttl_ms, held: true };
    },
    async releaseHold(hold_id: string) {
      dispatches.push('release_hold'); calls.push(`releaseHold:${hold_id}`);
      const released = active.delete(hold_id);
      return { hold_id, released, reason: released ? 'explicit' : 'not_found' };
    },
    async releaseAllHolds(reason = 'explicit') {
      dispatches.push('release_all_holds'); calls.push('releaseAllHolds');
      const hold_ids = [...active.keys()]; active.clear();
      return { released: hold_ids.length, hold_ids, reason };
    },
    async effectiveHotkeyKeys(keys: string[]) {
      return [...new Set([...keys, ...[...active.values()].filter(h => h.kind === 'key').map(h => h.target)])];
    },
    async pressHotkey(keys: string[], _surface?: string, guard?: (effective: string[]) => void | Promise<void>) {
      calls.push('pressHotkey');
      const effective = await this.effectiveHotkeyKeys(keys);
      await guard?.(effective);
      dispatches.push('press_hotkey');
      return { keys };
    },
  };
  const executor = physicalBackendHostExecutor(
    { system: S, isHotkeyBlacklistError: () => false } as never,
    { appendMarker() {} },
    { captureBeforeProbe: async () => null, hotkeyBlacklistCsv: 'alt+f4', ...verify },
  );
  return { executor, calls, dispatches, active, system: S };
}

function replayEngine(executor: HostExecutor, steps: SandboxAction[], hotkeyBlacklistCsv = 'alt+f4') {
  const engine = new SandboxEngineImpl(null, new MuscleMemoryStore());
  engine.configure({ hotkeyBlacklistCsv });
  engine.wireHostExecutor(executor);
  const outcome: RehearsalOutcome = {
    chainId: 'chain-input-holds', snapshotId: 'snapshot-input-holds', verdict: 'passed',
    steps: steps.map((action, index) => ({ index, action, effectDetected: true, expectationMet: null, latencyMs: 1 })),
    failedAtIndex: null, score: makeScore(50)!, verificationLayers: [], totalLatencyMs: 1,
    chainTip: 'tip-input-holds', reportPath: 'in-memory', createdAt: 1,
  };
  const consolidated = engine.consolidate(outcome, 'approved');
  assert.ok(consolidated.ok && consolidated.value);
  const entryId = consolidated.value.id;
  const confirmToken = (engine.requestReplayToken as (id: string) => string)(entryId);
  return { engine, entryId, confirmToken };
}

test('OSWorld sandbox object executor preserves all six hold faces and lease identities', async () => {
  const { executor, calls } = holdExecutorFixture();
  const key = await executor.executeAction({ kind: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } });
  assert.equal(key.ok, true);
  assert.equal(key.createdHoldId, 'key-lease-1');
  assert.match(key.note, /"hold_id":"key-lease-1"/);
  const mouse = await executor.executeAction({ kind: 'hold_mouse', args: { button: 'right', ttl_ms: 1000 } });
  assert.equal(mouse.ok, true);
  assert.equal(mouse.createdHoldId, 'mouse-lease-2');
  assert.match(mouse.note, /"hold_id":"mouse-lease-2"/);
  const released = await executor.executeAction({ kind: 'release_hold', args: { hold_id: 'key-lease-1' } });
  assert.equal(released.ok, true);
  assert.match(released.note, /"released":true/);
  const all = await executor.executeAction({ kind: 'release_all_holds', args: { reason: 'done' } });
  assert.equal(all.ok, true);
  assert.match(all.note, /"released":1/);
  assert.match((await executor.executeAction({ kind: 'input_holds', args: {} })).note, /^OBSERVED: input_holds/);
  assert.match((await executor.executeAction({ kind: 'input_hold_audit', args: {} })).note, /^OBSERVED: input_hold_audit/);
  assert.deepEqual(calls, ['holdKey', 'holdMouse', 'releaseHold:key-lease-1', 'releaseAllHolds', 'getInputHolds', 'input_hold_audit']);
  assert.equal(await executor.verifyChainEffect!({ steps: [{ kind: 'hold_key', args: { key: 'alt' } }] }), null);
});

test('OSWorld sandbox object executor rejects malformed holds and stale releases without false success', async () => {
  const { executor, dispatches } = holdExecutorFixture();
  for (const action of [
    { kind: 'hold_key', args: { key: '', ttl_ms: 1000 } },
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 0 } },
    { kind: 'hold_key', args: { key: 'alt', surface: 'host:0' } },
    { kind: 'hold_mouse', args: { button: 'back' } },
    { kind: 'release_hold', args: { hold_id: '' } },
    { kind: 'release_all_holds', args: { reason: '' } },
    { kind: 'input_holds', args: { extra: true } },
  ]) {
    const result = await executor.executeAction(action as SandboxAction);
    assert.equal(result.ok, false, JSON.stringify(action));
  }
  assert.deepEqual(dispatches, []);
  const stale = await executor.executeAction({ kind: 'release_hold', args: { hold_id: 'old-run-lease' } });
  assert.equal(stale.ok, false);
  assert.match(stale.note, /"released":false/);
});

test('OSWorld sandbox pre-scan blocks held Alt plus F4 before any chain dispatch', async () => {
  const { executor, dispatches } = holdExecutorFixture();
  const { engine, entryId, confirmToken } = replayEngine(executor, [
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } },
    { kind: 'press_hotkey', args: { keys: ['f4'] } },
  ]);
  try {
    const out = await engine.replayOnHost(entryId, { confirmToken });
    assert.equal(out.verdict, 'failed');
    assert.deepEqual(dispatches, []);
  } finally {
    engine.reset();
  }
});

test('OSWorld sandbox failed replay reclaims only leases created by that replay', async () => {
  const { executor, calls } = holdExecutorFixture();
  const { engine, entryId, confirmToken } = replayEngine(executor, [
    { kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1000 } },
    { kind: 'release_hold', args: { hold_id: 'old-run-lease' } },
  ], 'alt+f4');
  try {
    const out = await engine.replayOnHost(entryId, { confirmToken });
    assert.equal(out.verdict, 'failed');
    assert.deepEqual(calls, ['holdKey', 'releaseHold:old-run-lease', 'releaseHold:key-lease-1']);
  } finally {
    engine.reset();
  }
});

test('OSWorld sandbox rejects an Alt hold added after pre-scan before hotkey dispatch', async () => {
  const { executor, calls, dispatches, active } = holdExecutorFixture();
  const project = executor.withEffectiveHotkeys!.bind(executor);
  executor.withEffectiveHotkeys = async steps => {
    const projected = await project(steps);
    active.set('late-alt', { hold_id: 'late-alt', kind: 'key', target: 'alt' });
    return projected;
  };
  const { engine, entryId, confirmToken } = replayEngine(executor, [
    { kind: 'press_hotkey', args: { keys: ['f4'] } },
  ]);
  try {
    const out = await engine.replayOnHost(entryId, { confirmToken });
    assert.equal(out.verdict, 'failed');
    assert.deepEqual(calls, ['getInputHolds', 'pressHotkey']);
    assert.deepEqual(dispatches, []);
  } finally {
    engine.reset();
  }
});

test('OSWorld sandbox switch-tab dispatch rechecks effective held keys', async () => {
  let captures = 0;
  const { executor, dispatches, active } = holdExecutorFixture({
    captureTabIdentityProbe: async () => {
      captures++;
      return [{
        role: 'tabitem', name: captures === 1 ? 'Alpha' : 'Beta', selected: true,
        rect: { x: 0, y: 0, width: 100, height: 20 },
      }];
    },
  });
  active.set('late-alt', { hold_id: 'late-alt', kind: 'key', target: 'alt' });
  const { engine, entryId, confirmToken } = replayEngine(executor, [
    { kind: 'switch_tab', args: { direction: 'next' } },
  ], 'alt+ctrl+tab');
  try {
    const out = await engine.replayOnHost(entryId, { confirmToken });
    assert.equal(out.verdict, 'failed');
    assert.equal(captures, 0);
    assert.deepEqual(dispatches, []);
  } finally {
    engine.reset();
  }
});

function functionReplayFixture(options: { holdStateError?: string } = {}) {
  const calls: string[] = [];
  const active = new Map<string, { hold_id: string; kind: 'key' | 'mouse'; target: string; ttl_ms: number; remaining_ms: number }>();
  let sequence = 0;
  backend._setAdapterForTests({
    async getInputHolds() {
      calls.push('getInputHolds');
      if (options.holdStateError) throw new Error(options.holdStateError);
      return { ok: true, value: [...active.values()] };
    },
    async holdKey(args: any) {
      calls.push('holdKey');
      const hold_id = `key-lease-${++sequence}`;
      const value = { hold_id, kind: 'key' as const, target: args.key, ttl_ms: args.ttlMs, remaining_ms: args.ttlMs, held: true, dry_run: false };
      active.set(hold_id, value);
      return { ok: true, value };
    },
    async holdMouse(args: any) {
      calls.push('holdMouse');
      const hold_id = `mouse-lease-${++sequence}`;
      const value = { hold_id, kind: 'mouse' as const, target: args.button, ttl_ms: args.ttlMs, remaining_ms: args.ttlMs, held: true, dry_run: false };
      active.set(hold_id, value);
      return { ok: true, value };
    },
    async releaseHold(args: any) {
      calls.push(`releaseHold:${args.holdId}`);
      const released = active.delete(args.holdId);
      return { ok: true, value: { hold_id: args.holdId, released, reason: released ? 'explicit' : 'not_found' } };
    },
    async releaseAllHolds(args: any) {
      calls.push('releaseAllHolds');
      const hold_ids = [...active.keys()];
      active.clear();
      return { ok: true, value: { released: hold_ids.length, hold_ids, reason: args.reason } };
    },
    async pressHotkey() {
      calls.push('pressHotkey');
      return { ok: true, value: { keys: [] } };
    },
    async takeScreenshot() {
      return { ok: true, value: { width: 1, height: 1, transport: 'base64', dhash: '0'.repeat(16) } };
    },
  } as never);
  return { executor: physicalBackendReplayExecutor(CFG), calls, active };
}

test('OSWorld sandbox function pre-scan blocks planned Alt plus F4 with zero dispatch', async () => {
  const { executor, calls } = functionReplayFixture();
  const results = await executor([
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } },
    { kind: 'press_hotkey', args: { keys: ['f4'] } },
  ], { origin: 'muscle:test' });
  assert.equal(results.length, 2);
  assert.equal(results[0].ok, false);
  assert.match(results[0].detail, /SAFETY_GATE_BLOCK.*blacklisted-hotkey/);
  assert.equal(results[1].ok, false);
  assert.deepEqual(calls, ['getInputHolds']);
});

test('OSWorld sandbox function pre-scan fails closed when active hold state is unavailable', async () => {
  const { executor, calls } = functionReplayFixture({ holdStateError: 'hold state offline' });
  const results = await executor([
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1000 } },
    { kind: 'press_hotkey', args: { keys: ['f4'] } },
  ], { origin: 'muscle:test' });
  assert.equal(results[0].ok, false);
  assert.match(results[0].detail, /active input holds could not be verified.*hold state offline/);
  assert.deepEqual(calls, ['getInputHolds']);
});

test('OSWorld sandbox function replay preserves successful key and mouse holds', async () => {
  const { executor, calls, active } = functionReplayFixture();
  const results = await executor([
    { kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1000 } },
    { kind: 'hold_mouse', args: { button: 'right', ttl_ms: 1000 } },
  ], { origin: 'muscle:test' });
  assert.deepEqual(results.map(result => result.ok), [true, true]);
  assert.deepEqual(results.map(result => result.effectVerified), [null, null]);
  assert.deepEqual(results.map(result => result.createdHoldId), ['key-lease-1', 'mouse-lease-2']);
  assert.deepEqual([...active.keys()], ['key-lease-1', 'mouse-lease-2']);
  assert.deepEqual(calls, ['holdKey', 'holdMouse']);
});

test('OSWorld sandbox function replay reclaims only leases created before a later failure', async () => {
  const { executor, calls, active } = functionReplayFixture();
  const results = await executor([
    { kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1000 } },
    { kind: 'release_hold', args: { hold_id: 'old-run-lease' } },
  ], { origin: 'muscle:test' });
  assert.deepEqual(results.map(result => result.ok), [true, false]);
  assert.equal(results[0].createdHoldId, 'key-lease-1');
  assert.equal(results[1].releasedHoldId, undefined);
  assert.match(results[1].detail, /"released":false/);
  assert.deepEqual(calls, ['holdKey', 'releaseHold:old-run-lease', 'releaseHold:key-lease-1']);
  assert.equal(active.size, 0);
});

test('OSWorld sandbox function replay does not reclaim explicitly released leases again', async () => {
  const { executor, calls } = functionReplayFixture();
  const results = await executor([
    { kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1000 } },
    { kind: 'release_hold', args: { hold_id: 'key-lease-1' } },
    { kind: 'release_hold', args: { hold_id: 'old-run-lease' } },
  ], { origin: 'muscle:test' });
  assert.deepEqual(results.map(result => result.ok), [true, true, false]);
  assert.equal(results[1].releasedHoldId, 'key-lease-1');
  assert.deepEqual(calls, ['holdKey', 'releaseHold:key-lease-1', 'releaseHold:old-run-lease']);
});

test('OSWorld sandbox function replay release-all clears its cleanup lease set', async () => {
  const { executor, calls } = functionReplayFixture();
  const results = await executor([
    { kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1000 } },
    { kind: 'release_all_holds', args: { reason: 'done' } },
    { kind: 'release_hold', args: { hold_id: 'old-run-lease' } },
  ], { origin: 'muscle:test' });
  assert.deepEqual(results.map(result => result.ok), [true, true, false]);
  assert.equal(results[1].releasedAllHolds, true);
  assert.deepEqual(calls, ['holdKey', 'releaseAllHolds', 'releaseHold:old-run-lease']);
});

