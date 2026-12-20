import { classifyClickRisk } from './policyEngineUtil.js';
import { irreversibleClickText } from './autonomyConstitution.js';
const exact = (s) => typeof s === 'string' && s.length > 0 && s.length <= 96 &&
    !/["「」“”\p{C}\p{Zp}\p{Zl}]/u.test(s) && s.replace(/\s+/gu, ' ').trim() === s;
export function validPanelAction(p, label) {
    return !!p && Object.keys(p).every(k => ['kind', 'name', 'button'].includes(k)) &&
        (p.kind === 'tabs' ? exact(p.name) : p.kind === 'sections' && (p.name === undefined || exact(p.name))) &&
        (p.button === undefined || exact(p.button)) && label === (p.button ?? p.name ?? 'Expand section');
}
export function parsePanelAction(goal) {
    if (typeof goal !== 'string' || goal.length > 640 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const en = /^(?:(?:Switch to|Open|Click(?: on)?) (?:the )?tab "([^"]+)"|Click(?: on)? (Tab #[1-9]\d?)|Expand (?:the )?section(?: "([^"]+)"| below)?)(?:,? (?:then|and) click (?:the )?(?:button "([^"]+)"|(Submit)))?\.?$/iu.exec(goal);
    const cn = /^请?(?:(?:打开|切换到|点击)「([^」]+)」标签页|展开(?:「([^」]+)」)?折叠区)(?:，然后点击「([^」]+)」按钮)?。?$/u.exec(goal);
    if (!en && !cn)
        return null;
    const tab = en?.[1] ?? en?.[2] ?? cn?.[1];
    const name = tab ?? en?.[3] ?? cn?.[2];
    const button = en?.[4] ?? (en?.[5] ? 'Submit' : cn?.[3]);
    const panel = { kind: tab ? 'tabs' : 'sections', ...(name ? { name } : {}), ...(button ? { button } : {}) };
    const label = button ?? name ?? 'Expand section';
    return validPanelAction(panel, label) ? { role: 'button', label, panel } : null;
}
export const unsafePanelText = (s) => !exact(s) || classifyClickRisk(s) === 'destructive' || irreversibleClickText(s);
export function safePanelPrompt(s) {
    return typeof s === 'string' && s.length > 0 && s.length <= 4096 && !/[\p{C}]/u.test(s) &&
        classifyClickRisk(s) !== 'destructive' && !irreversibleClickText(s);
}
// One activation must explain the complete state vector. A tab is exclusive.
// A modern accordion may retain other expanded sections, but must not toggle
// one of those on behalf of an instruction that only names the target.
export const panelTransitionSource = String.raw `(q,group,clean,hit,find)=>{
  const {base,read}=group, {rows,modern,list}=base;
  const i=q.name===undefined?(rows.length===1?0:-1):rows.findIndex(r=>r.name===q.name);
  const r=rows[i];
  if(!r || r.active || rows.some(w=>w.busy) ||
    new Set(rows.map(w=>w.name.normalize('NFKC').toLowerCase())).size!==rows.length)
    throw Error('Missing unambiguous inactive panel');
  const {h,el,panel,name}=r;
  const stateAttr=modern?'aria-expanded':'aria-selected';
  const before=rows.map(w=>w.active);
  const after=rows.map((w,j)=>j===i || modern && w.active);
  const interactive='a[href],button,input,textarea,select,label,summary,[role="link"],[role="button"],[role="tab"],[contenteditable]';
  const blocked='[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[aria-busy="true"],[disabled]';
  const visible=e=>e.getClientRects().length && e.checkVisibility({checkVisibilityCSS:true,checkOpacity:true,contentVisibilityAuto:true});
  const safe=e=>!e.closest(blocked) && !e.matches(':disabled') && visible(e) &&
    !e.matches('[aria-owns],[form],[commandfor],[popovertarget],[is],[aria-describedby]') &&
    (!e.title || clean(e.title)===clean(e.innerText)) && clean(e.textContent)===clean(e.innerText) &&
    e.getElementsByTagName('*').length<=64 && [e,...e.querySelectorAll('*')].every(n=>
      !n.matches('[aria-owns],[contenteditable]') && ['::before','::after'].every(k=>
        ['none','normal','""',"''"].includes(getComputedStyle(n,k).content)));
  const paired=w=>{
    const id=w.panel.getAttribute('aria-labelledby');
    if(!id || id!==w.h.id && id!==w.el.id || modern && w.panel.getAttribute('role')!=='region')return false;
    const matches=document.querySelectorAll('#'+CSS.escape(id));
    return matches.length===1 && (matches[0]===w.h || matches[0]===w.el);
  };
  const vector=active=>{
    const g=read();
    if(!g || g.rows.some((w,j)=>w.busy || w.active!==active[j] || !paired(w) ||
        w.h.parentElement.closest(interactive) || w.h.closest('[aria-owns]')))return null;
    return g;
  };
  const ancestry=(node,root)=>{
    const elements=[];
    for(let n=node.parentElement;n&&elements.length<8;n=n.parentElement){
      elements.push(n);
      if(n===root)return elements;
    }
    throw Error('No bounded panel event path');
  };
  const pathIntact=(node,path)=>path.every((p,j)=>p===(j?path[j-1]:node).parentElement);
  const parents=ancestry(el,list);
  const header=()=>{
    if(!pathIntact(el,parents) || !safe(h) || !safe(el) || el.querySelector(interactive) ||
       h!==el && (el.parentElement!==h || h.children.length!==1) ||
       modern && h.localName!=='button' && h.getAttribute('role')!=='button')return null;
    return hit(el,q.kind==='tabs'?'tab':'section');
  };
  if(!vector(before)||!header())throw Error('Invalid panel control');
  let phase='ready',conflict=false,candidate,confirmed;
  const stop=()=>{observer.disconnect();clearTimeout(timer)};
  const veto=()=>{conflict=true;stop()};
  // A reverted selection or replaced owner may be invisible to polling.
  // Keep the first violation, including within one task/microtask.
  const keys=new Set(['id','role','aria-controls','aria-labelledby','aria-label','aria-owns','href','disabled',
    'aria-disabled','inert','form','formaction','commandfor','popovertarget','title','type','target','download']);
  const owners=rows.flatMap(w=>[w.h,w.el,w.panel]);
  // Process attribute changes in reverse. The old value of the next
  // record is the new value of the current record, even within one callback.
  const changed=records=>{
    if(records.length>512)return veto();
    const later=new Map();
    for(let pos=records.length-1;pos>=0;pos--){
      const m=records[pos],t=m.target,attr=m.attributeName;
      if(m.type==='childList'){
        if(m.removedNodes.length+m.addedNodes.length>512 || [...m.removedNodes].some(n=>owners.some(e=>n.contains(e))) ||
          [...m.addedNodes].some(n=>n.nodeType===1 && (n.matches('dialog,[role=dialog],[role=alertdialog]')||
          n.querySelector('dialog,[role=dialog],[role=alertdialog]'))))return veto();
      }
      if(candidate && panel.contains(t) && (m.type!=='attributes' || attr!=='class'))return veto();
      if(candidate && (candidate.el.contains(t) || m.type==='childList' && [...m.removedNodes].some(n=>n.contains(candidate.el)))){
        if(m.type!=='attributes'||attr!=='class')return veto();
      }
      if(owners.includes(t) && keys.has(attr) || m.type!=='attributes' && rows.some(w=>w.h.contains(t)))return veto();
      if(attr==='aria-busy' && (t===list || owners.includes(t)) && phase!=='transition')return veto();
      for(const [j,w] of rows.entries()){
        const flag=t===w.h && (attr===stateAttr||attr==='aria-expanded');
        const hidden=t===w.panel && (attr==='aria-hidden'||attr==='hidden');
        if(!flag&&!hidden)continue;
        const key=j+':'+attr;
        const value=later.has(key)?later.get(key):t.getAttribute(attr);
        later.set(key,m.oldValue);
        if(m.oldValue===value)continue;
        if(phase!=='transition' || before[j]===after[j])return veto();
        const indicates=(v,on)=>attr==='hidden'?(v===null)===on:v===String(flag?on:!on);
        if(!indicates(m.oldValue,before[j]) || !indicates(value,after[j]))return veto();
      }
    }
  };
  const observer=new MutationObserver(records=>{try{changed(records)}catch{veto()}});
  const timer=setTimeout(veto,30000);
  observer.observe(document,{attributes:true,attributeOldValue:true,characterData:true,childList:true,subtree:true});
  const valid=()=>{changed(observer.takeRecords());return !conflict};
  const prompt=()=>{
    if(panel.getElementsByTagName('*').length>256 || panel.querySelector('iframe,object,embed,form,input,textarea,select,[contenteditable],[aria-owns]'))return null;
    const words=[clean(panel.innerText)];
    for(const node of [panel,...panel.querySelectorAll('*')]){
      for(const a of ['title','alt','aria-label','aria-description']){
        if(node.hasAttribute(a))words.push(clean(node.getAttribute(a)));
      }
      if(node.hasAttribute('aria-describedby')||['::before','::after'].some(k=>
          !['normal','none','""',"''"].includes(getComputedStyle(node,k).content)))return null;
    }
    const text=words.join(' ');
    return text.length>0&&text.length<=4096&&!/[\p{Cc}\p{Cf}]/u.test(text)?text:null;
  };
  const state=()=>{
    const g=vector(after), b=panel.getBoundingClientRect();
    if(!g||!pathIntact(el,parents)||!safe(h)||!safe(el)||!visible(panel)||panel.closest(blocked)||b.width<1||b.height<1||b.bottom<=0||
       b.right<=0||b.left>=innerWidth||b.top>=innerHeight)return null;
    return JSON.stringify([after,b.x,b.y,b.width,b.height,panel.scrollWidth,panel.scrollHeight,panel.childElementCount]);
  };
  return {
    stop,h,panel,name,modern,
    path(){return candidate?candidate.path:parents},
    active(){return phase==='open'&&valid()&&state()===confirmed},
    risk(){return candidate?.risk},
    delivered(){
      if(!valid())return;
      if(phase==='ready')phase='transition';
      else if(phase==='open'){phase='done';stop()}
      else veto();
    },
    scan(){
      if(!valid())return null;
      if(phase==='ready'){
        const target=vector(before) && header();
        if(!target)return null;
        target.proof.navigation={name,index:i,count:rows.length};
        return {...target,index:i,panel};
      }
      if(phase!=='open'||!q.button)return null;
      const live=state();
      if(!live || candidate && live!==confirmed)return null;
      const target=find(panel,q.button);
      if(!target)return candidate?null:target;
      const b=target.el;
      if(target.kind!=='button'||!safe(b)||b.parentElement.closest(interactive)||
        b.closest('[role="tabpanel"],[role="region"]')!==panel||
        [...panel.querySelectorAll('button,[role="button"]')].some(e=>e!==b && visible(e) &&
          [e.innerText,e.getAttribute('aria-label')].some(s=>s && clean(s).normalize('NFKC').toLowerCase()===q.button.normalize('NFKC').toLowerCase())))return null;
      const risk=prompt();
      if(!risk)return null;
      if(!candidate){
        candidate={el:b,path:ancestry(b,panel),risk};
        confirmed=live;
      }
      return b===candidate.el && pathIntact(b,candidate.path) && candidate.risk===risk?target:null;
    },
    confirm(){
      if(phase!=='transition'||!valid())return 'conflict';
      return state();
    },
    accept(signature){
      if(!valid()||phase!=='transition'||!signature||state()!==signature)return false;
      phase='open';confirmed=signature;return true;
    }
  };
}`;
