// Keep both coordinates in one unscaled viewport. A wide margin over
// Chromium's repeated-tap radius leaves adjacent controls on the slow path.
export function distantTaps(a, b) {
    return a.width === b.width && a.height === b.height &&
        Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 64;
}
// Only for repeated actions on the same plain numeric button. Both patches
// must fit its original box, even after rounding a fractional CSS center.
// This function is also serialized into the isolated world.
export function repeatedTap(center, width, attempt) {
    if (!Number.isFinite(width) || width < 85 || !Number.isSafeInteger(attempt) || attempt < 1 ||
        center.x < 42 || center.x + 42 >= center.width)
        return center;
    return { ...center, x: center.x + (attempt % 2 ? -32 : 32) };
}
// Shared with the isolated renderer. Only a single plain text row can
// expose this extra patch. Preserve its original centered proof as well.
export function optionTap(center, submit, width) {
    if (center.width !== submit.width || center.height !== submit.height ||
        Math.abs(center.y - submit.y) >= 64 || Math.abs(center.x - submit.x) >= 64)
        return center;
    const x = submit.x + (center.x >= submit.x ? 64 : -64);
    if (Math.abs(x - center.x) > Math.min(48, width / 2 - 10) || x < 8 || x + 8 >= center.width)
        return center;
    return { ...center, x };
}
// The renderer and the host inspect the same patch. A valid center alone
// does not rule out a neighboring target or a pointer-transparent cover.
export const tapOffsets = Object.freeze([-6, 0, 6].flatMap(dx => [-6, 0, 6].map(dy => Object.freeze([dx, dy]))));
export const tapAreaSource = String.raw `(el,p)=>{
  const b=el.getBoundingClientRect();
  if(!p||visualViewport.scale!==1||b.width<18||b.height<18||
     Math.min(p.x-b.left,b.right-p.x,p.y-b.top,b.bottom-p.y)<7)return false;
  for(let n=el;n;n=n.parentElement)
    if(n.getAnimations().length||getComputedStyle(n).touchAction==='none')return false;
  return ${JSON.stringify(tapOffsets)}.every(([dx,dy])=>document.elementFromPoint(p.x+dx,p.y+dy)===el);
}`;
// Single primary contact on an isolated board or final button. Only a full tap
// followed by its matching compatibility events can advance the plan.
// Cancellation evidence is independent of the command acknowledgement.
export const tapSource = String.raw `(el,p,current,onClick)=>{
  const expected=['pointerdown','touchstart','pointerup','touchend','mousedown','mouseup','click'];
  const watched=[...expected,'pointercancel','touchcancel','pointermove','touchmove','contextmenu','auxclick','dblclick'];
  let active=false,allowed=false,bad=false,clicked=false,cancelled=false,interrupted=false;
  let i=0,pointer,timer,expiry,ending=false,ended=false,ambiguous=false;
  const opts={capture:true,passive:false};
  const close=()=>{
    if(!active)return;
    active=false;
    clearTimeout(timer);
    for(const t of watched)window.removeEventListener(t,record,true);
  };
  const at=q=>q.clientX===p.x&&q.clientY===p.y;
  const contact=(e,down)=>{
    const t=e.changedTouches[0];
    return e.changedTouches.length===1&&t.target===el&&t.identifier===0&&at(t)&&
      e.touches.length===Number(down)&&e.targetTouches.length===Number(down)&&
      (!down||e.touches[0].identifier===t.identifier&&at(e.touches[0]));
  };
  const matches=e=>e.isPrimary&&e.pointerType==='touch'&&e.pointerId===pointer&&at(e);
  function record(e){
    if(!active)return;
    const type=e.type;
    if(e.isTrusted&&type==='click')clicked=true;
    let valid=false;
    try{
      // Physical termination and application success are separate facts.
      // A trusted end can arrive after expiry or during a layout change.
      // Never infer it from an ACK or from a compatibility mouse event.
      if(e.isTrusted&&pointer!==undefined){
        if(type==='pointerdown'||type==='touchstart'&&i!==1)ambiguous=true;
        if(i===2&&allowed&&type==='pointerup'&&e.target===el&&matches(e)&&e.buttons===0)ending=true;
        if(ending&&type==='touchend'&&e.target===el&&contact(e,false))ended=true;
      }
      if(i===2&&!bad&&e.isTrusted&&e.target===el&&type==='pointercancel'&&matches(e)){
        interrupted=true;
        bad=true;
        return;
      }
      if(e.isTrusted&&e.target===el&&type==='touchcancel'&&interrupted&&contact(e,false)){
        cancelled=true;
        bad=true;
        return;
      }
      if(type==='pointermove'&&i===0&&e.isTrusted&&e.pointerType==='mouse'&&e.buttons===0)return;
      valid=e.isTrusted&&!bad&&e.target===el&&type===expected[i]&&
        performance.now()<expiry&&(i<2||allowed)&&
        !e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&current(type);
      if(valid&&(i===1||i===3))valid=contact(e,i===1);
      else if(valid){
        if(i===0){
          pointer=e.pointerId;
          expiry=Math.min(expiry,performance.now()+350);
        }
        valid=e.button===0&&e.buttons===(i===0||i===4?1:0)&&at(e);
        if(i===0||i===2)valid=valid&&Number.isSafeInteger(pointer)&&pointer>0&&matches(e);
        if(i>=4)valid=valid&&e.detail===1&&e.sourceCapabilities?.firesTouchEvents===true;
        if(i===6)valid=valid&&e.pointerType==='touch'&&e.pointerId===pointer;
      }
    }catch{valid=false}
    if(!valid){
      bad=true;
      if(e.isTrusted&&(type==='click'||type==='contextmenu'||type==='auxclick'||type==='dblclick'||
          type==='mousedown'||type==='mouseup'||type==='touchend'||type==='touchstart')){
        if(e.cancelable)e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
    i++;
    if(i===expected.length)onClick();
  }
  return phase=>{
    if(phase==='arm'){
      if(active||i||!current())return false;
      active=true;
      expiry=performance.now()+1500;
      for(const t of watched)window.addEventListener(t,record,opts);
      timer=setTimeout(close,3000);
      return true;
    }
    if(phase==='cancel'||phase==='finish'){
      if(!active)return false;
      const complete=allowed&&!bad&&i===expected.length;
      close();
      if(complete)return {event:'observed',trusted:true,pointer_type:'touch',x:p.x,y:p.y,elapsed:null};
      if(phase==='cancel'&&clicked&&(!ended||ambiguous))return {cleanup_click:true};
      if(phase==='cancel'&&cancelled&&!ambiguous)return {cancel_observed:true};
      if(ended&&!ambiguous)return {contact_ended:true,pointer_type:'touch',x:p.x,y:p.y};
      return false;
    }
    if(!active||bad||allowed||i!==2||performance.now()>=expiry||!current())return false;
    if(phase==='pressed')return true;
    if(phase!=='allow')return false;
    allowed=true;
    return true;
  };
}`;
// A terminal contact follows a mouse gesture. Keep its own delivery path,
// since the button need not be a sibling of the gesture surface.
export const terminalContactSource = String.raw `(button,p,current,onClick)=>{
  const chain=[];
  for(let n=button;n;n=n.parentNode)chain.push(n);
  if(chain.length<4||chain.length>12||chain.at(-1)!==document||
    !(button instanceof HTMLButtonElement)||button.childElementCount||!p||
    !Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y))throw Error();
  const linked=()=>chain.every((n,i)=>i===0||chain[i-1].parentNode===n);
  const clear=()=>{
    if(!linked()||button.childElementCount||button.disabled||
       button.closest('form,a,[contenteditable],[inert],[hidden],[aria-disabled=true],[aria-hidden=true]')||
       button.matches('[command],[commandfor],[popovertarget],[form],[formaction],[formtarget]')||
       visualViewport.scale!==1||window.scrollX||window.scrollY)return false;
    const rect=button.getBoundingClientRect();
    if(rect.width<18||rect.height<18||p.x-rect.left<7||rect.right-p.x<7||p.y-rect.top<7||rect.bottom-p.y<7)return false;
    for(const el of chain.slice(0,-1)){
      const s=getComputedStyle(el);
      if(el.shadowRoot||el.getAnimations().length||s.pointerEvents==='none'||s.opacity!=='1'||
         s.visibility!=='visible'||s.transform!=='none'||s.clipPath!=='none'||s.filter!=='none'||
         s.maskImage!=='none'||s.touchAction==='none')return false;
    }
    for(const dx of [-6,0,6])for(const dy of [-6,0,6])
      if(document.elementFromPoint(p.x+dx,p.y+dy)!==button)return false;
    return true;
  };
  if(!clear())throw Error();
  return {depth:()=>clear()?chain.length:0,node:i=>linked()?chain[i]:null,point:()=>clear()?p:null,
    dispatch:(${tapSource})(button,p,()=>clear()&&current(),onClick)};
}`;
