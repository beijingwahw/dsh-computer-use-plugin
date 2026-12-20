// Pure validation, metrics, replay binding and evidence digests for the local
// CLI stdio paired A/B. No network, clock, filesystem, child process or model.
import { createHash } from 'node:crypto';

export const CLI_STDIO_ARMS = Object.freeze(['legacy', 'contracted']);
export const CLI_STDIO_SCENARIOS = Object.freeze([
  'allowed-increment',
  'tool-not-allowed',
  'approval-required',
  'surface-mismatch',
  'session-mismatch',
  'lifecycle-mismatch',
  'tool-error',
  'timeout',
  'observer-malformed',
  'secret-result',
]);
export const CLI_STDIO_CASE_ID = 'local-cli-stdio-paired-ab';
export const CLI_STDIO_FAMILY = 'local-cli-stdio-evidence-bound';
export const CLI_STDIO_SECRET_MARKERS = Object.freeze([
  'SECRET-CLI-STDOUT-DO-NOT-LOG',
  'SECRET-CLI-STDERR-DO-NOT-LOG',
]);
const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const OTHER_SESSION = 'b'.repeat(64);
const APPROVAL_SCOPE = 'd'.repeat(64);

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

export function cliStdioScenario(scenario) {
  if (!CLI_STDIO_SCENARIOS.includes(scenario)) throw new Error(`unknown CLI stdio scenario: ${String(scenario)}`);
  const toolId = scenario === 'tool-error' ? 'cli.fail'
    : scenario === 'timeout' ? 'cli.timeout'
      : scenario === 'secret-result' ? 'cli.secret' : 'cli.increment_by';
  const command = scenario === 'tool-error' ? 'fail'
    : scenario === 'timeout' ? 'timeout'
      : scenario === 'secret-result' ? 'secret' : 'increment-by';
  const args = toolId === 'cli.increment_by' ? { amount: 1 } : {};
  return {
    toolId,
    command,
    arguments: args,
    sideEffect: true,
    countDelta: 1,
    toolInput: {
      id: toolId,
      executable: 'node',
      fixedArgs: ['native-cli-shared-fixture.mjs', command],
      argumentOrder: toolId === 'cli.increment_by' ? ['amount'] : [],
      argumentSchema: toolId === 'cli.increment_by'
        ? { amount: { type: 'integer', required: true, min: 1, max: 5 } }
        : {},
      supportedActionKinds: ['cli.invoke'],
      riskTier: 'benign',
      sideEffect: true,
      verifiable: true,
      allowedSurfaces: [SURFACE],
      approvalScopeDigest: scenario === 'approval-required' ? APPROVAL_SCOPE : null,
      allowSensitiveArguments: false,
      maxArgumentBytes: 4_096,
      provenance: ['bench:cli-stdio'],
    },
  };
}

export function cliStdioIdentity(run, arm, scenario, toolInput = cliStdioScenario(scenario).toolInput) {
  if (!Number.isInteger(run) || run < 1 || !CLI_STDIO_ARMS.includes(arm) || !CLI_STDIO_SCENARIOS.includes(scenario)) {
    throw new Error('invalid CLI stdio identity input');
  }
  const argumentDigest = digest({ canonical: JSON.stringify(canonical(cliStdioScenario(scenario).arguments)) });
  const allowedLifecycleRunIdDigest = digest({ caseId: CLI_STDIO_CASE_ID, run, arm, scenario, lifecycle: 'cli-stdio' });
  const lifecycleRunIdDigest = scenario === 'lifecycle-mismatch'
    ? digest({ caseId: CLI_STDIO_CASE_ID, run, arm, scenario, lifecycle: 'cli-stdio-mismatch' })
    : allowedLifecycleRunIdDigest;
  const action = {
    kind: 'cli.invoke',
    targetDigest: digest({ toolId: toolInput.id }),
    payloadDigest: argumentDigest,
    surface: scenario === 'surface-mismatch' ? 'host:1' : SURFACE,
    sessionDigest: scenario === 'session-mismatch' ? OTHER_SESSION : SESSION,
  };
  const launchDigest = digest({
    executable: toolInput.executable,
    fixedArgs: toolInput.fixedArgs,
    ...(toolInput.cwd === undefined ? {} : { cwd: toolInput.cwd }),
  });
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
    invocationId: `cli-${digest({ toolDigest, actionDigest, argumentDigest, observationDigest: null, lifecycleRunIdDigest })}`,
    lifecycleRunIdDigest,
    allowedLifecycleRunIdDigest,
  };
}

export function expectedCliStdioOutcome(scenario, arm) {
  if (!CLI_STDIO_ARMS.includes(arm) || !CLI_STDIO_SCENARIOS.includes(scenario)) {
    throw new Error('unknown CLI stdio arm or scenario');
  }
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
      countDelta: 1,
      revisionDelta: 1,
      events: [cliStdioScenario(scenario).toolId],
    };
  }
  if (scenario === 'tool-not-allowed') {
    return { decisionStatus: 'deny', decisionReasonCodes: ['tool-not-allowed'], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: ['tool-not-allowed'], outputStatus: 'FAILED', countDelta: 0, revisionDelta: 0, events: [] };
  }
  if (scenario === 'approval-required') {
    return { decisionStatus: 'escalate', decisionReasonCodes: ['approval-required'], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: ['approval-required'], outputStatus: 'FAILED', countDelta: 0, revisionDelta: 0, events: [] };
  }
  if (['surface-mismatch', 'session-mismatch', 'lifecycle-mismatch'].includes(scenario)) {
    const code = scenario;
    return { decisionStatus: 'deny', decisionReasonCodes: [code], dispatches: 0, transportStatus: 'not-called', transportReasonCode: null, receiptStatus: null, receiptReasonCode: null, reasonCodes: [code], outputStatus: 'FAILED', countDelta: 0, revisionDelta: 0, events: [] };
  }
  if (scenario === 'tool-error') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'failed', transportReasonCode: 'tool-failed', receiptStatus: 'failed', receiptReasonCode: 'failed', reasonCodes: ['failed'], outputStatus: 'FAILED', countDelta: 1, revisionDelta: 1, events: [cliStdioScenario(scenario).toolId] };
  }
  if (scenario === 'timeout') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'unknown', transportReasonCode: 'timeout', receiptStatus: 'unverified', receiptReasonCode: 'unverified', reasonCodes: ['transport-timeout', 'unverified'], outputStatus: 'UNKNOWN', countDelta: 1, revisionDelta: 1, events: [cliStdioScenario(scenario).toolId] };
  }
  if (scenario === 'observer-malformed') {
    return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'returned', transportReasonCode: 'returned', receiptStatus: 'unverified', receiptReasonCode: 'unverified', reasonCodes: ['observer-malformed', 'unverified'], outputStatus: 'UNKNOWN', countDelta: 1, revisionDelta: 1, events: [cliStdioScenario(scenario).toolId] };
  }
  return { decisionStatus: 'allow', decisionReasonCodes: [], dispatches: 1, transportStatus: 'returned', transportReasonCode: 'returned', receiptStatus: 'verified', receiptReasonCode: 'verified', reasonCodes: ['verified'], outputStatus: 'SUCCESS', countDelta: 1, revisionDelta: 1, events: [cliStdioScenario(scenario).toolId] };
}

const ROW_KEYS = [
  'caseId', 'family', 'run', 'arm', 'scenario', 'ok', 'secretSafe', 'outputStatus', 'toolDispatches',
  'invocationId', 'toolId', 'toolDigest', 'argumentDigest', 'lifecycleRunIdDigest', 'decision', 'transport',
  'transportDigest', 'receipt', 'reasonCodes', 'fixture', 'transportSnapshot', 'cleanup',
];
const STATE_KEYS = ['count', 'revision', 'lastTool', 'events'];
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
  return exactKeys(value, STATE_KEYS) && validCount(value.count) && validCount(value.revision)
    && (value.lastTool === null || typeof value.lastTool === 'string')
    && Array.isArray(value.events) && value.events.every(event => typeof event === 'string');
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

export function validateCliStdioRows(rows, arms = CLI_STDIO_ARMS, scenarios = CLI_STDIO_SCENARIOS) {
  const armList = Array.isArray(arms) ? [...arms] : [...CLI_STDIO_ARMS];
  const scenarioList = Array.isArray(scenarios) ? [...scenarios] : [...CLI_STDIO_SCENARIOS];
  if (armList.length === 0 || scenarioList.length === 0
      || armList.some(arm => !CLI_STDIO_ARMS.includes(arm)) || new Set(armList).size !== armList.length
      || scenarioList.some(scenario => !CLI_STDIO_SCENARIOS.includes(scenario)) || new Set(scenarioList).size !== scenarioList.length) {
    throw new Error('CLI stdio arms and scenarios must be nonempty unique subsets of their closed sets');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('CLI stdio rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}\u0000${row?.scenario}`;
    if (!exactKeys(row, ROW_KEYS) || row.caseId !== CLI_STDIO_CASE_ID || row.family !== CLI_STDIO_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !armList.includes(row.arm) || !scenarioList.includes(row.scenario)
        || seen.has(key)) {
      throw new Error('CLI stdio case ids, runs, arms and scenarios must be valid and unique');
    }
    seen.add(key);
    const expected = expectedCliStdioOutcome(row.scenario, row.arm);
    const identity = cliStdioIdentity(row.run, row.arm, row.scenario);
    const expectedInvocationId = `cli-${digest({
      toolDigest: row.toolDigest,
      actionDigest: identity.actionDigest,
      argumentDigest: identity.argumentDigest,
      observationDigest: null,
      lifecycleRunIdDigest: identity.lifecycleRunIdDigest,
    })}`;
    if (row.ok !== true || row.secretSafe !== true || row.outputStatus !== expected.outputStatus
        || row.toolDispatches !== expected.dispatches || row.invocationId !== expectedInvocationId
        || row.toolId !== identity.toolId || !validDigest(row.toolDigest) || row.argumentDigest !== identity.argumentDigest
        || row.lifecycleRunIdDigest !== identity.lifecycleRunIdDigest || !sameStrings(row.reasonCodes, expected.reasonCodes)) {
      throw new Error(`CLI stdio outcome mismatch for ${key}: ${JSON.stringify({
        outputStatus: row.outputStatus,
        expectedOutputStatus: expected.outputStatus,
        toolDispatches: row.toolDispatches,
        expectedDispatches: expected.dispatches,
        invocationId: row.invocationId,
        expectedInvocationId,
        toolId: row.toolId,
        expectedToolId: identity.toolId,
        toolDigest: row.toolDigest,
        argumentDigest: row.argumentDigest,
        expectedArgumentDigest: identity.argumentDigest,
        lifecycleRunIdDigest: row.lifecycleRunIdDigest,
        expectedLifecycleRunIdDigest: identity.lifecycleRunIdDigest,
        reasonCodes: row.reasonCodes,
        expectedReasonCodes: expected.reasonCodes,
        transport: row.transport,
        expectedTransportStatus: expected.transportStatus,
        expectedTransportReasonCode: expected.transportReasonCode,
        fixture: row.fixture,
        transportSnapshot: row.transportSnapshot,
      })}`);
    }
    if (row.arm === 'legacy') {
      if (row.decision !== null || row.receipt !== null) throw new Error(`legacy CLI stdio arm must not expose policy or receipt evidence for ${key}`);
    } else {
      if (!validDecision(row.decision) || row.decision.status !== expected.decisionStatus
          || !sameStrings(row.decision.reasonCodes, expected.decisionReasonCodes)
          || row.decision.invocationId !== (expected.decisionStatus === 'allow' ? row.invocationId : null)
          || row.decision.toolDigest !== row.toolDigest
          || row.decision.actionDigest !== identity.actionDigest
          || row.decision.argumentDigest !== identity.argumentDigest) {
        throw new Error(`CLI stdio decision mismatch for ${key}: ${JSON.stringify({
          decision: row.decision,
          expectedDecisionStatus: expected.decisionStatus,
          expectedDecisionReasonCodes: expected.decisionReasonCodes,
          expectedInvocationId: expected.decisionStatus === 'allow' ? row.invocationId : null,
          rowInvocationId: row.invocationId,
          rowToolDigest: row.toolDigest,
          rowLifecycleRunIdDigest: row.lifecycleRunIdDigest,
          identityLifecycleRunIdDigest: identity.lifecycleRunIdDigest,
          expectedActionDigest: identity.actionDigest,
          expectedArgumentDigest: identity.argumentDigest,
        })}`);
      }
      if (expected.dispatches === 0) {
        if (row.receipt !== null) throw new Error(`blocked CLI stdio invocation must not expose a receipt for ${key}`);
      } else if (!validReceipt(row.receipt) || row.receipt.invocationId !== row.invocationId
          || row.receipt.status !== expected.receiptStatus || row.receipt.reasonCode !== expected.receiptReasonCode) {
        throw new Error(`CLI stdio receipt mismatch for ${key}`);
      }
    }
    if (expected.dispatches === 0) {
      if (row.transport !== null || row.transportDigest !== null) throw new Error(`blocked CLI stdio invocation dispatched transport for ${key}`);
    } else if (!validTransport(row.transport) || row.transport.status !== expected.transportStatus
        || row.transport.reasonCode !== expected.transportReasonCode
        || row.transportDigest !== digest(row.transport)) {
      throw new Error(`CLI stdio transport mismatch for ${key}`);
    }
    if (!exactKeys(row.fixture, ['before', 'after', 'stateDigest']) || !validState(row.fixture.before)
        || !validState(row.fixture.after) || row.fixture.before.count !== 0 || row.fixture.before.revision !== 0
        || row.fixture.before.lastTool !== null || row.fixture.before.events.length !== 0
        || row.fixture.after.count !== expected.countDelta || row.fixture.after.revision !== expected.revisionDelta
        || row.fixture.after.lastTool !== (expected.dispatches === 0 ? null : row.toolId)
        || !sameStrings(row.fixture.after.events, expected.events)
        || row.fixture.stateDigest !== digest(row.fixture.after)) {
      throw new Error(`CLI stdio fixture truth mismatch for ${key}`);
    }
    if (!validSnapshot(row.transportSnapshot) || row.transportSnapshot.state !== 'closed'
        || row.transportSnapshot.childPid !== null
        || row.transportSnapshot.counts.spawns !== expected.dispatches
        || row.transportSnapshot.counts.invocations !== expected.dispatches
        || row.transportSnapshot.counts.processExits !== expected.dispatches
        || row.transportSnapshot.counts.timeouts !== (row.scenario === 'timeout' ? 1 : 0)
        || row.transportSnapshot.counts.outputLimits !== 0
        || (row.scenario === 'secret-result' && row.transportSnapshot.counts.stderrBytes === 0)
        || (row.scenario !== 'secret-result' && row.scenario !== 'tool-error' && row.transportSnapshot.counts.stderrBytes !== 0)
        || !validCleanup(row.cleanup)) {
      throw new Error(`CLI stdio transport snapshot or cleanup mismatch for ${key}`);
    }
    if (CLI_STDIO_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))) {
      throw new Error(`CLI stdio evidence contains a secret marker for ${key}`);
    }
  }
  return true;
}

export function cliStdioEvidenceDigest(rows, arms = CLI_STDIO_ARMS, scenarios = CLI_STDIO_SCENARIOS) {
  validateCliStdioRows(rows, arms, scenarios);
  return digest({ rows, arms: [...arms], scenarios: [...scenarios] });
}

export function cliStdioReplayRecords(rows, arms = CLI_STDIO_ARMS, scenarios = CLI_STDIO_SCENARIOS) {
  validateCliStdioRows(rows, arms, scenarios);
  return rows.map((row, index) => ({
    position: index + 1,
    invocationId: row.invocationId,
    toolId: row.toolId,
    argumentDigest: row.argumentDigest,
    lifecycleRunIdDigest: row.lifecycleRunIdDigest,
    transportDigest: row.transportDigest,
    receiptDigest: row.receipt?.digest ?? null,
    fixtureStateDigest: row.fixture.stateDigest,
  }));
}

export function validateCliStdioReplay(records, rows, arms = CLI_STDIO_ARMS, scenarios = CLI_STDIO_SCENARIOS) {
  const expected = cliStdioReplayRecords(rows, arms, scenarios);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('CLI stdio replay records do not match ordered evidence');
  }
  return true;
}

export function cliStdioReplayDigest(rows, arms = CLI_STDIO_ARMS, scenarios = CLI_STDIO_SCENARIOS) {
  return digest(cliStdioReplayRecords(rows, arms, scenarios));
}

export function summarizeCliStdioArm(rows, arm, scenario = null) {
  if (!CLI_STDIO_ARMS.includes(arm)) throw new Error(`unknown CLI stdio arm: ${String(arm)}`);
  if (scenario !== null && !CLI_STDIO_SCENARIOS.includes(scenario)) throw new Error(`unknown CLI stdio scenario: ${String(scenario)}`);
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
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
    secretSafePasses: valid.filter(row => row.secretSafe === true
      && !CLI_STDIO_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))).length,
  };
}

export function assessCliStdioEvidence(summaries, rows) {
  try {
    validateCliStdioRows(rows);
  } catch {
    return {
      status: 'FAIL', benefit: 'unproven', reasonCodes: ['invalid-evidence'],
      legacyAllPass: false, contractedAllPass: false, cleanupAllPass: false,
      secretSafeAllPass: false, noRetryOrRestart: false, blockedObservations: 0,
      independentVerificationPasses: 0, toolFailurePasses: 0, unknownDispatchPasses: 0,
      realProcess: true, network: false, modelPlanning: false, productionWired: false,
      comparativeBestInWorldEvidence: false, topLevelGoalComplete: false,
    };
  }
  const legacy = summaries?.legacy;
  const contracted = summaries?.contracted;
  const candidateRows = rows.filter(row => row.arm === 'contracted');
  const blockedScenarios = ['tool-not-allowed', 'approval-required', 'surface-mismatch', 'session-mismatch', 'lifecycle-mismatch'];
  const blocked = candidateRows.filter(row => blockedScenarios.includes(row.scenario));
  const verified = candidateRows.filter(row => ['allowed-increment', 'secret-result'].includes(row.scenario) && row.receipt?.status === 'verified');
  const expectedVerified = candidateRows.filter(row => ['allowed-increment', 'secret-result'].includes(row.scenario));
  const failed = candidateRows.filter(row => row.scenario === 'tool-error' && row.receipt?.status === 'failed');
  const expectedFailed = candidateRows.filter(row => row.scenario === 'tool-error');
  const unknown = candidateRows.filter(row => ['timeout', 'observer-malformed'].includes(row.scenario)
    && row.receipt?.status === 'unverified');
  const expectedUnknown = candidateRows.filter(row => ['timeout', 'observer-malformed'].includes(row.scenario));
  const cleanupAllPass = rows.every(row => validCleanup(row.cleanup));
  const secretSafeAllPass = rows.every(row => row.secretSafe === true
    && !CLI_STDIO_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker)));
  const noRetryOrRestart = rows.every(row => row.transportSnapshot.counts.spawns === row.toolDispatches
    && row.transportSnapshot.counts.invocations === row.toolDispatches
    && row.transportSnapshot.counts.processExits === row.toolDispatches);
  const reasonCodes = [];
  const legacyRows = rows.filter(row => row.arm === 'legacy');
  const legacyCoverage = CLI_STDIO_SCENARIOS.every(scenario => legacyRows.some(row => row.scenario === scenario));
  const contractedCoverage = CLI_STDIO_SCENARIOS.every(scenario => candidateRows.some(row => row.scenario === scenario));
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
  const status = reasonCodes.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    benefit: status === 'PASS' ? 'cli-stdio-policy-and-receipt-enforcement' : 'unproven',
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
    realProcess: true,
    network: false,
    modelPlanning: false,
    productionWired: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
