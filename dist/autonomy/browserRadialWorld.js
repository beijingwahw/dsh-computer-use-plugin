import { mouseSource } from './browserMouse.js';
import { menuMatchSource } from './browserMenu.js';
// The collapsed representation is a hub plus folded geometry. Never use a
// folded label as evidence for a future action. Only the hub can be offered.
// After its receipt, bind a second time from the rendered ring and AX text.
export const radialWorld = String.raw `(q,valid,clean,same,hit)=>{
  const match=${menuMatchSource};
  const blocked='[hidden],[inert],[disabled],[aria-disabled="true"],[aria-busy="true"],[aria-hidden="true"],[aria-owns],form,a,button,[contenteditable],label,summary,[role="link"]';
  const shown=e=>e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const rect=e=>{const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.width,r.height]};
  const closeTo=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  const shape='path,circle,polygon,ellipse';
  const visibleFill=(e,min=0.5)=>{
    const s=getComputedStyle(e);
    return shown(e)&&s.fill!=='none'&&s.fill!=='transparent'&&!s.fill.endsWith(', 0)')&&
      Number(s.fillOpacity)>=min&&Number(s.opacity)>=0.8;
  };
  const covers=(e,[x,y])=>{
    const m=e.getScreenCTM();
    return !!m&&Math.abs(m.a*m.d-m.b*m.c)>1e-8&&e.isPointInFill(new DOMPoint(x,y).matrixTransform(m.inverse()));
  };
  const color=e=>{
    const match=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(getComputedStyle(e).fill);
    return match?Number(match[1])*65536+Number(match[2])*256+Number(match[3]):-1;
  };
  const candidates=()=>[...document.querySelectorAll('svg')].filter(e=>shown(e)&&
    e.querySelectorAll('text').length>=4&&e.querySelectorAll(shape).length>=4);
  const roots=candidates(),root=roots[0];
  if(roots.length!==1||root.ownerSVGElement||!(root instanceof SVGSVGElement))return null;
  const attached=()=>valid()&&!scrollX&&!scrollY&&root.isConnected&&same(candidates(),roots)&&
    !root.closest(blocked)&&!root.parentElement.closest('[role="button"],[role="menuitem"]')&&
    !root.querySelector(':not(g,text,tspan,desc,defs,path,circle,polygon,ellipse)')&&
    root.getElementsByTagName('*').length<=128;
  // One rendered text run, one AX StaticText node and one paint target.
  function read(el){
    if(!el||el.closest(blocked)||!visibleFill(el,0.8)||el.childNodes.length!==1)return;
    const leaf=el.firstChild instanceof SVGTSpanElement?el.firstChild:el;
    const text=leaf.firstChild;
    if(leaf.childNodes.length!==1||!(text instanceof Text)||!visibleFill(leaf,0.8)||leaf.closest(blocked))return;
    const name=clean(text.data);
    if(!name||name.length>64||name!==text.data||/[\p{C}]/u.test(name))return;
    const path=[];
    for(let p=leaf;p;p=p.parentElement){
      const s=getComputedStyle(p);
      if(p.matches('[aria-labelledby],[aria-describedby],[title],[href],[tabindex="-1"]')||
         p.hasAttribute('aria-label')&&p.getAttribute('aria-label')!==name||
         p.hasAttribute('role')&&!['button','menuitem','menu','group'].includes(p.getAttribute('role'))||
         s.opacity!=='1'||s.filter!=='none'||s.clipPath!=='none'||s.maskImage!=='none'||s.textTransform!=='none'||
         ['not-allowed','wait'].includes(s.cursor)||path.length>=9)return;
      path.push(p);
      if(p===root)break;
    }
    const box=rect(leaf);
    if(path.at(-1)!==root||document.elementFromPoint(box[0],box[1])!==leaf)return;
    return {el,leaf,text,name,path,box};
  }
  function layout(open){
    if(!attached())return;
    const labels=[...root.querySelectorAll('text')],shapes=[...root.querySelectorAll(shape)].filter(e=>visibleFill(e));
    if(labels.length>17||shapes.length!==labels.length||[...root.querySelectorAll(shape)].some(e=>
      !shapes.includes(e)&&Math.max(...rect(e).slice(2))>0||getComputedStyle(e).pointerEvents==='none'))return;
    const rendered=labels.filter(e=>shown(e)&&rect(e)[3]>=8);
    if(open?rendered.length!==labels.length:rendered.length!==1)return;
    const rows=rendered.map(read);
    if(rows.some(r=>!r))return;
    const centers=rows.filter(r=>open?['-','−'].includes(r.name):r.name==='+');
    if(centers.length!==1)return;
    const hub=centers[0];
    if(!open&&getComputedStyle(hub.leaf).cursor!=='pointer'&&hub.el.getAttribute('role')!=='button')return;
    if(hub.el.hasAttribute('aria-expanded')&&hub.el.getAttribute('aria-expanded')!==String(open))return;
    const disks=shapes.filter(s=>covers(s,hub.box)&&rect(s)[2]>=16&&rect(s)[3]>=16);
    if(disks.length!==1)return;
    const disk=disks[0],center=rect(disk),radius=center[2]/2;
    if(closeTo(hub.box,center)>radius/3||Math.abs(center[3]-center[2])>radius/4||
       disk.closest(blocked)||disk.matches('[aria-label],[aria-labelledby],[role],[title]'))return;
    const rim=shapes.filter(e=>e!==disk);
    if(!open){
      // Folded sectors must cluster beneath the same disk, not a separate
      // chart, plus sign, zoom toolbar or already open menu.
      for(const e of [...rim,...labels.filter(n=>n!==hub.el)]){
        const b=rect(e);
        if(!shown(e)||Math.max(b[2],b[3])>radius/2||closeTo(b,center)>radius)return;
      }
      return {hub,disk,center,rows:[hub],rim,labels};
    }
    const used=new Set(),angles=[],distances=[];
    for(const r of rows){
      if(r===hub)continue;
      if(['+','-','−'].includes(r.name.normalize('NFKC')))return;
      const sectors=rim.filter(s=>covers(s,r.box));
      if(sectors.length!==1||used.has(sectors[0])||sectors[0].closest(blocked)||
         sectors[0].matches('[title],[aria-labelledby],[role]')||
         sectors[0].hasAttribute('aria-label')&&sectors[0].getAttribute('aria-label')!==r.name)return;
      r.sector=sectors[0];
      used.add(r.sector);
      angles.push(Math.atan2(r.box[1]-center[1],r.box[0]-center[0]));
      distances.push(closeTo(r.box,center));
    }
    angles.sort((a,b)=>a-b);
    if(Math.min(...distances)<radius+5||Math.max(...distances)>1.25*Math.min(...distances)||
       angles.some((a,i)=>Math.abs((angles[i+1]??(angles[0]+2*Math.PI))-a-2*Math.PI/angles.length)>1.5/angles.length))return;
    return {hub,disk,center,rows,rim,labels};
  }
  // A change of SVG paint order on hover is harmless only if each original
  // node, label, containing sector, event path and hit geometry still agree.
  function snapshot(l){
    const rows=l.rows.map(r=>({...r,attrs:r.path.map(n=>[n.id,n.getAttribute('role'),n.getAttribute('aria-label')]).flat(),
      shape:r.sector&&rect(r.sector)}));
    const folded=l.rows.length===1?[...l.rim,...l.labels].flatMap(rect):[];
    return {...l,rows,folded,viewport:[...rect(root),innerWidth,innerHeight,devicePixelRatio]};
  }
  const equal=(a,b)=>!!a&&!!b&&a.disk===b.disk&&
    same(a.center,b.center)&&same(a.folded,b.folded)&&same(a.viewport,b.viewport)&&
    a.rows.length===b.rows.length&&a.rows.every(r=>b.rows.some(s=>s.text===r.text&&s.name===r.name&&
      same(r.path,s.path)&&same(r.attrs,s.attrs)&&same(r.box,s.box)&&r.sector===s.sector&&(!r.sector||same(r.shape,s.shape))));
  let cursor=0,pending,closed,exposed,last,version=0,mouse,armed=false,moved=false,expiry,conflict=false,finished=false;
  const inspect=()=>{
    const l=layout(cursor===1);
    if(!l||closed&&(l.disk!==closed.disk||l.center.some((n,i)=>Math.abs(n-closed.center[i])>0.5)||l.hub.el!==closed.hub.el||
        !closed.labels.every(n=>l.labels.includes(n))||!closed.rim.every(n=>l.rim.includes(n))||
        l.labels.length!==closed.labels.length))return;
    const state=snapshot(l);
    if(exposed&&!equal(state,exposed))return;
    let row=l.hub;
    if(cursor){
      const items=l.rows.filter(r=>r!==l.hub);
      const index=match(items.map(r=>r.name),q.items[0]);
      if(index==='ambiguous'){conflict=true;return}
      if(index==='absent')return;
      row=items[index];
    }
    const t=hit(row.leaf,'button');
    if(!t)return;
    const p=t.proof.point;
    const surface=row.sector??l.disk;
    if(!p||[[0,0],[3,0],[-3,0],[0,3],[0,-3]].some(([dx,dy])=>!covers(surface,[p.x+dx,p.y+dy])))return;
    if(cursor)t.proof.kind='menuitem';
    const ink={scale:devicePixelRatio,foreground:color(row.leaf),background:color(surface)};
    if(ink.foreground<0||ink.background<0)return;
    return {row,t,state,ink};
  };
  // One hover reordering can bring a sector to the front. Repeated
  // detachments can retarget mousedown to the SVG ancestor even when
  // elementFromPoint still returns the original text. Veto before pressing.
  let moves=0;
  const invalidate=records=>{
    if(!pending||conflict)return;
    if(records.length>512){conflict=true;return}
    for(const m of records){
      if(cursor&&m.type==='childList'&&[...m.addedNodes].some(n=>!pending.members.has(n)))conflict=true;
      // A sibling can briefly impersonate the requested item and revert
      // between samples. Moving a whole label for paint order is distinct
      // from editing its text, identity or accessible name.
      if(cursor&&pending.state.rows.some(r=>m.target===r.text||m.target===r.el||m.target===r.leaf))conflict=true;
      if(m.type==='characterData'&&m.target===pending.row.text)conflict=true;
      if(!pending.row.path.includes(m.target))continue;
      if(m.type==='attributes'||m.target===pending.row.el||m.target===pending.row.leaf)conflict=true;
      for(const node of m.removedNodes){
        if(!node.contains(pending.row.leaf))continue;
        if(!cursor||!armed||node!==pending.row.el||++moves>1)conflict=true;
      }
    }
  };
  const observer=new MutationObserver(invalidate);
  const current=()=>{
    invalidate(observer.takeRecords());
    if(conflict||finished||!pending)return false;
    const check=inspect();
    return !!check&&check.row.text===pending.row.text&&same(check.t.box,pending.t.box)&&
      // A hover may slightly darken the letters. The compositor mask must
      // still agree with the original ink and coordinates on every read.
      [0,8,16].every(k=>Math.abs(((check.ink.foreground>>k)&255)-((pending.ink.foreground>>k)&255))<=20)&&
      check.ink.background===pending.ink.background&&
      equal(check.state,pending.state);
  };
  const move=e=>{
    if(!armed)return;
    const p=pending.t.proof.point;
    if(moved||e.type!=='pointermove'||!e.isTrusted||e.target!==pending.row.leaf||e.buttons||
       e.pointerType!=='mouse'||!e.isPrimary||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||
       p.x!==e.clientX||p.y!==e.clientY||performance.now()>expiry)conflict=true;
    else moved=true;
  };
  const events=['pointermove','pointerdown','mousedown','mouseup','click'];
  const close=()=>{
    finished=true;armed=false;observer.disconnect();mouse?.('cancel');clearTimeout(timer);
    for(const k of events)window.removeEventListener(k,move,true);
  };
  for(const k of events)window.addEventListener(k,move,true);
  const timer=setTimeout(close,30000);
  return {
    offer(i){
      if(i!==cursor||pending||finished)return null;
      const b=inspect();
      if(!b){last=undefined;return cursor?null:'settling'}
      if(!cursor){
        if(!equal(last,b.state)){last=b.state;return 'settling'}
        closed=b.state;last=undefined;
      }
      pending=b;
      if(cursor)b.members=new Set(root.querySelectorAll('*'));
      observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:[
        'aria-label','aria-labelledby','aria-disabled','role','id','hidden','inert','disabled','href']});
      return {depth:b.row.path.length,ink:b.ink,stage:cursor?'select':'open',text:cursor?b.row.name:q.opener,proof:b.t.proof};
    },
    plannedNode:i=>i===-1?pending.row.text:pending.row.path[i],
    bindActivation(type){
      if(mouse||!current()||type!=='click'&&(!cursor||type!=='mouseup'))return false;
      mouse=(${mouseSource})(pending.row.leaf,pending.t.proof.point,current,()=>{
        observer.disconnect();
        return null;
      },type==='mouseup');
      return true;
    },
    current,
    arm(){
      if(!mouse||armed||!current())return false;
      armed=true;moved=false;expiry=performance.now()+1500;
      return true;
    },
    arrived:()=>armed&&moved&&current(),
    mouse(phase){
      if(phase==='arm'){
        if(!armed||!moved||!current())return false;
        armed=false;
      }
      const result=mouse(phase);
      if(phase==='finish'&&result?.event==='observed'&&!cursor)cursor++;
      return result;
    },
    sample(){
      if(finished||conflict||cursor!==1||!pending||!attached())return false;
      const b=inspect();
      if(conflict)return false;
      if(!b){last=undefined;return null}
      if(!equal(last,b.state)){last=b.state;version++}
      return String(version);
    },
    advance(sig){
      if(!sig||this.sample()!==sig)return false;
      exposed=last;pending=mouse=null;
      return true;
    },
    close
  };
}`;
