// test/pg5.semanticFovea.test.ts
// PG-5 语义中央凹执法册：intent × uiMemory 显著性 × 世界模型 4×4 注意包络。
// 铁律：全离线确定性；无 intent/无证据必须原样返回 Γ2 基准判决；同 token 预算
// 的配对夹具中，任务相关区的高频细节保留率须显著优于几何中央凹。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSharp, type SharpLike } from '../src/_legacyDeps.ts';

const { gazeRouter, encodeForVlmMeta, estimateVlmTokens } = await import('../src/vlm/codec.ts');
const { semanticFoveaRouter, worldModelAttentionEnvelope } = await import('../src/vlm/semanticFovea.ts');
const { wilsonInterval } = await import('../src/benchScience.ts');

let sharpCache: SharpLike | null = null;
async function requireSharp(): Promise<SharpLike> {
  if (!sharpCache) sharpCache = await getSharp();
  return sharpCache;
}

const baseDecision = () => gazeRouter([{ route: 'diff', center: { x: 0.5, y: 0.5 } }]);
const envelopeAt = (x: number, y: number, weight = 1) => [{ x, y, weight }];

test('PG-5-a: 无 intent 原样返回基准判决（引用恒等）', () => {
  const base = baseDecision();
  const out = semanticFoveaRouter({
    intent: '   ',
    landmarks: [{ description: 'Save document', normalized: { x: 0.8, y: 0.2 }, score: 1 }],
    envelope: envelopeAt(0.8, 0.2),
    base,
  });
  assert.equal(out, base);
});

test('PG-5-b: 无 landmark 或无世界模型包络时保持基准判决', () => {
  const base = baseDecision();
  assert.equal(semanticFoveaRouter({ intent: 'save document', landmarks: [], envelope: envelopeAt(0.8, 0.2), base }), base);
  assert.equal(semanticFoveaRouter({
    intent: 'save document',
    landmarks: [{ description: 'Save document', normalized: { x: 0.8, y: 0.2 }, score: 1 }],
    envelope: [],
    base,
  }), base);
});

test('PG-5-c: intent 相关度过滤强记忆噪声，语义候选胜出', () => {
  const base = baseDecision();
  const out = semanticFoveaRouter({
    intent: 'save document',
    landmarks: [
      { description: 'Open recent project', normalized: { x: 0.1, y: 0.1 }, score: 1 },
      { description: 'Save document', normalized: { x: 0.85, y: 0.15 }, score: 0.8 },
    ],
    envelope: envelopeAt(0.85, 0.15, 0.95),
    base,
  });
  assert.equal(out.route, 'semantic');
  assert.deepEqual(out.center, { x: 0.85, y: 0.15 });
  assert.equal(out.fellBack, false);
  assert.ok(out.score > base.score);
  assert.equal(out.ranked[0]?.route, 'semantic');
});

test('PG-5-d: 世界模型包络可否决错位记忆，回落基准候选', () => {
  const base = baseDecision();
  const out = semanticFoveaRouter({
    intent: 'save document',
    landmarks: [{ description: 'Save document', normalized: { x: 0.85, y: 0.15 }, score: 1 }],
    envelope: envelopeAt(0.1, 0.1, 1),
    base,
  });
  assert.equal(out, base, '包络不支持记忆位置时不得强行改注视');
});

test('PG-5-e: 同相关度同包络下，uiMemory 显著性高者胜', () => {
  const out = semanticFoveaRouter({
    intent: 'save document',
    landmarks: [
      { description: 'Save document', normalized: { x: 0.2, y: 0.2 }, score: 0.2 },
      { description: 'Save document', normalized: { x: 0.8, y: 0.2 }, score: 0.9 },
    ],
    envelope: [
      { x: 0.2, y: 0.2, weight: 1 },
      { x: 0.8, y: 0.2, weight: 1 },
    ],
    base: gazeRouter([]),
  });
  assert.deepEqual(out.center, { x: 0.8, y: 0.2 });
});

test('PG-5-e2: uiMemory 原始召回分可超过 1，显著性仍须保持区分', () => {
  const out = semanticFoveaRouter({
    intent: 'save document',
    landmarks: [
      { description: 'Save document', normalized: { x: 0.2, y: 0.2 }, score: 1.2 },
      { description: 'Save document', normalized: { x: 0.8, y: 0.2 }, score: 1.8 },
    ],
    envelope: [
      { x: 0.2, y: 0.2, weight: 1 },
      { x: 0.8, y: 0.2, weight: 1 },
    ],
    base: gazeRouter([]),
  });
  assert.deepEqual(out.center, { x: 0.8, y: 0.2 });
});

test('PG-5-f: 世界模型注意包络按 4×4 click@xy 读取，坏读数不抛', () => {
  const calls: Array<[string, string]> = [];
  const port = {
    predict(fromType: string, actionKey: string) {
      calls.push([fromType, actionKey]);
      if (actionKey === 'click@01') throw new Error('model unavailable');
      if (actionKey === 'click@22') return { top: { typeId: 'saved', prob: 2 } };
      if (actionKey === 'click@33') return { top: { typeId: 'saved', prob: Number.NaN } };
      return { top: null };
    },
  };
  const env = worldModelAttentionEnvelope(port, 'screen-a');
  assert.equal(calls.length, 16);
  assert.deepEqual(calls[0], ['screen-a', 'click@00']);
  assert.deepEqual(calls[15], ['screen-a', 'click@33']);
  assert.deepEqual(env, [{ x: 0.625, y: 0.625, weight: 1 }]);
  assert.deepEqual(worldModelAttentionEnvelope(null, 'screen-a'), []);
  assert.deepEqual(worldModelAttentionEnvelope(port, ''), []);
});

test('PG-5-g: 脏输入防御——不抛、不伪造语义候选', () => {
  const base = baseDecision();
  for (const input of [null, undefined]) {
    const out = semanticFoveaRouter(input);
    assert.equal(out.route, 'center');
    assert.equal(out.fellBack, true);
  }
  for (const input of [
    { intent: 'save', landmarks: 'bad', envelope: [], base },
    { intent: 'save', landmarks: [null, { description: '', normalized: { x: Number.NaN, y: 0 } }], envelope: [], base },
    { intent: 'save', landmarks: [{ description: 'Save', normalized: { x: 0.8, y: 0.2 }, score: 1 }], envelope: [{ x: Number.NaN, y: 0, weight: 1 }], base },
  ]) {
    const out = semanticFoveaRouter(input);
    assert.equal(out, base);
  }
});

function fixturePng(s: SharpLike, cx: number, cy: number): Promise<Buffer> {
  const width = 800, height = 400;
  const raw = Buffer.alloc(width * height * 3, 220);
  const left = Math.round(cx - 16), top = Math.round(cy - 16);
  for (let y = top; y < top + 32; y++) {
    for (let x = left; x < left + 32; x++) {
      const v = (x - left) % 2 === 0 ? 15 : 245;
      const i = (y * width + x) * 3;
      raw[i] = v; raw[i + 1] = v; raw[i + 2] = v;
    }
  }
  return s(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function decodeRgb(s: SharpLike, jpeg: Buffer): Promise<{ data: Buffer; width: number; height: number; channels: number }> {
  const out = (await s(jpeg).raw().toBuffer({ resolveWithObject: true })) as unknown as {
    data: Uint8Array | Buffer;
    info: { width: number; height: number; channels: number };
  };
  return { data: Buffer.from(out.data), width: out.info.width, height: out.info.height, channels: out.info.channels };
}

function targetEncodedPoint(m: {
  insetExtract?: { x: number; y: number }; insetRect?: { x: number; y: number; w: number; h: number };
  insetScale?: number;
}, sx: number, sy: number): { x: number; y: number } {
  const ex = m.insetExtract, rect = m.insetRect, scale = m.insetScale ?? 1;
  if (ex && rect && sx >= ex.x && sx < ex.x + rect.w && sy >= ex.y && sy < ex.y + rect.h) {
    return { x: rect.x + sx - ex.x, y: rect.y + sy - ex.y };
  }
  return { x: Math.round(sx / scale), y: Math.round(sy / scale) };
}

function edgeEnergy(img: { data: Buffer; width: number; height: number }, channels: number, cx: number, cy: number): number {
  const x0 = Math.max(1, Math.min(img.width - 7, Math.round(cx) - 3));
  const y0 = Math.max(1, Math.min(img.height - 7, Math.round(cy) - 3));
  let sum = 0, n = 0;
  for (let y = y0; y < y0 + 6; y++) {
    for (let x = x0; x < x0 + 6; x++) {
      const i = (y * img.width + x) * channels;
      sum += Math.abs(img.data[i]! - img.data[i + channels]!);
      sum += Math.abs(img.data[i]! - img.data[i + img.width * channels]!);
      n += 2;
    }
  }
  return sum / Math.max(1, n);
}

test('PG-5-h: 同 token 预算配对夹具——语义中央凹细节保留显著优于几何凹', async (t) => {
  const s = await requireSharp();
  let semanticPass = 0, geometricPass = 0;
  const pairs = 16;
  for (let i = 0; i < pairs; i++) {
    const cx = 48 + (i % 8) * 100;
    const cy = i < 8 ? 60 : 340;
    const png = await fixturePng(s, cx, cy);
    const base = baseDecision();
    const decision = semanticFoveaRouter({
      intent: 'save document',
      landmarks: [
        { description: 'Open recent project', normalized: { x: 0.5, y: 0.5 }, score: 1 },
        { description: 'Save document', normalized: { x: cx / 800, y: cy / 400 }, score: 0.8 },
      ],
      envelope: [{ x: (Math.floor((cx / 800) * 4) + 0.5) / 4, y: (Math.floor((cy / 400) * 4) + 0.5) / 4, weight: 0.95 }],
      base,
    });
    const opts = { maxDimension: 800, quality: 90, foveated: true, foveaMode: 'inset' as const, foveaPeripheryScale: 2, foveaSize: 0.5 };
    const sem = await encodeForVlmMeta(png, { ...opts, foveaCenter: decision.center });
    const geo = await encodeForVlmMeta(png, { ...opts, foveaCenter: base.center });
    assert.equal(sem.ok && geo.ok, true);
    assert.equal(estimateVlmTokens(sem.value!.width, sem.value!.height), estimateVlmTokens(geo.value!.width, geo.value!.height));
    const semImg = await decodeRgb(s, Buffer.from(sem.value!.base64, 'base64'));
    const geoImg = await decodeRgb(s, Buffer.from(geo.value!.base64, 'base64'));
    const sp = targetEncodedPoint(sem.value!, cx, cy);
    const gp = targetEncodedPoint(geo.value!, cx, cy);
    const se = edgeEnergy(semImg, semImg.channels, sp.x, sp.y);
    const ge = edgeEnergy(geoImg, geoImg.channels, gp.x, gp.y);
    if (se > 20 && se > ge * 1.5) semanticPass++;
    if (ge > 20 && ge > se * 1.5) geometricPass++;
  }
  const semCI = wilsonInterval(semanticPass, pairs);
  const geoCI = wilsonInterval(geometricPass, pairs);
  assert.equal(semanticPass, pairs, `语义应全过：${semanticPass}/${pairs}`);
  assert.equal(geometricPass, 0, `几何凹应全败：${geometricPass}/${pairs}`);
  assert.ok(semCI.low > geoCI.high, `Wilson 区间须分离：semantic[${semCI.low},${semCI.high}] > geometric[${geoCI.low},${geoCI.high}]`);
});

test('PG-5-i: 无 intent 的实际 Γ2 编码与旧路径逐字节相同', async (t) => {
  const s = await requireSharp();
  const png = await fixturePng(s, 650, 60);
  const base = baseDecision();
  const out = semanticFoveaRouter({
    intent: '',
    landmarks: [{ description: 'Save document', normalized: { x: 0.8, y: 0.2 }, score: 1 }],
    envelope: envelopeAt(0.8, 0.2),
    base,
  });
  const opts = { maxDimension: 800, quality: 90, foveated: true, foveaMode: 'inset' as const, foveaPeripheryScale: 2 };
  const oldPath = await encodeForVlmMeta(png, { ...opts, foveaCenter: base.center });
  const newPath = await encodeForVlmMeta(png, { ...opts, foveaCenter: out.center });
  assert.equal(oldPath.ok && newPath.ok, true);
  assert.equal(newPath.value!.base64, oldPath.value!.base64);
});
