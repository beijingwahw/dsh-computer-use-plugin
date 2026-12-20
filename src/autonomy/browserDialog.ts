/** Explicit instructions only. Surface text is evidence, never a command. */
export type DialogQuery = Readonly<{ close:boolean; title?:string }>;

export function validDialog(d:DialogQuery,label:string) {
  const literal=(v:unknown):v is string=>typeof v==='string' && v.length>0 && v.length<=96 &&
    !/["“”「」\p{Cc}\p{Cf}]/u.test(v) && v.replace(/\s+/gu,' ').trim()===v;
  return !!d && typeof d.close==='boolean' && Object.keys(d).every(k=>k==='close'||k==='title') &&
    (d.title===undefined||literal(d.title)) && literal(label) &&
    (d.close ? label==='Close' || label==='关闭' : !/^(?:close|关闭|[x×])$/iu.test(label));
}

export function parseDialog(goal:string) {
  if(typeof goal!=='string'||goal.length>640||/[\p{Cf}\p{Cc}]/u.test(goal))return null;
  const close=/^Close the dialog(?: box)?(?: titled "([^"]+)")?(?: by clicking (?:the )?"(?:x|×|Close)")?\.?$/iu.exec(goal);
  const zh=/^请?关闭(?:「([^」]+)」)?对话框。?$/u.exec(goal);
  const en=/^(?:In (?:the )?dialog(?: box)?(?:(?: titled)? "([^"]+)")?, click (?:the )?button "([^"]+)"|Click the button in the dialog(?: box)? labeled "([^"]+)")\.?$/iu.exec(goal);
  const cn=/^请?在(?:「([^」]+)」)?对话框中点击「([^」]+)」按钮。?$/u.exec(goal);
  if(!close && !zh && !en && !cn)return null;
  const title=close?.[1]??zh?.[1]??en?.[1]??cn?.[1];
  const button=en?.[2]??en?.[3]??cn?.[2];
  const dismiss=!button || /^(?:close|关闭|[x×])$/iu.test(button);
  const chinese=zh || button==='关闭' || cn && /^[x×]$/iu.test(button!);
  const label=dismiss?(chinese?'关闭':'Close'):button!;
  const dialog={close:dismiss,...(title?{title}:{})};
  return validDialog(dialog,label)?{role:'button' as const,label,dialog}:null;
}

// Keep original node references and all page strings in the isolated world
// except the bounded risk evidence passed transiently to host policy.
export const dialogWorld = String.raw`(query,label,clean,hit)=>{
  const selector='dialog,[role~="dialog" i],[role~="alertdialog" i],[aria-modal="true" i]';
  const blocked='[hidden],[inert],[aria-hidden="true"],[aria-busy="true"],[aria-disabled="true"]';
  const shown=el=>el.getClientRects().length>0 &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true});
  const around=()=>[...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length || e.matches('dialog[open]'));
  const description=d=>{
    const by=d.getAttribute('aria-describedby');
    if(by===null)return '';
    if(!by || /\s/u.test(by))return null;
    const ids=document.querySelectorAll('#'+CSS.escape(by));
    if(ids.length!==1 || !d.contains(ids[0]))return null;
    return clean(ids[0].textContent);
  };
  const caption=d=>{
    const by=d.getAttribute('aria-labelledby'), raw=d.getAttribute('aria-label');
    if(by!==null){
      if(!by || /\s/u.test(by) || raw!==null)return null;
      const ids=document.querySelectorAll('#'+CSS.escape(by));
      if(ids.length!==1 || !d.contains(ids[0]) || !shown(ids[0]) || ids[0].closest(blocked))return null;
      return clean(ids[0].innerText);
    }
    return clean(raw??d.title??'');
  };
  const read=()=>{
    const roots=around(), d=roots[0];
    if(roots.length!==1 || !document.body.contains(d) || !shown(d) || d.closest(blocked) ||
       !(d.matches('dialog[open],[role="dialog"],[role="alertdialog"]')) ||
       d.matches('dialog:not([open]),[role]:not([role="dialog"],[role="alertdialog"])') ||
       d.querySelector('iframe,object,embed,[contenteditable],input,textarea,select,[role="textbox"],[aria-owns]') ||
       d.closest('[aria-owns]') || d.getElementsByTagName('*').length>256)return null;
    const title=caption(d), desc=description(d);
    if(desc===null)return null;
    if(title===null || query.title!==undefined && query.title!==title)return null;
    const bounds=d.getBoundingClientRect();
    if(bounds.left<0 || bounds.top<0 || bounds.right>innerWidth || bounds.bottom>innerHeight)return null;
    let selected;
    const words=[title,desc,clean(d.innerText)];
    // Generated text may change the visible meaning without changing the DOM.
    for(const node of [d,...d.querySelectorAll('*')]){
      for(const pseudo of ['::before','::after']){
        const extra=getComputedStyle(node,pseudo).content;
        if(!['normal','none','""',"''"].includes(extra))return null;
      }
    }
    for(const node of d.querySelectorAll('[aria-label],[title],[alt]')){
      for(const attr of ['aria-label','title','alt']){
        if(node.hasAttribute(attr))words.push(clean(node.getAttribute(attr)));
      }
    }
    for(const el of d.querySelectorAll('button,[role="button"],input[type="button"]')){
      if(!el.getClientRects().length)continue;
      if(!(el instanceof HTMLButtonElement) || el.hasAttribute('aria-labelledby') || el.hasAttribute('aria-describedby'))return null;
      const text=clean(el.innerText), aria=clean(el.getAttribute('aria-label')??''), tip=clean(el.title);
      const name=aria||text||tip;
      const isClose=s=>/^(?:close|关闭|[x×])$/iu.test(s);
      const names=[aria,text,tip].filter(Boolean);
      words.push(...names);
      if(!names.some(n=>query.close?isClose(n):n.normalize('NFKC').toLowerCase()===label.normalize('NFKC').toLowerCase()))continue;
      if(selected || !shown(el) || !name || names.some(n=>query.close?!isClose(n):n!==label) ||
         !query.close && name!==label || query.close && !names.some(n=>n===label || /^[x×]$/iu.test(n)) ||
         el.form || el.matches('[form],[formaction],[formtarget],[formmethod],[popovertarget],[commandfor],[is],[role]:not([role="button"])') ||
         el.parentElement.closest('a,button,label,summary,[role="button"],[role="link"]') ||
         el.querySelector('a,button,[tabindex],[onclick],[role="link"],[role="button"]') ||
         clean(el.textContent)!==text || el.closest(selector)!==d)return null;
      const b=el.getBoundingClientRect();
      if(b.left<bounds.left || b.top<bounds.top || b.right>bounds.right || b.bottom>bounds.bottom)return null;
      const target=hit(el,'button');
      if(!target)return null;
      selected={target,name};
    }
    if(!selected)return null;
    const risk=words.join(' ');
    if(risk.length>4096 || /[\p{Cf}]/u.test(risk))return null;
    const signature=d.outerHTML;
    if(signature.length>32768)return null;
    return {...selected,d,title,risk,signature,parent:d.parentElement,position:[bounds.x,bounds.y,bounds.width,bounds.height,d.scrollLeft,d.scrollTop]};
  };
  const original=read();
  if(!original)throw Error('No single actionable dialog');
  // Polling alone cannot distinguish a permanent dismissal from a dialog
  // that reopened and disappeared between reads. Latch conflicts, including
  // mutations reverted before the next CDP round trip.
  const d=original.d;
  let clicked=false, absent=false, conflict=false;
  const gone=()=>!d.isConnected || !d.getClientRects().length &&
    (getComputedStyle(d).display==='none' || d.matches('dialog:not([open])'));
  const touches=node=>node===d || node.contains(d) || node.nodeType===1 &&
    (node.matches(selector) || node.querySelector(selector));
  const stop=()=>{observer.disconnect();clearTimeout(timer)};
  const veto=()=>{conflict=true;stop()};
  const inspect=records=>{
    if(conflict || !records.length)return;
    if(records.length>512)return veto();
    for(const r of records){
      const node=r.target;
      if(!clicked && (d.contains(node) || r.type==='attributes' && node.contains(d)))return veto();
      if(r.type==='childList'){
        if(r.addedNodes.length+r.removedNodes.length>512 ||
           [...r.addedNodes].some(touches) || !clicked && [...r.removedNodes].some(touches))return veto();
      }
      if(r.type==='attributes'){
        if(node!==d && node.matches(selector) && node.getClientRects().length)return veto();
        if(clicked && node===d && (r.attributeName==='hidden' && r.oldValue!==null ||
            r.attributeName==='open' && r.oldValue===null ||
            r.attributeName==='style' && /(?:^|;)\s*display\s*:\s*none\b/iu.test(r.oldValue||'')))return veto();
        if(absent && node===d && ['style','class','open','hidden','role','aria-modal'].includes(r.attributeName))return veto();
      }
    }
    if(clicked && gone())absent=true;
  };
  const observer=new MutationObserver(records=>{try{inspect(records)}catch{veto()}});
  const timer=setTimeout(veto,30000);
  observer.observe(document,{attributes:true,attributeOldValue:true,childList:true,characterData:true,subtree:true});
  return {
    stop,
    delivered(){clicked=true;if(!query.close)stop();},
    root:original.d,
    evidence:{name:original.name,title:original.title,risk:original.risk,role:original.d.getAttribute('role')||'dialog'},
    find(){
      inspect(observer.takeRecords());
      if(clicked || conflict)return null;
      const v=read();
      return v && v.d===original.d && v.parent===original.parent && v.target.el===original.target.el &&
        v.name===original.name && v.title===original.title && v.risk===original.risk &&
        v.signature===original.signature && v.position.every((n,i)=>n===original.position[i]) ? v.target:null;
    },
    closed(){
      inspect(observer.takeRecords());
      if(!clicked || conflict || around().some(el=>el!==d))return 'conflict';
      if(d.isConnected && (d.ownerDocument!==document || d.getRootNode()!==document || d.parentElement!==original.parent))return 'conflict';
      if(!gone())return absent || !d.matches(selector)?'conflict':false;
      absent=true;
      return true;
    }
  };
}`;
