// ΑΚΜΗ-2 forensic evidence gate.
// Validate the persisted real-desktop report without contacting a desktop.
// The gate checks that latency claims are structurally complete, quantiles are
// monotonic, the production adapter scope is explicit, and secret/pixel-bearing
// fields never enter the report. It deliberately does not invent a pass result
// when the report is absent or malformed.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_REPORT = resolve(ROOT, 'python_service', 'akme_forensics_report.json');
const REQUIRED_ADAPTER_SAMPLES = Object.freeze([
  'health_fresh',
  'screenshot_png',
  'screenshot_meta',
  'hit_test',
  'cursor',
  'physical_input_motion',
]);
const FORBIDDEN_KEY = /(?:image[_-]?base64|raw[_-]?(?:screen|pixel)|window[_-]?title|screen[_-]?text|cap[_-]?token|secret|key[_-]?path|password|access[_-]?token)/i;

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function walkForbidden(value, path = '$', errors = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkForbidden(item, `${path}[${index}]`, errors));
    return errors;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const next = `${path}.${key}`;
      if (FORBIDDEN_KEY.test(key)) errors.push(`forbidden field ${next}`);
      walkForbidden(item, next, errors);
    }
  }
  return errors;
}

function validateQuantiles(value, label, errors, { allowEmpty = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${label} must be an object`);
    return;
  }
  if (!Number.isSafeInteger(value.n) || value.n < 0) {
    errors.push(`${label}.n must be a non-negative integer`);
    return;
  }
  if (value.n === 0 && allowEmpty) {
    if (value.latency_ms !== null) errors.push(`${label}.latency_ms must be null when n=0`);
    return;
  }
  const stats = value.latency_ms;
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) {
    errors.push(`${label}.latency_ms missing`);
    return;
  }
  if (stats.n !== value.n) errors.push(`${label}.latency_ms.n must equal sample count`);
  for (const key of ['min', 'median', 'p95', 'max']) {
    if (!finiteNonNegative(stats[key])) errors.push(`${label}.latency_ms.${key} must be finite and non-negative`);
  }
  if (['min', 'median', 'p95', 'max'].every(key => finiteNonNegative(stats[key]))) {
    if (!(stats.min <= stats.median && stats.median <= stats.p95 && stats.p95 <= stats.max)) {
      errors.push(`${label}.latency_ms quantiles are not monotonic`);
    }
  }
}

export function validateForensicsReport(report) {
  const errors = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return ['report must be an object'];
  }
  if (report.schema !== 'akme-forensics/3') errors.push('schema must be akme-forensics/3');
  if (report.scope !== 'read-only-screen-half') errors.push('scope must be read-only-screen-half');
  const adapter = report.production_adapter;
  if (!adapter || adapter.enabled !== true) errors.push('production_adapter.enabled must be true');
  if (adapter?.scope !== 'createPhysicalExecution→HTTP→dsh_physical→Windows desktop') {
    errors.push('production_adapter.scope must identify the production desktop chain');
  }
  const samples = adapter?.samples;
  if (!samples || typeof samples !== 'object' || Array.isArray(samples)) {
    errors.push('production_adapter.samples missing');
  } else {
    for (const name of REQUIRED_ADAPTER_SAMPLES) {
      if (!Object.hasOwn(samples, name)) errors.push(`missing adapter sample ${name}`);
    }
    for (const name of ['health_fresh', 'screenshot_png', 'screenshot_meta', 'hit_test', 'cursor']) {
      if (samples[name] !== undefined) validateQuantiles(samples[name], `adapter.${name}`, errors);
    }
    for (const name of ['hit_test_serial4', 'hit_test_batch']) {
      if (samples[name] !== undefined) validateQuantiles(samples[name], `adapter.${name}`, errors);
    }
    if (samples.hit_test_serial4 && samples.hit_test_batch
        && samples.hit_test_serial4.latency_ms && samples.hit_test_batch.latency_ms
        && finiteNonNegative(samples.hit_test_serial4.latency_ms.p95)
        && finiteNonNegative(samples.hit_test_batch.latency_ms.p95)
        && samples.hit_test_batch.latency_ms.p95 > samples.hit_test_serial4.latency_ms.p95) {
      errors.push('adapter.hit_test_batch.p95 must not exceed serial4 p95');
    }
    if (samples.physical_input_motion !== undefined) {
      validateQuantiles(samples.physical_input_motion, 'adapter.physical_input_motion', errors, { allowEmpty: true });
      const enabled = adapter.input_motion_enabled === true;
      const count = samples.physical_input_motion.n;
      if (enabled !== (count > 0)) errors.push('input_motion_enabled disagrees with physical_input_motion sample count');
    }
  }
  if (!report.env || typeof report.env !== 'object' || typeof report.env.ts !== 'string' || !Number.isFinite(Date.parse(report.env.ts))) {
    errors.push('env.ts must be a valid ISO timestamp');
  }
  if (!report.samples || typeof report.samples !== 'object' || Array.isArray(report.samples)) {
    errors.push('samples missing');
  } else {
    for (const [name, entry] of Object.entries(report.samples)) {
      if (entry && typeof entry === 'object' && entry.latency_ms && entry.n !== undefined) {
        validateQuantiles(entry, `samples.${name}`, errors, { allowEmpty: true });
      }
    }
  }
  walkForbidden(report, '$', errors);
  return errors;
}

export function readForensicsReport(path = DEFAULT_REPORT) {
  const resolved = resolve(path);
  if (!existsSync(resolved)) throw new Error(`report not found: ${resolved}`);
  try {
    return JSON.parse(readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw new Error(`report is not valid JSON: ${error?.message ?? error}`);
  }
}

function invoked() {
  return process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
}

if (invoked()) {
  const flag = process.argv.indexOf('--report');
  const reportPath = flag >= 0 ? process.argv[flag + 1] : DEFAULT_REPORT;
  if (flag >= 0 && !reportPath) {
    console.error('[forensics-gate] --report requires a path');
    process.exitCode = 2;
  } else {
    try {
      const errors = validateForensicsReport(readForensicsReport(reportPath));
      if (errors.length) {
        console.error(`[forensics-gate] FAIL ${errors.length} issue(s)`);
        for (const error of errors) console.error(`- ${error}`);
        process.exitCode = 1;
      } else {
        console.log(`[forensics-gate] PASS ${resolve(reportPath)}`);
      }
    } catch (error) {
      console.error(`[forensics-gate] FAIL ${error?.message ?? error}`);
      process.exitCode = 1;
    }
  }
}
