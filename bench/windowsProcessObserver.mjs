// Independent WMI and UI Automation readers. Neither sends input to a window.
import childProcess from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export function processObserver(PYTHON, OBSERVER, temp) {
  const processQueries = [];
  const documentQueries = [];
  const measureMs = value => Number(value.toFixed(2));
  let monitor;
  let documents;
  function startMonitor(command) {
    const child = childProcess.spawn(PYTHON, [OBSERVER, command, temp], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: child.stdout });
    const closed = once(child, 'close').catch(() => [-1]);
    child.stdin.on('error', () => child.kill());
    let busy = false;
    let requestSeq = 0;
    return {
      async read(payload) {
        if (busy || child.exitCode !== null || child.signalCode) throw new Error('process observer unavailable');
        busy = true;
        const seq = ++requestSeq;
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 8000);
        try {
          const reply = once(lines, 'line', { signal: abort.signal });
          child.stdin.write(JSON.stringify({ ...payload, seq }) + '\n');
          const [text] = await Promise.race([reply, closed.then(() => { throw new Error('observer exited'); })]);
          const response = JSON.parse(text);
          if (response.seq !== seq) throw new Error('out-of-order process reply');
          return response;
        } catch (error) { child.kill(); throw error; }
        finally { clearTimeout(timer); abort.abort(); busy = false; }
      },
      async stop() {
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), 1500);
        try { return (await closed)[0] === 0; }
        finally { clearTimeout(timer); lines.close(); }
      },
    };
  }

  // The two app initializers may need WMI at the same time. Serialize only
  // requests on this pipe. UI Automation and native inventory stay independent.
  let pending = Promise.resolve();
  function processBindings(...args) {
    const request = pending.then(() => queryBindings(...args));
    pending = request.catch(() => {});
    return request;
  }

  async function queryBindings(image, target, pid) {
    const start = performance.now();
    monitor ??= startMonitor('process-bindings');
    const status = await monitor.read({ image, target, pid });
    if (status.status !== 'ok' || !Array.isArray(status.rows) || status.rows.some(row =>
      !Number.isSafeInteger(row.pid) || row.pid <= 0 || !Number.isSafeInteger(row.parentPid) ||
      ['session', 'probe', 'target'].some(key => typeof row[key] !== 'boolean')))
      throw new Error('invalid process binding report');
    if (pid !== undefined && (status.rows.length !== 1 || status.rows[0].pid !== pid ||
        !/^\d{14}\.\d{6}[+-]\d{3}$/.test(status.rows[0].started))) throw new Error('unconfirmed process lifetime');
    processQueries.push(measureMs(performance.now() - start));
    return status.rows;
  }
  async function readDocument(probe) {
    const start = performance.now();
    documents ??= startMonitor('document-bindings');
    const response = await documents.read({ windowId: probe.windowId, pid: probe.pid,
      ...(probe.blank ? { blank: true } : { fileName: probe.fileName, allowBlank: probe.allowBlank === true }) });
    if (response.seq !== 1 + documentQueries.length) throw new Error('invalid document sequence');
    documentQueries.push(measureMs(performance.now() - start));
    if (response.status === 'unavailable') return null;
    if (response.status !== 'ok' || response.window_id !== probe.windowId || response.pid !== probe.pid ||
        (probe.blank ? response.blank !== true || response.tab_count !== 1 :
          response.file_name !== probe.fileName || typeof response.text !== 'string' ||
          response.selected !== true || ![0, 1].includes(response.blank_tabs) ||
          (!probe.allowBlank && response.blank_tabs !== 0) || response.tab_count !== 1 + response.blank_tabs))
      throw new Error('invalid document binding report');
    return response;
  }
  const listNotepadProcesses = (target, pid) => processBindings('notepad', target, pid);
  const listEdgeProbeProcesses = pid => processBindings('edge', undefined, pid);
  return { listNotepadProcesses, listEdgeProbeProcesses, processQueries, documentQueries,
    // Load COM while the runtime starts. No request, result or HWND is prefetched;
    // both helpers wait for a fresh, sequence-bound query on their own pipe.
    prepareReaders() {
      monitor ??= startMonitor('process-bindings');
      documents ??= startMonitor('document-bindings');
    },
    readDocument,
    async stop() {
      const readers = [monitor, documents].filter(Boolean);
      const results = await Promise.all(readers.map(reader => reader.stop().catch(() => false)));
      return results.every(Boolean);
    } };
}

// A/B on the same host with no UI input. Time through the receipt. Teardown
// is excluded in both arms, and both processes must close normally.
async function benchmark() {
  if (process.platform !== 'win32') throw new Error('Windows WMI required');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-real-input-'));
  const create = () => processObserver(join(root, 'python_service/.venv/Scripts/python.exe'),
    join(root, 'bench/notepad-uia-observer.py'), temp);
  const shared = create();
  const samples = [];
  try {
    for (let round = -4; round < 30; round++) {
      const image = Math.abs(round) % 4 < 2 ? 'edge' : 'notepad';
      const pair = { image };
      let previous;
      for (const reuse of round % 2 ? [true, false] : [false, true]) {
        const observer = reuse ? shared : create();
        try {
          const start = performance.now();
          const rows = image === 'edge' ? await observer.listEdgeProbeProcesses() : await observer.listNotepadProcesses();
          pair[reuse ? 'reusedMs' : 'freshMs'] = Number((performance.now() - start).toFixed(2));
          if (previous) assert.ok(JSON.stringify(rows) === JSON.stringify(previous), 'process state changed');
          previous = rows;
        } finally {
          if (!reuse) assert.ok(await observer.stop());
        }
      }
      if (round >= 0) samples.push(pair);
    }
  } finally {
    const stopped = await shared.stop();
    rmSync(temp, { recursive: true, force: true });
    assert.ok(stopped);
  }
  const stats = key => {
    const values = samples.map(row => row[key]).sort((a, b) => a - b);
    return { p50: values[14], p95: values[28] };
  };
  console.log(JSON.stringify({ platform: process.platform, node: process.version,
    order: 'AB/BA alternating, 4 warmup pairs and 30 measured pairs, request to receipt',
    freshMs: stats('freshMs'), reusedMs: stats('reusedMs'), samples }, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await benchmark();
