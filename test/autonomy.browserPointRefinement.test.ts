import assert from 'node:assert/strict';
import test from 'node:test';
import {checkEffect,middle,planStroke,type Diagram,type Mark,type Spatial,type XY} from '../src/autonomy/browserSpatial.ts';
import {pointAdjustment} from '../src/autonomy/browserPointRefinement.ts';
import {dispatchStroke,strokeLog} from '../src/autonomy/browserStroke.ts';

const circle=(x:number,y:number,r=4,blue=false):Mark=>({x:x-r,y:y-r,w:2*r,h:2*r,blue,kind:'circle'});
const board=(...marks:Mark[]):Diagram=>({width:500,height:320,box:{x:20,y:35,w:360,h:220},marks});
const connect=(a:XY,b:XY):Mark=>({kind:'line',blue:false,ends:[a,b],x:Math.min(a.x,b.x),
  y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)});
const center:Spatial={op:'center',tolerance:.1};
const scene=board(circle(140,130,38)),path=planStroke(center,scene)!;

test('all bounded lattice translations invert once, including both signs and zero',()=>{
  let found=0;
  for(let x=-4;x<=4;x++)for(let y=-4;y<=4;y++){
    const shift=pointAdjustment(center,scene,path,[circle(140+x,130+y)]);
    const norm=Math.hypot(x,y);
    if(norm===0||norm>3){assert.equal(shift,null);continue;}
    found++;
    assert.ok(shift);
    assert.deepEqual(shift.path.points,[{x:140-x,y:130-y}]);
    assert.equal(shift.predicted.worst,0);
    assert.ok(shift.matches([circle(140,130)]));
    assert.ok(!shift.matches([circle(140+x,130+y)]));
    assert.ok(!shift.matches([circle(140,130),circle(140+x,130+y)]));
    assert.ok(!shift.matches([circle(140,130,6)]));
    assert.ok(!shift.matches([circle(140,130,4,true)]));
    assert.ok(!shift.matches([circle(140.11,130)]));
  }
  assert.equal(found,28);
  assert.deepEqual(path.points,[{x:140,y:130}]);
});

test('rejects subpixel ambiguity, overreach and midpoint ties on the input lattice',()=>{
  for(const x of [.5,1.16,3.2,NaN,Infinity])assert.equal(pointAdjustment(center,scene,path,[circle(140+x,130)]),null);
  const s=board(circle(60,100),circle(161,100)),q:Spatial={op:'midpoint'},p=planStroke(q,s)!;
  assert.equal(pointAdjustment(q,s,p,[circle(110,100)]),null);
  const left=board(circle(24,120)),blocked={...path,points:[{x:24,y:120}],aim:{x:24,y:120}};
  assert.equal(pointAdjustment(center,left,blocked,[circle(26,120)]),null);
  assert.equal(pointAdjustment({op:'ring'},scene,path,[circle(142,130)]),null);
  assert.equal(pointAdjustment(center,scene,{...path,points:[...path.points,...path.points]},[circle(142,130)]),null);
});

test('a line that misses the vertex can defeat a perfectly centered angular marker',()=>{
  const a=circle(65,120),v=circle(140,120,4,true),start=middle(v);
  const s=board(a,v,connect(middle(a),start)),q:Spatial={op:'perpendicular',tolerance:.1};
  const p=planStroke(q,s)!,at=p.points[0],first=circle(at.x+2,at.y),final=circle(at.x,at.y);
  const observed=[first,connect(middle(first),start)];
  const choice=pointAdjustment(q,s,p,observed);
  assert.ok(choice);
  assert.ok(choice.matches([final,connect(start,at)]));
  const off={x:start.x+.8,y:start.y};
  assert.ok(!choice.matches([final,connect(off,at)]));
  assert.equal(pointAdjustment(q,s,p,[first,connect(middle(first),off)]),null);
  assert.equal(checkEffect(q,s,p,{points:observed}),null);
});

test('a failed press check issues only cleanup and cannot sample an effect',async()=>{
  const sent:unknown[]=[],stages:string[]=[];
  const log=strokeLog();
  const ok=await dispatchStroke(center,scene,path,{
    request:async(_method,args)=>{sent.push([args?.type,args?.x,args?.y]);return {};},
    stage:async(name)=>{stages.push(name);return true;},beforeSend(){},live:()=>true,
    check:async()=>true,refinement:true,recheckPress:async()=>false,
    readPlacement:()=>{assert.fail('no evidence may be accepted');}
  },log);
  assert.equal(ok,false);
  assert.deepEqual(sent,[['mousePressed',140,130],['mouseReleased',-8,-8]]);
  assert.deepEqual(stages,['refine','close']);
  assert.equal(log.release,'cleanup');
  assert.equal(log.geometry,false);
});
