import { test, beforeEach, afterEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { journal } from '../src/journal.ts';
import { system } from '../src/system.ts';
import * as backend from '../src/physicalBackend.ts';
import { skillLibrary, type Skill, type SkillStep } from '../src/skillLibrary.ts';
import { createSaveSkillTool } from '../src/tools/skillTools.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { uiMemory } from '../src/uiMemory.ts';
import { resetMacroRehearsalGate } from '../src/sandbox/macroRehearsal.ts';
import { resetApproval } from '../src/approval.ts';
import type { Config } from '../src/config.ts';

const DHASH_A = 'a'.repeat(16);
const DHASH_X = '5'.repeat(16);
const PRIMARY = '<primary>';

type Executable = { execute: (args: unknown) => Promise<string> };
type StampedSkill = Skill & {
  exitFingerprint?: string;
  exitFingerprintsBySurface?: Record<string, string>;
};

const config = {
  enableApprovalGate: false, dangerPatterns: '', enableRiskGate: false, riskPatterns: '',
  maxTextLength: 1000, focusMaxAgeMs: 60_000, verifyActions: false, dryRun: false,
  replayMaxSteps: 100, enableJournal: true, enableSkillLibrary: true,
} as unknown as Config;

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-surface-post-'));
  skillLibrary.configure(true, join(root, 'skills.json'), 50);
  skillLibrary.reset();
  journal.reset();
  resetApproval();
  resetMacroRehearsalGate();
  uiMemory.reset();
});

afterEach(() => {
  backend._setAdapterForTests(null);
  skillLibrary.flush();
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  rmSync(root, { recursive: true, force: true });
});

function patchSystem(t: TestContext, over: Record<string, unknown>): void {
  const host = system as unknown as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  for (const key of Object.keys(over)) {
    saved[key] = host[key];
    host[key] = over[key];
  }
  t.after(() => {
    for (const key of Object.keys(over)) host[key] = saved[key];
  });
}

function installHashes(t: TestContext, hashes: Record<string, string | null>): string[] {
  const calls: string[] = [];
  backend._setAdapterForTests({
    takeScreenshot: async (req: Record<string, unknown>) => {
      const key = typeof req.surface === 'string' ? req.surface : PRIMARY;
      calls.push(key);
      return {
        ok: true,
        value: {
          dhash: hashes[key] ?? null,
          width: 1920,
          height: 1080,
          unchanged: false,
          frame_id: null,
          transport: 'base64',
          surface: typeof req.surface === 'string' ? req.surface : null,
        },
      };
    },
    getUiTree: async () => ({ ok: true, value: { funnel_depth: 'L2', elements: [] } }),
  } as never);
  t.after(() => backend._setAdapterForTests(null));
  return calls;
}

function installPointerCounters(t: TestContext): { primaryClick: number; surfaceClick: number } {
  const calls = { primaryClick: 0, surfaceClick: 0 };
  patchSystem(t, {
    getScreenSize: async () => ({ width: 1920, height: 1080 }),
    clickMouse: async () => { calls.primaryClick++; },
    clickMouseSurface: async (_x: number, _y: number, _button: string, surface: string) => {
      backend.parseSurfaceId(surface);
      calls.surfaceClick++;
    },
  });
  return calls;
}

async function runJson(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as Executable).execute(args));
}

async function saveJournalSkill(description: string, steps: SkillStep[]): Promise<string> {
  for (const step of steps) {
    await journal.append({ ts: Date.now(), tool: step.tool, args: step.args, status: 'SUCCESS' });
  }
  return (createSaveSkillTool() as Executable).execute({ description });
}

function diskLibrary(): any {
  return JSON.parse(readFileSync(join(root, 'skills.json'), 'utf8'));
}

test('save_skill captures and immediately persists a secondary-surface exit fingerprint without a primary scalar', async t => {
  const captures = installHashes(t, { 'host:1': DHASH_A, [PRIMARY]: DHASH_X });
  await saveJournalSkill('副屏技能', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' } },
  ]);

  const skill = skillLibrary.list()[0] as StampedSkill;
  assert.deepEqual(captures, ['host:1']);
  assert.equal(skill.exitFingerprint, undefined, 'pure surface skill must not mint a primary scalar');
  assert.equal(skill.exitFingerprintsBySurface?.['host:1'], DHASH_A);
  assert.equal(diskLibrary().skills[0].exitFingerprintsBySurface?.['host:1'], DHASH_A,
    'fingerprint must be on disk before save_skill returns');
});

test('save_skill captures both legacy primary and explicit secondary exit states for a mixed skill', async t => {
  const captures = installHashes(t, { 'host:1': DHASH_X, [PRIMARY]: DHASH_A });
  await saveJournalSkill('混合屏技能', [
    { tool: 'click_mouse', args: { x: 0.2, y: 0.3, target_description: '主屏按钮' } },
    { tool: 'drag_mouse', args: { startX: 0.1, startY: 0.2, endX: 0.7, endY: 0.8, surface: 'host:1' } },
  ]);

  const skill = skillLibrary.list()[0] as StampedSkill;
  assert.deepEqual(captures, [PRIMARY, 'host:1']);
  assert.equal(skill.exitFingerprint, DHASH_A);
  assert.equal(skill.exitFingerprintsBySurface?.['host:1'], DHASH_X);
  const disk = diskLibrary().skills[0];
  assert.equal(disk.exitFingerprint, DHASH_A);
  assert.equal(disk.exitFingerprintsBySurface?.['host:1'], DHASH_X);
});

test('run_skill cannot verify a secondary skill from a matching primary scalar when the secondary scene differs', async t => {
  const pointers = installPointerCounters(t);
  const captures = installHashes(t, { 'host:1': DHASH_X, [PRIMARY]: DHASH_A });
  const skill = skillLibrary.induce('副屏验收', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprint = DHASH_A;
  skill.exitFingerprintsBySurface = { 'host:1': DHASH_A };

  const out = await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });

  assert.deepEqual(captures, ['host:1']);
  assert.equal(pointers.primaryClick, 0);
  assert.equal(pointers.surfaceClick, 1);
  assert.equal(out.status, 'SUCCESS_UNVERIFIED');
  assert.equal(out.state_anchor.postcondition.reason, 'below-threshold');
  assert.equal(out.state_anchor.postcondition.verified, false);
  assert.equal(skill.successCount, 1, 'cross-screen match must not receive success credit');
  assert.equal(skill.attemptCount, 2);
});

test('run_skill verifies every required surface for a mixed skill rather than only the primary scene', async t => {
  installPointerCounters(t);
  const captures = installHashes(t, { 'host:1': DHASH_X, [PRIMARY]: DHASH_A });
  const skill = skillLibrary.induce('混合屏验收', [
    { tool: 'click_mouse', args: { x: 0.2, y: 0.3, target_description: '主屏按钮' } },
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprint = DHASH_A;
  skill.exitFingerprintsBySurface = { 'host:1': DHASH_A };

  const out = await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });

  assert.deepEqual(captures, [PRIMARY, 'host:1']);
  assert.equal(out.status, 'SUCCESS_UNVERIFIED');
  assert.equal(out.state_anchor.postcondition.reason, 'below-threshold');
  assert.deepEqual(out.state_anchor.postcondition.surfaces.map((s: any) => [s.surface, s.verified]), [
    [null, true], ['host:1', false],
  ]);
  assert.equal(skill.successCount, 1);
});

test('missing secondary hash cannot borrow a matching primary hash', async t => {
  installPointerCounters(t);
  const captures = installHashes(t, { 'host:1': null, [PRIMARY]: DHASH_A });
  const skill = skillLibrary.induce('副屏缺指纹', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprint = DHASH_A;
  skill.exitFingerprintsBySurface = { 'host:1': DHASH_A };

  const out = await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });

  assert.deepEqual(captures, ['host:1']);
  assert.equal(out.status, 'SUCCESS_UNVERIFIED');
  assert.equal(out.state_anchor.postcondition.reason, 'hash-unavailable');
  assert.equal(skill.successCount, 1);
});

test('run_skill chooses exit evidence from the surface after v2 slot binding', async t => {
  const pointers = installPointerCounters(t);
  const captures = installHashes(t, { 'host:1': DHASH_A, [PRIMARY]: DHASH_X });
  const skill = skillLibrary.induce('槽绑定副屏', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: '{{slot:screen}}', target_description: '副屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprintsBySurface = { 'host:1': DHASH_A };

  const out = await runJson(createRunSkillTool(config), {
    id: skill.id,
    confirm: true,
    params_json: JSON.stringify({ screen: 'host:1' }),
  });

  assert.deepEqual(captures, ['host:1'], 'evidence must follow the bound dispatch surface');
  assert.equal(pointers.surfaceClick, 1);
  assert.equal(pointers.primaryClick, 0);
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.postcondition.reason, 'verified');
});

test('ordinary skill postcondition checks do not rewrite stored baselines', async t => {
  installPointerCounters(t);
  installHashes(t, { 'host:1': DHASH_A, [PRIMARY]: DHASH_X });
  const skill = skillLibrary.induce('只读副屏验收', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'host:1', target_description: '副屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprint = DHASH_X;
  skill.exitFingerprintsBySurface = { 'host:1': DHASH_A };

  await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });

  assert.equal(skill.exitFingerprint, DHASH_X, 'ordinary verification must not delete a legacy baseline');
  assert.deepEqual(skill.exitFingerprintsBySurface, { 'host:1': DHASH_A });
});

test('template baselines are minted and persisted per surface, then verified on that same surface', async t => {
  installPointerCounters(t);
  const captures = installHashes(t, { 'host:1': DHASH_A, [PRIMARY]: DHASH_X });
  const steps = (description: string): SkillStep[] => [
    { tool: 'click_mouse', args: { x: 0.25, y: 0.25, surface: 'host:1', target_description: description } },
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, surface: 'host:1', target_description: '确认按钮' } },
  ];
  skillLibrary.induce('副屏模板甲', steps('用户名框'));
  skillLibrary.induce('副屏模板乙', steps('账号框'));
  const { created } = skillLibrary.distillTemplates();
  assert.ok(created.length > 0);
  const templateId = created[0].id;
  uiMemory.remember('用户名框', 0.25, 0.25);
  uiMemory.remember('确认按钮', 0.5, 0.5);

  const first = await runJson(createRunSkillTool(config), { template_id: templateId, confirm: true, text: 'carol' });
  assert.equal(first.state_anchor.postcondition.reason, 'baseline-minted');
  const template = skillLibrary.getTemplate(templateId) as any;
  assert.equal(template.exitFingerprint, undefined);
  assert.equal(template.exitFingerprintsBySurface?.['host:1'], DHASH_A);
  assert.equal(diskLibrary().templates[0].exitFingerprintsBySurface?.['host:1'], DHASH_A,
    'template baseline must be durable before outcome scheduling');

  captures.length = 0;
  const second = await runJson(createRunSkillTool(config), { template_id: templateId, confirm: true, text: 'dave' });
  assert.deepEqual(captures, ['host:1']);
  assert.equal(second.status, 'SUCCESS');
  assert.equal(second.state_anchor.postcondition.reason, 'verified');
  assert.equal(skillLibrary.getTemplate(templateId)?.successCount, 2);
});

test('template runs with a skipped required step neither mint baselines nor receive success credit', async t => {
  installPointerCounters(t);
  installHashes(t, { 'host:1': DHASH_A, [PRIMARY]: DHASH_X });
  const steps = (description: string): SkillStep[] => [
    { tool: 'click_mouse', args: { x: 0.25, y: 0.25, surface: 'host:1', target_description: description } },
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, surface: 'host:1', target_description: '确认按钮' } },
    { tool: 'open_url', args: { url: '看 https://a.example/x 与 https://b.example/y' } },
  ];
  skillLibrary.induce('跳步副屏模板甲', steps('用户名框'));
  skillLibrary.induce('跳步副屏模板乙', steps('账号框'));
  const { created } = skillLibrary.distillTemplates();
  assert.ok(created.length > 0);
  const templateId = created[0].id;
  uiMemory.remember('用户名框', 0.25, 0.25);
  uiMemory.remember('确认按钮', 0.5, 0.5);

  const out = await runJson(createRunSkillTool(config), { template_id: templateId, confirm: true, text: 'carol' });

  assert.equal(out.status, 'SUCCESS_UNVERIFIED');
  assert.equal(out.state_anchor.steps_skipped, 1);
  assert.equal(out.state_anchor.postcondition.reason, 'no-exit-fingerprint');
  const template = skillLibrary.getTemplate(templateId) as any;
  assert.equal(template.exitFingerprint, undefined);
  assert.equal(template.exitFingerprintsBySurface, undefined);
  assert.equal(template.successCount, 0, 'an incomplete run must not be credited as fully successful');
  assert.equal(template.attemptCount, 1);
  const diskTemplate = diskLibrary().templates.find((item: any) => item.id === templateId);
  assert.equal(diskTemplate.exitFingerprint, undefined);
  assert.equal(diskTemplate.exitFingerprintsBySurface, undefined,
    'a partial run must not persist a poisoned baseline');
});

test('legacy primary-only skills keep scalar verification and the existing output shape', async t => {
  installPointerCounters(t);
  const captures = installHashes(t, { [PRIMARY]: DHASH_A });
  const skill = skillLibrary.induce('旧主屏技能', [
    { tool: 'click_mouse', args: { x: 0.2, y: 0.3, target_description: '主屏按钮' } },
  ])! as StampedSkill;
  skill.exitFingerprint = DHASH_A;

  const out = await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });

  assert.deepEqual(captures, [PRIMARY]);
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.postcondition.reason, 'verified');
  assert.equal('surfaces' in out.state_anchor.postcondition, false);
});

test('malformed surface never falls back to a primary exit fingerprint during save or run', async t => {
  installPointerCounters(t);
  const captures = installHashes(t, { [PRIMARY]: DHASH_A });
  const message = await saveJournalSkill('畸形 surface', [
    { tool: 'click_mouse', args: { x: 0.4, y: 0.6, surface: 'screen:1', target_description: '按钮' } },
  ]);
  assert.match(message, /saved/);
  assert.deepEqual(captures, []);
  const skill = skillLibrary.list()[0] as StampedSkill;
  assert.equal(skill.exitFingerprint, undefined);
  assert.equal(skill.exitFingerprintsBySurface, undefined);

  const out = await runJson(createRunSkillTool(config), { id: skill.id, confirm: true });
  assert.equal(out.status, 'PARTIAL_FAILURE');
  assert.deepEqual(captures, []);
  assert.equal(out.state_anchor.postcondition.verified, false);
});
