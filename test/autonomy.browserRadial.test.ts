import test from 'node:test';
import assert from 'node:assert/strict';
import {Script,runInNewContext} from 'node:vm';
import {parseMenu,validMenu,menuStage,menuSteps} from '../src/autonomy/browserMenu.ts';
import {menuBinding,prepareMenu} from '../src/autonomy/browserMenuDriver.ts';
import {radialWorld} from '../src/autonomy/browserRadialWorld.ts';
import {createBrowserGoal,parseBrowserGoal} from '../src/autonomy/browserGoal.ts';
import {getSharp} from '../src/_legacyDeps.ts';
import {radialInk} from '../src/autonomy/browserRadialPixels.ts';
import {mouseSource} from '../src/autonomy/browserMouse.ts';

const goal='展开环形菜单，选择「视图」';
const query=parseMenu(goal)!;
const q=query.menu;

test('radial requires a literal leaf and explicit reveal, distinct from an ordinary opener',()=>{
  assert.doesNotThrow(()=>new Script('('+radialWorld+')'));
  for(const g of [goal,'请展开下方的径向菜单，然后点击「视图」。','Open the radial menu, then select "视图"',
    'Expand the pie menu below and click on the item labeled "视图".']){
    assert.deepEqual(parseBrowserGoal(g),query);
  }
  assert.deepEqual(q,{opener:'Expand radial menu',radial:true,items:['视图']});
  assert.equal(menuSteps(q),2);
  assert.deepEqual([0,1].map(i=>menuStage(q,i)),['open','select']);
  for(const g of ['展开环形菜单，选择「删除」','Select from menu "View"','Click "View"',
    'Expand the pie menu and select "Ｄｅｌｅｔｅ"',goal+'再提交',goal+' > 「新建」'])
    assert.ok(!parseBrowserGoal(g)?.menu?.radial);
  for(const bad of [{...q,opener:'View'},{...q,items:['a','视图']},{...q,opener:undefined},
    {...q,position:3},{...q,radial:undefined}])assert.ok(!validMenu(bad,'视图'));
});

const ink={scale:2,foreground:0xffffff,background:0x000000};
async function image(scale=1,x=26){
  const sharp=await getSharp();
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+100*scale+'" height="'+100*scale+'" viewBox="0 0 100 100">'+
    '<rect width="100" height="100" fill="#000"/><rect x="'+x+'" y="23" width="4" height="14" fill="white"/></svg>';
  return (await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64');
}

test('rendered evidence rejects occlusion, glyph displacement, poor contrast, scale and malformed images',async()=>{
  const box={x:.2,y:.2,w:.2,h:.2,point:{x:30,y:30,width:100,height:100}};
  const png=await image();
  const prior=await radialInk(box,ink,png);
  assert.ok((await radialInk(box,ink,await image(2))).indices.length>prior.indices.length);
  await assert.rejects(radialInk(box,ink,await image(3)),/viewport/);
  await assert.rejects(radialInk(box,ink,await image(1,75)),/Missing/);
  await assert.rejects(radialInk(box,ink,await image(1,32),prior),/mask/);
  await assert.rejects(radialInk(box,{...ink,foreground:0x010101},png),/Indistinguishable/);
  await assert.rejects(radialInk(box,ink,undefined),/evidence/);
  await assert.rejects(radialInk({...box,w:NaN},ink,png),/evidence/);
});

test('menu binding drains all parallel slots, including text, on a rejected pin or expired offer',async()=>{
  for(const fault of ['expired','throw','bad-id','duplicate']){
    let live=true;
    const started:number[]=[],finished:number[]=[];
    await assert.rejects(prepareMenu(q,{
      live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
      async request(){return assert.fail()},async ax(){return assert.fail()},async paint(){return assert.fail()},
      async stage(method){
        assert.equal(method,'offer');
        return {ink,stage:'open',text:q.opener,depth:3,proof:{
          kind:'button',x:.2,y:.2,w:.2,h:.2,point:{x:30,y:30,width:100,height:100}}};
      },
      async pin(n){
        started.push(n);
        if(n===0&&fault==='throw')throw Error('pin failed');
        await new Promise(resolve=>setImmediate(resolve));
        assert.deepEqual(started,[0,1,2,-1]);
        if(n===-1&&fault==='expired')live=false;
        finished.push(n);
        return {id:n===-1&&fault==='bad-id'?0:n===2&&fault==='duplicate'?2:n+2,
          events:n===1?['click']:[],verify:async()=>true};
      },
    }),/pin failed|Invalid menu node|Ambiguous menu event path|Expired menu binding/);
    assert.deepEqual(finished,fault==='throw'?[1,2,-1]:[0,1,2,-1]);
  }
});

async function run(fault=''){
  const data=await image();
  const sent:string[]=[],counts:unknown[]=[];
  let i=0,live=true,activation='',attempt=0;
  const first=await prepareMenu(q,{
    live:()=>live,async checkPage(){},async capture(){return Buffer.alloc(0)},async release(){live=false},
    async request(method,p){
      if(method==='Page.captureScreenshot')return {data};
      sent.push(String(p?.type));
      if(p?.type!=='mouseMoved')counts.push(p?.clickCount);
      if(i&&fault==='lost'&&p?.type==='mouseReleased')throw Error('lost');
      return {};
    },
    async pin(n){
      const id=n===2?100:10*i+n+2;
      const events=n===1?i?fault==='double'?['mouseup','click']:fault==='click'?['click']:['mouseup']:
        fault==='up'?['mouseup']:['click']:fault==='down'&&n===2?['mousedown']:[];
      return {id,events,verify:async()=>!(i&&fault==='changed'&&sent.length>=5)};
    },
    async ax(id){
      return [{ignored:false,backendDOMNodeId:id,properties:[],role:{value:fault==='role'?'generic':'StaticText'},
        name:{value:fault==='name'?'other':i?query.label:'+'}}];
    },
    async paint(x,y,id,ignore){return id===10*i+2&&ignore&&!(fault==='overlay'&&x===28&&y===30)},
    async stage(method,...args){
      if(method==='offer'){
        i=Number(args[0]);
        if(fault==='wait'&&!attempt++)return 'settling';
        return {ink,stage:menuStage(q,i),text:i?query.label:q.opener,depth:3,proof:{
          kind:i?'menuitem':'button',x:.2,y:.2,w:.2,h:.2,point:{x:30,y:30,width:100,height:100}}};
      }
      if(method==='sample')return fault==='ambiguous'?false:'1';
      if(method==='bindActivation'){activation=String(args[0]);return true}
      if(method==='arrived')return !i||fault!=='detach';
      if(method==='mouse'&&['finish','cancel'].includes(String(args[0])))return {
        event:'observed',trusted:true,x:30,y:30,elapsed:null,
        ...(activation==='mouseup'&&fault!=='missing'||fault==='wrong'?{activation:'mouseup'}:{})};
      return true;
    },
  });
  return {first,sent,counts,async select(){
    assert.equal(await first.activate(()=>{}),'observed');
    const follow=await first.followUp!();
    assert.deepEqual(await first.followUp!(),{confirmed:false});
    return follow.next!;
  }};
}

test('only the original goal can cross the two-step reveal boundary',async()=>{
  const {first,select}=await run('wait');
  assert.ok(createBrowserGoal(goal,query,first,Infinity,undefined,2).canOffer());
  assert.ok(!createBrowserGoal(goal,query,first,Infinity,undefined,1).canOffer());
  const other='Open menu "Expand radial menu", then select "视图"';
  assert.ok(!createBrowserGoal(other,parseMenu(other)!,first,Infinity).canOffer());
  assert.equal(menuBinding(first,parseMenu(other)!.menu),undefined);
  const leaf=await select();
  assert.equal(menuBinding(leaf,q)?.chain,menuBinding(first,q)?.chain);
  assert.equal(menuBinding(leaf,q)?.index,1);
  await first.release();
  assert.equal(menuBinding(leaf,q),undefined);
});

test('paint, AX, listener and post-reveal ambiguity refuse before dispatch',async()=>{
  for(const fault of ['overlay','role','name','down','up'])await assert.rejects(run(fault),fault);
  const {first}=await run('wrong');
  assert.equal(await first.activate(()=>{}),'uncertain');
  assert.deepEqual(await first.followUp!(),{confirmed:false});
  for(const fault of ['double','ambiguous']){
    const {select,sent}=await run(fault);
    if(fault==='double')await assert.rejects(select());
    else assert.equal(await select(),undefined);
    assert.deepEqual(sent,['mouseMoved','mousePressed','mouseReleased']);
  }
});

test('pre-bound activation cannot be upgraded, retried or inferred from a transport ACK',async()=>{
  for(const fault of ['click','release','lost','changed','detach','missing']){
    const {select,sent,counts}=await run(fault);
    const leaf=await select();
    const ok=fault==='release'||fault==='click';
    assert.equal(await leaf.activate(()=>{}),ok?'observed':'uncertain',fault);
    assert.equal(leaf.mouse?.trusted_click,fault==='click');
    assert.equal(!!leaf.mouse?.trusted_mouseup,fault==='release');
    assert.equal(!!leaf.mouse?.mouseup_without_ack,fault==='lost');
    assert.equal(leaf.mouse?.release,fault==='changed'?'cleanup':fault==='detach'?'not_sent':'normal');
    assert.equal(await leaf.activate(()=>assert.fail()),'refused');
    assert.equal(sent.length,fault==='detach'?4:6);
    assert.deepEqual(counts,fault==='detach'?[1,1]:fault==='click'?[1,1,1,1]:[1,1,0,0]);
  }
});

test('isolated observer requires the exact trusted release, even if the item disappears before click',()=>{
  for(const fault of ['none','click-required','missing','synthetic','wrong-pointer','extra','off-target','revoked','unexpected-click']){
    const listeners=new Map<string,(event:object)=>void>();
    const monitor=runInNewContext('('+mouseSource+')',{performance,clearTimeout,setTimeout,window:{
      addEventListener:(k:string,fn:(e:object)=>void)=>listeners.set(k,fn),removeEventListener:(k:string)=>listeners.delete(k)}});
    const el={contains:(n:unknown)=>n===el};
    const mouse=monitor(el,{x:33,y:44},(t:string)=>fault!=='revoked'||t!=='mouseup',()=>null,fault!=='click-required');
    const emit=(type:string)=>listeners.get(type)!({type,isTrusted:fault!=='synthetic'||type!=='mouseup',
      pointerType:'mouse',pointerId:fault==='wrong-pointer'&&type==='pointerup'?2:1,isPrimary:true,
      detail:1,button:0,buttons:type.endsWith('down')?1:0,target:fault==='off-target'&&type==='mouseup'?{}:el,
      clientX:33,clientY:44,preventDefault(){},stopImmediatePropagation(){}});
    assert.equal(mouse('arm'),true);
    emit('pointerdown');emit('mousedown');
    assert.equal(mouse('pressed'),true);
    assert.equal(mouse('allow'),true);
    emit('pointerup');
    if(fault!=='missing')emit('mouseup');
    if(fault==='extra')emit('mouseup');
    if(fault==='unexpected-click')emit('click');
    const result=mouse('finish');
    if(fault==='none')assert.equal(result.activation,'mouseup');
    else if(fault==='wrong-pointer')assert.equal(result,false);
    else assert.deepEqual({...result},{contact_ended:true,pointer_type:'mouse',x:33,y:44},fault);
    assert.equal(listeners.size,0);
  }
});

test('cleanup can prove a physical mouse end independently of activation and off-target click',()=>{
  for(const fault of ['clean','clicked','changed','stale','foreign','synthetic','buttons','bad-position','duplicate','second-press','no-down']){
    const listeners=new Map<string,(event:object)=>void>();
    const monitor=runInNewContext('('+mouseSource+')',{performance,clearTimeout,setTimeout,window:{
      addEventListener:(k:string,fn:(e:object)=>void)=>listeners.set(k,fn),removeEventListener:(k:string)=>listeners.delete(k)}});
    let valid=true;
    const el={contains:(n:unknown)=>n===el};
    const mouse=monitor(el,{x:33,y:44},()=>valid,()=>assert.fail());
    const emit=(type:string,down=false)=>listeners.get(type)!({type,isTrusted:down||fault!=='synthetic',
      pointerType:fault==='foreign'&&!down?'touch':'mouse',pointerId:fault==='stale'&&!down?3:2,isPrimary:true,
      button:0,buttons:down||fault==='buttons'?1:0,target:down?el:{},
      clientX:down?33:fault==='bad-position'?-7:-8,clientY:down?44:-8,preventDefault(){},stopImmediatePropagation(){}});
    assert.equal(mouse('arm'),true);
    if(fault!=='no-down'){emit('pointerdown',true);emit('mousedown',true)}
    if(fault==='second-press')emit('pointerdown',true);
    if(fault==='changed')valid=false;
    emit('pointerup');
    if(fault==='duplicate')emit('pointerup');
    if(fault==='clicked')emit('click');
    const result=mouse('cancel');
    if(['clean','clicked','changed'].includes(fault)){
      assert.deepEqual({...result},{contact_ended:true,pointer_type:'mouse',x:-8,y:-8,
        ...(fault==='clicked'?{cleanup_click:true}:{})});
      assert.equal(mouse('arm'),false);
    }else assert.equal(result,false,fault);
    assert.equal(listeners.size,0);
  }
});
