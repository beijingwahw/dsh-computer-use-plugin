import test from 'node:test';
import assert from 'node:assert/strict';
import {assignSlots,placementPlan,verifiedLayout,parsePlacement,validPlacement,center,inside,apart,
  type Board,type Placement,type Point} from '../src/autonomy/browserPlacement';
import {compareBoard,changedOnlyPiece} from '../src/autonomy/browserPlacementPixels';
import {pinPressPath} from '../src/autonomy/browserPressPath';
import {parseBrowserGoal} from '../src/autonomy/browserGoal';

const two='Drag all yellow shapes into the left box, and everything else into the right box.';
const split:Placement={kind:'split',match:'yellow',submit:'none'};
const board=():Board=>({
  width:400,height:240,scale:2,surface:{x:5,y:5,w:380,h:180},
  pieces:[{x:50,y:107,w:20,h:20,rgb:0xffff00,kind:'circle'},
          {x:80,y:140,w:20,h:20,rgb:0xff00ff,kind:'rectangle'},
          {x:220,y:110,w:20,h:20,rgb:0xffff00,kind:'triangle'}],
  bins:[{x:15,y:15,w:120,h:80},{x:201,y:15,w:120,h:80}]
});

test('placement has its own submission policy and preserves the exact terminal label',()=>{
  assert.deepEqual(parseBrowserGoal(two,undefined,undefined,true)?.placement,split);
  assert.deepEqual(parseBrowserGoal(two,undefined,undefined,false,true)?.placement,{...split,submit:'implicit'});
  assert.deepEqual(parsePlacement('将所有黄色图形拖入左框，其余拖入右框，然后点击核对。',true),
    {role:'button',label:'核对',placement:{...split,submit:'explicit'}});
  assert.equal(parsePlacement('将小方框完全拖入大方框。')?.placement.kind,'inside');
  assert.equal(parsePlacement('Drag all triangles into the black box, then click Check.')?.label,'Check');
  assert.equal(parsePlacement('将所有矩形拖入黑框')?.placement.match,'rectangle');
  assert.equal(validPlacement({...split,submit:'implicit'},'Check'),false);
  for(const s of [two+' Click Submit.',two+'\n',two.replace('yellow','constructor'),two.replace('yellow','circle'),
    two.replace('left','right'),'将所有红色图形拖入黑框，然后点击支付','Drag all circles into the black box, then click Submit twice.'])
    assert.equal(parsePlacement(s),null,s);
});

test('subset dynamic programming agrees with exhaustive unique assignments',()=>{
  const brute=(starts:Point[],slots:Point[]):number=>starts.length===0?0:Math.min(...slots.map((p,i)=>
    (p.x-starts[0].x)**2+(p.y-starts[0].y)**2+brute(starts.slice(1),slots.filter((_,j)=>i!==j))));
  for(let n=1;n<=5;n++)for(let k=1;k<=10;k++){
    const starts=Array.from({length:n},(_,i)=>({x:(k*31+9*i)%57,y:k+i*i}));
    const slots=Array.from({length:n+1},(_,i)=>({x:i*9,y:i%2*7}));
    const best=assignSlots(starts,slots)!;
    assert.equal(best.cost,brute(starts,slots));
    assert.equal(new Set(best.indices).size,n);
    assert.deepEqual(assignSlots(starts,slots),best);
  }
  const p={x:0,y:0};
  assert.equal(assignSlots([p],[]),null);
  assert.equal(assignSlots(Array(9).fill(p),Array(9).fill(p)),null);
  assert.equal(assignSlots([p],Array(17).fill(p)),null);
  assert.equal(assignSlots([p],[{x:NaN,y:0}]),null);
});

test('all completed and untouched pieces are checked at every step',()=>{
  const b=board(),s=structuredClone(b),plan=placementPlan({...split,submit:'explicit'},b)!;
  assert.equal(plan.steps,4);
  assert.deepEqual(plan.moves.map(m=>m.to),[0,1,0]);
  assert.ok(Object.isFrozen(plan.moves[0].aim));
  for(const [i,m] of plan.moves.entries()){
    assert.ok(verifiedLayout(b,s,plan,i));
    assert.ok(!verifiedLayout(b,s,plan,i+1));
    const v=s.pieces[m.from];
    v.x=m.aim.x-v.w/2+.5;v.y=m.aim.y-v.h/2;
    assert.ok(verifiedLayout(b,s,plan,i+1));
    assert.ok(inside(s.bins[m.to],v,2));
    assert.ok(s.pieces.every(o=>o===v||apart(o,v,1)));
    for(const alter of [(z:Board)=>z.pieces[0].x++,(z:Board)=>z.pieces[2].rgb++,
      (z:Board)=>z.bins[0].h++,(z:Board)=>z.pieces[2].y++,(z:Board)=>z.scale++,
      (z:Board)=>z.pieces.reverse(),(z:Board)=>z.pieces.splice(1,1)]){
      const bad=structuredClone(s);alter(bad);
      assert.ok(!verifiedLayout(b,bad,plan,i+1));
    }
  }
  assert.ok(!verifiedLayout(b,s,plan,4));
});

test('collection leaves the complement alone and refuses ambiguous or impossible layouts',()=>{
  const s=board();s.bins.pop();
  assert.deepEqual(placementPlan({kind:'collect',match:'circle',submit:'none'},s)?.moves.map(m=>m.from),[0]);
  assert.equal(placementPlan({kind:'collect',match:'red',submit:'none'},s),null);
  for(const mutate of [(z:Board)=>z.bins.reverse(),(z:Board)=>z.bins[0].w=18,
    (z:Board)=>z.pieces[1]={...z.pieces[0]},(z:Board)=>z.pieces[2].y=8,
    (z:Board)=>z.pieces[1].x=Infinity,(z:Board)=>z.pieces[1].w=9]){
    const b=board();mutate(b);assert.equal(placementPlan(split,b),null);
  }
  s.pieces=[{...s.pieces[0],kind:'box'}];
  const q=parsePlacement('Drag the smaller box into the larger box.')!.placement;
  assert.deepEqual(placementPlan(q,s)?.moves[0].aim,center(s.bins[0]));
  s.pieces[0].y=35;
  const satisfied=placementPlan(q,s)!;
  assert.equal(satisfied.steps,0);
  assert.deepEqual(satisfied.retained,[0]);
});

test('pixel comparison confines movement to the two footprints and caps antialias noise',()=>{
  const b=board(),old=b.pieces[0],next={...old,y:50},button={x:300,y:151,w:35,h:22};
  const blank=()=>({scale:1,width:b.width,rgb:Buffer.alloc(3*b.width*b.height)});
  const a=blank(),z=blank(),paint=(x:number,y:number,v:number)=>z.rgb[(y*b.width+x)*3]=v;
  paint(351,230,200);paint(305,154,180);
  const edge=3*(116*b.width+50);
  for(const pic of [a,z])pic.rgb.fill(255,edge,edge+2);
  z.rgb[edge+2]=19;
  assert.ok(compareBoard(b,a,z,button));
  z.rgb[edge+2]=21;assert.ok(!compareBoard(b,a,z,button));z.rgb[edge+2]=0;
  paint(50,116,225);assert.ok(!compareBoard(b,a,z,button));paint(50,116,255);
  paint(22,88,1);assert.ok(!compareBoard(b,a,z,button));paint(22,88,0);
  assert.ok(!changedOnlyPiece(b,a,z,old,next,button));
  for(let i=0;i<6;i++)paint(55+i,55,90);
  assert.ok(changedOnlyPiece(b,a,z,old,next,button));
  paint(100,140,2);
  assert.ok(!changedOnlyPiece(b,a,z,old,next,button));
  assert.ok(!compareBoard(b,a,{...a,scale:2},button));
});

test('temporary window handlers must stay pinned for the same drag and disappear on release',async()=>{
  let id='x';
  const port={depth:async()=>4,node:async(i:number)=>({id:i+1,objectId:String(i+1)}),window:async()=>'global',
    same:async(a:string,b:string)=>a===b,listeners:async(o:string)=>o==='global'&&id?
      [{type:'mousemove',handler:{objectId:id},useCapture:false,passive:false,once:false}]:[]};
  await assert.rejects(pinPressPath(port,1,true,'collect'));
  id='';
  const check=await pinPressPath(port,1,true,'collect');
  assert.ok(await check());
  id='a';assert.ok(await check(true));
  id='b';assert.ok(!await check(true));
  assert.ok(!await check());
  id='';assert.ok(await check());
});

test('recovery never replays retained pieces and cannot produce a submit-only plan',()=>{
  const b=board(),q={...split,submit:'explicit' as const};
  const first=placementPlan(q,b)!;
  for(let i=0;i<3;i++){
    const p=placementPlan(q,b)!;
    assert.equal(p.moves.length,3-i);
    assert.deepEqual(p.retained,Array.from({length:i},(_,j)=>j));
    const m=p.moves[0],v=b.pieces[m.from];
    assert.equal(m.from,i);
    const prior=structuredClone(b);
    v.x=m.aim.x-v.w/2;v.y=m.aim.y-v.h/2;
    assert.ok(verifiedLayout(prior,b,p,1));
  }
  const done=placementPlan(q,b)!;
  assert.equal(first.steps,4);
  assert.equal(done.steps,0);
  assert.equal(done.submit,false);
  assert.deepEqual(done.retained,[0,1,2]);
  const wrong=board();wrong.pieces[0].x=235;wrong.pieces[0].y=38;
  assert.equal(placementPlan(split,wrong),null);
  const partial=board();partial.pieces[0].y=92;
  assert.equal(placementPlan(split,partial),null);
});
