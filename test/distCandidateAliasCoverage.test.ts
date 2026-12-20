import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { resolveCandidateAliases, parseCandidateAliasGroupsJson } = require('../dist/vlm/candidateAlias.js');
const { runGroundingSpine } = require('../dist/vlm/groundingSpine.js');

function box(x0: number, y0: number, x1: number, y1: number) {
  return { x0, y0, x1, y1 };
}

function grounded(label: string, bbox: any) {
  return { id: label, label, role: 'button', bbox, confidence: 0.9, source: 'vlm', center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 } };
}

async function png(): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 240, channels: 3, background: '#303030' } }).png().toBuffer();
}

test('dist candidate alias: explicit resolution is deterministic, bounded, and secret-safe', () => {
  const groups = parseCandidateAliasGroupsJson('[{"canonical":"Save","aliases":["Store"]}]');
  assert.equal(groups.ok, true);
  const resolution = resolveCandidateAliases(['Store'], groups.groups);
  assert.equal(resolution.report.applied, true);
  assert.equal(resolution.report.resolvedCandidateCount, 1);
  assert.equal(resolution.matches('Save'), true);
  assert.equal(resolution.matches('Sve'), false);
  assert.doesNotMatch(JSON.stringify(resolution.report), /Save|Store/);
});

test('dist candidate alias: aliases drive local sufficiency and preserve raw labels', async () => {
  const image = await png();
  const targetBox = box(300, 150, 380, 200);
  const reply = { elements: [grounded('Report Field', box(305, 155, 375, 195))] };
  const client = {
    configured: true,
    chatJson: async () => ({ ok: true, value: reply, raw: JSON.stringify(reply) }),
  };
  let crops = 0;
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client, verifyGate: false,
    candidateLabels: ['Target'], candidateScoped: true,
    candidateAliases: [{ canonical: 'Target', aliases: ['Report Field'] }],
    localElements: [{ label: 'Target', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' }],
    activePerception: true, maxPasses: 2, localRefinementSufficiency: true,
    crop: async () => { crops++; return image; },
  });
  assert.equal(crops, 0);
  assert.deepEqual(result.localSufficiency, {
    candidateLabelCount: 1, uniqueVlmLabelCount: 1, uniqueLocalLabelCount: 1, sufficient: true, skippedPasses: 1,
  });
  assert.deepEqual(result.rawElements.map((item: any) => item.label), ['Report Field']);
  assert.deepEqual(result.elements.map((item: any) => item.label), ['Report Field']);
  assert.deepEqual(result.elements[0].bbox, targetBox);
});

test('dist candidate alias: duplicate canonical consolidation is opt-in and preserves raw/candidate evidence', async () => {
  const image = await png();
  const targetBox = box(300, 150, 380, 200);
  const reply = { elements: [
    grounded('REPORT NAME', box(10, 150, 90, 190)),
    grounded('Report Name Field', box(305, 155, 375, 195)),
    grounded('Other', box(10, 10, 90, 50)),
  ] };
  const client = {
    configured: true,
    chatJson: async () => ({ ok: true, value: reply, raw: JSON.stringify(reply) }),
  };
  const base = {
    image, width: 400, height: 240, client, verifyGate: false,
    candidateLabels: ['Report Name Field'], candidateScoped: true,
    candidateAliases: [{ canonical: 'Report Name Field', aliases: ['REPORT NAME', 'Report Name Label'] }],
    localElements: [{ label: 'Report Name Label', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' }],
  };
  const legacy = await runGroundingSpine(base);
  assert.equal(legacy.rawElements.length, 3);
  assert.equal(legacy.candidateElements.length, 2);
  assert.equal(legacy.elements.length, 2);
  assert.equal(legacy.localRefine.duplicateGroups, undefined);
  const consolidated = await runGroundingSpine({ ...base, candidateAliasDuplicateConsolidation: true });
  assert.equal(consolidated.rawElements.length, 3);
  assert.equal(consolidated.candidateElements.length, 2);
  assert.equal(consolidated.elements.length, 1);
  assert.equal(consolidated.elements[0].label, 'Report Name Field');
  assert.deepEqual(consolidated.elements[0].bbox, targetBox);
  assert.deepEqual(consolidated.localRefine, {
    refined: 1, rolePromoted: 0, unmatchedVlm: 0, unmatchedLocal: 0, ambiguous: 0,
    duplicateGroups: 1, consolidatedGroups: 1, consolidatedElements: 1, ambiguousDuplicateGroups: 0,
  });
  assert.ok(consolidated.notes.includes('grounding-candidate-alias-consolidate:1/1/1/0'));
});

test('dist candidate alias: grounding spine filters aliases without rewriting raw evidence', async () => {
  const image = await png();
  const targetBox = box(300, 150, 380, 200);
  const reply = { elements: [grounded('Report Field', box(305, 155, 375, 195)), grounded('Other', box(10, 10, 90, 50))] };
  const client = {
    configured: true,
    chatJson: async () => ({ ok: true, value: reply, raw: JSON.stringify(reply) }),
  };
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client, verifyGate: false,
    candidateLabels: ['Target'], candidateScoped: true,
    candidateAliases: [{ canonical: 'Target', aliases: ['Report Field'] }],
    localElements: [{ label: 'Target', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' }],
  });
  assert.deepEqual(result.rawElements.map((item: any) => item.label).sort(), ['Other', 'Report Field']);
  assert.deepEqual(result.candidateElements.map((item: any) => item.label), ['Report Field']);
  assert.deepEqual(result.elements.map((item: any) => item.label), ['Report Field']);
  assert.deepEqual(result.elements[0].bbox, targetBox);
  assert.equal(result.candidateAlias.applied, true);
  assert.ok(result.notes.includes('grounding-candidate-alias:1'));
});
