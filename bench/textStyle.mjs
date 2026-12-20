import sharp from 'sharp';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [dist,root,cache,manifest]=process.argv.slice(2);
const load=n=>import(pathToFileURL(resolve(dist,'autonomy',n+(dist==='src'?'.ts':'.js'))).href);
const {parseSpanGoal}=await load('textSpan');
const {opticalSpan}=await load('opticalSpan');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
for(const {id,width,height,image_sha256} of read(manifest).manifest){
  const [{intent,image_id}]=read(join(root,'tasks',id+'.json'));
  const {blocks,sha256}=read(join(cache,id+'.jpg.json'));
  if(id!==image_id||sha256!==image_sha256)throw Error('OCR source mismatch');
  const q=parseSpanGoal(intent,true)?.highlight;
  let pixels;
  if(q?.kind==='style'){
    const bytes=readFileSync(join(root,'images',id+'.jpg'));
    if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Frame changed');
    pixels=await sharp(bytes).removeAlpha().raw().toBuffer();
  }
  const span=q&&opticalSpan(q,blocks,width,height,pixels);
  const px=p=>[Math.round(p.x*width),Math.round(p.y*height)];
  console.log(JSON.stringify({id,kind:q?.kind??null,caret:span?[px(span.start),px(span.end)]:null}));
}
