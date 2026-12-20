import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Script} from 'node:vm';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {afterFeedback,firstRound,generationLimit,numericBudget,parseNumeric,validNumeric,
  type NumericRound,type NumericTask} from '../src/autonomy/browserNumeric.ts';
import {prepareNumeric} from '../src/autonomy/browserNumericDriver.ts';
import {correlatedBrowserRequest} from '../src/autonomy/browserContactDeadline.ts';
import {numericWorld} from '../src/autonomy/browserNumericWorld.ts';
import {distantTaps,repeatedTap} from '../src/autonomy/browserTap.ts';
import type {PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';

const guess='Guess the number between 0-9 and press Submit. Use the feedback below to find the right number.';
const draw='Generate an even number, then press Submit.';
const even={kind:'sample',condition:'even'} as const;
test('numeric tasks require one bounded predicate and explicit submission',()=>{
  new Script(numericWorld);
  assert.deepEqual(parseBrowserGoal(draw),{role:'button',label:'Submit',numeric:even});
  assert.deepEqual(parseBrowserGoal('生成一个大于 3 的整数，然后点击提交。')?.numeric,
    {kind:'sample',condition:'greater',threshold:3});
  assert.deepEqual(parseBrowserGoal('Generate a number less than 7, then press Submit.')?.numeric,
    {kind:'sample',condition:'less',threshold:7});
  assert.deepEqual(parseBrowserGoal('猜出0到9之间的整数，每次点击提交，根据反馈继续猜直到正确。')?.numeric,parseNumeric(guess)?.numeric);
  assert.deepEqual(parseBrowserGoal(guess.replace('0-9','0 and 254'))?.numeric,{kind:'search',low:0,high:254});
  for(const s of ['0-255','01-9','-1-3','2-2','3-2','1.0-2','9999-10000'])
    assert.equal(parseNumeric(guess.replace('0-9',s)),null);
  for(const s of [draw+' Again.',draw.split(',')[0],guess.split(' Use')[0],guess.replace(' and press Submit',''),
    draw.replace('even','random'),draw.replace('even','even or odd'),draw.replace('Submit','Save'),
    draw.replace('even','ev\u200ben'),guess+'\n',draw+'\n'+guess])assert.equal(parseNumeric(s),null);
  assert.equal(validNumeric({...even,threshold:0},'Submit'),false);
  assert.equal(validNumeric({kind:'sample',condition:'less'},'Submit'),false);
  assert.equal(validNumeric(even,'Confirm'),false);
});

test('every target in intervals of width 2 through 255 fits its initial budget',()=>{
  let cases=0;
  for(let size=2;size<=255;size++){
    const low=10000-size,high=9999,q={kind:'search',low,high} as const;
    for(let target=low;target<=high;target++){
      let r=firstRound(q);
      let remaining=2*Math.ceil(Math.log2(size+1));
      const seen=new Set<number>();
      for(;;){
        assert.equal(r.stage,'write');
        assert.ok(Object.isFrozen(r)&&numericBudget(r)<=remaining);
        assert.ok(r.low!<=target&&target<=r.high!&&!seen.has(r.value!));
        seen.add(r.value!);
        const check={...r,stage:'check'} as const;
        assert.equal(numericBudget(check),numericBudget(r)-1);
        remaining-=2;
        const direction=target<r.value!?'lower':'higher';
        const next=afterFeedback(q,check,target===r.value?'Correct!':'The number is '+direction+' than '+r.value+'.');
        if(next==='done'){assert.equal(r.value,target);break}
        assert.ok(next&&next.high!-next.low!<r.high!-r.low!);
        r=next;
      }
      cases++;
    }
  }
  assert.equal(cases,32639);
});

test('only new exact feedback for the current comparison may narrow the interval',()=>{
  const q=parseNumeric(guess)!.numeric;
  const r=firstRound(q),check={...r,stage:'check'} as const;
  assert.equal(afterFeedback(q,r,'Correct!'),null);
  assert.deepEqual(afterFeedback(q,check,'数字大于4。'),{stage:'write',low:5,high:9,value:7,attempt:2});
  for(const s of ['Correct','Correct! Continue.','The number is higher than 3.','数字大于04。','lower',''])
    assert.equal(afterFeedback(q,check,s),null);
  assert.equal(afterFeedback(q,{...check,low:4,high:4},'数字小于4。'),null);
  assert.equal(afterFeedback(q,{...check,attempt:9},'Correct!'),null);
  assert.equal(afterFeedback(q,{...check,value:3},'Correct!'),null);
});

test('draws stop at the first match, even at the limit, and never auto-submit on exhaustion',()=>{
  let round:NumericRound=firstRound(even);
  for(let i=1;i<=generationLimit;i++){
    assert.equal(round.attempt,i);
    assert.equal(numericBudget(round),2);
    const terminal=afterFeedback(even,round,'-2');
    assert.deepEqual(terminal,{stage:'submit',attempt:i});
    assert.equal(numericBudget(terminal),1);
    assert.equal(afterFeedback(even,terminal,'0'),null);
    const next=afterFeedback(even,round,'3');
    if(i===generationLimit)assert.equal(next,null);
    else {assert.ok(next&&next!=='done');round=next}
  }
  const sample=(q:NumericTask,s:string)=>afterFeedback(q,firstRound(q),s);
  for(const bad of ['+2','02','-0','1e2','1000000','2.0','٢',' 2','2\n','-','2 then Submit'])assert.equal(sample(even,bad),null);
  for(const condition of ['greater','less'] as const){
    const q={kind:'sample' as const,condition,threshold:7};
    assert.deepEqual(sample(q,'7'),{stage:'draw',attempt:2});
    assert.deepEqual(sample(q,condition==='less'?'-1':'8'),{stage:'submit',attempt:1});
  }
  assert.deepEqual(sample({...even,condition:'odd'},'-3'),{stage:'submit',attempt:1});
});

test('numeric pointer mode is bound before any control is armed',async()=>{
  for(const touch of [true,false]){
    const calls:string[]=[];
    const port={stage:async(name:string)=>{calls.push(name);return {touch:!touch}}};
    await assert.rejects(prepareNumeric(even,'Submit',port as unknown as Parameters<typeof prepareNumeric>[2],touch),
      /Numeric pointer mode changed/);
    assert.deepEqual(calls,['info']);
  }
});

function revisionPort(touch=false){
  let revision=0,pressed=false,fault='';
  const binds:number[]=[],verified:number[]=[],sent:string[]=[];
  const point=(x:number)=>({kind:'button',x:(x-20)/400,y:.1,w:.1,h:.1,point:{x,y:60,width:400,height:400}});
  const frame=()=>({revision,text:revision?'8':'-',fragments:[{text:revision?'8':'-',x:pressed&&fault==='coordinate'?21:20,y:98}]});
  const port:Parameters<typeof prepareNumeric>[2]={
    async capture(){return Buffer.alloc(1)},async release(){},live:()=>true,async checkPage(){},
    async stage(name,...args){
      if(name==='info')return {touch,depth:6,names:['Generate','Submit'],proofs:[point(50),point(180)]};
      if(name==='frame')return frame();
      if(name==='sample')return {token:1,frame:{revision:1,text:'8',fragments:[{text:'8',x:20,y:98}]}};
      if(name==='accept'){revision=1;return true}
      if(name==='mouse'&&args[0]==='cancel')return {cancel_observed:true};
      if(name==='mouse'&&args[0]==='finish')return {event:'observed',trusted:true,x:revision?180:50,y:60,elapsed:null};
      return true;
    },
    async pin(slot){
      const epoch=revision;
      if(slot>=100)binds.push(slot+10*revision);
      return {id:slot>=100?slot+10*revision:slot+10,events:slot===0||slot===1?['click']:[],
        async verify(at){
          if(slot<100)return true;
          verified.push(slot+10*epoch);
          if(pressed&&fault==='read'&&slot===200)throw Error('lost');
          return at===slot&&epoch===revision&&!(pressed&&fault===String(slot));
        }};
    },
    async ax(id){
      const value=id>=100?revision?'8':'-':id===10?'Generate':'Submit';
      return [{ignored:false,backendDOMNodeId:id,role:{value:id>=100?'StaticText':'button'},properties:[],
        name:{value:pressed&&fault==='ax'&&id>=100?'changed':value}}];
    },
    async paint(x,y,id){return id<200||id===200+10*revision&&x===20&&y===98&&!(pressed&&fault==='paint')},
    async request(_method,p){
      const kind=String(p?.type);
      sent.push(kind);pressed=kind==='touchStart'||kind==='mousePressed';return {};
    }
  };
  return {port,binds,verified,sent,change:(key:string)=>{fault=key}};
}

test('feedback text and owner are rebound together on accepted revisions',async()=>{
  const f=revisionPort();
  const draw=await prepareNumeric(even,'Submit',f.port);
  assert.equal(await draw.activate(()=>{}),'observed');
  assert.deepEqual(f.binds,[100,200]);
  assert.deepEqual(f.verified,[100,200,100,200]);
  const submit=(await draw.followUp!()).next!;
  assert.deepEqual(f.binds,[100,200,110,210]);
  assert.equal(await submit.activate(()=>{}),'observed');
  assert.deepEqual(f.verified.slice(4),[110,210,110,210,110,210]);
  assert.deepEqual(f.sent,['mousePressed','mouseReleased','mousePressed','mouseReleased']);
});

test('a changed feedback fragment, owner, coordinate, AX, paint or lost read during contact cancels once',async()=>{
  for(const fault of ['100','200','coordinate','ax','paint','read']){
    const f=revisionPort(true);
    const draw=await prepareNumeric(even,'Submit',f.port,true);
    f.change(fault);
    assert.equal(await draw.activate(()=>{}),'uncertain',fault);
    assert.equal(await draw.activate(()=>{}),'refused');
    assert.equal((await draw.followUp!()).confirmed,false);
    assert.deepEqual(f.binds,[100,200]);
    assert.deepEqual(f.sent,['touchStart','touchCancel'],fault);
  }
});

test('wide numeric buttons keep a full patch around both positions and the center',()=>{
  const p={x:101,y:60,width:400,height:300};
  for(const width of [NaN,Infinity,64,80,84.99])assert.equal(repeatedTap(p,width,1),p);
  for(const n of [0,-1,.5,NaN])assert.equal(repeatedTap(p,95,n),p);
  const first=repeatedTap(p,95,1),second=repeatedTap(p,95,2);
  assert.deepEqual(first,{...p,x:69});
  assert.deepEqual(second,{...p,x:133});
  assert.deepEqual(repeatedTap(p,95,3),first);
  assert.ok(distantTaps(first,second));
});

test('numeric routes are pinned before dispatch, never substituted after a failed recheck',async()=>{
  for(const fault of ['patch','center','setup','missing','narrow','injected','mouse','receipt','none']){
    const touch=fault!=='mouse';
    const {port,sent}=revisionPort(touch);
    const {stage,paint,request}=port;
    const offers:unknown[][]=[],points:number[]=[],held=new Set<number>();
    const exact=touch&& !['setup','injected'].includes(fault);
    port.stage=async(k,...args)=>{
      if(k==='info'){
        const info=await stage(k) as {proofs:{x:number;w:number}[]};
        if(fault!=='narrow')Object.assign(info.proofs[0],{x:0,w:.25});
        return {...info,wide:true};
      }
      if(k==='offer')offers.push(args);
      if(k==='mouse'&&args[0]==='finish')
        return {event:'observed',trusted:true,x:exact&&fault!=='receipt'?18:50,y:60,
          elapsed:null,pointer_type:touch?'touch':undefined};
      return stage(k,...args);
    };
    port.paint=async(x,y,id,ignore)=>{
      if(id===10&&y===60){
        if(!offers.length&&x===82){
          if(fault==='missing')throw Error('lost');
          if(fault==='setup')return false;
        }
        if(sent.at(-1)==='touchStart'){
          held.add(x);
          if(fault==='patch'&&x===12||fault==='center'&&x===50)return false;
        }
      }
      return paint(x,y,id,ignore);
    };
    port.request=async(m,args)=>{
      if(args?.type==='touchStart')points.push((args.touchPoints as {x:number}[])[0].x);
      return request(m,args);
    };
    if(fault!=='injected')correlatedBrowserRequest(port.request,'route-'+fault);
    const pending=prepareNumeric(even,'Submit',port,touch);
    if(fault==='missing'||fault==='narrow'){
      await assert.rejects(pending,/tap/);
      assert.deepEqual(sent,[]);
      continue;
    }
    const action=await pending;
    assert.deepEqual(offers,[exact?['draw',1]:['draw']]);
    const x=exact?18:50;
    assert.equal(action.proof.point?.x,x);
    const cancel=fault==='patch'||fault==='center';
    assert.equal(await action.activate(()=>{}),cancel||fault==='receipt'?'uncertain':'observed',fault);
    if(touch){
      assert.deepEqual(points,[x]);
      assert.deepEqual(sent,['touchStart',cancel?'touchCancel':'touchEnd']);
      assert.ok(held.has(50)&&held.has(x));
      assert.equal(action.mouse?.trusted_click,!cancel&&fault!=='receipt');
    }
    assert.equal(await action.activate(()=>{}),'refused');
    assert.equal(sent.length,2);
  }
});

test('a forged native button cannot mint a feedback action or downgrade the request',()=>{
  const prepared={inputMode:'native',proof:{kind:'button',x:0,y:0,w:.3,h:.1,
    point:{x:60,y:20,width:400,height:400}}} as unknown as PreparedBrowserClick;
  for(const q of [parseNumeric(draw)!,{role:'button' as const,label:'Submit'}])
    assert.equal(createBrowserGoal(draw,q,prepared,performance.now()+5000).canOffer(),false);
});

test('held numeric reads can overlap without letting stale feedback authorize release',async()=>{
  for(const fault of ['current','frame','revision','pin','ax','paint','read','coordinate','100','200']){
    const f=revisionPort(true);
    const {port,sent}=f;
    correlatedBrowserRequest(port.request,'numeric-overlap-'+fault);
    const stage=port.stage,pin=port.pin;
    const calls:string[]=[];
    let resolve!:()=>void;
    const pending=new Promise<void>(done=>{resolve=done});
    port.stage=async(name,...args)=>{
      if(sent.at(-1)==='touchStart'){
        calls.push(name==='mouse'?String(args[0]):name);
        if(name==='current'){
          await pending;
          if(fault==='current')return false;
        }
        if(name==='frame'&&fault==='frame')throw Error('missing frame');
        if(name==='frame'&&fault==='revision')return {revision:7};
      }
      return stage(name,...args);
    };
    port.pin=async index=>{
      const bound=await pin(index);
      if(index!==0)return bound;
      return {...bound,async verify(slot){
        if(sent.at(-1)==='touchStart'){
          calls.push('probe');
          resolve();
          if(fault==='pin')throw Error('detached');
        }
        return bound.verify(slot);
      }};
    };
    const draw=await prepareNumeric(even,'Submit',port,true);
    f.change(fault);
    assert.equal(await draw.activate(()=>{}),'uncertain',fault);
    assert.deepEqual(calls,['pressed','current','frame','probe'],fault);
    assert.deepEqual(sent,['touchStart','touchCancel'],fault);
    assert.equal(draw.mouse?.cancel_observed,true);
  }
});
