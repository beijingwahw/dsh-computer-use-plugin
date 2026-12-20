import { mouseSource } from './browserMouse.js';
// Read-only geometry and observation in a Chromium isolated world. A DOM
// Range measures graphemes. Only the trusted mouse may modify the selection.
export const highlightWorld = String.raw `(q,label,valid,clean,same,hit,identify,contactFactory)=>{
  const submit=label!=='Text selection';
  const oneButton=()=>document.querySelectorAll('button').length===1?document.querySelector('button'):null;
  const button=submit&&oneButton();
  // A quoted value must never turn into selection of a label in a form.
  const controls='input:not([type=hidden]),textarea,select,[contenteditable=true],[role=option],[role=checkbox],[role=radio]';
  const blocks=()=>{
    const nodes=[...document.querySelectorAll('p,h1,h2,h3,h4,h5,h6')];
    if(nodes.length)return nodes;
    const scope=oneButton()?.parentElement??document.body;
    return [...scope.children].filter(n=>n.matches('div,article,section')&&clean(n.textContent));
  };
  const elements=blocks();
  if(!elements.length||elements.length>16||submit&&!button||!document.caretPositionFromPoint)return null;
  const unsafe='a,button,input,textarea,select,form,label,summary,[role],[tabindex],[contenteditable],[draggable=true],[onclick],[onmousedown],[aria-label],[aria-labelledby]';
  const visible=e=>!e.closest('[hidden],[inert],[disabled],[aria-disabled=true],[aria-hidden=true],[aria-busy=true]')&&
    e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true})&&!e.shadowRoot;
  const safe=e=>{
    const s=getComputedStyle(e),r=e.getBoundingClientRect();
    return visible(e)&&!e.closest(unsafe)&&!e.isContentEditable&&r.width>0&&r.height>0&&
      s.direction==='ltr'&&s.writingMode==='horizontal-tb'&&s.transform==='none'&&s.textTransform==='none'&&
      !['none','all'].includes(s.userSelect)&&s.pointerEvents!=='none'&&s.cursor!=='pointer'&&
      ['::before','::after'].every(k=>['none','normal','""'].includes(getComputedStyle(e,k).content));
  };
  const read=e=>{
    const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),nodes=[];
    let n;
    while(n=walk.nextNode())nodes.push(n);
    return nodes;
  };
  const groups=elements.map(read),leaves=groups.flat();
  if(leaves.length>32||groups.some(g=>!g.length)||leaves.some(n=>!clean(n.data)||n.data.length>8000))return null;
  const data=leaves.map(n=>n.data);
  const doc=elements.map((e,i)=>({kind:e.matches('h1')?'title':e.matches('h2,h3,h4,h5,h6')?'heading':'paragraph',
    text:clean(e.textContent)}));
  const fixed=elements.flatMap(e=>[e,...e.querySelectorAll('*')]);
  if(fixed.length>32||doc.some(b=>/[\p{C}\p{Script=Hebrew}\p{Script=Arabic}]/u.test(b.text)))return null;
  // Re-read *all* style witnesses so that moving emphasis to another
  // occurrence cannot silently change which range the instruction means.
  const witness=n=>{
    const element=n.parentElement,style=getComputedStyle(element);
    const flags=[];
    const color=v=>{
      const m=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(v);
      return m?m.slice(1).map(Number):null;
    };
    const rgb=color(style.color);
    if(!rgb||style.webkitTextFillColor!==style.color)return null;
    const [r,g,b]=rgb;
    if(Math.max(...rgb)-Math.min(...rgb)>=36)flags.push('colored');
    if(r>=Math.max(g,b)+46)flags.push('red');
    if(g>=Math.max(r,b)+46)flags.push('green');
    if(b>=Math.max(r,g)+46)flags.push('blue');
    if(Number(style.fontWeight)>=600)flags.push('bold');
    if(/^(italic|oblique)/.test(style.fontStyle))flags.push('italic');
    const trace=[style.color,style.fontWeight,style.fontStyle,style.fontFamily,style.fontSize];
    const decorations=[];
    let background=null;
    for(let e=element;e;e=e.parentElement){
      const s=getComputedStyle(e);
      if(s.filter!=='none'||s.opacity!=='1'||s.textShadow!=='none'||s.mixBlendMode!=='normal'||
         s.backgroundImage!=='none'||s.webkitTextStrokeWidth!=='0px')return null;
      trace.push(s.backgroundColor,s.textDecorationLine,s.textDecorationColor,s.textDecorationThickness);
      if(!background&&s.backgroundColor!=='rgba(0, 0, 0, 0)'){
        const bg=color(s.backgroundColor);
        if(!bg||bg.every((v,i)=>Math.abs(v-rgb[i])<36))return null;
        background=bg;
        if(bg[0]>180&&bg[1]>150&&bg[2]<135)flags.push('yellow-bg');
        if(bg[2]>155&&bg[1]>155&&bg[0]<130)flags.push('cyan-bg');
      }
      if(s.textDecorationLine!=='none'){
        const paint=color(s.textDecorationColor);
        if(!paint||s.textDecorationThickness==='0px')return null;
        decorations.push(paint);
        trace.push(s.textDecorationStyle,s.textUnderlineOffset);
        if(s.textDecorationLine.includes('underline'))flags.push('underline');
        if(s.textDecorationLine.includes('line-through'))flags.push('strike');
      }
    }
    const paper=background??[255,255,255];
    if([rgb,...decorations].some(c=>c.every((v,i)=>Math.abs(v-paper[i])<36)))return null;
    return {flags,trace};
  };
  const witnesses=q.kind==='style'?leaves.map(witness):null;
  if(witnesses){
    if(witnesses.includes(null))return null;
    for(const [i,group] of groups.entries()){
      const text=elements[i].textContent;
      let pos=text.trimStart().length-text.length;
      doc[i].runs=group.map(n=>{
        const start=Math.max(pos,0);
        pos+=n.length;
        return {start,end:Math.min(pos,doc[i].text.length),styles:witnesses[leaves.indexOf(n)].flags};
      });
    }
  }
  const end=button?hit(button,'button')?.proof:null;
  if(submit&&!end?.point)return null;
  const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  const viewport=()=>[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale];
  const view=viewport();
  const facts=()=>valid()&&!document.querySelector(controls)&&!scrollX&&!scrollY&&same(viewport(),view)&&same(blocks(),elements)&&
    (!submit||oneButton()===button&&identify(button)==='button'&&!button.childElementCount&&
      !button.hasAttribute('command')&&!button.closest('a,form,[contenteditable]')&&
      clean(button.innerText)===label&&clean(button.textContent)===label&&visible(button)&&eq(hit(button,'button')?.proof,end))&&
    same(elements.flatMap(e=>[e,...e.querySelectorAll('*')]),fixed)&&fixed.every(safe)&&
    elements.every((e,i)=>same(read(e),groups[i])&&e.textContent.trim()===doc[i].text&&
      clean(e.innerText)===doc[i].text&&[...e.querySelectorAll('*')].every(n=>n.matches('span,b,i,em,strong,u,s,del,small,mark'))) &&
    leaves.every((n,i)=>n.data===data[i]&&(!witnesses||eq(witness(n),witnesses[i])));
  const empty=()=>window.getSelection()?.isCollapsed===true;
  if(!facts()||!empty())return null;
  const locate=({block,offset},right)=>{
    const e=elements[block],s=doc[block].text;
    if(!Number.isSafeInteger(offset)||offset<0||offset>s.length)return null;
    const graphemes=new Intl.Segmenter('und',{granularity:'grapheme'}).segment(s);
    const g=graphemes.containing(offset-Number(right));
    if(!g||offset!==g.index+(right?g.segment.length:0)||!g.segment.trim())return null;
    let pos=g.index+e.textContent.length-e.textContent.trimStart().length;
    for(const n of groups[block]){
      if(pos>=n.length){pos-=n.length;continue}
      if(pos+g.segment.length>n.length)return null;
      const r=document.createRange();
      r.setStart(n,pos);
      r.setEnd(n,pos+g.segment.length);
      const rects=r.getClientRects(),b=rects[0];
      if(rects.length!==1||b.width<1||b.height<4||b.x<0||b.y<0||b.right>innerWidth||b.bottom>innerHeight)return null;
      const at=pos+(right?g.segment.length:0);
      const y=Math.round(b.y+b.height/2);
      for(const margin of [0.6,0,1,-0.5]){
        const x=Math.round(right?b.right-margin:b.left+margin);
        if(x<2||y<2||x+2>=innerWidth||y+2>=innerHeight)continue;
        if([0,-1,1].every(d=>{
          const caret=document.caretPositionFromPoint(x,y+d);
          return caret?.offsetNode===n&&caret.offset===at&&document.elementFromPoint(x,y+d)===n.parentElement;
        }))return {x,y,at,leaf:leaves.indexOf(n),owner:fixed.indexOf(n.parentElement)};
      }
      return null;
    }
  };
  const pins=[...fixed,...leaves,...(submit?[button]:[])];
  let span,a,b,expected,done=false;
  const selected=()=>{
    const s=window.getSelection();
    if(!s||s.rangeCount!==1||s.isCollapsed)return false;
    const r=s.getRangeAt(0);
    return r.startContainer===leaves[a.leaf]&&r.startOffset===a.at&&r.endContainer===leaves[b.leaf]&&
      r.endOffset===b.at&&clean(s.toString())===expected;
  };
  const consecutive=()=>{
    for(let i=span.start.block;i<span.end.block;i++){
      let n=elements[i].nextSibling;
      while(n&&n.nodeType===Node.TEXT_NODE&&!clean(n.data))n=n.nextSibling;
      if(n!==elements[i+1])return false;
    }
    return true;
  };
  const stable=()=>facts()&&consecutive()&&eq(locate(span.start,false),a)&&eq(locate(span.end,true),b);
  const current=()=>stable()&&(done?selected():empty());
  const contact=submit&&contactFactory&&contactFactory(button,end.point,()=>done&&current(),()=>null);
  const mouse=contact?contact.dispatch:submit&&(${mouseSource})(button,end.point,()=>done&&current(),()=>null);
  const types=['pointerdown','mousedown','pointermove','mousemove','pointerup','mouseup','click'];
  let index=0,limit=0,bad=false,pointer,active=false,timer,expiry;
  const stop=()=>{
    active=false;
    clearTimeout(timer);
    for(const t of [...types,'pointercancel'])window.removeEventListener(t,record,true);
  };
  const ok=()=>active&&!bad&&index===limit&&performance.now()<expiry;
  function record(e){
    const target=index<2?a:b;
    let accept=false;
    try{
      accept=e.isTrusted&&active&&!bad&&index<limit&&performance.now()<expiry&&e.type===types[index]&&
        e.clientX===target.x&&e.clientY===target.y&&e.target===fixed[target.owner]&&
        !e.shiftKey&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&e.buttons===(index<4?1:0)&&
        (index===2||index===3||e.button===0)&&stable()&&(index<2?empty():index<4||selected());
      if(accept&&e.type.startsWith('pointer')){
        if(!index)pointer=e.pointerId;
        accept=e.isPrimary&&e.pointerType==='mouse'&&pointer===e.pointerId;
      }
    }catch{accept=false}
    if(accept){index++;return}
    bad=true;
    if(e.isTrusted&&(e.type==='click'||e.clientX===target.x&&e.clientY===target.y)){e.preventDefault();e.stopImmediatePropagation()}
  }
  return {
    sample:()=>({doc,names:data.map(clean),owners:fixed.length,end}),
    plannedNode:i=>pins[i],
    bind(s){
      if(span||!facts()||!empty())return null;
      span=s;
      a=locate(s.start,false);
      b=locate(s.end,true);
      if(!a||!b||Math.hypot(a.x-b.x,a.y-b.y)<4)return null;
      expected=doc.slice(s.start.block,s.end.block+1).map((p,i,all)=>
        p.text.slice(i===0?s.start.offset:0,i+1===all.length?s.end.offset:undefined)).join(' ');
      return {a,b,width:innerWidth,height:innerHeight};
    },
    current,
    start(){
      if(!span||done||active||!current())return false;
      active=true;limit=2;expiry=performance.now()+2300;
      for(const t of [...types,'pointercancel'])window.addEventListener(t,record,true);
      timer=setTimeout(stop,3000);
      return true;
    },
    move(){if(!ok()||limit!==2||!current())return false;limit=4;return true},
    ready(){return ok()&&limit===4&&stable()&&selected()},
    allow(){if(!this.ready())return false;limit=6;return true},
    finish(){
      const valid=ok()&&limit===6&&stable()&&selected();
      stop();
      done=valid;
      return done;
    },
    contact,mouse:phase=>mouse(phase),
    close(){stop();if(mouse)mouse('cancel')}
  };
}`;
