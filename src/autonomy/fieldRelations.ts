import type { Bbox } from '../vlm/codec';

export type Placement = 'right' | 'below';
export type LayoutBox = { name: string; bbox: Bbox; enabled: boolean };
export type FieldLayout = { labels: LayoutBox[]; edits: LayoutBox[] };
type Edge = { label: number; edit: number; side: Placement; scores: number[]; strong: boolean };
export type Alignment = { label: number; edit: number; side: Placement; margin: number };

function valid(b: Bbox) {
  return b && [b.x0, b.y0, b.x1, b.y1].every(Number.isFinite) && b.x0 >= 0 && b.y0 >= 0 &&
    b.x1 > b.x0 && b.y1 > b.y0;
}

// Compare the separation of facing edges, not the distance between centers.
// A long input may extend across a page without moving its left edge.
function candidate(a: Bbox, b: Bbox, label: number, edit: number): Edge | null {
  const ah = a.y1 - a.y0, bh = b.y1 - b.y0;
  const aw = a.x1 - a.x0, bw = b.x1 - b.x0;
  const h = Math.max(ah, Math.min(bh, 1.5 * ah));
  const dy = Math.abs((a.y0 + a.y1 - b.y0 - b.y1) / 2);
  const overlapY = (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / Math.min(ah, bh);
  const overlapX = (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) / Math.min(aw, bw);
  const right = (b.x0 - a.x1) / h;
  const below = (b.y0 - a.y1) / h;
  if (right >= -0.12 && right <= 10 && overlapY > 0.15) {
    const d = dy / h, gap = Math.max(0, right);
    return { label, edit, side: 'right', strong: right >= 0 && gap <= 6 && overlapY >= .68 && d <= .38,
      scores: [gap * .35 + d * 2, gap * .20 + d * 3.1, gap * .55 + d * 1.3] };
  }
  if (below >= -0.12 && below <= 4 && overlapX > .2) {
    const left = Math.abs(b.x0 - a.x0) / h;
    const center = Math.abs((a.x0 + a.x1 - b.x0 - b.x1) / 2) / h;
    const d = Math.min(left, center + .15), gap = Math.max(0, below);
    return { label, edit, side: 'below', strong: below >= 0 && gap <= 1.6 && overlapX >= .75 && d <= .65,
      scores: [gap + d * .65 + .16, gap * 1.35 + left * .25 + .08, gap * .65 + d * .85 + .35] };
  }
  return null;
}

// A label and an input must select each other even if the relative importance
// of gap and alignment changes. Disabled and named peers can veto a pairing.
// Keep the two best alternatives per endpoint per metric so ties never depend
// on DOM traversal order. No matching can be manufactured by dropping peers.
type Best = { first: Edge; second: number };
function add(row: Best[], edge: Edge) {
  edge.scores.forEach((score, i) => {
    const best = row[i];
    if (!best || score < best.first.scores[i]) {
      row[i] = { first: edge, second: best?.first.scores[i] ?? Infinity };
    } else best.second = Math.min(score, best.second);
  });
}

function separated(row: Best[], edge: Edge) {
  return Math.min(...row.map(({ first, second }, i) =>
    first === edge ? Math.min(4, second - edge.scores[i]) : -Infinity));
}

// Captions may sit BELOW their own input. In a stacked form an apparent
// label above an input can actually describe the preceding answer. Treat
// that reversed layout as a competing explanation for undirected requests.
function reversedOrCrossed(labels: Bbox[], edits: Bbox[], edge: Edge) {
  const a = labels[edge.label], b = edits[edge.edit];
  const h = a.y1 - a.y0;
  const over = (u: Bbox, v: Bbox, gap: number) =>
    u.y1 <= v.y0 && v.y0 - u.y1 < gap * h && Math.min(u.x1, v.x1) > Math.max(u.x0, v.x0);
  return edits.some(e => over(e, a, 2.25) || over(e, b, 2)) ||
    labels.some(l => l.x1 <= b.x0 && b.x0 - l.x1 < h * 18 && Math.min(l.y1, b.y1) > Math.max(l.y0, b.y0));
}

/** Geometry only. No text, stored values or answer links enter the ranking. */
export function alignFields(labels: Bbox[], edits: Bbox[], requestedSide?: Placement): Alignment[] {
  if (!labels.length || !edits.length || labels.length > 1024 || edits.length > 512 ||
      labels.length * edits.length > 100_000 || !labels.every(valid) || !edits.every(valid)) return [];
  const forward: Best[][] = labels.map(() => []);
  const reverse: Best[][] = edits.map(() => []);
  for (let i = 0; i < labels.length; i++) {
    for (let j = 0; j < edits.length; j++) {
      const edge = candidate(labels[i], edits[j], i, j);
      if (edge) { add(forward[i], edge); add(reverse[j], edge); }
    }
  }
  const pairs: Alignment[] = [];
  for (const row of forward) {
    const edge = row[0]?.first;
    if (!edge?.strong) continue;
    const margin = Math.min(separated(row, edge), separated(reverse[edge.edit], edge));
    if (margin < .25 || (requestedSide && requestedSide !== edge.side)) continue;
    if (!requestedSide && edge.side === 'below' && (margin < .65 || reversedOrCrossed(labels, edits, edge))) continue;
    const { label, edit, side } = edge;
    pairs.push({ label, edit, side, margin: Math.round(margin * 1000) / 1000 });
  }
  return pairs;
}
