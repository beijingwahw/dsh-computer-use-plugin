import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {parseGrid,gridProbes} from '../src/autonomy/browserGrid.ts';
import {solveFigure,validFigure,type FigureScene} from '../src/autonomy/browserFigure.ts';
import {planStroke,checkEffect,parseSpatial,validSpatial,measuredError,pointError,middle,
  type Diagram,type Mark,type Spatial,type XY} from '../src/autonomy/browserSpatial.ts';
import {dispatchStroke,strokeLog} from '../src/autonomy/browserStroke.ts';

function grid(width=5,height=5,xStep=1,yStep=-1):FigureScene{
  const s:FigureScene={width:500,height:350,box:{x:20,y:20,w:400,h:300},scale:1,bg:0xffffff,
    items:[],buttons:[],grid:{axes:[{x:20,y:150,w:400,h:0,rgb:0},{x:200,y:20,w:0,h:300,rgb:0}],labels:[]}};
  const add=(x:number,y:number,v:string|number)=>s.grid!.labels.push({x:x-4,y:y-5,w:8,h:10,value:String(v),rgb:0});
  add(405,159,'x');add(192,32,'y');add(190,160,0);
  for(let i=0;i<width;i++){
    const a=i-Math.floor(width/2),x=200+a*36;
    if(a)add(x,160,a*xStep);
    for(let j=0;j<height;j++){
      const b=j-Math.floor(height/2),y=150+b*33;
      if(!i&&b)add(190,y,b*yStep);
      s.items.unshift({kind:'circle',rgb:255,x:x-4,y:y-4,w:8,h:8,size:8});
    }
  }
  s.grid!.labels.reverse();
  return s;
}
test('literal grid syntax never becomes a pixel coordinate, expression, or button',()=>{
  const query={op:'grid' as const,x:-2,y:0};
  assert.deepEqual(parseBrowserGoal('Click on the grid coordinate (-2,0).')?.figure,query);
  assert.deepEqual(parseBrowserGoal('点击网格坐标（-2，0）。')?.figure,query);
  assert.equal(validFigure(query),true);
  for(const value of ['(1,2）','(00,1)','(-0,0)','(1,2) then submit','(0.1,0)','(1e2,2)','(123,4)','(1,\n2)'])
    assert.equal(parseGrid('Click the grid coordinate '+value),null);
  for(const v of [NaN,Infinity,-0,1.5,100])assert.equal(validFigure({...query,x:v}),false);
  assert.equal(validFigure({...query,pixel:true} as typeof query),false);
});
test('screen directions, basis spacing and enumeration order are independent',()=>{
  let count=0;
  for(const [width,height] of [[3,3],[5,5],[4,6],[7,6]]){
    for(const dx of [-3,2])for(const dy of [-2,4]){
      const s=grid(width,height,dx,dy);
      assert.equal(gridProbes(s).length,s.grid!.labels.length+2);
      for(let i=0;i<width;i++)for(let j=0;j<height;j++){
        const a=i-Math.floor(width/2),b=j-Math.floor(height/2);
        const q={op:'grid' as const,x:a*dx||0,y:b*dy||0};
        const target=solveFigure(q,s)!;
        assert.deepEqual(middle(s.items[target.index]),{x:200+a*36,y:150+b*33});
        assert.deepEqual(target.grid,{columns:width,rows:height,xStep:dx,yStep:dy});
        count++;
      }
      assert.equal(solveFigure({op:'grid',x:1,y:0},s),null);
    }
  }
  assert.equal(count,400);
});
test('one conflicting datum invalidates the fit, including away from the chosen point',()=>{
  for(const edit of [
    (s:FigureScene)=>s.items.pop(),(s:FigureScene)=>s.items[0]=s.items[1],
    (s:FigureScene)=>s.items[1].x+=1,(s:FigureScene)=>s.items[1].w+=2,
    (s:FigureScene)=>s.grid!.labels[1].value='0',(s:FigureScene)=>s.grid!.labels.pop(),
    (s:FigureScene)=>s.grid!.axes[1].x+=2,(s:FigureScene)=>s.grid!.axes[0].h=1,
    (s:FigureScene)=>s.grid!.labels[1].x=NaN,(s:FigureScene)=>s.grid!.labels[3].value='-0',
    (s:FigureScene)=>s.grid!.labels[2].value='20',(s:FigureScene)=>s.grid!.labels[1].y+=20,
    (s:FigureScene)=>s.buttons.push({name:'0',x:10,y:10,w:20,h:20})]){
    const s=grid();
    edit(s);
    assert.equal(solveFigure({op:'grid',x:0,y:0},s),null);
  }
});
const dot=(x:number,y:number,blue=false):Mark=>({x:x-4,y:y-4,w:8,h:8,kind:'circle',blue});
const edge=(a:XY,b:XY):Mark=>({kind:'line',blue:false,x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),
  w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y),ends:[a,b]});
const scene=(...marks:Mark[]):Diagram=>({width:440,height:360,box:{x:20,y:20,w:400,h:300},marks});
const v={x:200,y:150};
const right=scene(dot(200,150,true),dot(290,150),edge(v,{x:290,y:150}));
const strict:Spatial={op:'perpendicular',tolerance:.2};
test('precision constraints use the right dimension and survive goal parsing',()=>{
  assert.deepEqual(parseBrowserGoal('以蓝点为顶点补出直角，误差不超过0.2度，点击「核对」。')?.spatial,strict);
  assert.deepEqual(parseSpatial('Click the center of the circle within 0.29 px, then press Submit.')?.spatial,
    {op:'center',tolerance:.29});
  for(const t of ['0','0.005','1.5','NaN','-1','100'])
    assert.equal(parseSpatial('Click the center of the circle within '+t+' px, then press Submit.'),null);
  for(const s of ['点击圆心，误差不超过1度','过标记点画水平线，误差不超过0.5像素','作角平分线，误差不超过1像素'])
    assert.equal(parseSpatial(s+'，点击「核对」。'),null);
  for(const t of [0,NaN,Infinity,1.01,.001,undefined])assert.equal(validSpatial({...strict,tolerance:t} as Spatial),false);
  const half=scene(dot(80,80),dot(181,180));
  assert.equal(planStroke({op:'midpoint',tolerance:.49},half),null);
  assert.deepEqual(planStroke({op:'midpoint',tolerance:.5},half)?.aim,{x:130.5,y:130});
});

test('a correct marker cannot conceal an inaccurate rendered connector',()=>{
  const path=planStroke(strict,right)!;
  const p=path.aim;
  const data=[dot(p.x,p.y),edge(p,{x:v.x+1,y:v.y})];
  const result=measuredError(strict,right,data)!;
  assert.equal(result.marker,0);
  assert.ok(result.worst>.2);
  assert.equal(result.within,false);
  assert.equal(checkEffect(strict,right,path,{points:data}),null);
  assert.equal(checkEffect(strict,right,path,{points:[data[0],edge(v,p)]}),0);
  assert.equal(measuredError(strict,right,[data[0],{...data[1],ends:new Array(2) as [XY,XY]}]),null);
  const corner=scene(...right.marks,dot(200,220),edge(v,{x:200,y:220}));
  assert.equal(pointError({op:'bisector'},corner,{x:180,y:130}),null);
  assert.ok(pointError({op:'bisector'},corner,{x:240,y:190})!.value<1e-9);
});
test('lattice search is checked against an exhaustive two-sided oracle',()=>{
  for(let i=0;i<72;i++){
    const angle=i*Math.PI/36;
    const p={x:200+80*Math.cos(angle),y:150+80*Math.sin(angle)};
    const s=scene(dot(200,150,true),dot(p.x,p.y),edge(v,p));
    const plan=planStroke(strict,s)!;
    const loss=pointError(strict,s,plan.aim)!.value;
    const dx=-Math.sin(angle),dy=Math.cos(angle);
    const ray=(x:number,y:number)=>Math.min(x===0?Infinity:(x>0?220:-180)/x,y===0?Infinity:(y>0?170:-130)/y);
    const bound=Math.max(ray(dx,dy),ray(-dx,-dy))-7;
    let best=Infinity;
    for(let x=-174;x<=214;x++)for(let y=-124;y<=164;y++){
      const len2=x*x+y*y;
      if(len2<(bound*.55-.71)**2||len2>(ray(x*dx+y*dy>0?dx:-dx,x*dx+y*dy>0?dy:-dy)-7+.71)**2)continue;
      const angle=Math.abs(x*dy-y*dx)/Math.sqrt(len2);
      if(angle<best)best=angle;
    }
    // For axis aligned cases the analytic ray bound can contain -0.
    assert.ok(loss<1e-7||Math.sin(loss*Math.PI/180)<=best+1e-10,String(i));
  }
});
test('post-click precision failure retains a measured receipt and never resends',async()=>{
  const path=planStroke(strict,right)!,log=strokeLog(),events:string[]=[];
  const p=path.aim;
  const ok=await dispatchStroke(strict,right,path,{
    async request(_,args){events.push(String(args?.type));return {}},beforeSend(){},
    async stage(k){return k==='finish'?{points:[dot(p.x,p.y),edge(p,{x:v.x+1,y:v.y})]}:true},
    live:()=>true,check:async()=>true
  },log);
  assert.equal(ok,false);
  assert.equal(log.events,true);
  assert.equal(log.geometry,false);
  assert.equal(log.relation?.within,false);
  assert.deepEqual(events,['mousePressed','mouseReleased']);
});
