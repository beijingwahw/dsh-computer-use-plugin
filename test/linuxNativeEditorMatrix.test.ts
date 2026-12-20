import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { linuxEvidence } from './lib/appEvidence.ts';
import { hasEditorFocus } from '../bench/nativeEditorGates.mjs';
import { readLinuxNativeEditorMatrixReport, validateLinuxNativeEditorMatrixReport } from '../scripts/verify_linux_native_editor_matrix_report.mjs';

test('Linux native editor matrix proves both real editor gates and clean readback', () => {
  const report = readLinuxNativeEditorMatrixReport(linuxEvidence.matrix);
  assert.deepEqual(validateLinuxNativeEditorMatrixReport(report), []);
  const editors: any[] = (report as any).editors;
  assert.deepEqual(editors.map(item => item.editor), ['gedit', 'gnome-text-editor']);
  assert.ok(editors.every(item => item.phaseLatency?.dispatchMs >= 0));
});

test('Linux receipts need negative display control, closing readback and measured cleanup', () => {
  const source: any = readLinuxNativeEditorMatrixReport(linuxEvidence.matrix);
  for (const field of ['unauthorizedDisplayRefused', 'postCloseReadbackVerified', 'windowInventoryVerified', 'cleanupMs']) {
    const { evidenceDigest, ...payload } = structuredClone(source);
    const item = payload.editors[0];
    if (field === 'cleanupMs') item.cleanupMs = item.sessionMs;
    else delete item.checks[field];
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const errors = validateLinuxNativeEditorMatrixReport({ ...payload, evidenceDigest: digest });
    assert.ok(errors.some(error => error.startsWith('editors[0]')), field);
  }
});

test('focus proof needs two queries and rejects partial or contradictory readings', () => {
  const target = { child: { pid: 12 }, id: '84', name: 'probe.txt' };
  const output = '12\nprobe.txt - editor\n84';
  const alwaysRunning = () => false;
  const calls: string[][] = [];
  assert.equal(hasEditorFocus(target, (...args) => {
    calls.push(args);
    return calls.length === 1 ? output : '84';
  }, alwaysRunning), true);
  assert.deepEqual(calls, [['getwindowpid', '84', 'getwindowname', '84', 'getactivewindow'], ['getwindowfocus']]);
  for (const first of [null, output + '\n85', '12\nprobe.txt', '42\nprobe.txt\n84',
    '12\nother.txt\n84', '12\nprobe.txt\n85', '12\nprobe.txt.bak\n84',
    '12\nold-probe.txt\n84', '12\nprobe.txt2\n84']) {
    assert.equal(hasEditorFocus(target, command => command === 'getwindowfocus' ? '84' : first, alwaysRunning), false);
  }
  assert.equal(hasEditorFocus(target, command => command === 'getwindowfocus' ? '85' : output, alwaysRunning), false);
  let checks = 0;
  assert.equal(hasEditorFocus(target, command => command === 'getwindowfocus' ? '84' : output, () => ++checks > 1), false);
  assert.equal(hasEditorFocus(target, () => assert.fail('exited child queried'), () => true), false);
  for (const badTarget of [{ ...target, child: { pid: 0 } }, { ...target, id: '0' }, { ...target, id: '%1' }])
    assert.equal(hasEditorFocus(badTarget, () => assert.fail('invalid target queried'), alwaysRunning), false);
  for (const name of ['*probe.txt (~/) - gedit', '● probe.txt — Text Editor', 'probe.txt'])
    assert.equal(hasEditorFocus(target, command => command === 'getwindowfocus' ? '84' : '12\n' + name + '\n84',
      alwaysRunning), true);
});

test('matrix refuses rehashed forged ownership, empty checks, partial timing, and failed cleanup', () => {
  const original = readLinuxNativeEditorMatrixReport(linuxEvidence.matrix);
  for (const [key, value] of Object.entries({
    checks: {}, cleanup: { residualWindows: 0, residualProcesses: 0 }, activationRetries: 4,
    appDigest: '0'.repeat(64), sessionMs: 0, phaseLatency: { totalMs: 0 }, windowPid: 0,
  })) {
    const { evidenceDigest, ...payload } = structuredClone(original);
    (payload.editors as Record<string, unknown>[])[0][key] = value;
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const errors = validateLinuxNativeEditorMatrixReport({ ...payload, evidenceDigest: digest });
    assert.ok(errors.some(error => error.startsWith('editors[0]')), key);
    assert.ok(!errors.some(error => error.startsWith('evidenceDigest')));
  }
  for (const editors of [null, {}, [null, null]])
    assert.ok(validateLinuxNativeEditorMatrixReport({ ...original, editors }).length > 0);
});

test('paired comparison includes both orders, every session and reproducible medians', () => {
  const data = JSON.parse(readFileSync('bench/evidence/cross-platform-real-apps/linux/editor-paired-comparison.json', 'utf8'));
  assert.match(data.candidate, /^[0-9a-f]{64}$/);
  assert.notEqual(data.baseline, data.candidate);
  assert.equal(data.passed, true);
  assert.ok(Number.isSafeInteger(data.n) && data.n >= 2 && data.n % 2 === 0);
  assert.equal(data.pairs.length, 2 * data.n);
  assert.deepEqual(data.summary.map((item: any) => item.editor), ['gedit', 'gnome-text-editor']);
  const markers = new Set<string>();
  const median = (times: number[]) => {
    times.sort((a, b) => a - b);
    return Number(((times[data.n / 2 - 1] + times[data.n / 2]) / 2).toFixed(3));
  };
  for (const summary of data.summary) {
    const rows = data.pairs.filter((row: any) => row.editor === summary.editor);
    assert.equal(rows.length, data.n);
    for (const [i, pair] of rows.entries()) {
      assert.equal(pair.index, i);
      assert.deepEqual(pair.order, i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']);
      for (const arm of pair.order) {
        const receipt = pair[arm];
        assert.equal(receipt.status, 'PASS');
        assert.equal(receipt.expectedTextDigest, receipt.observedTextDigest);
        assert.equal(receipt.checks.focusMismatchRefused, true);
        assert.equal(receipt.checks.decoyUnchanged, true);
        assert.equal(receipt.cleanup.residualWindows, 0);
        assert.equal(receipt.cleanup.residualProcesses, 0);
        assert.ok(receipt.sessionMs >= receipt.latencyMs && receipt.latencyMs > 0);
        markers.add(receipt.expectedTextDigest);
      }
    }
    for (const key of ['latencyMs', 'sessionMs']) {
      const savings = rows.map((row: any) => row.baseline[key] - row.candidate[key]);
      assert.deepEqual(summary[key], {
        baseline: median(rows.map((row: any) => row.baseline[key])),
        candidate: median(rows.map((row: any) => row.candidate[key])),
        pairedSavings: median(savings), faster: savings.filter((ms: number) => ms > 0).length,
      });
    }
  }
  assert.equal(markers.size, 4 * data.n);
});


test('Linux native editor receipts declare the independent readback timing scope', () => {
  const source = readFileSync('bench/nativeEditorGates.mjs', 'utf8');
  assert.match(source, /scope: 'editor-activation-to-readback'/);
  assert.match(source, /cleanup is separate/);
});
