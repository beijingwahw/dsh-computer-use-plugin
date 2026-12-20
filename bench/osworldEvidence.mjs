import { createHash } from 'node:crypto';
import { cpSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SUMMARY_BYTES = 16 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DECIMAL_SCALAR = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function readBounded(file, maxBytes) {
  const size = statSync(file).size;
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
    throw new Error(`${file} exceeds ${maxBytes} bytes`);
  }
  return readFileSync(file);
}

function summaryLocation(summaryFile) {
  const summaryPath = path.resolve(summaryFile);
  const runRoot = path.dirname(path.dirname(summaryPath));
  if (summaryPath !== path.join(runRoot, 'summary', 'results.json')) {
    throw new Error('OSWorld summary must use the canonical summary/results.json layout');
  }
  const root = realpathSync(runRoot);
  if (realpathSync(summaryPath) !== path.join(root, 'summary', 'results.json')) {
    throw new Error('OSWorld summary escapes or aliases the result root');
  }
  return { summaryPath, runRoot };
}

function confinedTaskDir(runRoot, taskDir) {
  const root = realpathSync(runRoot);
  if (!lstatSync(taskDir, { throwIfNoEntry: false })) return null;
  const base = realpathSync(taskDir);
  if (base !== root && !base.startsWith(root + path.sep)) {
    throw new Error(`task result directory escapes run root: ${taskDir}`);
  }
  const relative = path.relative(root, taskDir);
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error(`task result directory escapes run root: ${taskDir}`);
  }
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (lstatSync(current).isSymbolicLink()) {
      throw new Error(`task result directory must not be a symbolic link or alias: ${current}`);
    }
  }
  if (base !== taskDir) {
    throw new Error(`task result directory aliases another identity: ${taskDir}`);
  }
  return taskDir;
}

function childDirectories(parent) {
  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(parent, entry.name))
    .sort();
}

function findTaskDir(runRoot, application, taskId) {
  const direct = path.join(runRoot, application, taskId);
  const candidates = lstatSync(direct, { throwIfNoEntry: false }) ? [direct] : [];
  for (const actionSpace of childDirectories(runRoot)) {
    if (path.basename(actionSpace) === 'summary') continue;
    for (const observationType of childDirectories(actionSpace)) {
      if (path.join(actionSpace, observationType) === path.dirname(direct)) continue;
      for (const model of childDirectories(observationType)) {
        const candidate = path.join(model, application, taskId);
        if (lstatSync(candidate, { throwIfNoEntry: false })) candidates.push(candidate);
      }
    }
  }
  if (candidates.length > 1) {
    throw new Error(`OSWorld task ${application}/${taskId} is ambiguous across multiple result directories`);
  }
  return candidates.length ? confinedTaskDir(runRoot, candidates[0]) : null;
}

function confinedFile(runRoot, taskDir, name) {
  if (!lstatSync(taskDir, { throwIfNoEntry: false })) return null;
  const root = realpathSync(runRoot);
  const base = realpathSync(taskDir);
  if (base !== root && !base.startsWith(root + path.sep)) {
    throw new Error(`task result directory escapes run root: ${taskDir}`);
  }
  const file = path.join(taskDir, name);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const actual = realpathSync(file);
  if (actual !== base && !actual.startsWith(base + path.sep)) {
    throw new Error(`${name} escapes task result directory`);
  }
  return file;
}

function scoreOf(value, source) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${source} score must be a finite number in [0,1]`);
  }
  return value;
}

function scalarScore(text, source) {
  const raw = text.trim();
  if (!raw || /\s/.test(raw) || !DECIMAL_SCALAR.test(raw)) {
    throw new Error(`${source} must contain one decimal scalar score`);
  }
  return scoreOf(Number(raw), source);
}

function actionName(action) {
  if (typeof action === 'string') {
    return ['WAIT', 'FAIL', 'DONE', 'ASK_USER'].includes(action) ? action : 'python_command';
  }
  if (action && typeof action === 'object') {
    if (typeof action.function_name === 'string' && action.function_name) return action.function_name;
    if (typeof action.action_type === 'string' && action.action_type) return action.action_type;
  }
  return 'action';
}

function parseTrajectory(file, status, application, taskId) {
  if (!file) return { histRows: [], observedSteps: null, observedActions: null, askUserCount: null, sha256: null, terminalError: null };
  const bytes = readBounded(file, MAX_ARTIFACT_BYTES);
  const text = bytes.toString('utf8');
  const rows = [];
  const steps = new Set();
  let actions = 0;
  let askUser = 0;
  let terminalError = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`traj.jsonl line ${i + 1} is not valid JSON`); }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error(`traj.jsonl line ${i + 1} must be an object`);
    }
    const keys = Object.keys(row);
    if (Object.hasOwn(row, 'Error') && keys.length !== 1) {
      throw new Error(`traj.jsonl line ${i + 1} terminal Error row must contain only Error`);
    }
    if (keys.length === 1 && keys[0] === 'Error' && typeof row.Error === 'string' && row.Error.trim()) {
      if (status !== 'error') {
        throw new Error(`traj.jsonl line ${i + 1} has invalid step_num`);
      }
      if (row.Error !== `Time limit exceeded in ${application}/${taskId}`) {
        throw new Error(`traj.jsonl line ${i + 1} terminal Error row must match the official timeout identity`);
      }
      if (lines.slice(i + 1).some((next) => next.trim())) {
        throw new Error(`traj.jsonl line ${i + 1} terminal Error row must be last`);
      }
      terminalError = row.Error;
      continue;
    }
    if (!Number.isInteger(row.step_num) || row.step_num < 1) {
      throw new Error(`traj.jsonl line ${i + 1} has invalid step_num`);
    }
    if (row.phase_index !== undefined && row.phase_index !== null &&
        (!Number.isInteger(row.phase_index) || row.phase_index < 1)) {
      throw new Error(`traj.jsonl line ${i + 1} has invalid phase_index`);
    }
    const phase = row.phase_index ?? 1;
    rows.push({ row, line: i + 1, phase });
  }

  const histRows = [];
  for (const { row, phase } of rows) {
    const step = `${phase}:${row.step_num}`;
    const modelType = row.model_output?.action_type;
    if (row.batch_rejected === true || modelType === 'parsing_error' || modelType === 'safety_error') {
      histRows.push({
        ev: 'turn_error', step, phase,
        error: row.model_output?.parameters?.reason ?? row.execution_error ?? modelType ?? 'batch_rejected',
      });
    }
    if (row.action === undefined || row.action === null) continue;
    actions++;
    steps.add(`${phase}:${row.step_num}`);
    const name = actionName(row.action);
    if (name === 'ASK_USER') askUser++;
    const executionError = row.execution_error ?? row.info?.execution_error;
    histRows.push({ ev: 'call', name, args: row.action, step, phase });
    histRows.push({
      ev: 'result', name, step, phase,
      isError: (typeof executionError === 'string' && executionError.length > 0) || row.info?.fail === true,
      text: executionError ?? (row.info?.fail === true ? 'explicit FAIL' : 'recorded by OSWorld'),
    });
  }
  return {
    histRows,
    observedSteps: steps.size,
    observedActions: actions,
    askUserCount: askUser,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    terminalError,
  };
}

export function loadOsworldServiceEvidence(root = fileURLToPath(new URL('./evidence/osworld-web-60c89fe', import.meta.url))) {
  const registryFile = path.join(root, 'services.json');
  const rootPath = realpathSync(root);
  const snapshotPath = name => {
    const segments = name.split('/');
    if (segments.length < 1 || segments.length > 2 || segments.some((segment, index) => !(index === 0 && segments.length === 1 && segment === '.gitmodules') && !SAFE_SEGMENT.test(segment))) {
      throw new Error('OSWorld static service snapshot entry is invalid');
    }
    const file = path.join(root, ...segments);
    const actual = realpathSync(file);
    if (actual !== rootPath && !actual.startsWith(rootPath + path.sep)) {
      throw new Error(`OSWorld static service snapshot escapes root: ${name}`);
    }
    return file;
  };
  const registryBytes = readBounded(registryFile, MAX_SUMMARY_BYTES);
  const registry = JSON.parse(registryBytes.toString('utf8'));
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)
      || registry.schema !== 'osworld-web-static-services/1'
      || registry.source?.repository !== 'Task-Web/OSWorld-web'
      || registry.source?.commit !== '60c89fe6a8ed934668619d8d26132848239eb8ee'
      || !Array.isArray(registry.services)
      || registry.services.some(service => !service || typeof service !== 'object' || Array.isArray(service)
        || typeof service.submodule !== 'string' || !SAFE_SEGMENT.test(service.submodule))) {
    throw new Error('OSWorld static service registry schema or source identity is invalid');
  }
  const snapshotBytes = new Map();
  for (const [name, expectedHash] of Object.entries(registry.source.files ?? {})) {
    if (typeof name !== 'string' || name.includes('\\') || typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      throw new Error('OSWorld static service snapshot entry is invalid');
    }
    const bytes = readBounded(snapshotPath(name), MAX_SUMMARY_BYTES);
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== expectedHash) throw new Error(`OSWorld static service snapshot hash mismatch: ${name}`);
    snapshotBytes.set(name, bytes);
  }
  const requiredSnapshots = [
    'docker-compose.yml', 'README.md', '.gitmodules', 'parent-tree.json',
    'trippza_web/tree.json', 'insurance_claim_web/tree.json',
    ...registry.services.map(service => `${service.submodule}/web-compose.yml`),
  ];
  if (snapshotBytes.size !== requiredSnapshots.length || requiredSnapshots.some(name => !snapshotBytes.has(name))) {
    throw new Error('OSWorld static service registry must bind all pinned source and Compose snapshots');
  }
  const parentTree = JSON.parse(snapshotBytes.get('parent-tree.json').toString('utf8'));
  if (parentTree.sha !== '60c89fe6a8ed934668619d8d26132848239eb8ee'
      || !Array.isArray(parentTree.tree)) {
    throw new Error('OSWorld static service parent tree identity is invalid');
  }
  const gitlinks = new Map(parentTree.tree
    .filter(entry => entry?.type === 'commit' && typeof entry.path === 'string' && typeof entry.sha === 'string')
    .map(entry => [entry.path, entry.sha]));
  const compose = snapshotBytes.get('docker-compose.yml').toString('utf8');
  const readme = snapshotBytes.get('README.md').toString('utf8');
  const composeApps = [...compose.matchAll(/^\s+-\s+\.\/([^/]+)\/web-compose\.yml\s*$/gm)].map(match => match[1]);
  const readmeRows = [...readme.matchAll(/^\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|/gm)]
    .map(match => ({ sites: match[1].split(',').map(site => site.trim()), submodule: match[2] }));
  const readmeBySubmodule = new Map(readmeRows.map(row => [row.submodule, row.sites]));
  const services = registry.services;
  if (services.length !== 24 || composeApps.length !== 24 || readmeRows.length !== 22
      || new Set(composeApps).size !== 24 || new Set(readmeBySubmodule).size !== 22) {
    throw new Error('OSWorld static service snapshot counts are inconsistent');
  }
  const seenSites = new Set();
  const seenSubmodules = new Set();
  for (const service of services) {
    if (!service || typeof service !== 'object' || Array.isArray(service)
        || typeof service.site !== 'string' || !SAFE_SEGMENT.test(service.site)
        || typeof service.submodule !== 'string' || !SAFE_SEGMENT.test(service.submodule)
        || typeof service.readmeListed !== 'boolean' || !Array.isArray(service.hostnames)
        || service.hostnames.some(hostname => typeof hostname !== 'string' || !/^[a-z0-9.-]+$/.test(hostname))) {
      throw new Error('OSWorld static service entry is invalid');
    }
    if (seenSites.has(service.site) || seenSubmodules.has(service.submodule)) {
      throw new Error(`duplicate OSWorld static service identity: ${service.site}/${service.submodule}`);
    }
    seenSites.add(service.site);
    seenSubmodules.add(service.submodule);
    const readmeSites = readmeBySubmodule.get(service.submodule);
    if (service.readmeListed !== !!readmeSites
        || JSON.stringify(service.hostnames) !== JSON.stringify(readmeSites ?? [])) {
      throw new Error(`OSWorld static service README mapping mismatch: ${service.submodule}`);
    }
    const composeName = `${service.submodule}/web-compose.yml`;
    const composeText = snapshotBytes.get(composeName)?.toString('utf8');
    if (!composeText) throw new Error(`OSWorld static service Compose evidence is missing: ${composeName}`);
    const labels = Object.fromEntries([...composeText.matchAll(/^\s+([A-Za-z0-9_.-]+):\s+"([^"]+)"\s*$/gm)]
      .map(match => [match[1], match[2]])
      .filter(([key]) => key === 'caddy' || key.startsWith('caddy.')));
    if (!labels.caddy || !Object.keys(labels).some(key => key.includes('reverse_proxy'))) {
      throw new Error(`OSWorld static service Compose route evidence is missing: ${composeName}`);
    }
    const routeTemplates = labels.caddy
      .replaceAll('${CADDY_SCHEME-http://}', 'http://')
      .replaceAll('${CADDY_SCHEME-https://}', 'https://')
      .replaceAll('${HOST_SUFFIX:-localhost}', 'localhost')
      .split(',').map(route => route.trim()).filter(Boolean);
    const composeHostnames = routeTemplates.map(route => {
      const match = route.match(/^[a-z][a-z0-9+.-]*:\/\/([a-z0-9.-]+)(?:\/|$)/i);
      if (!match) throw new Error(`OSWorld static service Compose route is invalid: ${composeName}`);
      return match[1];
    });
    if (!composeHostnames.length) throw new Error(`OSWorld static service Compose route is empty: ${composeName}`);
    service.composeEvidence = { snapshot: composeName, labels, hostnames: composeHostnames };
  }
  if (JSON.stringify([...seenSubmodules].sort()) !== JSON.stringify([...composeApps].sort())) {
    throw new Error('OSWorld static service registry does not match compose runtime apps');
  }
  const inventory = registry.composeRouteInventory;
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)
      || inventory.runtimeAppCount !== 24 || inventory.routeCount !== 25
      || inventory.uniqueHostnameCount !== 25 || inventory.claimedServiceCount !== 31
      || inventory.hostnameCountGap !== 6 || inventory.authoritativeTaskFacingServiceCount !== null
      || !Array.isArray(inventory.routes) || inventory.routes.length !== 24) {
    throw new Error('OSWorld static service Compose route inventory is invalid');
  }
  const routeBySubmodule = new Map();
  for (const route of inventory.routes) {
    if (!route || typeof route !== 'object' || Array.isArray(route)
        || typeof route.submodule !== 'string' || !SAFE_SEGMENT.test(route.submodule)
        || typeof route.commit !== 'string' || !/^[a-f0-9]{40}$/.test(route.commit)
        || route.snapshot !== `${route.submodule}/web-compose.yml`
        || typeof route.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(route.sha256)
        || !Array.isArray(route.hostnames) || !route.hostnames.length
        || route.hostnames.some(hostname => typeof hostname !== 'string' || !/^[a-z0-9.-]+\.localhost$/.test(hostname))) {
      throw new Error('OSWorld static service Compose route entry is invalid');
    }
    if (routeBySubmodule.has(route.submodule)) {
      throw new Error(`duplicate OSWorld static service Compose route: ${route.submodule}`);
    }
    routeBySubmodule.set(route.submodule, route);
  }
  if (routeBySubmodule.size !== services.length) {
    throw new Error('OSWorld static service Compose route inventory does not cover every runtime app');
  }
  const observedHostnames = [];
  for (const service of services) {
    const route = routeBySubmodule.get(service.submodule);
    if (!route || route.commit !== gitlinks.get(service.submodule)
        || route.sha256 !== registry.source.files?.[route.snapshot]
        || JSON.stringify(route.hostnames) !== JSON.stringify(service.composeEvidence.hostnames)) {
      throw new Error(`OSWorld static service Compose route evidence mismatch: ${service.submodule}`);
    }
    observedHostnames.push(...route.hostnames);
  }
  if (observedHostnames.length !== inventory.routeCount
      || new Set(observedHostnames).size !== inventory.uniqueHostnameCount) {
    throw new Error('OSWorld static service Compose hostname counts are inconsistent');
  }
  if (registry.scope?.runtimeAppCount !== 24 || registry.scope?.readmeRowCount !== 22
      || registry.scope?.composeHostnameCount !== 25 || registry.scope?.composeHostnameGapToClaim !== 6
      || registry.scope?.authoritativeTaskFacingServiceCount !== null
      || registry.scope?.unresolvedIdentitySlots !== 1
      || registry.scope?.evidenceLevel !== 'public-static-source'
      || registry.scope?.deployed !== false || registry.scope?.running !== false || registry.scope?.taskPass !== false
      || !Array.isArray(registry.excludedTemplates) || registry.excludedTemplates.length !== 1
      || registry.excludedTemplates[0] !== 'basesite') {
    throw new Error('OSWorld static service evidence scope is misstated');
  }
  return {
    ...registry,
    verification: {
      snapshotHashesVerified: true,
      snapshotCount: snapshotBytes.size,
      composeRuntimeApps: 24,
      readmeRows: 22,
      additionalComposeRouteEvidence: services.filter(service => !service.readmeListed && service.composeEvidence).length,
      composeRouteEvidence: services.filter(service => service.composeEvidence).length,
      composeRouteCount: observedHostnames.length,
      composeUniqueHostnameCount: new Set(observedHostnames).size,
    },
  };
}

function loadExpectedManifest(manifestFile) {
  if (typeof manifestFile !== 'string' || manifestFile.trim() === '') {
    throw new Error('OSWorld expected manifest path is required');
  }
  let bytes;
  let manifest;
  try {
    bytes = readBounded(path.resolve(manifestFile), MAX_SUMMARY_BYTES);
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`invalid OSWorld expected manifest: ${error.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || manifest.schema !== 'osworld-expected-tasks/1'
      || manifest.suiteName !== 'osworld-v2.1'
      || !Array.isArray(manifest.tasks) || manifest.tasks.length === 0) {
    throw new Error('OSWorld expected manifest schema, suiteName or tasks are invalid');
  }
  const tasks = new Set();
  for (const [index, task] of manifest.tasks.entries()) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new Error(`OSWorld expected manifest task ${index + 1} must be an object`);
    }
    const { application, task_id: taskId } = task;
    if (typeof application !== 'string' || !SAFE_SEGMENT.test(application) || application === '.' || application === '..'
        || typeof taskId !== 'string' || !SAFE_SEGMENT.test(taskId) || taskId === '.' || taskId === '..') {
      throw new Error(`OSWorld expected manifest task ${index + 1} has an unsafe identity`);
    }
    const identity = `${application}/${taskId}`;
    if (tasks.has(identity)) throw new Error(`duplicate OSWorld expected task identity: ${identity}`);
    tasks.add(identity);
  }
  return { tasks, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function loadOsworldSummary(summaryFile, options = {}) {
  const { summaryPath, runRoot } = summaryLocation(summaryFile);
  const expected = options.manifestFile === undefined ? null : loadExpectedManifest(options.manifestFile);
  let summaryBytes;
  let summary;
  try {
    summaryBytes = readBounded(summaryPath, MAX_SUMMARY_BYTES);
    summary = JSON.parse(summaryBytes.toString('utf8'));
  } catch (error) { throw new Error(`invalid OSWorld summary ${summaryPath}: ${error.message}`); }
  const summarySha256 = createHash('sha256').update(summaryBytes).digest('hex');
  if (!Array.isArray(summary) || summary.length === 0) {
    throw new Error('OSWorld summary must be a non-empty results[] array');
  }
  const seen = new Set();
  const raws = summary.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`OSWorld summary entry ${index + 1} must be an object`);
    }
    const { application, task_id: taskId, status } = entry;
    if (typeof application !== 'string' || !SAFE_SEGMENT.test(application) || application === '.' || application === '..') {
      throw new Error(`OSWorld summary entry ${index + 1} has unsafe application path segment`);
    }
    if (typeof taskId !== 'string' || !SAFE_SEGMENT.test(taskId) || taskId === '.' || taskId === '..') {
      throw new Error(`OSWorld summary entry ${index + 1} has unsafe task_id path segment`);
    }
    const identity = `${application}/${taskId}`;
    if (seen.has(identity)) throw new Error(`duplicate OSWorld task identity: ${identity}`);
    if (entry.taskSpecSha256 !== undefined &&
        (typeof entry.taskSpecSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.taskSpecSha256))) {
      throw new Error(`OSWorld task ${identity} has invalid taskSpecSha256`);
    }
    seen.add(identity);
    if (status !== 'success' && status !== 'error') {
      throw new Error(`OSWorld task ${identity} has invalid status`);
    }
    const score = scoreOf(entry.score, `OSWorld summary ${identity}`);
    if (status === 'error' && score !== 0) {
      throw new Error(`OSWorld error task ${identity} must have score 0`);
    }

    const taskDir = findTaskDir(runRoot, application, taskId);
    const resultTxtFile = taskDir ? confinedFile(runRoot, taskDir, 'result.txt') : null;
    const resultJsonFile = taskDir ? confinedFile(runRoot, taskDir, 'result.json') : null;
    const trajFile = taskDir ? confinedFile(runRoot, taskDir, 'traj.jsonl') : null;
    let resultKind = status === 'error' ? 'error-summary' : 'scalar';
    const hashes = { summary: summarySha256, ...(expected ? { manifest: expected.sha256 } : {}) };
    if (status === 'success' && !resultTxtFile) throw new Error(`OSWorld task ${identity} is missing result.txt`);
    if (resultTxtFile) {
      const resultTxtBytes = readBounded(resultTxtFile, MAX_ARTIFACT_BYTES);
      const scalar = scalarScore(resultTxtBytes.toString('utf8'), `result.txt ${identity}`);
      if (scalar !== score) throw new Error(`result.txt score ${scalar} disagrees with summary score ${score} for ${identity}`);
      hashes.resultTxt = createHash('sha256').update(resultTxtBytes).digest('hex');
    }
    if (resultJsonFile) {
      const resultJsonBytes = readBounded(resultJsonFile, MAX_ARTIFACT_BYTES);
      let payload;
      try { payload = JSON.parse(resultJsonBytes.toString('utf8')); } catch { throw new Error(`result.json ${identity} is not valid JSON`); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error(`result.json ${identity} must be an object`);
      }
      const dictScore = scoreOf(payload.score, `result.json ${identity}`);
      if (dictScore !== score) throw new Error(`result.json score ${dictScore} disagrees with summary score ${score} for ${identity}`);
      hashes.resultJson = createHash('sha256').update(resultJsonBytes).digest('hex');
      if (status === 'success') resultKind = 'dict';
    }
    const trajectory = parseTrajectory(trajFile, status, application, taskId);
    return {
      taskId,
      taskSpecSha256: entry.taskSpecSha256 ?? null,
      category: application,
      officialScore: score,
      officialStatus: status,
      resultKind,
      evaluationChannel: 'osworld-artifact-evaluator',
      observedSteps: trajectory.observedSteps,
      observedActions: trajectory.observedActions,
      askUserCount: trajectory.askUserCount,
      histRows: trajectory.histRows,
      toolCalls: trajectory.histRows.filter((row) => row.ev === 'call').map((row) => row.name),
      receipt: {
        pass: status === 'success' && score === 1,
        trajectoryPass: null,
        timedOut: trajectory.terminalError?.startsWith('Time limit exceeded in ') ?? false,
        waitedMs: null,
        timeoutPlan: null,
        harnessError: status === 'error' ? String(entry.err_message || trajectory.terminalError || 'OSWorld task status=error') : null,
        interrupted: false,
        promptUncertain: false,
        retries: [],
        e2: { present: false },
      },
      evidencePaths: {
        summary: path.relative(runRoot, summaryPath),
        ...(resultTxtFile ? { resultTxt: path.relative(runRoot, resultTxtFile) } : {}),
        ...(resultJsonFile ? { resultJson: path.relative(runRoot, resultJsonFile) } : {}),
        ...(trajFile ? { trajectory: path.relative(runRoot, trajFile) } : {}),
      },
      evidenceHashes: {
        ...hashes,
        ...(trajectory.sha256 ? { trajectory: trajectory.sha256 } : {}),
      },
    };
  });
  if (expected) {
    const missing = [...expected.tasks].filter(identity => !seen.has(identity)).sort();
    const unexpected = [...seen].filter(identity => !expected.tasks.has(identity)).sort();
    if (missing.length || unexpected.length) {
      throw new Error(`OSWorld expected task set mismatch: missing [${missing.join(', ')}]; unexpected [${unexpected.join(', ')}]`);
    }
  }
  return {
    kind: 'osworld',
    runId: path.basename(runRoot),
    suiteName: 'osworld-v2.1',
    provenance: 'unverified-artifact',
    evidenceRoot: runRoot,
    outcomeMeta: null,
    ...(expected ? { expectedTaskCount: expected.tasks.size, expectedManifestSha256: expected.sha256 } : {}),
    raws,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const evidence = loadOsworldServiceEvidence();
    console.log(`OSWorld static service evidence: ${evidence.services.length} runtime apps, ${evidence.verification.composeUniqueHostnameCount} unique Compose hostnames, ${evidence.verification.snapshotCount} hashes verified; authoritative 31-service roster unresolved`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
