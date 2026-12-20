import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readForensicsReport, validateForensicsReport } from '../scripts/verify_forensics_report.mjs';

test('forensics report gate accepts the persisted production evidence', () => {
  assert.deepEqual(validateForensicsReport(readForensicsReport()), []);
});

test('forensics report gate rejects non-monotonic quantiles and sample drift', () => {
  const report: any = structuredClone(readForensicsReport());
  report.production_adapter.samples.screenshot_png.latency_ms.p95 = 1;
  report.production_adapter.samples.screenshot_png.latency_ms.n = 99;
  const errors = validateForensicsReport(report);
  assert.ok(errors.some((item) => item.includes('adapter.screenshot_png.latency_ms.n')));
  assert.ok(errors.some((item) => item.includes('quantiles are not monotonic')));
});

test('forensics report gate rejects input-mode mismatch and sensitive fields', () => {
  const report: any = structuredClone(readForensicsReport());
  report.production_adapter.input_motion_enabled = false;
  report.production_adapter.samples.physical_input_motion.n = 1;
  report.production_adapter.samples.physical_input_motion.latency_ms = { n: 1, min: 1, median: 1, p95: 1, max: 1 };
  report.raw_screen_text = 'must never be persisted';
  const errors = validateForensicsReport(report);
  assert.ok(errors.some((item) => item.includes('input_motion_enabled disagrees')));
  assert.ok(errors.some((item) => item.includes('forbidden field $.raw_screen_text')));
});

test('forensics report gate rejects a missing production chain declaration', () => {
  const report: any = structuredClone(readForensicsReport());
  report.production_adapter.scope = 'direct local stub';
  const errors = validateForensicsReport(report);
  assert.ok(errors.some((item) => item.includes('production_adapter.scope')));
});
