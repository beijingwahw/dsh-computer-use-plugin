import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { journal } from '../src/journal.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import {
  createReplayActionsTool,
  replayOneTraced,
  replayStepExecuted,
} from '../src/tools/replayActions.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { gatedReplayOne, defaultReplayGateConfig } from '../src/replayGate.ts';
import { notary, type ReplayTrajectoryWitness } from '../src/notary/index.ts';
import type { TabIdentityElement } from '../src/physicalExecution/tabIdentity.ts';

const config = {
  enableJournal: true, replayMaxSteps: 100, verifyActions: false, dryRun: false,
  enableApprovalGate: true, enableRiskGate: true, riskPatterns: '',
  dangerPatterns: 'send,delete,pay', maxTextLength: 1000, focusMaxAgeMs: 60_000,
  enableInteractivityProbe: false, enableOcr: false,
} as unknown as Config;

type Executable = { execute: (args: unknown) => Promise<string> };
const execute = (tool: unknown, args: unknown): Promise<any> =>
  (tool as Executable).execute(args).then(JSON.parse);

function tabs(active: number | null, selected?: boolean[]): TabIdentityElement[] {
  return ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
    role: 'tabitem', name,
    rect: { x: index * 100, y: 0, width: 100, height: 20 },
    ...(active === null && selected === undefined ? {} : { selected: selected?.[index] ?? index === active }),
  }));
}

type Scenario = 'changed' | 'unchanged' | 'ambiguous' | 'unavailable';
const scenarioTrees = (scenario: Scenario): TabIdentityElement[][] => {
  if (scenario === 'changed') return [tabs(0), tabs(1)];
  if (scenario === 'unchanged') return [tabs(0), tabs(0)];
  if (scenario === 'ambiguous') return [tabs(0), tabs(null, [true, true, false])];
  return [tabs(null)];
};

function stubIdentity(t: TestContext, scenario: Scenario): { captures: number; dispatches: number; typed: number } {
  const calls = { captures: 0, dispatches: 0, typed: 0 };
  t.mock.method(system, 'getInputHolds', async () => []);
  const trees = scenarioTrees(scenario);
  backend._setTabIdentityCaptureForTest(async () => {
    calls.captures++;
    return trees[Math.min(calls.captures - 1, trees.length - 1)]!;
  });
  t.mock.method(system, 'pressHotkey', async () => { calls.dispatches++; });
  t.mock.method(system, 'typeText', async () => { calls.typed++; });
  return calls;
}

function stubScreenshot(): void {
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        transport: 'none', name: '', size: 0, shape: [1, 1, 3], dtype: 'uint8', stride: 3,
        format: 'META', width: 1, height: 1, captured_at: 1, image_base64: '',
        dhash: null, region_dhash: null, unchanged: true, frame_id: 1, frame_count: 1,
      },
    }),
  } as never);
}

function captureNotaryWitness(t: TestContext): () => ReplayTrajectoryWitness {
  let witness: ReplayTrajectoryWitness | undefined;
  t.mock.method(notary, 'isConfigured', () => true);
  t.mock.method(notary, 'anchorOnce', async (opts: { witness: ReplayTrajectoryWitness }) => {
    witness = opts.witness;
    return { hash: '0'.repeat(64), timestamp: { source: 'local' }, seq: 1 };
  });
  return () => {
    assert.ok(witness);
    return witness;
  };
}

function recordSwitchThenType(): void {
  journal.append({ ts: 1, tool: 'switch_tab', args: { direction: 'next' }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'type_text', args: { text: 'must not leak' }, status: 'SUCCESS' });
}

beforeEach(() => {
  journal.reset();
  skillLibrary.reset();
});

afterEach(() => {
  backend._setAdapterForTests(null);
  backend._setTabIdentityCaptureForTest(null);
});

test('D-G106 replayOne: 选中态改变才返回已执行，并保留方向', async t => {
  const calls = stubIdentity(t, 'changed');
  const out = await replayOneTraced({ tool: 'switch_tab', args: { direction: 'previous' } });
  assert.match(out.line, /^tab switched \(active tab identity: "Alpha" -> "Beta"\)/);
  assert.equal(replayStepExecuted(out.line), true);
  assert.deepEqual(calls, { captures: 2, dispatches: 1, typed: 0 });
});

test('D-G106 replayOne: 显式 surface 贯穿同屏身份探针与热键派发', async t => {
  const captures: Array<string | undefined> = [];
  const trees = [tabs(0), tabs(1)];
  backend._setTabIdentityCaptureForTest(async surface => {
    captures.push(surface);
    return trees[Math.min(captures.length - 1, trees.length - 1)]!;
  });
  const calls: Array<{ keys: string[]; surface?: string }> = [];
  t.mock.method(system, 'pressHotkey', async (keys: string[], surface?: string) => {
    calls.push({ keys: [...keys], surface });
  });
  const out = await replayOneTraced({ tool: 'switch_tab', args: { direction: 'next', surface: 'host:1' } });
  assert.match(out.line, /^tab switched/);
  assert.deepEqual(calls, [{ keys: ['ctrl', 'tab'], surface: 'host:1' }]);
  assert.deepEqual(captures, ['host:1', 'host:1']);
});

test('D-G106 replayOne: 显式副屏无身份即 UNVERIFIED，非法 surface 零派发', async t => {
  const captures: Array<string | undefined> = [];
  backend._setTabIdentityCaptureForTest(async surface => {
    captures.push(surface);
    return surface === 'host:1' ? null : tabs(0);
  });
  let dispatches = 0;
  let target: string | undefined;
  t.mock.method(system, 'pressHotkey', async (_keys: string[], surface?: string) => {
    dispatches++;
    target = surface;
  });
  const out = await replayOneTraced({ tool: 'switch_tab', args: { direction: 'next', surface: 'host:1' } });
  assert.match(out.line, /^UNVERIFIED: \[TAB_IDENTITY_UNAVAILABLE\]/);
  assert.equal(dispatches, 1);
  assert.equal(target, 'host:1');
  assert.deepEqual(captures, ['host:1']);
  for (const surface of ['', ' ', null, 1, 'host:x', 'android:']) {
    const rejected = await replayOneTraced({ tool: 'switch_tab', args: { direction: 'next', surface } });
    assert.match(rejected.line, /^FAILED: invalid surface/);
  }
  assert.equal(dispatches, 1);
  assert.deepEqual(captures, ['host:1']);
});

for (const scenario of ['unchanged', 'ambiguous', 'unavailable'] as const) {
  test(`D-G106 replayOne: ${scenario} 明确不判已执行且不自动重发`, async t => {
    const calls = stubIdentity(t, scenario);
    const out = await replayOneTraced({ tool: 'switch_tab', args: { direction: 'next' } });
    assert.equal(out.line.startsWith(scenario === 'unchanged' ? 'FAILED:' : 'UNVERIFIED:'), true);
    assert.match(out.line, scenario === 'unchanged'
      ? /TAB_IDENTITY_CONFLICT/ : new RegExp(`TAB_IDENTITY_${scenario.toUpperCase()}`));
    assert.equal(replayStepExecuted(out.line), false);
    assert.equal(calls.dispatches, 1);
    assert.equal(calls.captures, scenario === 'unavailable' ? 1 : 2);
  });
}

test('D-G106 replay_actions: 身份冲突即停，公证 executed=false 且后续键入零派发', async t => {
  const calls = stubIdentity(t, 'unchanged');
  recordSwitchThenType();
  const witness = captureNotaryWitness(t);
  const out = await execute(createReplayActionsTool(config), { confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /active-tab identity effect conflict/);
  assert.match(out.next_step, /API may have executed/);
  assert.match(out.next_step, /take_screenshot/);
  assert.match(out.next_step, /repeat the switch blindly/);
  assert.equal(out.state_anchor.notarization.status, 'anchored');
  assert.equal(witness().success, false);
  assert.equal(witness().halt?.gate, 'effect-conflict');
  assert.deepEqual(witness().steps.map(s => s.executed), [false]);
  assert.deepEqual(calls, { captures: 2, dispatches: 1, typed: 0 });
});

for (const scenario of ['ambiguous', 'unavailable'] as const) {
  test(`D-G106 replay_actions: ${scenario} 即停且不谎称切签未执行`, async t => {
    const calls = stubIdentity(t, scenario);
    recordSwitchThenType();
    const witness = captureNotaryWitness(t);
    const out = await execute(createReplayActionsTool(config), { confirm: true });
    assert.equal(out.status, 'PARTIAL_FAILURE');
    assert.match(out.state_anchor.gate, /active-tab identity effect unverified/);
    assert.match(out.next_step, /API may have executed/);
    assert.equal(witness().halt?.gate, 'effect-unverified');
    assert.deepEqual(witness().steps.map(s => s.executed), [false]);
    assert.equal(calls.typed, 0);
    assert.equal(calls.dispatches, 1);
  });
}

test('D-G106 replay_actions: 身份证实后宏继续，两个步骤均真实执行', async t => {
  const calls = stubIdentity(t, 'changed');
  recordSwitchThenType();
  const witness = captureNotaryWitness(t);
  const out = await execute(createReplayActionsTool(config), { confirm: true });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.replayed_steps, 2);
  assert.equal(witness().success, true);
  assert.equal(witness().halt, null);
  assert.deepEqual(witness().steps.map(s => s.executed), [true, true]);
  assert.equal(calls.typed, 1);
});

for (const scenario of ['unchanged', 'ambiguous', 'unavailable'] as const) {
  test(`D-G106 run_skill: ${scenario} 即停，依赖键入零派发`, async t => {
    const calls = stubIdentity(t, scenario);
    stubScreenshot();
    const skill = skillLibrary.induce('target tab workflow', [
      { tool: 'switch_tab', args: { direction: 'next' } },
      { tool: 'type_text', args: { text: 'must not leak' } },
    ]);
    assert.ok(skill);
    const witness = captureNotaryWitness(t);
    const out = await execute(createRunSkillTool(config), { id: skill.id, confirm: true });
    assert.equal(out.status, 'PARTIAL_FAILURE');
    assert.equal(out.state_anchor.steps_failed, 1);
    assert.equal(out.state_anchor.halted_at_step, 0);
    assert.equal(out.state_anchor.halted_tool, 'switch_tab');
    assert.equal(witness().halt?.gate, scenario === 'unchanged' ? 'effect-conflict' : 'effect-unverified');
    assert.deepEqual(witness().steps.map(s => s.executed), [false]);
    assert.match(out.next_step, /API may have executed/);
    assert.equal(calls.typed, 0);
    assert.equal(calls.dispatches, 1);
  });
}

test('D-G106 run_skill: 身份证实后继续后续步骤，公证无中止', async t => {
  const calls = stubIdentity(t, 'changed');
  stubScreenshot();
  const skill = skillLibrary.induce('target tab workflow', [
    { tool: 'switch_tab', args: { direction: 'next' } },
    { tool: 'type_text', args: { text: 'safe text' } },
  ]);
  assert.ok(skill);
  const witness = captureNotaryWitness(t);
  const out = await execute(createRunSkillTool(config), { id: skill.id, confirm: true });
  assert.equal(out.state_anchor.steps_failed, 0);
  assert.equal(out.state_anchor.halted_at_step, undefined);
  assert.equal(calls.typed, 1);
  assert.equal(witness().success, true);
  assert.equal(witness().halt, null);
  assert.deepEqual(witness().steps.map(s => s.executed), [true, true]);
});

test('D-G106 replayGate: 标签 UNVERIFIED 回执不得判为 ok', async () => {
  const out = await gatedReplayOne(
    { tool: 'switch_tab', args: { direction: 'next' } },
    defaultReplayGateConfig(),
    { origin: 'manual', exec: async () => 'UNVERIFIED: [TAB_IDENTITY_AMBIGUOUS] API may have executed' },
  );
  assert.equal(out.ok, false);
});
