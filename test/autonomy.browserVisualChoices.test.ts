import test from 'node:test';
import assert from 'node:assert/strict';
import {visualChoices,type VisualQuery} from '../src/autonomy/browserVisualChoices.ts';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {prepareFigure} from '../src/autonomy/browserFigureDriver.ts';
import {getSharp} from '../src/_legacyDeps.ts';
import {solveFigure,validFigure,type FigureScene} from '../src/autonomy/browserFigure.ts';
import {visualChoicesWorld} from '../src/autonomy/browserVisualChoicesWorld.ts';
import {pinPressPath} from '../src/autonomy/browserPressPath.ts';

const q:VisualQuery={op:'mark',rule:'parity',button:'submit'};
const red:VisualQuery={...q,rule:'red'};
const rect=(x:number,y:number,w=20,h=18)=>({x,y,w,h});
const glyph=(x:number,y:number)=>({...rect(x,y,12,10),rgb:0});
const initial=(v=[-3,-3,0],flip=0):FigureScene=>{
  const keys=v.flatMap((_,i)=>flip&(1<<i)?['Even','Odd']:['Odd','Even']);
  const items=keys.map((_,i)=>({...rect(5+i%2*60,5+Math.floor(i/2)*25),kind:'rectangle' as const,rgb:0xffffff,size:360}));
  return {width:180,height:160,scale:1,bg:0xffffff,box:rect(0,0,160,140),items,
    buttons:[{...rect(15,110,60),name:'Submit'}],board:{keys,marks:items.map(()=>null),
      rows:v.map((value,i)=>({...glyph(32,7+i*25),value})),ink:items.map(a=>glyph(a.x+4,a.y+4)),terminal:glyph(24,112)}};
};
const mark=(s:FigureScene,i:number,c=0x4088ef)=>{
  s.board!.marks[i]=c;
  if(s.board!.ink.length)s.board!.ink[i].rgb=c;
};
const swatches=(colors=[0xec2222,0x449944,0x6666cc,0xffaaaa])=>{
  const s=initial();
  s.items=colors.map((rgb,i)=>({...rect(4+i*26,5),kind:'swatch',rgb,size:360}));
  Object.assign(s.board!,{rows:[],keys:[],ink:[],marks:colors.map(()=>null)});
  return s;
};
test('visual choice requires a complete bilingual goal and explicit terminal',()=>{
  assert.deepEqual(parseBrowserGoal('Mark the numbers below as odd or even and press submit when done.')?.figure,q);
  assert.deepEqual(parseBrowserGoal('逐行标记数字的奇偶性，然后点击核对。')?.figure,{...q,button:'核对'});
  assert.deepEqual(parseBrowserGoal('Select all the shades of red and press Submit.')?.figure,red);
  assert.deepEqual(parseBrowserGoal('选择所有蓝色色块然后点击提交')?.figure,{...red,rule:'blue',button:'提交'});
  for(const goal of ['Select all shades of blue','Mark each number as odd or even','Select all red swatches then click Delete',
    'Select all shades of green then click Submit twice','Select all grey swatches then click Submit'])
    assert.notEqual(parseBrowserGoal(goal)?.figure?.op,'mark');
  assert.equal(validFigure({...q,extra:true} as any),false);
  assert.equal(validFigure({...q,rule:'all'} as any),false);
  assert.equal(solveFigure(q,initial()),null);
  assert.doesNotMatch(visualChoicesWorld,/data-color|\.selected|WOB_|reward|\.dataset|querySelector\(['"]#/i);
});
test('a discarded board decision is distinct from an authorized click and cannot be renewed twice',async()=>{
  const goal='Select all red swatches then click Submit.';
  const board=swatches(),sharp=await getSharp();
  const paint=Buffer.alloc(board.width*board.height*3,255);
  for(const b of [...board.items,board.board!.terminal]){
    for(let y=b.y;y<b.y+b.h;y++)for(let x=b.x;x<b.x+b.w;x++)
      paint.writeUIntBE(b.rgb,3*(y*board.width+x),3);
  }
  const data=(await sharp(paint,{raw:{width:board.width,height:board.height,channels:3}}).png().toBuffer()).toString('base64');
  let inputs=0;
  const action=await prepareFigure(red,{
    live:()=>true,checkPage:async()=>{},release:async()=>{},capture:async()=>Buffer.alloc(0),
    stage:async op=>op==='initial'?board:true,bind:async()=>async()=>true,
    request:async op=>{if(op.startsWith('Input.'))inputs++;return {data};},
  });
  const session=createBrowserGoal(goal,parseBrowserGoal(goal)!,action,performance.now()+3000,undefined,4);
  const ctx={spec:{goal,successCriteria:[session.criterion]},history:[],
    snapshot:{width:180,height:160,popups:[]}} as unknown as Parameters<typeof session.decide>[0];
  const rule=session.constitution({check:()=>({allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'test'})});
  const check=(a:typeof first)=>rule.check(a,{goalText:goal,stepsTaken:0,consecutiveNoEffect:0}).allowed;
  const first=(await session.decide(ctx)).action;
  assert.equal(check(first),true);
  session.discardUnsentOffer(1);
  assert.equal(session.observation,undefined);
  session.discardUnsentOffer(0);
  const next=(await session.decide(ctx)).action;
  assert.equal(check(first),false);
  assert.equal(session.validBoundAction(first),false);
  assert.equal(check(next),true);
  assert.equal(next.payload?.browserObservation,1);
  assert.equal(check({...next,payload:{...next.payload,browserObservation:2}}),false);
  session.discardUnsentOffer(0);
  assert.equal((await session.decide(ctx)).action.kind,'escalate');
  assert.equal(session.report().visual_choices?.discarded_offers,1);
  assert.equal(inputs,0);
});

test('pinned board references still require a fresh listener check on every path',async()=>{
  const nodes=Array.from({length:20},(_,i)=>({id:i+1,objectId:'p'+(i+1)}));
  const calls=new Map<string,number>();
  let dirty=0;
  const port={
    async depth(){return nodes.length;},
    async node(i:number){return nodes[i];},
    async window(){return 'w';},
    async listeners(objectId:string){
      calls.set(objectId,(calls.get(objectId)??0)+1);
      return objectId==='p'+dirty?[{type:'click',backendNodeId:dirty,handler:{objectId:'x'},
        useCapture:false,once:false,passive:false}]:[];
    },
    async same(a:string,b:string){return a===b;},
  };
  await assert.rejects(pinPressPath(port));
  await assert.rejects(pinPressPath(port,21));
  const check=await pinPressPath(port,16);
  assert.ok(await check());
  dirty=16;
  assert.equal(await check(),false);
  assert.equal(calls.size,21);
  assert.deepEqual([...new Set(calls.values())],[3]);
});

test('signed, repeated and zero values with independent column permutations',()=>{
  for(let bits=0;bits<8;bits++)for(let flip=0;flip<8;flip++){
    const s=initial([0,1,2].map(i=>bits&(1<<i)?-3:0),flip);
    const p=visualChoices(q,s)!;
    for(let i=0;i<3;i++){
      const j=i*2+(((bits^flip)&(1<<i))?0:1);
      assert.deepEqual(p.next(s),{index:j,count:3,stage:'select',step:i});
      mark(s,j);
    }
    assert.deepEqual(p.next(s),{index:6,count:3,stage:'submit',step:3});
    assert.equal(p.next(s),null);
  }
});
test('every non-prefix subset is rejected, including reverted and accidentally marked siblings',()=>{
  for(let rev=0;rev<=3;rev++)for(let mask=0;mask<64;mask++){
    const s=initial(),p=visualChoices(q,s)!,expected=[0,2,5].slice(0,rev);
    for(const j of expected){assert.ok(p.next(s));mark(s,j);}
    const changed=initial();
    for(let i=0;i<6;i++)if(mask&(1<<i))mark(changed,i);
    assert.equal(!!p.next(changed),mask===expected.reduce((k,j)=>k+(1<<j),0));
  }
});
test('fail closed on malformed, preselected or ambiguous rows',()=>{
  for(const f of [(s:FigureScene)=>mark(s,0),s=>s.board!.rows[1].value=2.5,s=>s.board!.keys[0]='Even',
    s=>s.board!.keys[1]='偶数',s=>s.board!.rows[1].x=5,s=>s.buttons[0].name='Check',s=>s.items[4].x=90,
    s=>s.board!.keys.pop(),s=>s.board!.ink[1].rgb=2] as ((s:FigureScene)=>unknown)[]){
    const s=initial();f(s);assert.equal(visualChoices(q,s),null);
  }
});
test('preserve previously observed selection geometry and reject stale evidence',()=>{
  for(const f of [(s:FigureScene)=>s.items[0].h--,s=>s.board!.rows[2].value=2,s=>s.board!.keys.reverse(),
    s=>mark(s,2,0x77bbff),s=>s.board!.ink[1].x++,s=>s.buttons[0].x++] as ((s:FigureScene)=>unknown)[]){
    const s=initial(),p=visualChoices(q,s)!;
    p.next(s);mark(s,0);s.items[0].h--;s.board!.ink[0].y--;
    assert.equal(p.next(s)?.index,2);mark(s,2);f(s);assert.equal(p.next(s),null);
  }
});
test('derive a complete primary hue set with a reject option for ambiguous negatives',()=>{
  for(const v of [0x888888,0xff6600,0x999990,0xffff00,0xc7e0ca,0x7474ab])
    assert.equal(visualChoices(red,swatches([0x004400,v])),null);
  const s=swatches(),p=visualChoices(red,s)!;
  assert.equal(p.next(s)?.index,0);mark(s,0,0);
  assert.equal(p.next(s)?.index,3);mark(s,3,0);
  assert.equal(p.next(s)?.stage,'submit');
  for(let mask=0;mask<16;mask++){
    const t=swatches(),plan=visualChoices(red,t)!;
    plan.next(t);mark(t,0,0);plan.next(t);
    const final=swatches();
    for(let j=0;j<4;j++)if(mask&(1<<j))mark(final,j,0);
    assert.equal(!!plan.next(final),mask===9);
  }
});
