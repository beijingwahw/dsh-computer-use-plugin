import { countSource } from './browserCountWorld.js';
import { derive } from './browserDerive.js';
// Sources are selected structurally, by the requested role and its relation
// to the destination. Runtime content only fills the preselected operands.
export const derivedSource = String.raw `(p,root,inputs,areas,pin,ids,forbidden)=>{
  const compute=(${derive.toString()});
  const target=inputs[0]?.el;
  if(inputs.length!==1 || areas.length!==Number(p.from==='textarea') ||
     root.querySelector('iframe,object,embed,base,[contenteditable],dialog[open]') ||
     root.querySelectorAll('button,[role=button],input[type=submit]').length!==1)return null;
  const hidden='[hidden],[inert],[aria-hidden=true],[aria-disabled=true],[aria-busy=true],[contenteditable]';
  const eligible=(el,area=false)=>{
    if(!el || !area && (el.childNodes.length!==1 || el.firstChild.nodeType!==3) ||
       el.closest(hidden+',a,button,summary,[role=button],[role=link]') ||
       el.matches('[role],[aria-label],[aria-labelledby],[title],[aria-describedby],[tabindex]') ||
       !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return false;
    const b=el.getBoundingClientRect();
    if(b.width<3 || b.height<3 || b.left<0 || b.top<0 || b.right>innerWidth || b.bottom>innerHeight ||
       el.getClientRects().length!==1)return false;
    for(let a=el;a;a=a.parentElement){
      const s=getComputedStyle(a);
      if(a.shadowRoot || a.isContentEditable || s.opacity!=='1' || s.transform!=='none' || s.filter!=='none' ||
         s.clipPath!=='none' || s.direction!=='ltr' || s.writingMode!=='horizontal-tb' ||
         s.webkitTextSecurity!=='none' || s.textTransform!=='none' || s.color==='rgba(0, 0, 0, 0)' ||
         s.webkitTextFillColor==='rgba(0, 0, 0, 0)' ||
         ['::before','::after'].some(ps=>!['none','normal','""'].includes(getComputedStyle(a,ps).content)))return false;
      if([a.id,a.getAttribute('name'),a.getAttribute('aria-label')].some(v=>v && (forbidden.test(v.normalize('NFKC').replace(/[ ._-]/gu,'')) || /captcha/iu.test(v))))return false;
    }
    return true;
  };
  const literal=el=>{
    if(!eligible(el) || el.textContent.length>4096)return null;
    const value=el.innerText.trim();
    if(!value || value!==el.textContent.trim() || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))return null;
    const range=new Range();range.selectNodeContents(el);
    const rects=range.getClientRects();
    if(!rects.length || rects.length>32)return null;
    for(const b of rects){
      if(b.width<1 || b.height<4 || b.left<0 || b.top<0 || b.right>innerWidth || b.bottom>innerHeight ||
         ![.08,.33,.5,.67,.92].every(k=>document.elementFromPoint(b.x+b.width*k,b.y+b.height/2)===el))return null;
    }
    return value;
  };
  const captured=[];
  const record=(el,value)=>{
    captured.push(value);
    ids.push(el,el.firstChild,value);
    pin(el);
  };
  const preceding=()=>{
    // One unambiguous source immediately before the field or its row.
    const anchor=target.closest('label')??target;
    const prev=anchor.previousElementSibling;
    if(prev && prev.matches('span') && p.op==='solve' && literal(prev)==='x =' &&
       anchor.parentElement.children.length===2){
      ids.push(prev,prev.firstChild,prev.innerText);
      return anchor.parentElement.previousElementSibling;
    }
    if(prev?.matches('label') && prev.control===target)return prev.previousElementSibling;
    return prev??(anchor.parentElement!==root?anchor.parentElement.previousElementSibling:null);
  };
  let key=p.from;
  if(p.from==='column'){
    key=p.column;
    const tables=root.querySelectorAll('table');
    if(tables.length!==1 || areas.length || root.querySelector('nav[aria-label],.pagination,[role=navigation]'))return null;
    const table=tables[0],thead=table.tHead,body=table.tBodies[0];
    if(table.matches('[role],[aria-label],[aria-labelledby],[aria-describedby]') || !thead || thead.rows.length!==1 || !body || table.tBodies.length!==1 || table.tFoot ||
       table.querySelector('table,[rowspan],[colspan],input,select,textarea,button,a,[tabindex]') ||
       table.closest(hidden) || table.hasAttribute('aria-rowcount') || !body.rows.length || body.rows.length>24 ||
       !(table.compareDocumentPosition(target)&Node.DOCUMENT_POSITION_FOLLOWING))return null;
    const header=[...thead.rows[0].cells],names=header.map(h=>h.localName==='th'?literal(h):null);
    if(!names.length || names.length>12 || names.some(v=>!v) ||
       new Set(names.map(s=>s.normalize('NFKC').toLowerCase())).size!==names.length)return null;
    const index=names.indexOf(key);
    if(index<0)return null;
    const head=header[index],b=head.getBoundingClientRect();
    ids.push(table,thead,body,...names);
    record(head,key);
    let bottom=b.bottom;
    for(const row of body.rows){
      if(row.cells.length!==names.length || row.matches(hidden) || row.getBoundingClientRect().top<bottom-1)return null;
      const cell=row.cells[index],r=cell.getBoundingClientRect(),value=literal(cell);
      if(cell.localName!=='td' || value===null || Math.abs(b.left-r.left)>1 || Math.abs(b.right-r.right)>1 || r.top<bottom-1)return null;
      bottom=r.bottom;
      ids.push(row);
      record(cell,value);
    }
  }else{
    const source=preceding();
    if(!source || source.contains(target))return null;
    if(p.from==='shapes'){
      const counted=(${countSource})(p,root,source,pin,ids,eligible,literal);
      if(!counted)return null;
      const answer=compute(p,counted.operands);
      return answer===null?null:{key,answer,...counted};
    }
    let value;
    if(p.from==='textarea'){
      if(source!==areas[0].el || !eligible(source,true) || areas[0].name || source.placeholder ||
         source.labels.length || source.wrap==='off' || source.scrollLeft)return null;
      value=source.value;
      ids.push(source.readOnly,source.scrollTop,source.scrollHeight);
    }else{
      if(p.from==='paragraph'?source.localName!=='p':!source.matches('p,span,div,output,code'))return null;
      const region=source.parentElement;
      if(!region || p.from==='paragraph' && root.querySelectorAll('p').length!==1)return null;
      if(p.from==='expression'){
        if([...root.querySelectorAll('div,p,span,output,code')].some(e=>e!==source && !e.contains(target) &&
           !e.children.length && !e.closest('button') && e.textContent.trim()!=='x =' &&
           /^[\s\d.x()+*/=×÷−·-]+$/u.test(e.textContent) &&
           /[+*=×÷−]|\d\s*[-x/·]\s*\d/u.test(e.textContent)))return null;
      }
      value=literal(source);
    }
    if(!value)return null;
    record(source,value);
  }
  const operands=p.from==='column'?captured.slice(1):captured;
  const answer=compute(p,operands);
  if(answer===null || forbidden.test(answer.normalize('NFKC')))return null;
  return {key,answer,operands};
}`;
