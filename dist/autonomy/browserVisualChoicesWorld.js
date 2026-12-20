import { tapSource } from './browserTap.js';
import { mouseSource } from './browserMouse.js';
// Recognize complete, isolated boards from visible structure. No page keys,
// hidden answers, application state or class names identify a choice.
export const visualChoicesWorld = String.raw `(valid,box,same,rgb,clear,background,touch)=>{
  const buttons=()=>[...document.querySelectorAll('button')];
  const original=buttons(),terminal=original.at(-1),multiple=original.length>1;
  const group=n=>n&&n.matches('div,span,section')&&[...n.childNodes].every(c=>c.nodeType===1||c.nodeType===3&&!c.data.trim());
  const leaf=n=>n&&n.childNodes.length===1&&n.firstChild.nodeType===3;
  const strip=n=>group(n)&&n.children.length===1?n.firstElementChild:n;
  if(!valid()||!leaf(terminal)||original.length>17)return null;
  const panel=terminal.parentElement;
  if(!group(panel))return null;
  const root=multiple&&panel.children.length===1?panel.parentElement:panel;
  if(!group(root))return null;
  const members=[],labels=[];
  if(multiple){
    const groups=[...root.children].filter(n=>n!==panel&&n!==terminal);
    if(groups.length!==1||!group(groups[0])||groups[0].children.length>8)return null;
    for(const row of [...groups[0].children].sort((a,b)=>box(a).y-box(b).y)){
      if(!group(row)||row.children.length!==3)return null;
      const [a,v,b]=[...row.children].map(strip).sort((a,b)=>box(a).x-box(b).x);
      if(![a,v,b].every(leaf)||!a.matches('button')||!b.matches('button')||!v.matches('div,span'))return null;
      members.push(a,b);labels.push(v);
    }
    if(original.length!==members.length+1)return null;
  }else{
    if(root.children.length<3||root.children.length>17)return null;
    for(const n of root.children)if(n!==terminal){
      if(!n.matches('div,span')||n.childNodes.length)return null;
      members.push(n);
    }
    members.sort((a,b)=>box(a).y-box(b).y||box(a).x-box(b).x);
  }
  const nodes=[...members,terminal,...labels],path=[root,...root.querySelectorAll('*')].filter(n=>!nodes.includes(n));
  for(let n=root.parentElement;n;n=n.parentElement)path.push(n);
  if(path.length>43||path.at(-1)!==document.documentElement)return null;
  path.push(document);
  const parents=[...nodes,...path.slice(0,-1)].map(n=>[n,n.parentNode]);
  const linked=()=>parents.every(([n,p])=>n.parentNode===p);
  const text=n=>{
    const value=n.innerText.trim(),s=getComputedStyle(n),range=document.createRange();
    if(!leaf(n)||value.length>12||value!==n.textContent.trim()||s.textTransform!=='none'||
       s.textShadow!=='none'||s.webkitTextFillColor!==s.color||s.webkitTextSecurity!=='none'||
       s.webkitTextStrokeWidth!=='0px'||parseFloat(s.fontSize)<10||parseFloat(s.textIndent)!==0||
       s.writingMode!=='horizontal-tb'||s.direction!=='ltr'||s.letterSpacing!=='normal'||s.textDecorationLine!=='none')throw Error();
    range.selectNodeContents(n);
    const r=box(range),a=box(n),c=rgb(s.color);
    if(range.getClientRects().length!==1||r.w<4||r.h<9||r.x<a.x||r.y<a.y||r.x+r.w>a.x+a.w||r.y+r.h>a.y+a.h||
       c===background(n)||document.elementFromPoint(r.x+r.w/2,r.y+r.h/2)!==n)throw Error();
    return {value,ink:{...r,rgb:c}};
  };
  let chosen,transition=false,changed=false,base;
  const notice=records=>{
    const ids=new Set();
    for(const m of records){
      if(!transition||m.type!=='attributes'){changed=true;continue;}
      // Some selector engines scope queries with a temporary id. Require
      // restoration within this batch and still recheck all visual evidence.
      if(m.attributeName==='id'&&path.includes(m.target)){
        if(!ids.has(m.target)&&m.target.getAttribute('id')!==m.oldValue)changed=true;
        ids.add(m.target);
        continue;
      }
      if(m.target!==members[chosen]||!m.attributeName.startsWith('data-')&&
       !['class','style','aria-pressed'].includes(m.attributeName))changed=true;
    }
  };
  const observer=new MutationObserver(notice);
  const scene=()=>{
    notice(observer.takeRecords());
    if(changed||!linked()||!valid()||scrollX||scrollY||visualViewport.scale!==1||
       document.querySelector('base,iframe,object,embed,form,input,select,textarea,[contenteditable],a[href],[role=button]:not(button),[role=link]')||
       !same(original,buttons())||original.some(n=>n.form||n.matches(':disabled,[commandfor],[form],[formaction],[formtarget],[popovertarget]'))||
       ![...nodes,...path.slice(0,-1).filter(n=>root.contains(n))].every(n=>{
         const s=getComputedStyle(n);
         return clear(n)&&s.backgroundImage==='none'&&s.boxShadow==='none'&&!n.matches('[aria-checked],[aria-selected],[draggable=true]');
       }))throw Error();
    const end=text(terminal),keys=[],marks=[],ink=[];
    if(terminal.hasAttribute('aria-pressed')||!/^(submit|check|提交|核对)$/i.test(end.value))throw Error();
    const rows=labels.map(n=>{
      const v=text(n);
      if(!/^-?(?:0|[1-9]\d{0,5})$/.test(v.value)||n.hasAttribute('aria-pressed'))throw Error();
      return {...v.ink,value:Number(v.value)};
    });
    const items=members.map(n=>{
      const s=getComputedStyle(n),r=box(n),color=rgb(s.backgroundColor);
      let mark=null;
      if(multiple){
        const k=text(n);
        if(!/^(odd|even|奇数|偶数)$/i.test(k.value))throw Error();
        base??=k.ink.rgb;
        if(k.ink.rgb!==base)mark=k.ink.rgb;
        keys.push(k.value);ink.push(k.ink);
      }else{
        const t=parseFloat(s.borderTopWidth);
        if(![0,1,2,3].includes(t)||!['Right','Bottom','Left'].every(k=>s['border'+k]===s.borderTop)||
           t&&s.borderTopStyle!=='solid'||n.childNodes.length)throw Error();
        if(t)mark=rgb(s.borderTopColor);
        r.x+=t;r.y+=t;r.w-=2*t;r.h-=2*t;
      }
      if(r.w<10||r.h<10||n.hasAttribute('aria-pressed')&&n.getAttribute('aria-pressed')!==String(mark!==null))throw Error();
      marks.push(mark);
      return {...r,kind:multiple?'rectangle':'swatch',size:r.w*r.h,rgb:color};
    });
    const controls=[{...box(terminal),name:end.value}],all=[...controls,...items,...rows];
    const x=Math.min(...all.map(b=>b.x)),y=Math.min(...all.map(b=>b.y));
    const rect={x,y,w:Math.max(...all.map(b=>b.x+b.w))-x,h:Math.max(...all.map(b=>b.y+b.h))-y};
    if(!multiple){rect.x-=3;rect.y-=3;rect.w+=6;rect.h+=3;}
    return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,box:rect,bg:background(root),items,buttons:controls,
      board:{rows,keys,marks,ink,terminal:end.ink}};
  };
  const initial=scene();
  let signature=JSON.stringify(initial),revision=0,point,mouse,used=false,advanced=false;
  observer.observe(root,{subtree:true,characterData:true,childList:true,attributes:true,attributeOldValue:true});
  const current=()=>{
    if(!point||transition||signature!==JSON.stringify(scene()))return false;
    for(let x=-point.radius;x<=point.radius;x++)for(let y=-point.radius;y<=point.radius;y++)
      if(document.elementFromPoint(point.x+x,point.y+y)!==nodes[chosen])return false;
    return true;
  };
  return {
    initial,plannedNode:i=>nodes[i],current,
    groupSize:()=>path.indexOf(root.parentElement)+1,
    pathSize:()=>linked()?path.length:0,pathNode:i=>linked()?path[i]:null,
    lock(i,p){
      if(used||point||!nodes[i]||i>members.length)return false;
      chosen=i;point=p;
      if(!current())return false;
      mouse=(touch?(${tapSource}):(${mouseSource}))(nodes[i],p,current,()=>{transition=true;return null;});
      return true;
    },
    mouse(phase){
      if(phase==='arm'){if(used||!current())return false;used=true;}
      const result=mouse(phase);
      if(phase==='finish'&&result?.trusted)advanced=true;
      return result;
    },
    advance(step){
      if(!advanced||!used||!transition||chosen>=members.length||step!==revision+1||step>members.length)return null;
      const next=scene();
      signature=JSON.stringify(next);
      revision=step;transition=used=advanced=false;point=mouse=chosen=undefined;
      return next;
    },
    close(){observer.disconnect();if(mouse)mouse('cancel');}
  };
}`;
