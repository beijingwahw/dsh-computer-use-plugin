import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skillLibrary } from '../src/skillLibrary.ts';
import {
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
  type MemoryProvenanceBinding,
} from '../src/memoryProvenance.ts';
import { skillContentDigest, skillTemplateContentDigest } from '../src/skillProvenance.ts';

function register(id: string, contentDigest: string, origin: 'system' | 'external' = 'system', parents: string[] = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.record!;
}

function binding(record: { id: string; digest: string; contentDigest: string }): MemoryProvenanceBinding {
  return { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
}

function deleteSkill() {
  return skillLibrary.induce('Delete report', [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Delete report' } },
  ])!;
}

test('skill library provenance: exact binding survives outcome counters and semantic reinforcement clears it', () => {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  resetMemoryProvenanceForTests();
  const skill = deleteSkill();
  const provenance = binding(register(`skill-${skill.id}`, skillContentDigest(skill)));
  assert.equal(skillLibrary.bindProvenance(skill.id, provenance), true);
  skillLibrary.recordOutcome(skill.id, true);
  assert.deepEqual(skillLibrary.get(skill.id)?.provenance, provenance);
  const reinforced = skillLibrary.induce('Delete report reviewed', skill.steps);
  assert.equal(reinforced?.id, skill.id);
  assert.equal(skillLibrary.get(skill.id)?.provenance, undefined);
});

test('skill library provenance: template merge invalidates old exact-content authority', () => {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  resetMemoryProvenanceForTests();
  const write = (text: string) => [
    { tool: 'type_text', args: { text } },
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Save report' } },
  ];
  skillLibrary.induce('Write Alice', write('Alice'));
  skillLibrary.induce('Write Bob', write('Bob'));
  const first = skillLibrary.distillTemplates();
  assert.equal(first.created.length, 1);
  const template = first.created[0]!;
  const provenance = binding(register(`tpl-${template.id}`, skillTemplateContentDigest(template)));
  assert.equal(skillLibrary.bindTemplateProvenance(template.id, provenance), true);
  assert.deepEqual(skillLibrary.getTemplate(template.id)?.provenance, provenance);

  skillLibrary.induce('Write Carol', write('Carol'));
  const merged = skillLibrary.distillTemplates(undefined, { merge: true });
  assert.equal(merged.merged.length, 1);
  assert.equal(skillLibrary.getTemplate(template.id)?.provenance, undefined);
});

test('skill library provenance: load keeps only bindings matching current semantic content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-skill-provenance-'));
  const file = join(dir, 'skills.json');
  try {
    skillLibrary.configure(true, file, 50);
    skillLibrary.reset();
    resetMemoryProvenanceForTests();
    const skill = deleteSkill();
    const provenance = binding(register(`skill-${skill.id}`, skillContentDigest(skill)));
    assert.equal(skillLibrary.bindProvenance(skill.id, provenance), true);
    skillLibrary.get(skill.id)!.provenance = { ...provenance, contentDigest: 'f'.repeat(64) };
    skillLibrary.save();
    skillLibrary.reset();
    skillLibrary.load();
    assert.equal(skillLibrary.get(skill.id)?.provenance, undefined);
  } finally {
    skillLibrary.configure(true, '', 50);
    skillLibrary.reset();
    await rm(dir, { recursive: true, force: true });
  }
});
