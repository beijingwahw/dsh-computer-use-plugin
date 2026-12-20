import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {createBrowserGoal,isBrowserCriterion,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {parseTree,validTree,visibleTree,afterExpansion,nextInTree} from '../src/autonomy/browserTree.ts';
import {prepareTree,treeBinding} from '../src/autonomy/browserTreeDriver.ts';
import {treeWorld} from '../src/autonomy/browserTreeWorld.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';
import type {BrowserStateGuard} from '../src/autonomy/browserState.ts';

const goal='Find and click in the tree "Target"';
const query=parseTree(goal)!;
const {tree:q,label}=query;
const alpha={id:1,parent:0,name:'Alpha',state:'closed'};
const beta={...alpha,id:2,name:'Beta'};
const target={id:3,parent:1,name:label,state:'leaf'};
const opened={...alpha,state:'open'};
const before=visibleTree([alpha,beta]);
const after=visibleTree([opened,target,beta]);

test('only explicit tree requests bind. Literal path and name search have distinct authority',()=>{
  assert.doesNotThrow(()=>new Script('('+treeWorld+')'));
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.deepEqual(parseBrowserGoal('Navigate through the file tree. Find and click on the folder or file named "Target".'),query);
  assert.deepEqual(parseBrowserGoal('在文件树中查找并点击「笔记」。')?.tree,{mode:'find',names:['笔记']});
  assert.deepEqual(parseBrowserGoal('点击树路径「资料」>「笔记」。')?.tree,{mode:'path',names:['资料','笔记']});
  for(const s of ['Click "Target"',goal+' again',goal+'\n',goal.replace(label,'Ｄｅｌｅｔｅ'),
    goal.replace(label,'a/b'),goal.replace(label,'a\u200bb'),'Click tree path "A" > "Delete"',
    'Click tree path '+Array(9).fill('"A"').join(' > ')])assert.ok(!parseBrowserGoal(s)?.tree,s);
  for(const b of [{...q,extra:true},{...q,names:[label,label]},{...q,mode:'free'},{mode:'path',names:[,label]}])
    assert.ok(!validTree(b as typeof q,label));
  assert.ok(!validTree(q,'Other'));
  assert.ok(isBrowserCriterion('CLICK WEB TREE ITEM'));
});

test('bounded preorder rejects duplicate IDs, closed or stale parents, and extra properties',()=>{
  for(const x of [null,[],[alpha,target],[target],[opened,alpha],[opened,beta,target],[{...alpha,hidden:true}],
    [{...alpha,id:0}],[{...beta,state:'unknown'}],[{...alpha,name:'A\nB'}],Array(2),
    Array.from({length:9},(_,parent)=>({...opened,id:parent+1,parent})),
    Array.from({length:129},(_,i)=>({...alpha,id:i+1}))])assert.throws(()=>visibleTree(x));
  assert.ok(Object.isFrozen(after)&&after.every(Object.isFrozen));
});
test('each step extends exactly one old branch, without rewriting prior evidence',()=>{
  assert.ok(afterExpansion(before,1,after));
  assert.ok(afterExpansion(before,1,visibleTree([opened,beta])));
  for(const x of [before,[opened],[beta,opened],[opened,{...beta,state:'open'}],[opened,{...beta,name:'Other'}],
    [opened,beta,{...target,parent:0}],[opened,{...beta,parent:1}]])
    assert.ok(!afterExpansion(before,1,visibleTree(x)));
  assert.ok(!afterExpansion(before,2,after));
});
test('breadth first, then document order. Path queries never explore a sibling',()=>{
  assert.equal(nextInTree(q,before)?.id,1);
  assert.equal(nextInTree(q,after)?.id,3);
  const more=visibleTree([opened,{...target,state:'closed',name:'Child'},beta]);
  assert.equal(nextInTree(q,more)?.id,2);
  const path=parseTree('Click tree path "Alpha" > "Target"')!.tree;
  assert.equal(nextInTree(path,before)?.minimum,2);
  assert.equal(nextInTree(path,more),undefined);
  const dup=visibleTree([...after,{...target,parent:0,id:4}]);
  assert.throws(()=>nextInTree(q,dup));
  assert.equal(nextInTree(path,dup)?.id,3);
  for(const name of ['Ｔａｒｇｅｔ','target'])assert.throws(()=>nextInTree(q,visibleTree([opened,{...target,name}])));
  assert.throws(()=>nextInTree(q,visibleTree([alpha,{...beta,name:'Alpha'}])));
  assert.equal(nextInTree(q,visibleTree([{...alpha,name:'Delete'}])),undefined);
});

async function fixture(fault=''){
  let live=true,index=0;
  const events:string[]=[];
  const rect=(kind:string)=>({kind,x:.2,y:.2,w:.2,h:.2,point:{x:30,y:30,width:100,height:100}});
  const first=await prepareTree(q,label,{
    live:()=>live,async release(){live=false},async capture(){return Buffer.alloc(0)},async checkPage(){},
    async pin(i){
      return {id:10+index*20+i,events:i===0||i===-4?fault==='repeat'?['click','click']:['click']:
        fault==='bubble'&&i===1?['click']:[],verify:async()=>!(fault==='listeners'&&events.length)};
    },
    async paint(x,y,id,ignore){return ignore&&!(fault==='overlay'&&x===25&&id===6)},
    async ax(id){
      const i=id-10-index*20;
      return [{ignored:false,backendDOMNodeId:id,role:{value:i===-3?'StaticText':i===1?'treeitem':'button'},
        properties:[],name:{value:fault==='wrong'?'Other':i===0?'Expand':index?label:'Alpha'}}];
    },
    async stage(op,...args){
      if(op==='rows')return index?fault==='changed'?before:after:before;
      if(op==='offer')return {proof:rect('treeitem'),labelProof:rect('button'),aria:true,
        ink:[[fault==='ink'?15:25,30],[30,30],[35,30]],depth:5+2*index,rootIndex:2+2*index,
        toggle:index?undefined:'Expand'};
      if(op==='sample')return fault==='stale'?false:'1';
      if(op==='advance'){index++;return fault!=='drift'}
      if(op==='arrived')return fault!=='moved';
      if(op==='mouse'&&args[0]==='pressed')return fault!=='pressed';
      if(op==='mouse'&&['finish','cancel'].includes(String(args[0])))
        return {event:'observed',trusted:true,x:30,y:30,elapsed:null};
      return true;
    },
    async request(method,p){
      assert.equal(method,'Input.dispatchMouseEvent');
      events.push(String(p?.type));
      if(fault===p?.type)throw Error('lost');
      return {};
    }
  });
  return {first,events};
}
test('wrong caption geometry, accessible name, paint or listener evidence stops preparation',async()=>{
  for(const f of ['ink','wrong','overlay','repeat','bubble'])await assert.rejects(fixture(f),f);
});
test('a binding cannot be copied, transplanted between goals, replayed or continued twice',async()=>{
  const {first}=await fixture();
  const bound=treeBinding(first,q,label);
  assert.ok(bound);
  assert.ok(!treeBinding({...first},q,label));
  assert.ok(!createBrowserGoal(goal,query,first,Infinity,undefined,1).canOffer());
  assert.ok(!createBrowserGoal(goal,{role:'button',label},first,Infinity).canOffer());
  assert.ok(!createBrowserGoal('Click tree path "Target"',query,first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,{...query,sole:true},first,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,query,{...first},Infinity).canOffer());
  assert.deepEqual(await first.followUp!(),{confirmed:false});
  assert.equal(await first.activate(()=>{}),'observed');
  const next=(await first.followUp!()).next!;
  assert.equal(bound.chain,treeBinding(next,q,label)?.chain);
  assert.ok(!createBrowserGoal(goal,query,next,Infinity).canOffer());
  assert.deepEqual(await first.followUp!(),{confirmed:false});
  await first.release();
  assert.ok(!treeBinding(next,q,label));
  assert.equal(await next.activate(()=>{}),'refused');
});

type Session=ReturnType<typeof createBrowserGoal>;
async function offer(s:Session,deny=''){
  const {action}=await s.decide({spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},
    snapshot:{width:500,height:320,popups:[]},history:Array(s.step).fill({})} as unknown as PolicyContext);
  const checked:string[]=[];
  const gate=s.constitution({check(a){
    checked.push(String(a.target?.label));
    return {allowed:a.target?.label!==deny,requiresApproval:false,riskTier:'sensitive',reason:'Alpha'};
  }});
  const ctx={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
  assert.ok(!gate.check({...action,payload:{...action.payload,amount:10}},ctx).allowed);
  assert.ok(!gate.check({...action,target:{...action.target!,center:{x:0,y:0}}},ctx).allowed);
  assert.equal(await s.activate(()=>{}),'refused');
  assert.equal(gate.check(action,ctx).allowed,!deny);
  assert.deepEqual(checked,s.step?[label]:deny==='Alpha'?['Alpha']:['Alpha',label]);
  assert.doesNotMatch(JSON.stringify([action,s.report(),s.sessionGoal]),/Alpha|Target/u);
}
test('branch and target pass host checks independently. Only final selection proves the click',async()=>{
  const {first,events}=await fixture();
  const checkpoints:number[]=[];
  const state={preflight:async()=>true,fresh:()=>true,report:()=>({status:'ready'}),
    advance:async(i:number)=>{checkpoints.push(i);return true}} as unknown as BrowserStateGuard;
  const s=createBrowserGoal(goal,query,first,Infinity,state,2);
  await offer(s);
  assert.equal(await s.activate(()=>{}),'advanced');
  assert.equal(s.verifiedSequenceCount(0),1);
  assert.ok(!s.proves(s.criterion));
  await offer(s);
  assert.equal(await s.activate(()=>{}),'observed');
  assert.ok(s.proves(s.criterion));
  assert.deepEqual(checkpoints,[0]);
  assert.deepEqual(events,Array(2).fill(['mouseMoved','mousePressed','mouseReleased']).flat());
  assert.ok(s.report().tree?.selected&&!s.report().downstream_verified);
  assert.deepEqual(s.report().tree?.entries.map(x=>[x.stage,x.depth,x.visible,x.verified]),
    [['expand',1,2,true],['select',2,3,true]]);
});
test('branch veto, target veto, interrupted expansion or changed sibling cannot lead to a selection',async()=>{
  for(const f of ['Alpha',label,'stale','drift','changed','checkpoint']){
    const {first,events}=await fixture(f);
    const state={preflight:async()=>true,fresh:()=>true,advance:async()=>false,report:()=>({status:'ready'})} as unknown as BrowserStateGuard;
    const s=createBrowserGoal(goal,query,first,Infinity,f==='checkpoint'?state:undefined);
    const denied=f==='Alpha'||f===label;
    await offer(s,denied?f:'');
    assert.equal(await s.activate(()=>{}),denied?'refused':'incomplete');
    assert.equal(events.length,denied?0:3);
    assert.ok(!s.proves(s.criterion));
  }
});
test('no retries after hover drift, listener drift or lost mouse replies',async()=>{
  for(const f of ['moved','listeners','mouseMoved','mousePressed','pressed','mouseReleased']){
    const {first,events}=await fixture(f);
    assert.equal(await first.activate(()=>{}),'uncertain',f);
    assert.equal(await first.activate(()=>{}),'refused');
    assert.deepEqual(await first.followUp!(),{confirmed:false});
    assert.deepEqual(events,['moved','listeners','mouseMoved'].includes(f)?['mouseMoved']:['mouseMoved','mousePressed','mouseReleased']);
    if(f==='pressed'||f==='mousePressed')assert.equal(first.mouse?.release,'cleanup');
    if(f==='mouseReleased')assert.equal(first.mouse?.click_without_ack,true);
  }
});
