import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { buildAutonomyStack, createExecute, type RuntimeDeps } from '../src/autonomy/index.ts';
import { system } from '../src/system.ts';
import { readFileSync } from 'node:fs';
import { dhash, imageDigest } from '../src/perceptualHash.ts';
import { snapshotChanged } from '../src/autonomy/worldSnapshot.ts';
import { observeFrame, sameLandings } from '../src/autonomy/visualFreshness.ts';
import type { Config } from '../src/config.ts';
import type { GlmClient } from '../src/vlm/glmClient.ts';

// Only the model and physical mouse are scripted. Hashes, capture calls, cache
// decisions and dispatch all go through the production stack.
test('local UI edits, unrelated animation and returning to a screen', async t => {
  const width = 1024, height = 576;
  const frame = async (x: number, y: number, size: number) => sharp(Buffer.from(
    `<svg width="${width}" height="${height}"><defs><linearGradient id="g"><stop stop-color="#212121"/><stop offset="1" stop-color="#dedede"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/><rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#b92239"/></svg>`,
  )).png().toBuffer();
  const initial = await frame(0, 0, 0);
  const original = await dhash(initial);
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width, height }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  const totals = { pairs: 0, collisions: 0, staleClicks: 0, validClicks: 0,
    falseReuse: 0, falseSkip: 0, capturesAtCheck: 0, callsOnRevisits: 0, correctOnRevisits: 0 };
  for (const [x, y] of [[8, 8], [256, 192], [733, 437], [1010, 562]]) {
    for (const size of [1, 4, 12]) {
      const edit = await frame(x, y, size);
      const unrelated = await frame(450, 280, size);
      const center = { x, y };
      const bbox = { x0: x - 6, y0: y - 6, x1: x + 6, y1: y + 6 };
      const config = { autonomyW1Exec: false, autonomyW1FrameGate: true } as Config;
      let screen = initial, captures = 0, calls = 0;
      const deps: RuntimeDeps = {
        client: { configured: false } as GlmClient,
        capture: async () => { captures++; return screen; },
        readWords: async () => [],
        sleep: async () => {},
        groundVlm: async buf => {
          calls++;
          return [{ id: 'e1', source: 'vlm', role: 'button', confidence: 1,
            label: buf.equals(initial) ? 'A' : 'B', center, bbox }];
        },
      };
      const stack = buildAutonomyStack(config, deps);
      const execute = createExecute({ ...deps, spec: { goal: 'test', successCriteria: [] } });
      await stack.perceive();
      const click = () => execute({ kind: 'click', target: { label: 'A', center, bbox },
        payload: {}, rationale: 'test', expectedEffect: 'test', utility: 1, riskTier: 'benign' });
      totals.pairs++;
      if (await dhash(edit) === original) totals.collisions++;
      screen = edit;
      if (await stack.frameHash!() === original) totals.falseSkip++;
      const before = clicks;
      const atCheck = captures;
      await click();
      totals.staleClicks += clicks - before;
      totals.capturesAtCheck += captures - atCheck;
      screen = unrelated;
      const beforeControl = clicks;
      await click();
      totals.validClicks += clicks - beforeControl;
      screen = edit;
      if ((await stack.perceive()).elements[0]?.label !== 'B') totals.falseReuse++;
      // A → B → A with distinct dHash, so the legacy cache cannot hide a miss.
      const other = await sharp(Buffer.from(
        `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><rect x="512" width="512" height="576" fill="black"/></svg>`,
      )).png().toBuffer();
      assert.notEqual(await dhash(other), original);
      screen = initial;
      await stack.perceive();
      const prior = calls;
      for (const next of [other, initial, other, initial]) {
        screen = next;
        const observed = await stack.perceive();
        if (observed.elements[0]?.label === (next === initial ? 'A' : 'B')) totals.correctOnRevisits++;
      }
      totals.callsOnRevisits += calls - prior;
    }
  }
  t.diagnostic(JSON.stringify(totals));
  assert.equal(totals.collisions, 12);
  assert.equal(totals.validClicks, 12);
  assert.equal(totals.correctOnRevisits, 48);
  assert.equal(totals.staleClicks, 0);
  assert.equal(totals.falseSkip, 0);
  assert.equal(totals.falseReuse, 0);
  assert.equal(totals.capturesAtCheck, 12);
  assert.equal(totals.callsOnRevisits, 12);
});

test('replay archived Win32 window crops with small target shifts', async t => {
  const dir = new URL('../bench/evidence/fovea-focus-real-screen-cross-frame-no-local-real-ab/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('fixture-manifest.json', dir), 'utf8'));
  const rows = await Promise.all([0, 10, 20].map(async delta => {
    const item = manifest.find((row: { targetDeltaPx: number }) => row.targetDeltaPx === delta);
    const read = (name: string, digest: string) => {
      const file = readFileSync(new URL('fixtures/' + name, dir));
      assert.equal(imageDigest(file), digest);
      return file;
    };
    const image = read(item.currentFile, item.currentFrameSha256);
    const { target, width, height } = JSON.parse(read(item.groundTruthFile, item.groundTruthSha256).toString());
    return { image, target, width, height, frame: await observeFrame(image, 'Win32', null) };
  }));
  let requests = 0, legacyReuses = 0, localChanges = 0;
  // Constant model output isolates cache admission. No target coordinates or
  // fixture labels are provided to perception or the model.
  let screen = rows[0].image;
  const stack = buildAutonomyStack({ autonomyW1Exec: false } as Config, {
    capture: async () => screen, readWords: async () => [], client: { configured: false } as GlmClient,
    groundVlm: async () => {
      requests++;
      return [{ id: 'e1', role: 'button', source: 'vlm', label: 'fixed', confidence: 1,
        bbox: { x0: 1, y0: 1, x1: 3, y1: 3 }, center: { x: 2, y: 2 } }];
    },
  });
  const snapshots = [];
  for (const { image } of rows) {
    screen = image;
    snapshots.push(await stack.perceive());
  }
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const { target, width, height } = rows[i];
    assert.notEqual(target.x0, rows[j].target.x0);
    if (!snapshotChanged(snapshots[i], snapshots[j])) legacyReuses++;
    if (!sameLandings(rows[i].frame, rows[j].frame, [{
      nx: (target.x0 + target.x1) / (2 * width), ny: (target.y0 + target.y1) / (2 * height),
    }])) localChanges++;
  }
  t.diagnostic(JSON.stringify({ legacyReuses, localChanges, requests }));
  assert.equal(legacyReuses, 3);
  assert.equal(localChanges, 3);
  assert.equal(requests, 3);
});
