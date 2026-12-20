import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resetApproval } from '../src/approval.ts';
import * as backend from '../src/physicalBackend.ts';
import { journal } from '../src/journal.ts';
import { notary, type ReplayTrajectoryWitness } from '../src/notary/index.ts';
import { skillLibrary, type SkillStep } from '../src/skillLibrary.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';
import { resetMacroRehearsalGate } from '../src/sandbox/macroRehearsal.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';

const config = {
  enableApprovalGate: false,
  dangerPatterns: '',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  verifyActions: false,
  dryRun: false,
  replayMaxSteps: 100,
  enableJournal: true,
  enableSkillLibrary: true,
  ocrLang: 'eng',
} as unknown as Config;

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-resolve-halt-'));
  skillLibrary.configure(true, join(root, 'skills.json'), 50);
  skillLibrary.reset();
  journal.reset();
  resetApproval();
  resetMacroRehearsalGate();
});

afterEach(() => {
  backend._setAdapterForTests(null);
  skillLibrary.flush();
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  rmSync(root, { recursive: true, force: true });
});

function patchEmptyOcr(t: TestContext): void {
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true, value: { funnel_depth: 'L2', elements: [] } }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
}

function captureWitness(t: TestContext): () => ReplayTrajectoryWitness {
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

async function run(steps: SkillStep[], params?: Record<string, string>): Promise<any> {
  const skill = skillLibrary.induce('resolve failure must halt', steps);
  assert.ok(skill);
  return JSON.parse(await createRunSkillTool(config).execute({
    id: skill.id,
    confirm: true,
    ...(params ? { params_json: JSON.stringify(params) } : {}),
  }));
}

for (const scenario of [
  {
    name: 'selector re-anchor miss',
    first: {
      tool: 'click_mouse',
      args: { x: 0.1, y: 0.2, target_description: 'stale target' },
      selector: { findText: 'not present on screen' },
    },
    note: /re-anchor FAILED/,
  },
  {
    name: 'missing parameter slot',
    first: { tool: 'type_text', args: { text: '{{slot:required}}' } },
    note: /slots MISSING: required/,
  },
] as const) {
  test(`run_skill halts later dispatch after ${scenario.name}`, async t => {
    patchEmptyOcr(t);
    const witnessOf = captureWitness(t);
    let typed = 0;
    let clicked = 0;
    t.mock.method(system, 'typeText', async () => { typed++; });
    t.mock.method(system, 'clickMouse', async () => { clicked++; });
    const out = await run([
      scenario.first,
      { tool: 'type_text', args: { text: 'must not leak' } },
    ]);

    assert.equal(out.status, 'PARTIAL_FAILURE', JSON.stringify(out));
    assert.equal(out.state_anchor.steps_failed, 1);
    assert.equal(out.state_anchor.steps_skipped, undefined);
    assert.equal(out.state_anchor.halted_at_step, 0, JSON.stringify(out));
    assert.equal(out.state_anchor.halted_tool, scenario.first.tool);
    assert.match(out.execution_log, scenario.note);
    assert.doesNotMatch(out.execution_log, /must not leak/);
    assert.match(out.next_step, /REPLAY HALTED/);
    assert.equal(typed, 0);
    assert.equal(clicked, 0);
    const witness = witnessOf();
    assert.deepEqual(witness.halt, { gate: 'step-unresolved', index: 0, tool: scenario.first.tool });
    assert.equal(witness.steps.length, 1);
    assert.deepEqual(witness.steps[0], {
      index: 0,
      tool: scenario.first.tool,
      fingerprint: witness.steps[0].fingerprint,
      executed: false,
    });
  });
}

test('run_skill preserves selector re-anchoring when the text parameter rewrites the macro', async t => {
  backend._setAdapterForTests({
    getUiTree: async () => ({
      ok: true,
      value: {
        funnel_depth: 'L2',
        elements: [{
          source: 'L2-ocr', name: 'Save', score: 0.99,
          rect: { x: 0.5, y: 0.3, width: 0.2, height: 0.2 },
        }],
      },
    }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  const clicks: unknown[][] = [];
  const typed: string[] = [];
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1000, height: 1000 }));
  t.mock.method(system, 'clickMouse', async (...args: unknown[]) => { clicks.push(args); });
  t.mock.method(system, 'typeText', async (text: string) => { typed.push(text); });
  const skill = skillLibrary.induce('selector survives text macro', [
    {
      tool: 'click_mouse',
      args: { x: 0.1, y: 0.2, target_description: 'Save' },
      selector: { findText: 'Save' },
    },
    { tool: 'type_text', args: { text: 'old text' } },
  ]);
  assert.ok(skill);
  const out = JSON.parse(await createRunSkillTool(config).execute({
    id: skill.id, confirm: true, text: 'new text',
  }));
  assert.equal(out.state_anchor.steps_failed, 0, JSON.stringify(out));
  assert.match(out.execution_log, /re-anchored "Save"/);
  assert.deepEqual(clicks, [[600, 400, 'left', 1, undefined, { width: 1000, height: 1000 }]]);
  assert.deepEqual(typed, ['new text']);
});

test('ordinary non-dangerous execution failure retains continue semantics', async t => {
  const typed: string[] = [];
  t.mock.method(system, 'typeText', async (text: string) => {
    typed.push(text);
    if (text === 'explode') throw new Error('executor fault');
  });
  const out = await run([
    { tool: 'type_text', args: { text: 'explode' } },
    { tool: 'type_text', args: { text: 'still runs' } },
  ]);
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.equal(out.state_anchor.steps_failed, 1);
  assert.equal(out.state_anchor.halted_at_step, undefined);
  assert.deepEqual(typed, ['explode', 'still runs']);
});
