// Optional coordinate-grid grounding regressions. All model traffic is stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { applyGroundingGrid } from '../src/vlm/groundingGrid.ts';
import { groundElements, _resetGroundingCache_forTest, resetVerifyGateBudget } from '../src/vlm/grounding.ts';
import { kernelRegistry } from '../src/kernel/registry.ts';
import type { StructuredVisionPort } from '../src/vlm/providers/types.ts';

async function makePng(width = 320, height = 180): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#f8fafc' } }).png().toBuffer();
}

function fakePort(reply: () => unknown): { port: StructuredVisionPort; state: { calls: number } } {
  const state = { calls: 0 };
  const port: StructuredVisionPort = {
    configured: true,
    chatJson: async <T>() => {
      state.calls++;
      return { ok: true, value: reply() as T, raw: '' };
    },
  };
  return { port, state };
}

test('grounding grid renders a deterministic same-size frame with calibrated steps', async () => {
  const png = await makePng(1280, 720);
  const a = await applyGroundingGrid(png);
  const b = await applyGroundingGrid(png);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.width, 1280);
  assert.equal(a.height, 720);
  assert.equal(a.columns, 20);
  assert.equal(a.rows, 12);
  assert.equal(a.stepX, 64);
  assert.equal(a.stepY, 60);
  assert.ok(a.buffer && b.buffer);
  assert.notDeepEqual(a.buffer, png);
  assert.deepEqual(a.buffer, b.buffer);
  const meta = await sharp(a.buffer!).metadata();
  assert.equal(meta.width, 1280);
  assert.equal(meta.height, 720);
});

test('grounding grid clamps requested density and rejects empty input', async () => {
  const png = await makePng(100, 80);
  const clamped = await applyGroundingGrid(png, { columns: 1, rows: 100 });
  assert.equal(clamped.ok, true);
  assert.equal(clamped.columns, 2);
  assert.equal(clamped.rows, 64);
  const empty = await applyGroundingGrid(Buffer.alloc(0));
  assert.equal(empty.ok, false);
  assert.match(empty.error ?? '', /empty screenshot buffer/);
});

test('groundElements gridOverlay is opt-in and reports the applied assist', async () => {
  const png = await makePng();
  const fake = fakePort(() => [{ label: 'Save', role: 'button', bbox: [10, 10, 90, 50], confidence: 0.9 }]);
  const plain = await groundElements(png, { client: fake.port, verifyGate: false });
  assert.equal(plain.ok, true);
  assert.equal(plain.gridOverlay, undefined);
  assert.ok(!plain.strategy.endsWith('+grid'));
  const before = fake.state.calls;
  const gridded = await groundElements(png, { client: fake.port, verifyGate: false, gridOverlay: true });
  assert.equal(gridded.ok, true);
  assert.equal(fake.state.calls, before + 1);
  assert.equal(gridded.gridOverlay?.applied, true);
  assert.equal(gridded.gridOverlay?.columns, 20);
  assert.equal(gridded.gridOverlay?.rows, 12);
  assert.ok(gridded.strategy.endsWith('+grid'));
  assert.match(gridded.note ?? '', /grid-overlay-applied/);
});

test('grounding semantic cache separates plain and grid-assisted requests', async () => {
  kernelRegistry.register({
    key: 'grounding.semanticCache', organ: 'perception', defaultValue: 1, min: 0, max: 1,
    note: 'grid cache separation test',
  });
  kernelRegistry.set('grounding.semanticCache', 1);
  _resetGroundingCache_forTest();
  resetVerifyGateBudget();
  try {
    const png = await makePng();
    const fake = fakePort(() => [{ label: 'Save', role: 'button', bbox: [10, 10, 90, 50], confidence: 0.9 }]);
    const plain = await groundElements(png, { client: fake.port, verifyGate: false });
    const gridded = await groundElements(png, { client: fake.port, verifyGate: false, gridOverlay: true });
    assert.equal(plain.ok, true);
    assert.equal(gridded.ok, true);
    assert.equal(fake.state.calls, 2, 'grid flag must be part of the semantic cache key');
    assert.equal(plain.gridOverlay, undefined);
    assert.equal(gridded.gridOverlay?.applied, true);
  } finally {
    kernelRegistry.set('grounding.semanticCache', 0);
    _resetGroundingCache_forTest();
    resetVerifyGateBudget();
  }
});
