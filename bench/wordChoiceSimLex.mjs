// Replays single-pair evidence acceptance, not a ranking or correlation benchmark.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolveWordChoices } from '../dist/autonomy/wordChoices.js';

const input = readFileSync(process.argv[2]);
const sha256 = createHash('sha256').update(input).digest('hex');
if (sha256 !== 'ca00ff8515a36cde32d13c2b83def23f5a167b67db93ebfcfb7dae039ba22c0b') {
  throw new Error('Supply the original SimLex-999.txt, including original line endings');
}
const lines = input.toString('utf8').trimEnd().split(/\r?\n/).slice(1);
if (lines.length !== 999) throw new Error('Incomplete SimLex-999 data');
const groups = Array.from({ length: 5 }, (_, i) => ({
  min: i * 2, max: i * 2 + 2, pairs: 0, synonym: 0, similar: 0,
}));
for (const line of lines) {
  const [a, b, , score] = line.split('\t');
  const group = groups[Math.min(4, Math.floor(Number(score) / 2))];
  const tree = {
    windowRect: { x0: 0, y0: 0, x1: 320, y1: 320 },
    elements: [{ role: 'checkbox', source: 'uia', checked: false, confidence: 0.98,
      label: b, bbox: { x0: 10, y0: 10, x1: 30, y1: 30 } }],
  };
  group.pairs++;
  for (const strict of [true, false]) {
    if (resolveWordChoices([a], tree, strict)) group[strict ? 'synonym' : 'similar']++;
  }
}
console.log(JSON.stringify({ sha256, groups }, null, 2));
