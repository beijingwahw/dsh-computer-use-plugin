import { mouseSource } from './browserMouse.js';
// The field, final button and popup container outlive a month redraw. Only
// accept new day/navigation nodes between two observed pointer streams.
export const calendarWorld = String.raw `(q,label,valid,clean,same,hit)=>{
  const all=(s,e=document)=>[...e.querySelectorAll(s)];
  const one=(s,e=document)=>{const a=all(s,e);return a.length===1?a[0]:null};
  const field=one('input');
  const legacy=field?.classList.contains('hasDatepicker');
  const root=legacy?one('.ui-datepicker'):field?.getAttribute('aria-controls')&&
    document.getElementById(field.getAttribute('aria-controls'));
  if(!root||!field||root.contains(field)||field.type!=='text'||!field.readOnly||field.value||
     !legacy&&(!root.id||root.getAttribute('role')!=='group'))return null;
  const button=()=>all('button').filter(e=>!root.contains(e));
  const end=button()[0];
  if(!end||end.hasAttribute('command')||end.childElementCount||button().length!==1||field===document.activeElement)return null;
  const chain=e=>{const a=[];for(;e;e=e.parentElement)a.push(e);return a};
  const frozen=[...chain(field),...chain(root),...chain(end)];
  const attrs=e=>[e.id,e.getAttribute('type'),e.getAttribute('name'),e.getAttribute('role'),
    e.getAttribute('aria-controls'),e.getAttribute('aria-label'),e.getAttribute('value'),e.getAttribute('title')];
  const identity=[...attrs(field),...attrs(end),root.id,root.getAttribute('role')];
  const xy=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
  const frame=()=>[...xy(field),...xy(end),innerWidth,innerHeight,devicePixelRatio,scrollX,scrollY];
  const layout=frame();
  const clear=e=>chain(e).every(a=>{
    const s=getComputedStyle(a);
    return s.opacity==='1'&&s.filter==='none'&&s.visibility==='visible'&&s.transform==='none';
  });
  const visible=e=>e?.isConnected && !e.closest('[inert],[hidden],[disabled],[aria-disabled=true],[aria-hidden=true],[aria-busy=true],.ui-state-disabled') &&
    !e.matches(':disabled') && !e.isContentEditable && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
    clear(e) && getComputedStyle(e).fontSize!=='0px';
  const closed=()=>!root.getClientRects().length&&getComputedStyle(root).display==='none';
  const title=()=>clean(field.getAttribute('aria-label')??(field.labels?.length===1?field.labels[0].innerText:''));
  const caption=title();
  if(!closed()||!['','Date','日期'].includes(caption)||field.labels?.length>1||field.hasAttribute('aria-labelledby')||
     end.hasAttribute('aria-labelledby')||end.hasAttribute('aria-label')||!hit(end,'button'))return null;
  const base=()=>valid()&&!scrollX&&!scrollY&&visible(field)&&visible(end)&&
    one('input')===field&&button().length===1&&button()[0]===end&&!end.childElementCount&&
    !document.querySelector('form,iframe,object,embed,textarea,select,base,[contenteditable],[commandfor],[formaction],[formtarget],[form],[popovertarget]')&&
    !all('a[href],[role=button],[role=link]').some(e=>!root.contains(e)&&e!==end)&&
    field.type==='text'&&field.readOnly&&title()===caption&&!field.hasAttribute('aria-labelledby')&&
    !end.hasAttribute('command')&&!end.hasAttribute('aria-labelledby')&&!end.hasAttribute('aria-label')&&clean(end.innerText)===label&&
    clean(end.textContent)===label&&same(frozen,[...chain(field),...chain(root),...chain(end)])&&
    same(identity,[...attrs(field),...attrs(end),root.id,root.getAttribute('role')])&&
    same(layout,frame())&&field.classList.contains('hasDatepicker')===legacy&&
    (legacy?one('.ui-datepicker')===root:all('[id]').filter(e=>e.id===root.id).length===1);
  const flat=e=>e&&e.childNodes.length===1&&e.firstChild.nodeType===3&&visible(e)&&clean(e.innerText)===clean(e.textContent);
  const read=()=>{
    if(!base()||field.value||!visible(root))return null;
    const table=one('table',root);
    if(!table||table.tBodies.length!==1||table.tHead?.rows.length!==1||table.tFoot||
       table.tBodies[0].rows.length>6||!visible(table))return null;
    // A sliding panel may already contain a full, laid-out grid while
    // clipping almost all of it. Require the entire table in its viewport.
    const area=root.getBoundingClientRect(),rect=table.getBoundingClientRect();
    if(rect.width<=0||rect.height<=0||rect.left<Math.max(0,area.left)||
       rect.top<Math.max(0,area.top)||rect.right>Math.min(innerWidth,area.right)||
       rect.bottom>Math.min(innerHeight,area.bottom))return null;
    const ids=table.getAttribute('aria-labelledby')?.trim().split(/\s+/);
    const pair=legacy?[one('.ui-datepicker-month',root),one('.ui-datepicker-year',root)]:
      ids?.length===2?ids.map(id=>oneById(id)):null;
    function oneById(id){const a=all('[id]').filter(e=>e.id===id);return a.length===1&&root.contains(a[0])?a[0]:null}
    if(!pair||!pair.every(flat)||pair[0]===pair[1])return null;
    const year=pair.find(e=>/^\d{4}年?$/u.test(clean(e.innerText)));
    const month=pair.find(e=>e!==year);
    if(!year||!month)return null;
    const headers=[...table.tHead.rows[0].cells];
    const rows=[...table.tBodies[0].rows].map(row=>[...row.cells]);
    const cells=rows.flat();
    if(headers.length!==7||rows.some(row=>row.length!==7))return null;
    let y=-Infinity;
    for(const row of [headers,...rows]){
      const top=row[0].getBoundingClientRect().top;
      if(top<=y||row.some((e,i)=>e.colSpan!==1||e.rowSpan!==1||e.getClientRects().length!==1||
        e.getBoundingClientRect().top!==top||e.getBoundingClientRect().height<=0||e.getBoundingClientRect().width<=0||
        i&&e.getBoundingClientRect().left<=row[i-1].getBoundingClientRect().left||
        clean(e.innerText)!==clean(e.textContent)))return null;
      y=top;
    }
    const reading={year:clean(year.innerText),month:clean(month.innerText),week:headers.map(e=>clean(e.innerText)),
      cells:rows.map(row=>row.map(e=>clean(e.innerText)))};
    return {reading,month,year,cells,bounds:[...xy(root),...xy(table),...xy(month),...xy(year)],refs:[table,year,month,...headers,...cells]};
  };
  const sample=(kind)=>{
    if(!base())return null;
    if(kind==='open'||kind==='submit'){
      if(!closed())return 'pending';
      if(kind==='open'&&field.value)return null;
      return {value:field.value,caption};
    }
    const a=read();
    return a?{reading:a.reading,bounds:a.bounds,value:field.value,caption}:'pending';
  };
  const anchor=hit(end,'button').proof;
  const center=e=>{const r=e.getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]};
  function inspect(kind,slot){
    const panel=kind!=='open'&&kind!=='submit';
    const s=sample(panel?'read':kind);
    if(!s||s==='pending')return null;
    let target=kind==='open'?field:end;
    let handler=target,role=kind==='open'?'textbox':'button',name=kind==='open'?caption:label;
    let refs=[],head=[],facts=[];
    if(panel){
      const a=read();
      if(!a)return null;
      refs=a.refs;
      head=[a.month,a.year];
      if(kind==='pick'){
        const cell=a.cells[slot];
        if(!visible(cell)||cell.childElementCount!==1)return null;
        target=cell.firstElementChild;
        name=clean(cell.innerText);
        if(!flat(target)||clean(target.innerText)!==name)return null;
        if(legacy){
          if(target.localName!=='a'||target.getAttribute('href')!=='#'||target.hasAttribute('target')||
             target.hasAttribute('download')||target.hasAttribute('ping')||cell.dataset.handler!=='selectDay'||
             cell.dataset.event!=='click'||cell.dataset.year!==q.iso.slice(0,4)||
             cell.dataset.month!==String(+q.iso.slice(5,7)-1))return null;
          role='link';handler=cell;
          facts=[cell.dataset.year,cell.dataset.month];
        }else handler=target;
      }else{
        const prev=kind==='previous';
        if(legacy){
          const key=prev?'prev':'next';
          target=one('.ui-datepicker-'+key,root);
          if(!target||target.localName!=='a'||target.hasAttribute('href')||target.dataset.handler!==key||
            target.dataset.event!=='click'||target.childElementCount!==1||
            target.firstElementChild.localName!=='span'||!flat(target.firstElementChild))return null;
          role='link';
        }else{
          const list=all('button',root).filter(e=>(prev?['Previous month','上个月']:['Next month','下个月']).includes(clean(e.innerText)));
          if(list.length!==1||!flat(list[0]))return null;
          target=list[0];
        }
        name=clean(target.innerText);
        if(legacy&&(name!==(prev?'Prev':'Next')||target.title!==name))return null;
        handler=target;
      }
      if(!legacy&&(target.localName!=='button'||target.type!=='button'||target.hasAttribute('command')))return null;
    }
    if(!visible(target)||panel&&target.closest('[aria-readonly=true]')||target.hasAttribute('aria-labelledby')||target.hasAttribute('aria-label')&&target!==field)return null;
    const targetHit=hit(target,kind==='open'?'textbox':role==='link'?'anchor':'button');
    if(!targetHit?.proof.point)return null;
    const p=targetHit.proof.point,leaf=document.elementFromPoint(p.x,p.y);
    if(!target.contains(leaf)||leaf!==target&&(!legacy||leaf!==target.firstElementChild))return null;
    if(panel&&head.some(e=>!clear(e)))return null;
    const titles=head.map(e=>center(e));
    if(head.some((e,i)=>document.elementFromPoint(...titles[i])!==e))return null;
    const data={...s,role,name,proof:targetHit.proof,terminal:anchor,titles,
      parent:target!==handler,child:leaf!==target,legacy};
    const nodes=[field,end,target,handler,leaf,...head,...head.map(e=>e.firstChild),...refs,...chain(target)];
    const signature=JSON.stringify([s,role,name,p,titles,facts,attrs(target),target.getAttribute('href')]);
    return {data,nodes,signature,target,p};
  }
  let pending,mouse;
  let opening=false;
  const current=event=>{
    if(!pending)return false;
    const {kind,slot,bound}=pending;
    if(kind==='open'){
      // Focusing the readonly field may already reveal the popup on down.
      const h=hit(field,'textbox');
      if(!opening&&!closed())return false;
      if(event==='mousedown')opening=true;
      return base()&&!field.value&&!!h&&same(center(field),[bound.p.x,bound.p.y]);
    }
    const now=inspect(kind,slot);
    return !!now&&same(now.nodes,bound.nodes)&&now.signature===bound.signature;
  };
  const mouseMonitor=${mouseSource};
  return {
    sample,
    offer(kind,slot){
      const bound=inspect(kind,slot);
      if(!bound)return null;
      pending={kind,slot,bound};
      mouse=mouseMonitor(bound.target,bound.p,current,()=>null);
      return bound.data;
    },
    plannedNode:i=>pending.bound.nodes[i],
    current,
    mouse:phase=>mouse(phase),
    close(){mouse?.('cancel');pending=null}
  };
}`;
