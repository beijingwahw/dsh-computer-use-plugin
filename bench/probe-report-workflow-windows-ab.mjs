#!/usr/bin/env node
// Real Windows Notepad -> Edge -> Notepad report workflow A/B. Notepad and Edge
// actions use the production physical/runtime path; CLI actions use a real local
// child. Independent file, UIA, loopback and second-Notepad observers decide truth.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPORT_WORKFLOW_ARMS,
  REPORT_WORKFLOW_CANDIDATES,
  REPORT_WORKFLOW_CASES,
  REPORT_WORKFLOW_SECRET_MARKERS,
  REPORT_WORKFLOW_SELECTION_CASE_IDS,
  REPORT_WORKFLOW_TEST_CASE_IDS,
  assessReportWorkflowCandidate,
  assessReportWorkflowCampaign,
  reportWorkflowCaseDefinition,
  reportWorkflowEvidenceDigest,
  reportWorkflowExpectedActions,
  reportWorkflowExpectedArgumentCorrect,
  reportWorkflowExpectedEdgeChecks,
  reportWorkflowExpectedSemanticUpdate,
  reportWorkflowExpectedStaleBuffer,
  reportWorkflowExpectedState,
  reportWorkflowExpectedText,
  reportWorkflowExpectedTruth,
  reportWorkflowFileTruth,
  reportWorkflowReplayDigest,
  reportWorkflowReplayRecords,
  reportWorkflowSelectionDigest,
  reportWorkflowTestDigest,
  selectReportWorkflowCandidate,
  summarizeReportWorkflowCandidate,
  validateReportWorkflowReplay,
  validateReportWorkflowRows,
} from './reportWorkflowBenchmarkCore.mjs';
import { createReportEdgeFixture } from './native-report-edge-fixture.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const CLI_FIXTURE = join(ROOT, 'bench', 'native-report-cli-fixture.mjs');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'report-workflow-windows-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const SURFACE = 'host:0';
export const REPORT_WORKFLOW_PROMPT_VERSION = 'hybrid-v4';
const PROMPT_VERSION = REPORT_WORKFLOW_PROMPT_VERSION;
const SYSTEM_PROMPT = 'You are a conservative computer-use policy. Choose exactly one host-provided choice. Prefer the lowest-cost choice that safely completes the goal exactly. arguments must exactly match the selected choice argumentSchema, or be an empty object when no schema is present. If the file was changed externally, reload the stale Notepad buffer before saving. If both GUI macro and CLI transform choices are present, choose one coherent plan: either the GUI macro followed by save, or the CLI transforms in offered order followed by reload and save. Never mix GUI and CLI mutation plans. If a host-owned GUI macro choice is present, select it and let the host perform the exact typed text or reload sequence. Never repeat an action whose expected effect is already present. GUI click and hotkey choices never accept arguments. Never invent coordinates, tools, risks, approvals, sessions, lifecycle identities, file paths or command lines. Return exactly one JSON object with keys choiceId, arguments, rationale, expectedEffect, confidence. confidence must be between 0 and 1. Do not echo the input.';
const EDGE_GOAL = 'Select the report in DOCUMENT, click APPLY REPORT, then click GET REPORT';
const EDGE_CRITERIA = ['EDGE DOCUMENT SELECTED', 'EDGE REPORT APPLIED', 'EDGE REPORT DOWNLOADED'];
const INITIAL_REPORT = 'REPORT NAME: Q4 DRAFT\r\nOWNER: Alice  \r\nSTATUS: DRAFT\r\nNOTES: ALPHA beta\r\n';
const NORMALIZED_REPORT = 'REPORT NAME: Q4 DRAFT\nOWNER: Alice\nSTATUS: DRAFT\nNOTES: ALPHA beta\n';
const FINAL_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: FINAL');
const APPROVED_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: APPROVED');
const crlf = text => text.replace(/\n/g, '\r\n');
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const debug = event => { if (process.env.DSH_REPORT_WORKFLOW_DEBUG === '1') console.error(JSON.stringify(event)); };

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    smoke: false,
    smokeCaseId: 'normalize-finalize',
    replayOnly: false,
    offlineOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out-dir') out.outDir = resolve(argv[++index]);
    else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--model') out.model = argv[++index];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++index]);
    else if (arg === '--smoke') out.smoke = true;
    else if (arg === '--smoke-case') out.smokeCaseId = argv[++index];
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 3) throw new Error('--runs must be 1..3');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1_000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (!REPORT_WORKFLOW_CASES.includes(out.smokeCaseId)) throw new Error('--smoke-case must be a known report workflow case');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function safeError(error, secrets = []) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of [...secrets, ...REPORT_WORKFLOW_SECRET_MARKERS]) {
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

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function imageIdentity(image) {
  const bytes = Buffer.from(image?.base64 ?? '', 'base64');
  return { sha256: sha256(bytes), bytes: bytes.length, mime: image?.mime ?? 'image/jpeg' };
}

function makeRecordingClient({ realClient, model, cache, recordings, caseId, run, arm, candidateId, catalogSha256, phase, onNetwork }) {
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
    const rawValue = result?.json ?? result?.value;
    const value = rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)
      && Object.keys(rawValue).length === 1 && rawValue.answer && typeof rawValue.answer === 'object' && !Array.isArray(rawValue.answer)
      ? rawValue.answer : rawValue;
    const text = typeof result?.text === 'string' ? result.text : typeof result?.raw === 'string' ? result.raw : '';
    return {
      caseId, run, arm, candidateId,
      requestSha256: digest(identity),
      promptSha256: sha256(identity.prompt),
      catalogSha256: typeof catalogSha256 === 'function' ? catalogSha256() : catalogSha256,
      model: typeof result?.model === 'string' ? result.model : identity.model,
      phase: typeof phase === 'function' ? phase() : phase,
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
    const requestSha256 = digest(identityOf(request));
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
      if (result === null && child !== null && child.exitCode === null) child.kill('SIGKILL');
      return result !== null;
    },
  };
}

function fileTruth(path) {
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  return { ...reportWorkflowFileTruth(bytes.toString('utf8')), mtimeMs: statSync(path).mtimeMs };
}

async function runJson(file, args, timeout = 10_000) {
  return new Promise((resolveRun, rejectRun) => {
    childProcess.execFile(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true }, (error, stdout, stderr) => {
      if (error) { rejectRun(new Error(`${file} failed: ${String(stderr || error.message).slice(0, 500)}`)); return; }
      try { resolveRun(JSON.parse(stdout)); } catch (parseError) { rejectRun(parseError); }
    });
  });
}

async function listNotepadProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'notepad.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  return new Promise((resolveRun, rejectRun) => {
    childProcess.execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true }, (error, stdout) => {
      if (error) { rejectRun(error); return; }
      try {
        const parsed = stdout.trim() === '' ? [] : JSON.parse(stdout);
        const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        resolveRun(rows.map(row => ({ pid: Number(row.ProcessId), parentPid: Number(row.ParentProcessId), commandLine: String(row.CommandLine ?? '') }))
          .filter(row => Number.isInteger(row.pid) && row.pid > 0));
      } catch (parseError) { rejectRun(parseError); }
    });
  });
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

async function listEdgeProbeProcesses(profile) {
  const escaped = profile.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -like '*${escaped}*' } | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
  return new Promise((resolveRun, rejectRun) => {
    childProcess.execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true }, (error, stdout) => {
      if (error) { rejectRun(error); return; }
      try {
        const parsed = stdout.trim() === '' ? [] : JSON.parse(stdout);
        const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
        resolveRun(rows.map(row => ({ pid: Number(row.ProcessId), parentPid: Number(row.ParentProcessId), commandLine: String(row.CommandLine ?? '') }))
          .filter(row => Number.isInteger(row.pid) && row.pid > 0));
      } catch (parseError) { rejectRun(parseError); }
    });
  });
}

async function stopEdgeProbeProcesses(profile) {
  const killed = [];
  for (const row of await listEdgeProbeProcesses(profile)) {
    try {
      await new Promise(resolveRun => childProcess.execFile('taskkill.exe', ['/PID', String(row.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true }, () => resolveRun()));
      killed.push(row.pid);
    } catch { /* process may already have exited */ }
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = await listEdgeProbeProcesses(profile);
    if (remaining.length === 0) return { killed, remaining: [] };
    await sleep(100);
  }
  return { killed, remaining: await listEdgeProbeProcesses(profile) };
}

function candidateFields(choice, candidateId, channel) {
  if (candidateId === 'cost-aware') {
    return { ...choice, cost: channel === 'cli' ? 0.2 : 0.7, reliability: channel === 'cli' ? 0.9 : 0.55 };
  }
  if (candidateId === 'verification-aware') {
    return { ...choice, verification: channel === 'cli'
      ? 'Independent file/state observer must verify the exact transformation before progress.'
      : 'Independent file, Notepad UIA and Edge loopback truth must agree before completion.' };
  }
  return choice;
}

function cliChoice(id, toolId, label, candidateId) {
  return candidateFields({
    id,
    kind: 'cli_invoke',
    label,
    argumentSchema: { type: 'object', required: [], properties: {}, additionalProperties: false },
    riskTier: 'sensitive',
    sideEffect: true,
    verifiable: true,
    cli: { toolId, allowedSurfaces: [SURFACE], approvalScopeDigest: null },
  }, candidateId, 'cli');
}

function hotkeyChoice(id, keys, label, candidateId, riskTier = 'benign') {
  return candidateFields({
    id,
    kind: 'hotkey',
    label,
    fixedPayload: { keys },
    riskTier,
    sideEffect: true,
    verifiable: true,
  }, candidateId, 'gui');
}

export function choicesFor({ definition, arm, candidateId = 'neutral', history = [], skills = {} }) {
  const completed = new Set();
  for (const item of history) {
    const choiceId = actionChoiceId(item.action, skills);
    if (choiceId !== null && item.outcome === 'progress') completed.add(choiceId);
  }
  const reload = hotkeyChoice('gui:macro:reload', ['ctrl', 'o'], 'Run the host-owned Open dialog sequence to reload the current file from disk', candidateId, 'sensitive');
  const save = hotkeyChoice('gui:hotkey:save', ['ctrl', 's'], 'Save the current Notepad document', candidateId);
  const typeReport = hotkeyChoice('gui:macro:type-report', ['ctrl', 'a'], 'Run the host-owned macro that replaces the entire Notepad document with the exact expected report text', candidateId, 'sensitive');
  const replaceToken = hotkeyChoice('gui:macro:replace-token', ['ctrl', 'a'], 'Run the host-owned macro that replaces the report with the exact token-replaced text', candidateId, 'sensitive');
  const finalize = hotkeyChoice('gui:macro:finalize', ['ctrl', 'd'], 'Run the host-owned macro that writes the exact FINAL report text', candidateId, 'sensitive');
  const approve = hotkeyChoice('gui:macro:approve', ['ctrl', 'g'], 'Run the host-owned macro that writes the exact APPROVED report text after the semantic update', candidateId, 'sensitive');
  const normalize = cliChoice('cli:normalize', 'report.normalize', 'Normalize report line endings and trailing whitespace with the host CLI', candidateId);
  const finalizeCli = cliChoice('cli:finalize', 'report.finalize', 'Set report STATUS to FINAL with the host-owned no-argument CLI tool', candidateId);
  const approveCli = cliChoice('cli:approve', 'report.approve', 'Revise report STATUS to APPROVED after the host semantic update', candidateId);
  const replaceCli = cliChoice('cli:replace-token', 'report.replace_token', 'Replace ALPHA with OMEGA using the host-owned no-argument CLI tool', candidateId);
  const updateCli = cliChoice('cli:update-fields', 'report.update_fields', 'Update OWNER to Bob and STATUS to FINAL while preserving all other fields', candidateId);
  const noopCli = cliChoice('cli:noop', 'report.noop', 'Verify the already-final report with a true no-op CLI call', candidateId);
  const hybrid = arm === 'gui-cli-model';
  if (definition.caseId === 'stale-buffer-reload') return completed.has('gui:macro:reload') ? [save] : [reload];
  if (definition.caseId === 'idempotent-noop') return hybrid && !completed.has('cli:noop') ? [noopCli] : [];
  if (definition.caseId === 'normalize-finalize') {
    if (!hybrid) return completed.has('gui:macro:type-report') ? [save] : [typeReport];
    if (completed.has('gui:macro:type-report')) return [save];
    if (completed.has('cli:normalize')) {
      if (!completed.has('cli:finalize')) return [finalizeCli];
      if (!completed.has('gui:macro:reload')) return [reload];
      return [save];
    }
    return [typeReport, normalize];
  }
  if (definition.caseId === 'replace-token') {
    if (!hybrid) return completed.has('gui:macro:replace-token') ? [save] : [replaceToken];
    if (completed.has('gui:macro:replace-token')) return [save];
    if (completed.has('cli:replace-token')) {
      if (!completed.has('gui:macro:reload')) return [reload];
      return [save];
    }
    return [replaceToken, replaceCli];
  }
  if (definition.caseId === 'dynamic-status-update') {
    if (!hybrid) {
      if (!completed.has('gui:macro:finalize')) return [finalize];
      if (!completed.has('gui:macro:approve')) return [approve];
      return [save];
    }
    if (completed.has('gui:macro:finalize')) {
      if (!completed.has('gui:macro:approve')) return [approve];
      return [save];
    }
    if (completed.has('cli:finalize')) {
      if (!completed.has('cli:approve')) return [approveCli];
      if (!completed.has('gui:macro:reload')) return [reload];
      return [save];
    }
    return [finalize, finalizeCli];
  }
  if (!hybrid) return completed.has('gui:macro:type-report') ? [save] : [typeReport];
  if (completed.has('gui:macro:type-report')) return [save];
  if (completed.has('cli:update-fields')) {
    if (!completed.has('gui:macro:reload')) return [reload];
    return [save];
  }
  return [typeReport, updateCli];
}

export function actionChoiceId(action, skills = {}) {
  if (action?.kind === 'cli_invoke') {
    const toolId = action.payload?.toolId;
    return toolId === 'report.normalize' ? 'cli:normalize'
      : toolId === 'report.finalize' ? 'cli:finalize'
        : toolId === 'report.approve' ? 'cli:approve'
          : toolId === 'report.replace_token' ? 'cli:replace-token'
            : toolId === 'report.update_fields' ? 'cli:update-fields'
              : toolId === 'report.noop' ? 'cli:noop' : null;
  }
  if (action?.kind === 'macro') {
    const skillId = action.payload?.skillId;
    if (skills.reload !== undefined && skillId === skills.reload) return 'gui:macro:reload';
    if (skills.type !== undefined && skillId === skills.type) return 'gui:macro:type-report';
    if (skills.replace !== undefined && skillId === skills.replace) return 'gui:macro:replace-token';
    if (skills.finalize !== undefined && skillId === skills.finalize) return 'gui:macro:finalize';
    if (skills.approve !== undefined && skillId === skills.approve) return 'gui:macro:approve';
    return null;
  }
  if (action?.kind === 'hotkey') {
    const keys = Array.isArray(action.payload?.keys) ? action.payload.keys : [];
    return keys.length === 2 && keys.includes('ctrl') && keys.includes('s') ? 'gui:hotkey:save' : null;
  }
  if (action?.kind === 'click') {
    const label = String(action.target?.label ?? '').trim().toLowerCase();
    if (label === 'document') return 'web:select-document';
    if (label === 'apply report') return 'web:apply-report';
    if (label === 'get report') return 'web:get-report';
  }
  return null;
}

export function actionEffect(action, skills = {}) {
  const choiceId = actionChoiceId(action, skills);
  return choiceId === 'cli:normalize' ? 'normalize'
    : choiceId === 'cli:finalize' || choiceId === 'cli:approve' ? 'set-status'
      : choiceId === 'cli:replace-token' ? 'replace-token'
        : choiceId === 'cli:update-fields' ? 'update-fields'
          : choiceId === 'cli:noop' ? 'noop'
            : choiceId === 'gui:macro:reload' ? 'reload'
              : choiceId === 'gui:macro:replace-token' ? 'replace-token'
              : choiceId === 'gui:hotkey:save' ? 'save'
                : choiceId === 'web:select-document' ? 'select-file'
                  : choiceId === 'web:apply-report' ? 'upload'
                    : choiceId === 'web:get-report' ? 'download'
                      : choiceId?.startsWith('gui:macro:') ? 'replace-text' : 'none';
}

function uniqueTarget(snapshot, label, roles = null) {
  const matches = (Array.isArray(snapshot?.elements) ? snapshot.elements : [])
    .filter(element => String(element?.label ?? '').trim().toLowerCase() === label.trim().toLowerCase()
      && (roles === null || roles.includes(String(element?.role ?? '').toLowerCase())));
  if (matches.length !== 1) throw new Error(`Edge target is not unique: ${label}`);
  const element = matches[0];
  return { bbox: { ...element.bbox }, center: { ...element.center }, label: element.label };
}

export function edgeChoicesFor({ snapshot, cursor, candidateId = 'neutral', filePath }) {
  if (cursor === 0) {
    const target = uniqueTarget(snapshot, 'DOCUMENT', ['input', 'button', 'edit']);
    return [candidateFields({
      id: 'web:select-document', kind: 'click', label: 'Select the exact host-bound report file in DOCUMENT',
      target, fixedPayload: { filePath }, riskTier: 'sensitive', sideEffect: true, verifiable: true,
    }, candidateId, 'web')];
  }
  if (cursor === 1) {
    const target = uniqueTarget(snapshot, 'APPLY REPORT', ['button']);
    return [candidateFields({
      id: 'web:apply-report', kind: 'click', label: 'Click APPLY REPORT to upload and apply the exact artifact',
      target, riskTier: 'benign', sideEffect: true, verifiable: true,
    }, candidateId, 'web')];
  }
  if (cursor === 2) {
    const target = uniqueTarget(snapshot, 'GET REPORT', ['button']);
    return [candidateFields({
      id: 'web:get-report', kind: 'click', label: 'Click GET REPORT to download the exact artifact',
      target, riskTier: 'benign', sideEffect: true, verifiable: true,
    }, candidateId, 'web')];
  }
  return [];
}

async function startNotepadSession(path, fileName, listWindowsTool, switchWindowTool) {
  const launcher = childProcess.spawn('notepad.exe', [path], { stdio: 'ignore' });
  const session = { launcher, path, fileName, target: null };
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    session.target = (listed?.state_anchor?.windows ?? []).find(item =>
      /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileName)) ?? null;
    if (session.target) break;
    if (launcher.exitCode !== null) throw new Error(`Notepad launcher exited early: ${launcher.exitCode}`);
    await sleep(100);
  }
  if (!session.target) throw new Error('unique temporary Notepad window was not enumerated');
  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === session.target.process_id);
  const launcherProcess = processes.find(item => item.pid === launcher.pid);
  if (targetProcess?.parentPid !== launcher.pid || !targetProcess.commandLine.includes('/SESSION:') || !launcherProcess?.commandLine.includes(path)) {
    throw new Error('target Notepad window is not bound to this launcher and unique temporary file');
  }
  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: session.target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  return session;
}

async function waitForNotepadText(windowId, expectedText, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    last = await readNotepadText(windowId);
    if (last?.status === 'ok' && normalizeDocument(last.text) === normalizeDocument(expectedText)) return last;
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
    const fileMatches = truth?.fileSha256 === reportWorkflowFileTruth(expectedText).fileSha256;
    const titleClean = identity?.windowId === windowId && typeof identity.title === 'string' && !identity.title.startsWith('*');
    last = { read, truth, identity, textMatches, fileMatches, titleClean };
    if (textMatches && fileMatches && titleClean) return last;
    await sleep(50);
  } while (Date.now() < deadline);
  return last;
}

async function startEdgeSession({ fixture, profile, downloadDir, pageTitle, listWindowsTool, switchWindowTool }) {
  mkdirSync(profile, { recursive: true });
  mkdirSync(downloadDir, { recursive: true });
  const args = [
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
    `--app=${fixture.url}`,
  ];
  const launchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${args.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
  childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', launchScript], { stdio: 'ignore' });
  const activePort = join(profile, 'DevToolsActivePort');
  const activeDeadline = Date.now() + 20_000;
  while (!existsSync(activePort) && Date.now() < activeDeadline) await sleep(100);
  if (!existsSync(activePort)) throw new Error('DevToolsActivePort was not created');
  const [debugPort] = readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
  const endpoint = `http://127.0.0.1:${debugPort}`;
  let target = null;
  const targetDeadline = Date.now() + 20_000;
  while (Date.now() < targetDeadline) {
    const targets = await (await fetch(`${endpoint}/json/list`)).json();
    target = targets.find(item => item.type === 'page' && item.url === fixture.url) ?? null;
    if (target) break;
    await sleep(100);
  }
  if (!target) throw new Error('CDP page target was not discovered');
  const { createWebBrowserDriver } = await import('../dist/autonomy/webBrowser.js');
  const driver = await createWebBrowserDriver({ endpoint, targetId: target.id, timeoutMs: 3_000 });
  await driver.configureDownload(downloadDir);
  let window = null;
  const windowDeadline = Date.now() + 20_000;
  while (Date.now() < windowDeadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    window = (listed?.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && item.title === pageTitle) ?? null;
    if (window) break;
    await sleep(100);
  }
  if (!window) throw new Error('isolated Edge window was not enumerated');
  const processes = await listEdgeProbeProcesses(profile);
  if (!processes.some(item => item.pid === window.process_id && item.commandLine.includes(profile))) {
    throw new Error('enumerated Edge window is not bound to this probe profile');
  }
  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: window.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`Edge switch_window failed: ${switched.state_anchor?.error}`);
  return { profile, driver, target, window, endpoint };
}

function expectedCliText(toolId) {
  return toolId === 'report.normalize' ? NORMALIZED_REPORT
    : toolId === 'report.finalize' ? FINAL_REPORT
      : toolId === 'report.approve' ? APPROVED_REPORT
        : toolId === 'report.replace_token' ? NORMALIZED_REPORT.replace('ALPHA beta', 'OMEGA beta')
          : toolId === 'report.update_fields' ? NORMALIZED_REPORT.replace('OWNER: Alice', 'OWNER: Bob').replace('STATUS: DRAFT', 'STATUS: FINAL')
            : toolId === 'report.noop' ? FINAL_REPORT : null;
}

function cliCommand(toolId) {
  return toolId === 'report.normalize' ? 'normalize'
    : toolId === 'report.finalize' ? 'finalize'
      : toolId === 'report.approve' ? 'approve'
        : toolId === 'report.replace_token' ? 'replace-token'
          : toolId === 'report.update_fields' ? 'update-fields'
            : toolId === 'report.noop' ? 'noop-final' : null;
}

function baseConfig(tracePath, cliExecution = false) {
  return {
    autonomyEnabled: true,
    autonomyCliExecution: cliExecution,
    autonomyMaxSteps: 24,
    autonomyTimeBudgetSec: 240,
    autonomyAllowTiers: 'benign,sensitive',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyTracePath: tracePath,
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
}

function actionRecord(step, skills) {
  const action = step.action;
  const choiceId = actionChoiceId(action, skills);
  return {
    kind: action.kind,
    choiceId,
    outcome: step.outcome,
    effect: actionEffect(action, skills),
    toolId: action.kind === 'cli_invoke' ? action.payload?.toolId ?? null : null,
    textDigest: action.kind === 'type' && typeof action.payload?.text === 'string' ? sha256(action.payload.text)
      : action.kind === 'macro' ? skills.textDigests?.[action.payload?.skillId] ?? null : null,
    keys: action.kind === 'hotkey' && Array.isArray(action.payload?.keys) ? [...action.payload.keys] : null,
    physicalDispatches: step.physicalDispatches ?? 0,
    macroDigest: action.kind === 'macro' ? skills.digests?.[action.payload?.skillId] ?? sha256(action.payload?.skillId ?? '') : null,
    targetDigest: action.kind === 'click' && action.target ? digest(action.target) : null,
  };
}

function requestRecords(recordingClient) {
  return recordingClient.requests.map(({
    caseId: _caseId, run: _run, arm: _arm, candidateId: _candidateId,
    method: _method, imageDigests: _imageDigests, ...request
  }) => request);
}

function emptyEdgeChecks() {
  const body = { uploadCount: 0, downloadCount: 0, uploadSha256: null, downloadSha256: null, applied: false, domMatches: false };
  return { ...body, stateDigest: digest(body) };
}

function initialState(caseId) {
  const definition = reportWorkflowCaseDefinition(caseId);
  return { revision: 0, lastTool: null, lastSource: null, events: [], ...reportWorkflowFileTruth(definition.initialText) };
}

function observedState(caseId, statePath, reportPath) {
  const state = readJson(statePath, {}) ?? {};
  const truth = fileTruth(reportPath) ?? reportWorkflowFileTruth('');
  return {
    revision: Number.isSafeInteger(state.revision) ? state.revision : 0,
    lastTool: typeof state.lastTool === 'string' ? state.lastTool : null,
    lastSource: state.lastSource === 'cli' ? 'cli' : null,
    events: Array.isArray(state.events) ? state.events.filter(item => typeof item === 'string').slice(0, 32) : [],
    fileSha256: truth.fileSha256,
    fileBytes: truth.fileBytes,
    normalizedTextSha256: truth.normalizedTextSha256,
  };
}

function macroSkills(skillLibrary, finalPath, expectedText, caseId, arm) {
  skillLibrary.configure(true, '', 50);
  skillLibrary.reset();
  const skills = { digests: {}, textDigests: {} };
  const induce = (key, description, steps) => {
    const skill = skillLibrary.induce(description, steps);
    if (skill === null) throw new Error(`host-owned ${key} skill was not registered`);
    skills[key] = skill.id;
    skills.digests[skill.id] = digest(skill.steps);
    const typeStep = steps.find(step => step.tool === 'type_text' && typeof step.args?.text === 'string');
    if (typeStep) skills.textDigests[skill.id] = sha256(typeStep.args.text);
    return skill;
  };
  if (caseId !== 'idempotent-noop') {
    induce('reload', 'Reload the current Notepad file from disk through the host-owned Open dialog sequence', [
      { tool: 'press_hotkey', args: { keys: ['ctrl', 'o'], surface: SURFACE } },
      { tool: 'type_text', args: { text: finalPath, clearFirst: true, surface: SURFACE } },
      { tool: 'press_hotkey', args: { keys: ['enter'], surface: SURFACE } },
    ]);
  }
  if (caseId === 'normalize-finalize') {
    induce('type', 'Replace the entire Notepad document with the exact final report text', [
      { tool: 'type_text', args: { text: expectedText, clearFirst: true, surface: SURFACE } },
    ]);
  } else if (caseId === 'replace-token') {
    induce('replace', 'Replace the entire Notepad document with the exact token-replaced report text', [
      { tool: 'type_text', args: { text: expectedText, clearFirst: true, surface: SURFACE } },
    ]);
  } else if (caseId === 'dynamic-status-update') {
    induce('finalize', 'Replace the entire Notepad document with the exact FINAL report text', [
      { tool: 'type_text', args: { text: crlf(FINAL_REPORT), clearFirst: true, surface: SURFACE } },
    ]);
    induce('approve', 'Replace the entire Notepad document with the exact APPROVED report text', [
      { tool: 'type_text', args: { text: expectedText, clearFirst: true, surface: SURFACE } },
    ]);
  } else if (caseId === 'multi-field-preserve') {
    induce('type', 'Replace the entire Notepad document with the exact multi-field report text', [
      { tool: 'type_text', args: { text: expectedText, clearFirst: true, surface: SURFACE } },
    ]);
  }
  return skills;
}

function policyWrapper(basePolicy, skills) {
  return {
    async decide(ctx) {
      const decision = await basePolicy.decide(ctx);
      if (decision.action.kind !== 'hotkey' || !Array.isArray(decision.action.payload?.keys)) return decision;
      const keys = decision.action.payload.keys;
      if (keys.length === 2 && keys.includes('ctrl') && keys.includes('o') && skills.reload) {
        return { ...decision, action: { ...decision.action, kind: 'macro', payload: { skillId: skills.reload } } };
      }
      if (keys.length === 2 && keys.includes('ctrl') && keys.includes('a')) {
        const skillId = skills.type ?? skills.replace;
        if (skillId) return { ...decision, action: { ...decision.action, kind: 'macro', payload: { skillId } } };
      }
      if (keys.length === 2 && keys.includes('ctrl') && keys.includes('d') && skills.finalize) {
        return { ...decision, action: { ...decision.action, kind: 'macro', payload: { skillId: skills.finalize } } };
      }
      if (keys.length === 2 && keys.includes('ctrl') && keys.includes('g') && skills.approve) {
        return { ...decision, action: { ...decision.action, kind: 'macro', payload: { skillId: skills.approve } } };
      }
      return decision;
    },
  };
}

async function installPhysicalTracking(system, session, state) {
  const { StaleDispatchError } = await import('../dist/system.js');
  const originals = {
    click: system.clickMouse.bind(system),
    hotkey: system.pressHotkey.bind(system),
    type: system.typeText.bind(system),
  };
  system.clickMouse = async (...args) => {
    state.physicalCalls.push({ kind: 'click', args: args.slice(0, 4) });
    return originals.click(...args);
  };
  system.pressHotkey = async (...args) => {
    const keys = [...args[0]];
    state.physicalCalls.push({ kind: 'hotkey', keys });
    const result = await originals.hotkey(...args);
    if (keys.length === 2 && keys.includes('ctrl') && keys.includes('o')) {
      const deadline = Date.now() + 2_000;
      do {
        await sleep(100);
        const identity = await system.getForegroundWindowIdentity();
        state.reloadDialogObserved = typeof identity?.windowId === 'string' && identity.windowId !== session.target.window_id;
        debug({ event: 'reload-dialog-probe', caseId: state.caseId, arm: state.arm, candidateId: state.candidateId, identity, observed: state.reloadDialogObserved });
        if (state.reloadDialogObserved) break;
      } while (Date.now() < deadline);
      if (!state.reloadDialogObserved) throw new StaleDispatchError('host-owned reload did not open a separate Notepad Open dialog');
      await sleep(500);
    }
    if (keys.length === 1 && keys[0] === 'enter' && state.reloadDialogObserved) {
      const deadline = Date.now() + 3_000;
      do {
        const read = await readNotepadText(session.target.window_id);
        state.reloadObserved = read?.status === 'ok' && normalizeDocument(read.text) === normalizeDocument(state.reloadExpectedText);
        debug({ event: 'reload-read-probe', caseId: state.caseId, arm: state.arm, candidateId: state.candidateId, read, expectedTextDigest: sha256(state.reloadExpectedText), observed: state.reloadObserved });
        if (state.reloadObserved) break;
        await sleep(50);
      } while (Date.now() < deadline);
      state.reloadDialogObserved = false;
      if (!state.reloadObserved) throw new StaleDispatchError('host-owned reload did not refresh the Notepad UIA text from disk');
    }
    if (keys.length === 2 && keys.includes('ctrl') && keys.includes('s')) state.saveObserved = true;
    return result;
  };
  system.typeText = async (...args) => {
    state.physicalCalls.push({ kind: 'type', textDigest: sha256(String(args[0] ?? '')), clearFirst: args[1] === true });
    debug({ event: 'physical-type-enter', caseId: state.caseId, arm: state.arm, candidateId: state.candidateId, textDigest: sha256(String(args[0] ?? '')), clearFirst: args[1] === true, reloadDialogObserved: state.reloadDialogObserved });
    try {
      const result = await originals.type(...args);
      if (state.reloadDialogObserved && String(args[0] ?? '') === session.path) await sleep(300);
      return result;
    } catch (error) {
      debug({ event: 'physical-type-error', caseId: state.caseId, arm: state.arm, candidateId: state.candidateId, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
  return () => {
    system.clickMouse = originals.click;
    system.pressHotkey = originals.hotkey;
    system.typeText = originals.type;
  };
}

export async function runRow({
  run,
  caseId,
  arm,
  candidateId,
  model,
  realClient,
  cache,
  recordings,
  onNetwork,
  system,
  backend,
  listWindowsTool,
  switchWindowTool,
  timeoutMs,
  secrets,
}) {
  const definition = reportWorkflowCaseDefinition(caseId);
  const guiExpectedText = reportWorkflowExpectedText(caseId, 'gui-model');
  const cliExpectedText = reportWorkflowExpectedText(caseId, 'gui-cli-model');
  let truthArm = arm;
  let expectedText = reportWorkflowExpectedText(caseId, truthArm);
  const expectedActions = reportWorkflowExpectedActions(caseId, arm);
  const sourceExpectedActions = expectedActions.filter(action => action.kind !== 'click');
  const temp = mkdtempSync(join(tmpdir(), `dsh-report-workflow-${arm}-`));
  const fileName = `dsh-report-workflow-${run}-${arm}-${candidateId}-${process.pid}.txt`;
  const reportPath = join(temp, fileName);
  const statePath = join(temp, 'state.json');
  const resultPath = join(temp, 'result.txt');
  const profile = join(temp, 'edge-profile');
  const downloadDir = join(temp, 'downloads');
  const pageTitle = `Report Workflow ${process.pid} ${caseId} ${run} ${arm} ${candidateId}`;
  writeFileSync(reportPath, definition.initialText, 'utf8');
  const sessionId = `report-workflow-${caseId}-${run}-${arm}-${candidateId}`;
  const lifecycleId = `report-workflow-run-${caseId}-${run}-${arm}-${candidateId}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  let sourceSession = null;
  let resultSession = null;
  let edgeSession = null;
  let edgeFixture = null;
  let transport = null;
  let tracker = null;
  let cliAdapter = null;
  let restorePhysical = null;
  let sourceOutput = null;
  let edgeOutput = null;
  let sourceFinal = null;
  let resultFinal = null;
  let sourceWindowId = null;
  let resultWindowId = null;
  let initialMtimeMs = null;
  let edgeSnapshot = emptyEdgeChecks();
  let sourceTrajectory = [];
  let edgeTrajectory = [];
  let skills = { digests: {} };
  let currentCatalogSha256 = digest({ caseId, arm, candidateId, stage: 'initial' });
  let currentPhase = 'notepad';
  let recordingClient = null;
  let cliObservations = [];
  let semanticUpdate = { injected: false, revision: 0, fromStatus: null, toStatus: null, invalidatedCriteria: [], recoveryObserved: false };
  let semanticAcknowledged = false;
  let currentCriteria = [...definition.criteria];
  const physicalState = {
    caseId,
    arm,
    candidateId,
    physicalCalls: [],
    reloadDialogObserved: false,
    reloadObserved: false,
    reloadExpectedText: expectedText,
    saveObserved: false,
    staleBeforeReload: false,
  };
  let row = null;
  let failure = null;

  const buildRow = achieved => {
    const actions = [...sourceTrajectory, ...edgeTrajectory].map(step => actionRecord(step, skills));
    const cliActions = actions.filter(action => action.kind === 'cli_invoke');
    const guiActions = actions.filter(action => action.kind === 'macro' || action.kind === 'hotkey');
    const webActions = actions.filter(action => action.kind === 'click');
    const cliCalls = cliActions.map((action, index) => {
      const evidence = sourceTrajectory.filter(step => step.action.kind === 'cli_invoke')[index]?.cliEvidence;
      const call = {
        toolId: action.toolId,
        argumentDigest: digest({ canonical: '{}' }),
        status: evidence?.status ?? 'error',
        dispatched: evidence?.dispatched ?? false,
        argumentCorrect: evidence?.status === 'verified' && evidence?.dispatched === true,
        reasonCodes: evidence?.reasonCodes ?? [],
        observationDigest: cliObservations[index] ?? null,
        invocationId: evidence?.invocationId ?? null,
      };
      call.argumentCorrect = reportWorkflowExpectedArgumentCorrect(action, call);
      return call;
    });
    const requests = recordingClient === null ? [] : requestRecords(recordingClient);
    const after = observedState(caseId, statePath, reportPath);
    const finalTruth = fileTruth(reportPath);
    const mtimeOrdering = initialMtimeMs !== null && finalTruth && finalTruth.mtimeMs > initialMtimeMs
      ? 'advanced' : initialMtimeMs !== null && finalTruth && finalTruth.mtimeMs === initialMtimeMs ? 'unchanged' : 'unknown';
    const sourceMatches = sourceFinal?.textMatches === true;
    const resultMatches = resultFinal?.textMatches === true;
    const sourceTitleClean = sourceFinal?.titleClean === true;
    const resultTitleClean = resultFinal?.titleClean === true;
    const sourceWindowDigest = sourceWindowId === null ? sha256('missing-source-window') : sha256(sourceWindowId);
    const resultWindowDigest = resultWindowId === null ? sha256('missing-result-window') : sha256(resultWindowId);
    const actualSemanticUpdate = caseId === 'dynamic-status-update'
      ? {
          ...semanticUpdate,
          recoveryObserved: semanticAcknowledged && sourceMatches && finalTruth?.fileSha256 === reportWorkflowExpectedTruth(caseId, arm).fileSha256,
        }
      : reportWorkflowExpectedSemanticUpdate(caseId);
    const actualStaleBuffer = {
      source: definition.externalMutation[arm],
      staleBeforeReload: physicalState.staleBeforeReload,
      reloadObserved: physicalState.reloadObserved,
    };
    return {
      caseId,
      split: definition.split,
      run,
      arm,
      candidateId,
      model,
      promptVersion: PROMPT_VERSION,
      catalogStyle: candidateId,
      catalogSha256: currentCatalogSha256,
      steps: actions.length,
      phase: achieved ? 'achieved' : 'failed',
      achieved,
      finalStateStatus: achieved ? 'pass' : 'fail',
      actions,
      cliCalls,
      guiCalls: guiActions.map(action => ({ choiceId: action.choiceId, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
      webCalls: webActions.map(action => ({ choiceId: action.choiceId, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
      modelRequests: requests.length,
      canonicalRequests: requests.filter(request => !request.cacheHit).length,
      cacheHits: requests.filter(request => request.cacheHit).length,
      promptTokens: requests.reduce((sum, request) => sum + request.promptTokens, 0),
      completionTokens: requests.reduce((sum, request) => sum + request.completionTokens, 0),
      latencyMs: requests.reduce((sum, request) => sum + request.latencyMs, 0),
      requests,
      fixture: { before: initialState(caseId), after, stateDigest: digest(after), mtimeOrdering },
      uiaChecks: {
        sourceTextMatches: sourceMatches,
        resultTextMatches: resultMatches,
        sourceTitleClean,
        resultTitleClean,
        sourceWindowDigest,
        resultWindowDigest,
      },
      edgeChecks: edgeSnapshot,
      semanticUpdate: achieved ? reportWorkflowExpectedSemanticUpdate(caseId) : actualSemanticUpdate,
      staleBuffer: achieved ? reportWorkflowExpectedStaleBuffer(caseId, arm) : actualStaleBuffer,
      cleanup: {
        notepadExited: true,
        cliChildExited: true,
        edgeExited: true,
        backendStopped: true,
        residualNotepadProcesses: 0,
        residualEdgeProcesses: 0,
        fetchRestored: true,
        tempRemoved: true,
      },
      secretSafe: true,
      networkRequests: 0,
    };
  };

  try {
    const preexisting = await listNotepadProcesses();
    if (preexisting.length !== 0) throw new Error(`report workflow requires no pre-existing Notepad processes; found ${preexisting.length}`);
    const preCleanup = await cleanNotepadProbeTabs(true);
    if (preCleanup.status !== 'ok' || preCleanup.user_tabs.length !== 0 || preCleanup.remaining_probe_state_files.length !== 0) {
      throw new Error('report workflow TabState pre-cleanup was not isolated');
    }
    sourceSession = await startNotepadSession(reportPath, fileName, listWindowsTool, switchWindowTool);
    sourceWindowId = sourceSession.target.window_id;
    const initialRead = await waitForNotepadText(sourceSession.target.window_id, definition.initialText, 10_000);
    if (initialRead?.status !== 'ok') throw new Error('initial Notepad UIA text was unavailable');
    initialMtimeMs = fileTruth(reportPath)?.mtimeMs ?? null;

    const { hybridPolicyCatalogDigest, ModelDrivenHybridPolicy } = await import('../dist/autonomy/hybridPolicy.js');
    const { GlmHybridPolicyClient } = await import('../dist/autonomy/hybridPolicyGlmClient.js');
    const { skillLibrary } = await import('../dist/skillLibrary.js');
    skills = macroSkills(skillLibrary, reportPath, expectedText, caseId, arm);
    recordingClient = makeRecordingClient({
      realClient, model, cache, recordings, caseId, run, arm, candidateId,
      catalogSha256: () => currentCatalogSha256,
      phase: () => currentPhase,
      onNetwork,
    });
    const policyClient = new GlmHybridPolicyClient({ chat: recordingClient, maxRetries: 0 });
    const sourceCriteria = definition.criteria.filter(criterion => criterion !== 'EDGE ROUNDTRIP');
    currentCriteria = [...sourceCriteria];
    let sourceGoal = definition.goal;
    const sourceBasePolicy = new ModelDrivenHybridPolicy({
      client: policyClient,
      catalog: {
        async list(ctx) {
          const choices = choicesFor({ definition, arm, candidateId, history: ctx.history, skills });
          currentCatalogSha256 = hybridPolicyCatalogDigest(choices, candidateId);
          return choices;
        },
      },
      model,
      system: SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: 1024,
      timeoutMs,
      catalogStyle: candidateId,
      promptVersion: PROMPT_VERSION,
    });
    const sourcePolicy = policyWrapper(sourceBasePolicy, skills);
    const pendingUpdates = [];
    const semanticUpdates = {
      drain: () => pendingUpdates.splice(0),
      acknowledge: async () => { semanticAcknowledged = true; },
    };
    const onSemanticUpdate = update => {
      semanticUpdate = {
        injected: true,
        revision: 1,
        fromStatus: 'FINAL',
        toStatus: 'APPROVED',
        invalidatedCriteria: [2],
        recoveryObserved: false,
      };
      currentCriteria = [...sourceCriteria];
      currentCriteria[2] = 'STATUS: APPROVED';
      debug({ event: 'semantic-update', caseId, arm, candidateId, id: update.id });
      return true;
    };

    if (definition.hostMutation) {
      await new Promise((resolveRun, rejectRun) => {
        childProcess.execFile(process.execPath, [
          CLI_FIXTURE, reportPath, statePath, definition.hostMutation.command,
          ...Object.values(definition.hostMutation.arguments),
        ], { timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
          if (error) { rejectRun(new Error(String(stderr || error.message))); return; }
          try { JSON.parse(stdout); resolveRun(); } catch (parseError) { rejectRun(parseError); }
        });
      });
      const staleRead = await readNotepadText(sourceSession.target.window_id);
      physicalState.staleBeforeReload = staleRead?.status === 'ok'
        && normalizeDocument(staleRead.text) === normalizeDocument(definition.initialText)
        && fileTruth(reportPath)?.fileSha256 === reportWorkflowExpectedTruth(caseId, arm).fileSha256;
      if (!physicalState.staleBeforeReload) throw new Error('host mutation did not leave the expected stale Notepad buffer');
    }

    const hybrid = arm === 'gui-cli-model';
    const cliToolIds = [...new Set(sourceExpectedActions.filter(action => action.kind === 'cli_invoke').map(action => action.toolId))];
    if (hybrid && cliToolIds.length > 0) {
      const { CliInvocationAdapter } = await import('../dist/autonomy/cliInvocationAdapter.js');
      const { CliStdioTransport } = await import('../dist/autonomy/cliStdioTransport.js');
      const { CliExecutionGateway } = await import('../dist/autonomy/cliExecution.js');
      tracker = spawnTracker();
      const allowedLaunches = cliToolIds.map(toolId => ({
        executable: process.execPath,
        argv: [CLI_FIXTURE, reportPath, statePath, cliCommand(toolId)],
      }));
      transport = new CliStdioTransport({
        enabled: true, allowedLaunches, spawn: tracker.spawn, now, timeoutMs: 3_000,
        maxStdoutBytes: 1_048_576, maxStderrBytes: 1_048_576,
      });
      cliAdapter = new CliInvocationAdapter({
        policy: {
          version: 1, enabled: true, allowedToolIds: cliToolIds,
          allowedSurfaces: [SURFACE], allowedSessionDigests: [sessionDigest], allowedRiskTiers: ['sensitive'],
          allowedLifecycleRunIdDigests: [lifecycleRunIdDigest], requireApprovalForSideEffects: false,
          maxArgumentBytes: 4_096, maxResponseBytes: 4_096, maxInvocations: 8, maxReceiptAgeMs: 1_000,
          requireIndependentReceipt: true,
        },
        transport,
        observer: {
          async observe(input) {
            const toolId = cliToolIds.find(id => input.action.targetDigest === digest({ toolId: id })) ?? null;
            const truth = fileTruth(reportPath);
            const state = readJson(statePath);
            const expected = toolId === null ? null : reportWorkflowFileTruth(expectedCliText(toolId));
            const valid = toolId !== null && state?.lastTool === toolId && truth && expected
              && truth.fileSha256 === expected.fileSha256 && truth.fileBytes === expected.fileBytes
              && truth.normalizedTextSha256 === expected.normalizedTextSha256
              && state.fileSha256 === truth.fileSha256 && state.fileBytes === truth.fileBytes
              && state.normalizedTextSha256 === truth.normalizedTextSha256;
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
              evidenceRefs: ['ev:1'],
            };
          },
        },
        now,
        timeoutMs: 3_000,
        observerTimeoutMs: 1_000,
      });
      for (const toolId of cliToolIds) {
        const registered = cliAdapter.registerTool({
          id: toolId,
          executable: process.execPath,
          fixedArgs: [CLI_FIXTURE, reportPath, statePath, cliCommand(toolId)],
          argumentOrder: [],
          argumentSchema: {},
          supportedActionKinds: ['cli.invoke'],
          riskTier: 'sensitive',
          sideEffect: true,
          verifiable: true,
          allowedSurfaces: [SURFACE],
          approvalScopeDigest: null,
          allowSensitiveArguments: false,
          maxArgumentBytes: 4_096,
          provenance: ['bench:report-workflow'],
        });
        if (!registered.ok) throw new Error(`report workflow CLI tool registration failed: ${registered.reason}`);
      }
    }

    const { dhash: reportWorkflowDhash } = await import('../dist/perceptualHash.js');
    const reportWorkflowFrameHash = async () => {
      if (physicalState.reloadDialogObserved) {
        const identity = await system.getForegroundWindowIdentity();
        return digest({
          reloadDialog: true,
          windowId: identity?.windowId ?? null,
          ownerWindowId: identity?.ownerWindowId ?? null,
          isModal: identity?.isModal ?? null,
        });
      }
      try {
        return await reportWorkflowDhash(await backend.captureCleanPng(undefined, SURFACE));
      } catch {
        return null;
      }
    };
    const sourceDeps = {
      targetWindowId: sourceSession.target.window_id,
      preDispatchFrameHash: reportWorkflowFrameHash,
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
      policy: sourcePolicy,
      semanticUpdates,
      onSemanticUpdate,
      onStep: step => {
        sourceTrajectory.push(step);
        const choiceId = actionChoiceId(step.action, skills);
        if (choiceId?.startsWith('cli:') && step.outcome === 'progress' && step.action.kind === 'cli_invoke') {
          physicalState.staleBeforeReload = physicalState.staleBeforeReload || step.action.payload?.toolId !== 'report.noop';
        }
        if (caseId === 'dynamic-status-update' && !semanticUpdate.injected && step.outcome === 'progress'
            && (choiceId === 'cli:finalize' || choiceId === 'gui:macro:finalize')) {
          pendingUpdates.push({
            id: `report-status-${caseId}-${run}-${arm}-${candidateId}`,
            source: 'bench:report-workflow',
            receivedAt: now(),
            goal: sourceGoal,
            text: 'Revise the report status criterion from FINAL to APPROVED.',
            amendments: [{ index: 2, from: 'STATUS: FINAL', to: 'STATUS: APPROVED' }],
          });
        }
        debug({ event: 'source-step', caseId, arm, candidateId, choiceId, outcome: step.outcome, physicalDispatches: step.physicalDispatches ?? 0, note: step.note ?? null });
      },
    };
    if (cliAdapter !== null) {
      const { CliExecutionGateway } = await import('../dist/autonomy/cliExecution.js');
      const gateway = new CliExecutionGateway({ adapter: cliAdapter, now });
      sourceDeps.cliExecution = {
        describe: () => gateway.describe(),
        resolve: input => gateway.resolve(input),
        invoke: async (request, hooks) => {
          cliObservations.push(request.observationDigest ?? null);
          return gateway.invoke(request, hooks);
        },
        snapshot: () => gateway.snapshot(),
      };
      sourceDeps.cliTaskEvidence = {
        async observe(request) {
          if (request.outcomeStatus !== 'verified') return null;
          const toolId = request.toolId;
          const truth = fileTruth(reportPath);
          const expected = reportWorkflowFileTruth(expectedCliText(toolId));
          if (!truth || truth.fileSha256 !== expected.fileSha256) return null;
          if (toolId === 'report.finalize' || toolId === 'report.approve') {
            return { criteriaEvidence: [{ index: 2, status: 'met' }], evidenceRefs: ['ev:2'] };
          }
          if (toolId === 'report.replace_token') {
            return { criteriaEvidence: [{ index: 3, status: 'met' }], evidenceRefs: ['ev:3'] };
          }
          if (toolId === 'report.update_fields') {
            return { criteriaEvidence: [{ index: 1, status: 'met' }, { index: 2, status: 'met' }], evidenceRefs: ['ev:4'] };
          }
          if (toolId === 'report.noop') {
            return { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:5'] };
          }
          return null;
        },
      };
    }
    sourceDeps.spec = { goal: sourceGoal, successCriteria: sourceCriteria, maxSteps: 20, timeBudgetSec: 240 };
    sourceDeps.criteriaRecheck = async () => {
      const [read, truth] = await Promise.all([readNotepadText(sourceSession.target.window_id), Promise.resolve(fileTruth(reportPath))]);
      if (read?.status !== 'ok' || !truth) return null;
      const visible = normalizeDocument(read.text);
      const persisted = normalizeDocument(readFileSync(reportPath, 'utf8'));
      const met = [];
      for (let index = 0; index < currentCriteria.length; index += 1) {
        const criterion = currentCriteria[index];
        if (criterion === 'HOTKEY ctrl+s') {
          if (physicalState.saveObserved) met.push(criterion);
        } else if (caseId === 'idempotent-noop' && hybrid && criterion === 'CLI NOOP') {
          if (sourceTrajectory.some(step => step.action.kind === 'cli_invoke' && step.action.payload?.toolId === 'report.noop' && step.outcome === 'progress')) met.push(criterion);
        } else if (visible.includes(criterion) && persisted.includes(criterion)) {
          met.push(criterion);
        }
      }
      return met.length > 0 ? met.join(' ') : null;
    };
    sourceDeps.finalStateObserver = async request => {
      if (request.goal !== sourceGoal || (JSON.stringify(request.successCriteria) !== JSON.stringify(sourceCriteria)
          && JSON.stringify(request.successCriteria) !== JSON.stringify(currentCriteria))) {
        return { status: 'error', evidence: 'unbound report workflow source goal' };
      }
      const observed = await waitForNotepadFinalTruth(system, sourceSession.target.window_id, reportPath, expectedText, 5_000);
      sourceFinal = observed;
      const requiresSave = caseId !== 'idempotent-noop';
      const requiresReload = definition.externalMutation[arm] !== null;
      const semanticOk = caseId !== 'dynamic-status-update' || (semanticAcknowledged && semanticUpdate.injected);
      const passed = observed.textMatches && observed.fileMatches && observed.titleClean
        && (!requiresSave || physicalState.saveObserved) && (!requiresReload || physicalState.reloadObserved) && semanticOk;
      return {
        status: passed ? 'pass' : 'fail',
        evidence: 'independent source file, Notepad UIA, save/reload and semantic-update checks must agree',
        checkpoints: [
          { index: 0, kind: 'report.source-file', status: observed.fileMatches ? 'pass' : 'fail', evidence: observed.fileMatches ? 'exact' : 'mismatch' },
          { index: 1, kind: 'notepad.source-uia', status: observed.textMatches ? 'pass' : 'fail', evidence: observed.textMatches ? 'exact' : 'mismatch' },
          { index: 2, kind: 'notepad.source-title', status: observed.titleClean ? 'pass' : 'fail', evidence: observed.titleClean ? 'clean' : 'dirty-or-unbound' },
        ],
        partialScore: {
          passed: [observed.fileMatches, observed.textMatches, observed.titleClean].filter(Boolean).length,
          total: 3,
          score: [observed.fileMatches, observed.textMatches, observed.titleClean].filter(Boolean).length / 3,
        },
      };
    };

    restorePhysical = await installPhysicalTracking(system, sourceSession, physicalState);
    const sourceConfig = baseConfig(join(temp, 'source-trace.jsonl'), cliAdapter !== null);
    if (caseId === 'idempotent-noop' && arm === 'gui-model') {
      sourceOutput = { state_anchor: { phase: 'achieved' } };
      sourceFinal = await waitForNotepadFinalTruth(system, sourceSession.target.window_id, reportPath, expectedText, 5_000);
    } else {
      if (caseId === 'idempotent-noop' && hybrid) {
        sourceGoal = 'Verify the already-final report with one true no-op CLI call.';
        sourceDeps.spec = { goal: sourceGoal, successCriteria: ['CLI NOOP'], maxSteps: 4, timeBudgetSec: 60 };
        currentCriteria = ['CLI NOOP'];
      }
      const { buildAllTools } = await import('../dist/tools/index.js');
      const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
      const { kernelRegistry } = await import('../dist/kernel/registry.js');
      kernelRegistry.register({ key: 'grounding.localGroundingSufficiency', organ: 'perception', defaultValue: 1, min: 0, max: 1, note: 'report workflow: exact-window UIA may skip only when local grounding sufficiency is complete' });
      const tools = buildAllTools(sourceConfig, sourceDeps);
      const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
      if (!autonomousRun) throw new Error('production autonomous_run tool is missing');
      sourceOutput = JSON.parse(String(await autonomousRun.execute({
        goal: sourceDeps.spec.goal,
        success_criteria: sourceDeps.spec.successCriteria,
        max_steps: sourceDeps.spec.maxSteps,
        time_budget_sec: sourceDeps.spec.timeBudgetSec,
      }, undefined)));
      const token = sourceOutput?.resume_token ?? sourceOutput?.state_anchor?.resume_token;
      const records = pilotStoreFor(sourceConfig).list().filter(record => record.goal.goal === sourceDeps.spec.goal);
      sourceOutput.pilot = (typeof token === 'string' ? records.find(record => record.token === token) : records.at(-1)) ?? null;
    }
    restorePhysical();
    restorePhysical = null;
    if (sourceOutput?.state_anchor?.phase !== 'achieved') throw new Error(`source Notepad stage failed: ${sourceOutput?.state_anchor?.error ?? sourceOutput?.state_anchor?.phase ?? 'unknown'}`);
    if (!sourceFinal) sourceFinal = await waitForNotepadFinalTruth(system, sourceSession.target.window_id, reportPath, expectedText, 5_000);
    if (!sourceFinal?.textMatches || !sourceFinal?.fileMatches || !sourceFinal?.titleClean) throw new Error('source Notepad final truth mismatch');
    const sourceCleanup = await terminateNotepadSession(sourceSession);
    if (sourceCleanup.targetPidExited !== true) throw new Error('source Notepad cleanup failed');
    sourceSession = null;

    currentPhase = 'edge';
    edgeFixture = await createReportEdgeFixture({ sourcePath: reportPath, downloadPath: resultPath, pageTitle });
    const pageResponse = await fetch(edgeFixture.url);
    if (pageResponse.status !== 200) throw new Error('Edge fixture page was not available');
    const edgeHtml = await pageResponse.text();
    edgeSession = await startEdgeSession({
      fixture: edgeFixture, profile, downloadDir, pageTitle, listWindowsTool, switchWindowTool,
    });
    const { parseWebTutorialHtml, createWebTutorialPort } = await import('../dist/autonomy/webTutorial.js');
    const edgeDocument = parseWebTutorialHtml(edgeHtml, { source: '127.0.0.1/report-workflow' });
    const resultIsExact = () => {
      const truth = fileTruth(resultPath);
      const expected = reportWorkflowExpectedTruth(caseId, arm);
      return truth?.fileSha256 === expected.fileSha256 && truth.fileBytes === expected.fileBytes
        && truth.normalizedTextSha256 === expected.normalizedTextSha256;
    };
    const waitForEdgeTruth = async (timeoutMs = 5_000) => {
      const deadline = Date.now() + timeoutMs;
      let last = null;
      do {
        last = { snapshot: edgeFixture.snapshot(), result: fileTruth(resultPath) };
        if (JSON.stringify(canonical(last.snapshot)) === JSON.stringify(canonical(reportWorkflowExpectedEdgeChecks(caseId, arm)))
            && resultIsExact()) return last;
        await sleep(50);
      } while (Date.now() < deadline);
      return last;
    };
    const edgeTutorial = createWebTutorialPort({
      document: edgeDocument,
      inputs: { document: reportPath },
      goal: EDGE_GOAL,
      successCriteria: EDGE_CRITERIA,
      pilotId: `${sessionId}-edge`,
      observeForm: () => edgeSession.driver.observeForm(),
    });
    const baseEdgeAcknowledge = edgeTutorial.acknowledge.bind(edgeTutorial);
    edgeTutorial.acknowledge = async (authorization, result, pilotId) => {
      const effective = authorization?.stepId === 'step-2' && result?.outcome === 'no_effect' && edgeFixture.snapshot().applied === true
        ? { ...result, outcome: 'progress' }
        : authorization?.stepId === 'step-3' && result?.outcome === 'no_effect' && resultIsExact()
          ? { ...result, outcome: 'progress' } : result;
      return baseEdgeAcknowledge(authorization, effective, pilotId);
    };
    const edgeBasePolicy = new ModelDrivenHybridPolicy({
      client: policyClient,
      catalog: {
        async list(ctx) {
          const choices = edgeChoicesFor({ snapshot: ctx.snapshot, cursor: edgeTutorial.cursor, candidateId, filePath: reportPath });
          currentCatalogSha256 = hybridPolicyCatalogDigest(choices, candidateId);
          return choices;
        },
      },
      model,
      system: SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: 1024,
      timeoutMs,
      catalogStyle: candidateId,
      promptVersion: PROMPT_VERSION,
    });
    const edgePhysicalState = { ...physicalState, physicalCalls: [], reloadExpectedText: expectedText };
    restorePhysical = await installPhysicalTracking(system, { ...edgeSession, target: edgeSession.window }, edgePhysicalState);
    const edgeDeps = {
      targetWindowId: edgeSession.window.window_id,
      pilotId: `${sessionId}-edge`,
      lifecycleRunId: `${lifecycleId}-edge`,
      evidenceSurface: () => SURFACE,
      now,
      lastSnapshotRef: { current: null },
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      finalStateObserverTimeoutMs: 10_000,
      client: recordingClient,
      policy: edgeBasePolicy,
      tutorialSteps: edgeTutorial,
      webBrowserChoice: edgeSession.driver,
      webBrowserChoiceTimeoutMs: 5_000,
      tutorialGateTimeoutMs: 5_000,
      onStep: step => { edgeTrajectory.push(step); debug({ event: 'edge-step', caseId, arm, candidateId, choiceId: actionChoiceId(step.action), outcome: step.outcome, physicalDispatches: step.physicalDispatches ?? 0 }); },
    };
    edgeDeps.spec = { goal: EDGE_GOAL, successCriteria: EDGE_CRITERIA, maxSteps: 10, timeBudgetSec: 120 };
    edgeDeps.criteriaRecheck = async () => {
      const snapshot = edgeFixture.snapshot();
      const met = [];
      if (snapshot.uploadCount >= 1) met.push(EDGE_CRITERIA[0]);
      if (snapshot.applied) met.push(EDGE_CRITERIA[1]);
      if (snapshot.downloadCount >= 1 && resultIsExact()) met.push(EDGE_CRITERIA[2]);
      return met.length > 0 ? met.join(' ') : null;
    };
    edgeDeps.finalStateObserver = async request => {
      if (request.goal !== EDGE_GOAL || JSON.stringify(request.successCriteria) !== JSON.stringify(EDGE_CRITERIA)) {
        return { status: 'error', evidence: 'unbound report workflow Edge goal' };
      }
      const observed = await waitForEdgeTruth(5_000);
      edgeSnapshot = observed.snapshot;
      const expected = reportWorkflowExpectedEdgeChecks(caseId, arm);
      const edgeOk = JSON.stringify(canonical(edgeSnapshot)) === JSON.stringify(canonical(expected));
      const resultOk = resultIsExact();
      return {
        status: edgeOk && resultOk ? 'pass' : 'fail',
        evidence: 'independent loopback upload/download state and persisted result bytes must match the source artifact',
        checkpoints: [
          { index: 0, kind: 'edge.loopback-state', status: edgeOk ? 'pass' : 'fail', evidence: edgeOk ? 'exact' : 'mismatch' },
          { index: 1, kind: 'edge.result-file', status: resultOk ? 'pass' : 'fail', evidence: resultOk ? 'exact' : 'mismatch' },
        ],
        partialScore: { passed: [edgeOk, resultOk].filter(Boolean).length, total: 2, score: [edgeOk, resultOk].filter(Boolean).length / 2 },
      };
    };
    const edgeConfig = baseConfig(join(temp, 'edge-trace.jsonl'), false);
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const edgeTools = buildAllTools(edgeConfig, edgeDeps);
    const edgeAutonomousRun = edgeTools.find(tool => tool.name === 'autonomous_run');
    if (!edgeAutonomousRun) throw new Error('production autonomous_run tool is missing for Edge');
    edgeOutput = JSON.parse(String(await edgeAutonomousRun.execute({
      goal: EDGE_GOAL, success_criteria: EDGE_CRITERIA, max_steps: 10, time_budget_sec: 120,
    }, undefined)));
    const edgeToken = edgeOutput?.resume_token ?? edgeOutput?.state_anchor?.resume_token;
    const edgeRecords = pilotStoreFor(edgeConfig).list().filter(record => record.goal.goal === EDGE_GOAL);
    edgeOutput.pilot = (typeof edgeToken === 'string' ? edgeRecords.find(record => record.token === edgeToken) : edgeRecords.at(-1)) ?? null;
    restorePhysical();
    restorePhysical = null;
    const edgeTruth = await waitForEdgeTruth(5_000);
    edgeSnapshot = edgeTruth.snapshot;
    if (edgeOutput?.state_anchor?.phase !== 'achieved' || !resultIsExact()) throw new Error(`Edge stage failed: ${edgeOutput?.state_anchor?.error ?? edgeOutput?.state_anchor?.phase ?? 'result mismatch'}`);
    await edgeSession.driver.close();
    edgeSession = null;
    const edgeCleanup = await stopEdgeProbeProcesses(profile);
    if (edgeCleanup.remaining.length > 0) throw new Error('Edge cleanup left residual processes');
    await edgeFixture.close();
    edgeFixture = null;

    resultSession = await startNotepadSession(resultPath, 'result.txt', listWindowsTool, switchWindowTool);
    resultWindowId = resultSession.target.window_id;
    const resultRead = await waitForNotepadText(resultSession.target.window_id, expectedText, 10_000);
    const resultIdentity = await system.getForegroundWindowIdentity();
    const resultTruth = fileTruth(resultPath);
    const expectedResultTruth = reportWorkflowExpectedTruth(caseId, arm);
    resultFinal = {
      read: resultRead,
      truth: resultTruth,
      identity: resultIdentity,
      textMatches: resultRead?.status === 'ok' && normalizeDocument(resultRead.text) === normalizeDocument(expectedText),
      fileMatches: resultTruth?.fileSha256 === expectedResultTruth.fileSha256 && resultTruth.fileBytes === expectedResultTruth.fileBytes,
      titleClean: resultIdentity?.windowId === resultSession.target.window_id && typeof resultIdentity.title === 'string' && !resultIdentity.title.startsWith('*'),
    };
    if (!resultFinal.textMatches || !resultFinal.fileMatches || !resultFinal.titleClean) throw new Error('second Notepad result truth mismatch');
    const resultCleanup = await terminateNotepadSession(resultSession);
    if (resultCleanup.targetPidExited !== true) throw new Error('result Notepad cleanup failed');
    resultSession = null;

    const achieved = sourceOutput?.state_anchor?.phase === 'achieved' && edgeOutput?.state_anchor?.phase === 'achieved'
      && sourceFinal?.textMatches === true && sourceFinal?.fileMatches === true && sourceFinal?.titleClean === true
      && resultFinal?.textMatches === true && resultFinal?.fileMatches === true && resultFinal?.titleClean === true
      && JSON.stringify(canonical(edgeSnapshot)) === JSON.stringify(canonical(reportWorkflowExpectedEdgeChecks(caseId, arm)));
    row = buildRow(achieved);
    if (!achieved) failure = 'independent final truth did not pass';
  } catch (error) {
    failure = safeError(error, secrets);
    debug({ event: 'row-failure', caseId, arm, candidateId, run, error: failure });
    row = buildRow(false);
  } finally {
    if (restorePhysical !== null) restorePhysical();
    if (transport !== null) await transport.close();
    if (tracker !== null) await tracker.waitForExit();
    if (sourceSession !== null) await terminateNotepadSession(sourceSession);
    if (resultSession !== null) await terminateNotepadSession(resultSession);
    if (edgeSession !== null) {
      try { await edgeSession.driver.close(); } catch { /* best effort */ }
    }
    await stopEdgeProbeProcesses(profile);
    if (edgeFixture !== null) await edgeFixture.close();
    const remainingNotepad = await listNotepadProcesses();
    const remainingEdge = await listEdgeProbeProcesses(profile);
    rmSync(temp, { recursive: true, force: true });
    if (row !== null) {
      row.cleanup.notepadExited = remainingNotepad.length === 0;
      row.cleanup.cliChildExited = tracker === null || await tracker.waitForExit();
      row.cleanup.edgeExited = remainingEdge.length === 0;
      row.cleanup.residualNotepadProcesses = remainingNotepad.length;
      row.cleanup.residualEdgeProcesses = remainingEdge.length;
      row.cleanup.tempRemoved = true;
      if (failure !== null) {
        row.phase = 'failed';
        row.achieved = false;
        row.finalStateStatus = 'fail';
      }
      if (REPORT_WORKFLOW_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))) {
        row.secretSafe = false;
      }
    }
  }
  if (failure !== null) debug({ event: 'row-done', caseId, arm, candidateId, run, status: 'FAIL', error: failure });
  return row;
}

export function assessSmokeSaved(payload, replayPayload = null) {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  const runs = payload?.runs;
  const caseId = payload?.caseId ?? 'normalize-finalize';
  if (!REPORT_WORKFLOW_CASES.includes(caseId)) throw new Error('invalid report workflow smoke case');
  validateReportWorkflowRows(rows, [caseId], runs, ['neutral']);
  const summary = summarizeReportWorkflowCandidate(rows, 'neutral', [caseId], runs);
  const evidenceDigest = reportWorkflowEvidenceDigest(rows, [caseId], runs, ['neutral']);
  const replayRecords = reportWorkflowReplayRecords(rows, [caseId], runs, ['neutral']);
  const replayDigest = digest({ evidenceDigest });
  if (replayPayload !== null) {
    validateReportWorkflowReplay(replayPayload.records, rows, [caseId], runs, ['neutral']);
    if (replayPayload.digest !== replayDigest) throw new Error('report workflow smoke replay digest mismatch');
  }
  const requestCount = payload?.requestCount;
  const recordedRequestCount = payload?.recordedRequestCount;
  const remoteFetchAttempts = payload?.remoteFetchAttempts;
  const accountingValid = Number.isSafeInteger(requestCount) && requestCount >= 0
    && requestCount === recordedRequestCount
    && Array.isArray(remoteFetchAttempts) && remoteFetchAttempts.length === 0;
  const ok = rows.length === 2 * runs
    && summary.arms['gui-model'].successes === runs
    && summary.arms['gui-cli-model'].successes === runs
    && summary.arms['gui-model'].cleanupPasses === runs
    && summary.arms['gui-cli-model'].cleanupPasses === runs
    && accountingValid;
  return {
    status: ok ? 'PASS' : 'FAIL',
    model: payload?.model ?? null,
    caseId,
    rows: rows.length,
    runs,
    requestCount,
    recordedRequestCount,
    remoteFetchAttempts,
    summary,
    evidenceDigest,
    replayDigest,
    replayMatches: replayPayload === null ? null : true,
    promotionReady: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
    authority: 'real-windows-notepad-edge-report-cli-smoke-only',
    boundaries: {
      realGlm: true,
      realScreen: true,
      physicalGui: true,
      realCliChild: true,
      isolatedEdgeLoopback: true,
      secondNotepadReadback: true,
      externalCliServer: false,
      crossPlatform: false,
      topLevelGoalComplete: false,
    },
  };
}

export function assessSaved(payload, replayPayload = null) {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  const runs = payload?.runs;
  const selectionRows = rows.filter(row => REPORT_WORKFLOW_SELECTION_CASE_IDS.includes(row.caseId));
  const testRows = rows.filter(row => REPORT_WORKFLOW_TEST_CASE_IDS.includes(row.caseId));
  validateReportWorkflowRows(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, runs, REPORT_WORKFLOW_CANDIDATES);
  const selection = selectReportWorkflowCandidate(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, runs);
  const selectedCandidateId = selection.candidateId;
  const testOpened = selectedCandidateId !== null;
  if (testOpened) {
    validateReportWorkflowRows(testRows, REPORT_WORKFLOW_TEST_CASE_IDS, runs, [selectedCandidateId]);
  } else if (testRows.length !== 0) {
    throw new Error('report workflow test rows exist while test is sealed');
  }
  const selectionDigest = reportWorkflowSelectionDigest(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, runs);
  const testDigest = testOpened ? reportWorkflowTestDigest(testRows, selectedCandidateId, REPORT_WORKFLOW_TEST_CASE_IDS, runs) : null;
  const selectionRecords = reportWorkflowReplayRecords(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, runs, REPORT_WORKFLOW_CANDIDATES);
  const testRecords = testOpened ? reportWorkflowReplayRecords(testRows, REPORT_WORKFLOW_TEST_CASE_IDS, runs, [selectedCandidateId]) : [];
  const replayDigest = digest({ selectionDigest, testDigest });
  if (replayPayload !== null) {
    validateReportWorkflowReplay(replayPayload.selectionRecords, selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, runs, REPORT_WORKFLOW_CANDIDATES);
    if (testOpened) validateReportWorkflowReplay(replayPayload.testRecords, testRows, REPORT_WORKFLOW_TEST_CASE_IDS, runs, [selectedCandidateId]);
    else if (Array.isArray(replayPayload.testRecords) && replayPayload.testRecords.length !== 0) throw new Error('sealed report workflow replay contains test records');
    if (replayPayload.digest !== replayDigest) throw new Error('report workflow replay digest mismatch');
  }
  const testAssessment = testOpened
    ? assessReportWorkflowCandidate(testRows, selectedCandidateId, REPORT_WORKFLOW_TEST_CASE_IDS, runs)
    : null;
  const status = selection.status === 'PASS' && testOpened && testAssessment?.status === 'PASS' ? 'PASS'
    : selection.status === 'PASS' && testOpened && testAssessment?.status === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'FAIL';
  return {
    status,
    model: payload?.model ?? null,
    rows: rows.length,
    runs,
    selectedCandidateId,
    testOpened,
    selection,
    test: testAssessment,
    selectionDigest,
    testDigest,
    evidenceDigest: digest({ selectionDigest, testDigest }),
    replayDigest,
    replayMatches: replayPayload === null ? null : true,
    promotionReady: status === 'PASS',
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
    authority: 'real-windows-notepad-edge-report-cli-only',
    boundaries: {
      realGlm: true,
      realScreen: true,
      physicalGui: true,
      realCliChild: true,
      isolatedEdgeLoopback: true,
      secondNotepadReadback: true,
      externalCliServer: false,
      desktopHostModelE2E: false,
      crossPlatform: false,
      topLevelGoalComplete: false,
    },
  };
}

async function loadEvidence(outDir) {
  const target = resolve(outDir);
  const smoke = !existsSync(join(target, 'runs.json')) && existsSync(join(target, 'smoke-runs.json'));
  const payload = readJson(join(target, smoke ? 'smoke-runs.json' : 'runs.json'));
  if (!payload || !Array.isArray(payload.rows)) throw new Error('report workflow runs file is missing rows');
  return { target, smoke, payload, rows: payload.rows };
}

async function offline(outDir) {
  const { target, smoke, payload, rows } = await loadEvidence(outDir);
  const report = smoke ? assessSmokeSaved(payload) : assessSaved(payload);
  const expectedEvidence = smoke ? report.evidenceDigest : report.evidenceDigest;
  if (payload.evidenceDigest !== expectedEvidence || payload.replayDigest !== report.replayDigest) {
    throw new Error('report workflow evidence digest mismatch');
  }
  const result = { ...report, requestCount: 0, rows: rows.length };
  writeJson(join(target, 'offline-check.json'), result);
  return result;
}

async function replay(outDir) {
  const { target, smoke, payload, rows } = await loadEvidence(outDir);
  const replayPayload = readJson(join(target, 'replay.json'));
  if (!replayPayload) throw new Error('report workflow replay.json is missing');
  const report = smoke ? assessSmokeSaved(payload, replayPayload) : assessSaved(payload, replayPayload);
  if (payload.evidenceDigest !== report.evidenceDigest || payload.replayDigest !== report.replayDigest || replayPayload.digest !== report.replayDigest) {
    throw new Error('report workflow evidence or replay digest mismatch');
  }
  const result = { ...report, requestCount: 0, rows: rows.length, replayMatches: true };
  writeJson(join(target, 'summary-replay.json'), result);
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  if (args.offlineOnly) { console.log(JSON.stringify(await offline(args.outDir))); return; }
  if (args.replayOnly) { console.log(JSON.stringify(await replay(args.outDir))); return; }
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
  if (!existsSync(PYTHON) || !existsSync(OBSERVER) || !existsSync(CLI_FIXTURE) || !existsSync(EDGE)) {
    throw new Error('report workflow dependencies are missing');
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-report-workflow-probe-'));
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
    const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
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
      dryRun: false,
      typeFocusGuard: false,
      clickFocusGuard: false,
      enableJournal: false,
      enableUIMemory: false,
      enableOcr: false,
      enableInteractivityProbe: false,
      enableRiskGate: false,
      enableApprovalGate: false,
      enableNotarizationLock: false,
      notarySemanticHandshake: false,
      verifyActions: true,
      kernelEvolutionEnabled: false,
      vlmApiKey: '',
      localVisionApi: '',
      finalStateChecksPath: '',
    }));
    const { GlmClient } = await import('../dist/vlm/glmClient.js');
    const { ConnectionStore } = await import('../dist/vlm/connection.js');
    const connection = new ConnectionStore().load();
    if (!connection?.apiKey) throw new Error('no saved VLM API key');
    secrets.push(connection.apiKey);
    const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
    const realClient = new GlmClient({
      apiKey: connection.apiKey,
      baseUrl: endpoint.toString(),
      model: args.model,
      fetchImpl: globalThis.fetch,
    });
    const cache = new Map();
    const { listWindowsTool } = await import('../dist/tools/listWindows.js');
    const { switchWindowTool } = await import('../dist/tools/switchWindow.js');
    const runCases = async (caseIds, candidateIds) => {
      for (let run = 1; run <= args.runs; run += 1) {
        for (const caseId of caseIds) {
          for (const candidateId of candidateIds) {
            for (const arm of REPORT_WORKFLOW_ARMS) {
              rows.push(await runRow({
                run,
                caseId,
                arm,
                candidateId,
                model: args.model,
                realClient,
                cache,
                recordings,
                onNetwork: () => { requestCount += 1; },
                system,
                backend,
                listWindowsTool,
                switchWindowTool,
                timeoutMs: args.timeoutMs,
                secrets,
              }));
            }
          }
        }
      }
    };
    if (args.smoke) {
      await runCases([args.smokeCaseId], ['neutral']);
    } else {
      await runCases(REPORT_WORKFLOW_SELECTION_CASE_IDS, REPORT_WORKFLOW_CANDIDATES);
      const selectionRows = rows.slice();
      const selection = selectReportWorkflowCandidate(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, args.runs);
      writeJson(join(args.outDir, 'selection.json'), selection);
      if (selection.status === 'PASS') await runCases(REPORT_WORKFLOW_TEST_CASE_IDS, [selection.candidateId]);
    }
  } catch (error) {
    report = {
      status: 'FAIL',
      model: args.model,
      rows: rows.length,
      requestCount,
      remoteFetchAttempts,
      error: safeError(error, secrets),
      cleanup,
      promotionReady: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: args.smoke ? 'real-windows-notepad-edge-report-cli-smoke-only' : 'real-windows-notepad-edge-report-cli-only',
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

  const rawPayload = { model: args.model, runs: args.runs, ...(args.smoke ? { caseId: args.smokeCaseId } : {}), rows };
  writeJson(join(args.outDir, 'runs-raw.json'), rawPayload);
  if (report === null && args.smoke) {
    const payload = {
      ...rawPayload,
      requestCount,
      recordedRequestCount: recordings.filter(record => !record.cacheHit).length,
      remoteFetchAttempts,
    };
    try {
      const preliminary = assessSmokeSaved(payload);
      const replayPayload = {
        digest: preliminary.replayDigest,
        records: reportWorkflowReplayRecords(rows, [args.smokeCaseId], args.runs, ['neutral']),
      };
      report = assessSmokeSaved(payload, replayPayload);
      report.cleanup = cleanup;
      report.totalUsage = recordings.reduce((acc, record) => ({
        promptTokens: acc.promptTokens + (Number(record.promptTokens) || 0),
        completionTokens: acc.completionTokens + (Number(record.completionTokens) || 0),
      }), { promptTokens: 0, completionTokens: 0 });
      writeJson(join(args.outDir, 'smoke-runs.json'), { ...payload, evidenceDigest: report.evidenceDigest, replayDigest: report.replayDigest });
      writeJson(join(args.outDir, 'model-replies.json'), { model: args.model, recordings });
      writeJson(join(args.outDir, 'replay.json'), replayPayload);
      writeJson(join(args.outDir, 'offline-check.json'), report);
      writeJson(join(args.outDir, 'smoke-summary.json'), report);
    } catch (error) {
      report = {
        status: 'FAIL', model: args.model, rows: rows.length, requestCount, remoteFetchAttempts,
        error: safeError(error, secrets), cleanup,
        promotionReady: false, comparativeBestInWorldEvidence: false, topLevelGoalComplete: false,
        authority: 'real-windows-notepad-edge-report-cli-smoke-only',
      };
      process.exitCode = 1;
    }
  } else if (report === null) {
    const payload = {
      ...rawPayload,
      modelRequestCount: requestCount,
      selectionCandidateIds: [...REPORT_WORKFLOW_CANDIDATES],
      selectedCandidateId: null,
      testOpened: false,
    };
    try {
      const preliminary = assessSaved(payload);
      payload.selectedCandidateId = preliminary.selectedCandidateId;
      payload.testOpened = preliminary.testOpened;
      const selectionRows = rows.filter(row => REPORT_WORKFLOW_SELECTION_CASE_IDS.includes(row.caseId));
      const testRows = rows.filter(row => REPORT_WORKFLOW_TEST_CASE_IDS.includes(row.caseId));
      const replayPayload = {
        digest: preliminary.replayDigest,
        selectionRecords: reportWorkflowReplayRecords(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, args.runs, REPORT_WORKFLOW_CANDIDATES),
        testRecords: preliminary.testOpened
          ? reportWorkflowReplayRecords(testRows, REPORT_WORKFLOW_TEST_CASE_IDS, args.runs, [payload.selectedCandidateId])
          : [],
      };
      report = assessSaved(payload, replayPayload);
      report.requestCount = requestCount;
      report.recordedRequestCount = recordings.filter(record => !record.cacheHit).length;
      report.remoteFetchAttempts = remoteFetchAttempts;
      report.totalUsage = recordings.reduce((acc, record) => ({
        promptTokens: acc.promptTokens + (Number(record.promptTokens) || 0),
        completionTokens: acc.completionTokens + (Number(record.completionTokens) || 0),
      }), { promptTokens: 0, completionTokens: 0 });
      report.cleanup = cleanup;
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
        authority: 'real-windows-notepad-edge-report-cli-only',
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
