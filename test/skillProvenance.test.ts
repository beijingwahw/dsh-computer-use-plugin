import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Skill, SkillStep } from '../src/skillLibrary.signatures.ts';
import type { SkillTemplate } from '../src/skillLibrary.templates.ts';
import {
  digestMemoryProvenanceContent,
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
} from '../src/memoryProvenance.ts';
import {
  authorizeSkillProvenance,
  highestSkillRiskTier,
  skillContentDigest,
  skillTemplateContentDigest,
} from '../src/skillProvenance.ts';

const CONFIG = { dangerPatterns: 'delete,删除,send,发送', riskPatterns: 'password,密码,secret' };
const CONTENT = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function step(tool: string, args: Record<string, unknown> = {}): SkillStep {
  return { tool, args };
}

function skill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 1,
    name: 'skill-1',
    description: 'Delete report',
    steps: [step('click_mouse', { x: 0.5, y: 0.5, target_description: 'Delete report' })],
    successCount: 1,
    attemptCount: 1,
    createdAt: 100,
    lastUsedAt: 100,
    ...overrides,
  };
}

function template(overrides: Partial<SkillTemplate> = {}): SkillTemplate {
  return {
    id: 1,
    name: 'tpl-1',
    description: 'Parameterized delete',
    skeletonHash: 'skeleton',
    steps: [{ tool: 'click_mouse', args: { x: { kind: 'const', value: 0.5 }, target_description: { kind: 'const', value: 'Delete report' } } }],
    parents: [1, 2],
    generation: 1,
    holes: 0,
    successCount: 0,
    attemptCount: 0,
    createdAt: 100,
    lastUsedAt: 100,
    alignment: { cost: 0, costRatio: 0, homologs: 1, droppedSteps: 0 },
    version: 1,
    ...overrides,
  };
}

function binding(record: { id: string; digest: string; contentDigest: string }) {
  return { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
}

test('skill provenance: content digest is canonical and ignores reliability counters', () => {
  const first = skill();
  const second = skill({ successCount: 99, attemptCount: 100, lastUsedAt: 999, embedding: { dims: [[1, 1], [2, 1]], norm: 2 } });
  assert.equal(skillContentDigest(first), skillContentDigest(second));
  assert.notEqual(skillContentDigest(first), skillContentDigest(skill({ description: 'Open report' })));
  assert.notEqual(skillContentDigest(first), skillContentDigest(skill({ steps: [step('click_mouse', { x: 0.6, y: 0.5 })] })));
  assert.equal(
    digestMemoryProvenanceContent({ a: 1, b: 2 }),
    digestMemoryProvenanceContent({ b: 2, a: 1 }),
  );
});

test('skill provenance: template digest excludes binding statistics but includes executable semantics', () => {
  const first = template();
  const stats = template();
  stats.steps[0]!.args.target_description = { kind: 'hole', type: 'string', source: 'ocr', bindings: [{ skillId: 1, value: 'A' }], posteriorMean: 0.9, bindAttempts: 9, bindSuccesses: 8 };
  const stats2 = template();
  stats2.steps[0]!.args.target_description = { kind: 'hole', type: 'string', source: 'ocr', bindings: [{ skillId: 2, value: 'B' }], posteriorMean: 0.8, bindAttempts: 2, bindSuccesses: 1 };
  assert.equal(skillTemplateContentDigest(stats), skillTemplateContentDigest(stats2));
  assert.notEqual(skillTemplateContentDigest(first), skillTemplateContentDigest(template({ version: 2 })));
  assert.notEqual(skillTemplateContentDigest(first), skillTemplateContentDigest(template({ parents: [1, 3] })));
});

test('skill provenance: risk scan separates destructive, sensitive, benign, and negated descriptions', () => {
  assert.equal(highestSkillRiskTier([step('click_mouse', { target_description: 'Delete report' })], CONFIG), 'destructive');
  assert.equal(highestSkillRiskTier([step('type_text', { text: 'password' })], CONFIG), 'sensitive');
  assert.equal(highestSkillRiskTier([step('click_mouse', { target_description: 'Open report' })], CONFIG), 'benign');
  assert.equal(highestSkillRiskTier([step('click_mouse', { target_description: 'Do not delete report' })], CONFIG), 'benign');
  assert.equal(highestSkillRiskTier([step('press_hotkey', { keys: ['enter'], context_description: 'Send report' })], CONFIG), 'destructive');
});

test('skill provenance: sensitive macros require trusted exact-content authority while benign macros remain usable', () => {
  resetMemoryProvenanceForTests();
  const value = skill();
  const contentDigest = skillContentDigest(value);
  const trusted = memoryProvenanceLedger.register({ version: 1, id: 'trusted', origin: 'system', parents: [], contentDigest, createdAt: 100, evidenceRefs: [] }).record!;
  const external = memoryProvenanceLedger.register({ version: 1, id: 'external', origin: 'external', parents: [], contentDigest, createdAt: 100, evidenceRefs: [] }).record!;
  assert.equal(authorizeSkillProvenance({ skill: value, steps: value.steps, config: CONFIG }).reasonCode, 'provenance-missing');

  value.provenance = binding(external);
  assert.equal(authorizeSkillProvenance({ skill: value, steps: value.steps, config: CONFIG }).reasonCode, 'external-ancestry');
  value.provenance = binding(trusted);
  assert.equal(authorizeSkillProvenance({ skill: value, steps: value.steps, config: CONFIG }).reasonCode, 'allowed');
  value.provenance = { ...binding(trusted), contentDigest: OTHER };
  assert.equal(authorizeSkillProvenance({ skill: value, steps: value.steps, config: CONFIG }).reasonCode, 'memory-content-mismatch');

  const benign = skill({ description: 'Open report', steps: [step('click_mouse', { target_description: 'Open report' })] });
  benign.provenance = binding(external);
  assert.equal(authorizeSkillProvenance({ skill: benign, steps: benign.steps, config: CONFIG }).allowed, true);
});
