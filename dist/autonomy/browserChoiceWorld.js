import { editWitnessSource } from './browserEditWorld.js';
// Executed in the isolated world. Node identities, unrequested labels and
// values, and the protected checked vector never leave the browser.
export const choiceSource = String.raw `(choices, clean, hit, same, find, root) => {
  const { fields, exact } = choices;
  const selector='input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch]';
  const scoped=root!==document.body;
  const button=find(root);
  if (button===undefined) return undefined;
  if (!button || button.kind!=='button') return null;
  const owner=button.el.form;
  if (scoped && owner && !root.contains(owner)) return null;
  const attributes=el=>[el.type,el.name,el.value,el.getAttribute('form'),el.id];
  const buttonKey=attributes(button.el);
  const collect=()=>{
    const nodes=root.querySelectorAll(selector);
    if (!nodes.length) return undefined;
    if (nodes.length>64 || scoped && (!root.isConnected ||
        root.querySelector('[role=tabpanel],[role=tablist]'))) return null;
    const rows=[];
    for (const el of nodes) {
      if (!(el instanceof HTMLInputElement) || !['checkbox','radio'].includes(el.type) ||
          el.indeterminate || el.form!==owner || el.labels.length!==1 || el.hasAttribute('role') ||
          el.hasAttribute('aria-checked') || el.hasAttribute('aria-labelledby') ||
          el.getAttribute('aria-invalid')==='true' || el.closest('button,a,summary,[contenteditable],[role=button],[role=link]') ||
          (el.type==='radio' && (!el.name || el.name.length>128))) return null;
      const label=el.labels[0], target=hit(el,el.type);
      if (!target || scoped && !root.contains(label) || label.control!==el || label.closest('button,a,summary,[contenteditable],[role=button],[role=link]') ||
          el.closest('label') && el.closest('label')!==label ||
          [...label.querySelectorAll('input,select,textarea,a,button,label,[role],[contenteditable]')].some(n=>n!==el)) return null;
      const text=clean(label.innerText);
      if (!text || text.length>128 || /[\p{Cc}\p{Cf}]/u.test(text) || clean(label.textContent)!==text ||
          el.hasAttribute('aria-label') && clean(el.getAttribute('aria-label'))!==text ||
          label.closest('[hidden],[inert],[aria-hidden=true],[aria-busy=true],[aria-disabled=true]')) return null;
      // A hit on a wrapped input alone says nothing about its caption.
      const it=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
      let seen=false;
      for (let t=it.nextNode(); t; t=it.nextNode()) {
        if (!t.data.trim()) continue;
        const caption=t.parentElement;
        if (!caption.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true})) return null;
        const range=new Range();
        range.selectNodeContents(t);
        const rects=range.getClientRects();
        if (!rects.length || rects.length>8) return null;
        for (const r of rects) {
          const h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          if (r.width<=0 || r.height<=0 || r.x<0 || r.y<0 || r.right>innerWidth || r.bottom>innerHeight ||
              !h || !caption.contains(h) || h===el) return null;
        }
        seen=true;
      }
      if (!seen || el.value.length>4096) return null;
      rows.push({target,el,label,text,kind:el.type,group:el.name,key:attributes(el),checked:el.checked});
    }
    // Even a hidden peer can be deselected by a radio activation. Check
    // membership only. Never inspect text or checked values in other panels.
    if (scoped) {
      const groups=new Set(rows.filter(r=>r.kind==='radio').map(r=>r.group));
      for (const external of document.querySelectorAll('input[type=radio],input[type=checkbox]')) {
        if (root.contains(external)) continue;
        if (external.form===owner && (owner || external.type==='radio' && groups.has(external.name))) return null;
      }
    }
    return rows;
  };
  const rows=collect();
  if (!rows) return rows;
  const requested=[], groups=new Set(), initial=[], types=[], writes=[];
  let missing=false;
  for (const [i,field] of fields.entries()) {
    const matches=rows.filter(r=>r.text===field.label);
    if (!matches.length) { missing=true; continue; }
    if (matches.length!==1) return null;
    const row=matches[0];
    if (field.kind!=='choice' && field.kind!==row.kind) return null;
    if (row.kind==='radio') {
      if (groups.has(row.group)) return null;
      groups.add(row.group);
    }
    requested.push(row);
    initial.push(row.checked);
    types.push(row.kind);
    if (row.checked!==field.checked) writes.push(i);
  }
  if (missing) return undefined;
  if (exact) {
    const type=rows[0].kind;
    if (rows.some(r=>r.kind!==type || r.checked && !requested.includes(r) ||
          /^nothing$/i.test(r.text)) || type==='radio' &&
        (fields.length!==1 || rows.some(r=>r.group!==rows[0].group))) return null;
  }
  let at=0;
  const vectors=[rows.map(r=>r.checked)];
  for (const i of writes) {
    const row=requested[i];
    vectors.push(rows.map((peer,k)=>peer===row ? fields[i].checked :
      row.kind==='radio' && peer.kind==='radio' && peer.group===row.group ? false : vectors.at(-1)[k]));
  }
  const witness=(${editWitnessSource})([button.el,...rows.flatMap(r=>[r.el,r.label])]);
  const matches=step=>{
    if(!witness.intact())return false;
    const current=collect(), end=find(root);
    return end && end.el===button.el && end.kind===button.kind && same(end.box,button.box) &&
      end.el.form===owner && same(attributes(end.el),buttonKey) &&
      current && current.length===rows.length && current.every((r,k)=>{
        const old=rows[k];
        return r.el===old.el && r.label===old.label && r.kind===old.kind && r.text===old.text &&
          r.group===old.group && same(r.key,old.key) && same(r.target.box,old.target.box) &&
          r.checked===vectors[step][k];
      });
  };
  const action=i=>i===writes.length ? button : requested[writes[i]].target;
  return {
    scan(){
      if (!matches(at)) return null;
      const target=action(at);
      return {...target, proof:{...target.proof,form:{initial,types,at}}, field:at<writes.length};
    },
    proof(i){return {...action(i).proof,form:{initial,types,at:i}};},
    node(i){return action(i).el;},
    preserved(i){return requested[i].target;},
    close:witness.close,stopEdits(){witness.finish(button.el);},
    reason:witness.reason,
    toggle(el){return at<writes.length && el===action(at).el && witness.toggle(el) && matches(at+1);},
    confirm(){return matches(at+1);},
    advance(){at++;},
  };
}`;
