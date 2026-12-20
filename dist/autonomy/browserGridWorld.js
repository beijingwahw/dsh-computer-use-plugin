// Bounded SVG scatter grid with HTML tick labels. Never read point IDs,
// class tokens, page variables, listeners or hidden text as coordinates.
export const gridWorld = String.raw `(board,box,clear,rgb,same)=>{
  const root=board.parentElement;
  if(!root||root===document.body||board.children.length>50||root.querySelectorAll('*').length>96)throw Error();
  const children=e=>[...e.children];
  const elements=children(board);
  const axes=elements.filter(n=>n.localName==='line');
  const dots=elements.filter(n=>n.localName==='circle');
  if(axes.length!==2||dots.length+2!==elements.length||dots.length<9||!elements.slice(0,2).every(n=>axes.includes(n)))throw Error();
  const labelNodes=()=>{
    const result=[];
    const visit=(n,d)=>{
      if(d>3||n.children.length>21||result.length>20||
        !n.matches('div,span,b,strong')||!clear(n,!!n.children.length)||n.closest('button,[role],[aria-label],[onclick],[tabindex]'))throw Error();
      if(n.children.length){
        if([...n.childNodes].some(c=>c.nodeType===3&&c.data.trim()))throw Error();
        for(const child of n.children)visit(child,d+1);
      }else result.push(n);
    };
    if(root.children.length>22||[...root.childNodes].some(c=>c.nodeType===3&&c.data.trim()))throw Error();
    for(const n of root.children)if(n!==board)visit(n,0);
    return result;
  };
  const labels=labelNodes(),parents=labels.map(n=>n.parentElement);
  const nodes=[...axes,...labels,board,root];
  const font=n=>{
    const s=getComputedStyle(n);
    return [s.color,s.font,s.letterSpacing,s.textIndent,s.webkitTextFillColor];
  };
  const styles=JSON.stringify(labels.map(font));
  const state=n=>[n.id,n.getAttribute('class'),n.getAttribute('style'),n.getAttribute('role'),n.getAttribute('aria-label')];
  const identity=JSON.stringify([...elements,...nodes].map(state));
  const inks=()=>{
    if(root!==board.parentElement||identity!==JSON.stringify([...elements,...nodes].map(state))||
       !same(elements,children(board))||!same(labels,labelNodes())||
       !same(parents,labels.map(n=>n.parentElement))||styles!==JSON.stringify(labels.map(font))||
       !clear(root)||!board.isConnected)throw Error();
    const lines=axes.map(n=>{
      const s=getComputedStyle(n),m=n.getScreenCTM();
      if(!clear(n,true)||n.children.length||!m||m.a<=0||m.d!==m.a||m.b||m.c||
        s.stroke==='none'||s.strokeOpacity!=='1'||s.strokeDasharray!=='none'||
        parseFloat(s.strokeWidth)*m.a<.75||parseFloat(s.strokeWidth)*m.a>3)throw Error();
      return {...box(n),rgb:rgb(s.stroke)};
    });
    const ticks=labels.map(n=>{
      const s=getComputedStyle(n);
      if(n.childNodes.length!==1||n.firstChild.nodeType!==3||
         n.textContent!==n.innerText||!/^([xyXY]|0|-?[1-9]\d?)$/.test(n.innerText)||
         s.textTransform!=='none'||s.textShadow!=='none'||s.textDecorationLine!=='none'||
         s.webkitTextFillColor!==s.color||s.backgroundImage!=='none'||s.backgroundColor!=='rgba(0, 0, 0, 0)'||
         parseFloat(s.fontSize)<8||parseFloat(s.fontSize)>32||s.direction!=='ltr'||
         s.writingMode!=='horizontal-tb'||s.unicodeBidi==='bidi-override')throw Error();
      const range=document.createRange();
      range.selectNodeContents(n);
      const r=box(range);
      if(range.getClientRects().length!==1||r.w<2||r.h<5||
        document.elementFromPoint(r.x+r.w/2,r.y+r.h/2)!==n)throw Error();
      return {...r,value:n.innerText.toLowerCase(),rgb:rgb(s.color)};
    });
    const bounds=[box(board),...ticks];
    const x=Math.min(...bounds.map(r=>r.x)),y=Math.min(...bounds.map(r=>r.y));
    return {box:{x,y,w:Math.max(...bounds.map(r=>r.x+r.w))-x,h:Math.max(...bounds.map(r=>r.y+r.h))-y},
      grid:{axes:lines,labels:ticks}};
  };
  return {inks,nodes,dots};
}`;
