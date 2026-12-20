import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { journal } from '../src/journal.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { createExecute, type RuntimeDeps } from '../src/autonomy/runtime.ts';
import { buildAutonomyStack } from '../src/autonomy/index.ts';
import { composeSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { resetMacroRehearsalGate } from '../src/sandbox/macroRehearsal.ts';
import {
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
  type MemoryProvenanceBinding,
} from '../src/memoryProvenance.ts';
import { skillContentDigest } from '../src/skillProvenance.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;

function config(overrides: Partial<Config> = {}): Config {
  return resolve({
    dryRun: false,
    enableApprovalGate: false,
    enableRiskGate: false,
    verifyActions: false,
    enableNotarizationLock: false,
    enableOcr: false,
    autoRemember: false,
    regionVerifyRadius: 0,
    clickFocusGuard: false,
    enableInteractivityProbe: false,
    actionSpineLifecycle: false,
    replayMaxSteps: 20,
    enableJournal: true,
    enableSkillLibrary: true,
    enableRecombination: false,
    autonomySkillProvenance: true,
    ...overrides,
  });
}

function register(id: string, contentDigest: string, origin: 'system' | 'external' = 'system', parents: string[] = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.record!;
}

function bind(skillId: number, record: ReturnType<typeof register>) {
  const provenance: MemoryProvenanceBinding = { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
  assert.equal(skillLibrary.bindProvenance(skillId, provenance), true);
  return provenance;
}

function makeSkill(description = 'Delete report', target = 'Delete report') {
  const skill = skillLibrary.induce(description, [{
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: target },
  }])!;
  skillLibrary.recordOutcome(skill.id, true);
  skillLibrary.recordOutcome(skill.id, true);
  return skill;
}

async function runSkill(skillId: number, overrides: Partial<Config> = {}) {
  const tool = createRunSkillTool(config(overrides)) as unknown as { execute: (a: unknown) => Promise<string> };
  return JSON.parse(await tool.execute({ id: skillId, confirm: true }));
}

beforeEach(() => {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  resetMemoryProvenanceForTests();
  resetMacroRehearsalGate();
  journal.reset();
  backend._setAdapterForTests({
    takeScreenshot: async () => ({
      ok: true,
      value: {
        dhash: null, width: 100, height: 100, unchanged: false,
        frame_id: null, transport: 'base64',
      },
    }),
  } as never);
});

afterEach(() => {
  backend._setAdapterForTests(null);
  skillLibrary.configure(true, '', 50);
});

after(async () => {
  await backend.stopBackend();
});

test('run_skill provenance: default off preserves legacy dispatch and output shape', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const skill = makeSkill();
  bind(skill.id, register('external', skillContentDigest(skill), 'external'));
  const out = await runSkill(skill.id, { autonomySkillProvenance: false });
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out.state_anchor, 'skill_provenance'), false);
});

test('run_skill provenance: external, derived-external, unknown, and digest drift block before dispatch', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });

  const external = makeSkill();
  bind(external.id, register('external', skillContentDigest(external), 'external'));
  const externalOut = await runSkill(external.id);
  assert.equal(externalOut.state_anchor.error, 'skill-provenance-rejected');
  assert.equal(externalOut.state_anchor.reason_code, 'external-ancestry');

  const derived = makeSkill();
  const contentDigest = skillContentDigest(derived);
  register('external-parent', contentDigest, 'external');
  bind(derived.id, register('derived', contentDigest, 'system', ['external-parent']));
  const derivedOut = await runSkill(derived.id);
  assert.equal(derivedOut.state_anchor.reason_code, 'external-ancestry');

  const unknown = makeSkill();
  const unknownOut = await runSkill(unknown.id);
  assert.equal(unknownOut.state_anchor.reason_code, 'provenance-missing');

  const drifted = makeSkill();
  const provenance = bind(drifted.id, register('trusted', skillContentDigest(drifted)));
  skillLibrary.get(drifted.id)!.provenance = { ...provenance, contentDigest: 'f'.repeat(64) };
  const driftedOut = await runSkill(drifted.id);
  assert.equal(driftedOut.state_anchor.reason_code, 'memory-content-mismatch');
  assert.equal(clicks, 0);
});

test('run_skill provenance: trusted destructive and benign external skills remain usable', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const trusted = makeSkill();
  bind(trusted.id, register('trusted', skillContentDigest(trusted)));
  const trustedOut = await runSkill(trusted.id);
  assert.equal(trustedOut.state_anchor.skill_provenance.authority, 'trusted');
  assert.equal(clicks, 1);

  const benign = makeSkill('Open report', 'Open report');
  bind(benign.id, register('external-benign', skillContentDigest(benign), 'external'));
  const benignOut = await runSkill(benign.id);
  assert.equal(benignOut.state_anchor.skill_provenance.reason_code, 'benign-recall');
  assert.equal(clicks, 2);
});

test('runtime macro provenance: external destructive memory is blocked before physical dispatch', async t => {
  let hotkeys = 0;
  t.mock.method(system, 'pressHotkey', async () => { hotkeys++; });
  const skill = skillLibrary.induce('Delete report', [{
    tool: 'press_hotkey',
    args: { keys: ['enter'], context_description: 'Delete report' },
  }])!;
  skillLibrary.recordOutcome(skill.id, true);
  bind(skill.id, register('external', skillContentDigest(skill), 'external'));
  const execute = createExecute({
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 100, height: 100 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [],
    now: () => 100,
    sleep: async () => {},
    lastSnapshotRef: { current: composeSnapshot({ width: 100, height: 100, dhash: 'a'.repeat(16), now: 100 }) },
    spec: { goal: 'Delete report', successCriteria: [] },
    skillProvenance: true,
    skillProvenancePatterns: { dangerPatterns: 'delete,删除', riskPatterns: 'password,密码' },
  });
  const out = await execute({
    kind: 'macro',
    payload: { skillId: skill.id },
    rationale: 'test',
    expectedEffect: 'test',
    utility: 0.5,
    riskTier: 'benign',
  });
  assert.equal(out.outcome, 'error');
  assert.equal(out.skillProvenance?.reasonCode, 'external-ancestry');
  assert.equal(hotkeys, 0);
});

test('skill provenance stack wiring: config maps to runtime deps and explicit injection wins', () => {
  const cfg = config({ autonomySkillProvenance: true });
  const deps: RuntimeDeps = {};
  buildAutonomyStack(cfg, deps);
  assert.equal(deps.skillProvenance, true);
  assert.deepEqual(deps.skillProvenancePatterns, {
    dangerPatterns: cfg.dangerPatterns,
    riskPatterns: cfg.riskPatterns,
  });

  const explicit: RuntimeDeps = {
    skillProvenance: false,
    skillProvenancePatterns: { dangerPatterns: 'custom-danger', riskPatterns: 'custom-risk' },
  };
  buildAutonomyStack(cfg, explicit);
  assert.equal(explicit.skillProvenance, false);
  assert.deepEqual(explicit.skillProvenancePatterns, { dangerPatterns: 'custom-danger', riskPatterns: 'custom-risk' });
});
