import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';

const [dist,folder,cache,inputs,mode='11']=process.argv.slice(2);
const load=p=>import(pathToFileURL(resolve(dist,p)).href);
const {parsePointer,resolvePointer}=await load('autonomy/textPointer.'+(dist==='src'?'ts':'js'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const seen=new Set();
for(const line of readFileSync(inputs,'utf8').trim().split(/\r?\n/)){
 const input=JSON.parse(line);
 assert.deepEqual(Object.keys(input).sort(),['goal','id','image']);
 const {id,goal,image}=input;
 assert(/^pbt_\d{4}$/.test(id)&&!seen.has(id));
 seen.add(id);
 const frame=readFileSync(join(folder,id.slice(4)+'.png'));
 assert.equal(sha(frame),image);
 const data=readFileSync(join(cache,mode,id.slice(4)+'.json'));
 const row=JSON.parse(data),q=parsePointer(goal);
 assert.equal(row.image,image);
 assert.equal(row.mode,mode);
 assert.equal(row.scale,mode==='11'?2:1);
 const w=1024*row.scale,h=768*row.scale;
 const rgb=q?await sharp(frame).resize(w,h).removeAlpha().raw().toBuffer():null;
 const out=q&&resolvePointer(q,row.blocks,w,h,rgb);
 console.log(JSON.stringify({id,image,ocr:sha(data),parsed:!!q,out}));
}
