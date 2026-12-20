import { matchRecord, protectedTerm } from './browserRecord.js';
// Only paint and report the requested labels. All other field values,
// option states and identities stay in the top-level isolated world.
export const recordSource = String.raw `(root,nodes,spec,clean,hit,caption,rect,key,forbidden,blocked)=>{
  if(!nodes.length || nodes.length>96 || root.querySelector('iframe,frame,object,embed'))return null;
  const labels=[...root.querySelectorAll('label')];
  if(labels.length>96)return null;
  const text=label=>{
    const walker=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
    let result='';
    for(let t=walker.nextNode();t;t=walker.nextNode()){
      if(t.parentElement.closest('textarea,select,button'))continue;
      result+=t.data;
      if(result.length>512)return '';
    }
    return clean(result);
  };
  const names=labels.map(text);
  const fields=spec.fields;
  const legends=labels.map(l=>l.closest('fieldset')?.querySelector(':scope > legend'));
  const groups=legends.map(l=>l?text(l):'');
  const identify=l=>{
    const n=l.control;
    return n ? n.name || n.id : l.htmlFor;
  };
  const identifiers=labels.map(identify);
  const chosen=(${matchRecord.toString()})(fields.map(f=>f.label),names,groups,identifiers);
  if(!chosen)return null;
  const pins=chosen.map(i=>labels[i]), selected=pins.map(l=>{
    if(l.control)return l.control;
    const n=l.nextElementSibling;
    // Some generators emit for=name without an id. Require a unique
    // reciprocal name and a two-child group with no competing association.
    return l.htmlFor && n && !n.id && !document.getElementById(l.htmlFor) && n.name===l.htmlFor &&
      labels.filter(other=>other.htmlFor===l.htmlFor).length===1 &&
      !n.labels?.length && nodes.filter(e=>e.name===n.name).length===1 && l.parentElement.children.length===2 &&
      !n.placeholder && ![...l.parentElement.childNodes].some(t=>t.nodeType===3 && t.data.trim()) ? n:null;
  });
  const scoped=new Map(), record=[];
  const owner=selected[0]?.form;
  if(!owner || selected.includes(null) || new Set(selected).size!==selected.length || owner.closest(blocked))return null;
  const rows=[],ids=[owner,owner.parentNode,owner.action,owner.target,owner.method,owner.enctype],
    watched=[owner], leaves=[];
  // Pin even offscreen and disabled competitors. Do not select based on
  // visibility, current values, type or proximity to break a semantic tie.
  for(const [i,l] of labels.entries())ids.push(l,l.parentNode,l.control,names[i],legends[i],groups[i]);
  for(const el of nodes){
    if(!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) ||
       el.value.length>4096 || el.type==='password' && el.value || el.type==='file' && el.files.length)return null;
    ids.push(el,el.parentNode,el.form,...key(el),el.disabled,el.readOnly,el.checked,el.indeterminate);
    if(el instanceof HTMLSelectElement){
      if(el.options.length>512)return null;
      for(const option of el.options)ids.push(option,option.selected,option.value,option.disabled);
    }
    if(!selected.includes(el))ids.push(el.value);
  }
  const travel=spec.scroll, dy=travel?scrollY:0;
  if(travel){
    const page=document.scrollingElement;
    if(!page || !Number.isSafeInteger(dy) || scrollX || visualViewport?.scale!==1 ||
       visualViewport.offsetTop || visualViewport.offsetLeft || page.scrollWidth>innerWidth ||
       getComputedStyle(page).scrollSnapType!=='none' || ['hidden','clip'].includes(getComputedStyle(page).overflowY))return null;
    ids.push(page,innerWidth,innerHeight,page.scrollHeight,page.clientWidth,devicePixelRatio);
  }
  const readable=(r,el)=>r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth &&
    (r.top<0 || r.bottom>innerHeight ? travel :
      [.1,.5,.9].every(f=>document.elementFromPoint(r.left+r.width*f,r.top+r.height/2)===el));
  const protectedTerm=(${protectedTerm.toString()});
  const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[\s_.-]+/gu,'');
  const obscured=n=>{
    for(let e=n;e;e=e.parentElement){
      const s=getComputedStyle(e);
      if(travel && (['fixed','sticky'].includes(s.position) || s.zoom!=='1' ||
          e!==n && e!==document.scrollingElement && e!==document.body &&
          s.overflowY!=='visible' && e.scrollHeight>e.clientHeight))return true;
      if(e.shadowRoot || s.visibility!=='visible' || s.writingMode!=='horizontal-tb' ||
        s.transform!=='none' || s.translate!=='none' || s.rotate!=='none' || s.scale!=='none' ||
        s.clipPath!=='none' || s.opacity!=='1' || s.filter!=='none' || s.direction!=='ltr')return true;
    }
    const s=getComputedStyle(n);
    return s.textTransform!=='none' || s.webkitTextSecurity!=='none' || s.color==='rgba(0, 0, 0, 0)' ||
      ['::before','::after'].some(k=>!['none','normal','""'].includes(getComputedStyle(n,k).content));
  };
  for(const [i,el] of selected.entries()){
    const label=pins[i], name=names[chosen[i]], value=fields[i].expected;
    const associated=label.control===el;
    if(!nodes.includes(el) || el.form!==owner || el.closest('form')!==owner || label.closest('form')!==owner ||
       !((el instanceof HTMLInputElement && ['text','email','url','tel'].includes(el.type)) || el instanceof HTMLTextAreaElement) ||
       (associated ? el.labels.length!==1 || el.labels[0]!==label : el.labels.length!==0) || el.readOnly || el.tabIndex!==0 ||
       el.matches(':disabled,[is],[role],[aria-label],[aria-labelledby],[aria-describedby],[aria-invalid=true],[aria-disabled],[aria-readonly],[aria-placeholder],[list],[pattern],[form],[multiple],[title]') ||
       el.closest(blocked) || label.closest(blocked) || label.matches('[role],[aria-label],[aria-labelledby],[title],[onclick],[tabindex]') ||
       (value.startsWith('https://') && el.type!=='url') ||
       (el.type==='url' && !value.startsWith('https://')) ||
       el.validity.badInput || el.validity.customError || !['','off','on'].includes(el.autocomplete) ||
       [...key(el),name].some(v=>typeof v==='string' && (forbidden.test(norm(v)) ||
        /passport|socialsecurity|privatekey|authenticat|routingnumber|验证码|身份证|护照/iu.test(norm(v)) || protectedTerm(v))) ||
       obscured(el) || obscured(label))return null;
    const linked=label.htmlFor;
    if(associated && linked && (el.id!==linked || [...root.querySelectorAll('[id]')].filter(n=>n.id===linked).length!==1))return null;
    if(!linked && !label.contains(el))return null;
    if([...label.children].some(c=>c!==el) || (associated && !travel?caption(label,el)!==name:clean(label.innerText)!==name))return null;
    const texts=[...label.childNodes].filter(n=>n.nodeType===3 && n.data.trim());
    if(texts.length!==1 || clean(texts[0].data)!==name)return null;
    const range=new Range();range.selectNodeContents(texts[0]);
    const a=range.getBoundingClientRect(),b=el.getBoundingClientRect();
    if(range.getClientRects().length!==1 || !readable(a,label))return null;
    let start=Math.min(a.top,b.top);
    const x=Math.max(a.left,b.left)-Math.min(a.right,b.right), y=Math.max(a.top,b.top)-Math.min(a.bottom,b.bottom);
    if(!(x>=-1 && x<=280 && y<0 || y>=-1 && y<=64 && x<0))return null;
    // A swapped "for" relation across two adjacent rows must not pass
    // purely because each caption is still near the wrong control.
    if(!label.contains(el)){
      const parent=label.parentElement;
      const local=[...parent.querySelectorAll('input,textarea,select')];
      if(local.length===1 && local[0]!==el || !parent.contains(el) ||
         local.length>1 && label.nextElementSibling!==el && el.nextElementSibling!==label)return null;
    }
    const legend=legends[chosen[i]];
    let group='';
    if(fields[i].label.includes(' > ')){
      group=groups[chosen[i]];
      if(!legend || legend.parentElement!==el.closest('fieldset') || legend.parentElement.querySelectorAll(':scope > legend').length!==1 ||
         legend.childNodes.length!==1 || legend.firstChild.nodeType!==3 || legend.closest(blocked) || obscured(legend) ||
         legend.matches('[title],[aria-label],[aria-labelledby],[role],[onclick]') || clean(legend.innerText)!==group ||
         legend.getBoundingClientRect().bottom>a.top+1 || scoped.has(group) && scoped.get(group)!==legend)return null;
      const range=new Range();range.selectNodeContents(legend.firstChild);
      const r=range.getBoundingClientRect();
      if(range.getClientRects().length!==1 || !readable(r,legend))return null;
      start=Math.min(start,r.top);
      if(travel)ids.push(r.x,r.y+dy,r.width,r.height);
      ids.push(legend,legend.parentNode,legend.firstChild,...rect(legend),group);
      scoped.set(group,legend);
    }
    const requested=fields[i].label.split(' > ').at(-1);
    const identifier=requested.startsWith('@')?requested.slice(1):'';
    if(identifier){
      if(identifier!==(el.name || el.id) || identifiers[chosen[i]]!==identifier ||
         nodes.some(n=>n!==el && (n.name===identifier || n.id===identifier)) ||
         legends[chosen[i]] && !group)return null;
    }
    record.push([name,associated,group,identifier]);
    const probe=el.cloneNode(false);
    probe.value=value;
    if(probe.value!==value || !probe.validity.valid)return null;
    const end=Math.max(a.bottom,b.bottom);
    const bounds={x:b.x,y:b.y+dy,w:b.width,h:b.height,start:start+dy,end:end+dy};
    // Offscreen rows supply geometry only. Every row must later pass hit()
    // in a real viewport, including rows whose value is already correct.
    const target=travel && (start<0 || end>innerHeight)?{el,kind:'textbox'}:hit(el,'textbox');
    if(!target)return null;
    rows.push({el,kind:'textbox',name:fields[i].label,value:el.value,target,bounds});
    leaves.push(texts[0]);
    ids.push(el,label,texts[0],name,linked,...rect(label),a.x,a.y+dy,a.width,a.height,...(travel?rect(el):target.box));
    watched.push(label,el);
  }
  for(const legend of scoped.values()){
    pins.push(legend);leaves.push(legend.firstChild);watched.push(legend);
  }
  return {rows,pins,watched,ids,leaves,record};
}`;
