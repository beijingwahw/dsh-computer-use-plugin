// test/perfSpeed.bench.ts —— 感知层测速基准（perception speed baseline + 正确性守卫）。
//
// 测速实证（perf_probe，多尺寸）：感知核 **I/O 主导**——sharp PNG 解码+灰度化
//   720p ~13ms/op、1080p dualSimilarity ~35ms；pHash DCT 数学仅 0.03–0.8ms、
//   ringHash ~0.12ms、hamming/similarity ≈0。数学优化（如预计算 DCT cos 表）
//   端到端收益 <1% —— 原作者「n=32 代价可忽略」判断经测速证实，不做。
//
// 解码共享负结果（已回退，留档防再走弯路）：曾试 dualSimilarity 共享 PNG→RGB
//   解码（4 解码→2）。逐位一致须共享 **RGB 解码**而非「全幅灰度化」（后者改
//   sharp grayscale/resize 处理序、伽马插值不交换 ⇒ 哈希漂移，实测字节皆变）。
//   然 RGB 共享版实测 speedup 随尺寸/轮次 0.90×–1.11×（640×360 0.96×、
//   1920×1080 三轮 1.03/0.98/0.90）——raw 中转开销抵消解码节省、libvips 本已
//   高效并行 4 管线 ⇒ **非稳健收益，按零回归律回退**。原并行独立管线保留。
//
// 本基准职责：① ② 守卫 dualSimilarity 融合正确性（逐位 === 独立 dhash/phash，
//   任何未来性能改动必须过此门）；③ 呈报 I/O 主导基线（不作 flaky 时延断言）。
//   确定性：LCG 噪声+渐变图；sharp 缺席诚实 skip（与真机基准同律）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSharp } from '../src/_legacyDeps.ts';
import { dhash, phash, dualSimilarity, similarity } from '../src/perceptualHash.ts';

let sharp: any = null;
try { sharp = await getSharp(); } catch { /* sharp 缺席 ⇒ skip */ }
const HAS_SHARP = !!sharp;

const W = 640, H = 360;
async function makeImg(seed: number): Promise<Buffer> {
  const px = Buffer.alloc(W * H * 3);
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    const g = (x / W) * 120 + (y / H) * 80;
    px[i] = Math.min(255, g + rnd() * 60);
    px[i + 1] = Math.min(255, g * 0.8 + rnd() * 60);
    px[i + 2] = Math.min(255, g * 0.6 + rnd() * 60);
  }
  return sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}

// ═══ ① 融合逐位守恒（任何性能改动必经的正确性门） ═══
test('perfSpeed①: dualSimilarity === 独立 dhash/phash（逐位守恒，多图像对）', { skip: !HAS_SHARP }, async () => {
  const A = await makeImg(12345), B = await makeImg(99999), C = await makeImg(12345);
  const pairs: [Buffer, Buffer][] = [[A, B], [A, C], [A, A], [B, A], [B, C]];
  for (const [x, y] of pairs) {
    const dual = await dualSimilarity(x, y);
    const dx = await dhash(x), dy = await dhash(y);
    const px = await phash(x), py = await phash(y);
    const dSim = similarity(dx, dy), pSim = similarity(px, py);
    assert.equal(dual.dhash, dSim, 'dHash 相似度逐位守恒');
    assert.equal(dual.phash, pSim, 'pHash 相似度逐位守恒');
    assert.equal(dual.fused, Math.min(dSim, pSim), 'fused = min 保守融合守恒');
  }
});

// ═══ ② 语义守恒：同图 fused=1 / 异图 fused<1 ═══
test('perfSpeed②: 同图 fused=1、异图 fused<1（融合语义零回归）', { skip: !HAS_SHARP }, async () => {
  const A = await makeImg(7), B = await makeImg(8);
  assert.equal((await dualSimilarity(A, A)).fused, 1, '同图三指皆同 ⇒ fused=1');
  const cross = await dualSimilarity(A, B);
  assert.ok(cross.fused < 1, '异图 fused<1');
  assert.ok(cross.fused <= cross.dhash && cross.fused <= cross.phash, 'fused ≤ 两臂（min 律）');
});

// ═══ ③ 测速基线表（呈报 I/O 主导；不作 flaky 时延断言） ═══
test('perfSpeed③: 测速基线——感知核 I/O 主导，DCT 数学可忽略', { skip: !HAS_SHARP }, async () => {
  const A = await makeImg(12345), B = await makeImg(99999);
  const time = async (fn: () => Promise<unknown>, iters: number) => {
    for (let i = 0; i < 3; i++) await fn();
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) await fn();
    return (performance.now() - t0) / iters;
  };
  const io = await time(() => sharp(A).grayscale().resize(32, 32, { fit: 'fill' }).raw().toBuffer(), 40);
  const dh = await time(() => dhash(A), 40);
  const ph = await time(() => phash(A), 40);
  const dual = await time(() => dualSimilarity(A, B), 40);
  console.log('\n  ┌─ 感知层测速基线（640×360 PNG，ms/op）');
  console.log(`  │ sharp io 32×32      ${io.toFixed(3)}`);
  console.log(`  │ dhash (full)        ${dh.toFixed(3)}`);
  console.log(`  │ phash (full)        ${ph.toFixed(3)}  (DCT 数学 ≈ ${(ph - io).toFixed(3)} ms)`);
  console.log(`  │ dualSimilarity      ${dual.toFixed(3)}`);
  console.log('  └─ I/O 主导；解码共享经测速非稳健收益（0.90–1.11×）已回退，留档防再走弯路\n');
  assert.ok(dh > 0 && ph > 0 && dual > 0, '测速完成');
});