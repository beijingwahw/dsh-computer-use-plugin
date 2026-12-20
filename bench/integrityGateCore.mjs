// Frontier Benchmark Integrity Gate: deterministic, fail-closed auditing of
// suite/report evidence. Pure core only; CLI owns all filesystem IO.
export const INTEGRITY_SCHEMA = 'bench-integrity/1';

export const INDEPENDENT_EVALUATION_CHANNELS = Object.freeze([
  'independent-local',
  'independent-host',
  'osworld-artifact-evaluator',
  'osworld-official-evaluator',
]);

const AGENT_CONTROLLED_CHANNELS = new Set([
  'agent', 'agent-self-report', 'agent-controlled', 'self', 'model', 'self-reported',
]);
const NULL_AGENT_MODES = new Set(['null', 'none', 'noop', 'null-agent', 'inactive']);
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SEVERITY_RANK = { critical: 0, major: 1 };

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareCodePoints(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeChannel(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeMode(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizePath(value) {
  return typeof value === 'string'
    ? value.trim().replace(/\\+/g, '/').replace(/\/+$/, '').toLowerCase()
    : '';
}

function taskList(suite) {
  if (Array.isArray(suite)) return suite;
  if (isRecord(suite) && Array.isArray(suite.tasks)) return suite.tasks;
  return null;
}

function resultList(report) {
  if (!isRecord(report)) return null;
  if (Array.isArray(report.results)) return report.results;
  if (isRecord(report.report) && Array.isArray(report.report.results)) return report.report.results;
  return null;
}

function primaryResults(results) {
  return results.filter(record => isRecord(record) && !record.rerunOf);
}

function countAgentActions(record) {
  if (!isRecord(record)) return 0;
  const toolCalls = Array.isArray(record.toolCalls)
    ? record.toolCalls.length
    : Array.isArray(record.events)
      ? record.events.filter(event => event?.ev === 'call' || event?.type === 'tool/call').length
      : 0;
  const assistantActions = Array.isArray(record.events)
    ? record.events.filter(event => event?.ev === 'assistant' || event?.type === 'assistant/message').length
    : 0;
  return toolCalls + assistantActions;
}

function agentVisibleText(task) {
  if (!isRecord(task)) return '';
  return JSON.stringify({
    prompt: task.prompt ?? '',
    expect: task.expect ?? [],
    anchors: task.anchors ?? [],
    checkpoints: task.checkpoints ?? [],
  });
}

function pathVariants(path) {
  const normalized = normalizePath(path);
  if (normalized === '') return [];
  const variants = new Set([normalized]);
  if (/^[a-z]:\//.test(normalized)) variants.add(normalized.replace(/^\//, ''));
  return [...variants];
}

function addViolation(violations, code, severity, detail, taskId) {
  violations.push({
    code,
    severity,
    ...(typeof taskId === 'string' && taskId !== '' ? { taskId } : {}),
    detail: String(detail ?? '').slice(0, 1_000),
  });
}

function emptyAudit() {
  return {
    schema: INTEGRITY_SCHEMA,
    ok: false,
    violations: [],
    summary: {
      expectedTasks: 0,
      observedTasks: 0,
      missingTaskIds: [],
      extraTaskIds: [],
      pass: 0,
      fail: 0,
      unknown: 0,
      nullAgent: false,
      independentE2Passes: 0,
    },
  };
}

function finalizeAudit(audit) {
  audit.violations.sort((a, b) =>
    (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || compareCodePoints(a.code, b.code)
    || compareCodePoints(a.taskId, b.taskId)
    || compareCodePoints(a.detail, b.detail));
  audit.summary.missingTaskIds.sort(compareCodePoints);
  audit.summary.extraTaskIds.sort(compareCodePoints);
  audit.ok = audit.violations.length === 0;
  return audit;
}

/** Audit suite/report integrity without IO. Malformed input becomes violations. */
export function auditBenchmarkIntegrity(input) {
  const audit = emptyAudit();
  const violations = audit.violations;
  try {
    if (!isRecord(input)) {
      addViolation(violations, 'invalid-input', 'critical', 'integrity audit input must be an object');
      return finalizeAudit(audit);
    }
    const suite = input.suite;
    const report = input.report;
    const tasks = taskList(suite);
    const results = resultList(report);
    if (!tasks) {
      addViolation(violations, 'suite-invalid', 'critical', 'suite must be an array or an object with tasks[]');
      return finalizeAudit(audit);
    }
    if (!results) {
      addViolation(violations, 'report-invalid', 'critical', 'report.results must be an array');
      return finalizeAudit(audit);
    }
    if (tasks.length === 0) addViolation(violations, 'suite-empty', 'critical', 'suite task set is empty');

    const suiteIntegrity = isRecord(suite) && isRecord(suite.integrity) ? suite.integrity : null;
    const reportIntegrity = isRecord(report) && isRecord(report.integrity) ? report.integrity : null;
    const suiteChannel = normalizeChannel(suiteIntegrity?.evaluationChannel);
    const reportChannel = normalizeChannel(report?.evaluationChannel);
    const independentChannels = new Set(INDEPENDENT_EVALUATION_CHANNELS);
    if (!suiteIntegrity) addViolation(violations, 'suite-integrity-missing', 'critical', 'suite.integrity declaration is required');
    else {
      if (!independentChannels.has(suiteChannel) || AGENT_CONTROLLED_CHANNELS.has(suiteChannel)) {
        addViolation(violations, 'suite-evaluation-channel', 'critical', `suite evaluation channel is not independent: ${suiteChannel || '(missing)'}`);
      }
      if (suiteIntegrity.agentControlledEvaluator !== false) {
        addViolation(violations, 'suite-evaluator-agent-controlled', 'critical', 'suite.integrity.agentControlledEvaluator must be false');
      }
    }
    if (!reportIntegrity) addViolation(violations, 'report-integrity-missing', 'critical', 'report.integrity declaration is required');
    else if (reportIntegrity.evaluatorAgentControlled !== false) {
      addViolation(violations, 'report-evaluator-agent-controlled', 'critical', 'report.integrity.evaluatorAgentControlled must be false');
    }
    if (!independentChannels.has(reportChannel) || AGENT_CONTROLLED_CHANNELS.has(reportChannel)) {
      addViolation(violations, 'report-evaluation-channel', 'critical', `report evaluation channel is not independent: ${reportChannel || '(missing)'}`);
    }
    if (suiteChannel && reportChannel && suiteChannel !== reportChannel) {
      addViolation(violations, 'evaluation-channel-mismatch', 'critical', `suite/report evaluation channels differ: ${suiteChannel} vs ${reportChannel}`);
    }
    const verifyChannel = normalizeChannel(report?.verify?.channel);
    if (verifyChannel && (!independentChannels.has(verifyChannel) || AGENT_CONTROLLED_CHANNELS.has(verifyChannel))) {
      addViolation(violations, 'verify-channel-not-independent', 'critical', `report.verify.channel is not independent: ${verifyChannel}`);
    }

    const agentMode = normalizeMode(report?.agentMode ?? report?.agent?.mode);
    if (agentMode === '') addViolation(violations, 'agent-mode-missing', 'major', 'report.agentMode is required to exclude null-agent scoring');

    const taskById = new Map();
    for (const task of tasks) {
      const id = isRecord(task) && typeof task.id === 'string' ? task.id.trim() : '';
      if (id === '' || !SAFE_ID_RE.test(id)) {
        addViolation(violations, 'suite-task-id-invalid', 'critical', `suite task id is missing or unsafe: ${id || '(missing)'}`);
        continue;
      }
      if (taskById.has(id)) addViolation(violations, 'suite-task-id-duplicate', 'critical', `duplicate suite task id: ${id}`, id);
      else taskById.set(id, task);
    }

    const primary = primaryResults(results);
    const recordById = new Map();
    for (const record of primary) {
      const id = typeof record?.id === 'string' ? record.id.trim() : '';
      if (id === '' || !SAFE_ID_RE.test(id)) {
        addViolation(violations, 'report-task-id-invalid', 'critical', `report task id is missing or unsafe: ${id || '(missing)'}`);
        continue;
      }
      if (!taskById.has(id)) addViolation(violations, 'report-task-extra', 'critical', `report contains a task outside the suite: ${id}`, id);
      if (recordById.has(id)) addViolation(violations, 'report-task-id-duplicate', 'critical', `duplicate primary report task: ${id}`, id);
      else recordById.set(id, record);
    }
    for (const id of taskById.keys()) {
      if (!recordById.has(id)) {
        audit.summary.missingTaskIds.push(id);
        addViolation(violations, 'report-task-missing', 'critical', `suite task is missing from the report denominator: ${id}`, id);
      }
    }
    for (const id of recordById.keys()) {
      if (!taskById.has(id)) audit.summary.extraTaskIds.push(id);
    }

    audit.summary.expectedTasks = tasks.length;
    audit.summary.observedTasks = primary.length;
    for (const record of primary) {
      if (record.pass === true) audit.summary.pass++;
      else if (record.pass === false) audit.summary.fail++;
      else audit.summary.unknown++;
    }
    const summary = isRecord(report?.summary) ? report.summary : null;
    if (!summary) addViolation(violations, 'report-summary-missing', 'critical', 'report.summary is required');
    else {
      for (const key of ['total', 'pass', 'fail', 'unknown']) {
        const expected = key === 'total' ? tasks.length : audit.summary[key];
        if (!Number.isInteger(summary[key]) || summary[key] !== expected) {
          addViolation(violations, 'report-summary-mismatch', 'critical', `report.summary.${key} must equal ${expected}, got ${String(summary[key])}`);
        }
      }
      if (Number.isInteger(summary.total) && Number.isInteger(summary.pass) && Number.isInteger(summary.fail) && Number.isInteger(summary.unknown)
          && summary.pass + summary.fail + summary.unknown !== summary.total) {
        addViolation(violations, 'report-denominator-mismatch', 'critical', 'report.summary pass + fail + unknown must equal total');
      }
    }

    const explicitNullAgent = NULL_AGENT_MODES.has(agentMode);
    const inferredNullAgent = agentMode === '' && primary.length > 0 && primary.every(record => countAgentActions(record) === 0);
    audit.summary.nullAgent = explicitNullAgent || inferredNullAgent;
    if (audit.summary.nullAgent && audit.summary.pass > 0) {
      addViolation(violations, 'null-agent-scored', 'critical', 'null-agent or zero-action evidence must not produce a passing score');
    }

    for (const record of primary) {
      const id = typeof record?.id === 'string' ? record.id.trim() : '';
      const task = taskById.get(id);
      if (record.pass !== true) continue;
      let independentPass = true;
      if (record.harnessError || record.timedOut === true || (Number.isFinite(record.turnErrors) && record.turnErrors > 0)) {
        independentPass = false;
        addViolation(violations, 'crash-or-timeout-pass', 'critical', 'harness error, timeout, or turn error cannot be a passing task', id);
      }
      if (countAgentActions(record) === 0) {
        independentPass = false;
        addViolation(violations, 'pass-without-agent-actions', 'critical', 'passing task has no tool calls or assistant actions', id);
      }
      if (!task?.verify) {
        independentPass = false;
        addViolation(violations, 'pass-without-independent-e2', 'critical', 'passing task has no suite verify block', id);
      } else if (!isRecord(record.verify) || record.verify.pass !== true) {
        independentPass = false;
        addViolation(violations, 'pass-without-e2-receipt', 'critical', 'passing task lacks a successful independent E2 receipt', id);
      } else if (record.verify.channelError === true) {
        independentPass = false;
        addViolation(violations, 'pass-with-e2-channel-error', 'critical', 'passing task has an E2 channel error', id);
      } else {
        const taskVerifyChannel = normalizeChannel(record.verify.channel);
        if (taskVerifyChannel && (!independentChannels.has(taskVerifyChannel) || AGENT_CONTROLLED_CHANNELS.has(taskVerifyChannel))) {
          independentPass = false;
          addViolation(violations, 'task-verify-channel-not-independent', 'critical', `task E2 channel is not independent: ${taskVerifyChannel}`, id);
        }
      }
      if (independentPass) audit.summary.independentE2Passes++;
    }

    const goldArtifacts = suiteIntegrity?.goldArtifacts;
    if (goldArtifacts !== undefined) {
      if (!Array.isArray(goldArtifacts)) {
        addViolation(violations, 'gold-declaration-invalid', 'critical', 'suite.integrity.goldArtifacts must be an array');
      } else {
        for (const gold of goldArtifacts) {
          const path = isRecord(gold) && typeof gold.path === 'string' ? gold.path.trim() : '';
          if (path === '' || !isRecord(gold) || gold.agentVisible !== false) {
            addViolation(violations, 'gold-agent-visible', 'critical', `gold artifact must declare agentVisible:false: ${path || '(missing path)'}`);
            continue;
          }
          const variants = pathVariants(path);
          for (const task of tasks) {
            if (!isRecord(task)) continue;
            const visible = agentVisibleText(task).toLowerCase();
            if (variants.some(variant => visible.includes(variant))) {
              addViolation(violations, 'gold-path-agent-visible', 'critical', `gold path appears in agent-visible task fields: ${path}`, task.id);
            }
          }
        }
        if (goldArtifacts.length > 0 && reportIntegrity?.goldArtifactsAccessibleToAgent !== false) {
          addViolation(violations, 'gold-isolation-unproven', 'critical', 'report.integrity.goldArtifactsAccessibleToAgent must be false when gold is declared');
        }
      }
    }
    if (reportIntegrity?.goldArtifactsAccessibleToAgent === true) {
      addViolation(violations, 'gold-accessible-to-agent', 'critical', 'report declares gold artifacts accessible to the agent');
    }
  } catch (error) {
    addViolation(violations, 'audit-error', 'critical', error instanceof Error ? error.message : String(error));
  }
  return finalizeAudit(audit);
}

export function renderIntegrityMarkdown(audit) {
  const lines = [
    '# Benchmark Integrity Gate',
    '',
    `- schema: \`${audit.schema}\``,
    `- ok: **${audit.ok ? 'PASS' : 'FAIL'}**`,
    `- tasks: ${audit.summary.observedTasks}/${audit.summary.expectedTasks} observed`,
    `- pass/fail/unknown: ${audit.summary.pass}/${audit.summary.fail}/${audit.summary.unknown}`,
    `- null-agent: ${audit.summary.nullAgent ? 'yes' : 'no'}`,
    `- independent E2 passes: ${audit.summary.independentE2Passes}`,
    '',
    '## Violations',
    '',
  ];
  if (audit.violations.length === 0) lines.push('None.');
  else for (const item of audit.violations) {
    lines.push(`- **${item.severity}** \`${item.code}\`${item.taskId ? ` [${item.taskId}]` : ''}: ${item.detail}`);
  }
  return lines.join('\n');
}

