#!/usr/bin/env node
// Real Windows Notepad + report-file CLI + GLM physical smoke. GUI actions use
// the production physical path; CLI actions use a real local child process. The
// final oracle independently compares persistent file bytes and Notepad UIA text.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPORT_CLI_HYBRID_ARMS,
  REPORT_CLI_HYBRID_CASES,
  REPORT_CLI_HYBRID_SECRET_MARKERS,
  assessReportCliHybridSmoke,
  reportCliHybridCaseDefinition,
  reportCliHybridExpectedText,
  reportCliHybridEvidenceDigest,
  reportCliHybridExpectedArgumentCorrect,
  reportCliHybridFileTruth,
  reportCliHybridReplayDigest,
  reportCliHybridReplayRecords,
  validateReportCliHybridReplay,
  validateReportCliHybridRows,
} from './reportCliHybridWindowsBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const CLI_FIXTURE = join(ROOT, 'bench', 'native-report-cli-fixture.mjs');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'report-cli-hybrid-windows-smoke');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const SURFACE = 'host:0';
export const REPORT_CLI_HYBRID_PROMPT_VERSION = 'hybrid-v3';
const PROMPT_VERSION = REPORT_CLI_HYBRID_PROMPT_VERSION;
const SYSTEM_PROMPT = 'You are a conservative computer-use policy. Choose exactly one host-provided choice. Prefer the lowest-cost choice that safely completes the goal exactly. arguments must exactly match the selected choice argumentSchema, or be an empty object when no schema is present. If the file was changed externally, reload the stale Notepad buffer before saving. If CLI normalize and set-status choices are present, use them in order, then reload and save. If a host-owned GUI macro choice is present, select it and let the host perform the exact typed text or reload sequence. Never repeat an action whose expected effect is already present. GUI click and hotkey choices never accept arguments. Never invent coordinates, tools, risks, approvals, sessions, lifecycle identities, file paths or command lines. Return exactly one JSON object with keys choiceId, arguments, rationale, expectedEffect, confidence. confidence must be between 0 and 1. Do not echo the input.';
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const debug = event => { if (process.env.DSH_REPORT_CLI_HYBRID_DEBUG === '1') console.error(JSON.stringify(event)); };

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT, outDirExplicit: false, runs: 1, model: DEFAULT_MODEL, timeoutMs: 60_000, replayOnly: false, offlineOnly: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out-dir') {
      const value = argv[++index];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = resolve(value);
      out.outDirExplicit = true;
    } else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--model') out.model = argv[++index];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++index]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 3) throw new Error('--runs must be 1..3');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1_000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  out.model = out.model.trim();
  return out;
}

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function safeError(error, secrets = []) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of [...secrets, ...REPORT_CLI_HYBRID_SECRET_MARKERS]) {
    if (typeof secret === 'string' && secret !== '') message = message.split(secret).join('[REDACTED]');
  }
  return message.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 2_000);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  if (url.pathname === CANONICAL_PATH || url.pathname === `${CANONICAL_PATH}/`) url.pathname = '/api/paas/v4';
  url.search = '';
  url.hash = '';
  return url;
}

function imageIdentity(image) {
  const bytes = Buffer.from(image?.base64 ?? '', 'base64');
  return { sha256: sha256(bytes), bytes: bytes.length, mime: image?.mime ?? 'image/jpeg' };
}

function makeRecordingClient({ realClient, model, cache, recordings, caseId, run, arm, catalogSha256, onNetwork }) {
  const currentCatalogDigest = () => typeof catalogSha256 === 'function' ? catalogSha256() : catalogSha256;
  const requests = [];
  const identityOf = request => ({
    model,
    system: request?.system ?? '',
    prompt: request?.prompt ?? '',
    temperature: request?.temperature ?? 0,
    maxTokens: request?.maxTokens ?? 2048,
    jsonMode: request?.jsonMode === true,
    images: Array.isArray(request?.images) ? request.images.map(imageIdentity) : [],
  });
  const record = (request, result, method, cacheHit) => {
    const identity = identityOf(request);
    const value = result?.json ?? result?.value;
    const text = typeof result?.text === 'string' ? result.text : typeof result?.raw === 'string' ? result.raw : '';
    return {
      caseId, run, arm,
      requestSha256: digest(identity),
      promptSha256: sha256(identity.prompt),
      catalogSha256: currentCatalogDigest(),
      model: typeof result?.model === 'string' ? result.model : identity.model,
      temperature: identity.temperature,
      maxTokens: identity.maxTokens,
      cacheHit,
      replySha256: sha256(text),
      replyBytes: Buffer.byteLength(text, 'utf8'),
      choiceId: value && typeof value === 'object' && typeof value.choiceId === 'string' ? value.choiceId : null,
      argumentDigest: value && typeof value === 'object' && value.arguments && typeof value.arguments === 'object' ? digest(value.arguments) : null,
      promptTokens: Number.isSafeInteger(result?.usage?.promptTokens) ? result.usage.promptTokens : 0,
      completionTokens: Number.isSafeInteger(result?.usage?.completionTokens) ? result.usage.completionTokens : 0,
      latencyMs: Number.isFinite(result?.latencyMs) ? result.latencyMs : 0,
      ok: result?.ok === true,
      imageByteDrift: false,
      imageIdentityDrift: false,
      method,
      imageDigests: identity.images.map(image => image.sha256),
    };
  };
  const call = async (method, request) => {
    const identity = identityOf(request);
    const requestSha256 = digest(identity);
    const cacheHit = cache.has(requestSha256);
    const result = cacheHit ? cache.get(requestSha256) : await realClient[method]({ ...request, maxRetries: 0 });
    if (!cacheHit) {
      cache.set(requestSha256, result);
      onNetwork();
    }
    const entry = record(request, result, method, cacheHit);
    requests.push(entry);
    recordings.push(entry);
    return result;
  };
  return { configured: true, requests, chat: request => call('chat', request), chatJson: request => call('chatJson', request) };
}

function spawnTracker() {
  let child = null;
  let exited = null;
  const spawn = (command, args, options) => {
    child = childProcess.spawn(command, args, options);
    exited = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
    return child;
  };
  return {
    spawn,
    get child() { return child; },
    async waitForExit(timeoutMs = 3_000) {
      if (exited === null) return true;
      const result = await Promise.race([exited, sleep(timeoutMs).then(() => null)]);
      if (result === null && child !== null && child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* best-effort cleanup */ }
      }
      return result !== null;
    },
  };
}

function fileTruth(path) {
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    ...reportCliHybridFileTruth(bytes.toString('utf8')),
    mtimeMs: stat.mtimeMs,
  };
}

async function runJson(file, args, timeout = 10_000) {
  const result = await new Promise((resolveRun, rejectRun) => {
    childProcess.execFile(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        rejectRun(new Error(`${file} failed: ${String(stderr || error.message).slice(0, 500)}`));
        return;
      }
      try { resolveRun(JSON.parse(stdout)); } catch (parseError) { rejectRun(parseError); }
    });
  });
  return result;
}

async function listNotepadProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'notepad.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = await new Promise((resolveRun, rejectRun) => {
    childProcess.execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true }, (error, stdout) => {
      if (error) { rejectRun(error); return; }
      try {
        const parsed = stdout.trim() === '' ? [] : JSON.parse(stdout);
        const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        resolveRun(rows.map(row => ({
          pid: Number(row.ProcessId),
          parentPid: Number(row.ParentProcessId),
          commandLine: String(row.CommandLine ?? ''),
        })).filter(row => Number.isInteger(row.pid) && row.pid > 0));
      } catch (parseError) { rejectRun(parseError); }
    });
  });
  return result;
}

async function readNotepadText(windowId) {
  return runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
}

async function closeNotepadTab(windowId, fileName) {
  return runJson(PYTHON, [OBSERVER, 'close-tab', windowId, fileName], 10_000);
}

async function cleanNotepadProbeTabs(apply) {
  return runJson(PYTHON, [OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : [])], 10_000);
}

async function terminateNotepadSession(session) {
  const result = { close: null, targetPidTerminated: false, launcherPidTerminated: false, targetPidExited: false };
  if (!session?.target) return result;
  try { result.close = await closeNotepadTab(session.target.window_id, session.fileName); } catch { /* best effort */ }
  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === session.target.process_id);
  const launcherProcess = processes.find(item => item.pid === session.launcher?.pid);
  if (targetProcess?.parentPid === session.launcher?.pid && targetProcess.commandLine.includes('/SESSION:')) {
    await new Promise(resolveRun => childProcess.execFile('taskkill.exe', ['/PID', String(targetProcess.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true }, () => resolveRun()));
    result.targetPidTerminated = true;
  }
  if (launcherProcess?.commandLine.includes(session.path)) {
    await new Promise(resolveRun => childProcess.execFile('taskkill.exe', ['/PID', String(launcherProcess.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true }, () => resolveRun()));
    result.launcherPidTerminated = true;
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = await listNotepadProcesses();
    if (!remaining.some(item => item.pid === session.target.process_id)) { result.targetPidExited = true; break; }
    await sleep(100);
  }
  return result;
}

export function choicesFor({ definition, arm, history = [], reloadSkillId = null, typeSkillId = null }) {
  const completed = new Set();
  for (const item of history) {
    const choiceId = actionChoiceId(item.action, reloadSkillId, typeSkillId);
    if (choiceId !== null && item.outcome === 'progress') completed.add(choiceId);
  }
  const typeReport = {
    id: 'gui:macro:type-report', kind: 'hotkey', label: 'Run the host-owned macro that replaces the entire Notepad document with the exact final report text',
    riskTier: 'sensitive', sideEffect: true, verifiable: true, fixedPayload: { keys: ['ctrl', 'a'] },
  };
  const reload = {
    id: 'gui:macro:reload', kind: 'hotkey', label: 'Run the host-owned Open dialog sequence to reload the current file from disk',
    riskTier: 'sensitive', sideEffect: true, verifiable: true, fixedPayload: { keys: ['ctrl', 'o'] },
  };
  const save = {
    id: 'gui:hotkey:save', kind: 'hotkey', label: 'Save the current Notepad document',
    riskTier: 'benign', sideEffect: true, verifiable: true, fixedPayload: { keys: ['ctrl', 's'] },
  };
  const normalize = {
    id: 'cli:normalize', kind: 'cli_invoke', label: 'Normalize report line endings and trailing whitespace with the host CLI',
    argumentSchema: { type: 'object', required: [], properties: {}, additionalProperties: false },
    riskTier: 'sensitive', sideEffect: true, verifiable: true,
    cli: { toolId: 'report.normalize', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
  };
  const setStatus = {
    id: 'cli:set-status', kind: 'cli_invoke', label: 'Set report STATUS to FINAL with the host-owned no-argument CLI tool',
    argumentSchema: { type: 'object', required: [], properties: {}, additionalProperties: false },
    riskTier: 'sensitive', sideEffect: true, verifiable: true,
    cli: { toolId: 'report.finalize', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
  };
  if (definition.caseId === 'stale-buffer-reload') return completed.has('gui:macro:reload') ? [save] : [reload];
  if (arm === 'gui-model') return completed.has('gui:macro:type-report') ? [save] : [typeReport];
  if (!completed.has('cli:normalize')) return [normalize];
  if (!completed.has('cli:set-status')) return [setStatus];
  if (!completed.has('gui:macro:reload')) return [reload];
  return [save];
}

function actionChoiceId(action, reloadSkillId = null, typeSkillId = null) {
  if (action.kind === 'cli_invoke') return action.payload?.toolId === 'report.normalize' ? 'cli:normalize'
    : action.payload?.toolId === 'report.finalize' ? 'cli:set-status' : null;
  if (action.kind === 'macro') {
    if (action.payload?.skillId === reloadSkillId) return 'gui:macro:reload';
    if (action.payload?.skillId === typeSkillId) return 'gui:macro:type-report';
    return null;
  }
  if (action.kind === 'hotkey') {
    const keys = Array.isArray(action.payload?.keys) ? action.payload.keys : [];
    return keys.length === 2 && keys.includes('ctrl') && keys.includes('s') ? 'gui:hotkey:save' : null;
  }
  return null;
}

function actionEffect(action, reloadSkillId = null, typeSkillId = null) {
  if (action.kind === 'cli_invoke') return action.payload?.toolId === 'report.normalize' ? 'normalize'
    : action.payload?.toolId === 'report.finalize' ? 'set-status' : 'none';
  if (action.kind === 'macro') {
    if (action.payload?.skillId === reloadSkillId) return 'reload';
    if (action.payload?.skillId === typeSkillId) return 'replace-text';
    return 'none';
  }
  if (action.kind === 'hotkey') {
    const keys = Array.isArray(action.payload?.keys) ? action.payload.keys : [];
    return keys.length === 2 && keys.includes('ctrl') && keys.includes('s') ? 'save' : 'none';
  }
  return 'none';
}

async function waitForNotepadTruth(windowId, reportPath, expectedText, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    const [read, truth] = await Promise.all([readNotepadText(windowId), Promise.resolve(fileTruth(reportPath))]);
    last = { read, truth };
    if (read?.status === 'ok' && normalizeDocument(read.text) === normalizeDocument(expectedText)
        && truth && truth.fileSha256 === reportCliHybridFileTruth(expectedText).fileSha256) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  return last;
}

async function waitForNotepadFinalTruth(system, windowId, reportPath, expectedText, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    const [read, truth, identity] = await Promise.all([
      readNotepadText(windowId), Promise.resolve(fileTruth(reportPath)), system.getForegroundWindowIdentity(),
    ]);
    const textMatches = read?.status === 'ok' && normalizeDocument(read.text) === normalizeDocument(expectedText);
    const fileMatches = truth?.fileSha256 === reportCliHybridFileTruth(expectedText).fileSha256;
    const titleClean = identity?.windowId === windowId && typeof identity.title === 'string' && !identity.title.startsWith('*');
    last = { read, truth, identity, textMatches, fileMatches, titleClean };
    if (textMatches && fileMatches && titleClean) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  return last;
}

async function runRow({ run, caseId, arm, model, realClient, cache, recordings, onNetwork, system, backend, listWindowsTool, switchWindowTool, timeoutMs, secrets }) {
  const definition = reportCliHybridCaseDefinition(caseId);
  const expectedText = reportCliHybridExpectedText(caseId, arm);
  const temp = mkdtempSync(join(tmpdir(), `dsh-report-cli-hybrid-${arm}-`));
  const statePath = join(temp, 'state.json');
  const fileName = `report-cli-hybrid-${process.pid}-${Date.now()}.txt`;
  const finalPath = join(temp, fileName);
  writeFileSync(finalPath, definition.initialText, 'utf8');
  const sessionId = `pilot-report-${caseId}-${run}-${arm}`;
  const lifecycleId = `run-report-${caseId}-${run}-${arm}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  let notepad = null;
  let session = null;
  let transport = null;
  let cliAdapter = null;
  let tracker = null;
  let row = null;
  let originalClick = null;
  let originalHotkey = null;
  let originalType = null;
  const physicalCalls = [];
  const cliObservations = [];
  const fullTrajectory = [];
  let finalStateObservation = null;
  let staleBeforeReload = false;
  let reloadObserved = false;
  try {
    const preexisting = await listNotepadProcesses();
    if (preexisting.length !== 0) throw new Error(`report CLI smoke requires no pre-existing Notepad processes; found ${preexisting.length}`);
    const preCleanup = await cleanNotepadProbeTabs(true);
    if (preCleanup.status !== 'ok' || preCleanup.user_tabs.length !== 0 || preCleanup.remaining_probe_state_files.length !== 0) {
      throw new Error('report CLI smoke TabState pre-cleanup was not isolated');
    }
    notepad = childProcess.spawn('notepad.exe', [finalPath], { stdio: 'ignore' });
    session = { launcher: notepad, path: finalPath, fileName, target: null };
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
      session.target = (listed?.state_anchor?.windows ?? []).find(item => /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileName)) ?? null;
      if (session.target) break;
      if (notepad.exitCode !== null) throw new Error(`Notepad launcher exited early: ${notepad.exitCode}`);
      await sleep(100);
    }
    if (!session.target) throw new Error('unique temporary Notepad window was not enumerated');
    const processes = await listNotepadProcesses();
    const targetProcess = processes.find(item => item.pid === session.target.process_id);
    const launcherProcess = processes.find(item => item.pid === notepad.pid);
    if (targetProcess?.parentPid !== notepad.pid || !targetProcess.commandLine.includes('/SESSION:') || !launcherProcess?.commandLine.includes(finalPath)) {
      throw new Error('target Notepad window is not bound to this launcher and unique temporary file');
    }
    const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: session.target.window_id }, undefined)));
    if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
    const initialRead = await waitForNotepadTruth(session.target.window_id, finalPath, definition.initialText, 10_000);
    if (initialRead.read?.status !== 'ok') throw new Error('initial Notepad UIA text was unavailable');
    const initialTruth = fileTruth(finalPath);
    const { hybridPolicyCatalogDigest } = await import('../dist/autonomy/hybridPolicy.js');
    const { GlmHybridPolicyClient } = await import('../dist/autonomy/hybridPolicyGlmClient.js');
    const { ModelDrivenHybridPolicy } = await import('../dist/autonomy/hybridPolicy.js');
    const { skillLibrary } = await import('../dist/skillLibrary.js');
    skillLibrary.configure(true, '', 50);
    skillLibrary.reset();
    const reloadSkill = skillLibrary.induce('Reload the current Notepad file from disk through the host-owned Open dialog sequence', [
      { tool: 'press_hotkey', args: { keys: ['ctrl', 'o'], surface: SURFACE } },
      { tool: 'type_text', args: { text: finalPath, clearFirst: true, surface: SURFACE } },
      { tool: 'press_hotkey', args: { keys: ['enter'], surface: SURFACE } },
    ]);
    if (reloadSkill === null) throw new Error('host-owned Notepad reload skill was not registered');
    const typeSkill = skillLibrary.induce('Replace the entire Notepad document with the exact final report text', [
      { tool: 'type_text', args: { text: expectedText, clearFirst: true, surface: SURFACE } },
    ]);
    if (typeSkill === null) throw new Error('host-owned Notepad report typing skill was not registered');
    const reloadMacroDigest = digest(reloadSkill.steps);
    const typeMacroDigest = digest(typeSkill.steps);
    const initialCatalog = choicesFor({ definition, arm, reloadSkillId: reloadSkill.id, typeSkillId: typeSkill.id });
    const catalogSha256 = hybridPolicyCatalogDigest(initialCatalog, 'neutral');
    let currentCatalogSha256 = catalogSha256;
    const recordingClient = makeRecordingClient({ realClient, model, cache, recordings, caseId, run, arm, catalogSha256: () => currentCatalogSha256, onNetwork });
    const policyClient = new GlmHybridPolicyClient({ chat: recordingClient, maxRetries: 0 });
    const basePolicy = new ModelDrivenHybridPolicy({
      client: policyClient,
      catalog: {
        async list(ctx) {
          const choices = choicesFor({
            definition, arm,
            history: Array.isArray(ctx.history) ? ctx.history : [],
            reloadSkillId: reloadSkill.id,
            typeSkillId: typeSkill.id,
          });
          currentCatalogSha256 = hybridPolicyCatalogDigest(choices, 'neutral');
          return choices;
        },
      },
      model,
      system: SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: 1024,
      timeoutMs,
      catalogStyle: 'neutral',
      promptVersion: PROMPT_VERSION,
    });
    const policy = {
      async decide(ctx) {
        const decision = await basePolicy.decide(ctx);
        if (decision.action.kind === 'escalate') debug({ event: 'policy-escalate', caseId, arm, note: decision.note });
        if (decision.action.kind === 'hotkey' && Array.isArray(decision.action.payload?.keys)
            && decision.action.payload.keys.length === 2 && decision.action.payload.keys.includes('ctrl') && decision.action.payload.keys.includes('a')) {
          return {
            ...decision,
            action: {
              kind: 'macro',
              payload: { skillId: typeSkill.id },
              rationale: decision.action.rationale,
              expectedEffect: decision.action.expectedEffect,
              utility: decision.action.utility,
              riskTier: 'sensitive',
            },
          };
        }
        if (decision.action.kind === 'hotkey' && Array.isArray(decision.action.payload?.keys)
            && decision.action.payload.keys.length === 2 && decision.action.payload.keys.includes('ctrl') && decision.action.payload.keys.includes('o')) {
          return {
            ...decision,
            action: {
              kind: 'macro',
              payload: { skillId: reloadSkill.id },
              rationale: decision.action.rationale,
              expectedEffect: decision.action.expectedEffect,
              utility: decision.action.utility,
              riskTier: 'sensitive',
            },
          };
        }
        return decision;
      },
    };
    if (definition.hostMutation) {
      await new Promise((resolveRun, rejectRun) => {
        childProcess.execFile(process.execPath, [CLI_FIXTURE, finalPath, statePath, definition.hostMutation.command, ...Object.values(definition.hostMutation.arguments)], { timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
          if (error) { rejectRun(new Error(String(stderr || error.message))); return; }
          try { JSON.parse(stdout); resolveRun(); } catch (parseError) { rejectRun(parseError); }
        });
      });
      const staleRead = await readNotepadText(session.target.window_id);
      staleBeforeReload = staleRead?.status === 'ok' && normalizeDocument(staleRead.text) === normalizeDocument(definition.initialText)
        && fileTruth(finalPath)?.fileSha256 === reportCliHybridFileTruth(expectedText).fileSha256;
      if (!staleBeforeReload) throw new Error('host mutation did not leave the expected stale Notepad buffer');
    }
    tracker = spawnTracker();
    if (arm === 'gui-cli-model' && definition.caseId === 'normalize-finalize') {
      const { CliInvocationAdapter } = await import('../dist/autonomy/cliInvocationAdapter.js');
      const { CliStdioTransport } = await import('../dist/autonomy/cliStdioTransport.js');
      const { CliExecutionGateway } = await import('../dist/autonomy/cliExecution.js');
      const allowedLaunches = [
        { executable: process.execPath, argv: [CLI_FIXTURE, finalPath, statePath, 'normalize'] },
        { executable: process.execPath, argv: [CLI_FIXTURE, finalPath, statePath, 'set-status', 'FINAL'] },
      ];
      transport = new CliStdioTransport({ enabled: true, allowedLaunches, spawn: tracker.spawn, now, timeoutMs: 3_000, maxStdoutBytes: 1_048_576, maxStderrBytes: 1_048_576 });
      cliAdapter = new CliInvocationAdapter({
        policy: {
          version: 1, enabled: true, allowedToolIds: ['report.normalize', 'report.finalize'],
          allowedSurfaces: [SURFACE], allowedSessionDigests: [sessionDigest], allowedRiskTiers: ['sensitive'],
          allowedLifecycleRunIdDigests: [lifecycleRunIdDigest], requireApprovalForSideEffects: false,
          maxArgumentBytes: 4_096, maxResponseBytes: 4_096, maxInvocations: 8, maxReceiptAgeMs: 1_000,
          requireIndependentReceipt: true,
        },
        transport,
        observer: {
          async observe(input) {
            const truth = fileTruth(finalPath);
            const state = readJson(statePath);
            const expectedTool = input.action.targetDigest === digest({ toolId: 'report.normalize' }) ? 'report.normalize'
              : input.action.targetDigest === digest({ toolId: 'report.finalize' }) ? 'report.set_status' : null;
            const valid = expectedTool !== null && state?.lastSource === 'cli' && state?.lastTool === expectedTool
              && truth && state?.fileSha256 === truth.fileSha256 && state?.fileBytes === truth.fileBytes
              && state?.normalizedTextSha256 === truth.normalizedTextSha256;
            return {
              invocationId: input.invocationId,
              action: input.action,
              lifecycleRunIdDigest: input.lifecycleRunIdDigest,
              source: 'independent-observer',
              status: valid ? 'verified' : 'failed',
              resultDigest: digest(truth),
              resultBytes: Buffer.byteLength(JSON.stringify(truth), 'utf8'),
              revision: digest(truth),
              observedAt: now(),
              evidenceRefs: ['ev:2'],
            };
          },
        },
        now,
        timeoutMs: 3_000,
        observerTimeoutMs: 1_000,
      });
      for (const toolInput of [
        {
          id: 'report.normalize', executable: process.execPath, fixedArgs: [CLI_FIXTURE, finalPath, statePath, 'normalize'],
          argumentOrder: [], argumentSchema: {}, supportedActionKinds: ['cli.invoke'], riskTier: 'sensitive',
          sideEffect: true, verifiable: true, allowedSurfaces: [SURFACE], approvalScopeDigest: null,
          allowSensitiveArguments: false, maxArgumentBytes: 4_096, provenance: ['bench:report-cli-hybrid-windows'],
        },
        {
          id: 'report.finalize', executable: process.execPath, fixedArgs: [CLI_FIXTURE, finalPath, statePath, 'set-status', 'FINAL'],
          argumentOrder: [], argumentSchema: {},
          supportedActionKinds: ['cli.invoke'], riskTier: 'sensitive', sideEffect: true, verifiable: true,
          allowedSurfaces: [SURFACE], approvalScopeDigest: null, allowSensitiveArguments: false,
          maxArgumentBytes: 4_096, provenance: ['bench:report-cli-hybrid-windows'],
        },
      ]) {
        const registered = cliAdapter.registerTool(toolInput);
        if (!registered.ok) throw new Error(`report CLI tool registration failed: ${registered.reason}`);
      }
    }
    const deps = {
      targetWindowId: session.target.window_id,
      pilotId: sessionId,
      lifecycleRunId: lifecycleId,
      evidenceSurface: () => SURFACE,
      now,
      lastSnapshotRef: { current: null },
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      cliTaskEvidenceTimeoutMs: 1_000,
      finalStateObserverTimeoutMs: 10_000,
      client: recordingClient,
      policy,
      onStep: step => {
        fullTrajectory.push(step);
        if (step.action.kind === 'macro' || step.action.kind === 'escalate') {
          debug({ event: 'step', caseId, arm, kind: step.action.kind, outcome: step.outcome, note: step.note, physicalDispatches: step.physicalDispatches ?? 0, reloadObserved, reloadDialogObserved });
        }
      },
    };
    if (cliAdapter !== null) {
      const { CliExecutionGateway } = await import('../dist/autonomy/cliExecution.js');
      const gateway = new CliExecutionGateway({ adapter: cliAdapter, now });
      deps.cliExecution = {
        describe: () => gateway.describe(),
        resolve: input => gateway.resolve(input),
        invoke: async (request, hooks) => {
          cliObservations.push(request.observationDigest ?? null);
          return gateway.invoke(request, hooks);
        },
        snapshot: () => gateway.snapshot(),
      };
      deps.cliTaskEvidence = {
        async observe(request) {
          if (request.outcomeStatus !== 'verified') return null;
          const [truth, read] = await Promise.all([Promise.resolve(fileTruth(finalPath)), readNotepadText(session.target.window_id)]);
          const visibleMatches = read?.status === 'ok' && normalizeDocument(read.text) === normalizeDocument(expectedText);
          return visibleMatches && truth?.fileSha256 === reportCliHybridFileTruth(expectedText).fileSha256
            ? { criteriaEvidence: [{ index: 2, status: 'met' }], evidenceRefs: ['ev:3'] }
            : null;
        },
      };
    }
    const goal = definition.goal;
    const criteria = definition.criteria;
    deps.spec = { goal, successCriteria: criteria, maxSteps: 12, timeBudgetSec: 180 };
    deps.criteriaRecheck = async () => {
      const observed = await waitForNotepadTruth(session.target.window_id, finalPath, expectedText, 2_000);
      return observed?.read?.status === 'ok' ? observed.read.text : null;
    };
    deps.finalStateObserver = async request => {
      if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(criteria)) {
        return { status: 'error', evidence: 'unbound report CLI goal' };
      }
      const observed = await waitForNotepadFinalTruth(system, session.target.window_id, finalPath, expectedText, 5_000);
      const { read, truth, identity, textMatches, fileMatches, titleClean } = observed;
      finalStateObservation = { read, truth, identity, textMatches, fileMatches, titleClean };
      debug({ event: 'final-state', caseId, arm, textMatches, fileMatches, titleClean, identity, readStatus: read?.status, truth });
      return {
        status: textMatches && fileMatches && titleClean ? 'pass' : 'fail',
        evidence: 'independent Notepad UIA text and persistent file bytes must agree',
        checkpoints: [
          { index: 0, kind: 'notepad.uia-text', status: textMatches ? 'pass' : 'fail', evidence: textMatches ? 'exact' : 'mismatch' },
          { index: 1, kind: 'report.file-sha256', status: fileMatches ? 'pass' : 'fail', evidence: fileMatches ? 'exact' : 'mismatch' },
          { index: 2, kind: 'notepad.title-clean', status: titleClean ? 'pass' : 'fail', evidence: titleClean ? 'clean' : 'dirty-or-unbound' },
        ],
        partialScore: { passed: [textMatches, fileMatches, titleClean].filter(Boolean).length, total: 3, score: [textMatches, fileMatches, titleClean].filter(Boolean).length / 3 },
      };
    };
    const { StaleDispatchError } = await import('../dist/system.js');
    originalClick = system.clickMouse.bind(system);
    originalHotkey = system.pressHotkey.bind(system);
    originalType = system.typeText.bind(system);
    system.clickMouse = async (...args) => { physicalCalls.push({ kind: 'click', args: args.slice(0, 4) }); return originalClick(...args); };
    let reloadDialogObserved = false;
    system.pressHotkey = async (...args) => {
      const keys = [...args[0]];
      physicalCalls.push({ kind: 'hotkey', keys });
      const result = await originalHotkey(...args);
      if (keys.length === 2 && keys.includes('ctrl') && keys.includes('o')) {
        const deadline = Date.now() + 2_000;
        do {
          await sleep(100);
          const identity = await system.getForegroundWindowIdentity();
          reloadDialogObserved = typeof identity?.windowId === 'string' && identity.windowId !== session.target.window_id;
          if (reloadDialogObserved) break;
        } while (Date.now() < deadline);
        if (!reloadDialogObserved) throw new StaleDispatchError('host-owned reload did not open a separate Notepad Open dialog');
        await sleep(500);
      }
      if (keys.length === 1 && keys[0] === 'enter' && reloadDialogObserved) {
        const deadline = Date.now() + 3_000;
        do {
          const read = await readNotepadText(session.target.window_id);
          reloadObserved = read?.status === 'ok' && normalizeDocument(read.text) === normalizeDocument(expectedText);
          if (reloadObserved) break;
          await sleep(50);
        } while (Date.now() < deadline);
        reloadDialogObserved = false;
        if (!reloadObserved) throw new StaleDispatchError('host-owned reload did not refresh the Notepad UIA text from disk');
      }
      return result;
    };
    system.typeText = async (...args) => {
      physicalCalls.push({ kind: 'type', textDigest: sha256(String(args[0] ?? '')), clearFirst: args[1] === true });
      const result = await originalType(...args);
      if (reloadDialogObserved && String(args[0] ?? '') === finalPath) await sleep(300);
      return result;
    };
    const config = {
      autonomyEnabled: true,
      autonomyCliExecution: cliAdapter !== null,
      autonomyMaxSteps: 12,
      autonomyTimeBudgetSec: 180,
      autonomyAllowTiers: 'benign,sensitive',
      autonomyVlmWhenUncertain: false,
      autonomyForbiddenKeywords: '',
      autonomyTracePath: join(temp, 'trace.jsonl'),
      enableOcr: true,
      ocrLang: 'eng',
      autonomyUiaPerception: true,
      vlmLocalGroundingSufficiency: true,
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
      enableInteractivityProbe: false,
      enableSelfModel: false,
      enableProphecy: false,
      enableEpistemicGate: false,
      kernelEvolutionEnabled: false,
      vlmApiKey: '',
      localVisionApi: '',
      finalStateChecksPath: '',
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      gridDivisions: 0,
      compressWidth: 1280,
      jpegQuality: 92,
    };
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const { kernelRegistry } = await import('../dist/kernel/registry.js');
    kernelRegistry.register({ key: 'grounding.localGroundingSufficiency', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'report CLI smoke: exact-window UIA may skip only when local grounding sufficiency is complete' });
    const tools = buildAllTools(config, deps);
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    if (!autonomousRun) throw new Error('production autonomous_run tool is missing');
    const output = JSON.parse(String(await autonomousRun.execute({ goal, success_criteria: criteria, max_steps: 12, time_budget_sec: 180 }, undefined)));
    system.clickMouse = originalClick; originalClick = null;
    system.pressHotkey = originalHotkey; originalHotkey = null;
    system.typeText = originalType; originalType = null;
    const pilotRecords = pilotStoreFor(config).list().filter(record => record.goal.goal === goal);
    const outputToken = output?.resume_token ?? output?.state_anchor?.resume_token;
    const pilot = (typeof outputToken === 'string'
      ? pilotRecords.find(record => record.token === outputToken)
      : pilotRecords.at(-1)) ?? null;
    if (transport !== null) await transport.close();
    const cliChildExited = await tracker.waitForExit();
    const finalTruth = fileTruth(finalPath);
    const finalRead = await readNotepadText(session.target.window_id);
    const finalIdentity = await system.getForegroundWindowIdentity();
    const actions = fullTrajectory.map(step => {
      const action = step.action;
      return {
        kind: action.kind,
        choiceId: actionChoiceId(action, reloadSkill.id, typeSkill.id),
        outcome: step.outcome,
        effect: actionEffect(action, reloadSkill.id, typeSkill.id),
        toolId: action.kind === 'cli_invoke' ? action.payload?.toolId ?? null : null,
        textDigest: action.kind === 'type' && typeof action.payload?.text === 'string' ? sha256(action.payload.text) : null,
        keys: action.kind === 'hotkey' && Array.isArray(action.payload?.keys) ? [...action.payload.keys] : null,
        physicalDispatches: step.physicalDispatches ?? 0,
        macroDigest: action.kind === 'macro'
          ? action.payload?.skillId === reloadSkill.id ? reloadMacroDigest : typeMacroDigest
          : null,
      };
    });
    const cliActions = actions.filter(action => action.kind === 'cli_invoke');
    const guiActions = actions.filter(action => action.kind === 'type' || action.kind === 'hotkey' || action.kind === 'macro');
    const cliCalls = cliActions.map((action, index) => {
      const evidence = fullTrajectory.filter(step => step.action.kind === 'cli_invoke')[index]?.cliEvidence;
      return {
        toolId: action.toolId,
        status: evidence?.status ?? 'error',
        dispatched: evidence?.dispatched ?? false,
        argumentCorrect: false,
        reasonCodes: evidence?.reasonCodes ?? [],
        observationDigest: cliObservations[index] ?? null,
        invocationId: evidence?.invocationId ?? null,
      };
    });
    for (let index = 0; index < cliCalls.length; index += 1) cliCalls[index].argumentCorrect = reportCliHybridExpectedArgumentCorrect(caseId, actions, cliCalls, index);
    const guiCalls = guiActions.map(action => ({ choiceId: action.choiceId, outcome: action.outcome, physicalDispatches: action.physicalDispatches }));
    const requests = recordingClient.requests.map(({ caseId: _caseId, run: _run, arm: _arm, method: _method, imageDigests: _imageDigests, ...request }) => request);
    const phase = pilot?.phase ?? output?.phase ?? 'acting';
    const achieved = phase === 'achieved';
    const textMatches = finalRead?.status === 'ok' && normalizeDocument(finalRead.text) === normalizeDocument(expectedText);
    const fileMatches = finalTruth?.fileSha256 === reportCliHybridFileTruth(expectedText).fileSha256;
    const titleClean = finalIdentity?.windowId === session.target.window_id && typeof finalIdentity.title === 'string' && !finalIdentity.title.startsWith('*');
    row = {
      caseId, run, arm, model, promptVersion: PROMPT_VERSION, catalogSha256,
      steps: pilot?.steps ?? actions.length,
      phase,
      achieved,
      finalStateStatus: achieved && textMatches && fileMatches && titleClean ? 'pass' : finalStateObservation ? 'fail' : 'unavailable',
      actions, cliCalls, guiCalls,
      modelRequests: requests.length,
      canonicalRequests: requests.filter(request => !request.cacheHit).length,
      cacheHits: requests.filter(request => request.cacheHit).length,
      promptTokens: requests.reduce((sum, request) => sum + request.promptTokens, 0),
      completionTokens: requests.reduce((sum, request) => sum + request.completionTokens, 0),
      latencyMs: requests.reduce((sum, request) => sum + request.latencyMs, 0),
      requests,
      fixture: { before: reportCliHybridFileTruth(definition.initialText), after: reportCliHybridFileTruth(finalTruth ? readFileSync(finalPath, 'utf8') : ''), stateDigest: digest(reportCliHybridFileTruth(finalTruth ? readFileSync(finalPath, 'utf8') : '')) },
      uiaChecks: { textMatches, titleClean },
      staleBuffer: { hostMutated: definition.hostMutation !== null, staleBeforeReload, reloadObserved },
      cleanup: { notepadExited: false, cliChildExited, backendStopped: true, residualNotepadProcesses: 0, fetchRestored: true, tempRemoved: false },
      secretSafe: true,
      networkRequests: 0,
    };
    if (!REPORT_CLI_HYBRID_SECRET_MARKERS.every(marker => !JSON.stringify(row).includes(marker))) throw new Error('report CLI hybrid evidence contains a secret marker');
    return row;
  } finally {
    if (originalClick !== null) system.clickMouse = originalClick;
    if (originalHotkey !== null) system.pressHotkey = originalHotkey;
    if (originalType !== null) system.typeText = originalType;
    if (transport !== null) await transport.close();
    if (tracker !== null) await tracker.waitForExit();
    const cleanup = session ? await terminateNotepadSession(session) : null;
    if (session?.target) {
      const remaining = await listNotepadProcesses();
      if (row !== null) {
        row.cleanup.notepadExited = cleanup?.targetPidExited === true || remaining.every(item => item.pid !== session.target.process_id);
        row.cleanup.residualNotepadProcesses = remaining.length;
      }
    }
    rmSync(temp, { recursive: true, force: true });
    if (row !== null) row.cleanup.tempRemoved = true;
  }
}

function loadEvidence(outDir) {
  const target = resolve(outDir);
  const payload = readJson(join(target, 'runs.json'));
  if (!payload || !Array.isArray(payload.rows)) throw new Error('Notepad report CLI smoke runs.json is missing rows');
  return { target, payload, rows: payload.rows };
}

async function offline(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateReportCliHybridRows(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  const report = assessReportCliHybridSmoke(rows, payload.runs);
  const evidenceDigest = reportCliHybridEvidenceDigest(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  const replayDigest = reportCliHybridReplayDigest(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest) throw new Error('Notepad report CLI smoke evidence digest mismatch');
  const result = { ...report, requestCount: 0, evidenceDigest, replayDigest };
  writeJson(join(target, 'offline-check.json'), result);
  return result;
}

async function replay(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateReportCliHybridRows(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  const replayPayload = readJson(join(target, 'replay.json'));
  if (!replayPayload || !Array.isArray(replayPayload.records)) throw new Error('Notepad report CLI smoke replay.json is missing records');
  validateReportCliHybridReplay(replayPayload.records, rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  const report = assessReportCliHybridSmoke(rows, payload.runs);
  const evidenceDigest = reportCliHybridEvidenceDigest(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  const replayDigest = reportCliHybridReplayDigest(rows, REPORT_CLI_HYBRID_CASES, payload.runs);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest || replayPayload.digest !== replayDigest) {
    throw new Error('Notepad report CLI smoke evidence or replay digest mismatch');
  }
  const result = { ...report, requestCount: 0, replayMatches: true, evidenceDigest, replayDigest };
  writeJson(join(target, 'summary-replay.json'), result);
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  if (args.offlineOnly) { console.log(JSON.stringify(await offline(args.outDir))); return; }
  if (args.replayOnly) { console.log(JSON.stringify(await replay(args.outDir))); return; }
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
  if (!existsSync(PYTHON) || !existsSync(OBSERVER) || !existsSync(CLI_FIXTURE)) throw new Error('report CLI smoke dependencies are missing');
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-report-cli-hybrid-probe-'));
  const keyPath = join(tempRoot, 'physical.key');
  const mmapDir = join(tempRoot, 'shots');
  mkdirSync(mmapDir, { recursive: true });
  process.env.DSH_PYTHON = PYTHON;
  process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
  process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
  process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  const originalFetch = globalThis.fetch;
  const remoteFetchAttempts = [];
  const rows = [];
  const recordings = [];
  const secrets = [];
  let requestCount = 0;
  let backend = null;
  let system = null;
  let report = null;
  const cleanup = { backendStopped: false, fetchRestored: false, tempRemoved: false };
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === '[::1]';
    const canonicalVlm = url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH;
    if (!loopback && !canonicalVlm) {
      remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
      throw new Error(`probe forbids non-allowlisted fetch: ${raw}`);
    }
    return originalFetch(input, init);
  };
  try {
    backend = await import('../dist/physicalBackend.js');
    ({ system } = await import('../dist/system.js'));
    const { Config } = await import('../dist/config.js');
    await system.configure(Config({
      dryRun: false, typeFocusGuard: false, clickFocusGuard: false, enableJournal: false,
      enableUIMemory: false, enableOcr: false, enableInteractivityProbe: false,
      enableRiskGate: false, enableApprovalGate: false, enableNotarizationLock: false,
      notarySemanticHandshake: false, verifyActions: true, kernelEvolutionEnabled: false,
      vlmApiKey: '', localVisionApi: '', finalStateChecksPath: '',
    }));
    const { GlmClient } = await import('../dist/vlm/glmClient.js');
    const { ConnectionStore } = await import('../dist/vlm/connection.js');
    const connection = new ConnectionStore().load();
    if (!connection?.apiKey) throw new Error('no saved VLM API key');
    secrets.push(connection.apiKey);
    const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
    const realClient = new GlmClient({ apiKey: connection.apiKey, baseUrl: endpoint.toString(), model: args.model, fetchImpl: globalThis.fetch });
    const cache = new Map();
    const { listWindowsTool } = await import('../dist/tools/listWindows.js');
    const { switchWindowTool } = await import('../dist/tools/switchWindow.js');
    for (let run = 1; run <= args.runs; run += 1) {
      for (const caseId of REPORT_CLI_HYBRID_CASES) {
        for (const arm of REPORT_CLI_HYBRID_ARMS) {
          rows.push(await runRow({
            run, caseId, arm, model: args.model, realClient, cache, recordings,
            onNetwork: () => { requestCount += 1; }, system, backend, listWindowsTool, switchWindowTool,
            timeoutMs: args.timeoutMs, secrets,
          }));
        }
      }
    }
  } catch (error) {
    report = {
      status: 'FAIL', model: args.model, rows: rows.length, requestCount, remoteFetchAttempts,
      error: safeError(error, secrets), cleanup,
      promotionReady: false, comparativeBestInWorldEvidence: false, topLevelGoalComplete: false,
      authority: 'real-windows-notepad-report-cli-smoke-only',
    };
    process.exitCode = 1;
  } finally {
    globalThis.fetch = originalFetch;
    cleanup.fetchRestored = true;
    try { await backend?.stopBackend(); cleanup.backendStopped = true; } catch { /* best effort */ }
    rmSync(tempRoot, { recursive: true, force: true });
    cleanup.tempRemoved = true;
    for (const row of rows) {
      row.cleanup.backendStopped = cleanup.backendStopped;
      row.cleanup.fetchRestored = cleanup.fetchRestored;
    }
  }
  if (report === null) {
    const payload = { model: args.model, runs: args.runs, rows };
    writeJson(join(args.outDir, 'runs-raw.json'), payload);
    try {
      validateReportCliHybridRows(rows, REPORT_CLI_HYBRID_CASES, args.runs);
      const preliminary = assessReportCliHybridSmoke(rows, args.runs);
      const replayPayload = { digest: reportCliHybridReplayDigest(rows, REPORT_CLI_HYBRID_CASES, args.runs), records: reportCliHybridReplayRecords(rows, REPORT_CLI_HYBRID_CASES, args.runs) };
      report = preliminary;
      report.requestCount = requestCount;
      report.recordedRequestCount = recordings.filter(record => !record.cacheHit).length;
      report.remoteFetchAttempts = remoteFetchAttempts;
      report.totalUsage = recordings.reduce((acc, record) => ({
        promptTokens: acc.promptTokens + (Number(record.promptTokens) || 0),
        completionTokens: acc.completionTokens + (Number(record.completionTokens) || 0),
      }), { promptTokens: 0, completionTokens: 0 });
      report.cleanup = cleanup;
      report.evidenceDigest = reportCliHybridEvidenceDigest(rows, REPORT_CLI_HYBRID_CASES, args.runs);
      report.replayDigest = reportCliHybridReplayDigest(rows, REPORT_CLI_HYBRID_CASES, args.runs);
      report.replayMatches = true;
      if (remoteFetchAttempts.length > 0 || requestCount !== report.recordedRequestCount) report.status = 'FAIL';
      writeJson(join(args.outDir, 'runs.json'), { ...payload, evidenceDigest: report.evidenceDigest, replayDigest: report.replayDigest });
      writeJson(join(args.outDir, 'model-replies.json'), { model: args.model, recordings });
      writeJson(join(args.outDir, 'replay.json'), replayPayload);
      writeJson(join(args.outDir, 'offline-check.json'), report);
    } catch (error) {
      report = {
        status: 'FAIL', model: args.model, rows: rows.length, requestCount, remoteFetchAttempts,
        error: safeError(error, secrets), cleanup,
        promotionReady: false, comparativeBestInWorldEvidence: false, topLevelGoalComplete: false,
        authority: 'real-windows-notepad-report-cli-smoke-only',
      };
      process.exitCode = 1;
    }
  }
  writeJson(join(args.outDir, 'summary.json'), report);
  console.log(JSON.stringify(report));
  if (report.status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exit(1);
  });
}


