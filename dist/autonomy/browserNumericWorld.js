import { mouseSource } from './browserMouse.js';
import { repeatedTap, tapSource, tapAreaSource } from './browserTap.js';
// One immutable pair of controls and one immediately preceding readout.
// A response can update only this readout. It cannot supply another action.
export const numericWorld = String.raw `(q,label,valid,clean,same,hit,touch)=>{
  const search=q.kind==='search', zh=label==='提交';
  const controls='button,input,textarea,select,a[href],[contenteditable],[role=button],[role=link]';
  const bad='[aria-owns],[aria-describedby],[aria-label],[aria-labelledby],[disabled],[inert],[aria-disabled=true],[aria-hidden=true],[aria-busy=true],[hidden],[contenteditable],[commandfor],[popovertarget],[formaction],[form],[title],[is],[popover]';
  const pair=[...document.querySelectorAll(controls)];
  const [first,button]=pair;
  if(pair.length!==2 || !(button instanceof HTMLButtonElement) ||
     !(search?first instanceof HTMLInputElement:first instanceof HTMLButtonElement) ||
     first.parentElement!==button.parentElement)return null;
  const row=first.parentElement,output=row.previousElementSibling,root=row.parentElement;
  if(!root||!output||!output.matches('output,div,p,span,section')||output.querySelector(controls)||
     row.children.length!==2||!row.matches('div,section,form,p')||
     row.closest('form')&&(!search||row.localName!=='form'||row.matches('[action],[target],[method],[onsubmit]'))||
     document.forms.length!==Number(row.localName==='form')||document.querySelector('base,iframe,object,embed,dialog')||
     pair.some(e=>e.matches('[role],[onclick],[onchange],[oninput]'))||
     search&&(first.type!=='number'||first.value!==''||first.readOnly||first.labels.length||
      first.matches('[placeholder],[autocomplete],[list],[pattern],[name],[value],[required]')||
      first.min!==''&&Number(first.min)>q.low||first.max!==''&&Number(first.max)<q.high||
      first.step!==''&&first.step!=='1'))return null;
  const path=[first,button,output];
  for(let e=row;e;e=e.parentElement)path.push(e);
  if(path.length>14||path.some(n=>[n.id,n.getAttribute('name'),n.getAttribute('autocomplete')].some(s=>
       s&&/captcha|password|passcode|credential|secret|otp|pin(?:code)?$|token|login|account|payment|cardnumber|验证码|密码|口令|密钥|账号|支付/iu.test(
         s.normalize('NFKC').replace(/[\s_.-]/gu,'')))))return null;
  const names=[search?'':zh?'生成':'Generate',label];
  const plain=e=>{
    if(!(e instanceof HTMLElement)||e.closest(bad)||!e.checkVisibility({checkVisibilityCSS:true,checkOpacity:true,contentVisibilityAuto:true})||
       e.getClientRects().length!==1)return false;
    const b=e.getBoundingClientRect();
    if(!b.width||!b.height||b.x<0||b.y<0||b.right>innerWidth||b.bottom>innerHeight)return false;
    for(let n=e;n;n=n.parentElement){
      const s=getComputedStyle(n);
      if(n.shadowRoot||n.isContentEditable||s.direction!=='ltr'||s.writingMode!=='horizontal-tb'||
         s.maskImage!=='none'||s.clip!=='auto'||s.rotate!=='none'||s.translate!=='none'||s.scale!=='none'||
         s.transform!=='none'||s.filter!=='none'||s.clipPath!=='none'||
         s.opacity!=='1'||s.textTransform!=='none'||s.webkitTextSecurity!=='none'||
         s.color==='rgba(0, 0, 0, 0)'||s.webkitTextFillColor==='rgba(0, 0, 0, 0)'||
         ['::before','::after'].some(k=>!['normal','none','""'].includes(getComputedStyle(n,k).content)))return false;
    }
    return true;
  };
  const area=(${tapAreaSource});
  const snapshot=(covered=false)=>{
    if(!valid()||scrollX||scrollY||document.querySelector('base,iframe,object,embed,dialog')||
       document.forms.length!==Number(row.localName==='form')||!output.isConnected||output.parentElement!==root||
       output.nextElementSibling!==row||!same(pair,[...document.querySelectorAll(controls)])||
       first.parentElement!==row||button.parentElement!==row||!plain(output)||
       !path.slice(3).every((e,i)=>e.parentElement===(path[i+4]??null))||
       row.children.length!==2||output.querySelectorAll('*').length>24)return null;
    const proofs=[],ids=[];
    for(const [i,e] of pair.entries()){
      const field=search&&!i;
      if(!plain(e)||e.matches(':disabled')||field&&(e.readOnly||e.type!=='number'||e.validity.badInput)||
         !field&&(e.childNodes.length!==1||e.firstChild.nodeType!==3||clean(e.innerText)!==names[i]||
         clean(e.textContent)!==names[i]||e.type==='reset'))return null;
      const b=e.getBoundingClientRect();
      ids.push(e,e.parentElement,e.firstChild,b.x,b.y,b.width,b.height);
      if(!covered){
        const h=hit(e,'button');
        if(!h?.proof.point)return null;
        if(touch&&!field&&!area(e,h.proof.point))return null;
        proofs.push({...h.proof,kind:field?'number':'button'});
      }
    }
    ids.push(innerWidth,innerHeight,devicePixelRatio);
    return {proofs,ids};
  };
  const original=snapshot();
  if(!original)return null;
  const alternate=(${repeatedTap.toString()});
  const repeated=search?1:0;
  const center=original.proofs[repeated].point;
  const patches=touch?[1,2].map(n=>alternate(center,original.proofs[repeated].w*center.width,n)):[];
  const wide=touch&&patches.every(p=>p!==center&&area(pair[repeated],p));
  const witness=touch?(${tapSource}):(${mouseSource});
  let dead=false,phase='ready',pending,mouse,reading,sample,revision=0,writes=0;
  let expected='',token=0,updates=0;
  const transitions=new Map();
  const stop=()=>{dead=true;observer.disconnect();clearTimeout(timer);
    for(const name of events)window.removeEventListener(name,unexpected,true);
    window.removeEventListener('submit',blockSubmit,true);
  };
  const events=['beforeinput','input','change','click'];
  let own,editing=false;
  const unexpected=e=>{
    if(e===own)return;
    if(e.type==='click'&&e.isTrusted&&phase==='armed'&&e.target===pending?.node)return;
    dead=true;
  };
  const blockSubmit=e=>{
    // Prevent the bound exercise from falling through to form navigation.
    if(e.target===row&&(phase==='response'||phase==='armed'))e.preventDefault();
    dead=true;
  };
  const changed=records=>{
    if(records.length>256){dead=true;return}
    for(const m of records){
      if(output.contains(m.target)){
        if(phase!=='response'||++writes>16||m.type==='attributes'&&
           !['class','hidden','style'].includes(m.attributeName))dead=true;
        // A new text node, even with the same value, is a new draw.
        // Style-only churn or two consecutive answers are not.
        if(m.type==='childList'){
          if([...m.addedNodes,...m.removedNodes].some(n=>n.nodeType!==3))dead=true;
          updates+=m.addedNodes.length;
        }else if(m.type==='characterData')updates++;
        else{
          const count=(transitions.get(m.target)||0)+1;
          transitions.set(m.target,count);
          if(!search||count>2||transitions.size>2)dead=true;
        }
        if(updates>1)dead=true;
        revision++;
      }else if(path.includes(m.target)){
        if(m.type==='attributes'){
          if(!m.attributeName.startsWith('data-')||!pair.includes(m.target)||phase!=='response')dead=true;
        }else if(pair.includes(m.target)||m.target===row||m.type==='childList'&&
          [...m.removedNodes].some(n=>path.some(p=>n.contains(p))))dead=true;
      }else if(pair.some(n=>n.contains(m.target)))dead=true;
      if(m.type==='childList'&&[...m.addedNodes].some(n=>n.nodeType===1&&
         (n.matches(controls+',dialog')||n.querySelector(controls+',dialog'))))dead=true;
    }
  };
  const observer=new MutationObserver(changed);
  let timer;
  const drain=()=>{changed(observer.takeRecords());return !dead};
  function read(terminal=false){
    if(!drain()||search&&first.value!==expected)return;
    const current=snapshot(terminal);
    if(!current||!same(original.ids,current.ids))return;
    const text=clean(output.innerText);
    if(!text||text.length>96||/[\p{C}]/u.test(text))return;
    const walker=document.createTreeWalker(output,NodeFilter.SHOW_TEXT);
    const fragments=[],nodes=[],owners=[];
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      const e=n.parentElement;
      if(!e.getClientRects().length||!n.data.trim())continue;
      if(!plain(e)||n.data.length>96||e!==output&&!e.matches('div,span,p,b,strong'))return;
      const range=new Range();range.selectNodeContents(n);
      const rects=range.getClientRects();
      if(rects.length!==1)return;
      const b=rects[0];
      if(b.width<1||b.height<4||b.left<0||b.top<0||b.right>innerWidth||b.bottom>innerHeight)return;
      const x=Math.floor(b.x+b.width/2),y=Math.floor(b.y+b.height/2);
      if(fragments.length&&x<=fragments[fragments.length-1].x)return;
      if(!terminal&&document.elementFromPoint(x,y)!==e)return;
      fragments.push({text:clean(n.data),x,y});
      nodes.push(n);owners.push(e);
    }
    if(!fragments.length||fragments.length>5||clean(nodes.map(n=>n.data).join(''))!==text)return;
    const frame={text,fragments,revision};
    return {...current,nodes,owners,frame,signature:JSON.stringify(frame)};
  }
  const equals=(a,b)=>!!a&&!!b&&a.signature===b.signature&&same(a.nodes,b.nodes)&&same(a.owners,b.owners);
  const current=()=>!!pending&&equals(read(),reading)&&
    (!pending.patch||area(pair[repeated],pending.patch));
  const deliver=e=>{
    own=e;
    try{return first.dispatchEvent(e)&&current()&&document.activeElement===first}
    finally{own=null}
  };
  reading=read();
  if(!reading||!((search?(zh?['等待猜测','请输入猜测']:['Waiting for your guess...','Enter your guess']):['-','—']).includes(reading.frame.text)))return null;
  timer=setTimeout(stop,31000);
  observer.observe(document,{subtree:true,attributes:true,characterData:true,childList:true});
  for(const name of events)window.addEventListener(name,unexpected,true);
  window.addEventListener('submit',blockSubmit,true);
  return {
    close:stop,
    plannedNode:i=>i===-2?document:i>=200?reading.owners[i-200]:i>=100?reading.nodes[i-100]:path[i],
    info:()=>({depth:path.length,names,proofs:original.proofs,touch:!!touch,wide}),
    offer(kind,attempt){
      if(phase!=='ready'||pending||!equals(read(),reading))return false;
      const pos=kind==='draw'||kind==='write'?0:1;
      let patch;
      if(attempt!==undefined){
        if(!wide||!Number.isSafeInteger(attempt)||attempt<1||attempt>12||
           !(search?(kind==='write'||kind==='check'):kind==='draw'))return false;
        patch=patches[(attempt-1)%2];
        if(!area(pair[repeated],patch))return false;
      }
      pending={kind,node:pair[pos],patch};
      if(kind!=='write')mouse=witness(pair[pos],patch||original.proofs[pos].point,current,()=>{
        phase='response';writes=updates=0;transitions.clear();return null;
      });
      return true;
    },
    current,
    frame:()=>reading.frame,
    write(value){
      if(pending?.kind!=='write'||phase!=='ready'||editing||!current()||expected===value||
         !/^(?:0|[1-9]\d{0,3})$/.test(value))return false;
      editing=true;
      first.focus({preventScroll:true});
      const init={data:value,inputType:'insertReplacementText',bubbles:true,composed:true};
      if(!current()||!deliver(new InputEvent('beforeinput',{...init,cancelable:true})))return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(first,value);
      expected=value;
      if(!current()||!first.validity.valid||!deliver(new InputEvent('input',init))||
        !deliver(new Event('change',{bubbles:true})))return false;
      phase='written';editing=false;
      return true;
    },
    confirmEdit(){
      if(phase!=='written'||document.activeElement!==first||!current())return false;
      phase='ready';pending=null;return true;
    },
    mouse(name){
      if(name==='arm'){
        if(phase!=='ready'||!current())return false;
        phase='armed';
      }
      const result=mouse(name);
      if(name==='finish'&&pending.kind==='submit'&&!drain())
        return result?.contact_ended||result?.trusted?
          {contact_ended:true,pointer_type:touch?'touch':'mouse',x:result.x,y:result.y}:false;
      return result;
    },
    sample(){
      if(phase!=='response'||!drain())return false;
      if(!writes||!search&&updates!==1)return null;
      // A terminal status may be accessible under a completion overlay.
      // It cannot supply a target, a new number or a further action.
      const text=clean(output.innerText);
      const terminal=search&&text===(zh?'正确！':'Correct!');
      const now=read(terminal);
      if(!now)return null;
      if(search&&now.frame.text===reading.frame.text)return null;
      if(sample&&!equals(sample,now))return false;
      if(!equals(sample,now)){sample=now;token++}
      return {token,frame:now.frame};
    },
    accept(id){
      if(!id||this.sample()?.token!==id)return false;
      reading=sample;sample=null;pending=null;phase='ready';mouse=null;
      return true;
    },
    matches(id,terminal){return id===token&&drain()&&equals(read(terminal),reading)}
  };
}`;
