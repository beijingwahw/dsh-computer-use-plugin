import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { journal } from '../src/journal.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { _setServerOcrFailedAt_forTest } from '../src/textReader.ts';
import {
  createReplayActionsTool,
  replayOneTraced,
  replayStepExecuted,
} from '../src/tools/replayActions.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { gatedReplayOne, defaultReplayGateConfig } from '../src/replayGate.ts';
import { notary, type ReplayTrajectoryWitness } from '../src/notary/index.ts';

const config = {
  enableJournal: true,
  replayMaxSteps: 100,
  verifyActions: false,
  dryRun: false,
  enableApprovalGate: true,
  enableRiskGate: true,
  riskPatterns: '',
  dangerPatterns: 'send,delete,pay',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableInteractivityProbe: false,
  enableOcr: false,
} as unknown as Config;

type Executable = { execute: (args: unknown) => Promise<string> };
const execute = (tool: unknown, args: unknown): Promise<any> =>
  (tool as Executable).execute(args).then(JSON.parse);

function stubSwitch(t: TestContext, foreground: string | null): { switches: number; probes: number } {
  const calls = { switches: 0, probes: 0 };
  t.mock.method(system, 'switchWindowByTitle', async () => {
    calls.switches++;
    return { method: 'native', matched: 'Target - Editor' };
  });
  t.mock.method(system, 'getForegroundWindowTitle', async () => {
    calls.probes++;
    return foreground;
  });
  return calls;
}

function stubOcrTitle(title: string): void {
  backend._setAdapterForTests({
    getUiTree: async () => ({
      ok: true,
      value: {
        funnel_depth: 'L2', fault: null,
        elements: [{
          source: 'L2-ocr', name: title, score: 0.99,
          rect: { x: 0, y: 0, width: 1, height: 0.08 },
        }],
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
  journal.append({ ts: 1, tool: 'switch_window', args: { titleKeyword: 'Target' }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'type_text', args: { text: 'must not leak' }, status: 'SUCCESS' });
}

beforeEach(() => {
  journal.reset();
  skillLibrary.reset();
  _setServerOcrFailedAt_forTest(0);
});

afterEach(() => {
  backend._setAdapterForTests(null);
  _setServerOcrFailedAt_forTest(0);
});

test('D-G104-A: 单步重放前台冲突时失败，matched 不得冒充真实前台', async (t) => {
  const calls = stubSwitch(t, 'Unrelated application');
  const out = await replayOneTraced({ tool: 'switch_window', args: { titleKeyword: 'Target' } });
  assert.match(out.line, /^FAILED:/);
  assert.match(out.line, /Unrelated application/);
  assert.doesNotMatch(out.line, /^window switched/);
  assert.equal(replayStepExecuted(out.line), false);
  assert.deepEqual(calls, { switches: 1, probes: 1 });
});

test('D-G104-B: 单步重放以独立原生前台标题证明成功且只观察一次', async (t) => {
  const calls = stubSwitch(t, 'Editor|Target - Editor');
  const out = await replayOneTraced({ tool: 'switch_window', args: { titleKeyword: 'Target' } });
  assert.match(out.line, /^window switched \(foreground verified/);
  assert.match(out.line, /Editor\|Target - Editor/);
  assert.equal(replayStepExecuted(out.line), true);
  assert.deepEqual(calls, { switches: 1, probes: 1 });
});

test('D-G104-C: 单步重放仅原生不可读时降级 OCR 标题取证', async (t) => {
  const calls = stubSwitch(t, null);
  stubOcrTitle('Target - Editor');
  const out = await replayOneTraced({ tool: 'switch_window', args: { titleKeyword: 'Target' } });
  assert.match(out.line, /^window switched \(foreground verified by ocr-titlebar/);
  assert.match(out.line, /Target - Editor/);
  assert.deepEqual(calls, { switches: 1, probes: 1 });
});

test('D-G104-D: 单步重放双通道不可得时明确未证实，不计为已执行', async (t) => {
  stubSwitch(t, null);
  backend._setAdapterForTests({
    getUiTree: async () => { throw new Error('OCR unavailable'); },
    takeScreenshot: async () => { throw new Error('capture unavailable'); },
  } as never);
  const out = await replayOneTraced({ tool: 'switch_window', args: { titleKeyword: 'Target' } });
  assert.match(out.line, /^UNVERIFIED:/);
  assert.match(out.line, /API succeeded/);
  assert.match(out.line, /foreground handoff.*unavailable/i);
  assert.doesNotMatch(out.line, /^window switched/);
  assert.equal(replayStepExecuted(out.line), false);
});

test('D-G104-E: replay_actions 前台冲突即停，后续键入不会落入错误窗口', async (t) => {
  stubSwitch(t, 'Unrelated application');
  let typed = 0;
  t.mock.method(system, 'typeText', async () => { typed++; });
  recordSwitchThenType();
  const witness = captureNotaryWitness(t);
  const out = await execute(createReplayActionsTool(config), { confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /foreground effect conflict/i);
  assert.match(out.next_step, /API may have executed/i);
  assert.match(out.next_step, /take_screenshot/i);
  assert.match(out.execution_log, /Unrelated application/);
  assert.equal(out.state_anchor.notarization.status, 'anchored');
  assert.equal(witness().success, false);
  assert.equal(witness().halt?.gate, 'effect-conflict');
  assert.equal(witness().steps[0].executed, false);
  assert.equal(typed, 0);
});

test('D-G104-F: replay_actions 证据不可得即停，且不谎称切窗未执行', async (t) => {
  stubSwitch(t, null);
  backend._setAdapterForTests({
    getUiTree: async () => { throw new Error('OCR unavailable'); },
    takeScreenshot: async () => { throw new Error('capture unavailable'); },
  } as never);
  let typed = 0;
  t.mock.method(system, 'typeText', async () => { typed++; });
  recordSwitchThenType();
  const witness = captureNotaryWitness(t);
  const out = await execute(createReplayActionsTool(config), { confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.match(out.state_anchor.gate, /effect unverified/i);
  assert.match(out.next_step, /API may have executed/i);
  assert.match(out.next_step, /take_screenshot/i);
  assert.equal(out.state_anchor.notarization.status, 'anchored');
  assert.equal(witness().success, false);
  assert.equal(witness().halt?.gate, 'effect-unverified');
  assert.equal(witness().steps[0].executed, false);
  assert.equal(typed, 0);
});

test('D-G104-G: replay_actions 前台证实后才允许宏继续键入', async (t) => {
  stubSwitch(t, 'Editor|Target - Editor');
  let typed = 0;
  t.mock.method(system, 'typeText', async () => { typed++; });
  recordSwitchThenType();
  const out = await execute(createReplayActionsTool(config), { confirm: true });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.replayed_steps, 2);
  assert.match(out.state_anchor.detail[0], /foreground verified/);
  assert.equal(typed, 1);
});

for (const mode of ['conflict', 'unavailable'] as const) {
  test(`D-G104-H-${mode}: run_skill 切窗${mode === 'conflict' ? '冲突' : '不可证'}即停，后续键入零派发`, async (t) => {
    stubSwitch(t, mode === 'conflict' ? 'Unrelated application' : null);
    backend._setAdapterForTests({
      getUiTree: async () => { throw new Error('OCR unavailable'); },
      takeScreenshot: async () => ({
        ok: true,
        value: {
          transport: 'none', name: '', size: 0, shape: [1, 1, 3], dtype: 'uint8', stride: 3,
          format: 'META', width: 1, height: 1, captured_at: 1, image_base64: '',
          dhash: null, region_dhash: null, unchanged: true, frame_id: 1, frame_count: 1,
        },
      }),
    } as never);
    let typed = 0;
    t.mock.method(system, 'typeText', async () => { typed++; });
    const skill = skillLibrary.induce('target editor workflow', [
      { tool: 'switch_window', args: { titleKeyword: 'Target' } },
      { tool: 'type_text', args: { text: 'must not leak' } },
    ]);
    assert.ok(skill);
    const witness = captureNotaryWitness(t);
    const out = await execute(createRunSkillTool(config), { id: skill.id, confirm: true });
    assert.equal(out.status, 'PARTIAL_FAILURE');
    assert.equal(out.state_anchor.steps_failed, 1);
    assert.equal(out.state_anchor.halted_at_step, 0);
    assert.equal(out.state_anchor.notarization.status, 'anchored');
    assert.equal(witness().success, false);
    assert.equal(witness().halt?.gate,
      mode === 'conflict' ? 'effect-conflict' : 'effect-unverified');
    assert.equal(witness().halt?.index, 0);
    assert.equal(witness().steps.length, 1);
    assert.equal(witness().steps[0].executed, false);
    assert.match(out.next_step, /API may have executed/i);
    assert.match(out.next_step, /take_screenshot/i);
    assert.equal(typed, 0);
  });
}

test('D-G104-H-verified: run_skill 前台证实后继续后续步骤，公证无中止', async (t) => {
  stubSwitch(t, 'Editor|Target - Editor');
  backend._setAdapterForTests({
    getUiTree: async () => { throw new Error('OCR unavailable'); },
    takeScreenshot: async () => ({
      ok: true,
      value: {
        transport: 'none', name: '', size: 0, shape: [1, 1, 3], dtype: 'uint8', stride: 3,
        format: 'META', width: 1, height: 1, captured_at: 1, image_base64: '',
        dhash: null, region_dhash: null, unchanged: true, frame_id: 1, frame_count: 1,
      },
    }),
  } as never);
  let typed = 0;
  t.mock.method(system, 'typeText', async () => { typed++; });
  const skill = skillLibrary.induce('target editor workflow', [
    { tool: 'switch_window', args: { titleKeyword: 'Target' } },
    { tool: 'type_text', args: { text: 'safe text' } },
  ]);
  assert.ok(skill);
  const witness = captureNotaryWitness(t);
  const out = await execute(createRunSkillTool(config), { id: skill.id, confirm: true });
  assert.equal(out.state_anchor.steps_failed, 0);
  assert.equal(out.state_anchor.halted_at_step, undefined);
  assert.equal(typed, 1);
  assert.equal(witness().success, true);
  assert.equal(witness().halt, null);
  assert.deepEqual(witness().steps.map(s => s.executed), [true, true]);
});

test('D-G104-I: replayGate 不把 UNVERIFIED 回执判为 ok', async (t) => {
  journal.reset();
  const out = await gatedReplayOne(
    { tool: 'dismiss_popup', args: {} },
    defaultReplayGateConfig(),
    { origin: 'manual', exec: async () => 'UNVERIFIED: foreground handoff is unavailable' },
  );
  assert.equal(out.ok, false);
  assert.equal(out.line.startsWith('UNVERIFIED:'), true);
});
