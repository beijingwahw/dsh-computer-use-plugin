import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { Bbox } from '../src/vlm/codec.ts';
import type { GroundedElement } from '../src/vlm/grounding.ts';
import type { LocalElement } from '../src/vlm/arbitration.ts';
import type { StructuredVisionPort, VisionChatRequest } from '../src/vlm/providers/types.ts';
import { runGroundingSpine } from '../src/vlm/groundingSpine.ts';

async function solidPng(width = 400, height = 240): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
}

function element(label: string, bbox: Bbox, confidence = 0.9): GroundedElement {
  return {
    id: 'v1',
    label,
    role: 'button',
    bbox,
    center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    confidence,
    source: 'vlm',
  };
}

function scriptedClient(replies: Array<{ ok: boolean; value?: unknown; error?: string }>): {
  client: StructuredVisionPort;
  requests: VisionChatRequest[];
} {
  const requests: VisionChatRequest[] = [];
  let index = 0;
  return {
    requests,
    client: {
      configured: true,
      chatJson: async <T>(req: VisionChatRequest) => {
        requests.push(req);
        const reply = replies[Math.min(index++, replies.length - 1)]!;
        return { ok: reply.ok, value: reply.value as T, error: reply.error, raw: JSON.stringify(reply.value ?? {}) };
      },
    },
  };
}

const targetBox: Bbox = { x0: 300, y0: 150, x1: 380, y1: 200 };
const localTarget: LocalElement = {
  label: 'Target',
  bbox: targetBox,
  confidence: 0.98,
  role: 'button',
  source: 'uia',
};

test('grounding spine: conservative active merge retains primary unless secondary is materially better', async () => {
  const image = await solidPng();
  const primaryBox: Bbox = { x0: 300, y0: 150, x1: 380, y1: 200 };
  const legacyFake = scriptedClient([
    { ok: true, value: { elements: [element('Target', primaryBox, 0.4)] } },
    { ok: true, value: { elements: [element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 }, 0.5)] } },
  ]);
  const legacy = await runGroundingSpine({
    image, width: 400, height: 240, client: legacyFake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(legacy.activeMerge, undefined);
  assert.notDeepEqual(legacy.rawElements[0]!.bbox, primaryBox);

  const conservativeFake = scriptedClient([
    { ok: true, value: { elements: [element('Target', primaryBox, 0.4)] } },
    { ok: true, value: { elements: [element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 }, 0.5)] } },
  ]);
  const conservative = await runGroundingSpine({
    image, width: 400, height: 240, client: conservativeFake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, conservativeActiveMerge: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.deepEqual(conservative.rawElements[0]!.bbox, primaryBox);
  assert.deepEqual(conservative.activeMerge, {
    comparisons: 1, primaryRetained: 1, secondaryAdopted: 0, secondaryAdded: 0,
    confidenceImproved: 0, locallyVerified: 0,
  });
  assert.ok(conservative.notes.includes('grounding-conservative-active-merge:1'));
  assert.ok(conservative.notes.includes('grounding-conservative-active-merge-counts:1/1/0/0/0/0'));
  assert.doesNotMatch(JSON.stringify(conservative.activeMerge), /Target/);
});

test('grounding spine: conservative active merge adopts significant confidence gains and new labels', async () => {
  const image = await solidPng();
  const primaryBox: Bbox = { x0: 300, y0: 150, x1: 380, y1: 200 };
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', primaryBox, 0.4)] } },
    { ok: true, value: { elements: [
      element('Target', { x0: 5, y0: 5, x1: 25, y1: 25 }, 0.95),
      element('Other', { x0: 30, y0: 5, x1: 50, y1: 25 }, 0.9),
    ] } },
  ]);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], activePerception: true, conservativeActiveMerge: true, maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.rawElements.length, 2);
  assert.deepEqual(result.activeMerge, {
    comparisons: 1, primaryRetained: 0, secondaryAdopted: 1, secondaryAdded: 1,
    confidenceImproved: 1, locallyVerified: 0,
  });
  assert.ok(result.notes.includes('grounding-conservative-active-merge-counts:1/0/1/1/1/0'));
});

test('grounding spine: conservative active merge accepts unique local verification without a confidence gain', async () => {
  const image = await solidPng();
  const wrongBox: Bbox = { x0: 10, y0: 10, x1: 90, y1: 50 };
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [element('Target', wrongBox, 0.4)] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget],
    activePerception: true, conservativeActiveMerge: true, maxPasses: 2,
    crop: async (_image, roi) => {
      replies[1]!.value = { elements: [element('Target', {
        x0: targetBox.x0 - roi.x0, y0: targetBox.y0 - roi.y0,
        x1: targetBox.x1 - roi.x0, y1: targetBox.y1 - roi.y0,
      }, 0.4)] };
      return image;
    },
  });
  assert.deepEqual(result.rawElements[0]!.bbox, targetBox);
  assert.deepEqual(result.activeMerge, {
    comparisons: 1, primaryRetained: 0, secondaryAdopted: 1, secondaryAdded: 0,
    confidenceImproved: 0, locallyVerified: 1,
  });
  assert.ok(result.notes.includes('grounding-conservative-active-merge-counts:1/0/1/0/0/1'));
});

test('grounding spine: default single pass matches direct grounding plus local refinement', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: true, value: { elements: [element('Target', { x0: 305, y0: 155, x1: 375, y1: 195 })] } }]);
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 240,
    client: fake.client,
    verifyGate: false,
    candidateLabels: ['Target'],
    localElements: [localTarget],
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 1);
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(result.elements[0]!.bbox, targetBox);
  assert.equal(result.localRefine?.refined, 1);
  assert.deepEqual(result.unresolvedLabels, []);
});

test('grounding spine: OCR exact-label anchors are opt-in and never resolve ambiguous labels', async () => {
  const image = await solidPng(400, 400);
  const vlmBox: Bbox = { x0: 285, y0: 215, x1: 335, y1: 255 };
  const ocrBox: Bbox = { x0: 301, y0: 254, x1: 365, y1: 267 };
  const ocr: LocalElement = { label: 'TARGET', bbox: ocrBox, confidence: 0.96, source: 'ocr' };
  const legacyFake = scriptedClient([{ ok: true, value: { elements: [element('TARGET', vlmBox)] } }]);
  const legacy = await runGroundingSpine({
    image, width: 400, height: 400, client: legacyFake.client, verifyGate: false,
    candidateLabels: ['TARGET'], localElements: [ocr],
  });
  assert.deepEqual(legacy.elements[0]!.bbox, vlmBox);
  assert.equal(legacy.localRefine, undefined);

  const anchoredFake = scriptedClient([{ ok: true, value: { elements: [element('TARGET', vlmBox)] } }]);
  const anchored = await runGroundingSpine({
    image, width: 400, height: 400, client: anchoredFake.client, verifyGate: false,
    candidateLabels: ['TARGET'], localElements: [ocr], ocrAnchorRefinement: true,
  });
  assert.deepEqual(anchored.elements[0]!.bbox, ocrBox);
  assert.equal(anchored.localRefine?.refined, 1);
  assert.ok(anchored.notes.includes('grounding-ocr-anchor-refinement:1'));

  const ambiguousFake = scriptedClient([{ ok: true, value: { elements: [element('TARGET', vlmBox)] } }]);
  const ambiguous = await runGroundingSpine({
    image, width: 400, height: 400, client: ambiguousFake.client, verifyGate: false,
    candidateLabels: ['TARGET'], localElements: [ocr, { ...ocr, bbox: { x0: 310, y0: 250, x1: 370, y1: 270 } }],
    ocrAnchorRefinement: true,
  });
  assert.deepEqual(ambiguous.elements[0]!.bbox, vlmBox);
  assert.equal(ambiguous.localRefine?.ambiguous, 1);
});

test('grounding spine: candidate scope is opt-in and preserves unfiltered raw evidence', async () => {
  const image = await solidPng();
  const reply = { elements: [
    element('TARGET', { x0: 305, y0: 155, x1: 375, y1: 195 }),
    element('Q4 REPORT', { x0: 10, y0: 10, x1: 90, y1: 50 }),
  ] };
  const unfilteredFake = scriptedClient([{ ok: true, value: reply }]);
  const unfiltered = await runGroundingSpine({
    image, width: 400, height: 240, client: unfilteredFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements: [localTarget],
  });
  assert.deepEqual(unfiltered.rawElements.map(item => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.deepEqual(unfiltered.elements.map(item => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.equal(unfiltered.candidateElements, undefined);
  assert.equal(unfiltered.candidateFilter, undefined);
  assert.ok(!unfiltered.notes.some(note => note.includes('candidate-scope')));

  const scopedFake = scriptedClient([{ ok: true, value: reply }]);
  const scoped = await runGroundingSpine({
    image, width: 400, height: 240, client: scopedFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements: [localTarget], candidateScoped: true,
  });
  assert.deepEqual(scoped.rawElements.map(item => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.deepEqual(scoped.candidateElements?.map(item => item.label), ['TARGET']);
  assert.deepEqual(scoped.candidateElements?.[0]?.bbox, { x0: 305, y0: 155, x1: 375, y1: 195 });
  assert.deepEqual(scoped.candidateFilter, { candidateLabelCount: 1, inputCount: 2, outputCount: 1, removedCount: 1 });
  assert.deepEqual(scoped.elements.map(item => item.label), ['TARGET']);
  assert.deepEqual(scoped.elements[0]?.bbox, targetBox);
  assert.ok(scoped.notes.includes('grounding-candidate-scope:1'));
  assert.ok(scoped.notes.includes('grounding-candidate-scope-removed:1'));
  assert.doesNotMatch(JSON.stringify(scoped.candidateFilter), /TARGET|Q4 REPORT/);
});

test('grounding spine: explicit candidate aliases filter without rewriting raw labels', async () => {
  const image = await solidPng();
  const reply = { elements: [
    element('Report Field', { x0: 305, y0: 155, x1: 375, y1: 195 }),
    element('Other', { x0: 10, y0: 10, x1: 90, y1: 50 }),
  ] };
  const fake = scriptedClient([{ ok: true, value: reply }]);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], candidateScoped: true,
    candidateAliases: [{ canonical: 'Target', aliases: ['Report Field'] }],
  });
  assert.deepEqual(result.rawElements.map(item => item.label).sort(), ['Other', 'Report Field']);
  assert.deepEqual(result.candidateElements?.map(item => item.label), ['Report Field']);
  assert.deepEqual(result.elements.map(item => item.label), ['Report Field']);
  assert.deepEqual(result.elements[0]?.bbox, targetBox);
  assert.equal(result.elements[0]?.role, 'button');
  assert.deepEqual(result.candidateFilter, { candidateLabelCount: 1, inputCount: 2, outputCount: 1, removedCount: 1 });
  assert.equal(result.candidateAlias?.applied, true);
  assert.equal(result.candidateAlias?.resolvedCandidateCount, 1);
  assert.ok(result.notes.includes('grounding-candidate-alias:1'));
  assert.doesNotMatch(JSON.stringify(result.candidateAlias), /Target|Report Field|Other/);
});

test('grounding spine: canonical local keys and opt-in duplicate consolidation preserve raw/candidate evidence', async () => {
  const image = await solidPng();
  const reply = { elements: [
    { ...element('REPORT NAME', { x0: 10, y0: 150, x1: 90, y1: 190 }, 0.8), id: 'alias' },
    { ...element('Report Name Field', { x0: 305, y0: 155, x1: 375, y1: 195 }, 0.9), id: 'canonical' },
    element('Other', { x0: 10, y0: 10, x1: 90, y1: 50 }),
  ] };
  const local: LocalElement = {
    label: 'Report Name Label', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia',
  };
  const candidateAliases = [{ canonical: 'Report Name Field', aliases: ['REPORT NAME', 'Report Name Label'] }];
  const legacyFake = scriptedClient([{ ok: true, value: reply }]);
  const legacy = await runGroundingSpine({
    image, width: 400, height: 240, client: legacyFake.client, verifyGate: false,
    candidateLabels: ['Report Name Field'], localElements: [local], candidateScoped: true,
    candidateAliases,
  });
  assert.equal(legacy.rawElements.length, 3);
  assert.equal(legacy.candidateElements?.length, 2);
  assert.equal(legacy.elements.length, 2);
  assert.equal(legacy.localRefine?.duplicateGroups, undefined);
  assert.ok(!legacy.notes.some(note => note.includes('candidate-alias-consolidate')));

  const consolidatedFake = scriptedClient([{ ok: true, value: reply }]);
  const consolidated = await runGroundingSpine({
    image, width: 400, height: 240, client: consolidatedFake.client, verifyGate: false,
    candidateLabels: ['Report Name Field'], localElements: [local], candidateScoped: true,
    candidateAliases, candidateAliasDuplicateConsolidation: true,
  });
  assert.equal(consolidated.rawElements.length, 3);
  assert.deepEqual(consolidated.candidateElements?.map(item => item.label).sort(), ['REPORT NAME', 'Report Name Field']);
  assert.equal(consolidated.elements.length, 1);
  assert.equal(consolidated.elements[0]?.label, 'Report Name Field');
  assert.deepEqual(consolidated.elements[0]?.bbox, targetBox);
  assert.equal(consolidated.elements[0]?.role, 'button');
  assert.deepEqual(consolidated.localRefine, {
    refined: 1,
    rolePromoted: 0,
    unmatchedVlm: 0,
    unmatchedLocal: 0,
    ambiguous: 0,
    duplicateGroups: 1,
    consolidatedGroups: 1,
    consolidatedElements: 1,
    ambiguousDuplicateGroups: 0,
  });
  assert.ok(consolidated.notes.includes('grounding-candidate-alias-consolidate:1/1/1/0'));
  assert.doesNotMatch(JSON.stringify(consolidated.localRefine), /Report Name|REPORT NAME|Other/);
});

test('grounding spine: candidate aliases drive local sufficiency without rewriting raw labels', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: true, value: { elements: [
    element('Report Field', { x0: 305, y0: 155, x1: 375, y1: 195 }),
  ] } }]);
  let crops = 0;
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], candidateScoped: true,
    candidateAliases: [{ canonical: 'Target', aliases: ['Report Field'] }],
    activePerception: true, maxPasses: 2, localRefinementSufficiency: true,
    crop: async () => { crops++; return image; },
  });
  assert.equal(fake.requests.length, 1);
  assert.equal(crops, 0);
  assert.deepEqual(result.localSufficiency, {
    candidateLabelCount: 1, uniqueVlmLabelCount: 1, uniqueLocalLabelCount: 1, sufficient: true, skippedPasses: 1,
  });
  assert.deepEqual(result.rawElements.map(item => item.label), ['Report Field']);
  assert.deepEqual(result.elements.map(item => item.label), ['Report Field']);
  assert.deepEqual(result.elements[0]?.bbox, targetBox);
});

test('grounding spine: candidate aliases guide active ROI planning to the missing canonical target', async () => {
  const image = await solidPng(800, 600);
  const alpha: LocalElement = { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 140, y1: 140 }, confidence: 0.98, role: 'button', source: 'uia' };
  const beta: LocalElement = { label: 'Beta', bbox: { x0: 180, y0: 110, x1: 220, y1: 150 }, confidence: 0.98, role: 'button', source: 'uia' };
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [element('First Field', alpha.bbox)] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta], candidateScoped: true,
    candidateAliases: [{ canonical: 'Alpha', aliases: ['First Field'] }],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    crop: async (_image, roi) => {
      crops.push(roi);
      replies[1]!.value = { elements: [element('Beta', {
        x0: beta.bbox.x0 - roi.x0, y0: beta.bbox.y0 - roi.y0,
        x1: beta.bbox.x1 - roi.x0, y1: beta.bbox.y1 - roi.y0,
      })] };
      return image;
    },
  });
  assert.equal(crops.length, 1);
  assert.equal(result.passes[1]?.reason, 'missing-label');
  assert.deepEqual(result.passes[1]?.plan?.targets.map(target => target.label), ['beta']);
  assert.deepEqual(result.rawElements.map(item => item.label).sort(), ['Beta', 'First Field']);
  assert.deepEqual(result.elements.map(item => item.label).sort(), ['Beta', 'First Field']);
  assert.equal(result.candidateAlias?.applied, true);
});

test('grounding spine: conflicting candidate aliases disable sufficiency and keep exact active perception', async () => {
  const image = await solidPng();
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [element('Report Field', { x0: 305, y0: 155, x1: 375, y1: 195 })] } },
    { ok: true, value: { elements: [element('Target', targetBox)] } },
  ];
  const fake = scriptedClient(replies);
  let crops = 0;
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], candidateScoped: true,
    candidateAliases: [
      { canonical: 'Target', aliases: ['Report Field'] },
      { canonical: 'Export', aliases: ['Report Field'] },
    ],
    activePerception: true, maxPasses: 2, localRefinementSufficiency: true,
    crop: async () => { crops++; return image; },
  });
  assert.equal(fake.requests.length, 2);
  assert.equal(crops, 1);
  assert.equal(result.candidateAlias?.applied, false);
  assert.equal(result.passes.length, 2);
  assert.equal(result.localSufficiency?.skippedPasses, 0);
});

test('grounding spine: unresolved aliases return the original candidate label', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: true, value: { elements: [element('Other', targetBox)] } }]);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Store'], candidateScoped: true,
    candidateAliases: [{ canonical: 'Save', aliases: ['Store'] }],
  });
  assert.deepEqual(result.unresolvedLabels, ['Store']);
});

test('grounding spine: conflicting candidate aliases disable filtering and preserve exact fallback', async () => {
  const image = await solidPng();
  const reply = { elements: [
    element('Target', { x0: 305, y0: 155, x1: 375, y1: 195 }),
    element('Shared', { x0: 10, y0: 10, x1: 90, y1: 50 }),
  ] };
  const fake = scriptedClient([{ ok: true, value: reply }]);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [localTarget], candidateScoped: true,
    candidateAliases: [
      { canonical: 'Target', aliases: ['Shared'] },
      { canonical: 'Export', aliases: ['Shared'] },
    ],
  });
  assert.deepEqual(result.candidateElements?.map(item => item.label).sort(), ['Shared', 'Target']);
  assert.deepEqual(result.candidateFilter, { candidateLabelCount: 1, inputCount: 2, outputCount: 2, removedCount: 0 });
  assert.equal(result.candidateAlias?.applied, false);
  assert.ok(result.notes.includes('grounding-candidate-alias-noop:1'));
});

test('grounding spine: candidate scope without valid labels is a no-op', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: true, value: { elements: [element('Target', targetBox)] } }]);
  const result = await runGroundingSpine({
    image, width: 400, height: 240, client: fake.client, verifyGate: false,
    candidateLabels: ['', '   '], candidateScoped: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.candidateElements, undefined);
  assert.equal(result.candidateFilter, undefined);
  assert.deepEqual(result.rawElements.map(item => item.label), ['Target']);
  assert.ok(!result.notes.some(note => note.includes('candidate-scope')));
});

test('grounding spine: candidate scope filters the merged multi-pass result before local refinement', async () => {
  const image = await solidPng(800, 600);
  const alpha: LocalElement = { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 140, y1: 140 }, confidence: 0.98, role: 'button', source: 'uia' };
  const beta: LocalElement = { label: 'Beta', bbox: { x0: 180, y0: 110, x1: 220, y1: 150 }, confidence: 0.98, role: 'button', source: 'uia' };
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [element('Alpha', alpha.bbox), element('Extra One', { x0: 0, y0: 0, x1: 20, y1: 20 })] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, maxPasses: 2, candidateScoped: true,
    crop: async (_image, roi) => {
      replies[1]!.value = { elements: [
        element('Beta', { x0: beta.bbox.x0 - roi.x0, y0: beta.bbox.y0 - roi.y0, x1: beta.bbox.x1 - roi.x0, y1: beta.bbox.y1 - roi.y0 }),
        element('Extra Two', { x0: 0, y0: 0, x1: 20, y1: 20 }),
      ] };
      return image;
    },
  });
  assert.equal(result.passes.length, 2);
  assert.deepEqual(result.rawElements.map(item => item.label).sort(), ['Alpha', 'Beta', 'Extra One', 'Extra Two']);
  assert.deepEqual(result.candidateElements?.map(item => item.label).sort(), ['Alpha', 'Beta']);
  assert.deepEqual(result.candidateFilter, { candidateLabelCount: 2, inputCount: 4, outputCount: 2, removedCount: 2 });
  assert.deepEqual(result.elements.map(item => item.label).sort(), ['Alpha', 'Beta']);
  assert.deepEqual(result.unresolvedLabels, []);
});

test('grounding spine: declareSize=false preserves encoded prompting and source backmapping', async () => {
  const image = await solidPng(3200, 1600);
  const fake = scriptedClient([{ ok: true, value: { elements: [element('Save', { x0: 744, y0: 362, x1: 824, y1: 422 })] } }]);
  const result = await runGroundingSpine({
    image,
    width: 3200,
    height: 1600,
    client: fake.client,
    verifyGate: false,
    declareSize: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 1);
  assert.deepEqual(result.elements[0]!.bbox, { x0: 1518, y0: 739, x1: 1682, y1: 861 });
});

test('grounding spine: active perception crops a missing local target and refines the ROI reply', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [element('Target', { x0: 10, y0: 10, x1: 70, y1: 40 })] } },
  ]);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 240,
    client: fake.client,
    verifyGate: false,
    candidateLabels: ['Target'],
    localElements: [localTarget],
    activePerception: true,
    maxPasses: 2,
    crop: async (_image, roi) => {
      crops.push(roi);
      return image;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 2);
  assert.equal(fake.requests.length, 2);
  assert.deepEqual(crops, [{ x0: 280, y0: 137, x1: 400, y1: 213 }]);
  assert.equal(result.passes[1]!.reason, 'missing-label');
  assert.deepEqual(result.elements[0]!.bbox, targetBox);
  assert.ok(result.notes.includes('grounding-active-perception:1'));
  assert.deepEqual(result.unresolvedLabels, []);
});

test('grounding spine: local disagreement triggers active perception before refinement', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', { x0: 0, y0: 0, x1: 20, y1: 20 }, 0.95)] } },
    { ok: true, value: { elements: [element('Target', { x0: 20, y0: 20, x1: 80, y1: 50 }, 0.95)] } },
  ]);
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 240,
    client: fake.client,
    verifyGate: false,
    candidateLabels: ['Target'],
    localElements: [localTarget],
    activePerception: true,
    maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 2);
  assert.equal(result.passes[1]!.reason, 'local-disagreement');
  assert.equal(result.rawElements.length, 1);
  assert.deepEqual(result.elements[0]!.bbox, targetBox);
});

test('grounding spine: active perception is opt-in and bounded', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: true, value: { elements: [] } }]);
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 240,
    client: fake.client,
    verifyGate: false,
    candidateLabels: ['Target'],
    localElements: [localTarget],
    maxPasses: 3,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 1);
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(result.unresolvedLabels, ['Target']);
  assert.ok(result.notes.includes('grounding-unresolved-labels:1'));
});

test('grounding spine: optional active-pass failure preserves the primary result', async () => {
  const image = await solidPng();
  const fake = scriptedClient([
    { ok: true, value: { elements: [element('Target', targetBox, 0.4)] } },
    { ok: false, error: 'optional pass failed' },
  ]);
  const result = await runGroundingSpine({
    image,
    width: 400,
    height: 240,
    client: fake.client,
    verifyGate: false,
    candidateLabels: ['Target'],
    localElements: [localTarget],
    activePerception: true,
    maxPasses: 2,
    crop: async () => image,
  });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 2);
  assert.equal(result.passes[1]!.result.ok, false);
  assert.deepEqual(result.elements[0]!.bbox, targetBox);
});

test('grounding spine: initial failure is fail-closed and invalid input never calls the model', async () => {
  const image = await solidPng();
  const fake = scriptedClient([{ ok: false, error: 'model down' }]);
  const failed = await runGroundingSpine({ image, width: 400, height: 240, client: fake.client, verifyGate: false });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.elements, []);
  assert.equal(failed.error, 'model down');
  const before = fake.requests.length;
  const invalid = await runGroundingSpine({ image: Buffer.alloc(0), width: 0, height: 0, client: fake.client });
  assert.equal(invalid.ok, false);
  assert.equal(fake.requests.length, before);
});

test('grounding spine: local refinement sufficiency is opt-in and skips redundant ROI passes', async () => {
  const image = await solidPng();
  const reply = { elements: [
    element('TARGET', { x0: 10, y0: 10, x1: 90, y1: 50 }),
    element('Q4 REPORT', { x0: 120, y0: 10, x1: 200, y1: 50 }),
  ] };
  const legacyFake = scriptedClient([{ ok: true, value: reply }, { ok: true, value: { elements: [] } }]);
  let legacyCrops = 0;
  const legacy = await runGroundingSpine({
    image, width: 400, height: 240, client: legacyFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements: [localTarget],
    activePerception: true, maxPasses: 2,
    crop: async () => { legacyCrops++; return image; },
  });
  assert.equal(legacyFake.requests.length, 2);
  assert.equal(legacyCrops, 1);
  assert.equal(legacy.localSufficiency, undefined);

  const scopedFake = scriptedClient([{ ok: true, value: reply }]);
  let scopedCrops = 0;
  const scoped = await runGroundingSpine({
    image, width: 400, height: 240, client: scopedFake.client, verifyGate: false,
    candidateLabels: [' Target '], localElements: [localTarget],
    activePerception: true, maxPasses: 2, candidateScoped: true, localRefinementSufficiency: true,
    crop: async () => { scopedCrops++; return image; },
  });
  assert.equal(scopedFake.requests.length, 1);
  assert.equal(scopedCrops, 0);
  assert.deepEqual(scoped.rawElements.map(item => item.label).sort(), ['Q4 REPORT', 'TARGET']);
  assert.deepEqual(scoped.candidateElements?.map(item => item.label), ['TARGET']);
  assert.deepEqual(scoped.elements.map(item => item.label), ['TARGET']);
  assert.deepEqual(scoped.elements[0]?.bbox, targetBox);
  assert.deepEqual(scoped.localSufficiency, {
    candidateLabelCount: 1, uniqueVlmLabelCount: 1, uniqueLocalLabelCount: 1, sufficient: true, skippedPasses: 1,
  });
  assert.ok(scoped.notes.includes('grounding-local-sufficiency:1'));
  assert.ok(scoped.notes.includes('grounding-local-sufficiency-skip:1'));
});

test('grounding spine: local refinement sufficiency skips a shared ROI when all targets are uniquely grounded', async () => {
  const image = await solidPng(800, 600);
  const alpha: LocalElement = { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 140, y1: 140 }, confidence: 0.98, role: 'button', source: 'uia' };
  const beta: LocalElement = { label: 'Beta', bbox: { x0: 180, y0: 110, x1: 220, y1: 150 }, confidence: 0.98, role: 'button', source: 'uia' };
  const reply = { elements: [
    element('Alpha', { x0: 0, y0: 0, x1: 20, y1: 20 }),
    element('Beta', { x0: 30, y0: 0, x1: 50, y1: 20 }),
  ] };
  const legacyFake = scriptedClient([{ ok: true, value: reply }, { ok: true, value: { elements: [] } }]);
  let legacyCrops = 0;
  const legacy = await runGroundingSpine({
    image, width: 800, height: 600, client: legacyFake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    crop: async () => { legacyCrops++; return image; },
  });
  assert.equal(legacyCrops, 1);
  assert.equal(legacy.passes[1]?.reason, 'shared-multi-target');

  const fake = scriptedClient([{ ok: true, value: reply }]);
  let crops = 0;
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2, localRefinementSufficiency: true,
    crop: async () => { crops++; return image; },
  });
  assert.equal(fake.requests.length, 1);
  assert.equal(crops, 0);
  assert.deepEqual(result.localSufficiency, {
    candidateLabelCount: 2, uniqueVlmLabelCount: 2, uniqueLocalLabelCount: 2, sufficient: true, skippedPasses: 1,
  });
  assert.deepEqual(result.elements.map(item => [item.label, item.bbox]), [
    ['Alpha', alpha.bbox], ['Beta', beta.bbox],
  ]);
  assert.ok(!result.notes.includes('grounding-active-roi-shared:1'));
});

test('grounding spine: local refinement sufficiency does not skip when a candidate is missing', async () => {
  const image = await solidPng(800, 600);
  const alpha: LocalElement = { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 140, y1: 140 }, confidence: 0.98, role: 'button', source: 'uia' };
  const beta: LocalElement = { label: 'Beta', bbox: { x0: 180, y0: 110, x1: 220, y1: 150 }, confidence: 0.98, role: 'button', source: 'uia' };
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [element('Alpha', alpha.bbox)] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, maxPasses: 2, localRefinementSufficiency: true,
    crop: async (_image, roi) => {
      replies[1]!.value = { elements: [element('Beta', {
        x0: beta.bbox.x0 - roi.x0, y0: beta.bbox.y0 - roi.y0,
        x1: beta.bbox.x1 - roi.x0, y1: beta.bbox.y1 - roi.y0,
      })] };
      return image;
    },
  });
  assert.equal(fake.requests.length, 2);
  assert.deepEqual(result.localSufficiency, {
    candidateLabelCount: 2, uniqueVlmLabelCount: 2, uniqueLocalLabelCount: 2, sufficient: true, skippedPasses: 0,
  });
  assert.deepEqual(result.elements.map(item => item.label).sort(), ['Alpha', 'Beta']);
});

test('grounding spine: active ROI planner shares one crop for multiple missing targets while legacy selects one', async () => {
  const image = await solidPng(800, 600);
  const alpha: LocalElement = { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 140, y1: 140 }, confidence: 0.98, role: 'button', source: 'uia' };
  const beta: LocalElement = { label: 'Beta', bbox: { x0: 180, y0: 110, x1: 220, y1: 150 }, confidence: 0.98, role: 'button', source: 'uia' };
  const legacyCrops: Bbox[] = [];
  const legacyFake = scriptedClient([{ ok: true, value: { elements: [] } }, { ok: true, value: { elements: [] } }]);
  const legacy = await runGroundingSpine({
    image, width: 800, height: 600, client: legacyFake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, maxPasses: 2,
    crop: async (_image, roi) => { legacyCrops.push(roi); return image; },
  });
  assert.equal(legacyCrops.length, 1);
  assert.equal(legacy.passes[1]?.plan, undefined);
  assert.equal(legacyCrops[0]!.x0 <= alpha.bbox.x0 && legacyCrops[0]!.x1 >= alpha.bbox.x1, true);
  assert.equal(legacyCrops[0]!.x0 <= beta.bbox.x0 && legacyCrops[0]!.x1 >= beta.bbox.x1, false);

  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Alpha', 'Beta'], localElements: [alpha, beta],
    activePerception: true, activeRoiPlanner: true, maxPasses: 2,
    crop: async (_image, roi) => {
      crops.push(roi);
      replies[1]!.value = { elements: [
        element('Alpha', { x0: alpha.bbox.x0 - roi.x0, y0: alpha.bbox.y0 - roi.y0, x1: alpha.bbox.x1 - roi.x0, y1: alpha.bbox.y1 - roi.y0 }),
        element('Beta', { x0: beta.bbox.x0 - roi.x0, y0: beta.bbox.y0 - roi.y0, x1: beta.bbox.x1 - roi.x0, y1: beta.bbox.y1 - roi.y0 }),
      ] };
      return image;
    },
  });
  assert.equal(crops.length, 1);
  assert.equal(result.passes[1]?.reason, 'shared-multi-target');
  assert.equal(result.passes[1]?.plan?.targets.length, 2);
  assert.equal(crops[0]!.x0 <= alpha.bbox.x0 && crops[0]!.x1 >= alpha.bbox.x1, true);
  assert.equal(crops[0]!.x0 <= beta.bbox.x0 && crops[0]!.x1 >= beta.bbox.x1, true);
  assert.deepEqual(result.elements.map(item => item.label).sort(), ['Alpha', 'Beta']);
  assert.ok(result.notes.includes('grounding-active-roi-planner:1'));
  assert.ok(result.notes.includes('grounding-active-roi-shared:1'));
});

test('grounding spine: active ROI planner composes nested crop offsets across three passes', async () => {
  const image = await solidPng(800, 600);
  const targetBox: Bbox = { x0: 300, y0: 150, x1: 380, y1: 200 };
  const target: LocalElement = { label: 'Target', bbox: targetBox, confidence: 0.98, role: 'button', source: 'uia' };
  const replies: Array<{ ok: boolean; value?: unknown; error?: string }> = [
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
    { ok: true, value: { elements: [] } },
  ];
  const fake = scriptedClient(replies);
  const crops: Bbox[] = [];
  const result = await runGroundingSpine({
    image, width: 800, height: 600, client: fake.client, verifyGate: false,
    candidateLabels: ['Target'], localElements: [target],
    activePerception: true, activeRoiPlanner: true, maxPasses: 3,
    crop: async (_image, roi) => {
      crops.push(roi);
      if (crops.length === 2) {
        const absoluteOrigin = { x: crops[0]!.x0 + crops[1]!.x0, y: crops[0]!.y0 + crops[1]!.y0 };
        replies[2]!.value = { elements: [element('Target', {
          x0: targetBox.x0 - absoluteOrigin.x, y0: targetBox.y0 - absoluteOrigin.y,
          x1: targetBox.x1 - absoluteOrigin.x, y1: targetBox.y1 - absoluteOrigin.y,
        })] };
      }
      return image;
    },
  });
  assert.equal(crops.length, 2);
  assert.equal(result.passes.length, 3);
  assert.deepEqual(result.passes[2]?.roi, {
    x0: crops[0]!.x0 + crops[1]!.x0, y0: crops[0]!.y0 + crops[1]!.y0,
    x1: crops[0]!.x0 + crops[1]!.x1, y1: crops[0]!.y0 + crops[1]!.y1,
  });
  assert.deepEqual(result.rawElements[0]?.bbox, targetBox);
});
