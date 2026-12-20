// Paired Windows observations on a disposable color fixture, no stored pixels.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import sharp from 'sharp';
// Both arms use this build's encoder. The baseline always transfers a fresh GDI frame.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runId = process.env.DSH_EVIDENCE_RUN;
if (process.platform !== 'win32' || !runId) throw new Error('Requires Windows desktop and run identity');
const out = resolve(process.argv[2]);
mkdirSync(dirname(out), { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'dsh-observe-'));
process.env.DSH_PYTHON = join(root, 'python_service/.venv/Scripts/python.exe');
process.env.DSH_PHYSICAL_KEY_PATH = join(scratch, 'key');
process.env.DSH_PHYSICAL_MMAP_DIR = join(scratch, 'shots');
mkdirSync(process.env.DSH_PHYSICAL_MMAP_DIR);
const samples = [];
let backend, fixture, closed;
try {
  backend = await import('../dist/physicalBackend.js');
  await backend.ensureBackend();
  const { createPerceive } = await import('../dist/autonomy/runtime.perceive.js');
  const { createFramePorts } = await import('../dist/autonomy/visualFreshness.js');
  let sample, bytes;
  const sensors = { readWords: async image => { bytes = image; return []; }, groundVlm: async () => [] };
  const baseline = { ...sensors, lastSnapshotRef: { current: null }, capture: () => backend.captureCleanPng() };
  const conditional = { ...sensors, lastSnapshotRef: { current: null }, onCleanCapture: row => { sample = row; } };
  const readers = Object.fromEntries([['baseline', baseline], ['conditional', conditional]].map(([key, deps]) =>
    [key, createPerceive(deps, createFramePorts(deps).reference)]));
  fixture = spawn(process.env.DSH_PYTHON, [join(root, 'bench/compare-windows-encoding.py'), '--fixture'],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: fixture.stdout });
  closed = once(fixture, 'close');
  const colors = { blue: [20, 55, 96], amber: [225, 135, 56] };
  for (const mode of ['static', 'changing']) for (let round = -2; round < 16; round++) {
    const color = mode === 'changing' && round % 2 ? 'amber' : 'blue';
    const ready = once(lines, 'line', { signal: AbortSignal.timeout(4000) });
    fixture.stdin.write(color + '\n');
    if ((await ready)[0] !== color) throw new Error('fixture rendezvous failed');
    const row = { mode };
    for (const name of round % 2 ? ['conditional', 'baseline'] : ['baseline', 'conditional']) {
      sample = undefined;
      bytes = undefined;
      const start = performance.now();
      const snap = await readers[name]();
      row[name + 'Ms'] = +(performance.now() - start).toFixed(3);
      if (!snap.dhash) throw new Error('missing visual fingerprint');
      const rgb = await sharp(bytes).extract({ left: Math.floor(snap.width / 2), top: Math.floor(snap.height / 2),
        width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      if (rgb.length !== 3 || colors[color].some((v, i) => Math.abs(v - rgb[i]) > 2)) throw new Error('wrong observed fixture color at ' + [mode, round, name].join('/'));
      if (name === 'conditional') {
        if (!sample?.phases || (sample.reused && sample.payloadBytes !== 0)) throw new Error('invalid conditional evidence');
        if (mode === 'changing' && round > -2 && sample.reused) throw new Error('changed frame reused');
        Object.assign(row, { reused: sample.reused, source: sample.phases.source, payloadBytes: sample.payloadBytes });
      }
    }
    if (round >= 0) samples.push(row);
  }
} finally {
  if (fixture) fixture.stdin.end();
  const timer = setTimeout(() => fixture?.kill(), 1500);
  try {
    const [, result] = await Promise.all([backend?.stopBackend(), closed]);
    if (result && result[0] !== 0) throw new Error('fixture failed to close');
  } finally {
    clearTimeout(timer);
    rmSync(scratch, { recursive: true, force: true });
  }
}
writeFileSync(out, JSON.stringify({ runId, evidenceCodeSha256: evidenceCodeSha256(root), warmupPairsPerMode: 2,
  scope: 'paired primary desktop through local perception, OCR and VLM disabled, center color checked outside timer',
  colorsVerified: true, samples }, null, 2), { flag: 'wx' });
