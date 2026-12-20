// Compare the two orders in clean processes so imports cannot share an earlier module cache.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [project, order] = process.argv.slice(2);
assert.ok(project);
const dist = resolve(project,'dist');
const load = file => import(pathToFileURL(join(dist, file)));
if (order) {
  const names = ['index.js','tools/index.js'];
  if (order === 'tools') names.reverse();
  const api = {};
  for (const name of names) {
    const mod = await load(name);
    assert.equal(mod, await load(name));
    api[name] = Object.fromEntries(Object.keys(mod).sort().map(k => [k, typeof mod[k]]));
  }
  const tools = await load('tools/index.js');
  const defs = tools.buildAllTools({});
  assert.ok(defs.length > 0 && defs.every(d => typeof d.execute === 'function'));
  const {resolveWordChoices} = await load('autonomy/wordChoices.js');
  const choices = resolveWordChoices(['quick'], {elements:[{label:'fast',source:'uia',
    checked:false,confidence:0.95,role:'checkbox'}]},false);
  assert.equal(choices?.[0]?.label,'fast');
  const {PolicyEngine} = await load('autonomy/policyEngine.js');
  const snap = {width:300,height:300,popups:[],textDigest:'A B',
    elements:['A','B'].map((label,i)=>({label,role:'button',source:'local',interactive:true,confidence:1,
      bbox:{x0:i*80,y0:5,x1:i*80+50,y1:25},center:{x:i*80+25,y:15}}))};
  const decisions = [];
  for (const [goal,step,kind] of [['Click A','Click A','click'],['Click A','Click B','escalate'],
    ['Review only. Do not submit.','Click B','escalate']]) {
    const {action}=await new PolicyEngine({useVlmWhenUncertain:false}).decide({
      spec:{goal,successCriteria:[step]},snapshot:snap,history:[],goal:{}});
    assert.equal(action.kind,kind);
    decisions.push([action.kind,action.target?.center]);
  }
  const {getSharp,getTesseract} = await load('_legacyDeps.js');
  for (const get of [getSharp,getTesseract]) {
    const [a,b]=await Promise.all([get(),get()]);
    assert.ok(a && a===b);
  }
  console.log(JSON.stringify({api,choices,decisions,
    defs:defs.map(({name,description,parameters})=>({name,description,parameters})),
    mutating:[...tools.MUTATING_TOOL_NAMES].sort()}));
} else {
  const check = (dir,first) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(import.meta.url),dir,first],{encoding:'utf8',windowsHide:true}).trim().split('\n').at(-1));
  const expected = check('.','root');
  for (const first of ['root','tools']) assert.deepEqual(check(project,first),expected);
  const manifest=JSON.parse(readFileSync(join(dist,'.manifest.json')));
  assert.ok(manifest.compact);
  for (const {path} of manifest.files) if (path!=='doctorCli.js') await load(path);
  console.log('Compact runtime OK',JSON.stringify({
    exports:Object.keys(expected.api['index.js']).length,
    toolExports:Object.keys(expected.api['tools/index.js']).length,
    defaultTools:expected.defs.length, imported:manifest.files.length-1, skipped:'doctorCli.js'}));
}
