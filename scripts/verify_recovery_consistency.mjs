// Additional cross-checks after the report and repetition validators have
// verified their schemas, digests, ordered actions, fault outcomes and counts.
function checkRestart(report, path, errors) {
  const { restart, crashLockRecovery, tamperRejection, rollbackRejection } = report ?? {};
  const trusted = [restart?.first, restart?.second, restart?.third, crashLockRecovery?.recovered];
  const incidents = [...trusted, tamperRejection?.restart, rollbackRejection?.restart];
  if (!restart?.incidentDigest || incidents.some(row => row?.incidentDigest !== restart.incidentDigest))
    errors.push(path + ':incident-mismatch');
  if (trusted.some(row => row?.appendError !== null)) errors.push(path + ':unexpected-append-error');
}

function checkTiming(item, path, errors) {
  let elapsed = 0;
  for (const name of ['grounding', 'dispatch', 'verification']) {
    const { n, p50, p95, totalMs } = item.phaseLatency?.[name] ?? {};
    // The probe reports nearest-rank quantiles. Non-negative durations
    // below i may all be zero, but the two upper ranges have these minima.
    const i = Math.ceil(n * 0.5) - 1;
    const j = Math.ceil(n * 0.95) - 1;
    const minimum = (j - i) * p50 + (n - j) * p95;
    if (!(totalMs + 0.001 >= minimum)) errors.push(path + '.' + name + ':impossible-quantiles');
    elapsed += totalMs;
  }
  // The 70 sequential samples arrive before the final dispatch.
  const { editAndControllerMs } = item.latency ?? {};
  if (!(elapsed <= editAndControllerMs + 0.05))
    errors.push(path + ':phases-exceed-controller-time');
}

const validPid = value => Number.isSafeInteger(value) && value > 0;

function checkLong(report, path, seen, errors) {
  const controls = Array.isArray(report?.controls) ? report.controls : [];
  const scenarios = [report?.resume, ...controls, report?.cold, report?.concurrent, report?.browserCold];
  for (const [index, item] of scenarios.entries()) {
    const at = path + '.scenario.' + index;
    if (!Array.isArray(item?.orderedLifecycleIds)) {
      errors.push(at + ':missing-lifecycles');
      continue;
    }
    for (const id of item.orderedLifecycleIds) {
      if (seen.has(id)) errors.push(at + ':reused-lifecycle');
      seen.add(id);
    }
    const app = item.application;
    const restarted = ['cold', 'concurrent', 'browser-cold'].includes(item.fault);
    if (restarted ? (!validPid(app?.previousPid) || !validPid(app?.newPid) ||
        app.previousPid === app.newPid || app.samePort !== true) : app !== undefined)
      errors.push(at + ':application-restart-mismatch');
    if ((item.fault !== 'concurrent' && (item.writerRejected !== undefined || item.concurrent !== undefined)) ||
        (item.fault !== 'cold' && item.secondCrash !== undefined) ||
        (item.fault !== 'browser-cold' && item.browserRestart !== undefined) ||
        (item.decision === 'settled' && item.reason !== undefined))
      errors.push(at + ':contradictory-fault');
    checkTiming(item, at, errors);
  }
}

export function validateRecoveryConsistency(batches) {
  if (!Array.isArray(batches) || batches.length === 0) return ['recovery:missing-batches'];
  const errors = [];
  const seen = new Set();
  for (const batch of batches) {
    const { platform, restart, long, repeats } = batch ?? {};
    if (!['win32', 'linux', 'darwin'].includes(platform) || !Array.isArray(repeats)) {
      errors.push('recovery:invalid-batch');
      continue;
    }
    checkRestart(restart, platform + '.restart', errors);
    for (const [i, report] of [long, ...repeats].entries())
      checkLong(report, platform + '.long.' + i, seen, errors);
  }
  return [...new Set(errors)];
}
