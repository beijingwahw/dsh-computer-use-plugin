// Dedicated top-level world. Only bounded visual attributes cross the bridge.
// Keep nodes, parentage and the canvas mutation witness in the browser.
import { mouseSource } from './browserMouse.js';
import { visualChoicesWorld } from './browserVisualChoicesWorld.js';
import { cardWorld } from './browserCardWorld.js';
import { gridWorld } from './browserGridWorld.js';
export const figureWorld = String.raw `(op,valid,touch)=>{
  const all=(q,root=document)=>[...root.querySelectorAll(q)];
  const box=n=>{const {x,y,width:w,height:h}=n.getBoundingClientRect();return {x,y,w,h}};
  const same=(a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);
  const rgb=s=>{
    const a=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(s);
    if(!a)throw Error();
    return a[1]*65536+a[2]*256+Number(a[3]);
  };
  const blocked='[hidden],[inert],[disabled],[aria-hidden=true],[aria-disabled=true],[aria-busy=true],[contenteditable],a,summary,[role=link],form,dialog';
  const clear=(n,empty=false)=>{
    if(n.closest(blocked)||!n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return false;
    for(let p=n;p;p=p.parentElement){
      const s=getComputedStyle(p);
      if(p.shadowRoot||s.opacity!=='1'||s.filter!=='none'||s.clipPath!=='none'||s.maskImage!=='none'||
         s.mixBlendMode!=='normal'||s.transform!=='none'||s.rotate!=='none'||s.scale!=='none'||
         p.getAnimations().length || /captcha|verification|验证码/iu.test([p.id,p.getAttribute('aria-label'),p.getAttribute('class')].join('')))return false;
    }
    const s=getComputedStyle(n),r=box(n);
    return s.pointerEvents!=='none' && !['wait','not-allowed'].includes(s.cursor) &&
      !n.matches('[role],[tabindex],[aria-label],[aria-labelledby],[title],[onclick],[onpointerdown],[onmousedown],[is]') &&
      !['::after','::before'].some(k=>!['none','normal','""'].includes(getComputedStyle(n,k).content)) &&
      r.x>=0 && r.y>=0 && r.x+r.w<=innerWidth && r.y+r.h<=innerHeight && (empty||r.w>=2 && r.h>=5);
  };

  const background=n=>{
    for(;n;n=n.parentElement){
      const s=getComputedStyle(n);
      if(s.backgroundImage!=='none')throw Error();
      if(s.backgroundColor!=='rgba(0, 0, 0, 0)')return rgb(s.backgroundColor);
    }
    return 16777215;
  };
  if(op==='mark')return (${visualChoicesWorld})(valid,box,same,rgb,clear,background,touch);
  if(op==='cards')return (${cardWorld})(valid,box,same,rgb,clear,background);
  const direct=op==='order'||op==='pick'||op==='swatch'||op==='grid';
  const buttons=all('button');
  if(!valid() || (direct?buttons.length:buttons.length<2 || buttons.length>16))return null;
  const panel=buttons[0]?.parentElement;
  const swatches=()=>{
    const entries=all('div:empty,span:empty').filter(n=>getComputedStyle(n).backgroundColor!=='rgba(0, 0, 0, 0)');
    if(entries.length>80)return [];
    // Only a complete sibling palette qualifies. A sample in the
    // instruction or a second palette must never be treated as a member.
    return entries.filter(n=>n.parentElement.children.length>=2 && n.parentElement.children.length<=48 &&
      [...n.parentElement.children].every(m=>entries.includes(m)));
  };
  const locate=()=>op==='swatch'?swatches():op==='sides'?all('canvas').filter(n=>
    n.parentElement===panel || n.parentElement===panel.parentElement):all('svg');
  const roots=locate(),board=roots[0];
  if(!board || (op==='swatch'?roots.length<2||roots.length>48:roots.length!==1))return null;
  const area=op==='swatch'?board.parentElement:board;
  const members=()=>op==='sides'||op==='swatch'?locate():op==='grid'?all(':scope > circle',board):[...board.children];
  let marks=members(),nodes=marks.concat(buttons);
  if(!marks.length||marks.length>48)return null;
  let parents=nodes.map(n=>n.parentElement);
  const anchor=area.parentElement,group=panel?.parentElement;
  const grid=op==='grid'?(${gridWorld})(board,box,clear,rgb,same):null;
  if(grid&&!same(marks,grid.dots))return null;
  const read=n=>{
    if(n.children.length || !clear(n))throw Error();
    const r=box(n),s=getComputedStyle(n),size=Math.max(r.w,r.h);
    if(n.getClientRects().length!==1)throw Error();
    if(n instanceof HTMLButtonElement){
      if(n.parentElement!==panel || n.form || n.matches(':disabled,[commandfor],[form],[formaction],[formtarget],[popovertarget]') ||
         n.childNodes.length!==1 || n.firstChild.nodeType!==3 || s.textTransform!=='none'||s.textShadow!=='none'||
         parseFloat(s.fontSize)<6 || parseFloat(s.textIndent)!==0 || s.color==='rgba(0, 0, 0, 0)' ||
         s.webkitTextFillColor!==s.color || s.backgroundImage!=='none' || s.color===s.backgroundColor ||
         n.innerText.trim()!==n.textContent.trim()||
         !/^(?:[0-9]{1,2}|Circle|Rectangle|Triangle|Letter|Digit|Number|圆形|矩形|三角形|字母|数字)$/.test(n.innerText.trim()))throw Error();
      return {...r,name:n.innerText.trim()};
    }
    if(op==='swatch'){
      if(n.parentElement!==area || s.backgroundImage!=='none' || s.boxShadow!=='none' ||
         parseFloat(s.borderRadius)>0 || r.w<12 || r.h<12)throw Error();
      return {...r,kind:'swatch',size,rgb:rgb(s.backgroundColor)};
    }
    if(op==='sides'){
      if(n.width*n.height>1500000||!n.width||!n.height||s.backgroundImage!=='none')throw Error();
      return {...r,kind:'canvas',size,rgb:0};
    }
    const m=n.getScreenCTM();
    if(!m || m.a<=0 || m.a!==m.d || m.b!==0 || m.c!==0 ||
       s.stroke!=='none' && (!grid || s.strokeOpacity!=='1'||parseFloat(s.strokeWidth)*m.a>1.25||s.strokeDasharray!=='none') ||
       s.fillOpacity!=='1' || s.textTransform!=='none' || s.textShadow!=='none')throw Error();
    const fill=rgb(s.fill);
    if(n.localName==='text'){
      const glyph=n.textContent;
      if(!/^[A-Za-z0-9]$/.test(glyph)||s.textDecorationLine!=='none'||n.hasAttribute('textLength'))throw Error();
      return {...r,kind:/\d/.test(glyph)?'digit':'letter',glyph,rgb:fill,size:parseFloat(s.fontSize)*m.a};
    }
    if(n.localName==='rect' && !n.rx.baseVal.value && !n.ry.baseVal.value &&
       !(parseFloat(s.rx)>0||parseFloat(s.ry)>0))return {...r,kind:'rectangle',rgb:fill,size};
    if(n.localName==='circle')return {...r,kind:'circle',rgb:fill,size};
    if(n.localName==='polygon' && n.points.length===3){
      const [a,b,c]=[...n.points];
      if(Math.abs((b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y))*m.a*m.a>=r.w*r.h*.35)
        return {...r,kind:'triangle',rgb:fill,size};
    }
    throw Error();
  };
  const scene=()=>{
    if(!valid() || scrollX || scrollY || visualViewport.scale!==1 ||
       document.querySelector('base,iframe,object,embed,form,input,select,textarea,[contenteditable],a[href],[role=button]:not(button),[role=link]')||
       !same(buttons,all('button')) || !same(roots,locate()) || !same(marks,members()) ||
       !same(parents,nodes.map(n=>n.parentElement)) || area.parentElement!==anchor || group!==panel?.parentElement ||
       op!=='swatch' && buttons.some(n=>area.contains(n)) ||
       !direct && panel!==area.parentElement && panel.parentElement!==area.parentElement ||
       op!=='swatch' && !clear(area) || op==='swatch' && !same(roots,[...area.children]))throw Error();
    const items=marks.map(read),choices=buttons.map(read);
    const x=Math.min(...items.map(b=>b.x)),y=Math.min(...items.map(b=>b.y));
    const rect=op!=='swatch'?box(area):{x,y,w:Math.max(...items.map(b=>b.x+b.w))-x,h:Math.max(...items.map(b=>b.y+b.h))-y};
    return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,box:rect,bg:background(area),items,buttons:choices,...(grid?grid.inks():{})};
  };
  const initial=scene();
  let signature=JSON.stringify(initial);
  const path=[];
  if(op==='grid'||op==='order'){
    for(let n=board;n;n=n.parentElement)path.push(n);
    if(path.length>10||path.at(-1)!==document.documentElement)return null;
    path.push(document);
  }
  const linked=()=>path.every((n,i)=>i===path.length-1||n.parentNode===path[i+1]);
  const buttonStyles=()=>buttons.map(n=>{
    const s=getComputedStyle(n);
    return [s.color,s.font,s.letterSpacing,s.textIndent,s.webkitTextFillColor];
  });
  const fonts=JSON.stringify(buttonStyles());
  // Compare the same visible canvas backing store again synchronously
  // inside the trusted event guard. Never send its bytes to the planner.
  const raster=()=>op==='sides'?board.toDataURL():null;
  const original=raster();
  if(original && (original.length>4000000 || !original.startsWith('data:image/png;base64,')))return null;
  let point,chosen,mouse,used=false,advanced=false,revision=0;
  // Retain both identity and geometry across steps. A permutation of
  // identical masks can leave the screenshot unchanged.
  const identity=n=>JSON.stringify([n.id,n.getAttribute('class'),n.getAttribute('style'),read(n)]);
  let identities=op==='order'?nodes.map(identity):null;
  const fresh=()=>{try{return linked()&&(!identities||same(identities,nodes.map(identity)))&&signature===JSON.stringify(scene()) && JSON.stringify(buttonStyles())===fonts && raster()===original}catch{return false}};
  const hit=(n,p,r)=>{
    for(let i=-r;i<=r;i++)for(let j=-r;j<=r;j++)
      if(document.elementFromPoint(p.x+i,p.y+j)!==n)return false;
    return true;
  };
  const current=()=>!!point && fresh() && hit(chosen,point,point.radius);
  return {
    initial,plannedNode:i=>i<nodes.length?nodes[i]:grid?.nodes[i-nodes.length],
    pathSize:()=>linked()?path.length:0,
    pathNode:i=>linked()?path[i]:null,
    advance(step){
      if(op!=='order'||!advanced||step!==revision+1||step>=initial.items.length||
         !linked()||!valid()||chosen.isConnected||!used)return null;
      advanced=false;
      const remaining=members();
      if(remaining.some(n=>n.children.length||!['text','rect'].includes(n.localName)||
        n.localName==='rect'&&n.childNodes.length))return null;
      if(remaining.length!==marks.length-1)return null;
      const concealed=remaining.every(m=>m.localName==='rect');
      if(revision>0||!concealed){
        const rest=marks.filter(m=>m!==chosen);
        if(!remaining.every(m=>rest.includes(m)&&identity(m)===identities[nodes.indexOf(m)]))return null;
      }else if(!marks.every(m=>!m.isConnected))return null;
      revision=step;
      marks=remaining;nodes=marks.slice();parents=nodes.map(n=>n.parentElement);
      identities=nodes.map(identity);
      const next=scene();
      signature=JSON.stringify(next);
      chosen=point=mouse=undefined;used=false;
      return next;
    },
    lock(i,p){
      if(chosen || used || !fresh())return false;
      chosen=nodes[i];point=p;
      if(!current())return false;
      mouse=(${mouseSource})(chosen,p,current,()=>null);
      return true;
    },
    current,
    mouse(phase){
      if(phase==='arm'){if(used||!current())return false;used=true;}
      const result=mouse(phase);
      if(phase==='finish'&&result?.trusted)advanced=true;
      return result;
    },
    close(){if(mouse)mouse('cancel');}
  };
}`;
