import { mouseSource } from './browserMouse.js';
// Runs in the bound isolated world. Field contents and selections stay here.
// A renderer can apply a compositor scroll before delivering the wheel event.
export const scrollWorld = String.raw `(q,label,valid,clean,same,hit)=>{
  const text=q.kind==='textarea';
  const name=el=>clean(el.getAttribute('aria-label')||el.labels?.[0]?.innerText||'');
  const match=s=>clean(s).normalize('NFKC').toLowerCase();
  const candidates=()=>[...document.querySelectorAll(text?'textarea':'[role="region" i]')]
    .filter(el=>!q.name||match(name(el))===match(q.name));
  const [root,other]=candidates();
  if(!root||other||q.name&&name(root)!==q.name)return null;
  if(text?!(root instanceof HTMLTextAreaElement)||root.hasAttribute('role')||
    root.labels.length>1||root.labels.length&&root.hasAttribute('aria-label')||root.form:
    !['div','section'].includes(root.localName)||!root.hasAttribute('aria-label')||
    [...root.children].some(el=>el.localName!=='br'||el.attributes.length))return null;
  const parent=root.parentElement;
  const unsafe='form,a,button,label,summary,details,[contenteditable],[role="link"],[role="button"],[popover]';
  if(!parent||parent.closest(unsafe)||root.matches('[aria-labelledby],[aria-describedby],[form],[title],[popover],[aria-controls]'))return null;
  const submitters=()=>[...parent.querySelectorAll('button,input[type=submit],[role=button]')];
  const buttons=q.submit?submitters():[];
  const button=buttons[0];
  if(q.submit&&(!(button instanceof HTMLButtonElement)||button.parentElement!==parent||
    buttons.length!==1||parent.querySelector('input,select,a,form,[contenteditable]')||
    [...parent.querySelectorAll('textarea,[role=region]')].some(el=>el!==root)||button.children.length||button.form||button.matches(
      '[form],[formaction],[formtarget],[formmethod],[commandfor],[command],[popovertarget],[aria-labelledby],[aria-label],[title],[role],[aria-haspopup]')||
    clean(button.innerText)!==label||clean(button.textContent)!==label))return null;
  const chain=[];
  for(let n=parent;n;n=n.parentElement)chain.push(n);
  if(chain.length>12||chain.at(-1)!==document.documentElement)return null;
  const anchor=hit(root,'button'),terminal=button&&hit(button,'button');
  if(!anchor||button&&!terminal)return null;
  const style=getComputedStyle(root);
  if(!['auto','scroll'].includes(style.overflowY)||style.writingMode!=='horizontal-tb'||
     style.scrollSnapType!=='none'||root.scrollWidth!==root.clientWidth||root.scrollLeft||
     root.clientHeight<12||root.clientWidth<12||root.shadowRoot||button?.shadowRoot)return null;
  const contents=()=>text?[root.value,root.selectionStart,root.selectionEnd,root.selectionDirection,root.readOnly]:
    [root.textContent];
  const state=()=>[...contents(),root.scrollHeight,root.clientHeight,root.clientWidth,root.scrollWidth,root.scrollLeft,
    style.overflowY,style.scrollSnapType,style.writingMode,name(root),...chain.flatMap(n=>[n.scrollLeft,n.scrollTop])];
  const initial=state(),start=root.scrollTop,max=root.scrollHeight-root.clientHeight;
  const end=q.edge==='top'?0:max;
  const seen=target=>{
    const next=hit(target.el,'button');
    return !!next&&same(target.box,next.box)&&same(target.identity,next.identity);
  };
  let closed=false,bad=false,timer,offset=start,move=null;
  const stable=()=>{
    if(closed||bad||!valid()||!root.isConnected||root.parentElement!==parent||root.form||root.shadowRoot||button?.shadowRoot||
       !same(candidates(),[root])||!same(initial,state())||!seen(anchor)||
       !chain.every((n,i)=>n.parentElement===(chain[i+1]??null)))return false;
    return !button||button.isConnected&&button.parentElement===parent&&seen(terminal)&&
      !button.form&&clean(button.innerText)===label&&same(submitters(),[button]);
  };
  const current=()=>!move&&root.scrollTop===offset&&stable();
  if(!current())return null;
  // Latch even transient replacement, reparenting, input and other scrolling.
  const observer=new MutationObserver(()=>{bad=true});
  const events=['wheel','scroll','scrollend','beforeinput','input','change','keydown','touchstart'];
  const record=e=>{
    if(!move||!e.isTrusted||e.target!==root||move.ended||performance.now()>=move.until){bad=true;return}
    const m=move,d=m.to-m.from;
    if(e.type==='wheel'){
      const p=anchor.proof.point;
      if(m.wheel||e.deltaMode!==0||e.deltaX||e.deltaZ||e.buttons||e.defaultPrevented||
        e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.clientX!==p.x||e.clientY!==p.y||
        !(Math.abs(e.deltaY-d)<0.001||Math.abs(e.deltaY*devicePixelRatio-d)<0.001))bad=true;
      m.wheel=e;
    }else if(e.type==='scroll'&&m.wheel){
      const pos=root.scrollTop;
      if((pos-m.last)*d<=0||(m.to-pos)*d<0)bad=true;
      m.last=pos;
    }else if(e.type==='scrollend'&&m.wheel&&m.last===m.to&&root.scrollTop===m.to)m.ended=true;
    else bad=true;
  };
  const mouse=button&&(${mouseSource})(button,terminal.proof.point,()=>offset===end&&current(),()=>null);
  const close=()=>{
    if(closed)return;
    closed=true;clearTimeout(timer);observer.disconnect();
    for(const k of events)window.removeEventListener(k,record,true);
    if(mouse)mouse('cancel');
  };
  const watch={attributes:true,childList:true,characterData:true,subtree:true};
  for(const n of [root,...buttons,...(root.labels||[])])observer.observe(n,watch);
  for(const n of chain)observer.observe(n,{attributes:true,childList:true});
  for(const k of events)window.addEventListener(k,record,{capture:true,passive:true});
  timer=setTimeout(close,30000);
  const sample=()=>{
    if(!move||!stable()||move.wheel?.defaultPrevented||performance.now()>=move.until)return false;
    return move.ended&&root.scrollTop===move.to?'settled':'pending';
  };
  return {
    close,current,plannedNode:i=>i===-2?document:i===0?root:i===1?button:chain[i-2],
    initial:()=>current()&&{start,max,depth:chain.length,proof:{...anchor.proof,kind:'scroll'},
      terminal:terminal?.proof,readonly:text&&root.readOnly},
    armWheel(from,to){
      if(!current()||from!==offset||!Number.isSafeInteger(to)||Math.abs(to-from)>2048||
         (to-from)*(end-from)<=0||(end-to)*(end-from)<0)return false;
      move={from,to,last:from,until:performance.now()+2000};
      return true;
    },
    sample,
    advance(){
      if(sample()!=='settled')return false;
      offset=move.to;move=null;
      return current();
    },
    mouse:phase=>mouse&&mouse(phase)
  };
}`;
