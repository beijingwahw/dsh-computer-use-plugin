import test from 'node:test';
import assert from 'node:assert/strict';
import {Script,runInNewContext} from 'node:vm';
import {parseMenu,validMenu,menuStage,menuSteps,menuMatchSource} from '../src/autonomy/browserMenu.ts';
import {menuWorld} from '../src/autonomy/browserMenuWorld.ts';
import {prepareMenu} from '../src/autonomy/browserMenuDriver.ts';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';

const goal='Open menu "Menu", then select "View" > "Zoom In"';
const query=parseMenu(goal)!;
const q=query.menu;

test('menu grammar preserves the exact path and never infers a hidden parent',()=>{
  assert.doesNotThrow(()=>new Script('('+menuWorld+')'));
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.deepEqual(q,{opener:'Menu',items:['View','Zoom In']});
  assert.deepEqual(parseBrowserGoal('打开「菜单」菜单，然后选择「播放」>「下一首」')?.menu,
    {opener:'菜单',items:['播放','下一首']});
  assert.deepEqual(parseBrowserGoal('从菜单选择「视图」>「放大」')?.menu,{items:['视图','放大']});
  assert.deepEqual(parseBrowserGoal('Select A>B>C')?.menu,{items:['A','B','C']});
  assert.deepEqual(parseBrowserGoal('Click the "Menu" button, and then find and click on the item labeled "Prev".')?.menu,
    {opener:'Menu',items:['Prev']});
  assert.deepEqual(parseBrowserGoal('Select from menu "Open"')?.menu,{items:['Open']});
  assert.equal(menuSteps(q),3);
  assert.deepEqual([0,1,2].map(i=>menuStage(q,i)),['open','hover','select']);
  for(const s of ['Select A','Select A>>B','Select A>B>C>D>E>F','Select A>Delete','Select Delete>B',
    'Select from menu "A>B"','Select from menu "Ａ" > "Ｄｅｌｅｔｅ"','Select from menu " a "',
    'Select from menu "A" > ""','Select from menu "A" > "B", then click "ok"',
    'Select from menu "A\u200bB"',goal+', then verify saved fields','从菜单选择「文件」>「删除」'])
    assert.equal(parseBrowserGoal(s)?.menu,undefined,s);
  for(const bad of [{...q,extra:'yes'},{items:[]},{items:Array(2)},{...q,opener:''},{...q,items:['wrong']}])
    assert.equal(validMenu(bad,'Zoom In'),false);
});

test('only collisions with the requested sibling veto a literal match, independently of ordering',()=>{
  const match=runInNewContext('('+menuMatchSource+')');
  for(const name of ['View','查看','É']){
    const variant=name==='View'?'ＶＩＥＷ':name==='查看'?name:'E\u0301';
    for(let i=0;i<4;i++){
      const siblings=['More','More','ＭＯＲＥ'];
      siblings.splice(i,0,name);
      assert.equal(match(siblings,name),i);
      assert.equal(match([variant,...siblings],name),'ambiguous');
      assert.equal(match([...siblings,variant],name),'ambiguous');
      assert.equal(match(siblings,'More'),'ambiguous');
      assert.equal(match(siblings,'unknown'),'absent');
      if(variant!==name)assert.equal(match([variant],name),'absent');
    }
  }
});

async function fixture(fault='',spec=q){
  const sent:string[]=[];
  const names=spec.opener?[spec.opener,...spec.items]:spec.items;
  let live=true,idx=0;
  const role=()=>menuStage(spec,idx)==='open'?'button':'menuitem';
  const a=await prepareMenu(spec,{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
    async request(_,p){
      sent.push(String(p?.type));
      if(idx===1&&fault===p?.type)throw Error();
      return {};
    },
    async paint(){return fault!=='overlay'},
    async pin(i){
      const id=i?15:idx+1;
      const events=i?['click','mouseover']:fault==='double'?['click','click']:fault==='down'?['mousedown','click']:
        fault==='up'?['click','mouseup']:idx===0?['click']:fault==='repeated'?['click']:[];
      return {id,events,verify:async()=>fault==='truthy'?1 as unknown as boolean:fault!=='changed'||!sent.includes('mousePressed')};
    },
    async ax(n){return [{ignored:false,backendDOMNodeId:n,role:{value:role()},
      name:{value:fault==='ax'?'wrong':names[idx]},properties:[]}]},
    async stage(method,...args){
      if(method==='sample')return fault==='unstable'?false:'1';
      if(method==='arrived')return fault!=='drift'&&(idx!==1||fault!=='miss');
      if(method==='offer'){
        idx=Number(args[0]);
        return {stage:menuStage(spec,idx),text:names[idx],depth:idx?2:1,
          proof:{kind:role(),x:.2,y:.2,w:.2,h:.2,point:{x:30,y:30,width:100,height:100}}};
      }
      if(method==='mouse'&&args[0]==='finish')return {event:'observed',trusted:true,x:30,y:30,elapsed:null};
      return true;
    }
  });
  return {a,sent};
}

test('prepared menu steps are bound to the original path, live transport, budget and input mode',async()=>{
  const {a,sent}=await fixture();
  const session=createBrowserGoal(goal,query,a,Infinity,undefined,3);
  assert.ok(session.canOffer());
  assert.ok(!createBrowserGoal(goal.replace('View','Edit'),query,a,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,{...query,sole:true},a,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,query,{...a},Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,query,a,Infinity,undefined,2).canOffer());
  for(const extra of [{},{reachCheck:true},{nativeInput:true},{reachCheck:true,nativeInput:true,sole:true as const},
    {reachCheck:true,nativeInput:true,label:'Save'},{reachCheck:true,nativeInput:true,expectedStatus:'ok'}])
    await assert.rejects(prepareBrowserClick({...query,...extra},'file:///menu.html',async()=>{sent.push('bad');return {}},1000,()=>false));
  assert.deepEqual(sent,[]);
  await a.release();
  assert.equal(session.canOffer(),false);
});

test('ambiguous activation, overlays, AX conflict and handler changes fail closed',async()=>{
  for(const fault of ['overlay','double','down','up','ax','truthy'])await assert.rejects(fixture(fault));
  const {a,sent}=await fixture('changed');
  assert.equal(await a.activate(()=>{}),'uncertain');
  assert.deepEqual(sent,['mouseMoved','mousePressed','mouseReleased']);
  assert.equal(a.mouse?.release,'cleanup');
  assert.equal(await a.activate(()=>assert.fail('retry')),'refused');
  assert.deepEqual(await a.followUp!(),{confirmed:false});
});

test('movement on entry or revocation after arrival prevents the press without replay',async()=>{
  for(const fault of ['drift','revoked']){
    const {a,sent}=await fixture(fault);
    let attempts=0;
    assert.equal(await a.activate(()=>{attempts++},undefined,()=>fault!=='revoked'||!sent.length),'uncertain');
    assert.equal(a.mouse?.press,'not_sent');
    assert.equal(await a.activate(()=>assert.fail('retry')),'refused');
    assert.equal(attempts,1);
    assert.deepEqual(sent,['mouseMoved']);
  }
});

test('a hover is a separate, non-repeatable dispatch, never an implicit click',async()=>{
  for(const fault of ['miss','mouseMoved','stale','repeated','unstable','']){
    const {a,sent}=await fixture(fault);
    assert.equal(await a.activate(()=>{}),'observed');
    const next=await a.followUp!().catch(()=>undefined);
    assert.deepEqual(await a.followUp!(),{confirmed:false});
    if(fault==='unstable'||fault==='repeated'){
      assert.ok(!next?.confirmed);
    }else{
      const hover=next!.next!;
      assert.equal(await hover.activate(()=>{},undefined,()=>fault!=='stale'),
        fault==='stale'?'refused':fault?'uncertain':'observed');
      assert.equal(await hover.activate(()=>assert.fail('retry')),'refused');
      assert.equal((await hover.followUp!()).confirmed,!fault);
    }
    assert.deepEqual(sent,['mouseMoved','mousePressed','mouseReleased',...(['miss','mouseMoved',''].includes(fault)?['mouseMoved']:[])]);
  }
});

test('each visible level needs its own policy decision before terminal success',async()=>{
  const {a,sent}=await fixture();
  const s=createBrowserGoal(goal,query,a,Infinity,undefined,3);
  const seen:string[]=[];
  for(let i=0;i<3;i++){
    const ctx={spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},snapshot:{width:400,height:250,popups:[]},
      history:Array(i).fill({})} as unknown as PolicyContext;
    assert.ok(!s.proves(s.criterion));
    const {action}=await s.decide(ctx);
    assert.equal(action.kind,i===1?'hover':'click');
    const gate=s.constitution({check(a){seen.push(a.target!.label!);
      return {allowed:true,requiresApproval:false,reason:'',riskTier:'sensitive'}}});
    const context={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
    assert.ok(!gate.check({...action,kind:i===1?'click':'hover'},context).allowed);
    assert.ok(!gate.check({...action,payload:{...action.payload,keys:['enter']}},context).allowed);
    assert.ok(!gate.check({...action,target:{...action.target!,center:{x:1,y:1}}},context).allowed);
    assert.ok(gate.check(action,context).allowed);
    assert.equal(await s.activate(()=>{}),i===2?'observed':'advanced');
    assert.ok(!gate.check(action,context).allowed);
    if(i<2)assert.equal(s.verifiedSequenceCount(i),i+1);
  }
  assert.deepEqual(seen,['Menu','View','Zoom In']);
  assert.ok(s.proves(s.criterion));
  assert.ok(s.report().menu?.selected);
  assert.ok(!JSON.stringify(s.report()).includes('Zoom In'));
  assert.deepEqual(sent,['mouseMoved','mousePressed','mouseReleased','mouseMoved','mouseMoved','mousePressed','mouseReleased']);
});
