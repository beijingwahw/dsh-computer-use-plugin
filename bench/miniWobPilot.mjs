// Isolated host for the release autonomous_run tool. Only pixels, rendered
// controls, and a live point probe cross the browser boundary. No task IDs,
// target indices, donor labels, or rewards are provided to the policy.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(pathToFileURL(resolve(process.argv[2], name)).href);
const { system } = await load('system.js');
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const { isPointEndpoint } = await load('vlm/pointGrounding.js');
const native = process.argv.includes('--native');
const identityTrial = process.argv.includes('--control-identity');
const boxes = process.argv.includes('--checkboxes');
const rawGoal = process.argv.includes('--raw-goal');
if (rawGoal && !native) throw new Error('The raw instruction host requires native controls');
const wordChoices = process.argv.includes('--word-choices');
if (wordChoices && !rawGoal) throw new Error('Offline word choices require raw instructions');
const stateGoal = process.argv.includes('--state-goals');
if (stateGoal && !(native && boxes)) throw new Error('Expected the native checkbox host');
const grantSubmit = process.argv.includes('--fixture-submit');
if (grantSubmit && !boxes && !rawGoal) throw new Error('Submit only for offline form tasks');
let requests = 0;
if (native) globalThis.fetch = async () => { requests++; throw new Error('Unexpected fetch'); };
const localVisionApi = native ? '' : process.env.DSH_POINT_ENDPOINT;
if (!native && !isPointEndpoint(localVisionApi)) throw new Error('Expected loopback endpoint');

const iterator = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
async function rpc(method, args = {}) {
  send({ method, ...args });
  const next = await iterator.next();
  if (next.done) throw new Error('Host closed');
  return JSON.parse(next.value);
}

// No user desktop access. The test host recognizes one synthetic foreground
// window and exposes a 320 by 320 pixel frame, two pixels per CSS pixel.
const windowId = 'offline:1';
for (const key of Object.keys(system)) {
  if (typeof system[key] === 'function') system[key] = () => { throw new Error('Unmapped system port ' + key); };
}
system.getForegroundWindowIdentity = async () => ({ title: 'Offline', windowId, surface: 'host:0' });
system.getScreenSize = async () => ({ width: 320, height: 320 });
system.clickMouse = async (x, y, button, count, modifiers, size, guard, token) => {
  if (identityTrial && !await rpc('queued', { x, y })) throw new Error('Invalid fixture');
  if (button !== 'left' || count !== 1 || modifiers || size.width !== 320 || size.height !== 320 ||
      ![x, y].every(v => Number.isInteger(v) && v >= 0 && v < 320) || await guard() !== windowId) {
    throw new Error('Invalid dispatch');
  }
  if (!await rpc('click', { x, y, ...(identityTrial ? { token } : {}) })) throw new Error('No active episode');
};

const cfg = {
  autonomyNativeControl: native,
  autonomyRequireControlIdentity: identityTrial,
  autonomyNativeWordChoices: wordChoices,
  autonomyNativeTransitions: rawGoal && process.argv.includes('--transitions'),
  autonomyNativeReobserve: rawGoal && process.argv.includes('--reobserve'),
  autonomyIconContextCheck: process.argv.includes('--context'),
  autonomyEnabled: true, autonomyMaxSteps: boxes || rawGoal ? 16 : 3, autonomyTimeBudgetSec: boxes || rawGoal ? 20 : 10,
  autonomyAllowTiers: grantSubmit || identityTrial ? 'benign,sensitive' : 'benign', autonomyUiaPerception: true, autonomyVlmWhenUncertain: false,
  autonomyW1Exec: true, autonomyW1FrameGate: true, enableEpistemicGate: true,
  enableSelfModel: false, enableProphecy: false, localVisionApi, visionApiTimeoutMs: 8000,
};
const host = {
  capture: async () => Buffer.from(await rpc('capture'), 'base64'),
  readWords: async () => [], uiaElements: () => rpc('tree'),
  probe: { hitTestPoint: (nx, ny) => rpc('hit', { nx, ny }) },
  focusedElementRect: async () => null,
  sleep: async ms => new Promise(resolveTimer => setTimeout(resolveTimer, ms)),
};
if (rawGoal) {
  // Keep the unbounded AX rectangles. Use the release's own UIA projection
  // for viewport clipping, selected/checked state and disabled obstacles.
  const { uiaElementsFromTree, uiaWindowRectFromTree } = await load('autonomy/uiaPerception.js');
  const roleNames = { radio: 'radiobutton', tab: 'tabitem', input: 'edit', link: 'hyperlink' };
  host.uiaElements = async ({ width, height }) => {
    const { elements, disabledControls } = await rpc('tree');
    const nodes = [{ source: 'L1-tree', role: 'window', rect: { x: 0, y: 0, width: 1, height: 1 } }];
    for (const item of [...elements, ...disabledControls]) {
      const { role, label, bbox, checked } = item;
      nodes.push({ source: 'L1-tree', role: roleNames[role] ?? role, name: label,
        ...(identityTrial ? { control_token: item.controlToken } : {}),
        state: disabledControls.includes(item) ? 'disabled'
          : role === 'checkbox' && typeof checked === 'boolean' ? (checked ? 'checked' : 'unchecked') : 'enabled',
        selected: role === 'radio' ? checked : role === 'tab' ? item.selected : undefined,
        rect: { x: bbox.x0 / width, y: bbox.y0 / height,
          width: (bbox.x1 - bbox.x0) / width, height: (bbox.y1 - bbox.y0) / height } });
    }
    return { elements: uiaElementsFromTree(nodes, width, height),
      disabledControls: uiaElementsFromTree(nodes, width, height, true),
      windowRect: uiaWindowRectFromTree(nodes, width, height) };
  };
}
const invoke = createAutonomousRunTool(cfg, host);
send({ ready: true });
while (true) {
  const line = await iterator.next();
  if (line.done) break;
  if (!line.value.trim()) continue;
  const { instruction } = JSON.parse(line.value);
  if (rawGoal) {
    // No task parser, criterion construction, or observation before the tool.
    const res = JSON.parse(await invoke.execute({
      goal: instruction, native_goal: process.argv.includes('--preview') ? 'preview' : 'execute', windowId,
    }));
    if (requests !== 0) throw new Error('Model or network used on native path');
    send({ method: 'result', status: res.status, phase: res.state_anchor?.phase,
      steps: res.state_anchor?.steps, summary: res.action,
      transitions: res.state_anchor?.native_transitions, partial: res.state_anchor?.may_stop_after_partial_input,
      postcondition: res.state_anchor?.postcondition });
    continue;
  }
  // Use only the public instruction, never button IDs or environment state.
  // This measures ordered execution with explicit criteria, not free-form planning.
  const pair = /^Click button (\w+), then click button (\w+)\.$/i.exec(instruction);
  const single = /^Click on the "([^"]+)" button\.$/i.exec(instruction);
  const list = /^Select ([A-Za-z0-9]+(?:, [A-Za-z0-9]+){4,11}) and click Submit\.$/.exec(instruction);
  if (boxes !== !!list || (native && !list && !pair && !single)) throw new Error('Unexpected instruction');
  const labels = list ? [...list[1].split(', '), 'Submit'] : pair ? pair.slice(1) : single?.slice(1);
  let criteria = native ? labels.map(label => 'CLICK CONTROL: "' + label + '"')
    : pair ? pair.slice(1).map(label => 'CLICK ICON: "' + label + '" button')
    : ['CLICK ICON: ' + instruction];
  if (stateGoal) {
    // Enumerate names, never inspect their state in the instruction parser.
    // The release tool decides which controls require a real toggle.
    const controls = (await host.uiaElements()).elements.filter(e => e.role === 'checkbox').map(e => e.label);
    const requested = list[1].split(', ');
    if (!requested.every(s => controls.includes(s)) || new Set(controls).size !== controls.length ||
        !controls.every(s => /^[A-Za-z0-9]+$/.test(s))) throw new Error('Ambiguous form');
    criteria = controls.map(s => 'CHECKBOX ' + (requested.includes(s) ? 'ON' : 'OFF') + ': "' + s + '"');
    criteria.push('CLICK CONTROL: "Submit"');
  }
  const res = JSON.parse(await invoke.execute({
    goal: instruction, success_criteria: criteria, windowId, max_steps: cfg.autonomyMaxSteps, time_budget_sec: cfg.autonomyTimeBudgetSec,
  }));
  if (requests !== 0) throw new Error('Model or network used on native path');
  send({ method: 'result', status: res.status, phase: res.state_anchor?.phase,
    steps: res.state_anchor?.steps });
}
