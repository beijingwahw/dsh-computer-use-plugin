#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { canonicalJson } from '../dist/dialects/canonical.js';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { checkForegroundStress } from '../bench/windowsForegroundStress.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPORT_PATH = join(ROOT, 'bench', 'evidence-horizon-archive', 'real-app-input-gate-e2e', 'probe.json');
const ARM_NAMES = ['N-allow', 'N-deny', 'E-allow', 'E-deny'];

export function readRealAppInputGateReport(path = REPORT_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const checks = [
  'tool_failed_not_crash', 'tool_resume_token', 'policy_sequence', 'pilot_phase_acting', 'pilot_steps_three',
  'pilot_trajectory_kinds', 'switch_ledger_once', 'switch_ledger_dispatch_once', 'switch_handoff_verified',
  'pre_type_foreground_expected', 'focus_steal_expected', 'type_call_expected_target',
  'type_call_focus_gate_blocked', 'type_step_error', 'notepad_state_expected', 'edge_state_expected',
  'notepad_file_unchanged', 'ledger_budget_match_tool_anchor', 'budget_one_switch', 'policy_escalate_last',
  'notepad_cleanup_residual_zero', 'zero_remote_fetch', 'foreground_confirmed', 'causal_comparisons',
];
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Independently reconcile the forecast, the pilot's measured outcomes, and what
// the following decision saw. A stale attempt never contributes dispatch credit.
function validCausalRun(arm, deny) {
  const run = arm.causalRun;
  if (!run || run.version !== 1 || !digest(run.runId) || !digest(run.headDigest) ||
      !Number.isSafeInteger(run.attempts) || run.attempts < 2 || run.attempts > 4 ||
      !Array.isArray(run.recent) || run.recent.length !== run.attempts ||
      run.interruptions !== 0 || run.comparisons !== 4 * run.attempts ||
      !Array.isArray(arm.feedback) || !Array.isArray(arm.decisions) ||
      arm.feedback.length !== arm.decisions.length || arm.feedback[0] !== null) return false;
  const { reportDigest, ...unsigned } = run;
  if (hash(canonicalJson(unsigned)) !== reportDigest || run.recent.at(-1)?.headDigest !== run.headDigest) return false;
  const live = [];
  let divergences = 0;
  for (const [i, row] of run.recent.entries()) {
    if (row?.attempt !== i + 1 || row.forecast !== 'effect' ||
        ![row.actionDigest, row.prefixDigest, row.forecastDigest, row.headDigest, row.runtimeDigest].every(digest)) return false;
    if (row.observed !== 'effect') {
      divergences++;
      if (row.firstDifference !== i * 5 + (row.observed === 'unchanged' ? 4 : 3)) return false;
    } else if (row.firstDifference !== undefined) return false;
    if (row.observed === 'stale') {
      if (row.physicalDispatches !== null && row.physicalDispatches !== 0) return false;
    } else live.push(row);
  }
  if (divergences !== run.divergences || live.length !== 2 || run.attempts > arm.decisions.length - 1 ||
      new Set(run.recent.map(row => row.headDigest)).size !== run.attempts ||
      new Set(run.recent.map(row => row.forecastDigest)).size !== run.attempts) return false;
  for (let i = 0; i < 2; i++) {
    const row = live[i];
    const outcome = arm.pilot?.trajectory?.[i]?.outcome;
    const expected = i === 1 && deny ? 'withheld' : outcome === 'progress' ? 'effect'
      : outcome === 'no_effect' ? 'unchanged' : null;
    if (!expected || row.observed !== expected || row.physicalDispatches !== (expected === 'withheld' ? 0 : 1)) return false;
    const next = arm.feedback[arm.decisions.indexOf(i ? 'escalate' : 'type')];
    if (!next || ['attempt', 'forecast', 'observed', 'firstDifference', 'physicalDispatches']
      .some(key => row[key] !== next[key])) return false;
  }
  return true;
}
function validCapture(row, index) {
  if (!row || !['pixels', 'dxgi-idle', 'dxgi-present', 'dxgi-repeat'].includes(row.source) ||
      !Number.isSafeInteger(row.payloadBytes) || typeof row.reused !== 'boolean') return false;
  const phases = [row.grabMs, row.identityMs, row.composeMs, row.encodeMs];
  if (!phases.every(finite) || !finite(row.totalMs) || row.totalMs <= 0 ||
      phases.reduce((sum, value) => sum + value, 0) > row.totalMs + 0.026) return false;
  return row.reused
    ? index > 0 && row.source !== 'dxgi-present' && row.payloadBytes === 0 && row.composeMs === 0 && row.encodeMs === 0
    : row.source !== 'dxgi-repeat' && row.payloadBytes > 0 && row.encodeMs > 0;
}

export function validateRealAppInputGateReport(report) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.status !== 'PASS') fail('status', 'must be PASS');
  if (report.platform !== 'win32') fail('platform', 'must be win32 for this native probe');
  if (typeof report.scope !== 'string' || !report.scope.includes('production buildAllTools/autonomous_run')) fail('scope', 'must declare the production tool chain');
  if (!Array.isArray(report.arms) || report.arms.length !== 4) fail('arms', 'must contain four arms');
  const arms = Array.isArray(report.arms) ? report.arms : [];
  if (JSON.stringify(arms.map(arm => arm?.name)) !== JSON.stringify(ARM_NAMES)) fail('arms.name', 'must be N-allow,N-deny,E-allow,E-deny in order');
  if (new Set(arms.map(arm => arm?.markerDigest)).size !== 4) fail('arms.markerDigest', 'independent marker per arm required');
  const host = arms[0]?.windowBinding;
  if (new Set(arms.map(a => a?.windowBinding?.fileDigest)).size !== 4)
    fail('arms.windowBinding', 'a fresh temporary file is required per arm');
  for (const [index, arm] of arms.entries()) {
    const path = `arms[${index}]`;
    if (arm?.status !== 'PASS') fail(`${path}.status`, 'must be PASS');
    if (!finite(arm?.e2eLatencyMs)) fail(`${path}.e2eLatencyMs`, 'must be finite');
    const b = arm?.latencyBreakdown;
    const phase = arm?.phaseLatency;
    const prep = arm?.windowPreparation;
    const stages = ['fileMs', 'readyMs', 'openMs', 'bindMs', 'baselineMs', 'setupMs'];
    if (!prep || Object.keys(prep).length !== stages.length + 1 || !stages.every(k => finite(prep[k])) || prep.totalMs !== phase?.groundingMs ||
        !['readyMs', 'openMs', 'bindMs', 'baselineMs'].every(k => prep[k] > 0) ||
        Math.abs(stages.reduce((s, k) => s + prep[k], 0) - prep.totalMs) > 0.041)
      fail(path + '.windowPreparation', 'must reconcile independent window preparation intervals');
    const binding = arm?.windowBinding;
    const padPid = arm?.notepad?.pid;
    if (!binding || !digest(binding.hostWindowDigest) || !digest(binding.hostGenerationDigest) ||
        binding.hostWindowDigest !== host?.hostWindowDigest || binding.hostGenerationDigest !== host?.hostGenerationDigest ||
        !Number.isSafeInteger(padPid) || padPid <= 0 || padPid !== arms[0]?.notepad?.pid ||
        arm?.edge?.windowDigest !== report.edge?.windowDigest || arm?.edge?.pid !== report.edge?.pid ||
        !Number.isSafeInteger(arm?.edge?.pid) || arm.edge.pid <= 0 || arm.edge.pid === padPid ||
        !digest(binding.fileDigest) || binding.ownerVerified !== true ||
        binding.selectedBefore !== true || binding.selectedAfter !== true ||
        binding.route !== (binding.hostWindowDigest === arm?.notepad?.windowDigest ? 'same-window' : 'new-window') ||
        ![0, 1].includes(binding.blankTabs) || (binding.route === 'new-window' && binding.blankTabs !== 0) ||
        binding.tabCount !== binding.blankTabs + 1)
      fail(path + '.windowBinding', 'requires a unique selected document on one verified application lifetime');
    const frames = arm?.captures;
    if (!Array.isArray(frames) || frames.length < 3 || !frames.every(validCapture) ||
        frames.reduce((sum, row) => sum + row.totalMs, 0) > phase?.dispatchMs + 0.01 * frames.length)
      fail(path + '.captures', 'expected live observations with disjoint capture costs and valid reuse');
    // A rounded difference and its separately rounded parts can differ by 0.01 ms.
    if (!b || !['prepareMs', 'configureMs', 'assemblyMs', 'autonomousExecuteMs', 'verificationMs',
        'throughReadbackMs', 'cleanupMs', 'totalMs'].every(key => finite(b[key])) ||
        b.definition !== 'fixture creation through readback, with cleanup reported separately' ||
        b.throughReadbackMs !== arm.e2eLatencyMs ||
        Math.abs(b.throughReadbackMs - b.prepareMs - b.configureMs - b.assemblyMs - b.autonomousExecuteMs - b.verificationMs) > 0.031 ||
        Math.abs(b.totalMs - b.throughReadbackMs - b.cleanupMs) > 0.011 ||
        !finite(arm.wallLatencyMs) || arm.wallLatencyMs + 0.021 < b.configureMs + b.assemblyMs + b.autonomousExecuteMs ||
        arm.wallLatencyMs > b.throughReadbackMs - b.prepareMs + 0.011) {
      fail(path + '.latencyBreakdown', 'must measure fixture through readback and separate cleanup');
    }
    if (!phase || !b || !['groundingMs', 'setupMs', 'dispatchMs', 'verificationMs', 'totalMs'].every(key => finite(phase[key])) ||
        phase.groundingMs !== b.prepareMs || phase.dispatchMs !== b.autonomousExecuteMs ||
        phase.verificationMs !== b.verificationMs || phase.totalMs !== b.throughReadbackMs ||
        Math.abs(phase.setupMs - b.configureMs - b.assemblyMs) > 0.011 ||
        Math.abs(phase.totalMs - phase.groundingMs - phase.setupMs - phase.dispatchMs - phase.verificationMs) > 0.026) {
      fail(path + '.phaseLatency', 'must reconcile grounding, setup, dispatch and verification');
    }
    if (checks.some(key => arm?.checks?.[key] !== true) || Object.values(arm.checks).some(value => value !== true)) fail(`${path}.checks`, 'must contain only true values');
    if (!Array.isArray(arm?.typeCalls) || arm.typeCalls.length !== 1) fail(`${path}.typeCalls`, 'must contain one measured type call');
    if (!Array.isArray(arm?.switchCalls) || arm.switchCalls.length !== (index % 2 ? 2 : 1)) fail(`${path}.switchCalls`, 'requires one target switch and exactly one extra switch for denial');
    if (!arm) continue;
    const deny = index % 2 === 1;
    if (!validCausalRun(arm, deny)) fail(path + '.causalRun', 'must bind actual dispatch, projected branches and policy feedback');
    const retries = arm.replans;
    if (!Array.isArray(retries) || retries.length > 2 ||
        retries.some((row, i) => row?.priorTypeCalls !== 0 || !['switch_window', 'type'].includes(row.kind) ||
          row.priorSwitchCalls !== (row.kind === 'switch_window' ? 0 : deny ? 2 : 1) ||
          (row.kind === 'switch_window' && retries[i - 1]?.kind === 'type') || !Number.isSafeInteger(row.observed) ||
          row.observed <= (retries[i - 1]?.observed ?? 1) || row.observed >= frames?.length) ||
        JSON.stringify(arm.decisions) !== JSON.stringify(['switch_window', 'type', 'escalate']
          .flatMap(kind => Array(1 + retries.filter(r => r.kind === kind).length).fill(kind))) ||
        JSON.stringify(arm.pilot?.trajectory?.map?.(s => s?.kind)) !== JSON.stringify(['switch_window', 'type', 'escalate']))
      fail(path + '.replans', 'replanning requires independent observations before the single type call');
    const target = index < 2 ? 'notepad' : 'edge';
    const other = index < 2 ? 'edge' : 'notepad';
    const intended = arm[target]?.windowDigest;
    const otherWindow = arm[other]?.windowDigest;
    const call = arm.typeCalls?.[0];
    if (Array.isArray(arm.switchCalls) && (
        arm.switchCalls.some((item, i) => item?.ok !== true || !finite(item?.latencyMs) ||
          !['direct', 'delayed', 'fallback', 'late-fallback', 'reacquired'].includes(item?.activation) ||
          item.destination !== (i ? otherWindow : intended)) ||
        arm.switchCalls.reduce((ms, item) => ms + item.latencyMs, call?.latencyMs ?? 0) >
          b?.autonomousExecuteMs + 0.0051 * (arm.switchCalls.length + 2))) {
      fail(path + '.switchCalls', 'switch and type timings must fit inside dispatch');
    }
    if (arm.target !== target || arm.deny !== deny || !digest(intended) || !digest(otherWindow) || intended === otherWindow ||
        arm.preTypeIdentity?.windowDigest !== (deny ? otherWindow : intended) || arm.preTypeIdentity?.canonical !== true ||
        (deny && arm.stealIdentity?.windowDigest !== otherWindow) || call?.expectedWindowIdDigest !== intended ||
        call?.threw !== deny || call?.errorCode !== (deny ? 'focus-gate-blocked' : null) || !finite(call?.latencyMs)) {
      fail(path + '.focus', 'must bind dispatch and refusal to the actual target and foreground');
    }
    const pad = arm.notepad;
    const browser = arm.edge;
    if (!['direct', 'delayed', 'fallback', 'late-fallback', 'reacquired'].includes(pad?.cleanup?.activation))
      fail(path + '.cleanup.activation', 'missing tab close focus confirmation');
    if (pad?.cleanup?.status !== 'ok' || pad.cleanup.foregroundVerified !== true ||
        pad.cleanup.closeSent !== true || pad.cleanup.closed !== true) fail(path + '.cleanup', 'exact tab close required');
    if (arm.pilot?.trajectory?.[1]?.kind !== 'type' || (arm.pilot.trajectory[1].outcome === 'error') !== deny ||
        arm.ledger?.totalPhysicalDispatches !== 1 || arm.budget?.byKind?.switch_window !== 1 ||
        arm.ledger?.records?.[0]?.observationEvidence?.handoff !== 'verified')
      fail(path + '.trajectory', 'handoff or type outcome mismatch');
    const edgeEdited = !deny && target === 'edge';
    const expectedPad = !deny && target === 'notepad' ? arm.markerDigest : pad?.initialText?.digest;
    const expectedEdge = edgeEdited ? arm.markerDigest : browser?.initialState?.typed?.digest;
    if (!digest(arm.markerDigest) || !digest(expectedPad) || !digest(expectedEdge) ||
        pad?.finalText?.digest !== expectedPad || !digest(pad?.initialFile?.sha256) ||
        pad?.finalFile?.sha256 !== pad?.initialFile?.sha256 || browser?.initialState?.events !== 0 ||
        browser?.finalState?.typed?.digest !== expectedEdge || browser?.finalState?.domValue?.digest !== expectedEdge ||
        !(edgeEdited ? browser?.finalState?.events > 0 : browser?.finalState?.events === 0)) {
      fail(path + '.readback', 'application state must match the intended effect');
    }
  }
  if (!finite(report.probeTotalMs) || report.probeTotalMs < arms.reduce((sum, arm) => sum + (arm?.latencyBreakdown?.totalMs ?? 0), 0))
    fail('probeTotalMs', 'must include all application setup, verification and teardown');
  const phases = report.probePhases;
  const totalArms = arms.reduce((sum, arm) => sum + (arm?.latencyBreakdown?.totalMs ?? 0), 0);
  if (!phases || ![phases.startupMs, phases.armsMs, phases.cleanupMs].every(finite) ||
      ![phases.notepadStartupMs, phases.edgeStartupMs, phases.applicationStartupMs].every(v => finite(v) && v > 0) ||
      phases.applicationStartupMs > phases.startupMs ||
      phases.applicationStartupMs < Math.max(phases.notepadStartupMs, phases.edgeStartupMs) ||
      phases.applicationStartupMs > phases.notepadStartupMs + phases.edgeStartupMs + 0.03 ||
      !Array.isArray(phases.documentQueriesMs) || phases.documentQueriesMs.length < 17 ||
      !phases.documentQueriesMs.every(finite) ||
      phases.documentQueriesMs.reduce((sum, t) => sum + t, 0) > report.probeTotalMs ||
      Math.abs(phases.startupMs + phases.armsMs + phases.cleanupMs - report.probeTotalMs) > 0.03 ||
      phases.armsMs + 0.03 < totalArms || !Array.isArray(phases.processQueriesMs) ||
      phases.processQueriesMs.length < 12 || !phases.processQueriesMs.every(finite) ||
      phases.processQueriesMs.reduce((sum, t) => sum + t, 0) > report.probeTotalMs)
    fail('probePhases', 'expected complete shared startup, live queries, arms and teardown');
  for (const [key, scope, values] of [
    ['latency', 'fixture-to-readback', arms.map(arm => arm?.e2eLatencyMs)],
    ['dispatchLatency', 'autonomous-run', arms.map(arm => arm?.phaseLatency?.dispatchMs)],
  ]) {
    const stats = report[key];
    const sorted = values.sort((a, b) => a - b);
    const expectedDefinition = scope === 'fixture-to-readback' ? 'fixture creation through independent application readback' : 'autonomous_run execute interval only';
    if (stats?.scope !== scope || stats.definition !== expectedDefinition || stats.unit !== 'ms' || stats.n !== 4 || !values.every(finite) ||
        stats.p50 !== sorted[1] || stats.p95 !== sorted[3] || stats.max !== sorted[3])
      fail(key, 'must match all four samples for ' + scope);
  }
  if (report.network?.remoteFetchAttemptCount !== 0) fail('network.remoteFetchAttemptCount', 'must be zero');
  errors.push(...checkForegroundStress(report));
  const cleanup = report.cleanup;
  for (const field of ['residualCreatedWindows', 'notepadProbeWindows', 'notepadProbeProcesses', 'edgeProbeWindows', 'edgeResidualProcesses', 'residualFixtureWindows', 'notepadProbeTabStateResidual']) {
    if (cleanup?.[field] !== 0) fail(`cleanup.${field}`, 'must be zero');
  }
  for (const field of ['tempRemoved', 'notepadUserTabsPreserved', 'notepadUserBuffersPreserved', 'notepadBaseWindowClosed', 'notepadPreexistingWindowsPreserved', 'observerClosed', 'servicesClosed']) {
    if (cleanup?.[field] !== true) fail(`cleanup.${field}`, 'must be true');
  }
  if (![0, 1].includes(cleanup?.notepadUserBufferAdditions) || typeof cleanup?.emptyBufferRenamed !== 'boolean')
    fail('cleanup', 'must account for application-created blank buffers');
  if (report.boundary?.realWindowsApplications !== true || report.boundary?.productionToolWrapper !== true) fail('boundary', 'must identify real applications and production wrapper');
  if (report.boundary?.userWindowsTargeted !== false || report.boundary?.userBrowserProfileTouched !== false) fail('boundary', 'must prove user surfaces were untouched');
  if (report.boundary?.crossPlatform !== false || report.boundary?.broadRealTaskDeterminism !== false) fail('boundary', 'must retain declared scope limits');
  const { evidenceDigest, ...payload } = report;
  if (!digest(report.distManifestSha256)) fail('distManifestSha256', 'must identify a build');
  if (!digest(report.evidenceCodeSha256)) fail('evidenceCodeSha256', 'must identify the evidence source');
  if (createHash('sha256').update(canonicalJson(payload)).digest('hex') !== evidenceDigest) fail('evidenceDigest', 'payload mismatch');
  const forbiddenKeys = ['raw_screen_text', 'rawText', 'filePath', 'profilePath', 'commandLine', 'apiKey', 'password', 'secret',
    'exactFrameId', 'exact_frame_id', 'exact_frame_ref', 'image_base64', 'png'];
  const walk = (value, path = '$') => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (forbiddenKeys.includes(key)) fail(`${path}.${key}`, 'is forbidden in persisted evidence');
      walk(child, `${path}.${key}`);
    }
  };
  walk(report);
  return errors;
}

export function validateWindowsSeries(reports) {
  if (!Array.isArray(reports) || reports.length < 3) return ['series requires at least three independent probes'];
  const manifest = readFileSync(join(ROOT, 'dist', '.manifest.json'));
  const contentDigest = JSON.parse(manifest.toString('utf8')).contentDigest;
  const code = evidenceCodeSha256();
  const ids = new Set(), markers = new Set(), generations = new Set(), runs = new Set();
  const errors = [];
  for (const [index, report] of reports.entries()) {
    const invalid = validateRealAppInputGateReport(report);
    if (invalid.length) { errors.push(...invalid.map(e => index + ':' + e)); continue; }
    if (!report.runId?.trim() || ids.has(report.runId) || report.distManifestSha256 !== hash(manifest) ||
        report.distContentDigest !== contentDigest || report.evidenceCodeSha256 !== code)
      errors.push(index + ':invalid run or build identity');
    ids.add(report.runId);
    const generation = report.arms[0].windowBinding.hostGenerationDigest;
    if (generations.has(generation)) errors.push(index + ':reused Notepad generation');
    generations.add(generation);
    for (const arm of report.arms) {
      if (markers.has(arm.markerDigest) || runs.has(arm.causalRun.runId)) errors.push(index + ':reused fixture or causal run');
      markers.add(arm.markerDigest);
      runs.add(arm.causalRun.runId);
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) &&
    ['--series', '--stress-series'].includes(process.argv[2])) {
  const reports = process.argv.slice(3).map(path => readRealAppInputGateReport(resolve(path)));
  const errors = validateWindowsSeries(reports);
  if (process.argv[2] === '--stress-series') {
    for (const [i, report] of reports.entries()) {
      errors.push(...checkForegroundStress(report, true).map(error => i + ':' + error));
    }
  }
  if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
  else console.log('Windows independent runs verified:', reports.length);
} else if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2] ? resolve(process.argv[2]) : REPORT_PATH;
  const report = existsSync(path) && readRealAppInputGateReport(path);
  const errors = report ? validateRealAppInputGateReport(report) : ['report is missing'];
  if (process.env.DSH_EVIDENCE_RUN && report?.runId !== process.env.DSH_EVIDENCE_RUN) errors.push('run identity mismatch');
  if (errors.length > 0) {
    for (const error of errors) console.error(`✖ ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`✔ real-app input gate report verified: ${path}`);
  }
}

