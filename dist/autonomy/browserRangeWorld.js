import { mouseSource } from './browserMouse.js';
// All browser references stay in this isolated world. Bind the complete set
// before changing focus. A new matching node never inherits an old offer.
export const rangeWorld = String.raw `(q,label,valid,clean,same,hit,choosePoint)=>{
  const select=s=>[...document.querySelectorAll(s)];
  const roots=()=>select('input[type=range],input[type=number],[role=slider],[role=spinbutton],.ui-slider');
  const boxes=()=>select('input[type=checkbox]');
  const submit=()=>select('button');
  const original=[...roots(),...boxes(),...submit()];
  const n=q.targets.length, end=original.length-1;
  if(roots().length!==n || submit().length!==1 || end-n>8 || (q.checkbox?end-n<q.checkbox:end!==n))return null;
  const title=n=>clean(n.getAttribute('aria-label')??(n.labels?.length===1?n.labels[0].innerText:''));
  const visible=e=>e instanceof HTMLElement && e.isConnected && !e.isContentEditable &&
    !e.closest('[disabled],[hidden],[inert],[aria-busy=true],[aria-hidden=true],[aria-disabled=true],[aria-readonly=true]') &&
    !e.matches(':disabled') && !e.readOnly && !e.form && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
    !['wait','not-allowed'].includes(getComputedStyle(e).cursor) && getComputedStyle(e).fontSize!=='0px';
  const integer=s=>{
    if(typeof s!=='string'||!/^(?:0|-?[1-9]\d{0,6})$/u.test(s)||Math.abs(+s)>1000000)throw Error();
    return +s;
  };
  const attr=(e,key,d)=>e.hasAttribute(key)?integer(e.getAttribute(key)):d;
  const rect=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
  const visibleBox=e=>{
    const r=e.getBoundingClientRect();
    return visible(e)&&e.getClientRects().length===1 && r.x>=0 && r.y>=0 &&
      r.width>=2 && r.height>=2 && r.right<=innerWidth && r.bottom<=innerHeight;
  };
  // A handle can overhang the end of its track. Require the centre of
  // its visible part and the entire 7x7 hit patch inside the viewport.
  const handlePoint=el=>{
    const r=el.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top);
    const right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
    const w=right-left,h=bottom-top;
    if(!visible(el)||el.getClientRects().length!==1||w<r.width*.75||h<r.height*.75)return null;
    const box={x:left,y:top,left,top,right,bottom,width:w,height:h};
    const region=choosePoint(el,box,null,clean);
    return region && {proof:{x:left/innerWidth,y:top/innerHeight,w:w/innerWidth,h:h/innerHeight,point:region.point}};
  };
  const items=original.map((root,i)=>{
    const legacy=i<n && root.matches('div.ui-slider');
    const el=legacy?root.firstElementChild:root;
    const out=legacy?root.nextElementSibling:null;
    const spin=i<n && q.kind==='spinner';
    const native=root instanceof HTMLInputElement && ['range','number'].includes(root.type);
    const kind=i===end?'button':i>=n?'checkbox':q.kind;
    const role=legacy?'generic':spin?'spinbutton':kind;
    const name=i===end?label:title(el);
    const vertical=legacy && root.classList.contains('ui-slider-vertical');
    return {root,el,legacy,out,spin,native,kind,role,name,vertical};
  });
  const nodes=items.map(m=>m.el);
  // Reject ambiguous native/ARIA names and changes to form submission identity.
  const labels=nodes.map(el=>[...(el.labels??[])]);
  const labelValues=labels.map(group=>group.map(l=>clean(l.innerText)));
  const parent=original.map(e=>e.parentElement);
  const attrs=e=>[e.id,e.localName,e.getAttribute('type'),e.getAttribute('name'),e.getAttribute('role'),
    e.getAttribute('tabindex'),e.getAttribute('aria-label'),e.getAttribute('aria-orientation'),e.getAttribute('step'),
    e.getAttribute('value'),e.getAttribute('autocomplete'),e.getAttribute('min'),e.getAttribute('max'),e.getAttribute('aria-valuemin'),e.getAttribute('aria-valuemax')];
  const identity=items.map(({root,el,out})=>[...attrs(root),...attrs(el),...(out?attrs(out):[])]);
  const viewport=()=>[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio];
  const view=viewport();
  const inspect=()=>{
    if(!valid() || scrollX || scrollY || !same(view,viewport()) ||
       !same([...roots(),...boxes(),...submit()],original) ||
       document.querySelector('iframe,frame,object,embed,base,form,[contenteditable],a[href],select,textarea,[role=link]'))return null;
    for(const e of select('input,[tabindex],[role=button],[role=checkbox]')){
      if(!nodes.includes(e) && !(q.kind==='spinner' && items[0].el.parentElement.matches('.ui-spinner') &&
        e.parentElement===items[0].el.parentElement && e.matches('a.ui-spinner-button[tabindex="-1"][aria-hidden=true]:not([href])')))return null;
    }
    const values=[],checked=[],positions=[],points=[],sources=[];
    for(const [i,{root,el,out,legacy,native,kind,name,spin,vertical}] of items.entries()){
      if(labels[i].length>1 || !same(labels[i],[...(el.labels??[])]) ||
         labels[i].some((l,j)=>!visibleBox(l)||clean(l.innerText)!==labelValues[i][j] ||
           el.hasAttribute('aria-label')&&labelValues[i][j]!==name))return null;
      if(!visibleBox(root)||root.parentElement!==parent[i] || el.tabIndex!==0 ||
         el.closest('label,summary,a,details') || el.hasAttribute('aria-labelledby') || el.hasAttribute('aria-valuetext') ||
         el.hasAttribute('form') || el.matches('[popovertarget],[commandfor],[formtarget],[formaction]') ||
         !same([...attrs(root),...attrs(el),...(out?attrs(out):[])],identity[i]))return null;
      const h=legacy?handlePoint(el):hit(el,kind==='button'?'button':'textbox');
      if(!h?.proof.point)return null;
      points.push({...h.proof,kind});
      if(i===end){
        if(el.children.length||clean(el.innerText)!==label||el.hasAttribute('role')&&el.role!=='button'||
          el.hasAttribute('aria-label') && title(el)!==label)return null;
      }else{
        if(title(el)!==name || name.length>64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name))return null;
        if(i>=n){
          if(el.indeterminate || el.hasAttribute('role') || name || el.labels.length || el.hasAttribute('aria-checked'))return null;
          checked.push(el.checked);
        }else if(legacy){
          if(spin || !out || out!==root.nextElementSibling || root.children.length!==1 || root.firstElementChild!==el ||
            !el.matches('span.ui-slider-handle:empty') || el.hasAttribute('role') || root.hasAttribute('role') ||
            vertical!==root.classList.contains('ui-slider-vertical') || vertical===root.classList.contains('ui-slider-horizontal') ||
            !visibleBox(out)||out.childNodes.length!==1||out.firstChild.nodeType!==3||!out.matches('output,div,span')||
            getComputedStyle(root).direction!=='ltr' || el.hasAttribute('aria-valuenow'))return null;
          const r=out.getBoundingClientRect(),b=root.getBoundingClientRect(),k=el.getBoundingClientRect();
          const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
          const along=vertical?b.bottom-k.y-k.height/2:k.x+k.width/2-b.x;
          const ortho=vertical?k.x+k.width/2-b.x-b.width/2:k.y+k.height/2-b.y-b.height/2;
          if(document.elementFromPoint(x,y)!==out||along< -2||along>(vertical?b.height:b.width)+2||Math.abs(ortho)>3)return null;
          const value=integer(clean(out.innerText));
          values.push({value,step:1});positions.push(along);sources.push({slot:i,x,y});
        }else{
          if(spin ? !el.matches('input[type=number],input[role=spinbutton]') || !['text','number'].includes(el.type) :
            !el.matches('input[type=range],div[role=slider],span[role=slider]'))return null;
          if(el.hasAttribute('role') && el.role!==(spin?'spinbutton':'slider'))return null;
          const v=integer(el instanceof HTMLInputElement?el.value:el.getAttribute('aria-valuenow'));
          const min=attr(el,native?'min':'aria-valuemin',spin?undefined:0);
          const max=attr(el,native?'max':'aria-valuemax',spin?undefined:100);
          const step=native?attr(el,'step',1):1;
          if(attr(el,'aria-valuenow',v)!==v || attr(el,'aria-valuemin',min)!==min || attr(el,'aria-valuemax',max)!==max ||
             el.validity && !el.validity.valid || !native && el.hasAttribute('step'))return null;
          values.push({value:v,min,max,step});positions.push(null);
        }
      }
    }
    // Ordinal commands require a single unambiguous visual reading order.
    for(const group of [original.slice(0,n),original.slice(n,end)]){
      if(group.length<2)continue;
      const rs=group.map(e=>e.getBoundingClientRect());
      if(!rs.every((r,i)=>!i||r.top>=rs[i-1].bottom) &&
         !rs.every((r,i)=>!i||r.left>=rs[i-1].right && Math.abs(r.top-rs[0].top)<4))return null;
    }
    return {points,positions,sources,values,checked,layout:original.map(rect)};
  };
  const initial=inspect();
  if(!initial)return null;
  const types=items.map(({role,name})=>({role,name}));
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  let prior=initial,active=-1,guard,mouse,closed=false;
  const current=()=>!closed && eq(inspect(),prior);
  const focus=()=>document.activeElement===nodes[active];
  const changed=(s,slot,delta,toggle)=>{
    if(!s || !eq(s.layout,prior.layout))return false;
    const values=prior.values.map(v=>({...v})),checked=prior.checked.slice();
    if(toggle)checked[slot-n]=true;
    else values[slot].value+=delta;
    if(!eq(values,s.values)||!eq(checked,s.checked))return false;
    return prior.positions.every((v,i)=>!toggle && i===slot && v!==null?
      (s.positions[i]-v)*Math.sign(delta)>0:s.positions[i]===v);
  };
  const stop=()=>{
    if(guard){guard();guard=undefined;}
    if(mouse){mouse('cancel');mouse=undefined;}
    active=-1;
  };
  let down=false,up=false,bad=false,direction=0,next;
  let expiry=0;
  const armed=()=>guard && !bad && !closed && performance.now()<expiry && focus();
  return {
    plannedNode:i=>nodes[i],caption:i=>items[i].out,leaf:i=>items[i].out.firstChild,
    sample:()=>current()?{...prior,types}:null,current,
    start(i,key){
      if(active!==-1||i<0||i>=n||!current())return false;
      const d=q.targets[i]-prior.values[i].value;
      if(!d || key!==(d>0?'ArrowUp':'ArrowDown'))return false;
      active=i;direction=Math.sign(d)*prior.values[i].step;
      down=up=bad=false;next=undefined;
      expiry=performance.now()+8000;
      const observe=e=>{
        let pass=false;
        try{
          pass=!bad && performance.now()<expiry && e.isTrusted && e.target===nodes[i] && focus() &&
            !e.repeat && e.key===key && e.code===key && !e.ctrlKey&&!e.shiftKey&&!e.altKey&&!e.metaKey;
          if(pass && e.type==='keydown'){
            pass=!down && current() && (q.targets[i]-prior.values[i].value)*Math.sign(d)>=Math.abs(direction);
            if(pass)down=true;
          }else if(pass){
            next=inspect();
            pass=down&&!up&&changed(next,i,direction,false);
            if(pass)up=true;
          }
        }catch{pass=false;}
        if(!pass){
          bad=true;
          if(e.key===key){e.preventDefault();e.stopImmediatePropagation();}
        }
      };
      const remove=()=>{
        for(const t of ['keydown','keyup'])window.removeEventListener(t,observe,true);
        clearTimeout(timer);
      };
      const timer=setTimeout(()=>{bad=true;remove()},8500);
      guard=remove;
      for(const t of ['keydown','keyup'])window.addEventListener(t,observe,true);
      nodes[i].focus({preventScroll:true});
      return !!armed() && !down && current();
    },
    ready(){return !!armed() && !down && current()},
    advance(){
      if(!armed() || !down || !up || !eq(next,inspect()))return null;
      prior=next;next=undefined;down=up=false;
      return {...prior,types};
    },
    finish(){
      const ok=!!armed() && !down && current() && prior.values[active].value===q.targets[active];
      stop();
      return ok;
    },
    armClick(i){
      if(active!==-1||!current()||!prior.values.every((v,j)=>v.value===q.targets[j]) ||
         (i!==end && (i!==n+q.checkbox-1 || prior.checked.some(Boolean))) ||
         (i===end && !prior.checked.every((v,j)=>v===(j===q.checkbox-1))))return false;
      active=i;
      const point=prior.points[i].point;
      // HTML pre-activation toggles the checkbox before capture of click.
      const aligned=phase=>i<end && phase==='click' ? changed(inspect(),i,0,true):current();
      mouse=(${mouseSource})(nodes[i],point,aligned,()=>null);
      return true;
    },
    mouse(phase){return mouse?.(phase)??false},
    commitBox(){
      const state=inspect();
      if(active<n||active>=end||!changed(state,active,0,true))return false;
      prior=state;stop();
      return true;
    },
    cancel:stop,
    close(){closed=true;stop()}
  };
}`;
