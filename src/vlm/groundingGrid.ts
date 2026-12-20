// Optional coordinate grid for VLM grounding. The grid changes no pixel geometry;
// it only gives the model calibrated visual reference lines and numeric labels.
import { getSharp } from '../_legacyDeps';

export interface GroundingGridOptions {
  /** Target grid columns; clamped to 2..64. Default 20. */
  columns?: number;
  /** Target grid rows; clamped to 2..64. Default 12. */
  rows?: number;
}

export interface GroundingGridResult {
  ok: boolean;
  buffer?: Buffer;
  width?: number;
  height?: number;
  columns?: number;
  rows?: number;
  stepX?: number;
  stepY?: number;
  error?: string;
}

function clampCount(value: unknown, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(64, Math.max(2, n));
}

/**
 * Render a deterministic coordinate grid over a screenshot. Any failure returns
 * ok:false; callers may honestly degrade to the unannotated frame.
 */
export async function applyGroundingGrid(
  buffer: Buffer,
  opts?: GroundingGridOptions,
): Promise<GroundingGridResult> {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { ok: false, error: 'grounding grid: empty screenshot buffer' };
    }
    const sharp = await getSharp();
    const meta = await sharp(buffer).metadata();
    const width = Number(meta.width);
    const height = Number(meta.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
      return { ok: false, error: 'grounding grid: image dimensions unavailable' };
    }
    const columns = clampCount(opts?.columns, 20);
    const rows = clampCount(opts?.rows, 12);
    const stepX = Math.max(1, Math.ceil(width / columns));
    const stepY = Math.max(1, Math.ceil(height / rows));
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`;
    for (let x = 0; x <= width; x += stepX) {
      svg += `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="rgba(0,120,255,0.35)" stroke-width="1"/>`
        + `<text x="${x + 2}" y="14" font-family="Arial, sans-serif" font-size="10" fill="#1d4ed8">${x}</text>`;
    }
    for (let y = 0; y <= height; y += stepY) {
      svg += `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="rgba(0,120,255,0.35)" stroke-width="1"/>`
        + `<text x="2" y="${y + 12}" font-family="Arial, sans-serif" font-size="10" fill="#1d4ed8">${y}</text>`;
    }
    svg += '</svg>';
    const out = await sharp(buffer)
      .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
      .png()
      .toBuffer();
    return { ok: true, buffer: out, width, height, columns, rows, stepX, stepY };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `grounding grid: ${message.slice(0, 200)}` };
  }
}
