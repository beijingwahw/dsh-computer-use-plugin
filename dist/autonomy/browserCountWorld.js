// The instruction fixes the shape. Bind one plain board immediately before
// the field or its row. The host independently segments the rendered board.
export const countSource = String.raw `(p,root,board,pin,ids,eligible,literal)=>{
  const tag='div,span,i,b,section,figure';
  const plain=e=>e.matches(tag) && eligible(e,true) &&
    ![...e.childNodes].some(n=>n.nodeType===3 && n.data.trim());
  if(!board || !plain(board) || !board.children.length || board.children.length>40 ||
     scrollX || scrollY || visualViewport?.scale!==1 || root.querySelectorAll('*').length>1200)return null;
  const children=[...board.children],flat=children.every(e=>!e.childNodes.length);
  if(!flat && (children.length>7 || children.length%2!==1))return null;
  const operands=[],marks=[],regions=[],groups=flat?[board]:children;
  const box=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
  // Exclude other figure panels and detached peers, including a second
  // collection in another row. Empty tiles have no accessible text.
  const peers=root.querySelectorAll('*');
  for(const e of peers){
    if(board.contains(e) || e.contains(board))continue;
    if(e.matches('img,svg,video'))return null;
    if(e.childNodes.length || e.matches('input,button,script,style,meta,link,br,canvas'))continue;
    const [,,w,h]=box(e);
    if(w>=6 && h>=6 && Math.abs(w-h)<=1)return null;
  }
  const transparent='rgba(0, 0, 0, 0)';
  const styled=e=>{
    const s=getComputedStyle(e);
    return s.backgroundImage!=='none'||s.boxShadow!=='none'||s.mixBlendMode!=='normal'||
      s.maskImage!=='none'||s.scale!=='none'||s.rotate!=='none'||s.translate!=='none'||
      s.clip!=='auto'||s.outlineStyle!=='none' || ['::before','::after'].some(ps=>
        !['none','normal'].includes(getComputedStyle(e,ps).content));
  };
  const group=e=>{
    if(!plain(e)||styled(e)||!e.children.length||e.children.length>40)return false;
    regions.push(box(e));
    ids.push(e,e.parentNode,...box(e));
    return true;
  };
  if(!group(board))return null;
  for(const [i,g] of groups.entries()){
    if(i%2){
      if(!g.matches('span,b,div') || literal(g)!=='+' || styled(g))return null;
      const s=getComputedStyle(g);
      if(s.textShadow!=='none'||s.backgroundColor!==transparent)return null;
      ids.push(g.firstChild);
      marks.push({box:box(g),color:s.color});
      pin(g);
      continue;
    }
    if(g!==board&&!group(g))return null;
    operands.push(String(g.children.length));
    for(const e of g.children){
      if(e.childNodes.length || !plain(e) || styled(e) || marks.length>=43)return null;
      const b=box(e),s=getComputedStyle(e),[x,y,w,h]=b;
      const radii=[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomRightRadius,s.borderBottomLeftRadius];
      if(radii.some(r=>p.shape==='square'?r!=='0px':r!=='50%'&&!(/^\d+(?:\.\d+)?px$/.test(r)&&parseFloat(r)>=w/2)) ||
         s.backgroundColor===transparent || document.elementFromPoint(x+w/2,y+h/2)!==e)return null;
      const border=parseFloat(s.borderTopWidth);
      if(!['Top','Right','Bottom','Left'].every(side=>s['border'+side+'Width']===s.borderTopWidth &&
        (!border || s['border'+side+'Style']==='solid' && s['border'+side+'Color']===s.borderTopColor)))return null;
      marks.push({box:b,color:s.backgroundColor,border,edge:border?s.borderTopColor:s.backgroundColor});
      pin(e);
    }
  }
  const visual={width:innerWidth,height:innerHeight,dpr:devicePixelRatio,marks,regions};
  ids.push(JSON.stringify(visual));
  return {operands,visual};
}`;
