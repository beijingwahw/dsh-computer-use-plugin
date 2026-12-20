// Each run covers a half-open interval in block text. Only a measured run
// may satisfy a style constraint. OCR and the browser produce these separately.
export type StyledRun={start:number;end:number;styles:string[]};
type Marked={text:string;kind:string;runs?:StyledRun[]};
const flags=['bold','italic','underline','strike','red','green','blue','colored','cyan-bg','yellow-bg'];
export function validStyle(s:string){
  const parts=s.split(' ');
  return parts.length<=3&&new Set(parts).size===parts.length&&parts.every(k=>flags.includes(k))&&
    parts.filter(k=>['red','green','blue','colored'].includes(k)).length<=1&&parts.filter(k=>k.endsWith('-bg')).length<=1;
}

export function styleConstraint(s:string){
  const zh:Record<string,string>={'加粗':'bold','粗体':'bold','斜体':'italic','下划线':'underline','删除线':'strike',
    '红色':'red','蓝色':'blue','绿色':'green','彩色':'colored','黄色高亮':'yellow-bg','青色高亮':'cyan-bg'};
  const en:Record<string,string>={underlined:'underline','crossed-out':'strike',strikethrough:'strike',
    italicized:'italic',bolded:'bold',coloured:'colored'};
  const name=s.toLowerCase().replace(/^(cyan|yellow) highlight$/u,'$1-bg').split(/ |且/u)
    .map(k=>Object.hasOwn(zh,k)?zh[k]:Object.hasOwn(en,k)?en[k]:k).join(' ');
  return validStyle(name)?name:null;
}

export function styledRange(doc:readonly Marked[],query:{anchor:string;value:string;scope:number;index:number},optical:boolean){
  if(!validStyle(query.anchor))return null;
  const needed=query.anchor.split(' ');
  const candidates:{start:{block:number;offset:number};end:{block:number;offset:number}}[]=[];
  let paragraph=0;
  for(const [block,b] of doc.entries()){
    if(b.kind!=='paragraph')continue;
    paragraph++;
    if(query.scope&&paragraph!==query.scope)continue;
    let last=0;
    const spans:{start:number;end:number}[]=[];
    for(const run of b.runs??[]){
      const {start,end,styles}=run;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<last||end<=start||end>b.text.length||
         !Array.isArray(styles))return null;
      last=end;
      if(!needed.every(k=>styles.includes(k)))continue;
      const prior=spans.at(-1);
      if(prior&&!b.text.slice(prior.end,start).trim())prior.end=end;
      else spans.push({start,end});
    }
    for(const span of spans){
      const raw=b.text.slice(span.start,span.end),text=raw.trim();
      if(!text)continue;
      const offset=span.start+raw.length-raw.trimStart().length;
      const term=query.value;
      const add=(i:number,len:number)=>candidates.push({start:{block,offset:offset+i},end:{block,offset:offset+i+len}});
      if(!term)add(0,text.length);
      else{
        const key=optical?term.toLowerCase():term;
        const where=optical?text.toLowerCase():text;
        if(where.length!==text.length||key.length!==term.length)continue;
        let pos=-1;
        while((pos=where.indexOf(key,pos+1))!==-1){
          add(pos,key.length);
          if(candidates.length>99)return null;
        }
      }
    }
  }
  return query.index?candidates[query.index-1]??null:candidates.length===1?candidates[0]:null;
}
