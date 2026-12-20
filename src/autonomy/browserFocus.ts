import { classifyClickRisk } from './policyEngineUtil';

export interface BrowserFocus {
  mode: 'event' | 'held';
  name?: string;
  ordinal?: number;
}
const focusLabel = (f: BrowserFocus) => f.name ?? (f.ordinal ? 'Textbox '+f.ordinal : 'Textbox');
export function validFocus(f: BrowserFocus, label: string): boolean {
  if (!f || !['event','held'].includes(f.mode) || f.name!==undefined && f.ordinal!==undefined ||
      f.ordinal!==undefined && (!Number.isSafeInteger(f.ordinal) || f.ordinal<1 || f.ordinal>16)) return false;
  return label===focusLabel(f) && classifyClickRisk(label)==='benign' &&
    (f.name===undefined || typeof f.name==='string' && !!f.name && f.name.length<=64 &&
      f.name.replace(/\s+/gu,' ').trim()===f.name && !/["「」\p{C}]/u.test(f.name));
}

export function parseFocus(goal: string) {
  const en=/^focus( into)? (?:the )?(?:(?:([1-9]\d?)(st|nd|rd|th)|"([^"]+)") )?(?:input )?textbox\.?$/i.exec(goal);
  const zh=/^(保持焦点在|将焦点移到|聚焦)(?:第([1-9]\d?)个|「([^」]+)」)?(?:文本框|输入框)。?$/.exec(goal);
  if (!en && !zh) return null;
  const ordinal=Number(en?.[2]??zh?.[2]);
  if (en?.[2] && (String(ordinal)!==en[2] || en[3].toLowerCase()!==(['st','nd','rd'][ordinal-1]??'th'))) return null;
  const name=en?.[4]??zh?.[3];
  const focus: BrowserFocus={
    mode:en?.[1] || zh?.[1]==='将焦点移到'?'event':'held',
    ...(ordinal?{ordinal}:{}), ...(name?{name}:{}),
  };
  const label=focusLabel(focus);
  if (!validFocus(focus,label)) return null;
  return {role:'textbox' as const,label,focus};
}

// Focus does not imply a click, permission to type, or a persistent caret.
// Only event mode may accept an immediate blur back to the document.
export const focusSource=String.raw`(focus,rows,collect,same)=>{
  const named=focus.name!==undefined;
  if(rows.length>16 || !named && rows.some(r=>r.name || r.el.placeholder || r.el.title))return null;
  const candidates=named?rows.filter(r=>r.name===focus.name):rows;
  if(!focus.ordinal && candidates.length!==1)return null;
  const row=candidates[(focus.ordinal??1)-1];
  if(!row || document.activeElement!==document.body)return null;
  const ordered=(axis)=>rows.every((r,i)=>{
    if(!i)return true;
    const a=rows[i-1].target.box,b=r.target.box;
    return a[axis]+a[axis+2]<=b[axis] &&
      Math.max(a[1-axis],b[1-axis])<Math.min(a[1-axis]+a[3-axis],b[1-axis]+b[3-axis]);
  });
  if(focus.ordinal && (!ordered(0) && !ordered(1) ||
      rows.some(r=>r.owner!==row.owner || r.el.tabIndex!==0 || getComputedStyle(r.el).direction!=='ltr')))return null;
  const intact=(structural=false)=>{
    const now=collect(structural);
    return now && now.length===rows.length && rows.every((old,i)=>{
      const r=now[i];
      return old.el===r.el && old.owner===r.owner && old.name===r.name && old.label===r.label && old.value===r.value &&
        same(old.identity,r.identity) && (structural || same(old.target.box,r.target.box));
    });
  };
  const el=row.el;
  let bad=false, count=0, timer, blurred=false;
  const types=['focus','blur','click','beforeinput','input','change','submit'];
  const observe=e=>{
    if(e.type==='focus'){
      if(!e.isTrusted || e.target!==el || ++count!==1)bad=true;
    } else if(e.type==='blur'){
      if(e.target===el)blurred=true;
    } else bad=true;
  };
  const close=()=>{
    clearTimeout(timer);
    for(const type of types)window.removeEventListener(type,observe,true);
  };
  return {
    scan(){return !count && document.activeElement===document.body && intact()?row.target:null;},
    close,
    activate(){
      for(const type of types)window.addEventListener(type,observe,true);
      timer=setTimeout(()=>{bad=true;close();},5000);
      el.focus({preventScroll:true});
      return !bad && count===1;
    },
    confirm(){
      if(bad || count!==1 || !document.hasFocus())return false;
      const active=document.activeElement;
      if(active===el && !blurred && intact())return 'held';
      if(focus.mode==='event' && blurred && active===document.body && intact(true))return 'released';
      return false;
    }
  };
}`;
