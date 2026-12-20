import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { getSharp } from '../src/_legacyDeps.ts';
import { countWitness } from '../src/autonomy/browserCountPixels.ts';
import { derive,validCalculation,type Calculation } from '../src/autonomy/browserDerive.ts';
import { derivedSource } from '../src/autonomy/browserDeriveWorld.ts';
import { parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { bindTransfer } from '../src/autonomy/browserTransfer.ts';
import { projectTransfer } from '../src/autonomy/stateDelta.ts';

const program={from:'shapes',op:'count',shape:'square'} as const;
const transfer={source:'derived',target:'Total',program} as const;
const goal='Count the squares and enter the total into "Total" and press "Check".';
test('an explicit count, destination and terminal action are required',()=>{
  new Script(derivedSource);
  assert.deepEqual(parseBrowserGoal(goal),{role:'button',label:'Check',transfer});
  assert.deepEqual(parseBrowserGoal('数出方块的总数并填入「Total」，点击「Check」。')?.transfer,transfer);
  assert.deepEqual(parseBrowserGoal('数出圆点总数并填入「Total」，点击「Check」。')?.transfer,
    {...transfer,program:{...program,shape:'circle'}});
  assert.deepEqual(parseBrowserGoal('Type the total number of blocks into the textbox and press Submit.')?.transfer,
    {...transfer,target:''});
  for(const s of [goal.replace('squares','squares except one'),goal.replace('squares','red circles'),
    goal.split(' and press')[0],goal+' again',goal.replace('Total','Password'),goal.replace('Check','Delete')])
    assert.ok(!parseBrowserGoal(s)?.transfer);
  for(const diff of [{op:'mean'},{shape:'rectangle'},{query:'.foo'}])
    assert.equal(validCalculation({...program,...diff} as Calculation),false);
});

test('count only bounded groups and retain their individual identity in independent state',()=>{
  assert.equal(derive(program,['10','10','10','10']),'40');
  for(const invalid of [[],['0'],['01'],['1','-1'],['2.0'],['41'],['20','21'],Array(5).fill('1'),Array(2)])
    assert.equal(derive(program,invalid),null);
  const operands=['2','4'],raw={name:'Total',ax:'Total',key:'shapes',value:'6'};
  const bound=bindTransfer(transfer,[raw],operands);
  operands.reverse();
  assert.deepEqual(bound.operands,['2','4']);
  assert.throws(()=>bindTransfer(transfer,[{...raw,value:'5'}],operands));
  const obs={key:'shapes',field:'Total',value:'6',write:true,calculation:{program,operands:bound.operands!}};
  const plan={copies:[{key:'shapes',field:'Total',from:'/counts',to:'/total'}],
    commit:[{pointer:'/saved',before:false,after:true}],timing:'submit'};
  const check=(counts:unknown)=>projectTransfer(JSON.stringify({counts,total:'',saved:false}),plan,[obs]);
  assert.equal(check(['2','4']).length,2);
  for(const wrong of ['6',['3','3'],[2,4],operands,['6']])assert.throws(()=>check(wrong));
});

const ink='rgb(32, 64, 192)';
const mark=(x:number)=>({box:[x,10,12,12],color:ink,edge:ink,border:0});
const meta={width:80,height:40,dpr:1,regions:[[6,6,64,20],[10,10,12,12],[50,10,12,12]],
  marks:[mark(10),{box:[29,9,14,14],color:'rgb(0, 0, 0)'},mark(50)]};
const points=[[16,16],[36,16],[56,16]];
const witness=(raw:unknown=meta,xy:unknown=points)=>countWitness('square',['1','1'],raw,xy);
test('validate all source points, appearance, order and region bounds before requesting pixels',()=>{
  assert.deepEqual(witness().captions,[undefined,'+',undefined]);
  for(const diff of [{width:1},{height:NaN},{dpr:.9},{dpr:5},{marks:[mark(10)]},{marks:Array(3)},
    {marks:[mark(10),meta.marks[1],mark(40)]},{regions:[]},{regions:[[1,2,3,4]]},{regions:[[],[],[]]}])
    assert.throws(()=>witness({...meta,...diff}));
  for(const diff of [{color:'red'},{border:4},{box:[10,10,12,10]},{edge:'rgba(1,1,1,0)'}])
    assert.throws(()=>witness({...meta,marks:[{...mark(10),...diff},...meta.marks.slice(1)]}));
  for(const p of [[],[...points,[1,2]],[[16,16],[37,16],[56,16]]])assert.throws(()=>witness(meta,p));
});

async function capture(mode='ok'){
  const buf=Buffer.alloc(80*40*3,255);
  for(let y=10;y<22;y++)for(let x=10;x<62;x++){
    const a=(x-16+.5),b=(y-16+.5);
    if(x<22 && (mode!=='circle'||Math.hypot(a,b)<6) || x>=50 && mode!=='missing')
      buf.set([32,64,192],(80*y+x)*3);
    if(x>=30&&x<42&&(y===15||y===16||mode!=='minus'&&(x===35||x===36)))buf.fill(0,(80*y+x)*3,(80*y+x+1)*3);
  }
  if(mode==='extra')buf.set([32,64,192],(80*12+68)*3);
  if(mode==='overlay')buf.set([0,0,0],(80*13+12)*3);
  if(mode==='drift')buf.set([33,64,192],(80*14+12)*3);
  const sharp=await getSharp();
  const data=(await sharp(buf,{raw:{width:80,height:40,channels:3}}).png().toBuffer()).toString('base64');
  return async(method:string,params:Record<string,unknown>)=>{
    assert.equal(method,'Page.captureScreenshot');
    assert.equal(params.clip,undefined);
    return {data};
  };
}
test('full board segmentation finds omissions, unexpected marks, changed ink and operator substitutions',async()=>{
  const w=witness();
  const good=await capture();
  await w.verify(good);
  await w.verify(good);
  const drift=await capture('drift');
  await witness().verify(drift);
  await assert.rejects(w.verify(drift));
  for(const mode of ['overlay','extra','circle','minus','missing'])
    await assert.rejects(witness().verify(await capture(mode)));
  await assert.rejects(witness({...meta,width:90}).verify(good));
  await assert.rejects(witness().verify(async()=>({})));
});
