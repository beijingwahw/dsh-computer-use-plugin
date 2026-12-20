// Use the production planner to schedule a closed set of inventory edits.
// The two slots are logical candidates. Their coordinates never reach the driver.
import { planPredictively } from '../dist/autonomy/predictivePlanner.js';
import { transitionActionKeyOf } from '../dist/autonomy/counterfactualUtil.js';

const size = 24;
const slots = [0, 1].map(i => ({
  kind: 'click', riskTier: 'benign', utility: 0.5,
  target: {
    label: 'slot' + i, center: { x: i + 0.5, y: 0.5 },
    bbox: { x0: i, x1: i + 1, y0: 0, y1: 1 },
  },
  rationale: '在两条待办记录中优先处理预计可保存的一条',
  expectedEffect: '对应库存记录已保存',
}));
const snapshot = {
  width: 2, height: 1, dhash: 'inventory-pending', elements: [], popups: [],
  takenAt: 0, textDigest: '', focusedRegion: null, sceneLabel: '', degraded: [],
};
const spec = { goal: 'save inventory', successCriteria: ['all rows saved'] };
const keys = slots.map(slot => transitionActionKeyOf(slot, snapshot.width, snapshot.height));

function calibrate(rows, examples) {
  if (!Array.isArray(rows) || rows.length !== size || !Array.isArray(examples) || examples.length !== size)
    throw new Error('invalid-inventory-size');
  const observations = new Map();
  for (const example of examples) {
    if (typeof example?.ok !== 'boolean' || observations.has(example.field))
      throw new Error('invalid-inventory-observation');
    observations.set(example.field, example.ok);
  }
  const probabilities = [];
  for (const row of rows) {
    if (typeof row?.field !== 'string' || !row.field.trim() || !observations.has(row.field))
      throw new Error('unmatched-inventory-field');
    // A Beta(1,1) prior with exactly one observed outcome for this field.
    probabilities.push((1 + Number(observations.get(row.field))) / 3);
    observations.delete(row.field);
  }
  return probabilities;
}

export function planInventory(rows, examples) {
  const probabilities = calibrate(rows, examples);
  const rejectedIndices = probabilities.flatMap((p, i) => p < 0.5 ? [i] : []);
  const order = [];
  const pending = Array.from({ length: size - 1 }, (_, i) => i);
  const receipt = {
    observed: examples.length, accepted: examples.length - rejectedIndices.length,
    decisions: 0, modelReads: 0, modelBacked: 0, overrides: 0, rejectedIndices, order,
  };
  while (pending.length > 1) {
    const pair = pending.slice(0, 2);
    const reads = new Set();
    const result = planPredictively({
      candidates: slots, snapshot, spec,
      options: { maxDepth: 1, maxCandidates: 2, maxModelReads: 2, maxDurationMs: 100 },
      worldModel: {
        predict(from, key) {
          const slot = keys.indexOf(key);
          if (from !== snapshot.dhash || slot < 0) return null;
          reads.add(slot);
          // Expose only the probability mass of reaching the desired state.
          // Scoring a likely rejection as a second destination would reward it.
          return { top: { typeId: 'saved', prob: probabilities[pair[slot]] }, evidence: 1 };
        },
      },
    });
    const index = slots.indexOf(result?.chosen);
    const step = result?.path[0];
    if (index < 0 || reads.size !== 2 || result.budget.exhausted || result.budget.modelReads !== 2 ||
        !step?.modelBacked || step.action !== result.chosen || step.toType !== 'saved' ||
        step.probability !== probabilities[pair[index]] ||
        index !== Number(probabilities[pair[1]] > probabilities[pair[0]]))
      throw new Error('unverified-inventory-decision');
    receipt.decisions++;
    receipt.modelReads += result.budget.modelReads;
    receipt.modelBacked++;
    receipt.overrides += index;
    order.push(pending.splice(index, 1)[0]);
  }
  // One unique remaining edit, then the reserved crash boundary.
  order.push(pending[0], size - 1);
  return { rows: order.map(i => rows[i]), receipt };
}
