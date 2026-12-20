// Isolated policy replay. Input contains only a user instruction and observed OCR.
// No task IDs, image filenames, platform, target type, evaluation boxes or other labels.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const release = resolve(process.argv[2] ?? 'dist', 'autonomy/policyEngine.js');
const { PolicyEngine } = await import(pathToFileURL(release).href);
const engine = new PolicyEngine({ useVlmWhenUncertain: false });
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { instruction, width, height, words } = JSON.parse(line);
  const elements = [];
  for (const { label, score, rect: r, kind } of words) {
    // Mirror readTextImage and makeDefaultReadWords. Exclude unmeasured text.
    if (!Number.isFinite(score) || score < 0 || score > 1 || !label.trim()
        || (kind === 'cross-scale-iou' && score < 0.5)
        || ![r.x, r.y, r.width, r.height].every(Number.isFinite)
        || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0
        || r.x + r.width > 1 || r.y + r.height > 1) continue;
    const x0 = Math.round(r.x * width), x1 = Math.round((r.x + r.width) * width);
    const y0 = Math.round(r.y * height), y1 = Math.round((r.y + r.height) * height);
    if (x1 <= x0 || y1 <= y0) continue;
    elements.push({
      label, role: 'unknown', source: 'local', confidence: score, interactive: null,
      bbox: { x0, y0, x1, y1 }, center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 },
    });
  }
  const snapshot = { width, height, elements, popups: [], textDigest: elements.map(e => e.label).join(' ') };
  const spec = { goal: instruction, successCriteria: [instruction] };
  const { action } = await engine.decide({ snapshot, spec, goal: {}, history: [] });
  const p = action.kind === 'click' ? action.target?.center : null;
  const point = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? [p.x, p.y] : null;
  process.stdout.write(JSON.stringify(point) + '\n');
}
