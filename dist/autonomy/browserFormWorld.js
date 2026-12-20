import { editWitnessSource } from './browserEditWorld.js';
import { recordSource } from './browserRecordWorld.js';
import { layoutSource } from './browserLayoutWorld.js';
// Runs in the top-level isolated world. The control list and its initial
// state stay private. Reconstruct the entire permitted state after each edit.
export const formSource = String.raw `(spec,root,clean,same,hit,find,caption,key,forbidden,buttonLabel)=>{
  const review=spec.finish==='review', tableMode=!!spec.tableTitle;
  const blocked='[hidden],[inert],[aria-hidden=true],[aria-disabled=true],[aria-busy=true],[contenteditable],a,button,summary,[role=button],[role=link]';
  const norm=s=>s.normalize('NFKC').toLowerCase();
  const rect=el=>{
    const r=el.getBoundingClientRect();
    return [r.x,r.y+(spec.scroll?scrollY:0),r.width,r.height];
  };
  const textOK=(el,name)=>{
    if(!el || el.childNodes.length!==1 || el.firstChild.nodeType!==3 || el.closest(blocked) ||
       el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.hasAttribute('title') ||
       clean(el.textContent)!==name || clean(el.innerText)!==name ||
       !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return false;
    const st=getComputedStyle(el);
    if(st.textTransform!=='none'||st.clipPath!=='none'||st.webkitTextSecurity!=='none'||st.color==='rgba(0, 0, 0, 0)'||
       ['::before','::after'].some(ps=>!['none','normal','""'].includes(getComputedStyle(el,ps).content)))return false;
    const range=new Range();range.selectNodeContents(el);
    const rs=range.getClientRects();
    return rs.length===1 && [...rs].every(r=>r.width>0 && r.height>0 && r.x>=0 && r.y>=0 &&
      r.right<=innerWidth && r.bottom<=innerHeight &&
      [.1,.5,.9].every(f=>document.elementFromPoint(r.x+f*r.width,r.y+r.height/2)===el));
  };
  const ordered=(list,axis)=>list.every((r,i)=>{
    if(!i)return true;
    const a=list[i-1].target.box,b=r.target.box;
    return a[axis]+a[axis+2]<=b[axis];
  }) && Math.max(...list.map(r=>r.target.box[1-axis]))<
      Math.min(...list.map(r=>r.target.box[1-axis]+r.target.box[3-axis]));
  const collect=()=>{
    const nodes=[...root.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=radio],[role=checkbox]')];
    if(spec.record)return (${recordSource})(root,nodes,spec,clean,hit,caption,rect,key,forbidden,blocked);
    if(!nodes.length || nodes.length>32)return null;
    const owner=nodes[0].form;
    const rows=[], ids=[], watched=[], names=new Set(), groups=new Map(), pins=[];
    let button,table,layout;
    if(spec.rows && !root.querySelector('table')){
      layout=(${layoutSource})(nodes,root,spec,buttonLabel,textOK,hit,find,clean,rect,ids,watched);
      if(!layout)return null;
      button=layout.button;
      pins.push(...layout.pins);
    }else if(spec.rows && !tableMode)return null;
    else if(tableMode){
      const tables=root.querySelectorAll('table');
      if(tables.length!==1 || tables[0].rows.length!==nodes.length || nodes.length!==spec.fields.length || owner!==null)return null;
      table=tables[0];
      const title=table.previousElementSibling;
      if(!title || !['DIV','H1','H2','H3','P'].includes(title.tagName) || !textOK(title,spec.tableTitle) ||
         title.getBoundingClientRect().bottom>table.getBoundingClientRect().top+0.1)return null;
      ids.push(title,table,table.parentNode,...rect(title),...rect(table));
      watched.push(title,table);
      const candidate=table.nextElementSibling;
      if(!candidate || !['DIV','SPAN','BUTTON'].includes(candidate.tagName) || candidate.hasAttribute('role') ||
         candidate.children.length || candidate.closest('a,form,label,[contenteditable]') ||
         [...root.querySelectorAll('button,a,input[type=submit],input[type=button],[role=button],[role=link],summary')].some(el=>el!==candidate))return null;
      if(candidate instanceof HTMLButtonElement)button=find(root);
      else {
        if(candidate.tabIndex!==-1 || candidate.hasAttribute('tabindex') || !textOK(candidate,buttonLabel) ||
          getComputedStyle(candidate).cursor!=='pointer' || candidate.getBoundingClientRect().top<table.getBoundingClientRect().bottom-.1 ||
          [...root.querySelectorAll('div,span')].some(el=>el!==candidate && !el.children.length && clean(el.innerText)===buttonLabel))return null;
        button=hit(candidate,'button');
        if(button)button.proof={...button.proof,custom:true};
      }
      if(button?.el!==candidate)return null;
    }else if(!review)button=find(root);
    if(!review){
      if(!button || button.kind!=='button' || (button.el.form??null)!==owner)return null;
      ids.push(button.el,button.el.parentNode,...button.box,...key(button.el),button.el.value);
      watched.push(button.el);
    }
    for(const [i,el] of nodes.entries()){
      if(!(el instanceof HTMLInputElement) || !['text','radio','checkbox'].includes(el.type) ||
         el.hasAttribute('is') || el.form!==owner || el.readOnly || el.matches(':disabled') || el.hasAttribute('role') ||
         el.hasAttribute('form') || el.hasAttribute('list') || el.hasAttribute('pattern') || el.hasAttribute('title') ||
         el.hasAttribute('aria-labelledby') || el.hasAttribute('aria-describedby') || el.hasAttribute('aria-checked') ||
         el.hasAttribute('aria-readonly') || el.hasAttribute('aria-placeholder') || el.getAttribute('aria-invalid')==='true' ||
         el.closest(blocked) || el.labels.length>1 || el.value.length>4096 || el.indeterminate ||
         el.validity.badInput || el.validity.customError || !['','off','on'].includes(el.autocomplete) ||
         getComputedStyle(el).webkitTextSecurity!=='none')return null;
      const kind=el.type==='text'?'textbox':el.type;
      const label=el.labels[0],aria=el.getAttribute('aria-label');
      if(el.closest('label') && el.closest('label')!==label)return null;
      let name=label?caption(label,el):aria===null?'':clean(aria);
      if(name===null || aria!==null && (!name || name!==clean(aria)) ||
         [...key(el),name].some(v=>typeof v==='string' && forbidden.test(norm(v).replace(/\s+/gu,''))))return null;
      if(layout){
        if(kind!=='textbox' || name && name!==clean(layout.pins[i].innerText))return null;
        name=spec.fields[layout.index[i]].label;
      }else if(tableMode){
        const tr=table.rows[i], [th,td]=tr.cells;
        if(kind!=='textbox'||name||label||el.placeholder||!th||!td||th.tagName!=='TH'||td.tagName!=='TD'||
           th.hasAttribute('role')||th.scope && th.scope!=='row'||tr.cells.length!==2||td.children.length!==1||
           td.firstElementChild!==el||td.textContent.trim()||th.colSpan!==1||th.rowSpan!==1||td.colSpan!==1||td.rowSpan!==1)return null;
        name=clean(th.innerText);
        const a=rect(th),b=rect(el);
        if(!name||!textOK(th,name)||a[0]+a[2]>b[0]+.1||Math.max(a[1],b[1])>=Math.min(a[1]+a[3],b[1]+b[3]))return null;
        pins.push(th);
        ids.push(tr,tr.parentNode,th,td,...a,...rect(td));
      }
      if(name && names.has(norm(name)))return null;
      if(name)names.add(norm(name));
      const target=hit(el,kind);
      if(!target)return null;
      if(label){watched.push(label);ids.push(...rect(label),label.parentNode);}
      if(kind==='radio'){
        if(!el.name || !el.value)return null;
        if(!groups.has(el.name))groups.set(el.name,new Set());
        const values=groups.get(el.name);
        if(values.has(el.value))return null;
        values.add(el.value);
      }
      ids.push(el,el.parentNode,owner,label,name,kind,...key(el),kind==='textbox'?null:el.value,
        getComputedStyle(el).direction,...target.box);
      rows.push({el,name,kind,target,value:kind==='textbox'?el.value:el.checked?'on':'off'});
    }
    return {rows,ids,button,watched,pins,layout};
  };
  const base=collect();
  if(!base)return null;
  const {rows,button,pins}=base;
  // Pin the painted text separately from its control. A pointer-transparent
  // cover can otherwise leave DOM hit testing and the AX name unchanged.
  const captions=[];
  if(spec.record)captions.push(...pins);
  else if(tableMode || base.layout){
    for(const f of spec.fields)captions.push(pins[rows.findIndex(r=>r.name===f.label)]);
    if(!base.layout)captions.push(base.watched[0]);
    else if(base.layout.title)captions.push(base.layout.title);
  }else {
    for(const row of rows){
      const label=row.el.labels[0];
      if(!label)continue;
      if([...label.children].some(n=>n!==row.el))return null;
      captions.push(label);
    }
  }
  const initial=[],writes=[],targets=[],groups=new Set();
  const vector=rows.map(r=>r.value), vectors=[vector.slice()];
  for(const [i,f] of spec.fields.entries()){
    const list=rows.filter(r=>r.kind===f.kind);
    let row;
    if(f.ordinal){
      if(list.length>16 || list.some(r=>r.name || r.el.labels.length || r.el.placeholder || r.el.tabIndex!==0 ||
          r.el.parentNode!==list[0].el.parentNode || getComputedStyle(r.el).direction!=='ltr' ||
          r.kind==='radio' && r.el.name!==list[0].el.name) || !ordered(list,0) && !ordered(list,1))return null;
      row=list[f.ordinal-1];
    }else row=list.find(r=>r.name===f.label);
    if(!row || targets.includes(row))return null;
    const el=row.el;
    if(f.kind==='textbox' && (row.value && row.value!==f.expected ||
       el.maxLength>=0 && el.maxLength<f.expected.length || el.minLength>f.expected.length))return null;
    if(f.kind==='radio'){
      if(groups.has(el.name))return null;
      groups.add(el.name);
      // Native radio activation clears its siblings. Do not silently
      // replace an existing selection, even when the target itself is off.
      if(list.some(r=>r!==row && r.el.name===el.name && r.el.checked))return null;
    }
    targets.push(row);
    initial.push(row.value===f.expected);
    if(row.value===f.expected)continue;
    writes.push(i);
    vector[rows.indexOf(row)]=f.expected;
    vectors.push(vector.slice());
  }
  if(!spec.record && rows.some((r,i)=>r.el.required && (r.kind==='radio'?
     !rows.some((s,k)=>s.kind==='radio' && s.el.name===r.el.name && vector[k]==='on'):
     r.kind==='checkbox'?vector[i]!=='on':!vector[i])))return null;
  // Focusing a different field can commit the user's pending native
  // change before our first beforeinput. Never blur an unrelated edit.
  if(spec.record && writes.length && document.activeElement!==targets[writes[0]].el &&
     document.activeElement?.matches('input,textarea,select,[contenteditable]'))return null;
  const end=review?targets.at(-1).target:button;
  const domains=spec.fields.map(f=>f.kind);
  const action=i=>i===writes.length?end:targets[writes[i]].target;
  const proof=i=>({...action(i).proof,kind:review && i===writes.length?'review':action(i).kind,form:{at:i,initial,domains}});
  let at=0,bad=false,editing=false;
  let expectedY=scrollY,active=document.activeElement;
  const moved=e=>{if(e.target===document && scrollY!==expectedY)bad=true;};
  const close=()=>{
    if(spec.scroll)window.removeEventListener('scroll',moved,true);
    witness.close();
  };
  const matches=i=>{
    if(bad || !witness.intact() || spec.scroll && scrollY!==expectedY)return false;
    const now=collect();
    return !!now && same(now.ids,base.ids) && same(now.rows.map(r=>r.value),vectors[i]);
  };
  const witness=(${editWitnessSource})([...base.watched,...rows.map(r=>r.el)],!!spec.scroll,close);
  if(spec.scroll)window.addEventListener('scroll',moved,true);
  const api={
    scan(){
      if(!matches(at))return null;
      if(spec.scroll)return true;
      return {...action(at),field:at<writes.length,proof:proof(at)};
    },
    node:i=>action(i).el,proof,close,
    headers:()=>captions.map(el=>{
      const t=[...el.childNodes].find(n=>n.nodeType===3 && n.data.trim());
      if(!t)return null;
      const range=new Range();
      range.selectNodeContents(t);
      const r=range.getClientRects()[0];
      return [Math.floor(r.x+r.width/2),Math.floor(r.y+r.height/2+(spec.scroll?scrollY:0))];
    }),
    header:i=>captions[i],
    headerText:i=>spec.record?base.leaves[i]:captions[i].firstChild,
    recordLabels:()=>base.record,
    preserved:i=>initial[i]?targets[i].target:null,
    layout:()=>base.layout?.witness??null,
    submitText(){return button?.proof.custom?button.el.firstChild:null;},
    stopEdits(){witness.finish(button.el);},
    reason:witness.reason,
    write(el,current){
      if(editing || at>=writes.length || action(at).el!==el || !current())return false;
      const row=targets[writes[at]], value=spec.fields[writes[at]].expected;
      editing=true;
      try {
        if(row.kind==='textbox'){
          if(spec.record && document.activeElement!==el &&
             document.activeElement?.matches('input,textarea,select,[contenteditable]') &&
             (!at || document.activeElement!==targets[writes[at-1]].el))return false;
          el.focus({preventScroll:true});
          const focused=()=>document.activeElement===el && document.hasFocus();
          if(!focused() || !current())return false;
          const init={bubbles:true,composed:true,inputType:'insertText',data:value};
          if(!witness.emit(el,new InputEvent('beforeinput',{...init,cancelable:true})) ||
             !focused() || !current() || el.value!=='')return false;
          const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
          if(!focused() || !matches(at+1))return false;
          if(!witness.emit(el,new InputEvent('input',init)) || !focused() || !matches(at+1))return false;
          if(!witness.emit(el,new Event('change',{bubbles:true})) || !focused())return false;
        }else if(!witness.toggle(el))return false;
        return matches(at+1);
      }finally{editing=false;}
    },
    confirm(){return matches(at+1) && (action(at).kind!=='textbox' ||
      document.activeElement===action(at).el && document.hasFocus());},
    review(){return review && at===writes.length && matches(at);},
    advance(){at++;}
  };
  if(!spec.scroll)return api;
  // Scrolling never advances the write cursor. A host can only ask for
  // the exact next edit, with the caption and control fully in view.
  api.travel=valid=>{
    const aligned=(i,y)=>valid() && i===at && expectedY===y && document.activeElement===active && matches(at);
    const here=slot=>{
      const b=targets[slot]?.bounds;
      return b && b.start>=expectedY && b.end<=expectedY+innerHeight;
    };
    const max=Math.max(0,document.scrollingElement.scrollHeight-innerHeight);
    return {
      close,headers:api.headers,header:api.header,headerText:api.headerText,recordLabels:api.recordLabels,
      plannedNode:i=>targets[i].el,
      viewport:()=>({viewport:{width:innerWidth,height:innerHeight,top:expectedY,max},boxes:targets.map(t=>t.bounds),initial}),
      aligned,
      perform(kind,i,y,to,slot,until){
        if(!aligned(i,y) || Date.now()>=until)return 'refused';
        if(kind==='scroll'){
          if(!Number.isSafeInteger(to) || to<0 || to>max || y===to)return 'refused';
          expectedY=to;
          window.scrollTo({top:to,left:0,behavior:'instant'});
          return aligned(i,to)?'observed':'uncertain';
        }
        if(!here(slot) || y!==to)return 'refused';
        if(kind==='review')return slot===targets.length-1 && api.review()?'observed':'refused';
        if(kind!=='textbox' || slot!==writes[at])return 'refused';
        const el=targets[slot].el;
        if(!api.write(el,()=>valid() && matches(at) && Date.now()<until) || !valid() || !api.confirm())return 'uncertain';
        active=el;
        api.advance();
        return 'observed';
      }
    };
  };
  return api;
}`;
