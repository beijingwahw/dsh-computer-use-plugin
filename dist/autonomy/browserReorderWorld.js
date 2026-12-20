import { mouseSource } from './browserMouse.js';
// The widget owns the DOM. The isolated world only observes the original nodes,
// measures their slots, and monitors a single trusted pointer stream.
export const reorderWorld = String.raw `(q,label,valid,clean,same,hit,identify,contactFactory)=>{
  const one=s=>{const a=document.querySelectorAll(s);return a.length===1?a[0]:null};
  const list=one('.ui-sortable'),submit=q.kind==='sort'&&q.submit!=='none';
  const button=submit&&one('button');
  const disabled='[hidden],[inert],[disabled],[aria-disabled=true],[aria-hidden=true],[aria-busy=true],.ui-sortable-disabled';
  const unsafe='form,a,button,input,textarea,select,label,[role],[tabindex],[contenteditable],[draggable=true],[onclick],[onmousedown],[aria-label],[aria-labelledby]';
  if(!list||!list.matches('ul,ol')||list.closest(unsafe)||list.children.length<2||list.children.length>16||
     submit&&(!button||identify(button)!=='button'||button.childElementCount||
       button.hasAttribute('command')||button.closest('a,form,[contenteditable]')))return null;
  const items=[...list.children];
  const texts=items.map(el=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let t,found;
    while(t=walker.nextNode())if(clean(t.data)){
      if(found)return null;
      found=t;
    }
    return found;
  });
  if(texts.some(t=>!t))return null;
  const names=texts.map(t=>clean(t.data));
  const descendants=el=>[...el.querySelectorAll('*')];
  const fixed=items.map(descendants);
  const viewport=()=>[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio];
  const original=viewport();
  const visible=e=>!e.closest(disabled)&&e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const box=e=>{
    const {x,y,width,height}=e.getBoundingClientRect();
    return {x,y,width,height};
  };
  const slots=items.map(box);
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const facts=()=>valid()&&same(original,viewport())&&!scrollX&&!scrollY&&one('.ui-sortable')===list&&
    !list.closest(unsafe+','+disabled)&&getComputedStyle(list).direction==='ltr'&&
    (!submit||one('button')===button&&identify(button)==='button'&&!button.childElementCount&&
      !button.hasAttribute('command')&&!button.closest('a,form,[contenteditable]')&&clean(button.innerText)===label&&visible(button))&&
    items.every((e,i)=>e.parentElement===list&&e.matches('li.ui-sortable-handle')&&visible(e)&&
      !e.matches(unsafe)&&!e.querySelector(unsafe)&&same(descendants(e),fixed[i])&&
      fixed[i].every(c=>c.matches('div,span,b,strong,em,i')&&!c.shadowRoot)&&
      e.contains(texts[i])&&visible(texts[i].parentElement)&&clean(texts[i].data)===names[i]&&
      clean(e.innerText)===names[i]&&clean(e.textContent)===names[i]&&
      getComputedStyle(e).transform==='none'&&!e.shadowRoot);
  if(!facts())return null;
  const hits=items.map(e=>hit(e,'sortable')?.proof);
  const end=submit?hit(button,'button')?.proof:null;
  if(hits.some(h=>!h?.point)||submit&&!end?.point)return null;
  const leaves=items.map((e,i)=>document.elementFromPoint(hits[i].point.x,hits[i].point.y));
  let order=items.map((_,i)=>i);
  const current=(paint=true)=>facts()&&same([...list.children],order.map(i=>items[i]))&&
    order.every((id,k)=>{
      const el=items[id],p=hits[k].point;
      return eq(box(el),slots[k])&&!el.matches('.ui-sortable-helper,.ui-sortable-placeholder')&&
        (!paint||eq(hit(el,'sortable')?.proof,hits[k])&&document.elementFromPoint(p.x,p.y)===leaves[id]);
    })&&(!paint||!submit||eq(hit(button,'button')?.proof,end));
  if(!current())return null;
  const pins=[list,...(submit?[button]:[]),...items,...leaves,...texts];
  const contact=button&&contactFactory&&contactFactory(button,end.point,()=>current(),()=>null);
  const mouse=contact?contact.dispatch:button&&(${mouseSource})(button,end.point,()=>current(),()=>null);
  const types=['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup','pointercancel','click'];
  let pending,armed,expires,timer,bad,pointer;
  function stop(){
    for(const t of types)window.removeEventListener(t,record,true);
    clearTimeout(timer);
    pending=armed=null;
  }
  function slot(){
    if(!facts()||!pending||bad||performance.now()>=expires)return -1;
    const {from}=pending,source=items[order[from]],nodes=[...list.children];
    const ph=nodes.filter(e=>e.matches('.ui-sortable-placeholder'));
    if(ph.length!==1||!source.matches('.ui-sortable-helper')||nodes.length!==order.length+1||
       !same(nodes.filter(e=>e!==ph[0]),order.map(id=>items[id])))return -1;
    const placed=nodes.filter(e=>e!==source);
    if(!placed.every((e,i)=>eq(box(e),slots[i])))return -1;
    const top=document.elementFromPoint(armed.x,armed.y);
    return source.contains(top)?placed.indexOf(ph[0]):-1;
  }
  function record(e){
    const a=armed;
    try{
      if(!e.isTrusted||!a||e.type!==a.types[0]||e.clientX!==a.x||e.clientY!==a.y||
         e.buttons!==(a.phase==='up'?0:1)||e.ctrlKey||e.shiftKey||e.altKey||e.metaKey||
         performance.now()>=expires||!valid())throw Error();
      if(e.type.startsWith('pointer')){
        if(e.pointerType!=='mouse'||!e.isPrimary)throw Error();
        if(a.phase==='down')pointer=e.pointerId;
        if(e.pointerId!==pointer)throw Error();
      }
      const el=items[order[pending.from]];
      if(a.phase==='down'&&(!current()||!el.contains(e.target))||
        a.phase==='up'&&(slot()!==pending.to||!list.contains(e.target))||
        a.phase==='move'&&!list.contains(e.target))throw Error();
      a.types.shift();
    }catch{
      bad=true;
      // Suppress an invalid start. Do not strand the widget by swallowing its release.
      if(e.isTrusted&&(e.type.endsWith('down')||e.type==='click')){e.preventDefault();e.stopImmediatePropagation()}
    }
  }
  function arm(phase,x,y){
    if(!pending||bad||armed?.types.length||performance.now()>=expires)return false;
    armed={phase,x,y,types:['pointer'+phase,'mouse'+phase]};
    return true;
  }
  return {
    sample:()=>({names,slots,hits,end}),
    plannedNode:i=>pins[i],
    current:()=>current(),
    start(from,to){
      if(pending||!current())return false;
      bad=false;
      expires=performance.now()+2000;
      timer=setTimeout(stop,3000);
      pending={from,to};
      for(const t of types)window.addEventListener(t,record,true);
      const p=hits[from].point;
      return arm('down',p.x,p.y);
    },
    move(x,y){
      return armed&&(armed.phase==='down'?current():slot()>=0)&&
        list.contains(document.elementFromPoint(x,y))&&arm('move',x,y);
    },
    slot:()=>armed?.phase==='move'&&!armed.types.length?slot():-1,
    releaseAt(x,y){return slot()===pending.to&&arm('up',x,y)},
    finish(){
      if(bad||armed?.phase!=='up'||armed.types.length||performance.now()>=expires)return null;
      const {from,to}=pending;
      stop();
      order.splice(to,0,...order.splice(from,1));
      return current(false)?order:null;
    },
    settled:()=>current(false),
    contact,mouse:phase=>mouse(phase),
    close(){stop();if(mouse)mouse('cancel')}
  };
}`;
