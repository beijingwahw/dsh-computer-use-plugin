import { mouseSource } from './browserMouse.js';
import { menuMatchSource } from './browserMenu.js';
// Only the currently visible sibling set is searched. Closed submenus are
// opaque, even when the author happens to keep their DOM nodes mounted.
export const menuWorld = String.raw `(q,valid,clean,same,hit)=>{
  const ROOT='[role="menu"]', ITEM='[role="menuitem"]';
  const shown=e=>!!e?.getClientRects().length &&
    e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const blocked='[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],[aria-busy="true"],[disabled],form,[contenteditable],a[href],label,summary,[aria-owns]';
  const name=e=>clean(e.innerText);
  const match=${menuMatchSource};
  const norm=t=>t.normalize('NFKC').toLowerCase();
  const roots=()=>[...document.querySelectorAll(ROOT)].filter(e=>!e.parentElement?.closest(ROOT));
  const [root,...extra]=roots();
  if(!root||extra.length||!(root instanceof HTMLElement))throw Error('Ambiguous menu');
  const simple=e=>e instanceof HTMLElement && !e.closest(blocked) && !e.form && !e.matches(':disabled,[aria-labelledby],[aria-describedby],[form],[popovertarget],[commandfor],[download],[is]') &&
    (!e.hasAttribute('aria-label')||clean(e.getAttribute('aria-label'))===name(e)) &&
    (!e.title||clean(e.title)===name(e)) && name(e)===clean(e.textContent) &&
    e.getElementsByTagName('*').length<=8 && [...e.querySelectorAll('*')].every(n=>
      n.matches('span,i,b,strong,em')&&!n.matches('[role],[tabindex],[aria-label],[aria-labelledby],[title],[contenteditable]')) &&
    [e,...e.querySelectorAll('*')].every(n=>['::before','::after'].every(k=>
      ['none','normal','""',"''"].includes(getComputedStyle(n,k).content)));
  const triggers=()=>[...document.querySelectorAll('button')].filter(e=>shown(e)&&
    [name(e),e.getAttribute('aria-label')].some(t=>t&&norm(clean(t))===norm(q.opener)));
  const opener=q.opener&&triggers()[0];
  const pair=()=>{
    if(!opener)return !q.opener;
    const items=triggers();
    const id=opener.getAttribute('aria-controls');
    return items.length===1&&items[0]===opener&&name(opener)===q.opener&&simple(opener)&&
      !root.contains(opener)&&!opener.contains(root)&&!opener.form&&
      !opener.matches('[role]:not([role="button"]),[formaction],[formtarget]') &&
      (!opener.hasAttribute('aria-haspopup')||['menu','true'].includes(opener.getAttribute('aria-haspopup')))&&
      (id!==null?!!id&&root.id===id&&document.querySelectorAll('#'+CSS.escape(id)).length===1:
        opener.nextElementSibling===root && opener.parentElement!==document.body);
  };
  const path=[],menus=[root];
  let exposed,version=0;
  let pending,mouse,conflict=false,phase='ready',cursor=0,moved=false,armed=false,expiry=0;
  const attached=()=>valid() && !conflict && !scrollX && !scrollY && roots().length===1 && roots()[0]===root &&
    !root.parentElement.closest(blocked+',[role="menuitem"],button') && pair();
  const opens=(control,on)=>!control?.hasAttribute('aria-expanded')||control.getAttribute('aria-expanded')===String(on);
  const visibleMenus=()=>[root,...root.querySelectorAll(ROOT)].filter(shown);
  function level(menu){
    if(!shown(menu)||menu.closest(blocked)||menu.children.length<1||menu.children.length>64||!opens(menu,true))return;
    const rows=[];
    for(const wrapper of menu.children){
      if(wrapper.matches('[role="separator"]')&&!wrapper.children.length&&!name(wrapper))continue;
      const el=wrapper.matches(ITEM)?wrapper:wrapper.firstElementChild;
      if(!el?.matches(ITEM)||!shown(el)||!['button','div','span','li'].includes(el.localName))return;
      const child=el===wrapper?null:el.nextElementSibling;
      if(el!==wrapper&&(!wrapper.matches('li,div')||wrapper.matches('[tabindex],[onclick],button,[role="button"]')||
          child&&(!child.matches(ROOT)||child.nextElementSibling)))return;
      const popup=el.getAttribute('aria-haspopup');
      if(child?!['true','menu'].includes(popup):popup!==null&&popup!=='false')return;
      if(el.hasAttribute('aria-controls')&&(!child?.id||child.id!==el.getAttribute('aria-controls')||
          document.querySelectorAll('#'+CSS.escape(child.id)).length!==1))return;
      const text=name(el);
      if(!text||text.length>128||el.hasAttribute('aria-labelledby')||
         el.hasAttribute('aria-label')&&clean(el.getAttribute('aria-label'))!==text)return;
      rows.push({el,wrapper,menu,child,text});
    }
    return rows;
  }
  const sameLevel=(rows,prior)=>!!rows&&rows.length===prior.length&&
    rows.every((r,i)=>['el','wrapper','menu','child','text'].every(k=>r[k]===prior[i][k]));
  const scope=()=>{
    if(!attached()||!same(visibleMenus(),menus)||!opens(opener,true))return false;
    return path.every(({row,rows})=>simple(row.el)&&opens(row.el,true)&&shown(row.child)&&sameLevel(level(row.menu),rows));
  };
  const geometry=(el,stage)=>{
    if(!simple(el))return;
    const t=hit(el,'button'),p=t?.proof.point;
    if(!p||document.elementFromPoint(p.x,p.y)!==el)return;
    t.proof.kind=stage==='open'?'button':'menuitem';
    const css=getComputedStyle(el);
    const [x,y,w,h]=t.box;
    const sides=['Left','Top','Right','Bottom'];
    t.border=sides.map(k=>parseFloat(css['border'+k+'Width']));
    const [l,u,r,d]=sides.map((k,i)=>t.border[i]+parseFloat(css['padding'+k]));
    t.content=[x+l,y+u,x+w-r,y+h-d];
    return t;
  };
  function inspect(i){
    if(!attached()||i!==cursor||phase!=='ready')return;
    const k=i-Number(!!opener);
    if(k<0){
      if(shown(root)||visibleMenus().length||!opens(opener,false))return;
      const t=geometry(opener,'open');
      if(t)return {t,stage:'open',nodes:[opener],text:q.opener};
      return;
    }
    if(k!==path.length||!scope())return;
    const rows=level(menus[k]);
    if(exposed&&!sameLevel(rows,exposed))return;
    if(!rows)return;
    const row=rows[match(rows.map(r=>r.text),q.items[k])];
    const stage=k===q.items.length-1?'select':'hover';
    if(!row||!!row.child!==(stage==='hover')||!opens(row.el,false)||row.child&&shown(row.child))return;
    const t=geometry(row.el,stage);
    if(!t)return;
    const nodes=[row.el];
    for(let n=row.el.parentElement;n&&nodes.length<=18;n=n.parentElement){
      nodes.push(n);
      if(n===root)break;
    }
    if(nodes.at(-1)!==root)return;
    return {t,stage,nodes,text:row.text,row,rows};
  }
  const identity=e=>[e.id,e.getAttribute('role'),e.getAttribute('aria-haspopup'),e.getAttribute('aria-controls')];
  // Some menus add an outward 1px focus border on mouseover. Permit only
  // that decoration, with the original content edges and hit point intact.
  const stationary=(a,b)=>same(a.content,b.content)&&same(a.box.slice(4),b.box.slice(4))&&
    (same(a.box,b.box)||pending.stage==='select'&&a.border.every((n,i)=>n===b.border[i]+1)&&
      same(a.box.slice(0,4),b.box.slice(0,4).map((n,i)=>n+(i<2?-1:2))));
  const current=()=>{
    const b=pending,a=inspect(cursor);
    return !!a&&!!b&&same(a.nodes,b.nodes)&&stationary(a.t,b.t)&&a.text===b.text&&
      JSON.stringify(a.nodes.map(identity))===b.ident&&
      (!b.rows||sameLevel(a.rows,b.rows));
  };
  const invalidate=records=>{
    if(!records.length||conflict)return;
    if(records.length>512){conflict=true;return}
    // Protect all bound sibling labels, including a rename-and-revert in
    // one callback. Do not watch text inside unopened child menus.
    const bound=[...path.flatMap(p=>p.rows),...(pending?.rows??exposed??[])];
    const labels=bound.map(r=>r.el);
    const containers=new Set(bound.flatMap(r=>[r.menu,r.wrapper]));
    const watched=[root,...menus,...path.flatMap(p=>[p.row.el,p.row.wrapper]),...(pending?.nodes??[]),...(opener?[opener]:[])];
    for(const m of records){
      if(m.type==='childList'&&(containers.has(m.target)||[...m.removedNodes].some(n=>labels.some(e=>n.contains(e))))||
        (m.type!=='attributes'||['aria-label','aria-labelledby','role','hidden'].includes(m.attributeName))&&
        labels.some(e=>e.contains(m.target))){conflict=true;return}
      if(m.type==='childList'&&[...m.removedNodes].some(n=>watched.some(e=>n.contains(e))))conflict=true;
      if(m.type==='attributes'&&watched.includes(m.target)&&
        ['id','role','aria-controls','aria-haspopup','aria-disabled','aria-label','aria-labelledby','disabled','inert','href'].includes(m.attributeName))conflict=true;
      if(m.type!=='attributes'&&[...path.map(p=>p.row.el),pending?.t.el].some(e=>e?.contains(m.target)))conflict=true;
    }
  };
  const observer=new MutationObserver(invalidate);
  const drain=()=>{invalidate(observer.takeRecords());return !conflict};
  const move=e=>{
    if(!armed)return;
    const p=pending.t.proof.point;
    if(e.type!=='pointermove'||!e.isTrusted||e.pointerType!=='mouse'||!e.isPrimary||e.buttons||e.altKey||e.shiftKey||
       e.ctrlKey||e.metaKey||e.clientX!==p.x||e.clientY!==p.y||e.target!==pending.t.el||moved||performance.now()>expiry)
      conflict=true;
    else moved=true;
  };
  const observed=['pointermove','pointerdown','mousedown','mouseup','click'];
  const close=()=>{
    observer.disconnect();armed=false;mouse?.('cancel');phase='closed';
    for(const type of observed)window.removeEventListener(type,move,true);
    clearTimeout(timer);
  };
  const timer=setTimeout(close,30000);
  observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
  for(const type of observed)window.addEventListener(type,move,true);
  const monitor=${mouseSource};
  return {
    offer(i){
      if(!drain())return null;
      const b=inspect(i);
      if(!b)return null;
      pending=b;
      b.ident=JSON.stringify(b.nodes.map(identity));
      mouse=b.stage==='hover'?null:monitor(b.t.el,b.t.proof.point,()=>drain()&&current(),()=>null);
      return {proof:b.t.proof,stage:b.stage,text:b.text,depth:b.nodes.length};
    },
    current:()=>drain()&&current(),
    plannedNode:i=>pending.nodes[i],
    mouse(p){
      if(p==='arm'){
        if(!armed||!moved||!drain()||!current())return false;
        armed=false;
      }
      return mouse(p);
    },
    arm(){
      if(!drain()||!current()||armed)return false;
      armed=true;moved=false;expiry=performance.now()+1500;
      return true;
    },
    arrived(){
      if(!armed||!moved||!drain())return false;
      if(pending.stage!=='hover')return current();
      phase='transition';
      return true;
    },
    sample(){
      if(!drain()||!attached()||!pending)return false;
      const {stage,row,rows}=pending;
      const child=stage==='open'?root:row.child;
      if(!shown(child)){pending.sample=undefined;return null;}
      const expected=stage==='open'?menus:[...menus,child];
      const children=level(child);
      if(!same(visibleMenus(),expected)||!opens(opener,true)||!children){pending.sample=undefined;return null;}
      // Incomplete levels still settle. A visible collision contradicts
      // the path now, even if a later render would remove the extra row.
      const wanted=q.items[path.length+Number(!!row)];
      if(match(children.map(r=>r.text),wanted)==='ambiguous')return false;
      if(row&&(!sameLevel(level(row.menu),rows)||!opens(row.el,true)||!simple(row.el)))return false;
      const b=child.getBoundingClientRect();
      const bounds=[b.x,b.y,b.width,b.height,...children.flatMap(({el})=>{
        const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height];
      })];

      if(!pending.sample||!same(pending.sample.bounds,bounds)||!sameLevel(children,pending.sample.children))
        pending.sample={bounds,children,version:++version};
      return String(pending.sample.version);
    },
    advance(signature){
      if(!signature||this.sample()!==signature||pending.stage==='hover'&&(!armed||!moved))return false;
      exposed=pending.sample.children;
      if(pending.row){path.push(pending);menus.push(pending.row.child)}
      armed=false;cursor++;pending=null;phase='ready';
      return scope();
    },
    close
  };
}`;
