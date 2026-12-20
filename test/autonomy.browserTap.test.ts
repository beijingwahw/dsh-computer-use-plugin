import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {tapSource,terminalContactSource} from '../src/autonomy/browserTap.ts';
import {dispatchBoundMouse,gestureSubmitEvidence,type MouseReceipt} from '../src/autonomy/browserMouse.ts';
import {pinPressPath} from '../src/autonomy/browserPressPath.ts';

const point={x:36,y:14,width:500,height:320};
const ack={event:'observed',trusted:true,pointer_type:'touch',x:36,y:14,elapsed:null};
const down={type:'touchStart',touchPoints:[{id:0,x:36,y:14,radiusX:1,radiusY:1,force:0.5}],modifiers:0};
const up={type:'touchEnd',touchPoints:[],modifiers:0};
const cancel={type:'touchCancel',touchPoints:[],modifiers:0};
async function run(fault='',evidence:unknown=ack,touch=true){
  const log:MouseReceipt={press:'not_sent',release:'not_sent',release_acknowledged:false,trusted_click:false,stage:'before_press'};
  const trace:unknown[]=[];
  const result=await dispatchBoundMouse(point,{
    touch,fresh:()=>true,recheck:async()=>fault!=='recheck',beforeSend(){trace.push('bound')},
    async stage(s){
      if(fault===s)return false;
      return s==='finish'||s==='cancel'?evidence:true;
    },
    async request(m,p){
      trace.push([m,p]);
      if(fault===p?.type||fault==='offline')throw Error();
      return fault==='malformed'?{error:1}:{};
    },
  },log);
  return {log,result,trace};
}
const stream=(...args:unknown[])=>['bound',...args.map(a=>['Input.dispatchTouchEvent',a])];

test('the contact boundary forbids fallback, duplicate cleanup and a second release',async()=>{
  const ok=await run();
  assert.deepEqual(ok.trace,stream(down,up));
  assert.equal(ok.log.trusted_click,true);
  assert.equal(ok.log.pointer_type,'touch');
  assert.deepEqual((await run('arm')).trace,[]);
  for(const fault of ['touchStart','recheck','pressed','allow','offline','malformed']){
    const r=await run(fault,{cancel_observed:true});
    assert.deepEqual(r.trace,stream(down,cancel));
    assert.equal(r.log.cancel_observed,true);
    assert.equal(r.log.release_acknowledged,!['offline','malformed'].includes(fault));
    assert.equal(r.log.trusted_click,false);
    assert.equal(r.result,'uncertain');
  }
  assert.equal((await run('allow',{})).log.cancel_observed,undefined);
  assert.equal((await run('allow',{cleanup_click:true})).log.cleanup_click,true);
});

test('a trusted click after lost release is diagnostic only, with matching pointer kind and coordinates',async()=>{
  for(const value of [ack,{...ack,trusted:false},{...ack,x:10},{...ack,pointer_type:undefined},false,null]){
    const result=await run('touchEnd',value);
    assert.equal(result.log.click_without_ack,value===ack?true:undefined);
    assert.equal(result.log.trusted_click,false);
    assert.equal(result.result,'uncertain');
    assert.equal(result.log.release_acknowledged,false);
    assert.deepEqual(result.trace,stream(down,up));
    if(value!==ack)assert.equal((await run('',value)).result,'uncertain');
  }
  const mouse=await run('mouseReleased',{...ack,pointer_type:undefined},false);
  assert.equal(mouse.log.click_without_ack,true);
  assert.equal(mouse.log.trusted_click,false);
  assert.equal(mouse.trace.length,3);
  assert.equal((await run('',ack,false)).result,'uncertain');
});

function world(){
  const target={},handlers=new Map<string,(e:unknown)=>void>();
  let count=0,now=0;
  const stage=new Script(tapSource).runInNewContext({performance:{now:()=>now},
    window:{addEventListener:(t:string,f:(e:unknown)=>void)=>handlers.set(t,f),
      removeEventListener:(t:string)=>handlers.delete(t)},setTimeout:()=>1,clearTimeout:()=>{},
  })(target,point,()=>true,()=>count++);
  const q={clientX:36,clientY:14,target,identifier:0};
  function fire(type:string,patch={}){
    const fingers=type==='touchstart'?[q]:[];
    handlers.get(type)!({...q,type,pointerId:4,button:0,buttons:type.endsWith('down')?1:0,
      isTrusted:true,isPrimary:true,pointerType:'touch',detail:1,sourceCapabilities:{firesTouchEvents:true},
      changedTouches:[q],touches:fingers,targetTouches:fingers,stopImmediatePropagation(){},...patch});
  }
  assert.equal(stage('arm'),true);
  fire('pointerdown');
  return {stage,fire,count:()=>count,handlers,expire(){now=351}};
}

test('a contact needs the complete, ordered trusted event stream and a fresh grant',()=>{
  for(const fault of ['','expired','second','changed','lost','foreign','untrusted','synthetic','duplicate','mouse','early']){
    const f=world();
    f.fire('touchstart',fault==='second'?{touches:[{},{}]}:{});
    if(fault==='expired')f.expire();
    if(fault==='early')f.fire('pointerup');
    const ready=f.stage('pressed')&&f.stage('allow');
    if(ready){
      f.fire('pointerup',fault==='changed'?{pointerId:5}:{});
      if(fault!=='lost')f.fire('touchend');
      f.fire('mousedown',fault==='foreign'?{target:{}}:{});
      f.fire('mouseup',fault==='untrusted'?{isTrusted:false}:{});
      f.fire('click',fault==='synthetic'?{sourceCapabilities:null}:fault==='mouse'?{pointerType:'mouse'}:{});
      if(fault==='duplicate')f.fire('click');
    }
    const r=f.stage('finish');
    assert.equal(r?.event==='observed',!fault,fault);
    assert.equal(!!r?.contact_ended,['foreign','untrusted','synthetic','duplicate','mouse'].includes(fault),fault);
    assert.equal(f.count(),Number(!fault||fault==='duplicate'));
    assert.equal(f.handlers.size,0);
    assert.equal(f.stage('finish'),false);
  }
});

test('physical termination alone never authorizes a click, even with expired or missing compatibility events',()=>{
  for(const fault of ['','expired','untrusted','wrong-id','wrong-touch','duplicate-down','wrong-target','missing']){
    const f=world();
    f.fire('touchstart');
    assert.ok(f.stage('pressed')&&f.stage('allow'));
    if(fault==='expired')f.expire();
    if(fault==='duplicate-down')f.fire('pointerdown');
    f.fire('pointerup',fault==='untrusted'?{isTrusted:false}:fault==='wrong-id'?{pointerId:8}:{});
    if(fault!=='missing')f.fire('touchend',fault==='wrong-touch'?{touches:[{}]}:fault==='wrong-target'?{target:{}}:{});
    const outcome=f.stage('finish');
    if(!fault||fault==='expired'){
      assert.equal(outcome.contact_ended,true);
      assert.equal(outcome.trusted,undefined);
      assert.equal(outcome.event,undefined);
    }else assert.equal(outcome,false,fault);
    assert.equal(f.count(),0);
    assert.equal(f.stage('finish'),false);
  }
});

test('cancellation requires paired pointer and contact evidence and cannot authorize a click',()=>{
  for(const mode of ['cancel','mismatch','click','missing']){
    const f=world();
    f.fire('touchstart');
    f.fire('pointercancel',mode==='mismatch'?{pointerId:9}:{});
    if(mode!=='missing')f.fire('touchcancel');
    if(mode==='click')f.fire('click');
    const r=f.stage('cancel');
    assert.equal(!!r.cancel_observed,mode==='cancel');
    assert.equal(!!r.cleanup_click,mode==='click');
    assert.equal(f.count(),0);
    assert.equal(f.handlers.size,0);
  }
});

test('contacts reject handlers on the delivery path and pin existing window observers',async()=>{
  const handler={type:'touchstart',useCapture:true,once:false,passive:false,handler:{objectId:'a'}};
  let extra=false;
  const p={async depth(){return 3},async node(i:number){return {id:i+1,objectId:String(i+1)}},
    async window(){return 'global'},async same(a:string,b:string){return a===b},
    async listeners(id:string){return id==='global'?[handler]:id==='2'&&extra?[{...handler,backendNodeId:2}]:[]}};
  const valid=await pinPressPath(p,2,true);
  assert.equal(await valid(),true);
  handler.handler.objectId='b';
  assert.equal(await valid(),false);
  extra=true;
  await assert.rejects(pinPressPath(p,2,true));
});

test('gesture submission separates acknowledgements from cancellation and activation witnesses',async()=>{
  for(const [fault,observation,effect,command,acknowledged] of [
    ['',ack,'click_observed','release',true],
    ['touchEnd',ack,'click_without_ack','release',false],
    ['touchEnd',false,'unknown','release',false],
    ['recheck',{cancel_observed:true},'cancel_observed','cancel',true],
    ['offline',{cancel_observed:true},'cancel_observed','cancel',false],
    ['recheck',false,'unknown','cancel',true],
    ['offline',false,'unknown','cancel',false],
    ['recheck',{cleanup_click:true},'unexpected_click','cancel',true],
    ['arm',false,'not_sent','none',false],
  ] as const){
    const result=await run(fault,observation);
    assert.deepEqual(gestureSubmitEvidence(result.log),{pointer:'touch',terminal_command:command,
      acknowledged,effect,commit_state:effect==='click_observed'?'activation-observed':
        effect==='cancel_observed'?'cancelled':effect==='not_sent'?'not-started':'uncertain',automatic_retry:false});
    assert.equal(result.log.trusted_click,effect==='click_observed');
  }
  const settled=await run();
  assert.equal(gestureSubmitEvidence(settled.log,{worldVerified:true})?.commit_state,'settled');
  const aborted=await run('recheck',false,false);
  assert.equal(gestureSubmitEvidence(aborted.log)?.terminal_command,'off_target_release');
  assert.equal(gestureSubmitEvidence(undefined),undefined);
});

test('cancel before touchstart or after an unrelated stream is inconclusive',()=>{
  for(const mode of ['omitted','interrupted','untrusted']){
    const f=world();
    if(mode!=='omitted')f.fire('touchstart');
    if(mode==='interrupted')f.fire('pointermove');
    f.fire('pointercancel',{isTrusted:mode!=='untrusted'});
    f.fire('touchcancel');
    assert.equal(f.stage('cancel'),false);
    assert.equal(f.handlers.size,0);
  }
});

test('terminal paths bind exactly one leaf click and only the scoped persistent drawing handlers',async()=>{
  const l=(type:string,id=1,key=type)=>({type,useCapture:false,once:false,passive:false,
    backendNodeId:id,handler:{objectId:key}});
  const observers:Record<string,ReturnType<typeof l>[]>={
    '1':[l('click')],global:[l('mouseup',0),l('mousemove',0)]};
  const port={async depth(){return 4},async node(i:number){return {id:i+1,objectId:String(i+1)}},
    async window(){return 'global'},async same(a:string,b:string){return a===b},
    async listeners(id:string){return observers[id]??[]}};
  const guard=await pinPressPath(port,2,true,undefined,'drawing');
  assert.equal(await guard(),true);
  for(const profile of ['plain','widget'] as const)await assert.rejects(pinPressPath(port,2,true,undefined,profile));
  observers.global[0]=l('mouseup',0,'replacement');
  assert.equal(await guard(),false);
  observers.global.pop();
  await assert.rejects(pinPressPath(port,2,true,undefined,'drawing'));
  observers.global.push(l('mouseup',0));
  await assert.rejects(pinPressPath(port,2,true,undefined,'drawing'));
  observers.global=[];
  const valid=await pinPressPath(port,2,true,undefined,'plain');
  assert.ok(await valid());
  observers['4']=[l('mouseup',4)];
  assert.ok(!await valid());
  await assert.rejects(pinPressPath(port,2,true,undefined,'plain'));
  assert.ok(await (await pinPressPath(port,2,true,undefined,'widget'))());
  observers['4']=[];
  for(const slot of [1,2,3,4]){
    for(const type of ['touchstart','touchend','pointerdown','pointerup','mousedown','focus','blur','dblclick']){
      observers[String(slot)]=[l(type,slot)];
      await assert.rejects(pinPressPath(port,2,true,undefined,'plain'));
      observers[String(slot)]=slot===1?[l('click')]:[];
    }
  }
  for(const handlers of [[],[l('click'),l('click')],[{...l('click'),once:true}],[{...l('click'),useCapture:true}]]){
    observers['1']=handlers;
    await assert.rejects(pinPressPath(port,2,true,undefined,'plain'));
  }
});

test('terminal contact tracks the exact path, disabled state, hit area and current task',()=>{
  const handlers=new Map<string,unknown>();
  const doc={elementFromPoint:(_x:number,_y:number):unknown=>button};
  const style={pointerEvents:'auto',opacity:'1',visibility:'visible',transform:'none',clipPath:'none',
    filter:'none',maskImage:'none',touchAction:'auto'};
  const html={parentNode:doc,getAnimations:()=>[]};
  const body={parentNode:html,getAnimations:()=>[]};
  class Button{
    parentNode=body;childElementCount=0;disabled=false;
    closest(){return null}
    matches(){return false}
    getAnimations(){return []}
    getBoundingClientRect(){return {left:0,right:72,top:0,bottom:28,width:72,height:28}}
  }
  const button=new Button();
  const factory=new Script(terminalContactSource).runInNewContext({
    document:doc,HTMLButtonElement:Button,visualViewport:{scale:1},getComputedStyle:()=>style,
    window:{scrollX:0,scrollY:0,addEventListener:(k:string,v:unknown)=>handlers.set(k,v),
      removeEventListener:(k:string)=>handlers.delete(k)},
    performance:{now:()=>0},setTimeout:()=>1,clearTimeout:()=>{},
  });
  let fresh=true;
  const bound=factory(button,point,()=>fresh,()=>null);
  assert.equal(bound.depth(),4);
  assert.equal(bound.node(0),button);
  assert.equal(bound.node(3),doc);
  assert.equal(bound.point(),point);
  button.disabled=true;assert.equal(bound.depth(),0);
  button.disabled=false;button.parentNode={...body};
  assert.equal(bound.node(1),null);
  button.parentNode=body;
  style.opacity='.99';assert.equal(bound.depth(),0);
  style.opacity='1';fresh=false;assert.equal(bound.dispatch('arm'),false);
  fresh=true;assert.equal(bound.dispatch('arm'),true);
  bound.dispatch('cancel');
  assert.equal(handlers.size,0);
  doc.elementFromPoint=x=>x===point.x+6?null:button;
  assert.equal(bound.depth(),0);
  assert.throws(()=>factory(button,point,()=>true,()=>null));
});
