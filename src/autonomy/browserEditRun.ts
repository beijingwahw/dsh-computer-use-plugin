import {editFeedback, editSchedule, type EditProgress, type EditStep, type EditInterruption, type EditTransition} from './browserEditPlan';
import type {ViewPlan} from './browserViewport';

type Event = 'not_sent' | 'uncertain' | 'observed';
type Outcome = 'refused' | 'uncertain' | 'observed';
type Stage = 'checking' | 'sending' | 'observed' | 'verified' | 'refused' | 'uncertain';
type Target = EditStep | Readonly<{step:0; at:0; kind:'panel'; panel:number; slot?:never}>;
type Entry = {target:Target; stage:Stage};
const eventOf=(stage:Stage):Event=>stage==='checking'||stage==='refused'?'not_sent':
  stage==='sending'||stage==='uncertain'?'uncertain':'observed';
const terminal=(item:Target)=>item.kind==='button'||item.kind==='review';

function invalid():never { throw new Error('Out of order browser edit'); }

/** A single append-only order for panel, viewport, write and terminal actions.
 * Each handle owns exactly one entry. Losing a response leaves it in sending
 * or uncertain. Only a verified prefix permits another entry. No replay. */
export class BrowserEditRun {
  readonly #entries:Entry[]=[];
  #binding?:Readonly<{plan:EditProgress;steps:readonly EditStep[];offset:number;required:number}>;

  constructor(plan?:EditProgress,review=false,views?:ViewPlan){
    if(plan)this.#bind(plan,0,review,views);
    else if(review||views)invalid();
  }

  #bind(plan:EditProgress,offset:number,review=false,views?:ViewPlan){
    if(this.#binding || plan.at!==0)invalid();
    plan=Object.freeze({at:0,types:Object.freeze([...plan.types]),writes:Object.freeze([...plan.writes])});
    const steps=editSchedule(plan,review,offset,views);
    this.#binding=Object.freeze({plan,steps,offset,required:offset+steps.length});
  }

  bindAfterPanel(plan:EditProgress){
    const entry=this.#entries[0];
    if(this.#entries.length!==1||entry.target.kind!=='panel'||entry.stage!=='verified')invalid();
    this.#bind(plan,1);
    return this.#binding!.required;
  }

  get binding(){return this.#binding;}
  current(step:number){
    const bound=this.#binding;
    return bound?.steps[step-bound.offset];
  }

  begin(step:number,panel?:number){
    const last=this.#entries.at(-1);
    if(step!==this.#entries.length || last && (last.stage!=='verified'||terminal(last.target)))invalid();
    let target:Target;
    if(panel!==undefined){
      if(step!==0||this.#binding||!Number.isSafeInteger(panel)||panel<0)invalid();
      target={step:0,at:0,kind:'panel',panel};
    }else target=this.current(step)??invalid();
    const entry:Entry={target,stage:'checking'};
    this.#entries.push(entry);
    return {
      sent(){
        if(entry.stage!=='checking')invalid();
        entry.stage='sending';
      },
      finish(outcome:Outcome){
        // A page can explicitly decline an already sent CDP request before
        // touching the control. Only an explicit refusal is negative evidence.
        if(outcome!=='observed' && outcome!=='refused' && outcome!=='uncertain')invalid();
        if(entry.stage!=='sending' && !(entry.stage==='checking'&&outcome==='refused'))invalid();
        entry.stage=outcome;
      },
      confirm(){
        if(entry.stage!=='observed')invalid();
        entry.stage='verified';
      },
    };
  }

  verifiedPrefix(step:number){
    // Only the prefix excluding the terminal counts for oscillation checks.
    return this.#binding && this.#entries.length===step && this.current(step) &&
      this.#entries.every(e=>e.stage==='verified') ? step : 0;
  }

  get terminal():Event{
    const last=this.#entries.at(-1);
    return last && terminal(last.target)?eventOf(last.stage):'not_sent';
  }

  get complete(){
    const last=this.#entries.at(-1);
    return !!last && terminal(last.target) && last.stage==='verified';
  }

  snapshot(verified:boolean,transition?:EditTransition,interrupted?:EditInterruption){
    const edits:{index:number;event:Event;verified:boolean}[]=[];
    const navigation:typeof edits=[];
    const movements:{step:number;event:Event;verified:boolean}[]=[];
    const path=this.#entries.map(({target,stage})=>{
      const result={event:eventOf(stage),verified:stage==='verified'};
      if(target.kind==='panel')navigation.push({index:target.panel,...result});
      else if(target.kind==='scroll')movements.push({step:target.step,...result});
      else if(target.slot!==undefined)edits.push({index:target.slot,...result});
      return {...target,...result};
    });
    const moved=navigation.some(n=>n.event!=='not_sent')||movements.some(m=>m.event!=='not_sent');
    const feedback=editFeedback(this.#binding?.plan.writes??[],edits,this.terminal,this.complete,
      verified&&this.complete,transition,interrupted,moved);
    return {edits,navigation,movements,feedback,path};
  }
}
