// Isolated release host. Only the destination's headless viewport can receive input.
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(pathToFileURL(resolve(process.argv[2], name)).href);
const { system } = await load('system.js');
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
async function rpc(method, args = {}) {
  send({ method, ...args });
  return JSON.parse((await input.next()).value);
}

let sourceId, requests = 0;
const windowId = 'win32:4294967294';
globalThis.fetch = async () => { requests++; throw new Error('Network disabled'); };
for (const name of Object.keys(system)) {
  if (typeof system[name] === 'function') system[name] = () => { throw new Error('Unexpected port ' + name); };
}
const destination = { window_id: windowId, surface: 'host:0', title: 'Offline', process_id: 42 };
system.getForegroundWindowIdentity = async () => ({ windowId, title: destination.title, surface: 'host:0' });
system.listWindows = async () => ({ method: 'native', windows: [destination, await rpc('sourceIdentity')] });
system.getScreenSize = async () => ({ width: 320, height: 320 });
system.clickMouse = async (x, y, button, count, modifiers, size, guard) => {
  if (button !== 'left' || count !== 1 || modifiers || size.width !== 320 || size.height !== 320 ||
      ![x, y].every(v => Number.isInteger(v) && v >= 0 && v < 320) || await guard() !== windowId ||
      !await rpc('click', { x, y })) throw new Error('Invalid dispatch');
};

const host = {
  capture: async () => Buffer.from(await rpc('capture'), 'base64'),
  readWords: async () => [], uiaElements: () => rpc('tree'),
  sourceUia: async args => {
    if (args.source !== 'tree' || args.funnelCeiling !== 'L1' || !args.deepL1 || args.windowId !== sourceId) {
      throw new Error('Unscoped source read');
    }
    return rpc('source', args);
  },
  probe: { hitTestPoint: (nx, ny) => rpc('hit', { nx, ny }) },
  focusedElementRect: async () => null,
};
const cfg = {
  autonomyNativeControl: true, autonomyNativeTransfer: true, autonomyEnabled: true,
  autonomyMaxSteps: 12, autonomyTimeBudgetSec: 45, autonomyAllowTiers: 'benign',
  autonomyUiaPerception: true, autonomyVlmWhenUncertain: false, autonomyW1Exec: true,
  autonomyW1FrameGate: true, enableEpistemicGate: true, enableSelfModel: false, enableProphecy: false,
  localVisionApi: '', visionApiTimeoutMs: 8000,
};
const audit = process.argv.includes('--readback-audit');
const shared = process.argv.includes('--batch-readback');
const tool = createAutonomousRunTool({ ...cfg, autonomyNativeBatchReadback: shared }, host);
send({ ready: true });
for (;;) {
  const line = await input.next();
  if (line.done) break;
  const { goal, sourceWindowId, snapshot, limit } = JSON.parse(line.value);
  sourceId = sourceWindowId;
  let args = { goal, native_goal: 'execute', windowId, sourceWindowId };
  if (snapshot) {
    // Control arm reads the very same source once, then uses ordinary state goals.
    const { elements } = await rpc('source', { windowId: sourceId });
    const commands = goal.split(' and ').map(clause => {
      const [, source, target] = /^Copy checkbox "(Option [1-6])" to "([A-Za-z0-9]+)"$/.exec(clause);
      const field = elements.find(e => e.role === 'checkbox' && e.name === source);
      if (!['checked', 'unchecked'].includes(field.state)) throw new Error('Missing source state');
      return (field.state === 'checked' ? 'Check' : 'Uncheck') + ' "' + target + '"';
    });
    args = { goal: commands.join(' and '), native_goal: 'execute', windowId };
  }
  if (audit && limit === 1) args.max_steps = 1;
  const result = JSON.parse(await tool.execute(args));
  if (requests) throw new Error('Unexpected network request');
  const a = result.state_anchor;
  send({ method: 'result', status: result.status, phase: a?.phase, report: a?.native_transfer,
    ...(audit ? { shared, decisions: a?.steps, criteria: a?.criteria, readback: a?.native_readback } : {}),
    summary: result.action, resumed: !!a?.resume_token });
}
