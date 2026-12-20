import { mouseSource } from './browserMouse.js';
// Retain the original DOM identities in the isolated world. No selectors
// from the page, no application model, no writing geometry to the DOM.
export const placementWorld = String.raw `(q,label,valid,clean,same,hit,identify,contactFactory)=>{
  const one=s=>{const a=document.querySelectorAll(s);return a.length===1?a[0]:null};
  const html=q.kind==='inside',submit=q.submit!=='none',button=one('button');
  const surface=html?button?.previousElementSibling:one('svg');
  if(!surface||!button||surface.parentNode!==button.parentNode||html&&!surface.matches('div,section')||
     surface.childElementCount<2||surface.childElementCount>10)return null;
  const group=surface.parentElement,children=[...surface.children];
  const rect=n=>{const {x,y,width:w,height:h}=n.getBoundingClientRect();return {x,y,w,h}};
  const rgb=value=>{
    const m=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
    if(!m)throw Error();
    return Number(m[1])*65536+Number(m[2])*256+Number(m[3]);
  };
  const unsafe='[hidden],[inert],[disabled],[aria-disabled=true],[aria-hidden=true],[aria-busy=true],[contenteditable],[draggable=true],[onclick],[onmousedown],[role],[aria-label],[aria-labelledby],a,form,dialog,summary';
  const clear=n=>{
    if(n.closest(unsafe)||!n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return false;
    for(let k=n;k;k=k.parentElement){
      const s=getComputedStyle(k);
      if(k.shadowRoot||s.opacity!=='1'||s.transform!=='none'&&(html||k!==n||!pieces.includes(n))||
        s.translate!=='none'||s.rotate!=='none'||s.scale!=='none'||s.clipPath!=='none'||s.filter!=='none'||
        s.maskImage!=='none'||s.mixBlendMode!=='normal'||k.getAnimations().length||
        /captcha|verification|验证码/iu.test(k.id+' '+k.getAttribute('class')))return false;
    }
    const s=getComputedStyle(n);
    return s.pointerEvents!=='none'&&s.backgroundImage==='none'&&s.boxShadow==='none'&&
      !['wait','not-allowed'].includes(s.cursor)&&['::before','::after'].every(k=>['none','normal','""'].includes(getComputedStyle(n,k).content));
  };
  const path=[group];
  for(let k=group.parentElement;k;k=k.parentElement)path.push(k);
  path.push(document);
  if(path.length>12)return null;
  let bins,pieces;
  if(html){
    if(children.length!==2||children.some(n=>!n.matches('div,span')||n.childElementCount||
      !/^[\p{L}\p{N}]{0,2}$/u.test(clean(n.textContent))))return null;
    const [a,b]=children.slice().sort((a,b)=>rect(a).w-rect(b).w);
    pieces=[a];bins=[b];
  }else{
    if(children.some(n=>!n.matches('rect,circle,polygon')||n.childNodes.length))return null;
    bins=children.filter(n=>getComputedStyle(n).fill==='none').sort((a,b)=>rect(a).x-rect(b).x);
    pieces=children.filter(n=>!bins.includes(n));
  }
  const nodes=[...pieces,...bins,surface,button,...path];
  const linked=()=>path.every((n,i)=>(i?path[i-1]:surface).parentNode===n)&&
    button.parentElement===group&&same(children,[...surface.children]);
  const paint=n=>{
    const s=getComputedStyle(n),r=rect(n);
    if(html){
      if(s.position!=='absolute'||s.borderTopStyle!=='solid'||s.borderRadius!=='0px'||
         !['Left','Right','Bottom'].every(k=>s['border'+k]===s.borderTop)||
         ![1,2,3].includes(parseFloat(s.borderTopWidth)))throw Error();
      return {...r,kind:'box',rgb:rgb(s.backgroundColor),text:clean(n.innerText),border:s.borderTop};
    }
    const t=n.getScreenCTM();
    if(!t||t.a!==1||t.b!==0||t.c!==0||t.d!==1||s.strokeDasharray!=='none'||
       s.strokeOpacity!=='1'||s.fillOpacity!=='1'||s.vectorEffect!=='none'||s.markerStart!=='none'||
       s.markerMid!=='none'||s.markerEnd!=='none')throw Error();
    if(n.matches('rect')&&(parseFloat(s.rx)||parseFloat(s.ry)||n.rx.baseVal.value||n.ry.baseVal.value))throw Error();
    if(bins.includes(n)){
      if(!n.matches('rect')||s.fill!=='none'||rgb(s.stroke)!==0||![1,2,3].includes(parseFloat(s.strokeWidth)))throw Error();
      return {...r,stroke:parseFloat(s.strokeWidth)};
    }
    if(s.stroke!=='none')throw Error();
    if(n.matches('polygon')){
      const a=Array.from(n.points,p=>[p.x+t.e,p.y+t.f]).sort((a,b)=>a[0]-b[0]);
      if(a.length!==3||Math.abs(a[1][0]-r.x-r.w/2)>.01||Math.abs(a[1][1]-r.y)>.01||
        a[0][1]!==a[2][1]||Math.abs(a[0][1]-r.y-r.h)>.01)throw Error();
    }
    return {...r,kind:n.matches('circle')?'circle':n.matches('rect')?'rectangle':'triangle',rgb:rgb(s.fill)};
  };
  const scene=()=>{
    if(!valid()||!linked()||scrollX||scrollY||visualViewport.scale!==1||
       document.querySelector('base,iframe,embed,object,form,a[href],input,textarea,select,[contenteditable],[role=button]')||
       (html?button.previousElementSibling!==surface:one('svg')!==surface)||one('button')!==button||
       ![...children,surface,button].every(clear)||identify(button)!=='button'||button.childElementCount||
       button.getAttribute('command')!==null||clean(button.innerText)!==clean(button.textContent)||
       (submit?clean(button.innerText)!==label:!/^(Submit|Check|提交|核对)$/u.test(clean(button.innerText)))||
       getComputedStyle(button).textTransform!=='none')throw Error();
    const end=hit(button,'button')?.proof;
    if(!end?.point||end.pageOffset)throw Error();
    return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,surface:rect(surface),
      pieces:pieces.map(paint),bins:bins.map(paint),end,caption:clean(button.innerText)};
  };
  const initial=scene(),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  let fixed=initial,active,invalid=false,timer,pointer,expected,at,order=0,closed=false;
  const notice=changes=>{
    for(const m of changes){
      if(!active||m.target!==pieces[active.id]||m.type!=='attributes'||
         !(html?['class','style'].includes(m.attributeName):['transform','x','y','cx','cy','points'].includes(m.attributeName)))
        invalid=true;
    }
  };
  const observer=new MutationObserver(notice);
  observer.observe(group,{subtree:true,attributes:true,characterData:true,childList:true});
  const read=()=>{
    notice(observer.takeRecords());
    if(invalid||closed)throw Error();
    const b=scene();
    if(!active)return eq(b,fixed)?b:null;
    const id=active.id,v=b.pieces[id],f=fixed.pieces[id];
    const rest=b.pieces.slice();rest[id]=f;
    if(!eq({...b,pieces:rest},fixed)||!eq({...v,x:f.x,y:f.y,w:f.w,h:f.h},f)||
       Math.abs(v.w-f.w)>.001||Math.abs(v.h-f.h)>.001)return null;
    return b;
  };
  const current=()=>!!read()&&!active;
  const types=['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup','pointercancel','dragstart','click','auxclick','contextmenu'];
  const stop=()=>{
    clearTimeout(timer);
    for(const t of types)window.removeEventListener(t,record,true);
    active=expected=undefined;
  };
  function record(e){
    try{
      const a=expected;
      if(!active||!a||invalid||!e.isTrusted||!a.types.length||a.types[0]!==e.type||
         e.clientX!==a.p.x||e.clientY!==a.p.y||e.buttons!==(a.phase==='up'?0:1)||
         e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||!surface.contains(e.target)||
         a.phase!=='move'&&e.target!==pieces[active.id]||!valid()||!linked())throw Error();
      if(e.type.startsWith('pointer')){
        if(a.phase==='down')pointer=e.pointerId;
        if(e.pointerType!=='mouse'||!e.isPrimary||pointer!==e.pointerId||e.button!==(a.phase==='move'?-1:0))throw Error();
      }else if(e.button!==0||e.detail!==0)throw Error();
      if(a.phase!=='move'&&!eq(read(),a.board))throw Error();
      a.types.shift();
    }catch{
      invalid=true;
      if(e.isTrusted&&(e.type.endsWith('down')||e.type==='click'||e.type==='contextmenu'||e.type==='auxclick')){
        e.preventDefault();e.stopImmediatePropagation();
      }
    }
  }
  const arm=(phase,p,b)=>{
    if(!b||expected?.types.length||invalid||!surface.contains(document.elementFromPoint(p.x,p.y)))return false;
    expected={phase,p,board:b,types:['pointer'+phase,'mouse'+phase]};
    return true;
  };
  const contact=submit&&contactFactory&&contactFactory(button,initial.end.point,current,()=>null);
  const mouse=contact?contact.dispatch:submit&&(${mouseSource})(button,initial.end.point,current,()=>null);
  return {
    sample:()=>read(),plannedNode:i=>nodes[i],
    pathSize:()=>linked()?path.length:0,pathNode:i=>linked()?path[i]:null,
    start(step,id,p){
      if(step!==order||!current()||document.elementFromPoint(p.x,p.y)!==pieces[id])return false;
      active={id};at=p;
      for(const t of types)window.addEventListener(t,record,true);
      timer=setTimeout(()=>{invalid=true;stop()},6000);
      return arm('down',p,fixed);
    },
    check(){return active&&expected&&!expected.types.length&&expected.phase!=='up'?read():null},
    next(p,b){
      if(!active||!expected||expected.phase==='up'||!eq(b,read()))return false;
      at=p;
      return arm('move',p,b);
    },
    allow(b){return active&&expected?.phase==='move'&&eq(b,read())&&arm('up',at,b)},
    finish(b){
      if(!active||expected?.phase!=='up'||expected.types.length||!eq(b,read()))return false;
      fixed=b;order++;stop();return true;
    },
    contact,mouse:phase=>mouse(phase),
    close(){closed=true;observer.disconnect();stop();if(mouse)mouse('cancel')}
  };
}`;
