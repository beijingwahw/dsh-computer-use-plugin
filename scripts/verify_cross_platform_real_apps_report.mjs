#!/usr/bin/env node
import { isDeepStrictEqual } from 'node:util';
import { textEditFields, textEditBundles } from '../bench/textEditIdentity.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { validateMacPreflightReport } from './verify_macos_preflight_report.mjs';
import { validateMacTextEditReport } from './verify_macos_textedit_report.mjs';
import { validateRealAppInputGateReport } from './verify_real_app_input_gate_report.mjs';
import { validateLinuxEditorReceipt, validateLinuxNativeEditorMatrixReport } from './verify_linux_native_editor_matrix_report.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPORT_PATH = join(ROOT, 'bench', 'evidence', 'cross-platform-real-apps', 'report.json');
export function readCrossPlatformRealAppsReport(reportPath = REPORT_PATH) {
  return JSON.parse(readFileSync(reportPath, 'utf8'));
}

const modes = {
  win32: 'delegated-full-input-gate',
  linux: 'native-linux-editor-input-gate',
  darwin: 'native-textedit-applescript-input-gate',
};
const expected = Object.keys(modes);
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const finite = value => Number.isFinite(value) && value >= 0;
const passes = (checks, keys) => keys.every(key => checks?.[key] === true) && Object.values(checks).every(x => x === true);

export function validateWindowsInputBinding(report, native) {
  const errors = validateRealAppInputGateReport(native);
  const item = report?.platforms?.[0];
  if (report?.host?.platform !== 'win32' || report.status !== 'PASS' || item?.platform !== 'win32' ||
      native?.platform !== 'win32' || native.status !== 'PASS' || !digest(native.evidenceDigest) ||
      item.sourceEvidenceDigest !== native.evidenceDigest || item.probeTotalMs !== native.probeTotalMs ||
      item.emptyBufferRenamed !== native.cleanup?.emptyBufferRenamed ||
      ['scope', 'definition', 'n', 'unit', 'p50', 'p95', 'max'].some(key => item.latency?.[key] !== native.latency?.[key]))
    errors.push('windowsInput:source mismatch');
  for (const key of ['runId', 'distManifestSha256', 'evidenceCodeSha256'])
    if (!report?.[key] || report[key] !== native?.[key]) errors.push('windowsInput:' + key + ' mismatch');
  return errors;
}

function checkInput(item, nativeRequired, fail, report) {
  const p = item.platform;
  if (item.inputGateExecuted !== true) fail(p + '.inputGateExecuted', 'execution required');
  if (p === 'win32') {
    const t = item.latency;
    if (item.mode !== modes.win32 || !digest(item.sourceEvidenceDigest) || t?.scope !== 'fixture-to-readback' || t.n !== 4 || t.unit !== 'ms' ||
        ![t.p50, t.p95, t.max].every(finite) || t.p50 > t.p95 || t.p95 !== t.max || !finite(item.probeTotalMs) ||
        item.probeTotalMs < t.max || typeof item.emptyBufferRenamed !== 'boolean')
      fail(p + '.mode', 'four-arm Windows report binding required');
    return;
  }
  if (!digest(item.expectedTextDigest) || item.observedTextDigest !== item.expectedTextDigest)
    fail(p + '.readback', 'expected and observed marker must agree');
  if (!nativeRequired && item.mode === 'native-browser-cdp-input-oracle') {
    if (!passes(item.inputGateArms, ['focusRequested', 'cdpInputDispatched', 'independentPageEvent', 'domReadback']) ||
        !finite(item.latency?.inputMs) || item.latency?.scope !== 'browser-fixture-to-readback' || item.latency?.definition !== 'isolated page creation through independent DOM readback' || !digest(item.pageTitleDigest) || !digest(item.browserDigest) || !item.nativeUnavailable)
      fail(p + '.inputGateArms', 'browser oracle needs independent event and DOM evidence');
    const phase = item.phaseLatency;
    if (phase?.scope !== 'browser-fixture-to-readback' || phase.definition !== 'isolated page creation through independent DOM readback' ||
        !['groundingMs', 'dispatchMs', 'verificationMs', 'totalMs'].every(key => finite(phase[key])) ||
        Math.abs(phase.totalMs - item.latency?.inputMs) > 0.006 ||
        Math.abs(phase.totalMs - phase.groundingMs - phase.dispatchMs - phase.verificationMs) > 0.0021)
      fail(p + '.phaseLatency', 'grounding, dispatch and verification timing required');
    return;
  }
  if (item.mode !== modes[p] || !digest(item.appDigest) || !finite(item.latencyMs))
    fail(p + '.mode', 'native application and measurement required for this host');
  if (p === 'linux') {
    for (const error of validateLinuxEditorReceipt(item, item.capabilities?.textEditor)) fail(p + '.checks', error);
  } else if (p === 'darwin') {
    const editor = item.capabilities?.textEditor;
    if (item.capabilities?.gui !== true || !textEditBundles.includes(editor) ||
        item.appDigest !== createHash('sha256').update(editor).digest('hex'))
      fail(p + '.capabilities', 'active GUI and TextEdit application binding required');
    const receipt = item.textEditReceipt;
    const errors = validateMacTextEditReport(receipt, { expectedRunId: report.runId, preflight: item.macPreflight });
    if (errors.length || receipt?.status !== 'PASS' || !item.macPreflight ||
        receipt.runId !== report.runId || receipt.distManifestSha256 !== report.distManifestSha256 ||
        receipt.evidenceCodeSha256 !== report.evidenceCodeSha256 || receipt.evidenceDigest !== item.textEditEvidenceDigest)
      fail(p + '.textEditReceipt', 'independent TextEdit receipt must validate and match the preflight and host');
    for (const key of textEditFields) {
      if (!isDeepStrictEqual(item[key], receipt?.[key])) {
        const label = key === 'checks' ? 'cleanup' : key === 'latencyMs' ? 'phaseLatency' : key;
        fail(p + '.' + label, 'differs from textEditReceipt');
      }
    }
  }
}

function checkEnvironment(item, fail) {
  const environment = item.environment;
  if (environment === undefined) return;
  if (!environment || environment.schema !== 1 || !['READY', 'DEGRADED', 'BLOCKED'].includes(environment.status) ||
      !Array.isArray(environment.required) || !Array.isArray(environment.missing) || !Array.isArray(environment.degradations) ||
      !environment.facts || typeof environment.facts !== 'object' || Array.isArray(environment.facts)) {
    fail(item.platform + '.environment', 'invalid weak-environment matrix');
    return;
  }
  if (Object.values(environment.facts).some(value => typeof value !== 'boolean'))
    fail(item.platform + '.environment.facts', 'facts must be boolean-only');
  const network = environment.networkBoundary;
  if (network !== undefined && (!network || network.schema !== 1 ||
      typeof network.loopbackOnly !== 'boolean' || typeof network.defaultRouteAbsent !== 'boolean' ||
      typeof network.networkDisabled !== 'boolean' || network.externalNetworkProbed !== false ||
      typeof network.evidence !== 'string'))
    fail(item.platform + '.environment.networkBoundary', 'invalid read-only network boundary evidence');
  if (network?.networkDisabled === true && (!network.loopbackOnly || !network.defaultRouteAbsent))
    fail(item.platform + '.environment.networkBoundary', 'networkDisabled requires loopback-only and no default route');
  if (environment.status === 'READY' && environment.missing.length !== 0)
    fail(item.platform + '.environment', 'READY cannot have missing prerequisites');
  if (environment.status === 'BLOCKED' && item.status === 'PASS')
    fail(item.platform + '.environment', 'PASS cannot be backed by blocked environment');
}

export function validateCrossPlatformRealAppsReport(report, requireNative = false) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.schema !== 1) fail('schema', 'must be 1');
  if (!digest(report.distManifestSha256)) fail('distManifestSha256', 'missing build identity');
  if (!digest(report.evidenceCodeSha256)) fail('evidenceCodeSha256', 'missing evidence source identity');
  if (!['PASS', 'SKIP'].includes(report.status)) fail('status', 'must be PASS or SKIP');
  if (!Array.isArray(report.platforms) || report.platforms.length !== 3) fail('platforms', 'must contain win32,linux,darwin');
  const platforms = Array.isArray(report.platforms) ? report.platforms : [];
  if (JSON.stringify(platforms.map(item => item?.platform)) !== JSON.stringify(['win32', 'linux', 'darwin'])) fail('platforms.order', 'must be deterministic');
  const current = report.host?.platform;
  const merged = current === 'multi' && report.boundary?.currentHostOnly === false;
  if (report.boundary?.inputGateRequiredForPass !== true || (!merged && (
      report.boundary?.currentHostOnly !== true || !expected.includes(current) ||
      platforms.find(item => item?.platform === current)?.status !== report.status)))
    fail('host', 'single host status must match the current entry');
  if (report.runId !== undefined && (typeof report.runId !== 'string' || !report.runId.trim()))
    fail('runId', 'invalid run identity');
  if ((merged || requireNative) && report.status !== 'PASS') fail('status', 'native PASS required');
  if (merged && (!Array.isArray(report.sourceReports) || report.sourceReports.length !== 3))
    fail('sourceReports', 'three ordered source reports required');
  if (merged) {
    const preflightErrors = validateMacPreflightReport(report.macPreflight);
    if (preflightErrors.length || report.macPreflight?.status !== 'PASS' ||
        report.macPreflight.runId !== report.runId ||
        report.macPreflight.distManifestSha256 !== report.distManifestSha256 ||
        report.macPreflight.evidenceCodeSha256 !== report.evidenceCodeSha256 ||
        typeof report.macPreflight.evidenceDigest !== 'string' ||
        createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(report.macPreflight)
          .filter(([key]) => key !== 'evidenceDigest'))), 'utf8').digest('hex') !== report.macPreflight.evidenceDigest)
      fail('macPreflight', 'merged report must carry a passing bound macOS preflight receipt');
    const macItem = platforms[2];
    if (!macItem?.textEditReceipt || !isDeepStrictEqual(report.macTextEdit, macItem.textEditReceipt))
      fail('macTextEdit', 'merged report must carry the original TextEdit receipt');
    if (JSON.stringify(macItem?.macPreflight) !== JSON.stringify(Object.fromEntries(
      Object.entries(report.macPreflight ?? {}).filter(([key]) => key !== 'evidenceDigest'))))
      fail('macPreflight', 'merged preflight differs from the original host receipt');
    const matrix = report.linuxNativeMatrix;
    const matrixErrors = validateLinuxNativeEditorMatrixReport(matrix);
    if (matrixErrors.length || matrix.runId !== report.runId ||
        matrix.distManifestSha256 !== report.distManifestSha256 ||
        matrix.evidenceCodeSha256 !== report.evidenceCodeSha256)
      fail('linuxNativeMatrix', 'merged report must carry a valid bound Linux editor matrix');
  }
  for (const [i, item] of platforms.entries()) {
    const p = expected[i];
    if (!item || item.platform !== p || !p) continue;
    if (merged) {
      const source = report.sourceReports?.[i];
      if (source?.platform !== p || !digest(source.evidenceDigest) || item.provenance?.hostPlatform !== p ||
          item.provenance?.reportDigest !== source.evidenceDigest || source.distManifestSha256 !== report.distManifestSha256 ||
          source.evidenceCodeSha256 !== report.evidenceCodeSha256)
        fail(p + '.provenance', 'source mismatch');
      const pair = report.durabilityEvidence?.[p];
      if (pair?.restartStatus !== 'PASS' || pair?.longHorizonStatus !== 'PASS' ||
          !digest(pair.restartEvidenceDigest) || !digest(pair.longHorizonEvidenceDigest) ||
          pair.distManifestSha256 !== report.distManifestSha256 || pair.evidenceCodeSha256 !== report.evidenceCodeSha256 || !finite(pair.recoveryLatency?.totalMs))
        fail('durabilityEvidence.' + p, 'restart and long-horizon receipts required');
    }
    if (!merged && p !== current && (item.status !== 'SKIP' || item.reason !== 'non-host-platform'))
      fail(p + '.status', 'non-host must skip');
    if (item.status === 'SKIP' && !merged) {
      if (item.inputGateExecuted !== false || typeof item.reason !== 'string' || !item.reason.trim() ||
          item.mode !== undefined || item.checks !== undefined) fail(p + '.mode', 'skip must not claim execution');
      continue;
    }
    if (item.status !== 'PASS') fail(p + '.status', 'must pass');
    checkEnvironment(item, fail);
    checkInput(item, merged || requireNative, fail, report);
    if (p === 'darwin' && item.macPreflight &&
        (item.macPreflight.runId !== report.runId || item.macPreflight.distManifestSha256 !== report.distManifestSha256 ||
         item.macPreflight.evidenceCodeSha256 !== report.evidenceCodeSha256))
      fail(p + '.macPreflight.provenance', 'preflight must bind run, build and evidence source identities');
  }
  const nonWindowsPass = platforms.some(item => item?.platform !== 'win32' && item?.status === 'PASS' && item?.inputGateExecuted === true);
  if (report.boundary?.nonWindowsInputGatePending !== !nonWindowsPass) {
    fail('boundary.nonWindowsInputGatePending', 'must reflect verified non-Windows gate execution');
  }
  if (report.boundary?.crossPlatform !== true || report.boundary?.userBrowserProfileTouched !== false) fail('boundary', 'must declare cross-platform scope and untouched browser profiles');
  const calculated = createHash('sha256').update(JSON.stringify({ ...report, evidenceDigest: null })).digest('hex');
  if (calculated !== report.evidenceDigest) fail('evidenceDigest', 'payload mismatch');
  const forbidden = ['raw_screen_text', 'rawText', 'filePath', 'profilePath', 'commandLine', 'apiKey', 'password', 'secret'];
  const walk = (value, path = '$') => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.includes(key)) fail(`${path}.${key}`, 'forbidden evidence field');
      walk(child, `${path}.${key}`);
    }
  };
  walk(report);
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [, , path, option] = process.argv;
  const reportPath = path ? resolve(path) : REPORT_PATH;
  const report = existsSync(reportPath) && readCrossPlatformRealAppsReport(reportPath);
  const errors = report ? validateCrossPlatformRealAppsReport(report, option === '--require-native') : ['report is missing'];
  if (option === '--require-native' && report?.host?.platform !== process.platform) errors.push('current runner host mismatch');
  if (process.env.DSH_EVIDENCE_RUN && report?.runId !== process.env.DSH_EVIDENCE_RUN) errors.push('run identity mismatch');
  if (errors.length) {
    for (const error of errors) console.error(`✖ ${error}`);
    process.exitCode = 1;
  } else console.log(`✔ cross-platform real-app report verified: ${reportPath}`);
}
