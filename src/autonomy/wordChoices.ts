import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { classifyClickRisk } from './policyEngineUtil';
import type { UiaPerceptionResult } from './uiaPerception';

const indexSha256 = '0e39599b0bc8bd07d93dc05da80d6c4d1ad02edf4750c774c178314c66838752';
const relations = ['identity', 'synset', 'similar', 'adjective-cluster', 'related', 'taxonomy', 'lexical-bridge'];
const word = /^[a-zA-Z]{2,32}$/;
let cache: string | undefined;

function load(): string {
  if (cache !== undefined) return cache;
  const url = new URL('../../knowledge/word-choices/en.tsv.gz', import.meta.url);
  const bytes = gunzipSync(readFileSync(url), { maxOutputLength: 12 * 1024 * 1024 });
  if (createHash('sha256').update(bytes).digest('hex') !== indexSha256) {
    throw new Error('Word-choice index digest mismatch');
  }
  return cache = bytes.toString('ascii');
}

// Search sorted rows in place. Avoid allocating a map of every English pair.
function lookup(index: string, prefix: string): string | undefined {
  let lo = 0, hi = index.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const start = Math.max(lo, index.lastIndexOf('\n', mid - 1) + 1);
    const end = index.indexOf('\n', mid);
    const row = index.slice(start, end);
    if (row.startsWith(prefix)) return row.slice(prefix.length);
    if (row < prefix) lo = end + 1;
    else hi = start;
  }
  return undefined;
}

export type WordChoiceEvidence = {
  requested: string;
  relation: string;
  noun_inflection: boolean;
  vector_corroborated: boolean;
};

function forms(index: string, token: string): string[] {
  const key = token.toLowerCase();
  const base = lookup(index, '~' + key + '\t');
  return base ? [key, base] : [key];
}

function match(index: string, term: string, option: string, strict: boolean): WordChoiceEvidence | null {
  const source = forms(index, term), target = forms(index, option);
  let best: WordChoiceEvidence | null = null, rank = Infinity;
  for (const a of source) {
    for (const b of target) {
      const code = a === b ? '0' : lookup(index, (a < b ? a + '\t' + b : b + '\t' + a) + '\t');
      if (!code) continue;
      if (code === '!') return null; // antonyms override any positive sense
      const kind = Number(code[0]);
      if ((strict && kind > 1) || kind >= rank) continue;
      rank = kind;
      best = {
        requested: term, relation: relations[kind],
        noun_inflection: a !== source[0] || b !== target[0],
        vector_corroborated: code.endsWith('+'),
      };
    }
  }
  return best;
}

// A local best option can be another word's only candidate. Find a complete
// injective assignment, then prove uniqueness by excluding each matched edge.
function assignment(rows: number[][], avoidRow = -1, avoidCol = -1): number[] | null {
  const owner = new Map<number, number>();
  function assign(row: number, visited: Set<number>): boolean {
    for (const col of rows[row]) {
      if ((row === avoidRow && col === avoidCol) || visited.has(col)) continue;
      visited.add(col);
      const other = owner.get(col);
      if (other === undefined || assign(other, visited)) {
        owner.set(col, row);
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i < rows.length; i++) if (!assign(i, new Set())) return null;
  const chosen: number[] = [];
  for (const [col, row] of owner) chosen[row] = col;
  return chosen;
}

/** This port can resolve only explicitly requested word-choice checkboxes.
 * Never turn UI text into a new verb, a commit button or a user instruction. */
export function resolveWordChoices(
  terms: string[], tree: UiaPerceptionResult, strict: boolean,
): Array<{ label: string; evidence: WordChoiceEvidence }> | null {
  if (!terms.length || terms.length > 16 || tree.elements.length > 4096 ||
      tree.disabledControls?.some(e => e.role === 'checkbox' || e.role === 'radio') ||
      tree.elements.some(e => e.role === 'radio')) return null;
  const boxes = tree.elements.filter(e => e.role === 'checkbox');
  const unique = (list: string[]) => list.every(w => typeof w === 'string' && word.test(w)) &&
    new Set(list.map(w => w.toLowerCase())).size === list.length;
  if (terms.length > boxes.length || boxes.length > 32 || !unique(terms) || !unique(boxes.map(e => e.label)) ||
      boxes.some(e => e.source !== 'uia' || typeof e.checked !== 'boolean' ||
        !Number.isFinite(e.confidence) || e.confidence < 0.8)) return null;
  let index: string;
  try { index = load(); } catch { return null; }
  const evidence = terms.map(term => boxes.map(box => match(index, term, box.label, strict)));
  const rows = evidence.map(row => row.flatMap((edge, i) => edge ? [i] : []));
  const plan = assignment(rows);
  if (!plan || plan.some((col, row) => assignment(rows, row, col) !== null)) return null;
  if (plan.some((col, row) => classifyClickRisk(boxes[col].label) !== 'benign' ||
      classifyClickRisk(terms[row]) !== 'benign')) return null;
  return plan.map((col, row) => ({ label: boxes[col].label, evidence: evidence[row][col]! }));
}
