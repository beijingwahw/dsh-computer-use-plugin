import { mouseSource } from './browserMouse.js';
// Dedicated isolated world. Only the expected, visibly open face may be read.
export const cardWorld = String.raw `(valid,box,same,rgb,clear,background)=>{
  const button=document.querySelector('button'),panel=button?.parentElement,root=panel?.parentElement;
  const holder=root&&[...root.children].find(n=>n!==panel);
  const group=n=>n instanceof HTMLDivElement&&[...n.childNodes].every(c=>c.nodeType===1||c.nodeType===3&&!c.data.trim());
  if(!valid()||![root,panel,holder].every(group)||root.children.length!==2||panel.children.length!==1||
     holder.children.length<2||holder.children.length>8||button.childNodes.length!==1||button.firstChild.nodeType!==3)return null;
  const members=[...holder.children].sort((a,b)=>box(a).x-box(b).x);
  if(!members.every(n=>n instanceof HTMLDivElement&&n.childNodes.length===1&&
    n.firstChild instanceof HTMLSpanElement&&n.firstChild.childNodes.length===1&&n.firstChild.firstChild.nodeType===3))return null;
  const spans=members.map(n=>n.firstChild),nodes=[...members,button],path=[holder,panel];
  for(let n=root;n;n=n.parentElement)path.push(n);
  if(path.length>10||path.at(-1)!==document.documentElement)return null;
  path.push(document);
  const linked=()=>holder.parentElement===root&&panel.parentElement===root&&button.parentElement===panel&&
    path.slice(2,-1).every((n,i)=>n.parentNode===path[i+3])&&members.every((n,i)=>n.parentElement===holder&&n.firstChild===spans[i]);
  const plain=s=>s.textTransform==='none'&&s.textShadow==='none'&&s.webkitTextFillColor===s.color&&
    s.webkitTextSecurity==='none'&&parseFloat(s.textIndent)===0&&s.backgroundImage==='none'&&
    s.writingMode==='horizontal-tb'&&s.direction==='ltr'&&s.letterSpacing==='normal'&&s.textDecorationLine==='none';
  const inside=(a,b)=>b.x>=a.x&&b.y>=a.y&&b.x+b.w<=a.x+a.w&&b.y+b.h<=a.y+a.h;
  const read=(i,r)=>{
    const n=spans[i],s=getComputedStyle(n);
    if(!clear(n)||!plain(s)||parseFloat(s.fontSize)<12||n.getClientRects().length!==1||
       s.backgroundColor!=='rgba(0, 0, 0, 0)'||s.boxShadow!=='none'||s.webkitTextStrokeWidth!=='0px')throw Error();
    const range=document.createRange();range.selectNodeContents(n);
    const rect=box(range);
    if(!inside(r,rect)||rect.w<4||rect.h<10||range.getClientRects().length!==1||
       document.elementFromPoint(rect.x+rect.w/2,rect.y+rect.h/2)!==n)throw Error();
    const text=n.innerText;
    if(!/^(?:0|-?[1-9]\d{0,2})$/.test(text)||text!==n.textContent)throw Error();
    return {open:i,value:Number(text),ink:{...rect,rgb:rgb(s.color)}};
  };
  let back,changed=false,transition=false;
  // The clicked element can acquire interaction metadata. Its value
  // never participates in a decision. Text or node edits always invalidate.
  const notice=records=>{
    if(records.some(r=>!transition||r.type!=='attributes'||!members.includes(r.target)||
       (!['style','class'].includes(r.attributeName)&&
        !(r.target===members[chosen]&&r.attributeName.startsWith('data-')))))changed=true;
  };
  const observer=new MutationObserver(notice);
  const scene=open=>{
    notice(observer.takeRecords());
    if(changed||!linked()||!valid()||scrollX||scrollY||visualViewport.scale!==1||
       document.querySelector('base,iframe,object,embed,form,input,select,textarea,[contenteditable],a[href],[role=button]:not(button),[role=link]')||
       !same([button],[...document.querySelectorAll('button')])||![root,panel,holder,...nodes].every(n=>clear(n))||
       button.form||button.matches(':disabled,[commandfor],[form],[formaction],[formtarget],[popovertarget]'))throw Error();
    const b=box(button),a=box(holder),bs=getComputedStyle(button),name=button.innerText.trim();
    rgb(bs.color);
    if(!plain(bs)||parseFloat(bs.fontSize)<10||bs.backgroundColor===bs.color||
       name!==button.textContent.trim()||!/^(submit|check|提交|核对)$/i.test(name)||b.y<a.y+a.h)throw Error();
    let cards={open:-1},previous;
    const items=members.map((n,i)=>{
      const r=box(n),s=getComputedStyle(n),v=spans[i],vr=box(v);
      if(r.w<22||r.h<24||!inside(a,r)||s.boxShadow!=='none'||previous&&
         (previous.x+previous.w>=r.x||previous.y!==r.y||previous.w!==r.w||previous.h!==r.h))throw Error();
      previous=r;
      let color;
      if(i!==open){
        if(s.cursor!=='pointer'||vr.w!==0||vr.h!==0||parseFloat(getComputedStyle(v).fontSize)!==0||
           s.backgroundImage!=='none'&&!/^linear-gradient\([^()]*?(?:rgba?\([^)]+\)[^()]*)+\)$/.test(s.backgroundImage))throw Error();
        color=rgb(s.backgroundColor);
        const style=[color,s.backgroundImage,s.border,s.borderRadius].join('|');
        if(!back)back=style;
        if(style!==back)throw Error();
      }else{
        color=background(n);
        cards=read(i,r);
      }
      return {...r,kind:'rectangle',size:r.w*r.h,rgb:color};
    });
    return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,box:a,bg:background(holder),items,buttons:[{...b,name}],cards};
  };
  const initial=scene(-1);
  let signature=JSON.stringify(initial),open=-1,revision=0,point,mouse,chosen,used=false,advanced=false;
  observer.observe(root,{subtree:true,characterData:true,childList:true,attributes:true});
  const current=()=>{
    if(!point||transition||signature!==JSON.stringify(scene(open)))return false;
    for(let x=-point.radius;x<=point.radius;x++)for(let y=-point.radius;y<=point.radius;y++)
      if(document.elementFromPoint(point.x+x,point.y+y)!==nodes[chosen])return false;
    return true;
  };
  return {
    initial,plannedNode:i=>i<nodes.length?nodes[i]:spans[open],
    pathSize:()=>linked()?path.length:0,pathNode:i=>linked()?path[i]:null,current,
    lock(i,p){
      if(used||point||i===open||!nodes[i]||i===members.length&&open<0)return false;
      chosen=i;point=p;
      if(!current())return false;
      mouse=(${mouseSource})(nodes[i],p,current,()=>{transition=true;return null;});
      return true;
    },
    mouse(phase){
      if(phase==='arm'){if(used||!current())return false;used=true;}
      const result=mouse(phase);
      if(phase==='finish'&&result?.trusted)advanced=true;
      return result;
    },
    advance(step){
      if(!advanced||!used||!transition||chosen>=members.length||step!==revision+1||step>members.length+1)return null;
      advanced=false;
      open=chosen;revision=step;
      const next=scene(open);
      signature=JSON.stringify(next);
      transition=used=false;point=mouse=chosen=undefined;
      return next;
    },
    close(){observer.disconnect();if(mouse)mouse('cancel');}
  };
}`;
