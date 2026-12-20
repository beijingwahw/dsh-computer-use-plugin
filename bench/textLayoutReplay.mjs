// Compare two unpacked plugins on identical frames. Only the current frame
// and instruction are given to the resolver. No receipt values are logged.
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createWorker} from 'tesseract.js';
import sharp from 'sharp';
import assert from 'node:assert/strict';

const [prior,dist,folder,manifest,cache,shard='0',count='1']=process.argv.slice(2);
const load=(dir,name)=>import(pathToFileURL(resolve(dir,'autonomy',name+(dir==='src'?'.ts':'.js'))).href);
const releases=await Promise.all([prior,dist].map(dir=>load(dir,'textPointer')));
const {documentInk,documentMode,reconcileFields}=await load(dist,'documentFields');
const workers=new Map();
const sha=v=>createHash('sha256').update(v).digest('hex');
async function ocr(png,raw,image,w,h,plan){
  const {scale,mode,ink}=plan;
  const width=w*scale,height=h*scale;
  const name=join(cache,image+'-'+mode+'-'+scale+'-'+Number(ink)+'.json');
  if(!existsSync(name)){
    const imageData=ink?sharp(documentInk(raw,w,h),{raw:{width:w,height:h,channels:1}}).resize(width,height).blur(1.1):sharp(png).resize(width,height);
    const input=scale===1?png:await imageData.png().toBuffer();
    if(!workers.has(mode)){
      const worker=await createWorker('eng');
      workers.set(mode,worker);
      await worker.setParameters({tessedit_pageseg_mode:mode});
    }
    const {data}=await workers.get(mode).recognize(input,{},{blocks:true});
    const blocks=data.blocks.map(b=>({paragraphs:b.paragraphs.map(p=>({lines:p.lines.map(l=>({
      bbox:l.bbox,words:l.words.map(w=>({text:w.text,bbox:w.bbox,confidence:w.confidence,
      symbols:w.symbols.map(s=>({text:s.text,bbox:s.bbox}))}))
    }))}))}));
    writeFileSync(name,JSON.stringify({image,width,height,scale,mode,ink,blocks}),{flag:'wx'});
  }
  const bytes=readFileSync(name);
  const {blocks,...props}=JSON.parse(bytes);
  assert.deepEqual(props,{image,width,height,scale,mode,ink});
  return {blocks,width,height,hash:sha(bytes),plan};
}
const inputs=JSON.parse(readFileSync(manifest,'utf8'));
assert(+count>=1&&+shard>=0&&+shard<+count);
mkdirSync(cache,{recursive:true});
try{
 for(const [index,item] of inputs.entries()){
  if(index%+count!==+shard)continue;
  const {id,image,goals}=item;
  assert.deepEqual(Object.keys(item).sort(),['goals','id','image']);
  assert(id===index&&typeof image==='string'&&goals.every(v=>typeof v==='string'));
  const png=readFileSync(join(folder,String(id).padStart(4,'0')+'.png'));
  assert(sha(png)===image);
  const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
  const raw=await sharp(png).removeAlpha().raw().toBuffer();
  const standard={mode:'11',scale:2,ink:false};
  const old=await ocr(png,raw,image,w,h,standard);
  const special=goals.some(s=>releases[1].parsePointer(s)?.field);
  const current=special?await ocr(png,raw,image,w,h,documentMode(raw,w,h)):old;
  const pixels=special?null:await sharp(png).resize(2*w,2*h).removeAlpha().raw().toBuffer();
  const predict=(model,goal,source)=>{
    const q=model.parsePointer(goal);
    const out=q&&model.resolvePointer(q,source.blocks,source.width,source.height,pixels??undefined,source.plan.ink);
    return {parsed:!!q,out};
  };
  const rows=goals.map(goal=>{
    const a=predict(releases[0],goal,old),b=predict(releases[1],goal,old),c=predict(releases[1],goal,current);
    const fused=special&&!current.plan.ink?{parsed:c.parsed,out:reconcileFields(c.out,b.out)}:c;
    return [a,b,c,fused];
  });
  console.log(JSON.stringify({id,image,hashes:[old.hash,current.hash],plan:current.plan,rows}));
 }
}finally{await Promise.all([...workers.values()].map(w=>w.terminate()))}
