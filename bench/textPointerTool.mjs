// Run find_text through the unpacked release. One process owns one OCR worker.
// Only the frozen PNG adapter is available. Unexpected actions fail the replay.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [dist,frames,manifest,shard='0',count='1']=process.argv.slice(2);
const load=file=>import(pathToFileURL(resolve(dist,file)).href);
const reader=await load('textReader.js');
const {createFindTextTool}=await load('tools/textTools.js');
const adapter=await load('physicalBackend.js');
const {parsePointer}=await load('autonomy/textPointer.js');
const find=createFindTextTool({ocrLang:'eng',enableOcr:true,enableInteractivityProbe:true});
const inputs=readFileSync(manifest,'utf8').trim().split(/\r?\n/).map(l=>JSON.parse(l));
try{
 for(const [i,input] of inputs.entries()){
  if(i%Number(count)!==Number(shard))continue;
  assert.deepEqual(Object.keys(input).sort(),['goal','id','image']);
  const {id,goal,image}=input;
  assert(/^pbt_\d{4}$/.test(id));
  const png=readFileSync(join(frames,id.slice(4)+'.png'));
  assert.equal(createHash('sha256').update(png).digest('hex'),image);
  const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
  assert(w===1024&&h===768);
  let captures=0;
  adapter._setAdapterForTests({
   async takeScreenshot(opts){
    assert(opts.format==='png'&&opts.region===undefined&&opts.maxWidth===1600);
    captures++;
    return {ok:true,value:{transport:'base64',name:'',size:png.length,shape:[h,w,3],dtype:'uint8',stride:w*3,
      format:'PNG',width:w,height:h,captured_at:1,image_base64:png.toString('base64'),
      dhash:null,phash:null,region_dhash:null,unchanged:false,frame_id:null}};
   }
  });
  const result=JSON.parse(await find.execute({keyword:goal,pointer:true})).state_anchor;
  assert.equal(captures,Number(!!parsePointer(goal)));
  const out=result.pointer??null;
  if(out){
   assert.equal(captures,1);
   assert.deepEqual(result,{matches:1,pointer:out,verified:false});
  }else assert.deepEqual(result,{matches:0});
  console.log(JSON.stringify({id,image,captures,out}));
 }
}finally{
 adapter._setAdapterForTests(null);
 await reader.disposeOcr();
}
