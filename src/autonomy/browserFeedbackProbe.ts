// Adaptive observation boundaries avoid paying a fixed polling delay on a
// stable renderer while preserving a conservative ceiling during churn.
export const observationDelay=(poll:number,ceiling=80)=>{
  const n=Number.isSafeInteger(poll)&&poll>=0?poll:0;
  return Math.min(ceiling,16*2**Math.min(n,3));
};

// One observer already owns the list. Its notifications only shorten an
// empty-list wait. A candidate still needs a frame callback AND an elapsed
// interval before a second, independent read. Neither signal grants input.
export const suggestionWait=String.raw`()=> {
  let pending,closed=false;
  return {
    wake(){pending?.wake()},
    close(){closed=true;pending?.finish(false)},
    wait(delay,limit){
      if(closed||pending||!Number.isInteger(delay)||delay<0||delay>85||
         !Number.isInteger(limit)||limit<=delay||limit>180)return false;
      return new Promise(resolve=>{
        const start=performance.now(),due=start+delay;
        let timer,frame,elapsed=false,rendered=false;
        const finish=ok=>{
          if(pending!==slot)return;
          pending=undefined;
          clearTimeout(timer);
          clearTimeout(expiry);
          if(frame!==undefined)cancelAnimationFrame(frame);
          resolve(ok&&(!delay||performance.now()-start<limit));
        };
        const slot={finish,wake(){if(!delay)finish(true)}};
        pending=slot;
        // CSS-only visibility changes need a bounded fallback. A stopped
        // frame clock must never confirm a previously seen candidate.
        const expiry=setTimeout(()=>finish(!delay),limit);
        if(!delay)return;
        const check=()=>{
          const left=due-performance.now();
          if(left>0){timer=setTimeout(check,Math.ceil(left));return}
          elapsed=true;
          if(rendered)finish(true);
        };
        frame=requestAnimationFrame(()=>{rendered=true;if(elapsed)finish(true)});
        check();
      });
    }
  };
}`;

// A pin owns one isolated-world element and its main-world counterpart.
// Compare only handles from the same world. The slot is read again even
// when its index and the page's visible text are unchanged.
export const sameFeedbackNode='function(i,element){return this.plannedNode(i)===element}';

// Resolve every slot inside the original isolated receiver in a single
// renderer turn. Duplicate document / owner references are intentional.
// A missing handle or one changed slot vetoes the entire group.
export const sameFeedbackNodes=`function(){
  "use strict";
  if(!arguments.length||arguments.length>64||arguments.length%2)return false;
  for(let i=0;i<arguments.length;i+=2){
    const slot=arguments[i],element=arguments[i+1];
    if(!Number.isSafeInteger(slot)||!element||typeof element!=='object'||
       this.plannedNode(slot)!==element)return false;
  }
  return true;
}`;

// One queue per bound document. Only synchronous sibling reads share a
// request. Detach the group before dispatch so rechecks never reuse a
// pending verdict. The actual send still checks the contact deadline.
export function feedbackNodeBatch(
  inspect: (args: ({value:number}|{objectId:string})[]) => Promise<unknown>,
) {
  type Group = {slot:number; element:string; finish:(ok:boolean)=>void}[];
  let queued:Group=[];
  const flush=async(group:Group)=>{
    if(queued===group)queued=[];
    let ok=false;
    try {
      ok=await inspect(group.flatMap(({slot,element})=>[{value:slot},{objectId:element}]))===true;
    } catch { /* Missing or expired evidence rejects every dependent check. */ }
    for(const item of group)item.finish(ok);
  };
  return (slot:number,element:string)=>new Promise<boolean>(finish=>{
    if(!Number.isSafeInteger(slot)||!element){finish(false);return}
    const group=queued;
    if(!group.length)queueMicrotask(()=>{void flush(group)});
    group.push({slot,element,finish});
    if(group.length===32)queued=[];
  });
}

// The listener reader has already bounded the group (32 on window, 8
// elsewhere). Compare ordered pairs in one renderer call per target.
// Do not consult user-defined globals, iterators or prototype methods.
export const sameFeedbackHandlers=`function(){
  "use strict";
  if(!arguments.length||arguments.length>64||arguments.length%2)return false;
  for(let i=0;i<arguments.length;i+=2){
    if(typeof arguments[i]!=='function'||arguments[i]!==arguments[i+1])return false;
  }
  return true;
}`;

// Compare the fresh main-world global and the receiver of the speculative
// handler query together. Even an empty handler set requires this check.
export const sameFeedbackWindow=`function(previous){
  "use strict";
  if(previous===null||typeof previous!=='object'||this!==previous||arguments.length>65||arguments.length%2!==1)return false;
  for(let i=1;i<arguments.length;i+=2){
    if(typeof arguments[i]!=='function'||arguments[i]!==arguments[i+1])return false;
  }
  return true;
}`;

// The first wave reads live objects and handler metadata. Only immutable
// reference comparisons may be returned as work for the second wave.
// An uncalled function is never evidence. Unexpected truthy values fail.
export type FeedbackCheck = boolean | (() => Promise<boolean>);

export async function finishFeedbackChecks(
  checks: readonly Promise<FeedbackCheck>[],
  revalidate?: () => Promise<boolean>,
) {
  const reads = await Promise.allSettled(checks);
  const comparisons: (() => Promise<boolean>)[] = [];
  for (const item of reads) {
    if (item.status !== 'fulfilled') return false;
    if (typeof item.value === 'function') comparisons.push(item.value);
    else if (item.value !== true) return false;
  }
  if (!revalidate) return comparisons.length === 0;
  const last = await Promise.allSettled([...comparisons, revalidate].map(async check => check()));
  return last.every(r => r.status === 'fulfilled' && r.value === true);
}
