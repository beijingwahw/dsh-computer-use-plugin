import assert from 'node:assert/strict';
import test from 'node:test';
import {middle,planStroke,measuredError,type Mark,type Diagram,type XY,type Spatial} from '../src/autonomy/browserSpatial.ts';
import {searchPoint} from '../src/autonomy/browserPointSearch.ts';

const dot=(x:number,y:number,r=4,blue=false):Mark=>({kind:'circle',blue,x:x-r,y:y-r,w:2*r,h:2*r});
const edge=(a:XY,b:XY):Mark=>({kind:'line',ends:[a,b],blue:false,x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),
  w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)});
const board=(...marks:Mark[]):Diagram=>({width:500,height:320,box:{x:20,y:35,w:360,h:220},marks});
const center:Spatial={op:'center'},scene=board(dot(140,130,38)),plan=planStroke(center,scene)!;
const solve=(x:number,y:number,q:Spatial=center)=>searchPoint(q,scene,plan,[dot(140+x,130+y)])!;

test('integer offsets keep the existing inverse and exact marks need no correction',()=>{
  let n=0;
  for(let x=-3;x<=3;x++)for(let y=-3;y<=3;y++){
    if(x*x+y*y>9)continue;
    const {choice,report}=solve(x,y);
    assert.equal(report.tested,0);
    assert.equal(report.reference.worst,0);
    if(!x&&!y){assert.equal(choice,null);continue}
    n++;
    assert.equal(report.decision,'translation');
    assert.ok(choice&&choice.matches([dot(140,130)]));
    assert.deepEqual(choice.path.points,[{x:140-x,y:130-y}]);
  }
  assert.equal(n,28);
});

test('fractional measurements agree with exhaustive Euclidean search over a fixed disk',()=>{
  let found=0;
  for(let i=-18;i<=18;i++)for(let j=-18;j<=18;j++){
    const x=i/8,y=j/8;
    if(Number.isInteger(x)&&Number.isInteger(y))continue;
    const result=solve(x,y);
    let min=Infinity;
    for(let a=-4;a<=4;a++)for(let b=-4;b<=4;b++){
      if(!a&&!b||Math.hypot(a,b)>3)continue;
      const loss=Math.hypot(x+a,y+b);
      if(loss<=.9)min=Math.min(loss,min);
    }
    if(result.report.decision==='translation')continue;
    assert.equal(result.report.tested,28);
    if(Math.hypot(x,y)-min<.05){
      assert.equal(result.choice,null);
      continue;
    }
    found++;
    assert.ok(result.choice);
    assert.equal(result.choice.predicted.worst,Math.ceil(min*1e6)/1e6);
    const d=result.choice.delta;
    assert.ok(result.choice.matches([dot(140+x+d.x,130+y+d.y)]));
    assert.ok(Math.hypot(d.x,d.y)<=3);
  }
  assert.ok(found>950);
});

test('explicit limits trump the gain threshold. Stop once the drawing already meets them',()=>{
  assert.equal(solve(.51,0).choice,null);
  assert.equal(solve(.51,0,{op:'center',tolerance:.5}).choice?.predicted.within,true);
  assert.equal(solve(.51,0,{op:'center',tolerance:.4}).choice,null);
  assert.equal(solve(1,0,{op:'center',tolerance:1}).choice,null);
  assert.equal(solve(.5,.5).choice,null);
  assert.equal(solve(.49,.49).choice,null);
  const c=solve(1.75,-.875,{op:'center',tolerance:.3}).choice!;
  assert.deepEqual(c.delta,{x:-2,y:1});
  assert.ok(c.matches([dot(139.75,130.125)]));
  assert.ok(!c.matches([dot(139.69,130.125)]));
});

test('reject drift, extra marks, identity changes and unreachable candidates',()=>{
  const choice=solve(1.75,-.875).choice!;
  for(const observed of [[dot(139.95,130.125)],[dot(139.75,130.125,4,true)],[dot(139.75,130.125,6)],
    [dot(139.75,130.125),dot(140,130)],[dot(140+1.75,130-.875)],[]])assert.ok(!choice.matches(observed));
  assert.equal(searchPoint(center,scene,plan,[dot(NaN,130)]),undefined);
  assert.equal(searchPoint(center,scene,plan,[dot(144,130)]),undefined);
  assert.equal(searchPoint(center,scene,plan,[dot(140,130),dot(140,130)]),undefined);
  assert.equal(searchPoint({op:'ring'},scene,plan,[dot(140,130)]),undefined);
  const left=board(dot(32,120,12));
  const p={...plan,points:[{x:24,y:120}],aim:{x:24,y:120}};
  assert.equal(searchPoint(center,left,p,[dot(25.75,120)])?.choice,null);
});

test('minimize the larger of line and marker errors, including a reversed segment',()=>{
  const v=dot(73,62,3.5,true),a=dot(63,104,3.5),t={x:72.5,y:61.5};
  const s=board(a,v,edge(middle(a),middle(v)));
  const q:Spatial={op:'perpendicular'};
  const p={...plan,points:[{x:136,y:77}],aim:{x:136,y:77},vertex:middle(v)};
  const observed=[dot(138,79,3),edge(t,{x:138,y:79})];
  const {choice,report}=searchPoint(q,s,p,observed)!;
  assert.equal(report.decision,'search');
  assert.equal(report.reference.marker,0);
  assert.equal(report.reference.segment,report.reference.worst);
  assert.ok(choice&&choice.predicted.worst<report.reference.worst);
  assert.deepEqual(choice.delta,{x:-1,y:-2});
  const final=dot(137,77,3);
  assert.ok(choice.matches([final,edge(middle(final),t)]));
  assert.ok(!choice.matches([final,edge(middle(final),middle(v))]));
  assert.ok(!choice.matches([final,edge(middle(final),{x:t.x+.3,y:t.y})]));
  assert.equal(searchPoint({...q,tolerance:.1},s,p,observed)?.choice,null);
  assert.equal(searchPoint({...q,tolerance:.25},s,p,observed)?.choice?.predicted.within,true);
  const warm=[dot(136,77,3),edge(t,p.aim)];
  const already={...p,points:[{x:134,y:75}]};
  const again=searchPoint(q,s,already,warm,true)!;
  assert.deepEqual(again.report.reference,measuredError(q,s,warm));
  assert.ok(again.choice?.matches([final,edge(t,middle(final))]));
});

test('point and both midpoint attachments must move together',()=>{
  const a=dot(80,120),b=dot(160,120),q:Spatial={op:'midpoint'};
  const s=board(a,b),p=planStroke(q,s)!;
  const result=(m:Mark)=>[m,edge(middle(a),middle(m)),edge(middle(m),middle(b))];
  const prev=result(dot(121.625,119.25)),actual=result(dot(119.625,120.25));
  const {choice}=searchPoint(q,s,p,prev)!;
  assert.ok(choice&&choice.matches(actual));
  assert.ok(!choice.matches([actual[0],actual[1],prev[2]]));
  assert.ok(!choice.matches([actual[0],actual[2],actual[1]]));
  assert.equal(searchPoint(q,s,p,[prev[0],prev[1],prev[1]]),undefined);
});
