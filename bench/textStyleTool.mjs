// Replay actual packaged tool calls with frozen, local PNG capture responses.
// The fixture adapter never dispatches physical input.
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [dist,frames,manifest,partition='0',count='1']=process.argv.slice(2);
const load=p=>import(pathToFileURL(resolve(dist,p)).href);
const {createFindTextTool}=await load('tools/textTools.js');
const adapter=await load('physicalBackend.js');
const {disposeOcr}=await load('textReader.js');
const find=createFindTextTool({ocrLang:'eng',enableOcr:true,enableInteractivityProbe:true});
const input=readFileSync(manifest,'utf8').trim().split(/\r?\n/).map(r=>JSON.parse(r));
try{
 for(const [index,{id,goal,frame}] of input.entries()){
  if(index%Number(count)!==Number(partition))continue;
  const buf=readFileSync(join(frames,id+'.png'));
  assert.equal(createHash('sha256').update(buf).digest('hex'),frame);
  const w=buf.readUInt32BE(16),h=buf.readUInt32BE(20);
  let captures=0;
  adapter._setAdapterForTests({
    async takeScreenshot(opts){
      assert.equal(opts.format,'png');
      assert.equal(opts.maxWidth,1600);
      assert.equal(opts.region,undefined);
      captures++;
      return {ok:true,value:{transport:'base64',name:'',size:buf.length,shape:[h,w,3],dtype:'uint8',stride:w*3,
        format:'PNG',width:w,height:h,captured_at:1,image_base64:buf.toString('base64'),
        dhash:null,phash:null,region_dhash:null,unchanged:false,frame_id:null}};
    }
  });
  const reply=JSON.parse(await find.execute({keyword:goal,selection:true}));
  assert.ok(reply.state_anchor && [0,1].includes(reply.state_anchor.matches));
  const span=reply.state_anchor.selection;
  assert.ok(captures<=1 && (!span||captures===1&&reply.state_anchor.verified===false));
  console.log(JSON.stringify({id,captures,frame,span:span?[span.start,span.end]:null}));
 }
}finally{
 adapter._setAdapterForTests(null);
 await disposeOcr();
}
