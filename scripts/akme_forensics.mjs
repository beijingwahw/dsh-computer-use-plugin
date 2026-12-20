// scripts/akme_forensics.mjs — ΑΚΜΗ 真机取证轮（只读半面）
//
// 目的：在真实 Windows 机器上经 python_service 生产路径（真 FastAPI 服务 +
// 回环 TCP + CapToken 鉴权 + nonce 防重放）采集**只读**取证指标：
//   · /health（屏幕尺寸/能力位图）与 /displays（多屏清单）；
//   · /take_screenshot × N：端到端延迟分布 + PNG 字节分布 + dhash 稳定性
//     （空闲屏连续采样：distinct dhash 数 + 相邻汉明距离 max/mean）；
//   · 变化门控（gate）单例：同 dhash_ref 再拍 ⇒ unchanged（真屏上验证门控路径）；
//   · meta_only（纯指纹、零编码零传图）延迟分布 —— 轮询路径的真实成本；
//   · jpeg q=60 三例 —— 编码成本经济面（级联/增量编码的成本数据）；
//   · /wait_stable 单例 —— settle 轮数 + 终态 dhash；
//   · /hit_test 屏心单例 —— UIA 深度遍历延迟（只读）；
//   · /cursor 单例 —— 光标位置读取延迟。
//
// 纪律（与 real_probe.py 同宪法）：
//   · **零副作用**：不移动鼠标、不点击、不敲键 —— 只读端点独占；
//   · **零像素落盘**：报告只含指标（延迟/字节/哈希），绝不保存帧内容；
//   · 产出到 python_service/akme_forensics_report.json，exit 0 = 采集完成；
//   · 服务探活失败 ⇒ 诚实 exit 1（不伪造任何数字）。
//
// 用法：node --import ./test/register.mjs scripts/akme_forensics.mjs
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), '..');
const PY_ROOT = join(ROOT, 'python_service');
const REPORT_PATH = join(PY_ROOT, 'akme_forensics_report.json');
const N_SHOT = 20;
const N_META = 10;
const N_BATCH = 10;
const BATCH_POINTS = [
  { x: 0.25, y: 0.25 },
  { x: 0.50, y: 0.25 },
  { x: 0.75, y: 0.25 },
  { x: 0.50, y: 0.50 },
];

const { resolvePythonBin } = await import('../src/physicalExecution/pythonBin.ts');
const { mintToken } = await import('../src/physicalExecution/capToken.ts');
const { ALL_CAPS } = await import('../src/physicalExecution/index.ts');
const { createPhysicalExecution } = await import('../src/physicalExecution/compose.ts');

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => res(p));
    });
    srv.on('error', rej);
  });
}

async function startService() {
  const port = await freePort();
  const tmp = mkdtempSync(join(tmpdir(), 'akme-forensics-'));
  const keyPath = join(tmp, 'forensics.key');
  writeFileSync(keyPath, randomBytes(32));
  const proc = spawn(resolvePythonBin(), ['-m', 'dsh_physical'], {
    cwd: PY_ROOT,
    env: {
      ...process.env,
      DSH_PHYSICAL_TRANSPORT: 'tcp',
      DSH_PHYSICAL_TCP_HOST: '127.0.0.1',
      DSH_PHYSICAL_TCP_PORT: String(port),
      DSH_PHYSICAL_KEY_PATH: keyPath,
      DSH_PHYSICAL_SHOT_TRANSPORT: 'base64',
      // 只在取证探针显式开启时走 GPU Desktop Duplication，失败由服务端
      // 诚实降级到 GDI。这样可以把捕获后端的真实收益单独归因，不能把
      // fallback 伪装成 DXGI 成功。
      DSH_PHYSICAL_SHOT_BACKEND: process.env.DSH_REAL_LATENCY_SHOT_BACKEND ?? 'dxgi',
      DSH_PHYSICAL_PID_ATTESTATION: 'false',
      DSH_PHYSICAL_L1_BACKEND: 'uiautomation', // Z-1 第三通道在场（只读 accessibility 查询）
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) return null;
    try {
      const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return { proc, port, keyPath, baseUrl };
    } catch { /* 尚未就绪 */ }
    await new Promise(r => setTimeout(r, 250));
  }
  try { proc.kill(); } catch { /* noop */ }
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* noop */ }
  return null;
}

async function authedFetch(svc, path, init = {}) {
  const keyBytes = new Uint8Array(readFileSync(svc.keyPath));
  const r = await fetch(`${svc.baseUrl}${path}`, {
    ...init,
    method: init.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      'X-Cap-Token': mintToken(keyBytes, process.pid, ALL_CAPS, 120),
      'X-Request-Id': randomUUID(),
    },
    signal: AbortSignal.timeout(30_000),
  });
  return { httpStatus: r.status, json: await r.json() };
}

const post = (svc, path, body) => authedFetch(svc, path, { method: 'POST', body: JSON.stringify(body) });
const get = (svc, path) => authedFetch(svc, path);

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    n: s.length,
    min: Math.round(s[0] * 100) / 100,
    median: Math.round(q(0.5) * 100) / 100,
    p95: Math.round(q(0.95) * 100) / 100,
    max: Math.round(s[s.length - 1] * 100) / 100,
  };
}

function resultOrThrow(result, label) {
  if (!result || result.ok !== true) {
    throw new Error(`${label} failed: ${JSON.stringify(result?.error ?? result).slice(0, 400)}`);
  }
  return result.value;
}

function hammingHex(a, b) {
  const n = Math.min(a.length, b.length);
  let d = 0;
  for (let i = 0; i < n; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

const svc = await startService();
if (!svc) {
  console.error('[akme-forensics] 服务未能拉起 —— 诚实退出（不伪造数字）');
  process.exit(1);
}

const report = {
  schema: 'akme-forensics/3',
  scope: 'read-only-screen-half',
  samples: {},
  production_adapter: { enabled: true, scope: 'createPhysicalExecution→HTTP→dsh_physical→Windows desktop' },
};
const captureBackendObserved = new Set();
function noteCaptureBackend(value) {
  if (!value || typeof value !== 'object') return;
  const dxgi = value.dxgi;
  if (dxgi && typeof dxgi === 'object' && dxgi.backend === 'dxgi') {
    captureBackendObserved.add('dxgi');
  } else if (typeof value.note === 'string' && /dxgi/i.test(value.note)) {
    captureBackendObserved.add('dxgi-degraded');
  } else {
    captureBackendObserved.add('gdi-or-unreported');
  }
}
try {
  let pyVer = 'unknown';
  try {
    const r = spawnSync(resolvePythonBin(), ['--version'], { encoding: 'utf8' });
    pyVer = (r.stdout ?? '').trim() || (r.stderr ?? '').trim();
  } catch { /* 版本探针失败不阻断取证 */ }

  // ① /health + /displays
  const health = await get(svc, '/health');
  const displays = await get(svc, '/displays');

  // ② 全帧 PNG × N：延迟 + 字节 + dhash 稳定性
  const lat = [], bytes = [], dhashes = [];
  for (let i = 0; i < N_SHOT; i++) {
    const t0 = performance.now();
    const r = await post(svc, '/take_screenshot', { format: 'png', want_hashes: true });
    const dt = performance.now() - t0;
    if (r.httpStatus !== 200) throw new Error(`take_screenshot #${i} http=${r.httpStatus}: ${JSON.stringify(r.json).slice(0, 200)}`);
    const j = r.json?.data ?? r.json;
    noteCaptureBackend(j);
    lat.push(dt);
    const b64 = typeof j?.image_base64 === 'string' ? j.image_base64 : '';
    bytes.push(typeof j?.size === 'number' && j.size > 0 ? j.size : Math.ceil(b64.length * 3 / 4));
    if (typeof j?.dhash === 'string') dhashes.push(j.dhash);
  }
  const consecHam = [];
  for (let i = 1; i < dhashes.length; i++) consecHam.push(hammingHex(dhashes[i - 1], dhashes[i]));
  const distinct = new Set(dhashes).size;

  // ③ 变化门控单例（真屏验证 unchanged 路径）
  const last = dhashes[dhashes.length - 1];
  const gateR = last
    ? (await post(svc, '/take_screenshot', { format: 'png', meta_only: true, gate: { dhash_ref: last, distance: 0 } }))
    : null;

  // ④ meta_only × N（纯指纹轮询路径）
  const metaLat = [], metaDh = [];
  for (let i = 0; i < N_META; i++) {
    const t0 = performance.now();
    const r = await post(svc, '/take_screenshot', { format: 'png', meta_only: true, want_hashes: true });
    metaLat.push(performance.now() - t0);
    const j = r.json?.data ?? r.json;
    if (typeof j?.dhash === 'string') metaDh.push(j.dhash);
  }

  // ⑤ jpeg q=60 × 3（编码成本经济面）
  const jpLat = [], jpBytes = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const r = await post(svc, '/take_screenshot', { format: 'jpeg', quality: 60 });
    jpLat.push(performance.now() - t0);
    const j = r.json?.data ?? r.json;
    const b64 = typeof j?.image_base64 === 'string' ? j.image_base64 : '';
    jpBytes.push(typeof j?.size === 'number' && j.size > 0 ? j.size : Math.ceil(b64.length * 3 / 4));
  }

  // ⑥ wait_stable 单例（settle 轮数 + 终态 dhash）
  const wsT0 = performance.now();
  const ws = await post(svc, '/wait_stable', {});
  const wsDt = performance.now() - wsT0;
  const wsJ = ws.json?.data ?? ws.json;

  // ⑦ hit_test 屏心（UIA 只读深探）+ ⑧ cursor
  const scr = health.json?.data?.screen ?? health.json?.screen ?? {};
  // Z-1 契约：hit_test 收归一化坐标（0..1）—— 屏心 = (0.5, 0.5)
  const htT0 = performance.now();
  const ht = await post(svc, '/hit_test', { x: 0.5, y: 0.5 });
  const htDt = performance.now() - htT0;
  const curT0 = performance.now();
  const cur = await get(svc, '/cursor');
  const curDt = performance.now() - curT0;

  // ── ⑨ 生产适配器真实端到端链路 ──
  // 直连取证保留作为服务端基线。这里通过正式 TS 适配器重新走鉴权、
  // 请求封装、响应解码和错误映射，测量 agent 生产调用面到真实桌面的完整路径。
  // 默认只读。DSH_REAL_LATENCY_INPUT=1 时才增加一次安全的 move_mouse 到屏幕中心，
  // 不点击、不键入，结果单独标记为 physical_input_motion。
  const adapter = createPhysicalExecution({
    baseUrl: svc.baseUrl,
    keyPath: svc.keyPath,
    timeoutMs: 30_000,
    enableAuth: true,
    healthCheckIntervalMs: 0,
  });
  const adapterSamples = {
    health_fresh_ms: [],
    screenshot_png_ms: [],
    screenshot_meta_ms: [],
    hit_test_ms: [],
    hit_test_batch_ms: [],
    hit_test_serial4_ms: [],
    cursor_ms: [],
    move_mouse_ms: [],
  };
  try {
    resultOrThrow(await adapter.init(), 'adapter.init');
    const tHealth = performance.now();
    resultOrThrow(await adapter.health(true), 'adapter.health');
    adapterSamples.health_fresh_ms.push(performance.now() - tHealth);

    for (let i = 0; i < 10; i++) {
      let t = performance.now();
      noteCaptureBackend(resultOrThrow(await adapter.takeScreenshot({ format: 'png', wantHashes: true }), 'adapter.takeScreenshot'));
      adapterSamples.screenshot_png_ms.push(performance.now() - t);

      t = performance.now();
      noteCaptureBackend(resultOrThrow(await adapter.takeScreenshot({ format: 'png', metaOnly: true, wantHashes: true }), 'adapter.takeScreenshot(metaOnly)'));
      adapterSamples.screenshot_meta_ms.push(performance.now() - t);

      t = performance.now();
      resultOrThrow(await adapter.hitTest({ x: 0.5, y: 0.5 }), 'adapter.hitTest');
      adapterSamples.hit_test_ms.push(performance.now() - t);

      t = performance.now();
      resultOrThrow(await adapter.getCursor(), 'adapter.getCursor');
      adapterSamples.cursor_ms.push(performance.now() - t);
    }

    // Ω-5 批量结构查询的真实桌面证据。每轮同时测四点逐次往返与一次
    // /hit_test_batch，量化网络/鉴权/HTTP envelope 的往返压缩收益。
    for (let i = 0; i < N_BATCH; i++) {
      let t = performance.now();
      for (const point of BATCH_POINTS) {
        resultOrThrow(await adapter.hitTest(point), 'adapter.hitTest(serial4)');
      }
      adapterSamples.hit_test_serial4_ms.push(performance.now() - t);

      t = performance.now();
      const batch = resultOrThrow(await adapter.hitTestBatch({ points: BATCH_POINTS }), 'adapter.hitTestBatch');
      if (!Array.isArray(batch?.results) || batch.results.length !== BATCH_POINTS.length) {
        throw new Error(`adapter.hitTestBatch returned ${JSON.stringify(batch).slice(0, 300)}`);
      }
      adapterSamples.hit_test_batch_ms.push(performance.now() - t);
    }

    if (process.env.DSH_REAL_LATENCY_INPUT === '1') {
      const t = performance.now();
      resultOrThrow(await adapter.moveMouse({ x: 0.5, y: 0.5, durationMs: 0 }), 'adapter.moveMouse');
      adapterSamples.move_mouse_ms.push(performance.now() - t);
    }
  } finally {
    adapter.reset();
  }
  report.production_adapter.input_motion_enabled = process.env.DSH_REAL_LATENCY_INPUT === '1';
  report.production_adapter.samples = {
    health_fresh: { n: adapterSamples.health_fresh_ms.length, latency_ms: stats(adapterSamples.health_fresh_ms) },
    screenshot_png: { n: adapterSamples.screenshot_png_ms.length, latency_ms: stats(adapterSamples.screenshot_png_ms) },
    screenshot_meta: { n: adapterSamples.screenshot_meta_ms.length, latency_ms: stats(adapterSamples.screenshot_meta_ms) },
    hit_test: { n: adapterSamples.hit_test_ms.length, latency_ms: stats(adapterSamples.hit_test_ms) },
    hit_test_serial4: { n: adapterSamples.hit_test_serial4_ms.length, latency_ms: stats(adapterSamples.hit_test_serial4_ms) },
    hit_test_batch: { n: adapterSamples.hit_test_batch_ms.length, latency_ms: stats(adapterSamples.hit_test_batch_ms) },
    cursor: { n: adapterSamples.cursor_ms.length, latency_ms: stats(adapterSamples.cursor_ms) },
    ...(adapterSamples.move_mouse_ms.length > 0
      ? { physical_input_motion: { n: 1, latency_ms: stats(adapterSamples.move_mouse_ms) } }
      : { physical_input_motion: { n: 0, latency_ms: null, note: '默认关闭，需 DSH_REAL_LATENCY_INPUT=1 显式启用' } }),
  };

  report.env = {
    ts: new Date().toISOString(),
    python: pyVer,
    platform: process.platform,
    node: process.version,
    production_adapter: 'createPhysicalExecution',
    note: process.env.DSH_REAL_LATENCY_INPUT === '1'
      ? '默认只读取证；本次显式启用一次 move_mouse 到屏幕中心，不点击、不键入；零像素/零窗口标题落盘'
      : '只读取证：零鼠标/键盘副作用；零像素/零窗口标题落盘（报告仅指标与控件类型）',
    shot_backend_requested: process.env.DSH_REAL_LATENCY_SHOT_BACKEND ?? 'dxgi',
    shot_backend_observed: [...captureBackendObserved].sort(),
  };
  report.endpoints = {
    health: { httpStatus: health.httpStatus, screen: scr, capabilities: health.json?.data?.capabilities ?? health.json?.capabilities ?? null },
    displays: { httpStatus: displays.httpStatus, count: (() => { const j = displays.json; const d = j?.displays ?? j?.data?.displays ?? (Array.isArray(j?.data) ? j.data : null); return Array.isArray(d) ? d.length : null; })() },
  };
  report.samples = {
    screenshot_png: { n: N_SHOT, latency_ms: stats(lat), png_bytes: stats(bytes), dhash: { distinct, samples: dhashes.length, consecutive_hamming: consecHam.length ? stats(consecHam) : null } },
    change_gate: gateR ? { httpStatus: gateR.httpStatus, unchanged: (gateR.json?.data ?? gateR.json)?.unchanged ?? null } : null,
    meta_only: { n: N_META, latency_ms: stats(metaLat), dhash_stable: metaDh.length > 1 ? new Set(metaDh).size === 1 : null },
    jpeg_q60: { n: 3, latency_ms: stats(jpLat), bytes: stats(jpBytes) },
    wait_stable: { wall_latency_ms: Math.round(wsDt * 100) / 100, server_elapsed_ms: wsJ?.elapsed_ms ?? null, polls: wsJ?.polls ?? null, stable: wsJ?.stable ?? null, stable_distance: wsJ?.stable_distance ?? null, dhash: wsJ?.dhash ?? null },
    hit_test_center: { latency_ms: Math.round(htDt * 100) / 100, httpStatus: ht.httpStatus, classification: (ht.json?.data ?? ht.json)?.classification ?? (ht.json?.data ?? ht.json)?.control_type ?? null, available: (ht.json?.data ?? ht.json)?.available ?? null },
    cursor_read: { latency_ms: Math.round(curDt * 100) / 100, httpStatus: cur.httpStatus },
  };
} finally {
  try { svc.proc.kill(); } catch { /* noop */ }
  try { rmSync(dirname(svc.keyPath), { recursive: true, force: true }); } catch { /* noop */ }
}

writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n');
console.log(`[akme-forensics] 只读取证完成 → ${pathResolve(REPORT_PATH).replace(ROOT + '\\', '')}`);
console.log(JSON.stringify(report.samples, null, 2));
