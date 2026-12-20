import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'edge-bookmark-delete-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-bookmark-delete-'));
const profile = join(temp, 'profile');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const bookmarkPath = join(profile, 'Default', 'Bookmarks');
for (const dir of [profile, mmapDir]) mkdirSync(dir, { recursive: true });

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const { PLATFORM_PRESETS } = await import('../dist/vlm/providers/registry.js');
for (const preset of PLATFORM_PRESETS) {
  for (const key of preset.envKeys ?? []) delete process.env[key];
}
delete process.env.GLM_BASE_URL;
delete process.env.GLM_VLM_MODEL;

const { execFileBounded } = await import('../dist/processExec.js');
const originalFetch = globalThis.fetch;
const remoteFetchAttempts = [];
globalThis.fetch = async (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  let hostname = '';
  try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed URLs are not loopback */ }
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  if (!loopback) {
    remoteFetchAttempts.push(String(raw));
    throw new Error(`probe forbids non-loopback fetch: ${String(raw)}`);
  }
  return originalFetch(input, init);
};

const requests = [];
const pageTitle = `Edge Bookmark Delete ${process.pid}`;
const bookmarkName = `Delete Proof ${process.pid}`;
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:26px Segoe UI;margin:64px}h1{font-size:42px}</style></head><body><h1>BOOKMARK DELETE PAGE</h1></body></html>`;
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push({ path: url.pathname, at: Date.now(), method: req.method ?? 'GET' });
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname !== '/bookmark') {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
  });
  res.end(pageHtml);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/bookmark`;
const edgeArgs = [
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-extensions',
  '--disable-features=msEdgeSidebarV2,msEdgeStartupBoost',
  '--proxy-server=http://127.0.0.1:9',
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  '--remote-allow-origins=*',
  '--window-size=1200,800',
  '--force-device-scale-factor=1',
  pageUrl,
];
const launchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${edgeArgs.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', launchScript], { stdio: 'ignore' });

async function cdpEvaluate(target, expression) {
  const Socket = globalThis.WebSocket;
  if (typeof Socket !== 'function') throw new Error('global WebSocket is unavailable');
  const socket = new Socket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket open failed')), { once: true });
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP Runtime.evaluate timed out')), 3_000);
      socket.addEventListener('message', event => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.id !== 1) return;
          clearTimeout(timer);
          if (message.error) reject(new Error(JSON.stringify(message.error)));
          else resolve(message.result?.result?.value);
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  } finally {
    try { socket.close(); } catch { /* best effort */ }
  }
}

async function listEdgeProbeProcesses() {
  const escaped = profile.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -like '*${escaped}*' } | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true,
  });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') return [];
  const parsed = JSON.parse(stdout);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.map(row => ({
    pid: Number(row.ProcessId),
    parentPid: Number(row.ParentProcessId),
    commandLine: String(row.CommandLine ?? ''),
  })).filter(row => Number.isInteger(row.pid) && row.pid > 0);
}

async function stopEdgeProbeProcesses() {
  const killed = [];
  for (const row of await listEdgeProbeProcesses()) {
    try {
      await execFileBounded('taskkill.exe', ['/PID', String(row.pid), '/T', '/F'], {
        timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
      });
      killed.push(row.pid);
    } catch { /* process may already have exited */ }
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = await listEdgeProbeProcesses();
    if (remaining.length === 0) return { killed, remaining: [] };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { killed, remaining: await listEdgeProbeProcesses() };
}

function readBookmarkTruth() {
  if (!existsSync(bookmarkPath)) return { exists: false, matches: [] };
  const parsed = JSON.parse(readFileSync(bookmarkPath, 'utf8'));
  const matches = [];
  const walk = (node, inBookmarkBar) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'url' && node.url === pageUrl) matches.push({ ...node, inBookmarkBar });
    for (const child of node.children ?? []) walk(child, inBookmarkBar);
  };
  for (const [rootName, root] of Object.entries(parsed.roots ?? {})) walk(root, rootName === 'bookmark_bar');
  return { exists: true, matches };
}

let backend;
let textReader;
let system;
let target = null;
let dialogTarget = null;
let pageTarget = null;
let report;
let cleanup = null;
let residualEdge = [];
let vlmConfigured = false;
let commandLineVerified = false;
let dialogCommandLineVerified = false;
let finalUiaTree = null;
let endpoint = '';
let bookmarkTruth = null;
let confirmCode = null;
let setConfirmCodeChannel = null;
let setFreshnessPort = null;
let defaultFreshnessPort = null;
const setup = {};
const diagnostics = {};
const hotkeyOutputs = [];
const typeOutputs = [];
const clickOutputs = [];
const approvalOutputs = [];
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 14,
  autonomyTimeBudgetSec: 120,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
  enableOcr: true,
  ocrLang: 'eng',
  autonomyUiaPerception: true,
  autonomyW1Exec: true,
  actionSettleMs: 50,
  verifyActions: true,
  enableRiskGate: true,
  enableApprovalGate: true,
  enableNotarizationLock: false,
  notarySemanticHandshake: false,
  enableUIMemory: false,
  enableJournal: false,
  kernelEvolutionEnabled: false,
  vlmApiKey: '',
  localVisionApi: '',
  finalStateChecksPath: '',
};

function parseToolOutput(value) {
  return JSON.parse(String(value));
}

async function pageTargets() {
  const rows = await (await fetch(`${endpoint}/json/list`)).json();
  return rows.filter(item => item.type === 'page');
}

async function refreshPageTarget() {
  const pages = await pageTargets();
  pageTarget = pages.find(item => item.url === pageUrl) ?? null;
  return pages;
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const center = element => ({
  x: element.rect.x + element.rect.width / 2,
  y: element.rect.y + element.rect.height / 2,
});

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found: ${EDGE}`);
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/textReader.js'),
    import('../dist/approval.security.js'),
    import('../dist/popupDetector.freshness.js'),
  ]);
  backend = modules[0];
  system = modules[1].system;
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  textReader = modules[4];
  setConfirmCodeChannel = modules[5].setConfirmCodeChannel;
  setConfirmCodeChannel(delivery => {
    confirmCode = delivery.confirmCode;
    return true;
  });
  setFreshnessPort = modules[6].setFreshnessPort;
  defaultFreshnessPort = modules[6].defaultFreshnessPort;
  setFreshnessPort(defaultFreshnessPort());
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const activePort = join(profile, 'DevToolsActivePort');
  await waitFor(() => existsSync(activePort), 20_000, 'DevToolsActivePort');
  const [debugPort] = readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
  endpoint = `http://127.0.0.1:${debugPort}`;
  await waitFor(async () => {
    await refreshPageTarget();
    return pageTarget !== null && (await pageTargets()).length === 1;
  }, 20_000, 'initial CDP page target');
  setup.cdp_endpoint = endpoint;
  setup.page_url = pageUrl;
  setup.page_title = pageTitle;
  setup.bookmark_name = bookmarkName;

  const tools = buildAllTools(config);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  for (const name of ['list_windows', 'switch_window', 'press_hotkey', 'type_text', 'click_mouse', 'take_screenshot', 'request_approval', 'grant_approval']) {
    if (!byName.has(name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const listWindows = byName.get('list_windows');
  const switchWindow = byName.get('switch_window');
  const pressHotkey = byName.get('press_hotkey');
  const typeText = byName.get('type_text');
  const clickMouse = byName.get('click_mouse');
  const takeScreenshot = byName.get('take_screenshot');
  const requestApproval = byName.get('request_approval');
  const grantApproval = byName.get('grant_approval');
  const listWindowsOutput = async () => parseToolOutput(await listWindows.execute({}, undefined));
  const call = async (tool, args, phase, outputList) => {
    const output = parseToolOutput(await tool.execute(args, undefined));
    outputList.push({ phase, output });
    return output;
  };

  await waitFor(async () => {
    const listed = await listWindowsOutput();
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(pageTitle)) ?? null;
    return target !== null;
  }, 20_000, 'isolated Edge window enumeration');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const windowSwitch = await call(switchWindow, { windowId: target.window_id }, 'window', []);
  diagnostics.window_switch = windowSwitch;
  if (windowSwitch.status !== 'SUCCESS' || windowSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(windowSwitch)}`);
  }
  setup.foreground_after_window_switch = await system.getForegroundWindowIdentity();
  const initialPage = await cdpEvaluate(pageTarget, `({href:location.href,title:document.title,visibility:document.visibilityState})`);
  diagnostics.initial_page = initialPage;

  const openBookmark = await call(pressHotkey, { keys: ['ctrl', 'd'] }, 'open-bookmark', hotkeyOutputs);
  await waitFor(async () => {
    const listed = await listWindowsOutput();
    dialogTarget = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && item.title === '已添加到收藏夹') ?? null;
    return dialogTarget !== null;
  }, 10_000, 'bookmark dialog window');
  const dialogProcess = (await listEdgeProbeProcesses()).find(item => item.pid === dialogTarget.process_id);
  dialogCommandLineVerified = dialogProcess?.commandLine.includes(profile) === true;
  if (!dialogCommandLineVerified) throw new Error('bookmark dialog is not bound to this probe profile');
  setup.dialog_window_id = dialogTarget.window_id;
  setup.dialog_command_line_verified = dialogCommandLineVerified;

  const dialogSwitch = await call(switchWindow, { windowId: dialogTarget.window_id }, 'dialog', []);
  diagnostics.dialog_switch = dialogSwitch;
  if (dialogSwitch.status !== 'SUCCESS' || dialogSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify bookmark dialog handoff: ${JSON.stringify(dialogSwitch)}`);
  }
  const dialogTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: dialogTarget.window_id,
  });
  diagnostics.dialog_uia_tree = dialogTree;
  const nameEdit = (dialogTree.elements ?? []).find(element => element.role === 'edit' && element.name === '收藏夹名称');
  const doneButton = (dialogTree.elements ?? []).find(element => element.role === 'button' && element.name === '完成');
  if (!nameEdit || !doneButton) throw new Error('production UIA did not expose unique bookmark name and Done controls');
  const clickName = await call(clickMouse, { ...center(nameEdit), target_description: '收藏夹名称输入框' }, 'click-bookmark-name', clickOutputs);
  const typeName = await call(typeText, { text: bookmarkName, clearFirst: true }, 'type-bookmark-name', typeOutputs);
  const clickDone = await call(clickMouse, { ...center(doneButton), target_description: '完成收藏夹按钮' }, 'click-done', clickOutputs);
  await waitFor(async () => {
    const listed = await listWindowsOutput();
    return !(listed.state_anchor?.windows ?? []).some(item => item.window_id === dialogTarget.window_id && item.title === '已添加到收藏夹');
  }, 10_000, 'bookmark dialog close');
  await waitFor(() => readBookmarkTruth().matches.some(item => item.name === bookmarkName), 10_000, 'persisted bookmark entry');
  const createdBookmark = readBookmarkTruth();

  const showBookmarkBar = await call(pressHotkey, { keys: ['ctrl', 'shift', 'b'] }, 'show-bookmark-bar', hotkeyOutputs);
  const bookmarkBarTree = await waitFor(async () => {
    const tree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    return tree.elements.some(element => element.role === 'listitem' && element.name === bookmarkName) ? tree : null;
  }, 10_000, 'bookmark bar UIA item before delete');
  diagnostics.bookmark_bar_before_delete = bookmarkBarTree;
  const bookmarkItemBefore = bookmarkBarTree.elements.find(element => element.role === 'listitem' && element.name === bookmarkName);
  if (!bookmarkItemBefore) throw new Error('bookmark bar item disappeared before delete');

  const openEditor = await call(pressHotkey, { keys: ['ctrl', 'd'] }, 'open-bookmark-editor', hotkeyOutputs);
  await waitFor(async () => {
    const listed = await listWindowsOutput();
    dialogTarget = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && item.window_id !== target.window_id
      && /收藏夹|bookmark/i.test(item.title ?? '')) ?? null;
    return dialogTarget !== null;
  }, 10_000, 'bookmark editor window');
  setup.editor_window_id = dialogTarget.window_id;
  setup.editor_title = dialogTarget.title;
  const editorSwitch = await call(switchWindow, { windowId: dialogTarget.window_id }, 'editor', []);
  diagnostics.editor_switch = editorSwitch;
  if (editorSwitch.status !== 'SUCCESS' || editorSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify bookmark editor handoff: ${JSON.stringify(editorSwitch)}`);
  }
  const editorTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: dialogTarget.window_id,
  });
  diagnostics.editor_uia_tree = editorTree;
  const deleteButton = (editorTree.elements ?? []).find(element => element.role === 'button' && element.name === '删除');
  if (!deleteButton) throw new Error('production UIA did not expose the bookmark Delete button');
  const deletePoint = center(deleteButton);
  const approvalRequest = await call(requestApproval, {
    description: 'Delete the isolated probe bookmark from the temporary Edge profile',
    consequence: 'Removes only the temporary probe bookmark; the page remains open.',
    target: {
      tool: 'click_mouse',
      target_description: '删除收藏夹按钮',
      x: deletePoint.x,
      y: deletePoint.y,
    },
  }, 'request-delete-approval', approvalOutputs);
  const approvalToken = approvalRequest.state_anchor?.token;
  if (!approvalToken || typeof confirmCode !== 'string' || confirmCode.length === 0) {
    throw new Error('production approval request did not mint a target-bound token with an out-of-band code');
  }
  const approvalGrant = await call(grantApproval, {
    token: approvalToken,
    grant: true,
    confirm_code: confirmCode,
  }, 'grant-delete-approval', approvalOutputs);
  if (approvalGrant.status !== 'GRANTED') {
    throw new Error(`production approval grant failed: ${JSON.stringify(approvalGrant)}`);
  }
  const freshnessScreenshot = parseToolOutput(await takeScreenshot.execute({}, undefined));
  diagnostics.delete_freshness_screenshot = freshnessScreenshot;
  const clickDelete = await call(clickMouse, {
    ...deletePoint,
    target_description: '删除收藏夹按钮',
    approval_token: approvalToken,
  }, 'click-delete', clickOutputs);
  await waitFor(async () => {
    const listed = await listWindowsOutput();
    return !(listed.state_anchor?.windows ?? []).some(item => item.window_id === dialogTarget.window_id);
  }, 10_000, 'bookmark editor close');
  await waitFor(() => !readBookmarkTruth().matches.some(item => item.url === pageUrl), 10_000, 'bookmark store removal');
  const afterDelete = readBookmarkTruth();

  const finalBarTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_bookmark_bar_tree = finalBarTree;
  const finalPage = await cdpEvaluate(pageTarget, `({href:location.href,title:document.title,visibility:document.visibilityState})`);
  diagnostics.final_page = finalPage;
  finalUiaTree = finalBarTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const checks = {
    edge_profile_binding: commandLineVerified === true,
    initial_page_exact: initialPage?.href === pageUrl && initialPage?.title === pageTitle && initialPage?.visibility === 'visible',
    window_switch_verified: windowSwitch.status === 'SUCCESS' && windowSwitch.state_anchor?.focus_handoff?.verified === true,
    open_bookmark_success: openBookmark.status === 'SUCCESS',
    bookmark_dialog_enumerated: dialogTarget !== null,
    bookmark_dialog_profile_binding: dialogCommandLineVerified === true,
    dialog_switch_verified: dialogSwitch.status === 'SUCCESS' && dialogSwitch.state_anchor?.focus_handoff?.verified === true,
    bookmark_dialog_uia_controls: Boolean(nameEdit && doneButton),
    bookmark_name_click_success: clickName.status === 'SUCCESS',
    bookmark_name_type_success: typeName.status === 'SUCCESS',
    bookmark_name_uia_value_matched: typeName.state_anchor?.uia_value_match?.matched === true,
    bookmark_done_click_success: clickDone.status === 'SUCCESS',
    created_bookmark_exact: createdBookmark.matches.length === 1
      && createdBookmark.matches[0]?.name === bookmarkName
      && createdBookmark.matches[0]?.url === pageUrl
      && createdBookmark.matches[0]?.type === 'url'
      && createdBookmark.matches[0]?.source === 'user_add'
      && createdBookmark.matches[0]?.inBookmarkBar === true,
    show_bookmark_bar_success: showBookmarkBar.status === 'SUCCESS',
    bookmark_bar_item_before_delete: Boolean(bookmarkItemBefore),
    open_editor_success: openEditor.status === 'SUCCESS',
    editor_enumerated: dialogTarget !== null,
    editor_switch_verified: editorSwitch.status === 'SUCCESS' && editorSwitch.state_anchor?.focus_handoff?.verified === true,
    editor_delete_button_present: Boolean(deleteButton),
    approval_request_pending: approvalRequest.status === 'PENDING_USER_CONSENT',
    approval_target_bound: approvalRequest.state_anchor?.target_binding?.bound === true,
    approval_granted: approvalGrant.status === 'GRANTED',
    delete_click_success: clickDelete.status === 'SUCCESS',
    bookmark_removed_from_store: afterDelete.matches.length === 0,
    bookmark_removed_from_bar: !(finalBarTree.elements ?? []).some(element => element.role === 'listitem' && element.name === bookmarkName),
    page_remains_open: finalPage?.href === pageUrl && finalPage?.title === pageTitle && finalPage?.visibility === 'visible',
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_page_present: (finalUiaTree?.elements ?? []).some(element => element.role === 'text' && element.name === 'BOOKMARK DELETE PAGE'),
    foreground_identity_matched: (await system.getForegroundWindowIdentity())?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/click_mouse/type_text with real isolated Microsoft Edge bookmark creation, editor reopening, UIA-grounded Delete click, bookmark-store and bookmark-bar removal proof, and unchanged open-page proof',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    click_outputs: clickOutputs,
    approval_outputs: approvalOutputs,
    created_bookmark_matches: createdBookmark.matches,
    final_bookmark_matches: afterDelete.matches,
    final_uia_tree: finalUiaTree,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      isolated_edge_profile: true,
      loopback_http_and_cdp: true,
      user_browser_profile_touched: false,
      user_tabs_touched: false,
      production_tool_entry: true,
      production_bookmark_creation: true,
      production_bookmark_delete: true,
      uia_bookmark_editor_grounding: true,
      independent_bookmark_store: true,
      independent_cdp_page_state: true,
      scripted_bookmark_or_delete: false,
      vlm_used: false,
      desktop_host_model_e2e: false,
      cross_platform: false,
      broad_real_task_determinism: false,
      comparative_best_in_world_evidence: false,
      top_level_goal_complete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production Edge bookmark deletion with independent bookmark/CDP truth',
    error: error?.stack ?? String(error),
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    click_outputs: clickOutputs,
    approval_outputs: approvalOutputs,
    final_uia_tree: finalUiaTree,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  try { setConfirmCodeChannel?.(null); } catch { /* best effort */ }
  try { setFreshnessPort?.(null); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  cleanup = await stopEdgeProbeProcesses();
  residualEdge = cleanup.remaining;
  bookmarkTruth = readBookmarkTruth();
  try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_edge_residual_zero = residualEdge.length === 0;
    report.checks.bookmark_absent_after_shutdown = bookmarkTruth.matches.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = cleanup;
  report.final_bookmark_matches_after_shutdown = bookmarkTruth.matches;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
