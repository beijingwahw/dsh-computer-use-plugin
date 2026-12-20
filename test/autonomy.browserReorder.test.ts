import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {parseReorder,validReorder,reorderPlan,type ReorderQuery} from '../src/autonomy/browserReorder.ts';
import {reorderWorld} from '../src/autonomy/browserReorderWorld.ts';
import {prepareReorder,reorderBinding} from '../src/autonomy/browserReorderDriver.ts';
import {createBrowserGoal,parseBrowserGoal,isBrowserCriterion} from '../src/autonomy/browserGoal.ts';
import {prepareBrowserClick} from '../src/autonomy/browserTarget.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';

const goal='Drag Ada to the bottom.';
const query=parseReorder(goal)!;
const q=query.reorder;
const sort=parseReorder('Sort the numbers in increasing order.')!;
const slots=(n:number,w=1)=>Array.from({length:n},(_,i)=>({
  x:10+i%w*30,y:10+Math.floor(i/w)*30,width:20,height:20,
}));

test('reorder commands distinguish literal names, ordinal suffixes and submit authority',async()=>{
  new Script('('+reorderWorld+')');
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.ok(isBrowserCriterion('REORDER WEB LIST'));
  assert.deepEqual(parseReorder('Move "Red Fox" to the 12th position.')?.reorder,{kind:'move',item:'Red Fox',to:'12'});
  assert.deepEqual(parseReorder('将「甲」拖到右下角。')?.reorder,{kind:'move',item:'甲',to:'bottom right'});
  assert.deepEqual(parseReorder('将「乙」移到第3位。')?.reorder,{kind:'move',item:'乙',to:'3'});
  assert.equal(sort.label,'Reorder');
  assert.equal(parseBrowserGoal('Sort numbers in ascending order.',undefined,undefined,true)?.label,'Submit');
  assert.equal(parseReorder('将数字按降序排列，点击「应用」。')?.label,'应用');
  assert.equal(parseReorder('Sort numbers in descending order and click Done.')?.label,'Done');
  for(const bad of [goal+' again',goal+'\n','Drag Ada to the 2th position.','Drag Ada to the 2.',
    'Drag Delete to the top.','Drag Ada to the 17th position.','Move Ada to the up.',
    'Sort numbers in descending order, starting with the lowest number at the top of the list.',
    'Sort numbers in ascending order and click Pay.'])assert.equal(parseReorder(bad),null,bad);
  for(const bad of [[],null,{...q,to:1},{...q,other:1},Object.create(q),{kind:'sort',direction:1,submit:'implicit'}])
    assert.equal(validReorder(bad as ReorderQuery,'Reorder'),false);
  let reads=0;
  for(const request of [query,{...query,label:'Submit'},{...query,nativeInput:true,reachCheck:true,sole:true as const}]){
    await assert.rejects(prepareBrowserClick(request,'https://example.test/',async()=>{reads++;return {}},1000,()=>false));
  }
  assert.equal(reads,0);
});

test('rectangular geometry resolves exact positions and refuses ambiguous or impossible moves',()=>{
  const names='A B C D E F G H I'.split(' ');
  const grid=slots(9,3);
  const resolve=(item:string,to:string)=>reorderPlan({kind:'move',item,to},names,grid)?.moves[0]?.to;
  for(const [i,position] of ['top left','top center','top right','center left','center','center right',
      'bottom left','bottom center','bottom right'].entries())assert.equal(resolve(i?'A':'B',position),i);
  for(const [i,position] of ['up','down','left','right'].entries())assert.equal(resolve('E',position),[1,7,3,5][i]);
  for(const to of ['up','left','top','bottom','10','1'])assert.equal(resolve('A',to),undefined);
  assert.equal(resolve('C','right'),undefined);
  assert.equal(resolve('I','down'),undefined);
  for(const s of [slots(8,3),slots(9).reverse(),slots(9).map((v,i)=>({...v,width:i?20:10})),
    slots(9).map((v,i)=>({...v,y:i?10:v.y}))])assert.equal(reorderPlan({kind:'move',item:'A',to:'2'},names,s),null);
  assert.equal(reorderPlan(q,['Ada','Ada','B'],slots(3)),null);
  assert.equal(reorderPlan({...q,kind:'move',item:'A',to:'center'},names.slice(0,4),slots(4,2)),null);
  for(const bad of ['3.0','-3E1','011','2 + 1','9999999999999999'])assert.equal(reorderPlan(sort.reorder,['1',bad],slots(2)),null);
});

test('all permutations through seven items attain the independent breadth-first minimum number of insertions',()=>{
  for(let n=2;n<=7;n++){
    const layout=slots(n),initial=Array.from({length:n},(_,i)=>i).join('');
    const depths=new Map([[initial,0]]);
    for(const [state,depth] of depths){
      const plan=reorderPlan(sort.reorder,[...state],layout)!;
      assert.equal(plan.moves.length,depth);
      let order=[...initial].map(Number);
      for(const move of plan.moves){
        order.splice(move.to,0,...order.splice(move.from,1));
        assert.deepEqual(move.order,order);
        assert.ok(Object.isFrozen(move.order));
      }
      assert.equal(order.map(i=>state[i]).join(''),initial);
      for(let i=0;i<n;i++)for(let j=0;j<n;j++)if(i!==j){
        const next=[...state];
        next.splice(j,0,...next.splice(i,1));
        const k=next.join('');
        if(!depths.has(k))depths.set(k,depth+1);
      }
    }
    assert.equal(depths.size,[1,1,2,6,24,120,720,5040][n]);
  }
  const p=reorderPlan({kind:'sort',direction:-1,submit:'explicit'},['-8','2','2','11','-8'],slots(5))!;
  assert.deepEqual(p.moves.at(-1)?.order,[3,1,2,0,4]);
  assert.equal(p.steps,3);
});

async function fixture(fault=''){
  const sent:string[]=[];
  let live=true;
  const names=['Ada','B','C'],layout=slots(3),samples=fault==='stuck'?[0,0,0,0]:[0,0,1,2];
  const hits=layout.map(({y})=>({kind:'sortable',x:.1,y:y/100,w:.2,h:.2,point:{x:20,y:y+10,width:100,height:100}}));
  const a=await prepareReorder(q,'Reorder',{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
    async request(_,p){sent.push(p?.clickCount===0?String(p.type):'unexpectedClickCount');if(fault===p?.type)throw Error();return {}},
    async paint(){return fault!=='overlay'},
    async pin(i){return {id:i+1,events:i===0?['click','mousedown']:[],verify:async()=>fault!=='listener'||!sent.length}},
    async ax(id){return [{ignored:false,backendDOMNodeId:id,role:{value:'StaticText'},name:{value:names[id-8]},properties:[]}]},
    async stage(method){
      if(method==='sample')return {names,slots:layout,hits,end:null};
      if(method==='slot')return fault==='slot'?-1:samples.shift();
      if(method==='finish')return fault==='wrong'?[2,1,0]:[1,2,0];
      return method!==fault;
    }
  });
  return {a,sent};
}

test('pointer corrections stay in one press and refusal or loss cannot rearm it',async()=>{
  await assert.rejects(fixture('overlay'));
  for(const fault of ['mousePressed','mouseMoved','listener','slot','stuck','releaseAt','mouseReleased','wrong','settled','']){
    const {a,sent}=await fixture(fault);
    assert.equal(await a.activate(()=>{}),fault?'uncertain':'observed',fault);
    assert.equal(await a.activate(()=>{}),'refused');
    assert.equal(sent.filter(t=>t==='mousePressed').length,1);
    assert.equal(sent.filter(t=>t==='mouseReleased').length,1);
    assert.equal(sent.at(-1),'mouseReleased');
    if(!fault)assert.equal(sent.length,6);
    assert.deepEqual(await a.followUp!(),{confirmed:false});
  }
  for(const guard of ['start','preflight','fresh','boundary']){
    const {a,sent}=await fixture(guard);
    assert.equal(await a.activate(()=>{if(guard==='boundary')throw Error()},async()=>guard!=='preflight',
      ()=>guard!=='fresh'),'refused');
    assert.deepEqual(sent,[]);
  }
});

test('a single drop is bound to the approved host action, geometry, budget and isolated session',async()=>{
  const {a,sent}=await fixture();
  assert.ok(reorderBinding(a,q,query.label));
  assert.equal(reorderBinding({...a},q,query.label),undefined);
  assert.equal(createBrowserGoal(goal,query,a,Infinity,undefined,0).canOffer(),false);
  assert.equal(createBrowserGoal(goal.replace('Ada','B'),query,a,Infinity).canOffer(),false);
  const s=createBrowserGoal(goal,query,a,Infinity);
  const ctx={spec:{goal:s.sessionGoal,successCriteria:[s.criterion]},snapshot:{width:400,height:250,popups:[]},
    history:[]} as unknown as PolicyContext;
  const {action}=await s.decide(ctx);
  const gate=s.constitution({check(a){return {allowed:a.target!.label==='Ada',requiresApproval:false,reason:'',riskTier:'sensitive'}}});
  const context={goalText:s.sessionGoal} as Parameters<typeof gate.check>[1];
  assert.ok(gate.check(action,context).allowed);
  assert.equal(gate.check({...action,payload:{...action.payload,end:{x:0,y:0}}},context).allowed,false);
  assert.equal(await s.activate(()=>{}),'observed');
  assert.ok(s.proves(s.criterion));
  assert.equal(s.report().reorder?.verified,true);
  assert.equal(sent.length,6);
  await a.release();
  assert.equal(s.canOffer(),false);
});
