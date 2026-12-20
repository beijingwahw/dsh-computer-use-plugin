import type { FieldKind, fieldRoles } from './browserFields';

/** Viewport CSS pixels. A point is valid only for the bound document, button
 * and layout it came from. No node ids or unrelated page text leave the driver. */
export type ButtonPoint = Readonly<{
  x: number; y: number; width: number; height: number; peer?: number; peers?: readonly number[];
}>;

type Box = { x: number; y: number; w: number; h: number };
export function buttonPoint(raw: unknown, box: Box, index?: number, count = 0, layered = false): ButtonPoint {
  const invalid = () => { throw new Error('Invalid browser point'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const { x, y, width, height, peer, peers } = raw as ButtonPoint;
  if (![x,y,width,height].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100000) ||
      width < 7 || height < 7 || x < 3 || y < 3 || x+3 >= width || y+3 >= height ||
      !(x-3 >= box.x*width-1e-6 && y-3 >= box.y*height-1e-6 &&
        x+3 < (box.x+box.w)*width-1e-6 && y+3 < (box.y+box.h)*height-1e-6)) return invalid();
  if (peers !== undefined) {
    if (!layered || peer !== undefined || !Array.isArray(peers) || peers.length < 2 || peers.length >= count ||
        !Number.isSafeInteger(count) || count > 8 || index === undefined || !Number.isSafeInteger(index) ||
        index < 0 || index >= count) return invalid();
    const ids = Array.from(peers);
    if (ids.some((n,i) => !Number.isSafeInteger(n) || n < 0 || n >= count || n === index ||
        i > 0 && ids[i-1] >= n)) return invalid();
    return Object.freeze({ x, y, width, height, peers: Object.freeze(ids) });
  }
  if (peer === undefined) {
    if (Math.abs(x-(box.x+box.w/2)*width) > 0.500001 ||
        Math.abs(y-(box.y+box.h/2)*height) > 0.500001) return invalid();
  } else if (!Number.isSafeInteger(peer) || index === undefined || !Number.isSafeInteger(index) ||
             !Number.isSafeInteger(count) || count > 8 || index < 0 || index >= count ||
             peer === index || peer < 0 || peer >= count) {
    return invalid();
  }
  return Object.freeze({ x, y, width, height, ...(peer !== undefined ? { peer } : {}) });
}

/** No AX fallback to the document's text or an arbitrary related node. */
export function matchesAccessibleButton(nodes: unknown, id: number, label: string, role: 'button' | 'option' | 'menuitem' | 'treeitem' | 'listitem' | 'tab' | 'tabpanel' | 'region' | 'dialog' | 'alertdialog' | 'slider' | 'link' | 'heading' | 'StaticText' | 'generic' | 'rowheader' | 'radio' | 'checkbox' | (typeof fieldRoles)[FieldKind] = 'button'): boolean {
  if (!Array.isArray(nodes) || nodes.length !== 1) return false;
  const n = nodes[0];
  return !!n && n.backendDOMNodeId === id && n.ignored === false && n.role?.value === role &&
    typeof n.name?.value === 'string' && n.name.value.replace(/\s+/gu, ' ').trim() === label &&
    Array.isArray(n.properties) && n.properties.every((p: {name?: string; value?: {value?: unknown}}) =>
      typeof p?.name === 'string' && (!['disabled','busy','hidden',...(role !== 'button' ? ['readonly'] : [])].includes(p.name) || p.value?.value === false));
}

// Enumerate horizontal spans bounded by edges, then subtract the union of
// intersecting vertical intervals. At most seven blockers, independent of
// viewport size. Work on half-open intervals of integer CSS pixels.
const clearRegions = String.raw`(r,blockers,cx,cy) => {
  const [left,top,right,bottom]=[r.left,r.top,r.right,r.bottom].map(Math.ceil);
  const boxes=blockers.map(el=>{
    const b=el.getBoundingClientRect();
    return [b.left,b.top,b.right,b.bottom].map(Math.ceil);
  }).sort((a,b)=>a[1]-b[1]);
  const starts=new Set([left,...boxes.map(b=>b[2])]);
  const ends=new Set([right,...boxes.map(b=>b[0])]);
  const points=new Map();
  for(const l of starts) for(const u of ends){
    if(l<left || u>right || u-l<7) continue;
    let t=top;
    const gap=v=>{
      const span=Math.min(u-l,v-t);
      if(span<7) return;
      const x=Math.round((l+u-1)/2),y=Math.round((t+v-1)/2),key=x+','+y;
      if(!points.has(key) || points.get(key).span<span)
        points.set(key,{x,y,span,distance:(x-cx)**2+(y-cy)**2});
    };
    for(const [x0,y0,x1,y1] of boxes){
      if(x0>=u || x1<=l || y1<=t || y0>=bottom) continue;
      gap(y0);
      t=Math.max(t,y1);
    }
    gap(bottom);
  }
  return [...points.values()].sort((a,b)=>b.span-a.span || a.distance-b.distance || a.y-b.y || a.x-b.x);
}`;

// Top-level isolated world. Prefer the center. Only explicitly requested,
// co-bound siblings can explain occlusion. Test every integer in a 7x7 patch.
export const buttonPointSource = String.raw`(el,r,steps,clean,layered=false) => {
  const cx=Math.round(r.x+r.width/2), cy=Math.round(r.y+r.height/2);
  const viewport={width:innerWidth,height:innerHeight};
  const inside=(x,y)=>x-3>=r.left && y-3>=r.top && x+3<r.right && y+3<r.bottom;
  const visit=(x,y,accept)=>{
    if (!inside(x,y)) return false;
    for(let dy=-3;dy<=3;dy++) for(let dx=-3;dx<=3;dx++){
      const top=document.elementFromPoint(x+dx,y+dy);
      if (!top || !el.contains(top) && !accept(top,x+dx,y+dy)) return false;
    }
    return true;
  };
  if(layered && steps){
    const covers=new Map();
    const explain=(top,x,y)=>{
      const stack=document.elementsFromPoint(x,y);
      if(stack[0]!==top || stack.length>64) return false;
      for(const node of stack){
        if(el.contains(node)) return true;
        const button=node.closest('button');
        if(!button || button.parentElement!==el.parentElement) return false;
        const at=steps.findIndex(s=>s.label===clean(button.innerText));
        if(at<0 || covers.has(at) && covers.get(at)!==button) return false;
        covers.set(at,button);
      }
      return false;
    };
    if(!visit(cx,cy,explain)) return null;
    if(!covers.size) return {point:{...viewport,x:cx,y:cy}};
    // A proposed gap can itself reveal a blocker outside the center.
    // Re-solve only after adding a new bound sibling. A foreign layer
    // vetoes the search. No mouse input is used for these probes.
    let probes=0;
    while(probes<16){
      const ids=[...covers.keys()].sort((a,b)=>a-b);
      const buttons=ids.map(i=>covers.get(i));
      const choices=(${clearRegions})(r,buttons,cx,cy);
      for(const {x,y} of choices){
        if(++probes>16) return null;
        let blocked=false;
        if(!visit(x,y,(top,px,py)=>{
          blocked=true;
          return explain(top,px,py);
        })) return null;
        if(!blocked) return {point:{...viewport,x,y,
          ...(ids.length===1?{peer:ids[0]}:{peers:ids})},covers:buttons};
        if(covers.size>ids.length) break;
      }
      if(covers.size===ids.length) return null;
    }
    return null;
  }
  let peer, index;
  const center=visit(cx,cy,(top,x,y)=>{
    if (!steps) return false;
    const cover=top.closest('button');
    if (!cover || cover===el || cover.parentElement!==el.parentElement || peer && peer!==cover) return false;
    const at=steps.findIndex(s=>s.label===clean(cover.innerText));
    if (at<0) return false;
    // There must be no third layer between the target and the known button.
    const stack=document.elementsFromPoint(x,y);
    const lower=stack.find(node=>!cover.contains(node));
    if (!lower || !el.contains(lower)) return false;
    peer=cover; index=at;
    return true;
  });
  if (!center) return null;
  if (!peer) return {point:{...viewport,x:cx,y:cy}};
  const b=peer.getBoundingClientRect();
  const choices=[];
  for (const [l,t,u,v] of [
    [r.left,r.top,b.left,r.bottom],[b.right,r.top,r.right,r.bottom],
    [r.left,r.top,r.right,b.top],[r.left,b.bottom,r.right,r.bottom]
  ]) {
    const x0=Math.ceil(l),x1=Math.ceil(u)-1,y0=Math.ceil(t),y1=Math.ceil(v)-1;
    const span=Math.min(x1-x0,y1-y0);
    if (span<7) continue;
    const x=Math.round((x0+x1)/2),y=Math.round((y0+y1)/2);
    choices.push({x,y,span,distance:(x-cx)**2+(y-cy)**2});
  }
  choices.sort((a,b)=>b.span-a.span || a.distance-b.distance);
  for (const {x,y} of choices) {
    if (visit(x,y,()=>false)) return {point:{...viewport,x,y,peer:index},peer};
  }
  return null;
}`;
