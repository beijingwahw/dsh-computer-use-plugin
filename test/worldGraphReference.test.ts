// test/worldGraphReference.test.ts
// Θ 纪元 worldGraph 巩固（合法覆盖扩展，非新缺陷闭合，src 行为零变更）：
// 世界图景数学（遗忘动力学 + 路线规划）的**独立参考交叉验证 + 不变量性质扫掠**。
//
// 既有测（epochTheta Θ-2/Θ-4）为样本点：Dijkstra 最短路/平行边取胜者单案、
// 记账不变量单案。本册升级为全域机器证明：
//   ① 记账不变量 sum(next)===total + success≤total 在衰减全域保持（性质扫掠）
//      + 读路径 effectiveView 与写路径 materializeDecay 逐位同律；
//   ② routeOver 的 Dijkstra 最优性 × **独立 Bellman-Ford** 参考交叉验证
//      （随机小图：可达 bits 逐图一致 + 不可达 null 同判）—— 最短路算法独立证明。
// 仿 #24 Welford 独立参考 / #69 对实际事实源扫掠 / betaMath 独立闭式的巩固模式。
// Bellman-Ford 参考零 worldGraph 导入 ⇒ 算法真独立（Dijkstra 松弛/终止漂移必被捕获）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materializeDecay, effectiveView, decayFactor, routeOver } from '../src/worldGraph.ts';

/** 确定性 LCG（Numerical Recipes 常数，零 Math.random ⇒ 可复现） */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

test('Θ-worldGraph 巩固①: 记账不变量 sum(next)===total + success≤total 衰减全域保持（性质扫掠）', () => {
  const rnd = lcg(20261116);
  let cases = 0, decayed = 0;
  for (let iter = 0; iter < 200; iter++) {
    const total = 1 + Math.floor(rnd() * 100);
    const success = Math.floor(rnd() * (total + 1));
    const k = 1 + Math.floor(rnd() * 4);
    const next = new Map<string, number>();
    let rem = total;
    for (let i = 0; i < k; i++) {
      const v = i === k - 1 ? rem : Math.floor(rnd() * (rem + 1));
      next.set('n' + i, v); rem -= v;
    }
    const lastSeen = 0;
    for (const elapsed of [0, 500, 1000, 5000, 60000]) {
      for (const halfLife of [1000, 30000]) {
        const row = { total, success, next: new Map(next), lastSeen };
        materializeDecay(row, lastSeen + elapsed, halfLife);
        const sum = [...row.next.values()].reduce((s, v) => s + v, 0);
        assert.ok(Math.abs(sum - row.total) <= 1e-9 * Math.max(1, row.total),
          `记账不变量 sum(next)=${sum} vs total=${row.total}（elapsed=${elapsed},hl=${halfLife}）`);
        assert.ok(row.success <= row.total + 1e-9, `success≤total: ${row.success}>${row.total}`);
        assert.ok(row.success >= 0, `success≥0`);
        // 读/写同律：effectiveView（读路径）=== materializeDecay（写路径）
        const view = effectiveView({ total, success, next, lastSeen }, lastSeen + elapsed, halfLife);
        assert.ok(Math.abs(view.total - row.total) < 1e-12, 'effectiveView.total === materializeDecay.total');
        assert.ok(Math.abs(view.success - row.success) < 1e-12, 'effectiveView.success === materializeDecay.success');
        if (decayFactor(elapsed, halfLife) < 1) decayed++;
        cases++;
      }
    }
  }
  assert.ok(cases >= 2000, `不变量案数 ${cases} 不足（200×5×2=2000）`);
  assert.ok(decayed > 0, '须含真衰减案（f<1，判别力非恒真）');
});

test('Θ-worldGraph 巩固②: routeOver Dijkstra × 独立 Bellman-Ford 最优性交叉验证（随机小图）', () => {
  const rnd = lcg(777);
  const nodes = ['A', 'B', 'C', 'D', 'E'];
  let graphs = 0, reachable = 0, unreachable = 0;
  for (let iter = 0; iter < 150; iter++) {
    const table = new Map<string, { total: number; success: number; next: Map<string, number>; lastSeen: number }>();
    const edges: Array<{ from: string; to: string; w: number }> = [];
    for (const from of nodes) {
      for (const to of nodes) {
        if (from === to) continue;
        if (rnd() < 0.35) {
          const total = 1 + Math.floor(rnd() * 20);
          const success = Math.floor(rnd() * (total + 1));
          const ukey = `${from}|a${iter}_${to}`; // 唯一键 ⇒ 每行一边（平行边另由 Θ-2 覆盖）
          table.set(ukey, { total, success, next: new Map([[to, total]]), lastSeen: 0 });
          const p = (success + 0.5) / (total + 1); // Jeffreys（与 routeOver 同权重定义）
          edges.push({ from, to, w: -Math.log2(p) });
        }
      }
    }
    // 独立 Bellman-Ford（零 worldGraph 导入 ⇒ 最短路算法真独立）
    const bellmanFord = (src: string): Map<string, number> => {
      const dist = new Map<string, number>(nodes.map(n => [n, Infinity]));
      dist.set(src, 0);
      for (let i = 0; i < nodes.length - 1; i++) {
        for (const e of edges) {
          const d = dist.get(e.from)! + e.w;
          if (d < dist.get(e.to)!) dist.set(e.to, d);
        }
      }
      return dist;
    };
    const from = nodes[Math.floor(rnd() * nodes.length)];
    const to = nodes[Math.floor(rnd() * nodes.length)];
    const route = routeOver(table, from, to, 0, 1_000_000); // now=lastSeen=0 ⇒ f=1，权重无衰减
    const target = bellmanFord(from).get(to)!;
    if (from === to) {
      assert.ok(route && route.bits === 0 && route.successProb === 1, `from===to 空步路线 ${from}`);
    } else if (!Number.isFinite(target)) {
      assert.equal(route, null, `不可达 ${from}→${to} 须 null（诚实无知）`);
      unreachable++;
    } else {
      assert.ok(route, `可达 ${from}→${to} 须有路线`);
      // routeOver.bits 舍入 3 位 ⇒ 与未舍入 BF 距离差 ≤0.0005（+浮点噪声），容差 0.0011
      assert.ok(Math.abs(route!.bits - target) < 0.0011,
        `Dijkstra bits=${route!.bits} vs 独立 Bellman-Ford=${target}（${from}→${to}）`);
      reachable++;
    }
    graphs++;
  }
  assert.ok(graphs >= 150, `图数 ${graphs} 不足`);
  assert.ok(reachable > 10, `可达图 ${reachable} 过少（判别力）`);
  assert.ok(unreachable > 5, `不可达图 ${unreachable} 过少（null 分支判别力）`);
});