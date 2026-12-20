// XFUND geometry projection. The solver sees no text, language, graph links or IDs.
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const [root, folder, split = 'train'] = process.argv.slice(2);
if (!root || !folder || !['train', 'val'].includes(split)) {
  throw new Error('Usage: node bench/fieldRelations.mjs /path/to/annotations dist train|val');
}
const { alignFields } = await import(pathToFileURL(resolve(folder,
  'autonomy/fieldRelations.' + (folder === 'src' ? 'ts' : 'js'))).href);
const hash = data => createHash('sha256').update(data).digest('hex');
const totals = () => ({ pages: 0, questions: 0, answers: 0, single: 0, noAnswer: 0, multiple: 0,
  beforeChosen: 0, beforeCorrect: 0, axisCorrect: 0, sameSubsetAxis: 0,
  baselineCorrect: 0, chosen: 0, correct: 0, sameSubsetBaseline: 0,
  proposedNoAnswer: 0, proposedMultiple: 0, ties: 0, bySide: { right: [0,0], below: [0,0] } });
const all = totals(), languages = {}, assets = {};
const predictions = createHash('sha256');

// Post-hoc counterfactual: a UI tree can omit an Edit. For each originally
// correct accepted link, remove exactly its answer, preserving every other
// object. Count retargeting even when the replacement had a large margin.
// Also quantize all edges to a coarser grid to measure coordinate sensitivity.
const stress = process.argv.includes('--stress');
const perturbation = {
  removed: 0, retargeted: 0, sameSideRetargeted: 0, retargetedRight: 0, retargetedBelow: 0,
  gridPixels: 4, gridStable: 0, gridDeclined: 0, gridSwitched: 0, gridWrong: 0, gridChosen: 0,
};
function grid(b) {
  const g = perturbation.gridPixels;
  return Object.fromEntries(Object.entries(b).map(([k,v]) => [k, Math.round(v/g)*g]));
}

// A second reference only considers objects in an overlapping row to the
// right, or in an overlapping column below. Measure the gap between edges.
function axisDistance(a, b) {
  if (b.x0 >= a.x1 && Math.min(a.y1,b.y1)>Math.max(a.y0,b.y0)) return b.x0 - a.x1;
  if (b.y0 >= a.y1 && Math.min(a.x1,b.x1)>Math.max(a.x0,b.x0)) return b.y0 - a.y1;
  return Infinity;
}
function coordinates(node) {
  const [x0, y0, x1, y1] = node.box;
  return { x0, y0, x1, y1 };
}
function distance(a, b) {
  return Math.hypot(a.x0 + a.x1 - b.x0 - b.x1, a.y0 + a.y1 - b.y0 - b.y1);
}

for (const lang of ['de','es','fr','it','ja','pt','zh']) {
  const file = lang + '.' + split + '.json';
  const bytes = readFileSync(join(root, file));
  assets[file] = hash(bytes);
  const stats = languages[lang] = totals();
  const groups = [all, stats];
  const inc = (k, n = 1) => { for (const s of groups) s[k] += n; };
  const { documents } = JSON.parse(bytes);
  if (documents.length !== (split === 'val' ? 50 : 149)) throw new Error('Unexpected split size');
  for (const { document: nodes } of documents) {
    const q = nodes.filter(el => el.label === 'question');
    const a = nodes.filter(el => el.label === 'answer');
    const labels = q.map(coordinates), boxes = a.map(coordinates);
    const proposed = alignFields(labels, boxes);
    const quantized = stress && new Map(alignFields(labels.map(grid), boxes.map(grid)).map(p => [p.label,p.edit]));
    const before = new Map(['right','below'].flatMap(side => alignFields(labels, boxes, side)).map(p => [p.label,p.edit]));
    const reversed = alignFields([...labels].reverse(), [...boxes].reverse()).reverse()
      .map(p => ({...p, label: labels.length - 1 - p.label, edit: boxes.length - 1 - p.edit}));
    if (JSON.stringify(proposed) !== JSON.stringify(reversed)) throw new Error('Traversal dependence');
    predictions.update(JSON.stringify(proposed) + '\n');
    const byLabel = new Map(proposed.map(p => [p.label, p]));
    if (new Set(proposed.map(p => p.edit)).size !== proposed.length || byLabel.size !== proposed.length) {
      throw new Error('Nonexclusive prediction');
    }
    const lookup = new Set(a.map(node => node.id));
    const links = new Map(q.map(node => [node.id, new Set()]));
    for (const node of nodes) for (const [s, t] of node.linking) {
      if (lookup.has(t)) links.get(s)?.add(t);
      if (lookup.has(s)) links.get(t)?.add(s);
    }
    inc('pages'); inc('questions', q.length); inc('answers', a.length);
    q.forEach((node, i) => {
      const truth = links.get(node.id);
      const p = byLabel.get(i);
      if (truth.size !== 1) {
        inc(truth.size ? 'multiple' : 'noAnswer');
        if (p) inc(truth.size ? 'proposedMultiple' : 'proposedNoAnswer');
        return;
      }
      inc('single');
      const distances = boxes.map(b => distance(labels[i], b));
      const nearest = Math.min(...distances);
      const first = distances.indexOf(nearest);
      const tie = distances.lastIndexOf(nearest) !== first;
      if (tie) inc('ties');
      const hit = !tie && truth.has(a[first].id);
      if (hit) inc('baselineCorrect');
      const gaps = boxes.map(b => axisDistance(labels[i], b));
      const minimum = Math.min(...gaps), index = gaps.indexOf(minimum);
      const axis = Number.isFinite(minimum) && gaps.lastIndexOf(minimum) === index && truth.has(a[index].id);
      if (axis) inc('axisCorrect');
      if (before.has(i)) {
        inc('beforeChosen');
        if (truth.has(a[before.get(i)].id)) inc('beforeCorrect');
      }
      if (quantized && quantized.has(i)) {
        perturbation.gridChosen++;
        if (!truth.has(a[quantized.get(i)].id)) perturbation.gridWrong++;
      }
      if (!p) return;
      if (before.get(i) !== p.edit) throw new Error('Unexpected change to accepted mapping');
      if (axis) inc('sameSubsetAxis');
      const good = truth.has(a[p.edit].id);
      inc('chosen');
      if (hit) inc('sameSubsetBaseline');
      if (good) inc('correct');
      if (good && quantized) {
        perturbation.removed++;
        const remaining = boxes.filter((_, j) => j !== p.edit);
        const newPair = alignFields(labels, remaining).find(edge => edge.label === i);
        if (newPair) {
          perturbation.retargeted++;
          if (newPair.side === 'right') perturbation.retargetedRight++;
          else perturbation.retargetedBelow++;
        }
        if (alignFields(labels, remaining, p.side).some(edge => edge.label === i)) {
          perturbation.sameSideRetargeted++;
        }
        if (!quantized.has(i)) perturbation.gridDeclined++;
        else if (quantized.get(i) === p.edit) perturbation.gridStable++;
        else perturbation.gridSwitched++;
      }
      for (const s of groups) {
        s.bySide[p.side][0] += Number(good);
        s.bySide[p.side][1]++;
      }
    });
  }
}
function summarize(t) {
  return { ...t, precision: t.correct / t.chosen, coverage: t.chosen / t.single,
    beforePrecision: t.beforeCorrect / t.beforeChosen, beforeCoverage: t.beforeChosen / t.single,
    axisAll: t.axisCorrect / t.single, axisOnChosen: t.sameSubsetAxis / t.chosen,
    nearestAll: t.baselineCorrect / t.single, nearestOnChosen: t.sameSubsetBaseline / t.chosen };
}
console.log(JSON.stringify({ split, ...(stress ? { perturbation } : {}), assets, prediction_sha256: predictions.digest('hex'), all: summarize(all),
  languages: Object.fromEntries(Object.entries(languages).map(([k, v]) => [k, summarize(v)])) }, null, 2));
