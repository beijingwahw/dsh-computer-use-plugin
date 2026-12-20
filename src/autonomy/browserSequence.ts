import type { ButtonPoint } from './browserReach';

/** Explicit button programs. These steps live only for a single bound document. */
export type ButtonStep = Readonly<{ label: string; reveal: boolean; delay: number }>;

/** Independently check the graph after deserialization. Visit only live
 * suffix steps and their occluders. Spent, unrelated buttons may change. */
export function sequenceDependencies(steps: readonly ButtonStep[], index: number,
    proofs: readonly {point?: ButtonPoint}[], layered: boolean): readonly number[] {
  const viewport = proofs[index]?.point;
  const invalid = (): never => { throw new Error('Invalid browser sequence dependencies'); };
  if (!viewport || !Number.isInteger(index) || index < 0 || index >= steps.length || steps.length > 8) return invalid();
  const active = new Set<number>(), checked = new Set<number>();
  function include(i: number) {
    if (checked.has(i)) return;
    const point = proofs[i]?.point;
    if (!point || !Number.isInteger(i) || i < 0 || i >= steps.length || active.has(i) ||
        point.width !== viewport!.width || point.height !== viewport!.height) return invalid();
    active.add(i);
    const ids = point.peers ?? (point.peer === undefined ? [] : [point.peer]);
    for (const j of ids) {
      if (!layered && (ids.length > 1 || proofs[j]?.point?.peer !== undefined || proofs[j]?.point?.peers)) return invalid();
      include(j);
    }
    active.delete(i);
    checked.add(i);
  }
  for (let i=index; i<steps.length; i++) {
    if (i>index && steps[i].reveal) {
      if (proofs[i]) return invalid();
    } else include(i);
  }
  return Object.freeze([...checked].filter(i=>i!==index));
}

export function validSequence(value: unknown, terminal: string): value is readonly ButtonStep[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 8) return false;
  const labels = new Set<string>();
  let wait = 0;
  for (const [i, s] of value.entries()) {
    if (!s || typeof s.label !== 'string' || !s.label || s.label.length > 80 ||
        /["「」“”\p{Cc}\p{Cf}]/u.test(s.label) || s.label.replace(/\s+/gu, ' ').trim() !== s.label ||
        typeof s.reveal !== 'boolean' || !Number.isInteger(s.delay) ||
        s.delay < 0 || s.delay > 5000 || s.delay % 1000 || s.reveal && s.delay || !i && (s.delay || s.reveal)) return false;
    const key = s.label.normalize('NFKC').toLowerCase();
    if (labels.has(key)) return false;
    labels.add(key);
    wait += s.delay;
  }
  return wait <= 12000 && value[value.length - 1].label === terminal;
}

/** Consume entire clauses. Do not split on commas or verbs inside a name. */
export function parseButtonSequence(text: string): readonly ButtonStep[] | null {
  const zh = /^请?点击/u.test(text);
  const steps: ButtonStep[] = [];
  while (text && steps.length < 8) {
    let delay = 0, reveal = false;
    if (steps.length) {
      const pause = (zh ? /^[，,]等待 *([1-5]) *秒/u : /^,? wait ([1-5]) seconds?/i).exec(text);
      if (pause) {
        delay = Number(pause[1]) * 1000;
        text = text.slice(pause[0].length);
      }
      const join = (zh ? /^[，,](?:然后)?/u : /^,? then /i).exec(text);
      if (!join) return null;
      text = text.slice(join[0].length);
      reveal = zh ? text.startsWith('等到') : /^wait for /i.test(text);
    }
    const match = (zh
      ? reveal ? /^等到(?:「([^」]+)」|“([^”]+)”)按钮出现后点击它/u : /^请?点击(?:「([^」]+)」|“([^”]+)”)按钮/u
      : reveal ? /^wait for (?:the )?button "([^"]+)" to appear and click it/i
        : /^(?:please )?click (?:the )?button (?:"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}_-]*))/iu).exec(text);
    if (!match) return null;
    steps.push(Object.freeze({ label: match[1] ?? match[2], delay, reveal }));
    text = text.slice(match[0].length);
    if (/^[.。]$/.test(text)) text = '';
  }
  if (text || !steps.length || !validSequence(steps, steps[steps.length - 1].label)) return null;
  return Object.freeze(steps);
}

type Projection = Readonly<{
  point?: ButtonPoint; sequenceIndex?: number; pageOffset?:readonly number[];
  x:number; y:number; w:number; h:number;
}>;

/** Compare the host projections only after a verified predecessor. The
 * isolated world also verifies DOM ancestry, exact size and CSS hit tests. */
export function movedButtons(steps:readonly ButtonStep[], at:number,
    before:readonly Projection[], after:readonly Projection[]):readonly number[] {
  const changed:number[]=[];
  const invalid=():never=>{throw new Error('Invalid sequence geometry change');};
  if(!Number.isInteger(at) || at<=0 || at>=steps.length || !before[at-1]?.point) return invalid();
  const view=before[at-1];
  for(let i=at;i<steps.length;i++){
    const prev=before[i],next=after[i];
    if(steps[i].reveal && i>at){
      if(prev || next)return invalid();
      continue;
    }
    const p=next?.point;
    if(!p || next.sequenceIndex!==i || p.width!==view.point!.width || p.height!==view.point!.height ||
       next.pageOffset?.[0]!==view.pageOffset?.[0] || next.pageOffset?.[1]!==view.pageOffset?.[1])return invalid();
    if(steps[i].reveal && !prev)continue;
    const old=prev?.point;
    if(!old || prev.sequenceIndex!==i || prev.w!==next.w || prev.h!==next.h ||
       old.width!==p.width || old.height!==p.height)return invalid();
    if(prev.x!==next.x || prev.y!==next.y || old.x!==p.x || old.y!==p.y ||
       old.peer!==p.peer || String(old.peers)!==String(p.peers))changed.push(i);
  }
  return Object.freeze(changed);
}

// Isolated world. A literal future target is reserved before the first input.
// A reveal clause must remain absent until its predecessor actually receives
// the click. A visible conflict is never treated as a pending render.
export const sequenceSource = String.raw`(steps,find,sameTarget,layered=false,reflow=false) => {
  const anchors = new Map();
  let at=0, last, assigned=false, measuring=false, candidate, since;
  // Keep the ancestry and attributes inside this world. Sibling removals
  // may translate a button, but must never rebind it to a different row.
  const context=el=>{
    const path=[];
    for(let node=el;node;node=node.parentElement){
      if(path.length>=32 || node.attributes.length>64) return null;
      const attrs=[];
      for(const a of node.attributes){
        if(a.value.length>2048)return null;
        if(a.name!=='style'){
          attrs.push(a.name,a.value);
          continue;
        }
        // Inline coordinates can change. Keep all other declarations,
        // including custom properties, transforms, visibility and stacking.
        const style=node.style;
        if(!style || style.length>64)return null;
        for(const key of style){
          if(!['top','left','bottom','right'].includes(key))
            attrs.push('style:'+key,style.getPropertyValue(key),style.getPropertyPriority(key));
        }
      }
      path.push({node,x:node.scrollLeft,y:node.scrollTop,attrs:JSON.stringify(attrs)});
    }
    return path;
  };
  // Virtualised lists can reuse the very same button for another record.
  // Pin row text locally, excluding button captions and live status changes.
  const rowText=el=>{
    const row=el.closest('li,tr,[role="row"],[role="listitem"]');
    if(!row)return '';
    const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
    let n=0,size=0;
    const labels=[];
    for(let t=walker.nextNode();t;t=walker.nextNode()){
      if(++n>128 || (size+=t.length)>8192)return null;
      if(!t.parentElement.closest('button,[role="status"]') && t.data.trim())labels.push(t.data);
    }
    return JSON.stringify(labels);
  };
  const preserved=(a,b)=>a && b && a.el===b.el && a.row===b.row && a.path.length===b.path.length &&
    a.path.every(({node,x,y,attrs},i)=>node===b.path[i].node && x===b.path[i].x &&
      y===b.path[i].y && attrs===b.path[i].attrs) &&
    a.box.slice(2,9).every((v,i)=>v===b.box[i+2]) && a.markup===b.markup;
  const read = i => {
    const live=find(document.body,steps[i].label);
    if (live===undefined) return undefined;
    if (!live || live.kind!=='button' || live.el.form || live.el.hasAttribute('form') ||
        live.el.hasAttribute('commandfor') || live.el.hasAttribute('formaction') ||
        live.el.hasAttribute('formtarget') || live.el.hasAttribute('popovertarget')) return null;
    if(reflow){
      live.path=context(live.el);
      live.row=rowText(live.el);
      if(!live.path || live.row===null || live.el.getElementsByTagName('*').length>64) return null;
      live.markup=live.el.innerHTML;
      if(live.markup.length>8192) return null;
    }
    return live;
  };
  return {
    scan(sample=false) {
      if (at>=steps.length) return null;
      // Only the observer returned after advance() can enter this phase.
      // arm/pressed/allow and event delivery always use the frozen map.
      const measure=reflow && measuring;
      if(measure && !sample)return null;
      const frame=measure?new Map(anchors):anchors;
      const known = anchors.get(at);
      let current;
      for (let i=at;i<steps.length;i++) {
        const live=read(i);
        if (live===null) return null;
        if (steps[i].reveal && i>at) {
          if (live!==undefined) return null;
          continue;
        }
        if (!live) {
          if (i===at && !known && steps[i].reveal) continue;
          return null;
        }
        live.proof.sequenceIndex=i;
        const prior=anchors.get(i) ?? candidate?.get(i);
        if (prior) {
          if (reflow && !preserved(prior,live) || !measure && !sameTarget(prior,live)) return null;
        } else {
          if ([...frame.values()].some(v=>v.el===live.el)) return null;
          frame.set(i,live);
        }
        if(measure)frame.set(i,live);
        if (i===at) current=live;
      }
      // Resolve every edge against live anchors, including spent blockers.
      // A pending reveal has no anchor. Cycles have no clear root.
      const visiting=new Set(), checked=new Set();
      const valid=i=>{
        if(checked.has(i)) return true;
        const anchor=frame.get(i);
        if(!anchor || visiting.has(i)) return false;
        if(i<at){
          const spent=read(i);
          if(!sameTarget(anchor,spent) || reflow && !preserved(anchor,spent))return false;
        }
        visiting.add(i);
        if(layered && anchor.covers){
          const p=anchor.proof.point, ids=p.peers ?? [p.peer];
          if(ids.length!==anchor.covers.length || !ids.every((j,k)=>
              frame.get(j)?.el===anchor.covers[k] && valid(j))) return false;
        } else if(anchor.peer){
          const other=anchor.proof.point.peer;
          const sibling=frame.get(other);
          if(!sibling || sibling.peer || anchor.peer!==sibling.el || !valid(other)) return false;
        }
        visiting.delete(i);
        checked.add(i);
        return true;
      };
      for (let i=at;i<steps.length;i++) {
        if (frame.has(i) && !valid(i)) return null;
      }
      if(measure){
        if(!current && candidate?.has(at))return null;
        if(!candidate || candidate.size!==frame.size ||
           [...frame].some(([i,v])=>i>=at && !sameTarget(candidate.get(i),v))){
          candidate=frame;
          since=performance.now();
        }
        if(!current)return undefined;
        if(performance.now()-since<250)return 'settling';
        for(const [i,v] of frame)if(i>=at)anchors.set(i,v);
        candidate=undefined;
        measuring=false;
      }
      if (!current) return undefined;
      return current;
    },
    node(i){return anchors.get(i)?.el;},
    proof(i){return anchors.get(i)?.proof;},
    remaining(i) {
      if (i!==at || assigned || (at>0 && last===undefined)) return -1;
      return steps[at].delay ? Math.max(0,Math.ceil(last+steps[at].delay-performance.now())) : 0;
    },
    record(i) {
      if (i!==at || assigned) return null;
      const now=performance.now();
      const elapsed=i===0 ? null : Math.floor(now-last);
      last=now;
      assigned=true;
      return elapsed;
    },
    advance(i) {
      if (at!==i || !assigned || at+1>=steps.length) return false;
      at++;assigned=false;measuring=reflow;
      return true;
    }
  };
}`;
