// A user instruction supplies the transition rule. A page may choose a branch
// only by returning one of its bounded, independently observed values.
type Condition='even'|'odd'|'less'|'greater';
export type NumericTask=Readonly<{kind:'search';low:number;high:number}|
  {kind:'sample';condition:Condition;threshold?:number}>;
export type NumericRound=Readonly<{stage:'write'|'check'|'draw'|'submit';attempt:number;
  low?:number;high?:number;value?:number}>;
export const generationLimit=12;

export function validNumeric(task:NumericTask,label:string){
  if(!task||typeof task!=='object'||Array.isArray(task)||!['Submit','提交'].includes(label))return false;
  const exact=(...keys:string[])=>Object.keys(task).length===keys.length&&keys.every(k=>Object.hasOwn(task,k));
  if(task.kind==='search')return exact('kind','low','high')&&Number.isSafeInteger(task.low)&&
    Number.isSafeInteger(task.high)&&task.low>=0&&task.high<=9999&&task.low<task.high&&task.high-task.low<255;
  if(task.kind!=='sample')return false;
  return task.condition==='odd'||task.condition==='even'?exact('kind','condition'):
    (task.condition==='less'||task.condition==='greater')&&exact('kind','condition','threshold')&&
    typeof task.threshold==='number'&&Number.isSafeInteger(task.threshold)&&task.threshold>=0&&task.threshold<=9999;
}

export function parseNumeric(goal:string){
  if(typeof goal!=='string'||goal.length>240||/[\p{C}\p{Zl}\p{Zp}]/u.test(goal))return null;
  const search=/^Guess the number between (0|[1-9]\d{0,3})(?:-| and )(0|[1-9]\d{0,3}) and press Submit\. Use the feedback below to find the right number\.?$/iu.exec(goal)??
    /^猜出 ?(0|[1-9]\d{0,3}) ?到 ?(0|[1-9]\d{0,3}) ?之间的整数，每次点击提交，根据反馈继续猜直到正确。?$/u.exec(goal);
  const sample=/^Generate (?:an (even|odd) number|a number (less|greater) than (0|[1-9]\d{0,3})), then press Submit\.?$/iu.exec(goal)??
    /^生成一个(?:(偶数|奇数)|(小于|大于) ?(0|[1-9]\d{0,3}) ?的整数)，然后点击提交。?$/u.exec(goal);
  if(!search&&!sample)return null;
  const label=/^(?:猜|生成)/u.test(goal)?'提交':'Submit';
  const numeric:NumericTask=search?{kind:'search',low:Number(search[1]),high:Number(search[2])}:
    sample![1]?{kind:'sample',condition:/^(?:even|偶数)$/iu.test(sample![1])?'even':'odd'}:
    {kind:'sample',condition:/^(?:less|小于)$/iu.test(sample![2])?'less':'greater',threshold:Number(sample![3])};
  return validNumeric(numeric,label)?{label,role:'button' as const,numeric}:null;
}

const middle=(low:number,high:number,attempt:number):NumericRound=>
  Object.freeze({stage:'write',low,high,value:Math.floor((low+high)/2),attempt});
export function firstRound(q:NumericTask):NumericRound {
  return q.kind==='search'?middle(q.low,q.high,1):Object.freeze({stage:'draw',attempt:1});
}
// Reserve all remaining comparisons for bisection. Sampling is stochastic:
// never start a draw unless there is room for the separate final submit.
export function numericBudget(r:NumericRound){
  if(r.stage==='draw')return 2;
  if(r.stage==='submit')return 1;
  return 2*Math.ceil(Math.log2(r.high!-r.low!+2))-Number(r.stage==='check');
}

export function validDraw(value:string){
  return typeof value==='string'&&/^(?:0|-?[1-9]\d{0,5})$/u.test(value);
}

export function afterFeedback(q:NumericTask,r:NumericRound,response:string):NumericRound|'done'|null{
  if(typeof response!=='string'||response.length>96||!Number.isSafeInteger(r.attempt)||r.attempt<1)return null;
  if(q.kind==='sample'){
    if(r.stage!=='draw'||r.attempt>generationLimit||!validDraw(response))return null;
    const n=Number(response);
    const matched=q.condition==='even'?n%2===0:q.condition==='odd'?n%2!==0:
      q.condition==='less'?n<q.threshold!:n>q.threshold!;
    return matched?Object.freeze({stage:'submit',attempt:r.attempt}):
      r.attempt===generationLimit?null:Object.freeze({stage:'draw',attempt:r.attempt+1});
  }
  const {low,high,value}=r;
  if(r.stage!=='check'||low===undefined||high===undefined||value===undefined||
     !Number.isSafeInteger(low)||!Number.isSafeInteger(high)||r.attempt>8||low<q.low||high>q.high||
     low>high||Math.floor((low+high)/2)!==value)return null;
  if(response==='Correct!'||response==='正确！')return 'done';
  if(r.attempt>=8)return null;
  if(response==='The number is lower than '+value+'.'||response==='数字小于'+value+'。')
    return value>low?middle(low,value-1,r.attempt+1):null;
  if(response==='The number is higher than '+value+'.'||response==='数字大于'+value+'。')
    return value<high?middle(value+1,high,r.attempt+1):null;
  return null;
}
