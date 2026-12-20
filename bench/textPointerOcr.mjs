// Cache only OCR derived from the supplied frames. No access to the answer file.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createWorker} from 'tesseract.js';
import sharp from 'sharp';
import assert from 'node:assert/strict';

const [folder,cache,mode='11',start='0',stop='500',count='3']=process.argv.slice(2);
assert(['3','11'].includes(mode)&&Number.isInteger(+count)&&+count>=1&&+count<=6);
assert(+start>=0&&+start<+stop&&+stop<=500);
const scale=mode==='11'?2:1;
const dir=join(cache,mode);
mkdirSync(dir,{recursive:true});
let next=Number(start);
async function run(){
 const worker=await createWorker('eng');
 try{
  await worker.setParameters({tessedit_pageseg_mode:mode});
  while(next<+stop){
   const id=String(next++).padStart(4,'0');
   const target=join(dir,id+'.json');
   const png=readFileSync(join(folder,id+'.png'));
   const image=createHash('sha256').update(png).digest('hex');
   if(existsSync(target)){
    const row=JSON.parse(readFileSync(target,'utf8'));
    assert(row.image===image&&row.scale===scale&&row.mode===mode);
    continue;
   }
   assert(png.readUInt32BE(16)===1024&&png.readUInt32BE(20)===768);
   const input=scale===1?png:await sharp(png).resize(2048,1536).png().toBuffer();
   const {data}=await worker.recognize(input,{},{blocks:true});
   const blocks=data.blocks.map(b=>({paragraphs:b.paragraphs.map(p=>({lines:p.lines.map(l=>({
    bbox:l.bbox,words:l.words.map(w=>({text:w.text,bbox:w.bbox,confidence:w.confidence,
     symbols:w.symbols.map(s=>({text:s.text,bbox:s.bbox}))}))
   }))}))}));
   writeFileSync(target,JSON.stringify({mode,scale,image,blocks}),{flag:'wx'});
   if(+id%20===0)console.log(id,blocks.length);
  }
 }finally{await worker.terminate()}
}
await Promise.all(Array.from({length:+count},run));
