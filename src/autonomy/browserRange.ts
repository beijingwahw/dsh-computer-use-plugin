/** An integer setpoint per control, in the order seen on the page. */
export type RangeQuery = {
  kind:'slider'|'spinner';
  targets:number[];
  checkbox?:number;
};
export type RangeReading = Readonly<{value:number;min?:number;max?:number;step:number}>;
export type RangeMove = Readonly<{slot:number;key?:'ArrowUp'|'ArrowDown';count:number}>;
export type RangePlan = Readonly<{
  changes:readonly RangeMove[];
  terminal:number;
  presses:number;
}>;

const integer=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) &&
  !Object.is(n,-0) && Math.abs(n)<=1_000_000;

export function validRange(q:RangeQuery):boolean {
  return !!q && typeof q==='object' && !Array.isArray(q) &&
    Object.hasOwn(q,'kind') && ['spinner','slider'].includes(q.kind) &&
    Object.hasOwn(q,'targets') && Array.isArray(q.targets) && q.targets.length>=1 &&
    q.targets.length<=(q.kind==='spinner'?1:6) && Array.from(q.targets).every(integer) &&
    (q.checkbox===undefined ? !Object.hasOwn(q,'checkbox') :
      Object.hasOwn(q,'checkbox') && q.kind==='slider' && integer(q.checkbox) && q.checkbox>=1 && q.checkbox<=8) &&
    Object.keys(q).every(k=>['kind','targets','checkbox'].includes(k));
}

export function parseRange(goal:string){
  if(typeof goal!=='string'||goal.length>220||/[\p{C}\p{Zl}\p{Zp}]/u.test(goal))return null;
  const en=/^Select (-?\d+) with the (slider|spinner)(?:, click the (1st|2nd|3rd|[4-8]th) checkbox, then| and) hit (Submit|Apply|Done)\.?$/u.exec(goal);
  const solo=/^Set the (slider|spinner) to (-?\d+) and (?:click|press) (Submit|Apply|Done)\.?$/u.exec(goal);
  const list=/^Set the sliders to the combination (\[[^\]]+\]) and submit\.?$/u.exec(goal);
  const zh=/^将(滑块|步进器)(?:依次)?调到(\[[^\]]+\]|-?\d+)(?:，点击第([1-8])个复选框)?，(?:然后)?点击「(提交|应用|完成|Submit|Apply|Done)」。?$/u.exec(goal);
  if(!en&&!solo&&!list&&!zh)return null;
  const kind=en?.[2]??solo?.[1]??zh?.[1];
  const raw=(en?.[1]??solo?.[2]??list?.[1]??zh?.[2])!;
  const box=en?.[3]?.[0]??zh?.[3];
  const label=en?.[4]??solo?.[3]??zh?.[4]??'Submit';
  const multiple=raw.startsWith('[');
  if(multiple && (kind==='步进器'||!raw.includes(',')) || !multiple && zh && goal.includes('依次'))return null;
  const terms=(multiple?raw.slice(1,-1):raw).split(/, ?/u);
  if(!terms.every(s=>/^(?:0|-?[1-9]\d{0,6})$/u.test(s)))return null;
  const range:RangeQuery={kind:kind==='spinner'||kind==='步进器'?'spinner':'slider',
    targets:terms.map(Number),...(box?{checkbox:Number(box)}:{})};
  return validRange(range)?{range,role:'button' as const,label}:null;
}

/** Plan only exact, reachable lattice points. Unknown widget limits are
 * guarded by the first missed increment, never a seek to either extreme. */
export function rangePlan(q:RangeQuery,values:readonly RangeReading[],boxes:readonly boolean[]):RangePlan|null {
  if(!validRange(q) || !Array.isArray(values) || values.length!==q.targets.length || !Array.isArray(boxes) ||
     (q.checkbox?boxes.length<q.checkbox || boxes.length>8 || Array.from(boxes).some(v=>v!==false):boxes.length))return null;
  const changes:RangeMove[]=[];
  let presses=0;
  for(const [slot,target] of q.targets.entries()){
    const read=values[slot];
    if(!read || typeof read!=='object')return null;
    const {min,max,value,step}=read;
    if(!integer(step)||step<=0||!integer(value) ||
      min!==undefined && (!integer(min)||min>Math.min(value,target)||(value-min)%step!==0) ||
      max!==undefined && (!integer(max)||max<Math.max(value,target)))return null;
    const distance=target-value;
    if(!distance)continue;
    const count=Math.abs(distance)/step;
    if(!Number.isInteger(count) || count>100 || (presses+=count)>128)return null;
    changes.push(Object.freeze({slot,key:distance>0?'ArrowUp':'ArrowDown',count}));
  }
  if(q.checkbox)changes.push(Object.freeze({slot:values.length+q.checkbox-1,count:0}));
  return Object.freeze({changes:Object.freeze(changes),terminal:values.length+boxes.length,presses});
}
