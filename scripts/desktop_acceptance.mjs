// Only called after admission. Per-fault samples are retained in process order.
// Do not pool distinct applications, clocks or deliberately injected faults.
import { createHash } from 'node:crypto';

function nativeTimings({ platform, native, nativeRepeats }) {
  if (platform === 'win32') {
    return { scope: native.latency.scope, probeTotalMs: native.probeTotalMs,
      edgeStartupMs: native.probePhases.edgeStartupMs,
      notepadStartupMs: native.probePhases.notepadStartupMs,
      applicationStartupMs: native.probePhases.applicationStartupMs,
      startupMs: native.probePhases.startupMs,
      startupAndReadbackMs: Number(native.arms.reduce((sum, arm) => sum + arm.e2eLatencyMs, native.probePhases.startupMs).toFixed(2)),
      windows: Object.fromEntries(native.arms.map(arm => [arm.name, arm.windowPreparation])),
      captures: Object.fromEntries(native.arms.map(arm => [arm.name, {
        observations: arm.captures.length, reused: arm.captures.filter(row => row.reused).length,
        payloadBytes: arm.captures.reduce((sum, row) => sum + row.payloadBytes, 0),
      }])),
      armsMs: Object.fromEntries(native.arms.map(arm => [arm.name, arm.e2eLatencyMs])) };
  }
  if (platform === 'linux') {
    const samples = [native, ...nativeRepeats];
    return { scope: native.editors[0].phaseLatency.scope,
      editors: Object.fromEntries(native.editors.map(({ editor }) => {
        const rows = samples.map(sample => sample.editors.find(item => item.editor === editor));
        return [editor, { readbackMs: rows.map(item => item.latencyMs), sessionMs: rows.map(item => item.sessionMs) }];
      })) };
  }
  return { scope: native.phaseLatency.scope,
    textEditMs: [native.latencyMs, ...nativeRepeats.map(row => row.platforms[2].latencyMs)] };
}

function summarize(batch) {
  const suites = [batch.long, ...batch.repeats];
  const scenarios = suites.flatMap(r => [r.resume, ...r.controls, r.cold, r.concurrent, r.browserCold]);
  const recovery = {};
  for (const { fault, decision, latency } of scenarios) {
    recovery[fault] ??= { decision, crashToDecisionMs: [] };
    recovery[fault].crashToDecisionMs.push(latency.crashToDecisionMs);
  }
  return {
    native: nativeTimings(batch), securityRestart: batch.restart.status,
    suiteMs: suites.map(r => r.suiteMs), editsPerScenario: batch.long.edits,
    settled: scenarios.filter(item => item.decision === 'settled').length,
    held: scenarios.filter(item => item.decision === 'hold').length,
    additionalSaveAttemptsDuringRecovery: scenarios.reduce((n, item) => n + item.attemptsAfter - item.attemptsBefore, 0),
    recovery,
  };
}

export function desktopAcceptance(batches, entries) {
  const { runId, distManifestSha256, evidenceCodeSha256 } = batches[0].cross;
  const hosts = Object.fromEntries(batches.map(batch => [batch.platform, summarize(batch)]));
  const missing = ['win32', 'linux', 'darwin'].filter(host => !Object.hasOwn(hosts, host));
  const receiptSha256 = Object.fromEntries(Array.from(entries, ([path, bytes]) =>
    [path, createHash('sha256').update(bytes).digest('hex')]));
  return { schema: 1, status: missing.length ? 'PARTIAL' : 'PASS', missing,
    runId, distManifestSha256, evidenceCodeSha256, hosts, receiptSha256 };
}
