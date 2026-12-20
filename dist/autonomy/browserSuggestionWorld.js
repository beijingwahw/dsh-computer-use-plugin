import { mouseSource } from './browserMouse.js';
import { suggestionWait } from './browserFeedbackProbe.js';
import { optionTap, tapAreaSource, tapSource } from './browserTap.js';
// Bound once in the isolated renderer. Never inspect a data provider, hidden
// choices or application globals. Only an opened list can supply a selection.
export const suggestionWorld = String.raw `(q,label,valid,clean,same,hit,touch)=>{
  const place=(${optionTap.toString()});
  const area=(${tapAreaSource});
  const field=document.querySelector('input'),legacy=field?.matches('.ui-autocomplete-input');
  const controls='input,textarea,select,button,a[href],[contenteditable],[role=button],[role=link]';
  const unsupported='base,iframe,object,embed,dialog,form,[popover],[commandfor],[popovertarget],[formaction],[form]';
  const bad='[disabled],[hidden],[inert],[aria-disabled=true],[aria-hidden=true],[aria-busy=true],[aria-owns],[contenteditable],[onclick],[onmousedown],[oninput],[onchange],[title],[is]';
  if(!(field instanceof HTMLInputElement)||field.labels?.length!==1||
     !field.id||field.type!=='text'||field.readOnly||field.value!==''||
     field.matches('[list],[pattern],[value],[required],[placeholder],[aria-label],[aria-labelledby],[aria-describedby]')||
     !['','off'].includes(field.autocomplete)||field.maxLength>=0&&field.maxLength<q.prefix.length)return null;
  const tag=field.labels[0],name=clean(tag.innerText);
  const button=document.querySelector('button');
  const row=field.parentElement;
  const list=legacy?document.querySelector('ul.ui-autocomplete'):document.getElementById(field.getAttribute('aria-controls')||'');
  const interactive=button?[field,button]:[field];
  if(!row||!name||tag.parentElement!==row||tag.htmlFor!==field.id||tag.children.length||
    !list||!list.id||list.contains(row)||list.children.length||
    document.querySelectorAll('ul.ui-autocomplete,[role=listbox]').length!==1||
    (legacy?field.matches('[role],[aria-controls]'):!list.matches('[role=listbox]')||
       !field.matches('[role=combobox][aria-autocomplete=list][aria-expanded=false]'))||
    q.submit&&!button||button&&(button.parentElement!==row||button.children.length||button.type==='reset'||
       button.hasAttribute('role')||button.matches('[aria-label],[aria-labelledby]')||
       clean(button.innerText)!==(q.submit?label:label==='候选项'?'提交':'Submit')))return null;
  const buttonName=button?clean(button.innerText):'';
  const trace=[field,tag,list];
  if(button)trace.push(button);
  for(const start of [row,list.parentElement])for(let e=start;e;e=e.parentElement)if(!trace.includes(e))trace.push(e);
  if(trace.length>16||trace.some(e=>[e.id,e.getAttribute('name')].some(t=>t&&
     /captcha|password|passcode|secret|credential|otp|pin$|token|login|account|payment|cardnumber|验证码|密码|口令|密钥|账号|支付/iu.test(
       t.normalize('NFKC').replace(/[\s_.-]/gu,'')))))return null;
  const originalClass=field.getAttribute('class');
  const parents=trace.map(e=>e.parentNode);
  function plain(e){
    if(!e||e.closest(bad)||!e.checkVisibility({checkVisibilityCSS:true,checkOpacity:true,contentVisibilityAuto:true}))return false;
    for(let a=e;a;a=a.parentElement){
      const s=getComputedStyle(a);
      if(a.shadowRoot||s.direction!=='ltr'||s.writingMode!=='horizontal-tb'||s.opacity!=='1'||s.transform!=='none'||
         s.translate!=='none'||s.rotate!=='none'||s.scale!=='none'||s.filter!=='none'||s.clipPath!=='none'||
         s.clip!=='auto'||s.maskImage!=='none'||s.webkitTextSecurity!=='none'||s.textTransform!=='none'||
         s.webkitTextFillColor==='rgba(0, 0, 0, 0)'||s.color==='rgba(0, 0, 0, 0)'||
         ['::before','::after'].some(k=>!['normal','none','""'].includes(getComputedStyle(a,k).content)))return false;
    }
    return true;
  }
  const box=e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height]};
  const original=[...box(field),...box(tag),...(button?box(button):[]),innerWidth,innerHeight,devicePixelRatio];
  // Font fallback after the first character can shift the input baseline
  // by half a CSS pixel. Once observed, freeze the new position as well.
  const viewport=()=>[...box(field),...box(tag),...(button?box(button):[]),innerWidth,innerHeight,devicePixelRatio];
  const closed=()=>!list.getClientRects().length&&(legacy||field.getAttribute('aria-expanded')==='false');
  const base=()=>valid()&&!scrollX&&!scrollY&&!document.querySelector(unsupported)&&
    same([...document.querySelectorAll(controls)],interactive)&&
    trace.every((e,i)=>e.isConnected&&e.parentNode===parents[i])&&field.type==='text'&&!field.readOnly&&
    field.labels.length===1&&field.labels[0]===tag&&clean(tag.innerText)===name&&
    document.querySelectorAll('ul.ui-autocomplete,[role=listbox]').length===1&&
    (legacy||field.getAttribute('aria-controls')===list.id&&list.matches('[role=listbox]'))&&
    document.getElementById(list.id)===list&&
    same(viewport(),original)&&
    plain(tag)&&plain(field)&&!!hit(tag,'label')&&!!hit(field,'button')&&
    (!button||plain(button)&&clean(button.innerText)===buttonName&&!button.children.length);
  if(!base()||!closed()||button&&!hit(button,'button'))return null;
  const proof=(el,kind)=>{const h=hit(el,'button');return h?.proof.point?{...h.proof,kind}:null};
  const edit=proof(field,'textbox'),submit=button?proof(button,'button'):undefined;
  const submitReady=()=>!!submit&&!!hit(button,'button')&&(!touch||area(button,submit.point));
  if(q.submit&&!submitReady())return null;
  let phase='ready',own,dead=false,mouse,token=0,revision=0,frame,chosen,tagged=false,pressed=false;
  const signal=(${suggestionWait})();
  let sampledRevision;
  const mutations=records=>{
    const before=revision;
    if(records.length>512)dead=true;
    for(const r of records){
      const e=r.target;
      if(list.contains(e)){
        if(phase==='loading'){revision++;continue}
        // The widget may briefly highlight the hovered row. Its actual row,
        // label and center patch must remain unchanged at every mouse event.
        if(phase==='picking'&&legacy&&chosen?.target===e&&r.attributeName==='class'&&
           [r.oldValue,e.className].every(s=>/^ui-menu-item-wrapper(?: ui-state-active)?$/.test(s)))continue;
        // Closing the popup is part of selection. After the first positive
        // readback, even a transient reopen invalidates the submit capability.
        if(phase==='selecting'||phase==='done')continue;
        dead=true;
      }else if(legacy&&e===field&&r.attributeName==='class'&&phase==='loading'&&
          [originalClass,originalClass+' ui-autocomplete-loading'].includes(r.oldValue)&&
          [originalClass,originalClass+' ui-autocomplete-loading'].includes(field.getAttribute('class'))){revision++}
      else if(e===field&&!legacy&&['aria-expanded','aria-activedescendant','aria-busy'].includes(r.attributeName)&&
          ['loading','selecting'].includes(phase)){revision++}
      else if((field===e||button===e)&&r.attributeName?.startsWith('data-')&&['loading','selecting','done'].includes(phase))continue;
      else if(tag.contains(e)||button?.contains(e)||field===e||trace.includes(e)&&r.type==='attributes'||
          r.type==='childList'&&[...r.removedNodes].some(n=>trace.some(p=>n.contains(p))))dead=true;
    }
    if(dead||revision!==before)signal.wake();
  };
  const observer=new MutationObserver(mutations);
  const drain=()=>{mutations(observer.takeRecords());return !dead};
  const witness=e=>{
    if(e===own)return;
    if(e.type==='click'&&e.isTrusted&&((phase==='picking'&&chosen?.target===e.target)||
      (phase==='sending'&&e.target===button)))return;
    if(e.target===field&&['input','change'].includes(e.type)&&phase==='selecting'&&field.value===chosen?.text)return;
    dead=true;
  };
  const events=['input','beforeinput','change','click','submit','keydown'];
  function close(){dead=true;signal.close();clearTimeout(timer);observer.disconnect();for(const k of events)window.removeEventListener(k,witness,true)}
  const timer=setTimeout(close,31000);
  observer.observe(document,{childList:true,subtree:true,attributes:true,attributeOldValue:true,characterData:true});
  for(const k of events)window.addEventListener(k,witness,true);

  const textBoxes=node=>{
    const range=new Range();
    range.selectNodeContents(node);
    return [...range.getClientRects()].map(r=>[r.x,r.y,r.width,r.height]);
  };
  let touchEnded=false;
  function rows(){
    const focused=document.activeElement;
    if(!drain()||!base()||field.value!==q.prefix||focused!==field&&
       (legacy||phase!=='picking'||!pressed||focused!==document.body&&focused!==chosen.target))return false;
    if((legacy&&field.getAttribute('class')!==originalClass)||!list.getClientRects().length||!list.children.length||list.getAttribute('aria-busy')==='true')return null;
    if(!revision||list.children.length>32||!plain(list)||!legacy&&field.getAttribute('aria-expanded')!=='true')return false;
    const items=[];
    for(const item of list.children){
      const target=legacy?item.firstElementChild:item;
      if(legacy?!item.matches('li.ui-menu-item')||item.children.length!==1||!target?.matches('div.ui-menu-item-wrapper'):
          !item.matches('[role=option]'))return false;
      if(!target||!plain(target)||target.childNodes.length!==1||target.firstChild.nodeType!==3||
         item.matches('[aria-label],[aria-labelledby],[aria-disabled=true],.ui-state-disabled')||
         target.matches('[aria-label],[aria-labelledby]')||target.textContent.length>80||
         target.innerText!==target.textContent||!target.getClientRects().length)return false;
      const b=box(item);
      // Chromium synthesizes hover after touchend. A legacy highlight
      // replaces the outside margin with a border. Admit only its exact
      // footprint, with the same text rectangles and underlying row.
      if(touchEnded&&legacy&&phase==='picking'&&chosen?.target===target&&
         target.className==='ui-menu-item-wrapper ui-state-active'){
        const s=getComputedStyle(target),[x,y,w,h]=chosen.wrapper;
        if(s.margin!=='-1px'||s.borderWidth!=='1px'||!same(box(target),[x-1,y-1,w+2,h+2])||
           !same(b,[chosen.box[0],chosen.box[1]-1,chosen.box[2],chosen.box[3]+2]))return false;
        b[1]++;b[3]-=2;
      }
      if(b[2]<7||b[3]<7||items.length&&b[1]<items.at(-1).bottom-0.5)return false;
      items.push({item,target,node:target.firstChild,text:target.innerText,bottom:b[1]+b[3],box:b});
    }
    const key=JSON.stringify([revision,box(list),list.scrollTop,items.map(v=>[v.text,v.box])]);
    return {items,key};
  }
  const equal=(a,b)=>!!a&&!!b&&a.key===b.key&&a.items.every((v,i)=>v.item===b.items[i].item&&
    v.target===b.items[i].target&&v.node===b.items[i].node);
  const selected=()=>drain()&&base()&&closed()&&field.value===chosen.text&&field.validity.valid&&
    (!q.submit||submitReady());
  const current=()=>{
    if(!drain()||!base())return false;
    if(phase==='ready')return field.value===''&&closed()&&(!button||!!hit(button,'button'))&&(!q.submit||submitReady())&&!list.children.length;
    if(phase==='picking'){
      if(!equal(frame,rows())||touch&&JSON.stringify(textBoxes(chosen.node))!==chosen.textBoxes)return false;
      const h=hit(chosen.target,'button');
      return !!h&&h.proof.point.x===chosen.x&&h.proof.point.y===chosen.y&&
        (!touch||area(chosen.target,h.proof.point)&&(!chosen.extra||area(chosen.target,chosen.extra)));
    }
    if(phase==='sending')return selected();
    return false;
  };
  function deliver(e){
    own=e;
    try{return field.dispatchEvent(e)&&document.activeElement===field&&!dead}
    finally{own=null}
  }
  const listen=touch?(${tapSource}):(${mouseSource});
  return {
    close,current,
    info:()=>({depth:trace.length,legacy:!!legacy,name,buttonName,edit,submit,touch:!!touch}),
    plannedNode:i=>i===-2||i===-3||i===-4?document:i===50?chosen.item:i===51?chosen.target:i===52?chosen.node:trace[i],
    write(){
      if(phase!=='ready'||!current()||tagged)return false;
      tagged=true;
      field.focus({preventScroll:true});
      const init={data:q.prefix,inputType:'insertReplacementText',bubbles:true,composed:true};
      if(!current()||!deliver(new InputEvent('beforeinput',{...init,cancelable:true}))||!current())return false;
      phase='loading';
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,q.prefix);
      if(!deliver(new InputEvent('input',init)))return false;
      const y=viewport()[1];
      if(Math.abs(original[1]-y)<=0.5)original[1]=y;
      return drain()&&base()&&field.value===q.prefix;
    },
    waitForList(delay,limit){
      if(!drain()||phase!=='loading'||sampledRevision===undefined)return false;
      // The mutation may have arrived between the sample and this CDP call.
      if(!delay&&revision!==sampledRevision)return true;
      return signal.wait(delay,limit);
    },
    sample(){
      if(phase!=='loading')return false;
      const reading=rows();
      sampledRevision=revision;
      if(!reading){frame=null;return reading}
      if(!equal(frame,reading)){frame=reading;token++}
      return {token,names:frame.items.map(x=>x.text)};
    },
    bind(id,index,route=false){
      if(phase!=='loading'||!frame||token!==id||!equal(frame,rows()))return false;
      chosen=frame.items[index];
      if(!chosen||!chosen.text.startsWith(q.prefix)||!chosen.text.endsWith(q.suffix))return false;
      const p=proof(chosen.target,'option');
      if(!p||touch&&!area(chosen.target,p.point))return false;
      const range=new Range();range.selectNodeContents(chosen.node);
      const rects=[...range.getClientRects()];
      const b=chosen.target.getBoundingClientRect();
      if(!rects.length||rects.length>3||rects.some(r=>r.left<b.left-1||r.right>b.right+1||
        r.top<b.top-1||r.bottom>b.bottom+1||!r.width||!r.height))return false;
      chosen.x=p.point.x;chosen.y=p.point.y;
      if(touch){
        chosen.wrapper=box(chosen.target);
        chosen.textBoxes=JSON.stringify(textBoxes(chosen.node));
      }
      // The active row can expand by a one-pixel border on hover. Pin the
      // actual patch before hover, and check both patches on every event.
      if(route&&touch&&legacy&&q.submit&&submit){
        const patch=place(p.point,submit.point,b.width);
        if(patch!==p.point&&area(chosen.target,patch))chosen.extra=patch;
      }
      phase='picking';
      mouse=listen(chosen.target,chosen.extra||p.point,event=>{
        if(!current())return false;
        if(touch&&event==='touchend')touchEnded=true;
        if(event==='mousedown')pressed=true;
        return true;
      },()=>{phase='selecting';return null});
      return {proof:p,extra:chosen.extra,centers:rects.map(r=>[Math.floor(r.x+r.width/2),Math.floor(r.y+r.height/2)])};
    },
    readback(){
      if(!['selecting','selected'].includes(phase)||!drain()||!base())return false;
      if(!selected())return phase==='selected'?false:null;
      phase='selected';
      return true;
    },
    readySubmit(){
      if(!q.submit||phase!=='selected'||!selected())return false;
      phase='sending';
      mouse=listen(button,submit.point,current,()=>{phase='done';return null});
      return true;
    },
    mouse(k){
      if(!mouse)return false;
      const v=mouse(k);
      if(k==='finish'&&(!drain()||!['selecting','done'].includes(phase)))
        return v?.contact_ended||v?.trusted?
          {contact_ended:true,pointer_type:touch?'touch':'mouse',x:v.x,y:v.y}:false;
      return v;
    }
  };
}`;
