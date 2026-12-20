// Isolated benchmark host. Only this harness needs Node's SQLite binding.
// The browser receives no database connection and no knowledge of the case.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const [dist, port, targetId, dbFile] = process.argv.slice(2);
const load = path => import(pathToFileURL(resolve(dist, path)).href);
const { system } = await load('system.js');
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const lines = createInterface({ input:process.stdin, crlfDelay:Infinity });
const send = row => process.stdout.write(JSON.stringify(row)+'\n');
const endpoint = 'http://127.0.0.1:'+port;
const original = globalThis.fetch;
let unexpected = 0;
const refuse = () => { unexpected++; throw Error('Unexpected host call'); };
globalThis.fetch = (url,options) => new URL(url).href===endpoint+'/json/list' ? original(url,options) : refuse();
for (const key of Object.keys(system)) if (typeof system[key]==='function') system[key]=refuse;
const db = new DatabaseSync(dbFile,{ readOnly:true });
const statement = db.prepare('SELECT body FROM workspace WHERE id=1');
send({ready:true});
for await (const line of lines) {
  const cmd=JSON.parse(line);
  const cfg = {
    autonomyEnabled:true, autonomyMaxSteps:6, autonomyTimeBudgetSec:20, autonomyAllowTiers:'benign,sensitive',
    autonomyVlmWhenUncertain:false, autonomyW1Exec:true, autonomyW1FrameGate:true, enableEpistemicGate:true,
    enableSelfModel:false, enableProphecy:false, localVisionApi:'', visionApiTimeoutMs:8000,
    autonomyBrowserExplore:true, autonomyBrowserEndpoint:endpoint, autonomyBrowserTargetId:targetId,
    autonomyBrowserPageUrl:cmd.page, finalStateChecksPath:cmd.finalChecks ?? '',
    autonomyBrowserStatePath:cmd.binding ?? '',
  };
  const deps = cmd.plan ? {browserStateSource:{
    plan:cmd.plan,
    async read(signal) {
      signal.throwIfAborted();
      return statement.get().body;
    }
  }} : {};
  const tool = createAutonomousRunTool(cfg,deps);
  const reply=JSON.parse(await tool.execute({goal:cmd.goal,browser_goal:'execute'}));
  if (unexpected) throw Error('Unexpected host port');
  const raw = JSON.stringify(reply);
  if ([cmd.page,cmd.binding,cmd.privateMarker,dbFile].some(s=>s && raw.includes(s))) throw Error('Private state exposed');
  send({status:reply.status,phase:reply.state_anchor?.phase,receipt:reply.state_anchor?.browser_click,
    final:reply.state_anchor?.final_state?.status});
}
db.close();
