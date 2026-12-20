// test/perceptualHashReference.test.ts
// 验证栈地基之巩固〔非新缺陷闭合〕：perceptualHash 域对齐代数 × 独立服务端打包律参考。
//
// 立法背景：整条验证栈（effect/settle/既视感）的地基是 dHash 汉明距离。E1 修法
// （修前本地 vs 服务端同图 sim 仅 ~0.45 的灾难性盲点）把服务端 hex 经 hexToBits
// 展开到本地位串域（LSB 优先 + 反相）。现有 perceptualHash.test.ts 以**静态夹具**
// 钉死极性/域检/互逆（5-6 个样本串）——从未对「独立重实现的服务端打包律」做随机
// 扫掠交叉验证，亦无 hamming/similarity 的度量性质（三角不等式/对称）证明。
//
// 本册升级（src 零变更，纯代数无 sharp ⇒ 不 SKIP）：
//   ① 独立参考 serverHex —— 从 screen.py:69-85 权威打包律重新实现（left>right
//      严格比较，行主序 p=row*8+col，LSB 优先 packbits + 小端整数 = Σ bit_p·2^p），
//      纯 JS BigInt，参考侧零 perceptualHash 导入；
//   ② 极性律：hexToBits(serverHex)[p] === (serverBit_p===0?'1':'0')（E1 反相映射）；
//   ③ 双射保距：hammingDistance(hexToBits(hexA),hexToBits(hexB)) === 独立服务端
//      汉明（serverIntA XOR serverIntB 的 popcount）—— E1 的操作主张（同域自比）；
//   ④ 精确互逆：bitsToHex(hexToBits(h)) === h（64 单比特位 + 500 随机 16-hex）；
//   ⑤ 度量性质：对称/同一/三角不等式/值域 + J纪元分母随长度（hashSize≠8）。
//
// 诚实边界（正确排除的假 finding）：服务端 left>right 与本地 dhash() right>left
// 皆严格 ⇒ 相邻像素相等时同假，故 hexToBits(serverHex) 与本地 dhash() 在平图互为
// 补码而非逐字相等。E1 主张是**双射保距**（生产同域自比，不跨域混算 —— screen.py
// compute_phash 文档明载），非跨域值相等。本册只证保距/互逆/极性律，不断言跨域
// 逐字相等（那是设计门控的惰性约定差，非缺陷，不洗白）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBits, bitsToHex, hammingDistance, similarity } from '../src/perceptualHash.ts';

// 确定性 LCG（与 worldGraphReference 同族 —— 可复现可审计）
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// ─── 独立服务端打包律参考（screen.py:69-85 代数核，零 perceptualHash 依赖）───
// px: 8 行 × 9 列 uint8 灰度矩阵。serverBit_p = (px[row][col] > px[row][col+1])。
function serverBits(px: number[][]): number[] {
  const bits: number[] = [];
  for (let row = 0; row < 8; row++)
    for (let col = 0; col < 8; col++)
      bits.push(px[row][col] > px[row][col + 1] ? 1 : 0); // left > right（严格）
  return bits; // 行主序 p = row*8+col
}
function serverInt(px: number[][]): bigint {
  const bits = serverBits(px);
  let n = 0n;
  for (let p = 0; p < 64; p++) if (bits[p]) n |= 1n << BigInt(p); // LSB 优先 + 小端 = Σ bit_p·2^p
  return n;
}
function serverHex(px: number[][]): string {
  return serverInt(px).toString(16).padStart(16, '0');
}
function popcount64(n: bigint): number {
  let c = 0;
  for (let p = 0; p < 64; p++) if ((n >> BigInt(p)) & 1n) c++;
  return c;
}
function randomPx(rnd: () => number): number[][] {
  return Array.from({ length: 8 }, () => Array.from({ length: 9 }, () => Math.floor(rnd() * 256)));
}

test('perceptualHash 域对齐：独立服务端打包律 × 极性律/双射保距/精确互逆', () => {
  const rnd = lcg(20261116);
  const matrices: number[][][] = [];
  // 边界夹具：前三者行内皆相等 ⇒ serverInt=0（互为零距对，喂零距守卫）
  matrices.push(Array.from({ length: 8 }, () => Array(9).fill(128)));                 // 平图 128
  matrices.push(Array.from({ length: 8 }, () => Array(9).fill(200)));                 // 平图 200
  matrices.push(Array.from({ length: 8 }, (_, r) => Array.from({ length: 9 }, () => r * 32))); // 垂直梯度（行内相等）
  matrices.push(Array.from({ length: 8 }, (_, r) => Array.from({ length: 9 }, (_, c) => ((r + c) % 2 ? 255 : 0)))); // 棋盘（非零）
  for (let i = 0; i < 300; i++) matrices.push(randomPx(rnd));

  let nonzeroDist = 0, zeroDist = 0, maxDist = 0;
  for (let i = 0; i < matrices.length; i++) {
    const A = matrices[i];
    const hexA = serverHex(A);
    const bitsA = hexToBits(hexA);
    assert.ok(bitsA && /^[01]{64}$/.test(bitsA), `hexToBits 产 64 位串: ${hexA}`);
    // ② 极性律（E1 反相映射 vs 独立服务端位）
    const sbA = serverBits(A);
    for (let p = 0; p < 64; p++)
      assert.equal(bitsA![p], sbA[p] === 0 ? '1' : '0', `极性律 p=${p} hex=${hexA}`);
    // ④ 精确互逆 + 同一律
    assert.equal(bitsToHex(bitsA!), hexA, `互逆 hex=${hexA}`);
    assert.equal(hammingDistance(bitsA!, bitsA!), 0, `同一律 hex=${hexA}`);
    // ③ 双射保距（与后续若干矩阵配对）
    for (let j = i + 1; j < Math.min(i + 6, matrices.length); j++) {
      const B = matrices[j];
      const hexB = serverHex(B);
      const independent = popcount64(serverInt(A) ^ serverInt(B));
      const via = hammingDistance(bitsA!, hexToBits(hexB)!);
      assert.equal(via, independent, `保距 A=${hexA} B=${hexB}`);
      if (independent === 0) zeroDist++; else nonzeroDist++;
      if (independent > maxDist) maxDist = independent;
    }
  }
  // 判别守卫（防恒真）：零距与非零距都要在场，距离要张开
  assert.ok(zeroDist >= 3, `平图/同图零距对在场（got ${zeroDist}）`);
  assert.ok(nonzeroDist >= 100, `非零距对充分（got ${nonzeroDist}）`);
  assert.ok(maxDist >= 40, `距离张到大值（got ${maxDist}）`);

  // ④ 互逆：64 个单比特位 hex（每位逐一）+ 500 随机 16-hex
  for (let p = 0; p < 64; p++) {
    const h = (1n << BigInt(p)).toString(16).padStart(16, '0');
    assert.equal(bitsToHex(hexToBits(h)!), h, `单比特互逆 p=${p}`);
  }
  for (let i = 0; i < 500; i++) {
    let h = '';
    for (let k = 0; k < 16; k++) h += Math.floor(rnd() * 16).toString(16);
    assert.equal(bitsToHex(hexToBits(h)!), h, `随机互逆 ${h}`);
  }
});

test('hamming/similarity 度量性质：对称/同一/三角不等式/值域 + J纪元分母', () => {
  const rnd = lcg(777);
  const randBits = (len: number): string => {
    let s = '';
    for (let i = 0; i < len; i++) s += rnd() < 0.5 ? '0' : '1';
    return s;
  };
  const samples: string[] = [];
  for (let i = 0; i < 200; i++) samples.push(randBits(64));
  let distinct = 0, maxD = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    assert.equal(hammingDistance(a, a), 0, '同一律 d(a,a)=0');
    assert.equal(similarity(a, a), 1, '同一律 sim(a,a)=1');
    for (let j = i + 1; j < Math.min(i + 8, samples.length); j++) {
      const b = samples[j];
      const d = hammingDistance(a, b);
      assert.equal(d, hammingDistance(b, a), '对称 d');
      assert.equal(similarity(a, b), similarity(b, a), '对称 sim');
      assert.ok(d >= 0 && d <= 64, '值域 d');
      const s = similarity(a, b);
      assert.ok(s >= 0 && s <= 1, '值域 sim');
      assert.equal(s, 1 - d / 64, 'sim=1-d/64（64 位）');
      if (d > 0) distinct++;
      if (d > maxD) maxD = d;
      // 三角不等式 d(a,c) ≤ d(a,b)+d(b,c)
      const c = samples[(j + 1) % samples.length];
      assert.ok(hammingDistance(a, c) <= d + hammingDistance(b, c), '三角不等式');
    }
  }
  assert.ok(distinct >= 100, `非同一对充分（got ${distinct}）`);
  assert.ok(maxD >= 40, `距离张开（got ${maxD}）`);

  // J纪元分母随长度（regionDhash hashSize≠8 ⇒ 非 64 位）：16 位串差 8 位 ⇒ sim=0.5
  //（旧硬编码 64 会算 1-8/64=0.875 —— 判别守卫钉死分母=实际长度）
  const a16 = '0'.repeat(16), b16 = '1'.repeat(8) + '0'.repeat(8);
  assert.equal(hammingDistance(a16, b16), 8);
  assert.equal(similarity(a16, b16), 0.5, 'J纪元：分母=实际长度 16，非硬编码 64');
  // 长度不齐 ⇒ 保守最大距离 ⇒ sim 收敛最小
  assert.equal(hammingDistance('0'.repeat(64), '0'.repeat(32)), 64);
  assert.equal(similarity('0'.repeat(64), '0'.repeat(32)), 0);
});