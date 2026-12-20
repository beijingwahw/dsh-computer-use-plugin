import type { FieldKind } from './browserFields';
import type { ViewPlan } from './browserViewport';

export type EditKind = FieldKind | 'checkbox' | 'radio';
export type EditProgress<K extends EditKind = EditKind> = Readonly<{
  types: readonly K[];
  writes: readonly number[];
  at: number;
}>;

function invalid():never { throw new Error('Invalid browser edit sequence'); }

function same(a:readonly unknown[],b:readonly unknown[]) {
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}

/** The isolated world discloses one bit per field, never the current values.
 * A choice bit is the checked state. Other bits mean already at the goal.
 * Resolve wildcard choices before computing the ordered difference set. */
export function editProgress<K extends EditKind>(
  domains:readonly (K|'choice')[], raw:unknown, kind:string,
  previous?:EditProgress<K>, terminal:'button'|'review'='button',
  selection?:{checked:readonly boolean[];exact?:true}, allowImplicitText=false,
):EditProgress<K>{
  if(!raw || typeof raw!=='object' || Array.isArray(raw))return invalid();
  const obj=raw as Record<string,unknown>;
  const key=selection?'types':'domains';
  const {initial,at}=obj;
  const n=domains.length;
  if(n>(selection?16:8) || !n&&!selection?.exact ||
     !Object.hasOwn(obj,'initial') || !Object.hasOwn(obj,'at') ||
     Object.keys(obj).some(k=>k!==key&&k!=='initial'&&k!=='at') ||
     !Array.isArray(initial)||initial.length!==n ||
     typeof at!=='number'||!Number.isSafeInteger(at)||at!==(previous?previous.at+1:0) ||
     selection&&selection.checked.length!==n)return invalid();
  // Legacy plain-text evidence may omit domains. No other kind can.
  const actual=allowImplicitText&&!Object.hasOwn(obj,key)&&!selection&&domains.every(t=>t==='textbox')?domains:obj[key];
  if(!Array.isArray(actual)||actual.length!==n)return invalid();
  const writes:number[]=[],types:K[]=[];
  for(let i=0;i<n;i++){
    const t=actual[i], expected=selection?selection.checked[i]:true;
    if(!Object.hasOwn(actual,i)||!Object.hasOwn(initial,i)||typeof initial[i]!=='boolean'||
       typeof expected!=='boolean'||typeof t!=='string'||
       (domains[i]!==t && !(selection&&domains[i]==='choice'))||
       selection && (t!=='checkbox'&&t!=='radio'||selection.exact&&(t!==actual[0]||t==='radio'&&n!==1)))return invalid();
    types.push(t as K);
    if(initial[i]!==expected)writes.push(i);
  }
  if(at>writes.length || kind!==(at===writes.length?terminal:types[writes[at]]) ||
     previous && (!same(types,previous.types)||!same(writes,previous.writes)))return invalid();
  return Object.freeze({at,types:Object.freeze(types),writes:Object.freeze(writes)});
}

/** Every action is addressed by a global step and, for writes, by the
 * original slot. A panel switch or scroll never consumes a write. */
export type EditStep = Readonly<{step:number;at:number;kind:EditKind|'scroll'|'review'|'button';slot?:number}>;
export function editSchedule(plan:EditProgress,review=false,offset=0,views?:ViewPlan):readonly EditStep[] {
  if(!Number.isSafeInteger(offset)||offset<0||offset>1||!Number.isSafeInteger(plan.at)||plan.at<0||
     plan.at>plan.writes.length || plan.types.length>16||plan.writes.length>plan.types.length ||
     views && (!review || offset!==0 || !same(views.writes,plan.writes)))return invalid();
  const steps:EditStep[]=[];
  let at=0;
  function append(kind:EditStep['kind'],slot?:number){
    steps.push(Object.freeze({step:offset+steps.length,at,kind,...(slot===undefined?{}:{slot})}));
  }
  function scrolls(){
    while(views?.steps[steps.length]?.kind==='scroll'){
      if(views.steps[steps.length].at!==at)return invalid();
      append('scroll');
    }
  }
  for(const slot of plan.writes){
    if(!Number.isSafeInteger(slot)||slot<0||slot>=plan.types.length||at>0&&slot<=plan.writes[at-1])return invalid();
    if(views){
      scrolls();
      const step=views.steps[steps.length];
      if(!step||step.kind!==plan.types[slot]||step.at!==at||step.slot!==slot)return invalid();
    }
    append(plan.types[slot],slot);
    at++;
  }
  if(views){
    scrolls();
    const end=views.steps[steps.length];
    if(!end||end.kind!=='review'||end.at!==at||steps.length+1!==views.steps.length)return invalid();
  }
  append(review?'review':'button');
  return Object.freeze(steps);
}

export function matchesEdit(plan:EditProgress,step:EditStep|undefined,proof:{kind:string;form?:EditProgress}):boolean {
  const f=proof.form;
  return !!step&&!!f&&step.kind===proof.kind&&step.at===f.at&&
    same(plan.types,f.types)&&same(plan.writes,f.writes);
}

export type EditInterruption=Readonly<{
  at:number;
  slot?:number;
  check:'handlers'|'point'|'mutation'|'unexpected_event'|'cancelled'|'missing_event'|'expired';
}>;

type EventReceipt = 'not_sent'|'uncertain'|'observed';
export type EditTransition = Readonly<{
  dispatch_claimed?:boolean;
  checkpoints?:readonly {index:number;fields:number}[];
}>;

/** Separate the evidence of a send, a vector readback, and a host checkpoint.
 * Even a confirmed field need not have been saved by the application. */
export function editFeedback(
  writes:readonly number[],
  edits:readonly {index:number;event:EventReceipt;verified:boolean}[],
  terminal:EventReceipt, complete:boolean, verified:boolean,
  transition?:EditTransition,
  interrupted?:EditInterruption, moved=false,
){
  const observed_slots:number[]=[], confirmed_slots:number[]=[], uncertain_slots:number[]=[], not_sent_slots:number[]=[];
  for(const [i,slot] of writes.entries()){
    const entry=edits[i];
    if(entry && entry.index!==slot)return invalid();
    if(!entry||entry.event==='not_sent')not_sent_slots.push(slot);
    else if(entry.event==='uncertain')uncertain_slots.push(slot);
    else{
      observed_slots.push(slot);
      if(entry.verified)confirmed_slots.push(slot);
    }
  }
  if(edits.length>writes.length)return invalid();
  const business_checkpoints=transition?.checkpoints?.filter(p=>p.fields>0).map(p=>p.index)??[];
  const settled=complete && terminal==='observed' && (!transition||verified);
  return {
    confirmed_slots, observed_slots, uncertain_slots, not_sent_slots, terminal, business_checkpoints,
    ...(interrupted?{interrupted}:{}),
    business:!transition?'not_bound':verified?'verified':'unconfirmed',
    next:settled?'none':transition?.dispatch_claimed?'recover_commit':
      moved||terminal!=='not_sent'||observed_slots.length||uncertain_slots.length||business_checkpoints.length?'inspect':'review_plan',
    automatic_retry:false,
  } as const;
}
