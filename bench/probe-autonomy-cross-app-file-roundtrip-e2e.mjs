import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-cross-app-file-roundtrip-e2e', 'probe.json');
const NOTEPAD_ONLY = process.argv.includes('--notepad-only');
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-cross-app-'));
const sourceFileName = 'source.txt';
const resultFileName = 'result.txt';
const sourcePath = join(temp, sourceFileName);
const profile = join(temp, 'profile');
const downloadDir = join(temp, 'downloads');
const resultPath = join(downloadDir, resultFileName);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const notepadTracePath = join(temp, 'notepad-trace.jsonl');
const edgeTracePath = join(temp, 'edge-trace.jsonl');
for (const dir of [profile, downloadDir, mmapDir]) mkdirSync(dir, { recursive: true });
writeFileSync(sourcePath, 'REPORT NAME\n', 'utf8');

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

const notepadGoal = 'Enter "Q4 REPORT" into the Notepad document, open the File menu, and press Ctrl+S to save the temporary file';
const notepadCriteria = ['ENTER "Q4 REPORT" 文本编辑器', 'CLICK 文件', 'CLICK Ctrl+S'];
const expectedSourceText = 'Q4 REPORT';
const expectedResultText = 'Q4 REPORT\nDOWNLOAD PROOF';
const PROBE_BUFFER_SHA256 = 'b07a80f1289930557a35e8429dbaf68fffd673778ece06afc3c6f4aafe2e72aa';
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');
const events = [];

async function runJson(file, args, timeout = 10_000) {
  const result = await execFileBounded(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') throw new Error(`empty JSON output: ${file}`);
  return JSON.parse(stdout);
}

async function listNotepadProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'notepad.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 1_048_576, windowsHide: true,
  });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') return [];
  const parsed = JSON.parse(stdout);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.map(row => ({
    pid: Number(row.ProcessId),
    parentPid: Number(row.ParentProcessId),
    commandLine: String(row.CommandLine ?? ''),
  })).filter(row => Number.isInteger(row.pid) && row.pid > 0);
}

async function readNotepadText(windowId) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeNotepadTab(windowId, fileName) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, fileName], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function cleanNotepadProbeTabs(apply) {
  try {
    return await runJson(PYTHON, [
      OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : []),
      '--probe-buffer-sha256', PROBE_BUFFER_SHA256,
    ], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

function fileTruth(path) {
  if (!existsSync(path)) return { exists: false, text: '', normalizedText: '', size: 0, mtimeMs: 0, sha256: '' };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    exists: true,
    text: bytes.toString('utf8'),
    normalizedText: normalizeDocument(bytes.toString('utf8')),
    size: bytes.length,
    mtimeMs: stat.mtimeMs,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function multipartFile(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!boundary) return null;
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = body.indexOf(marker);
  while (start >= 0) {
    const next = body.indexOf(marker, start + marker.length);
    if (next < 0) break;
    let part = body.subarray(start + marker.length, next);
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
    if (part.subarray(-2).toString() === '\r\n') part = part.subarray(0, part.length - 2);
    parts.push(part);
    start = next;
  }
  const filePart = parts.find(part => /content-disposition:\s*form-data;[^\r\n]*\bfilename=/i.test(part.subarray(0, Math.min(part.length, 1_024)).toString('latin1')));
  if (!filePart) return null;
  const headerEnd = filePart.indexOf('\r\n\r\n');
  if (headerEnd < 0) return null;
  const headers = filePart.subarray(0, headerEnd).toString('latin1');
  const name = /filename="([^"]*)"/i.exec(headers)?.[1] ?? '';
  return { fileName: name, bytes: filePart.subarray(headerEnd + 4) };
}

let backend;
let textReader;
let system;
let listWindowsTool;
let switchWindowTool;
let driver;
let restoreSystem = () => {};
let report;
let preexistingNotepad = [];
let preTabStateCleanup = null;
let postTabStateCleanup = null;
let vlmConfigured = false;
let phase = 'setup';
const physicalClicks = [];
const typeDispatches = [];
const notepadSessions = [];
const setup = {};
const diagnostics = {};
const baseConfig = {
  autonomyEnabled: true,
  autonomyMaxSteps: 10,
  autonomyTimeBudgetSec: 120,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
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

async function maximizeWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('maximizeWindow requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  if (!Number.isSafeInteger(hwnd) || hwnd > 0xFFFFFFFF) throw new Error('maximizeWindow HWND is out of range');
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);' -ErrorAction Stop; [DshProbe.User32]::ShowWindow([IntPtr]${hwnd},3) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

async function listEdgeProbeProcesses() {
  const escaped = profile.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -like '*${escaped}*' } | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true,
  });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') return [];
  const parsed = JSON.parse(stdout);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.map(row => ({
    pid: Number(row.ProcessId),
    parentPid: Number(row.ParentProcessId),
    commandLine: String(row.CommandLine ?? ''),
  })).filter(row => Number.isInteger(row.pid) && row.pid > 0);
}

async function stopEdgeProbeProcesses() {
  const killed = [];
  for (const row of await listEdgeProbeProcesses()) {
    try {
      await execFileBounded('taskkill.exe', ['/PID', String(row.pid), '/T', '/F'], {
        timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
      });
      killed.push(row.pid);
    } catch { /* process may already have exited */ }
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = await listEdgeProbeProcesses();
    if (remaining.length === 0) return { killed, remaining: [] };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { killed, remaining: await listEdgeProbeProcesses() };
}

async function terminateNotepadSession(session) {
  const result = { role: session.role, close: null, target_pid_terminated: false, launcher_pid_terminated: false };
  if (!session?.target) return result;
  try { await switchWindowTool?.execute({ windowId: session.target.window_id }, undefined); } catch { /* best effort */ }
  result.close = await closeNotepadTab(session.target.window_id, session.fileName);
  try {
    const processes = await listNotepadProcesses();
    const targetProcess = processes.find(item => item.pid === session.target.process_id);
    const launcherProcess = processes.find(item => item.pid === session.launcher?.pid);
    const boundTarget = targetProcess?.parentPid === session.launcher?.pid && targetProcess.commandLine.includes('/SESSION:');
    const boundLauncher = launcherProcess?.commandLine.includes(session.path) === true;
    if (boundTarget) {
      await execFileBounded('taskkill.exe', ['/PID', String(session.target.process_id), '/T', '/F'], { timeout: 5_000, windowsHide: true });
      result.target_pid_terminated = true;
    }
    if (boundLauncher) {
      await execFileBounded('taskkill.exe', ['/PID', String(session.launcher.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
      result.launcher_pid_terminated = true;
    }
  } catch { /* best effort */ }
  session.closed = result.close?.status === 'ok';
  return result;
}

let sourceSession = null;
let sourceCleanup = null;
let sourceToolOutput = null;
let sourcePilotRecord = null;
let sourceSnapshot = null;
let sourceIdentity = null;
let sourceInitialTree = null;
let sourceInitialRead = null;
let sourceFinalRead = null;
let sourceInitialTruth = null;
let sourceFinalTruth = null;
let sourceChecks = {};
const sourceObserverCalls = [];
const sourceRecheckCalls = [];
let server = null;
let edgeSession = null;
let edgeCdpTarget = null;
let edgeCleanup = null;
let edgeToolOutput = null;
let edgePilotRecord = null;
let edgeSnapshot = null;
let edgeIdentity = null;
let edgeInitialTree = null;
let edgeFinalTree = null;
let edgeChecks = {};
let resultSession = null;
let resultCleanup = null;
let resultRead = null;
let resultTruth = null;
let resultIdentity = null;
let resultTree = null;
let resultChecks = {};
const edgeObserverCalls = [];
const edgeFileCalls = [];
const edgeProposalCalls = [];
const edgeFormObservations = [];
const edgeAcknowledgements = [];
const edgeWorldState = { selected: false, selectedName: '', upload: null, applied: false, downloadServed: false, done: false, events: [] };
const edgeGoal = 'Select source.txt in DOCUMENT, click APPLY REPORT, then click GET REPORT';
const edgeCriteria = ['SELECT source.txt DOCUMENT', 'CLICK APPLY REPORT', 'CLICK GET REPORT'];
const expectedResultBytes = Buffer.from(expectedResultText, 'utf8');
const expectedResultSha256 = createHash('sha256').update(expectedResultBytes).digest('hex');
const resultIsExact = truth => truth?.exists === true && truth.size === expectedResultBytes.length &&
  truth.sha256 === expectedResultSha256 && truth.normalizedText === expectedResultText;

async function waitForResultTruth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const truth = fileTruth(resultPath);
    if (resultIsExact(truth)) return truth;
    if (Date.now() >= deadline) return truth;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(OBSERVER)) throw new Error(`Notepad UIA observer not found: ${OBSERVER}`);
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found: ${EDGE}`);
  preexistingNotepad = await listNotepadProcesses();
  if (preexistingNotepad.length > 0) {
    throw new Error(`probe requires no pre-existing Notepad processes; found ${preexistingNotepad.length}`);
  }
  preTabStateCleanup = await cleanNotepadProbeTabs(true);
  if (preTabStateCleanup.status !== 'ok' || preTabStateCleanup.user_tabs.length !== 0 ||
      preTabStateCleanup.user_buffers.length !== 0 ||
      preTabStateCleanup.remaining_probe_state_files.length !== 0 ||
      preTabStateCleanup.remaining_probe_buffer_files.length !== 0) {
    throw new Error(`probe TabState cleanup was not isolated: ${JSON.stringify(preTabStateCleanup)}`);
  }
  setup.tab_state_cleanup_before = preTabStateCleanup;

  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/tools/autonomousRun.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/autonomy/runtime.perceive.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/tools/switchWindow.js'),
    import('../dist/autonomy/webBrowser.js'),
    import('../dist/autonomy/webTutorial.js'),
    import('../dist/autonomy/uiaPerception.js'),
  ]);
  backend = modules[0];
  system = modules[1].system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  const { makeDefaultReadWords, createPerceive } = modules[5];
  textReader = modules[6];
  listWindowsTool = modules[7].listWindowsTool;
  switchWindowTool = modules[8].switchWindowTool;
  const { createWebBrowserDriver } = modules[9];
  const { parseWebTutorialHtml, createWebTutorialPort } = modules[10];
  const { uiaElementsFromTree, uiaWindowRectFromTree } = modules[11];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const originalClickMouse = system.clickMouse.bind(system);
  const originalTypeText = system.typeText.bind(system);
  system.clickMouse = async (...args) => {
    physicalClicks.push({ phase, x: args[0], y: args[1], button: args[2], clickCount: args[3] });
    return originalClickMouse(...args);
  };
  system.typeText = async (...args) => {
    typeDispatches.push({ phase, text: args[0], clearFirst: args[1] });
    return originalTypeText(...args);
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.typeText = originalTypeText;
  };

  phase = 'notepad-source';
  const launcher = childProcess.spawn('notepad.exe', [sourcePath], { stdio: 'ignore' });
  sourceSession = { role: 'source', launcher, target: null, path: sourcePath, fileName: sourceFileName, closed: false };
  notepadSessions.push(sourceSession);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    sourceSession.target = (listed?.state_anchor?.windows ?? []).find(item =>
      /Notepad/i.test(item.process_name ?? '') && item.title?.includes(sourceFileName)) ?? null;
    if (sourceSession.target) break;
    if (launcher.exitCode !== null) throw new Error(`Notepad launcher exited early: ${launcher.exitCode}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!sourceSession.target) throw new Error('unique source Notepad window was not enumerated');
  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === sourceSession.target.process_id);
  const launcherProcess = processes.find(item => item.pid === launcher.pid);
  const commandLineVerified = targetProcess?.parentPid === launcher.pid &&
    targetProcess.commandLine.includes('/SESSION:') && launcherProcess?.commandLine.includes(sourcePath) === true;
  if (!commandLineVerified) throw new Error('source Notepad window is not bound to this launcher and unique temporary file');
  setup.source_launcher_pid = launcher.pid;
  setup.source_target_pid = sourceSession.target.process_id;
  setup.source_window_id = sourceSession.target.window_id;
  setup.source_command_line_verified = commandLineVerified;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: sourceSession.target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`source switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.source_switch_output = switched;
  setup.source_foreground_after_switch = await system.getForegroundWindowIdentity();
  await maximizeWindow(sourceSession.target.window_id);
  await new Promise(resolve => setTimeout(resolve, 400));
  setup.source_foreground_after_maximize = await system.getForegroundWindowIdentity();

  const readyDeadline = Date.now() + 10_000;
  do {
    sourceInitialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: sourceSession.target.window_id });
    if ((sourceInitialTree.elements ?? []).some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  sourceInitialRead = await readNotepadText(sourceSession.target.window_id);
  sourceInitialTruth = fileTruth(sourcePath);
  diagnostics.source_initial_uia_tree = sourceInitialTree;
  diagnostics.source_initial_text_read = sourceInitialRead;
  diagnostics.source_initial_file_truth = sourceInitialTruth;

  const sharp = (await import('sharp')).default;
  const readOcrBase = makeDefaultReadWords('eng', { serverFirst: true });
  const readOcr = async frame => {
    const image = Buffer.from(frame);
    const meta = await sharp(image).metadata();
    const width = meta.width;
    const height = meta.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return [];
    const scale = 2;
    const enlarged = await sharp(image).resize({ width: width * scale, height: height * scale, fit: 'fill' }).png().toBuffer();
    const words = await readOcrBase(enlarged);
    return words.map(word => ({
      ...word,
      bbox: {
        x0: Math.round(word.bbox.x0 / scale),
        y0: Math.round(word.bbox.y0 / scale),
        x1: Math.round(word.bbox.x1 / scale),
        y1: Math.round(word.bbox.y1 / scale),
      },
    }));
  };
  let fileMenuOpened = false;
  const isSaved = state => state.normalizedText === expectedSourceText && state.mtimeMs > sourceInitialTruth.mtimeMs;
  const criteriaRecheck = async () => {
    const read = await readNotepadText(sourceSession.target.window_id);
    const frame = await backend.captureCleanPng();
    const words = await readOcr(frame);
    const ocr = words.map(word => word.label).join(' ');
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器' && normalizeDocument(read.text) === expectedSourceText;
    const menuOk = /保存|Ctrl\+S/i.test(ocr);
    if (menuOk) fileMenuOpened = true;
    const state = fileTruth(sourcePath);
    const savedOk = isSaved(state);
    sourceRecheckCalls.push({ input_ok: inputOk, menu_observed: menuOk, file_menu_opened: fileMenuOpened, saved_ok: savedOk, file_truth: state });
    return [inputOk ? notepadCriteria[0] : '', fileMenuOpened ? notepadCriteria[1] : '', savedOk ? notepadCriteria[2] : ''].filter(Boolean).join(' ') || null;
  };
  const finalStateObserver = async request => {
    sourceObserverCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== notepadGoal || JSON.stringify(request.successCriteria) !== JSON.stringify(notepadCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound source goal/criteria request' };
    }
    const read = await readNotepadText(sourceSession.target.window_id);
    const state = fileTruth(sourcePath);
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器' && normalizeDocument(read.text) === expectedSourceText;
    const savedOk = isSaved(state);
    const passed = inputOk && savedOk;
    return {
      status: passed ? 'pass' : 'fail',
      evidence: passed ? 'source UIA TextPattern and persistent file content/mtime prove Q4 REPORT was saved' : 'source UIA text or file state mismatch',
      checkpoints: [{ index: 0, kind: 'notepad.source-save', status: passed ? 'pass' : 'fail', evidence: `input=${inputOk} saved=${savedOk} text=${JSON.stringify(state.normalizedText)}` }],
      partialScore: { passed: passed ? 1 : 0, total: 1, score: passed ? 1 : 0 },
    };
  };

  const sourceConfig = { ...baseConfig, autonomyTracePath: notepadTracePath };
  const tools = buildAllTools(sourceConfig, {
    targetWindowId: sourceSession.target.window_id,
    readWords: readOcr,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');
  sourceToolOutput = JSON.parse(String(await autonomousRun.execute({
    goal: notepadGoal,
    success_criteria: notepadCriteria,
    max_steps: 6,
    time_budget_sec: 90,
  }, undefined)));
  sourcePilotRecord = pilotStoreFor(sourceConfig).list().find(record => record.goal.goal === notepadGoal) ?? null;
  sourceSnapshot = sourcePilotRecord ? null : null;
  sourceIdentity = await system.getForegroundWindowIdentity();
  sourceFinalRead = await readNotepadText(sourceSession.target.window_id);
  sourceFinalTruth = fileTruth(sourcePath);
  diagnostics.source_final_text_read = sourceFinalRead;
  diagnostics.source_final_file_truth = sourceFinalTruth;

  const sourceActions = (sourcePilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const sourceFinalState = sourceToolOutput?.state_anchor?.final_state;
  const sourceElements = Array.isArray(sourceInitialTree?.elements) ? sourceInitialTree.elements : [];
  const sourceTabs = sourceElements.filter(element => element.role === 'tabitem');
  sourceChecks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    tab_state_cleanup_isolated: preTabStateCleanup?.status === 'ok' && preTabStateCleanup.user_tabs.length === 0 &&
      preTabStateCleanup.user_buffers.length === 0 && preTabStateCleanup.remaining_probe_state_files.length === 0 &&
      preTabStateCleanup.remaining_probe_buffer_files.length === 0,
    source_initial_single_tab: sourceTabs.length === 1 && sourceTabs[0]?.name?.includes(sourceFileName) === true,
    source_target_enumerated: sourceSession.target !== null,
    source_command_line_verified: commandLineVerified,
    source_switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    source_foreground_after_switch: setup.source_foreground_after_switch?.windowId === sourceSession.target.window_id,
    source_foreground_after_maximize: setup.source_foreground_after_maximize?.windowId === sourceSession.target.window_id,
    source_uia_fault_free: sourceInitialTree?.fault === null,
    source_uia_document_present: sourceElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    source_initial_text_seed: normalizeDocument(sourceInitialRead?.text) === 'REPORT NAME',
    source_initial_file_seed: sourceInitialTruth?.normalizedText === 'REPORT NAME',
    source_tool_success: sourceToolOutput?.status === 'SUCCESS',
    source_phase_achieved: sourceToolOutput?.state_anchor?.phase === 'achieved',
    source_criteria_full: sourceToolOutput?.state_anchor?.criteria?.met === 3 && sourceToolOutput?.state_anchor?.criteria?.total === 3,
    source_trusted_observer_passed: sourceFinalState?.status === 'pass',
    source_trusted_observer_full_score: sourceFinalState?.partialScore?.passed === 1 && sourceFinalState?.partialScore?.total === 1,
    source_observer_called_once: sourceObserverCalls.length === 1,
    source_policy_typed_document: sourceActions.includes('type:文本编辑器'),
    source_policy_clicked_file: sourceActions.includes('click:文件'),
    source_policy_clicked_ctrl_s: sourceActions.includes('click:Ctrl+S'),
    source_final_uia_text_exact: normalizeDocument(sourceFinalRead?.text) === expectedSourceText,
    source_final_file_text_exact: sourceFinalTruth?.normalizedText === expectedSourceText,
    source_final_file_mtime_advanced: sourceFinalTruth?.mtimeMs > sourceInitialTruth?.mtimeMs,
    source_final_title_clean: typeof sourceIdentity?.title === 'string' && !sourceIdentity.title.startsWith('*'),
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  setup.source_actions = sourceActions;
  sourceCleanup = await terminateNotepadSession(sourceSession);
  events.push({ at: Date.now(), event: 'notepad-source-saved' });
  if (sourceCleanup.close?.status !== 'ok') throw new Error(`source Notepad tab cleanup failed: ${JSON.stringify(sourceCleanup)}`);

  if (NOTEPAD_ONLY) {
    report = {
      status: Object.values(sourceChecks).every(Boolean) ? 'PASS' : 'FAIL',
      scope: 'cross-app file roundtrip Notepad source stage only',
      checks: sourceChecks,
      setup,
      source_tool_output: sourceToolOutput,
      source_pilot_record: sourcePilotRecord,
      source_observer_calls: sourceObserverCalls,
      source_recheck_calls: sourceRecheckCalls,
      source_initial_text_read: sourceInitialRead,
      source_final_text_read: sourceFinalRead,
      source_initial_file_truth: sourceInitialTruth,
      source_final_file_truth: sourceFinalTruth,
      source_cleanup: sourceCleanup,
      events,
      diagnostics,
      boundary: { notepad_source_stage_only: true, top_level_goal_complete: false },
    };
  } else {
    const edgePageTitle = `Edge CrossApp ${process.pid}`;
    const edgeTutorialMeta = `<article hidden><h1>Cross-app file roundtrip</h1><ol><li>上传 <label for="tutorial-document">DOCUMENT</label> {{document}}<input id="tutorial-document" name="document" type="file" aria-required="true"></li><li>点击 <span data-target="APPLY REPORT">APPLY REPORT</span>。</li><li>点击 <span data-target="GET REPORT">GET REPORT</span>。</li></ol></article>`;
    const edgePage = `<!doctype html><html><head><meta charset="utf-8"><title>${edgePageTitle}</title><style>body{font:18px Segoe UI;margin:40px}label{display:block;margin:14px 0}input{font:18px Segoe UI;margin-left:12px}button{padding:10px 24px;font:18px Segoe UI;margin-top:20px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body>${edgeTutorialMeta}<main><h1>Cross App Upload</h1><form id="upload-form"><label for="document">DOCUMENT</label><input id="document" name="document" type="file" aria-required="true"><button id="apply" type="submit">APPLY REPORT</button></form><button id="download" type="button">GET REPORT</button><div id="status"><div id="upload-status"></div><div id="document-status"></div><div id="apply-status"></div><div id="download-status"></div></div></main><script>const report=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});const input=document.getElementById('document');input.addEventListener('change',()=>{const file=input.files&&input.files[0];if(!file)return;document.getElementById('upload-status').textContent='SELECT '+file.name;document.getElementById('document-status').textContent='DOCUMENT';report('file-selected','document',file.name)});document.getElementById('upload-form').addEventListener('submit',async event=>{event.preventDefault();const response=await fetch('/upload',{method:'POST',body:new FormData(event.currentTarget)});const result=await response.json();if(result.ok)document.getElementById('apply-status').textContent='CLICK APPLY REPORT'});document.getElementById('download').addEventListener('click',()=>{const anchor=document.createElement('a');anchor.href='/download';anchor.download='result.txt';document.body.appendChild(anchor);anchor.click();anchor.remove();document.getElementById('download-status').textContent='CLICK GET REPORT';report('download-clicked','download','result.txt')});</script></body></html>`;
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === '/state') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(edgeWorldState));
        return;
      }
      if (url.pathname === '/upload' && req.method === 'POST') {
        const chunks = [];
        let length = 0;
        req.on('data', chunk => {
          length += chunk.length;
          if (length > 1_048_576) req.destroy();
          else chunks.push(chunk);
        });
        req.on('end', () => {
          try {
            const parsed = multipartFile(Buffer.concat(chunks), String(req.headers['content-type'] ?? ''));
            if (!parsed) throw new Error('multipart file missing');
            const sourceBytes = readFileSync(sourcePath);
            const sha256 = createHash('sha256').update(parsed.bytes).digest('hex');
            edgeWorldState.upload = {
              fileName: parsed.fileName,
              size: parsed.bytes.length,
              sha256,
              text: parsed.bytes.toString('utf8'),
            };
            edgeWorldState.events.push('upload');
            const exact = parsed.fileName === sourceFileName && parsed.bytes.length === sourceBytes.length &&
              parsed.bytes.equals(sourceBytes) && sha256 === createHash('sha256').update(sourceBytes).digest('hex');
            if (exact) {
              edgeWorldState.applied = true;
              edgeWorldState.events.push('apply');
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: exact }));
          } catch (error) {
            res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
          }
        });
        return;
      }
      if (url.pathname === '/download' && req.method === 'GET') {
        if (edgeWorldState.applied !== true) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'upload not applied' }));
          return;
        }
        edgeWorldState.downloadServed = true;
        edgeWorldState.events.push('download');
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-disposition': 'attachment; filename="result.txt"',
          'cache-control': 'no-store',
        });
        res.end(expectedResultBytes);
        return;
      }
      if (url.pathname === '/event' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 65_536) req.destroy();
        });
        req.on('end', () => {
          try {
            const value = JSON.parse(body);
            if (value.event === 'file-selected' && value.id === 'document') {
              edgeWorldState.selected = true;
              edgeWorldState.selectedName = String(value.value ?? '');
              edgeWorldState.events.push('file-selected');
            }
            if (value.event === 'download-clicked' && value.id === 'download') {
              edgeWorldState.events.push('download-clicked');
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: true }));
          } catch {
            res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false }));
          }
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(edgePage);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const edgePort = server.address().port;
    const edgePageUrl = `http://127.0.0.1:${edgePort}/`;
    const edgeArgs = [
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--disable-features=msEdgeSidebarV2,msEdgeStartupBoost',
      '--proxy-server=http://127.0.0.1:9',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      '--window-size=1200,800',
      '--force-device-scale-factor=1',
      `--app=${edgePageUrl}`,
    ];
    const edgeLaunchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${edgeArgs.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
    childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', edgeLaunchScript], { stdio: 'ignore' });

    const activePort = join(profile, 'DevToolsActivePort');
    const activeDeadline = Date.now() + 20_000;
    while (!existsSync(activePort) && Date.now() < activeDeadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!existsSync(activePort)) throw new Error('DevToolsActivePort was not created');
    const [debugPort] = readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
    const endpoint = `http://127.0.0.1:${debugPort}`;
    const targetDeadline = Date.now() + 20_000;
    while (Date.now() < targetDeadline) {
      const targets = await (await fetch(`${endpoint}/json/list`)).json();
      edgeCdpTarget = targets.find(item => item.type === 'page' && item.url === edgePageUrl) ?? null;
      if (edgeCdpTarget) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!edgeCdpTarget) throw new Error('CDP page target was not discovered');
    driver = await createWebBrowserDriver({ endpoint, targetId: edgeCdpTarget.id, timeoutMs: 3_000 });
    await driver.configureDownload(downloadDir);
    setup.edge_cdp_endpoint = endpoint;
    setup.edge_cdp_target_id = edgeCdpTarget.id;
    setup.edge_page_url = edgePageUrl;
    setup.edge_download_directory = downloadDir;
    diagnostics.edge_observed_before = await driver.observeForm();

    const edgeWindowDeadline = Date.now() + 20_000;
    while (Date.now() < edgeWindowDeadline) {
      const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
      edgeSession = (listed?.state_anchor?.windows ?? []).find(item =>
        /msedge\.exe/i.test(item.process_name ?? '') && item.title === edgePageTitle) ?? null;
      if (edgeSession) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!edgeSession) throw new Error('isolated Edge window was not enumerated');
    const edgeProcesses = await listEdgeProbeProcesses();
    const edgeTargetProcess = edgeProcesses.find(item => item.pid === edgeSession.process_id);
    const edgeCommandLineVerified = edgeTargetProcess?.commandLine.includes(profile) === true;
    if (!edgeCommandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
    setup.edge_target_window_id = edgeSession.window_id;
    setup.edge_target_pid = edgeSession.process_id;
    setup.edge_command_line_verified = edgeCommandLineVerified;

    const edgeUiaDeadline = Date.now() + 10_000;
    for (;;) {
      edgeInitialTree = await backend.getUiTree({
        source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: edgeSession.window_id,
      });
      diagnostics.edge_initial_uia_tree = edgeInitialTree;
      if ((edgeInitialTree.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)) &&
          (edgeInitialTree.elements ?? []).some(element => element.role === 'button' && /GET REPORT/i.test(element.name))) break;
      if (Date.now() >= edgeUiaDeadline) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const edgeWindowRect = (edgeInitialTree.elements ?? []).find(element => element.role === 'window')?.rect;
    if (!edgeWindowRect) throw new Error('exact-window Edge UIA tree has no window rectangle');
    const screen = await system.getScreenSize(true);
    phase = 'edge-activation';
    await system.clickMouse(
      Math.round((edgeWindowRect.x + edgeWindowRect.width / 2) * screen.width),
      Math.round((edgeWindowRect.y + 0.012) * screen.height),
      'left',
    );
    await new Promise(resolve => setTimeout(resolve, 500));
    const edgeActivatedIdentity = await system.getForegroundWindowIdentity();
    setup.edge_foreground_after_activation = edgeActivatedIdentity;
    if (edgeActivatedIdentity?.windowId !== edgeSession.window_id) {
      throw new Error(`isolated Edge title-bar activation did not foreground target: ${JSON.stringify(edgeActivatedIdentity)}`);
    }
    phase = 'edge';
    const edgeDocument = parseWebTutorialHtml(edgePage, { source: '127.0.0.1/cross-app-file-roundtrip' });
    const edgeTutorial = createWebTutorialPort({
      document: edgeDocument,
      inputs: { document: sourcePath },
      goal: edgeGoal,
      successCriteria: edgeCriteria,
      observeForm: async () => {
        const observed = await driver.observeForm();
        edgeFormObservations.push(observed);
        return observed;
      },
    });
    diagnostics.edge_tutorial_steps = edgeTutorial.steps;
    const baseEdgeAcknowledge = edgeTutorial.acknowledge.bind(edgeTutorial);
    edgeTutorial.acknowledge = async (authorization, result, pilotId) => {
      let truth = null;
      if (authorization?.stepId === 'step-3' && result?.outcome === 'no_effect') {
        truth = await waitForResultTruth(3_000);
      }
      const effective = authorization?.stepId === 'step-2' && result?.outcome === 'no_effect' && edgeWorldState.applied === true
        ? { outcome: 'progress' }
        : authorization?.stepId === 'step-3' && result?.outcome === 'no_effect' && resultIsExact(truth)
          ? { outcome: 'progress' }
          : result;
      const accepted = await baseEdgeAcknowledge(authorization, effective, pilotId);
      edgeAcknowledgements.push({ authorization, result, truth, effective, accepted });
      return accepted;
    };
    const baseEdgePropose = edgeTutorial.proposeChoice?.bind(edgeTutorial);
    if (baseEdgePropose) {
      edgeTutorial.proposeChoice = async snapshot => {
        const result = await baseEdgePropose(snapshot);
        edgeProposalCalls.push({
          result,
          elements: (snapshot?.elements ?? []).map(element => ({ label: element.label, role: element.role, interactive: element.interactive })),
        });
        return result;
      };
    }
    const edgeBrowserChoice = {
      setChoice: async () => { throw new Error('cross-app file probe must not call setChoice'); },
      setFileInput: async input => {
        edgeFileCalls.push(input);
        return driver.setFileInput(input);
      },
    };
    const edgeFinalStateObserver = async request => {
      edgeObserverCalls.push({ request, observedAt: Date.now() });
      if (request.goal !== edgeGoal || JSON.stringify(request.successCriteria) !== JSON.stringify(edgeCriteria)) {
        return { status: 'error', evidence: 'trusted observer received an unbound Edge goal/criteria request' };
      }
      const truth = await waitForResultTruth(4_000);
      const sourceBytes = readFileSync(sourcePath);
      const uploadExact = edgeWorldState.upload?.fileName === sourceFileName &&
        edgeWorldState.upload?.size === sourceBytes.length &&
        edgeWorldState.upload?.sha256 === createHash('sha256').update(sourceBytes).digest('hex') &&
        edgeWorldState.upload?.text === sourceBytes.toString('utf8');
      const checkpoints = [
        { index: 0, kind: 'http.file_selected', status: edgeWorldState.selected === true && edgeWorldState.selectedName === sourceFileName ? 'pass' : 'fail', evidence: `selected=${edgeWorldState.selected} name=${JSON.stringify(edgeWorldState.selectedName)}` },
        { index: 1, kind: 'http.upload_exact', status: uploadExact ? 'pass' : 'fail', evidence: `upload=${JSON.stringify(edgeWorldState.upload)}` },
        { index: 2, kind: 'http.applied', status: edgeWorldState.applied === true ? 'pass' : 'fail', evidence: `applied=${edgeWorldState.applied}` },
        { index: 3, kind: 'file.download_exact', status: resultIsExact(truth) ? 'pass' : 'fail', evidence: `download=${JSON.stringify(truth)}` },
      ];
      const passed = checkpoints.filter(check => check.status === 'pass').length;
      return {
        status: passed === checkpoints.length ? 'pass' : 'fail',
        evidence: `independent cross-app HTTP/file checkpoints: ${passed}/${checkpoints.length} passed`,
        checkpoints,
        partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
      };
    };
    const edgeConfig = { ...baseConfig, autonomyTracePath: edgeTracePath };
    const edgeTools = buildAllTools(edgeConfig, {
      targetWindowId: edgeSession.window_id,
      tutorialSteps: edgeTutorial,
      webBrowserChoice: edgeBrowserChoice,
      webBrowserChoiceTimeoutMs: 5_000,
      tutorialGateTimeoutMs: 5_000,
      finalStateObserver: edgeFinalStateObserver,
      finalStateObserverTimeoutMs: 6_000,
    });
    const edgeAutonomousRun = edgeTools.find(tool => tool.name === 'autonomous_run');
    if (!edgeAutonomousRun) throw new Error('production autonomous_run tool is not mounted for Edge');
    edgeToolOutput = JSON.parse(String(await edgeAutonomousRun.execute({
      goal: edgeGoal,
      success_criteria: edgeCriteria,
      max_steps: 10,
      time_budget_sec: 120,
    }, undefined)));
    edgePilotRecord = pilotStoreFor(edgeConfig).list().find(record => record.goal.goal === edgeGoal) ?? null;
    resultTruth = await waitForResultTruth(5_000);
    edgeWorldState.done = resultIsExact(resultTruth);
    edgeIdentity = await system.getForegroundWindowIdentity();
    diagnostics.edge_observed_after = await driver.observeForm();
    diagnostics.edge_tutorial_cursor = edgeTutorial.cursor;
    edgeFinalTree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: edgeSession.window_id,
    });
    diagnostics.edge_final_uia_tree = edgeFinalTree;
    const edgeFinalPerceive = createPerceive({
      ocrLang: 'eng',
      ocrServerFirst: true,
      uiaElements: async size => ({
        elements: uiaElementsFromTree(edgeFinalTree.elements ?? [], size.width, size.height),
        windowRect: uiaWindowRectFromTree(edgeFinalTree.elements ?? [], size.width, size.height),
      }),
    });
    edgeSnapshot = await edgeFinalPerceive();
    const edgeActions = (edgePilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
    const edgeFinalState = edgeToolOutput?.state_anchor?.final_state;
    const edgeSnapshotElements = Array.isArray(edgeSnapshot?.elements) ? edgeSnapshot.elements : [];
    const edgeSnapshotText = typeof edgeSnapshot?.textDigest === 'string' ? edgeSnapshot.textDigest : '';
    const edgePhysicalClicks = physicalClicks.filter(click => click.phase === 'edge');
    const edgeTypeDispatches = typeDispatches.filter(dispatch => dispatch.phase === 'edge');
    const desktopOcrNoise = /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i;
    edgeChecks = {
      edge_profile_binding: edgeCommandLineVerified === true,
      edge_cdp_target_discovered: typeof edgeCdpTarget?.id === 'string' && edgeCdpTarget.id.length > 0,
      edge_download_directory_configured: setup.edge_download_directory === downloadDir,
      edge_activation_foreground_matched: setup.edge_foreground_after_activation?.windowId === edgeSession.window_id,
      edge_initial_uia_fault_free: edgeInitialTree?.fault === null,
      edge_initial_uia_apply_present: (edgeInitialTree.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
      edge_initial_uia_download_present: (edgeInitialTree.elements ?? []).some(element => element.role === 'button' && /GET REPORT/i.test(element.name)),
      edge_initial_dom_document_visible: diagnostics.edge_observed_before?.visibleFields?.includes('document') === true,
      edge_tool_success: edgeToolOutput?.status === 'SUCCESS',
      edge_phase_achieved: edgeToolOutput?.state_anchor?.phase === 'achieved',
      edge_criteria_full: edgeToolOutput?.state_anchor?.criteria?.met === 3 && edgeToolOutput?.state_anchor?.criteria?.total === 3,
      edge_trusted_observer_passed: edgeFinalState?.status === 'pass',
      edge_trusted_observer_full_score: edgeFinalState?.partialScore?.passed === 4 && edgeFinalState?.partialScore?.total === 4,
      edge_observer_called_once: edgeObserverCalls.length === 1,
      edge_pilot_done: edgePilotRecord?.status === 'done',
      edge_tutorial_completed: diagnostics.edge_tutorial_cursor >= 3,
      edge_file_call_exact: edgeFileCalls.length === 1 && /^document$/i.test(edgeFileCalls[0]?.label ?? '') && edgeFileCalls[0]?.filePath === sourcePath,
      edge_file_proposal_observed: edgeProposalCalls.some(call => /^document$/i.test(call.result?.label ?? '') && call.result?.filePath === sourcePath),
      edge_apply_truth_acknowledged: edgeAcknowledgements.some(entry => entry.authorization?.stepId === 'step-2' && entry.accepted === true && (entry.result?.outcome === 'progress' || (entry.result?.outcome === 'no_effect' && entry.effective?.outcome === 'progress' && edgeWorldState.applied === true))),
      edge_download_truth_acknowledged: edgeAcknowledgements.some(entry => entry.authorization?.stepId === 'step-3' && entry.accepted === true && (entry.result?.outcome === 'progress' || (entry.result?.outcome === 'no_effect' && entry.effective?.outcome === 'progress' && resultIsExact(entry.truth)))),
      edge_final_dom_file_selected: diagnostics.edge_observed_after?.values?.document === sourceFileName,
      edge_final_dom_not_invalid: diagnostics.edge_observed_after?.invalidFields?.length === 0,
      edge_physical_clicks_exactly_apply_and_download: edgePhysicalClicks.length === 2,
      edge_type_dispatches_zero: edgeTypeDispatches.length === 0,
      edge_http_upload_exact: edgeWorldState.upload?.fileName === sourceFileName && edgeWorldState.upload?.text === expectedSourceText,
      edge_http_applied: edgeWorldState.applied === true,
      edge_download_file_exact: resultIsExact(resultTruth),
      edge_independent_world_done: edgeWorldState.done === true,
      edge_final_snapshot_present: edgeSnapshot !== null,
      edge_final_snapshot_uia_note: edgeSnapshot?.notes?.includes('uia-perceived') === true,
      edge_final_snapshot_ocr_window_scoped: edgeSnapshot?.notes?.includes('ocr-window-scoped') === true,
      edge_final_snapshot_has_document: edgeSnapshotElements.some(element => /DOCUMENT/i.test(element.label)),
      edge_final_snapshot_has_apply: edgeSnapshotElements.some(element => /APPLY REPORT/i.test(element.label)),
      edge_final_snapshot_has_download: edgeSnapshotElements.some(element => /GET REPORT/i.test(element.label)),
      edge_final_snapshot_has_upload_criterion: /SELECT\s*source\.txt\s*DOCUMENT/i.test(edgeSnapshotText),
      edge_final_snapshot_has_apply_criterion: /CLICK\s*APPLY\s*REPORT/i.test(edgeSnapshotText),
      edge_final_snapshot_has_download_criterion: /CLICK\s*GET\s*REPORT/i.test(edgeSnapshotText),
      edge_final_snapshot_no_desktop_ocr_elements: !edgeSnapshotElements.some(element => desktopOcrNoise.test(element.label)),
      edge_final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(edgeSnapshotText),
      edge_final_snapshot_no_uia_degradation: edgeSnapshot?.degraded?.includes('uia') !== true,
      edge_final_uia_fault_free: edgeFinalTree?.fault === null,
      edge_policy_file_upload: edgeActions.some(action => /^click:document$/i.test(action)),
      edge_policy_clicked_apply: edgeActions.some(action => /^click:APPLY REPORT$/i.test(action)),
      edge_policy_clicked_download: edgeActions.some(action => /^click:GET REPORT$/i.test(action)),
      edge_foreground_identity_matched: edgeIdentity?.windowId === edgeSession.window_id,
      vlm_unconfigured: vlmConfigured === false,
      zero_remote_fetch: remoteFetchAttempts.length === 0,
    };
    setup.edge_actions = edgeActions;
    events.push({ at: Date.now(), event: 'edge-upload-downloaded' });
    edgeCleanup = await stopEdgeProbeProcesses();
    if (edgeCleanup.remaining.length > 0) throw new Error(`Edge cleanup left residual processes: ${JSON.stringify(edgeCleanup)}`);
    phase = 'notepad-result';
    const resultLauncher = childProcess.spawn('notepad.exe', [resultPath], { stdio: 'ignore' });
    resultSession = { role: 'result', launcher: resultLauncher, target: null, path: resultPath, fileName: resultFileName, closed: false };
    notepadSessions.push(resultSession);
    const resultDeadline = Date.now() + 15_000;
    while (Date.now() < resultDeadline) {
      const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
      resultSession.target = (listed?.state_anchor?.windows ?? []).find(item =>
        /Notepad/i.test(item.process_name ?? '') && item.title?.includes(resultFileName)) ?? null;
      if (resultSession.target) break;
      if (resultLauncher.exitCode !== null) throw new Error(`result Notepad launcher exited early: ${resultLauncher.exitCode}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!resultSession.target) throw new Error('downloaded result Notepad window was not enumerated');
    const resultProcesses = await listNotepadProcesses();
    const resultTargetProcess = resultProcesses.find(item => item.pid === resultSession.target.process_id);
    const resultLauncherProcess = resultProcesses.find(item => item.pid === resultLauncher.pid);
    const resultCommandLineVerified = resultTargetProcess?.parentPid === resultLauncher.pid &&
      resultTargetProcess.commandLine.includes('/SESSION:') && resultLauncherProcess?.commandLine.includes(resultPath) === true;
    if (!resultCommandLineVerified) throw new Error('result Notepad window is not bound to this launcher and downloaded file');
    setup.result_launcher_pid = resultLauncher.pid;
    setup.result_target_pid = resultSession.target.process_id;
    setup.result_window_id = resultSession.target.window_id;
    setup.result_command_line_verified = resultCommandLineVerified;
    const resultSwitched = JSON.parse(String(await switchWindowTool.execute({ windowId: resultSession.target.window_id }, undefined)));
    if (resultSwitched.status !== 'SUCCESS') throw new Error(`result switch_window setup failed: ${resultSwitched.state_anchor?.error}`);
    setup.result_switch_output = resultSwitched;
    setup.result_foreground_after_switch = await system.getForegroundWindowIdentity();
    await maximizeWindow(resultSession.target.window_id);
    await new Promise(resolve => setTimeout(resolve, 400));
    setup.result_foreground_after_maximize = await system.getForegroundWindowIdentity();
    const resultReadyDeadline = Date.now() + 10_000;
    do {
      resultTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: resultSession.target.window_id });
      if ((resultTree.elements ?? []).some(element => element.role === 'document')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < resultReadyDeadline);
    resultRead = await readNotepadText(resultSession.target.window_id);
    resultTruth = fileTruth(resultPath);
    resultIdentity = await system.getForegroundWindowIdentity();
    diagnostics.result_uia_tree = resultTree;
    diagnostics.result_text_read = resultRead;
    diagnostics.result_file_truth = resultTruth;
    const resultElements = Array.isArray(resultTree?.elements) ? resultTree.elements : [];
    const resultTabs = resultElements.filter(element => element.role === 'tabitem');
    resultChecks = {
      result_target_enumerated: resultSession.target !== null,
      result_initial_single_tab: resultTabs.length === 1 && resultTabs[0]?.name?.includes(resultFileName) === true,
      result_command_line_verified: resultCommandLineVerified,
      result_switch_handoff_verified: resultSwitched?.state_anchor?.focus_handoff?.verified === true,
      result_foreground_after_switch: setup.result_foreground_after_switch?.windowId === resultSession.target.window_id,
      result_foreground_after_maximize: setup.result_foreground_after_maximize?.windowId === resultSession.target.window_id,
      result_uia_fault_free: resultTree?.fault === null,
      result_uia_document_present: resultElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
      result_uia_text_exact: resultRead?.status === 'ok' && resultRead?.document_name === '文本编辑器' && normalizeDocument(resultRead?.text) === expectedResultText,
      result_file_exact: resultIsExact(resultTruth),
      result_title_clean: typeof resultIdentity?.title === 'string' && !resultIdentity.title.startsWith('*'),
      result_foreground_identity_matched: resultIdentity?.windowId === resultSession.target.window_id,
    };
    events.push({ at: Date.now(), event: 'notepad-result-verified' });
    const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
    mkdirSync(dirname(finalFramePath), { recursive: true });
    writeFileSync(finalFramePath, await backend.captureCleanPng());
    diagnostics.final_frame_path = finalFramePath;
    resultCleanup = await terminateNotepadSession(resultSession);
    if (resultCleanup.close?.status !== 'ok') throw new Error(`result Notepad tab cleanup failed: ${JSON.stringify(resultCleanup)}`);

    const checks = { ...sourceChecks, ...edgeChecks, ...resultChecks };
    report = {
      status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
      scope: 'production Notepad source save → isolated Edge CDP upload/download → second Notepad UIA TextPattern verification cross-app file roundtrip',
      checks,
      setup,
      source_tool_output: sourceToolOutput,
      source_pilot_record: sourcePilotRecord,
      source_observer_calls: sourceObserverCalls,
      source_recheck_calls: sourceRecheckCalls,
      source_initial_text_read: sourceInitialRead,
      source_final_text_read: sourceFinalRead,
      source_initial_file_truth: sourceInitialTruth,
      source_final_file_truth: sourceFinalTruth,
      source_cleanup: sourceCleanup,
      edge_tool_output: edgeToolOutput,
      edge_pilot_record: edgePilotRecord,
      edge_observer_calls: edgeObserverCalls,
      edge_file_calls: edgeFileCalls,
      edge_proposal_calls: edgeProposalCalls,
      edge_form_observations: edgeFormObservations,
      edge_tutorial_acknowledgements: edgeAcknowledgements,
      edge_world_state: edgeWorldState,
      edge_final_snapshot: edgeSnapshot,
      edge_final_identity: edgeIdentity,
      edge_cleanup: edgeCleanup,
      result_text_read: resultRead,
      result_file_truth: resultTruth,
      result_identity: resultIdentity,
      result_cleanup: resultCleanup,
      expected_result: { text: expectedResultText, size: expectedResultBytes.length, sha256: expectedResultSha256 },
      events,
      diagnostics,
      boundary: {
        temporary_notepad_tabs_only: true,
        user_windows_targeted: false,
        isolated_edge_profile: true,
        loopback_http_and_cdp: true,
        production_tool_entry: true,
        production_cdp_file_driver: true,
        production_web_tutorial_gate: true,
        exact_window_uia_and_window_scoped_ocr: true,
        trusted_final_state_observers: true,
        independent_multipart_and_download_truth: true,
        second_notepad_uia_textpattern_verification: true,
        title_bar_click_is_environment_setup_only: true,
        scripted_file_choice_or_submit: false,
        vlm_used: false,
        desktop_host_model_e2e: false,
        cross_platform: false,
        broad_real_task_determinism: false,
        comparative_best_in_world_evidence: false,
        top_level_goal_complete: false,
      },
    };
  }
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'cross-app file roundtrip probe',
    error: error?.stack ?? String(error),
    checks: { ...sourceChecks, ...edgeChecks, ...resultChecks },
    setup,
    source_tool_output: sourceToolOutput,
    source_pilot_record: sourcePilotRecord,
    source_observer_calls: sourceObserverCalls,
    source_recheck_calls: sourceRecheckCalls,
    source_initial_text_read: sourceInitialRead,
    source_final_text_read: sourceFinalRead,
    source_initial_file_truth: sourceInitialTruth,
    source_final_file_truth: sourceFinalTruth,
    source_cleanup: sourceCleanup,
    edge_tool_output: edgeToolOutput,
    edge_pilot_record: edgePilotRecord,
    edge_observer_calls: edgeObserverCalls,
    edge_file_calls: edgeFileCalls,
    edge_proposal_calls: edgeProposalCalls,
    edge_form_observations: edgeFormObservations,
    edge_tutorial_acknowledgements: edgeAcknowledgements,
    edge_world_state: edgeWorldState,
    edge_final_snapshot: edgeSnapshot,
    edge_final_identity: edgeIdentity,
    edge_cleanup: edgeCleanup,
    result_text_read: resultRead,
    result_file_truth: resultTruth,
    result_identity: resultIdentity,
    result_cleanup: resultCleanup,
    expected_result: { text: expectedResultText, size: expectedResultBytes.length, sha256: expectedResultSha256 },
    events,
    diagnostics,
  };
} finally {
  restoreSystem();
  globalThis.fetch = originalFetch;
  const notepadCleanup = [];
  for (const session of notepadSessions) {
    if (!session.closed) notepadCleanup.push({ role: session.role, result: await terminateNotepadSession(session) });
  }
  let residualNotepad = [];
  try { residualNotepad = await listNotepadProcesses(); } catch { /* best effort */ }
  postTabStateCleanup = await cleanNotepadProbeTabs(true);
  if (edgeCleanup === null) edgeCleanup = await stopEdgeProbeProcesses();
  try { await driver?.close(); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (server) {
    try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  }
  if (report?.checks) {
    report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
    report.checks.cleanup_no_probe_tab_state = postTabStateCleanup?.status === 'ok' &&
      postTabStateCleanup.remaining_probe_state_files.length === 0 &&
      postTabStateCleanup.remaining_probe_buffer_files.length === 0;
    report.checks.cleanup_user_tabs_preserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? []) === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
    report.checks.cleanup_user_buffers_preserved = JSON.stringify(postTabStateCleanup?.user_buffers ?? []) === JSON.stringify(preTabStateCleanup?.user_buffers ?? []);
    report.checks.cleanup_edge_residual_zero = edgeCleanup?.remaining?.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = {
    source: sourceCleanup,
    result: resultCleanup,
    notepad_sessions: notepadCleanup,
    edge: edgeCleanup,
    residual_notepad: residualNotepad,
    post_tab_state_cleanup: postTabStateCleanup,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
