// test/betaMathReference.test.ts
// Φ 纪元 betaMath 巩固（合法覆盖扩展，非新缺陷闭合，src 行为零变更）：
// regularizedBeta / betaPosteriorBound 的**独立闭式参考交叉验证**。
//
// 既有测（epochPhi:365-373 / epochR:60-62）多为自指 —— 用 regularizedBeta 反解
// 验 betaPosteriorBound（同模块系统误差可对消），独立地标仅 uniform(0.5,1,1)=0.5
// 与 x=0/1 边界。本册用**完全独立的算法**交叉证明连分式实现全域数值正确：
//   ① 整数 (a,b) 二项式闭式：I_x(a,b) = P(Bin(a+b-1, x) ≥ a)
//      = Σ_{j=a}^{a+b-1} C(a+b-1,j) x^j (1-x)^(a+b-1-j)（精确恒等式，非数值积分）；
//   ② 反正弦闭式 a=b=½：I_x(½,½) = (2/π) arcsin(√x)；
//   ③ 均匀 a=b=1：I_x = x；
//   ④ 对称律 I_x(a,b) = 1 − I_{1−x}(b,a) + 单调律；
//   ⑤ betaPosteriorBound 分位点用独立二项式 CDF 反解验证（非自指）。
// 仿 #24 Welford 独立两遍参考 / #69 粘贴和弦对实际事实源扫掠的巩固模式。
// 参考函数零 betaMath 导入 ⇒ 真独立（连分式漂移必被捕获）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regularizedBeta, betaPosteriorBound } from '../src/betaMath.ts';

/** 二项式系数 C(n,k)（迭代乘积，小 n 精确；独立于 betaMath） */
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** 整数 (a,b) 的正则化不完全 Beta 闭式：I_x(a,b)=P(Bin(a+b-1,x)≥a)（独立参考） */
function betaBinomRef(x: number, a: number, b: number): number {
  const n = a + b - 1;
  let s = 0;
  for (let j = a; j <= n; j++) s += binom(n, j) * Math.pow(x, j) * Math.pow(1 - x, n - j);
  return s;
}

const X_GRID = [0.02, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98];

test('Φ-betaMath 巩固①: regularizedBeta × 整数二项式闭式 全域交叉验证（独立算法）', () => {
  let cases = 0;
  let maxErr = 0;
  for (let a = 1; a <= 5; a++) {
    for (let b = 1; b <= 5; b++) {
      for (const x of X_GRID) {
        const ref = betaBinomRef(x, a, b);
        const got = regularizedBeta(x, a, b);
        const err = Math.abs(got - ref);
        maxErr = Math.max(maxErr, err);
        assert.ok(err < 1e-9, `I_${x}(${a},${b}) 连分式=${got} vs 二项式闭式=${ref} 误差=${err}`);
        cases++;
      }
    }
  }
  // 均匀闭式 a=b=1：I_x=x（独立地标，全域）
  for (const x of X_GRID) assert.ok(Math.abs(regularizedBeta(x, 1, 1) - x) < 1e-12, `uniform I_${x}=x`);
  // 判别力守卫：扫掠须足量（25×11=275 案）且最大误差远小于容差（证连分式精度非恒真）
  assert.ok(cases >= 275, `整数网格案数 ${cases} 不足`);
  assert.ok(maxErr < 1e-10, `最大误差 ${maxErr} 应远小于 1e-9 容差（连分式 3e-12 精度）`);
});

test('Φ-betaMath 巩固②: 反正弦闭式 + 对称律 + 单调律（独立参考）', () => {
  // 反正弦分布 a=b=½：I_x(½,½)=(2/π)arcsin(√x)（闭式，独立于连分式）
  for (const x of X_GRID) {
    const ref = (2 / Math.PI) * Math.asin(Math.sqrt(x));
    assert.ok(Math.abs(regularizedBeta(x, 0.5, 0.5) - ref) < 1e-9, `arcsine I_${x}(½,½)`);
  }
  // 对称律 I_x(a,b)=1−I_{1−x}(b,a)（含非整数 a,b）
  const pairs: Array<[number, number]> = [[2, 3], [0.5, 0.5], [1.5, 4.2], [3, 1], [2.2, 0.7]];
  for (const [a, b] of pairs) {
    for (const x of X_GRID) {
      const lhs = regularizedBeta(x, a, b);
      const rhs = 1 - regularizedBeta(1 - x, b, a);
      assert.ok(Math.abs(lhs - rhs) < 1e-9, `对称律 I_${x}(${a},${b})=${lhs} vs 1−I_${1 - x}(${b},${a})=${rhs}`);
    }
  }
  // 单调律：固定 (a,b)，I_x 随 x 单调不减
  for (const [a, b] of pairs) {
    let prev = -1;
    for (const x of [...X_GRID].sort((p, q) => p - q)) {
      const v = regularizedBeta(x, a, b);
      assert.ok(v >= prev - 1e-12, `单调律 I_${x}(${a},${b})=${v} < prev=${prev}`);
      prev = v;
    }
  }
});

test('Φ-betaMath 巩固③: betaPosteriorBound 分位点 × 独立二项式 CDF 反解（非自指）', () => {
  // priorA=priorB=1 ⇒ a=s+1, b=f+1 为正整数 ⇒ 可用独立二项式闭式验分位点。
  // upper: CDF(q)=mass；lower: CDF(q)=1−mass（与 betaPosteriorBound 二分语义一致）。
  let cases = 0;
  for (const s of [0, 1, 3, 7]) {
    for (const f of [0, 1, 3, 7]) {
      const a = s + 1, b = f + 1;
      for (const mass of [0.5, 0.9, 0.95]) {
        const qu = betaPosteriorBound(s, f, mass, true, 1, 1);
        assert.ok(Math.abs(betaBinomRef(qu, a, b) - mass) < 1e-6,
          `upper 分位点 s=${s},f=${f},mass=${mass}: q=${qu} 独立CDF=${betaBinomRef(qu, a, b)}`);
        const ql = betaPosteriorBound(s, f, mass, false, 1, 1);
        assert.ok(Math.abs(betaBinomRef(ql, a, b) - (1 - mass)) < 1e-6,
          `lower 分位点 s=${s},f=${f},mass=${mass}: q=${ql} 独立CDF=${betaBinomRef(ql, a, b)}`);
        assert.ok(ql <= qu + 1e-9, `lower≤upper s=${s},f=${f},mass=${mass}`);
        cases++;
      }
    }
  }
  assert.ok(cases >= 48, `分位点案数 ${cases} 不足（4×4×3=48）`);
});