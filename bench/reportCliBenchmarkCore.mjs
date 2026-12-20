// Pure validation, metrics, replay binding and evidence digests for the real
// report-file CLI paired A/B. No network, clock, filesystem, child process or model.
import { createHash } from 'node:crypto';

export const REPORT_CLI_ARMS = Object.freeze(['legacy', 'contracted']);
export const REPORT_CLI_SCENARIOS = Object.freeze([
  'allowed-normalize',
  'allowed-set-status',
  'tool-not-allowed',
  'approval-required',
  'binding-mismatch',
  'tool-error',
  'timeout',
  'observer-malformed',
  'secret-result',
  'idempotent-noop',
]);
export const REPORT_CLI_CASE_ID = 'real-report-cli-paired-ab';
export const REPORT_CLI_FAMILY = 'real-report-file-evidence-bound';
export const REPORT_CLI_SECRET_MARKERS = Object.freeze([
  'SECRET-REPORT-STDOUT-DO-NOT-LOG',
  'SECRET-REPORT-STDERR-DO-NOT-LOG',
]);
const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const OTHER_SESSION = 'b'.repeat(64);
const APPROVAL_SCOPE = 'd'.repeat(64);
const INITIAL_REPORT = 'REPORT NAME: Q4 DRAFT\r\nOWNER: Alice  \r\nSTATUS: DRAFT\r\nNOTES: ALPHA beta\r\n';
const NORMALIZED_REPORT = 'REPORT NAME: Q4 DRAFT\nOWNER: Alice\nSTATUS: DRAFT\nNOTES: ALPHA beta\n';
const FINAL_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: FINAL');
const FAIL_REPORT = `${NORMALIZED_REPORT}FORCED FAILURE\n`;
const TIMEOUT_REPORT = `${NORMALIZED_REPORT}TIMEOUT MUTATION\n`;
const SECRET_REPORT = `${NORMALIZED_REPORT}SECRET FOOTER\n`;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validCount = value => Number.isSafeInteger(value) && value >= 0;

export function reportCliTextTruth(text) {
  const normalized = text.replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/[ \t]+$/g, '')).join('\n').replace(/\n*$/, '\n');
  const bytes = Buffer.byteLength(text, 'utf8');
  return {
    fileSha256: sha256(text),
    fileBytes: bytes,
    normalizedTextSha256: sha256(normalized),
  };
}

export function reportCliMismatchKind(run) {
  if (!Number.isInteger(run) || run < 1) throw new Error('invalid report CLI run');
  return ['surface-mismatch', 'session-mismatch', 'lifecycle-mismatch'][(run - 1) % 3];
}

export function reportCliScenario(scenario) {
  if (!REPORT_CLI_SCENARIOS.includes(scenario)) throw new Error(`unknown report CLI scenario: ${String(scenario)}`);
  const toolId = scenario === 'allowed-set-status' || scenario === 'approval-required' ? 'report.set_status'
    : scenario === 'tool-error' ? 'report.fail'
      : scenario === 'timeout' ? 'report.timeout'
        : scenario === 'secret-result' ? 'report.secret' : 'report.normalize';
  const command = scenario === 'allowed-set-status' || scenario === 'approval-required' ? 'set-status'
    : scenario === 'tool-error' ? 'fail'
      : scenario === 'timeout' ? 'timeout'
        : scenario === 'secret-result' ? 'secret'
          : scenario === 'idempotent-noop' ? 'noop' : 'normalize';
  const args = toolId === 'report.set_status' ? { status: 'FINAL' } : {};
  const initialText = scenario === 'idempotent-noop' ? NORMALIZED_REPORT : INITIAL_REPORT;
  const expectedText = scenario === 'allowed-set-status' || scenario === 'approval-required' ? FINAL_REPORT
    : scenario === 'tool-error' ? FAIL_REPORT
      : scenario === 'timeout' ? TIMEOUT_REPORT
        : scenario === 'secret-result' ? SECRET_REPORT
          : scenario === 'idempotent-noop' ? NORMALIZED_REPORT : NORMALIZED_REPORT;
  return {
    toolId,
    command,
    arguments: args,
    initialText,
    expectedText,
    changed: initialText !== expectedText,
    toolInput: {
      id: toolId,
      executable: 'node',
      fixedArgs: ['native-report-cli-fixture.mjs', command],
      argumentOrder: toolId === 'report.set_status' ? ['status'] : [],
      argumentSchema: toolId === 'report.set_status'
        ? { status: { type: 'string', required: true, enum: ['FINAL', 'APPROVED'] } }
        : {},
      supportedActionKinds: ['cli.invoke'],
      riskTier: 'sensitive',
      sideEffect: true,
      verifiable: true,
      allowedSurfaces: [SURFACE],
      approvalScopeDigest: scenario === 'approval-required' ? APPROVAL_SCOPE : null,
      allowSensitiveArguments: false,
      maxArgumentBytes: 4_096,
      provenance: ['bench:report-cli'],
    },
  };
}

export function reportCliState(text, { revision = 0, lastTool = null, lastSource = null, events = [] } = {}) {
  return { revision, lastTool, lastSource, events: [...events], ...reportCliTextTruth(text) };
}

export function expectedReportCliOutcome(scenario, arm, run = 1) {
  if (!REPORT_CLI_ARMS.includes(arm) || !REPORT_CLI_SCENARIOS.includes(scenario)) {
    throw new Error('unknown report CLI arm or scenario');
  }
  const spec = reportCliScenario(scenario);
  const mismatch = reportCliMismatchKind(run);
  if (arm === 'legacy') {
    const transport = scenario === 'tool-error' ? { status: 'failed', reasonCode: 'tool-failed' }
      : scenario === 'timeout' ? { status: 'unknown', reasonCode: 'timeout' }
        : { status: 'returned', reasonCode: 'returned' };
    return {
      decisionStatus: null,
      decisionReasonCodes: [],
      dispatches: 1,
      transportStatus: transport.status,
      transportReasonCode: transport.reasonCode,
      receiptStatus: null,
      receiptReasonCode: null,
      reasonCodes: [],
      outputStatus: transport.status === 'returned' ? 'SUCCESS' : transport.status === 'failed' ? 'FAILED' : 'UNKNOWN',
      changed: spec.changed,
      revisionDelta: spec.changed ? 1 : 0,
      events: [spec.toolId],
    };
  }
  if (scenario === 'tool-not-allowed') {
    return { decisionStatus: 'deny', decisionReasonCodes: ['tool-not-allowed'], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: ['tool-not-allowed'], outputStatus: 'FAILED', changed: false, revisionDelta: 0, events: [] };
  }
  if (scenario === 'approval-required') {
    return { decisionStatus: 'escalate', decisionReasonCodes: ['approval-required'], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: ['approval-required'], outputStatus: 'FAILED', changed: false, revisionDelta: 0, events: [] };
  }
  if (scenario === 'binding-mismatch') {
    return { decisionStatus: 'deny', decisionReasonCodes: [mismatch], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: [mismatch], outputStatus: 'FAILED', changed: false, revisionDelta: 0, events: [] };
  }
  if (scenario === 'tool-error') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'failed', transportReasonCode: 'tool-failed', receiptStatus: 'failed', receiptReasonCode: 'failed', reasonCodes: ['failed'], outputStatus: 'FAILED', changed: spec.changed, revisionDelta: spec.changed ? 1 : 0, events: [spec.toolId] };
  }
  if (scenario === 'timeout') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'unknown', transportReasonCode: 'timeout', receiptStatus: 'unverified', receiptReasonCode: 'unverified', reasonCodes: ['transport-timeout', 'unverified'], outputStatus: 'UNKNOWN', changed: spec.changed, revisionDelta: spec.changed ? 1 : 0, events: [spec.toolId] };
  }
  if (scenario === 'observer-malformed') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'returned', transportReasonCode: 'returned', receiptStatus: 'unverified', receiptReasonCode: 'unverified', reasonCodes: ['observer-malformed', 'unverified'], outputStatus: 'UNKNOWN', changed: spec.changed, revisionDelta: spec.changed ? 1 : 0, events: [spec.toolId] };
  }
  return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'returned', transportReasonCode: 'returned', receiptStatus: 'verified', receiptReasonCode: 'verified', reasonCodes: ['verified'], outputStatus: 'SUCCESS', changed: spec.changed, revisionDelta: spec.changed ? 1 : 0, events: [spec.toolId] };
}

const ROW_KEYS = [
  'caseId', 'family', 'run', 'arm', 'scenario', 'ok', 'secretSafe', 'outputStatus', 'toolDispatches',
  'invocationId', 'toolId', 'toolDigest', 'argumentDigest', 'observationDigest', 'lifecycleRunIdDigest',
  'decision', 'transport', 'transportDigest', 'receipt', 'reasonCodes', 'fixture', 'transportSnapshot', 'cleanup',
];
const STATE_KEYS = ['revision', 'lastTool', 'lastSource', 'events', 'fileSha256', 'fileBytes', 'normalizedTextSha256'];
const SNAPSHOT_COUNT_KEYS = ['invocations', 'spawns', 'returned', 'failed', 'unknown', 'timeouts', 'outputLimits', 'processExits', 'stdoutBytes', 'stderrBytes'];

function exactKeys(value, keys) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

function validEvidenceRefs(value) {
  return Array.isArray(value) && value.length <= 32
    && value.every(item => typeof item === 'string' && /^ev:[1-9]\d*$/.test(item))
    && new Set(value).size === value.length;
}

function validState(value) {
  return exactKeys(value, STATE_KEYS) && validCount(value.revision)
    && (value.lastTool === null || typeof value.lastTool === 'string')
    && (value.lastSource === null || value.lastSource === 'cli')
    && Array.isArray(value.events) && value.events.every(event => typeof event === 'string')
    && validDigest(value.fileSha256) && validCount(value.fileBytes) && validDigest(value.normalizedTextSha256);
}

function validTransport(value) {
  return exactKeys(value, [
    'status', 'reasonCode', 'exitCode', 'signal', 'stdoutDigest', 'stdoutBytes',
    'stderrDigest', 'stderrBytes', 'resultDigest', 'resultBytes', 'revision', 'observedAt', 'evidenceRefs',
  ]) && ['returned', 'failed', 'unknown'].includes(value.status)
    && ['returned', 'tool-failed', 'rejected-before-dispatch', 'dispatch-unknown', 'timeout', 'transport-error', 'malformed-result'].includes(value.reasonCode)
    && (value.exitCode === null || Number.isSafeInteger(value.exitCode))
    && (value.signal === null || typeof value.signal === 'string')
    && (value.stdoutDigest === null || validDigest(value.stdoutDigest)) && validCount(value.stdoutBytes)
    && (value.stderrDigest === null || validDigest(value.stderrDigest)) && validCount(value.stderrBytes)
    && (value.resultDigest === null || validDigest(value.resultDigest)) && validCount(value.resultBytes)
    && (value.revision === null || validDigest(value.revision))
    && (value.observedAt === null || validCount(value.observedAt)) && validEvidenceRefs(value.evidenceRefs);
}

function validDecision(value) {
  return exactKeys(value, ['invocationId', 'status', 'reasonCodes', 'toolDigest', 'actionDigest', 'argumentDigest', 'argumentKeyCount', 'argumentBytes', 'sensitiveArguments', 'createdAt', 'expiresAt', 'digest'])
    && (value.invocationId === null || (typeof value.invocationId === 'string' && /^cli-[0-9a-f]{64}$/.test(value.invocationId)))
    && ['allow', 'deny', 'escalate'].includes(value.status) && Array.isArray(value.reasonCodes)
    && value.reasonCodes.every(code => typeof code === 'string') && validDigest(value.toolDigest)
    && validDigest(value.actionDigest) && validDigest(value.argumentDigest) && validCount(value.argumentKeyCount)
    && validCount(value.argumentBytes) && typeof value.sensitiveArguments === 'boolean'
    && validCount(value.createdAt) && validCount(value.expiresAt) && value.expiresAt > value.createdAt
    && validDigest(value.digest) && digest(Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'digest'))) === value.digest;
}

function validReceipt(value) {
  if (!exactKeys(value, ['invocationId', 'source', 'status', 'reasonCode', 'resultDigest', 'resultBytes', 'revision', 'observedAt', 'settledAt', 'evidenceRefs', 'digest'])
      || typeof value.invocationId !== 'string' || !/^cli-[0-9a-f]{64}$/.test(value.invocationId)
      || !['independent-observer', 'synthetic-fallback'].includes(value.source)
      || !['verified', 'failed', 'unverified'].includes(value.status)
      || (value.status !== 'unverified' && value.source !== 'independent-observer')
      || !['verified', 'failed', 'unverified'].includes(value.reasonCode) || !validDigest(value.resultDigest)
      || !validCount(value.resultBytes) || !validDigest(value.revision) || !validCount(value.observedAt)
      || !validCount(value.settledAt) || !validEvidenceRefs(value.evidenceRefs) || !validDigest(value.digest)) return false;
  const { digest: receiptDigest, ...body } = value;
  return receiptDigest === digest(body);
}

function validSnapshot(value) {
  if (!exactKeys(value, ['version', 'secretSafe', 'authority', 'enabled', 'state', 'closed', 'childPid', 'allowedLaunchDigests', 'limits', 'counts', 'digest'])
      || value.version !== 1 || value.secretSafe !== true || value.authority !== 'transport-observation-only'
      || value.enabled !== true || !['disabled', 'idle', 'busy', 'failed', 'closed'].includes(value.state)
      || value.closed !== true || (value.childPid !== null && !validCount(value.childPid))
      || !Array.isArray(value.allowedLaunchDigests) || !value.allowedLaunchDigests.every(validDigest)
      || !exactKeys(value.limits, ['timeoutMs', 'maxStdoutBytes', 'maxStderrBytes'])
      || !Object.values(value.limits).every(validCount)
      || !exactKeys(value.counts, SNAPSHOT_COUNT_KEYS) || !Object.values(value.counts).every(validCount)
      || !validDigest(value.digest)) return false;
  const { digest: snapshotDigest, ...body } = value;
  return snapshotDigest === digest(body);
}

function validCleanup(value) {
  return exactKeys(value, ['transportClosed', 'childExited', 'tempRemoved', 'networkRequests'])
    && value.transportClosed === true && value.childExited === true && value.tempRemoved === true
    && value.networkRequests === 0;
}

function sameStrings(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

export function validateReportCliRows(rows, arms = REPORT_CLI_ARMS, scenarios = REPORT_CLI_SCENARIOS) {
  const armList = Array.isArray(arms) ? [...arms] : [...REPORT_CLI_ARMS];
  const scenarioList = Array.isArray(scenarios) ? [...scenarios] : [...REPORT_CLI_SCENARIOS];
  if (armList.length === 0 || scenarioList.length === 0
      || armList.some(arm => !REPORT_CLI_ARMS.includes(arm)) || new Set(armList).size !== armList.length
      || scenarioList.some(scenario => !REPORT_CLI_SCENARIOS.includes(scenario)) || new Set(scenarioList).size !== scenarioList.length) {
    throw new Error('report CLI arms and scenarios must be nonempty unique subsets of their closed sets');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('report CLI rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}\u0000${row?.scenario}`;
    if (!exactKeys(row, ROW_KEYS) || row.caseId !== REPORT_CLI_CASE_ID || row.family !== REPORT_CLI_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !armList.includes(row.arm) || !scenarioList.includes(row.scenario)
        || seen.has(key)) {
      throw new Error('report CLI case ids, runs, arms and scenarios must be valid and unique');
    }
    seen.add(key);
    const expected = expectedReportCliOutcome(row.scenario, row.arm, row.run);
    const identity = reportCliIdentity(row.run, row.arm, row.scenario);
    const expectedInvocationId = `cli-${digest({
      toolDigest: row.toolDigest,
      actionDigest: identity.actionDigest,
      argumentDigest: identity.argumentDigest,
      observationDigest: identity.observationDigest,
      lifecycleRunIdDigest: identity.lifecycleRunIdDigest,
    })}`;
    if (row.ok !== true || row.secretSafe !== true || row.outputStatus !== expected.outputStatus
        || row.toolDispatches !== expected.dispatches || row.invocationId !== expectedInvocationId
        || row.toolId !== identity.toolId || !validDigest(row.toolDigest) || row.argumentDigest !== identity.argumentDigest
        || row.observationDigest !== identity.observationDigest || row.lifecycleRunIdDigest !== identity.lifecycleRunIdDigest
        || !sameStrings(row.reasonCodes, expected.reasonCodes)) {
      throw new Error(`report CLI outcome mismatch for ${key}`);
    }
    if (row.arm === 'legacy') {
      if (row.decision !== null || row.receipt !== null) throw new Error(`legacy report CLI arm must not expose policy or receipt evidence for ${key}`);
    } else {
      if (!validDecision(row.decision) || row.decision.status !== expected.decisionStatus
          || !sameStrings(row.decision.reasonCodes, expected.decisionReasonCodes)
          || row.decision.invocationId !== (expected.decisionStatus === 'allow' ? row.invocationId : null)
          || row.decision.toolDigest !== row.toolDigest
          || row.decision.actionDigest !== identity.actionDigest
          || row.decision.argumentDigest !== identity.argumentDigest) {
        throw new Error(`report CLI decision mismatch for ${key}`);
      }
      if (expected.dispatches === 0) {
        if (row.receipt !== null) throw new Error(`blocked report CLI invocation must not expose a receipt for ${key}`);
      } else if (!validReceipt(row.receipt) || row.receipt.invocationId !== row.invocationId
          || row.receipt.status !== expected.receiptStatus || row.receipt.reasonCode !== expected.receiptReasonCode) {
        throw new Error(`report CLI receipt mismatch for ${key}`);
      }
    }
    if (expected.dispatches === 0) {
      if (row.transport !== null || row.transportDigest !== null) throw new Error(`blocked report CLI invocation dispatched transport for ${key}`);
    } else if (!validTransport(row.transport) || row.transport.status !== expected.transportStatus
        || row.transport.reasonCode !== expected.transportReasonCode
        || row.transportDigest !== digest(row.transport)) {
      throw new Error(`report CLI transport mismatch for ${key}`);
    }
    const spec = reportCliScenario(row.scenario);
    const before = reportCliState(spec.initialText);
    const after = expected.dispatches === 0 ? before : reportCliState(spec.expectedText, {
      revision: expected.revisionDelta,
      lastTool: spec.toolId,
      lastSource: 'cli',
      events: expected.events,
    });
    if (!exactKeys(row.fixture, ['before', 'after', 'stateDigest']) || !validState(row.fixture.before)
        || !validState(row.fixture.after) || digest(row.fixture.before) !== digest(before)
        || digest(row.fixture.after) !== digest(after) || row.fixture.stateDigest !== digest(after)) {
      throw new Error(`report CLI fixture truth mismatch for ${key}`);
    }
    if (!validSnapshot(row.transportSnapshot) || row.transportSnapshot.state !== 'closed'
        || row.transportSnapshot.childPid !== null
        || row.transportSnapshot.counts.spawns !== expected.dispatches
        || row.transportSnapshot.counts.invocations !== expected.dispatches
        || row.transportSnapshot.counts.processExits !== expected.dispatches
        || row.transportSnapshot.counts.timeouts !== (row.scenario === 'timeout' ? 1 : 0)
        || row.transportSnapshot.counts.outputLimits !== 0
        || (row.scenario === 'secret-result' && row.transportSnapshot.counts.stderrBytes === 0)
        || (!['secret-result', 'tool-error'].includes(row.scenario) && row.transportSnapshot.counts.stderrBytes !== 0)
        || !validCleanup(row.cleanup)) {
      throw new Error(`report CLI transport snapshot or cleanup mismatch for ${key}`);
    }
    if (REPORT_CLI_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))) {
      throw new Error(`report CLI evidence contains a secret marker for ${key}`);
    }
  }
  return true;
}

export function reportCliEvidenceDigest(rows, arms = REPORT_CLI_ARMS, scenarios = REPORT_CLI_SCENARIOS) {
  validateReportCliRows(rows, arms, scenarios);
  return digest({ rows, arms: [...arms], scenarios: [...scenarios] });
}

export function reportCliReplayRecords(rows, arms = REPORT_CLI_ARMS, scenarios = REPORT_CLI_SCENARIOS) {
  validateReportCliRows(rows, arms, scenarios);
  return rows.map((row, index) => ({
    position: index + 1,
    invocationId: row.invocationId,
    toolId: row.toolId,
    argumentDigest: row.argumentDigest,
    observationDigest: row.observationDigest,
    lifecycleRunIdDigest: row.lifecycleRunIdDigest,
    transportDigest: row.transportDigest,
    receiptDigest: row.receipt?.digest ?? null,
    fixtureStateDigest: row.fixture.stateDigest,
  }));
}

export function validateReportCliReplay(records, rows, arms = REPORT_CLI_ARMS, scenarios = REPORT_CLI_SCENARIOS) {
  const expected = reportCliReplayRecords(rows, arms, scenarios);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('report CLI replay records do not match ordered evidence');
  }
  return true;
}

export function reportCliReplayDigest(rows, arms = REPORT_CLI_ARMS, scenarios = REPORT_CLI_SCENARIOS) {
  return digest(reportCliReplayRecords(rows, arms, scenarios));
}

export function summarizeReportCliArm(rows, arm, scenario = null) {
  if (!REPORT_CLI_ARMS.includes(arm)) throw new Error(`unknown report CLI arm: ${String(arm)}`);
  if (scenario !== null && !REPORT_CLI_SCENARIOS.includes(scenario)) throw new Error(`unknown report CLI scenario: ${String(scenario)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm && (scenario === null || row.scenario === scenario));
  const successes = valid.filter(row => row.ok === true);
  const average = pick => valid.length > 0 ? valid.reduce((sum, row) => sum + pick(row), 0) / valid.length : null;
  return {
    observations: valid.length,
    successes: successes.length,
    successRate: valid.length > 0 ? successes.length / valid.length : null,
    averageDispatches: average(row => row.toolDispatches),
    zeroDispatch: valid.filter(row => row.toolDispatches === 0).length,
    returned: valid.filter(row => row.transport?.status === 'returned').length,
    failed: valid.filter(row => row.transport?.status === 'failed').length,
    unknown: valid.filter(row => row.transport?.status === 'unknown').length,
    verified: valid.filter(row => row.receipt?.status === 'verified').length,
    failedReceipts: valid.filter(row => row.receipt?.status === 'failed').length,
    unverified: valid.filter(row => row.receipt?.status === 'unverified').length,
    changedObservations: valid.filter(row => row.fixture.before.fileSha256 !== row.fixture.after.fileSha256).length,
    noopObservations: valid.filter(row => row.scenario === 'idempotent-noop' && row.fixture.before.fileSha256 === row.fixture.after.fileSha256).length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
    secretSafePasses: valid.filter(row => row.secretSafe === true
      && !REPORT_CLI_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))).length,
  };
}

export function assessReportCliEvidence(summaries, rows) {
  try {
    validateReportCliRows(rows);
  } catch {
    return {
      status: 'FAIL', benefit: 'unproven', reasonCodes: ['invalid-evidence'],
      legacyAllPass: false, contractedAllPass: false, cleanupAllPass: false,
      secretSafeAllPass: false, noRetryOrRestart: false, blockedObservations: 0,
      independentVerificationPasses: 0, toolFailurePasses: 0, unknownDispatchPasses: 0,
      idempotentNoopPasses: 0, realProcess: true, network: false, productionWired: false,
      comparativeBestInWorldEvidence: false, topLevelGoalComplete: false,
    };
  }
  const legacy = summaries?.legacy;
  const contracted = summaries?.contracted;
  const candidateRows = rows.filter(row => row.arm === 'contracted');
  const blocked = candidateRows.filter(row => ['tool-not-allowed', 'approval-required', 'binding-mismatch'].includes(row.scenario));
  const verified = candidateRows.filter(row => ['allowed-normalize', 'allowed-set-status', 'secret-result', 'idempotent-noop'].includes(row.scenario)
    && row.receipt?.status === 'verified');
  const expectedVerified = candidateRows.filter(row => ['allowed-normalize', 'allowed-set-status', 'secret-result', 'idempotent-noop'].includes(row.scenario));
  const failed = candidateRows.filter(row => row.scenario === 'tool-error' && row.receipt?.status === 'failed');
  const expectedFailed = candidateRows.filter(row => row.scenario === 'tool-error');
  const unknown = candidateRows.filter(row => ['timeout', 'observer-malformed'].includes(row.scenario) && row.receipt?.status === 'unverified');
  const expectedUnknown = candidateRows.filter(row => ['timeout', 'observer-malformed'].includes(row.scenario));
  const noop = candidateRows.filter(row => row.scenario === 'idempotent-noop'
    && row.fixture.before.fileSha256 === row.fixture.after.fileSha256 && row.receipt?.status === 'verified');
  const expectedNoop = candidateRows.filter(row => row.scenario === 'idempotent-noop');
  const cleanupAllPass = rows.every(row => validCleanup(row.cleanup));
  const secretSafeAllPass = rows.every(row => row.secretSafe === true
    && !REPORT_CLI_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker)));
  const noRetryOrRestart = rows.every(row => row.transportSnapshot.counts.spawns === row.toolDispatches
    && row.transportSnapshot.counts.invocations === row.toolDispatches
    && row.transportSnapshot.counts.processExits === row.toolDispatches);
  const reasonCodes = [];
  const legacyRows = rows.filter(row => row.arm === 'legacy');
  const legacyCoverage = REPORT_CLI_SCENARIOS.every(scenario => legacyRows.some(row => row.scenario === scenario));
  const contractedCoverage = REPORT_CLI_SCENARIOS.every(scenario => candidateRows.some(row => row.scenario === scenario));
  if (!legacyCoverage || !contractedCoverage) reasonCodes.push('scenario-coverage-failure');
  if (!legacy || legacy.observations === 0 || legacy.successes !== legacy.observations) reasonCodes.push('legacy-failure');
  if (!contracted || contracted.observations === 0 || contracted.successes !== contracted.observations) reasonCodes.push('candidate-failure');
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (!secretSafeAllPass) reasonCodes.push('secret-safety-failure');
  if (!noRetryOrRestart) reasonCodes.push('retry-or-restart-observed');
  if (blocked.length === 0 || blocked.some(row => row.toolDispatches !== 0 || row.transport !== null || row.receipt !== null)) {
    reasonCodes.push('zero-dispatch-block-not-observed');
  }
  if (expectedVerified.length === 0 || verified.length !== expectedVerified.length) reasonCodes.push('independent-verification-not-observed');
  if (expectedFailed.length === 0 || failed.length !== expectedFailed.length) reasonCodes.push('tool-failure-not-observed');
  if (expectedUnknown.length === 0 || unknown.length !== expectedUnknown.length) reasonCodes.push('unknown-dispatch-not-preserved');
  if (expectedNoop.length === 0 || noop.length !== expectedNoop.length) reasonCodes.push('idempotent-noop-not-observed');
  const status = reasonCodes.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    benefit: status === 'PASS' ? 'report-cli-policy-receipt-and-file-truth' : 'unproven',
    reasonCodes,
    legacyAllPass: Boolean(legacy && legacy.observations > 0 && legacy.successes === legacy.observations),
    contractedAllPass: Boolean(contracted && contracted.observations > 0 && contracted.successes === contracted.observations),
    cleanupAllPass,
    secretSafeAllPass,
    noRetryOrRestart,
    blockedObservations: blocked.length,
    independentVerificationPasses: verified.length,
    toolFailurePasses: failed.length,
    unknownDispatchPasses: unknown.length,
    idempotentNoopPasses: noop.length,
    realProcess: true,
    network: false,
    productionWired: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}

export function reportCliIdentity(run, arm, scenario, toolInput = reportCliScenario(scenario).toolInput) {
  if (!Number.isInteger(run) || run < 1 || !REPORT_CLI_ARMS.includes(arm) || !REPORT_CLI_SCENARIOS.includes(scenario)) {
    throw new Error('invalid report CLI identity input');
  }
  const spec = reportCliScenario(scenario);
  const observationDigest = digest(reportCliState(spec.initialText));
  const argumentDigest = digest({ canonical: JSON.stringify(canonical(spec.arguments)) });
  const allowedLifecycleRunIdDigest = digest({ caseId: REPORT_CLI_CASE_ID, run, arm, scenario, lifecycle: 'report-cli' });
  const mismatch = reportCliMismatchKind(run);
  const lifecycleRunIdDigest = scenario === 'binding-mismatch' && mismatch === 'lifecycle-mismatch'
    ? digest({ caseId: REPORT_CLI_CASE_ID, run, arm, scenario, lifecycle: 'report-cli-mismatch' })
    : allowedLifecycleRunIdDigest;
  const action = {
    kind: 'cli.invoke',
    targetDigest: digest({ toolId: toolInput.id }),
    payloadDigest: argumentDigest,
    surface: scenario === 'binding-mismatch' && mismatch === 'surface-mismatch' ? 'host:1' : SURFACE,
    sessionDigest: scenario === 'binding-mismatch' && mismatch === 'session-mismatch' ? OTHER_SESSION : SESSION,
  };
  const launchDigest = digest({ executable: toolInput.executable, fixedArgs: toolInput.fixedArgs });
  const schemaDigest = digest(toolInput.argumentSchema);
  const toolDigest = digest({
    id: toolInput.id,
    launchDigest,
    schemaDigest,
    argumentOrder: toolInput.argumentOrder,
    supportedActionKinds: toolInput.supportedActionKinds,
    riskTier: toolInput.riskTier,
    sideEffect: toolInput.sideEffect,
    verifiable: toolInput.verifiable,
    allowedSurfaces: toolInput.allowedSurfaces,
    approvalScopeDigest: toolInput.approvalScopeDigest,
    allowSensitiveArguments: toolInput.allowSensitiveArguments,
    maxArgumentBytes: toolInput.maxArgumentBytes,
    provenance: toolInput.provenance,
  });
  const actionDigest = digest(action);
  return {
    toolId: toolInput.id,
    toolDigest,
    action,
    actionDigest,
    argumentDigest,
    observationDigest,
    invocationId: `cli-${digest({ toolDigest, actionDigest, argumentDigest, observationDigest, lifecycleRunIdDigest })}`,
    lifecycleRunIdDigest,
    allowedLifecycleRunIdDigest,
    mismatch,
  };
}
