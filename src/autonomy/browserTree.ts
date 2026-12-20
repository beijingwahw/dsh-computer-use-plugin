import {unsafePanelText} from './browserPanelAction';

export type TreeQuery=Readonly<{mode:'find'|'path';names:readonly string[]}>;
export type VisibleRow=Readonly<{id:number;parent:number;name:string;state:'closed'|'open'|'leaf'}>;
export type TreeChoice=Readonly<{id:number;name:string;stage:'expand'|'select';depth:number;minimum:number}>;
const norm=(s:string)=>s.normalize('NFKC').toLowerCase();
function safe(s:unknown):s is string{
  return typeof s==='string'&&s.length<=80&&!/[>›/\\]/u.test(s)&&!unsafePanelText(s)&&!unsafePanelText(s.normalize('NFKC'));
}
export function validTree(q:TreeQuery,label:string){
  return !!q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).length===2&&
    Object.hasOwn(q,'mode')&&Object.hasOwn(q,'names')&&Array.isArray(q.names)&&
    (q.mode==='find'?q.names.length===1:q.mode==='path'&&q.names.length>0&&q.names.length<=8)&&
    Array.from(q.names).every(safe)&&q.names.at(-1)===label;
}
export function parseTree(goal:string){
  if(typeof goal!=='string'||goal.length>512||/[\p{C}\p{Zl}\p{Zp}]/u.test(goal))return null;
  const find=/^(?:Navigate through the file tree\. Find and click on the folder or file named|Find and click in the (?:file )?tree) "([^"]+)"\.?$/iu.exec(goal)
    ?? /^请?在(?:文件树|目录树|树状列表)中查找并点击「([^」]+)」。?$/u.exec(goal);
  const path=/^Click tree path ("[^"]+"(?: *> *"[^"]+")*)\.?$/iu.exec(goal)
    ?? /^请?点击树路径(「[^」]+」(?: *> *「[^」]+」)*)。?$/u.exec(goal);
  if(!find&&!path)return null;
  const names=find?[find[1]]:path![1].split(/ *> */u).map(s=>s.slice(1,-1));
  const label=names.at(-1)!;
  const tree:TreeQuery={mode:find?'find':'path',names};
  return validTree(tree,label)?{role:'button' as const,label,tree}:null;
}

// Preorder projection of ONLY the visible portion. A stable row id never
// changes parent, name, or relative order among its already visible peers.
export function visibleTree(raw:unknown):readonly VisibleRow[]{
  if(!Array.isArray(raw)||!raw.length||raw.length>128)throw Error('Invalid visible tree');
  const seen=new Set<number>(),stack=[0],rows:VisibleRow[]=[];
  for(const r of raw){
    if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).sort().join()!=='id,name,parent,state'||
       !Number.isSafeInteger(r.id)||r.id<=0||seen.has(r.id)||!stack.includes(r.parent)||
       typeof r.name!=='string'||!r.name||r.name.length>128||/[\p{C}]/u.test(r.name)||
       !['open','closed','leaf'].includes(r.state))throw Error('Ambiguous tree projection');
    stack.length=stack.indexOf(r.parent)+1;
    if(stack.length>8)throw Error('Tree too deep');
    seen.add(r.id);
    if(r.state==='open')stack.push(r.id);
    rows.push(Object.freeze({...r}));
  }
  return Object.freeze(rows);
}

export function afterExpansion(before:readonly VisibleRow[],opened:number,rows:readonly VisibleRow[]){
  const old=new Set(before.map(r=>r.id)),added=new Set<number>();
  let at=0,changed=false;
  for(const r of rows){
    if(!old.has(r.id)){
      if(r.parent!==opened&&!added.has(r.parent))return false;
      added.add(r.id);
      continue;
    }
    const b=before[at++];
    if(b.id!==r.id||b.parent!==r.parent||b.name!==r.name)return false;
    if(r.id===opened){
      if(b.state!=='closed'||r.state!=='open')return false;
      changed=true;
    }else if(b.state!==r.state)return false;
  }
  return changed&&at===before.length;
}

export function nextInTree(q:TreeQuery,rows:readonly VisibleRow[]):TreeChoice|undefined{
  const depth=new Map([[0,0]]);
  for(const r of rows)depth.set(r.id,depth.get(r.parent)!+1);
  const choose=(r:VisibleRow,stage:TreeChoice['stage'],minimum:number)=>{
    if(!safe(r.name))return;
    return Object.freeze({id:r.id,name:r.name,stage,depth:depth.get(r.id)!,minimum});
  };
  const unique=(name:string,parent?:number)=>{
    const hits=rows.filter(r=>(parent===undefined||r.parent===parent)&&norm(r.name)===norm(name));
    if(hits.length>1||hits.length&&hits[0].name!==name)throw Error('Ambiguous visible name');
    return hits[0];
  };
  if(q.mode==='path'){
    let parent=0;
    for(const [i,name] of q.names.entries()){
      const r=unique(name,parent);
      if(!r)return;
      if(i===q.names.length-1)return choose(r,'select',1);
      if(r.state==='leaf')return;
      if(r.state==='closed')return choose(r,'expand',q.names.length-i);
      parent=r.id;
    }
    return;
  }
  const found=unique(q.names[0]);
  if(found)return choose(found,'select',1);
  // Breadth first, then document order. Opening one sibling never requires
  // re-clicking a previous node. Each successful edge consumes one frontier.
  const node=rows.filter(r=>r.state==='closed'&&depth.get(r.id)!<8)
    .sort((a,b)=>depth.get(a.id)!-depth.get(b.id)!)[0];
  if(node&&unique(node.name,node.parent))return choose(node,'expand',2);
}
