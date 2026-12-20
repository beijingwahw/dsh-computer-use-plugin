// Isolated two-button AX fixture. Share replies across policies only for
// identical request bytes. Nothing outside the test browser can receive input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = f => import(pathToFileURL(resolve(process.argv[2],f)));
const { system } = await load('system.js');
const { createAutonomousRunTool } = await load('tools/autonomousRun.js');
const { isPointEndpoint } = await load('vlm/pointGrounding.js');
const replay = process.argv.includes('--replay');
const regions = process.argv.includes('--regions');
const endpoint = replay ? 'http://127.0.0.1:18941/v1/chat/completions' : process.env.DSH_POINT_ENDPOINT;
assert(isPointEndpoint(endpoint));

const live = globalThis.fetch;
const reader = createInterface({ input:process.stdin, crlfDelay:Infinity })[Symbol.asyncIterator]();
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const next = async () => {
  const line = await reader.next();
  return line.done ? null : JSON.parse(line.value);
};
async function rpc(method, params={}) {
  send({method,...params});
  return next();
}
const windowId='offline:1';
let fault = false;
for (const method of Object.keys(system)) {
  if (typeof system[method]==='function') system[method]=()=>{ fault=true; throw Error('Unexpected system call'); };
}
system.getForegroundWindowIdentity = async () => ({title:'Offline',windowId,surface:'host:0'});
system.getScreenSize = async () => ({width:320,height:320});
system.clickMouse = async (x,y,button,count,modifiers,size,guard,token) => {
  assert(button==='left' && count===1 && !modifiers && size.width===320 && size.height===320);
  assert([x,y].every(v=>Number.isInteger(v) && v>=0 && v<320));
  if (regions) {
    assert.match(token,/^[0-9a-f]{64}$/);
    assert(await rpc('queued',{x,y}));
  }
  assert.equal(await guard(),windowId);
  assert(await rpc('click',{x,y,...(regions?{token}:{})}));
};
const deps={
  capture:async()=>Buffer.from(await rpc('capture'),'base64'),
  readWords:async()=>[],uiaElements:()=>rpc('tree'),
  probe:{hitTestPoint:(nx,ny)=>rpc('hit',{nx,ny})},
  focusedElementRect:async()=>null,
  sleep:async ms=>new Promise(resolve=>setTimeout(resolve,ms)),
};
send({ready:true});
for (;;) {
  const command=await next();
  if (!command) break;
  const { arm, samples }=command;
  const mode=regions?['strict','context','region','native']:['strict','context','focus','consensus'];
  assert(mode.includes(arm));
  const known=new Map(samples.map(s=>[s.digest,s]));
  const added=[], seen=[];
  globalThis.fetch=async (url,init)=>{
    try {
      assert.notEqual(arm,'native');
      assert.equal(url,endpoint);
      const digest=createHash('sha256').update(init.body).digest('hex');
      seen.push(digest);
      let s=known.get(digest);
      if (!s) {
        assert(!replay);
        const result=await live(url,init);
        assert(result.ok);
        const {choices}=await result.json();
        assert(choices.length===1 && choices[0].finish_reason==='stop' && !choices[0].message.tool_calls);
        const text=choices[0].message.content;
        if (regions && JSON.parse(init.body).max_tokens===8) assert(['YES','NO'].includes(text));
        else {
          const point=JSON.parse(text);
          assert(Array.isArray(point) && point.length===2 && point.every(Number.isInteger));
          assert(point.every(x=>x===-1) || point.every(x=>x>=0 && x<=1000));
        }
        s={digest,text};
        added.push(s);
        known.set(digest,s);
      }
      return Response.json({choices:[{message:{content:s.text},finish_reason:'stop'}]});
    } catch(e) {fault=true;throw e;}
  };
  const tool=createAutonomousRunTool({
    ...(regions?{autonomyNativeControl:true,autonomyRequireControlIdentity:true,autonomyIconRegionCheck:arm==='region'}:{}),
    autonomyIconContextCheck:arm==='context'||arm==='consensus',
    autonomyIconFocusCheck:arm==='focus'||arm==='consensus',
    autonomyEnabled:true,autonomyMaxSteps:3,autonomyTimeBudgetSec:10,autonomyAllowTiers:'benign',
    autonomyUiaPerception:true,autonomyVlmWhenUncertain:false,autonomyW1Exec:true,autonomyW1FrameGate:true,
    enableEpistemicGate:true,enableSelfModel:false,enableProphecy:false,
    localVisionApi:endpoint,visionApiTimeoutMs:8000,
  },deps);
  send({ready:true});
  const {instruction}=await next();
  const names=/^Click button (\w+), then click button (\w+)\.$/i.exec(instruction);
  assert(names);
  const result=JSON.parse(await tool.execute({goal:instruction,windowId,max_steps:3,time_budget_sec:10,
    success_criteria:names.slice(1).map(name=>arm==='native'?'CLICK CONTROL: "'+name+'"':'CLICK ICON: "'+name+'" button')}));
  assert(!fault);
  send({method:'result',status:result.status,phase:result.state_anchor?.phase,seen,added});
}
