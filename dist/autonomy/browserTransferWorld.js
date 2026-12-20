import { derivedSource } from './browserDeriveWorld.js';
// Executed inside the already bound, top-level isolated world. Resolve a
// finite relation, then re-evaluate it against the same nodes on every check.
export const transferSource = String.raw `(spec,root,rows,same,forbidden) => {
  const blocked='[hidden],[inert],[aria-hidden=true],[aria-busy=true],[aria-disabled=true],[contenteditable],a,button,summary';
  const inputs=rows.filter(r=>r.el instanceof HTMLInputElement);
  const areas=rows.filter(r=>r.el instanceof HTMLTextAreaElement);
  if(!inputs.length || inputs.length>8 || areas.length>16 || inputs.some(r=>r.el.readOnly))return null;
  const norm=s=>s.normalize('NFKC').toLowerCase();
  const box=el=>{
    const b=el.getBoundingClientRect();
    return [b.left,b.top,b.width,b.height];
  };
  const rectText=el=>{
    if(!el || el.children.length || el.closest(blocked) || el.hasAttribute('role') ||
       el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ||
       !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}) ||
       !el.textContent.trim() || el.textContent.length>160 || el.textContent.trim()!==el.innerText.trim())return null;
    const st=getComputedStyle(el);
    if(st.clipPath!=='none'||st.webkitTextSecurity!=='none'||st.textTransform!=='none'||st.fontSize==='0px'||st.color==='rgba(0, 0, 0, 0)'||
       el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1||
       ['::before','::after'].some(ps=>!['none','normal','""'].includes(getComputedStyle(el,ps).content)))return null;
    const range=new Range();
    range.selectNodeContents(el);
    const rects=range.getClientRects();
    if(!rects.length || rects.length>6)return null;
    for(const r of rects) {
      if(r.width<=0 || r.height<=0 || r.left<0 || r.top<0 || r.bottom>innerHeight || r.right>innerWidth)return null;
      for(const dx of [.1,.5,.9])if(document.elementFromPoint(r.x+r.width*dx,r.y+r.height/2)!==el)return null;
    }
    return el.innerText.trim();
  };
  const ordered=(list,axis)=>list.every((r,i)=>{
    if(!i)return true;
    const a=list[i-1].target.box,b=r.target.box;
    return a[axis]+a[axis+2]<=b[axis] && Math.max(a[1-axis],b[1-axis])<
      Math.min(a[1-axis]+a[3-axis],b[1-axis]+b[3-axis]);
  });
  const read=()=>{
    const ids=[], points=[], selected=[], fields=[];
    const pin=el=>{
      const b=box(el);
      ids.push(el,...b,el.parentNode);
      if(!points.includes(el))points.push(el);
    };
    // Use explicit label associations first. The only fallback is a
    // two-child row with an unbound, visible label immediately on the left.
    const targets=[];
    for(const row of inputs){
      const el=row.el;
      let name=row.name, caption=row.label;
      if(name) {
        if(caption)ids.push(caption,...box(caption),caption.parentNode);
      } else if(!el.placeholder && !el.title && !el.hasAttribute('aria-label') && !row.label){
        const p=el.parentElement, prev=el.previousElementSibling;
        if(prev instanceof HTMLLabelElement && !prev.control && !prev.hasAttribute('for')){
          if(p.children.length!==2 || p.childNodes.length>12 ||
             [...p.childNodes].some(n=>n.nodeType===3 && n.data.trim()))return null;
          const a=box(prev),b=box(el),s=rectText(prev);
          if(!s || a[0]+a[2]>b[0] || b[0]-a[0]-a[2]>240 ||
             Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1])<Math.min(a[3],b[3])/2 ||
             getComputedStyle(p).direction!=='ltr')return null;
          caption=prev;
          name=s;
          pin(prev);
          ids.push(s);
        } else if(p.querySelector('label:not([for])'))return null;
      } else return null;
      name=name.replace(/[:：]$/u,'').trim();
      if(!name && (caption||row.name) || forbidden.test(norm(name).replace(/\s+/gu,'')))return null;
      ids.push(el,el.parentNode,el.readOnly);
      targets.push({row,name,ax:row.name});
    }
    if(new Set(targets.map(t=>norm(t.name))).size!==targets.length)return null;
    const add=(key,value,target)=>{
      const item=targets.find(t=>t.name===target);
      if(!item || !target && targets.length!==1 || selected.includes(item.row) ||
         !value || value.length>128 || forbidden.test(norm(key).replace(/\s+/gu,'')))return false;
      selected.push(item.row);
      fields.push({key,name:item.name,ax:item.ax,value});
      return true;
    };
    let operands,visual;
    if(spec.source==='derived'){
      if(points.length)return null;
      const proof=(${derivedSource})(spec.program,root,inputs,areas,pin,ids,forbidden);
      if(!proof || !add(proof.key,proof.answer,spec.target))return null;
      operands=proof.operands;
      visual=proof.visual;
    }else if(spec.source==='textarea'){
      if(!areas.length)return null;
      let candidates=areas;
      if(spec.name)candidates=areas.filter(r=>r.name===spec.name);
      else if(areas.some(r=>r.name||r.el.title||r.el.placeholder||r.el.tabIndex!==0||
              getComputedStyle(r.el).direction!=='ltr') || !ordered(areas,0) && !ordered(areas,1))return null;
      if(!spec.ordinal && candidates.length!==1)return null;
      const source=candidates[(spec.ordinal||1)-1];
      if(!source || !add(spec.name,source.el.value,spec.target))return null;
      const st=getComputedStyle(source.el);
      if(st.textTransform!=='none'||st.clipPath!=='none'||st.color==='rgba(0, 0, 0, 0)')return null;
      pin(source.el);
      if(source.label)ids.push(source.label,source.label.parentNode,...box(source.label));
      ids.push(source.el.readOnly,source.el.value);
    } else {
      const tables=root.querySelectorAll('table');
      if(tables.length!==1 || tables[0].rows.length<1 || tables[0].rows.length>32 ||
         tables[0].closest(blocked) || tables[0].querySelector('table,input,textarea,select,button,a,[contenteditable]'))return null;
      const table=tables[0], entries=new Map(), keys=new Set();
      ids.push(table,table.parentElement,...box(table));
      for(const row of table.rows) {
        const [k,v]=row.cells;
        if(row.cells.length!==2 || v.localName!=='td' ||
           k.colSpan!==1 || v.colSpan!==1 || k.rowSpan!==1 || v.rowSpan!==1)return null;
        const key=rectText(k), value=rectText(v);
        const a=box(k), b=box(v);
        if(!key||!value||key.length>64||keys.has(norm(key))||a[0]+a[2]>b[0]+.01||
           Math.max(a[1],b[1])>=Math.min(a[1]+a[3],b[1]+b[3]))return null;
        keys.add(norm(key));
        ids.push(row,row.parentElement,k,...a,v,...b,key,value);
        entries.set(key,{k,v,value});
      }
      const pairs=spec.source==='matching'?targets.map(t=>({key:t.name,target:t.name})):spec.pairs;
      for(const pair of pairs){
        const entry=entries.get(pair.key);
        if(!entry||!add(pair.key,entry.value,pair.target))return null;
        pin(entry.k);
        pin(entry.v);
      }
    }
    return {fields,selected,ids,points,operands,visual};
  };
  const initial=read();
  if(!initial)return null;
  // An edit can transiently change a source and restore its original text
  // inside one event handler. Drain pending records even in the same JS turn.
  // Observe only the source relation, its ancestors and the selected labels.
  let changed=false, observer, timer;
  const invalidate=()=>{changed=true;};
  const onEdit=e=>{if(areas.some(r=>r.el===e.target))invalidate();};
  const events=['beforeinput','input','change'];
  const close=()=>{
    clearTimeout(timer);
    observer?.disconnect();
    for(const type of events)window.removeEventListener(type,onEdit,true);
  };
  const watch=()=>{
    observer=new MutationObserver(invalidate);
    const nodes=new Set(initial.points);
    if(spec.source==='matching'||spec.source==='table'||spec.program?.from==='column')nodes.add(root.querySelector('table'));
    for(const r of [...initial.selected,...areas])if(r.label)nodes.add(r.label);
    const parents=new Set();
    for(const node of nodes)for(let el=node.parentElement;el;el=el.parentElement)parents.add(el);
    for(const el of parents)observer.observe(el,{childList:true,attributes:true,
      attributeFilter:['class','style','hidden','inert','aria-hidden','aria-busy','aria-disabled']});
    for(const el of nodes)observer.observe(el,{subtree:true,attributes:true,characterData:true,childList:true});
    for(const type of events)window.addEventListener(type,onEdit,true);
    timer=setTimeout(()=>{invalidate();close();},31000);
  };
  return {
    watch,close,
    fields:initial.fields.map(f=>({label:f.name,expected:f.value})),
    targets:initial.selected,
    binding(){
      return {values:initial.fields,operands:initial.operands,visual:initial.visual,points:initial.points.map(el=>{
        const [x,y,w,h]=box(el);
        return [Math.floor(x+w/2),Math.floor(y+h/2)];
      })};
    },
    source(i){return initial.points[i];},
    intact(){
      if(observer?.takeRecords().length)invalidate();
      if(changed)return false;
      const now=read();
      return !!now && same(initial.ids,now.ids) && same(initial.points,now.points) &&
        same(initial.selected,now.selected) && initial.fields.every((f,i)=>
          f.key===now.fields[i].key && f.name===now.fields[i].name && f.value===now.fields[i].value);
    }
  };
}`;
