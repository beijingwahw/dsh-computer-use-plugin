// Runs only in the top-level isolated world. Keep row contents and exact
// revisit fingerprints here. External observations contain opaque tokens.
export const pageSource = String.raw `(q,valid,clean,same,hit,find,textSource,point)=>{
  const directory=q.mode==='directory',table=q.mode==='extreme',browse=directory||table,body=document.body;
  let tableSchema;
  const viewport=[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio];
  const safe=()=>valid() && document.body===body &&
    same([innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio],viewport) &&
    !document.querySelector('iframe,frame,object,embed,base,dialog[open],[aria-modal=true],[contenteditable]');
  const blocked='[hidden],[inert],[aria-hidden=true],[aria-disabled=true],[aria-busy=true],:disabled,[disabled]';
  const selector='a,button,input,textarea,select,[role=link],[role=button],[tabindex]';
  const pagerSelector='ul.pagination,ol.pagination,nav.pagination,[role=navigation][aria-label],nav[aria-label]';
  const pagers=()=>[...body.querySelectorAll(pagerSelector)].filter(n=>
    n.classList.contains('pagination') || /^(pagination|pages|分页)$/iu.test(n.getAttribute('aria-label')));
  const shape=el=>{
    const s=getComputedStyle(el);
    if(s.textTransform!=='none' || s.color==='rgba(0, 0, 0, 0)' || s.webkitTextSecurity!=='none' ||
      ['::before','::after'].some(k=>!['none','normal','""'].includes(getComputedStyle(el,k).content)))return false;
    for(let e=el;e;e=e.parentElement){
      const st=getComputedStyle(e);
      if(e.shadowRoot || st.opacity!=='1' || st.transform!=='none' || st.clipPath!=='none' ||
         st.filter!=='none' || st.writingMode!=='horizontal-tb' || st.direction!=='ltr')return false;
    }
    return true;
  };
  const visible=el=>el && el.getClientRects().length>=1 && el.getClientRects().length<=4 && !el.closest(blocked) &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}) && shape(el);
  const literal=(el,arrow=false)=>{
    if(!visible(el) || el.childNodes.length!==1 || el.firstChild.nodeType!==3 ||
       (!arrow && el.hasAttribute('aria-label')) || el.matches('[title],[aria-labelledby],[aria-describedby],[aria-haspopup],[aria-expanded]'))return null;
    const value=clean(el.innerText);
    if(!value || value.length>128 || value!==clean(el.textContent) || /[\p{C}\p{Zl}\p{Zp}]/u.test(value))return null;
    const range=new Range();range.selectNodeContents(el);
    const parts=[...range.getClientRects()];
    if(!parts.length || parts.length>4 || !parts.every(r=>r.left>=0 && r.top>=0 && r.right<=innerWidth &&
       r.bottom<=innerHeight && r.width>0 && r.height>0 &&
       [.15,.5,.85].every(a=>document.elementFromPoint(r.left+a*r.width,r.top+r.height/2)===el)))return null;
    return value;
  };
  const basic=el=>!el.matches('[download],[target],[ping],[form],[formaction],[popovertarget],[commandfor],[onclick],[is]') &&
    !el.parentElement.closest('a,button,label,summary,form,[role=button],[role=link]') &&
    (el instanceof HTMLButtonElement && !el.form && (!el.hasAttribute('type') || el.type==='button') ||
     el instanceof HTMLAnchorElement && (el.getAttribute('href')==='#' && !location.hash ||
       !el.hasAttribute('href') && getComputedStyle(el).cursor==='pointer'));
  const controls=[...body.querySelectorAll('input,textarea,select')];
  if(!safe() || browse && controls.length || !browse && (controls.length!==1 ||
     !(controls[0] instanceof HTMLInputElement) || controls[0].type!=='text' || controls[0].form ||
     controls[0].value || !visible(controls[0]) || !['','Search','搜索',q.button].includes(controls[0].placeholder)))return null;
  const input=controls[0],button=browse?null:find(body)?.el;
  if(!browse && (!button || literal(button)!==q.button || !basic(button) ||
      input.parentNode!==button.parentNode || input.nextElementSibling!==button ||
      input.parentElement===body || input.parentElement.querySelectorAll(selector).length!==2 ||
      pagers().some(p=>p.children.length) || input.labels.length ||
      input.hasAttribute('aria-label') && input.getAttribute('aria-label')!==q.button))return null;
  const search=browse?null:textSource({fields:[{label:input.getAttribute('aria-label')||'',expected:q.term}]},clean,hit,same,find,body);
  if(!browse && !search)return null;
  const inputKey=()=>browse?[]:[input,input.parentNode,input.id,input.name,input.type,input.placeholder,input.readOnly,
    input.disabled,input.getAttribute('aria-label'),button,button.parentNode,button.id,button.type,button.name];
  const key=inputKey();
  const stable=()=>safe() && !bad && same([...body.querySelectorAll('input,textarea,select')],controls) &&
    same(inputKey(),key) && (browse || input.isConnected && button.isConnected && input.value===q.term &&
    visible(input) && literal(button)===q.button && input.nextElementSibling===button && basic(button) &&
    !input.readOnly && !input.disabled && input.validity.valid);
  let bad=false,allow=null,events=0,editing=false,edits=0,timer,highestSeen=1;
  const record=e=>{
    if(editing && e.target===input && ['beforeinput','input','change'][edits]===e.type){edits++;return;}
    if(e.type!=='click' || e.target!==allow || ++events!==1)bad=true;
    else if(allow instanceof HTMLAnchorElement && allow.getAttribute('href')==='#')e.preventDefault();
  };
  const watched=['submit','reset','click','beforeinput','input','change'];
  const monitor=new MutationObserver(()=>{bad=true;});
  const close=()=>{
    monitor.disconnect();clearTimeout(timer);search?.close();
    for(const event of watched)window.removeEventListener(event,record,true);
  };
  for(const event of watched)window.addEventListener(event,record,true);
  timer=setTimeout(()=>{bad=true;close()},31000);
  const tokens=[],normalize=s=>s.normalize('NFKC').toLowerCase();
  let pageRoot,pager,origin,previous=null,stableSince=0,ready=null,offered=null;
  let phase=browse?'read':'type',desired=1;
  const item=(el,role,name,leaf=false)=>{
    if(!name && role!=='textbox' || !visible(el))return null;
    // Inline links may wrap. Bind an actual line fragment, never a point
    // in the empty middle of the union of their client rectangles.
    const parts=[...el.getClientRects()];
    if(parts.length>1 && role==='link' && el instanceof HTMLAnchorElement){
      const r=parts.slice().sort((a,b)=>b.width-a.width)[0];
      const region=point(el,r,null,clean);
      if(!region || getComputedStyle(el).pointerEvents==='none')return null;
      return {el,node:el,role,name,box:parts.flatMap(p=>[p.x,p.y,p.width,p.height]),
        proof:{point:region.point,x:r.x/innerWidth,y:r.y/innerHeight,w:r.width/innerWidth,h:r.height/innerHeight,
          pageOffset:[scrollX,scrollY]}};
    }
    const t=hit(el,role==='textbox'?'textbox':'button');
    if(!t)return null;
    return {el,node:leaf?el.firstChild:el,role,name,box:t.box,proof:t.proof};
  };
  const buttonItem=(el,arrow=false)=>{
    const name=literal(el,arrow);
    const label=arrow && el.getAttribute('aria-label') || name;
    return name && basic(el)?item(el,el.localName==='button' && el.getAttribute('role')!=='link'?'button':'link',label):null;
  };
  const pagerInfo=nav=>{
    const all=[...nav.querySelectorAll('button,a')];
    if(!all.length || all.length>20)return null;
    const numbers=new Map();
    let number=0,current,next,prev,last=0,endHint=false;
    for(const el of all){
      if(!el.getClientRects().length){
        if(!/^(?:First|Last|Previous|Next|[<>›‹«»])$/iu.test(clean(el.textContent)) ||
           !el.closest('.disabled,[aria-disabled=true],:disabled') && !/^(?:First|Last|[«»])$/iu.test(clean(el.textContent)))return null;
        continue;
      }
      if(el.closest('.disabled,[aria-disabled=true],:disabled')){
        if(!el.matches(':disabled,[aria-disabled=true]') || !/^(?:First|Last|Next|Previous|Prev|下一页|上一页|[<>›‹«»])$/iu.test(clean(el.innerText)))return null;
        continue;
      }
      const title=literal(el,true);
      const aliases={'›':'Next','‹':'Previous','«':'First','»':'Last','>':'Next','<':'Previous'};
      if(!title || !basic(el) || el.hasAttribute('aria-label') && el.getAttribute('aria-label')!==(aliases[title]??title))return null;
      const active=el.matches('[aria-current=page],.active') || el.parentElement.matches('li.active,li[aria-current=page]');
      if(/^[1-9]\d?$/.test(title)){
        if(last && Number(title)!==last+1)return null;
        last=Number(title);numbers.set(last,el);
        if(active){
          if(current)return null;
          current=el;number=last;
        }
      }else if(active)return null;
      else if(/^(?:Last|»)$/iu.test(title))endHint=true;
      else if(/^(?:First|«)$/iu.test(title))continue;
      else if(/^(?:Next|下一页|>|›)$/iu.test(title)){
        if(next)return null;next=el;
      }else if(/^(?:Previous|Prev|上一页|<|‹)$/iu.test(title)){
        if(prev)return null;prev=el;
      }else return null;
    }
    highestSeen=Math.max(highestSeen,last);
    if(!current || !!prev!==(number>1) || (highestSeen>number || endHint) && !next || number>8)return null;
    return {number,current,next,prev,numbers};
  };
  const tableRows=(nav,root,checks,ids)=>{
    if(!root.tHead || root.tHead.rows.length!==1 || root.tBodies.length!==1 || root.tFoot?.rows.length ||
       root.querySelector('table,[rowspan]:not([rowspan="1"]),[colspan]:not([colspan="1"])') ||
       ![...nav.querySelectorAll('button,a')].every(el=>el.getAttribute('aria-controls')===root.id))return null;
    const heads=[...root.tHead.rows[0].cells],names=[];
    if(heads.length<2 || heads.length>12)return null;
    for(const h of heads){
      let leaf=h;
      while(leaf.children.length===1)leaf=leaf.firstElementChild;
      const name=literal(leaf);
      if(h.localName!=='th' || !name || !visible(h) || clean(h.textContent)!==name ||
         h.querySelector(selector) || h.matches('[aria-label],[aria-labelledby],[role]'))return null;
      names.push(normalize(name));ids.push(h,leaf,name);
      if(normalize(name)===normalize(q.column))checks.push(item(leaf,'StaticText',name,true));
    }
    const col=names.indexOf(normalize(q.column)),rows=[...root.tBodies[0].rows];
    if(col<0 || new Set(names).size!==names.length || !rows.length || rows.length>12)return null;
    const scores=[];
    let actionCol=-1;
    for(const row of rows){
      const cells=[...row.cells];
      if(cells.length!==heads.length || cells.some(c=>c.localName!=='td' || !visible(c)))return null;
      const cell=cells[col],text=literal(cell);
      if(!text || !/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/u.test(text))return null;
      const [integer,fraction='']=text.split('.');
      const value=BigInt(integer+fraction.padEnd(6,'0'));
      scores.push(value);
      const el=row.querySelector(selector);
      if(!el || el.parentNode.parentNode!==row || !cells.includes(el.parentElement) || el.parentNode===cell ||
         literal(el)!==q.action || el.parentNode.children.length!==1 ||
         clean(el.parentNode.textContent)!==q.action)return null;
      const k=el.parentNode.cellIndex;
      if(actionCol!==-1 && k!==actionCol)return null;
      actionCol=k;
      // Require the actual data cell and its column header to overlap
      // horizontally, even if CSS tries to reorder the displayed table.
      for(const j of [col,k]){
        const a=heads[j].getBoundingClientRect(),b=cells[j].getBoundingClientRect();
        if(Math.abs(a.left-b.left)>1 || Math.abs(a.right-b.right)>1 || a.bottom>b.top+1)return null;
      }
      ids.push(cell,cell.firstChild,text,el.parentNode);
      checks.push(item(cell,'StaticText',text,true));
    }
    const schema=JSON.stringify([names,col,actionCol]);
    if(tableSchema && schema!==tableSchema)return null;
    tableSchema=schema;
    const best=scores.reduce((a,b)=>(q.order==='max'?a>b:a<b)?a:b);
    return {rows,match:scores.indexOf(best),score:String(best),tied:scores.filter(s=>s===best).length>1};
  };
  const snapshot=()=>{
    if(!stable())return null;
    const lists=pagers();
    if(!lists.length || lists.length===1 && !lists[0].children.length)return undefined;
    if(lists.length!==1)return null;
    const nav=lists[0],root=table?body.querySelector('table'):nav.previousElementSibling;
    if(!root || (table?body.querySelectorAll('table').length!==1 || !root.id ||
       document.querySelectorAll('#'+CSS.escape(root.id)).length!==1 : !root.matches('ul,ol,section,div,main')) || root.contains(input) || root.contains(button) ||
       !browse && (input.parentElement.parentElement!==root.parentElement || root.previousElementSibling!==input.parentElement) ||
       pager && (pager!==nav || pageRoot!==root || origin!==root.parentNode))return null;
    if(root.matches('[aria-busy=true]') || nav.matches('[aria-busy=true]') || !root.children.length)return undefined;
    if(!visible(root) || !visible(nav) || root.children.length>12 || nav.closest('form') || root.closest('form') ||
       [...body.querySelectorAll('a,button,[role=button],[role=link]')].some(n=>n!==button && !nav.contains(n) && !root.contains(n)))return null;
    const info=pagerInfo(nav);
    if(!info)return null;
    const targets=[],checks=[],ids=[root,nav,root.parentElement],values=[];
    const result=table?tableRows(nav,root,checks,ids):null;
    if(table && !result)return null;
    const rows=result?.rows??[...root.children];
    let match=result?.match??-1,bottom=-1;
    for(const [i,row] of rows.entries()){
      const r=row.getBoundingClientRect();
      if(!(table?row.matches('tr'):row.matches('div,li,article,section')) || !visible(row) || r.top<bottom || r.height<7 ||
         row.innerText.length>1024 || row.matches(selector))return null;
      bottom=r.bottom;
      const value=clean(row.innerText);
      if(!value || row.textContent.replace(/\s+/gu,'')!==value.replace(/\s+/gu,''))return null;
      const actions=[...row.querySelectorAll(selector)];
      let title,action;
      if(directory){
        const headings=row.querySelectorAll('h1,h2,h3,h4,h5,h6');
        if(headings.length!==1 || headings[0]!==row.firstElementChild || !actions.length || actions.length>10)return null;
        const heading=headings[0];
        title=literal(heading);
        if(!title)return null;
        checks.push(item(heading,'heading',title));
        const labels=new Set();
        for(const el of actions){
          if(!el.matches('button,a') || !basic(el) || !literal(el))return null;
          const parent=el.parentElement;
          const container=parent.children.length===1 && parent.firstElementChild===el?parent:el;
          const lab=container.previousElementSibling;
          if(!lab || !lab.matches('span,b,strong') || container.parentElement.parentElement!==row ||
             container.parentElement.children.length!==2 || container.parentElement.querySelectorAll(selector).length!==1)return null;
          const text=literal(lab);
          if(!text)return null;
          const field=normalize(text.replace(/[:：]$/u,'').trim());
          const a=lab.getBoundingClientRect(),b=el.getClientRects()[0];
          const beside=a.right<=b.left+1 && b.left-a.right<=96 && Math.max(a.top,b.top)<Math.min(a.bottom,b.bottom);
          const below=Math.abs(a.left-b.left)<=1 && b.top>=a.bottom && b.top-a.bottom<=Math.min(12,a.height);
          if(!field || labels.has(field) || !beside && !below)return null;
          labels.add(field);ids.push(el,lab,lab.firstChild,el.firstChild);
          if(field===normalize(q.field)){
            action=buttonItem(el);
            checks.push(item(lab,'StaticText',text,true));
          }
        }
        if(!action)return null;
      }else{
        if(actions.length!==1 || !actions[0].matches('a,button'))return null;
        action=buttonItem(actions[0]);
        if(!action)return null;
        title=action.name;
      }
      if(!table && q.mode!=='rank' && normalize(title)===normalize(q.name)){
        if(match!==-1)return null;
        match=i;
      }
      const parts=table?[...row.cells].map(c=>clean(c.innerText)):[title];
      values.push(JSON.stringify([value,parts,action.role,action.name]));
      ids.push(row,action.el,action.el.firstChild,action.name);
      targets.push(action);
      checks.push(action);
    }
    if(new Set(values).size!==values.length)return null;
    const fingerprint=JSON.stringify(values);
    let token=tokens.indexOf(fingerprint);
    if(token<0){
      if(tokens.length>=16 || tokens.some(s=>JSON.parse(s).some(v=>values.includes(v))))return null;
      token=tokens.push(fingerprint)-1;
    }
    checks.push(buttonItem(info.current));
    if(!checks.every(Boolean))return null;
    for(const x of checks)ids.push(x.el,x.node,x.name,...x.box);
    const observation={number:info.number,rows:rows.length,token:token+1,next:!!info.next,prev:!!info.prev,pages:[...info.numbers.keys()],match,...(table?{score:result.score,tied:result.tied}:{})};
    ids.push(info.next,info.prev,JSON.stringify(observation));
    return {nav,root,info,observation,checks,targets,ids};
  };
  const arm=()=>{
    monitor.disconnect();
    // Observe the interaction subtree and its attachment chain. A clock
    // changing elsewhere on the page must not revoke a stable binding.
    const scope=table?body:origin??input.parentElement.parentElement;
    monitor.observe(scope,{attributes:true,childList:true,subtree:true,characterData:true});
    for(let n=scope.parentElement;n;n=n.parentElement)monitor.observe(n,{attributes:true,childList:true});
  };
  const unmodified=()=>{
    if(monitor.takeRecords().length)bad=true;
    return !bad && safe();
  };
  const aligned=()=>{
    if(!offered || !unmodified())return false;
    if(phase==='type' || phase==='search'){
      const live=search.scan();
      return !!live && live.el===offered.item.el && same(live.box,offered.item.box) &&
        !pagers().some(p=>p.children.length) && same(inputKey(),key);
    }
    const now=snapshot();
    if(!now || !same(now.ids,ready.ids))return false;
    const live=buttonItem(offered.item.el,!!offered.nav);
    return !!live && live.name===offered.item.name && same(live.box,offered.item.box);
  };
  const data=t=>({role:t.role,name:t.name,proof:t.proof});
  if(!browse)arm();
  return {
    close,aligned,
    sample(){
      if(offered || !unmodified())return null;
      if(phase==='type' || phase==='search')return {stage:phase};
      if(phase==='edited'){
        if(!search.confirm())return null;
        if(!stableSince)stableSince=performance.now();
        if(performance.now()-stableSince<110)return 'pending';
        search.advance();phase='search';stableSince=0;
        return {stage:phase};
      }
      if(phase!=='read')return null;
      const now=snapshot();
      if(now===undefined && !previous)return 'pending';
      if(!now)return null;
      if(now.info.number!==desired){
        if(!previous && now.info.number===ready?.info.number && same(ready.ids,now.ids))return 'pending';
        return null;
      }
      if(!previous){
        previous=now;stableSince=performance.now();
        return 'pending';
      }
      if(!same(now.ids,previous.ids))return null;
      if(performance.now()-stableSince<110)return 'pending';
      ready=now;previous=null;
      pager=now.nav;pageRoot=now.root;origin=pageRoot.parentNode;
      arm();
      return {stage:'read',observation:now.observation};
    },
    offer(kind,slot,dest){
      if(offered || !unmodified())return null;
      let target,checks,nav;
      if(phase==='type' || phase==='search'){
        if(kind!==phase || !search.scan())return null;
        const field=item(input,'textbox',input.getAttribute('aria-label')||'');
        const press=buttonItem(button);
        if(!field || !press || press.name!==q.button)return null;
        target=kind==='type'?field:press;checks=[field,press];
      }else{
        if(phase!=='read' || !ready || !['forward','back','open'].includes(kind))return null;
        const jump=kind==='back' && dest<ready.info.number-1;
        const move=jump?ready.info.numbers.get(dest):ready.info[kind==='back'?'prev':'next'];
        target=kind==='open'?ready.targets[slot]:move && buttonItem(move,true);
        if(!target || kind==='open' && q.mode!=='rank' && ready.observation.match!==slot)return null;
        checks=ready.checks.slice();
        if(kind!=='open'){checks.push(target);nav=ready.nav;}
      }
      offered={item:target,kind,checks,nav,dest};
      if(!aligned())return null;
      return {checks:checks.map(data),index:checks.indexOf(target),nav:!!nav};
    },
    plannedNode(i){return i===-1?offered.nav:offered.checks[i].el;},
    leaf(i){return offered.checks[i].node;},
    dispatch(until){
      if(!aligned() || Date.now()>=until)return 'refused';
      const {item:target,kind,dest}=offered;
      if(kind==='type'){
        editing=true;
        try{
          if(!search.write(input,()=>aligned() && Date.now()<until) || edits!==3 || !unmodified())return 'uncertain';
        }finally{editing=false;}
        phase='edited';offered=null;
        return 'observed';
      }
      if(kind==='search')search.stopEdits();
      monitor.disconnect();
      events=0;allow=target.el;
      try{HTMLElement.prototype.click.call(allow);}finally{allow=null;}
      if(events!==1 || bad)return 'uncertain';
      offered=null;
      if(kind==='open'){phase='closed';return 'observed';}
      if(!stable())return 'uncertain';
      if(kind==='forward')desired++;
      if(kind==='back')desired=dest;
      phase='read';stableSince=0;
      return 'observed';
    }
  };
}`;
