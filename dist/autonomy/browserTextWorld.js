import { editWitnessSource } from './browserEditWorld.js';
import { formSource } from './browserFormWorld.js';
import { transferSource } from './browserTransferWorld.js';
import { focusSource } from './browserFocus.js';
// The entire vector stays inside one isolated world. Bind the original
// nodes, label associations, form owner and the untouched values as well.
export const textSource = String.raw `(text,clean,hit,same,find,root,focus,transfer,formPlan,buttonLabel) => {
  const button=focus||formPlan?null:find(root);
  if (!focus && !formPlan && (!button || button.kind!=='button')) return null;
  const owner=button?.el.form;
  const typed=text?.fields?.some(f=>f.kind && f.kind!=='textbox');
  const forbidden=/pass(?:word|code)|secret|token|credential|credit|card|cvv|otp|(?:^|[^a-z])pin(?:[^a-z]|$)|account|payment|terminal|shell|command|addressbar|密码|口令|验证码|密钥|银行卡|账号|终端|命令|地址栏/i;
  const key=el=>[el.id,el.name,el.type,el.getAttribute('form'),el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),el.getAttribute('title'),el.getAttribute('autocomplete'),
    el.getAttribute('type'),el.getAttribute('tabindex'),el.getAttribute('dir'),el.getAttribute('min'),el.getAttribute('max'),el.getAttribute('step'),
    el.getAttribute('value'),el.getAttribute('maxlength'),el.getAttribute('minlength'),el.getAttribute('pattern'),el.required];
  const buttonKey=button && [...key(button.el),button.el.value];
  const forbiddenParent='button,a,summary,[contenteditable],[role=button],[role=link]';
  const caption=(label,el)=>{
    if (label.control!==el || label.closest(forbiddenParent) ||
        label.closest('[hidden],[inert],[aria-hidden=true],[aria-busy=true],[aria-disabled=true]') ||
        [...label.querySelectorAll('input,textarea,select,a,button,label,[role],[contenteditable]')].some(n=>n!==el)) return null;
    // Textarea default content is a child text node. It is data, never
    // part of the enclosing label. Treat it like the options of a select.
    const wrapped=(el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && label.contains(el);
    const s=clean(label.innerText);
    if (!wrapped && (!s || s!==clean(label.textContent) || s.length>128)) return null;
    let outside='';
    const it=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
    let found=false;
    for(let t=it.nextNode();t;t=it.nextNode()){
      if(wrapped && el.contains(t))continue;
      outside+=t.data;
      if(!t.data.trim()) continue;
      const parent=t.parentElement, range=new Range();
      if(!parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}))return null;
      range.selectNodeContents(t);
      const rects=range.getClientRects();
      if(!rects.length||rects.length>8)return null;
      for(const r of rects){
        const h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        if(!r.width||!r.height||r.left<0||r.top<0||r.bottom>innerHeight||r.right>innerWidth||
            !h||h===el||!parent.contains(h))return null;
      }
      found=true;
    }
    const name=wrapped?clean(outside):s;
    return found && name && name.length<=128?name:null;
  };
  if(formPlan)return (${formSource})(formPlan,root,clean,same,hit,find,caption,key,forbidden,buttonLabel);
  // A select binds the visible caption AND the submitted value, including
  // the identity, order and enabled state of each option. No ordinal fallback.
  const multi=text?.fields?.some(f=>f.kind==='multiselect');
  const optionsFor=el=>{
    if((el.multiple ? !multi : el.size>1 || el.selectedIndex<0) || el.options.length<1 || el.options.length>128 ||
       el.children.length!==el.options.length)return null;
    const options=[el.multiple,el.size], ids=new Set(), names=new Set();
    for(const o of el.options){
      const name=clean(o.label);
      if(o.parentElement!==el || o.children.length || o.hasAttribute('label') || o.hasAttribute('aria-label') ||
         o.hasAttribute('aria-labelledby') || o.hasAttribute('role') || o.hasAttribute('aria-disabled') ||
         o.hasAttribute('aria-hidden') || o.hidden || o.inert || !name || name.length>128 || o.value.length>128 ||
         ids.has(o.value) || names.has(name) || o.value && (o.disabled || getComputedStyle(o).opacity==='0' ||
           getComputedStyle(o).display==='none' ||
           getComputedStyle(o).visibility!=='visible'))return null;
      if(el.multiple){
        // No remapping to hidden submitted values. Keep each option's node,
        // caption and form value inseparable, even for non-target options.
        const canonical=name.normalize('NFKC').toLowerCase();
        const style=getComputedStyle(o);
        if(o.value!==name || o.textContent!==name || o.matches('[title],[aria-selected],[is]') ||
           ids.has(canonical) || style.textTransform!=='none' || style.fontSize==='0px')return null;
        ids.add(canonical);
      }else ids.add(o.value);
      names.add(name);
      options.push(o,name,o.value,o.disabled,o.defaultSelected);
    }
    return options;
  };
  // Probe native parsing and constraint validation on a detached control.
  // The real form has not been focused, edited, or sent any events here.
  const admissible=(el,f)=>{
    if(f.kind==='multiselect')return f.values.every(v=>[...el.options].some(o=>o.value===v));
    if(f.kind==='select')return [...el.options].some(o=>o.value===f.expected && clean(o.label)===f.option && !o.disabled);
    if(!f.kind || f.kind==='textbox')return true;
    const probe=document.createElement('input');
    for(const k of ['type','min','max','step','value'])if(el.hasAttribute(k))probe.setAttribute(k,el.getAttribute(k));
    probe.value=f.expected;
    return probe.type===f.kind && probe.value===f.expected && probe.validity.valid && Number.isFinite(probe.valueAsNumber);
  };
  const collect=(structural=false)=>{
    const nodes=root.querySelectorAll('input,textarea,select,[contenteditable],[role=textbox],[role=searchbox]');
    if(!nodes.length || nodes.length>32) return null;
    const rows=[];
    for(const el of nodes){
      const kind=el instanceof HTMLInputElement ?
        el.type==='text'?'textbox':typed && ['date','time','month','datetime-local','number'].includes(el.type)?el.type:null :
        el instanceof HTMLTextAreaElement?'textbox':typed && el instanceof HTMLSelectElement?(el.multiple?'multiselect':'select'):null;
      if (!kind || el.hasAttribute('is') || el.validity.badInput || el.validity.customError ||
          !focus && el.form!==owner || el.readOnly && !((transfer?.source==='textarea'||transfer?.program?.from==='textarea') && el instanceof HTMLTextAreaElement) || el.disabled || el.hasAttribute('role') || el.hasAttribute('list') ||
          el.hasAttribute('aria-labelledby') || el.hasAttribute('aria-describedby') || el.hasAttribute('aria-placeholder') ||
          el.hasAttribute('aria-readonly') || el.getAttribute('aria-invalid')==='true' ||
          el.hasAttribute('contenteditable') || el.closest(forbiddenParent) ||
          el.labels.length>1 || el.value.length>4096 || !['','off','on'].includes(el.autocomplete) ||
          getComputedStyle(el).webkitTextSecurity!=='none')return null;
      const label=el.labels[0], aria=el.getAttribute('aria-label');
      if(el.closest('label') && el.closest('label')!==label)return null;
      const name=label?caption(label,el):aria===null?'':clean(aria);
      const identity=[...key(el),getComputedStyle(el).direction];
      if(name===null || aria!==null && (!name||clean(aria)!==name) ||
          [...identity,name].some(v=>typeof v==='string' && forbidden.test(v.normalize('NFKC').replace(/\s+/gu,''))))return null;
      if(kind==='select'||kind==='multiselect'){
        const options=optionsFor(el);
        if(!options)return null;
        identity.push(...options);
      }
      const target=structural?true:hit(el,kind);
      if(!target)return null;
      // Compare sets in DOM order. The order itself is pinned by identity.
      // Native select.value exposes only the first selected option.
      const value=kind==='multiselect'?[...el.selectedOptions].map(o=>o.value):el.value;
      rows.push({el,kind,label,name,identity,target,owner:el.form,value});
    }
    return rows;
  };
  const rows=collect();
  if(!rows)return null;
  if(focus)return (${focusSource})(focus,rows,collect,same);
  const flow=transfer && (${transferSource})(transfer,root,rows,same,forbidden);
  if(transfer && !flow)return null;
  const fields=flow?flow.fields:text.fields;
  const domains=fields.map(f=>f.kind??'textbox');
  const initial=[], writes=[], requested=[], goals=[];
  const equal=(a,b)=>Array.isArray(a)?Array.isArray(b)&&same(a,b):a===b;
  for(const [i,f] of fields.entries()){
    const candidates=flow?[flow.targets[i]]:f.label?rows.filter(r=>r.name===f.label):rows;
    if(candidates.length!==1)return null;
    const row=candidates[0], el=row.el;
    // Only an explicit, single list selection can change the browser's
    // implicit first option. Explicit selection attributes and noninitial
    // choices are conflicts. Script history before binding is not observable.
    if(f.standalone && (row.kind!=='select'||rows.length!==1||el.labels.length || el.hasAttribute('aria-label') ||
       root.querySelectorAll('button,[role=button]').length!==1 ||
       [...el.options].some(o=>o.hasAttribute('value')||o.value!==o.label)))return null;
    const implicit=f.standalone &&
      el.selectedIndex===0 && !el.matches(':user-valid,:user-invalid') &&
      [...el.options].every(o=>!o.defaultSelected);
    if(row.kind!==domains[i] || !admissible(el,f) ||
        !f.label && (row.name||el.placeholder||el.title) || requested.includes(row) ||
        f.kind!=='multiselect' && (row.value!=='' && row.value!==f.expected && !implicit ||
        el.maxLength>=0&&el.maxLength<f.expected.length ||
        el.minLength>f.expected.length) || el.hasAttribute('pattern') || el.validity.customError)return null;
    const goal=f.kind==='multiselect'?[...el.options].filter(o=>f.values.includes(o.value)).map(o=>o.value):f.expected;
    if(f.kind==='multiselect' && (goal.length!==f.values.length ||
       !f.label && (rows.length!==1 || root.querySelectorAll('button,[role=button]').length!==1 ||
          el.labels.length || el.hasAttribute('aria-label') ||
          goal.length>1 && [...el.options].some(o=>o.value.includes(','))) ||
       row.value.length && !equal(row.value,goal)))return null;
    goals.push(goal);
    initial.push(equal(row.value,goal));
    if (!initial[i]) writes.push(i);
    requested.push(row);
  }
  if(rows.some(r=>!requested.includes(r) && (r.kind==='multiselect'||!r.el.validity.valid)))return null;
  const vectors=[rows.map(r=>r.value)];
  for(const i of writes) vectors.push(rows.map((r,k)=>r===requested[i]?goals[i]:vectors.at(-1)[k]));
  const witness=(${editWitnessSource})([button.el,...rows.flatMap(r=>r.label?[r.el,r.label]:[r.el])]);
  const {close,emit}=witness;
  // Chromium can shrink a previously empty native date editor as its
  // localized segments acquire values. Rebase only across the setter itself,
  // before dispatching any page events. No tolerance for unrelated movement.
  const nativeResize=(old,live,base,delta)=>{
    const a=old.box,b=live.box;
    if(a[0]!==b[0] || a[2]!==b[2] || !same(a.slice(4,9),b.slice(4,9)))return false;
    if(old.el===base.el)return a[1]===b[1] && b[3]-a[3]===delta;
    if(same(a,b))return true;
    const [x,y,w,h]=base.box;
    const below=a[1]>=y+h;
    const beside=(a[0]>=x+w || a[0]+a[2]<=x) && a[1]<y+h && a[1]+a[3]>y;
    // Rows below move by the full height change. A sibling on the
    // baseline moves by the ascent change alone (bounded by the total).
    const dy=b[1]-a[1];
    if(b[3]===a[3] && (below && dy===delta || beside && dy>=delta && dy<0))return true;
    // Equal-height flex items stretch to the same row height.
    return beside && a[1]===y && b[1]===y && a[3]===h && b[3]===h+delta;
  };
  const matches=(step,afterSetter=false)=>{
    if(!witness.intact() || flow && !flow.intact())return false;
    const now=collect(), end=find(root);
    if(!now || !end || now.length!==rows.length)return false;
    const index=afterSetter?rows.indexOf(requested[writes[step-1]]):-1;
    const base=rows[index]?.target;
    const delta=base && now[index].target.box[3]-base.box[3];
    const resize=delta<0 && delta>=-6 && ['date','datetime-local','month','time'].includes(base.kind);
    const fits=(old,live)=>resize?nativeResize(old,live,base,delta):same(live.box,old.box);
    const valid=!!(end.el===button.el && end.kind===button.kind && fits(button,end) &&
      end.el.form===owner && same([...key(end.el),end.el.value],buttonKey) &&
      now.every((r,k)=>{
        const old=rows[k];
        return r.el===old.el && r.label===old.label && r.name===old.name && same(r.identity,old.identity) &&
          fits(old.target,r.target) && equal(r.value,vectors[step][k]) &&
          (r.el.validity.valid || !r.value.length && !r.el.validity.customError && requested.includes(old) && step<writes.length);
      }));
    if(valid && resize){
      rows.forEach((r,k)=>{r.target=now[k].target;});
      Object.assign(button,end);
    }
    return valid;
  };
  flow?.watch();
  let at=0, changed=false;
  const action=i=>i===writes.length?button:requested[writes[i]].target;
  return {
    scan(){
      if(!matches(at))return null;
      const t=action(at);
      return {...t,proof:{...t.proof,form:{initial,at,domains}},field:at<writes.length};
    },
    close(){close();flow?.close();},
    stopEdits(){witness.finish(button.el);},
    reason:witness.reason,
    // A terminal handler can conceal the page or replace the form. Never
    // infer success if the selection disappeared during the actual click.
    committed(){
      if(!multi)return true;
      return witness.intact() && requested.every(({el,kind},i)=>kind!=='multiselect' ||
        el.isConnected && el.multiple && same([...el.selectedOptions].map(o=>o.value),goals[i]));
    },
    binding:flow?.binding, source:flow?.source,
    preserved(i){return requested[i].target;},
    node(i){return action(i).el;},
    proof(i){return {...action(i).proof,form:{initial,at:i,domains}};},
    write(el,stillBound){
      if(changed || at>=writes.length || action(at).el!==el || !stillBound())return false;
      const value=goals[writes[at]];
      const multiple=Array.isArray(value);
      el.focus({preventScroll:true});
      const focused=()=>document.activeElement===el && document.hasFocus();
      if(!focused() || !stillBound())return false;
      const init={bubbles:true,composed:true,inputType:multiple?'insertReplacementText':'insertText',data:multiple?null:value};
      if(!emit(el,new InputEvent('beforeinput',{...init,cancelable:true})) ||
          !focused() || !stillBound())return false;
      // Assign only through the original node's native setter. A browser-wide
      // insertText can follow a focus change made by a beforeinput listener.
      const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:
        el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
      if(multiple){
        // One field edit. Do not expose a partially populated set to input
        // listeners. A later failure must never cause a retry or rollback.
        const set=Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype,'selected').set;
        for(const o of el.options)if(value.includes(o.value))set.call(o,true);
      }else Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
      changed=true;
      if(!focused() || !matches(at+1,true))return false;
      if(!emit(el,domains[writes[at]]==='textbox'?new InputEvent('input',init):
        new Event('input',{bubbles:true,composed:true})))return false;
      if(!focused() || !matches(at+1))return false;
      if(!emit(el,new Event('change',{bubbles:true})))return false;
      return focused() && matches(at+1);
    },
    confirm(){return changed && document.hasFocus() && document.activeElement===action(at).el && matches(at+1);},
    advance(){changed=false;at++;}
  };
}`;
