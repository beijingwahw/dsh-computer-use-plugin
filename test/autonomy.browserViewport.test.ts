import test from 'node:test';
import assert from 'node:assert/strict';
import { planViews, type FieldBox, type Viewport } from '../src/autonomy/browserViewport.ts';
import { prepareViews } from '../src/autonomy/browserViewportDriver.ts';
import { parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { validForm } from '../src/autonomy/browserForm.ts';
import { bindRecord } from '../src/autonomy/browserRecord.ts';

const viewport={top:0,max:12,width:100,height:12};
const box=(start:number,size=8):FieldBox=>({x:5,y:start,w:20,h:8,start,end:start+size});
const instruction='Scroll and draft from {"City":"Oslo","Notes":"Cloud"}';
test('scroll is explicit, record-only and review-only',()=>{
  const q=parseBrowserGoal(instruction)!;
  assert.equal(q.formPlan?.scroll,true);
  assert.deepEqual(parseBrowserGoal(instruction.replace('Scroll and draft from ','滚动并从记录填写草稿，')),q);
  assert.equal(parseBrowserGoal(instruction.replace('Scroll and draft','Draft'))?.formPlan?.scroll,undefined);
  for(const suffix of [', then verify status "Done"',', then submit',' and click "Save"']){
    assert.equal(parseBrowserGoal(instruction+suffix),null);
  }
  assert.ok(validForm(q.formPlan!,q.label));
  assert.equal(validForm({...q.formPlan!,finish:'button'},'Go'),false);
  assert.equal(validForm({fields:q.formPlan!.fields,finish:'review',scroll:true},q.label),false);
  assert.equal(parseBrowserGoal('Scroll and draft from {"Password":"Demo"}'),null);
});

// Independent oracle. Enumerate every integer offset and allow arbitrary
// transitions, including moves that add no coverage and deferred writes.
function oracle(v:Viewport,boxes:FieldBox[],initial:boolean[]){
  const targets=initial.flatMap((b,i)=>b?[]:[i]).concat(boxes.length-1);
  const maxMask=(1<<boxes.length)-1;
  const base=1+(boxes.length*2+1)*v.max;
  const queue=[[0,v.top,0,0]],seen=new Set<string>();
  while(queue.length){
    queue.sort((a,b)=>b[0]-a[0]);
    let [cost,y,mask,at]=queue.pop()!;
    boxes.forEach((b,i)=>{if(b.start>=y && b.end<=y+v.height)mask|=1<<i;});
    const key=[y,mask,at].join(',');
    if(seen.has(key))continue;
    seen.add(key);
    const b=boxes[targets[at]];
    if(mask===maxMask && b.start>=y && b.end<=y+v.height){
      if(at+1===targets.length)return [Math.floor(cost/base),cost%base];
      queue.push([cost,y,mask,at+1]);
    }
    for(let j=0;j<=v.max;j++)if(j!==y && !seen.has([j,mask,at].join(',')))
      queue.push([cost+base+Math.abs(j-y),j,mask,at]);
  }
  throw new Error('No route');
}
test('match exhaustive shortest paths, including preserved fields, reverse order and nonzero starts',()=>{
  let seed=15271;
  const random=(n:number)=>(seed=seed*16807%2147483647)%n;
  for(let trial=0;trial<450;trial++){
    const v={...viewport,top:random(8),max:7};
    const boxes=Array.from({length:1+random(5)},()=>box(random(10),8+random(3)));
    const initial=boxes.map(()=>random(3)===0);
    const plan=planViews(v,boxes,initial);
    assert.ok(Object.isFrozen(plan.steps) && plan.steps.every(Object.isFrozen));
    assert.deepEqual([plan.scrolls,plan.steps.reduce((d,s)=>d+Math.abs(s.y-s.to),0)],oracle(v,boxes,initial));
    let y=v.top,edits=0;
    const seen=new Set<number>();
    for(const s of plan.steps){
      assert.equal(s.at,edits);
      assert.equal(s.y,y);
      const fits=(b:FieldBox)=>b.start>=y && b.end<=y+v.height;
      boxes.forEach((b,i)=>{if(fits(b))seen.add(i);});
      if(s.kind==='scroll'){y=s.to;continue;}
      assert.equal(seen.size,boxes.length);
      assert.ok(fits(boxes[s.slot]));
      if(s.kind==='textbox')assert.equal(s.slot,plan.writes[edits++]);
    }
    assert.equal(plan.steps.at(-1)?.kind,'review');
    assert.equal(edits,initial.filter(x=>!x).length);
  }
});
test('reject unreachable controls, fractional-only positions and malformed plans',()=>{
  for(const b of [box(2,13),box(2.25,12),box(-1),box(17),{...box(0),w:NaN},{...box(0),x:81}]){
    assert.throws(()=>planViews(viewport,[b],[false]));
  }
  assert.throws(()=>planViews(viewport,Array(9).fill(box(1)),Array(9).fill(false)));
  const eight=Array.from({length:8},(_,i)=>box(i*20));
  const route=planViews({...viewport,max:140},eight,Array(8).fill(false));
  assert.equal(route.scrolls,15);
  assert.equal(route.steps.length,24);
});
test('a proposed route is not paint evidence, a failed scan never yields an edit',async()=>{
  for(const fault of ['cover','state','fresh','moved','none']){
    const calls:string[]=[],seen:number[]=[];
    let y=0,sent=0;
    const first=await prepareViews({
      record:bindRecord(['City','Notes'],[['City',true,'',''],['Notes',true,'','']]),
      value:async(fn,args=[])=>{
        if(fn.includes('viewport()'))return {viewport,boxes:[box(0),box(15)],initial:[false,true]};
        if(fn.includes('aligned'))return args[1]===y;
        if(fn.includes('perform')){
          calls.push(String(args[0]));
          if(fault!=='moved')y=Number(args[3]);
          return 'observed';
        }
        throw new Error(fn);
      },
      checkPage:async()=>{},verifyHandlers:async()=>{},
      verifyHeaders:async(_,ids)=>{assert.deepEqual([...ids],[y?1:0]);},
      verifyField:async(_,i)=>{seen.push(i);if(i===1 && fault==='cover')throw new Error('covered');},
      capture:async()=>Buffer.alloc(0),release:async()=>{},register:()=>{},until:Date.now()+5000,timeoutMs:2000
    });
    assert.equal(first.proof.kind,'scroll');
    assert.equal(first.pendingFields?.length,1);
    assert.deepEqual(seen,[0]);
    const event=await first.activate(()=>{sent++;},async()=>fault!=='state',()=>fault!=='fresh');
    assert.equal(await first.activate(()=>{sent++;}),'refused');
    assert.equal(sent,['state','fresh'].includes(fault)?0:1);
    assert.equal(sent,Number(event==='observed'));
    if(fault==='cover')await assert.rejects(first.followUp!(),/covered/);
    else {
      const result=await first.followUp!();
      assert.equal(result.confirmed,fault==='none');
      if(result.confirmed)assert.equal(result.next?.proof.kind,'scroll');
    }
    assert.equal((await first.followUp!()).confirmed,false);
    assert.deepEqual(calls,sent?['scroll']:[]);
  }
});
