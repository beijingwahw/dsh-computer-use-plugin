// End-to-end OCR replay with local public fixtures only. No physical input.
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [dist,folder,manifest,part='0',count='1',mode='single']=process.argv.slice(2);
const load=file=>import(pathToFileURL(resolve(dist,file)).href);
const {createFindTextTool}=await load('tools/textTools.js');
const adapter=await load('physicalBackend.js');
const {disposeOcr,_setWorkerFactory_forTest}=await load('textReader.js');
assert(['batch','single','counted'].includes(mode));
let reads=0;
if(mode!=='single'){
 const {createWorker}=await import('tesseract.js');
 _setWorkerFactory_forTest(async(lang)=>{
   const worker=await createWorker(lang);
   const recognize=worker.recognize.bind(worker);
   worker.recognize=(...args)=>{reads++;return recognize(...args)};
   return worker;
 });
}
const {parsePointer}=await load('autonomy/textPointer.js');
const find=createFindTextTool({ocrLang:'eng',enableOcr:true,enableInteractivityProbe:true});
const tasks=JSON.parse(readFileSync(manifest,'utf8'));
assert(+part>=0&&+part<+count);
try{
 for(const [index,row] of tasks.entries()){
  if(index%+count!==+part)continue;
  assert.deepEqual(Object.keys(row).sort(),['goals','id','image']);
  const {id,image,goals}=row;
  assert(id===index);
  const png=readFileSync(join(folder,String(id).padStart(4,'0')+'.png'));
  assert.equal(createHash('sha256').update(png).digest('hex'),image);
  const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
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
  reads=0;
  if(mode==='batch'){
    assert(goals.length===5&&goals.every(k=>parsePointer(k)?.field));
    const args={pointer:true,keyword:goals[0],additional_pointers:goals.slice(1)};
    const response=JSON.parse(await find.execute(args));
    assert.equal(response.status,'SUCCESS');
    const {pointers}=response.state_anchor;
    assert.equal(captures,1);
    assert(reads===1||reads===2);
    assert.equal(pointers.length,goals.length);
    assert.deepEqual(response.state_anchor,{pointers,matches:pointers.filter(Boolean).length,verified:false});
    console.log(JSON.stringify({id,image,captures,reads,pointers}));
    continue;
  }
  const rows=[];
  for(const keyword of goals){
    captures=0;
    const response=JSON.parse(await find.execute({keyword,pointer:true})).state_anchor;
    assert.equal(captures,Number(!!parsePointer(keyword)));
    const out=response.pointer??null;
    if(out)assert.deepEqual(response,{matches:1,pointer:out,verified:false});
    else assert.deepEqual(response,{matches:0});
    rows.push({captures,out});
  }
  console.log(JSON.stringify(mode==='counted'?{id,image,rows,reads}:{id,image,rows}));
 }
}finally{
 adapter._setAdapterForTests(null);
 _setWorkerFactory_forTest(null);
 await disposeOcr();
}
