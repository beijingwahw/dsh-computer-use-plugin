import {test} from 'node:test';
import assert from 'node:assert/strict';
import {distantTaps,optionTap} from '../src/autonomy/browserTap.ts';
import {dispatchBoundMouse,type MouseReceipt} from '../src/autonomy/browserMouse.ts';
import {
  correlatedBrowserRequest, contactReads, assertContactAvailable, assertContactOwner, reserveContact,
  checkContact, UnresolvedBrowserContact, waitForContact,
} from '../src/autonomy/browserContactDeadline.ts';

const point={x:50,y:70,width:400,height:300};
const ack={event:'observed',trusted:true,pointer_type:'touch',x:50,y:70,elapsed:null};
const receipt=():MouseReceipt=>({
  press:'not_sent',release:'not_sent',release_acknowledged:false,trusted_click:false,stage:'before_press',
});
const bound=(key:string)=>correlatedBrowserRequest(async()=>({}),key);
function gate(){
  let next!:()=>void;
  const wait=new Promise<void>(resolve=>{next=resolve});
  return {wait,next};
}
test('a second prepared binding, reconnect or stale completion cannot seize a contact',()=>{
  const a=bound('a'),other=bound('a'),b=bound('b');
  const done=reserveContact(a)!;
  assertContactOwner(a);
  assert.throws(()=>assertContactOwner(other),UnresolvedBrowserContact);
  assert.throws(()=>reserveContact(a),UnresolvedBrowserContact);
  assert.throws(()=>assertContactAvailable(other),e=>e instanceof UnresolvedBrowserContact&&e.active);
  assertContactAvailable(b);
  done(true);
  const stop=reserveContact(other)!;
  done(true);
  assert.throws(()=>assertContactOwner(a),UnresolvedBrowserContact);
  stop(false);
  stop(true);
  for(const request of [a,other,bound('a')]){
    assert.throws(()=>assertContactOwner(request),UnresolvedBrowserContact);
    assert.throws(()=>assertContactAvailable(request),e=>e instanceof UnresolvedBrowserContact&&!e.active);
  }
  assertContactAvailable(b);
  assert.equal(reserveContact(async()=>({})),undefined);
});

test('a stalled set of reads retires together, without cancelling unrelated work',async()=>{
  const ready=gate(),unblock=gate(),second=gate();
  const trace:string[]=[];
  const running=checkContact(bound('slow'),performance.now()+40,async()=>{
    const reads=contactReads()!;
    for(let i=0;i<20;i++){
      const retire=()=>{trace.push('drop');reads.delete(retire)};
      reads.add(retire);
    }
    ready.next();
    await unblock.wait;
    assert.throws(()=>contactReads(),/expired/);
    return true;
  },()=>{
    trace.push('cancel');
    assert.equal(contactReads(),undefined);
    unblock.next();
  });
  await ready.wait;
  const parallel=checkContact(bound('other'),performance.now()+2000,async()=>{
    const own=contactReads()!;
    await second.wait;
    assert.equal(contactReads(),own);
    assert.equal(own.size,0);
    return true;
  },()=>assert.fail());
  assert.equal(await running,false);
  second.next();
  assert.equal(await parallel,true);
  assert.deepEqual(trace,[...Array(20).fill('drop'),'cancel']);
  assert.equal(contactReads(),undefined);
});

test('injected transports do not opt in to out-of-order cancellation',async()=>{
  const success=await checkContact(async()=>({}),performance.now()-1,async()=>{
    assert.equal(contactReads(),undefined);
    return true;
  },()=>assert.fail());
  assert.equal(success,true);
});

test('an outstanding allow reply cannot release input after expiry, even on a later success',async()=>{
  const late=gate(),sent:string[]=[],phases:string[]=[];
  const log=receipt();
  const request=correlatedBrowserRequest(async(_method,p)=>{
    sent.push(String(p?.type));
    if(p?.type==='touchCancel'){
      assert.equal(contactReads(),undefined);
      late.next();
    }
    return {};
  },'stalled');
  const outcome=await dispatchBoundMouse(point,{
    request,touch:true,fresh:()=>true,recheck:async()=>true,beforeSend(){},
    async stage(k){
      phases.push(k);
      if(k==='allow')await late.wait;
      if(k==='cancel')return {cancel_observed:true};
      return true;
    },
  },log);
  assert.equal(outcome,'uncertain');
  assert.deepEqual(sent,['touchStart','touchCancel']);
  assert.deepEqual(phases,['arm','pressed','allow','cancel']);
  assert.equal(log.cancel_observed,true);
  assert.equal(log.trusted_click,false);
  assertContactAvailable(bound('stalled'));
});

test('a location-bound end releases ownership without confirming effects',async()=>{
  for(const mode of ['end','lost','bad-location','foreign','ack-only']){
    const key='terminal-'+mode;
    const send=correlatedBrowserRequest(async(_method,p)=>{
      if(mode==='lost'&&p?.type==='touchEnd')throw Error('lost');
      return {};
    },key);
    const log=receipt();
    const status=await dispatchBoundMouse(point,{
      request:send,touch:true,fresh:()=>true,beforeSend(){},recheck:async()=>true,
      async stage(k){
        if(k!=='finish'&&k!=='cancel')return true;
        return mode==='ack-only'?false:{contact_ended:true,pointer_type:mode==='foreign'?'mouse':'touch',
          x:mode==='bad-location'?44:point.x,y:point.y};
      },
    },log);
    assert.equal(status,'uncertain');
    assert.equal(log.trusted_click,false);
    assert.equal(log.click_without_ack,undefined);
    if(mode==='end'||mode==='lost'){
      assert.equal(log.contact_ended,true);
      assertContactAvailable(bound(key));
    }else assert.throws(()=>assertContactAvailable(bound(key)),UnresolvedBrowserContact);
  }
});

test('receipt, cancellation witness and terminal command stay independent',async()=>{
  for(const mode of ['clean','refuse','no-end','cancel','no-cancel','contradiction','lost-end','unknown','forged']){
    const key='case-'+mode;
    const sent:string[]=[];
    const request=correlatedBrowserRequest(async(_method,p)=>{
      sent.push(String(p?.type));
      if(mode==='cancel'&&p?.type==='touchCancel'||mode==='lost-end'&&p?.type==='touchEnd'||
         mode==='unknown'&&p?.type==='touchStart')throw Error('ack lost');
      return {};
    },key);
    const log=receipt();
    if(mode==='forged')log.cancel_observed=true;
    const outcome=await dispatchBoundMouse(point,{
      request,touch:true,fresh:()=>true,beforeSend(){},
      recheck:async()=>!['cancel','no-cancel','contradiction'].includes(mode),
      async stage(k){
        if(k==='arm')return mode!=='refuse';
        if(k==='finish')return mode==='clean'?ack:false;
        if(k==='cancel'){
          if(mode==='lost-end')return ack;
          if(mode==='cancel'||mode==='contradiction')return {cancel_observed:true,cleanup_click:mode==='contradiction'};
          return false;
        }
        return true;
      },
    },log);
    const blocked=['no-end','no-cancel','contradiction','unknown','forged'].includes(mode);
    assert.equal(log.contact_unresolved,blocked?true:undefined,mode);
    assert.equal(sent.length,mode==='refuse'?0:2,mode);
    if(blocked)assert.throws(()=>reserveContact(bound(key)),UnresolvedBrowserContact);
    else assertContactAvailable(bound(key));
    if(mode==='clean')assert.deepEqual(outcome,{event:'observed',elapsed:null});
    else assert.equal(outcome,mode==='refuse'?'refused':'uncertain');
    if(mode==='lost-end')assert.equal(log.click_without_ack,true);
    if(mode==='cancel')assert.equal(log.cancel_observed,true);
  }
});

test('a later binding waits after physical up and rechecks before arming',async()=>{
  const key='delayed-up';
  const previous=receipt();
  const result=await dispatchBoundMouse(point,{
    request:bound(key),touch:true,fresh:()=>true,beforeSend(){},recheck:async()=>true,
    async stage(phase){
      return phase==='finish'?{contact_ended:true,pointer_type:'touch',x:50,y:70}:true;
    },
  },previous);
  const start=performance.now();
  assert.equal(result,'uncertain');
  assert.equal(previous.contact_ended,true);
  assert.equal(previous.trusted_click,false);
  const calls:string[]=[];
  const log=receipt();
  const next=dispatchBoundMouse(point,{
    request:bound(key),touch:true,fresh:()=>true,beforeSend(){calls.push('send')},
    recheck:async()=>{calls.push('changed');return false},
    async stage(phase){calls.push(phase);return true},
  },log);
  assert.throws(()=>reserveContact(bound(key)),UnresolvedBrowserContact);
  assertContactAvailable(bound('another-target'));
  assert.equal(await next,'refused');
  assert.ok(performance.now()-start>=540);
  assert.deepEqual(calls,['changed']);
  assert.equal(log.press,'not_sent');
  assertContactAvailable(bound(key));
});

test('speculative reads never grant a release while the press is unverified',async()=>{
  for(const overlap of [true,false]){
    const trace:string[]=[];
    const request=correlatedBrowserRequest(async(_method,p)=>{trace.push(String(p?.type));return {}},'press-'+overlap);
    const log=receipt();
    const result=await dispatchBoundMouse(point,{
      request,touch:true,readOnlyRecheck:overlap,fresh:()=>true,beforeSend(){},
      recheck:async()=>{trace.push('read');return true},
      async stage(phase){
        trace.push(phase);
        if(phase==='pressed'){await Promise.resolve();trace.push('invalid');return false}
        if(phase==='cancel')return {cancel_observed:true};
        return true;
      },
    },log);
    assert.equal(result,'uncertain');
    assert.deepEqual(trace,['arm','touchStart','pressed',...(overlap?['read']:[]),'invalid','touchCancel','cancel']);
    assert.equal(log.cancel_observed,true);
  }
});

test('the optional second patch has predictable bounds and keeps the centered fallback',()=>{
  const center={x:74,y:107,width:500,height:320};
  const submit={...center,x:58,y:116};
  const shifted=optionTap(center,submit,126);
  assert.deepEqual(shifted,{...center,x:122});
  assert.equal(distantTaps(shifted,submit),true);
  assert.equal(distantTaps({...shifted,x:121},submit),false);
  assert.equal(distantTaps(shifted,{...submit,height:321}),false);
  assert.equal(optionTap(center,submit,110),center);
  assert.equal(optionTap(center,{...submit,x:74},126),center);
  assert.equal(optionTap(center,{...submit,x:149},126),center);
  assert.equal(optionTap(center,{...submit,y:180},126),center);
  assert.equal(optionTap(center,{...submit,x:90},126).x,26);
});

test('only a verified same-task, unscaled, distant tap can omit the wait',async()=>{
  const chain={};
  await Promise.all(['far','near','other','resize','uncertain','missing','zoom','scale'].map(async mode=>{
    const reads:string[]=[];
    const request=correlatedBrowserRequest(async method=>{
      reads.push(method);
      if(mode==='missing')throw Error('metrics unavailable');
      return {cssVisualViewport:{zoom:mode==='zoom'?.75:1,scale:mode==='scale'?2:1,clientWidth:400,clientHeight:300}};
    },'gap-'+mode);
    const start=performance.now();
    reserveContact(request)!(true,true,mode==='uncertain'?undefined:{chain,point});
    const next={chain:mode==='other'?{}:chain,point:{...point,x:mode==='near'?113:114,width:mode==='resize'?405:400}};
    const waiting=waitForContact(request,next);
    assert.ok(waiting);
    await waiting;
    assert.deepEqual(reads,['far','missing','zoom','scale'].includes(mode)?['Page.getLayoutMetrics']:[]);
    if(mode!=='far')assert.ok(performance.now()-start>=549);
  }));
});

test('mouse ownership spans arm through termination without creating a touch gap',async()=>{
  const key='mouse-operation',request=bound(key),other=bound(key),log=receipt();
  const seen:string[]=[];
  const result=await dispatchBoundMouse(point,{
    request,readOnlyRecheck:true,fresh:()=>true,beforeSend(){},
    async recheck(){seen.push('read');return true},
    async stage(k){
      assert.throws(()=>assertContactAvailable(other),e=>e instanceof UnresolvedBrowserContact&&e.active);
      assertContactOwner(request);
      assert.equal(!!contactReads(),k==='pressed'||k==='allow');
      seen.push(k);
      return k==='finish'?{event:'observed',trusted:true,x:point.x,y:point.y,elapsed:null}:true;
    },
  },log);
  assert.deepEqual(result,{event:'observed',elapsed:null});
  assert.deepEqual(seen,['arm','pressed','read','allow','finish']);
  assert.equal(log.trusted_click,true);
  assert.equal(waitForContact(other),undefined);
  assertContactAvailable(other);
});

test('a mouse terminal ACK alone cannot allow a subsequent contact, even across a reconnect',async()=>{
  for(const mode of ['end','ack','ambiguous','lost','lost-finish','malformed','foreign','wrong-place','cleanup','lost-cleanup','click','wrong-cleanup']){
    const key='mouse-termination-'+mode;
    const cleanup=mode.includes('cleanup')||mode==='click';
    const sent:string[]=[];
    const request=correlatedBrowserRequest(async(_,p)=>{
      sent.push(String(p?.type));
      if(p?.type==='mouseReleased'){
        assert.equal(p.x,cleanup?-8:point.x);
        if(mode==='lost'||mode==='lost-cleanup')throw Error('disconnected');
      }
      return {};
    },key);
    const log=receipt();
    const answer=await dispatchBoundMouse(point,{
      request,fresh:()=>true,beforeSend(){},recheck:async()=>!cleanup,
      async stage(k){
        if(k!=='cancel'&&k!=='finish')return true;
        if(mode==='lost-finish'&&k==='finish')throw Error('reply lost');
        if(mode==='ack')return false;
        if(mode==='lost')return {event:'observed',trusted:true,x:point.x,y:point.y,elapsed:null};
        return {contact_ended:mode==='malformed'?1:true,pointer_type:mode==='foreign'?'touch':'mouse',
          ...((cleanup&&mode!=='wrong-cleanup')||mode==='wrong-place'?{x:-8,y:-8}:{x:point.x,y:point.y}),
          ...(mode==='click'?{cleanup_click:true}:{}),
          ...(mode==='ambiguous'?{event:'observed',trusted:true,elapsed:null}:{})};
      },
    },log);
    assert.equal(answer,'uncertain',mode);
    assert.deepEqual(sent,['mousePressed','mouseReleased']);
    assert.equal(log.trusted_click,false);
    assert.equal(!!log.cleanup_click,mode==='click');
    assert.equal(!!log.click_without_ack,mode==='lost');
    assert.equal(log.release_acknowledged,!['lost','lost-cleanup'].includes(mode));
    const ended=['end','lost-finish','cleanup','lost-cleanup','click'].includes(mode);
    assert.equal(!!log.contact_ended,ended,mode);
    if(ended||mode==='lost'){
      assertContactAvailable(bound(key));
      assert.equal(log.contact_unresolved,undefined);
    }else{
      assert.equal(log.contact_unresolved,true);
      assert.throws(()=>reserveContact(bound(key)),e=>e instanceof UnresolvedBrowserContact&&!e.active);
      assert.throws(()=>assertContactOwner(request),UnresolvedBrowserContact);
    }
  }
});

test('a delayed mouse authorization cannot outlive the armed observer or trigger a second release',async()=>{
  const late=gate(),sent:string[]=[],key='late-mouse',log=receipt();
  const request=correlatedBrowserRequest(async(_,p)=>{
    sent.push(String(p?.type));
    if(p?.type==='mouseReleased'){
      assert.equal(contactReads(),undefined);
      assert.equal(p.x,-8);
      late.next();
    }
    return {};
  },key);
  const result=await dispatchBoundMouse(point,{
    request,fresh:()=>true,beforeSend(){},recheck:async()=>true,
    async stage(k){
      if(k==='allow'){
        await late.wait;
        assert.throws(()=>contactReads(),/expired/);
      }
      if(k==='cancel')return {contact_ended:true,pointer_type:'mouse',x:-8,y:-8};
      return true;
    },
  },log);
  assert.equal(result,'uncertain');
  assert.equal(log.release,'cleanup');
  assert.equal(log.contact_ended,true);
  assert.deepEqual(sent,['mousePressed','mouseReleased']);
  assertContactAvailable(bound(key));
});
