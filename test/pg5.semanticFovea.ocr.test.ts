// test/pg5.semanticFovea.ocr.test.ts
// PG-5 真实 OCR 配对执法：仓库根 eng.traineddata 零网络运行 tesseract.js，
// 比较同 token 预算下语义中央凹与几何中央凹对任务文字的识别能力。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import sharp from 'sharp';

const { encodeForVlmMeta, estimateVlmTokens, gazeRouter } = await import('../src/vlm/codec.ts');
const { semanticFoveaRouter } = await import('../src/vlm/semanticFovea.ts');
const { wilsonInterval } = await import('../src/benchScience.ts');

interface OcrWorkerLike {
  recognize(image: Buffer): Promise<{ data: { text: string; confidence: number } }>;
  terminate(): Promise<void>;
}

let workerPromise: Promise<OcrWorkerLike> | null = null;
async function getOcrWorker(): Promise<OcrWorkerLike> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const tesseract = await import('tesseract.js');
      const createWorker = (tesseract as any).createWorker as
        (lang: string, oem: number, opts: Record<string, unknown>) => Promise<OcrWorkerLike>;
      return createWorker('eng', 1, {
        langPath: join(import.meta.dirname, '..'),
        gzip: false,
        cacheMethod: 'none',
      });
    })();
  }
  return workerPromise;
}

async function disposeOcr(): Promise<void> {
  if (!workerPromise) return;
  const pending = workerPromise;
  workerPromise = null;
  try { await (await pending).terminate(); } catch { /* already dead */ }
}

const WORDS = ['SAVE', 'EXPORT', 'OPEN', 'CLOSE'] as const;
const POSITIONS = [
  { x: 120, y: 60 },
  { x: 680, y: 60 },
  { x: 120, y: 340 },
  { x: 680, y: 340 },
] as const;

async function textFixture(word: string, cx: number, cy: number): Promise<Buffer> {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">` +
    `<rect width="800" height="400" fill="white"/>` +
    `<text x="${cx}" y="${cy + 5}" text-anchor="middle" font-family="Arial" ` +
    `font-size="14" font-weight="bold" fill="black">${word}</text>` +
    `</svg>`,
  );
  return sharp(svg).png().toBuffer();
}

function normalizeOcr(text: string): string {
  return text.toUpperCase().replace(/[^A-Z]/g, '');
}

test('PG-5-ocr-smoke: 离线 tesseract 可识别原生文字夹具', async () => {
  const worker = await getOcrWorker();
  try {
    const png = await textFixture('SAVE', 120, 60);
    const result = await worker.recognize(png);
    assert.ok(normalizeOcr(result.data.text).includes('SAVE'), result.data.text);
    assert.ok(result.data.confidence >= 80, `confidence=${result.data.confidence}`);
  } finally {
    await disposeOcr();
  }
});

test('PG-5-ocr-paired: 同 token 预算下语义中央凹的真实 OCR 命中率显著高于几何凹', async () => {
  const worker = await getOcrWorker();
  const pairs = WORDS.length * POSITIONS.length;
  let semanticPass = 0;
  let geometricPass = 0;
  const failures: Array<{ word: string; x: number; y: number; semantic: string; geometric: string }> = [];
  try {
    for (const word of WORDS) {
      for (const pos of POSITIONS) {
        const png = await textFixture(word, pos.x, pos.y);
        const base = gazeRouter([{ route: 'diff', center: { x: 0.5, y: 0.5 } }]);
        const nx = pos.x / 800;
        const ny = pos.y / 400;
        const qx = Math.min(3, Math.floor(nx * 4));
        const qy = Math.min(3, Math.floor(ny * 4));
        const decision = semanticFoveaRouter({
          intent: word.toLowerCase(),
          landmarks: [{ description: word, normalized: { x: nx, y: ny }, score: 1 }],
          envelope: [{ x: (qx + 0.5) / 4, y: (qy + 0.5) / 4, weight: 1 }],
          base,
        });
        const opts = {
          maxDimension: 800,
          quality: 90,
          foveated: true,
          foveaMode: 'inset' as const,
          foveaPeripheryScale: 2,
          foveaSize: 0.5,
        };
        const semantic = await encodeForVlmMeta(png, { ...opts, foveaCenter: decision.center });
        const geometric = await encodeForVlmMeta(png, { ...opts, foveaCenter: base.center });
        assert.equal(semantic.ok && geometric.ok, true);
        assert.equal(
          estimateVlmTokens(semantic.value!.width, semantic.value!.height),
          estimateVlmTokens(geometric.value!.width, geometric.value!.height),
          '两臂 token 预算必须逐对相等',
        );
        const semanticOcr = await worker.recognize(Buffer.from(semantic.value!.base64, 'base64'));
        const geometricOcr = await worker.recognize(Buffer.from(geometric.value!.base64, 'base64'));
        const semanticText = semanticOcr.data.text.trim();
        const geometricText = geometricOcr.data.text.trim();
        const semanticHit = normalizeOcr(semanticText).includes(word);
        const geometricHit = normalizeOcr(geometricText).includes(word);
        if (semanticHit) semanticPass++;
        if (geometricHit) geometricPass++;
        if (!semanticHit || geometricHit) failures.push({ word, x: pos.x, y: pos.y, semantic: semanticText, geometric: geometricText });
      }
    }
  } finally {
    await disposeOcr();
  }

  assert.deepEqual(failures, [], `OCR 配对失败明细：${JSON.stringify(failures)}`);
  assert.equal(semanticPass, pairs, `语义中央凹应全过：${semanticPass}/${pairs}`);
  assert.equal(geometricPass, 0, `几何中央凹应全败：${geometricPass}/${pairs}`);
  const semanticCI = wilsonInterval(semanticPass, pairs);
  const geometricCI = wilsonInterval(geometricPass, pairs);
  assert.ok(
    semanticCI.low > geometricCI.high,
    `Wilson 区间须分离：semantic[${semanticCI.low},${semanticCI.high}] > geometric[${geometricCI.low},${geometricCI.high}]`,
  );
});
