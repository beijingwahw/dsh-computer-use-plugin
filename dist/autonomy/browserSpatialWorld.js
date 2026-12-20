// Runs in the isolated world. The host chooses the path. The page contributes
// geometry only, never handlers to invoke, node names to follow or selectors.
export const spatialSource = String.raw `(op,button,current)=>{
  const svg=document.querySelector('svg');
  if(!svg || !(button instanceof HTMLButtonElement) || button.childNodes.length!==1 ||
     button.firstChild.nodeType!==3 || button.matches('[title],[aria-label],[onclick],[is]'))return null;
  const originals=[...svg.children];
  const move=op==='move'||op==='place',draw=['horizontal','vertical','ring'].includes(op);
  const target=op==='place'?originals.find(n=>n.localName==='circle'):move?originals[0]:svg;
  if(!target)return null;
  if(op==='place' && originals.indexOf(target)<originals.length-1){
    const above=originals[originals.length-1];
    if(above.localName!=='rect'||getComputedStyle(above).fill!=='none')return null;
  }
  const block='[aria-hidden=true],[aria-disabled=true],[inert],[hidden],[aria-busy=true],[contenteditable],a,button,summary,form,[role=button],[role=link]';
  const unique=()=>document.querySelectorAll('svg').length===1 && document.querySelector('svg')===svg &&
    document.querySelectorAll('button').length===1 && document.querySelector('button')===button &&
    !document.querySelector('base,iframe,object,embed,form,input,select,textarea,[contenteditable],a[href],dialog[open],[role=button]:not(button)') &&
    !svg.closest(block) && !svg.querySelector('a,[tabindex],[role],[onclick],[onmousedown],[onpointerdown]') &&
    [svg,...originals].every(n=>n && !/captcha|verification|验证码/iu.test([n.id,n.getAttribute('aria-label'),n.getAttribute('class')].join(''))) &&
    !scrollX && !scrollY && visualViewport.scale===1;
  const rect=n=>{const {x,y,width:w,height:h}=n.getBoundingClientRect();return {x,y,w,h};};
  const clear=n=>{
    const st=getComputedStyle(n);
    return n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}) &&
      !n.shadowRoot && !n.matches('[hidden],[aria-hidden=true],[inert]') && st.opacity==='1' &&
      st.clipPath==='none' && st.filter==='none' && st.maskImage==='none' &&
      st.mixBlendMode==='normal' && !n.getAnimations().length;
  };
  const transform=(el,x,y)=>{
    const m=el.getScreenCTM();
    const p=new DOMPoint(x,y).matrixTransform(m);
    return {x:p.x,y:p.y};
  };
  const item=n=>{
    if(!n || !clear(n) || n.children.length || !['circle','line','rect','polygon'].includes(n.localName))return null;
    const s=getComputedStyle(n),m=n.getScreenCTM();
    const outline=op==='place' && n.localName==='rect' && s.fill==='none';
    if(!m || m.a<=0 || m.d<=0 || m.a!==m.d || m.b!==0 || m.c!==0 ||
       s.pointerEvents==='none' || n.localName==='line' && (s.stroke==='none'||s.strokeOpacity!=='1') ||
       op==='place' && n.localName==='rect' && (n.rx.baseVal.value || n.ry.baseVal.value ||
         parseFloat(s.rx)>0 || parseFloat(s.ry)>0) ||
       outline && (s.stroke==='none'||s.strokeOpacity!=='1') ||
       !outline && n.localName!=='line' && (s.fill==='none'||s.fillOpacity!=='1'||!s.fill.startsWith('rgb(')))return null;
    const rgb=s.fill.match(/\d+/g)?.map(Number);
    const mark={...rect(n),kind:n.localName,blue:!!rgb && rgb[2]>rgb[0]+55 && rgb[2]>rgb[1]+40};
    if(n.localName==='line')mark.ends=[1,2].map(i=>transform(n,n['x'+i].baseVal.value,n['y'+i].baseVal.value));
    return mark;
  };
  if(!unique() || !originals.length || originals.length>5)return null;
  const marks=originals.map(item);
  if(marks.some(m=>!m))return null;
  const box=rect(svg),width=innerWidth,height=innerHeight;
  const signature=n=>{
    const s=getComputedStyle(n);
    return [n.id,s.fill,s.stroke,s.strokeWidth,n.getAttribute('points'),n.getAttribute('class'),n.parentNode];
  };
  const fixed=originals.map(signature);
  const initialStyle=[getComputedStyle(svg).backgroundColor,getComputedStyle(svg).backgroundImage];
  const mapping=()=>{
    const {a,b,c,d,e,f}=svg.getScreenCTM();
    return [devicePixelRatio,a,b,c,d,e,f];
  };
  const initialMap=mapping();
  const view=[...Object.values(box),innerWidth,innerHeight,devicePixelRatio,svg.parentNode,button.parentNode];
  const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i]);
  const fresh=(started=false)=>{
    if(!unique()||!current()||!same(initialMap,mapping())||!same(initialStyle,[getComputedStyle(svg).backgroundColor,getComputedStyle(svg).backgroundImage]) ||
       !same(view,[...Object.values(rect(svg)),innerWidth,innerHeight,devicePixelRatio,svg.parentNode,button.parentNode]) ||
       !started && svg.children.length!==originals.length || svg.children.length>originals.length+3)return false;
    for(let n=svg;n;n=n.parentElement){
      if(!clear(n)||getComputedStyle(n).transform!=='none')return false;
    }
    return originals.every((n,i)=>{
      if(svg.children[i]!==n || !same(fixed[i],signature(n)))return false;
      const now=item(n),was=marks[i];
      if(!now || Math.abs(now.w-was.w)>.05||Math.abs(now.h-was.h)>.05)return false;
      return move && n===target && started || JSON.stringify(now)===JSON.stringify(was);
    });
  };
  if(!fresh())return null;
  let path,spent=false,invalid=false,phase=0,idx=0,pointer,active=false,timer,locked,extras,observed=0;
  const types=['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup','click','pointercancel','dragstart'];
  const onBoard=p=>svg.contains(document.elementFromPoint(p.x,p.y));
  let intended,hitNode,refining=false;
  const ancestors=[];
  for(let n=svg.parentElement;n;n=n.parentElement)ancestors.push(n);
  ancestors.push(document);
  const linked=()=>ancestors.every((n,i)=>(i?ancestors[i-1]:svg).parentNode===n);
  const replacementHit=p=>{
    const n=document.elementFromPoint(p.x,p.y);
    // The observed marker or a verified joining segment can cover the
    // underlying hit. Only the board owns a handler in replacement mode.
    return n===hitNode||extras.includes(n)?n:null;
  };
  let replacement,strict=false;
  const canRefine=p=>strict&&!active&&spent&&!refining&&!move&&!draw&&path?.length===1&&
    observed===5&&verified()&&linked()&&!!replacementHit(p)&&
    (hitNode===svg||originals.includes(hitNode))&&Math.hypot(p.x-path[0].x,p.y-path[0].y)<=3;
  const sameHit=(a,b)=>onBoard(a) && onBoard(b) &&
    document.elementFromPoint(a.x,a.y)===document.elementFromPoint(b.x,b.y);
  const stream=e=>{
    if(!active)return;
    if(phase===0 && e.type.endsWith('move') && !e.buttons)return;
    if(e.type==='click' && phase===6 && path.length>1 && e.isTrusted && svg.contains(e.target)){
      invalid=true;
      // A browser may synthesize a click after a drag. Never let a drag
      // authorize an additional click on the board.
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const p=path[idx],kind=['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup','click'][phase];
    const ok=!invalid && e.isTrusted && e.type===kind && e.clientX===p?.x && e.clientY===p?.y &&
      svg.contains(e.target) && (phase>1 || !move || e.target===target) && !e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey &&
      e.buttons===(phase<4?1:0) && (phase===2 || phase===3 || e.button===0) &&
      (!(phase===0||phase===2||phase===4) || e.isPrimary && e.pointerType==='mouse' && (phase===0 || pointer===e.pointerId)) &&
      (refining?verified()&&linked()&&replacement===e.target&&replacementHit(p)===replacement:fresh(!strict&&phase>=2)) && onBoard(p) && (!intended || sameHit(intended,p));
    if(!ok){
      invalid=true;
      if(e.cancelable)e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if(!phase)pointer=e.pointerId;
    phase++;
    if(phase===2||phase===4){
      if(idx+1<path.length){idx++;phase=2;}
      else phase=4;
    }
    observed++;
  };
  const close=()=>{
    clearTimeout(timer);
    for(const k of types)window.removeEventListener(k,stream,true);
    active=false;
  };
  const sample=()=>{
    if(!fresh(true))return null;
    const added=[...svg.children].slice(originals.length);
    if(added.some(n=>n.children.length||!clear(n)))return null;
    if(move){
      const b=rect(target);
      if(added.length || document.elementFromPoint(b.x+b.w/2,b.y+b.h/2)!==target)return null;
      return {moved:item(target)};
    }
    if(draw){
      if(added.length!==1 || !(added[0] instanceof SVGPathElement))return null;
      const line=added[0],style=getComputedStyle(line);
      if(style.stroke==='none'||style.strokeOpacity!=='1'||style.fill!=='none'||style.strokeDasharray!=='none'||
         line.getAttribute('d')?.length>16000)return null;
      const total=line.getTotalLength();
      if(!Number.isFinite(total)||total<=0||total>16000)return null;
      const curve=Array.from({length:65},(_,i)=>{
        const p=line.getPointAtLength(total*i/64);
        return transform(line,p.x,p.y);
      });
      return {curve};
    }
    if(!added.length || added[0].localName!=='circle' || added.slice(1).some(n=>n.localName!=='line'))return null;
    const points=added.map(item);
    return points.every(Boolean)?{points}:null;
  };
  const verified=()=>!!locked && !invalid && extras.every((n,i)=>svg.children[originals.length+i]===n) &&
    locked===JSON.stringify(sample());
  return {
    target,svg,close,verified,canRefine,
    pathSize:()=>linked()?ancestors.length:0,pathNode:i=>linked()?ancestors[i]:null,
    refine(points){
      if(points.length!==1||!canRefine(points[0]))return false;
      replacement=replacementHit(points[0]);
      refining=true;
      intended=undefined;
      idx=phase=observed=0;
      active=true;path=points;
      for(const k of types)window.addEventListener(k,stream,true);
      timer=setTimeout(()=>{invalid=true;close();},9000);
      return true;
    },
    diagram(){return !spent && fresh()?{box,width,height,marks,mapping:initialMap}:null;},
    sameHit,
    arm(points,nominal,pin=false){
      if(spent)return false;
      strict=pin===true;
      if(nominal && (points.length!==1 || !sameHit(nominal,points[0])))return false;
      intended=nominal;
      if(spent || !fresh() || !points.length || points.length>65 || !points.every(onBoard) ||
         move && document.elementFromPoint(points[0].x,points[0].y)!==target)return false;
      hitNode=document.elementFromPoint(points[0].x,points[0].y);
      spent=active=true;
      path=points;
      for(const k of types)window.addEventListener(k,stream,true);
      timer=setTimeout(()=>{invalid=true;close();},9000);
      return true;
    },
    check(i,p){
      if(!spent || !active || invalid || idx!==i || i>=path.length || phase!==2 ||
         !fresh(true) || !onBoard(p))return false;
      if(!move && (path[i].x!==p.x||path[i].y!==p.y))return false;
      path[i]=p;
      return move?rect(target):true;
    },
    up(){
      return active && !invalid && phase===4 && idx===path.length-1 && (refining?verified()&&linked():fresh(!strict)) && onBoard(path[idx]);
    },
    finish(){
      const ok=active && !invalid && phase===(path.length===1?7:6) &&
        observed===2*path.length+2+Number(path.length===1);
      close();
      const result=ok && sample();
      if(!result)return null;
      const next=[...svg.children].slice(originals.length);
      if(refining&&(!linked()||next.length!==extras.length||
         !same(extras,next)&&extras.some(n=>n.isConnected)))return null;
      extras=next;
      locked=JSON.stringify(result);
      return result;
    }
  };
}`;
