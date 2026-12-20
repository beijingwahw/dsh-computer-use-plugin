import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const {
  clampBbox, groundElements, iouBbox, nmsElements, resetVerifyGateBudget,
  _resetGroundingCache_forTest,
} = require('../dist/vlm/grounding.js');

async function png(width = 320, height = 180): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
}

function port(reply: () => any) {
  const requests: any[] = [];
  return {
    requests,
    client: {
      configured: true,
      chatJson: async (req: any) => {
        requests.push(req);
        const value = reply();
        return { ok: true, value, raw: JSON.stringify(value) };
      },
    },
  };
}

function el(label: string, bbox: any, confidence: any = 0.9, role: any = 'button') {
  return { id: 'raw', label, role, bbox, confidence };
}

test('dist grounding coverage: geometry helpers and NMS preserve conservative deterministic behavior', () => {
  assert.deepEqual(clampBbox({ x0: -5, y0: -1, x1: 500, y1: 500 }, 100, 80), { x0: 0, y0: 0, x1: 100, y1: 80 });
  assert.equal(iouBbox({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 5, y0: 5, x1: 15, y1: 15 }), 1 / 7);
  assert.equal(iouBbox({ x0: 0, y0: 0, x1: 0, y1: 10 }, { x0: 0, y0: 0, x1: 10, y1: 10 }), 0);
  const deduped = nmsElements([
    { id: 'outer', bbox: { x0: 0, y0: 0, x1: 100, y1: 100 } },
    { id: 'inner', bbox: { x0: 20, y0: 20, x1: 40, y1: 40 } },
    { id: 'duplicate', bbox: { x0: 21, y0: 21, x1: 41, y1: 41 } },
    { id: 'degenerate', bbox: { x0: 1, y0: 1, x1: 1, y1: 1 } },
  ]);
  assert.deepEqual(deduped.map((item: any) => item.id), ['inner']);
  assert.deepEqual(nmsElements(null as never), []);
});

test('dist grounding coverage: original coordinates sanitize dialect, clamp values, and deduplicate', async () => {
  const image = await png();
  const fake = port(() => ({ elements: [
    el('Save', [10, 10, 90, 50], 1.7),
    el('Save', { x0: 11, y0: 11, x1: 91, y1: 51 }, -1),
    el('', [-20, -20, 500, 500], 'bad', ''),
    el('Broken', [1, 2, 3], 0.9),
    null,
  ] }));
  const result = await groundElements(image, { client: fake.client, width: 320, height: 180, verifyGate: false });
  assert.equal(result.ok, true);
  assert.equal(result.coordinateSpace, 'original');
  assert.equal(result.elements.length, 1);
  assert.equal(result.elements[0].label, 'Save');
  assert.equal(result.elements[0].confidence, 1);
  assert.deepEqual(result.elements[0].bbox, { x0: 10, y0: 10, x1: 90, y1: 50 });
  assert.equal(fake.requests.length, 1);
});

test('dist grounding coverage: encoded and normalized dialects backmap to source pixels', async () => {
  const image = await png(3200, 1600);
  const encoded = port(() => ({ elements: [el('Save', [744, 362, 824, 422])] }));
  const e = await groundElements(image, { client: encoded.client, width: 100, height: 100, coordinateSpace: 'encoded', verifyGate: false });
  assert.equal(e.ok, true);
  assert.equal(e.promptCoordinateSpace, 'encoded');
  assert.match(e.strategy, /encoded-coords/);
  assert.deepEqual(e.elements[0].bbox, { x0: 1518, y0: 739, x1: 1682, y1: 861 });
  assert.match(encoded.requests[0].prompt, /1568×784/);

  const normalized = port(() => ({ elements: [el('Target', [0.375, 0.25, 0.45, 0.4])] }));
  const n = await groundElements(await png(1600, 800), { client: normalized.client, coordinateSpace: 'normalized', foveaCenter: { x: 0.5, y: 0.5 }, verifyGate: false });
  assert.equal(n.ok, true);
  assert.equal(n.promptCoordinateSpace, 'normalized');
  assert.deepEqual(n.elements[0].bbox, { x0: 600, y0: 200, x1: 720, y1: 320 });
  assert.match(normalized.requests[0].system, /归一化坐标/);
});

test('dist grounding coverage: truncated replies recover only complete elements and malformed output fails closed', async () => {
  const image = await png(64, 48);
  const truncated = {
    configured: true,
    chatJson: async () => ({
      ok: false,
      error: 'json truncated',
      raw: '{"elements":[{"label":"A","role":"button","bbox":[1,1,20,10],"confidence":0.8},{"label":"B","role":"button","bbox":[30,1,50,10],"confidence":0.8},{"label":"cut',
    }),
  };
  const recovered = await groundElements(image, { client: truncated, verifyGate: false });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.elements.map((item: any) => item.label).sort(), ['A', 'B']);
  assert.equal(recovered.note, 'truncated-partial');

  const none = {
    configured: true,
    chatJson: async () => ({ ok: false, error: 'json truncated', raw: '{"elements":[{"label":"cut' }),
  };
  const failed = await groundElements(image, { client: none, verifyGate: false });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.elements, []);

  const missing = port(() => ({ nope: [] }));
  const invalid = await groundElements(image, { client: missing.client, verifyGate: false });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error ?? '', /elements/);
});

test('dist grounding coverage: candidates, local refinement, grid assist, and invalid dialects remain auditable', async () => {
  const image = await png();
  const fake = port(() => ({ elements: [el('Target', [300, 150, 380, 200])] }));
  const localElements = [{ label: 'Target', bbox: { x0: 300, y0: 150, x1: 380, y1: 200 }, confidence: 0.98, role: 'button', source: 'uia' }];
  const result = await groundElements(image, {
    client: fake.client, width: 320, height: 180, verifyGate: false,
    candidateLabels: [' Target ', 'Target'], localElements, gridOverlay: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidateLabels, ['Target']);
  assert.equal(result.candidateLabelCount, 1);
  assert.equal(result.localRefine.refined, 1);
  assert.equal(result.gridOverlay.applied, true);
  assert.match(result.strategy, /\+grid\+candidates\+local-refine/);
  assert.match(result.note ?? '', /grid-overlay-applied/);
  assert.match(result.note ?? '', /candidate-labels:1/);

  const before = fake.requests.length;
  const invalid = await groundElements(image, { client: fake.client, coordinateSpace: 'invalid', verifyGate: false });
  assert.equal(invalid.ok, false);
  assert.equal(fake.requests.length, before);
  const unconfigured = await groundElements(image, { client: { configured: false, chatJson: async () => ({ ok: true, value: [] }) }, verifyGate: false });
  assert.equal(unconfigured.degraded, true);
  assert.equal((await groundElements(Buffer.alloc(0), { client: fake.client, verifyGate: false })).ok, false);
});

test('dist grounding coverage: verify gate reports absent ports and exhausted budgets without changing geometry', async () => {
  resetVerifyGateBudget();
  const image = await png(200, 150);
  const fake = port(() => ({ elements: [el('Save', [20, 20, 80, 60], 0.2)] }));
  const absent = await groundElements(image, { client: fake.client, width: 200, height: 150 });
  assert.equal(absent.ok, true);
  assert.equal(absent.verifyGate.events[0].outcome, 'port-absent');
  assert.deepEqual(absent.elements[0].bbox, { x0: 20, y0: 20, x1: 80, y1: 60 });

  const exhausted = await groundElements(image, { client: fake.client, width: 200, height: 150, verifyClient: fake.client, verifyBudget: 0 });
  assert.equal(exhausted.ok, true);
  assert.equal(exhausted.verifyGate.events[0].outcome, 'budget-exhausted');
  assert.equal(exhausted.verifyGate.budgetExhausted, true);
  assert.equal(fake.requests.length, 2);
  resetVerifyGateBudget();
  _resetGroundingCache_forTest();
});
