export type Viewport = Readonly<{ width:number; height:number; top:number; max:number }>;
export type FieldBox = Readonly<{ x:number; y:number; w:number; h:number; start:number; end:number }>;
export type ViewStep = Readonly<{ kind:'scroll'|'textbox'|'review'; at:number; y:number; to:number; slot:number }>;
export type ViewPlan = Readonly<{
  steps:readonly ViewStep[];
  writes:readonly number[];
  boxes:readonly FieldBox[];
  viewport:Viewport;
  scrolls:number;
  preflight:number;
}>;

export function visibleIn(box:FieldBox, y:number, height:number) {
  return y<=box.start && box.end<=y+height;
}

// Ordered edits may revisit a viewport. Before the first edit every target,
// including preserved fields, must have been inspected at least once.
// Dynamic programming on (attested set, edit cursor, scroll offset).
// Minimize scroll count, then total travel in CSS pixels.
export function planViews(viewport:Viewport, boxes:readonly FieldBox[], initial:readonly boolean[]):ViewPlan {
  const {width,height,top,max}=viewport;
  if(![width,height,top,max].every(Number.isSafeInteger) || width<7 || height<7 || width>100000 || height>100000 ||
     top<0 || max<top || max>1000000 || !boxes.length || boxes.length>8 ||
     boxes.length!==initial.length || !initial.every(v=>typeof v==='boolean'))throw new Error('Invalid viewport');
  const offsets=new Set([top]);
  const ranges=boxes.map(({x,y,w,h,start,end})=>{
    if(![x,y,w,h,start,end].every(Number.isFinite) || x<0 || x+w>width || w<8 || h<8 || y<start ||
       y+h>end || start<0 || end>max+height || end-start>height)throw new Error('Field cannot fit viewport');
    const lo=Math.max(0,Math.ceil(end-height)), hi=Math.min(max,Math.floor(start));
    if(lo>hi)throw new Error('No reachable view');
    return {lo,hi};
  });
  // For a fixed visit order each stop lies in the intersection of the
  // intervals it covers. An interior stop can slide toward a neighbor
  // without increasing travel until it meets an endpoint or that neighbor.
  // Equal stops merge. Thus the initial offset plus endpoints suffice.
  for(const {lo,hi} of ranges){offsets.add(lo);offsets.add(hi);}
  const mask=(y:number)=>boxes.reduce((v,b,i)=>visibleIn(b,y,height)?v|(1<<i):v,0);
  const views=[...offsets].map(y=>({y,seen:mask(y)}));
  const writes=initial.flatMap((v,i)=>v?[]:[i]);
  const all=(1<<boxes.length)-1;
  type Path={steps:ViewStep[];cost:number;distance:number};
  const memo=new Map<number,Path>();
  function solve(current:number,seen:number,at:number):Path {
    const index=(seen*9+at)*views.length+current;
    const cached=memo.get(index);
    if(cached)return cached;
    const {y,seen:here}=views[current];
    const slot=writes[at]??boxes.length-1;
    let best:Path|undefined;
    if(seen===all && here&(1<<slot)){
      const edit=at<writes.length;
      const tail:Path=edit?solve(current,seen,at+1):{steps:[],cost:0,distance:0};
      best={...tail,steps:[{kind:edit?'textbox':'review',at,y,to:y,slot},...tail.steps]};
    }else{
      for(const [j,view] of views.entries()){
        if(j===current || !(view.seen & (seen===all?1<<slot:~seen)))continue;
        const tail=solve(j,seen|view.seen,at);
        const cost=1+tail.cost, distance=Math.abs(view.y-y)+tail.distance;
        if(!best || cost<best.cost || cost===best.cost && distance<best.distance){
          best={cost,distance,steps:[{kind:'scroll',at,y,to:view.y,slot},...tail.steps]};
        }
      }
    }
    if(!best)throw new Error('No complete viewport route');
    memo.set(index,best);
    return best;
  }
  const plan=solve(0,views[0].seen,0);
  const steps=Object.freeze(plan.steps.map(s=>Object.freeze(s)));
  return Object.freeze({viewport:Object.freeze({...viewport}),boxes:Object.freeze(boxes.map(b=>Object.freeze({...b}))),
    steps,writes:Object.freeze(writes),scrolls:plan.cost,preflight:steps.findIndex(s=>s.kind!=='scroll')});
}
