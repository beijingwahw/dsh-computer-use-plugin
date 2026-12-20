// Evaluate in the same isolated world as the edit vector. Each row needs
// one leaf caption and one textbox under their lowest common container.
// The same relation must hold across the group. Never assign by proximity.
export const layoutSource = String.raw `(nodes,root,spec,buttonLabel,textOK,hit,find,clean,rect,ids,watched)=>{
  const rules=spec.rows;
  const owner=nodes[0].form;
  if(!rules || nodes.length!==spec.fields.length || nodes.some(n=>!(n instanceof HTMLInputElement) ||
     n.type!=='text' || n.form!==owner || owner && n.closest('form')!==owner || n.placeholder || n.hasAttribute('aria-label') || n.tabIndex!==0))return null;
  const banned='a,button,summary,[contenteditable],[role],[inert],[hidden],[aria-hidden],[aria-disabled],[aria-busy],[aria-label],[aria-labelledby],[title],[tabindex]';
  const directText=n=>[...n.childNodes].some(c=>c.nodeType===3 && c.data.trim());
  const shell=n=>!!n && ['DIV','SECTION','P','LI','UL','OL','FIELDSET','SPAN','MAIN','ARTICLE','FORM'].includes(n.tagName) &&
    !n.closest(banned) && !directText(n) && getComputedStyle(n).direction==='ltr' &&
    ['::before','::after'].every(k=>['none','normal','""'].includes(getComputedStyle(n,k).content));
  const save=n=>ids.push(n,n.parentNode,...rect(n));
  const flat=n=>{
    for(let p=n;p;p=p.parentElement){
      const s=getComputedStyle(p);
      if(s.transform!=='none'||s.translate!=='none'||s.rotate!=='none'||s.scale!=='none'||s.clipPath!=='none'||
         s.visibility!=='visible'||s.direction!=='ltr'||s.writingMode!=='horizontal-tb'||p.shadowRoot)return false;
    }
    return true;
  };
  const strip=n=>{
    for(let i=0;i<3 && shell(n) && n.children.length===1;i++){
      save(n);
      n=n.firstElementChild;
    }
    return n;
  };
  const boxes=[],rows=[],pins=[],slots=[],index=[],seen=new Set();
  const vocabulary=spec.fields.map((f,i)=>[f.label,...rules.aliases[i]]);
  let side,container;
  for(const input of nodes){
    let branch=input,row=input.parentElement;
    for(let i=0;i<3 && shell(row) && row.children.length===1;i++){
      save(row);
      branch=row;
      row=row.parentElement;
    }
    if(!shell(row)||row.children.length!==2||!row.parentElement||row.closest('label') ||
       container && container!==row.parentElement)return null;
    container=row.parentElement;
    const before=row.lastElementChild===branch;
    const title=strip(before?row.firstElementChild:row.lastElementChild);
    if(!title || !['DIV','SPAN','LABEL','STRONG','B'].includes(title.tagName) ||
       title.children.length || title.closest(banned) || getComputedStyle(title).cursor==='pointer')return null;
    const linked=title.tagName==='LABEL';
    if(linked ? title.control!==input || input.labels.length!==1 || input.labels[0]!==title : input.labels.length)return null;
    const caption=clean(title.innerText);
    if(!textOK(title,caption) || !flat(title) || !flat(input))return null;
    const suffix=/[:：]$/u.test(caption)?caption.slice(-1):'';
    const token=suffix?caption.slice(0,-1):caption;
    const matches=vocabulary.flatMap((group,i)=>group.includes(token)?[i]:[]);
    if(matches.length!==1 || seen.has(matches[0]))return null;
    const field=matches[0];
    seen.add(field);
    slots[field]=[vocabulary[field].indexOf(token),suffix,linked];
    index.push(field);
    const a=title.getBoundingClientRect(), b=input.getBoundingClientRect();
    const x=Math.min(a.right,b.right)-Math.max(a.left,b.left);
    const y=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
    const facing=before && a.right<=b.left+.1 && y>0?0:
      !before && b.right<=a.left+.1 && y>0?1:
      before && a.bottom<=b.top+.1 && x>0?2:
      !before && b.bottom<=a.top+.1 && x>0?3:-1;
    if(facing<0 || side!==undefined && side!==facing)return null;
    side=facing;
    const gap=[b.left-a.right,a.left-b.right,b.top-a.bottom,a.top-b.bottom][side];
    if(gap>(side<2?160:48))return null;
    const box=[Math.min(a.left,b.left),Math.min(a.top,b.top),Math.max(a.right,b.right),Math.max(a.bottom,b.bottom)];
    const r=row.getBoundingClientRect();
    if(r.width<1||r.height<1||box[0]<r.left-4||box[1]<r.top-4||box[2]>r.right+4||box[3]>r.bottom+4 ||
       boxes.some(c=>Math.min(box[2],c[2])>Math.max(box[0],c[0]) && Math.min(box[3],c[3])>Math.max(box[1],c[1])))return null;
    boxes.push(box);
    pins.push(title);
    rows.push(row);
    save(title);save(row);
    ids.push(title.firstChild,caption,linked,field,side);
    watched.push(row);
  }
  // Adjacent peers can be wrapped together and the button in its own
  // footer. Never skip an intervening heading or pick a distant button.
  if(!container || !(shell(container) || container===root && !directText(root)) ||
     rows.some((r,i)=>i>0 && rows[i-1].nextElementSibling!==r))return null;
  const structural=n=>[...n.children].filter(c=>!['SCRIPT','STYLE','LINK'].includes(c.tagName));
  let block=container,first=rows[0],last=rows.at(-1);
  if(!last.nextElementSibling && !first.previousElementSibling && container!==root && container!==owner &&
      (spec.finish!=='review' || container.nextElementSibling instanceof HTMLButtonElement || container.parentElement===owner)){
    first=last=container;
    block=container.parentElement;
    if(!block || block!==root && !shell(block) || directText(block))return null;
  }
  // Never trigger implicit HTML submission. Support locally handled
  // buttons in a single native form, with no external controls or targets.
  if(owner){
    if(block!==owner || !shell(owner) || owner.hasAttribute('action') || owner.hasAttribute('target') ||
       [...owner.elements].some(e=>!owner.contains(e) || !nodes.includes(e) &&
         !(e instanceof HTMLButtonElement && e.type==='button')))return null;
    ids.push(owner,owner.parentNode,...rect(owner));
    watched.push(owner);
  }else if(block.closest('form'))return null;
  const title=first.previousElementSibling;
  if(title){
    if(!['DIV','H1','H2','H3','P'].includes(title.tagName)||title.closest(banned)||!flat(title)||
       !textOK(title,spec.tableTitle) || title.getBoundingClientRect().bottom>Math.min(...boxes.map(b=>b[1]))+.1)return null;
    watched.push(title);
    save(title);
  }else if(!rules.untitled)return null;
  const tail=last.nextElementSibling;
  if(spec.finish==='review'){
    if(title || rules.buttons.length || rules.aliases.some(g=>g.length))return null;
    // No button authority is acquired. An optional inert-to-us native
    // control may follow the fields, but no further inputs or captions.
    const rest=structural(block).filter(n=>!(first===container?n===container:rows.includes(n)));
    if(rest.length && (rest.length!==1 || rest[0]!==tail || !(strip(tail) instanceof HTMLButtonElement)))return null;
    save(block);save(container);
    return {pins,index,witness:{side,slots,titled:false,button:0}};
  }
  if(!tail || structural(block).some(n=>n!==title && n!==tail &&
      !(first===container?n===container:rows.includes(n))))return null;
  const candidate=strip(tail);
  if(!candidate || !flat(candidate) || !['DIV','SPAN','BUTTON'].includes(candidate.tagName) || candidate.children.length ||
     candidate.hasAttribute('role') || candidate.closest('label,a,[contenteditable]') ||
     candidate.closest('form')!==owner || owner && (!(candidate instanceof HTMLButtonElement) || candidate.type!=='button') ||
     candidate.getBoundingClientRect().top<Math.max(...boxes.map(b=>b[3]))-.1)return null;
  const verbs=[buttonLabel,...rules.buttons];
  const verb=clean(candidate.innerText);
  const at=verbs.indexOf(verb);
  if(at<0 || clean(candidate.textContent)!==verb ||
     [...root.querySelectorAll('button,a,summary,[role=button],[role=link],div,span,[onclick]')].some(n=>n!==candidate &&
       (n.matches('button,a,summary,[role=button],[role=link],[onclick]') ||
       !n.children.length && (verbs.includes(clean(n.textContent)) || getComputedStyle(n).cursor==='pointer' &&
         (block.contains(n) || n.getClientRects().length>0)))))return null;
  let button;
  if(candidate instanceof HTMLButtonElement){
    if(candidate.hasAttribute('aria-label') || candidate.hasAttribute('title') || candidate.hasAttribute('aria-describedby') ||
       getComputedStyle(candidate).textTransform!=='none' || getComputedStyle(candidate).color==='rgba(0, 0, 0, 0)' ||
       ['::before','::after'].some(k=>!['none','normal','""'].includes(getComputedStyle(candidate,k).content)))return null;
    button=find(root,verb);
  }else{
    if(!spec.tableTitle || candidate.closest(banned) || candidate.tabIndex!==-1 || !textOK(candidate,verb) ||
       getComputedStyle(candidate).cursor!=='pointer')return null;
    button=hit(candidate,'button');
    if(button)button.proof={...button.proof,custom:true};
  }
  if(!button || button.el!==candidate || button.kind!=='button')return null;
  save(block);save(container);save(tail);
  watched.push(tail);
  ids.push(candidate.firstChild,verb);
  return {pins,index,title,button,witness:{side,slots,titled:!!title,button:at}};
}`;
