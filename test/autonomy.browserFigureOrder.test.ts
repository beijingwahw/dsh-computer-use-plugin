import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBrowserGoal,createBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {validFigure,solveFigure,type FigureScene,type FigureItem} from '../src/autonomy/browserFigure.ts';
import {rememberNumbers,type NumberOrder} from '../src/autonomy/browserFigureOrder.ts';
import {pinPressPath} from '../src/autonomy/browserPressPath.ts';
import {prepareBrowserClick,type PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';

const up:NumberOrder={op:'order',direction:'ascending'},down:NumberOrder={op:'order',direction:'descending'};
const digit=(n:number):FigureItem=>({kind:'digit',glyph:String(n),size:20,x:30+(n*7%10)*38,y:75,w:12,h:22,rgb:0});
const cover=(n:number):FigureItem=>({kind:'rectangle',size:20,x:digit(n).x-4,y:76,w:20,h:20,rgb:0});
const board=(items:FigureItem[]):FigureScene=>({width:430,height:160,scale:2,bg:0xffffff,
  box:{x:10,y:10,w:410,h:140},items,buttons:[]});

test('only an explicit whole order compiles and a single-click solver cannot execute it',()=>{
  for(const t of ['Click on the numbers in ascending order.','按升序点击数字。'])assert.deepEqual(parseBrowserGoal(t)?.figure,up);
  for(const t of ['Click the numbers in descending order','按降序点击数字'])assert.deepEqual(parseBrowserGoal(t)?.figure,down);
  for(const t of ['按升序点击数字，点击提交','Click numbers','Click the numbers in ascending order then confirm',
    '按降序点击\u200d数字'])assert.notEqual(parseBrowserGoal(t)?.figure?.op,'order');
  assert.ok(!validFigure({...up,answer:true} as NumberOrder));
  assert.ok(!validFigure({op:'order',direction:'random'} as unknown as NumberOrder));
  assert.equal(solveFigure(up,board([digit(2),digit(1)])),null);
});

test('orders survive all 32 permutations of two through four digits in both directions and both representations',()=>{
  function permutations(ns:number[]):number[][]{
    return ns.length?ns.flatMap(n=>permutations(ns.filter(i=>i!==n)).map(rest=>[n,...rest])):[[]];
  }
  let trials=0;
  for(const ns of [[2,9],[0,5,6],[1,4,7,8]])for(const perm of permutations(ns))for(const q of [up,down]){
    const expected=q===up?ns:ns.slice().reverse();
    const memory=rememberNumbers(q,board(perm.map(digit)))!;
    assert.equal(perm[memory.initial],expected[0]);
    for(let i=1;i<perm.length;i++)for(const hidden of [false,true]){
      const rest=perm.filter(n=>expected.slice(i).includes(n)).reverse();
      const step=memory.match(board(rest.map(hidden?cover:digit)),i)!;
      assert.deepEqual(step.order.map(index=>rest[index]),expected.slice(i));
      assert.equal(step.hidden,hidden);
      trials++;
    }
  }
  assert.equal(trials,344);
});
test('occlusion does not permit a new frame, missing digit, moved survivor, mixed cover, paint change or collision',()=>{
  const memory=rememberNumbers(up,board([4,3,2,1].map(digit)))!;
  const after=()=>board([2,3,4].map(cover));
  const rounded=after();
  rounded.items[1].w+=.000004;
  assert.ok(memory.match(rounded,1));
  for(const edit of [
    (s:FigureScene)=>s.items.pop(),(s:FigureScene)=>s.box.x++,
    (s:FigureScene)=>s.items[2].x+=5,(s:FigureScene)=>s.items[1].w+=.1,
    (s:FigureScene)=>s.items[2].rgb++,(s:FigureScene)=>s.items[2]=s.items[0],
    (s:FigureScene)=>s.items[0]=digit(2),(s:FigureScene)=>s.scale++,
    (s:FigureScene)=>s.items[1]=cover(1),(s:FigureScene)=>s.items[0].x=NaN,
    (s:FigureScene)=>s.buttons.push({name:'Submit',x:75,y:10,w:50,h:24})]){
    const s=after();edit(s);assert.equal(memory.match(s,1),null);
  }
  for(const i of [-1,0,.5,2,4])assert.equal(memory.match(after(),i),null);
  assert.equal(rememberNumbers(up,after()),null);
  assert.equal(rememberNumbers(up,board([digit(3),{...digit(1),glyph:'3'}])),null);
});

test('synthetic capabilities and competing modes cannot acquire order authority',async()=>{
  const goal='按升序点击数字',q=parseBrowserGoal(goal)!;
  const fake={proof:{kind:'diagram',point:{x:5,y:5,width:100,height:100}},inputMode:'native'} as PreparedBrowserClick;
  assert.equal(createBrowserGoal(goal,q,fake,Infinity).canOffer(),false);
  for(const extra of [{},{reachCheck:true},{reachCheck:true,nativeInput:true,sole:true as const}]){
    let calls=0;
    await assert.rejects(prepareBrowserClick({...q,...extra},'file:///digits.html',async()=>{calls++;return {};},2000,()=>false));
    assert.equal(calls,0);
  }
});
const listener={type:'mousedown',useCapture:true,once:false,passive:false,handler:{objectId:'h'}};
function fixture(){
  const listeners:Record<string,unknown>={win:[listener]};
  const path=[1,2,3,4,5];
  return {listeners,path,bind:()=>pinPressPath({
    async depth(){return path.length},async node(i){return {id:path[i],objectId:String(path[i])}},
    async window(){return 'win'},async listeners(k){return listeners[k]??[]},async same(a,b){return a===b}
  })};
}
test('press checks veto local and delegated writers, malformed evidence and transient global listeners',async()=>{
  for(const [k,l] of [['1',[{...listener,backendNodeId:1,type:'click'}]],['2',[{...listener,backendNodeId:2}]],
    ['5',[{...listener,backendNodeId:5,type:'pointerdown'}]],['win',[{...listener,once:true}]],
    ['win',[{...listener,useCapture:false}]],['win',[{...listener,handler:null}]],['win',[null]],['1',{}]] as const){
    const f=fixture();f.listeners[k]=l;await assert.rejects(f.bind());
  }
});
test('document, ancestors and persistent observers remain pinned through release',async()=>{
  for(const mode of ['replace','remove','capture','once','change','depth','insert']){
    const f=fixture(),check=await f.bind();
    assert.ok(await check());
    if(mode==='replace')f.listeners.win=[{...listener,handler:{objectId:'x'}}];
    if(mode==='remove')f.listeners.win=[];
    if(mode==='capture')f.listeners.win=[{...listener,useCapture:false}];
    if(mode==='once')f.listeners.win=[{...listener,once:true}];
    if(mode==='change')f.path[3]=14;
    if(mode==='depth')f.path.pop();
    if(mode==='insert')f.listeners['3']=[{...listener,backendNodeId:3,type:'mouseover'}];
    assert.equal(await check(),false);
  }
});
