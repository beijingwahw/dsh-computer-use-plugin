// Prediction consumes image-linked OCR and instructions only. No boxes or
// task metadata are passed into either production function.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const [dist,tasks,cache,manifest,split]=process.argv.slice(2);
const modulePath=name=>pathToFileURL(resolve(dist,'autonomy',name+(dist==='src'?'.ts':'.js'))).href;
const {parseSpanGoal}=await import(modulePath('textSpan'));
const {opticalSpan}=await import(modulePath('opticalSpan'));
const {createHash}=await import('node:crypto');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
for(const {id,width,height,image_sha256} of read(manifest).manifest){
  if(split==='dev'&&createHash('sha256').update(id).digest()[0]>=64)continue;
  const [{intent,image_id}]=read(join(tasks,id+'.json'));
  const ocr=read(join(cache,id+'.jpg.json'));
  if(ocr.sha256!==image_sha256||image_id!==id)throw Error('Misaligned input');
  const query=parseSpanGoal(intent,true)?.highlight;
  const span=query&&opticalSpan(query,ocr.blocks,width,height);
  const px=p=>[Math.round(p.x*width),Math.round(p.y*height)];
  // Matched ablation. Recover the original word boxes by their normalized
  // centers. Refuse collisions, never use a target box to break a tie.
  const words=ocr.blocks.flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words)));
  const edges=span?.wordCenters.map((point,i)=>{
    const hits=words.map(w=>w.bbox).filter(b=>
      (b.x0+b.x1)/2/width===point.x&&(b.y0+b.y1)/2/height===point.y);
    if(hits.length!==1)throw Error('Ambiguous word center');
    return [i?Math.min(width-1,hits[0].x1):hits[0].x0,px(point)[1]];
  });
  console.log(JSON.stringify({id,parsed:!!query,caret:span?[px(span.start),px(span.end)]:null,
    edges:edges??null,centers:span?span.wordCenters.map(px):null}));
}
