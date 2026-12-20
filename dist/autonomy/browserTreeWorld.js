import { mouseSource } from './browserMouse.js';
// Only materialize rows of expanded groups. A closed container contributes
// its identity, never descendant labels or a hint about which path to take.
export const treeWorld = String.raw `(valid,clean,same,hit)=>{
  const listed='ul,ol,[role="tree"],[role="group"]';
  const blocked='[inert],[aria-hidden="true"],[aria-disabled="true"],[disabled],[hidden],a[href],form,label,summary,[contenteditable],[aria-owns],[popover],[role="link"],[role="button"]';
  const shown=e=>!!e?.getClientRects().length&&e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const plain=(e,byLabel=false)=>e instanceof HTMLElement&&!e.shadowRoot&&shown(e)&&!e.closest(blocked)&&
    (byLabel||!e.hasAttribute('aria-labelledby'))&&!e.matches('[aria-describedby],[title],[form],[commandfor],[popovertarget],[download],[is]')&&
    !e.closest('[aria-busy="true"]')&&!e.isContentEditable;
  const aria=document.querySelector('[role="tree"]')!==null;
  const roots=()=>[...document.querySelectorAll(aria?'[role="tree"]':'ul,ol')]
    .filter(n=>shown(n)&&!n.parentElement?.closest(listed));
  const [root,other]=roots();
  if(!root||other||root.closest('button')||root.matches('[aria-multiselectable="true"]'))return null;
  const path=[];
  for(let e=root;e;e=e.parentElement)path.push(e);
  if(path.length>10||path.at(-1)!==document.documentElement)return null;
  const nodeIds=new WeakMap();
  let serial=0,closed=false,bad=false,inClick=false,moved=false,armed=false,expiry=0,pending,mouse,frame,version=0;
  const key=e=>{
    if(!nodeIds.has(e))nodeIds.set(e,++serial);
    return nodeIds.get(e);
  };
  const rectangle=e=>{
    const r=e.getBoundingClientRect();
    return [r.x,r.y,r.width,r.height];
  };
  // Hit testing does not prove the label is legible. Reject masks, near
  // transparency and low contrast against the first solid CSS background.
  const luminance=value=>{
    const m=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
    if(!m)return NaN;
    const [r,g,b]=m.slice(1).map(n=>Number(n)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  };
  const readable=e=>{
    const s=getComputedStyle(e);
    if(s.textShadow!=='none'||s.webkitTextFillColor!==s.color||s.webkitTextSecurity!=='none'||
       parseFloat(s.fontSize)<9||s.textOverflow==='ellipsis')return false;
    const fg=luminance(s.color);
    let bg;
    for(let n=e;n;n=n.parentElement){
      const t=getComputedStyle(n);
      if(t.opacity!=='1'||t.filter!=='none'||t.clipPath!=='none'||t.maskImage!=='none'||t.mixBlendMode!=='normal')return false;
      if(bg===undefined&&t.backgroundColor!=='rgba(0, 0, 0, 0)')bg=luminance(t.backgroundColor);
    }
    bg??=1;
    return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)>=3;
  };
  const caption=e=>{
    if(e?.localName!=='span'||!plain(e)||e.childNodes.length!==1||e.firstChild.nodeType!==3||
       e.matches('[role],[tabindex],[aria-label],[aria-controls],[aria-expanded]')||
       getComputedStyle(e).cursor!=='pointer'||getComputedStyle(e).textTransform!=='none'||
       !['::before','::after'].every(p=>['none','normal','""',"''"].includes(getComputedStyle(e,p).content)))return;
    const name=clean(e.innerText);
    if(!name||name.length>128||clean(e.textContent)!==name||e.scrollWidth>e.clientWidth+1&&e.clientWidth)return;
    return name;
  };
  const scan=()=>{
    if(root.matches('[aria-multiselectable="true"]')||!valid()||closed||bad||!root.isConnected||!!document.querySelector('[role="tree"]')!==aria||!same(roots(),[root])||!plain(root)||
       !path.every((e,i)=>e.parentElement===(path[i+1]??null))||scrollX||scrollY)return;
    const rows=[];
    const walk=(group,parent,depth)=>{
      if(depth>8||!plain(group)||!['ul','ol','div'].includes(group.localName))return false;
      for(const item of group.children){
        if(rows.length>=128||!plain(item,aria)||!['li','div'].includes(item.localName)||
           item.matches('[aria-checked],[aria-controls]')||item.getAttribute('role')!==(aria?'treeitem':null)||
           !aria&&item.localName!=='li'||[...item.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))return false;
        const nodes=item.children;
        const branch=nodes.length===3;
        if(!branch&&nodes.length!==1)return false;
        const label=nodes[branch?1:0],name=caption(label);
        if(!name)return false;
        const labelled=item.getAttribute('aria-labelledby');
        if(aria&&labelled!==null){
          if(!label.id||labelled!==label.id||item.hasAttribute('aria-label')||
             document.querySelectorAll('#'+CSS.escape(label.id)).length!==1)return false;
        }else if(aria?clean(item.getAttribute('aria-label')||'')!==name:item.hasAttribute('aria-label'))return false;
        const toggle=branch?nodes[0]:null,child=branch?nodes[2]:null;
        let state='leaf';
        if(branch){
          if(!plain(toggle)||toggle.children.length||!['ul','ol','div'].includes(child.localName)||
             child.getAttribute('role')!==(aria?'group':null)||child.shadowRoot||child.matches('[inert],[aria-owns]')||
             child.getAttribute('aria-busy')==='true')return false;
          state=shown(child)?'open':'closed';
          if(state==='closed'&&child.getClientRects().length||state==='open'&&child.closest(blocked))return false;
          if(aria){
            if(toggle.localName!=='button'||toggle.type!=='button'||toggle.form||
               item.getAttribute('aria-expanded')!==String(state==='open')||
               toggle.hasAttribute('aria-expanded')&&toggle.getAttribute('aria-expanded')!==item.getAttribute('aria-expanded')||
               toggle.hasAttribute('aria-controls')&&(!child.id||toggle.getAttribute('aria-controls')!==child.id||
                 document.querySelectorAll('#'+CSS.escape(child.id)).length!==1)||
               !['','+','−','-','▸','▾','▶','▼'].includes(clean(toggle.textContent))||
               ![state==='open'?'Collapse':'Expand',state==='open'?'收起':'展开'].includes(toggle.getAttribute('aria-label')))return false;
          }else if(!['div','span'].includes(toggle.localName)||toggle.textContent.trim()||toggle.attributes.length>16||
             toggle.matches('[role],[aria-label],[tabindex]')||getComputedStyle(toggle).cursor!=='pointer'||
             getComputedStyle(toggle).backgroundImage==='none'||item.hasAttribute('aria-expanded')||
             !['ul','ol'].includes(child.localName))return false;
        }else if(item.hasAttribute('aria-expanded'))return false;
        const id=key(item);
        rows.push({item,label,toggle,child,group,itemId:item.id,data:{id,parent,name,state}});
        if(state==='open'&&child.children.length&&!walk(child,id,depth+1))return false;
      }
      return true;
    };
    // An ordinary list of clickable labels does not establish tree semantics.
    if(!walk(root,0,1)||!rows.length||!aria&&!rows.some(r=>r.child))return;
    const signature=JSON.stringify([innerWidth,innerHeight,devicePixelRatio,...path.map(e=>[key(e),e.scrollTop,e.scrollLeft]),
      ...rows.map(r=>[r.data,...[r.item,r.label,r.toggle,r.child,r.group,r.label.firstChild].map(n=>n&&key(n)),
        r.item.id,r.item.getAttribute('aria-selected'),rectangle(r.label),r.toggle&&rectangle(r.toggle)])]);
    return {rows,signature};
  };
  const invalidate=records=>{
    if(!frame||closed)return;
    for(const m of records){
      const t=m.target,r=inClick&&pending?.stage==='expand'&&pending.row;
      if(m.type==='childList'&&[...m.removedNodes].some(n=>n.contains(root)))bad=true;
      if(!root.contains(t))continue;
      if(r&&r.child.contains(t)&&t!==r.child)continue;
      if(r&&t===r.child&&m.type==='childList'&&!m.removedNodes.length)continue;
      if(m.type==='attributes'){
        const a=m.attributeName;
        if(a==='class'&&frame.rows.some(v=>v.label===t))continue;
        if(r&&[r.item,r.child,r.toggle].includes(t)&&
           (['class','aria-expanded','style','hidden','aria-hidden','aria-busy'].includes(a)||
            t===r.toggle&&(a==='aria-label'||a.startsWith('data-'))||!aria&&t===r.item&&a==='id'&&!r.itemId&&!t.id))continue;
      }
      if(r&&t===r.toggle&&aria&&m.type==='childList'&&[...m.addedNodes,...m.removedNodes].every(n=>n.nodeType===3))continue;
      bad=true;
    }
  };
  const observer=new MutationObserver(invalidate);
  const drain=()=>{invalidate(observer.takeRecords());return !closed&&!bad};
  const current=()=>{
    if(!pending||inClick||!drain()||scan()?.signature!==frame.signature)return false;
    const {target,box,labelBox}=pending;
    const a=hit(target,'button'),b=hit(pending.row.label,'button');
    return !!a&&!!b&&readable(pending.row.label)&&same(a.box,box)&&same(b.box,labelBox);
  };
  const watch=e=>{
    if(armed){
      const p=pending.proof.point;
      if(e.type!=='pointermove'||moved||e.pointerType!=='mouse'||e.buttons||!e.isTrusted||!e.isPrimary||
        e.clientX!==p.x||e.clientY!==p.y||e.target!==pending.target||e.altKey||e.ctrlKey||
        e.shiftKey||e.metaKey||performance.now()>expiry)bad=true;
      else moved=true;
    }else if(!mouseActive||!['pointerdown','mousedown','pointerup','mouseup','click'].includes(e.type))bad=true;
  };
  const types=['pointermove','pointerdown','pointerup','mousedown','mouseup','click','keydown','scroll','wheel','input'];
  let mouseActive=false,timer,settled,quietSince;
  const close=()=>{
    closed=true;observer.disconnect();clearTimeout(timer);mouse?.('cancel');
    for(const k of types)window.removeEventListener(k,watch,true);
  };
  frame=scan();
  if(!frame)return null;
  observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
  for(const k of types)window.addEventListener(k,watch,{capture:true,passive:true});
  timer=setTimeout(close,30000);
  const witness=${mouseSource};
  return {
    close,current,
    rows:()=>drain()&&frame.rows.map(r=>r.data),
    offer(id,stage){
      if(pending||!drain()||scan()?.signature!==frame.signature)return;
      const row=frame.rows.find(r=>r.data.id===id);
      if(!row||stage==='expand'&&row.data.state!=='closed')return;
      const target=stage==='expand'?row.toggle:row.label;
      const a=hit(target,'button'),b=hit(row.label,'button');
      if(!a||!b||!readable(row.label))return;
      const bounds=row.label.getBoundingClientRect(),range=new Range();
      range.selectNodeContents(row.label);
      const text=range.getBoundingClientRect();
      if(text.width<1||text.height<1||text.left<bounds.left-1||text.right>bounds.right+1||
         text.top<bounds.top-2||text.bottom>bounds.bottom+2)return;
      const nodes=[target];
      for(let e=row.item;e;e=e.parentElement)nodes.push(e);
      const rootIndex=nodes.indexOf(root);
      if(rootIndex<2||nodes.length>26)return;
      pending={target,row,nodes,stage,proof:a.proof,box:a.box,labelBox:b.box};
      mouse=witness(target,a.proof.point,current,()=>{inClick=true;return null});
      const ink=[.18,.5,.82].map(k=>[Math.floor(text.x+k*text.width),Math.floor(text.y+text.height/2)]);
      return {proof:{...a.proof,kind:'treeitem'},labelProof:b.proof,ink,aria,rootIndex,depth:nodes.length,
        toggle:stage==='expand'&&aria?target.getAttribute('aria-label'):undefined};
    },
    plannedNode:i=>i===-2?document:i===-3?pending.row.label.firstChild:i===-4?pending.row.label:pending.nodes[i],
    arm(){
      if(armed||mouseActive||!current())return false;
      armed=true;moved=false;expiry=performance.now()+1500;
      return true;
    },
    arrived:()=>armed&&moved&&current(),
    mouse(phase){
      if(phase==='arm'){
        if(!armed||!moved||!current())return false;
        armed=false;mouseActive=true;
      }
      const value=mouse(phase);
      if(phase==='finish'||phase==='cancel')mouseActive=false;
      return value;
    },
    sample(){
      if(!inClick||!drain()||pending?.stage!=='expand')return false;
      const next=scan(),row=next?.rows.find(n=>n.item===pending.row.item);
      if(!row||row.data.state!=='open'||row.child!==pending.row.child||row.toggle!==pending.row.toggle){
        settled=null;return null;
      }
      if(settled?.signature!==next.signature){settled=next;version++;quietSince=performance.now()}
      // Some providers expose an empty group before fetching children,
      // without setting aria-busy. Do not immediately open a second branch.
      if(!row.child.children.length&&performance.now()-quietSince<430)return null;
      return String(version);
    },
    advance(signature){
      if(!signature||this.sample()!==signature)return false;
      frame=settled;settled=null;pending=null;inClick=false;mouse=null;
      return true;
    }
  };
}`;
