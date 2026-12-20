// Matched OCR and pixels at native resolution. No expected endpoint or
// selection subtype enters the production parser or resolver.
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';
const [prior,dist,root,cache,sample]=process.argv.slice(2);
const digest=b=>createHash('sha256').update(b).digest('hex');
const load=(folder,n)=>import(pathToFileURL(resolve(folder,'autonomy',n+'.js')).href);
const models=await Promise.all([prior,dist].map(async folder=>({
  parse:(await load(folder,'textSpan')).parseSpanGoal,
  locate:(await load(folder,'opticalSpan')).opticalSpan
})));
const docs=JSON.parse(readFileSync(sample,'utf8'));
assert.equal(docs.length,256);
assert.equal(new Set(docs.map(r=>r.id)).size,256);
for(const {id,jpg,json} of docs){
  assert.match(id,/^[a-f0-9-]{36}$/);
  const frame=readFileSync(join(root,'images',id+'.jpg'));
  const tasks=readFileSync(join(root,'tasks',id+'.json'));
  const ocr=readFileSync(join(cache,id+'.jpg.json'));
  assert.equal(digest(frame),jpg[2]);
  assert.equal(digest(tasks),json[2]);
  const {blocks,sha256}=JSON.parse(ocr);
  assert.equal(sha256,jpg[2]);
  const frozen=digest(JSON.stringify(blocks));
  const goals=JSON.parse(tasks).map(t=>t.intent);
  assert.equal(goals.length,10);
  const {data:rgb,info:{width,height}}=await sharp(frame).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const px=p=>[Math.round(p.x*width),Math.round(p.y*height)];
  const predict=({parse,locate},goal)=>{
    const q=parse(goal,true)?.highlight;
    const span=q&&locate(q,blocks,width,height,rgb);
    return {kind:q?.kind??null,caret:span?[px(span.start),px(span.end)]:null};
  };
  const pairs=goals.map(goal=>models.map(m=>predict(m,goal)));
  assert.equal(digest(JSON.stringify(blocks)),frozen);
  console.log(JSON.stringify({id,width,height,ocr:frozen,pairs}));
}
