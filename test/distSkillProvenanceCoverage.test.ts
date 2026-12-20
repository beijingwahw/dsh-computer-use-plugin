import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDistProbe } from './lib/distProbe.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MemoryProvenanceLedger,
  memoryProvenanceLedger,
  resetMemoryProvenance,
} = require('../dist/memoryProvenance.js');
const {
  authorizeSkillProvenance,
  skillContentDigest,
} = require('../dist/skillProvenance.js');

const CONFIG = { dangerPatterns: 'delete,删除', riskPatterns: 'password,密码' };
const CONTENT = 'a'.repeat(64);

function skill(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'skill-1',
    description: 'Delete report',
    steps: [{ tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Delete report' } }],
    successCount: 1,
    attemptCount: 1,
    createdAt: 100,
    lastUsedAt: 100,
    ...overrides,
  };
}

test('dist skill provenance: published core digest and authority are deterministic', () => {
  resetMemoryProvenance();
  const value: any = skill();
  const contentDigest = skillContentDigest(value as never);
  assert.equal(contentDigest, skillContentDigest(skill({ successCount: 99, lastUsedAt: 999 }) as never));
  const trusted = memoryProvenanceLedger.register({
    version: 1, id: 'trusted', origin: 'system', parents: [], contentDigest, createdAt: 100, evidenceRefs: [],
  }).record;
  const external = memoryProvenanceLedger.register({
    version: 1, id: 'external', origin: 'external', parents: [], contentDigest, createdAt: 100, evidenceRefs: [],
  }).record;
  assert.equal(authorizeSkillProvenance({ skill: value as never, steps: value.steps as never, config: CONFIG }).reasonCode, 'provenance-missing');
  value.provenance = { nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest };
  assert.equal(authorizeSkillProvenance({ skill: value as never, steps: value.steps as never, config: CONFIG }).reasonCode, 'allowed');
  value.provenance = { nodeId: external.id, nodeDigest: external.digest, contentDigest };
  assert.equal(authorizeSkillProvenance({ skill: value as never, steps: value.steps as never, config: CONFIG }).reasonCode, 'external-ancestry');
  value.provenance = { nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest: 'f'.repeat(64) };
  assert.equal(authorizeSkillProvenance({ skill: value as never, steps: value.steps as never, config: CONFIG }).reasonCode, 'memory-content-mismatch');
});

test('dist skill provenance: published library binds exact content and invalidates semantic changes', () => {
  const libraryUrl = new URL('../dist/skillLibrary.js', import.meta.url).href;
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const provenanceUrl = new URL('../dist/skillProvenance.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    const { skillLibrary } = await import(${JSON.stringify(libraryUrl)});
    const { memoryProvenanceLedger, resetMemoryProvenance } = await import(${JSON.stringify(memoryUrl)});
    const { authorizeSkillProvenance, skillContentDigest } = await import(${JSON.stringify(provenanceUrl)});
    const config = { dangerPatterns: 'delete,删除', riskPatterns: 'password,密码' };
    skillLibrary.configure(true, '', 50);
    skillLibrary.reset();
    resetMemoryProvenance();
    const skill = skillLibrary.induce('Delete report', [{
      tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: 'Delete report' },
    }]);
    assert.ok(skill);
    const contentDigest = skillContentDigest(skill);
    const trusted = memoryProvenanceLedger.register({
      version: 1, id: 'trusted', origin: 'system', parents: [], contentDigest, createdAt: 100, evidenceRefs: [],
    }).record;
    assert.equal(skillLibrary.bindProvenance(skill.id, {
      nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest,
    }), true);
    assert.equal(authorizeSkillProvenance({ skill, steps: skill.steps, config }).reasonCode, 'allowed');
    skillLibrary.induce('Delete report revised', skill.steps);
    assert.equal(skillLibrary.get(skill.id).provenance, undefined);
    assert.doesNotMatch(JSON.stringify(memoryProvenanceLedger.snapshot()), /Delete report/);
  `);
});
