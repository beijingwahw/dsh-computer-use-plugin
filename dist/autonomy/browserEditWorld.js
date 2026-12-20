// One passive witness per isolated form. An unchanged final vector cannot
// prove that a control stayed attached or that no other input took place.
// A violation is latched until release. No DOM references cross into policy.
export const editWitnessSource = String.raw `(pins,wholePage=false,onExpiry)=>{
  const nodes=new Set(pins), events=['click','submit','reset','beforeinput','input','change'];
  let fault, closed=false, pending, terminal, clicked, timer;
  const stop=reason=>{fault??=reason;return false;};
  const record=e=>{
    if(e.type==='click' && !clicked && (terminal?.contains(e.target) ||
        pending?.expected[0]==='click' && pending.el===e.target)){
      // Partition records at the actual click. A prior change (including
      // pointerdown) cannot masquerade as metadata added by that click.
      inspect(observer.takeRecords());
      clicked=terminal || pending.el;
      if(terminal)return;
    }
    if(terminal && clicked && e.type==='submit')return;
    if(clicked && !terminal && e.type==='input'){
      inspect(observer.takeRecords());
      clicked=undefined;
    }
    if(!pending || pending.el!==e.target || pending.expected[pending.at]!==e.type ||
       pending.exact && pending.exact!==e)stop('unexpected_event');
    else pending.at++;
  };
  const inspect=changes=>{
    for(const change of changes){
      // A click handler can annotate the clicked element. Permit only a
      // fresh, still-present data attribute on that receiver. Rewrites,
      // temporary additions and changes on any other control stay fatal.
      if(!wholePage && clicked && change.type==='attributes' && change.target===clicked &&
         change.attributeNamespace===null && change.oldValue===null &&
         change.attributeName.startsWith('data-') && clicked.hasAttribute(change.attributeName))continue;
      if(wholePage || change.type!=='childList')return stop('mutation');
      // Ancestors are watched for removal of a pinned subtree only.
      // An unrelated status banner alongside the form is harmless here.
      for(const el of nodes){
        if(el.contains(change.target))return stop('mutation');
        for(const removed of change.removedNodes)if(removed.contains(el))return stop('mutation');
        for(const added of change.addedNodes)if(added.contains(el))return stop('mutation');
      }
    }
  };
  const observer=new MutationObserver(inspect);
  const intact=()=>{
    inspect(observer.takeRecords());
    return !fault && !closed;
  };
  const close=()=>{
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    observer.disconnect();
    for(const event of events)window.removeEventListener(event,record,true);
  };
  const dispatch=(el,expected,exact)=>{
    if(pending || terminal || !intact())return stop('unexpected_event');
    pending={el,expected,at:0,exact};
    try{
      const ok=exact?el.dispatchEvent(exact):(HTMLElement.prototype.click.call(el),true);
      if(!ok)return stop('cancelled');
      if(pending.at!==expected.length)return stop('missing_event');
      return intact();
    }finally{pending=undefined;clicked=undefined;}
  };
  const guard={subtree:true,attributes:true,attributeOldValue:true,characterData:true,childList:true};
  if(wholePage)observer.observe(document.documentElement,{subtree:true,attributes:true,characterData:true,childList:true});
  else{
    const parents=new Set();
    for(const node of nodes){
      observer.observe(node,guard);
      for(let p=node.parentNode;p && !nodes.has(p) && !parents.has(p);p=p.parentNode){
        parents.add(p);
        observer.observe(p,{childList:true});
      }
    }
  }
  for(const event of events)window.addEventListener(event,record,true);
  timer=setTimeout(()=>{stop('expired');close();onExpiry?.();},31000);
  return {
    intact,close,reason:()=>fault??'uncertain',
    emit:(el,event)=>dispatch(el,[event.type],event),
    toggle:el=>dispatch(el,['click','input','change']),
    finish(el){terminal=el;},
  };
}`;
