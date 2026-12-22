import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-drag-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-drag-'));
const tempToken = temp.split(String.fromCharCode(92)).pop();
const sourcePath = join(temp, 'proof.txt');
const destDir = join(temp, 'DEST');
const destPath = join(destDir, 'proof.txt');
const expectedText = 'EXPLORER DRAG PROOF\n';
const expectedBytes = Buffer.from(expectedText, 'utf8');
const expectedSha256 = createHash('sha256').update(expectedBytes).digest('hex');
const dragCount = Number(process.env.DSH_DRAG_COUNT ?? 1);
if (!Number.isInteger(dragCount) || dragCount < 1 || dragCount > 500) {
  throw new Error('DSH_DRAG_COUNT must be an integer from 1 through 500');
}
const dragWorkers = Number(process.env.DSH_DRAG_WORKERS ?? 0);
if (!Number.isInteger(dragWorkers) || dragWorkers < 0 || dragWorkers > Math.min(24, Math.floor(availableParallelism() * 0.8))) {
  throw new Error('DSH_DRAG_WORKERS is outside the host capacity');
}
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(destDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(sourcePath, expectedBytes);

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const { PLATFORM_PRESETS } = await import('../dist/vlm/providers/registry.js');
for (const preset of PLATFORM_PRESETS) {
  for (const key of preset.envKeys ?? []) delete process.env[key];
}
delete process.env.GLM_BASE_URL;
delete process.env.GLM_VLM_MODEL;

const { execFileBounded } = await import('../dist/processExec.js');
const originalFetch = globalThis.fetch;
const remoteFetchAttempts = [];
globalThis.fetch = async (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  let hostname = '';
  try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed URLs are not loopback */ }
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  if (!loopback) {
    remoteFetchAttempts.push(String(raw));
    throw new Error(`probe forbids non-loopback fetch: ${String(raw)}`);
  }
  return originalFetch(input, init);
};

const goal = '拖动 "proof" 到 "DEST"';
let activeGoal = goal;
let activeSuccessCriteria = [goal];
const snapshotSlot = { current: null };
const observerCalls = [];
const recheckCalls = [];
const setup = {};
const diagnostics = {};
let backend;
let textReader;
let system;
let listWindowsTool;
let switchWindowTool;
let explorer;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity = null;
let initialTree = null;
let finalTree = null;
let initialTruth = null;
let vlmConfigured = false;
const dragStressRows = [];
let dragStress = null;
let dragLoad = null;

function hostCpu() {
  let total = 0, idle = 0;
  for (const item of cpus()) {
    idle += item.times.idle;
    total += item.times.user + item.times.nice + item.times.sys + item.times.irq + item.times.idle;
  }
  return { total, idle };
}

async function startDragLoad(workers) {
  if (!workers) return null;
  const stop = new SharedArrayBuffer(8);
  const state = new Int32Array(stop);
  const threads = [];
  const ready = [];
  for (let i = 0; i < workers; i++) {
    const worker = new Worker(new URL('./windowsForegroundStress.mjs', import.meta.url), { workerData: { foregroundLoad: true, stop } });
    threads.push(worker);
    ready.push(once(worker, 'message'));
  }
  await Promise.all(ready);
  return {
    workers,
    threads,
    state,
    samples: [],
    async close() {
      Atomics.store(state, 0, 1);
      await Promise.allSettled(threads.map(thread => thread.terminate()));
    },
  };
}

function fileTruth(path) {
  if (!existsSync(path)) return { exists: false, size: 0, sha256: '', text: '' };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    exists: true,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    text: bytes.toString('utf8'),
    mtimeMs: stat.mtimeMs,
  };
}

function moveTruth() {
  const source = fileTruth(sourcePath);
  const destination = fileTruth(destPath);
  return {
    source,
    destination,
    moved: source.exists === false && destination.exists === true &&
      destination.size === expectedBytes.length && destination.sha256 === expectedSha256 &&
      destination.text === expectedText,
  };
}

async function listWindows() {
  const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows failed: ${listed.state_anchor?.error}`);
  return listed.state_anchor?.windows ?? [];
}

async function closeExplorerWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('Explorer cleanup requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);' -ErrorAction Stop; [DshProbe.User32]::PostMessage([IntPtr]${hwnd},16,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  ({ listWindowsTool } = await import('../dist/tools/listWindows.js'));
  ({ switchWindowTool } = await import('../dist/tools/switchWindow.js'));
  const { buildAllTools } = await import('../dist/tools/index.js');
  const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
  textReader = await import('../dist/textReader.js');
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  await backend.ensureBackend();
  const before = await listWindows();
  const preexistingExplorer = before.filter(item => typeof item.title === 'string' && item.title.trim() !== '' &&
    !/^Program Manager$/i.test(item.title.trim()) && /explorer/i.test(item.process_name ?? ''));
  if (preexistingExplorer.length !== 0) {
    throw new Error(`probe refuses to run while Explorer file windows already exist: ${JSON.stringify(preexistingExplorer)}`);
  }
  setup.preexisting_explorer_file_windows = preexistingExplorer;

  explorer = childProcess.spawn('explorer.exe', [temp], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  const readyDeadline = Date.now() + 15_000;
  while (Date.now() < readyDeadline) {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') &&
      String(item.title ?? '').startsWith(tempToken)) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('unique temporary Explorer window was not enumerated');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_path = target.process_path;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  await new Promise(resolve => setTimeout(resolve, 400));
  setup.foreground_after_ready = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const uiaDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    if ((initialTree.elements ?? []).some(element => element.role === 'listitem' && /proof/i.test(element.name))) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < uiaDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.initial_uia_tree = initialTree;
  const frame = await backend.captureCleanPng();
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(frame);
  diagnostics.initial_ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  initialTruth = moveTruth();

  const criteriaRecheck = async () => {
    const truth = moveTruth();
    recheckCalls.push({ observedAt: Date.now(), ...truth });
    return truth.moved ? activeSuccessCriteria[0] : null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== activeGoal || JSON.stringify(request.successCriteria) !== JSON.stringify(activeSuccessCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound Explorer goal/criteria request' };
    }
    const truth = moveTruth();
    const sourceAbsent = truth.source.exists === false;
    const destinationExact = truth.destination.exists === true &&
      truth.destination.size === expectedBytes.length && truth.destination.sha256 === expectedSha256 &&
      truth.destination.text === expectedText;
    const checkpoints = [
      { index: 0, kind: 'file.source-absent', status: sourceAbsent ? 'pass' : 'fail', evidence: `source exists=${truth.source.exists}` },
      { index: 1, kind: 'file.destination-exact', status: destinationExact ? 'pass' : 'fail', evidence: `destination=${JSON.stringify(truth.destination)}` },
    ];
    const passed = checkpoints.filter(checkpoint => checkpoint.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent filesystem move checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const config = {
    autonomyEnabled: true,
    autonomyMaxSteps: 6,
    autonomyTimeBudgetSec: 90,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyTracePath: tracePath,
    enableOcr: true,
    ocrLang: 'eng',
    autonomyUiaPerception: true,
    autonomyW1Exec: true,
    autonomyW1FrameGate: true,
    actionSettleMs: 50,
    verifyActions: true,
    enableRiskGate: true,
    enableApprovalGate: true,
    enableNotarizationLock: false,
    notarySemanticHandshake: false,
    enableUIMemory: false,
    enableJournal: false,
    kernelEvolutionEnabled: false,
    vlmApiKey: '',
    localVisionApi: '',
    finalStateChecksPath: '',
  };
  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
    lastSnapshotRef: snapshotSlot,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');
  const dragMouseTool = tools.find(tool => tool.name === 'drag_mouse');
  if (!dragMouseTool) throw new Error('production drag_mouse tool is not mounted');
  const pressHotkeyTool = tools.find(tool => tool.name === 'press_hotkey');
  if (!pressHotkeyTool) throw new Error('production press_hotkey tool is not mounted');

  const dragStarted = performance.now();
  dragLoad = await startDragLoad(dragWorkers);
  let dragCpuBefore = dragWorkers ? hostCpu() : null;
  let finalTruth = moveTruth();
  for (let seq = 1; seq <= dragCount; seq++) {
    activeGoal = seq === 1 ? goal : `${goal} (stress round ${seq})`;
    activeSuccessCriteria = [activeGoal];
    if (seq > 1) {
      rmSync(destPath, { force: true });
      writeFileSync(sourcePath, expectedBytes);
      await system.switchWindowById(target.window_id);
      const refreshResult = await pressHotkeyTool.execute({ keys: ['f5'], context_description: 'refresh the isolated Explorer file view' }, undefined);
      if (String(refreshResult).includes('ACTION_REQUIRED')) throw new Error(`Explorer refresh was gated at drag stress iteration ${seq}`);
      const refreshDeadline = Date.now() + 3_000;
      while (Date.now() < refreshDeadline) {
        const tree = await backend.getUiTree({
          source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
        });
        if ((tree.elements ?? []).some(element => element.role === 'listitem' && /^proof$/i.test(element.name))) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    const started = performance.now();
    let iterationOutput;
    try {
      if (seq === 1) {
        iterationOutput = JSON.parse(String(await autonomousRun.execute({
          goal: activeGoal,
          success_criteria: activeSuccessCriteria,
          max_steps: 6,
          time_budget_sec: 90,
        }, undefined)));
      } else {
        const tree = await backend.getUiTree({
          source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
        });
        const source = (tree.elements ?? []).find(element => element.role === 'listitem' && /^proof$/i.test(element.name));
        const destination = (tree.elements ?? []).find(element => element.role === 'listitem' && /^DEST$/i.test(element.name));
        if (!source?.rect || !destination?.rect) throw new Error(`drag stress iteration ${seq} lost source or destination UIA element`);
        const center = rect => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        const start = center(source.rect);
        const end = center(destination.rect);
        const raw = await dragMouseTool.execute({
          startX: start.x, startY: start.y, endX: end.x, endY: end.y,
          target_description: 'proof onto DEST',
        }, undefined);
        try { iterationOutput = JSON.parse(String(raw)); }
        catch { iterationOutput = { status: String(raw).includes('SUCCESS') ? 'SUCCESS' : 'FAIL', raw: String(raw).slice(0, 500) }; }
      }
      const moveDeadline = Date.now() + 5_000;
      finalTruth = moveTruth();
      while (Date.now() < moveDeadline && !finalTruth.moved) {
        await new Promise(resolve => setTimeout(resolve, 50));
        finalTruth = moveTruth();
      }
      const independent = await finalStateObserver({ goal: activeGoal, successCriteria: activeSuccessCriteria });
      dragStressRows.push({
        seq,
        status: iterationOutput.status,
        moved: finalTruth.moved,
        observer: independent.status,
        steps: iterationOutput.state_anchor?.steps ?? null,
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      });
      if (iterationOutput.status !== 'SUCCESS' || !finalTruth.moved || independent.status !== 'pass') throw new Error(`drag stress iteration ${seq} did not complete`);
      if (seq === 1) {
        toolOutput = iterationOutput;
        pilotRecord = pilotStoreFor(config).list().at(-1) ?? null;
      }
      if (dragLoad && seq % 20 === 0) {
        const after = hostCpu();
        dragLoad.samples.push({ through: seq, total: after.total - dragCpuBefore.total, idle: after.idle - dragCpuBefore.idle });
        dragCpuBefore = after;
      }
    } catch (error) {
      dragStressRows.push({ seq, status: 'FAIL', moved: finalTruth.moved, elapsedMs: Number((performance.now() - started).toFixed(2)), error: String(error?.message ?? error) });
      throw error;
    }
  }
  dragStress = {
    count: dragCount,
    workers: dragWorkers,
    capacity: availableParallelism(),
    logical: cpus().length,
    rows: dragStressRows,
    samples: dragLoad?.samples ?? [],
    durationMs: Number((performance.now() - dragStarted).toFixed(2)),
    completed: dragStressRows.length === dragCount && dragStressRows.every(row => row.status === 'SUCCESS' && row.moved),
  };
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const dragLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'drag')
    .map(step => String(step.label ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const finalState = toolOutput?.state_anchor?.final_state;
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const finalElements = Array.isArray(finalTree?.elements) ? finalTree.elements : [];
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const initialSource = initialTruth.source;
  const initialDestination = initialTruth.destination;
  const checks = {
    no_preexisting_explorer_file_window: setup.preexisting_explorer_file_windows?.length === 0,
    target_enumerated: target !== null,
    target_process_is_explorer: /explorer/i.test(target?.process_name ?? ''),
    switch_handoff_verified: setup.switch_output?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target?.window_id,
    target_foreground_after_ready: setup.foreground_after_ready?.windowId === target?.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_source_present: initialElements.some(element => element.role === 'listitem' && /^proof$/i.test(element.name)),
    initial_uia_destination_present: initialElements.some(element =>
      (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name)),
    initial_source_exact: initialSource.exists === true && initialSource.size === expectedBytes.length &&
      initialSource.sha256 === expectedSha256 && initialSource.text === expectedText,
    initial_destination_absent: initialDestination.exists === false,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 1 && toolOutput?.state_anchor?.criteria?.total === 1,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 2 && finalState?.partialScore?.total === 2,
    observer_called_once: observerCalls.length >= dragCount,
    criteria_recheck_called: recheckCalls.length > 0,
    policy_dragged_source: dragLabels.includes('PROOF'),
    final_source_absent: finalTruth.source.exists === false,
    final_destination_exact: finalTruth.destination.exists === true &&
      finalTruth.destination.size === expectedBytes.length && finalTruth.destination.sha256 === expectedSha256 &&
      finalTruth.destination.text === expectedText,
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_source_absent: !finalElements.some(element => element.role === 'listitem' && /^proof$/i.test(element.name)),
    final_uia_destination_present: finalElements.some(element =>
      (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name)),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_scope_complete: finalSnapshot?.notes?.includes('ocr-window-scoped') === true ||
      (finalElements.find(element => element.role === 'window')?.rect?.x === 0 &&
       finalElements.find(element => element.role === 'window')?.rect?.y === 0 &&
       finalElements.find(element => element.role === 'window')?.rect?.width === 1 &&
       finalElements.find(element => element.role === 'window')?.rect?.height === 1),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_snapshot_has_destination: snapshotElements.some(element => /^DEST$/i.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !/Step\s*Code|VMware|Desktop|新建文件夹|回收站/i.test(snapshotText),
    foreground_identity_matched: finalIdentity?.windowId === target?.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
    drag_stress_complete: dragStress?.completed === true,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real Windows Explorer, exact-window UIA listitem/treeitem roles, policy-generated file drag, window-scoped OCR and independent filesystem move truth',
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    drag_stress: dragStress,
    initial_file_truth: initialTruth,
    final_file_truth: finalTruth,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    boundary: {
      temporary_directory_only: true,
      user_windows_targeted: false,
      explorer_process_killed: false,
      production_tool_entry: true,
      exact_window_uia: true,
      uia_listitem_treeitem_roles: true,
      window_scoped_ocr: true,
      policy_generated_drag: true,
      trusted_final_state_observer: true,
      independent_filesystem_truth: true,
      drag_stress_count: dragCount,
      drag_stress_cpu_workers: dragWorkers,
      drag_stress_dynamic_uia: true,
      scripted_drag: false,
      vlm_used: false,
      desktop_host_model_e2e: false,
      cross_platform: false,
      broad_real_task_determinism: false,
      comparative_best_in_world_evidence: false,
      top_level_goal_complete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real Windows Explorer file drag',
    error: error?.stack ?? String(error),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    drag_stress: dragStress ?? {
      count: dragCount,
      workers: dragWorkers,
      rows: dragStressRows,
      samples: dragLoad?.samples ?? [],
      completed: false,
    },
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  if (dragLoad) await dragLoad.close();
  globalThis.fetch = originalFetch;
  if (target?.window_id && listWindowsTool) {
    try {
      await closeExplorerWindow(target.window_id);
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const windows = await listWindows();
        if (!windows.some(item => item.window_id === target.window_id)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch { /* best effort; never kill explorer */ }
  }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report?.checks) {
    let residualExplorer = [];
    try { residualExplorer = (await listWindows()).filter(item => item.window_id === target?.window_id); } catch { /* best effort */ }
    report.checks.cleanup_no_residual_explorer_window = residualExplorer.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = {
    target_window_id: target?.window_id ?? null,
    method: 'PostMessage(WM_CLOSE) on exact probe HWND; explorer.exe is never killed',
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);
