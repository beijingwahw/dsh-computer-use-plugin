import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { parseDialog, validDialog } from '../src/autonomy/browserDialog.ts';
import { parseBrowserGoal, createBrowserGoal } from '../src/autonomy/browserGoal.ts';
import { prepareBrowserClick } from '../src/autonomy/browserTarget.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { WebBrowserTransport } from '../src/autonomy/webBrowser.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { Config } from '../src/config.ts';

const goal='Close the dialog titled "Report".';
const dialog={close:true,title:'Report'};
const query={role:'button',label:'Close',dialog} as const;
const native={...query,reachCheck:true,nativeInput:true};
const page='https://example.invalid/report';

test('bind exact dialog and label in either language, with separate dismissal intent',()=>{
  assert.deepEqual(parseBrowserGoal(goal),query);
  assert.deepEqual(parseBrowserGoal('关闭「预览」对话框。'),{...query,label:'关闭',dialog:{close:true,title:'预览'}});
  assert.deepEqual(parseBrowserGoal('在「预览」对话框中点击「继续」按钮。'),{...query,label:'继续',dialog:{close:false,title:'预览'}});
  assert.deepEqual(parseDialog('In the dialog, click button "Cancel".'),{role:'button',label:'Cancel',dialog:{close:false}});
  for(const s of ['Close the dialog box by clicking the "x".','Click the button in the dialog box labeled "x".',
    'In the dialog, click button "Close".']){
    assert.deepEqual(parseBrowserGoal(s),{...query,dialog:{close:true}});
  }
  assert.equal(parseBrowserGoal('Click button "Close".')?.dialog,undefined);
  for(const s of [goal+' Now click OK.', 'Close all dialogs.', 'In dialog titled, click button "Yes".',
    'In dialog "x", click button "OK" twice.', 'Close the dialog titled " Draft".','关闭对话框然后确认',
    'In the dialog, click button "OK\u200b".','Close the dialog titled "a\nb".']){
    assert.equal(parseBrowserGoal(s),null,s);
  }
  assert.ok(!validDialog({close:false},'Close'));
  assert.ok(!validDialog({close:true},'OK'));
});

function fixture(fault='', risk='PRIVATE-CONTEXT'){
  const events:string[]=[];
  const point={x:100,y:80,width:500,height:200};
  const env={stopped:false,releases:0,confirm:0,reads:0};
  const port:WebBrowserTransport={
    async request(method,p={}){
      env.reads++;
      if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'main',loaderId:'doc',url:page}}};
      if(method==='Page.createIsolatedWorld')return {executionContextId:4};
      if(method==='Runtime.evaluate'){
        new Script(String(p.expression));
        return {result:{objectId:'bound'}};
      }
      if(method==='Runtime.releaseObjectGroup'){env.releases++;return {};}
      if(method==='Runtime.callFunctionOn'){
        const fn=String(p.functionDeclaration);
        if(fn.includes('this.dialogRoot'))return {result:{objectId:'root'}};
        if(fn.includes('this.dialogEvidence'))return {result:{value:{role:'dialog',title:'Report',risk,name:'Close'}}};
        if(fn.includes('this.proof'))return {result:{value:{kind:'button',x:.1,y:.2,w:.2,h:.4,point}}};
        if(fn.includes('this.current'))return {result:{value:true}};
        if(fn.includes('this.node'))return {result:{objectId:'button'}};
        if(fn.includes('this===f'))return {result:{value:fault!=='handler'}};
        if(fn.includes('this.mouse')){
          const phase=(p.arguments as {value:string}[])[0]?.value;
          return {result:{value:phase==='finish'?{event:'observed',trusted:true,x:100,y:80,elapsed:null}:true}};
        }
        if(fn.includes('this.confirm')){
          env.confirm++;
          return {result:{value:fault==='open'?'conflict':true}};
        }
        if(fn.includes('this.close')){env.stopped=true;return {result:{}};}
      }
      if(method==='DOM.describeNode')return {node:{backendNodeId:p.objectId==='root'?9:7}};
      if(method==='DOM.resolveNode')return {object:{objectId:'main'}};
      if(method==='DOMDebugger.getEventListeners'){
        assert.equal(p.depth,-1);
        const nested=fault==='child'||fault==='child-after-press' && events.length>0;
        return {listeners:fault==='missing'?[]:[{type:'click',backendNodeId:7,handler:{objectId:'listener'}},
          ...(nested?[{type:'click',backendNodeId:8,handler:{objectId:'child'}}]:[])]};
      }
      if(method==='Accessibility.getPartialAXTree'){
        const root=p.backendNodeId===9;
        const changed=root && fault==='race' && events.length>0;
        return {nodes:[{backendDOMNodeId:p.backendNodeId,ignored:false,properties:[],
          role:{value:root?'dialog':'button'},name:{value:root?fault==='title'||changed?'Other':'Report':'Close'}}]};
      }
      if(method==='DOM.getNodeForLocation')return {frameId:'main',backendNodeId:7};
      if(method==='Input.dispatchMouseEvent'){events.push(String(p.type)+' '+String(p.x));return {};}
      throw Error('Unexpected '+method);
    },async close(){},
  };
  return {events,env,open:(q:Parameters<typeof prepareBrowserClick>[0]=native)=>
    prepareBrowserClick(q,page,port.request,1500,()=>false)};
}
const ctx=(criterion:string)=>({spec:{goal,successCriteria:[criterion]},snapshot:{width:500,height:200,popups:[]},history:[]} as unknown as PolicyContext);

test('reject mixed or non-native queries before transport, never reconstruct a dialog capability from a receipt',async()=>{
  const {events,env,open}=fixture();
  for(const bad of [query,{...native,nativeInput:false},{...native,reachCheck:false},{...native,expectedStatus:'OK'},
    {...native,sole:true as const},{...native,role:'link' as const},{...native,dialog:{...dialog,close:false}}]){
    await assert.rejects(open(bad),/Invalid browser target request/);
  }
  assert.equal(env.reads,0);
  const a=await open();
  assert.ok(createBrowserGoal(goal,query,a,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,query,{...a},Infinity).canOffer());
  assert.ok(!createBrowserGoal('Close the dialog.',query,a,Infinity).canOffer());
  assert.ok(!createBrowserGoal('Click button "Close".',{role:'button',label:'Close'},a,Infinity).canOffer());
  assert.ok(!createBrowserGoal(goal,{...query,dialog:{close:true}},a,Infinity).canOffer());
  await a.release();
  assert.ok(!createBrowserGoal(goal,query,a,Infinity).canOffer());
  assert.deepEqual(events,[]);
  assert.equal(env.releases,1);
  assert.ok(env.stopped);
});

test('the live dialog context can raise risk, without leaking the prompt into action history or verdicts',async()=>{
  const f=fixture('','PRIVATE-CONTEXT Ｄｅｌｅｔｅ file');
  const a=await f.open();
  const web=createBrowserGoal(goal,query,a,Infinity);
  const {action}=await web.decide(ctx(web.criterion));
  assert.equal(action.riskTier,'destructive');
  const labels:string[]=[];
  const policy=web.constitution({check(step){
    const label=step.target!.label;
    labels.push(label);
    return {allowed:!label.includes('PRIVATE'),requiresApproval:false,riskTier:'destructive',reason:label};
  }});
  const context={goalText:goal} as Parameters<typeof policy.check>[1];
  const verdict=policy.check(action,context);
  assert.equal(verdict.allowed,false);
  assert.deepEqual(labels,['Close','PRIVATE-CONTEXT Ｄｅｌｅｔｅ file']);
  assert.ok(!JSON.stringify([verdict,action,web.report()]).includes('PRIVATE'));
  for(const bad of [{...action,target:{...action.target!,center:{x:90,y:80}}},
    {...action,payload:{...action.payload,presses:2}}]){
    assert.ok(!policy.check(bad,context).allowed);
    await createExecute({browserGoal:web,spec:ctx(web.criterion).spec})(bad);
  }
  assert.deepEqual(f.events,[]);
  await a.release();
});

test('reject inaccessible root, missing handler and changes before and after the mouse press',async()=>{
  for(const fault of ['title','missing','child']){
    const f=fixture(fault);
    await assert.rejects(f.open());
    assert.equal(f.env.releases,1);
    assert.deepEqual(f.events,[]);
  }
  for(const fault of ['handler','race','child-after-press','open','']){
    const f=fixture(fault);
    const a=await f.open();
    const web=createBrowserGoal(goal,query,a,Infinity);
    await web.decide(ctx(web.criterion));
    const status=await web.activate(()=>{});
    assert.equal(status,({handler:'refused',race:'uncertain','child-after-press':'uncertain',open:'incomplete','':'observed'} as Record<string,string>)[fault]);
    assert.equal(web.report().dialog?.closed,!fault);
    assert.equal(web.proves(web.criterion),!fault);
    assert.equal(await web.activate(()=>{}),'refused');
    assert.deepEqual(f.events,fault==='handler'?[]:['mousePressed 100',status==='uncertain'?'mouseReleased -8':'mouseReleased 100']);
    await a.release();
  }
});

test('caller cannot enable dialog access or dispatch against a dry run',async()=>{
  for(const dryRun of [true,false]){
    let calls=0;
    const tool=createAutonomousRunTool({autonomyEnabled:true,autonomyBrowserDialogs:dryRun,dryRun} as Config,{
      webBrowserDriver:{endpoint:'http://127.0.0.1:1',targetId:'a',expectedPageUrl:page,
        fetch:async()=>{calls++;throw Error('unexpected');}},
    });
    const reply=JSON.parse(await tool.execute({goal,browser_goal:'execute',autonomyBrowserDialogs:true}));
    assert.equal(reply.status,'FAILED');
    assert.equal(calls,0);
  }
});
