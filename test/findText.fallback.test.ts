import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import * as backend from '../src/physicalBackend.ts';
import * as textReader from '../src/textReader.ts';
import { createFindTextTool } from '../src/tools/textTools.ts';
import type { Config } from '../src/config.ts';

const digest = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const image = () => sharp({ create: { width: 600, height: 480, channels: 3, background: '#ffffff' } }).png().toBuffer();
const screenshot = (buf: Buffer) => ({ ok: true as const, value: {
  transport: 'base64', name: '', size: buf.length, shape: [480, 600, 3], dtype: 'uint8', stride: 1800,
  format: 'PNG', width: 600, height: 480, captured_at: 1, image_base64: buf.toString('base64'),
  dhash: null, phash: null, region_dhash: null, unchanged: false, frame_id: null,
} });
const l2 = (name: string, rect = { x: 0.1, y: 0.1, width: 0.2, height: 0.05 }, score = 0.9) =>
  ({ source: 'L2-ocr', role: 'text', name, rect, score });
const receipt = (buf: Buffer, elements: Array<Record<string, unknown>>) => ({
  image_sha256: digest(buf), width: 600, height: 480, elements,
});
const config = { ocrLang: 'eng', enableInteractivityProbe: false, enableElementIdMode: false } as Config;

function fakeOcr(elements: Array<Record<string, unknown>>): void {
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true as const, value: {
      funnel_depth: 'L2', fault: null, elements, captured_at: 1, l3_invoked: false,
    } }),
  } as never);
}

afterEach(async () => {
  backend._setAdapterForTests(null);
  textReader._setServerOcrFailedAt_forTest(0);
  textReader._setWorkerFactory_forTest(null);
  await textReader.disposeOcr();
});

test('same-frame batch keeps nulls and request order while sharing both OCR passes',async()=>{
  const png=await image();
  let captures=0,changed=false;
  const reads:string[]=[];
  backend._setAdapterForTests({takeScreenshot:async()=>{captures++;return screenshot(png)}} as never);
  textReader._setWorkerFactory_forTest(async()=>{
    let mode='';
    return {
      async setParameters(params){mode=String(params.tessedit_pageseg_mode)},
      async recognize(input){
        const k=mode==='6'?1:2;
        reads.push(mode);
        assert.equal((await sharp(input as Buffer).metadata()).width,600*k);
        const make=(text:string,x:number,y:number)=>({text,bbox:{x0:x*k,x1:(x+45)*k,y0:y*k,y1:(y+10)*k}});
        const words=[make('Total',40,50),make('$724.05',changed?320:220,50),
          make('PRIVATE',100,100),make('Tax',40,170),make('66.50',220,170)];
        return {data:{confidence:95,text:'$724.05 PRIVATE',blocks:[{paragraphs:[{lines:[{bbox:words[0].bbox,words}]}]}]}};
      },
      async terminate(){}
    };
  });
  const tool=createFindTextTool({...config,enableInteractivityProbe:true});
  const batch={keyword:'Box the total',pointer:true,additional_pointers:['框出小计','Before "PRIVATE"','框出税额','框出总计']};
  const reply=await tool.execute(batch);
  assert.ok(!/PRIVATE|724\.05|66\.50/u.test(reply));
  const a=JSON.parse(reply).state_anchor;
  assert.equal(captures,1);
  assert.deepEqual(reads,['6','11']);
  assert.equal(a.verified,false);
  assert.equal(a.matches,4);
  assert.equal(a.pointers.length,5);
  assert.equal(a.pointers[1],null);
  assert.deepEqual(a.pointers[2],{point:{x:100/600,y:105/480}});
  assert.ok(a.pointers[0].box.x0<220/600&&a.pointers[3].box.y0>150/480);
  assert.deepEqual(a.pointers[0],a.pointers[4]);
  changed=true;
  const b=JSON.parse(await tool.execute(batch)).state_anchor;
  assert.ok(b.pointers[0].box.x0>300/600);
  assert.equal(captures,2);
  assert.deepEqual(reads,['6','11','6','11']);
  const c=JSON.parse(await tool.execute({keyword:'Before "PRIVATE"',pointer:true,additional_pointers:Array(7).fill('After "PRIVATE"')})).state_anchor;
  assert.equal(c.matches,8);
  assert.equal(captures,3);
  assert.deepEqual(reads,['6','11','6','11','11']);
});

test('reject invalid batches before any screenshot or fallback and never return partial results',async()=>{
  let captures=0;
  const png=await image();
  backend._setAdapterForTests({takeScreenshot:async()=>{captures++;return screenshot(png)}} as never);
  const tool=createFindTextTool(config);
  const valid={keyword:'框出总计',pointer:true,additional_pointers:['框出小计']};
  for(const bad of [{...valid,pointer:false},{...valid,selection:true},{...valid,keyword:'Unsupported'},
    ...[[],['   '],['Unsupported'],['框出税额','Broken'],['x'.repeat(481)],Array(8).fill('框出小计')].map(additional_pointers=>({...valid,additional_pointers}))]){
    const r=JSON.parse(await tool.execute(bad));
    assert.equal(r.status,'FAILED');
    assert.equal(captures,0);
  }
  await assert.rejects(async()=>tool.execute({...valid,additional_pointers:[1]} as never),{code:'INVALID_ARGS'});
  assert.equal(captures,0);
  let count=0;
  textReader._setWorkerFactory_forTest(async()=>({
    async recognize(){
      if(++count===2)throw new Error('PRIVATE OCR');
      return {data:{text:'PRIVATE',confidence:90,blocks:[]}};
    },
    async terminate(){}
  }));
  const result=await tool.execute(valid);
  assert.equal(JSON.parse(result).status,'FAILED');
  assert.ok(!result.includes('PRIVATE')&&!result.includes('"pointers"'));
  assert.equal(captures,1);
  assert.equal(count,2);
});

test('field estimates reconcile one capture and refuse inconsistent OCR rows without a hover',async()=>{
  const png=await image();
  let captures=0,conflict=false;
  const modes:string[]=[];
  backend._setAdapterForTests({takeScreenshot:async()=>{captures++;return screenshot(png)}} as never);
  textReader._setWorkerFactory_forTest(async()=>{
    let mode='';
    return {
      async setParameters(params){mode=String(params.tessedit_pageseg_mode)},
      async recognize(input){
        modes.push(mode);
        const k=mode==='6'?1:2,y=conflict&&k===2?150:50;
        assert.equal((await sharp(input as Buffer).metadata()).width,600*k);
        const bbox={x0:40*k,y0:y*k,x1:80*k,y1:(y+10)*k};
        const words=[{text:'Total',bbox},{text:'$724.05',bbox:{...bbox,x0:220*k,x1:260*k}}];
        return {data:{confidence:90,text:'$724.05',blocks:[{paragraphs:[{lines:[{bbox,words}]}]}]}};
      },
      async terminate(){}
    };
  });
  const tool=createFindTextTool({...config,enableInteractivityProbe:true});
  const reply=await tool.execute({keyword:'Box the total payable.',pointer:true});
  assert.equal(reply.includes('724.05'),false);
  const a=JSON.parse(reply).state_anchor;
  assert.equal(a.matches,1);
  assert.equal(a.verified,false);
  assert.ok(a.pointer.box.x0<220/600&&a.pointer.box.y1>60/480);
  conflict=true;
  assert.deepEqual(JSON.parse(await tool.execute({keyword:'框出总计',pointer:true})).state_anchor,{matches:0});
  assert.equal(captures,2);
  assert.deepEqual(modes,['6','11','6','11']);
});

test('pointer queries use one local frame and never disclose recognized text or use the interactivity probe',async()=>{
  const buf=await image();
  let captures=0,reads=0;
  backend._setAdapterForTests({
    takeScreenshot:async()=>{captures++;return screenshot(buf)}
  } as never);
  textReader._setWorkerFactory_forTest(async()=>({
    async setParameters(params){assert.equal(params.tessedit_pageseg_mode,'11')},
    async recognize(frame){
      reads++;
      const {width,height}=await sharp(frame as Buffer).metadata();
      assert.deepEqual([width,height],[1200,960]);
      const bbox={x0:120,y0:90,x1:180,y1:102};
      const words=[{text:'SECRET',bbox}];
      return {data:{confidence:95,text:'SECRET',blocks:[{paragraphs:[{lines:[{bbox,words}]}]}]}};
    },
    async terminate(){}
  }));
  const find=createFindTextTool({...config,enableInteractivityProbe:true});
  await find.execute({keyword:'Position before "SECRET"',pointer:true,selection:true});
  for(const pointer of [1,'true']){
    await assert.rejects(async()=>find.execute({keyword:'Position before "SECRET"',pointer} as never),{code:'INVALID_ARGS'});
  }
  await find.execute({keyword:'Unsupported',pointer:true});
  assert.equal(captures,0);
  const out=await find.execute({keyword:'Position before "SECRET"',pointer:true});
  assert.equal(out.includes('SECRET'),false);
  const a=JSON.parse(out).state_anchor;
  assert.equal(a.verified,false);
  assert.deepEqual(a.pointer,{point:{x:.1,y:.1}});
  assert.equal(captures,1);
  assert.equal(reads,1);
});

test('find_text selection uses one clean frame, with no hover, click or OCR text in the receipt',async()=>{
  const buf=await image();
  let captures=0,reads=0;
  backend._setAdapterForTests({
    takeScreenshot:async()=>{captures++;return screenshot(buf)}
  } as never);
  const bbox={x0:120,y0:90,x1:180,y1:102};
  textReader._setWorkerFactory_forTest(async()=>({
    async setParameters(params){assert.equal(params.tessedit_pageseg_mode,'3')},
    async recognize(frame){
      reads++;
      assert.deepEqual(frame,buf);
      const words=[{text:'PRIVATE-ARTICLE',bbox}];
      return {data:{confidence:95,text:'PRIVATE-ARTICLE',blocks:[{paragraphs:[{lines:[{bbox,words}]}]}]}};
    },
    async terminate(){}
  }));
  const find=createFindTextTool(config);
  for(const keyword of ['Click OK','', 'x'.repeat(321)])await find.execute({keyword,selection:true});
  assert.equal(captures,0);
  const result=await find.execute({keyword:'Highlight the first paragraph.',selection:true});
  const out=JSON.parse(result);
  assert.equal(result.includes('PRIVATE-ARTICLE'),false);
  assert.equal(out.state_anchor.verified,false);
  assert.equal(out.state_anchor.matches,1);
  assert.deepEqual(out.state_anchor.selection,{start:{x:.2,y:.2},end:{x:.3,y:.2}});
  assert.equal(captures,1);
  assert.equal(reads,1);
});

test('find_text fallback: full-screen hit avoids capture and tiled OCR', async () => {
  const buf = await image();
  let captures = 0;
  let ocrCalls = 0;
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true as const, value: {
      funnel_depth: 'L2', fault: null, elements: [l2('目标')], captured_at: 1, l3_invoked: false,
    } }),
    takeScreenshot: async () => { captures++; return screenshot(buf); },
    ocrImage: async () => { ocrCalls++; return { ok: true as const, value: receipt(buf, [l2('目标')]) }; },
  } as never);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '目标' }));
  assert.equal(out.state_anchor.matches, 1);
  assert.equal(captures, 0);
  assert.equal(ocrCalls, 0);
});

test('find_text fallback: zero full-screen hits use one captured frame and map tile coordinates back', async () => {
  const buf = await image();
  let captures = 0;
  const ocrSizes: Array<{ width: number; height: number }> = [];
  let ocrCall = 0;
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true as const, value: {
      funnel_depth: 'L2', fault: null, elements: [l2('unrelated')], captured_at: 1, l3_invoked: false,
    } }),
    takeScreenshot: async () => { captures++; return screenshot(buf); },
    ocrImage: async ({ imageBase64 }: { imageBase64: string }) => {
      const bytes = Buffer.from(imageBase64, 'base64');
      const meta = await sharp(bytes).metadata();
      ocrSizes.push({ width: meta.width!, height: meta.height! });
      const call = ocrCall++;
      const elements = call === 1
        ? [l2('目标', { x: 0.1, y: 0.1, width: 0.2, height: 0.05 })]
        : call === 0 ? [l2('unrelated')] : [];
      const value = { image_sha256: digest(bytes), width: meta.width!, height: meta.height!, elements };
      return { ok: true as const, value };
    },
  } as never);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '目标' }));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.matches, 1);
  assert.equal(captures, 1, 'fallback captures exactly one frame');
  assert.equal(ocrSizes[0]!.width, 600, 'first OCR is the full captured frame');
  assert.equal(ocrSizes[0]!.height, 480);
  assert.ok(ocrSizes.length > 1 && ocrSizes.length <= 10, 'bounded full-frame plus 3x3 tile OCR');
  assert.ok(ocrSizes.slice(1).every(s => s.width < 600 && s.height < 480), 'remaining OCR calls are tiles');
  assert.match(out.state_anchor.locations[0], /"目标"/);
  assert.match(out.state_anchor.locations[0], /center=\(0\./);
});

test('find_text fallback: L1 dialog ROI recovers a small button missed by full-screen and tiles', async () => {
  const buf = await image();
  let captures = 0;
  let ocrCalls = 0;
  let treeCalls = 0;
  backend._setAdapterForTests({
    getUiTree: async (args?: { source?: string; funnelCeiling?: string }) => {
      treeCalls++;
      if (args?.source === 'tree') {
        return { ok: true as const, value: {
          funnel_depth: 'L1', fault: null, captured_at: 1, l3_invoked: false,
          elements: [{
            source: 'L1-tree', role: 'window', name: 'confirmation', state: 'enabled',
            rect: { x: 0.38, y: 0.4, width: 0.22, height: 0.14 },
          }],
        } };
      }
      return { ok: true as const, value: {
        funnel_depth: 'L2', fault: null, elements: [l2('unrelated')], captured_at: 1, l3_invoked: false,
      } };
    },
    takeScreenshot: async () => { captures++; return screenshot(buf); },
    ocrImage: async ({ imageBase64 }: { imageBase64: string }) => {
      const bytes = Buffer.from(imageBase64, 'base64');
      const meta = await sharp(bytes).metadata();
      const call = ocrCalls++;
      const elements = call === 0
        ? [l2('unrelated')]
        : call === 10
          ? [l2('是(Y)', { x: 0.1, y: 0.1, width: 0.2, height: 0.05 })]
          : [];
      return { ok: true as const, value: { image_sha256: digest(bytes), width: meta.width!, height: meta.height!, elements } };
    },
  } as never);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '是(Y)' }));
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.matches, 1);
  assert.equal(captures, 1, 'ROI recovery reuses the captured frame');
  assert.equal(treeCalls, 2, 'one OCR tree probe and one L1 window-geometry probe');
  assert.equal(ocrCalls, 11, 'full frame + 3x3 tiles + one bounded dialog ROI');
  assert.match(out.state_anchor.locations[0], /"是\(Y\)"/);
  assert.match(out.state_anchor.locations[0], /center=\(0\.392, 0\.368\)/, 'ROI coordinates map back to the full frame');
});

test('find_text fallback: overlapping tile duplicates collapse to one match', async () => {
  const buf = await image();
  let ocrCall = 0;
  backend._setAdapterForTests({
    getUiTree: async () => ({ ok: true as const, value: {
      funnel_depth: 'L2', fault: null, elements: [l2('unrelated')], captured_at: 1, l3_invoked: false,
    } }),
    takeScreenshot: async () => screenshot(buf),
    ocrImage: async ({ imageBase64 }: { imageBase64: string }) => {
      const bytes = Buffer.from(imageBase64, 'base64');
      const meta = await sharp(bytes).metadata();
      const call = ocrCall++;
      const elements = call === 1
        ? [l2('目标', { x: 0.725806, y: 0.723618, width: 0.145161, height: 0.096482 })]
        : call === 2
          ? [l2('目标', { x: 0.112903, y: 0.723618, width: 0.145161, height: 0.096482 })]
          : call === 0 ? [l2('unrelated')] : [];
      return { ok: true as const, value: { image_sha256: digest(bytes), width: meta.width!, height: meta.height!, elements } };
    },
  } as never);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '目标' }));
  assert.equal(out.state_anchor.matches, 1, 'same target seen through overlapping tiles is one location');
});

test('find_text matches whitespace-split OCR words as one adjacent phrase', async () => {
  fakeOcr([
    l2('记事', { x: 0.1, y: 0.1, width: 0.04, height: 0.02 }),
    l2('本', { x: 0.145, y: 0.1, width: 0.02, height: 0.02 }),
  ]);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '记事本' }));
  assert.equal(out.state_anchor.matches, 1);
  assert.match(out.state_anchor.locations[0], /"记事 本"/);
  assert.match(out.state_anchor.locations[0], /center=\(0\.133, 0\.110\)/);
});

test('find_text does not join distant same-line words into a phrase', async () => {
  fakeOcr([
    l2('记事', { x: 0.1, y: 0.1, width: 0.04, height: 0.02 }),
    l2('本', { x: 0.3, y: 0.1, width: 0.02, height: 0.02 }),
  ]);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '记事本' }));
  assert.equal(out.state_anchor.matches, 0);
});

test('find_text does not expand a direct word hit into a longer neighboring phrase', async () => {
  fakeOcr([
    l2('文件', { x: 0.1, y: 0.1, width: 0.04, height: 0.02 }),
    l2('编辑', { x: 0.145, y: 0.1, width: 0.04, height: 0.02 }),
    l2('查看', { x: 0.19, y: 0.1, width: 0.04, height: 0.02 }),
  ]);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: '编辑' }));
  assert.equal(out.state_anchor.matches, 1);
  assert.match(out.state_anchor.locations[0], /"编辑"/);
  assert.doesNotMatch(out.state_anchor.locations[0], /文件/);
});

test('find_text phrase match starts at the first candidate word, not a later neighbor', async () => {
  fakeOcr([
    l2('a', { x: 0.1, y: 0.1, width: 0.01, height: 0.02 }),
    l2('b', { x: 0.12, y: 0.1, width: 0.01, height: 0.02 }),
    l2('c', { x: 0.14, y: 0.1, width: 0.01, height: 0.02 }),
  ]);
  const out = JSON.parse(await createFindTextTool(config).execute({ keyword: 'bc' }));
  assert.equal(out.state_anchor.matches, 1);
  assert.match(out.state_anchor.locations[0], /"b c"/);
  assert.doesNotMatch(out.state_anchor.locations[0], /"a b c"/);
});
