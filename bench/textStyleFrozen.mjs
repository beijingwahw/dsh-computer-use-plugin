// Read OCR only from unstyled frames. Both sides of a pair share the same
// text, word boxes and recognizer metadata. Only the RGB tensor changes.
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createWorker} from 'tesseract.js';
import sharp from 'sharp';
const [dist,frames,manifest]=process.argv.slice(2);
const load=n=>import(pathToFileURL(resolve(dist,'autonomy',n+'.js')).href);
const {parseSpanGoal}=await load('textSpan');
const {opticalSpan}=await load('opticalSpan');
const digest=data=>createHash('sha256').update(data).digest('hex');
const rows=readFileSync(manifest,'utf8').trim().split(/\r?\n/).map(l=>JSON.parse(l));
const index=new Map(rows.map(r=>[r.id,r]));
const cache=new Map();
const read=({id,frame})=>{
  const buf=readFileSync(join(frames,id+'.png'));
  assert.equal(digest(buf),frame);
  return buf;
};
const worker=await createWorker('eng');
try{
  await worker.setParameters({tessedit_pageseg_mode:'3'});
  for(const row of rows){
    const {id,goal,frame}=row;
    const neutral=index.get(id.replace(/-[^-]+$/,'-none'));
    if(!cache.has(neutral.frame)){
      const {data}=await worker.recognize(read(neutral),{},{blocks:true});
      cache.set(neutral.frame,data.blocks);
    }
    const blocks=cache.get(neutral.frame);
    const ocr=digest(JSON.stringify(blocks));
    const q=parseSpanGoal(goal,true)?.highlight;
    assert.equal(q.kind,'style');
    const {data,info:{width,height}}=await sharp(read(row)).removeAlpha().raw().toBuffer({resolveWithObject:true});
    assert.equal(opticalSpan(q,blocks,width,height),null);
    const span=opticalSpan(q,blocks,width,height,data);
    assert.equal(digest(JSON.stringify(blocks)),ocr);
    console.log(JSON.stringify({id,frame,ocr,neutral:neutral.frame,span:span?[span.start,span.end]:null}));
  }
}finally{await worker.terminate()}
