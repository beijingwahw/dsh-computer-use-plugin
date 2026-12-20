import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { parseBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { pageSource } from '../src/autonomy/browserPagesWorld.ts';
import { nextPage, parsePages, validPages, type PageObservation, type PageQuery } from '../src/autonomy/browserPages.ts';
import { preparePages } from '../src/autonomy/browserPagesDriver.ts';

const rank=(rank:number):PageQuery=>({mode:'rank',term:'Tree',button:'Search',rank});
const dir:PageQuery={mode:'directory',name:'Lin',field:'Details'};
const highest:PageQuery={mode:'extreme',order:'max',column:'Views',action:'Open'};
const named:PageQuery={mode:'named',term:'Tree',button:'Search',name:'Birch'};
const page=(number:number,match=-1,next=false,rows=2):PageObservation=>({
  number,token:number,match,rows,next,prev:number>1,
});

test('bounded bilingual paged goals have one unambiguous meaning',()=>{
  new Script('('+pageSource+')');
  for(const [goal,query] of [
    ['Search for "Tree" and click result 4.',rank(4)],
    ['搜索「树」，点击第9条结果。',{...rank(9),button:'搜索',term:'树'}],
    ['Search for "Tree" and click the result "Birch".',named],
    ['搜索「树」，点击结果「白桦」。',{...named,term:'树',name:'白桦',button:'搜索'}],
    ['在目录中查找「Lin」，点击「Details」。',dir],
    ['Find Lin in the contact book and click on their phone number.',{...dir,field:'Phone'}],
    ['Find Lin in the contact book and click on their email.',{...dir,field:'email'}],
    ['Across all pages, click "Open" in the row with the highest "Views".',highest],
    ['跨页查找「Views」最小的行，点击「Open」。',{...highest,order:'min'}],
  ] as const)assert.deepEqual(parseBrowserGoal(goal)?.pages,query);
  for(const suffix of ['1st','2nd','3rd','4th','11th','12th','13th','23rd','96th']){
    const goal='Use the textbox to enter "Tree" and press "Search", then find and click the '+suffix+' search result.';
    assert.deepEqual(parsePages(goal)?.pages,rank(parseInt(suffix)));
    assert.equal(parsePages(goal.replace(suffix,parseInt(suffix)+'stt')),null);
    if(suffix!=='1st')assert.equal(parsePages(goal.replace(suffix,parseInt(suffix)+'st')),null);
  }
  for(const goal of ['Search for "Tree" and click result 97','Search for "password" and click result 3.',
    'Search for "Tree" and click result 2. Delete','Find "A" in the directory and click "Delete".',
    'Search for "x\n" and click result 2.','搜索「密码」，点击第1条结果。'])assert.equal(parsePages(goal),null);
  for(const p of [null,[],rank(0),rank(1.2),{...named,extra:''},{...highest,order:'any'}])
    assert.equal(validPages(p as PageQuery),false);
});

test('all variable page lengths agree with a flattened ordinal reference',()=>{
  for(const a of [1,2,5,12])for(const b of [1,4,12])for(const c of [1,7,12]){
    const pages=[page(1,-1,true,a),page(2,-1,true,b),page(3,-1,false,c)];
    const flat=pages.flatMap(p=>Array.from({length:p.rows},(_,slot)=>[p.number,slot]));
    for(const [i,[n,slot]] of flat.entries()){
      const query=rank(i+1);
      for(let j=1;j<n;j++)assert.equal(nextPage(query,pages.slice(0,j))?.kind,'forward');
      assert.deepEqual(nextPage(query,pages.slice(0,n)),{kind:'open',slot,page:n,remaining:1});
    }
    assert.equal(nextPage(rank(flat.length+1),pages),null);
  }
});

test('exhaustive uniqueness, bounded backtracking, numeric jump and return identity',()=>{
  const a=page(1,1,true),b=page(2,-1,true),c=page(3);
  assert.equal(nextPage(dir,[a])?.kind,'forward');
  assert.equal(nextPage(dir,[a,b,c])?.page,2);
  assert.equal(nextPage(dir,[a,b,c,b,a])?.slot,1);
  const jump={...c,pages:[1,2,3]};
  assert.equal(nextPage(dir,[a,b,jump])?.page,1);
  assert.equal(nextPage(dir,[a,b,jump,a])?.kind,'open');
  for(const history of [[],[b],[a,a],[a,c],[a,page(2,0)],[a,b,c,a],[a,b,jump,{...a,token:4}],
    [a,b,c,{...b,rows:1}],[a,{...b,token:1}],[page(1)],[page(1,2)],[page(1,1),b],
    [a,b,{...c,pages:[1,3]}],[{...a,pages:[2]}],[{...a,pages:[0,1]}],
    Array.from({length:8},(_,i)=>page(i+1,-1,true)),Array(16).fill(a)])assert.equal(nextPage(dir,history),null);
  assert.equal(nextPage(rank(1),[a]),null);
  assert.equal(nextPage(rank(96),[page(1,-1,true,1)]),null);
});

test('exact extrema agree with exhaustive unique optimum, including superseded local ties',()=>{
  const big=999999999999999999998n;
  for(const order of ['min','max'] as const)for(let mask=0;mask<729;mask++){
    let m=mask;
    const values=Array.from({length:6},()=>{const v=big+BigInt(m%3);m=Math.floor(m/3);return v;});
    const compare=(a:bigint,b:bigint)=>(order==='min'?a<b:a>b)?a:b;
    const best=values.reduce(compare);
    const rows=[0,2,4].map(i=>{
      const pair=values.slice(i,i+2),value=pair.reduce(compare);
      return {...page(i/2+1,pair.indexOf(value),i<4),score:String(value),tied:pair[0]===pair[1]};
    });
    const history=rows.slice();
    const query={...highest,order};
    let move=nextPage(query,history);
    if(values.filter(v=>v===best).length!==1){
      assert.equal(move,null);continue;
    }
    while(move?.kind==='back' && history.length<=5){
      history.push(rows[move.page-1]);
      move=nextPage(query,history);
    }
    assert.equal(move?.kind,'open');
    assert.equal((move!.page-1)*2+move!.slot,values.indexOf(best));
  }
  for(const score of ['01','1e2','-0','1.2',undefined])assert.equal(nextPage(highest,[{...page(1,1),score,tied:false}]),null);
});

const check=(name:string,role='button')=>({role,name,proof:{x:.1,y:.1,w:.2,h:.2,point:{x:20,y:20,width:100,height:100}}});
const sample=(observation:PageObservation)=>({stage:'read',observation});
const result=(index:number,...checks:unknown[])=>({checks,index,nav:false});
const search=(i:number)=>result(i,check('','textbox'),check('Search'));
const contact=(name:string)=>[check(name,'heading'),check('Details:','StaticText'),check('Open')];
const directory=result(2,...contact('Lin'),...contact('Lee'),check('1'));
const first=sample(page(1,0));
function fixture(query:PageQuery=dir,stream:unknown[]=[first,directory]){
  const state={stable:true,verify:true,throw:false,outcome:'observed',sent:0};
  const prepare=()=>preparePages({
    query,until:Date.now()+5000,timeoutMs:1200,
    value:async(fn)=>{
      if(fn.includes('aligned')){if(state.throw)throw Error('closed');return state.stable;}
      if(fn.includes('dispatch')){
        if(state.outcome==='throw')throw Error('closed');
        return state.outcome;
      }
      return stream.shift();
    },
    checkPage:async()=>{},capture:async()=>Buffer.alloc(0),release:async()=>{},
    register:()=>{},bind:async()=>async()=>state.verify,
  });
  return {prepare,state,send:()=>{state.sent++;}};
}

test('isolated page observations cannot choose a different accessible row or column',async()=>{
  for(const offer of [null,{},result(0),result(0,check('Open')),result(5,...directory.checks),
    result(2,...contact('Lee'),...contact('Lin'),check('1')),
    result(2,...contact('Lin'),...contact('Lin'),check('1')),
    result(2,...contact('Lin'),...contact('Lee'),check('2')),
    result(2,...contact('Lin'),...contact('Lee'),check('1','heading')),
    result(2,check('Lin','heading'),check('Phone','StaticText'),check('Open'),...contact('Lee'),check('1')),
    result(2,...contact('Lin').slice(0,2),check('Delete'),...contact('Lee'),check('1')),
    result(2,check('Lin','heading'),check('Details:','StaticText'),check('Open','textbox'),...contact('Lee'),check('1')),
    result(2,check('a\n'),check('B'),check('C')),
    result(0,{...check('Open'),proof:{x:-1}})])await assert.rejects(fixture(dir,[first,offer]).prepare());
  for(const data of [[null],[sample(page(1))],[first,{...directory,nav:true}],[{stage:'edited'}]])
    await assert.rejects(fixture(dir,data).prepare());
  const extreme=sample({...page(1,1),score:'-1',tied:false});
  for(const [title,v] of [['Views','-0.000001'],['Views','-0.000002'],['Views','-3'],['Other','-0.000001'],['Views','NaN']]){
    const offer=result(4,check(title,'StaticText'),check('-3','StaticText'),check(v,'StaticText'),check('Open'),check('Open'),check('1'));
    const ready:ReturnType<typeof preparePages>=fixture(highest,[extreme,offer]).prepare();
    if(title==='Views' && v==='-0.000001')assert.equal((await ready).pageStep?.stage,'open');
    else await assert.rejects(ready);
  }
});

test('search, pagination and return are one-shot, grounded at every transition',async()=>{
  const b=sample(page(2));
  const buttons=[check('Birch'),check('Ash'),check('1')];
  const f=fixture(named,['pending',{stage:'type'},search(0),{stage:'search'},search(1),
    sample(page(1,0,true)),{...result(3,...buttons,check('Next')),nav:true},
    b,{...result(3,check('Oak'),check('Elm'),check('2'),check('Previous')),nav:true},
    sample(page(1,0,true)),result(0,...buttons)]);
  let action=await f.prepare();
  for(const stage of ['type','search','forward','back','open']){
    assert.equal(action.pageStep?.stage,stage);
    assert.equal((await action.followUp!()).confirmed,false);
    assert.equal(await action.activate(f.send),'observed');
    assert.equal(await action.activate(f.send),'refused');
    const next=await action.followUp!();
    assert.equal(next.confirmed,stage!=='open');
    assert.equal((await action.followUp!()).confirmed,false);
    if(next.next)action=next.next;
  }
  assert.equal(f.state.sent,5);
  await assert.rejects(fixture(named,[first]).prepare());
  await assert.rejects(fixture(named,[{stage:'type'},search(1)]).prepare());
  await assert.rejects(fixture(dir,[sample(page(1,0,true)),{...result(7,...directory.checks,check('Previous')),nav:true}]).prepare());
});

test('revoked, closed, expired or unconfirmed dispatches cannot authorize later actions',async()=>{
  for(const fault of ['state','aligned','verify','throw','expired','transport','refused','lost']){
    const f=fixture();
    const action=await f.prepare();
    f.state.verify=fault!=='verify';f.state.stable=fault!=='aligned';f.state.throw=fault==='throw';
    if(fault==='transport')f.state.outcome='throw';
    if(fault==='refused'||fault==='lost')f.state.outcome=fault;
    assert.equal(await action.activate(f.send,async()=>fault!=='state',()=>fault!=='expired'),
      ['transport','lost'].includes(fault)?'uncertain':'refused');
    assert.equal(f.state.sent,Number(['refused','transport','lost'].includes(fault)));
    assert.equal((await action.followUp!()).confirmed,false);
  }
  const revoked=fixture();
  revoked.state.verify=false;
  await assert.rejects(revoked.prepare());
});
