// Test-only transport. Chromium is an isolated, offline Playwright page.
// Block system input and model calls. The socket run uses a private loopback
// debugger, while fault injection uses a test transport over stdio.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = path => import(pathToFileURL(resolve(process.argv[2], path)).href);
const { system } = await load('system.js');
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
let external = 0;
const realFetch = globalThis.fetch;
const privatePort = process.argv[3];
const privateId = process.argv[4];
// Optional, trusted CLI argument for the isolated SQLite fixture only.
const dbFile = process.argv[5];
const database = dbFile ? new (await import('node:sqlite')).DatabaseSync(dbFile, { readOnly: true }) : undefined;
const query = database?.prepare('SELECT body FROM workspace WHERE id=1');
const origin = privatePort ? 'http://127.0.0.1:' + privatePort : null;
globalThis.fetch = async (url, options) => {
  if (origin && new URL(url).href === origin + '/json/list') return realFetch(url, options);
  external++;
  throw new Error('Unexpected network or model call');
};
for (const key of Object.keys(system)) {
  if (typeof system[key] === 'function') system[key] = () => { external++; throw new Error('Unexpected host port ' + key); };
}
const next = async () => {
  const line = await reader.next();
  return line.done ? null : JSON.parse(line.value);
};
const transport = {
  async request(method, params) {
    send({ method, params });
    const receipt = await next();
    if (!receipt || receipt.error) throw new Error('CDP request failed');
    return receipt.value;
  },
  async close() {},
};
send({ready:true});
while (true) {
  const command = await next();
  if (!command) break;
  const cfg = {
    autonomyBrowserMultiSelect:command.multi===true,
    autonomyBrowserNumericFeedback:command.numericFeedback===true,
    autonomyBrowserNumericTouch:command.numericTouch===true,
    autonomyBrowserTrees:command.trees===true,
    autonomyBrowserMenus:command.menus===true,
    autonomyBrowserPanelActions:command.panels===true,
    autonomyBrowserDialogs:command.dialogs===true,
    autonomyBrowserHighlight:command.highlight===true,
    autonomyBrowserPlacement:command.placement===true, autonomyBrowserPlacementSubmit:command.placementSubmit===true,
    autonomyBrowserReorder:command.reorder===true, autonomyBrowserReorderSubmit:command.reorderSubmit===true,
    autonomyBrowserCalendar:command.calendar===true,
    autonomyBrowserRanges:command.ranges===true, hotkeyBlacklist:command.blockedKeys??'',
    autonomyBrowserVisualChoices:command.visualChoices===true,
    autonomyBrowserChoiceTouch:command.choiceTouch===true,
    autonomyBrowserGestureSubmitTouch:command.gestureSubmitTouch===true,
    autonomyBrowserCardChoice:command.cardChoice===true,
    autonomyBrowserNumberOrder:command.numberOrder===true,
    autonomyBrowserFigures:command.figures===true, autonomyBrowserFigureAnswers:command.answers===true,
    autonomyBrowserPointRefinement:command.refine===true, autonomyBrowserPointSearch:command.pointSearch===true,
    autonomyBrowserPointCalibration:command.calibrate===true,
    autonomyBrowserSpatial: command.spatial===true, autonomyBrowserForms: command.forms===true, autonomyBrowserSearchTemplate: command.template??'',
    autonomyBrowserVisualCount:command.visualCount===true,
    autonomyEnabled: true, autonomyBrowserTransfer: command.transfer===true, autonomyBrowserFocus: command.focus===true, autonomyBrowserFields: command.typed === true,
    autonomyBrowserDateOrder: command.dateOrder ?? '', autonomyBrowserText: command.text === true,
    ...(command.trace ? {autonomyTracePath:command.trace} : {}), autonomyBrowserChoices: command.choices === true,
    autonomyBrowserStatePath: command.binding ?? '', finalStateChecksPath: command.finalChecks ?? '',
    autonomyBrowserSequence: command.sequence === true, autonomyBrowserReachCheck: command.reach === true, autonomyBrowserNativeInput: command.native === true,
    autonomyBrowserLayeredButtons: command.regions === true,
    autonomyBrowserSequenceReflow: command.reflow === true,
    autonomyMaxSteps: command.sequence ? (command.steps ?? 10) : command.choices ? (command.steps ?? 22) : command.explore ? (command.steps ?? 12) : 3, autonomyTimeBudgetSec: 20,
    autonomyBrowserExplore: command.explore === true,
    autonomyAllowTiers: command.grant ? 'benign,sensitive' : 'benign',
    autonomyVlmWhenUncertain: false, autonomyW1Exec: true, autonomyW1FrameGate: true,
    enableEpistemicGate: true, enableSelfModel: false, enableProphecy: false, dryRun: !!command.dry,
    localVisionApi: '', visionApiTimeoutMs: 8000,
  };
  if (origin) {
    cfg.autonomyBrowserEndpoint = origin;
    cfg.autonomyBrowserTargetId = privateId;
    cfg.autonomyBrowserPageUrl = command.page;
  }
  const tool = createAutonomousRunTool(cfg, origin ? (query ? { browserStateSource: {
    plan: command.plan, async read(signal) { signal.throwIfAborted(); return query.get().body; },
  }} : {}) : {
    webBrowserDriver: {
      endpoint: 'http://127.0.0.1:1', targetId: 'offline', expectedPageUrl: command.page,
      fetch: async () => Response.json([{type:'page',id:'offline',webSocketDebuggerUrl:'ws://127.0.0.1:1/devtools/page/offline'}]),
      connect: async () => transport,
    },
  });
  const reply = JSON.parse(await tool.execute({goal:command.goal, browser_goal:command.mode ?? 'execute',
    ...(command.tryPanels ? {autonomyBrowserPanelActions:true,autonomyBrowserExplore:true,autonomyBrowserSequence:true} : {}),
    ...(command.tryDialogs ? {autonomyBrowserDialogs:true,dialogs:true} : {}),
    ...(command.tryReflow ? {autonomyBrowserSequenceReflow:true,reflow:true} : {})}));
  if (external) throw new Error('Unexpected system port');
  if ([command.page, command.privateMarker, dbFile, command.binding, command.finalChecks].some(s => s && JSON.stringify(reply).includes(s))) {
    throw new Error('Private host data leaked');
  }
  if (command.choices && JSON.stringify(reply).includes('PRIVATE-CONTROL')) throw new Error('Unrequested label exposed');
  if (command.text && (command.literals ?? []).some(v=>JSON.stringify(reply).includes(v))) throw new Error('Field exposed');
  send({method:'result', ...(command.inspectEdits?{editPlan:reply.state_anchor?.edit_plan}:{}), ...(command.gestureSubmitTouch && reply.state_anchor?.preview && reply.state_anchor?.submit_pointer ? {submit_pointer:reply.state_anchor.submit_pointer}:{}), ...(command.inspectState && reply.state_anchor?.preview ? {state:reply.state_anchor.state_transition}:{}), ...(command.placement && (reply.state_anchor?.preview || reply.state_anchor?.placement?.layout) ? {placement:reply.state_anchor.placement,required_steps:reply.state_anchor.required_steps}:{}), ...(command.highlight && reply.state_anchor?.preview ? {highlight:reply.state_anchor.highlight}:{}), ...(command.reorder && reply.state_anchor?.preview ? {reorder:reply.state_anchor.reorder}:{}), ...(command.calendar && reply.state_anchor?.preview ? {calendar:reply.state_anchor.calendar}:{}), ...(command.ranges && reply.state_anchor?.preview?{range:reply.state_anchor.range,required_steps:reply.state_anchor.required_steps}:{}), ...(command.figures && reply.state_anchor?.preview ? {figure:reply.state_anchor.figure,pointer_type:reply.state_anchor.pointer_type,point:reply.state_anchor.point,required_steps:reply.state_anchor.required_steps}:{}), ...((command.calibrate||command.refine) && reply.state_anchor?.preview ? {gesture:reply.state_anchor.gesture}:{}), ...(command.pages ? {pagination:reply.state_anchor?.pagination} : {}), ...(command.layoutTest ? {diagnostic:reply.action,layout:reply.state_anchor?.row_binding,
    button:reply.state_anchor?.label} : {}), ...(command.forms ? {viewport_scan:reply.state_anchor?.viewport_scan,finish:reply.state_anchor?.finish,form_types:reply.state_anchor?.field_types,
    custom:reply.state_anchor?.custom_button,button_input:reply.state_anchor?.button_input} : {}), ...(command.transfer ? {source:reply.state_anchor?.source,field_count:reply.state_anchor?.field_count} : {}), ...(command.typed ? {field_types:reply.state_anchor?.field_types,selection_counts:reply.state_anchor?.selection_counts} : {}), ...(command.text ? {indices:reply.state_anchor?.change_indices,
    required_steps:reply.state_anchor?.required_steps,resumable:!!reply.state_anchor?.resume_token} : {}), ...(command.native ? {input_mode:reply.state_anchor?.browser_click?.input_mode ?? reply.state_anchor?.input_mode} : {}), ...(command.reach ? {point:reply.state_anchor?.point} : {}), ...(command.sequence ? {steps:reply.state_anchor?.steps, required:reply.state_anchor?.required_clicks,
    pending:reply.state_anchor?.pending_indices, wait:reply.state_anchor?.requested_wait_ms} : {}), ...(command.plan ? {final:reply.state_anchor?.final_state?.status} : {}), ...(command.choices ? { indices:reply.state_anchor?.change_indices,
    required:reply.state_anchor?.required_clicks, pending:reply.state_anchor?.form_pending,
    minimum:reply.state_anchor?.minimum_clicks, steps:reply.state_anchor?.steps, final:reply.state_anchor?.final_state?.status } : {}), status:reply.status, phase:reply.state_anchor?.phase,
    ...(reply.state_anchor?.region_scroll ? {region_scroll:reply.state_anchor.region_scroll} : {}),
    ...(command.numericFeedback && reply.state_anchor?.numeric ? {numeric:reply.state_anchor.numeric} : {}),
    ...(command.trees && reply.state_anchor?.tree ? {tree:reply.state_anchor.tree} : {}),
    ...(command.menus && reply.state_anchor?.menu ? {menu:reply.state_anchor.menu,risk:reply.state_anchor.risk}:{}),
    ...(command.panels && reply.state_anchor?.panel ? {panel:reply.state_anchor.panel,risk:reply.state_anchor.risk}:{}),
    ...(command.dialogs && reply.state_anchor?.dialog ? {dialog:reply.state_anchor.dialog,risk:reply.state_anchor.risk}:{}),
    ...(command.reflow ? {reflow:reply.state_anchor?.sequence_reflow} : {}),
    ...(command.explore ? {steps:reply.state_anchor?.steps, targetVisible:reply.state_anchor?.target_visible,
      notes:reply.state_anchor?.execution_notes} : {}),
    summary:reply.action, receipt:reply.state_anchor?.browser_click ?? reply.state_anchor?.browser_focus ?? reply.state_anchor?.browser_form, evidence:reply.state_anchor?.evidence, preview:reply.state_anchor?.preview});
}
database?.close();
