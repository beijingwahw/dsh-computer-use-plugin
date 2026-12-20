import { validPanelAction, panelTransitionSource, unsafePanelText, safePanelPrompt } from './browserPanelAction.js';
import { dialogWorld, validDialog } from './browserDialog.js';
import { validSpan } from './textSpan.js';
import { highlightWorld } from './browserHighlightWorld.js';
import { prepareHighlight } from './browserHighlightDriver.js';
import { validReorder } from './browserReorder.js';
import { reorderWorld } from './browserReorderWorld.js';
import { validPlacement } from './browserPlacement.js';
import { preparePlacement } from './browserPlacementDriver.js';
import { placementWorld } from './browserPlacementWorld.js';
import { prepareReorder } from './browserReorderDriver.js';
import { validCalendar } from './browserCalendar.js';
import { calendarWorld } from './browserCalendarWorld.js';
import { validNumeric } from './browserNumeric.js';
import { numericWorld } from './browserNumericWorld.js';
import { feedbackNodeBatch, sameFeedbackHandlers, sameFeedbackNode, sameFeedbackNodes, sameFeedbackWindow } from './browserFeedbackProbe.js';
import { validSuggestion } from './browserSuggestion.js';
import { suggestionWorld } from './browserSuggestionWorld.js';
import { prepareSuggestion } from './browserSuggestionDriver.js';
import { prepareNumeric } from './browserNumericDriver.js';
import { validTree } from './browserTree.js';
import { treeWorld } from './browserTreeWorld.js';
import { prepareTree } from './browserTreeDriver.js';
import { validScroll } from './browserScroll.js';
import { scrollWorld } from './browserScrollWorld.js';
import { prepareScroll } from './browserScrollDriver.js';
import { validMenu } from './browserMenu.js';
import { radialWorld } from './browserRadialWorld.js';
import { menuWorld } from './browserMenuWorld.js';
import { prepareMenu } from './browserMenuDriver.js';
import { prepareCalendar } from './browserCalendarDriver.js';
import { validRange } from './browserRange.js';
import { rangeWorld } from './browserRangeWorld.js';
import { prepareRange } from './browserRangeDriver.js';
import { figureLabel, validFigure } from './browserFigure.js';
import { figureWorld } from './browserFigureWorld.js';
import { terminalContactSource } from './browserTap.js';
import { pinPressPath } from './browserPressPath.js';
import { gridProbes } from './browserGrid.js';
import { figurePoint, prepareFigure } from './browserFigureDriver.js';
import { prepareSpatial } from './browserSpatialDriver.js';
import { validSpatial } from './browserSpatial.js';
import { spatialSource } from './browserSpatialWorld.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { preparePages } from './browserPagesDriver.js';
import { pageSource } from './browserPagesWorld.js';
import { validPages, pageLabel } from './browserPages.js';
import { prepareViews } from './browserViewportDriver.js';
import { bindRecord } from './browserRecord.js';
import { rowBinding } from './browserLayout.js';
import { formProgress, validForm } from './browserForm.js';
import { choiceProgress, validChoices } from './browserChoices.js';
import { dispatchBoundMouse, mouseSource } from './browserMouse.js';
import { buttonPoint, buttonPointSource, matchesAccessibleButton } from './browserReach.js';
import { validFocus } from './browserFocus.js';
import { fieldRoles, isField, matchesListSelection } from './browserFields.js';
import { countWitness } from './browserCountPixels.js';
import { bindTransfer, validTransfer } from './browserTransfer.js';
import { textSource } from './browserTextWorld.js';
import { validBrowserText, textProgress } from './browserText.js';
import { choiceSource } from './browserChoiceWorld.js';
import { movedButtons, sequenceDependencies, sequenceSource, validSequence } from './browserSequence.js';
import { panelSource } from './browserPanels.js';
import { randomUUID } from 'node:crypto';
import { assertContactOwner, contactReads, nativeContact } from './browserContactDeadline.js';
// A binding is a capability of this particular prepared action only. It
// cannot be reconstructed from a point, public receipt, or replayed plan.
const bindings = new WeakMap();
const panelScopes = new WeakMap();
const panelKey = (p, label) => JSON.stringify([p.kind, p.name, p.button, label]);
export function panelStep(action, p, label = '') {
    const scope = panelScopes.get(action);
    if (!scope)
        return undefined;
    return p && validPanelAction(p, label) && scope.key === panelKey(p, label) && scope.live() ? scope.index : null;
}
const dialogScopes = new WeakMap();
const dialogKey = (d, label) => JSON.stringify([d.close, d.title, label]);
export function dialogContext(action, query, label = '') {
    const scope = dialogScopes.get(action);
    if (!scope)
        return undefined;
    return query && validDialog(query, label) && scope.key === dialogKey(query, label) && scope.live() ? scope.risk : null;
}
const singular = new WeakMap();
export function soleTarget(action) {
    const record = singular.get(action);
    return !record ? undefined : record.live() ? record.name : null;
}
const pageScopes = new WeakMap();
export function pageBinding(action, query) {
    const bound = pageScopes.get(action);
    return bound && query && bound.active() && bound.signature === JSON.stringify(query) ? { name: bound.name } : undefined;
}
// One private capability for this isolated world, including panel switches
// and viewport changes. An identical instruction in a different tab cannot
// supply a continuation. Proof objects contain no credentials or field values.
const formScopes = new WeakMap();
const isForm = (q) => !!(q.formPlan || q.text || q.choices || q.transfer || q.verifySaved);
const formKey = (q) => JSON.stringify([q.formPlan, q.role, q.label, q.expectedStatus, q.verifySaved,
    q.text, q.choices, q.route, q.transfer]);
export function formScopeMatches(action, q, first = action) {
    const scope = formScopes.get(action);
    if (scope !== formScopes.get(first))
        return false;
    return scope ? isForm(q) && scope.active() && scope.signature === formKey(q) : !isForm(q);
}
const transferActions = new WeakSet();
export const isTransferAction = (action) => transferActions.has(action);
const bindingKey = (q) => JSON.stringify([q.transfer, q.role, q.label, q.expectedStatus]);
export function boundTransfer(action, query) {
    if (!query.transfer)
        return undefined;
    const item = bindings.get(action);
    return item?.key === bindingKey(query) ? item.binding : undefined;
}
// This runs in a dedicated isolated world in the top-level document. Neither
// the chosen node nor the href nor the DOM is returned as text to the model.
// Recompute uniqueness, geometry and hit testing at dispatch and event receipt.
const bind = String.raw `({role,label,url,suggestion,numeric,tree,regionScroll,menu,panel,dialog,route,expectedStatus,choices,text,focus,sequence,layered,reflow,reachCheck,nativeInput,transfer,formPlan,pages,sole,spatial,figure,range,calendar,reorder,placement,highlight,touch,terminalTouch}) => {
  if(transfer || formPlan || pages)text={};
  const clean = s => s.replace(/\s+/gu,' ').trim();
  const same = (a,b) => a.length === b.length && a.every((v,i) => v === b[i]);
  const interactive = 'button,a[href],input,select,textarea,label,summary,[role="button"],[role="link"],[contenteditable]';
  const identify = el => {
    const tag = el.localName, aria = el.getAttribute('role');
    if (!(el instanceof HTMLElement) || (aria !== null && aria !== role)) return null;
    if (tag === 'button') return (role === 'button' || pages) && (!el.form || (choices || text) && el.type==='button') && !el.hasAttribute('popovertarget') &&
      (!(choices || nativeInput || text) || !el.hasAttribute('commandfor')) &&
      (!(nativeInput || text) || !['form','formaction','formtarget'].some(a=>el.hasAttribute(a))) ? 'button' : null;
    if (tag === 'a' && el.hasAttribute('href')) {
      if (role !== 'link' || el.hasAttribute('download') || el.hasAttribute('ping') ||
          el.hasAttribute('target') && el.target !== '_self' || document.querySelector('base[target]')) return null;
      const href = new URL(el.href);
      return /^(https?:)$/.test(href.protocol) && !href.username && !href.password &&
        href.origin === location.origin ? 'anchor' : null;
    }
    if (!['span','div','a','strong','em','b','i','u'].includes(tag)) return null;
    const s = getComputedStyle(el);
    if (s.cursor !== 'pointer') return null;
    if (role === 'link' && (aria === 'link' || s.textDecorationLine.split(' ').includes('underline'))) return 'listener-link';
    return role === 'button' && aria === 'button' ? 'listener-button' : null;
  };
  const valid = () => self===top && location.href===url && document.visibilityState==='visible' && document.hasFocus() &&
    document.body && (dialog || !document.querySelector('dialog[open],[aria-modal="true"]') &&
      ![...document.querySelectorAll('[role~="dialog" i],[role~="alertdialog" i],[aria-modal="true" i]')].some(el=>el.getClientRects().length)) &&
    document.getElementsByTagName('*').length<=20000;
  const choosePoint = ${buttonPointSource};
  const hit = (el,kind) => {
    if (el.closest('[hidden],[inert],[disabled],[aria-hidden="true"],[aria-disabled="true"],[aria-busy="true"]') ||
        el.matches(':disabled') || el.isContentEditable ||
        !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true})) return null;
    const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
    const style=getComputedStyle(el);
    if (r.width < 5 || r.height < 5 || r.x<0 || r.y<0 || r.right>innerWidth || r.bottom>innerHeight ||
        el.getClientRects().length !== 1 || style.pointerEvents==='none' ||
        style.cursor==='not-allowed' || style.cursor==='wait' || style.fontSize==='0px') return null;
    let region;
    if (choices && ['checkbox','radio','button'].includes(kind) ||
        reachCheck && (panel || kind==='button' || text || focus || range || calendar || reorder)) {
      region=choosePoint(el,r,sequence,clean,layered);
      if (!region) return null;
    } else for (const [dx,dy] of [[0,0],[2,0],[-2,0],[0,-2],[0,2]]) {
      const h=document.elementFromPoint(x+dx,y+dy);
      if (!h || !el.contains(h)) return null;
    }
    const box=[r.x,r.y,r.width,r.height,innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio];
    const proof={kind,x:r.x/innerWidth,y:r.y/innerHeight,w:r.width/innerWidth,h:r.height/innerHeight};
    if (region) {
      proof.point=region.point;
      if(scrollX || scrollY)proof.pageOffset=[scrollX,scrollY];
      box.push(region.point.x,region.point.y,region.point.peer,...(region.point.peers??[]));
    }
    const identity=route?.within || sequence || reachCheck ? [el.id,el.getAttribute('type'),el.getAttribute('name'),
      el.getAttribute('value'),el.getAttribute('commandfor'),el.getAttribute('form')] : [];
    return {el,kind,box,proof,identity,peer:region?.peer,covers:region?.covers,href:el.href || ''};
  };
  if (!valid()) return null;
  const contactFactory=terminalTouch?(${terminalContactSource}):null;
  if(highlight)return (${highlightWorld})(highlight,label,valid,clean,same,hit,identify,contactFactory);
  if(placement)return (${placementWorld})(placement,label,valid,clean,same,hit,identify,contactFactory);
  if(reorder)return (${reorderWorld})(reorder,label,valid,clean,same,hit,identify,contactFactory);
  if(suggestion)return (${suggestionWorld})(suggestion,label,valid,clean,same,hit,touch);
  if(numeric)return (${numericWorld})(numeric,label,valid,clean,same,hit,touch);
  if(tree)return (${treeWorld})(valid,clean,same,hit);
  if(regionScroll)return (${scrollWorld})(regionScroll,label,valid,clean,same,hit);
  if(menu?.radial)return (${radialWorld})(menu,valid,clean,same,hit);
  if(menu)return (${menuWorld})(menu,valid,clean,same,hit);
  if(calendar)return (${calendarWorld})(calendar,label,valid,clean,same,hit);
  if(range)return (${rangeWorld})(range,label,valid,clean,same,hit,choosePoint);
  if(figure)return (${figureWorld})(figure.op,valid,touch);
  // Only an explicit singular request can use the sole native button.
  // Pin its actual caption before the first offer and re-evaluate uniqueness.
  const single=()=>{
    if(document.querySelector('iframe,object,embed,form,base,[contenteditable]'))return null;
    const controls=document.querySelectorAll(interactive.replace('label,','label[for],')+',a,[tabindex],[onclick],[role=menuitem]');
    const b=controls[0];
    if(controls.length!==1 || !(b instanceof HTMLButtonElement) || b.childNodes.length!==1 ||
       b.firstChild.nodeType!==3 || b.matches('[aria-label],[title],[commandfor],[is],[onclick],[formaction]') ||
       b.form || identify(b)!=='button' || getComputedStyle(b).textTransform!=='none' ||
       clean(b.textContent)!==clean(b.innerText) ||
       ['::before','::after'].some(k=>!['none','normal','""'].includes(getComputedStyle(b,k).content)))return null;
    return clean(b.innerText);
  };
  if(sole && !(label=single()))return null;
  const panels=route ? (${panelSource})(route,clean,hit) : null;
  // Undefined means absent. A matching but unsafe or ambiguous target
  // returns null and vetoes exploration of a different panel.
  const find = (root, wanted=label) => {
    const it = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const candidates = new Set();
    let bytes=0, count=0;
    for (let t=it.nextNode(); t; t=it.nextNode()) {
      if (++count > 40000 || (bytes += t.length) > 1000000) return null;
      if (!t.data.trim() || !wanted.includes(clean(t.data))) continue;
      let el=t.parentElement;
      for (let d=0; el && el !== root && d<8; d++,el=el.parentElement) {
        if (candidates.has(el)) continue;
        if (candidates.size >= 512) return null;
        candidates.add(el);
      }
    }
    let chosen;
    for (const el of candidates) {
      if (!(el instanceof HTMLElement) || clean(el.innerText) !== wanted) continue;
      const kind=identify(el);
      if (!kind || !el.getClientRects().length) continue;
      if (el.parentElement?.closest(interactive)) {
        // Text descendants inherit the cursor of a real link. Only its
        // enclosing actionable element may compete for the exact name.
        if (kind.startsWith('listener-') && !el.hasAttribute('role')) continue;
        return null;
      }
      if (chosen || el.querySelector(interactive) || el.hasAttribute('aria-labelledby') ||
          el.hasAttribute('aria-label') && clean(el.getAttribute('aria-label')) !== wanted) return null;
      chosen=hit(el,kind);
      if (!chosen) return null;
    }
    return chosen;
  };
  const transition=panel && (${panelTransitionSource})(panel,
    (${panelSource})({kind:panel.kind,within:panel.name},clean,hit),clean,hit,find);
  const modal=dialog && (${dialogWorld})(dialog,label,clean,hit);
  if(pages)return (${pageSource})(pages,valid,clean,same,hit,root=>find(root,pages.button),(${textSource}),choosePoint);
  // Resolve a form only inside the live panel, never in an inactive sibling.
  // After a complete binding even an identical replacement is a conflict.
  let form, scope;
  const resolve=root=>{
    if (!choices && !text && !focus) return find(root);
    if (scope && root!==scope) return null;
    if (!form) {
      form=text || focus ? (${textSource})(text,clean,hit,same,find,root,focus,transfer,formPlan,label) : (${choiceSource})(choices,clean,hit,same,find,root);
      if (!form) return form;
      scope=root;
    }
    return form.scan();
  };
  const status = () => {
    const matches=[...document.querySelectorAll('[role="status"]')].filter(el=>
      el instanceof HTMLElement && !el.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]') &&
      el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true,contentVisibilityAuto:true}) &&
      clean(el.innerText)===expectedStatus);
    if (!matches.length) return undefined;
    if (choices && panels && (!scope?.contains(matches[0]) || !panels.owns(scope))) return null;
    return matches.length===1 && hit(matches[0],'status') ? matches[0] : null;
  };
  const scan=(sample=false)=>{
    if (!valid() || sole && single()!==label) return null;
    const chosen=transition ? transition.scan() : modal ? modal.find() : program ? program.scan(sample) : panels ? panels.choose(resolve) : resolve(document.body);
    if (expectedStatus && (program || text || chosen && !chosen.proof.navigation) && status()!==undefined) return null;
    return chosen;
  };
  const sameNode=(a,b)=>a && b && a.el===b.el && a.kind===b.kind && a.href===b.href &&
    a.panel===b.panel && a.index===b.index && a.peer===b.peer && same(a.covers??[],b.covers??[]) && same(a.identity,b.identity);
  const sameTarget=(a,b)=>sameNode(a,b) && same(a.box,b.box);
  const program=sequence ? (${sequenceSource})(sequence,find,sameTarget,layered,reflow) : null;
  // Absence may mean a pending render. A visible conflict or identity
  // change must never be retried as absence.
  const watch=()=>{
    let first,since,finished=false,late=false;
    return {
      close(){form?.close();},
      sample(){
        if (finished) return null;
        const live=scan(true);
        if(program && reflow){
          if(live===undefined)return 'pending';
          if(live==='settling')return live;
          finished=true;
          return live ? prepare(live) : null;
        }
        if (live===undefined && !first) { late=true; return 'pending'; }
        if (!live || first && (!sameNode(live,first) || !same(live.box.slice(2),first.box.slice(2)))) {
          finished=true;
          return null;
        }
        // Before offering a decision only, re-measure a translation of
        // the same target. A size, viewport, scroll or identity drift vetoes it.
        if (!first || !same(live.box,first.box)) {
          if (first) late=true;
          first=live;
          since=performance.now();
        }
        if (!first.proof.navigation && performance.now()-since<(late?250:100)) return 'settling';
        finished=true;
        return prepare(first);
      }
    };
  };
  const prepare=(original=scan())=>{
    if (!original) return original;
    let spent=false, observed=false, confirmed=false, prior, since;
    const current=()=>!!sameTarget(scan(),original) &&
      (!program || program.remaining(original.proof.sequenceIndex)===0);
    const surface=spatial && (${spatialSource})(spatial.op,original.el,current);
    if(spatial&&!surface)return null;
    const contact=contactFactory&&surface&&contactFactory(original.el,original.proof.point,
      ()=>current()&&surface.verified(),()=>{observed=true;return null});
    const mouse=contact?contact.dispatch:nativeInput && !original.field && (${mouseSource})(original.el,original.proof.point,
      ()=>current()&&(!surface||surface.verified()),()=>{
      observed=true;
      modal?.delivered();
      transition?.delivered();
      return program ? program.record(original.proof.sequenceIndex) : null;
    });
    return {
      panelDepth(){return transition.path().length},
      panelParent(i){return transition.path()[i]},
      panelActive(){return transition.active()},
      panelPrompt(){return transition.risk()},
      panelHeader:transition?.h,panelBody:transition?.panel,
      panelEvidence:transition?{modern:transition.modern,name:transition.name}:undefined,
      node:original.el, proof:original.proof, dialogRoot:modal?.root, dialogEvidence:modal?.evidence, singleName:sole?label:undefined,
      surface,
      contact,pathSize(){return surface.pathSize();},
      pathNode(i){return surface.pathNode(i);},
      close(){transition?.stop();modal?.stop();form?.close();surface?.close();contact?.dispatch('cancel');},
      binding(){return form.binding();},
      headers(){return form.headers();},
      header(i){return form.header(i);},
      headerText(i){return form.headerText(i);},
      layout(){return form.layout();},
      recordLabels(){return form.recordLabels();},
      preserved(i){return form.preserved(i);},
      submitText(){return form.submitText();},
      review(){
        if(!formPlan || !form.review() || spent || !current())return false;
        spent=true;
        return true;
      },
      source(i){return form.source(i);},
      operand(i){return form.source(i).firstChild;},
      plannedNode(i){if(surface)return surface.target;return program ? program.node(i) : form.node(i);},
      plannedProof(i){return program ? program.proof(i) : form.proof(i);},
      current(){return !spent && !!sameTarget(scan(),original);},
      remaining(){return program.remaining(original.proof.sequenceIndex);},
      mouse(phase){
        if (!mouse) return false;
        if (phase==='arm') {
          if (spent || text && !current()) return false;
          if (text) form.stopEdits();
          spent=true;
        }
        const result=mouse(phase);
        return phase==='finish' && form?.committed && !form.committed() ? false : result;
      },
      focus(until) {
        if (!focus || spent || Date.now()>=until || !current()) return 'refused';
        spent=true;
        observed=form.activate();
        return observed?'observed':'uncertain';
      },
      edit(until) {
        if (!text || !original.field || spent || Date.now()>=until || !current()) return 'refused';
        spent=true;
        observed=form.write(original.el,()=>Date.now()<until && current());
        return observed?'observed':form.reason();
      },
      commit(until) {
        if (formPlan?.finish==='review' || focus || nativeInput || text && original.field || spent || Date.now() >= until) return 'refused';
        spent=true;
        const live=scan();
        if (!sameTarget(live,original) || program && program.remaining(original.proof.sequenceIndex)!==0 ||
            Date.now() >= until) return 'refused';
        if (choices && original.field){
          observed=form.toggle(live.el);
          return observed?'observed':form.reason();
        }
        if (text || choices && !original.proof.navigation) form.stopEdits();
        let elapsed;
        const record=e => {
          if (e.target!==live.el || observed) return;
          observed=true;
          if (program) elapsed=program.record(original.proof.sequenceIndex);
        };
        window.addEventListener('click',record,true);
        try { HTMLElement.prototype.click.call(live.el); }
        finally { window.removeEventListener('click',record,true); }
        if (!observed || form?.committed && !form.committed()) return 'uncertain';
        return program ? {event:'observed',elapsed} : 'observed';
      },
      confirm() {
        if (!observed || confirmed || !valid()) return false;
        if (focus) {
          const result=form.confirm();
          if(!result || prior && prior!==result)return 'conflict';
          if(!prior){prior=result;since=performance.now();}
          if(performance.now()-since<100)return false;
          form.close();
          confirmed=true;
          return result;
        }
        if(dialog?.close){
          const closed=modal.closed();
          if(closed!==true)return closed;
          if(!prior){prior=true;since=performance.now();}
          if(performance.now()-since<180)return false;
          confirmed=true;
          return true;
        }
        if(transition && original.proof.navigation){
          const state=transition.confirm();
          if(state==='conflict')return state;
          if(!state || state!==prior){prior=state;since=performance.now();return false}
          if(performance.now()-since<160)return false;
          confirmed=transition.accept(state);
          return confirmed||'conflict';
        }
        const moving=!!original.proof.navigation;
        const state=moving ? panels.confirm(original.index) : null;
        if (original.field && (!form.confirm() || expectedStatus && status()!==undefined)) return 'conflict';
        const signature=original.field ? original.el : moving ? state?.signature : expectedStatus && status();
        if (program && signature===null) return 'conflict';
        if (!signature || signature!==prior) {
          prior=signature;
          since=performance.now();
          return false;
        }
        if (performance.now()-since<100) return false;
        if (moving) panels.accept(state);
        if (original.field) form.advance();
        confirmed=true;
        return true;
      },
      next(){
        if (program) return observed && program.advance(original.proof.sequenceIndex) ? watch() : null;
        if (!confirmed || !(original.proof.navigation || original.field)) return null;
        confirmed=false;
        if(transition)return panel.button?watch():null;
        return original.proof.navigation && route.within ? watch() : prepare();
      }
    };
  };
  if(formPlan?.scroll)return scan()?form.travel(valid):null;
  return route?.within ? watch() : prepare();
}`;
function data(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        throw new Error('Missing browser evidence');
    return v;
}
function result(v) {
    const raw = data(v);
    if (raw.exceptionDetails !== undefined)
        throw new Error('Browser observation failed');
    return data(raw.result);
}
function handle(v) {
    const id = data(v).objectId;
    if (typeof id !== 'string' || !id || id.length > 512)
        throw new Error('No unique visible browser target');
    return id;
}
function summary(value, plan, previous, index, reachCount, text, focus, formPlan, layered = false, panel) {
    const { kind, x, y, w, h, navigation, form, sequenceIndex, point } = data(value);
    const { custom, pageOffset } = data(value);
    if (pageOffset !== undefined && (reachCount === undefined || !Array.isArray(pageOffset) || pageOffset.length !== 2 ||
        !pageOffset.every(n => Number.isFinite(n) && Math.abs(n) < 1e7)))
        throw new Error('Invalid page offset');
    if (custom !== undefined && (custom !== true || !formPlan?.tableTitle || kind !== 'button'))
        throw new Error('Invalid submit type');
    const edit = plan && (kind === 'radio' || kind === 'checkbox') || text && isField(kind) || focus && kind === 'textbox' || formPlan && (kind === 'review' || kind === 'radio' || kind === 'checkbox' || kind === 'textbox');
    if (formPlan && (!form || !point || navigation !== undefined))
        throw new Error('Missing form proof');
    if (focus && (!edit || form !== undefined || !point || navigation !== undefined))
        throw new Error('Invalid focus proof');
    const panelHeader = !!panel && kind === (panel.kind === 'tabs' ? 'tab' : 'section');
    if (reachCount !== undefined ? !panelHeader && (kind !== 'button' && !edit) || !point || !text && !formPlan && !plan && form || !panelHeader && navigation : point !== undefined) {
        throw new Error('Unexpected browser point');
    }
    if (sequenceIndex !== index || index !== undefined && (kind !== 'button' || form || navigation)) {
        throw new Error('Invalid button step');
    }
    if (!plan && !text && !formPlan && (form !== undefined || kind === 'checkbox' || kind === 'radio') ||
        form !== undefined && navigation !== undefined || plan && previous && navigation !== undefined)
        throw new Error('Unexpected form evidence');
    if ((!edit && kind !== 'anchor' && kind !== 'button' && kind !== 'listener-link' && kind !== 'listener-button' && kind !== 'tab' && kind !== 'section' && kind !== 'checkbox' && kind !== 'radio') ||
        typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number' ||
        ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x + w > 1.000001 || y + h > 1.000001)
        throw new Error('Invalid browser target evidence');
    if (text && (navigation !== undefined || !form || !point || !edit && kind !== 'button')) {
        throw new Error('Missing browser text proof');
    }
    if (kind === 'tab' || kind === 'section') {
        const { name, index, count } = data(navigation);
        if (!literal(name) || typeof index !== 'number' || typeof count !== 'number' ||
            !Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count || count > 8) {
            throw new Error('Invalid navigation evidence');
        }
        return Object.freeze({ kind, x, y, w, h,
            ...(panelHeader ? { point: buttonPoint(point, { x, y, w, h }), ...(pageOffset ? { pageOffset: Object.freeze(pageOffset) } : {}) } : {}),
            navigation: Object.freeze({ name, index, count }) });
    }
    if (navigation !== undefined)
        throw new Error('Unexpected navigation evidence');
    return Object.freeze({ kind, x, y, w, h,
        ...(reachCount !== undefined ? { point: buttonPoint(point, { x, y, w, h }, index, reachCount, layered) } : {}),
        ...(pageOffset ? { pageOffset: Object.freeze([pageOffset[0], pageOffset[1]]) } : {}),
        ...(custom ? { custom: true } : {}),
        ...(index !== undefined ? { sequenceIndex: index } : {}), ...(formPlan ?
            { form: formProgress(formPlan, form, kind, previous) } : text ? { form: textProgress(text, form, kind, previous) } :
            plan ? { form: choiceProgress(plan, form, kind, previous) } : {}) });
}
function literal(v) {
    return typeof v === 'string' && !!v && v.length <= 128 && v.replace(/\s+/gu, ' ').trim() === v &&
        !/[\p{Cc}\p{Cf}]/u.test(v);
}
/** The endpoint and exact top-level URL come only from the trusted host. */
export async function prepareBrowserClick(query, pageUrl, request, timeoutMs, isClosed, calibration, refinement = false, choiceTouch = false, gestureSubmitTouch = false, pointSearch = false, numericTouch = false, suggestionTouch = false) {
    if (!pageUrl || pageUrl.length > 4096 || !query || !['button', 'link', 'textbox'].includes(query.role) ||
        query.panel !== undefined && (!validPanelAction(query.panel, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'panel', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.dialog !== undefined && (!validDialog(query.dialog, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'dialog', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.highlight !== undefined && (!validSpan(query.highlight, query.label) || ['line', 'following', 'titleWord', 'titlePart', 'fragment'].includes(query.highlight.kind) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'highlight', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.placement !== undefined && (!validPlacement(query.placement, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'placement', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.reorder !== undefined && (!validReorder(query.reorder, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'reorder', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.suggestion !== undefined && (!validSuggestion(query.suggestion, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'suggestion', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.numeric !== undefined && (!validNumeric(query.numeric, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'numeric', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.tree !== undefined && (!validTree(query.tree, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'tree', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.regionScroll !== undefined && (!validScroll(query.regionScroll, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'regionScroll', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.menu !== undefined && (!validMenu(query.menu, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'menu', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.calendar !== undefined && (!validCalendar(query.calendar) || query.role !== 'button' ||
            !/^(?:Submit|Apply|Done|提交|应用|完成)$/u.test(query.label) ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'calendar', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.range !== undefined && (!validRange(query.range) || query.role !== 'button' ||
            !/^(?:Submit|Apply|Done|提交|应用|完成)$/u.test(query.label) ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'range', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.figure !== undefined && (!validFigure(query.figure) || query.label !== figureLabel || query.role !== 'button' ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'figure', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.spatial !== undefined && (!validSpatial(query.spatial) || query.role !== 'button' ||
            !/^(?:Submit|Apply|Check|Done|提交|应用|核对|完成|确认)$/u.test(query.label) ||
            query.reachCheck !== true || query.nativeInput !== true ||
            Object.keys(query).some(k => !['role', 'label', 'spatial', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.sole !== undefined && (query.sole !== true || query.label !== 'Sole button' || query.role !== 'button' ||
            query.reachCheck !== true || Object.keys(query).some(k => !['sole', 'role', 'label', 'reachCheck', 'nativeInput'].includes(k))) ||
        query.pages !== undefined && (!validPages(query.pages) || query.role !== 'link' || query.label !== pageLabel ||
            query.reachCheck !== true || Object.keys(query).some(k => !['role', 'label', 'pages', 'reachCheck'].includes(k))) ||
        query.formPlan !== undefined && (!validForm(query.formPlan, query.label) || query.role !== 'button' ||
            query.reachCheck !== true || query.route !== undefined || query.focus !== undefined || query.text !== undefined ||
            query.sequence !== undefined || query.choices !== undefined || query.transfer !== undefined ||
            query.formPlan.finish === 'review' && (query.nativeInput || query.expectedStatus !== undefined)) ||
        query.transfer !== undefined && (!validTransfer(query.transfer) || query.role !== 'button' ||
            query.reachCheck !== true || query.route !== undefined || query.focus !== undefined || query.text !== undefined ||
            query.sequence !== undefined || query.choices !== undefined) ||
        (query.role === 'textbox') !== (query.focus !== undefined) ||
        query.focus !== undefined && (!validFocus(query.focus, query.label) || query.nativeInput || query.reachCheck !== true ||
            query.text !== undefined || query.expectedStatus !== undefined || query.sequence !== undefined || query.choices !== undefined || query.route !== undefined) ||
        query.reflow !== undefined && (query.reflow !== true || !query.sequence ||
            query.nativeInput !== true || query.reachCheck !== true) ||
        query.layered !== undefined && (query.layered !== true || !query.sequence ||
            query.nativeInput !== true || query.reachCheck !== true) ||
        query.reachCheck !== undefined && (typeof query.reachCheck !== 'boolean' ||
            query.reachCheck && (query.role !== 'button' && !query.focus && !query.pages || query.route !== undefined || query.choices !== undefined)) ||
        !literal(query.label) || query.expectedStatus !== undefined && !literal(query.expectedStatus) ||
        query.sequence !== undefined && (query.role !== 'button' || query.route !== undefined ||
            query.choices !== undefined || !validSequence(query.sequence, query.label)) ||
        query.verifySaved !== undefined && (query.verifySaved !== true && query.verifySaved !== 'commit' || !query.text ||
            Object.keys(query).some(k => !['role', 'label', 'text', 'verifySaved', 'expectedStatus', 'nativeInput', 'reachCheck'].includes(k))) ||
        query.text !== undefined && (query.role !== 'button' || query.reachCheck !== true || query.route !== undefined ||
            query.sequence !== undefined || query.choices !== undefined || !validBrowserText(query.text)) ||
        query.nativeInput !== undefined && (typeof query.nativeInput !== 'boolean' ||
            query.nativeInput && query.reachCheck !== true) ||
        query.choices !== undefined && (query.role !== 'button' || query.route !== undefined && !query.route?.within || !validChoices(query.choices)) ||
        query.route !== undefined && (!query.route || !['tabs', 'sections'].includes(query.route.kind) ||
            query.route.within !== undefined && !literal(query.route.within))) {
        throw new Error('Invalid browser target request');
    }
    // Do not let a caller alter the requested operation while CDP reads are pending.
    query = structuredClone(query);
    const reachCheck = query.reachCheck === true;
    const nativeInput = query.nativeInput === true;
    let targetLabel = query.label;
    const formPlan = query.formPlan;
    const focus = query.focus && structuredClone(query.focus);
    const transfer = query.transfer && structuredClone(query.transfer);
    let bound;
    let text = query.text && structuredClone(query.text);
    const choices = query.choices && structuredClone(query.choices);
    const sequence = query.sequence?.map(({ label, reveal, delay }) => ({ label, reveal, delay }));
    const reachCount = reachCheck ? sequence?.length ?? 0 : undefined;
    const url = new URL(pageUrl);
    if (!['https:', 'http:', 'file:'].includes(url.protocol) || url.username || url.password ||
        (url.protocol === 'file:' && url.host))
        throw new Error('Invalid host page binding');
    const objectGroup = 'dsh-' + randomUUID();
    const until = Date.now() + Math.min(30000, Math.max(timeoutMs, 1000) * (choices || sequence || text || transfer || formPlan || query.pages || query.highlight || query.placement || query.reorder || query.suggestion || query.numeric || query.tree || query.regionScroll || query.menu || query.calendar || query.range || query.spatial || query.figure?.op === 'order' || query.figure?.op === 'cards' || query.figure?.op === 'mark' ? 15 : 5));
    let released = false;
    const scope = isForm(query) ? { signature: formKey(query), active: () => !released && !isClosed() && Date.now() < until } : undefined;
    const assertLive = (observe = false) => {
        if (!observe)
            assertContactOwner(request);
        if (isClosed() || released || Date.now() >= until)
            throw new Error('Browser binding expired');
    };
    const read = async (method, params) => {
        // The outer loop still needs its final frame after an uncertain press.
        // Never grant input or renderer execution from this observation path.
        const observe = method === 'Page.getFrameTree' || method === 'Page.captureScreenshot';
        assertLive(observe);
        const out = await request(method, params);
        assertLive(observe);
        return data(out);
    };
    const actions = [];
    const key = bindingKey(query);
    let formRef;
    const release = async () => {
        if (released)
            return;
        released = true;
        for (const action of actions)
            bindings.delete(action);
        actions.length = 0;
        bound = undefined;
        if (formRef) {
            try {
                await request('Runtime.callFunctionOn', { objectId: formRef, functionDeclaration: 'function(){this.close()}',
                    returnByValue: true, userGesture: false, silent: true });
            }
            catch { /* The passive listener also has its own expiry. */ }
        }
        try {
            await request('Runtime.releaseObjectGroup', { objectGroup });
        }
        catch { /* socket closure drops handles */ }
    };
    const frame = async () => {
        const root = data(data((await read('Page.getFrameTree')).frameTree).frame);
        if (!root.id || typeof root.id !== 'string' || !root.loaderId || typeof root.loaderId !== 'string' ||
            String(root.url) + (root.urlFragment ?? '') !== url.href)
            throw new Error('Browser document changed');
        return { id: root.id, loader: root.loaderId };
    };
    try {
        const initial = await frame();
        const checkPage = async () => {
            const now = await frame();
            if (now.id !== initial.id || now.loader !== initial.loader)
                throw new Error('Browser document changed');
        };
        const world = await read('Page.createIsolatedWorld', { frameId: initial.id });
        if (!Number.isSafeInteger(world.executionContextId) || world.executionContextId <= 0)
            throw new Error('No isolated browser world');
        const touch = query.suggestion ? suggestionTouch === true :
            query.numeric ? numericTouch === true : choiceTouch === true && query.figure?.op === 'mark';
        const terminalTouch = gestureSubmitTouch === true && nativeInput === true && (!!query.spatial || !!query.highlight && query.label !== 'Text selection' ||
            query.reorder?.kind === 'sort' && query.reorder.submit !== 'none' ||
            !!query.placement && query.placement.submit !== 'none');
        const args = JSON.stringify({ touch, terminalTouch, role: query.role, label: targetLabel, suggestion: query.suggestion, numeric: query.numeric, tree: query.tree, regionScroll: query.regionScroll, menu: query.menu, panel: query.panel, dialog: query.dialog, highlight: query.highlight, reorder: query.reorder, placement: query.placement, calendar: query.calendar, range: query.range, figure: query.figure, spatial: query.spatial, sole: query.sole, url: url.href, choices, text, focus, sequence, reachCheck, transfer, formPlan, pages: query.pages,
            route: query.route && { kind: query.route.kind, within: query.route.within }, expectedStatus: query.expectedStatus, nativeInput, layered: query.layered, reflow: query.reflow });
        const initialRef = handle(result(await read('Runtime.evaluate', {
            // An initialization scroll may still be queued after the page reports
            // readiness. Drain two rendering opportunities BEFORE sampling or arming.
            // A stopped renderer reaches the normal transport deadline without input.
            expression: query.regionScroll ?
                '(async()=>{await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));return (' +
                    bind + ')(' + args + ')})()' : '(' + bind + ')(' + args + ')',
            ...(query.regionScroll ? { awaitPromise: true } : {}), objectGroup, contextId: world.executionContextId,
            returnByValue: false, userGesture: false, silent: true,
        })));
        if (query.suggestion || query.numeric || query.tree || query.regionScroll || query.menu || query.panel || query.dialog || text || choices || focus || transfer || formPlan || query.pages || query.spatial || query.figure || query.range || query.calendar || query.highlight || query.placement || query.reorder)
            formRef = initialRef;
        const call = async (id, fn, byValue, params = []) => result(await read('Runtime.callFunctionOn', {
            objectId: id, functionDeclaration: fn, arguments: params, returnByValue: byValue, objectGroup,
            userGesture: false, silent: true,
        }));
        // The header and the input receiver can differ (for example a labelled
        // tab with a presentational anchor). Bind both and verify the expanded
        // panel independently of the click receipt.
        let owner;
        if (query.panel) {
            const describe = async (fn) => {
                const objectId = handle(await call(initialRef, fn, false));
                const id = data((await read('DOM.describeNode', { objectId, depth: 0 })).node).backendNodeId;
                if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
                    throw Error('Invalid panel owner');
                return id;
            };
            const id = await describe('function(){return this.panelHeader}');
            const panelId = await describe('function(){return this.panelBody}');
            const { modern, name } = data((await call(initialRef, 'function(){return this.panelEvidence}', true)).value);
            if (typeof modern !== 'boolean' || typeof name !== 'string' || id === panelId || modern && query.panel.kind !== 'sections' ||
                query.panel.name !== undefined && name !== query.panel.name || unsafePanelText(name) ||
                query.panel.button !== undefined && unsafePanelText(query.panel.button))
                throw Error('Invalid panel scope');
            owner = { id, panelId, modern, name };
        }
        const checkPanel = async (active) => {
            if (!owner)
                throw Error('Missing panel owner');
            const { id, panelId, modern, name } = owner;
            const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
            if (!matchesAccessibleButton(ax.nodes, id, name, modern ? 'button' : 'tab') || !Array.isArray(ax.nodes))
                throw Error('Panel header changed');
            const attrs = ax.nodes[0].properties.filter((p) => p.name === (modern ? 'expanded' : 'selected'));
            if (attrs.length !== 1 || attrs[0].value?.value !== active)
                throw Error('Panel state changed');
            if (active) {
                const body = await read('Accessibility.getPartialAXTree', { backendNodeId: panelId, fetchRelatives: false });
                if (!matchesAccessibleButton(body.nodes, panelId, name, modern ? 'region' : 'tabpanel'))
                    throw Error('Panel not exposed');
            }
        };
        let dialogProof;
        if (query.dialog) {
            const el = handle(await call(initialRef, 'function(){return this.dialogRoot}', false));
            const id = data((await read('DOM.describeNode', { objectId: el, depth: 0 })).node).backendNodeId;
            const e = data((await call(initialRef, 'function(){return this.dialogEvidence}', true)).value);
            if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
                typeof e.title !== 'string' || e.title.length > 512 || query.dialog.title !== undefined && query.dialog.title !== e.title ||
                typeof e.risk !== 'string' || !e.risk || e.risk.length > 4096 || typeof e.name !== 'string' ||
                (query.dialog.close ? !/^(?:Close|关闭|[x×])$/iu.test(e.name) : e.name !== query.label) ||
                e.role !== 'dialog' && e.role !== 'alertdialog')
                throw Error('Invalid dialog evidence');
            dialogProof = { id, title: e.title, risk: e.risk, role: e.role };
            targetLabel = e.name;
        }
        if (query.sole) {
            const name = (await call(initialRef, 'function(){return this.singleName}', true)).value;
            if (typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} !._()-]{0,63}$/u.test(name) ||
                name.trim() !== name || classifyClickRisk(name) !== 'benign')
                throw new Error('Ineligible single button');
            targetLabel = name;
        }
        // Receive only the requested relation or computation operands. In
        // word mode this includes the selected source text for verification.
        const record = formPlan?.record ? bindRecord(formPlan.fields.map(f => f.label), (await call(initialRef, 'function(){return this.recordLabels()}', true)).value) : undefined;
        const layout = formPlan?.rows ? rowBinding(formPlan.rows, formPlan.fields.map(f => f.label), targetLabel, (await call(initialRef, 'function(){return this.layout()}', true)).value) : undefined;
        if (formPlan?.rows && !formPlan.tableTitle && (!layout || layout.titled))
            throw new Error('Missing direct row binding');
        const sourcePoints = [];
        // CDP paint hit tests take document coordinates. Mouse dispatch,
        // elementFromPoint and receipts stay in the viewport coordinate frame.
        const paintAt = (proof, x, y) => ({
            x: Math.round(x + (proof.pageOffset?.[0] ?? 0)), y: Math.round(y + (proof.pageOffset?.[1] ?? 0)),
        });
        let visualCount;
        const verifySources = async (proof, include) => {
            for (const [index, { x, y, id, heading, control, areaValue, caption }] of sourcePoints.entries()) {
                if (include && !include.has(index))
                    continue;
                if (areaValue !== undefined) {
                    const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
                    const n = Array.isArray(ax.nodes) && ax.nodes.length === 1 && ax.nodes[0];
                    if (!n || n.backendDOMNodeId !== id || n.ignored !== false || n.role?.value !== 'textbox' ||
                        n.name?.value !== '' || n.value?.value !== areaValue)
                        throw new Error('Source field changed');
                }
                if (control !== undefined) {
                    const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
                    if (!matchesAccessibleButton(ax.nodes, id, control, 'textbox'))
                        throw new Error('Preserved field changed');
                }
                if (caption) {
                    const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: caption.id, fetchRelatives: false });
                    if (!Array.isArray(ax.nodes) || ax.nodes.length !== 1 || ax.nodes[0]?.backendDOMNodeId !== caption.id ||
                        ax.nodes[0].ignored !== false || ax.nodes[0].role?.value !== 'StaticText' ||
                        typeof ax.nodes[0].name?.value !== 'string' ||
                        ax.nodes[0].name.value.replace(/\s+/gu, ' ').trim() !== caption.value)
                        throw new Error('Field caption changed');
                }
                if (heading) {
                    const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
                    if (!matchesAccessibleButton(ax.nodes, id, heading, 'rowheader'))
                        throw new Error('Row heading changed');
                }
                const hit = await read('DOM.getNodeForLocation', { ...paintAt(proof, x, y), ignorePointerEventsNone: true, includeUserAgentShadowDOM: false });
                if (hit.backendNodeId !== id || hit.frameId !== initial.id)
                    throw new Error('Source obscured');
            }
            if (visualCount)
                await visualCount.verify(read);
        };
        if (formPlan) {
            const points = (await call(initialRef, 'function(){return this.headers()}', true)).value;
            if (!Array.isArray(points) || points.length > 32 || record && points.length !== record.headers.length ||
                (formPlan.tableTitle || layout) && points.length !== formPlan.fields.length + (layout && !layout.titled ? 0 : 1))
                throw new Error('Missing form captions');
            for (const [i, p] of points.entries()) {
                if (!Array.isArray(p) || p.length !== 2 || !p.every(n => Number.isSafeInteger(n) && n >= 0 && n < (formPlan.scroll ? 1100001 : 100000)))
                    throw new Error('Invalid heading point');
                const el = handle(await call(initialRef, 'function(i){return this.header(i)}', false, [{ value: i }]));
                const id = data((await read('DOM.describeNode', { objectId: el, depth: 0 })).node).backendNodeId;
                if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || sourcePoints.some(p => p.id === id))
                    throw new Error('Invalid heading identity');
                if (layout || record) {
                    const text = handle(await call(initialRef, 'function(i){return this.headerText(i)}', false, [{ value: i }]));
                    const leaf = data((await read('DOM.describeNode', { objectId: text, depth: 0 })).node).backendNodeId;
                    if (!Number.isSafeInteger(leaf) || leaf <= 0 || leaf === id ||
                        sourcePoints.some(p => p.caption?.id === leaf))
                        throw new Error('Invalid caption node');
                    sourcePoints.push({ x: p[0], y: p[1], id, caption: { id: leaf, value: record?.headers[i] ?? layout?.labels[i] ?? formPlan.tableTitle } });
                }
                else
                    sourcePoints.push({ x: p[0], y: p[1], id, heading: formPlan.tableTitle ? formPlan.fields[i]?.label : undefined });
            }
        }
        if (transfer) {
            const raw = data((await call(initialRef, 'function(){return this.binding()}', true)).value);
            bound = bindTransfer(transfer, raw.values, raw.operands);
            text = bound.text;
            const points = raw.points;
            if (transfer.source === 'derived' && transfer.program.from === 'shapes') {
                visualCount = countWitness(transfer.program.shape, bound.operands, raw.visual, points);
            }
            else if (raw.visual !== undefined)
                throw Error('Unexpected visual evidence');
            const captions = visualCount ? visualCount.captions : transfer.source === 'derived' && bound.operands ?
                (transfer.program.from === 'column' ? [transfer.program.column, ...bound.operands] : bound.operands) : undefined;
            const count = captions?.length ?? (transfer.source === 'textarea' ? 1 : 2 * new Set(bound.keys).size);
            // Up to eight additional visible left-hand labels can be pinned.
            if (!Array.isArray(points) || points.length < count || points.length > count + (captions ? 0 : 8))
                throw new Error('Invalid source points');
            for (const [i, point] of points.entries()) {
                if (!Array.isArray(point) || point.length !== 2 || !point.every(n => Number.isSafeInteger(n) && n >= 0 && n < 100000))
                    throw new Error('Invalid source point');
                const el = handle(await call(initialRef, 'function(i){return this.source(i)}', false, [{ value: i }]));
                const id = data((await read('DOM.describeNode', { objectId: el, depth: 0 })).node).backendNodeId;
                if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
                    sourcePoints.some(p => p.id === id))
                    throw new Error('Missing or repeated source identity');
                const value = captions?.[i];
                if (value !== undefined && transfer.source === 'derived') {
                    if (transfer.program.from === 'textarea') {
                        sourcePoints.push({ x: point[0], y: point[1], id, areaValue: value });
                    }
                    else {
                        const child = handle(await call(initialRef, 'function(i){return this.operand(i)}', false, [{ value: i }]));
                        const leaf = data((await read('DOM.describeNode', { objectId: child, depth: 0 })).node).backendNodeId;
                        if (typeof leaf !== 'number' || !Number.isSafeInteger(leaf) || leaf <= 0 || leaf === id ||
                            sourcePoints.some(p => p.caption?.id === leaf))
                            throw new Error('Invalid operand');
                        sourcePoints.push({ x: point[0], y: point[1], id, caption: { id: leaf, value } });
                    }
                }
                else
                    sourcePoints.push({ x: point[0], y: point[1], id });
            }
        }
        // A named panel may render the button before its fields or the reverse.
        // Keep the original isolated-world binding during bounded read-only waits.
        const observe = async (id, stop) => {
            let waiting = false;
            while (Date.now() < stop) {
                await checkPage();
                const value = await call(id, 'function(){return this.sample()}', false);
                if (Date.now() >= stop)
                    return { missing: false };
                if (value.objectId)
                    return { ref: handle(value), missing: false };
                if (value.value !== 'pending' && value.value !== 'settling')
                    return { missing: false };
                waiting = value.value === 'pending';
                await new Promise(resolve => setTimeout(resolve, Math.min(55, Math.max(0, stop - Date.now()))));
            }
            return { missing: waiting };
        };
        const boardHandles = query.placement || query.figure?.op === 'mark' ? new Map() : undefined;
        const identify = async (ref, at, ancestor = false) => {
            const element = handle(at === undefined ? await call(ref, 'function(){return this.node}', false)
                : await call(ref, ancestor === 'contact' ? 'function(i){return this.contact.node(i)}' : ancestor ? 'function(i){return this.pathNode(i)}' : 'function(i){return this.plannedNode(i)}', false, [{ value: at }]));
            const id = data((await read('DOM.describeNode', { objectId: element, depth: 0 })).node).backendNodeId;
            if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
                throw Error('Missing browser node identity');
            return { id, element, objectId: handle((await read('DOM.resolveNode', { backendNodeId: id, objectGroup })).object) };
        };
        const identity = (ref, at, ancestor = false) => {
            if (!boardHandles || ref !== initialRef || at === undefined)
                return identify(ref, at, ancestor);
            assertLive();
            const slot = ancestor ? -1 - at : at;
            const pinned = boardHandles.get(slot) ?? identify(ref, at, ancestor);
            boardHandles.set(slot, pinned);
            return pinned;
        };
        // A feedback or menu pin is local to the original ref and its object group.
        // Binding a pin resolves both worlds. Native suggestions can inspect the
        // original main-world object while a fresh reference check is pending.
        // A stale handle, changed window or failed read discards both results.
        const feedback = !!(query.suggestion || query.numeric);
        const pinnedReads = feedback || !!query.menu;
        const parallelSuggestions = !!query.suggestion && nativeContact(request);
        const checkSlots = feedback && nativeContact(request) ? feedbackNodeBatch(async (args) => (await call(initialRef, sameFeedbackNodes, true, args)).value) : undefined;
        const listener = async (ref, kind, at, prior) => {
            const globalObserver = (query.suggestion || query.numeric || query.tree || query.regionScroll) && at === -1;
            const windowObject = async () => handle(result(await read('Runtime.evaluate', {
                expression: 'this', throwOnSideEffect: true, objectGroup, returnByValue: false, userGesture: false, silent: true
            })));
            const refresh = async () => {
                if (globalObserver)
                    return { id: -1, objectId: await windowObject() };
                if (!pinnedReads || !prior?.element || ref !== initialRef || at === undefined)
                    return identity(ref, at);
                const matches = checkSlots ? await checkSlots(at, prior.element) :
                    (await call(ref, sameFeedbackNode, true, [{ value: at }, { objectId: prior.element }])).value;
                if (matches !== true)
                    throw Error('Feedback target changed');
                return prior;
            };
            const inspect = (objectId) => read('DOMDebugger.getEventListeners', {
                objectId, depth: query.dialog || query.panel || refinement && !!query.spatial || query.menu && at === 0 ? -1 : 1, pierce: false,
            });
            let node, evidence;
            if (pinnedReads && prior && ref === initialRef && at !== undefined && (globalObserver || prior.element) && (query.menu || parallelSuggestions || contactReads())) {
                const [fresh, observed] = await Promise.allSettled([refresh(), inspect(prior.objectId)]);
                if (fresh.status !== 'fulfilled' || observed.status !== 'fulfilled')
                    throw Error('Bound listener evidence unavailable');
                node = fresh.value;
                evidence = observed.value;
            }
            else {
                node = await refresh();
                evidence = await inspect(node.objectId);
            }
            const { id } = node;
            const list = evidence.listeners;
            if (!Array.isArray(list) || list.length > 64)
                throw new Error('Missing browser listener evidence');
            if (refinement && query.spatial && list.some(l => l?.backendNodeId !== id &&
                /^(mouse|pointer|touch|drag|click|dblclick|auxclick|focus|blur|gotpointercapture|lostpointercapture)/.test(l?.type)))
                throw Error('Ambiguous drawing child');
            if ((query.dialog || query.panel || query.menu && at === 0) && list.some(l => l?.backendNodeId !== id &&
                ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].includes(l?.type)))
                throw Error('Nested mouse handler on bound control');
            if (query.numeric && !globalObserver && list.some(l => /^(submit|reset|invalid|formdata)$/.test(l?.type)))
                throw Error('Competing numeric form handler');
            const scrollEvent = /^(wheel|mouse|pointer|touch|drag|click|dblclick|auxclick|contextmenu|key|focus|blur|input|change|beforeinput)/;
            if ((query.numeric || query.tree || query.regionScroll) && list.some(l => !l || typeof l.type !== 'string' || (!globalObserver && l.backendNodeId !== id) ||
                (scrollEvent.test(l.type) || !globalObserver && l.type.startsWith('scroll')) &&
                    (l.once !== false || typeof l.passive !== 'boolean' || (globalObserver ?
                        l.useCapture !== true || ['wheel', 'mousewheel'].includes(l.type) && !l.passive :
                        (l.type !== 'click' && !(query.tree && ['mouseover', 'mouseout'].includes(l.type))) || l.useCapture !== false))))
                throw Error('Competing browser handler');
            if (query.menu?.radial && list.some(l => !l || typeof l.type !== 'string' ||
                /^(mouse|pointer|touch|drag|click|dblclick|auxclick|contextmenu|gotpointercapture|lostpointercapture|focus|blur)/.test(l.type) &&
                    (!['click', 'mouseup', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave'].includes(l.type) ||
                        l.backendNodeId !== id || l.once !== false || l.useCapture !== false)))
                throw Error('Unexpected radial control handler');
            if (touch && list.some(l => !l || typeof l.type !== 'string' || /^(touch|pointer|gotpointercapture|lostpointercapture|contextmenu|auxclick|dblclick|drag)/.test(l.type) &&
                !((query.numeric || query.suggestion) && globalObserver && l.useCapture === true && l.passive === true)))
                throw Error('Competing touch handler');
            if (query.placement && list.some(l => !l || typeof l.type !== 'string' || l.backendNodeId !== id ||
                /^(mouse|pointer|touch|drag|click|dblclick|auxclick|contextmenu|focus|blur|drop|selectstart|gotpointercapture|lostpointercapture)/.test(l.type) &&
                    (!['mousedown', 'click', 'touchstart'].includes(l.type) || l.once !== false || l.useCapture !== false)))
                throw Error('Unbound placement handler');
            // Legacy autocomplete installs a temporary outside press listener when
            // its popup opens. Pin that listener separately from persistent handlers.
            if (query.suggestion && list.some(l => !l || typeof l.type !== 'string' || !globalObserver && l.backendNodeId !== id ||
                (scrollEvent.test(l.type) || ['submit', 'reset', 'formdata'].includes(l.type)) &&
                    (l.once !== false || typeof l.passive !== 'boolean' || l.useCapture !== !!globalObserver ||
                        ['submit', 'reset', 'formdata'].includes(l.type))))
                throw Error('Competing suggestion handler');
            const clicks = list.filter(l => query.suggestion ?
                scrollEvent.test(l.type) && (at === -3 ? l.type === 'mousedown' : at === -4 ? l.type === 'mousemove' :
                    at !== -2 || !['mousemove', 'mousedown'].includes(l.type)) :
                globalObserver ? scrollEvent.test(l.type) : l?.backendNodeId === id && (l.type === 'click' ||
                    query.placement && l.type === 'touchstart' ||
                    (nativeInput || scope) && ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].includes(l.type) ||
                    query.tree && ['mouseover', 'mouseout'].includes(l.type) ||
                    (query.menu || query.figure?.op === 'grid' || query.figure?.op === 'order' || query.figure?.op === 'cards' || query.figure?.op === 'mark' || refinement && !!query.spatial) && ['mouseover', 'mouseenter', 'pointerover', 'pointerenter', 'mousemove', 'pointermove',
                        'mouseout', 'mouseleave', 'pointerout', 'pointerleave', 'focus', 'blur'].includes(l.type) ||
                    query.highlight && ['mousemove', 'pointermove', 'selectstart', 'dragstart', 'drag', 'drop', 'dblclick', 'contextmenu'].includes(l.type) ||
                    (query.range || query.calendar) && ['keydown', 'keyup', 'focus', 'blur', 'input', 'change'].includes(l.type) ||
                    (text || focus || formPlan || query.pages) && ['beforeinput', 'input', 'change', 'focus', 'blur'].includes(l.type) ||
                    choices && (l.type === 'input' || l.type === 'change')));
            if (owner) {
                // Inspect only the actual propagation path, never a sibling.
                // A tablist can manage focus on down. Pin its listener like a
                // direct one, but veto all ancestor clicks and release handlers.
                const depth = (await call(ref, 'function(){return this.panelDepth()}', true)).value;
                if (typeof depth !== 'number' || !Number.isSafeInteger(depth) || depth < 1 || depth > 8)
                    throw Error('Missing panel event path');
                for (let i = 0; i < depth; i++) {
                    const el = handle(await call(ref, 'function(i){return this.panelParent(i)}', false, [{ value: i }]));
                    const parent = data((await read('DOM.describeNode', { objectId: el, depth: 0 })).node).backendNodeId;
                    if (typeof parent !== 'number' || !Number.isSafeInteger(parent) || parent <= 0 || parent === id ||
                        kind === 'button' && i === depth - 1 && parent !== owner.panelId ||
                        id !== owner.id && kind !== 'button' && i === 0 && parent !== owner.id)
                        throw Error('Panel path mismatch');
                    const objectId = handle((await read('DOM.resolveNode', { backendNodeId: parent, objectGroup })).object);
                    const ancestors = (await read('DOMDebugger.getEventListeners', { objectId, depth: 1, pierce: false })).listeners;
                    if (!Array.isArray(ancestors) || ancestors.length > 64)
                        throw Error('Missing panel handler evidence');
                    for (const l of ancestors) {
                        if (!['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].includes(l?.type))
                            continue;
                        if (kind !== 'tab' || i !== depth - 1 || l.type !== 'mousedown' || l.backendNodeId !== parent)
                            throw Error('Ambiguous panel ancestor');
                        clicks.push({ ...l, type: 'ancestor-' + parent + '-mousedown' });
                    }
                }
            }
            if (clicks.length > (globalObserver ? 32 : 8) || (kind.startsWith('listener-') && clicks.filter(l => l.type === 'click').length !== 1)) {
                throw new Error('Missing or ambiguous direct click listener');
            }
            return { id, node, handlers: clicks.map(l => ({
                    type: l.type, id: handle(l.handler), capture: l.useCapture, passive: l.passive, once: l.once,
                })) };
        };
        // Independent browser reads guard against a mismatched accessible name
        // or a layer that intercepts paint but not ordinary DOM pointer events.
        let customText;
        const verifyPoint = async (ref, proof, id, at, viewSlot, preservedSlot) => {
            if (!proof.point || typeof id !== 'number')
                throw new Error('Missing bound point');
            if (owner)
                await checkPanel(!proof.navigation);
            if (dialogProof) {
                const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: dialogProof.id, fetchRelatives: false });
                if (!matchesAccessibleButton(ax.nodes, dialogProof.id, dialogProof.title, dialogProof.role))
                    throw Error('Accessible dialog changed');
            }
            const { x, y } = proof.point;
            const edit = isField(proof.kind);
            const fieldIndex = edit && text && preservedSlot === undefined ? proof.form.writes[proof.form.at] : undefined;
            const slot = formPlan && proof.kind !== 'button' ? formPlan.fields[preservedSlot ?? viewSlot ?? (proof.kind === 'review' ?
                formPlan.fields.length - 1 : proof.form.writes[proof.form.at])] : undefined;
            const slotIndex = slot ? formPlan.fields.indexOf(slot) : -1;
            const choice = choices && proof.kind !== 'button' && (proof.form || preservedSlot !== undefined) ?
                choices.fields[preservedSlot ?? proof.form.writes[proof.form.at]] : undefined;
            const label = preservedSlot !== undefined && text ? (bound?.accessible[preservedSlot] ?? text.fields[preservedSlot].label) : choice ? choice.label : slot ? (record ? record.accessible[slotIndex] : layout ? layout.associated[slotIndex] ? layout.labels[slotIndex] : '' : formPlan?.tableTitle ? '' : slot.label) : focus ? focus.name ?? '' : fieldIndex !== undefined ?
                bound?.accessible[fieldIndex] ?? text.fields[fieldIndex].label :
                at === undefined || text || formPlan || choices ? layout?.button ?? targetLabel : sequence[at].label;
            const probes = [[0, 0, false], [0, 0, true], [-3, -3, true], [3, -3, true], [-3, 3, true], [3, 3, true]];
            const accessibility = () => read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
            const hitAt = ([dx, dy, ignore]) => read('DOM.getNodeForLocation', {
                ...paintAt(proof, x + dx, y + dy), ignorePointerEventsNone: ignore, includeUserAgentShadowDOM: false,
            });
            // The native transport correlates replies by CDP id. Batch only independent
            // observations. Drain every outstanding read before proceeding to input.
            const batch = nativeInput || viewSlot !== undefined ? await Promise.allSettled([accessibility(), ...probes.map(hitAt)]) : null;
            const checkedRead = (i) => {
                const item = batch[i];
                if (item.status === 'rejected')
                    throw item.reason;
                return item.value;
            };
            const ax = batch ? checkedRead(0) : await accessibility();
            if (owner && proof.navigation) {
                if (proof.navigation.name !== owner.name ||
                    !matchesAccessibleButton(ax.nodes, id, owner.name, id === owner.id ? (owner.modern ? 'button' : 'tab') : 'link'))
                    throw Error('Unverified panel click target');
            }
            else if (proof.custom) {
                // Read the one pinned text child. Fetching AX relatives can
                // bring unrelated neighboring contents back into the driver.
                if (!formPlan?.tableTitle || !Array.isArray(ax.nodes) || !matchesAccessibleButton(ax.nodes, id, '', 'generic'))
                    throw new Error('Invalid custom submit');
                const parent = ax.nodes[0];
                const handleId = handle(await call(ref, 'function(){return this.submitText()}', false));
                const childId = data((await read('DOM.describeNode', { objectId: handleId, depth: 0 })).node).backendNodeId;
                if (typeof childId !== 'number' || !Number.isSafeInteger(childId) || childId <= 0 ||
                    customText !== undefined && customText !== childId)
                    throw new Error('Invalid custom submit child');
                const child = await read('Accessibility.getPartialAXTree', { backendNodeId: childId, fetchRelatives: false });
                if (!Array.isArray(child.nodes) || child.nodes.length !== 1 ||
                    child.nodes[0]?.backendDOMNodeId !== childId || child.nodes[0].parentId !== parent.nodeId ||
                    child.nodes[0].ignored !== false || child.nodes[0].role?.value !== 'StaticText' ||
                    child.nodes[0].name?.value !== label)
                    throw new Error('Custom submit caption changed');
                customText = childId;
            }
            else if (!matchesAccessibleButton(ax.nodes, id, label, slot?.kind ?? (proof.kind === 'checkbox' || proof.kind === 'radio' ? proof.kind : isField(proof.kind) ? fieldRoles[proof.kind] : 'button')))
                throw new Error('Accessible button changed');
            const checked = new Set([id]);
            for (const [i, probe] of probes.entries()) {
                const found = batch ? checkedRead(i + 1) : await hitAt(probe);
                const hit = found.backendNodeId;
                if (found.frameId !== initial.id || typeof hit !== 'number' || !Number.isSafeInteger(hit) || hit <= 0) {
                    throw new Error('Missing browser hit evidence');
                }
                if (checked.has(hit))
                    continue;
                const child = handle((await read('DOM.resolveNode', {
                    backendNodeId: hit, objectGroup, executionContextId: world.executionContextId,
                })).object);
                const inside = await call(ref, preservedSlot !== undefined ? 'function(el,i){return this.preserved(i).el.contains(el)}' :
                    'function(el,i){return (i===null?this.node:this.plannedNode(i)).contains(el)}', true, [{ objectId: child }, { value: preservedSlot ?? at ?? null }]);
                if (inside.value !== true)
                    throw new Error('Browser hit outside button');
                checked.add(hit);
            }
        };
        const compareHandlers = async (ref, kind, direct, at) => {
            const next = await listener(ref, kind, at, direct.node);
            if (next.id !== direct.id || next.handlers.length !== direct.handlers.length)
                return false;
            const pairs = [];
            for (const [i, prior] of direct.handlers.entries()) {
                const live = next.handlers[i];
                if (live.type !== prior.type || live.capture !== prior.capture || live.passive !== prior.passive || live.once !== prior.once)
                    return false;
                if (pinnedReads)
                    pairs.push({ objectId: prior.id }, { objectId: live.id });
                else if ((await call(prior.id, 'function(f){return this===f}', true, [{ objectId: live.id }])).value !== true)
                    return false;
            }
            if (feedback && at === -1 && (parallelSuggestions || contactReads())) {
                return async () => (await call(next.node.objectId, sameFeedbackWindow, true, [{ objectId: direct.node.objectId }, ...pairs])).value === true;
            }
            if (!pairs.length)
                return true;
            return async () => (await call(next.node.objectId, sameFeedbackHandlers, true, pairs)).value === true;
        };
        const handlersMatch = async (...args) => {
            const match = await compareHandlers(...args);
            return typeof match === 'function' ? match() : match;
        };
        const capture = async () => {
            await checkPage();
            const shot = (await read('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: false })).data;
            if (typeof shot !== 'string' || shot.length < 16 || shot.length > 1000000)
                throw new Error('Browser frame unavailable');
            await checkPage();
            return Buffer.from(shot, 'base64');
        };
        const contactNodes = new Map();
        const pinSurfacePath = async (ref, board = false, terminal = false) => pinPressPath({
            depth: async () => (await call(ref, terminal ? 'function(){return this.contact.depth()}' : 'function(){return this.pathSize()}', true)).value,
            node: i => {
                if (!terminal)
                    return identity(ref, i, true);
                // The isolated contact observer pins the original chain. Re-read
                // parent links and actual listeners each time, never a cached verdict.
                if (ref !== initialRef)
                    throw Error('Unexpected terminal document');
                const node = contactNodes.get(i) ?? identify(ref, i, 'contact');
                contactNodes.set(i, node);
                return node;
            },
            async window() {
                // A constant expression obtains a handle only. No property
                // lookup, supplied text or function call in the page world.
                const obj = result(await read('Runtime.evaluate', { expression: 'this', throwOnSideEffect: true,
                    objectGroup, returnByValue: false, userGesture: false, silent: true }));
                if (obj.className !== 'Window')
                    throw Error('Unavailable window');
                return handle(obj);
            },
            listeners: async (objectId) => (await read('DOMDebugger.getEventListeners', { objectId, depth: 1, pierce: false })).listeners,
            same: async (a, b) => (await call(a, 'function(f){return this===f}', true, [{ objectId: b }])).value === true,
        }, board ? Number((await call(ref, 'function(){return this.groupSize()}', true)).value) : !terminal && query.placement ? 1 : 2, terminal || touch || !!query.placement, terminal ? undefined : query.placement?.kind, terminal ? (query.reorder || query.placement?.kind === 'inside' ? 'widget' :
            query.spatial && ['move', 'place', 'ring', 'horizontal', 'vertical'].includes(query.spatial.op) ? 'drawing' : 'plain') : undefined);
        const contactGuard = terminalTouch ? await pinSurfacePath(initialRef, false, true) : undefined;
        const contactId = contactGuard ? (await contactNodes.get(0))?.id : undefined;
        // A pointer-events:none layer can hide a button from the user while the
        // DOM still reports it as the hit. Check the compositor independently.
        const contact = contactGuard ? async (id) => {
            if (id !== contactId || !await contactGuard())
                return false;
            const point = (await call(initialRef, 'function(){return this.contact.point()}', true)).value;
            if (!point || ![point.x, point.y].every(Number.isSafeInteger))
                return false;
            const checks = await Promise.all([[-6, -6], [-6, 6], [6, -6], [6, 6], [0, 0]].map(async ([dx, dy]) => {
                const hit = await read('DOM.getNodeForLocation', { x: point.x + dx, y: point.y + dy,
                    ignorePointerEventsNone: true, includeUserAgentShadowDOM: false });
                return hit.frameId === initial.id && hit.backendNodeId === id;
            }));
            return checks.every(Boolean);
        } : undefined;
        if (query.suggestion || query.numeric || query.tree || query.regionScroll || query.menu || query.calendar || query.reorder || query.placement || query.highlight) {
            const port = {
                capture, release, request, checkPage, live: () => !released && !isClosed() && Date.now() < until,
                stage: async (name, ...args) => (await call(initialRef, 'function(name,...args){return this[name](...args)}', true, [{ value: name }, ...args.map(value => ({ value }))])).value,
                async pin(i) {
                    const pinned = await listener(initialRef, 'button', i);
                    return { id: pinned.id, events: pinned.handlers.map(h => h.type),
                        verify: (slot = i) => handlersMatch(initialRef, 'button', pinned, slot),
                        probe: (slot = i) => compareHandlers(initialRef, 'button', pinned, slot) };
                },
                async paint(x, y, id, ignore) {
                    const hit = await read('DOM.getNodeForLocation', { x, y, ignorePointerEventsNone: ignore, includeUserAgentShadowDOM: false });
                    return hit.backendNodeId === id && hit.frameId === initial.id;
                },
                ax: async (id) => (await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false })).nodes
            };
            if (query.placement)
                return await preparePlacement(query.placement, targetLabel, {
                    ...port, contact, path: () => pinSurfacePath(initialRef),
                    async boardHit(p, allowed) {
                        const hit = await read('DOM.getNodeForLocation', { x: p.x, y: p.y, ignorePointerEventsNone: true, includeUserAgentShadowDOM: false });
                        return hit.frameId === initial.id && typeof hit.backendNodeId === 'number' && allowed.has(hit.backendNodeId);
                    },
                });
            if (query.suggestion) {
                // Keep a short socket deadline or a custom transport on host polling.
                // This read belongs to the original isolated receiver and object group.
                const waitForList = parallelSuggestions && timeoutMs >= 400 ?
                    async (delay, limit) => result(await read('Runtime.callFunctionOn', {
                        objectId: initialRef, functionDeclaration: 'function(d,t){return this.waitForList(d,t)}',
                        arguments: [{ value: delay }, { value: limit }], awaitPromise: true, returnByValue: true, objectGroup,
                        userGesture: false, silent: true,
                    })).value === true : undefined;
                return await prepareSuggestion(query.suggestion, targetLabel, { ...port, waitForList }, touch);
            }
            if (query.numeric)
                return await prepareNumeric(query.numeric, targetLabel, port, touch);
            if (query.tree)
                return await prepareTree(query.tree, targetLabel, port);
            if (query.regionScroll)
                return await prepareScroll(query.regionScroll, targetLabel, port);
            if (query.menu)
                return await prepareMenu(query.menu, port);
            if (query.highlight)
                return await prepareHighlight(query.highlight, targetLabel, { ...port, contact });
            return query.reorder ? await prepareReorder(query.reorder, targetLabel, { ...port, contact }) :
                await prepareCalendar(query.calendar, targetLabel, port);
        }
        if (query.range) {
            return await prepareRange(query.range, targetLabel, {
                capture, release, request, checkPage, live: () => !released && !isClosed() && Date.now() < until,
                stage: async (name, ...args) => (await call(initialRef, 'function(name,...args){return this[name](...args)}', true, [{ value: name }, ...args.map(value => ({ value }))])).value,
                async bind(sample) {
                    const pinned = await Promise.all(sample.points.map((p, i) => listener(initialRef, p.kind, i)));
                    const final = pinned.at(-1);
                    if (new Set(pinned.map(p => p.id)).size !== pinned.length ||
                        final.handlers.length !== 1 || final.handlers[0].type !== 'click')
                        throw Error('Ambiguous range submit');
                    const identify = async (i, leaf) => {
                        const obj = handle(await call(initialRef, leaf ? 'function(i){return this.leaf(i)}' :
                            'function(i){return this.caption(i)}', false, [{ value: i }]));
                        const id = data((await read('DOM.describeNode', { objectId: obj, depth: 0 })).node).backendNodeId;
                        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
                            throw Error('No range caption');
                        return id;
                    };
                    const output = await Promise.all(sample.sources.map(s => identify(s.slot, false)));
                    const ax = async (id) => (await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false })).nodes;
                    const paint = async (id, x, y, ignore = true) => {
                        const hit = await read('DOM.getNodeForLocation', { x, y, ignorePointerEventsNone: ignore, includeUserAgentShadowDOM: false });
                        return hit.backendNodeId === id && hit.frameId === initial.id;
                    };
                    return async (s, slot) => {
                        const checks = pinned.map(async (handler, i) => {
                            const p = s.points[i], { role, name } = s.types[i], { x, y } = p.point, id = handler.id;
                            if (!await handlersMatch(initialRef, p.kind, handler, i))
                                return false;
                            const nodes = await ax(id);
                            if (!matchesAccessibleButton(nodes, id, name, role) || !Array.isArray(nodes))
                                return false;
                            if ((role === 'slider' || role === 'spinbutton') && nodes[0].value?.value !== s.values[i].value)
                                return false;
                            if (role === 'checkbox' && !nodes[0].properties.some((v) => v.name === 'checked' && v.value?.value === String(s.checked[i - s.values.length])))
                                return false;
                            const probes = i === slot ? [[0, 0, 0], [0, 0, 1], [-3, -3, 1], [-3, 3, 1], [3, -3, 1], [3, 3, 1]] : [[0, 0, 1]];
                            const results = await Promise.allSettled(probes.map(([dx, dy, k]) => paint(id, x + dx, y + dy, !!k)));
                            return results.every(r => r.status === 'fulfilled' && r.value);
                        });
                        for (const [i, { slot: j, x, y }] of s.sources.entries())
                            checks.push((async () => {
                                const leaf = await identify(j, true);
                                return output[i] === await identify(j, false) && await paint(output[i], x, y) &&
                                    matchesAccessibleButton(await ax(leaf), leaf, String(s.values[j].value), 'StaticText');
                            })());
                        return (await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value);
                    };
                }
            });
        }
        if (query.figure) {
            const cards = query.figure.op === 'cards';
            const board = query.figure.op === 'mark';
            const ordered = query.figure.op === 'order' || cards || board;
            let verifyPath;
            const marked = new Map();
            let originalBoard;
            const ref = initialRef;
            return await prepareFigure(query.figure, { touch,
                capture, release, request, checkPage, live: () => !released && !isClosed() && Date.now() < until,
                stage: async (name, ...args) => (await call(ref, name === 'initial' ? 'function(){return this.initial}' :
                    'function(name,...args){return this[name](...args)}', true, [{ value: name }, ...args.map(value => ({ value }))])).value,
                async bind(index, name, scene) {
                    if (ordered || scene.grid) {
                        verifyPath ??= await pinSurfacePath(ref, board);
                    }
                    const kind = index >= scene.items.length ? 'button' : 'diagram';
                    const direct = originalBoard?.[index] ?? await listener(ref, kind, index);
                    if (direct.handlers.length !== 1 || direct.handlers[0].type !== 'click')
                        throw Error('Expected one click handler');
                    // Sample the entire evidence set, including negative candidates.
                    // A pointer-transparent overlay can hide a non-selected count operand.
                    const ink = scene.cards?.ink;
                    const extra = scene.board ? scene.board.rows.map(r => [{ x: r.x + r.w / 2, y: r.y + r.h / 2 }]) : scene.grid ? gridProbes(scene) : ink ? [[{ x: ink.x + ink.w / 2, y: ink.y + ink.h / 2 }]] : [];
                    const count = scene.items.length + scene.buttons.length;
                    const memberKind = (i) => i < scene.items.length ? 'diagram' : 'button';
                    const members = cards || board ? [...scene.items, ...scene.buttons] : scene.items;
                    const pins = originalBoard ?? (ordered ? await Promise.all(members.map(async (_, i) => {
                        const pin = i === index ? direct : await listener(ref, memberKind(i), i);
                        if (pin.handlers.length !== 1 || pin.handlers[0].type !== 'click')
                            throw Error('Unbound numeric tile');
                        const prior = marked.get(pin.id);
                        if (prior && !await handlersMatch(ref, memberKind(i), prior, i))
                            throw Error('Changed numeric handler');
                        marked.set(pin.id, pin);
                        return pin;
                    })) : []);
                    if (board)
                        originalBoard ??= pins;
                    const ids = await Promise.all(Array.from({ length: count + extra.length }, async (_, i) => {
                        if (board)
                            return (await identity(ref, i)).id;
                        const node = handle(await call(ref, 'function(i){return this.plannedNode(i)}', false, [{ value: i }]));
                        const id = data((await read('DOM.describeNode', { objectId: node, depth: 0 })).node).backendNodeId;
                        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
                            throw Error('Missing visual member');
                        return id;
                    }));
                    if (new Set(ids).size !== ids.length || ids[index] !== direct.id)
                        throw Error('Repeated visual member');
                    return async () => {
                        if (!board && !await handlersMatch(ref, kind, direct, index))
                            return false;
                        if (!board && kind === 'button') {
                            const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: direct.id, fetchRelatives: false });
                            if (!matchesAccessibleButton(ax.nodes, direct.id, name))
                                return false;
                        }
                        if (verifyPath && !await verifyPath())
                            return false;
                        if (scene.board) {
                            // Re-read every event target, including non-matches and the
                            // terminal button, even when all visual evidence is unchanged.
                            if (!board || pins.length !== count)
                                return false;
                            const checks = await Promise.allSettled(pins.map(async (pin, i) => ids[i] === pin.id && await handlersMatch(ref, memberKind(i), pin, i)));
                            if (!checks.every(r => r.status === 'fulfilled' && r.value))
                                return false;
                            const names = [...scene.board.keys, ...scene.buttons.map(b => b.name)];
                            const named = scene.board.keys.length ? ids.slice(0, count) : [ids[count - 1]];
                            const hits = await Promise.all(named.map(async (id, i) => {
                                const ax = await read('Accessibility.getPartialAXTree', { backendNodeId: id, fetchRelatives: false });
                                return matchesAccessibleButton(ax.nodes, id, names[i]);
                            }));
                            if (!hits.every(Boolean))
                                return false;
                        }
                        else
                            for (const [i, pin] of pins.entries()) {
                                if (ids[i] !== pin.id || i !== index && !await handlersMatch(ref, memberKind(i), pin, i))
                                    return false;
                            }
                        const probes = ids.flatMap((id, i) => {
                            if (i >= count)
                                return extra[i - count].map(async (p) => {
                                    const h = await read('DOM.getNodeForLocation', { x: Math.round(p.x), y: Math.round(p.y),
                                        ignorePointerEventsNone: true, includeUserAgentShadowDOM: false });
                                    return h.backendNodeId === id && h.frameId === initial.id;
                                });
                            const { x, y, radius: r } = figurePoint(scene, i);
                            const points = i === index ? [[0, 0, 0], [0, 0, 1], [-r, -r, 1], [r, -r, 1], [r, r, 1], [-r, r, 1]] : [[0, 0, 1]];
                            return points.map(async ([dx, dy, ignore]) => {
                                const h = await read('DOM.getNodeForLocation', { x: x + dx, y: y + dy, ignorePointerEventsNone: !!ignore, includeUserAgentShadowDOM: false });
                                return h.backendNodeId === id && h.frameId === initial.id;
                            });
                        });
                        return (await Promise.allSettled(probes)).every(v => v.status === 'fulfilled' && v.value);
                    };
                }
            });
        }
        if (query.pages) {
            const signature = JSON.stringify(query.pages);
            let searchHandler;
            return await preparePages({
                query: query.pages, checkPage, capture, release, until, timeoutMs,
                value: async (fn, args = []) => (await call(initialRef, fn, true, args.map(value => ({ value })))).value,
                async bind(checks, index, nav) {
                    const nodes = await Promise.all(checks.map(async (c, i) => {
                        const handler = await listener(initialRef, c.proof.kind, i);
                        const leaf = c.role === 'StaticText' ? handle(await call(initialRef, 'function(i){return this.leaf(i)}', false, [{ value: i }])) : null;
                        const ax = leaf ? data((await read('DOM.describeNode', { objectId: leaf, depth: 0 })).node).backendNodeId : handler.id;
                        if (typeof ax !== 'number' || !Number.isSafeInteger(ax) || ax <= 0)
                            throw new Error('Missing caption');
                        return { handler, ax };
                    }));
                    if (new Set(nodes.map(n => n.handler.id)).size !== nodes.length)
                        throw new Error('Duplicate page node');
                    const parent = nav ? await listener(initialRef, 'button', -1) : undefined;
                    const clicks = (h) => h?.handlers.filter(l => l.type === 'click').length ?? 0;
                    if (checks[0].role === 'textbox') {
                        if (clicks(nodes[1].handler) !== 1 || searchHandler && !await handlersMatch(initialRef, 'button', searchHandler, 1))
                            throw new Error('Search listener missing or changed');
                        searchHandler ??= nodes[1].handler;
                    }
                    if (checks[index].role !== 'textbox' && clicks(nodes[index].handler) + clicks(parent) !== 1)
                        throw new Error('Expected one bound click handler');
                    return async () => {
                        if (parent && !await handlersMatch(initialRef, 'button', parent, -1))
                            return false;
                        for (const [i, { handler, ax }] of nodes.entries()) {
                            const { role, proof, name } = checks[i];
                            if (!await handlersMatch(initialRef, proof.kind, handler, i))
                                return false;
                            const { x, y } = proof.point;
                            const probes = i === index ? [[0, 0, 0], [0, 0, 1], [-3, -3, 1], [-3, 3, 1], [3, -3, 1], [3, 3, 1]] : [[0, 0, 1]];
                            const results = await Promise.allSettled([read('Accessibility.getPartialAXTree', { backendNodeId: ax, fetchRelatives: false }),
                                ...probes.map(([dx, dy, ignore]) => read('DOM.getNodeForLocation', {
                                    ...paintAt(proof, x + dx, y + dy), ignorePointerEventsNone: !!ignore, includeUserAgentShadowDOM: false,
                                }))]);
                            const [tree, ...hits] = results;
                            if (tree.status !== 'fulfilled' || !matchesAccessibleButton(tree.value.nodes, ax, name, role) ||
                                hits.some(h => h.status !== 'fulfilled' || h.value.frameId !== initial.id || h.value.backendNodeId !== handler.id))
                                return false;
                        }
                        return true;
                    };
                },
                register: (action, name) => pageScopes.set(action, { name, signature, active: () => !released && !isClosed() && Date.now() < until }),
            });
        }
        if (formPlan?.scroll && record) {
            const controls = [];
            for (let i = 0; i < formPlan.fields.length; i++)
                controls.push(await listener(initialRef, 'textbox', i));
            if (new Set(controls.map(c => c.id)).size !== controls.length)
                throw new Error('Ambiguous control identity');
            return await prepareViews({
                record, release, capture, checkPage, until, timeoutMs,
                value: async (fn, args = []) => (await call(initialRef, fn, true, args.map(value => ({ value })))).value,
                async verifyHandlers() {
                    for (const [i, c] of controls.entries()) {
                        if (!await handlersMatch(initialRef, 'textbox', c, i))
                            throw new Error('Field listener changed');
                    }
                },
                verifyField: (proof, i) => verifyPoint(initialRef, proof, controls[i].id, i, i),
                verifyHeaders: verifySources,
                register: action => formScopes.set(action, scope),
            });
        }
        const planned = [];
        let terminal;
        const formProofs = [];
        // Presets never appear in the write sequence. Recheck them separately,
        // along with the entire positive and negative selection of each list.
        const preservedIds = new Map();
        const verifyPreserved = async (ref, proof) => {
            if (!proof.form || record)
                return;
            for (const [i, domain] of proof.form.types.entries()) {
                const f = text?.fields[i];
                if (f?.kind !== 'multiselect' && proof.form.writes.includes(i))
                    continue;
                const arg = [{ value: i }];
                const objectId = handle(await call(ref, 'function(i){return this.preserved(i).el}', false, arg));
                const id = data((await read('DOM.describeNode', { objectId, depth: 0 })).node).backendNodeId;
                const box = data((await call(ref, 'function(i){return this.preserved(i).proof}', true, arg)).value);
                const { x, y, w, h } = box;
                if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || preservedIds.has(i) && preservedIds.get(i) !== id ||
                    box.kind !== domain || typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number' ||
                    ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001)
                    throw Error('Invalid preserved field evidence');
                preservedIds.set(i, id);
                const point = buttonPoint(box.point, { x, y, w, h });
                await verifyPoint(ref, { kind: domain, x, y, w, h, point, pageOffset: proof.pageOffset }, id, undefined, undefined, i);
                if (f?.kind !== 'multiselect')
                    continue;
                // Scope the AX query to this pinned list. Check every negative as
                // well as every positive, including options outside its scroll port.
                const captions = (await call(ref, 'function(i){return [...this.preserved(i).el.options].map(o=>o.value)}', true, arg)).value;
                const options = await read('Accessibility.queryAXTree', { backendNodeId: id, role: 'option' });
                const filled = proof.form.writes.indexOf(i) < proof.form.at;
                if (!matchesListSelection(options.nodes, captions, f.values, filled))
                    throw Error('List selection not corroborated');
            }
            if (new Set(preservedIds.values()).size !== preservedIds.size)
                throw Error('Repeated field');
        };
        let sequenceProofs = [];
        const prepare = async (ref, previous, index) => {
            const rawProof = (await call(ref, 'function(){return this.proof}', true)).value;
            // A panel header has its own navigation proof. Choice controls use
            // the same accessibility and paint checks as mixed forms.
            const count = choices && !data(rawProof).navigation ? 0 : reachCount;
            const proof = summary(rawProof, choices, previous, index, count, text, focus, formPlan, query.layered, query.panel);
            const nextProofs = sequenceProofs.slice();
            if (sequence && index !== undefined)
                nextProofs[index] = proof;
            // Matching prefilled fields are evidence too. They are absent from
            // the write plan, so independently attest their accessible name and paint.
            if (!previous && record && proof.form) {
                for (const [i, control] of record.accessible.entries()) {
                    if (proof.form.writes.includes(i))
                        continue;
                    const arg = [{ value: i }];
                    const obj = handle(await call(ref, 'function(i){return this.preserved(i).el}', false, arg));
                    const id = data((await read('DOM.describeNode', { objectId: obj, depth: 0 })).node).backendNodeId;
                    const box = data((await call(ref, 'function(i){return this.preserved(i).proof}', true, arg)).value);
                    const { x, y, w, h } = box;
                    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || sourcePoints.some(p => p.id === id) ||
                        box.kind !== 'textbox' || typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' ||
                        typeof h !== 'number' || x < 0 || y < 0 || x + w > 1.000001 || y + h > 1.000001)
                        throw new Error('Invalid preserved field');
                    const point = buttonPoint(box.point, { x, y, w, h });
                    sourcePoints.push({ id, control, x: point.x, y: point.y });
                }
            }
            if (sourcePoints.length && !previous)
                await verifySources(proof);
            const another = sequence && index !== undefined && index + 1 < sequence.length;
            const form = proof.form;
            const field = form && form.at < form.writes.length;
            if (choices && proof.navigation && (!query.route?.within || previous || planned.length)) {
                throw new Error('Unexpected panel transition during form execution');
            }
            if (query.panel) {
                const first = ref === initialRef;
                if (!owner || (first ? proof.kind !== (query.panel.kind === 'tabs' ? 'tab' : 'section') ||
                    proof.navigation?.name !== owner.name || !query.panel.name && proof.navigation.count !== 1 :
                    !query.panel.button || proof.kind !== 'button' || proof.navigation))
                    throw Error('Panel stage mismatch');
            }
            else if (!form && (proof.navigation ? (!query.route || proof.kind !== (query.route.kind === 'tabs' ? 'tab' : 'section') ||
                !!query.route.within && proof.navigation.name !== query.route.within) :
                (query.role === 'link') !== (proof.kind === 'anchor' || proof.kind === 'listener-link'))) {
                throw new Error('Browser target role conflict');
            }
            if (form && !previous) {
                for (let i = 0; i <= form.writes.length; i++) {
                    planned.push(await listener(ref, 'button', i));
                }
                const distinct = formPlan?.finish === 'review' ? planned.slice(0, -1) : planned;
                if (new Set(distinct.map(p => p.id)).size !== distinct.length ||
                    sourcePoints.some(p => planned.some((t, i) => t.id === p.id && (p.control === undefined || i < form.writes.length))))
                    throw new Error('Repeated form target');
            }
            if (sequence && index !== undefined) {
                if (index === 0) {
                    for (const [i, item] of sequence.entries()) {
                        if (!item.reveal)
                            planned[i] = await listener(ref, 'button', i);
                    }
                }
                else if (sequence[index].reveal)
                    planned[index] = await listener(ref, 'button');
                const present = planned.filter(Boolean);
                if (new Set(present.map(p => p.id)).size !== present.length)
                    throw new Error('Repeated browser button');
            }
            const direct = index !== undefined ? planned[index] : form ? planned[form.at] : await listener(ref, proof.kind);
            if (owner) {
                // Only inspect the newly revealed prompt after activation.
                // The caller and persistent history never receive its text.
                if (!proof.navigation && !safePanelPrompt((await call(ref, 'function(){return this.panelPrompt()}', true)).value))
                    throw Error('Unsafe panel prompt');
            }
            if (!direct || dialogProof && direct.id === dialogProof.id || (query.panel || query.spatial || query.sole || query.dialog || proof.kind.startsWith('listener-')) && direct.handlers.filter(l => l.type === 'click').length !== 1) {
                throw new Error('Missing planned browser target');
            }
            if (count !== undefined) {
                // Native calendar controls may have reflowed inside the last
                // setter. Re-attest every remaining point, including the button.
                if (form && (!previous || ['date', 'time', 'month', 'datetime-local'].includes(previous.types[previous.writes[previous.at]]))) {
                    let prior = form;
                    formProofs.length = form.at;
                    formProofs.push(proof);
                    for (let i = form.at + 1; i <= form.writes.length; i++) {
                        const future = await call(ref, 'function(i){return this.plannedProof(i)}', true, [{ value: i }]);
                        const projected = summary(future.value, choices, prior, undefined, count, text, undefined, formPlan);
                        await verifyPoint(ref, projected, planned[i].id, i);
                        formProofs.push(projected);
                        prior = projected.form;
                        if (i === form.writes.length)
                            terminal = projected;
                    }
                }
                if (sequence && index !== undefined && (index === 0 || query.reflow)) {
                    for (let i = index + 1; i < sequence.length; i++) {
                        if (!planned[i])
                            continue;
                        const future = await call(ref, 'function(i){return this.plannedProof(i)}', true, [{ value: i }]);
                        const projected = summary(future.value, undefined, undefined, i, reachCount, undefined, undefined, undefined, query.layered);
                        nextProofs[i] = projected;
                        await verifyPoint(ref, projected, planned[i].id, i);
                    }
                }
                if (proof.custom && !terminal)
                    terminal = proof;
                if (!previous && form)
                    await verifyPreserved(ref, proof);
                if (form && terminal?.custom && planned[form.writes.length].handlers.filter(h => h.type === 'click').length !== 1)
                    throw new Error('Missing unique direct submit handler');
                if (form && !field && !!terminal?.custom !== !!proof.custom)
                    throw new Error('Submit role changed');
                await verifyPoint(ref, proof, direct.id, index);
                if ((await call(ref, 'function(){return this.current()}', true)).value !== true) {
                    throw new Error('Browser point changed before offer');
                }
            }
            await checkPage();
            let used = false, observed = false, followed = false;
            const mouse = nativeInput && !field ? {
                ...(terminalTouch ? { pointer_type: 'touch' } : {}),
                press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press',
            } : undefined;
            const sameHandlers = (direct, at) => handlersMatch(ref, proof.kind, direct, at);
            const repositioned = query.reflow && sequence && index !== undefined && index > 0
                ? movedButtons(sequence, index, sequenceProofs, nextProofs) : undefined;
            const dependencies = nativeInput && sequence && index !== undefined
                ? sequenceDependencies(sequence, index, nextProofs, !!query.layered) : [];
            if (query.reflow && index !== undefined && index > 0) {
                for (const i of [index, ...dependencies]) {
                    if (!planned[i] || !await sameHandlers(planned[i], i))
                        throw Error('Sequence handler changed');
                    if (i < index)
                        await verifyPoint(ref, nextProofs[i], planned[i].id, i);
                }
                if ((await call(ref, 'function(){return this.current()}', true)).value !== true)
                    throw Error('Sequence layout changed before offer');
                await checkPage();
            }
            sequenceProofs = nextProofs;
            let interrupted;
            const checking = (at, check) => {
                if (!form)
                    return;
                const slot = form.writes[at];
                interrupted = Object.freeze({ at, check, ...(slot === undefined ? {} : { slot }) });
            };
            const failedEdit = (code) => {
                if (field && form && (code === 'mutation' || code === 'unexpected_event' || code === 'cancelled' ||
                    code === 'missing_event' || code === 'expired'))
                    checking(form.at, code);
                return 'uncertain';
            };
            const stable = async () => {
                await checkPage();
                // A future button can keep its DOM identity but lose its handler,
                // accessible name or paint hit. Check before down and again before up.
                for (const i of dependencies) {
                    if (!mouse || !planned[i])
                        return false;
                    mouse.unverified_step = Object.freeze({ index: i, check: 'handlers' });
                    if (!await sameHandlers(planned[i], i))
                        return false;
                    mouse.unverified_step = Object.freeze({ index: i, check: 'point' });
                    await verifyPoint(ref, nextProofs[i], planned[i].id, i);
                    delete mouse.unverified_step;
                }
                if (form)
                    checking(form.at, 'point');
                if (count !== undefined)
                    await verifyPoint(ref, proof, direct.id, index);
                interrupted = undefined;
                if (sourcePoints.length)
                    await verifySources(proof);
                if (form)
                    checking(form.at, 'handlers');
                if (!await sameHandlers(direct) || contact && !await contact(direct.id))
                    return false;
                interrupted = undefined;
                if (form)
                    await verifyPreserved(ref, proof);
                if (form && field) {
                    // Any downstream edit or button that already fails its binding
                    // vetoes this prefix. Do not wait for a partial edit to discover it.
                    for (let i = form.at + 1; i <= form.writes.length; i++) {
                        checking(i, 'handlers');
                        if (!formProofs[i] || !await sameHandlers(planned[i], i))
                            return false;
                        checking(i, 'point');
                        await verifyPoint(ref, formProofs[i], planned[i].id, i);
                        interrupted = undefined;
                    }
                }
                await checkPage();
                return true;
            };
            let intervalMs;
            let focusResult;
            const action = Object.freeze({
                proof,
                ...(repositioned?.length ? { repositioned } : {}),
                ...(terminal ? { terminal } : {}),
                ...(layout ? { layout } : {}),
                ...(record ? { record } : {}),
                ...(form ? { pendingFields: Object.freeze(formProofs.slice(form.at + 1, form.writes.length)) } : {}),
                release,
                inputMode: nativeInput ? 'native' : 'dom',
                get mouse() { return mouse && Object.freeze({ ...mouse }); },
                get focusResult() { return focusResult; },
                get editInterruption() { return interrupted; },
                get intervalMs() { return intervalMs; },
                capture,
                async activate(beforeSend, validateState, fresh) {
                    if (used)
                        return 'refused';
                    used = true;
                    if (sequence && index !== undefined && sequence[index].delay) {
                        const wait = (await call(ref, 'function(){return this.remaining()}', true)).value;
                        if (!Number.isSafeInteger(wait) || wait < 0 || wait > sequence[index].delay ||
                            Date.now() + wait >= until)
                            return 'refused';
                        if (wait)
                            await new Promise(resolve => setTimeout(resolve, wait + 1));
                        await checkPage();
                    }
                    // Host reads can be slow. Repeat the page and handler checks after
                    // sampling, then enforce the sample's age in the dispatch guard.
                    if (validateState && !await validateState())
                        return 'refused';
                    try {
                        if (!await stable())
                            return 'refused';
                    }
                    catch {
                        return 'refused';
                    }
                    assertLive();
                    let status;
                    if (proof.kind === 'review') {
                        if (!formPlan || formPlan.finish !== 'review' || fresh && !fresh())
                            return 'refused';
                        beforeSend();
                        try {
                            if ((await call(ref, 'function(){return this.review()}', true)).value !== true)
                                return 'refused';
                            await checkPage();
                            return 'observed';
                        }
                        catch {
                            return 'uncertain';
                        }
                    }
                    if (focus || (text || formPlan) && field) {
                        if (fresh && !fresh())
                            return 'refused';
                        beforeSend();
                        try {
                            const reply = await call(ref, focus ? 'function(until){return this.focus(until)}' : 'function(until){return this.edit(until)}', true, [{ value: Math.min(until, Date.now() + timeoutMs) }]);
                            await checkPage();
                            if (reply.value === 'refused')
                                return 'refused';
                            if (reply.value !== 'observed')
                                return failedEdit(reply.value);
                            observed = true;
                            return 'observed';
                        }
                        catch {
                            return 'uncertain';
                        }
                    }
                    if (mouse) {
                        if (!proof.point)
                            return 'refused';
                        status = await dispatchBoundMouse(proof.point, { touch: terminalTouch,
                            request, beforeSend,
                            fresh: () => !released && !isClosed() && Date.now() < until && (!fresh || fresh()),
                            recheck: async () => (!validateState || await validateState()) && await stable(),
                            stage: async (phase) => {
                                // Always attempt to remove the short-lived observer, even on expiry.
                                if (phase === 'cancel')
                                    return result(await request('Runtime.callFunctionOn', {
                                        objectId: ref, functionDeclaration: 'function(){return this.mouse("cancel")}',
                                        returnByValue: true, silent: true, userGesture: false,
                                    })).value;
                                return (await call(ref, 'function(phase){return this.mouse(phase)}', true, [{ value: phase }])).value;
                            },
                        }, mouse);
                        if (status === 'refused' || status === 'uncertain')
                            return status;
                    }
                    else
                        beforeSend();
                    try {
                        if (!mouse) {
                            status = result(await request('Runtime.callFunctionOn', {
                                objectId: ref, functionDeclaration: 'function(until){return this.commit(until)}',
                                arguments: [{ value: Math.min(until, Date.now() + timeoutMs) }],
                                returnByValue: true, silent: true, userGesture: false,
                            })).value;
                        }
                        else
                            await checkPage();
                        if (sequence && index !== undefined) {
                            if (status === 'refused')
                                return 'refused';
                            const { event, elapsed } = data(status);
                            if (event !== 'observed')
                                return 'uncertain';
                            if (index > 0) {
                                if (typeof elapsed !== 'number' || !Number.isSafeInteger(elapsed) ||
                                    elapsed < sequence[index].delay || elapsed > 30000)
                                    return 'uncertain';
                                intervalMs = elapsed;
                            }
                            else if (elapsed !== null)
                                return 'uncertain';
                            observed = true;
                            return 'observed';
                        }
                        const nativeStatus = mouse ? data(status).event : status;
                        observed = nativeStatus === 'observed';
                        return nativeStatus === 'observed' || nativeStatus === 'refused' ? nativeStatus : failedEdit(nativeStatus);
                    }
                    catch {
                        return 'uncertain';
                    }
                },
                async followUp() {
                    if (!observed || followed || (!focus && !another && !field && !proof.navigation && !query.expectedStatus && !query.dialog?.close))
                        return { confirmed: false };
                    followed = true;
                    const stop = Math.min(until, Date.now() + Math.min(2500, timeoutMs));
                    if (another && index !== undefined) {
                        await checkPage();
                        const watch = handle(await call(ref, 'function(){return this.next()}', false));
                        const ready = await observe(watch, stop);
                        if (!ready.ref)
                            return { confirmed: false, missing: ready.missing };
                        return { confirmed: true, next: await prepare(ready.ref, undefined, index + 1) };
                    }
                    while (Date.now() < stop) {
                        await checkPage();
                        const accepted = (await call(ref, 'function(){return this.confirm()}', true)).value;
                        if (focus && (accepted === 'held' || accepted === 'released' && focus.mode === 'event') && Date.now() < stop) {
                            await checkPage();
                            focusResult = accepted;
                            return { confirmed: true };
                        }
                        if (!focus && accepted === true && Date.now() < stop) {
                            await checkPage();
                            if (!field && !proof.navigation)
                                return { confirmed: true };
                            if (query.panel) {
                                await checkPanel(true);
                                if ((await call(ref, 'function(){return this.panelActive()}', true)).value !== true)
                                    return { confirmed: false };
                                if (!query.panel.button)
                                    return { confirmed: true };
                                try {
                                    const watch = handle(await call(ref, 'function(){return this.next()}', false));
                                    const ready = await observe(watch, stop);
                                    return { confirmed: true, next: ready.ref ? await prepare(ready.ref) : undefined, missing: ready.missing };
                                }
                                catch {
                                    return { confirmed: true };
                                }
                            }
                            const next = await call(ref, 'function(){return this.next()}', false);
                            if (!next.objectId)
                                return { confirmed: true, missing: next.type === 'undefined' };
                            if (proof.navigation && query.route?.within) {
                                const ready = await observe(handle(next), stop);
                                if (!ready.ref)
                                    return { confirmed: true, missing: ready.missing };
                                return { confirmed: true, next: await prepare(ready.ref) };
                            }
                            return { confirmed: true, next: await prepare(handle(next), form) };
                        }
                        if (accepted !== false)
                            break;
                        await new Promise(resolve => setTimeout(resolve, 55));
                    }
                    return { confirmed: false };
                },
            });
            if (query.spatial) {
                const spec = query.spatial;
                const board = await listener(ref, 'diagram', 0);
                const drag = ['move', 'place', 'ring', 'horizontal', 'vertical'].includes(spec.op);
                const handlers = board.handlers.filter(h => drag ? h.type === 'mousedown' || h.type === 'pointerdown' : h.type === 'click');
                if (handlers.length !== 1 || board.id === direct.id)
                    throw new Error('Missing diagram interaction');
                const frameId = initial.id;
                if (refinement && (drag || board.handlers.length !== 1 || direct.handlers.length !== 1))
                    throw Error('Ambiguous marker replacement');
                const pathGuard = refinement ? await pinSurfacePath(ref) : undefined;
                return prepareSpatial(spec, targetLabel, {
                    refinement, pointSearch: refinement && pointSearch,
                    calibration: calibration && { ...calibration, url: url.href },
                    terminal: action, checkPage, request, live: () => !released && !isClosed() && Date.now() < until,
                    stable: async () => await stable() && await handlersMatch(ref, 'diagram', board, 0) && (!pathGuard || await pathGuard()),
                    stage: async (name, ...args) => {
                        if (name === 'close')
                            return request('Runtime.callFunctionOn', {
                                objectId: ref, functionDeclaration: 'function(){this.surface.close()}', returnByValue: true, silent: true, userGesture: false
                            });
                        return (await call(ref, 'function(name,...args){return this.surface[name](...args)}', true, [name, ...args].map(value => ({ value })))).value;
                    },
                    async hit(p) {
                        await checkPage();
                        const found = await read('DOM.getNodeForLocation', { x: p.x, y: p.y, ignorePointerEventsNone: true, includeUserAgentShadowDOM: false });
                        if (found.frameId !== frameId || !Number.isSafeInteger(found.backendNodeId))
                            return false;
                        const node = handle((await read('DOM.resolveNode', { backendNodeId: found.backendNodeId, objectGroup,
                            executionContextId: world.executionContextId })).object);
                        return (await call(ref, 'function(n){return this.surface.svg.contains(n)}', true, [{ objectId: node }])).value === true;
                    }
                });
            }
            if (query.panel)
                panelScopes.set(action, { key: panelKey(query.panel, query.label), index: ref === initialRef ? 0 : 1,
                    live: () => !released && !isClosed() && Date.now() < until });
            if (query.dialog && dialogProof)
                dialogScopes.set(action, { key: dialogKey(query.dialog, query.label), risk: dialogProof.risk,
                    live: () => !released && !isClosed() && Date.now() < until });
            if (query.sole)
                singular.set(action, { name: targetLabel, live: () => !released && !isClosed() && Date.now() < until });
            if (scope)
                formScopes.set(action, scope);
            if (bound && transfer) {
                transferActions.add(action);
                bindings.set(action, { key, binding: bound });
                actions.push(action);
            }
            return action;
        };
        if (!query.route?.within)
            return await prepare(initialRef, undefined, sequence ? 0 : undefined);
        const ready = await observe(initialRef, Math.min(until, Date.now() + Math.min(2500, timeoutMs)));
        if (!ready.ref)
            throw new Error('No stable target in the specified panel');
        return await prepare(ready.ref);
    }
    catch (error) {
        await release();
        throw error;
    }
}
