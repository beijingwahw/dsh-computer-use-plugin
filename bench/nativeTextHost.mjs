// Isolated release host. Only the destination's headless viewport can receive input.
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(pathToFileURL(resolve(process.argv[2], name)).href);
const { system } = await load('system.js');
const geometry = process.argv.includes('--layout') ? await load('autonomy/uiaPerception.js') : null;
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
async function rpc(method, args = {}) {
  send({ method, ...args });
  return JSON.parse((await input.next()).value);
}

let requests = 0, drift = false, clicks = 0;
const windowId = 'win32:4294967294';
globalThis.fetch = async () => { requests++; throw new Error('Network disabled'); };
for (const name of Object.keys(system)) {
  if (typeof system[name] === 'function') system[name] = () => { throw new Error('Unexpected port ' + name); };
}
const destination = { window_id: windowId, surface: 'host:0', title: 'Offline', process_id: 42 };
system.getForegroundWindowIdentity = async () => ({ windowId, title: destination.title, surface: 'host:0' });

system.getScreenSize = async () => ({ width: 320, height: 320 });
system.clickMouse = async (x, y, button, count, modifiers, size, guard) => {
  if (++clicks === 2 && drift) await rpc('drift');
  if (button !== 'left' || count !== 1 || modifiers || size.width !== 320 || size.height !== 320 ||
      ![x, y].every(v => Number.isInteger(v) && v >= 0 && v < 320) || await guard() !== windowId ||
      !await rpc('click', { x, y })) throw new Error('Invalid dispatch');
};

system.uiaValueVerificationAvailable = () => true;
system.inspectFields = async (id, fields) => {
  if (id !== windowId) throw new Error('Wrong inspection window');
  return rpc('inspect', { fields });
};
system.typeText = async (text, clear, surface, guard, id, verify, token, anchor) => {
  if (clear || surface || !verify || id !== windowId || !token || await guard() !== id)
    throw new Error('Unguarded text dispatch');
  return rpc('type', { text, token, ...(anchor ? { anchor } : {}) });
};
const host = {
  capture: async () => Buffer.from(await rpc('capture'), 'base64'),
  readWords: async () => [], uiaElements: async () => {
    const raw = await rpc('tree');
    if (!geometry) return raw;
    return {
      elements: geometry.uiaElementsFromTree(raw, 320, 320),
      disabledControls: geometry.uiaElementsFromTree(raw, 320, 320, true),
      fieldLayout: geometry.fieldLayoutFromTree?.(raw, 320, 320),
      windowRect: { x0: 0, y0: 0, x1: 320, y1: 320 },
    };
  },
  probe: { hitTestPoint: (nx, ny) => rpc('hit', { nx, ny }) },
  focusedElementRect: () => rpc('focus'),
};
const cfg = {
  autonomyNativeControl: true, autonomyNativeText: true, autonomyEnabled: true,
  autonomyMaxSteps: 12, autonomyTimeBudgetSec: 45, autonomyAllowTiers: 'benign',
  autonomyUiaPerception: true, autonomyVlmWhenUncertain: false, autonomyW1Exec: true,
  autonomyW1FrameGate: true, enableEpistemicGate: true, enableSelfModel: false, enableProphecy: false,
  localVisionApi: '', visionApiTimeoutMs: 8000,
};
send({ ready: true });
for (;;) {
  const line = await input.next();
  if (line.done) break;
  const { goal, preview, deny, disabled, grant, tamper } = JSON.parse(line.value);
  drift = tamper;
  clicks = 0;
  const tool = createAutonomousRunTool({
    ...cfg, autonomyNativeText: !disabled, autonomyAllowTiers: deny ? 'sensitive' : grant ? 'benign,sensitive' : 'benign',
  }, host);
  const raw = await tool.execute({ goal, native_goal: preview ? 'preview' : 'execute', windowId });
  if (requests) throw new Error('Unexpected network request');
  if (process.argv.includes('--debug')) console.error(raw.slice(0, 1200));
  const result = JSON.parse(raw);
  const a = result.state_anchor;
  send({ method: 'result', status: result.status, phase: a?.phase, report: a?.native_text,
    ...(geometry && preview ? { positions: a?.steps?.map(s => [s.position, s.inferred]) } : {}),
    decisions: a?.steps, summary: result.action, resumed: !!a?.resume_token,
    leaked: ['Vesper217', 'Beryl904', '杭州西湖', '北方工程部'].some(s => raw.includes(s)) });
}
