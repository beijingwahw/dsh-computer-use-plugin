import type { PreparedBrowserClick } from './browserTarget';
import { buttonPoint } from './browserReach';
import { nextPage, type PageObservation, type PageQuery, type PageStage } from './browserPages';
import { classifyClickRisk } from './policyEngineUtil';

type Proof=PreparedBrowserClick['proof'];
export type PageCheck={role:'button'|'link'|'heading'|'StaticText'|'textbox';name:string;proof:Proof};
type Driver={
  query:PageQuery;
  value:(fn:string,args?:unknown[])=>Promise<unknown>;
  checkPage:()=>Promise<void>;
  bind:(checks:PageCheck[],index:number,nav:boolean)=>Promise<()=>Promise<boolean>>;
  register:(action:PreparedBrowserClick,name:string)=>void;
  capture:PreparedBrowserClick['capture'];
  release:PreparedBrowserClick['release'];
  until:number;
  timeoutMs:number;
};

function parseCheck(raw:unknown):PageCheck{
  const {role,name,proof:p}=raw as PageCheck;
  if(!['button','link','heading','StaticText','textbox'].includes(role) || typeof name!=='string' ||
      name.length>128 || (!name && role!=='textbox') || name.replace(/\s+/gu,' ').trim()!==name ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(name))throw new Error('Invalid page evidence');
  const {x,y,w,h,pageOffset}=p;
  if(![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 || x+w>1.000001 || y+h>1.000001 ||
     pageOffset!==undefined && (!Array.isArray(pageOffset) || pageOffset.length!==2 ||
       !pageOffset.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e6)))throw new Error('Invalid page geometry');
  const kind=role==='textbox'?'textbox':role==='link'?'anchor':'button';
  return {role,name,proof:Object.freeze({kind,x,y,w,h,point:buttonPoint(p.point,p),
    ...(pageOffset?{pageOffset:Object.freeze([pageOffset[0],pageOffset[1]] as const)}:{})})};
}

// Reconstruct the decision from the captions pinned by CDP. A valid
// coordinate alone cannot authorize a different row or a different page.
function corroborates(query:PageQuery,row:PageObservation|undefined,stage:PageStage,
                     slot:number,dest:number,checks:PageCheck[],index:number){
  const norm=(s:string)=>s.normalize('NFKC').toLowerCase();
  const control=(c:PageCheck)=>c.role==='button'||c.role==='link';
  if(!row)return 'term' in query && checks.length===2 && checks[0].role==='textbox' &&
    (!checks[0].name || checks[0].name===query.button) && checks[1].role==='button' &&
    checks[1].name===query.button && index===(stage==='type'?0:1);
  const n=row.rows,table=query.mode==='extreme',directory=query.mode==='directory';
  const current=table?2*n+1:directory?3*n:n;
  if(checks.length!==current+(stage==='open'?1:2) ||
     !control(checks[current]) || checks[current].name!==String(row.number))return false;
  let best:bigint|undefined,match=-1,tied=false;
  if(table && (checks[0].role!=='StaticText' || norm(checks[0].name)!==norm(query.column)))return false;
  const actionAt=(i:number)=>table?n+1+i:directory?3*i+2:i;
  for(let i=0;i<n;i++){
    const action=checks[actionAt(i)];
    if(!control(action))return false;
    if(table){
      const cell=checks[1+i];
      if(cell.role!=='StaticText' || action.name!==query.action ||
         !/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/u.test(cell.name))return false;
      const [whole,part='']=cell.name.split('.');
      const value=BigInt(whole)*1000000n+BigInt(part.padEnd(6,'0'))*(whole.startsWith('-')?-1n:1n);
      if(best===undefined || (query.order==='max'?value>best:value<best)){
        best=value;match=i;tied=false;
      }else if(value===best)tied=true;
    }else if(query.mode!=='rank'){
      const title=directory?checks[3*i]:action;
      if(directory && (title.role!=='heading' || checks[3*i+1].role!=='StaticText' ||
         norm(checks[3*i+1].name).replace(/:$/u,'').trim()!==norm(query.field)))return false;
      if(norm(title.name)===norm(query.name)){
        if(match!==-1)return false;
        match=i;
      }
    }
  }
  if(row.match!==match || table && (String(best)!==row.score || tied!==row.tied))return false;
  if(stage==='open')return index===actionAt(slot);
  const move=checks[index];
  if(index!==current+1 || !control(move))return false;
  if(stage==='forward')return /^(Next|下一页|>|›)$/iu.test(move.name);
  return dest<row.number-1?move.name===String(dest):/^(Previous|Prev|上一页|<|‹)$/iu.test(move.name);
}

// One transition at a time. No future row, page count or target index is
// accepted from the page as a plan. The controller only sees observations.
export async function preparePages(driver:Driver):Promise<PreparedBrowserClick>{
  const {query,value,checkPage,capture,release}=driver;
  const history:PageObservation[]=[];
  const aligned=async()=>await value('function(){return this.aligned()}')===true;
  async function prepare(index:number):Promise<PreparedBrowserClick>{
    await checkPage();
    const stop=Math.min(driver.until,Date.now()+Math.min(2500,driver.timeoutMs));
    let raw;
    do{
      raw=await value('function(){return this.sample()}');
      if(raw!=='pending')break;
      await new Promise(resolve=>setTimeout(resolve,60));
    }while(Date.now()<stop);
    const snapshot=raw as {stage:string;observation:PageObservation}|undefined;
    const initial='term' in query?2:0;
    let stage:PageStage,page=0,dest=0,slot=-1;
    let remaining=(query.mode==='rank'?2+Math.ceil(query.rank/12):3)-index;
    if(index<initial){
      stage=index?'search':'type';
      if(snapshot?.stage!==stage)throw new Error('Search binding lost');
    }else{
      if(snapshot?.stage!=='read' || !snapshot.observation)throw new Error('Missing page');
      history.push(snapshot.observation);
      const move=nextPage(query,history);
      if(!move)throw new Error('No unique continuation');
      ({kind:stage,page:dest,slot,remaining}=move);
      page=snapshot.observation.number;
    }
    const offer=await value('function(k,s,p){return this.offer(k,s,p)}',[stage,slot,dest]) as {
      checks:unknown[];index:number;nav:boolean;
    };
    if(!offer || !Array.isArray(offer.checks) || !offer.checks.length || offer.checks.length>38 ||
        !Number.isSafeInteger(offer.index) || !offer.checks[offer.index] ||
        offer.nav!==(stage==='forward' || stage==='back'))throw new Error('Unavailable action');
    const checks=offer.checks.map(parseCheck);
    if(!corroborates(query,history.at(-1),stage,slot,dest,checks,offer.index))
      throw new Error('Contradictory page evidence');
    const {proof,name}=checks[offer.index];
    if(stage!=='type' && classifyClickRisk(name)!=='benign')
      throw new Error('Ineligible page target');
    const verify=await driver.bind(checks,offer.index,offer.nav);
    const stable=async()=>{
      await checkPage();
      if(!await aligned() || !await verify())return false;
      await checkPage();
      return aligned();
    };
    if(!await stable())throw new Error('Stale page');
    const checked=new Set(history.map(r=>r.number)).size;
    let spent=false,observed=false;
    const action:PreparedBrowserClick=Object.freeze({
      proof,release,capture,inputMode:'dom',pageStep:Object.freeze({stage,page,index,remaining,checked}),
      async activate(beforeSend:()=>void,validateState?:()=>Promise<boolean>,fresh?:()=>boolean){
        if(spent)return 'refused' as const;
        spent=true;
        if(validateState && !await validateState())return 'refused' as const;
        try{if(!await stable())return 'refused' as const;}catch{return 'refused' as const;}
        if(fresh && !fresh())return 'refused' as const;
        beforeSend();
        try{
          const result=await value('function(t){return this.dispatch(t)}',[Math.min(driver.until,Date.now()+driver.timeoutMs)]);
          if(result==='refused')return 'refused' as const;
          if(result!=='observed')return 'uncertain' as const;
          await checkPage();
          observed=true;
          return 'observed' as const;
        }catch{return 'uncertain' as const;}
      },
      async followUp(){
        if(!observed || stage==='open')return {confirmed:false};
        observed=false;
        return {confirmed:true,next:await prepare(index+1)};
      }
    });
    driver.register(action,name);
    return action;
  }
  return prepare(0);
}
