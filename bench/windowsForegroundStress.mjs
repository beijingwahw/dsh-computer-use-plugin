import { cpus, availableParallelism } from 'node:os';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { setTimeout as sleep } from 'node:timers/promises';

// Workers live only in the probe process and have their own hard stop.
if (!isMainThread && workerData?.foregroundLoad === true) {
  const state = new Int32Array(workerData.stop);
  const deadline = performance.now() + 300_000;
  let value = 1;
  parentPort.postMessage('ready');
  while (!Atomics.load(state, 0) && performance.now() < deadline) {
    for (let j = 0; j < 32768; j++) value = Math.imul(value + j, 1664525) + 1013904223;
  }
  Atomics.store(state, 1, value);
}

function cpu() {
  let total = 0, idle = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { total, idle };
}

const ms = t => Number(t.toFixed(2));
const routes = new Set(['direct', 'delayed', 'fallback', 'late-fallback', 'reacquired']);

export function foregroundLoad(count, workers) {
  const capacity = availableParallelism();
  if (!Number.isInteger(count) || count < 20 || count > 1500 || count % 20 ||
      !Number.isInteger(workers) || workers < 1 || workers > Math.min(24, Math.floor(capacity * 0.8)))
    throw new Error('invalid stress size or worker count');
  const stop = new SharedArrayBuffer(8);
  const threads = [];
  const report = { count, workers, capacity, logical: cpus().length, stopped: false, rows: [], samples: [] };
  let lost = false;
  return {
    report,
    async run({ system, pad, edge, digest, verify }) {
      const ready = [];
      for (let i = 0; i < workers; i++) {
        const worker = new Worker(new URL(import.meta.url), { workerData: { foregroundLoad: true, stop } });
        threads.push(worker);
        worker.on('error', () => { lost = true; });
        worker.on('exit', () => { if (!Atomics.load(new Int32Array(stop), 0)) lost = true; });
        ready.push(once(worker, 'message'));
      }
      await Promise.all(ready);
      await sleep(650);
      await verify();
      const origin = await system.getForegroundWindowIdentity();
      if (!origin || ![pad, edge].includes(origin.windowId) || origin.isModal)
        throw new Error('foreground outside isolated fixture pair');
      let from = origin.windowId;
      const start = performance.now();
      let before = cpu();
      for (let i = 0; i < count; i++) {
        if (lost || performance.now() - start > 240_000) throw new Error('load lost or deadline reached');
        const to = from === pad ? edge : pad;
        const current = await system.getForegroundWindowIdentity();
        if (current?.windowId !== from || current.isModal) throw new Error('external focus change during stress');
        const entered = performance.now();
        const row = { seq: i + 1, from: digest(from), to: digest(to) };
        report.rows.push(row);
        try {
          const result = await system.switchWindowById(to);
          row.activation = result.activation;
          row.switchMs = ms(performance.now() - entered);
          const read = await system.getForegroundWindowIdentity();
          row.readback = digest(read?.windowId);
          row.elapsedMs = ms(performance.now() - entered);
          if (read?.windowId !== to || read.isModal || !routes.has(row.activation))
            throw new Error('foreground readback failed');
        } catch (error) {
          row.elapsedMs = ms(performance.now() - entered);
          row.failure = String(error?.message).match(/foreground-[a-z-]+/)?.[0] ?? 'unconfirmed';
          throw error;
        }
        from = to;
        if ((i + 1) % 20 === 0) {
          await verify();
          const after = cpu();
          report.samples.push({ through: i + 1, total: after.total - before.total, idle: after.idle - before.idle });
          before = after;
        }
      }
      report.durationMs = ms(performance.now() - start);
    },
    async close() {
      Atomics.store(new Int32Array(stop), 0, 1);
      const result = await Promise.allSettled(threads.map(thread => thread.terminate()));
      report.stopped = !lost && result.length === workers && result.every(r => r.status === 'fulfilled');
    },
  };
}

// Recompute the sampled host utilization and all per-request identities.
export function checkForegroundStress(report, long = false) {
  const s = report?.stress;
  if (!s) return long ? ['stress missing'] : [];
  const pad = report.arms?.[0]?.windowBinding?.hostWindowDigest;
  const edge = report.edge?.windowDigest;
  if (!pad || !edge || pad === edge || !Number.isSafeInteger(s.count) || s.count % 20 !== 0 ||
      s.count < (long ? 300 : 20) || s.count > 1500 || !Number.isSafeInteger(s.workers) || s.workers < 1 ||
      !Number.isSafeInteger(s.logical) || !Number.isSafeInteger(s.capacity) || s.capacity > s.logical ||
      s.workers > Math.min(24, s.capacity * 0.8) || s.stopped !== true ||
      !Array.isArray(s.rows) || s.rows.length !== s.count || !Array.isArray(s.samples) ||
      s.samples.length !== s.count / 20 || !Number.isFinite(s.durationMs) || s.durationMs <= 0 ||
      !(s.durationMs <= report.probePhases?.startupMs)) return ['stress shape or lifetime'];
  let elapsed = 0, total = 0, idle = 0;
  for (const [i, r] of s.rows.entries()) {
    if (r?.seq !== i + 1 || ![pad, edge].includes(r.from) || r.to !== (r.from === pad ? edge : pad) ||
        (i && s.rows[i - 1].to !== r.from) || r.readback !== r.to || !routes.has(r.activation) ||
        'failure' in r || !Number.isFinite(r.elapsedMs) || !Number.isFinite(r.switchMs) ||
        r.switchMs <= 0 || r.elapsedMs < r.switchMs) return ['stress handoff ' + (i + 1)];
    elapsed += r.elapsedMs;
  }
  for (const [i, sample] of s.samples.entries()) {
    if (sample?.through !== (i + 1) * 20 || !Number.isSafeInteger(sample.total) || sample.total <= 0 ||
        !Number.isSafeInteger(sample.idle) || sample.idle < 0 || sample.idle > sample.total) return ['stress CPU sample'];
    total += sample.total;
    idle += sample.idle;
  }
  if (elapsed > s.durationMs + s.count * 0.0051 || Math.abs(total / s.logical - s.durationMs) > s.durationMs * 0.15)
    return ['stress timing'];
  return long && 1 - idle / total < 0.55 ? ['stress load below 55%'] : [];
}
