#!/usr/bin/env node
// fit-shape.mjs —— Γ-1 拟合器（M4 收官批）：电池 v2 数据 → 合奏权重拟合值。
//
// 用法：node --import ./test/register.mjs bench/fit-shape.mjs <final.json> [more.json...]
// 产物：bench/results/ensemble-fitted.json（applyEnsembleWeights 的装载面格式）
//       + 控制台漂移披露（vs 出册等权族）。
// 诚实律：正/负例各 <5 ⇒ refused（数据不足不换血 —— ensembleFit 样本律）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import {
  fitEnsembleWeights, CANONICAL_WEIGHTS,
} from '../dist/ensembleFit.js';
import { trajectoryScoreFromEvents } from '../dist/benchScience.js';

const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (files.length === 0) {
  console.error('usage: fit-shape.mjs <battery2-final.json> [more...]');
  process.exit(1);
}

// 每轮记录：{pass, events} → 合奏分项组件（与插件侧同一台仪器）
const rounds = [];
for (const f of files) {
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  for (const r of doc.results ?? []) {
    if (!Array.isArray(r.events)) continue;
    const t = trajectoryScoreFromEvents(r.events);
    if (t.components.actions === 0) continue; // 无动作轮不携带监督信号
    rounds.push({ pass: !!r.pass, components: t.components });
  }
}

console.log(`[fit] rounds with verifiable actions: ${rounds.length} from ${files.length} report(s)`);
const fit = fitEnsembleWeights(rounds);
if (!fit.ok) {
  console.log(`[fit] REFUSED — ${fit.reason}`);
  console.log('[fit] honest absence: keep canonical weights (no data-driven swap without evidence).');
  process.exit(0);
}

console.log('[fit] canonical correlation with pass:', fit.canonicalCorrelation);
console.log('[fit] fitted   correlation with pass:', fit.correlation);
console.log('[fit] weights:', JSON.stringify(fit.weights));
const drift = Object.keys(CANONICAL_WEIGHTS)
  .map(k => `${k}: ${CANONICAL_WEIGHTS[k]} -> ${fit.weights[k]}`).join(', ');
console.log(`[fit] drift: ${drift}`);

const outDir = 'bench/results';
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `ensemble-fitted-${basename(files[0], '.json')}.json`);
writeFileSync(out, JSON.stringify({
  source: files, rounds: fit.n, positives: fit.positives, negatives: fit.negatives,
  canonicalCorrelation: fit.canonicalCorrelation, fittedCorrelation: fit.correlation,
  weights: fit.weights,
  note: 'load via applyEnsembleWeights(); correlation must beat canonical before swapping (BoN-MAV: verifier quality caps search)',
}, null, 1));
console.log(`[fit] written: ${out}`);
if ((fit.correlation ?? 0) <= (fit.canonicalCorrelation ?? 0)) {
  console.log('[fit] HONESTY NOTE: fitted correlation does NOT beat canonical — do not swap (keep canonical weights).');
}
