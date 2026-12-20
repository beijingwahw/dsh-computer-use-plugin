// Field names and permitted final buttons for repeated form rows.
// This contract contains no DOM selectors or field values.
export type SearchRows = {
  aliases:readonly (readonly string[])[];
  buttons:readonly string[];
  untitled:boolean;
};
export type RowBinding = Readonly<{
  side:'left'|'right'|'above'|'below';
  labels:readonly string[];
  associated:readonly boolean[];
  titled:boolean;
  button:string;
  aliasCount:number;
}>;

const sideNames=['left','right','above','below'] as const;
const canonical=(s:string)=>s.normalize('NFKC').toLowerCase();
const record=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==='object' && !Array.isArray(v);
const unique=(items:string[])=>new Set(items.map(canonical)).size===items.length;

export function validRows(rows:SearchRows,names:string[],button:string,valid:(s:unknown)=>boolean,search=true){
  if(!record(rows) || Object.keys(rows).length!==3 || typeof rows.untitled!=='boolean' ||
    names.length<2 || names.length>8 || !Array.isArray(rows.aliases) || rows.aliases.length!==names.length ||
    !Array.isArray(rows.buttons) || rows.buttons.length>3)return false;
  const all=[...names];
  for(const group of rows.aliases){
    if(!Array.isArray(group) || group.length>3)return false;
    for(const label of group){
      if(!valid(label))return false;
      all.push(label);
    }
  }
  for(const verb of [button,...rows.buttons]){
    if(typeof verb!=='string' || search && !/^(?:Search|Find|Submit|Go!?|查询|搜索|查找|提交)$/i.test(verb))return false;
    all.push(verb);
  }
  return unique(all);
}

export function parseRows(v:unknown,names:string[],button:string,valid:(s:unknown)=>boolean):SearchRows|null {
  if(!record(v) || Object.keys(v).length!==3 || !record(v.aliases) ||
      Object.keys(v.aliases).some(k=>!names.includes(k)) || typeof v.untitled!=='boolean' ||
      !Array.isArray(v.buttons))return null;
  const aliases=v.aliases;
  const groups=names.map(k=>Object.hasOwn(aliases,k)?aliases[k]:[]);
  const rows={aliases:groups,buttons:v.buttons,untitled:v.untitled} as SearchRows;
  return validRows(rows,names,button,valid)?rows:null;
}

// The isolated page returns only bounded indices and booleans. Reconstruct
// the exact captions from the host contract for policy and AX checks.
// A null witness is allowed only on the original titled table path.
export function rowBinding(rows:SearchRows,names:string[],button:string,raw:unknown):RowBinding|undefined {
  if(raw===null)return undefined;
  const bad=():never=>{throw new Error('Invalid search row binding');};
  if(!record(raw) || Object.keys(raw).length!==4 || !Array.isArray(raw.slots) ||
      raw.slots.length!==names.length || typeof raw.titled!=='boolean' || !raw.titled && !rows.untitled ||
      typeof raw.button!=='number' || !Number.isSafeInteger(raw.button) || raw.button<0 || raw.button>rows.buttons.length ||
      typeof raw.side!=='number' || !Number.isSafeInteger(raw.side) || raw.side<0 || raw.side>=sideNames.length)return bad();
  const labels:string[]=[], associated:boolean[]=[];
  let aliasCount=0;
  for(const [i,slot] of raw.slots.entries()){
    if(!Array.isArray(slot) || slot.length!==3)return bad();
    const [n,suffix,linked]=slot;
    if(!Number.isSafeInteger(n) || n<0 || n>rows.aliases[i].length ||
       !['',':','：'].includes(suffix) || typeof linked!=='boolean')return bad();
    if(n)aliasCount++;
    labels.push((n?rows.aliases[i][n-1]:names[i])+suffix);
    associated.push(linked);
  }
  return Object.freeze({side:sideNames[raw.side],titled:raw.titled,button:raw.button?rows.buttons[raw.button-1]:button,
    labels:Object.freeze(labels),associated:Object.freeze(associated),aliasCount});
}
