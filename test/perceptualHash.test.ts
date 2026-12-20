// test/perceptualHash.test.ts
// 感知哈希单元测试：用 sharp 合成确定性图像（无外部 fixture 文件）。
// 批次 E 迁移：sharp 不再作为 dependencies 安装。本测试文件使用懒加载获取 sharp，
// 未安装 sharp 时在首个 case 里给出清晰的跳过原因。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSharp, type SharpLike } from '../src/_legacyDeps.ts';
import {
  dhash, hammingDistance, similarity, hexToBits, bitsToHex, spectralHexToBits, normalizeHash,
} from '../src/perceptualHash.ts';

let sharp: SharpLike | null = null;
async function requireSharp(): Promise<SharpLike> {
  if (!sharp) sharp = await getSharp();
  return sharp;
}

/** 合成 64x64 灰度图：左半 value、右半 value+delta（亮度阶梯） */
async function ladder(value: number, delta: number): Promise<Buffer> {
  const s = await requireSharp();
  const w = 64, h = 64;
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = Math.min(255, Math.max(0, x < w / 2 ? value : value + delta));
      const i = (y * w + x) * 3;
      buf[i] = buf[i + 1] = buf[i + 2] = v;
    }
  }
  return s(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

/** 懒检查 sharp 是否可用，不可用时 test 直接 SKIP */
async function withSharp<T>(t: any, fn: (s: SharpLike) => Promise<T>): Promise<T | undefined> {
  let s: SharpLike;
  try {
    s = await requireSharp();
  } catch (e: any) {
    // 批次 E 迁移：sharp 默认不装 —— 老 D-1 层用例标记 SKIP，
    // 迁移指引通过 skip 原因附带，而非让 test 变红。
    t.skip(`[batch-E] sharp not installed — ${e?.message?.slice(0, 240) ?? ''}`);
    return undefined;
  }
  return fn(s);
}

test('dhash: deterministic for identical input', async (t) => {
  await withSharp(t, async () => {
    const img = await ladder(100, 50);
    const h1 = await dhash(img);
    const h2 = await dhash(img);
    assert.equal(h1, h2);
    assert.match(h1, /^[01]{64}$/); // 9x8 网格 → 每行 8 bit × 8 行
  });
});

test('dhash: same flat image → all-zero hash; distance to ladder is large', async (t) => {
  await withSharp(t, async () => {
    const flat = await dhash(await ladder(128, 0));   // 无横向梯度
    const step = await dhash(await ladder(128, 120)); // 强横向梯度
    assert.equal(flat, '0'.repeat(64));
    // resize 平均后跨界列梯度平滑：~4/8 位每行翻转，32/64 已是「截然不同」
    assert.ok(hammingDistance(flat, step) >= 24, `expected large distance, got ${hammingDistance(flat, step)}`);
  });
});

test('hammingDistance & similarity: identity and length mismatch', () => {
  assert.equal(hammingDistance('0000', '0000'), 0);
  assert.equal(hammingDistance('0000', '1111'), 4);
  assert.equal(hammingDistance('01', '101'), 3); // 长度不齐 → 最大距离
  // similarity 按 64 位 dHash 语义设计（分母固定 64），测试也用 64 位串
  const a = '0'.repeat(64);
  const b = '1'.repeat(64);
  assert.equal(similarity(a, a), 1);
  assert.equal(similarity(a, b), 0);
  assert.equal(similarity('0'.repeat(63) + '1', a), 63 / 64);
});

// ─── E1 修复回归：服务端 hex ↔ 位串域的两族转换 ───
// Python 服务端打包律（python_service/dsh_physical/screen.py）：
//   compute_dhash：left > right 时置 `1 << (row*8+col)` —— LSB 优先打包，
//     极性与本地 dhash()（'1' iff right > left）**相反** ⇒ hexToBits 须反相
//   compute_phash：v > med 时置 `1 << i` —— LSB 优先，极性与本地**相同**
//     ⇒ spectralHexToBits 不反相（另一族勿混用）
// 融合注：E1 极性/位序修法保留；ΝΩ-24 域检叠加 —— hexToBits 恰 16 hex
// 才展开（非法 null），E1 夹具随域检迁移到 16-hex 宽度，定律不变。

test('hexToBits/bitsToHex: dHash 族 —— LSB 优先 + 反相（服务端打包契约）', () => {
  // 0000000000000001：仅第 0 位为 1 ⇒ 反相后位串下标 0 为 '0'、其余为 '1'
  assert.equal(hexToBits('0000000000000001'), '0' + '1'.repeat(63));
  assert.equal(hexToBits('0'.repeat(16)), '1'.repeat(64));
  assert.equal(hexToBits('f'.repeat(16)), '0'.repeat(64));
  // 已是 64 位位串则透传（混合部署宽容性）；脏串在 ΝΩ-24 域检下为 null
  const bits = '01'.repeat(32);
  assert.equal(hexToBits(bits), bits);
  assert.equal(hexToBits('zz'), null);
  // 精确逆：round-trip 回服务端原 hex（本地 '0' ⇔ 服务端位 1）
  for (const h of ['0000000000000000', '0000000000000001', 'f0f0f0f0f0f0f0f0', 'deadbeefcafebabe', 'ffffffffffffffff']) {
    assert.equal(bitsToHex(hexToBits(h)!), h, h);
  }
  // 双射保距：服务端-服务端比较不因转换漂移（f0f0… 与 0f0f… 64 位全异）
  assert.equal(hammingDistance(hexToBits('f0f0f0f0f0f0f0f0')!, hexToBits('0f0f0f0f0f0f0f0f')!), 64);
  // 非二进制输入守卫
  assert.equal(bitsToHex('abc'), '');
});

test('spectralHexToBits: pHash 族 —— LSB 优先、不反相（同极性）', () => {
  assert.equal(spectralHexToBits('0001'), '1' + '0'.repeat(15));
  assert.equal(spectralHexToBits('ffff'), '1'.repeat(16));
  const bits = '10'.repeat(32);
  assert.equal(spectralHexToBits(bits), bits);
  assert.equal(spectralHexToBits('zz'), '0'.repeat(64));
});

// ─── ΝΩ-24：hexToBits 长度校验（非法 null 上浮 unverifiable）───
// 融合注：期望值按 E1 反相域改写 —— 打包律（LSB + 反相）以服务端真值为准。

test('ΝΩ-24: hexToBits 合法域 —— 恰 16 位 hex → 64 位串；64 位位串透传', () => {
  assert.equal(hexToBits('ffffffffffffffff'), '0'.repeat(64), '16 位全 f → 反相全 0');
  assert.equal(hexToBits('0000000000000001'), '0' + '1'.repeat(63));
  assert.equal(hexToBits('0'.repeat(16)), '1'.repeat(64));
  assert.equal(hexToBits('DeadBeefDeadBeef'), '0000100010000010010010101000010000001000100000100100101010000100', '大小写 hex 同值');
  assert.equal(hexToBits('01'.repeat(32)), '01'.repeat(32), '64 位位串原样透传');
});

test('ΝΩ-24: hexToBits 非法输入 → null（旧实现按 hex.length*4 补位静默产非 64 位串）', () => {
  assert.equal(hexToBits('f'.repeat(15)), null, '15 位 hex（截断）⇒ null');
  assert.equal(hexToBits('f'.repeat(17)), null, '17 位 hex（超长）⇒ null');
  assert.equal(hexToBits(''), null, '空串 ⇒ null');
  assert.equal(hexToBits('not-hex!'), null, '脏串 ⇒ null');
  assert.equal(hexToBits('0'.repeat(62) + '1'), null, '63 位位串（非 64 位透域）⇒ null');
  assert.equal(hexToBits('0'.repeat(65)), null, '65 位位串 ⇒ null');
});

test('ΝΩ-24: normalizeHash 调用方防御 —— 非法 hex 收敛全零哨兵（Δ-7 zero 臂契约）', () => {
  assert.equal(normalizeHash('f'.repeat(15)), '0'.repeat(64), '非法 hex → 全零（下游 reportEffect 判 unverifiable）');
  assert.equal(normalizeHash('not-hex!'), '0'.repeat(64));
  assert.equal(normalizeHash(''), '0'.repeat(64), '空串语义与旧实现一致（全零）');
  assert.equal(normalizeHash('f'.repeat(16)), '0'.repeat(64), '合法 hex 照常换算（E1 反相域）');
  assert.equal(normalizeHash('0101'), '0'.repeat(64), '短 0/1 串不是 64 位位串；非法 hex 收敛零哨兵');
  assert.equal(normalizeHash('0'.repeat(16)), '1'.repeat(64), '全零服务端 hex 必须展开为全一域，不得当短位串透传');
  assert.equal(normalizeHash('1'.repeat(16)), '0111'.repeat(16), '全一服务端 hex 按 16 位数值展开，不得当短位串透传');
});
