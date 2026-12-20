import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {browserCriteriaRecheck,createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {chooseSuggestion,parseSuggestion,validSuggestion} from '../src/autonomy/browserSuggestion.ts';
import {prepareSuggestion,suggestionBinding} from '../src/autonomy/browserSuggestionDriver.ts';
import {suggestionWorld} from '../src/autonomy/browserSuggestionWorld.ts';
import {suggestionWait} from '../src/autonomy/browserFeedbackProbe.ts';
import {prepareBrowserClick,type PreparedBrowserClick} from '../src/autonomy/browserTarget.ts';
import type {PolicyContext} from '../src/autonomy/policyEngine.ts';

const bare='Enter an item that starts with "Ca" and ends with "da"';
const goal=bare+', then press Submit.';
const q={prefix:'Ca',suffix:'da',submit:true};
const request=parseSuggestion(goal)!;

test('autocomplete requires literal constraints with separately authorized submission',()=>{
  new Script(suggestionWorld);
  assert.deepEqual(parseBrowserGoal(goal),{role:'button',label:'Submit',suggestion:q});
  assert.equal(parseSuggestion(bare)?.suggestion.submit,false);
  assert.equal(parseSuggestion(bare,true)?.suggestion.submit,true);
  assert.equal(parseSuggestion(bare+', without submitting.',true)?.suggestion.submit,false);
  assert.equal(parseSuggestion('选择一个以「北」开头的候选项，不要提交。',true)?.suggestion.submit,false);
  assert.deepEqual(parseSuggestion('选择一个以「南」开头且以「昌」结尾的候选项，然后点击提交。')?.suggestion,
    {prefix:'南',suffix:'昌',submit:true});
  for(const s of [bare+' then pay.',goal+' Again.',goal+'\n',bare.replace('da',''),bare.replace('Ca','Ca\u200b'),
    bare.replace('Ca',''),bare.replace('Ca','password'),bare.replace('Ca','Ｃａ'),bare.replace('da','delete'),
    bare.replace('Ca','a'.repeat(33)),bare.replace('da','foo" and ends with "bar')])
    assert.equal(parseBrowserGoal(s),null,s);
  assert.equal(validSuggestion({...q,...{extra:true}},'Submit'),false);
  assert.equal(validSuggestion(q,'Suggestion'),false);
});

test('choices are drawn from the actual list, case sensitive and unambiguous',()=>{
  assert.equal(chooseSuggestion(q,['Camden','Canada','Canberra']),1);
  assert.equal(chooseSuggestion({...q,suffix:''},['Camden','Canada']),0);
  assert.equal(chooseSuggestion({...q,prefix:'Can',suffix:'nada'},['Canada']),0);
  assert.equal(chooseSuggestion({...q,prefix:'南',suffix:'昌'},['南京','南昌']),1);
  for(const rows of [[],['Camden'],['canada'],['Canada','Canada'],['Canada','CANADA'],['Canada','Zagreb'],
      ['Canada','Ca click delete da'],['Ca\u2060da'],['Ca\nda'],['Canada '],['Canada','Ca'.repeat(41)],
      ['Canada',...Array.from({length:32},(_,i)=>'Ca'+i)]])assert.equal(chooseSuggestion(q,rows),-1);
});

test('only identical distractors excluded by the suffix can repeat',()=>{
  for(const rows of [['Camden','Camden','Canada'],['Camden','Canada','Camden'],['Canada','Camden','Camden']]){
    assert.equal(chooseSuggestion(q,rows),rows.indexOf('Canada'));
    assert.equal(chooseSuggestion({...q,suffix:''},rows),-1);
  }
  for(const rows of [['Canada','Camden','CAMDEN'],['Canada','CaDA','CaDA'],['Canada','Cada','Cada'],
    ['Canada','Ca delete','Ca delete'],['Canada','Camden','Camden','CANADA'],['Camden','Camden']]){
    assert.equal(chooseSuggestion(q,rows),-1);
  }
  assert.equal(chooseSuggestion({prefix:'南',suffix:'昌',submit:false},['南京','南昌','南京']),1);
  // Sigma lowercases differently in isolation and at a word boundary.
  assert.equal(chooseSuggestion({prefix:'Ο',suffix:'Σ',submit:false},['ΟΣ','ΟΣ']),-1);
});

test('no prepared action can be reconstructed from a label, point or different instruction',async()=>{
  const other={inputMode:'native',proof:{kind:'button',x:0,y:0,w:.3,h:.1,
    point:{x:60,y:20,width:400,height:400}}} as unknown as PreparedBrowserClick;
  for(const query of [request,{role:'button' as const,label:'Submit'}])
    assert.equal(createBrowserGoal(goal,query,other,performance.now()+5000).canOffer(),false);
  for(const query of [request,{...request,reachCheck:true,nativeInput:true,expectedStatus:'OK'},
     {...request,reachCheck:true,nativeInput:true,label:'Send'}]){
    let calls=0;
    await assert.rejects(prepareBrowserClick(query,'https://example.invalid/',async()=>{calls++;return {}},500,()=>false));
    assert.equal(calls,0);
  }
});

function fixture(fault='',touch=false){
  const effect:string[]=[],policy:string[]=[];
  let reads=0,value='',index=0,release=false;
  const point=(kind:string,x:number)=>({kind,x:(x-20)/400,y:.1,w:.1,h:.1,point:{x,y:60,width:400,height:400}});
  const proof=point('option',180);
  const port:Parameters<typeof prepareSuggestion>[2]={
    async capture(){return Buffer.alloc(8)},async release(){release=true},live:()=>!release,
    async checkPage(){},async paint(){return fault!=='paint'},
    async ax(id){
      const [role,name]=id===20?['combobox','City']:id===23?['button','Submit']:
        id===72?['StaticText','Canada']:['option',fault==='wrongAX'?'Camden':'Canada'];
      return [{ignored:false,backendDOMNodeId:id,role:{value:role},name:{value:name},
        value:{value:id===20?value:''},properties:[]}];
    },
    async pin(i){
      return {id:i===51?70:20+i,events:i===0?['input']:i===2||i===3?['click']:[],async verify(){return true}};
    },
    async request(method,p){
      assert.equal(method,touch?'Input.dispatchTouchEvent':'Input.dispatchMouseEvent');
      if(touch&&p?.type==='touchStart'&&fault==='press'){effect.push('touchStart');throw Error()}
      effect.push(String(p?.type));
      if(fault==='release'&&(p?.type==='mouseReleased'||p?.type==='touchEnd'))throw Error();
      return {};
    },
    async stage(k,...args){
      if(k==='info')return {legacy:false,touch:fault==='mode'?!touch:touch,depth:7,name:'City',buttonName:'Submit',edit:point('textbox',50),submit:point('button',250)};
      if(k==='write'){
        effect.push('write');value=q.prefix;
        if(fault==='write')throw Error();
      }
      if(k==='sample'){
        if(fault==='retry'&&++reads===1)throw Error();
        return {token:1,names:fault==='absent'?['Camden']:['Camden','Canada']};
      }
      if(k==='bind'){
        assert.deepEqual(args,[1,1]);
        return {proof,centers:[[180,60]]};
      }
      if(k==='mouse'&&args[0]==='finish'){
        value='Canada';
        return {event:'observed',trusted:true,x:index++?250:180,y:60,elapsed:null,...(touch&&fault!=='wrongReceipt'?{pointer_type:'touch'}:{})};
      }
      if(k==='readback'&&fault==='undo')return false;
      return true;
    }
  };
  const make=()=>prepareSuggestion(q,'Submit',port,touch);
  return {make,effect,policy,port};
}

test('empty browser OCR can be omitted once per live prefix, never at the terminal step',async()=>{
  const {make}=fixture();
  const first=await make();
  const session=createBrowserGoal(goal,request,first,performance.now()+5000,undefined,3);
  const spec={goal:session.sessionGoal,successCriteria:[session.criterion]};
  let current=spec,captures=0;
  const review=browserCriteriaRecheck(session,()=>current,async()=>String(++captures));
  const policy=session.constitution({check:()=>({allowed:true,requiresApproval:false,riskTier:'sensitive',reason:'internal'})});
  assert.equal(await review(),'1');
  for(let i=0;i<3;i++){
    const ctx={spec,goalText:spec.goal,snapshot:{width:400,height:400,popups:[]},
      history:Array(i).fill({})} as unknown as PolicyContext;
    const {action}=await session.decide(ctx);
    assert.ok(policy.check(action,{...ctx,consecutiveNoEffect:0,stepsTaken:i}).allowed);
    assert.equal(await session.activate(()=>{}),i===2?'observed':'advanced');
    if(i<2){
      current={...spec,successCriteria:[...spec.successCriteria,'Other']};
      assert.notEqual(await review(),null);
      current=spec;
      assert.equal(await review(),null);
      assert.equal(session.proves(session.criterion),false);
    }
    assert.notEqual(await review(),null);
  }
  assert.equal(captures,6);
  assert.ok(session.proves(session.criterion));
  await first.release();
});

test('the policy sees the actual choice privately and every step has a fresh capability',async()=>{
  for(const denied of ['', 'Canada', 'Submit']){
    const {make,effect,policy}=fixture();
    const first=await make();
    assert.equal(suggestionBinding(first,{...q,suffix:''},'Submit'),undefined);
    assert.equal(createBrowserGoal(bare,request,first,performance.now()+3000).canOffer(),false);
    assert.equal(createBrowserGoal(goal,request,first,performance.now()+3000,undefined,2).canOffer(),false);
    const session=createBrowserGoal(goal,request,first,performance.now()+5000,undefined,3);
    const authorize=session.constitution({check(action){
      const name=action.target?.label??'';
      policy.push(name);
      if(name==='City')assert.equal(action.payload?.text,'Ca');
      return {allowed:name!==denied,requiresApproval:false,riskTier:'sensitive',reason:'internal'};
    }});
    const spec={goal:session.sessionGoal,successCriteria:[session.criterion]};
    for(let i=0;i<3;i++){
      const ctx={spec,goalText:session.sessionGoal,snapshot:{width:400,height:400,popups:[]},
        history:Array(i).fill({})} as unknown as PolicyContext;
      const {action}=await session.decide(ctx);
      assert.doesNotMatch(JSON.stringify(action),/Canada|City|"Ca"/);
      assert.equal(await session.activate(()=>assert.fail()),'refused');
      const result=authorize.check(action,{...ctx,consecutiveNoEffect:0,stepsTaken:i});
      if(!result.allowed){
        assert.ok(denied);
        assert.equal(await session.activate(()=>assert.fail()),'refused');
        break;
      }
      assert.equal(await session.activate(()=>{}),i===2?'observed':'advanced');
    }
    assert.equal(session.proves(session.criterion),!denied);
    assert.deepEqual(effect,denied==='Submit'?[]:denied?['write']:['write','mousePressed','mouseReleased','mousePressed','mouseReleased']);
    assert.equal(policy.includes('Canada'),denied!=='Submit');
    assert.doesNotMatch(JSON.stringify(session.report()),/Canada|City|"Ca"/);
    await first.release();
    assert.equal(suggestionBinding(first,q,'Submit'),undefined);
  }
});

test('lost reads can be reacquired but writes, presses and acceptance cannot be retried',async()=>{
  await assert.rejects(fixture('paint').make());
  for(const fault of ['retry','write','wrongAX','absent','undo','release']){
    const {make,effect}=fixture(fault);
    const a=await make();
    assert.equal(await a.activate(()=>{}),fault==='write'?'uncertain':'observed');
    assert.equal(await a.activate(()=>assert.fail()),'refused');
    const next=await a.followUp!().catch(()=>({confirmed:false,next:undefined}));
    assert.ok(!(await a.followUp!()).confirmed);
    if(fault==='retry')assert.equal(suggestionBinding(a,q,'Submit')?.reread,true);
    if(['retry','release','undo'].includes(fault)){
      assert.ok(next.confirmed&&next.next);
      const option=next.next;
      assert.equal(await option.activate(()=>{}),fault==='release'?'uncertain':'observed');
      assert.equal((await option.followUp!()).confirmed,fault==='retry');
      assert.equal(await option.activate(()=>assert.fail()),'refused');
      assert.deepEqual(effect,['write','mousePressed','mouseReleased']);
    }else{
      assert.equal(next.confirmed,false);
      assert.deepEqual(effect,['write']);
    }
  }
});

test('suggestion pointer is fixed before writing and a cancelled tap never becomes a click',async()=>{
  for(const touch of [true,false])await assert.rejects(fixture('mode',touch).make(),/pointer mode/);
  for(const fault of ['press','release','wrongReceipt','']){
    const {make,effect}=fixture(fault,true);
    const first=await make();
    assert.equal(suggestionBinding(first,q,'Submit')?.touch,true);
    assert.equal(await first.activate(()=>{}),'observed');
    const option=(await first.followUp!()).next!;
    assert.equal(suggestionBinding(option,q,'Submit')?.touch,true);
    assert.equal(await option.activate(()=>{}),fault?'uncertain':'observed');
    assert.equal(option.mouse?.pointer_type,'touch');
    assert.equal(option.mouse?.trusted_click,!fault);
    assert.equal(await option.activate(()=>assert.fail()),'refused');
    assert.deepEqual(effect,['write','touchStart',fault==='press'?'touchCancel':'touchEnd']);
    const next=await option.followUp!();
    if(fault){
      assert.equal(next.confirmed,false);
      assert.equal(next.next,undefined);
    }else{
      assert.equal(suggestionBinding(next.next!,q,'Submit')?.touch,true);
      assert.equal(await next.next!.activate(()=>{}),'observed');
      assert.equal(next.next!.mouse?.pointer_type,'touch');
      assert.deepEqual(effect,['write','touchStart','touchEnd','touchStart','touchEnd']);
    }
    await first.release();
  }
});

test('selection rollback and failed submit preparation never authorize a submission',async()=>{
  for(const mode of ['rollback','invalid','prepare']){
    const {make,port,effect}=fixture();
    const stage=port.stage;
    let first:number|undefined,armed=false;
    port.stage=async(name,...args)=>{
      if(name==='readback'){
        first??=performance.now();
        if(mode==='rollback'&&performance.now()-first>=35)return false;
      }
      if(name==='readySubmit'){
        if(mode==='invalid')return false;
        armed=true;
      }
      if(mode==='prepare'&&armed&&name==='current')return false;
      return stage(name,...args);
    };
    const a=await make();
    assert.equal(await a.activate(()=>{}),'observed');
    const option=(await a.followUp!()).next!;
    assert.equal(await option.activate(()=>{}),'observed');
    assert.equal((await option.followUp!()).confirmed,false);
    assert.equal(suggestionBinding(option,q,'Submit')?.response,undefined);
    assert.deepEqual(effect,['write','mousePressed','mouseReleased']);
  }
});

function rendererClock(){
  let time=0,id=0;
  const timers=new Map<number,{at:number;fire:()=>void}>(),frames=new Map<number,()=>void>();
  const gate=new Script('('+suggestionWait+')()').runInNewContext({
    performance:{now:()=>time},
    setTimeout(fire:()=>void,delay:number){timers.set(++id,{at:time+delay,fire});return id},
    clearTimeout:(i:number)=>timers.delete(i),
    requestAnimationFrame(fire:()=>void){frames.set(++id,fire);return id},
    cancelAnimationFrame:(i:number)=>frames.delete(i),
  }) as {wait:(delay:number,limit:number)=>Promise<boolean>|false;wake:()=>void;close:()=>void};
  return {gate,pending:()=>timers.size+frames.size,
    advance(ms:number){
      time+=ms;
      for(const [i,t]of timers)if(t.at<=time){timers.delete(i);t.fire()}
    },
    render(){
      for(const [i,fire]of frames){frames.delete(i);fire()}
    }};
}

test('a list change wakes an empty wait but cannot shorten either confirmation clock',async()=>{
  const {gate,pending,advance,render}=rendererClock();
  const first=gate.wait(0,85);
  assert.equal(gate.wait(0,85),false);
  gate.wake();
  assert.equal(await first,true);
  assert.equal(pending(),0);
  const css=gate.wait(0,85);
  advance(85);
  assert.equal(await css,true);
  for(const early of [true,false]){
    const next=gate.wait(32,180);
    gate.wake();
    if(early)render();
    advance(31);
    assert.ok(pending()>0);
    advance(1);
    if(!early){assert.ok(pending()>0);render()}
    assert.equal(await next,true);
    assert.equal(pending(),0);
  }
});

test('a stalled, late or closed renderer cannot provide another observation',async()=>{
  for(const cause of ['frame','late','close']){
    const {gate,pending,render,advance}=rendererClock();
    for(const args of [[32,32],[-1,12],[0,181],[1.5,32],[86,100],[NaN,180]])
      assert.equal(gate.wait(args[0],args[1]),false);
    const wait=gate.wait(16,180);
    if(cause==='close')gate.close();
    if(cause==='late')render();
    advance(181);
    assert.equal(await wait,false);
    assert.equal(pending(),0);
    gate.close();
    assert.equal(gate.wait(0,85),false);
  }
});

test('a wake grants only a reread and changed or lost samples restart the pair',async()=>{
  for(const mode of ['changed','lost','expired','negative','missing','malformed']){
    const {make,port,effect}=fixture();
    const original=port.stage,waits:number[]=[];
    let reads=0;
    port.stage=async(name,...args)=>{
      if(name!=='sample')return original(name,...args);
      if(++reads===1)return null;
      if(reads===2)return {token:2,names:['Camden','Canada']};
      if(reads===3&&mode==='lost')throw Error('lost');
      return original(name,...args);
    };
    port.waitForList=async(delay,limit)=>{
      waits.push(delay);
      assert.equal(limit,delay?180:85);
      if(mode==='expired')await port.release();
      if(mode==='missing')throw Error('no reply');
      if(mode==='malformed')return 1 as unknown as boolean;
      return mode!=='negative';
    };
    const a=await make();
    assert.equal(await a.activate(()=>{}),'observed');
    const next=await a.followUp!();
    const ok=mode==='lost'||mode==='changed';
    assert.equal(next.confirmed,ok);
    assert.deepEqual(waits,ok?[0,32,64]:[0]);
    assert.equal(reads,mode==='lost'?5:ok?4:1);
    assert.deepEqual(effect,['write']);
    assert.equal((await a.followUp!()).confirmed,false);
  }
});
